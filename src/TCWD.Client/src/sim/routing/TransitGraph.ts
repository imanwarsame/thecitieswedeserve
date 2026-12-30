import type { FlowState, NetworkState } from '../state';
import type { NetworkIndex } from '../network/Network';
import type { LinePattern } from '../transit/lines';
import { BEHAVIOUR, ROAD_SPECS, TRANSIT_SPECS } from '../config';
import { NodeHeap } from '../core/NodeHeap';

const heap = new NodeHeap(); // one search at a time

/**
 * Walk + transit graph for generalised-cost routing.
 *
 * Nodes 0..N-1 are network nodes (pedestrians walk along walkable roads and
 * from metro stations to nearby streets). Nodes N.. are virtual "on board line
 * L at pattern position k" nodes. Edge kinds:
 *   walk   – along a road segment or a station access link
 *   board  – stop node → on-board node (expected wait + boarding penalty + fare)
 *   ride   – on-board k → on-board k+1 (in-vehicle time × crowding)
 *   alight – on-board node → stop node
 *
 * Generalised cost is in "equivalent minutes". Every boarding pays the
 * boarding penalty, so transfers are penalised naturally.
 */
export const EK_WALK = 0, EK_BOARD = 1, EK_RIDE = 2, EK_ALIGHT = 3;

export class TransitGraph {
	readonly baseCount: number;
	readonly nodeCount: number;
	readonly offsets: Int32Array;
	readonly to: Int32Array;
	readonly src: Int32Array;
	readonly kind: Uint8Array;
	readonly gen: Float64Array;
	readonly real: Float64Array;
	readonly line: Int32Array; // board/ride/alight: line id; walk: segment id or -1
	readonly idx: Int32Array; // pattern index for board/ride/alight
	/** virtual node id for (line, idx) */
	readonly onboard = new Map<string, number>();
	readonly virtualInfo: { line: number; idx: number; stop: number }[] = [];

	constructor(
		net: NetworkState,
		index: NetworkIndex,
		patterns: ReadonlyMap<number, LinePattern>,
		flows: FlowState,
		fareFactor = 1,
	) {
		this.baseCount = net.nodes.length;
		type E = { from: number; to: number; kind: number; gen: number; real: number; line: number; idx: number };
		const edges: E[] = [];
		const ww = BEHAVIOUR.walkWeight;
		const speed = BEHAVIOUR.walkSpeedMPerMin;

		// Walk edges along walkable road segments
		for (const s of net.segments) {
			if (!s || s.kind !== 'road' || !ROAD_SPECS[s.roadClass].walkable) continue;
			const real = s.length / speed;
			edges.push({ from: s.a, to: s.b, kind: EK_WALK, gen: real * ww, real, line: s.id, idx: -1 });
			edges.push({ from: s.b, to: s.a, kind: EK_WALK, gen: real * ww, real, line: s.id, idx: -1 });
		}
		// Station access links (metro stations sit on rail nodes)
		for (const n of net.nodes) {
			if (!n || n.stop !== 'metro') continue;
			const near = index.nodesWithin(n, BEHAVIOUR.stationAccessRadiusM, o => o.id !== n.id && index.nodeHasKind(o.id, 'road'))
				.map(o => ({ o, d: Math.hypot(o.x - n.x, o.z - n.z) }))
				.sort((a, b) => a.d - b.d || a.o.id - b.o.id)
				.slice(0, 4);
			for (const { o, d } of near) {
				const real = (d * 1.25 + Math.abs(n.y - o.y) * 3) / speed + 0.5; // stairs/escalators
				edges.push({ from: n.id, to: o.id, kind: EK_WALK, gen: real * ww, real, line: -1, idx: -1 });
				edges.push({ from: o.id, to: n.id, kind: EK_WALK, gen: real * ww, real, line: -1, idx: -1 });
			}
		}

		// Transit
		let vid = this.baseCount;
		const lineIds = [...patterns.keys()].sort((a, b) => a - b);
		for (const lid of lineIds) {
			const p = patterns.get(lid)!;
			if (!p.valid || !isFinite(p.headwayMin)) continue;
			const m = p.stops.length;
			const firstV = vid;
			for (let k = 0; k < m; k++) {
				this.onboard.set(`${lid}:${k}`, vid);
				this.virtualInfo.push({ line: lid, idx: k, stop: p.stops[k] });
				vid++;
			}
			for (let k = 0; k < m; k++) {
				const v = firstV + k;
				const stop = p.stops[k];
				// Board and ride costs depend on crowding: filled in by refresh().
				edges.push({ from: stop, to: v, kind: EK_BOARD, gen: 0, real: 0, line: lid, idx: k });
				edges.push({ from: v, to: stop, kind: EK_ALIGHT, gen: 0, real: 0, line: lid, idx: k });
				edges.push({ from: v, to: firstV + ((k + 1) % m), kind: EK_RIDE, gen: 0, real: 0, line: lid, idx: k });
			}
		}
		this.nodeCount = vid;

		edges.sort((x, y) => x.from - y.from || x.kind - y.kind || x.to - y.to);
		const n = edges.length;
		this.offsets = new Int32Array(this.nodeCount + 1);
		this.to = new Int32Array(n);
		this.src = new Int32Array(n);
		this.kind = new Uint8Array(n);
		this.gen = new Float64Array(n);
		this.real = new Float64Array(n);
		this.line = new Int32Array(n);
		this.idx = new Int32Array(n);
		for (const e of edges) this.offsets[e.from + 1]++;
		for (let i = 0; i < this.nodeCount; i++) this.offsets[i + 1] += this.offsets[i];
		edges.forEach((e, i) => {
			this.to[i] = e.to; this.src[i] = e.from; this.kind[i] = e.kind;
			this.gen[i] = e.gen; this.real[i] = e.real;
			this.line[i] = e.line; this.idx[i] = e.idx;
		});
		this.refresh(patterns, flows, fareFactor);
	}

