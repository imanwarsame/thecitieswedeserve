import type { Simulation } from './Simulation';
import type { BudgetCategory, BuildingKind, HousingProject, RoadClass, TaxKind, TransitMode, TransportPolicy, Vec2, ZoneType } from './core/types';
import type { PathRequest } from './network/planner';
import { planPath, applyPlan } from './network/planner';
import { removeSegment, pruneOrphanNodes, splitSegment, segmentCost, addNode } from './network/Network';
import { chargeConstruction, takeLoan, repayLoan } from './economy/economy';
import { addBuilding, capacityFor, demolishBuilding } from './land/growth';
import { createImpact, measureBefore } from './telemetry/telemetry';
import { DEPOT_COST, ECONOMY, GRADE_SPECS, HOUSING, KIND_SPECS, POLICY, POWER, ROAD_SPECS, TAXES, TRANSIT_SPECS } from './config';
import { MINUTES_PER_DAY } from './core/types';
import { findSiteNear, solarRoofs, type Site } from './land/sites';
import { buildingTitle } from './land/openings';

/**
 * Player commands: the only way the outside world changes the simulation.
 * They are plain JSON, persisted to the change log in IndexedDB, and applied
 * between ticks by the worker so the simulation stays deterministic.
 */
export type Command =
	| { type: 'buildPath'; req: PathRequest }
	| { type: 'demolishSegment'; seg: number }
	| { type: 'upgradeSegment'; seg: number; roadClass?: RoadClass; lanes?: number; oneWay?: boolean; speedKmh?: number; busLane?: boolean; reverse?: boolean }
	| { type: 'placeStop'; mode: TransitMode; at: Vec2; name?: string }
	| { type: 'removeStop'; node: number }
	| { type: 'placeDepot'; at: Vec2 }
	| { type: 'createLine'; mode: TransitMode; name: string; color: string; stops: number[]; circular: boolean; vehicles: number }
	| { type: 'editLine'; line: number; name?: string; color?: string; stops?: number[]; circular?: boolean; vehicles?: number }
	| { type: 'deleteLine'; line: number }
	| { type: 'zone'; parcels: number[]; zone: ZoneType }
	| { type: 'placeBuilding'; kind: BuildingKind; at: Vec2 }
	| { type: 'placeHousing'; project: HousingProject; at: Vec2 }
	| { type: 'demolishBuilding'; building: number }
	| { type: 'setTax'; tax: TaxKind; rate: number }
	| { type: 'setPolicy'; policy: Partial<TransportPolicy> }
	| { type: 'keepPlaying' }
	| { type: 'setFunding'; category: BudgetCategory; level: number }
	| { type: 'takeLoan'; amount: number }
	| { type: 'repayLoan'; loan: number };

export interface CommandResult {
	ok: boolean;
	error?: string;
	cost?: number;
	impactId?: number;
	created?: number[];
}

const fail = (error: string): CommandResult => ({ ok: false, error });

