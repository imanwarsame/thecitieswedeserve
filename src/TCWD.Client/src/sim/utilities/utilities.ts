import type { Building, DistrictLoad, PowerHour, UtilitiesState, WaterHour } from '../state';
import type { Simulation } from '../Simulation';
import type { BuildingKind, UtilityKind, Vec2 } from '../core/types';
import { DAYS_PER_MONTH } from '../calendar';
import { KIND_SPECS, POWER, WATER } from '../config';
import { addBuilding } from '../land/growth';
import { findSiteNear } from '../land/sites';
import { settleFlow } from '../economy/economy';
import { counts } from '../agents/population';
import { eventActive } from '../game/events';
import { dailyUse, dayProfile, powerFactor, profileOf, solarFactor, tractionMW, waterFactor, wellYield, windFactor } from './demand';

/**
 * Electricity and drinking water: what is needed and what can be supplied,
 * every hour, at two levels.
 *
 *  City:     plants, the import cable and the regional water main against total
 *            demand. When supply falls short, whole districts are switched off
 *            in turn until the rest can be served.
 *  District: every building belongs to its nearest substation and pumping
 *            station. One that is loaded past its capacity trips for part of
 *            the hour, however much the city has in total.
 *
 * Hours without supply are counted on each building. They make people unhappy
 * and leave, cost businesses their turnover, and hurt approval.
 */
export const STATION: Record<UtilityKind, BuildingKind> = { power: 'substation', water: 'pumpStation' };

/** How hard an overloaded district is hit: 10 % over capacity trips it for 30 % of the hour. */
const TRIP_FACTOR = 3;

export function emptyUtilities(): UtilitiesState {
	return {
		power: { importLimitMW: 0, baseGasMW: 0, batteryMWh: 0, hours: [], shedFrom: 0 },
		water: { mainsMLDay: 0, groundwaterMLDay: 0, baseStorageML: 0, stored: 0, hours: [], shedFrom: 0 },
		districts: {},
	};
}

/** Open stations of a utility, in id order. */
export function stations(sim: Simulation, kind: UtilityKind): number[] {
	return (sim.byKind.get(STATION[kind]) ?? []).slice().sort((a, b) => a - b);
}

function sumRating(sim: Simulation, kind: BuildingKind): number {
	let s = 0;
	for (const id of sim.byKind.get(kind) ?? []) s += sim.state.buildings[id]!.rating;
	return s;
}

function stationCapacity(sim: Simulation, b: Building): number {
	return b.rating * (eventActive(sim, 'burstMain')?.building === b.id ? 0.5 : 1);
}

interface Loads { byStation: Map<number, number>; total: number }

/** Demand this hour per district. Buildings with no station at all still count in the total. */
function districtLoads(sim: Simulation, kind: UtilityKind, use: Float64Array, hour: number, factor: number): Loads {
	const of = kind === 'power' ? sim.powerDistrict : sim.waterDistrict;
	const byStation = new Map<number, number>();
	for (const id of stations(sim, kind)) byStation.set(id, 0);
	let total = 0;
	for (const b of sim.state.buildings) {
		if (!b || !use[b.id]) continue;
		const v = use[b.id] * profileOf(kind, b.kind)[hour] * factor;
		total += v;
		const s = of[b.id];
		if (s >= 0) byStation.set(s, (byStation.get(s) ?? 0) + v);
	}
	return { byStation, total };
}

/**
 * Local trips and citywide cuts. Returns demand not served, and the share of
 * the hour each district was off.
 */
function applyCuts(loads: Loads, capacity: (station: number) => number, available: number, fixed: number, shedFrom: number): { unserved: number; off: Map<number, number>; next: number } {
	const off = new Map<number, number>();
	let unserved = 0;
	for (const [s, load] of loads.byStation) {
		const cap = capacity(s);
		if (load <= cap || load <= 0) continue;
		const share = Math.min(1, TRIP_FACTOR * (1 - cap / load));
		off.set(s, share);
		unserved += load * share;
	}
	let short = loads.total + fixed - unserved - available;
	let next = shedFrom;
	const ids = [...loads.byStation.keys()];
	if (short > 0.001 && ids.length) {
		for (let i = 0; i < ids.length && short > 0.001; i++) {
			const s = ids[(shedFrom + i) % ids.length];
			next = (shedFrom + i + 1) % ids.length;
			const live = loads.byStation.get(s)! * (1 - (off.get(s) ?? 0));
			if (live <= 0) continue;
			const cut = Math.min(1, short / live); // the last district is only off for part of the hour
			off.set(s, Math.min(1, (off.get(s) ?? 0) + cut * (1 - (off.get(s) ?? 0))));
			unserved += live * cut;
			short -= live * cut;
		}
	}
	return { unserved, off, next };
}

