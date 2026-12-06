import type { Grade, RoadClass, SegmentKind, Vec2 } from '../core/types';
import type { NetworkState, Segment } from '../state';
import type { WorldIndex } from '../world';
import { NetworkIndex, addNode, addSegment, segmentCost, splitSegment } from './Network';
import { dist, polylineLength, segmentIntersection, pointAlong } from '../core/geometry';
import {
	GRADE_SPECS, MAX_GRADE_RAIL, MAX_GRADE_ROAD, MIN_CLEARANCE_M, PROFILE_STEP_M, ROAD_SPECS,
	SAME_LEVEL_EPS_M, SNAP_NODE_M, SNAP_SEGMENT_M, WATER_CLEARANCE_M, TUNNEL_UNDER_WATER_M,
} from '../config';

/**
 * Road / rail construction planner.
 *
 * Given a polyline drawn by the player, the planner works out:
 *  - endpoint snapping onto existing nodes or segments (splitting them),
 *  - an elevation profile that respects the gradient limit, water clearance
 *    and clearance over/under existing segments,
 *  - where the new path meets existing segments at the same level (junctions),
 *  - which pieces are ground / bridge / elevated / tunnel,
 *  - construction cost.
 *
 * `planPath` is pure (used for live previews on the main thread);
 * `applyPlan` performs the mutations.
 */

export type GradeRequest = 'auto' | Grade;

export interface PathRequest {
	kind: SegmentKind;
	points: Vec2[];
	roadClass: RoadClass;
	lanes: number;
	oneWay: boolean;
	grade: GradeRequest;
	speedKmh?: number;
}

/** Where a plan endpoint / break point attaches. */
export type Anchor =
	| { type: 'node'; node: number }
	| { type: 'split'; seg: number; point: Vec2 }
	| { type: 'new' };

export interface PlanPoint {
	p: Vec2;
	y: number;
	s: number; // arc length along the path
	anchor: Anchor;
}

export interface PlannedSegment {
	from: number; // index into points
	to: number;
	grade: Grade;
	length: number;
	cost: number;
}

export interface PathPlan {
	ok: boolean;
	errors: string[];
	warnings: string[];
	request: PathRequest;
	points: PlanPoint[];
	segments: PlannedSegment[];
	cost: number;
	length: number;
	junctions: number;
	/** Sampled elevation profile, for preview rendering. */
	profile: { p: Vec2; y: number }[];
}

interface Crossing {
	s: number;
	seg: Segment;
	point: Vec2;
	existingY: number;
}

const CLASS_EPS = 0.75;

function classify(y: number, overWater: boolean): Grade {
	if (y < -CLASS_EPS) return 'tunnel';
	if (y > CLASS_EPS) return overWater ? 'bridge' : 'elevated';
	// A street-level crossing of water is a low (quay-height) bridge.
	return overWater ? 'bridge' : 'ground';
}

