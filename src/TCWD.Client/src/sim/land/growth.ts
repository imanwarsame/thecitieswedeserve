import type { Building } from '../state';
import type { Simulation } from '../Simulation';
import type { BuildingKind, Vec2, ZoneType } from '../core/types';
import { MINUTES_PER_DAY } from '../core/types';
import { KIND_SPECS, LAND, ROAD_SPECS, ZONE_MAX_LEVEL, ZONE_TO_KIND, SERVICE_CAPACITY, TAXES } from '../config';
import { rand } from '../core/rng';
import { counts, WORKPLACE_KINDS } from '../agents/population';
import { eventActive } from '../game/events';
import { computeAccessibility } from './accessibility';
import { SpatialHash } from '../core/SpatialHash';

/**
 * Daily land cycle (04:00):
 *   1. accessibility samples (jobs reachable in 15/30/45 min by transit+walk, 30 by car)
 *   2. land value per parcel and per building
 *   3. building health
 *   4. RCI demand
 *   5. growth on zoned parcels, upgrades, abandonment, demolition
 */
export function dailyLand(sim: Simulation): void {
	computeAccessibility(sim);
	computeLandValues(sim);
	computeHealth(sim);
	computeDemand(sim);
	grow(sim);
}

// ── Land value ────────────────────────────────────────────────

export function computeLandValues(sim: Simulation): void {
	const st = sim.state;
	const samples = st.telemetry.accessSamples;
	const totalJobs = Math.max(1, totalCapacity(sim, WORKPLACE_KINDS));
	const stopsMetro = st.network.nodes.filter(n => n?.stop === 'metro');
	const stopsBus = st.network.nodes.filter(n => n?.stop === 'bus');
	// Only parks, schools, industry and abandoned buildings move land value: index just those,
	// and the access samples, so a big city doesn't scan thousands of buildings per parcel.
	const amenities = new SpatialHash(300);
	for (const b of st.buildings) {
		if (b && (b.kind === 'park' || b.kind === 'school' || b.kind === 'industrial' || b.abandoned)) amenities.insertPoint(b.id, b.x, b.z);
	}
	const sampleHash = new SpatialHash(400);
	samples.forEach((s, i) => { const n = st.network.nodes[s.node]; if (n) sampleHash.insertPoint(i, n.x, n.z); });

	const valueAt = (p: Vec2, selfKind: BuildingKind | null): number => {
		let v = LAND.baseLandValue;
		// accessibility from nearest sample
		let best = -1, bestD = Infinity;
		const near = (i: number) => {
			const n = st.network.nodes[samples[i].node];
			if (!n) return;
			const d = (n.x - p.x) ** 2 + (n.z - p.z) ** 2;
			if (d < bestD) { bestD = d; best = i; }
		};
		for (const i of sampleHash.query(p.x, p.z, 800)) near(i);
		if (best < 0) for (let i = 0; i < samples.length; i++) near(i);
		if (best >= 0) {
			const s = samples[best];
			v *= 1 + 0.9 * Math.min(1, s.jobs30 / totalJobs) + 0.35 * Math.min(1, s.carJobs30 / totalJobs);
		}
		for (const n of stopsMetro) {
			const d = Math.hypot(n!.x - p.x, n!.z - p.z);
			if (d < LAND.metroCatchmentM) v += 45 * (1 - d / LAND.metroCatchmentM);
		}
		for (const n of stopsBus) {
			const d = Math.hypot(n!.x - p.x, n!.z - p.z);
			if (d < LAND.busCatchmentM) { v += 10 * (1 - d / LAND.busCatchmentM); }
		}
		let parks = 0, schools = 0, industry = 0, abandoned = 0;
		for (const id of amenities.query(p.x, p.z, LAND.schoolRadiusM)) {
			const b = st.buildings[id];
			if (!b) continue;
			const d = Math.hypot(b.x - p.x, b.z - p.z);
			if (d > LAND.schoolRadiusM) continue;
			if (b.kind === 'park' && d < LAND.parkRadiusM) parks++;
			else if (b.kind === 'school') schools++;
			else if (b.kind === 'industrial' && d < LAND.industryPollutionM && !b.abandoned) industry++;
			if (b.abandoned && d < 120) abandoned++;
		}
		v += Math.min(30, parks * 15) + Math.min(15, schools * 8);
		if (selfKind !== 'industrial') v -= Math.min(35, industry * 12);
		v -= Math.min(30, abandoned * 10);
		// Traffic noise from adjacent roads
		let noise = 0;
		for (const s of sim.net.segmentsNear(p, 60)) {
			if (s.kind !== 'road' || s.grade === 'tunnel') continue;
			const vol = (st.flows.volAB[s.id] ?? 0) + (st.flows.volBA[s.id] ?? 0);
			noise += (vol / 120) * ROAD_SPECS[s.roadClass].noise;
		}
		v -= Math.min(40, noise);
		return Math.max(20, v);
	};

	const parcels = st.world.parcels;
	for (const parcel of parcels) {
		if (parcel.water) { st.landValue[parcel.id] = 0; continue; }
		// Only parcels near the network matter; skip far ones cheaply
		if (!sim.parcelZonable[parcel.id] && st.parcelBuilding[parcel.id] < 0) {
			st.landValue[parcel.id] = LAND.baseLandValue * 0.6;
			continue;
		}
		st.landValue[parcel.id] = Math.round(valueAt(parcel, null));
	}
	for (const b of st.buildings) {
		if (!b) continue;
		b.landValue = b.parcel >= 0 && st.landValue[b.parcel] ? st.landValue[b.parcel] : Math.round(valueAt(b, b.kind));
	}
	sim.parcelsVersion++;
}