function recordDistricts(sim: Simulation, kind: UtilityKind, loads: Loads, off: Map<number, number>): void {
	const st = sim.state;
	const of = kind === 'power' ? sim.powerDistrict : sim.waterDistrict;
	const districts = st.utilities.districts;
	for (const [s, load] of loads.byStation) {
		const d = (districts[s] ??= { peak: load, peakToday: 0, capacity: 0, buildings: 0, people: 0, cutHours: 0, cut: false });
		d.capacity = stationCapacity(sim, st.buildings[s]!);
		d.peakToday = Math.max(d.peakToday, load);
		d.peak = Math.max(d.peak, load);
		const share = off.get(s) ?? 0;
		d.cut = share > 0.01;
		d.cutHours += share;
		d.buildings = 0;
		d.people = 0;
	}
	const { residents } = counts(sim);
	for (const b of st.buildings) {
		if (!b) continue;
		const s = of[b.id];
		if (s < 0 || !districts[s]) continue;
		districts[s].buildings++;
		districts[s].people += residents[b.id] * st.agentScale;
		const share = off.get(s);
		if (!share) continue;
		if (kind === 'power') b.darkToday += share;
		else b.dryToday += share;
	}
}

/** Midnight: yesterday's cuts become the figure homes and businesses react to; peaks start over. */
export function rollUtilities(sim: Simulation): void {
	const st = sim.state;
	for (const b of st.buildings) {
		if (!b) continue;
		b.darkHours = b.darkToday;
		b.dryHours = b.dryToday;
		b.darkToday = 0;
		b.dryToday = 0;
	}
	for (const [k, d] of Object.entries(st.utilities.districts)) {
		if (!st.buildings[Number(k)]) { delete st.utilities.districts[Number(k)]; continue; }
		d.peak = d.peakToday;
		d.peakToday = 0;
		d.cutHours = 0;
	}
}

// ── Electricity ───────────────────────────────────────────────

export function batteryCapacity(sim: Simulation): { mwh: number; mw: number } {
	const ids = sim.byKind.get('battery') ?? [];
	return { mwh: sumRating(sim, 'battery'), mw: ids.length * POWER.batteryMW };
}

export function powerHour(sim: Simulation): void {
	const st = sim.state;
	const u = st.utilities.power;
	const hour = Math.floor(sim.minuteOfDay / 60);
	const factor = powerFactor(sim.day) * (eventActive(sim, 'coldSnap') ? 1.1 : 1);
	const loads = districtLoads(sim, 'power', dailyUse(sim, 'power'), hour, factor);
	const fixed = tractionMW(sim) + desalinationMW(sim);

	const solar = sumRating(sim, 'solar') * solarFactor(sim.day, hour);
	const wind = sumRating(sim, 'wind') * windFactor(sim.day, hour);
	const gasCap = u.baseGasMW + sumRating(sim, 'gas');
	const importCap = u.importLimitMW * (eventActive(sim, 'cableFault') ? 0.8 : 1);
	const bat = batteryCapacity(sim);
	u.batteryMWh = Math.min(u.batteryMWh, bat.mwh);
	const discharge = Math.min(bat.mw, u.batteryMWh);
	const available = solar + wind + gasCap + importCap + discharge;

	const caps = new Map(stations(sim, 'power').map(id => [id, stationCapacity(sim, st.buildings[id]!)]));
	const cuts = applyCuts(loads, s => caps.get(s) ?? Infinity, available, fixed, u.shedFrom);
	u.shedFrom = cuts.next;
	recordDistricts(sim, 'power', loads, cuts.off);

	const demand = loads.total + fixed;
	const served = demand - cuts.unserved;

	// Dispatch: sun and wind first, then imports, batteries, and gas last.
	let rest = served;
	const renew = Math.min(rest, solar + wind);
	rest -= renew;
	const spareRenew = solar + wind - renew;
	const imports = Math.min(rest, importCap);
	rest -= imports;
	let battery = Math.min(rest, discharge);
	rest -= battery;
	const gas = Math.min(rest, gasCap);
	let extraImports = 0;
	if (battery <= 0 && bat.mw > 0) {
		// Charge from surplus wind and sun, else overnight from the cable.
		const room = Math.min(bat.mw, bat.mwh - u.batteryMWh);
		const fromRenew = Math.min(room, spareRenew);
		extraImports = Math.min(room - fromRenew, Math.max(0, importCap * 0.85 - imports));
		battery = -(fromRenew + extraImports);
	}
	u.batteryMWh = Math.max(0, Math.min(bat.mwh, u.batteryMWh - battery));

	const share = solar + wind > 0 ? renew / (solar + wind) : 0;
	const rec: PowerHour = {
		hour: Math.floor(st.tick / 60), demand, solar: solar * share, wind: wind * share,
		imports: imports + extraImports, gas, battery, available, unserved: cuts.unserved,
	};
	u.hours.push(rec);
	if (u.hours.length > 48) u.hours.shift();

	settleFlow(st, 'sales:power', served * POWER.tariffPerMWh * DAYS_PER_MONTH);
	settleFlow(st, 'energy:imports', -rec.imports * POWER.importPricePerMWh * DAYS_PER_MONTH);
	settleFlow(st, 'energy:fuel', -gas * POWER.gasFuelPerMWh * DAYS_PER_MONTH);

	const sample = st.telemetry.current;
	sample.energyDemandMWh += demand;
	sample.energySupplyMWh += renew;
	sample.co2Kg += (gas * POWER.gasCO2tPerMWh + rec.imports * POWER.importCO2tPerMWh) * 1000;
}