export function planPath(net: NetworkState, index: NetworkIndex, world: WorldIndex, req: PathRequest): PathPlan {
	const errors: string[] = [];
	const warnings: string[] = [];
	const empty: PathPlan = { ok: false, errors, warnings, request: req, points: [], segments: [], cost: 0, length: 0, junctions: 0, profile: [] };

	const raw = dedupe(req.points);
	if (raw.length < 2) {
		errors.push('Draw at least two points.');
		return empty;
	}

	// ── 1. Snap endpoints ──
	const sameKind = (s: Segment) => s.kind === req.kind;
	const snap = (p: Vec2): { p: Vec2; anchor: Anchor; y: number } => {
		const n = index.nearestNode(p, SNAP_NODE_M, nn => index.nodeHasKind(nn.id, req.kind) || index.segmentsAt(nn.id).length === 0);
		if (n) return { p: { x: n.x, z: n.z }, anchor: { type: 'node', node: n.id }, y: n.y };
		const s = index.nearestSegment(p, SNAP_SEGMENT_M, sameKind);
		if (s && s.t > 0.02 && s.t < 0.98) {
			const a = net.nodes[s.seg.a]!, b = net.nodes[s.seg.b]!;
			return { p: s.point, anchor: { type: 'split', seg: s.seg.id, point: s.point }, y: a.y + (b.y - a.y) * s.t };
		}
		if (s) {
			const end = s.t <= 0.5 ? net.nodes[s.seg.a]! : net.nodes[s.seg.b]!;
			return { p: { x: end.x, z: end.z }, anchor: { type: 'node', node: end.id }, y: end.y };
		}
		return { p, anchor: { type: 'new' }, y: 0 };
	};
	const start = snap(raw[0]);
	const end = snap(raw[raw.length - 1]);
	// Metro track is bored or built on piers end to end, like a real metro: a free end of
	// tunnel/elevated track starts at that depth (a stub to extend later), so it needs no
	// surface ramps through the street grid. Ramps appear only where it joins surface track.
	const forcedLevel = req.grade !== 'auto' && req.grade !== 'ground' ? GRADE_SPECS[req.grade].elevation : null;
	if (req.kind === 'rail' && forcedLevel !== null) {
		if (start.anchor.type === 'new') start.y = forcedLevel;
		if (end.anchor.type === 'new') end.y = forcedLevel;
	}
	const poly = [start.p, ...raw.slice(1, -1), end.p];
	if (start.anchor.type === 'node' && end.anchor.type === 'node' && start.anchor.node === end.anchor.node && poly.length === 2) {
		errors.push('Start and end snap to the same point.');
		return empty;
	}

	const length = polylineLength(poly);
	if (length < 8) {
		errors.push('Too short (minimum 8 m).');
		return empty;
	}

	const maxGrade = req.kind === 'rail' ? MAX_GRADE_RAIL : MAX_GRADE_ROAD;

	// Free endpoints sit at the surface unless they are tunnel portals in water etc.
	const e0 = start.y;
	const e1 = end.y;

	// ── 2. Samples ──
	const n = Math.max(2, Math.ceil(length / PROFILE_STEP_M) + 1);
	const sArr: number[] = [];
	const pArr: Vec2[] = [];
	const water: boolean[] = [];
	for (let i = 0; i < n; i++) {
		const s = (length * i) / (n - 1);
		const p = pointAlong(poly, s);
		sArr.push(s);
		pArr.push(p);
		water.push(world.isWater(p));
	}

	// ── 3. Crossings with existing segments ──
	const crossings: Crossing[] = [];
	{
		let acc = 0;
		for (let i = 1; i < poly.length; i++) {
			const a = poly[i - 1], b = poly[i];
			const l = dist(a, b);
			for (const seg of index.segmentsAlong(a, b, 2)) {
				const na = net.nodes[seg.a]!, nb = net.nodes[seg.b]!;
				// Ignore segments touching our snapped endpoints.
				if (touchesAnchor(seg, start.anchor) || touchesAnchor(seg, end.anchor)) continue;
				const hit = segmentIntersection(a, b, na, nb);
				if (!hit) continue;
				crossings.push({ s: acc + hit.t * l, seg, point: hit.point, existingY: na.y + (nb.y - na.y) * hit.u });
			}
			acc += l;
		}
		crossings.sort((x, y) => x.s - y.s);
	}

	// ── 4. Elevation profile ──
	const lower = new Array<number>(n).fill(-Infinity);
	const upper = new Array<number>(n).fill(Infinity);
	const anyWater = water.some(Boolean);

	const forced = req.grade !== 'auto' && req.grade !== 'ground' ? GRADE_SPECS[req.grade].elevation : null;
	const goesUnder = forced !== null && forced < 0;
	// Height needed over water: bridges/viaducts above it, tunnels below it.
	const waterNeed = goesUnder ? TUNNEL_UNDER_WATER_M : GRADE_SPECS.bridge.elevation;
	if (req.grade === 'ground') {
		if (anyWater) errors.push('Crosses water: use Auto, Elevated or Tunnel grade.');
		for (let i = 0; i < n; i++) { lower[i] = 0; upper[i] = 0; }
	} else if (forced !== null) {
		const ramp0 = Math.abs(forced - e0) / maxGrade;
		const ramp1 = Math.abs(forced - e1) / maxGrade;
		if (length < ramp0 + ramp1 + PROFILE_STEP_M) {
			errors.push(`Too short for a ${req.grade === 'tunnel' ? 'tunnel' : 'viaduct'}: ramps at ${Math.round(maxGrade * 100)} % need about ${Math.round(ramp0)} m at each end (${Math.round(ramp0 + ramp1 + PROFILE_STEP_M)} m in total).`);
		}
		for (let i = 0; i < n; i++) {
			if (sArr[i] >= ramp0 && sArr[i] <= length - ramp1) {
				if (forced > 0) lower[i] = forced;
				else upper[i] = forced;
			}
		}
	}
	// Auto crosses water on a low, quay-level bridge (like Copenhagen's canal bridges) that meets
	// bank roads at junctions. Elevated/Tunnel keep full clearance over or under the water.
	if (forced !== null) {
		// Water constraints apply along the whole path, ramps included.
		for (let i = 0; i < n; i++) {
			if (!water[i]) continue;
			if (goesUnder) upper[i] = Math.min(upper[i], waterNeed);
			else lower[i] = Math.max(lower[i], waterNeed);
		}
	}

	// Fixed endpoints.
	lower[0] = Math.max(lower[0] === -Infinity ? e0 : lower[0], e0);
	upper[0] = e0;
	lower[n - 1] = Math.max(lower[n - 1] === -Infinity ? e1 : lower[n - 1], e1);
	upper[n - 1] = e1;

	// Envelope propagation under the gradient limit.
	const zLow = envelope(sArr, lower.map(v => (v === -Infinity ? -1e9 : v)), maxGrade, 'max');
	const zHigh = envelope(sArr, upper.map(v => (v === Infinity ? 1e9 : v)), maxGrade, 'min');
	const y = new Array<number>(n);
	for (let i = 0; i < n; i++) {
		// Prefer the surface (0) when allowed.
		let v = Math.min(Math.max(0, zLow[i]), zHigh[i]);
		if (zLow[i] > zHigh[i] + 1e-6) {
			v = zLow[i];
			if (!errors.some(e => e.startsWith('Gradient') || e.startsWith('Too short'))) {
				const need = Math.round(Math.abs(anyWater ? waterNeed : (forced ?? 0)) / maxGrade);
				errors.push(anyWater
					? `Gradient limit (${Math.round(maxGrade * 100)} %): start about ${need} m back from the water on each side so the ${goesUnder ? 'tunnel can get under' : 'deck can rise over'} it.`
					: `Gradient limit (${Math.round(maxGrade * 100)} %) cannot be met here: lengthen the approach.`);
			}
		}
		y[i] = v;
	}
	// Water clearance (auto mode keeps bridges high enough by construction; forced ground caught above).
	for (let i = 0; i < n; i++) {
		if (water[i] && y[i] > CLASS_EPS && y[i] < WATER_CLEARANCE_M) {
			errors.push('Not enough clearance over water: lengthen the approach ramps.');
			break;
		}
	}

	const yAt = (s: number): number => {
		const f = Math.min(n - 1, Math.max(0, (s / length) * (n - 1)));
		const i = Math.floor(f);
		const t = f - i;
		return i >= n - 1 ? y[n - 1] : y[i] + (y[i + 1] - y[i]) * t;
	};

	// ── 5. Junctions vs. grade separation at crossings ──
	const breaks: { s: number; anchor: Anchor; p: Vec2 }[] = [];
	let junctions = 0;
	for (const c of crossings) {
		const yy = yAt(c.s);
		const dy = Math.abs(yy - c.existingY);
		const sameLevel = dy <= SAME_LEVEL_EPS_M;
		if (sameLevel) {
			if (c.seg.kind !== req.kind) {
				errors.push(req.kind === 'rail'
					? 'Metro track cannot cross a road at grade: use Elevated or Tunnel.'
					: 'Road cannot cross metro track at grade: use Bridge/Elevated or Tunnel.');
				continue;
			}
			breaks.push({ s: c.s, anchor: { type: 'split', seg: c.seg.id, point: c.point }, p: c.point });
			junctions++;
		} else if (dy < MIN_CLEARANCE_M) {
			errors.push(`Only ${dy.toFixed(1)} m clearance where it crosses an existing ${c.seg.kind === 'rail' ? 'track' : c.seg.roadClass + ' road'} (needs ${MIN_CLEARANCE_M} m).`
				+ (anyWater && forced !== null && forced > 0 && req.kind === 'road' ? ' To bridge a canal with quay roads, use Auto: a low bridge that joins them at junctions.' : ' Start the ramp further back.'));
		}
	}

	// Polyline vertices become nodes.
	{
		let acc = 0;
		for (let i = 1; i < poly.length - 1; i++) {
			acc += dist(poly[i - 1], poly[i]);
			breaks.push({ s: acc, anchor: { type: 'new' }, p: poly[i] });
		}
	}

	// Grade-class changes become nodes.
	let prevClass = classify(y[0], water[0]);
	for (let i = 1; i < n; i++) {
		const cls = classify(y[i], water[i]);
		const ground = (g: Grade) => g === 'ground';
		const prevAbove = prevClass === 'bridge' || prevClass === 'elevated';
		const curAbove = cls === 'bridge' || cls === 'elevated';
		const changed = ground(cls) !== ground(prevClass) || (prevClass === 'tunnel') !== (cls === 'tunnel') || (prevAbove && curAbove && prevClass !== cls);
		if (changed) {
			// Break on the at-grade side so the ground piece really ends at ground level.
			const s = ground(prevClass) ? sArr[i - 1] : ground(cls) ? sArr[i] : (sArr[i - 1] + sArr[i]) / 2;
			breaks.push({ s, anchor: { type: 'new' }, p: pointAlong(poly, s) });
		}
		prevClass = cls;
	}

	breaks.sort((a, b) => a.s - b.s);
	// Merge breaks closer than 4 m (keep the more specific anchor).
	const merged: typeof breaks = [];
	for (const b of breaks) {
		if (b.s < 4 || b.s > length - 4) {
			if (b.anchor.type === 'split') warnings.push('A junction lands very close to an endpoint and was merged.');
			continue;
		}
		const last = merged[merged.length - 1];
		if (last && b.s - last.s < 4) {
			if (last.anchor.type !== 'split' && b.anchor.type === 'split') merged[merged.length - 1] = b;
			continue;
		}
		merged.push(b);
	}

	const points: PlanPoint[] = [
		{ p: start.p, y: e0, s: 0, anchor: start.anchor },
		...merged.map(b => ({ p: b.p, y: yAt(b.s), s: b.s, anchor: b.anchor })),
		{ p: end.p, y: e1, s: length, anchor: end.anchor },
	];
	// Snap near-zero elevations to exactly 0 for clean ground nodes.
	for (const pt of points) if (Math.abs(pt.y) < 0.05) pt.y = 0;

	// Endpoints must not be on water at ground level.
	for (const pt of [points[0], points[points.length - 1]]) {
		if (pt.anchor.type === 'new' && world.isWater(pt.p) && Math.abs(pt.y) < CLASS_EPS) {
			errors.push('Endpoint is in water.');
		}
	}

	// ── 6. Segments, grade and cost ──
	const segments: PlannedSegment[] = [];
	let cost = 0;
	for (let i = 1; i < points.length; i++) {
		const a = points[i - 1], b = points[i];
		const len = Math.hypot(b.p.x - a.p.x, b.p.z - a.p.z, b.y - a.y);
		if (len < 0.5) continue;
		// Grade: by midpoint elevation, bridge if any water under the piece.
		const midY = yAt((a.s + b.s) / 2);
		let wet = false;
		for (let k = 0; k < n; k++) if (sArr[k] >= a.s && sArr[k] <= b.s && water[k]) { wet = true; break; }
		let grade = classify(midY, wet);
		if (grade === 'ground' && (Math.abs(a.y) > CLASS_EPS || Math.abs(b.y) > CLASS_EPS)) {
			grade = Math.min(a.y, b.y) < 0 ? 'tunnel' : 'elevated';
		}
		const slope = Math.abs(b.y - a.y) / Math.max(1, Math.hypot(b.p.x - a.p.x, b.p.z - a.p.z));
		if (slope > maxGrade + 0.01) errors.push(`Segment gradient ${(slope * 100).toFixed(1)} % exceeds ${Math.round(maxGrade * 100)} %.`);
		const c = segmentCost(req.kind, req.roadClass, req.lanes, grade, len);
		segments.push({ from: i - 1, to: i, grade, length: len, cost: c });
		cost += c;
	}

	if (req.kind === 'road' && req.lanes > ROAD_SPECS[req.roadClass].maxLanes) {
		errors.push(`${req.roadClass} roads allow at most ${ROAD_SPECS[req.roadClass].maxLanes} lanes per direction.`);
	}

	return {
		ok: errors.length === 0,
		errors: [...new Set(errors)],
		warnings: [...new Set(warnings)],
		request: req,
		points,
		segments,
		cost: Math.round(cost),
		length,
		junctions,
		profile: pArr.map((p, i) => ({ p, y: y[i] })),
	};
}

