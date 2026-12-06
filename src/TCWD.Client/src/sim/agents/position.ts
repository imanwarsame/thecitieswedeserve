import type { Leg, NetNode, Trip } from '../state';
import type { LinePattern } from '../transit/lines';
import { alongNodes } from '../transit/vehicles';

/**
 * Where a travelling agent is at a given time, derived purely from its trip
 * legs (no per-frame state). Shared by the worker (inspection, heat maps) and
 * the renderer (drawing moving agents).
 */
export interface AgentPos {
	x: number;
	z: number;
	y: number;
	heading: number;
	leg: Leg;
	legIndex: number;
}

export function tripPosition(
	trip: Trip,
	nodes: readonly (NetNode | null)[],
	patterns: ReadonlyMap<number, LinePattern>,
	time: number,
): AgentPos | null {
	for (let i = 0; i < trip.legs.length; i++) {
		const leg = trip.legs[i];
		if (time < leg.t0 || time >= leg.t1) continue;
		const f = leg.t1 > leg.t0 ? (time - leg.t0) / (leg.t1 - leg.t0) : 0;
		if (leg.mode === 'bus' || leg.mode === 'metro') {
			const p = patterns.get(leg.line);
			if (!p || !p.valid) return null;
			const path = patternPath(p, leg.fromIdx, leg.toIdx);
			return { ...alongNodes(path, nodes, f), leg, legIndex: i };
		}
		if (leg.nodes.length >= 2) return { ...alongNodes(leg.nodes, nodes, f), leg, legIndex: i };
		if (leg.from && leg.to) {
			return {
				x: leg.from.x + (leg.to.x - leg.from.x) * f,
				z: leg.from.z + (leg.to.z - leg.from.z) * f,
				y: 0,
				heading: Math.atan2(leg.to.x - leg.from.x, leg.to.z - leg.from.z),
				leg, legIndex: i,
			};
		}
		return null;
	}
	return null;
}

/** Concatenated node path of a pattern between two stop indices (wrapping). */
export function patternPath(p: LinePattern, fromIdx: number, toIdx: number): number[] {
	const out: number[] = [];
	const n = p.stops.length;
	let k = fromIdx;
	let guard = 0;
	while (k !== toIdx && guard++ < n + 1) {
		const leg = p.legs[k];
		if (!leg) break;
		if (out.length) out.push(...leg.nodes.slice(1));
		else out.push(...leg.nodes);
		k = (k + 1) % n;
	}
	return out;
}
