import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { CityFile } from '../../city/cityFile';
import type { Building } from '../../sim/state';
import type { BuiltGrid } from '../../grid/GridBuilder';
import { plantable } from './GroundRenderer';
import { seedOf } from './facades';

/**
 * Trees in the parks and courtyards, one instanced mesh. Positions are drawn
 * once from the city file, clear of its streets and buildings. Trees make way
 * for whatever is built on their parcel, and grow in new parks.
 */
const SPACING = 11;
const MAX_TREES = 9000;
const PARK_TREES = 600;
const CELL = 4;

export class TreeRenderer {
	private mesh: THREE.InstancedMesh;
	private spots: { x: number; z: number; s: number; cell: number }[] = [];
	private grid: BuiltGrid;
	private key = '';

	constructor(parent: THREE.Object3D, file: CityFile, grid: BuiltGrid, parcelAt: (x: number, z: number) => number) {
		this.grid = grid;
		const R = file.hexRadius, n = Math.ceil((2 * R) / CELL);
		const taken = new Uint8Array(n * n);
		const mark = (x: number, z: number) => {
			const i = Math.floor((x + R) / CELL), j = Math.floor((z + R) / CELL);
			if (i >= 0 && j >= 0 && i < n && j < n) taken[j * n + i] = 1;
		};
		const line = (ax: number, az: number, bx: number, bz: number, half: number) => {
			const len = Math.hypot(bx - ax, bz - az) || 1;
			const nx = -(bz - az) / len, nz = (bx - ax) / len;
			for (let d = 0; d <= len; d += CELL / 2) for (let o = -half; o <= half; o += CELL / 2) mark(ax + ((bx - ax) * d) / len + nx * o, az + ((bz - az) * d) / len + nz * o);
		};
		for (const s of file.roads.segs) {
			const a = file.roads.nodes[s[0]], b = file.roads.nodes[s[1]];
			if (a && b) line(a[0], a[1], b[0], b[1], 8);
		}
		for (const b of file.buildings) {
			const r = b.r[0];
			let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
			for (let k = 0; k + 1 < r.length; k += 2) {
				x0 = Math.min(x0, r[k]); x1 = Math.max(x1, r[k]); z0 = Math.min(z0, r[k + 1]); z1 = Math.max(z1, r[k + 1]);
				const e = (k + 2) % r.length;
				line(r[k], r[k + 1], r[e], r[e + 1], 2);
			}
			for (let z = z0; z <= z1; z += CELL) for (let x = x0; x <= x1; x += CELL) if (inside(b.r, x, z)) mark(x, z);
		}
		const kind = plantable(file);
		let id = 0;
		for (let z = -R; z < R; z += SPACING) for (let x = -R; x < R; x += SPACING) {
			const r1 = seedOf(++id), r2 = seedOf(id + 0.37), r3 = seedOf(id + 0.71);
			const px = x + r1 * SPACING, pz = z + r2 * SPACING;
			const c = kind(px, pz);
			if (!c || r3 > (c === 2 ? 0.5 : 0.3)) continue;
			if (taken[Math.floor((pz + R) / CELL) * n + Math.floor((px + R) / CELL)]) continue;
			this.spots.push({ x: px, z: pz, s: 0.7 + seedOf(id + 0.13) * 0.65, cell: parcelAt(px, pz) });
		}
		// Too many: thin evenly.
		if (this.spots.length > MAX_TREES) this.spots = this.spots.filter((_, i) => seedOf(i + 0.5) < MAX_TREES / this.spots.length);

		const paint = (g: THREE.BufferGeometry, c: THREE.Color, shade: number): THREE.BufferGeometry => {
			const flat = g.index ? g.toNonIndexed() : g;
			flat.computeVertexNormals();
			flat.deleteAttribute('uv');
			const p = flat.getAttribute('position'), col = new Float32Array(p.count * 3);
			for (let i = 0; i < p.count; i++) { const k = 1 - shade + (shade * (p.getY(i) - 2)) / 7; col.set([c.r * k, c.g * k, c.b * k], i * 3); }
			flat.setAttribute('color', new THREE.BufferAttribute(col, 3));
			return flat;
		};
		const geo = mergeGeometries([
			paint(new THREE.CylinderGeometry(0.18, 0.28, 3.4, 5, 1, true).translate(0, 1.7, 0), new THREE.Color('#5d4a3a'), 0),
			paint(new THREE.IcosahedronGeometry(2.9, 1).scale(1, 1.12, 1).translate(0, 5.6, 0), new THREE.Color('#ffffff'), 0.45),
		])!;
		this.mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, fog: false }), MAX_TREES + PARK_TREES);
		this.mesh.castShadow = true;
		this.mesh.receiveShadow = true;
		this.mesh.frustumCulled = false;
		this.mesh.name = 'city-trees';
		this.update([]);
		parent.add(this.mesh);
	}

	update(buildings: readonly (Building | null)[]): void {
		const built = new Set<number>(), parks: number[] = [];
		for (const b of buildings) {
			if (!b || b.ref) continue;
			for (const p of b.parcels.length ? b.parcels : [b.parcel]) { built.add(p); if (b.kind === 'park') parks.push(p); }
		}
		const key = [...built].join();
		if (key === this.key && this.mesh.count) return;
		this.key = key;
		const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
		const greens = ['#54733a', '#66823f', '#48683a', '#75904a', '#5d7a44'].map(c => new THREE.Color(c));
		let n = 0;
		const put = (x: number, z: number, k: number, r: number) => {
			m.compose(v.set(x, 0, z), q.setFromAxisAngle(up, r * 6.28), s.set(k, k * (0.9 + r * 0.3), k));
			this.mesh.setMatrixAt(n, m);
			this.mesh.setColorAt(n++, greens[Math.floor(r * greens.length) % greens.length]);
		};
		this.spots.forEach((t, i) => { if (!built.has(t.cell) && n < MAX_TREES) put(t.x, t.z, t.s, seedOf(i + 0.9)); });
		for (const p of parks) {
			const c = this.grid.cells[p];
			if (!c) continue;
			c.vertices.forEach((w, i) => { if (i % 2 === 0 && n < MAX_TREES + PARK_TREES) put(c.center.x + (w.x - c.center.x) * 0.62, c.center.y + (w.y - c.center.y) * 0.62, 0.7, seedOf(p + i * 0.1)); });
		}
		this.mesh.count = n;
		this.mesh.instanceMatrix.needsUpdate = true;
		if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
	}

	dispose(): void {
		this.mesh.removeFromParent();
		this.mesh.geometry.dispose();
		(this.mesh.material as THREE.Material).dispose();
		this.mesh.dispose();
	}
}

/** Inside the outline and outside its courtyards (even-odd). */
function inside(rings: number[][], x: number, z: number): boolean {
	let hit = false;
	for (const r of rings) for (let i = 0, j = r.length - 2; i + 1 < r.length; j = i, i += 2) {
		if (r[i + 1] > z !== r[j + 1] > z && x < ((r[j] - r[i]) * (z - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) hit = !hit;
	}
	return hit;
}
