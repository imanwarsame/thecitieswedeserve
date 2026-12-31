import type { NetworkState, TransitLine } from '../state';
import type { NetworkIndex } from '../network/Network';
import type { RoadGraph } from '../routing/RoadGraph';
import { componentOf, segmentFreeFlowMin } from '../network/Network';
import { TRANSIT_SPECS } from '../config';
import { MinHeap } from '../core/MinHeap';

/**
 * Derived, per-line operating pattern: the actual node path the vehicles
 * follow, ride times between stops, cycle time, headway and capacity.
 *
 * A non-circular line runs as a "ping-pong": A→B→C→B→A. Its pattern lists the
 * stops in travel order (A,B,C,B) with a closing leg back to A, so both
 * directions are separate pattern positions with separate loads.
 */
export interface PatternLeg {
	nodes: number[]; // node path from stop k to stop k+1 (inclusive)
	segs: number[];
	rideMin: number;
	lengthM: number;
}

export interface LinePattern {
	lineId: number;
	mode: TransitLine['mode'];
	valid: boolean;
	errors: string[];
	stops: number[]; // pattern stop node ids
	legs: PatternLeg[]; // legs[k]: stops[k] → stops[(k+1) % n]
	cycleMin: number;
	headwayMin: number;
	effectiveVehicles: number;
	capacityPerHour: number;
	lengthM: number;
}

export function deriveLinePattern(
	line: TransitLine,
	net: NetworkState,
	index: NetworkIndex,
	roads: RoadGraph,
	transitFunding: number,
): LinePattern {
	const errors: string[] = [];
	const spec = TRANSIT_SPECS[line.mode];
	const out: LinePattern = {
		lineId: line.id, mode: line.mode, valid: false, errors, stops: [], legs: [],
		cycleMin: 0, headwayMin: Infinity, effectiveVehicles: 0, capacityPerHour: 0, lengthM: 0,
	};

	const stops = line.stops.filter((id, i, arr) => i === 0 || id !== arr[i - 1]);
	if (stops.length < 2) errors.push('A line needs at least two stops.');
	if (line.circular && stops.length < 3) errors.push('A circular line needs at least three stops.');
	for (const id of stops) {
		const n = net.nodes[id];
		if (!n) errors.push('A stop on this line was demolished.');
		else if (n.stop !== line.mode) errors.push(`${n.stopName || 'Stop ' + id} is not a ${line.mode} stop.`);
	}
	if (line.vehicles < 1) errors.push('Assign at least one vehicle.');
	if (errors.length) return out;

	// Travel-order pattern
	let pattern: number[];
	if (line.circular) {
		pattern = stops[0] === stops[stops.length - 1] ? stops.slice(0, -1) : stops.slice();
	} else {
		pattern = [...stops, ...stops.slice(1, -1).reverse()];
	}

	if (line.mode === 'metro') {
		const comp = componentOf(net, index, pattern[0], 'rail');
		let hasDepot = false;
		for (const id of comp) if (net.nodes[id]?.depot) { hasDepot = true; break; }
		if (!hasDepot) errors.push('Metro lines need a depot connected to their track.');
	}

	const legs: PatternLeg[] = [];
	for (let k = 0; k < pattern.length; k++) {
		const a = pattern[k];
		const b = pattern[(k + 1) % pattern.length];
		const leg = line.mode === 'bus' ? busLeg(roads, a, b) : railLeg(net, index, a, b);
		if (!leg) {
			const na = net.nodes[a]!, nb = net.nodes[b]!;
			errors.push(`No ${line.mode === 'bus' ? 'road' : 'track'} connection between ${na.stopName || 'stop ' + a} and ${nb.stopName || 'stop ' + b}.${line.mode === 'bus' ? ' One of them may be on a one-way street or a road that leaves the map: try a stop nearby.' : ''}`);
			continue;
		}
		leg.rideMin += spec.dwellMin;
		legs.push(leg);
	}
	if (errors.length) return out;

	const layovers = line.circular ? 1 : 2;
	const cycleMin = legs.reduce((s, l) => s + l.rideMin, 0) + spec.layoverMin * layovers;
	const effectiveVehicles = Math.max(0, line.vehicles * Math.min(1, transitFunding));
	const headwayMin = effectiveVehicles > 0 ? cycleMin / effectiveVehicles : Infinity;

	out.valid = true;
	out.stops = pattern;
	out.legs = legs;
	out.cycleMin = cycleMin;
	out.effectiveVehicles = effectiveVehicles;
	out.headwayMin = headwayMin;
	out.capacityPerHour = headwayMin < Infinity ? spec.vehicleCapacity * (60 / headwayMin) : 0;
	out.lengthM = legs.reduce((s, l) => s + l.lengthM, 0);
	return out;
}

function busLeg(roads: RoadGraph, a: number, b: number): PatternLeg | null {
	const edges = roads.path(a, b, e => roads.edgeTimeForBus(e));
	if (!edges) return null;
	const nodes = [a];
	const segs: number[] = [];
	let rideMin = 0;
	let lengthM = 0;
	for (const e of edges) {
		nodes.push(roads.to[e]);
		segs.push(roads.seg[e]);
		rideMin += roads.edgeTimeForBus(e) * 1.12; // buses are slower than cars
		lengthM += roads.lengthM[e];
	}
	return { nodes, segs, rideMin, lengthM };
}

function railLeg(net: NetworkState, index: NetworkIndex, a: number, b: number): PatternLeg | null {
	const dist = new Map<number, number>([[a, 0]]);
	const prev = new Map<number, { node: number; seg: number }>();
	const heap = new MinHeap<number>();
	heap.push(0, a);
	while (heap.size) {
		const { priority: d, value: u } = heap.pop()!;
		if (u === b) break;
		if (d > (dist.get(u) ?? Infinity)) continue;
		for (const sid of index.segmentsAt(u)) {
			const s = net.segments[sid]!;
			if (s.kind !== 'rail') continue;
			const v = s.a === u ? s.b : s.a;
			const nd = d + s.length;
			if (nd < (dist.get(v) ?? Infinity)) {
				dist.set(v, nd);
				prev.set(v, { node: u, seg: sid });
				heap.push(nd, v);
			}
		}
	}
	if (!dist.has(b) || a === b) return a === b ? null : null;
	const nodes = [b];
	const segs: number[] = [];
	let rideMin = 0;
	let lengthM = 0;
	for (let v = b; v !== a; ) {
		const p = prev.get(v)!;
		const s = net.segments[p.seg]!;
		segs.push(p.seg);
		rideMin += segmentFreeFlowMin(s);
		lengthM += s.length;
		nodes.push(p.node);
		v = p.node;
	}
	nodes.reverse();
	segs.reverse();
	// acceleration/braking allowance per stop-to-stop leg
	return { nodes, segs, rideMin: rideMin + 0.6, lengthM };
}
