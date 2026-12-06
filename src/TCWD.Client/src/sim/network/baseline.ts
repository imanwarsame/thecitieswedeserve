import type { Grade, RoadClass, Vec2 } from '../core/types';
import type { NetworkState } from '../state';
import { NetworkIndex, addNode, addSegment, pruneOrphanNodes, splitSegment } from './Network';
import { segmentIntersection } from '../core/geometry';
import { ROAD_SPECS } from '../config';

/**
 * Build a road graph from imported road surface polygons (Forma export: one
 * polygon per road piece, no centrelines).
 *
 * Each elongated polygon becomes a centreline along its principal axis; its
 * width picks the road class. Squat polygons are treated as junction plazas.
 * Endpoints are clustered, T-junctions and crossings are split so the result
 * is a connected, routable network.
 */
export interface BaselineResult {
	segments: number;
	nodes: number;
	skipped: number;
}

interface Piece {
	a: Vec2;
	b: Vec2;
	width: number;
}

export function buildBaselineRoads(net: NetworkState, polygons: readonly Vec2[][]): BaselineResult {
	const pieces: Piece[] = [];
	const plazas: { c: Vec2; r: number }[] = [];
	let skipped = 0;

	for (const poly of polygons) {
		if (poly.length < 3) { skipped++; continue; }
		const c = centroid(poly);
		// PCA of vertex cloud
		let sxx = 0, szz = 0, sxz = 0;
		for (const p of poly) {
			const dx = p.x - c.x, dz = p.z - c.z;
			sxx += dx * dx; szz += dz * dz; sxz += dx * dz;
		}
		const ang = 0.5 * Math.atan2(2 * sxz, sxx - szz);
		const u = { x: Math.cos(ang), z: Math.sin(ang) };
		const v = { x: -u.z, z: u.x };
		let umin = Infinity, umax = -Infinity, vmin = Infinity, vmax = -Infinity;
		for (const p of poly) {
			const du = (p.x - c.x) * u.x + (p.z - c.z) * u.z;
			const dv = (p.x - c.x) * v.x + (p.z - c.z) * v.z;
			umin = Math.min(umin, du); umax = Math.max(umax, du);
			vmin = Math.min(vmin, dv); vmax = Math.max(vmax, dv);
		}
		const len = umax - umin;
		const width = Math.max(4, vmax - vmin);
		if (len < 5) { skipped++; continue; }
		const vmid = (vmin + vmax) / 2;
		const base = { x: c.x + v.x * vmid, z: c.z + v.z * vmid };
		if (len < width * 1.4) {
			plazas.push({ c: base, r: Math.max(len, width) / 2 });
			continue;
		}
		pieces.push({
			a: { x: base.x + u.x * umin, z: base.z + u.z * umin },
			b: { x: base.x + u.x * umax, z: base.z + u.z * umax },
			width,
		});
	}

	// ── Cluster endpoints (union-find over endpoints + plazas) ──
	type P = { p: Vec2; tol: number };
	const pts: P[] = [];
	for (const pc of pieces) {
		const tol = Math.max(7, pc.width * 0.6);
		pts.push({ p: pc.a, tol }, { p: pc.b, tol });
	}
	const plazaBase = pts.length;
	for (const pl of plazas) pts.push({ p: pl.c, tol: pl.r + 6 });

	const parent = pts.map((_, i) => i);
	const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
	const cellSize = 30;
	const grid = new Map<string, number[]>();
	pts.forEach((pt, i) => {
		const k = `${Math.floor(pt.p.x / cellSize)},${Math.floor(pt.p.z / cellSize)}`;
		(grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
	});
	pts.forEach((pt, i) => {
		const cx = Math.floor(pt.p.x / cellSize), cz = Math.floor(pt.p.z / cellSize);
		for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
			for (const j of grid.get(`${cx + dx},${cz + dz}`) ?? []) {
				if (j <= i) continue;
				// two endpoints of the same piece never merge
				if (i < plazaBase && j < plazaBase && (i >> 1) === (j >> 1)) continue;
				const tol = Math.max(pt.tol, pts[j].tol);
				if (Math.hypot(pts[j].p.x - pt.p.x, pts[j].p.z - pt.p.z) <= tol) parent[find(i)] = find(j);
			}
		}
	});

	// Cluster centroids → nodes (plazas dominate their cluster position)
	const clusterSum = new Map<number, { x: number; z: number; n: number; plaza: Vec2 | null }>();
	pts.forEach((pt, i) => {
		const r = find(i);
		const acc = clusterSum.get(r) ?? { x: 0, z: 0, n: 0, plaza: null };
		acc.x += pt.p.x; acc.z += pt.p.z; acc.n++;
		if (i >= plazaBase) acc.plaza = pt.p;
		clusterSum.set(r, acc);
	});
	const clusterNode = new Map<number, number>();
	const roots = [...clusterSum.keys()].sort((a, b) => a - b);
	for (const r of roots) {
		const acc = clusterSum.get(r)!;
		const p = acc.plaza ?? { x: acc.x / acc.n, z: acc.z / acc.n };
		clusterNode.set(r, addNode(net, p.x, p.z, 0));
	}

	const classFor = (w: number): { cls: RoadClass; lanes: number } => {
		if (w < 9) return { cls: 'local', lanes: 1 };
		if (w < 14) return { cls: 'collector', lanes: 1 };
		if (w < 21) return { cls: 'arterial', lanes: 2 };
		return { cls: 'arterial', lanes: 3 };
	};

	const seen = new Set<string>();
	pieces.forEach((pc, k) => {
		const a = clusterNode.get(find(2 * k))!;
		const b = clusterNode.get(find(2 * k + 1))!;
		if (a === b) return;
		const key = a < b ? `${a}-${b}` : `${b}-${a}`;
		if (seen.has(key)) return;
		seen.add(key);
		const { cls, lanes } = classFor(pc.width);
		addSegment(net, a, b, { kind: 'road', roadClass: cls, lanes, oneWay: false, speedKmh: ROAD_SPECS[cls].defaultSpeedKmh, grade: 'ground' });
	});

	connectTJunctions(net);
	splitCrossings(net);
	pruneOrphanNodes(net);

	return {
		segments: net.segments.filter(Boolean).length,
		nodes: net.nodes.filter(Boolean).length,
		skipped,
	};
}