	/** Update waiting and crowding costs from the latest flows and fare policy; the graph's shape is untouched. */
	refresh(patterns: ReadonlyMap<number, LinePattern>, flows: FlowState, fareFactor: number): void {
		for (let e = 0; e < this.to.length; e++) {
			const kind = this.kind[e];
			if (kind !== EK_BOARD && kind !== EK_RIDE) continue;
			const lid = this.line[e], k = this.idx[e];
			const p = patterns.get(lid)!;
			const spec = TRANSIT_SPECS[p.mode];
			const load = p.capacityPerHour > 0 ? (flows.ride[`${lid}:${k}`] ?? 0) / p.capacityPerHour : 0;
			if (kind === EK_RIDE) {
				const ride = p.legs[k].rideMin;
				this.real[e] = ride;
				this.gen[e] = ride * (1 + Math.max(0, load - 0.7) * 1.2);
				continue;
			}
			const denied = load > 1 ? Math.min(30, p.headwayMin * (load - 1) * 1.5) : 0;
			const stopLoad = (flows.stopUse[p.stops[k]] ?? 0) / spec.stopCapacityPerHour;
			const platformDelay = stopLoad > 1 ? Math.min(10, (stopLoad - 1) * 6) : 0;
			const wait = Math.min(20, p.headwayMin / 2) + denied + platformDelay;
			const fareCost = (spec.fare * fareFactor * BEHAVIOUR.farePerception) / BEHAVIOUR.valueOfTimePerMin;
			this.real[e] = wait;
			this.gen[e] = wait * BEHAVIOUR.waitWeight + BEHAVIOUR.boardingPenaltyMin + fareCost;
		}
	}

	/** One-to-all on generalised cost; also tracks real minutes and boardings. `reuse` recycles an old tree's arrays; `target` stops once that node is settled. */
	tree(origin: number, maxGen = BEHAVIOUR.maxTripGenMin * 1.6, walkOnly = false, reuse?: TransitTree, target = -1): TransitTree {
		const N = this.nodeCount;
		const out = reuse && reuse.gen.length === N ? reuse : {
			origin, gen: new Float64Array(N), real: new Float64Array(N), boards: new Uint8Array(N), prevEdge: new Int32Array(N),
		};
		out.origin = origin;
		const { gen, real, boards, prevEdge } = out;
		const { offsets, to, kind, gen: eGen, real: eReal } = this;
		gen.fill(Infinity);
		real.fill(Infinity);
		boards.fill(0);
		prevEdge.fill(-1);
		heap.clear();
		gen[origin] = 0;
		real[origin] = 0;
		heap.push(0, origin);
		while (heap.size) {
			const u = heap.pop();
			const d = heap.priority;
			if (d > gen[u]) continue;
			if (d > maxGen || u === target) break;
			for (let e = offsets[u], end = offsets[u + 1]; e < end; e++) {
				const k = kind[e];
				if (walkOnly && k !== EK_WALK) continue;
				const v = to[e];
				const nd = d + eGen[e];
				if (nd < gen[v]) {
					gen[v] = nd;
					real[v] = real[u] + eReal[e];
					boards[v] = boards[u] + (k === EK_BOARD ? 1 : 0);
					prevEdge[v] = e;
					heap.push(nd, v);
				}
			}
		}
		return out;
	}

	treeEdges(tree: TransitTree, target: number): number[] | null {
		if (target === tree.origin) return [];
		if (tree.prevEdge[target] < 0) return null;
		const out: number[] = [];
		let v = target;
		let guard = 0;
		while (v !== tree.origin && guard++ < 200_000) {
			const e = tree.prevEdge[v];
			if (e < 0) return null;
			out.push(e);
			v = this.src[e];
		}
		return out.reverse();
	}
}

export interface TransitTree {
	origin: number;
	gen: Float64Array;
	real: Float64Array;
	boards: Uint8Array;
	prevEdge: Int32Array;
}
