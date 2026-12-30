import * as THREE from 'three';
import type { Building } from '../../sim/state';
import { osmRef, type CityFile } from '../../city/cityFile';
import { FacadeBuilder, facadeMaterial, lookOf, seedOf, type VertexRange } from './facades';

/**
 * The real city's buildings, extruded from their OpenStreetMap outlines into
 * one merged mesh. Each simulated building owns a vertex range, so demolition
 * (collapse the range), abandonment, power cuts and solar roofs only touch
 * that range. Sheds, garages and other structures the simulation ignores
 * always show.
 */
export class FootprintBuildings {
	readonly mesh: THREE.Mesh;
	private ranges = new Map<string, VertexRange>();
	/** Last state written per building, packed: 1 hidden, 2 abandoned, 4 dark, 8 solar. */
	private state = new Map<string, number>();
	private basePos: Float32Array;

	constructor(file: CityFile) {
		const out = new FacadeBuilder();
		file.buildings.forEach((bd, i) => {
			const rings = bd.r.map(r => {
				const pts: THREE.Vector2[] = [];
				for (let k = 0; k + 1 < r.length; k += 2) pts.push(new THREE.Vector2(r[k], r[k + 1]));
				return pts;
			});
			if (rings[0].length < 3) return;
			const h = Math.max(2.5, bd.h);
			const range = out.add({ rings, h, ...lookOf(bd.k, seedOf(i), h, bd.s > 0) });
			if (bd.k !== 'none') this.ranges.set(osmRef(i), range);
		});
		const g = out.build();
		this.basePos = (g.getAttribute('position').array as Float32Array).slice();
		this.mesh = new THREE.Mesh(g, facadeMaterial());
		this.mesh.name = 'city-footprints';
		this.mesh.castShadow = true;
		this.mesh.receiveShadow = true;
	}

	/** Bring every building's look in line with the simulation. */
	update(alive: ReadonlyMap<string, Building>, dark: (b: Building) => boolean, solar: (b: Building) => boolean): void {
		const g = this.mesh.geometry;
		const pos = g.getAttribute('position') as THREE.BufferAttribute;
		const st = g.getAttribute('aState') as THREE.BufferAttribute;
		let posDirty = false, stateDirty = false;
		for (const [ref, r] of this.ranges) {
			const b = alive.get(ref);
			const want = !b ? 1 : (b.abandoned ? 2 : 0) | (dark(b) ? 4 : 0) | (solar(b) ? 8 : 0);
			const was = this.state.get(ref) ?? 0;
			if (want === was) continue;
			this.state.set(ref, want);
			const p = pos.array as Float32Array;
			if (want === 1) p.fill(0, r.start * 3, (r.start + r.count) * 3);
			else if (was === 1) p.set(this.basePos.subarray(r.start * 3, (r.start + r.count) * 3), r.start * 3);
			posDirty ||= want === 1 || was === 1;
			writeState(st, r, want);
			stateDirty = true;
		}
		if (posDirty) pos.needsUpdate = true;
		if (stateDirty) st.needsUpdate = true;
	}

	dispose(): void {
		this.mesh.removeFromParent();
		this.mesh.geometry.dispose();
		(this.mesh.material as THREE.Material).dispose();
	}
}

/** Write a packed state (2 abandoned, 4 dark, 8 solar) over a vertex range. */
export function writeState(attr: THREE.BufferAttribute, r: VertexRange, s: number): void {
	const a = attr.array as Uint8Array;
	for (let v = r.start; v < r.start + r.count; v++) {
		a[v * 4] = s & 4 ? 0 : 255;
		a[v * 4 + 1] = s & 8 ? 255 : 0;
		a[v * 4 + 2] = s & 2 ? 255 : 0;
	}
}
