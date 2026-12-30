import type { Grade, RoadClass, SegmentKind, Vec2 } from '../core/types';
import type { NetNode, NetworkState, Segment } from '../state';
import { SpatialHash } from '../core/SpatialHash';
import { dist, projectOnSegment } from '../core/geometry';
import { GRADE_SPECS, RAIL, ROAD_SPECS } from '../config';

/**
 * Network mutation helpers and a derived spatial/topological index.
 *
 * The network is a planar-ish graph of nodes and straight segments. Roads and
 * rail share the node pool; a node "belongs" to a kind if a segment of that kind
 * touches it. Elevation lives on nodes; a segment's grade records how it is
 * built (ground / bridge / elevated / tunnel) for cost, rendering and junction
 * rules.
 */

export function createNetwork(): NetworkState {
	return { nodes: [], segments: [], version: 0 };
}

export function addNode(net: NetworkState, x: number, z: number, y = 0): number {
	const id = net.nodes.length;
	net.nodes.push({ id, x, z, y, stop: null, stopName: '', depot: false });
	net.version++;
	return id;
}

export interface SegmentAttrs {
	kind: SegmentKind;
	roadClass: RoadClass;
	lanes: number;
	oneWay: boolean;
	speedKmh: number;
	grade: Grade;
	busLane?: boolean;
}

export function addSegment(net: NetworkState, a: number, b: number, attrs: SegmentAttrs): number {
	const na = net.nodes[a]!, nb = net.nodes[b]!;
	const id = net.segments.length;
	const length = Math.hypot(nb.x - na.x, nb.z - na.z, nb.y - na.y);
	net.segments.push({
		id, a, b,
		kind: attrs.kind,
		roadClass: attrs.roadClass,
		lanes: attrs.lanes,
		oneWay: attrs.oneWay,
		speedKmh: attrs.speedKmh,
		grade: attrs.grade,
		length: Math.max(1, length),
		busLane: attrs.busLane ?? false,
		condition: 1,
	});
	net.version++;
	return id;
}

export function segmentAttrs(s: Segment): SegmentAttrs {
	return { kind: s.kind, roadClass: s.roadClass, lanes: s.lanes, oneWay: s.oneWay, speedKmh: s.speedKmh, grade: s.grade, busLane: s.busLane };
}

/**
 * Split segment `segId` at parameter t (0..1). Returns the new node id and the
 * two replacement segment ids (a→mid, mid→b). The original id is nulled.
 */
export function splitSegment(net: NetworkState, segId: number, t: number): { node: number; first: number; second: number } {
	const s = net.segments[segId]!;
	const na = net.nodes[s.a]!, nb = net.nodes[s.b]!;
	const node = addNode(net, na.x + (nb.x - na.x) * t, na.z + (nb.z - na.z) * t, na.y + (nb.y - na.y) * t);
	const attrs = segmentAttrs(s);
	const condition = s.condition;
	net.segments[segId] = null;
	const first = addSegment(net, s.a, node, attrs);
	const second = addSegment(net, node, s.b, attrs);
	net.segments[first]!.condition = condition;
	net.segments[second]!.condition = condition;
	(net.splitInto ??= {})[segId] = [first, second];
	return { node, first, second };
}

export function removeSegment(net: NetworkState, segId: number): void {
	if (!net.segments[segId]) return;
	net.segments[segId] = null;
	net.version++;
}

/** Remove nodes that no segment references (bus stops/depots on them go too; stand-alone metro stations stay). */
export function pruneOrphanNodes(net: NetworkState): number[] {
	const used = new Uint8Array(net.nodes.length);
	for (const s of net.segments) {
		if (!s) continue;
		used[s.a] = 1;
		used[s.b] = 1;
	}
	const removed: number[] = [];
	for (const n of net.nodes) {
		if (n && !used[n.id] && n.stop !== 'metro') { // a metro station may exist before its track
			net.nodes[n.id] = null;
			removed.push(n.id);
		}
	}
	if (removed.length) net.version++;
	return removed;
}

/** Width of the carriageway or track bed, metres. */
export function segmentWidth(s: Segment): number {
	if (s.kind === 'rail') return 4.5;
	const lane = s.roadClass === 'highway' ? 3.6 : 3.2;
	const lanes = s.oneWay ? s.lanes : s.lanes * 2;
	return Math.max(4, lanes * lane + 1.5);
}

export function segmentFreeFlowMin(s: Segment): number {
	const speed = s.kind === 'rail' ? RAIL.speedKmh : s.speedKmh;
	return (s.length / 1000 / Math.max(5, speed)) * 60;
}

export function segmentCapacity(s: Segment): number {
	if (s.kind === 'rail') return Infinity;
	return ROAD_SPECS[s.roadClass].capacityPerLane * Math.max(1, s.lanes - (s.busLane ? 1 : 0));
}

export function segmentCost(kind: SegmentKind, roadClass: RoadClass, lanes: number, grade: Grade, length: number): number {
	const g = GRADE_SPECS[grade].costMultiplier;
	if (kind === 'rail') return RAIL.costPerMetre * g * length;
	const spec = ROAD_SPECS[roadClass];
	return spec.costPerMetre * (0.6 + 0.4 * lanes / spec.defaultLanes) * g * length;
}

