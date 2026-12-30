import type { Building, Leg, SimState, Trip } from '../state';
import type { Mode, TripPurpose, Vec2 } from '../core/types';
import type { RoadGraph, CarTree } from './RoadGraph';
import type { TransitGraph, TransitTree } from './TransitGraph';
import type { LinePattern } from '../transit/lines';
import type { NetworkIndex } from '../network/Network';
import { EK_BOARD, EK_RIDE, EK_ALIGHT, EK_WALK } from './TransitGraph';
import { BEHAVIOUR, ROAD_SPECS } from '../config';
import { rand } from '../core/rng';

/**
 * Trip planner: car, walk and walk+transit options with a multinomial logit
 * mode choice on generalised cost.
 *
 * Shortest-path trees are cached per origin node for the current "epoch"
 * (network version × congestion hour × transit version). Results are a pure
 * function of state, so cache hits never change outcomes; this keeps the
 * simulation deterministic across save/load.
 */
export interface Access {
	node: number;
	d: number; // metres from building to node
}

const TREE_CACHE = 700;
/** Walking times depend only on the street network, so these trees survive the hourly refresh. */
const WALK_CACHE = 1200;

/** Tree arrays are recycled: a day of trips builds tens of thousands of trees. */
const spareCar: CarTree[] = [];
const spareTransit: TransitTree[] = [];
let scratchCar: CarTree | undefined;
let scratchTransit: TransitTree | undefined;

export class Router {
	private carTrees = new Map<number, CarTree>();
	private transitTrees = new Map<number, TransitTree>();
	private walkTrees = new Map<number, TransitTree>();

	readonly state: SimState;
	readonly roads: RoadGraph;
	readonly transit: TransitGraph;
	readonly patterns: ReadonlyMap<number, LinePattern>;
	readonly access: ReadonlyMap<number, Access>;

	constructor(
		state: SimState,
		roads: RoadGraph,
		transit: TransitGraph,
		patterns: ReadonlyMap<number, LinePattern>,
		access: ReadonlyMap<number, Access>,
	) {
		this.state = state;
		this.roads = roads;
		this.transit = transit;
		this.patterns = patterns;
		this.access = access;
	}

	/** Drop trees that depend on congestion and crowding (call when graph times change). */
	invalidate(): void {
		for (const t of this.carTrees.values()) if (spareCar.length < TREE_CACHE) spareCar.push(t);
		for (const t of this.transitTrees.values()) if (spareTransit.length < TREE_CACHE) spareTransit.push(t);
		this.carTrees.clear();
		this.transitTrees.clear();
	}

	walkTree(node: number): TransitTree {
		let t = this.walkTrees.get(node);
		if (!t) {
			t = this.transit.tree(node, BEHAVIOUR.maxWalkMin * BEHAVIOUR.walkWeight, true);
			if (this.walkTrees.size >= WALK_CACHE) this.walkTrees.delete(this.walkTrees.keys().next().value!);
			this.walkTrees.set(node, t);
		}
		return t;
	}

	/** Walk-only minutes between buildings: along streets when both have access, else short straight hops. */
	private walkOption(ob: Building, db: Building, oa: Access | undefined, da: Access | undefined): { minutes: number; nodes: number[] } | null {
		if (oa && da) {
			const wt = this.walkTree(oa.node);
			const t = wt.real[da.node];
			if (!isFinite(t)) return null;
			const minutes = t + (oa.d + da.d) / BEHAVIOUR.walkSpeedMPerMin;
			if (minutes > BEHAVIOUR.maxWalkMin) return null;
			const edges = this.transit.treeEdges(wt, da.node) ?? [];
			const nodes = [oa.node, ...edges.map(e => this.transit.to[e])];
			return { minutes, nodes };
		}
		const straight = walkMinutes(ob, db);
		return straight <= 8 ? { minutes: straight, nodes: [] } : null;
	}

	carTree(node: number): CarTree {
		let t = this.carTrees.get(node);
		if (!t) {
			t = this.roads.tree(node, undefined, evict(this.carTrees) ?? spareCar.pop());
			this.carTrees.set(node, t);
		}
		return t;
	}

	transitTree(node: number): TransitTree {
		let t = this.transitTrees.get(node);
		if (!t) {
			t = this.transit.tree(node, undefined, false, evict(this.transitTrees) ?? spareTransit.pop());
			this.transitTrees.set(node, t);
		}
		return t;
	}

	/**
	 * Tree that is only guaranteed correct at `target`: for a single trip, stopping
	 * there costs about half a full tree. Overwritten by the next call.
	 */
	private carTreeTo(node: number, target: number): CarTree {
		return this.carTrees.get(node) ?? (scratchCar = this.roads.tree(node, undefined, scratchCar, target));
	}

