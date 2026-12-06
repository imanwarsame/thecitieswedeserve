import type { NetNode } from '../state';
import type { LinePattern } from './lines';
import { TRANSIT_SPECS } from '../config';

/**
 * Transit vehicle positions are a pure function of the line pattern and the
 * simulation time: vehicles are evenly spaced around the cycle. Both the
 * worker (for inspection) and the renderer (for drawing) use this, so no
 * per-vehicle state is simulated or transferred.
 */
export interface VehiclePos {
	line: number;
	vehicle: number;
	x: number;
	z: number;
	y: number;
	heading: number;
	/** Pattern index of the leg being driven (or the stop it is dwelling at). */
	legIdx: number;
	atStop: boolean;
}

export function vehiclePositions(
	p: LinePattern,
	nodes: readonly (NetNode | null)[],
	time: number,
	out: VehiclePos[] = [],
): VehiclePos[] {
	if (!p.valid || p.effectiveVehicles <= 0 || p.cycleMin <= 0) return out;
	const count = Math.max(1, Math.floor(p.effectiveVehicles));
	const spec = TRANSIT_SPECS[p.mode];
	const layoverEach = spec.layoverMin;
	// Timeline: legs in order; layover after the last leg (circular) or at both terminals.
	const terminalIdx = p.stops.length > 1 ? findTurnaround(p) : -1;
	for (let v = 0; v < count; v++) {
		let tau = ((time + (v * p.cycleMin) / count) % p.cycleMin + p.cycleMin) % p.cycleMin;
		let placed = false;
		for (let k = 0; k < p.legs.length && !placed; k++) {
			if (k === 0 || k === terminalIdx) {
				if (tau < layoverEach) {
					const n = nodes[p.stops[k]];
					if (n) out.push({ line: p.lineId, vehicle: v, x: n.x, z: n.z, y: n.y, heading: legHeading(p.legs[k].nodes, nodes, 'start'), legIdx: k, atStop: true });
					placed = true;
					break;
				}
				tau -= layoverEach;
			}
			const leg = p.legs[k];
			if (tau < leg.rideMin) {
				const moving = Math.max(0.01, leg.rideMin - spec.dwellMin);
				if (tau >= moving) {
					const n = nodes[p.stops[(k + 1) % p.stops.length]];
					if (n) out.push({ line: p.lineId, vehicle: v, x: n.x, z: n.z, y: n.y, heading: legHeading(leg.nodes, nodes, 'end'), legIdx: k, atStop: true });
				} else {
					const pos = alongNodes(leg.nodes, nodes, tau / moving);
					out.push({ line: p.lineId, vehicle: v, ...pos, legIdx: k, atStop: false });
				}
				placed = true;
			} else {
				tau -= leg.rideMin;
			}
		}
	}
	return out;
}

/** Direction of travel at the start or end of a leg, so vehicles waiting at a stop line up with the track. */
function legHeading(path: readonly number[], nodes: readonly (NetNode | null)[], at: 'start' | 'end'): number {
	if (path.length < 2) return 0;
	const [i, j] = at === 'start' ? [0, 1] : [path.length - 2, path.length - 1];
	const a = nodes[path[i]], b = nodes[path[j]];
	return a && b ? Math.atan2(b.x - a.x, b.z - a.z) : 0;
}

/** For ping-pong patterns, the index of the far terminal (where the second layover happens). */
function findTurnaround(p: LinePattern): number {
	const n = p.stops.length;
	// ping-pong pattern A,B,C,B: turnaround at index where the next stop equals the previous one
	for (let k = 1; k < n; k++) {
		if (p.stops[(k + 1) % n] === p.stops[k - 1]) return k;
	}
	return -1;
}

/** Position at fraction f (0..1) along a node path, by length. */
export function alongNodes(path: readonly number[], nodes: readonly (NetNode | null)[], f: number): { x: number; z: number; y: number; heading: number } {
	if (path.length === 0) return { x: 0, z: 0, y: 0, heading: 0 };
	const pts = path.map(id => nodes[id]).filter((n): n is NetNode => !!n);
	if (pts.length === 1) return { x: pts[0].x, z: pts[0].z, y: pts[0].y, heading: 0 };
	let total = 0;
	for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
	let s = Math.max(0, Math.min(1, f)) * total;
	for (let i = 1; i < pts.length; i++) {
		const a = pts[i - 1], b = pts[i];
		const l = Math.hypot(b.x - a.x, b.z - a.z);
		if (s <= l || i === pts.length - 1) {
			const t = l > 0 ? Math.min(1, s / l) : 0;
			return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, y: a.y + (b.y - a.y) * t, heading: Math.atan2(b.x - a.x, b.z - a.z) };
		}
		s -= l;
	}
	const last = pts[pts.length - 1];
	return { x: last.x, z: last.z, y: last.y, heading: 0 };
}
