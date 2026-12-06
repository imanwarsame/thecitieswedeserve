import type { Simulation } from '../Simulation';
import type { Vec2 } from '../core/types';
import { LAND } from '../config';
import { WORKPLACE_KINDS } from '../agents/population';

/**
 * Accessibility: how many jobs can be reached from a place within 15 / 30 /
 * 45 minutes. Computed daily on a coarse sample of street nodes (one per
 * ~220 m cell) to keep the cost bounded, and on demand for isochrones and
 * impact reports.
 */
export function jobsByNode(sim: Simulation): Map<number, number> {
	const st = sim.state;
	const out = new Map<number, number>();
	for (const k of WORKPLACE_KINDS) {
		for (const id of sim.byKind.get(k) ?? []) {
			const a = sim.access.get(id);
			if (!a) continue;
			out.set(a.node, (out.get(a.node) ?? 0) + st.buildings[id]!.capacity);
		}
	}
	return out;
}

export function sampleNodes(sim: Simulation): number[] {
	const st = sim.state;
	const g = LAND.accessSampleGridM;
	const best = new Map<string, { id: number; d: number }>();
	for (const n of st.network.nodes) {
		if (!n || !sim.net.nodeHasKind(n.id, 'road')) continue;
		const ix = Math.floor(n.x / g), iz = Math.floor(n.z / g);
		const cx = (ix + 0.5) * g, cz = (iz + 0.5) * g;
		const d = Math.hypot(n.x - cx, n.z - cz);
		const key = `${ix},${iz}`;
		const cur = best.get(key);
		if (!cur || d < cur.d || (d === cur.d && n.id < cur.id)) best.set(key, { id: n.id, d });
	}
	return [...best.values()].map(v => v.id).sort((a, b) => a - b);
}

export interface Catchment {
	jobs15: number;
	jobs30: number;
	jobs45: number;
	carJobs30: number;
}

export function catchmentFromNode(sim: Simulation, node: number, jobs: Map<number, number>): Catchment {
	const tt = sim.router.transitTree(node);
	const ct = sim.router.carTree(node);
	let j15 = 0, j30 = 0, j45 = 0, c30 = 0;
	for (const [n, count] of jobs) {
		const t = tt.real[n];
		if (t <= 15) j15 += count;
		if (t <= 30) j30 += count;
		if (t <= 45) j45 += count;
		if (ct.dist[n] + 4 <= 30) c30 += count;
	}
	return { jobs15: j15, jobs30: j30, jobs45: j45, carJobs30: c30 };
}

export function catchmentAt(sim: Simulation, p: Vec2): Catchment {
	const n = sim.net.nearestNode(p, 400, nn => sim.net.nodeHasKind(nn.id, 'road'));
	if (!n) return { jobs15: 0, jobs30: 0, jobs45: 0, carJobs30: 0 };
	return catchmentFromNode(sim, n.id, jobsByNode(sim));
}

export function computeAccessibility(sim: Simulation): void {
	const st = sim.state;
	const jobs = jobsByNode(sim);
	st.telemetry.accessSamples = sampleNodes(sim).map(node => ({ node, ...catchmentFromNode(sim, node, jobs) }));
}

/** Per-node travel minutes from a point, for isochrone overlays. */
export function isochrone(sim: Simulation, p: Vec2, mode: 'transit' | 'car'): { node: number; minutes: number }[] {
	const n = sim.net.nearestNode(p, 400, nn => sim.net.nodeHasKind(nn.id, 'road') || nn.stop === 'metro');
	if (!n) return [];
	const out: { node: number; minutes: number }[] = [];
	if (mode === 'transit') {
		const tt = sim.router.transitTree(n.id);
		for (let i = 0; i < sim.state.network.nodes.length; i++) if (tt.real[i] <= 60) out.push({ node: i, minutes: tt.real[i] });
	} else {
		const ct = sim.router.carTree(n.id);
		for (let i = 0; i < sim.state.network.nodes.length; i++) if (ct.dist[i] <= 60) out.push({ node: i, minutes: ct.dist[i] });
	}
	return out;
}