/**
 * Apply a validated plan to the network. Returns the created segment ids.
 * Re-resolves split anchors against the live network because one plan may
 * split the same original segment several times.
 */
export function applyPlan(net: NetworkState, plan: PathPlan): number[] {
	if (!plan.ok) return [];
	const req = plan.request;
	// original segment id → current pieces
	const pieces = new Map<number, number[]>();
	const resolveSplit = (origSeg: number, point: Vec2): number => {
		const list = pieces.get(origSeg) ?? [origSeg];
		let best = -1;
		let bestD = Infinity;
		let bestT = 0;
		for (const sid of list) {
			const s = net.segments[sid];
			if (!s) continue;
			const a = net.nodes[s.a]!, b = net.nodes[s.b]!;
			const dx = b.x - a.x, dz = b.z - a.z;
			const l2 = dx * dx + dz * dz;
			const t = l2 > 0 ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.z - a.z) * dz) / l2)) : 0;
			const d = Math.hypot(a.x + dx * t - point.x, a.z + dz * t - point.z);
			if (d < bestD) { bestD = d; best = sid; bestT = t; }
		}
		if (best < 0) return addNode(net, point.x, point.z, 0);
		const s = net.segments[best]!;
		if (bestT < 0.01) return s.a;
		if (bestT > 0.99) return s.b;
		const r = splitSegment(net, best, bestT);
		const next = list.filter(id => id !== best);
		next.push(r.first, r.second);
		pieces.set(origSeg, next);
		return r.node;
	};

	const nodeIds = plan.points.map(pt => {
		switch (pt.anchor.type) {
			case 'node': return pt.anchor.node;
			case 'split': return resolveSplit(pt.anchor.seg, pt.anchor.point);
			default: return addNode(net, pt.p.x, pt.p.z, pt.y);
		}
	});

	const speed = req.speedKmh ?? (req.kind === 'rail' ? 70 : ROAD_SPECS[req.roadClass].defaultSpeedKmh);
	const created: number[] = [];
	for (const ps of plan.segments) {
		const a = nodeIds[ps.from], b = nodeIds[ps.to];
		if (a === b) continue;
		created.push(addSegment(net, a, b, {
			kind: req.kind,
			roadClass: req.roadClass,
			lanes: req.kind === 'rail' ? 1 : req.lanes,
			oneWay: req.kind === 'rail' ? false : req.oneWay,
			speedKmh: speed,
			grade: ps.grade,
		}));
	}
	return created;
}

