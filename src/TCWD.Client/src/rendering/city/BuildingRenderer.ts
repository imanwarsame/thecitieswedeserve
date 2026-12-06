import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Building } from '../../sim/state';
import type { BuiltGrid } from '../../grid/GridBuilder';
import type { ModelFactory } from '../../assets/ModelFactory';
import { KIND_SPECS } from '../../sim/config';
import { createBuildingModel, type BuildingType } from '../BuildingModels';
import { C3 } from './palette3d';
import { FootprintBuildings } from './FootprintBuildings';
import type { CityFile } from '../../city/cityFile';

/**
 * Buildings from the worker's buildings mirror.
 *  - Baseline buildings are the real city's footprints (FootprintBuildings),
 *    extruded once; demolished ones are hidden, abandoned ones greyed.
 *  - Grown buildings are extruded parcel footprints whose height follows
 *    their level, merged into one mesh per rebuild.
 *  - Player-placed services use the procedural/GLB building models.
 */
const FLOOR_M = 3.2;

const PLACED_MODEL: Partial<Record<Building['kind'], BuildingType>> = {
	school: 'school',
	leisure: 'leisure',
	park: 'park',
	solar: 'solar',
	wind: 'wind',
	gas: 'gas',
	dataCentre: 'dataCentre',
};

const GROWN_COLOR: Record<string, THREE.Color> = {
	residential: new THREE.Color('#f1ede6'),
	commercial: C3.building.commercial,
	office: C3.building.office,
	industrial: C3.building.industrial,
	serviceDepot: new THREE.Color('#d8d4cc'),
};

export class BuildingRenderer {
	readonly group = new THREE.Group();
	private grid: BuiltGrid;
	private footprints: FootprintBuildings | null = null;
	private lastBuildings: readonly (Building | null)[] = [];
	private grown: THREE.Mesh;
	private placed = new Map<number, THREE.Object3D>();
	private modelFactory: ModelFactory | undefined;
	/** Map from mesh → building id for picking (placed models). */
	readonly meshToBuilding = new Map<THREE.Object3D, number>();
	private grownIds: number[] = [];

	constructor(parent: THREE.Object3D, grid: BuiltGrid, modelFactory?: ModelFactory) {
		this.group.name = 'city-buildings';
		this.grid = grid;
		this.modelFactory = modelFactory;
		this.grown = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, fog: false }));
		this.grown.castShadow = true;
		this.grown.receiveShadow = true;
		this.group.add(this.grown);
		parent.add(this.group);
	}

	/** The real city's footprints arrive once the city file has loaded. */
	setCityFile(file: CityFile): void {
		if (this.footprints) return;
		this.footprints = new FootprintBuildings(file);
		this.group.add(this.footprints.mesh);
		this.applyFootprints();
	}

	private applyFootprints(): void {
		if (!this.footprints) return;
		const alive = new Map<string, Building>();
		for (const b of this.lastBuildings) if (b && b.ref) alive.set(b.ref, b);
		this.footprints.update(alive);
	}

	setBuildings(buildings: readonly (Building | null)[]): void {
		this.lastBuildings = buildings;
		this.applyFootprints();
		this.meshToBuilding.clear();

		// Placed service models
		const seen = new Set<number>();
		for (const b of buildings) {
			if (!b || b.ref || b.origin !== 'placed') continue;
			const type = PLACED_MODEL[b.kind];
			if (!type) continue;
			seen.add(b.id);
			if (this.placed.has(b.id)) continue;
			const cell = b.parcel >= 0 ? this.grid.cells[b.parcel] : undefined;
			const model = createBuildingModel(type, this.modelFactory, cell);
			model.root.position.set(b.x, 0, b.z);
			model.root.traverse(o => { if (o instanceof THREE.Mesh) { o.castShadow = true; this.meshToBuilding.set(o, b.id); } });
			this.group.add(model.root);
			this.placed.set(b.id, model.root);
		}
		for (const [id, obj] of this.placed) {
			if (seen.has(id)) {
				obj.traverse(o => { if (o instanceof THREE.Mesh) this.meshToBuilding.set(o, id); });
				continue;
			}
			obj.removeFromParent();
			obj.traverse(o => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
			this.placed.delete(id);
		}

		// Grown + procedural: extruded footprints
		const parts: THREE.BufferGeometry[] = [];
		this.grownIds = [];
		for (const b of buildings) {
			if (!b || b.ref || PLACED_MODEL[b.kind]) continue;
			const g = this.footprint(b);
			if (!g) continue;
			parts.push(g);
			this.grownIds.push(b.id);
		}
		this.grown.geometry.dispose();
		this.grown.geometry = parts.length ? mergeGeometries(parts, false) ?? new THREE.BufferGeometry() : new THREE.BufferGeometry();
		for (const p of parts) p.dispose();
	}

	private footprint(b: Building): THREE.BufferGeometry | null {
		const cell = b.parcel >= 0 ? this.grid.cells[b.parcel] : null;
		const floors = Math.max(1, b.level * KIND_SPECS[b.kind].floorsPerLevel);
		const h = floors * FLOOR_M;
		const shape = new THREE.Shape();
		if (cell && cell.vertices.length >= 3) {
			const inset = 0.78;
			cell.vertices.forEach((v, i) => {
				const x = cell.center.x + (v.x - cell.center.x) * inset;
				const z = cell.center.y + (v.y - cell.center.y) * inset;
				if (i === 0) shape.moveTo(x, -z);
				else shape.lineTo(x, -z);
			});
		} else {
			const r = Math.sqrt(b.footprint) / 2;
			shape.moveTo(b.x - r, -(b.z - r));
			shape.lineTo(b.x + r, -(b.z - r));
			shape.lineTo(b.x + r, -(b.z + r));
			shape.lineTo(b.x - r, -(b.z + r));
		}
		const g = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false });
		g.rotateX(-Math.PI / 2);
		const color = b.abandoned ? C3.building.abandoned : GROWN_COLOR[b.kind] ?? GROWN_COLOR.residential;
		const n = g.getAttribute('position').count;
		const cols = new Float32Array(n * 3);
		for (let i = 0; i < n; i++) { cols[i * 3] = color.r; cols[i * 3 + 1] = color.g; cols[i * 3 + 2] = color.b; }
		g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
		g.deleteAttribute('uv');
		return g.index ? g.toNonIndexed() : g;
	}

	dispose(): void {
		this.footprints?.dispose();
		for (const obj of this.placed.values()) obj.removeFromParent();
		this.grown.geometry.dispose();
		(this.grown.material as THREE.Material).dispose();
		this.group.removeFromParent();
	}
}