	private transitTreeTo(node: number, target: number): TransitTree {
		return this.transitTrees.get(node) ?? (scratchTransit = this.transit.tree(node, undefined, false, scratchTransit, target));
	}

	/**
	 * Generalised cost (minutes) of the best mode between two buildings, used
	 * for destination/job choice. Deterministic, no RNG.
	 */
	bestCost(origin: number, dest: number, car: boolean): number {
		const oa = this.access.get(origin), da = this.access.get(dest);
		const ob = this.state.buildings[origin]!, db = this.state.buildings[dest]!;
		const w = this.walkOption(ob, db, oa, da);
		let best = w ? w.minutes * BEHAVIOUR.walkWeight : Infinity;
		if (!oa || !da) return best;
		const accessWalk = (oa.d + da.d) / BEHAVIOUR.walkSpeedMPerMin;
		if (car) {
			const t = this.carTree(oa.node).dist[da.node];
			if (isFinite(t)) best = Math.min(best, carGen(t + accessWalk, this.carKmGuess(ob, db), this.charge));
		}
		const tt = this.transitTree(oa.node);
		const g = tt.gen[da.node];
		if (isFinite(g)) best = Math.min(best, g + accessWalk * BEHAVIOUR.walkWeight);
		return best;
	}

	/**
	 * Generalised cost of each mode between two buildings, and which lines the
	 * best transit route rides. For diagnostics ("why does nobody ride this line?").
	 */
	modeCosts(origin: number, dest: number, car: boolean): { walk: number; car: number; transit: number; transitLines: number[] } {
		const out = { walk: Infinity, car: Infinity, transit: Infinity, transitLines: [] as number[] };
		const ob = this.state.buildings[origin], db = this.state.buildings[dest];
		if (!ob || !db) return out;
		const oa = this.access.get(origin), da = this.access.get(dest);
		const w = this.walkOption(ob, db, oa, da);
		if (w) out.walk = w.minutes * BEHAVIOUR.walkWeight;
		if (!oa || !da) return out;
		const accessWalk = (oa.d + da.d) / BEHAVIOUR.walkSpeedMPerMin;
		if (car && oa.node !== da.node) {
			const t = this.carTree(oa.node).dist[da.node];
			if (isFinite(t)) out.car = carGen(BEHAVIOUR.carAccessMin + t + BEHAVIOUR.carParkingMin + accessWalk, this.carKmGuess(ob, db), this.charge);
		}
		const tt = this.transitTree(oa.node);
		const g = tt.gen[da.node];
		if (isFinite(g) && tt.boards[da.node] > 0) {
			out.transit = g + accessWalk * BEHAVIOUR.walkWeight;
			const edges = this.transit.treeEdges(tt, da.node) ?? [];
			out.transitLines = [...new Set(edges.filter(e => this.transit.kind[e] === EK_RIDE).map(e => this.transit.line[e]))];
		}
		return out;
	}

	private get charge(): number {
		return this.state.economy.policy.congestionCharge;
	}

	private carKmGuess(a: Building, b: Building): number {
		return (Math.hypot(a.x - b.x, a.z - b.z) * 1.25) / 1000;
	}