// ── helpers ───────────────────────────────────────────────────

function dedupe(pts: Vec2[]): Vec2[] {
	const out: Vec2[] = [];
	for (const p of pts) {
		const last = out[out.length - 1];
		if (!last || dist(last, p) > 1) out.push({ x: p.x, z: p.z });
	}
	return out;
}

function touchesAnchor(seg: Segment, a: Anchor): boolean {
	if (a.type === 'node') return seg.a === a.node || seg.b === a.node;
	if (a.type === 'split') return seg.id === a.seg;
	return false;
}

/**
 * For 'max': out[i] = max_j (v[j] − g·|s_i − s_j|) (lowest profile satisfying lower bounds).
 * For 'min': out[i] = min_j (v[j] + g·|s_i − s_j|).
 * Two linear passes.
 */
function envelope(s: number[], v: number[], g: number, mode: 'max' | 'min'): number[] {
	const out = v.slice();
	const n = s.length;
	if (mode === 'max') {
		for (let i = 1; i < n; i++) out[i] = Math.max(out[i], out[i - 1] - g * (s[i] - s[i - 1]));
		for (let i = n - 2; i >= 0; i--) out[i] = Math.max(out[i], out[i + 1] - g * (s[i + 1] - s[i]));
	} else {
		for (let i = 1; i < n; i++) out[i] = Math.min(out[i], out[i - 1] + g * (s[i] - s[i - 1]));
		for (let i = n - 2; i >= 0; i--) out[i] = Math.min(out[i], out[i + 1] + g * (s[i + 1] - s[i]));
	}
	return out;
}