function totalCapacity(sim: Simulation, kinds: readonly BuildingKind[]): number {
	let t = 0;
	for (const k of kinds) for (const id of sim.byKind.get(k) ?? []) t += sim.state.buildings[id]!.capacity;
	return t;
}

// ── Health ────────────────────────────────────────────────────

export function computeHealth(sim: Simulation): void {
	const st = sim.state;
	const scale = st.agentScale;
	const { residents, assigned } = counts(sim);
	const commuteSum = new Float64Array(st.buildings.length);
	const commuteN = new Float64Array(st.buildings.length);
	const employed = new Float64Array(st.buildings.length);
	const workers = new Float64Array(st.buildings.length);
	for (const p of st.persons) {
		if (!p) continue;
		if (p.role === 'worker') {
			workers[p.home]++;
			if (p.work >= 0) {
				employed[p.home]++;
				if (p.lastCommuteMin > 0) { commuteSum[p.home] += p.lastCommuteMin; commuteN[p.home]++; }
			}
		}
	}
	const cityAge = sim.day;

	for (const b of st.buildings) {
		if (!b) continue;
		if (b.openAt > st.tick) { b.health = 0.8; continue; }
		if (b.origin === 'placed' && b.kind !== 'residential') { b.health = 1; continue; }
		if (!sim.access.has(b.id)) { b.health = 0; continue; }
		let h = 1;
		switch (b.kind) {
			case 'residential': {
				const commute = commuteN[b.id] ? commuteSum[b.id] / commuteN[b.id] : 25;
				const commuteQ = clamp01(1 - (commute - 25) / 50);
				const empQ = workers[b.id] ? employed[b.id] / workers[b.id] : 1;
				const service = b.daysUnserviced > 0 ? 0.96 : 1; // street cleaning and repairs from a service depot
				const occupancy = b.capacity > 0 ? Math.min(1, (residents[b.id] * scale) / b.capacity) : 0;
				h = (0.35 * commuteQ + 0.35 * empQ + 0.3 * clamp01(b.landValue / 120)) * service;
				if (occupancy < 0.05 && cityAge > 2) h *= 0.6;
				break;
			}
			case 'commercial': {
				const need = Math.max(1, b.capacity * 2.5);
				const customers = clamp01(b.visitsYesterday / need);
				const goods = b.goodsNeeded > 0 ? clamp01(b.goodsYesterday / b.goodsNeeded) : 1;
				const fill = b.capacity > 0 ? clamp01((assigned[b.id] * scale) / b.capacity) : 1;
				h = 0.45 * customers + 0.25 * goods + 0.3 * fill;
				break;
			}
			case 'office': {
				const fill = b.capacity > 0 ? clamp01((assigned[b.id] * scale) / b.capacity) : 1;
				const attend = b.capacity > 0 ? clamp01(b.workersYesterday / Math.max(1, assigned[b.id] * scale)) : 1;
				h = 0.7 * fill + 0.3 * attend;
				break;
			}
			case 'industrial': {
				const fill = b.capacity > 0 ? clamp01((assigned[b.id] * scale) / b.capacity) : 1;
				const shipping = clamp01(b.goodsYesterday / Math.max(1, b.capacity / 18 * 0.5));
				h = 0.6 * fill + 0.4 * Math.max(shipping, cityAge < 2 ? 1 : 0);
				break;
			}
			default:
				h = 1;
		}
		// Day 0/1 grace: nobody has commuted yet.
		if (cityAge < 2) h = Math.max(h, 0.6);
		// Hours without power or water make a place hard to live or trade in.
		h *= 1 - Math.min(0.55, b.darkHours * 0.07 + b.dryHours * 0.09);
		b.health = clamp01(h);
	}
}

// ── Demand ────────────────────────────────────────────────────

