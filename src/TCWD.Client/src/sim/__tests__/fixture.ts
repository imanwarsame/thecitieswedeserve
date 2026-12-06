import type { BaselineBuildingDef, ParcelDef, WorldDef } from '../state';
import type { Vec2 } from '../core/types';
import { createCity } from '../create';

/**
 * Synthetic test city: 1600 m × 1000 m, a north–south river 100 m wide at
 * x ∈ [-50, 50], a street grid on each bank with no crossing, homes on the
 * west bank and jobs/shops on the east bank. Without a bridge, the two halves
 * are disconnected, which makes infrastructure effects easy to assert.
 */
export const RIVER_HALF = 50;
export const W = 800, H = 500;

export function makeWorld(): WorldDef {
	const parcels: ParcelDef[] = [];
	const step = 40;
	const cols = Math.floor((2 * W) / step), rows = Math.floor((2 * H) / step);
	for (let r = 0; r < rows; r++) {
		for (let c = 0; c < cols; c++) {
			const x = -W + step / 2 + c * step;
			const z = -H + step / 2 + r * step;
			const id = parcels.length;
			const neighbors: number[] = [];
			if (c > 0) neighbors.push(id - 1);
			if (c < cols - 1) neighbors.push(id + 1);
			if (r > 0) neighbors.push(id - cols);
			if (r < rows - 1) neighbors.push(id + cols);
			parcels.push({ id, x, z, area: step * step, neighbors, water: Math.abs(x) < RIVER_HALF });
		}
	}
	const a = { x: -RIVER_HALF, z: -H - 50 }, b = { x: RIVER_HALF, z: -H - 50 };
	const c = { x: RIVER_HALF, z: H + 50 }, d = { x: -RIVER_HALF, z: H + 50 };
	return {
		parcels,
		waterTris: [[a, b, c], [a, c, d]],
		bounds: { minX: -W, maxX: W, minZ: -H, maxZ: H },
	};
}

/** Road polygon for a straight street between two points (width w). */
export function streetPoly(p: Vec2, q: Vec2, w = 10): Vec2[] {
	const dx = q.x - p.x, dz = q.z - p.z;
	const l = Math.hypot(dx, dz);
	const nx = (-dz / l) * (w / 2), nz = (dx / l) * (w / 2);
	return [
		{ x: p.x + nx, z: p.z + nz }, { x: q.x + nx, z: q.z + nz },
		{ x: q.x - nx, z: q.z - nz }, { x: p.x - nx, z: p.z - nz },
	];
}

/** Street grid on both banks (200 m blocks), one polygon per block edge. */
export function makeRoadPolygons(): Vec2[][] {
	const polys: Vec2[][] = [];
	const xsWest = [-700, -500, -300, -100];
	const xsEast = [100, 300, 500, 700];
	const zs = [-400, -200, 0, 200, 400];
	for (const xs of [xsWest, xsEast]) {
		for (const z of zs) for (let i = 1; i < xs.length; i++) polys.push(streetPoly({ x: xs[i - 1], z }, { x: xs[i], z }));
		for (const x of xs) for (let i = 1; i < zs.length; i++) polys.push(streetPoly({ x, z: zs[i - 1] }, { x, z: zs[i] }));
	}
	return polys;
}

export function makeBaselineBuildings(): BaselineBuildingDef[] {
	const out: BaselineBuildingDef[] = [];
	let k = 0;
	for (const x of [-620, -400, -200]) for (const z of [-300, -100, 100, 300]) {
		out.push({ ref: `h:${k++}`, kind: 'residential', x, z, footprint: 900, heightM: 15 });
	}
	for (const x of [200, 400]) for (const z of [-300, -100, 100, 300]) {
		out.push({ ref: `o:${k++}`, kind: 'office', x, z, footprint: 800, heightM: 12 });
	}
	for (const z of [-100, 100]) out.push({ ref: `c:${k++}`, kind: 'commercial', x: 600, z, footprint: 600, heightM: 6 });
	out.push({ ref: `cw:${k++}`, kind: 'commercial', x: -500, z: 0, footprint: 600, heightM: 6 });
	out.push({ ref: `s:${k++}`, kind: 'school', x: -300, z: 200, footprint: 1200, heightM: 8 });
	return out;
}

export function makeCity(seed = 7) {
	return createCity({
		name: 'Testville',
		seed,
		world: makeWorld(),
		roadPolygons: makeRoadPolygons(),
		baselineBuildings: makeBaselineBuildings(),
	});
}