export function applyCommand(sim: Simulation, cmd: Command): CommandResult {
	const st = sim.state;
	sim.ensureDerived();
	switch (cmd.type) {
		case 'buildPath': {
			const plan = planPath(st.network, sim.net, sim.world, cmd.req);
			if (!plan.ok) return fail(plan.errors[0] ?? 'Invalid path.');
			if (st.economy.cash < plan.cost) return fail(`Insufficient funds (needs ${fmt(plan.cost)}).`);
			const mid = plan.profile[Math.floor(plan.profile.length / 2)]?.p ?? cmd.req.points[0];
			const pending = measureBefore(sim, mid);
			chargeConstruction(st, plan.cost);
			const created = applyPlan(st.network, plan);
			sim.ensureDerived();
			const grades = new Set(plan.segments.map(s => s.grade));
			const what = cmd.req.kind === 'rail' ? 'Metro track' : `${cap(cmd.req.roadClass)} road`;
			const label = grades.has('bridge') ? `${what} bridge` : grades.has('tunnel') ? `${what} tunnel` : grades.has('elevated') ? `Elevated ${what.toLowerCase()}` : what;
			const impactId = createImpact(sim, label, pending, [], { kind: cmd.req.kind === 'rail' ? 'track' : 'road', segs: created }, { cost: plan.cost });
			return { ok: true, cost: plan.cost, created, impactId };
		}
		case 'demolishSegment': {
			const s = st.network.segments[cmd.seg];
			if (!s) return fail('Segment not found.');
			removeSegment(st.network, cmd.seg);
			pruneOrphanNodes(st.network);
			sim.markLinesDirty();
			return { ok: true };
		}
		case 'upgradeSegment': {
			const s = st.network.segments[cmd.seg];
			if (!s || s.kind !== 'road') return fail('Road segment not found.');
			const cls = cmd.roadClass ?? s.roadClass;
			const lanes = Math.min(ROAD_SPECS[cls].maxLanes, Math.max(1, cmd.lanes ?? (cmd.roadClass ? ROAD_SPECS[cls].defaultLanes : s.lanes)));
			const before = segmentCost('road', s.roadClass, s.lanes, s.grade, s.length);
			const after = segmentCost('road', cls, lanes, s.grade, s.length);
			const cost = Math.max(0, Math.round((after - before) * 0.8)) + (cmd.busLane && !s.busLane ? Math.round(s.length * 400) : 0);
			if (!chargeConstruction(st, cost)) return fail(`Insufficient funds (needs ${fmt(cost)}).`);
			s.roadClass = cls;
			s.lanes = lanes;
			if (cmd.oneWay !== undefined) s.oneWay = cmd.oneWay;
			if (cmd.reverse) { const t = s.a; s.a = s.b; s.b = t; }
			if (cmd.speedKmh !== undefined) s.speedKmh = Math.max(10, Math.min(130, cmd.speedKmh));
			else if (cmd.roadClass) s.speedKmh = ROAD_SPECS[cls].defaultSpeedKmh;
			if (cmd.busLane !== undefined) s.busLane = cmd.busLane && s.lanes >= 2;
			s.condition = Math.max(s.condition, cost > 0 ? 1 : s.condition);
			st.network.version++;
			return { ok: true, cost };
		}
		case 'placeStop': {
			const kind = cmd.mode === 'bus' ? 'road' : 'rail';
			const spec = TRANSIT_SPECS[cmd.mode];
			let nodeId = -1;
			const node = sim.net.nearestNode(cmd.at, 18, n => sim.net.nodeHasKind(n.id, kind));
			if (node) nodeId = node.id;
			else {
				const seg = sim.net.nearestSegment(cmd.at, 18, s => s.kind === kind);
				if (st.economy.cash < spec.stopCost) return fail('Insufficient funds.');
				if (seg) nodeId = splitSegment(st.network, seg.seg.id, seg.t).node;
				else if (cmd.mode === 'bus') return fail('Place bus stops on a road.');
				else {
					// Stations can come first: an underground station box that track snaps to later.
					if (sim.world.isWater(cmd.at)) return fail('Metro stations cannot be placed in water.');
					nodeId = addNode(st.network, cmd.at.x, cmd.at.z, GRADE_SPECS.tunnel.elevation);
				}
			}
			const n = st.network.nodes[nodeId]!;
			if (n.stop === cmd.mode) return fail('There is already a stop here.');
			if (cmd.mode === 'bus' && sim.net.segmentsAt(nodeId).some(sid => st.network.segments[sid]!.roadClass === 'highway')) {
				return fail('Bus stops cannot be placed on highways.');
			}
			if (st.economy.cash < spec.stopCost) return fail('Insufficient funds.');
			const pending = measureBefore(sim, { x: n.x, z: n.z });
			chargeConstruction(st, spec.stopCost);
			n.stop = cmd.mode;
			n.stopName = cmd.name || nextStopName(sim, cmd.mode);
			st.network.version++;
			const impactId = createImpact(sim, `${cmd.mode === 'bus' ? 'Bus stop' : 'Metro station'} ${n.stopName}`, pending, [], { kind: 'stop', node: nodeId }, { cost: spec.stopCost });
			return { ok: true, cost: spec.stopCost, created: [nodeId], impactId };
		}
		case 'removeStop': {
			const n = st.network.nodes[cmd.node];
			if (!n || !n.stop) return fail('No stop here.');
			n.stop = null;
			n.stopName = '';
			pruneOrphanNodes(st.network); // a stand-alone station box goes with its stop
			st.network.version++;
			return { ok: true };
		}
		case 'placeDepot': {
			// Snap to a nearby track node, else split the track where clicked (like stations).
			let node = sim.net.nearestNode(cmd.at, 12, n => sim.net.nodeHasKind(n.id, 'rail'));
			const along = node ? null : sim.net.nearestSegment(cmd.at, 20, s => s.kind === 'rail');
			if (!node && !along) return fail('Place depots on metro track (click on or next to the track).');
			if (!node && along && (along.t < 0.05 || along.t > 0.95)) node = st.network.nodes[along.t < 0.5 ? along.seg.a : along.seg.b]!;
			if (node?.depot) return fail('There is already a depot here.');
			if (st.economy.cash < DEPOT_COST) return fail('Insufficient funds.');
			if (!node) node = st.network.nodes[splitSegment(st.network, along!.seg.id, along!.t).node]!;
			chargeConstruction(st, DEPOT_COST);
			node.depot = true;
			st.network.version++;
			return { ok: true, cost: DEPOT_COST, created: [node.id] };
		}
		case 'createLine': {
			const cost = cmd.vehicles * TRANSIT_SPECS[cmd.mode].vehicleCost;
			if (st.economy.cash < cost) return fail(`Insufficient funds (vehicles cost ${fmt(cost)}).`);
			const first0 = st.network.nodes[cmd.stops[0]];
			const pending = measureBefore(sim, centroidOfStops(sim, cmd.stops) ?? (first0 ? { x: first0.x, z: first0.z } : { x: 0, z: 0 }));
			chargeConstruction(st, cost);
			const id = st.lines.length;
			st.lines.push({ id, name: cmd.name, mode: cmd.mode, color: cmd.color, stops: cmd.stops.slice(), circular: cmd.circular, vehicles: Math.max(0, Math.round(cmd.vehicles)) });
			sim.markLinesDirty();
			sim.ensureDerived();
			const p = sim.patterns.get(id);
			const impactId = createImpact(sim, `${cmd.mode === 'bus' ? 'Bus' : 'Metro'} line ${cmd.name}`, pending, [id], { kind: 'line' }, { cost });
			return { ok: true, cost, created: [id], impactId, error: p && !p.valid ? p.errors[0] : undefined };
		}
		case 'editLine': {
			const l = st.lines[cmd.line];
			if (!l) return fail('Line not found.');
			const extra = cmd.vehicles !== undefined ? Math.max(0, cmd.vehicles - l.vehicles) * TRANSIT_SPECS[l.mode].vehicleCost : 0;
			if (!chargeConstruction(st, extra)) return fail('Insufficient funds for extra vehicles.');
			if (cmd.name !== undefined) l.name = cmd.name;
			if (cmd.color !== undefined) l.color = cmd.color;
			if (cmd.stops !== undefined) l.stops = cmd.stops.slice();
			if (cmd.circular !== undefined) l.circular = cmd.circular;
			if (cmd.vehicles !== undefined) l.vehicles = Math.max(0, Math.round(cmd.vehicles));
			sim.markLinesDirty();
			return { ok: true, cost: extra };
		}
		case 'deleteLine': {
			if (!st.lines[cmd.line]) return fail('Line not found.');
			st.lines[cmd.line] = null;
			sim.markLinesDirty();
			return { ok: true };
		}
		case 'zone': {
			let changed = 0;
			for (const pid of cmd.parcels) {
				const p = st.world.parcels[pid];
				if (!p || p.water) continue;
				if (cmd.zone !== 'none' && !sim.parcelZonable[pid]) continue;
				const bid = st.parcelBuilding[pid];
				const b = bid >= 0 ? st.buildings[bid] : null;
				if (b ? b.origin !== 'grown' : cmd.zone !== 'none' && !sim.isFree(pid)) continue; // only open land and what grew on it
				st.zones[pid] = cmd.zone;
				changed++;
			}
			sim.parcelsVersion++;
			return changed ? { ok: true } : fail(cmd.zone === 'none' ? 'Nothing to dezone.' : 'No open land to zone here. Look for the green parcels beside a street, or demolish something first.');
		}
		case 'placeBuilding': {
			const spec = KIND_SPECS[cmd.kind];
			if (cmd.kind === 'solar') return placeSolar(sim, cmd.at);
			if (spec.cost <= 0) return fail('The city cannot build that itself.');
			const site = siteFor(sim, cmd.kind, cmd.at);
			if (typeof site === 'string') return fail(site);
			if (st.economy.cash < spec.cost) return fail(`Insufficient funds (needs ${fmt(spec.cost)}).`);
			const pending = measureBefore(sim, site);
			chargeConstruction(st, spec.cost);
			const b = addBuilding(sim, {
				kind: cmd.kind, origin: 'placed', ref: '', x: site.x, z: site.z, parcel: site.parcels[0], parcels: site.parcels,
				footprint: site.area, level: 1, capacity: capacityFor(cmd.kind, 1, site.area),
				rating: spec.rating, openAt: st.tick + spec.buildMonths * MINUTES_PER_DAY,
			});
			for (const id of site.parcels) st.zones[id] = 'none';
			sim.ensureDerived();
			const target = POWER_KINDS.has(cmd.kind) ? 'power' as const : WATER_KINDS.has(cmd.kind) ? 'water' as const : 'service' as const;
			const impactId = createImpact(sim, buildingTitle(b), pending, [], { kind: target, building: b.id }, { cost: spec.cost, opensAt: b.openAt });
			return { ok: true, cost: spec.cost, created: [b.id], impactId };
		}
		case 'placeHousing': {
			const h = HOUSING[cmd.project];
			if (!h) return fail('Unknown housing project.');
			const site = findSiteNear(st.world.parcels, sim.world.parcelsWithin(cmd.at, 60), id => sim.isFree(id) && !!sim.parcelZonable[id], cmd.at, h.siteM2);
			if (!site) return fail(noRoom(h.siteM2));
			if (st.economy.cash < h.cost) return fail(`Insufficient funds (needs ${fmt(h.cost)}).`);
			const pending = measureBefore(sim, site);
			chargeConstruction(st, h.cost);
			const b = addBuilding(sim, {
				kind: 'residential', origin: 'placed', ref: '', x: site.x, z: site.z, parcel: site.parcels[0], parcels: site.parcels,
				footprint: site.area, level: Math.min(KIND_SPECS.residential.maxLevel, Math.ceil(h.floors / 2)), capacity: h.people,
				homes: h.homes, floors: h.floors, openAt: st.tick + h.buildMonths * MINUTES_PER_DAY,
			});
			for (const id of site.parcels) st.zones[id] = 'none';
			sim.ensureDerived();
			const impactId = createImpact(sim, h.name, pending, [], { kind: 'housing', building: b.id }, { cost: h.cost, opensAt: b.openAt });
			return { ok: true, cost: h.cost, created: [b.id], impactId };
		}
		case 'demolishBuilding': {
			const b = st.buildings[cmd.building];
			if (!b) return fail('Building not found.');
			if (b.kind === 'substation' || b.kind === 'pumpStation') {
				if ((sim.byKind.get(b.kind) ?? []).length <= 1 && b.openAt <= st.tick) return fail('This is the only one left: the city cannot run without it.');
			}
			// Buying out owners: real buildings cost their market value, the city's own cost only the wrecking.
			const cost = b.origin === 'placed' || b.rating > 0 ? Math.round(b.footprint * 150) : Math.round(b.footprint * Math.max(1, b.level) * 1_500);
			if (!chargeConstruction(st, cost)) return fail(`Insufficient funds (buying it out costs ${fmt(cost)}).`);
			// Shops under flats go with the building.
			const under = b.ref ? st.buildings.filter(o => o && (o.ref === `${b.ref}:shops` || `${o.ref}:shops` === b.ref)).map(o => o!.id) : [];
			demolishBuilding(sim, cmd.building);
			for (const id of under) demolishBuilding(sim, id);
			return { ok: true, cost };
		}
		case 'setTax': {
			const t = TAXES[cmd.tax];
			const from = st.economy.taxRates[cmd.tax];
			const to = Math.max(t.min, Math.min(t.max, cmd.rate));
			if (Math.abs(to - from) < 1e-9) return { ok: true };
			const show = (v: number) => `${(v * 100).toFixed(cmd.tax === 'income' ? 1 : 2)}%`;
			policyReport(sim, `tax:${cmd.tax}`, t.name, show(from), show(to), () => { st.economy.taxRates[cmd.tax] = to; });
			return { ok: true };
		}
		case 'setPolicy': {
			const p = st.economy.policy;
			if (cmd.policy.congestionCharge !== undefined) {
				const to = Math.max(0, Math.min(POLICY.maxCongestionCharge, cmd.policy.congestionCharge));
				if (to !== p.congestionCharge) policyReport(sim, 'charge', 'Congestion charge', `€${p.congestionCharge}`, `€${to}`, () => { p.congestionCharge = to; });
			}
			if (cmd.policy.fareFactor !== undefined) {
				const to = Math.max(0, Math.min(POLICY.maxFareFactor, cmd.policy.fareFactor));
				if (to !== p.fareFactor) policyReport(sim, 'fares', 'Fares', `${Math.round(p.fareFactor * 100)}%`, `${Math.round(to * 100)}%`, () => { p.fareFactor = to; });
			}
			sim.transit.refresh(sim.patterns, st.flows, p.fareFactor);
			sim.router.invalidate();
			return { ok: true };
		}
		case 'keepPlaying':
			st.game.mode = 'sandbox';
			return { ok: true };
		case 'setFunding':
			st.economy.funding[cmd.category] = Math.max(0.5, Math.min(1.5, cmd.level));
			if (cmd.category === 'transit') sim.markLinesDirty();
			return { ok: true };
		case 'takeLoan':
			return takeLoan(st, cmd.amount) ? { ok: true } : fail(`The bank allows at most ${ECONOMY.maxLoans} loans at a time.`);
		case 'repayLoan':
			return repayLoan(st, cmd.loan) ? { ok: true } : fail('Not enough cash to repay this loan.');
	}
}