export function computeDemand(sim: Simulation): void {
	const st = sim.state;
	const scale = st.agentScale;
	let workers = 0, unemployed = 0, residents = 0;
	for (const p of st.persons) {
		if (!p) continue;
		residents++;
		if (p.role === 'worker') { workers++; if (p.work < 0) unemployed++; }
	}
	const jobs = totalCapacity(sim, WORKPLACE_KINDS) / scale;
	const comJobs = totalCapacity(sim, ['commercial']) / scale;
	const resCap = totalCapacity(sim, ['residential']) / scale;
	const vacancyRate = jobs > 0 ? Math.max(0, jobs - (workers - unemployed)) / jobs : 0;
	const unemploymentRate = workers > 0 ? unemployed / workers : 0;
	const occupancy = resCap > 0 ? residents / resCap : 1;
	const tax = st.economy.taxRates;
	// Points of tax above the usual rate put people and firms off; below it, they come.
	const homeTax = -(tax.income - TAXES.income.default) * 6 - (tax.property - TAXES.property.default) * 25;
	const firmTax = -(tax.business - TAXES.business.default) * 14;
	const liking = (st.game.approval - 50) / 100;

	const d = st.economy.demand;
	d.residential = clampD(vacancyRate * 1.6 - unemploymentRate * 1.2 + (occupancy > 0.92 ? 0.35 : 0) + 0.05 + homeTax + liking);
	d.commercial = clampD((residents * 0.09 - comJobs) / Math.max(1, residents * 0.09) + 0.05 + firmTax);
	d.office = clampD(unemploymentRate * 2.5 - vacancyRate + 0.05 + firmTax + (eventActive(sim, 'employer') ? 0.35 : 0));
	let goodsShort = 0, goodsNeed = 0;
	for (const id of sim.byKind.get('commercial') ?? []) {
		const b = st.buildings[id]!;
		goodsNeed += b.goodsNeeded;
	}
	let shipped = 0;
	for (const id of sim.byKind.get('industrial') ?? []) shipped += st.buildings[id]!.goodsYesterday;
	goodsShort = goodsNeed > 0 ? Math.max(0, goodsNeed - shipped) / goodsNeed : 0;
	d.industrial = clampD(goodsShort * 0.8 + unemploymentRate * 1.5 - vacancyRate * 0.5 + firmTax);
}

// ── Growth, upgrade, abandonment ──────────────────────────────

export function grow(sim: Simulation): void {
	const st = sim.state;
	const d = st.economy.demand;
	const demandFor = (z: Exclude<ZoneType, 'none'>): number => {
		switch (z) {
			case 'residential':
			case 'residentialHigh': return d.residential;
			case 'commercial': return d.commercial;
			case 'office': return d.office;
			case 'industrial': return d.industrial;
		}
	};

	// Abandonment & demolition
	for (const b of st.buildings) {
		if (!b || b.origin === 'placed' || b.openAt > st.tick || b.rating > 0) continue;
		if (b.abandoned) {
			b.daysAbandoned++;
			if (b.origin === 'grown' && b.daysAbandoned >= LAND.demolishAbandonedAfterMonths) demolishBuilding(sim, b.id);
			continue;
		}
		if (b.health < 0.25) b.daysUnhealthy++;
		else b.daysUnhealthy = Math.max(0, b.daysUnhealthy - 1);
		if (b.daysUnhealthy >= LAND.abandonAfterMonths) {
			b.abandoned = true;
			b.daysAbandoned = 0;
			sim.markBuildingsDirty();
		}
	}

	// Zone changes demolish mismatched grown buildings
	for (const b of st.buildings) {
		if (!b || b.origin !== 'grown' || b.parcel < 0) continue;
		const z = st.zones[b.parcel];
		if (z === 'none' || ZONE_TO_KIND[z] !== b.kind) demolishBuilding(sim, b.id);
	}

	// Upgrades
	for (const b of st.buildings) {
		if (!b || b.origin !== 'grown' || b.abandoned || b.parcel < 0 || b.openAt > st.tick) continue;
		const z = st.zones[b.parcel];
		if (z === 'none') continue;
		const maxL = ZONE_MAX_LEVEL[z];
		if (b.level >= maxL || b.health < 0.6) continue;
		if (b.landValue < (LAND.upgradeLandValue[b.level] ?? Infinity)) continue;
		if (demandFor(z) < -0.1) continue;
		if (rand(st.rng) < 0.25) {
			b.level++;
			b.capacity = capacityFor(b.kind, b.level, b.footprint, z === 'residentialHigh');
			sim.markBuildingsDirty();
		}
	}

	// New buildings on empty zoned parcels
	const candidates: { parcel: number; score: number }[] = [];
	for (let i = 0; i < st.zones.length; i++) {
		const z = st.zones[i];
		if (z === 'none' || !sim.parcelZonable[i] || !sim.isFree(i)) continue;
		const dem = demandFor(z);
		if (dem <= 0.02) continue;
		candidates.push({ parcel: i, score: (st.landValue[i] || 60) * (0.5 + dem) * (0.5 + rand(st.rng)) });
	}
	candidates.sort((a, b) => b.score - a.score || a.parcel - b.parcel);
	const maxDem = Math.max(d.residential, d.commercial, d.office, d.industrial, 0);
	const spawns = Math.min(candidates.length, Math.ceil(LAND.maxSpawnsPerMonth * Math.min(1, maxDem + 0.2)));
	for (let k = 0; k < spawns; k++) {
		const parcel = st.world.parcels[candidates[k].parcel];
		const z = st.zones[parcel.id] as Exclude<ZoneType, 'none'>;
		const kind = ZONE_TO_KIND[z];
		addBuilding(sim, {
			kind, origin: 'grown', ref: '', x: parcel.x, z: parcel.z, parcel: parcel.id,
			footprint: parcel.area * 0.7, level: 1, openAt: st.tick + KIND_SPECS[kind].buildMonths * MINUTES_PER_DAY,
			capacity: capacityFor(kind, 1, parcel.area * 0.7, z === 'residentialHigh'),
		});
	}
}