// ── Water ─────────────────────────────────────────────────────

/** Power drawn by desalination, from the last hour it ran. */
function desalinationMW(sim: Simulation): number {
	const hours = sim.state.utilities.water.hours;
	return hours.length ? hours[hours.length - 1].desalination * POWER.desalinationMWhPerML : 0;
}

export function storageCapacity(sim: Simulation): number {
	return sim.state.utilities.water.baseStorageML + sumRating(sim, 'waterTower');
}

/** ML a day the city can produce or buy in month `day`, by source. */
export function waterSources(sim: Simulation, day = sim.day): { mains: number; groundwater: number; works: number; desalination: number; total: number } {
	const w = sim.state.utilities.water;
	const mains = w.mainsMLDay;
	const groundwater = w.groundwaterMLDay * wellYield(day);
	const works = sumRating(sim, 'waterworks');
	const desalination = sumRating(sim, 'desalination');
	return { mains, groundwater, works, desalination, total: mains + groundwater + works + desalination };
}

export function waterHour(sim: Simulation): void {
	const st = sim.state;
	const u = st.utilities.water;
	const hour = Math.floor(sim.minuteOfDay / 60);
	const factor = waterFactor(sim.day) * (eventActive(sim, 'heatwave') ? 1.12 : 1);
	const loads = districtLoads(sim, 'water', dailyUse(sim, 'water'), hour, factor);
	const src = waterSources(sim);
	const store = storageCapacity(sim);
	u.stored = Math.min(u.stored, store);

	const caps = new Map(stations(sim, 'water').map(id => [id, stationCapacity(sim, st.buildings[id]!)]));
	const cuts = applyCuts(loads, s => caps.get(s) ?? Infinity, src.total / 24 + u.stored, 0, u.shedFrom);
	u.shedFrom = cuts.next;
	recordDistricts(sim, 'water', loads, cuts.off);

	const served = loads.total - cuts.unserved;
	// Meet demand and top the reservoirs up, cheapest source first; desalination only runs for what is left.
	let want = served + (store - u.stored);
	const take = (perDay: number) => { const v = Math.min(want, perDay / 24); want -= v; return v; };
	const groundwater = take(src.groundwater);
	const works = take(src.works);
	const mains = take(src.mains);
	const desalination = take(src.desalination);
	const storage = served - (groundwater + works + mains + desalination);
	u.stored = Math.max(0, Math.min(store, u.stored - storage));

	const rec: WaterHour = { hour: Math.floor(st.tick / 60), demand: loads.total, mains, groundwater, works, desalination, storage, unserved: cuts.unserved, stored: u.stored };
	u.hours.push(rec);
	if (u.hours.length > 48) u.hours.shift();

	settleFlow(st, 'sales:water', served * WATER.tariffPerML * DAYS_PER_MONTH);
	settleFlow(st, 'water:supply', -(mains * WATER.purchasePerML + (groundwater + works) * WATER.treatmentPerML + desalination * WATER.desalinationPerML) * DAYS_PER_MONTH);
}

