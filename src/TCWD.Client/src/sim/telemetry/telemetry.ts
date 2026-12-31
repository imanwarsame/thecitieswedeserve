import { cutsAvoided } from '../game/costBenefit';
import type { DistrictLoad, ImpactMetrics, ImpactReport, ImpactTarget, MetricsSummary, TelemetryState, Trip } from '../state';
import type { Simulation } from '../Simulation';
import type { Mode, Vec2 } from '../core/types';
import { MINUTES_PER_DAY } from '../core/types';
import { emptyHourSample } from '../state';
import { BEHAVIOUR } from '../config';
import { counts, WORKPLACE_KINDS } from '../agents/population';
import { projectedNetPerMonth } from '../economy/economy';
import { catchmentAt } from '../land/accessibility';
import { districtOutlook, firmSupply, outlook, tightest, waterSources } from '../utilities/utilities';
import { cutsFelt } from '../game/approval';
import { resolveSegments } from '../network/Network';

/**
 * Measurement: rolling trip log, hourly/daily series, the headline summary,
 * and before/after impact reports for player changes.
 */
export function createTelemetry(): TelemetryState {
	return {
		hourly: [],
		daily: [],
		current: emptyHourSample(0),
		tripLog: [],
		failedTripsToday: 0,
		impacts: [],
		nextImpactId: 1,
		accessSamples: [],
		lastSummary: null,
	};
}

export function recordTripEnd(sim: Simulation, trip: Trip, scale: number): void {
	const st = sim.state;
	const t = st.telemetry;
	const minutes = trip.arrive - trip.depart;
	if (trip.person >= 0) {
		t.current.trips[trip.mode] += scale;
		if (trip.purpose === 'work' || trip.purpose === 'school') { t.current.commuteSum += minutes * scale; t.current.commuteN += scale; }
		if (trip.purpose === 'leisure' || trip.purpose === 'shop') { t.current.leisureSum += minutes * scale; t.current.leisureN += scale; }
		t.tripLog.push({ mode: trip.mode, purpose: trip.purpose, minutes, arrive: st.tick, scale });
	}
}

/** End of each simulated hour: smooth flows, store the hourly sample. */
const HOURS_KEPT = 24;
const USAGE_HOURS_KEPT = 48;

function pushHour(map: Record<number, number[]>, id: number, v: number): void {
	const arr = (map[id] ??= []);
	arr.push(v);
	if (arr.length > HOURS_KEPT) arr.shift();
}

/**
 * Usage of whatever a report watches, in the hour in progress:
 * vehicles on a new road, riders through new track, passengers at a stop,
 * boardings on a line, visits to a service.
 */
export function reportUsageNow(sim: Simulation, r: ImpactReport): number {
	const t = r.target;
	if (!t) return 0;
	const st = sim.state;
	// Stations, depots and junctions split segments later; keep following the pieces.
	if (t.segs?.length) t.segs = resolveSegments(st.network, t.segs);
	const f = st.flows;
	switch (t.kind) {
		case 'road': {
			let v = 0;
			for (const id of t.segs ?? []) v += (f.curAB[id] ?? 0) + (f.curBA[id] ?? 0);
			return v;
		}
		case 'track': {
			const segs = new Set(t.segs ?? []);
			let v = 0;
			for (const [lid, p] of sim.patterns) {
				let best = 0;
				p.legs.forEach((leg, k) => {
					if (leg.segs.some(sid => segs.has(sid))) best = Math.max(best, f.curRide[`${lid}:${k}`] ?? 0);
				});
				v += best;
			}
			return v;
		}
		case 'stop':
			return t.node !== undefined ? f.curStopUse[t.node] ?? 0 : 0;
		case 'line':
			return r.lines.reduce((sum, lid) => sum + (f.curBoard?.[lid] ?? 0), 0);
		case 'housing': {
			let n = 0;
			for (const p of st.persons) if (p && p.home === t.building) n++;
			return n * st.agentScale;
		}
		case 'power':
		case 'water':
		case 'policy':
			return 0;
		case 'service': {
			const b = t.building !== undefined ? st.buildings[t.building] : null;
			if (!b) return 0;
			const d = b.visitsToday - (r.usageMark ?? 0);
			return (d >= 0 ? d : b.visitsToday) * st.agentScale;
		}
	}
}

