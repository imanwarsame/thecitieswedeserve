import type { Simulation } from './Simulation';
import type { BudgetCategory, BuildingKind, RoadClass, TaxSector, TransitMode, Vec2, ZoneType } from './core/types';
import type { PathRequest } from './network/planner';
import { planPath, applyPlan } from './network/planner';
import { removeSegment, pruneOrphanNodes, splitSegment, segmentCost, addNode } from './network/Network';
import { chargeConstruction, takeLoan, repayLoan } from './economy/economy';
import { addBuilding, capacityFor, demolishBuilding } from './land/growth';
import { createImpact, measureBefore } from './telemetry/telemetry';
import { DEPOT_COST, ECONOMY, GRADE_SPECS, KIND_SPECS, ROAD_SPECS, TRANSIT_SPECS } from './config';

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
	| { type: 'placeHousing'; parcel: number; floors: number }
	| { type: 'demolishBuilding'; building: number }
	| { type: 'setTax'; sector: TaxSector; rate: number }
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
			const impactId = createImpact(sim, label, pending, [], { kind: cmd.req.kind === 'rail' ? 'track' : 'road', segs: created });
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
			const cost = Math.max(0, Math.round((after - before) * 0.8)) + (cmd.busLane && !s.busLane ? Math.round(s.length * 15) : 0);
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
			const impactId = createImpact(sim, `${cmd.mode === 'bus' ? 'Bus stop' : 'Metro station'} ${n.stopName}`, pending, [], { kind: 'stop', node: nodeId });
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
			const impactId = createImpact(sim, `${cmd.mode === 'bus' ? 'Bus' : 'Metro'} line ${cmd.name}`, pending, [id], { kind: 'line' });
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
				if (b && b.origin !== 'grown') continue; // can't rezone under placed/baseline buildings
				st.zones[pid] = cmd.zone;
				changed++;
			}
			sim.parcelsVersion++;
			return changed ? { ok: true } : fail(cmd.zone === 'none' ? 'Nothing to dezone.' : 'Zone next to a local, collector or arterial road.');
		}
		case 'placeBuilding': {
			const spec = KIND_SPECS[cmd.kind];
			const parcel = sim.world.nearestParcel(cmd.at, 30);
			if (parcel >= 0 && st.world.parcels[parcel].water && cmd.kind !== 'wind') return fail('Cannot build on water.');
			if (parcel >= 0 && st.parcelBuilding[parcel] >= 0) return fail('Parcel is occupied.');
			if (st.economy.cash < spec.cost) return fail(`Insufficient funds (needs ${fmt(spec.cost)}).`);
			const p = parcel >= 0 ? st.world.parcels[parcel] : null;
			const pending = measureBefore(sim, p ? { x: p.x, z: p.z } : cmd.at);
			chargeConstruction(st, spec.cost);
			const b = addBuilding(sim, {
				kind: cmd.kind, origin: 'placed', ref: '',
				x: p ? p.x : cmd.at.x, z: p ? p.z : cmd.at.z, parcel,
				footprint: p ? p.area : 200, level: 1, capacity: capacityFor(cmd.kind, 1, p ? p.area : 200),
			});
			if (parcel >= 0) st.zones[parcel] = 'none';
			sim.ensureDerived();
			const impactId = cmd.kind === 'school' || cmd.kind === 'leisure' || cmd.kind === 'park' ? createImpact(sim, cap(cmd.kind), pending, [], { kind: 'service', building: b.id }) : undefined;
			return { ok: true, cost: spec.cost, created: [b.id], impactId };
		}
		case 'placeHousing': {
			const p = st.world.parcels[cmd.parcel];
			if (!p || p.water) return fail('Cannot build here.');
			const existing = st.parcelBuilding[cmd.parcel];
			const cost = 6_000 * cmd.floors;
			if (existing >= 0) {
				const b = st.buildings[existing]!;
				if (b.kind !== 'residential') return fail('Parcel is occupied.');
				if (!chargeConstruction(st, cost)) return fail('Insufficient funds.');
				b.level = Math.max(1, cmd.floors);
				b.capacity = capacityFor('residential', b.level, b.footprint);
				sim.markBuildingsDirty();
				return { ok: true, cost, created: [b.id] };
			}
			if (!chargeConstruction(st, cost)) return fail('Insufficient funds.');
			const b = addBuilding(sim, {
				kind: 'residential', origin: 'placed', ref: `housing-cell:${cmd.parcel}`, x: p.x, z: p.z, parcel: cmd.parcel,
				footprint: p.area, level: Math.max(1, cmd.floors), capacity: capacityFor('residential', Math.max(1, cmd.floors), p.area),
			});
			return { ok: true, cost, created: [b.id] };
		}
		case 'demolishBuilding': {
			if (!st.buildings[cmd.building]) return fail('Building not found.');
			demolishBuilding(sim, cmd.building);
			return { ok: true };
		}
		case 'setTax':
			st.economy.taxRates[cmd.sector] = Math.max(ECONOMY.minTax, Math.min(ECONOMY.maxTax, cmd.rate));
			return { ok: true };
		case 'setFunding':
			st.economy.funding[cmd.category] = Math.max(0.5, Math.min(1.5, cmd.level));
			st.economy.daysNegative = 0;
			if (cmd.category === 'transit') sim.markLinesDirty();
			return { ok: true };
		case 'takeLoan':
			return takeLoan(st, cmd.amount) ? { ok: true } : fail(`At most ${ECONOMY.maxLoans} loans.`);
		case 'repayLoan':
			return repayLoan(st, cmd.loan) ? { ok: true } : fail('Not enough cash to repay this loan.');
	}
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
	return `¤${Math.round(v).toLocaleString('en-GB')}`;
}

