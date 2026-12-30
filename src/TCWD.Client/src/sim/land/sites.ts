import type { Building, ParcelDef } from '../state';
import type { Vec2 } from '../core/types';

/**
 * Finding room to build. Parcels are small (about 160 m²), so a school or an
 * apartment block takes a cluster of neighbouring free ones. Pure functions,
 * shared by the placement preview (main thread) and the command (worker).
 */
export interface Site {
	parcels: number[];
	x: number;
	z: number;
	area: number;
}

/**
 * Grow a compact site from `start`: always add the free neighbour nearest the
 * starting point until the area is reached. Null when the open land around
 * here is too small.
 */
export function findSite(parcels: readonly ParcelDef[], isFree: (id: number) => boolean, start: number, areaM2: number): Site | null {
	if (start < 0 || !isFree(start)) return null;
	const o = parcels[start];
	const chosen: number[] = [];
	const edge = [start];
	const seen = new Set(edge);
	let area = 0;
	const maxR2 = (Math.sqrt(areaM2) * 1.15) ** 2;
	while (area < areaM2 * 0.95) {
		let best = -1, bd = Infinity;
		for (let i = 0; i < edge.length; i++) {
			const p = parcels[edge[i]];
			const d = (p.x - o.x) ** 2 + (p.z - o.z) ** 2;
			if (d < bd || (d === bd && edge[i] < edge[best])) { bd = d; best = i; }
		}
		if (best < 0 || bd > maxR2) return null;
		const id = edge[best];
		edge.splice(best, 1);
		chosen.push(id);
		area += parcels[id].area;
		for (const n of parcels[id].neighbors) {
			if (seen.has(n)) continue;
			seen.add(n);
			if (isFree(n)) edge.push(n);
		}
	}
	let x = 0, z = 0;
	for (const id of chosen) { x += parcels[id].x * parcels[id].area; z += parcels[id].z * parcels[id].area; }
	return { parcels: chosen, x: x / area, z: z / area, area };
}

/** Like findSite, but tries the free parcels around the click so a near miss still works. */
export function findSiteNear(parcels: readonly ParcelDef[], candidates: readonly number[], isFree: (id: number) => boolean, at: Vec2, areaM2: number): Site | null {
	const near = candidates.filter(isFree)
		.map(id => ({ id, d: (parcels[id].x - at.x) ** 2 + (parcels[id].z - at.z) ** 2 }))
		.sort((a, b) => a.d - b.d || a.id - b.id)
		.slice(0, 12);
	for (const c of near) {
		const s = findSite(parcels, isFree, c.id, areaM2);
		if (s) return s;
	}
	return null;
}

const ROOF_KINDS = new Set(['residential', 'commercial', 'office', 'industrial', 'school', 'leisure']);

/** Roofs a solar scheme centred here would cover: buildings without panels yet. */
export function solarRoofs(buildings: readonly (Building | null)[], ids: Iterable<number>, at: Vec2, radius: number, now: number): { ids: number[]; roofM2: number } {
	const taken: { x: number; z: number }[] = [];
	for (const b of buildings) if (b && b.kind === 'solar') taken.push(b);
	const out: number[] = [];
	let roofM2 = 0;
	for (const id of ids) {
		const b = buildings[id];
		if (!b || b.abandoned || b.openAt > now || !ROOF_KINDS.has(b.kind) || b.ref.endsWith(':shops')) continue;
		if (Math.hypot(b.x - at.x, b.z - at.z) > radius) continue;
		if (taken.some(t => Math.hypot(b.x - t.x, b.z - t.z) <= radius)) continue;
		out.push(id);
		roofM2 += b.footprint * 0.6; // chimneys, terraces and shaded edges stay clear
	}
	return { ids: out, roofM2: Math.round(roofM2) };
}