/** Record the finished hour's real counts before the hourly counters reset. */
function recordUsageHour(sim: Simulation): void {
	const st = sim.state;
	const f = st.flows;
	const t = st.telemetry;
	const lineHours = (t.lineBoardHours ??= {});
	for (const lid of sim.patterns.keys()) pushHour(lineHours, lid, f.curBoard?.[lid] ?? 0);
	for (const k of Object.keys(lineHours)) if (!sim.patterns.has(Number(k))) delete lineHours[Number(k)];
	const stopHours = (t.stopUseHours ??= {});
	for (const n of st.network.nodes) if (n?.stop) pushHour(stopHours, n.id, f.curStopUse[n.id] ?? 0);
	for (const k of Object.keys(stopHours)) if (!st.network.nodes[Number(k)]?.stop) delete stopHours[Number(k)];
	for (const r of t.impacts) {
		if (!r.target) continue;
		const u = (r.usage ??= []);
		u.push(reportUsageNow(sim, r));
		if (u.length > USAGE_HOURS_KEPT) u.shift();
		if (r.target.kind === 'service' && r.target.building !== undefined) r.usageMark = st.buildings[r.target.building]?.visitsToday ?? 0;
	}
	f.curBoard = {};
}

export function closeHour(sim: Simulation): void {
	const st = sim.state;
	const f = st.flows;
	recordUsageHour(sim);
	const a = BEHAVIOUR.congestionSmoothing;
	let vcSum = 0, vcN = 0;
	for (let i = 0; i < f.volAB.length; i++) {
		const s = st.network.segments[i];
		if (!s) continue;
		f.volAB[i] = f.volAB[i] * (1 - a) + f.curAB[i] * a;
		f.volBA[i] = f.volBA[i] * (1 - a) + f.curBA[i] * a;
		f.walk[i] = f.walk[i] * (1 - a) + f.curWalk[i] * a;
		f.curAB[i] = 0; f.curBA[i] = 0; f.curWalk[i] = 0;
		if (s.kind === 'road') {
			const cap = Math.max(1, s.lanes) * 900;
			vcSum += Math.max(f.volAB[i], f.volBA[i]) / cap;
			vcN++;
		}
	}
	for (const k of new Set([...Object.keys(f.ride), ...Object.keys(f.curRide)])) {
		const v = (f.ride[k] ?? 0) * (1 - a) + (f.curRide[k] ?? 0) * a;
		if (v < 0.01) delete f.ride[k];
		else f.ride[k] = v;
	}
	f.curRide = {};
	for (const k of new Set([...Object.keys(f.stopUse), ...Object.keys(f.curStopUse)])) {
		const id = Number(k);
		const v = (f.stopUse[id] ?? 0) * (1 - a) + (f.curStopUse[id] ?? 0) * a;
		if (v < 0.01) delete f.stopUse[id];
		else f.stopUse[id] = v;
	}
	f.curStopUse = {};
	f.epoch = Math.floor(st.tick / 60);

	const t = st.telemetry;
	t.current.avgVC = vcN ? vcSum / vcN : 0;
	t.current.hour = Math.floor(st.tick / 60);
	t.hourly.push(t.current);
	if (t.hourly.length > 24 * 7) t.hourly.shift();
	t.current = emptyHourSample(t.current.hour + 1);

	const cutoff = st.tick - MINUTES_PER_DAY;
	let drop = 0;
	while (drop < t.tripLog.length && t.tripLog[drop].arrive < cutoff) drop++;
	if (drop) t.tripLog.splice(0, drop);
}