// ── Planning ahead ────────────────────────────────────────────

export interface OutlookMonth {
	day: number;
	/** Expected need: MW in the evening peak, or ML a day. */
	need: number;
	/** What can be relied on by then, including plants under construction. */
	have: number;
}

/**
 * A district's highest load over the coming year, as a share of its capacity:
 * its recent peak, moved from this month's season to the worst one.
 */
export function districtOutlook(sim: Simulation, kind: UtilityKind, d: DistrictLoad): number {
	if (d.capacity <= 0) return 0;
	const factor = kind === 'power' ? powerFactor : waterFactor;
	let worst = 0;
	for (let i = 0; i < 12; i++) worst = Math.max(worst, factor(sim.day + i));
	return (Math.max(d.peak, d.peakToday) * (worst / factor(sim.day))) / d.capacity;
}

/** Wind that can be counted on in a still week. */
const FIRM_WIND = 0.12;

/** The next 12 months if the city stays as it is: season and electrification against dependable supply. */
export function outlook(sim: Simulation, kind: UtilityKind): OutlookMonth[] {
	const st = sim.state;
	const profile = dayProfile(sim, kind);
	const out: OutlookMonth[] = [];
	const plants = st.buildings.filter((b): b is Building => !!b && b.rating > 0 && b.origin === 'placed');
	// A plant that opens in the afternoon still carries that month's evening peak.
	const openBy = (b: Building, day: number) => b.openAt <= (day + 0.7) * 1440;
	const at = (day: number, k: BuildingKind) => plants.reduce((s, b) => s + (b.kind === k && openBy(b, day) ? b.rating : 0), 0);
	const peak = Math.max(...profile);
	const total = profile.reduce((a, b) => a + b, 0);
	for (let i = 0; i < 12; i++) {
		const day = sim.day + i;
		if (kind === 'power') {
			const u = st.utilities.power;
			const batteries = plants.filter(b => b.kind === 'battery' && openBy(b, day)).length;
			const have = u.importLimitMW + u.baseGasMW + at(day, 'gas') + at(day, 'wind') * FIRM_WIND + batteries * POWER.batteryMW * 0.75;
			out.push({ day, need: peak * powerFactor(day) + tractionMW(sim), have });
		} else {
			const w = st.utilities.water;
			out.push({ day, need: total * waterFactor(day), have: w.mainsMLDay + w.groundwaterMLDay * wellYield(day) + at(day, 'waterworks') + at(day, 'desalination') });
		}
	}
	return out;
}

/** What one plant adds to dependable supply in a given month: MW at the evening peak, or ML a day. */
export function firmSupply(kind: BuildingKind, rating: number): number {
	switch (kind) {
		case 'gas': case 'waterworks': case 'desalination': return rating;
		case 'wind': return rating * FIRM_WIND;
		case 'battery': return POWER.batteryMW * 0.75;
		default: return 0;
	}
}

/** Supply over need in the tightest of the next 12 months, as a share of need. */
export function tightest(months: readonly OutlookMonth[]): { margin: number; day: number } {
	let best = { margin: Infinity, day: 0 };
	for (const m of months) {
		const margin = m.need > 0 ? m.have / m.need - 1 : 1;
		if (margin < best.margin) best = { margin, day: m.day };
	}
	return best;
}

// ── Founding ──────────────────────────────────────────────────

const roundTo = (v: number, step: number) => Math.ceil(v / step) * step;

/**
 * Give a new (or migrated) city the networks it would really have: an import
 * cable, a small power station, the regional main and wells sized a little
 * tight for its own demand, and local stations spread by where demand is.
 */
export function foundUtilities(sim: Simulation): void {
	const st = sim.state;
	const u = st.utilities = emptyUtilities();

	const power = dayProfile(sim, 'power').map(v => v * (1 + POWER.winterSwing));
	const winterPeak = Math.max(...power) + tractionMW(sim);
	const waterDay = dayProfile(sim, 'water').reduce((a, b) => a + b, 0);
	const step = winterPeak > 50 ? 5 : 0.05;
	u.power.importLimitMW = roundTo(winterPeak * POWER.importShareOfWinterPeak, step);
	u.power.baseGasMW = roundTo(winterPeak * POWER.gasShareOfWinterPeak, step);
	const wStep = waterDay > 10 ? 0.5 : 0.01;
	u.water.mainsMLDay = roundTo(waterDay * WATER.mainsShareOfDemand, wStep);
	u.water.groundwaterMLDay = roundTo(waterDay * WATER.groundwaterShareOfDemand, wStep);
	u.water.baseStorageML = roundTo(waterDay * WATER.storageShareOfDemand, wStep);
	u.water.stored = u.water.baseStorageML;

	seedStations(sim, 'power', Math.round(winterPeak / POWER.mwPerDistrict));
	seedStations(sim, 'water', Math.round(waterDay / WATER.mlPerDistrict));
}

