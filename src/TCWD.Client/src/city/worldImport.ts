import * as THREE from 'three';
import type { GameScene } from '../scene/GameScene';
import type { BuiltGrid } from '../grid/GridBuilder';
import type { BaselineBuildingDef, ParcelDef, WorldDef } from '../sim/state';
import type { BuildingKind, Vec2 } from '../sim/core/types';
import type { CityInit } from '../sim/create';
import { WorldIndex } from '../sim/world';

/**
 * Turn the loaded 3D world into simulation input: grid cells → parcels,
 * water meshes → triangles, road meshes → polygons, city-model buildings →
 * baseline buildings. Runs once when founding a new city.
 */
const KIND_BY_CATALOG: Record<string, BuildingKind> = {
	housing: 'residential',
	buildings: 'office',
	comercial: 'commercial',
	leasure: 'leisure',
	school: 'school',
};

export function buildWorldDef(scene: GameScene, grid: BuiltGrid): WorldDef {
	const waterTris: Vec2[][] = [];
	const water = scene.getFormaModel('water');
	if (water) forEachWorldTriangle(water, (a, b, c) => waterTris.push([a, b, c]));
	const bounds = { minX: grid.bounds.minX, maxX: grid.bounds.maxX, minZ: grid.bounds.minY, maxZ: grid.bounds.maxY };
	const waterIndex = new WorldIndex({ parcels: [], waterTris, bounds });

	const parcels: ParcelDef[] = grid.cells.map(c => ({
		id: c.index,
		x: c.center.x,
		z: c.center.y,
		area: polygonArea(c.vertices.map(v => ({ x: v.x, z: v.y }))),
		neighbors: c.neighbors.slice(),
		water: waterIndex.isWater({ x: c.center.x, z: c.center.y }),
	}));

	return { parcels, waterTris, bounds };
}

export function extractRoadPolygons(scene: GameScene): Vec2[][] {
	const roads = scene.getFormaModel('roads');
	if (!roads) return [];
	roads.updateMatrixWorld(true);
	const out: Vec2[][] = [];
	const v = new THREE.Vector3();
	roads.traverse(obj => {
		if (!(obj instanceof THREE.Mesh)) return;
		const pos = obj.geometry.getAttribute('position');
		if (!pos) return;
		const seen = new Set<string>();
		const poly: Vec2[] = [];
		for (let i = 0; i < pos.count; i++) {
			v.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
			const key = `${v.x.toFixed(1)},${v.z.toFixed(1)}`;
			if (seen.has(key)) continue;
			seen.add(key);
			poly.push({ x: v.x, z: v.z });
		}
		if (poly.length >= 3) out.push(poly);
	});
	return out;
}

/** Key used to find a baseline building's mesh again: `${catalogId}:${index}`. */
export function baselineRef(catalogId: string, index: number): string {
	return `${catalogId}:${index}`;
}

export function extractBaselineBuildings(scene: GameScene): BaselineBuildingDef[] {
	const out: BaselineBuildingDef[] = [];
	const box = new THREE.Box3();
	const size = new THREE.Vector3();
	const center = new THREE.Vector3();
	for (const entry of scene.getFormaManifest()) {
		const kind = KIND_BY_CATALOG[entry.catalogId];
		if (!kind) continue;
		entry.meshes.forEach((mesh, i) => {
			box.setFromObject(mesh);
			if (box.isEmpty()) return;
			box.getSize(size);
			box.getCenter(center);
			const footprint = size.x * size.z * 0.7;
			if (footprint < 30) return;
			out.push({ ref: baselineRef(entry.catalogId, i), kind, x: center.x, z: center.z, footprint, heightM: Math.max(3, size.y) });
		});
	}
	return out;
}

export function buildCityInit(scene: GameScene, grid: BuiltGrid, name: string, seed: number): CityInit {
	return {
		name,
		seed,
		world: buildWorldDef(scene, grid),
		roadPolygons: extractRoadPolygons(scene),
		baselineBuildings: extractBaselineBuildings(scene),
	};
}

/** Map baseline refs back to meshes for the renderer. */
export function baselineMeshMap(scene: GameScene): Map<string, THREE.Mesh> {
	const map = new Map<string, THREE.Mesh>();
	for (const entry of scene.getFormaManifest()) {
		entry.meshes.forEach((m, i) => map.set(baselineRef(entry.catalogId, i), m));
	}
	return map;
}

function forEachWorldTriangle(root: THREE.Object3D, fn: (a: Vec2, b: Vec2, c: Vec2) => void): void {
	root.updateMatrixWorld(true);
	const va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3();
	root.traverse(obj => {
		if (!(obj instanceof THREE.Mesh)) return;
		const pos = obj.geometry.getAttribute('position');
		if (!pos) return;
		const idx = obj.geometry.getIndex();
		const count = idx ? idx.count : pos.count;
		for (let i = 0; i + 2 < count; i += 3) {
			const ia = idx ? idx.getX(i) : i, ib = idx ? idx.getX(i + 1) : i + 1, ic = idx ? idx.getX(i + 2) : i + 2;
			va.fromBufferAttribute(pos, ia).applyMatrix4(obj.matrixWorld);
			vb.fromBufferAttribute(pos, ib).applyMatrix4(obj.matrixWorld);
			vc.fromBufferAttribute(pos, ic).applyMatrix4(obj.matrixWorld);
			fn({ x: va.x, z: va.z }, { x: vb.x, z: vb.z }, { x: vc.x, z: vc.z });
		}
	});
}

function polygonArea(pts: Vec2[]): number {
	let a = 0;
	for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += (pts[j].x + pts[i].x) * (pts[j].z - pts[i].z);
	return Math.abs(a / 2);
}
