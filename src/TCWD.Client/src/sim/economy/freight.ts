import type { Simulation } from '../Simulation';
import { MINUTES_PER_DAY } from '../core/types';
import { ECONOMY } from '../config';
import { randInt, stochasticRound } from '../core/rng';

/**
 * Goods and service vehicles.
 *
 * Freight: every commercial building needs truckloads proportional to its
 * jobs. Each load is sourced from the industrial building with spare output
 * that is quickest to reach by road; with no local supplier the load is
 * imported from a highway/arterial gateway at the edge of the network (more
 * traffic, lower margins).
 *
 * Service: service depots send vehicles to residential buildings within their
 * radius, prioritising those unserved longest. Uncovered buildings decline.
 *
 * Trucks are counted 1:1 (not scaled) with a pce of 2.5.
 */
export const TRUCK_PCE = 2.5;

export function scheduleDailyVehicles(sim: Simulation): void {
	const st = sim.state;
	const dayStart = sim.day * MINUTES_PER_DAY;
	const queue = st.freightQueue;

	// ── Freight ──
	const industrial = (sim.byKind.get('industrial') ?? []).map(id => st.buildings[id]!).filter(b => sim.access.has(b.id));
	const output = new Map<number, number>();
	for (const b of industrial) {
		const fill = b.capacity > 0 ? Math.min(1, b.workersYesterday / b.capacity) : 0;
		output.set(b.id, b.capacity * ECONOMY.trucksPerIndustrialJobDay * Math.max(0.2, fill));
	}
	const gateways = findGateways(sim);

	for (const id of sim.byKind.get('commercial') ?? []) {
		const c = st.buildings[id]!;
		const ca = sim.access.get(id);
		if (!ca) continue;
		const loads = stochasticRound(st.rng, c.capacity * ECONOMY.trucksPerCommercialJobDay);
		c.goodsNeeded = loads;
		if (loads === 0) continue;
		const tree = sim.router.carTree(ca.node);
		for (let i = 0; i < loads; i++) {
			let best = -1;
			let bestT = Infinity;
			for (const ind of industrial) {
				if ((output.get(ind.id) ?? 0) < 1) continue;
				const t = tree.dist[sim.access.get(ind.id)!.node];
				if (t < bestT) { bestT = t; best = ind.id; }
			}
			const at = dayStart + 6 * 60 + randInt(st.rng, 12 * 60);
			if (best >= 0) {
				output.set(best, output.get(best)! - 1);
				queue.push({ at, origin: best, dest: id, purpose: 'freight', returnTrip: false });
			} else if (gateways.length) {
				// Import: origin -1 encodes "gateway node", picked deterministically.
				const g = gateways[randInt(st.rng, gateways.length)];
				queue.push({ at, origin: -1 - g, dest: id, purpose: 'freight', returnTrip: false });
			}
		}
	}

	// ── Service ──
	const depots = sim.byKind.get('serviceDepot') ?? [];
	const funding = st.economy.funding.services;
	for (const did of depots) {
		const d = st.buildings[did]!;
		if (!sim.access.has(did)) continue;
		const homes = sim.buildingsNear(d, ECONOMY.serviceRadiusM).filter(b => b.kind === 'residential' && !b.abandoned);
		homes.sort((a, b) => b.daysUnserviced - a.daysUnserviced || a.id - b.id);
		const trips = Math.ceil((homes.length / 3) * Math.min(1.5, funding));
		for (let i = 0; i < Math.min(trips, homes.length); i++) {
			const at = dayStart + 7 * 60 + randInt(st.rng, 9 * 60);
			queue.push({ at, origin: did, dest: homes[i].id, purpose: 'service', returnTrip: false });
		}
	}

	queue.sort((a, b) => a.at - b.at || a.dest - b.dest);
}

export function processVehicleQueue(sim: Simulation): void {
	const st = sim.state;
	const q = st.freightQueue;
	const now = st.tick;
	let i = 0;
	while (i < q.length && q[i].at <= now) {
		const job = q[i++];
		let trip;
		if (job.origin <= -1) {
			const node = -1 - job.origin;
			trip = planFromNode(sim, node, job.dest, now);
		} else {
			trip = sim.router.planVehicleTrip(job.origin, job.dest, job.purpose, now);
		}
		if (!trip) continue;
		trip.purpose = job.purpose;
		if (job.returnTrip) trip.person = -2; // empty return run: no delivery on arrival
		sim.startTrip(trip, 1, job.purpose === 'freight' ? TRUCK_PCE : 2);
		if (!job.returnTrip && job.origin >= 0) {
			// empty return run once delivered
			const back = Math.ceil(trip.arrive) + 15;
			insertSorted(q, { at: back, origin: job.dest, dest: job.origin, purpose: job.purpose, returnTrip: true });
		}
	}
	if (i > 0) q.splice(0, i);
}

function insertSorted(q: Simulation['state']['freightQueue'], item: Simulation['state']['freightQueue'][number]): void {
	let lo = 0, hi = q.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (q[mid].at <= item.at) lo = mid + 1;
		else hi = mid;
	}
	q.splice(lo, 0, item);
}

function planFromNode(sim: Simulation, node: number, dest: number, now: number) {
	const st = sim.state;
	const da = sim.access.get(dest);
	if (!da || !st.network.nodes[node]) return null;
	const tree = sim.router.carTree(node);
	if (!isFinite(tree.dist[da.node])) return null;
	const edges = sim.roads.treePath(tree, da.node)!;
	const nodes = [node];
	let t = now;
	let worst: [number, number] = [-1, 0];
	for (const e of edges) {
		nodes.push(sim.roads.to[e]);
		t += sim.roads.time[e];
		if (sim.roads.vc[e] > worst[1]) worst = [sim.roads.seg[e], sim.roads.vc[e]];
	}
	return {
		id: -1, person: -1, purpose: 'freight' as const, mode: 'car' as const, origin: -1, dest,
		depart: now, arrive: t,
		legs: [{ mode: 'car' as const, nodes, line: -1, fromIdx: -1, toIdx: -1, t0: now, t1: t, from: null, to: null }],
		bottleneckSeg: worst[0], bottleneckVC: worst[1], genCost: t - now,
	};
}

/**
 * Gateways: dead-end arterial/highway/collector nodes near the edge of the
 * network's bounding box, where goods enter from outside the map.
 */
export function findGateways(sim: Simulation): number[] {
	const st = sim.state;
	let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
	for (const n of st.network.nodes) {
		if (!n) continue;
		minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x);
		minZ = Math.min(minZ, n.z); maxZ = Math.max(maxZ, n.z);
	}
	const margin = Math.max(150, (maxX - minX) * 0.06);
	const out: number[] = [];
	for (const n of st.network.nodes) {
		if (!n) continue;
		const segs = sim.net.segmentsAt(n.id).map(id => st.network.segments[id]!).filter(s => s.kind === 'road');
		if (segs.length !== 1) continue;
		if (segs[0].roadClass === 'local') continue;
		const edge = n.x - minX < margin || maxX - n.x < margin || n.z - minZ < margin || maxZ - n.z < margin;
		if (edge) out.push(n.id);
	}
	return out;
}