const POWER_KINDS: ReadonlySet<BuildingKind> = new Set(['solar', 'wind', 'gas', 'battery', 'substation']);
const WATER_KINDS: ReadonlySet<BuildingKind> = new Set(['waterworks', 'desalination', 'waterTower', 'pumpStation']);

function noRoom(m2: number): string {
	return `Not enough open land here: it needs about ${m2.toLocaleString('en-GB')} m² together. Try a green area on the map, or demolish something first.`;
}

/** Turbines may stand in the harbour, but not in each other's wind. */
export const TURBINE_SPACING_M = 120;

/** Where a building ordered at `at` would stand, or why it can't. */
function siteFor(sim: Simulation, kind: BuildingKind, at: Vec2): Site | string {
	const st = sim.state;
	const m2 = KIND_SPECS[kind].siteM2;
	if (kind === 'wind') {
		if (st.buildings.some(b => b && b.kind === 'wind' && Math.hypot(b.x - at.x, b.z - at.z) < TURBINE_SPACING_M)) return `Turbines need ${TURBINE_SPACING_M} m between them.`;
		const id = sim.world.nearestParcel(at, 20);
		const p = id >= 0 ? st.world.parcels[id] : null;
		if (p?.water && st.parcelBuilding[id] < 0) return { parcels: [id], x: p.x, z: p.z, area: p.area };
	}
	const site = findSiteNear(st.world.parcels, sim.world.parcelsWithin(at, 60), id => sim.isFree(id), at, m2);
	return site ?? noRoom(m2);
}

