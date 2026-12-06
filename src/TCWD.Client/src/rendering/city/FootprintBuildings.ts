import * as THREE from 'three';
import type { Building } from '../../sim/state';
import { osmRef, type CityFile, type CityKindCode } from '../../city/cityFile';
import { C3 } from './palette3d';

/**
 * The real city's buildings, extruded from their OpenStreetMap outlines into
 * one merged mesh. Each simulated building owns a vertex range, so demolition
 * (collapse the range) and abandonment (recolour it) don't rebuild the mesh.
 * Sheds, garages and other structures the simulation ignores always show.
 */
const COLOR: Record<CityKindCode, THREE.Color> = {
	res: new THREE.Color('#f1ede6'),
	com: C3.building.commercial,
	off: C3.building.office,
	ind: C3.building.industrial,
	sch: new THREE.Color('#efe9d8'),
	lei: new THREE.Color('#ece4e6'),
	none: new THREE.Color('#e2ded6'),
};
const ROOF_TINT = 1.04;

type State = 'shown' | 'hidden' | 'abandoned';

export class FootprintBuildings {
	readonly mesh: THREE.Mesh;
	private ranges = new Map<string, { start: number; count: number; color: THREE.Color }>();
	private state = new Map<string, State>();
	private basePos: Float32Array;

	constructor(file: CityFile) {
		const pos: number[] = [];
		const nor: number[] = [];
		const col: number[] = [];
		const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
		const e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
		const tri = (p0: THREE.Vector3, p1: THREE.Vector3, p2: THREE.Vector3, n: THREE.Vector3, color: THREE.Color) => {
			e1.subVectors(p1, p0);
			e2.subVectors(p2, p0);
			const flip = e1.cross(e2).dot(n) < 0;
			const q = flip ? [p0, p2, p1] : [p0, p1, p2];
			for (const p of q) {
				pos.push(p.x, p.y, p.z);
				nor.push(n.x, n.y, n.z);
				col.push(color.r, color.g, color.b);
			}
		};
		const n = new THREE.Vector3();
		const up = new THREE.Vector3(0, 1, 0);
		const roof = new THREE.Color();

		file.buildings.forEach((bd, i) => {
			const start = pos.length / 3;
			const color = COLOR[bd.k];
			roof.copy(color).multiplyScalar(ROOF_TINT);
			const h = Math.max(2.5, bd.h);
			const rings = bd.r.map(r => {
				const pts: THREE.Vector2[] = [];
				for (let k = 0; k + 1 < r.length; k += 2) pts.push(new THREE.Vector2(r[k], r[k + 1]));
				return pts;
			});
			if (rings[0].length < 3) return;
			// Walls, facing out of the solid: away from the outline's inside, into courtyards.
			rings.forEach((ring, ri) => {
				const ccw = THREE.ShapeUtils.area(ring) > 0;
				const outward = ri === 0 ? ccw : !ccw;
				for (let k = 0; k < ring.length; k++) {
					const p = ring[k], q = ring[(k + 1) % ring.length];
					const dx = q.x - p.x, dz = q.y - p.y;
					const len = Math.hypot(dx, dz);
					if (len < 0.05) continue;
					// For a counter-clockwise ring (x right, z up) the outside is to the right: (dz, -dx).
					n.set(outward ? dz / len : -dz / len, 0, outward ? -dx / len : dx / len);
					a.set(p.x, 0, p.y); b.set(q.x, 0, q.y); c.set(q.x, h, q.y);
					tri(a, b, c, n, color);
					b.set(p.x, h, p.y);
					tri(a, c, b, n, color);
				}
			});
			// Roof
			const faces = THREE.ShapeUtils.triangulateShape(rings[0], rings.slice(1));
			const all = rings.flat();
			for (const [i0, i1, i2] of faces) {
				a.set(all[i0].x, h, all[i0].y);
				b.set(all[i1].x, h, all[i1].y);
				c.set(all[i2].x, h, all[i2].y);
				tri(a, b, c, up, roof);
			}
			if (bd.k !== 'none') this.ranges.set(osmRef(i), { start, count: pos.length / 3 - start, color });
		});

		const g = new THREE.BufferGeometry();
		this.basePos = new Float32Array(pos);
		g.setAttribute('position', new THREE.BufferAttribute(this.basePos.slice(), 3));
		g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
		g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3));
		g.computeBoundingSphere();
		this.mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, fog: false }));
		this.mesh.name = 'city-footprints';
		this.mesh.castShadow = true;
		this.mesh.receiveShadow = true;
	}

	/** Show buildings that still exist, grey out abandoned ones, collapse demolished ones. */
	update(alive: ReadonlyMap<string, Building>): void {
		const g = this.mesh.geometry;
		const pos = g.getAttribute('position') as THREE.BufferAttribute;
		const col = g.getAttribute('color') as THREE.BufferAttribute;
		let posDirty = false, colDirty = false;
		for (const [ref, r] of this.ranges) {
			const b = alive.get(ref);
			const want: State = !b ? 'hidden' : b.abandoned ? 'abandoned' : 'shown';
			const was = this.state.get(ref) ?? 'shown';
			if (want === was) continue;
			this.state.set(ref, want);
			const p = pos.array as Float32Array;
			if (want === 'hidden') p.fill(0, r.start * 3, (r.start + r.count) * 3);
			else if (was === 'hidden') p.set(this.basePos.subarray(r.start * 3, (r.start + r.count) * 3), r.start * 3);
			if (want === 'hidden' || was === 'hidden') posDirty = true;
			if (want !== 'hidden') {
				const cc = want === 'abandoned' ? C3.building.abandoned : r.color;
				const arr = col.array as Float32Array;
				// Roof triangles keep their tint relative to the walls.
				for (let v = r.start; v < r.start + r.count; v++) {
					const isRoof = (this.mesh.geometry.getAttribute('normal') as THREE.BufferAttribute).getY(v) > 0.5;
					const k = isRoof ? ROOF_TINT : 1;
					arr[v * 3] = cc.r * k; arr[v * 3 + 1] = cc.g * k; arr[v * 3 + 2] = cc.b * k;
				}
				colDirty = true;
			}
		}
		if (posDirty) pos.needsUpdate = true;
		if (colDirty) col.needsUpdate = true;
	}

	dispose(): void {
		this.mesh.removeFromParent();
		this.mesh.geometry.dispose();
		(this.mesh.material as THREE.Material).dispose();
	}
}