/** Headroom of each founding station over its first peak: most are comfortable, two are not. */
const HEADROOM = [1.28, 1.05, 1.35, 1.2, 1.42, 1.24, 1.03, 1.38, 1.3, 1.22, 1.45, 1.26, 1.33, 1.18];

function seedStations(sim: Simulation, kind: UtilityKind, wanted: number): void {
	const st = sim.state;
	const use = dailyUse(sim, kind);
	const pts: { x: number; z: number; w: number }[] = [];
	for (const b of st.buildings) if (b && use[b.id] > 0) pts.push({ x: b.x, z: b.z, w: use[b.id] });
	if (!pts.length) return;
	const n = Math.max(1, Math.min(HEADROOM.length, wanted));
	const centres = cluster(pts, n);
	const spec = KIND_SPECS[STATION[kind]];
	const ids: number[] = [];
	for (const c of centres) {
		let site = null;
		for (const r of [80, 200, 400]) {
			site = findSiteNear(st.world.parcels, sim.world.parcelsWithin(c, r), id => sim.isFree(id), c, spec.siteM2 * 0.6);
			if (site) break;
		}
		const b = addBuilding(sim, {
			kind: STATION[kind], origin: 'baseline', ref: '', x: site?.x ?? c.x, z: site?.z ?? c.z,
			parcel: site?.parcels[0] ?? -1, parcels: site?.parcels ?? [], footprint: site?.area ?? 150, level: 1, capacity: 0,
		});
		ids.push(b.id);
	}
	sim.ensureDerived();
	// Size each one from the load it actually gets: winter evening for power, summer morning for water.
	const factor = kind === 'power' ? 1 + POWER.winterSwing : 1 + WATER.summerSwing;
	const peak = new Map<number, number>();
	for (let h = 0; h < 24; h++) for (const [s, v] of districtLoads(sim, kind, use, h, factor).byStation) peak.set(s, Math.max(peak.get(s) ?? 0, v));
	ids.forEach((id, i) => {
		const cap = (peak.get(id) ?? 0) * HEADROOM[i % HEADROOM.length];
		st.buildings[id]!.rating = Math.max(kind === 'power' ? 0.05 : 0.001, kind === 'power' && cap > 5 ? Math.round(cap * 2) / 2 : Math.round(cap * 1000) / 1000);
		st.utilities.districts[id] = { peak: 0, peakToday: 0, capacity: st.buildings[id]!.rating, buildings: 0, people: 0, cutHours: 0, cut: false } satisfies DistrictLoad;
	});
}

/** Weighted k-means with farthest-point seeding: repeatable, no random numbers. */
function cluster(pts: { x: number; z: number; w: number }[], n: number): Vec2[] {
	let heavy = 0;
	for (let i = 1; i < pts.length; i++) if (pts[i].w > pts[heavy].w) heavy = i;
	const centres: Vec2[] = [{ x: pts[heavy].x, z: pts[heavy].z }];
	const d2 = (p: Vec2, c: Vec2) => (p.x - c.x) ** 2 + (p.z - c.z) ** 2;
	while (centres.length < Math.min(n, pts.length)) {
		let far = 0, fd = -1;
		pts.forEach((p, i) => {
			let d = Infinity;
			for (const c of centres) d = Math.min(d, d2(p, c));
			d *= Math.sqrt(p.w);
			if (d > fd) { fd = d; far = i; }
		});
		centres.push({ x: pts[far].x, z: pts[far].z });
	}
	for (let it = 0; it < 12; it++) {
		const sum = centres.map(() => ({ x: 0, z: 0, w: 0 }));
		for (const p of pts) {
			let best = 0, bd = Infinity;
			centres.forEach((c, i) => { const d = d2(p, c); if (d < bd) { bd = d; best = i; } });
			sum[best].x += p.x * p.w; sum[best].z += p.z * p.w; sum[best].w += p.w;
		}
		centres.forEach((c, i) => { if (sum[i].w > 0) { c.x = sum[i].x / sum[i].w; c.z = sum[i].z / sum[i].w; } });
	}
	return centres;
}