function placeSolar(sim: Simulation, at: Vec2): CommandResult {
	const st = sim.state;
	const spec = KIND_SPECS.solar;
	const roofs = solarRoofs(st.buildings, sim.buildingsNear(at, POWER.solarRadiusM).map(b => b.id), at, POWER.solarRadiusM, st.tick);
	if (roofs.roofM2 < 500) return fail('No roofs without panels here. Click among buildings.');
	const cost = Math.round((spec.cost * roofs.roofM2) / 1000);
	if (st.economy.cash < cost) return fail(`Insufficient funds (needs ${fmt(cost)}).`);
	const pending = measureBefore(sim, at);
	chargeConstruction(st, cost);
	const b = addBuilding(sim, {
		kind: 'solar', origin: 'placed', ref: '', x: at.x, z: at.z, parcel: -1, footprint: roofs.roofM2, level: 1, capacity: 0,
		rating: (spec.rating * roofs.roofM2) / 1000, openAt: st.tick + spec.buildMonths * MINUTES_PER_DAY,
	});
	sim.ensureDerived();
	const impactId = createImpact(sim, 'Rooftop solar', pending, [], { kind: 'power', building: b.id }, { cost, opensAt: b.openAt });
	return { ok: true, cost, created: [b.id], impactId };
}

/**
 * Change a rate and file a before/after report. Dragging a slider sends many
 * small steps: while the last report on the same rate is fresh, it is extended
 * instead of adding another.
 */
