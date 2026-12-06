import { GridConfig } from '../grid/GridConfig';

/**
 * The real city the game is founded on, cut from OpenStreetMap by
 * tools/osm-import/convert.mjs. Metres on a local plane: x east, z south.
 */
export type CityKindCode = 'res' | 'com' | 'off' | 'ind' | 'sch' | 'lei' | 'none';

export interface CityFileBuilding {
	k: CityKindCode;
	/** Height in metres. */
	h: number;
	/** Floors. */
	f: number;
	/** Shops and cafés on the ground floor (residential only). */
	s: number;
	/** Outline then courtyards, each flat [x, z, x, z, …]. */
	r: number[][];
}

export interface CityFile {
	name: string;
	source: string;
	osmTimestamp?: string;
	origin: { lat: number; lon: number };
	hexRadius: number;
	/** Ground classes on a raster, run-length encoded [class, count, …]: 0 land, 1 water, 2 green. */
	ground: { x0: number; z0: number; cell: number; w: number; h: number; rle: number[] };
	/** Water as merged rectangles [x0, z0, x1, z1] for the simulation's point-in-water test. */
	waterRects: number[][];
	buildings: CityFileBuilding[];
	roads: { nodes: number[][]; segs: number[][] };
	stations: { name: string; x: number; z: number; y: number; kind: 'metro' | 'stog' }[];
	tracks: { a: number; b: number; pts: number[] }[];
	/** services: how many real lines run this exact stopping pattern (M1 + M2 → 2). */
	lines: { ref: string; name: string; color: string; kind: 'metro' | 'stog'; stops: number[]; circular: boolean; services?: number }[];
}

export const GROUND_LAND = 0, GROUND_WATER = 1, GROUND_GREEN = 2;

const CITY_FILE_URL = '/cities/copenhagen.json';
let pending: Promise<CityFile> | null = null;

/** Fetch the city file once; later calls share the same promise. */
export function loadCityFile(): Promise<CityFile> {
	if (!pending) {
		pending = fetch(CITY_FILE_URL)
			.then(r => {
				if (!r.ok) throw new Error(`Could not load the city map (${r.status}).`);
				return r.json() as Promise<CityFile>;
			})
			.then(f => {
				if (f.hexRadius !== GridConfig.townHexRadius) {
					throw new Error(`City map was cut for a ${f.hexRadius} m hex but the grid is ${GridConfig.townHexRadius} m.`);
				}
				return f;
			});
		pending.catch(() => { pending = null; });
	}
	return pending;
}

const decoded = new WeakMap<CityFile, Uint8Array>();

/** Ground raster, row-major from (x0, z0). */
export function groundRaster(f: CityFile): Uint8Array {
	let out = decoded.get(f);
	if (out) return out;
	const g = f.ground;
	out = new Uint8Array(g.w * g.h);
	let c = 0;
	for (let i = 0; i < g.rle.length; i += 2) {
		out.fill(g.rle[i], c, c + g.rle[i + 1]);
		c += g.rle[i + 1];
	}
	decoded.set(f, out);
	return out;
}

export function groundAt(f: CityFile, x: number, z: number): number {
	const g = f.ground;
	const i = Math.floor((x - g.x0) / g.cell), j = Math.floor((z - g.z0) / g.cell);
	if (i < 0 || j < 0 || i >= g.w || j >= g.h) return GROUND_LAND;
	return groundRaster(f)[j * g.w + i];
}

/** Render/sim key of a city-file building. */
export function osmRef(index: number): string {
	return `osm:${index}`;
}

/** Signed-area-free polygon area of a flat ring. */
export function ringArea(r: readonly number[]): number {
	let a = 0;
	const n = r.length / 2;
	for (let i = 0, j = n - 1; i < n; j = i++) a += (r[j * 2] + r[i * 2]) * (r[j * 2 + 1] - r[i * 2 + 1]);
	return Math.abs(a / 2);
}