export function closeDay(sim: Simulation): void {
	const t = sim.state.telemetry;
	const summary = computeSummary(sim);
	t.daily.push({ day: sim.day - 1, summary });
	if (t.daily.length > 90) t.daily.shift();
}

export function computeSummary(sim: Simulation): MetricsSummary {
	const st = sim.state;
	const scale = st.agentScale;
	const t = st.telemetry;
	let population = 0, employed = 0, unemployed = 0, students = 0;
	for (const p of st.persons) {
		if (!p) continue;
		population++;
		if (p.role === 'worker') { if (p.work >= 0) employed++; else unemployed++; }
		if (p.role === 'student') students++;
	}
	let homesCap = 0;
	for (const id of sim.byKind.get('residential') ?? []) homesCap += st.buildings[id]!.capacity;
	let jobs = 0;
	for (const k of WORKPLACE_KINDS) for (const id of sim.byKind.get(k) ?? []) jobs += st.buildings[id]!.capacity;

	const modeCount: Record<Mode, number> = { walk: 0, car: 0, bus: 0, metro: 0 };
	let commuteSum = 0, commuteN = 0, leisureSum = 0, leisureN = 0, trips = 0;
	for (const r of t.tripLog) {
		modeCount[r.mode] += r.scale;
		trips += r.scale;
		if (r.purpose === 'work' || r.purpose === 'school') { commuteSum += r.minutes * r.scale; commuteN += r.scale; }
		if (r.purpose === 'leisure' || r.purpose === 'shop') { leisureSum += r.minutes * r.scale; leisureN += r.scale; }
	}
	const modalSplit = { walk: 0, car: 0, bus: 0, metro: 0 } as Record<Mode, number>;
	for (const m of Object.keys(modeCount) as Mode[]) modalSplit[m] = trips ? modeCount[m] / trips : 0;

	const last24 = t.hourly.slice(-24);
	const co2 = last24.reduce((s, h) => s + h.co2Kg, 0) / 1000;
	const energy = last24.reduce((s, h) => s + h.energyDemandMWh, 0);
	const renewable = last24.reduce((s, h) => s + h.energySupplyMWh, 0);
	const avgVC = last24.length ? last24.reduce((s, h) => s + h.avgVC, 0) / last24.length : 0;

	let congestedKm = 0;
	for (const s of st.network.segments) {
		if (!s || s.kind !== 'road') continue;
		const vc = Math.max(st.flows.volAB[s.id] ?? 0, st.flows.volBA[s.id] ?? 0) / (Math.max(1, s.lanes) * 900);
		if (vc > 0.85) congestedKm += s.length / 1000;
	}

	const lineRidership: MetricsSummary['lineRidership'] = {};
	for (const [lid, p] of sim.patterns) {
		let perHourMax = 0;
		for (let k = 0; k < p.stops.length; k++) perHourMax = Math.max(perHourMax, st.flows.ride[`${lid}:${k}`] ?? 0);
		// Real boardings counted over the last 24 completed hours (plus the hour in progress).
		const hours = st.telemetry.lineBoardHours?.[lid] ?? [];
		lineRidership[lid] = {
			perDay: Math.round(hours.reduce((a, b) => a + b, 0) + (st.flows.curBoard?.[lid] ?? 0)),
			maxLoad: p.capacityPerHour > 0 ? perHourMax / p.capacityPerHour : 0,
			headwayMin: isFinite(p.headwayMin) ? p.headwayMin : -1,
		};
	}

	// Catchment: resident-weighted mean over accessibility samples
	let c15 = 0, c30 = 0, c45 = 0, w = 0;
	if (t.accessSamples.length) {
		const { residents } = counts(sim);
		const nodeWeight = new Map<number, number>();
		for (const b of st.buildings) {
			if (!b || b.kind !== 'residential' || !residents[b.id]) continue;
			let best = -1, bd = Infinity;
			for (let i = 0; i < t.accessSamples.length; i++) {
				const n = st.network.nodes[t.accessSamples[i].node];
				if (!n) continue;
				const d = (n.x - b.x) ** 2 + (n.z - b.z) ** 2;
				if (d < bd) { bd = d; best = i; }
			}
			if (best >= 0) nodeWeight.set(best, (nodeWeight.get(best) ?? 0) + residents[b.id]);
		}
		for (const [i, wt] of nodeWeight) {
			const s = t.accessSamples[i];
			c15 += s.jobs15 * wt; c30 += s.jobs30 * wt; c45 += s.jobs45 * wt; w += wt;
		}
	}

	// Tightest hour of the last 24, by share of what could have been supplied.
	let tight = { demand: 0, available: 0 };
	for (const h of st.utilities.power.hours.slice(-24)) if (!tight.available || h.demand / h.available > tight.demand / tight.available) tight = h;
	const waterDay = st.utilities.water.hours.slice(-24);
	// Part of a day says little about the whole (nobody showers at noon), so the first day shows the expected use.
	const waterUse = waterDay.length >= 24 ? waterDay.reduce((sum, h) => sum + h.demand, 0) : outlook(sim, 'water')[0].need;
	const cuts = cutsFelt(sim);

	return {
		population: population * scale,
		jobs,
		employed: employed * scale,
		unemployed: unemployed * scale,
		students: students * scale,
		modalSplit,
		avgCommuteMin: commuteN ? commuteSum / commuteN : 0,
		avgLeisureMin: leisureN ? leisureSum / leisureN : 0,
		tripsPerDay: trips,
		avgVC,
		congestedKm,
		co2TonnesDay: co2,
		energyDemandMWhDay: energy,
		renewableShare: energy > 0 ? renewable / energy : 0,
		lineRidership,
		catchment: { jobs15: w ? c15 / w : 0, jobs30: w ? c30 / w : 0, jobs45: w ? c45 / w : 0 },
		cash: st.economy.cash,
		netPerMonth: projectedNetPerMonth(sim),
		approval: st.game.approval,
		housingFree: Math.max(0, homesCap - population * scale),
		powerPeakMW: tight.demand,
		powerAvailableMW: tight.available,
		waterUseML: waterUse,
		waterCapacityML: waterSources(sim).total,
		darkShare: cuts.darkShare,
		dryShare: cuts.dryShare,
	};
}