/** Dead-end nodes close to another segment's interior get joined to it. */
function connectTJunctions(net: NetworkState): void {
	for (let pass = 0; pass < 2; pass++) {
		const index = new NetworkIndex(net);
		const deadEnds = net.nodes.filter(n => n && index.segmentsAt(n.id).length === 1).map(n => n!.id);
		for (const id of deadEnds) {
			const n = net.nodes[id];
			if (!n) continue;
			const own = index.segmentsAt(id)[0];
			const near = index.nearestSegment(n, 14, s => s.id !== own && s.a !== id && s.b !== id && !!net.segments[s.id]);
			if (!near || !net.segments[near.seg.id]) continue;
			if (near.t < 0.08 || near.t > 0.92) {
				// close to an end: join to that node instead
				const target = near.t < 0.5 ? near.seg.a : near.seg.b;
				if (target !== id) addJoin(net, id, target, own);
				continue;
			}
			const r = splitSegment(net, near.seg.id, near.t);
			addJoin(net, id, r.node, own);
		}
	}
}

function addJoin(net: NetworkState, a: number, b: number, likeSeg: number): void {
	const like = net.segments[likeSeg];
	if (!like) return;
	const na = net.nodes[a]!, nb = net.nodes[b]!;
	if (Math.hypot(na.x - nb.x, na.z - nb.z) < 0.5) return;
	addSegment(net, a, b, { kind: 'road', roadClass: like.roadClass, lanes: like.lanes, oneWay: false, speedKmh: like.speedKmh, grade: 'ground' });
}

/** Ground-level roads that cross get a junction node. */
function splitCrossings(net: NetworkState): void {
	for (let guard = 0; guard < 4000; guard++) {
		const index = new NetworkIndex(net);
		let found = false;
		for (const s of net.segments) {
			if (!s) continue;
			const a = net.nodes[s.a]!, b = net.nodes[s.b]!;
			for (const o of index.segmentsAlong(a, b, 1)) {
				if (o.id <= s.id || o.a === s.a || o.a === s.b || o.b === s.a || o.b === s.b) continue;
				const oa = net.nodes[o.a]!, ob = net.nodes[o.b]!;
				const hit = segmentIntersection(a, b, oa, ob, 0.02);
				if (!hit) continue;
				const r1 = splitSegment(net, s.id, hit.t);
				// re-find the other segment (ids unchanged since only s was split)
				const r2 = splitSegment(net, o.id, hit.u);
				// merge r2.node into r1.node
				mergeNodes(net, r2.node, r1.node);
				found = true;
				break;
			}
			if (found) break;
		}
		if (!found) return;
	}
}

function mergeNodes(net: NetworkState, from: number, into: number): void {
	for (const s of net.segments) {
		if (!s) continue;
		if (s.a === from) s.a = into;
		if (s.b === from) s.b = into;
	}
	net.nodes[from] = null;
	net.version++;
}

function centroid(poly: readonly Vec2[]): Vec2 {
	let x = 0, z = 0;
	for (const p of poly) { x += p.x; z += p.z; }
	return { x: x / poly.length, z: z / poly.length };
}

/**
 * A road graph that already has centrelines (city file from OpenStreetMap).
 * nodes: [x, z, y]; segs: [a, b, class, lanes per direction (0 = default), one-way, grade, speed km/h (0 = default)].
 */
export interface RoadGraphDef {
	nodes: number[][];
	segs: number[][];
}

const CLASS_BY_INDEX: readonly RoadClass[] = ['local', 'collector', 'arterial', 'highway'];
export const GRADE_BY_INDEX: readonly Grade[] = ['ground', 'bridge', 'elevated', 'tunnel'];

export function buildRoadGraph(net: NetworkState, g: RoadGraphDef): BaselineResult {
	const ids = g.nodes.map(([x, z, y]) => addNode(net, x, z, y ?? 0));
	let segments = 0, skipped = 0;
	for (const [a, b, c, lanes, oneWay, grade, speed] of g.segs) {
		const cls = CLASS_BY_INDEX[c] ?? 'local';
		const spec = ROAD_SPECS[cls];
		if (ids[a] === undefined || ids[b] === undefined || a === b) { skipped++; continue; }
		addSegment(net, ids[a], ids[b], {
			kind: 'road', roadClass: cls,
			lanes: Math.min(spec.maxLanes, Math.max(1, lanes || spec.defaultLanes)),
			oneWay: !!oneWay,
			speedKmh: speed > 0 ? Math.min(130, Math.max(10, speed)) : spec.defaultSpeedKmh,
			grade: GRADE_BY_INDEX[grade] ?? 'ground',
		});
		segments++;
	}
	return { segments, nodes: ids.length, skipped };
}
