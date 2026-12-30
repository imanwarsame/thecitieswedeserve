import * as THREE from 'three';
import type { Building } from '../../sim/state';
import type { BuiltGrid } from '../../grid/GridBuilder';
import type { CityFile } from '../../city/cityFile';
import { HOUSING, KIND_SPECS, POWER } from '../../sim/config';
import { FootprintBuildings, writeState } from './FootprintBuildings';
import { FacadeBuilder, facadeMaterial, lookOf, seedOf, Surface, type Look, type VertexRange } from './facades';
import { crane, hasPlantModel, plantGeometry, turbine } from './plants';
import { RibbonBuilder, swapGeometry } from './ribbons';

/**
 * Buildings from the worker's buildings mirror.
 *  - Baseline buildings are the real city's footprints (FootprintBuildings).
 *  - Grown buildings, housing projects, schools and depots are extruded from
 *    the parcels they stand on, with the same façades.
 *  - Power and water plants have their own models (plants.ts). Rooftop solar
 *    is drawn as panels on the roofs it covers.
 *  - Anything not open yet is a building site: a bare frame that rises month
 *    by month beside a crane.
 */
const FLOOR_M = 3.1;
const LOOK: Partial<Record<Building['kind'], Look>> = {
	residential: 'res', commercial: 'com', office: 'off', industrial: 'ind', serviceDepot: 'ind', dataCentre: 'ind', school: 'sch', leisure: 'lei',
};
const FRAME = new THREE.Color('#b3aea4');
const GRASS = new THREE.Color('#7d9a58');
const PATH = new THREE.Color('#cbbd9d');

export interface CutDistricts { power: ReadonlySet<number>; of: Int32Array }