function policyReport(sim: Simulation, key: string, name: string, from: string, to: string, change: () => void): void {
	const st = sim.state;
	const last = st.telemetry.impacts[st.telemetry.impacts.length - 1];
	if (last && last.policyKey === key && st.tick - last.createdAt < 360) {
		change();
		last.label = `${name} ${last.policyFrom} → ${to}`;
		if (last.policyFrom === to) st.telemetry.impacts.pop(); // back where it started
		return;
	}
	const pending = measureBefore(sim, centreOfCity(sim));
	change();
	createImpact(sim, `${name} ${from} → ${to}`, pending, [], { kind: 'policy' });
	const r = st.telemetry.impacts[st.telemetry.impacts.length - 1];
	r.policyKey = key;
	r.policyFrom = from;
}

function centreOfCity(sim: Simulation): Vec2 {
	const b = sim.state.world.bounds;
	return { x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2 };
}

function nextStopName(sim: Simulation, mode: TransitMode): string {
	const n = sim.state.network.nodes.filter(x => x?.stop === mode).length + 1;
	return mode === 'bus' ? `B${n}` : `M${n}`;
}

function centroidOfStops(sim: Simulation, stops: number[]): Vec2 | null {
	let x = 0, z = 0, n = 0;
	for (const id of stops) {
		const node = sim.state.network.nodes[id];
		if (!node) continue;
		x += node.x; z += node.z; n++;
	}
	return n ? { x: x / n, z: z / n } : null;
}

function cap(s: string): string {
	return s.charAt(0).toUpperCase() + s.slice(1);
}

function fmt(v: number): string {
	return `€${Math.round(v).toLocaleString('en-GB')}`;
}