export function capacityFor(kind: BuildingKind, level: number, footprint: number, high = false): number {
	const svc = SERVICE_CAPACITY[kind];
	if (svc !== undefined) return svc;
	const spec = KIND_SPECS[kind];
	const areaFactor = Math.max(0.6, Math.min(3, footprint / 100));
	return Math.round(spec.perLevel * level * areaFactor * (high ? 1.8 : 1));
}

export interface NewBuilding {
	kind: BuildingKind;
	origin: Building['origin'];
	ref: string;
	x: number;
	z: number;
	parcel: number;
	footprint: number;
	level: number;
	capacity: number;
	/** Defaults: the one parcel, open now, no output. */
	parcels?: number[];
	openAt?: number;
	rating?: number;
	homes?: number;
	floors?: number;
}

export function addBuilding(sim: Simulation, nb: NewBuilding): Building {
	const st = sim.state;
	const b: Building = {
		id: st.buildings.length,
		...nb,
		health: 0.8,
		abandoned: false,
		daysUnhealthy: 0,
		daysAbandoned: 0,
		visitsYesterday: 0,
		visitsToday: 0,
		workersToday: 0,
		workersYesterday: 0,
		goodsDelivered: 0,
		goodsYesterday: 0,
		goodsNeeded: 0,
		landValue: nb.parcel >= 0 ? st.landValue[nb.parcel] || 100 : 100,
		servicedToday: false,
		daysUnserviced: 0,
		parcels: nb.parcels ?? (nb.parcel >= 0 ? [nb.parcel] : []),
		openAt: nb.openAt ?? 0,
		rating: nb.rating ?? 0,
		darkToday: 0,
		darkHours: 0,
		dryToday: 0,
		dryHours: 0,
		homes: nb.homes ?? 0,
		floors: nb.floors ?? 0,
	};
	st.buildings.push(b);
	for (const p of b.parcels) st.parcelBuilding[p] = b.id;
	sim.markBuildingsDirty();
	return b;
}

/** Land under a real building becomes buildable once every unit in it is gone (homes and their ground-floor shops share one footprint). */
function freeCover(sim: Simulation, ref: string): void {
	const cover = sim.state.world.cover;
	const m = /^osm:(\d+)/.exec(ref);
	if (!cover || !m) return;
	const left = sim.state.buildings.filter(b => b && (b.ref === m[0] || b.ref === `${m[0]}:shops`)).length;
	if (left > 1) return;
	const mark = Number(m[1]) + 1;
	for (let i = 0; i < cover.length; i++) if (cover[i] === mark) cover[i] = 0;
	sim.parcelsVersion++;
}

export function demolishBuilding(sim: Simulation, id: number): void {
	const st = sim.state;
	const b = st.buildings[id];
	if (!b) return;
	for (const p of b.parcels) if (st.parcelBuilding[p] === id) st.parcelBuilding[p] = -1;
	freeCover(sim, b.ref);
	st.buildings[id] = null;
	// Residents leave, workers lose their job, trips to here are cut short on arrival.
	for (const p of st.persons) {
		if (!p) continue;
		if (p.home === id) {
			if (p.tripId >= 0) { const t = st.trips[p.tripId]; if (t) sim.endTrip(t); }
			st.persons[p.id] = null;
			continue;
		}
		if (p.work === id) p.work = -1;
		if (p.at === id && p.state !== 'travel') { p.at = p.home; p.state = 'home'; }
	}
	st.freightQueue = st.freightQueue.filter(q => q.origin !== id && q.dest !== id);
	sim.markBuildingsDirty();
}

function clamp01(v: number): number {
	return Math.max(0, Math.min(1, v));
}

function clampD(v: number): number {
	return Math.max(-1, Math.min(1, v));
}