export class BuildingRenderer {
	readonly group = new THREE.Group();
	private grid: BuiltGrid;
	private footprints: FootprintBuildings | null = null;
	private buildings: readonly (Building | null)[] = [];
	private now = 0;
	private cut: CutDistricts | null = null;
	private grown: THREE.Mesh;
	private grownRanges = new Map<number, VertexRange>();
	/** Building sites' cranes and parks' lawns. */
	private extras: THREE.Mesh;
	private plants = new Map<number, THREE.Object3D>();
	private rotors: THREE.Mesh[] = [];
	private plantMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0.05, side: THREE.DoubleSide, fog: false });
	private solar: { x: number; z: number }[] = [];

	constructor(parent: THREE.Object3D, grid: BuiltGrid) {
		this.group.name = 'city-buildings';
		this.grid = grid;
		this.grown = new THREE.Mesh(new THREE.BufferGeometry(), facadeMaterial());
		this.extras = new THREE.Mesh(new THREE.BufferGeometry(), this.plantMat);
		for (const m of [this.grown, this.extras]) { m.castShadow = true; m.receiveShadow = true; this.group.add(m); }
		parent.add(this.group);
	}

	/** The real city's footprints arrive once the city file has loaded. */
	setCityFile(file: CityFile): void {
		if (this.footprints) return;
		this.footprints = new FootprintBuildings(file);
		this.group.add(this.footprints.mesh);
		this.refreshStates();
	}

	/** Whether anything is being built, so its progress needs redrawing now and then. */
	get building(): boolean {
		return this.buildings.some(b => b && b.openAt > this.now);
	}

	setBuildings(buildings: readonly (Building | null)[], now: number): void {
		this.buildings = buildings;
		this.now = now;
		this.solar = buildings.filter((b): b is Building => !!b && b.kind === 'solar' && b.openAt <= now);
		this.rebuild();
		this.refreshStates();
	}

	/** Which substations are off: the windows they feed go dark. */
	setCut(cut: CutDistricts): void {
		const was = this.cut;
		this.cut = cut;
		if (was && was.of === cut.of && was.power.size === cut.power.size && [...cut.power].every(d => was.power.has(d))) return;
		this.refreshStates();
	}

	/** Turn the turbines. */
	animate(seconds: number): void {
		for (const r of this.rotors) r.rotation.z = -seconds * 1.1 + r.id;
	}

	private isDark = (b: Building): boolean => !!this.cut && this.cut.power.has(this.cut.of[b.id]);
	private isSolar = (b: Building): boolean => this.solar.some(s => Math.hypot(s.x - b.x, s.z - b.z) <= POWER.solarRadiusM);

	private refreshStates(): void {
		if (this.footprints) {
			const alive = new Map<string, Building>();
			for (const b of this.buildings) if (b && b.ref) alive.set(b.ref, b);
			this.footprints.update(alive, this.isDark, this.isSolar);
		}
		const st = this.grown.geometry.getAttribute('aState') as THREE.BufferAttribute | undefined;
		if (!st) return;
		for (const [id, r] of this.grownRanges) {
			const b = this.buildings[id];
			if (b) writeState(st, r, (b.abandoned ? 2 : 0) | (this.isDark(b) ? 4 : 0) | (this.isSolar(b) ? 8 : 0));
		}
		st.needsUpdate = true;
	}

	private rebuild(): void {
		const out = new FacadeBuilder();
		const extra = new RibbonBuilder();
		this.grownRanges.clear();
		const seen = new Set<number>();
		for (const b of this.buildings) {
			if (!b || b.ref || b.kind === 'solar') continue;
			const site = b.openAt > this.now;
			if (hasPlantModel(b.kind) && !site) { seen.add(b.id); this.plant(b); continue; }
			const parcels = b.parcels.length ? b.parcels : b.parcel >= 0 ? [b.parcel] : [];
			if (b.kind === 'park') {
				for (const id of parcels) this.lawn(extra, id, site);
				continue;
			}
			const start = out.count;
			this.extrude(out, b, parcels, site);
			this.grownRanges.set(b.id, { start, count: out.count - start });
			if (site && b.origin === 'placed') crane(extra, b.x + 6, b.z + 6, this.height(b));
		}
		for (const [id, obj] of this.plants) {
			if (seen.has(id)) continue;
			obj.removeFromParent();
			obj.traverse(o => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
			this.plants.delete(id);
		}
		this.rotors = [...this.plants.values()].flatMap(o => (o.userData.rotor ? [o.userData.rotor as THREE.Mesh] : []));
		swapGeometry(this.grown, out.build());
		swapGeometry(this.extras, extra.build());
	}

	private height(b: Building): number {
		const floors = b.floors || Math.max(1, b.level * KIND_SPECS[b.kind].floorsPerLevel);
		return hasPlantModel(b.kind) ? 9 : Math.max(1, floors) * FLOOR_M + (b.floors > 10 ? 0 : 1.5);
	}

	private extrude(out: FacadeBuilder, b: Building, parcels: number[], site: boolean): void {
		const seed = seedOf(b.id + 5000);
		const look = lookOf(LOOK[b.kind] ?? 'none', seed, this.height(b), false);
		const h = this.height(b);
		if (site) {
			// Up to the height reached so far.
			const project = b.homes ? Object.values(HOUSING).find(x => x.homes === b.homes) : undefined;
			const total = (project?.buildMonths ?? KIND_SPECS[b.kind].buildMonths) * 1440 || 1440;
			const done = Math.max(0.12, Math.min(1, 1 - (b.openAt - this.now) / total));
			const frame = { ...look, wall: Surface.frame, color: FRAME, roof: Surface.flatRoof, roofColor: FRAME, seed };
			for (const rings of this.plots(b, parcels, 0.86)) out.add({ ...frame, rings, h: Math.max(1.2, h * done) });
			return;
		}
		if (b.floors > 10) {
			// A tower on a two-storey base.
			for (const rings of this.plots(b, parcels, 0.95)) out.add({ ...look, rings, h: 7.4, wall: Surface.homeShop, roof: Surface.flatRoof, roofColor: GRASS });
			const r = 11.5;
			out.add({ ...look, rings: [square(b.x, b.z, r)], h, roof: Surface.flatRoof });
			out.add({ ...look, rings: [square(b.x, b.z, 4)], y0: h, h: h + 3.5, wall: Surface.plain, roof: Surface.flatRoof });
			return;
		}
		const inset = b.homes ? (b.floors <= 3 ? 0.88 : 0.98) : b.origin === 'placed' ? 0.94 : 0.8;
		for (const rings of this.plots(b, parcels, inset)) out.add({ ...look, rings, h });
	}

	/** The outlines a building covers: its parcels, drawn in a little from their edges. */
	private plots(b: Building, parcels: number[], inset: number): THREE.Vector2[][][] {
		const out: THREE.Vector2[][][] = [];
		// Terraces are separate houses; everything else on several parcels is one building.
		const terraces = b.homes > 0 && b.floors <= 3;
		if (parcels.length > 1 && !terraces) {
			const outline = mergeCells(parcels.map(id => this.grid.cells[id]?.vertices ?? []));
			if (outline) {
				const c = outline.reduce((a, p) => a.add(p), new THREE.Vector2()).divideScalar(outline.length);
				const scaled = (k: number) => outline.map(p => p.clone().sub(c).multiplyScalar(k).add(c));
				const rings = [scaled(0.95)];
				if (b.homes && b.floors < 10) rings.push(scaled(0.42).reverse());
				return [rings];
			}
		}
		for (const id of parcels) {
			const cell = this.grid.cells[id];
			if (!cell || cell.vertices.length < 3) continue;
			out.push([cell.vertices.map(v => new THREE.Vector2(cell.center.x + (v.x - cell.center.x) * inset, cell.center.y + (v.y - cell.center.y) * inset))]);
		}
		return out.length ? out : [[square(b.x, b.z, Math.sqrt(b.footprint) / 2)]];
	}

	private lawn(out: RibbonBuilder, id: number, site: boolean): void {
		const cell = this.grid.cells[id];
		if (!cell) return;
		const n = cell.vertices.length;
		for (let i = 0; i < n; i++) {
			const a = cell.vertices[i], b = cell.vertices[(i + 1) % n];
			out.face([a.x, 0.2, a.y], [b.x, 0.2, b.y], [cell.center.x, 0.2, cell.center.y], [cell.center.x, 0.2, cell.center.y], site ? PATH : GRASS);
		}
		if (!site) out.disc(cell.center.x, 0.24, cell.center.y, 1.6, PATH);
	}

	private plant(b: Building): void {
		if (this.plants.has(b.id)) return;
		let root: THREE.Object3D;
		if (b.kind === 'wind') {
			const t = turbine(this.plantMat);
			root = t.root;
			root.userData.rotor = t.rotor;
			root.rotation.y = -0.6; // face the prevailing south-westerly
		} else {
			root = new THREE.Mesh(plantGeometry(b.kind), this.plantMat);
			// Fit the plot it was given; founded stations squeeze in between existing buildings.
			const box = new THREE.Box3().setFromObject(root), w = box.max.x - box.min.x, d = box.max.z - box.min.z;
			root.scale.setScalar(b.origin === 'baseline' ? 0.6 : Math.min(1, Math.sqrt((b.footprint * 0.95) / (w * d))));
		}
		root.position.set(b.x, 0.1, b.z);
		root.traverse(o => { o.castShadow = true; o.receiveShadow = true; });
		this.group.add(root);
		this.plants.set(b.id, root);
	}

	dispose(): void {
		this.footprints?.dispose();
		for (const o of this.plants.values()) o.traverse(m => { if (m instanceof THREE.Mesh) m.geometry.dispose(); });
		this.grown.geometry.dispose();
		(this.grown.material as THREE.Material).dispose();
		this.extras.geometry.dispose();
		this.plantMat.dispose();
		this.group.removeFromParent();
	}
}