// ── Impact reports ────────────────────────────────────────────

/** "After" is read one month (one typical day) after the change opens, and again after three. */
const IMPACT_WINDOW_MIN = MINUTES_PER_DAY;
const LOCAL_M = 400;
const CORRIDOR_M = 450;

export interface PendingImpact {
	at: Vec2;
	corridorSegs: number[];
	before: ImpactMetrics;
}

/** Measure the "before" state. Call BEFORE mutating the city. */
export function measureBefore(sim: Simulation, at: Vec2): PendingImpact {
	const corridorSegs = sim.net.segmentsNear(at, CORRIDOR_M).filter(s => s.kind === 'road').map(s => s.id);
	return { at, corridorSegs, before: impactMetrics(sim, at, corridorSegs, []) };
}

/** Register the report after the change; "after" is measured one month after it opens. */
export function createImpact(sim: Simulation, label: string, pending: PendingImpact, lines: number[] = [], target?: ImpactTarget, opts: { cost?: number; opensAt?: number } = {}): number {
	const st = sim.state;
	const t = st.telemetry;
	const id = t.nextImpactId++;
	const mark = target?.kind === 'service' && target.building !== undefined ? st.buildings[target.building]?.visitsToday ?? 0 : undefined;
	t.impacts.push({
		id, label, at: pending.at, createdAt: st.tick, opensAt: opts.opensAt ?? st.tick, readyAt: (opts.opensAt ?? st.tick) + IMPACT_WINDOW_MIN,
		cost: opts.cost ?? 0,
		target, usage: [], usageMark: mark,
		status: 'measuring', corridorSegs: pending.corridorSegs, lines,
		before: pending.before,
		after: null,
	});
	const plant = target?.building !== undefined ? st.buildings[target.building] : null;
	const firm = plant ? firmSupply(plant.kind, plant.rating) : 0;
	if (plant && firm > 0) {
		const utility = target!.kind === 'water' ? 'water' as const : 'power' as const;
		// The outlook already counts the new plant from the month it opens; take it out to see the gap it fills.
		const without = outlook(sim, utility).map(m => (plant.openAt <= (m.day + 0.7) * MINUTES_PER_DAY ? { ...m, have: m.have - firm } : m));
		t.impacts[t.impacts.length - 1].avoided = cutsAvoided(utility, without, firm);
	}
	if (t.impacts.length > 30) t.impacts.shift();
	return id;
}

