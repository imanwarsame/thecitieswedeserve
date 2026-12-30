import type { FlowState, NetworkState } from '../state';
import type { NetworkIndex } from '../network/Network';
import { segmentCapacity, segmentFreeFlowMin } from '../network/Network';
import { BEHAVIOUR, conditionSpeedFactor } from '../config';
import { NodeHeap } from '../core/NodeHeap';

const heap = new NodeHeap(); // one search at a time

/**
 * Directed car graph in CSR form, rebuilt when the network version changes.
 * Edge travel times are refreshed every simulated hour from smoothed flows
 * using the BPR volume-delay function:  t = t0 · (1 + α (v/c)^β).
 */
export class RoadGraph {
	readonly nodeCount: number;
	readonly offsets: Int32Array;
	readonly to: Int32Array;
	readonly src: Int32Array;
	readonly seg: Int32Array;
	readonly dir: Uint8Array; // 0 = a→b, 1 = b→a
	readonly t0: Float64Array;
	readonly cap: Float64Array;
	readonly time: Float64Array;
	readonly vc: Float64Array;
	readonly lengthM: Float64Array;
	/** Junction delay applied when *entering* the node (degree ≥ 3). */
	private readonly nodeDelay: Float64Array;

	readonly net: NetworkState;

	constructor(net: NetworkState, index: NetworkIndex) {
		this.net = net;
		this.nodeCount = net.nodes.length;
		const edges: { from: number; to: number; seg: number; dir: number }[] = [];
		for (const s of net.segments) {
			if (!s || s.kind !== 'road') continue;
			edges.push({ from: s.a, to: s.b, seg: s.id, dir: 0 });
			if (!s.oneWay) edges.push({ from: s.b, to: s.a, seg: s.id, dir: 1 });
		}
		edges.sort((x, y) => x.from - y.from || x.seg - y.seg || x.dir - y.dir);
		const m = edges.length;
		this.offsets = new Int32Array(this.nodeCount + 1);
		this.to = new Int32Array(m);
		this.src = new Int32Array(m);
		this.seg = new Int32Array(m);
		this.dir = new Uint8Array(m);
		this.t0 = new Float64Array(m);
		this.cap = new Float64Array(m);
		this.time = new Float64Array(m);
		this.vc = new Float64Array(m);
		this.lengthM = new Float64Array(m);
		for (const e of edges) this.offsets[e.from + 1]++;
		for (let i = 0; i < this.nodeCount; i++) this.offsets[i + 1] += this.offsets[i];
		edges.forEach((e, i) => {
			const s = net.segments[e.seg]!;
			this.to[i] = e.to;
			this.src[i] = e.from;
			this.seg[i] = e.seg;
			this.dir[i] = e.dir;
			this.t0[i] = segmentFreeFlowMin(s);
			this.cap[i] = segmentCapacity(s);
			this.time[i] = this.t0[i];
			this.lengthM[i] = s.length;
		});
		this.nodeDelay = new Float64Array(this.nodeCount);
		for (const n of net.nodes) {
			if (!n) continue;
			let deg = 0;
			for (const sid of index.segmentsAt(n.id)) if (net.segments[sid]?.kind === 'road') deg++;
			this.nodeDelay[n.id] = deg >= 3 ? BEHAVIOUR.junctionDelayMin * (deg - 1) : 0;
		}
	}

	get edgeCount(): number {
		return this.to.length;
	}

	/** Refresh edge times from smoothed flows (+ background bus volume per segment). */
	updateTimes(flows: FlowState, busPceBySeg: Map<number, number>): void {
		for (let e = 0; e < this.edgeCount; e++) {
			const sid = this.seg[e];
			const s = this.net.segments[sid]!;
			const vol = (this.dir[e] === 0 ? flows.volAB[sid] : flows.volBA[sid]) ?? 0;
			const bus = s.busLane ? 0 : (busPceBySeg.get(sid) ?? 0) / (s.oneWay ? 1 : 2);
			const x = (vol + bus) / this.cap[e];
			this.vc[e] = x;
			const free = this.t0[e] / conditionSpeedFactor(s.condition);
			this.time[e] = free * (1 + BEHAVIOUR.bprAlpha * Math.pow(x, BEHAVIOUR.bprBeta)) + this.nodeDelay[this.to[e]];
		}
	}

	/** Free-flow time for bus-lane segments, congested otherwise. */
	edgeTimeForBus(e: number): number {
		const s = this.net.segments[this.seg[e]]!;
		return s.busLane ? this.t0[e] / conditionSpeedFactor(s.condition) + this.nodeDelay[this.to[e]] : this.time[e];
	}

	/** One-to-all Dijkstra on current times. Returns dist and predecessor edge per node. `reuse` recycles an old tree's arrays; `target` stops once that node is settled. */
	tree(origin: number, maxMin = BEHAVIOUR.maxTripGenMin, reuse?: CarTree, target = -1): CarTree {
		const out = reuse && reuse.dist.length === this.nodeCount ? reuse : { origin, dist: new Float64Array(this.nodeCount), prevEdge: new Int32Array(this.nodeCount) };
		out.origin = origin;
		const { dist, prevEdge } = out;
		const { offsets, to, time } = this;
		dist.fill(Infinity);
		prevEdge.fill(-1);
		heap.clear();
		dist[origin] = 0;
		heap.push(0, origin);
		while (heap.size) {
			const u = heap.pop();
			const d = heap.priority;
			if (d > dist[u]) continue;
			if (d > maxMin || u === target) break;
			for (let e = offsets[u], end = offsets[u + 1]; e < end; e++) {
				const v = to[e];
				const nd = d + time[e];
				if (nd < dist[v]) {
					dist[v] = nd;
					prevEdge[v] = e;
					heap.push(nd, v);
				}
			}
		}
		return out;
	}

	/** Point-to-point shortest path by a custom edge cost (used for bus line paths). */
	path(from: number, to: number, cost: (e: number) => number): number[] | null {
		if (from === to) return [];
		const dist = new Float64Array(this.nodeCount).fill(Infinity);
		const prevEdge = new Int32Array(this.nodeCount).fill(-1);
		heap.clear();
		dist[from] = 0;
		heap.push(0, from);
		while (heap.size) {
			const u = heap.pop();
			const d = heap.priority;
			if (u === to) break;
			if (d > dist[u]) continue;
			for (let e = this.offsets[u]; e < this.offsets[u + 1]; e++) {
				const v = this.to[e];
				const nd = d + cost(e);
				if (nd < dist[v]) {
					dist[v] = nd;
					prevEdge[v] = e;
					heap.push(nd, v);
				}
			}
		}
		if (prevEdge[to] < 0) return null;
		const edges: number[] = [];
		for (let v = to; v !== from; ) {
			const e = prevEdge[v];
			edges.push(e);
			v = this.from(e);
		}
		return edges.reverse();
	}

	/** Source node of edge e. */
	from(e: number): number {
		return this.src[e];
	}

	/** Edge sequence from tree origin to target, or null. */
	treePath(tree: CarTree, target: number): number[] | null {
		if (target === tree.origin) return [];
		if (tree.prevEdge[target] < 0) return null;
		const edges: number[] = [];
		let v = target;
		let guard = 0;
		while (v !== tree.origin && guard++ < 100_000) {
			const e = tree.prevEdge[v];
			if (e < 0) return null;
			edges.push(e);
			v = this.from(e);
		}
		return edges.reverse();
	}
}

export interface CarTree {
	origin: number;
	dist: Float64Array;
	prevEdge: Int32Array;
}