function square(x: number, z: number, r: number): THREE.Vector2[] {
	return [new THREE.Vector2(x - r, z - r), new THREE.Vector2(x + r, z - r), new THREE.Vector2(x + r, z + r), new THREE.Vector2(x - r, z + r)];
}

/**
 * The outline around adjoining parcels: edges two parcels share cancel out,
 * the rest join into a loop. Null if they don't form one simple outline.
 */
function mergeCells(cells: { x: number; y: number }[][]): THREE.Vector2[] | null {
	const key = (p: { x: number; y: number }) => `${Math.round(p.x * 10)},${Math.round(p.y * 10)}`;
	const edges = new Map<string, { a: string; b: string; p: { x: number; y: number } }>();
	for (const raw of cells) {
		const ring = THREE.ShapeUtils.area(raw as THREE.Vector2[]) > 0 ? raw : [...raw].reverse();
		ring.forEach((p, i) => {
			const a = key(p), b = key(ring[(i + 1) % ring.length]);
			if (a === b) return;
			if (!edges.delete(`${b}>${a}`)) edges.set(`${a}>${b}`, { a, b, p });
		});
	}
	const next = new Map<string, { b: string; p: { x: number; y: number } }>();
	for (const e of edges.values()) {
		if (next.has(e.a)) return null;
		next.set(e.a, e);
	}
	const first = next.keys().next().value;
	if (first === undefined) return null;
	const loop: THREE.Vector2[] = [];
	for (let k = first; ;) {
		const e = next.get(k);
		if (!e) return null;
		next.delete(k);
		loop.push(new THREE.Vector2(e.p.x, e.p.y));
		k = e.b;
		if (k === first) break;
	}
	if (next.size) return null;
	// Straighten small kinks where parcels met.
	const out = loop.filter((p, i) => {
		const a = loop[(i + loop.length - 1) % loop.length], b = loop[(i + 1) % loop.length];
		const len = a.distanceTo(b) || 1;
		return Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / len > 1.2;
	});
	return out.length >= 3 ? out : null;
}