export function updateImpacts(sim: Simulation): void {
	const st = sim.state;
	for (const r of st.telemetry.impacts) {
		if (r.status !== 'measuring' || st.tick < r.readyAt) continue;
		r.after = impactMetrics(sim, r.at, r.corridorSegs, r.lines);
		r.status = 'done';
	}
}

function impactMetrics(sim: Simulation, at: Vec2, corridorSegs: number[], lines: number[]): ImpactMetrics {
	const st = sim.state;
	const s = computeSummary(sim);
	let vc = 0, vol = 0, n = 0;
	for (const id of corridorSegs) {
		const seg = st.network.segments[id];
		if (!seg) continue;
		const v = (st.flows.volAB[id] ?? 0) + (st.flows.volBA[id] ?? 0);
		vol += v;
		vc += Math.max(st.flows.volAB[id] ?? 0, st.flows.volBA[id] ?? 0) / (Math.max(1, seg.lanes) * 900);
		n++;
	}
	const c = catchmentAt(sim, at);
	const near = sim.buildingsNear(at, LOCAL_M);
	const homes = new Set(near.filter(b => b.kind === 'residential').map(b => b.id));
	let localPeople = 0;
	for (const p of st.persons) if (p && homes.has(p.home)) localPeople += st.agentScale;
	const value = near.reduce((sum, b) => sum + b.landValue, 0);
	const districtLoad = (kind: 'substation' | 'pumpStation'): number => {
		let best: DistrictLoad | undefined, bd = Infinity;
		for (const id of sim.byKind.get(kind) ?? []) {
			const b = st.buildings[id]!;
			const d = (b.x - at.x) ** 2 + (b.z - at.z) ** 2;
			if (d < bd) { bd = d; best = st.utilities.districts[id]; }
		}
		return best ? districtOutlook(sim, kind === 'substation' ? 'power' : 'water', best) : 0;
	};
	let ridership = 0;
	for (const lid of lines) ridership += s.lineRidership[lid]?.perDay ?? 0;
	return {
		modalSplit: s.modalSplit,
		avgCommuteMin: s.avgCommuteMin,
		avgLeisureMin: s.avgLeisureMin,
		corridorVC: n ? vc / n : 0,
		corridorVolume: vol,
		catchment: { jobs15: c.jobs15, jobs30: c.jobs30, jobs45: c.jobs45 },
		ridership,
		population: s.population,
		employed: s.employed,
		approval: s.approval,
		netPerMonth: s.netPerMonth,
		co2TonnesDay: s.co2TonnesDay,
		powerMargin: tightest(outlook(sim, 'power')).margin,
		waterMargin: tightest(outlook(sim, 'water')).margin,
		renewableShare: s.renewableShare,
		housingFree: s.housingFree,
		localPeople,
		localPower: districtLoad('substation'),
		localWater: districtLoad('pumpStation'),
		localLandValue: near.length ? value / near.length : 0,
	};
}