	/**
	 * Plan a person trip. Returns null if the destination is unreachable by
	 * any mode (the caller records this as a failed trip).
	 */
	planPersonTrip(origin: number, dest: number, purpose: TripPurpose, car: boolean, now: number, person: number): Trip | null {
		const st = this.state;
		const ob = st.buildings[origin], db = st.buildings[dest];
		if (!ob || !db) return null;
		const oa = this.access.get(origin), da = this.access.get(dest);
		const opts: { mode: Mode; gen: number; build: () => { legs: Leg[]; bottleneck: [number, number] } }[] = [];

		// Walk (along streets)
		const w = this.walkOption(ob, db, oa, da);
		if (w) {
			opts.push({
				mode: 'walk', gen: w.minutes * BEHAVIOUR.walkWeight,
				build: () => {
					if (w.nodes.length < 2 || !oa || !da) {
						return { legs: [walkLeg([], { x: ob.x, z: ob.z }, { x: db.x, z: db.z }, now, now + w.minutes)], bottleneck: [-1, 0] as [number, number] };
					}
					const a = oa.d / BEHAVIOUR.walkSpeedMPerMin;
					const b = da.d / BEHAVIOUR.walkSpeedMPerMin;
					const mid = w.minutes - a - b;
					return {
						legs: [
							walkLeg([], { x: ob.x, z: ob.z }, nodePos(st, oa.node), now, now + a),
							walkLeg(w.nodes, null, null, now + a, now + a + mid),
							walkLeg([], nodePos(st, da.node), { x: db.x, z: db.z }, now + a + mid, now + w.minutes),
						],
						bottleneck: [-1, 0] as [number, number],
					};
				},
			});
		}

		if (oa && da) {
			const accessA = oa.d / BEHAVIOUR.walkSpeedMPerMin;
			const accessB = da.d / BEHAVIOUR.walkSpeedMPerMin;

			// Car
			if (car && oa.node !== da.node) {
				const tree = this.carTreeTo(oa.node, da.node);
				const t = tree.dist[da.node];
				if (isFinite(t)) {
					const edges = this.roads.treePath(tree, da.node)!;
					let km = 0;
					for (const e of edges) km += this.roads.lengthM[e] / 1000;
					const total = BEHAVIOUR.carAccessMin + t + BEHAVIOUR.carParkingMin + accessA + accessB;
					opts.push({
						mode: 'car', gen: carGen(total, km, this.charge),
						build: () => this.buildCarLegs(edges, ob, db, oa, da, now),
					});
				}
			}

			// Walk + transit (only counted as transit if it actually boards)
			const tt = this.transitTreeTo(oa.node, da.node);
			const g = tt.gen[da.node];
			if (isFinite(g) && tt.boards[da.node] > 0) {
				const edges = this.transit.treeEdges(tt, da.node)!;
				const hasMetro = edges.some(e => this.transit.kind[e] === EK_RIDE && this.patterns.get(this.transit.line[e])?.mode === 'metro');
				opts.push({
					mode: hasMetro ? 'metro' : 'bus',
					gen: g + (accessA + accessB) * BEHAVIOUR.walkWeight,
					build: () => this.buildTransitLegs(edges, ob, db, now, accessA),
				});
			}
		}

		if (opts.length === 0) return null;

		// Multinomial logit
		let minGen = Infinity;
		for (const o of opts) minGen = Math.min(minGen, o.gen);
		const weights = opts.map(o => Math.exp(-BEHAVIOUR.logitTheta * (o.gen - minGen)));
		let total = 0;
		for (const x of weights) total += x;
		let r = rand(st.rng) * total;
		let pick = opts.length - 1;
		for (let i = 0; i < opts.length; i++) {
			if (r < weights[i]) { pick = i; break; }
			r -= weights[i];
		}
		const chosen = opts[pick];
		const { legs, bottleneck } = chosen.build();
		const arrive = legs.length ? legs[legs.length - 1].t1 : now;
		return {
			id: -1, person, purpose, mode: chosen.mode, origin, dest,
			depart: now, arrive, legs,
			bottleneckSeg: bottleneck[0], bottleneckVC: bottleneck[1], genCost: chosen.gen,
		};
	}

	/** Freight / service vehicle trip (always by road). */
	planVehicleTrip(origin: number, dest: number, purpose: TripPurpose, now: number): Trip | null {
		const st = this.state;
		const oa = this.access.get(origin), da = this.access.get(dest);
		const ob = st.buildings[origin], db = st.buildings[dest];
		if (!oa || !da || !ob || !db || oa.node === da.node) return null;
		const tree = this.carTreeTo(oa.node, da.node);
		if (!isFinite(tree.dist[da.node])) return null;
		const edges = this.roads.treePath(tree, da.node)!;
		const { legs, bottleneck } = this.buildCarLegs(edges, ob, db, oa, da, now, true);
		return {
			id: -1, person: -1, purpose, mode: 'car', origin, dest, depart: now,
			arrive: legs[legs.length - 1].t1, legs,
			bottleneckSeg: bottleneck[0], bottleneckVC: bottleneck[1], genCost: tree.dist[da.node],
		};
	}

	private buildCarLegs(edges: number[], ob: Building, db: Building, oa: Access, da: Access, now: number, vehicleOnly = false): { legs: Leg[]; bottleneck: [number, number] } {
		const legs: Leg[] = [];
		let t = now;
		if (!vehicleOnly) {
			const a = oa.d / BEHAVIOUR.walkSpeedMPerMin + BEHAVIOUR.carAccessMin;
			legs.push(walkLeg([], { x: ob.x, z: ob.z }, nodePos(this.state, oa.node), t, t + a));
			t += a;
		}
		const nodes = [oa.node];
		let worst: [number, number] = [-1, 0];
		const t0 = t;
		for (const e of edges) {
			nodes.push(this.roads.to[e]);
			t += this.roads.time[e];
			if (this.roads.vc[e] > worst[1]) worst = [this.roads.seg[e], this.roads.vc[e]];
		}
		legs.push({ mode: 'car', nodes, line: -1, fromIdx: -1, toIdx: -1, t0, t1: t, from: null, to: null });
		if (!vehicleOnly) {
			const b = da.d / BEHAVIOUR.walkSpeedMPerMin + BEHAVIOUR.carParkingMin;
			legs.push(walkLeg([], nodePos(this.state, da.node), { x: db.x, z: db.z }, t, t + b));
		}
		return { legs, bottleneck: worst };
	}