export function segmentUpkeepMonth(s: Segment): number {
	const g = GRADE_SPECS[s.grade].upkeepMultiplier;
	if (s.kind === 'rail') return RAIL.upkeepPerMetreMonth * g * s.length;
	const spec = ROAD_SPECS[s.roadClass];
	return spec.upkeepPerMetreMonth * (0.6 + 0.4 * s.lanes / spec.defaultLanes) * g * s.length;
}

// ── Derived index ─────────────────────────────────────────────

export class NetworkIndex {
	readonly version: number;
	/** node id → incident segment ids. */
	readonly incident: number[][] = [];
	private nodeHash = new SpatialHash(64);
	private segHash = new SpatialHash(64);

	private readonly net: NetworkState;

	constructor(net: NetworkState) {
		this.net = net;
		this.version = net.version;
		for (const n of net.nodes) {
			if (!n) continue;
			this.incident[n.id] = [];
			this.nodeHash.insertPoint(n.id, n.x, n.z);
		}
		for (const s of net.segments) {
			if (!s) continue;
			(this.incident[s.a] ??= []).push(s.id);
			(this.incident[s.b] ??= []).push(s.id);
			const a = net.nodes[s.a]!, b = net.nodes[s.b]!;
			this.segHash.insertBox(s.id, Math.min(a.x, b.x), Math.min(a.z, b.z), Math.max(a.x, b.x), Math.max(a.z, b.z));
		}
	}

	segmentsAt(node: number): readonly number[] {
		return this.incident[node] ?? [];
	}

	nodeHasKind(node: number, kind: SegmentKind): boolean {
		for (const sid of this.segmentsAt(node)) if (this.net.segments[sid]?.kind === kind) return true;
		return false;
	}

	/** Nearest node within radius matching an optional filter. */
	nearestNode(p: Vec2, radius: number, filter?: (n: NetNode) => boolean): NetNode | null {
		let best: NetNode | null = null;
		let bestD = radius;
		for (const id of this.nodeHash.query(p.x, p.z, radius)) {
			const n = this.net.nodes[id];
			if (!n || (filter && !filter(n))) continue;
			const d = Math.hypot(n.x - p.x, n.z - p.z);
			if (d <= bestD) {
				bestD = d;
				best = n;
			}
		}
		return best;
	}

	nodesWithin(p: Vec2, radius: number, filter?: (n: NetNode) => boolean): NetNode[] {
		const out: NetNode[] = [];
		for (const id of this.nodeHash.query(p.x, p.z, radius)) {
			const n = this.net.nodes[id];
			if (!n || (filter && !filter(n))) continue;
			if (Math.hypot(n.x - p.x, n.z - p.z) <= radius) out.push(n);
		}
		return out.sort((a, b) => a.id - b.id);
	}

	/** Nearest segment within radius; returns projection parameter and distance. */
	nearestSegment(p: Vec2, radius: number, filter?: (s: Segment) => boolean): { seg: Segment; t: number; d: number; point: Vec2 } | null {
		let best: { seg: Segment; t: number; d: number; point: Vec2 } | null = null;
		for (const id of this.segHash.queryUnique(p.x, p.z, radius)) {
			const s = this.net.segments[id];
			if (!s || (filter && !filter(s))) continue;
			const a = this.net.nodes[s.a]!, b = this.net.nodes[s.b]!;
			const pr = projectOnSegment(p, a, b);
			if (pr.d <= radius && (!best || pr.d < best.d)) best = { seg: s, t: pr.t, d: pr.d, point: pr.point };
		}
		return best;
	}

	segmentsNear(p: Vec2, radius: number): Segment[] {
		const out: Segment[] = [];
		for (const id of this.segHash.queryUnique(p.x, p.z, radius)) {
			const s = this.net.segments[id];
			if (!s) continue;
			const a = this.net.nodes[s.a]!, b = this.net.nodes[s.b]!;
			if (projectOnSegment(p, a, b).d <= radius) out.push(s);
		}
		return out;
	}

	/** Candidate segments whose bounding boxes touch the box around a-b. */
	segmentsAlong(a: Vec2, b: Vec2, pad = 1): Segment[] {
		const mid = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
		const r = dist(a, b) / 2 + pad;
		return this.segHash.queryUnique(mid.x, mid.z, r).map(id => this.net.segments[id]).filter((s): s is Segment => !!s);
	}
}

/** Connected components over segments of a kind (for validation/tests). */
export function componentOf(net: NetworkState, index: NetworkIndex, start: number, kind: SegmentKind): Set<number> {
	const seen = new Set<number>([start]);
	const stack = [start];
	while (stack.length) {
		const n = stack.pop()!;
		for (const sid of index.segmentsAt(n)) {
			const s = net.segments[sid]!;
			if (s.kind !== kind) continue;
			const o = s.a === n ? s.b : s.a;
			if (!seen.has(o)) {
				seen.add(o);
				stack.push(o);
			}
		}
	}
	return seen;
}

/** Follow splits so ids recorded earlier still find every current piece of that stretch. */
export function resolveSegments(net: NetworkState, ids: readonly number[]): number[] {
	const out: number[] = [];
	const stack = [...ids];
	const seen = new Set<number>();
	while (stack.length) {
		const id = stack.pop()!;
		if (seen.has(id)) continue;
		seen.add(id);
		if (net.segments[id]) out.push(id);
		else {
			const parts = net.splitInto?.[id];
			if (parts) stack.push(parts[0], parts[1]);
		}
	}
	return out.sort((a, b) => a - b);
}
