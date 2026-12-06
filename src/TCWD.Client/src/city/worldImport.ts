import type { BuiltGrid } from '../grid/GridBuilder';
import type { BaselineBuildingDef, ParcelDef, WorldDef } from '../sim/state';
import type { BuildingKind, Vec2 } from '../sim/core/types';
import type { CityInit } from '../sim/create';
import type { TransitDef } from '../sim/transit/importTransit';
import { GROUND_WATER, groundAt, loadCityFile, osmRef, ringArea, type CityFile, type CityKindCode } from './cityFile';

/**
 * Turn the real-city file into simulation input: grid cells → parcels (water
 * from the ground raster), streets → road graph, footprints → baseline
 * buildings, metro + S-train → starting transit. Runs once when founding.
 */
const KIND: Record<Exclude<CityKindCode, 'none'>, BuildingKind> = {
	res: 'residential',
	com: 'commercial',
	off: 'office',
	ind: 'industrial',
	sch: 'school',
	lei: 'leisure',
};

/** Real timetable frequency, minutes between trains (daytime). */
const HEADWAY_MIN = { metro: 4, stog: 10 };

export function buildWorldDef(file: CityFile, grid: BuiltGrid): WorldDef {
	const parcels: ParcelDef[] = grid.cells.map(c => ({
		id: c.index,
		x: c.center.x,
		z: c.center.y,
		area: polygonArea(c.vertices.map(v => ({ x: v.x, z: v.y }))),
		neighbors: c.neighbors.slice(),
		water: groundAt(file, c.center.x, c.center.y) === GROUND_WATER,
	}));
	const waterTris: Vec2[][] = [];
	for (const [x0, z0, x1, z1] of file.waterRects) {
		waterTris.push([{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }]);
		waterTris.push([{ x: x0, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }]);
	}
	const bounds = { minX: grid.bounds.minX, maxX: grid.bounds.maxX, minZ: grid.bounds.minY, maxZ: grid.bounds.maxY };
	return { parcels, waterTris, bounds };
}

export function baselineBuildings(file: CityFile): BaselineBuildingDef[] {
	const out: BaselineBuildingDef[] = [];
	file.buildings.forEach((b, i) => {
		if (b.k === 'none') return;
		const outer = b.r[0];
		const footprint = ringArea(outer) - b.r.slice(1).reduce((s, h) => s + ringArea(h), 0);
		if (footprint < 30) return;
		let x = 0, z = 0;
		const n = outer.length / 2;
		for (let k = 0; k < n; k++) { x += outer[k * 2]; z += outer[k * 2 + 1]; }
		x /= n; z /= n;
		out.push({ ref: osmRef(i), kind: KIND[b.k], x, z, footprint, heightM: b.h });
		// Shops and cafés under flats: a one-storey commercial unit sharing the building.
		if (b.k === 'res' && b.s > 0) {
			out.push({ ref: `${osmRef(i)}:shops`, kind: 'commercial', x, z, footprint: Math.min(footprint, b.s * 120), heightM: 3.2 });
		}
	});
	return out;
}

export function transitDef(file: CityFile): TransitDef {
	return {
		stations: file.stations.map(s => ({ name: s.name, x: s.x, z: s.z, y: s.y })),
		tracks: file.tracks,
		lines: file.lines.map(l => ({ name: l.name, color: l.color, stops: l.stops, circular: l.circular, headwayMin: HEADWAY_MIN[l.kind] / Math.max(1, l.services ?? 1) })),
	};
}

export function cityInitFromFile(file: CityFile, grid: BuiltGrid, name: string, seed: number): CityInit {
	return {
		name,
		seed,
		world: buildWorldDef(file, grid),
		roadGraph: file.roads,
		baselineBuildings: baselineBuildings(file),
		transit: transitDef(file),
	};
}

export async function buildCityInit(grid: BuiltGrid, name: string, seed: number): Promise<CityInit> {
	return cityInitFromFile(await loadCityFile(), grid, name, seed);
}

function polygonArea(pts: Vec2[]): number {
	let a = 0;
	for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += (pts[j].x + pts[i].x) * (pts[j].z - pts[i].z);
	return Math.abs(a / 2);
}