	private buildTransitLegs(edges: number[], ob: Building, db: Building, now: number, accessA: number): { legs: Leg[]; bottleneck: [number, number] } {
		const g = this.transit;
		const st = this.state;
		const legs: Leg[] = [];
		let t = now;
		const origin = edges.length ? g.src[edges[0]] : -1;
		legs.push(walkLeg([], { x: ob.x, z: ob.z }, nodePos(st, origin), t, t + accessA));
		t += accessA;

		let walkNodes: number[] = [origin];
		let walkStart = t;
		let ride: Leg | null = null;
		let worst: [number, number] = [-1, 0];
		for (const e of edges) {
			const k = g.kind[e];
			if (k === EK_WALK) {
				t += g.real[e];
				walkNodes.push(g.to[e]);
			} else if (k === EK_BOARD) {
				if (walkNodes.length > 1) legs.push({ mode: 'walk', nodes: walkNodes, line: -1, fromIdx: -1, toIdx: -1, t0: walkStart, t1: t, from: null, to: null });
				t += g.real[e]; // wait at the stop
				const p = this.patterns.get(g.line[e])!;
				ride = { mode: p.mode, nodes: [], line: g.line[e], fromIdx: g.idx[e], toIdx: g.idx[e], t0: t, t1: t, from: null, to: null };
			} else if (k === EK_RIDE && ride) {
				t += g.real[e];
				ride.toIdx = (g.idx[e] + 1) % this.patterns.get(ride.line)!.stops.length;
				const p = this.patterns.get(ride.line)!;
				const lf = p.capacityPerHour > 0 ? (st.flows.ride[`${ride.line}:${g.idx[e]}`] ?? 0) / p.capacityPerHour : 0;
				if (lf > worst[1]) worst = [-1, lf];
			} else if (k === EK_ALIGHT && ride) {
				ride.t1 = t;
				legs.push(ride);
				ride = null;
				walkNodes = [g.to[e]];
				walkStart = t;
			}
		}
		if (walkNodes.length > 1) legs.push({ mode: 'walk', nodes: walkNodes, line: -1, fromIdx: -1, toIdx: -1, t0: walkStart, t1: t, from: null, to: null });
		const last = walkNodes[walkNodes.length - 1];
		const accessB = this.access.get(db.id)?.d ?? 0;
		const b = accessB / BEHAVIOUR.walkSpeedMPerMin;
		legs.push(walkLeg([], nodePos(st, last), { x: db.x, z: db.z }, t, t + b));
		return { legs, bottleneck: worst };
	}
}

/** Oldest tree out when the cache is full; its arrays are reused for the next one. */
function evict<T>(cache: Map<number, T>): T | undefined {
	if (cache.size < TREE_CACHE) return undefined;
	const k = cache.keys().next().value!;
	const t = cache.get(k);
	cache.delete(k);
	return t;
}

export function walkMinutes(a: { x: number; z: number }, b: { x: number; z: number }): number {
	return (Math.hypot(a.x - b.x, a.z - b.z) * BEHAVIOUR.walkDetour) / BEHAVIOUR.walkSpeedMPerMin;
}

export function carGen(minutes: number, km: number, congestionCharge = 0): number {
	return minutes + (km * BEHAVIOUR.carCostPerKm + BEHAVIOUR.carParkingCharge + congestionCharge * BEHAVIOUR.chargePerception) / BEHAVIOUR.valueOfTimePerMin;
}

function walkLeg(nodes: number[], from: Vec2 | null, to: Vec2 | null, t0: number, t1: number): Leg {
	return { mode: 'walk', nodes, line: -1, fromIdx: -1, toIdx: -1, t0, t1, from, to };
}

function nodePos(st: SimState, id: number): Vec2 {
	const n = st.network.nodes[id];
	return n ? { x: n.x, z: n.z } : { x: 0, z: 0 };
}

/** Nearest walkable road node for a building (or null if none in range). */
export function computeAccess(st: SimState, index: NetworkIndex, b: Building): Access | null {
	const n = index.nearestNode(b, BEHAVIOUR.buildingAccessRadiusM, node => {
		for (const sid of index.segmentsAt(node.id)) {
			const s = st.network.segments[sid];
			if (s && s.kind === 'road' && ROAD_SPECS[s.roadClass].walkable && s.grade === 'ground') return true;
		}
		return false;
	});
	return n ? { node: n.id, d: Math.hypot(n.x - b.x, n.z - b.z) } : null;
}
