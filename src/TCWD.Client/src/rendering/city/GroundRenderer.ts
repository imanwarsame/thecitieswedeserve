import * as THREE from 'three';
import { GROUND_GREEN, GROUND_WATER, groundRaster, type CityFile } from '../../city/cityFile';
import { insideHex } from '../../grid/TownMesh';

/**
 * Water and green space of the real city: the city file's ground raster as a
 * texture on one plane just above the base. Land texels are cut out (alpha
 * test), so the base and its parcel grid show through between them.
 */
const WATER = new THREE.Color('#9fc3d6');
const GREEN = new THREE.Color('#c5d9b0');
const Y = 0.03;

export class GroundRenderer {
	readonly mesh: THREE.Mesh;
	private texture: THREE.DataTexture;

	constructor(parent: THREE.Object3D, file: CityFile) {
		const g = file.ground;
		const raster = groundRaster(file);
		const data = new Uint8Array(g.w * g.h * 4);
		// Water and green coverage, blurred so the alpha-test edge follows a smooth contour
		// instead of 4 m stairs; each texel takes the colour of whichever covers it more.
		const wet = new Float32Array(g.w * g.h);
		const green = new Float32Array(g.w * g.h);
		for (let j = 0; j < g.h; j++) {
			const z = g.z0 + (j + 0.5) * g.cell;
			for (let i = 0; i < g.w; i++) {
				const k = j * g.w + i;
				if (!insideHex(g.x0 + (i + 0.5) * g.cell, z, file.hexRadius)) continue;
				if (raster[k] === GROUND_WATER) wet[k] = 1;
				else if (raster[k] === GROUND_GREEN) green[k] = 1;
			}
		}
		for (const a of [wet, green]) { blur(a, g.w, g.h); blur(a, g.w, g.h); }
		for (let j = 0; j < g.h; j++) {
			// Texture rows run south → north (v up); raster rows run north → south.
			const row = (g.h - 1 - j) * g.w;
			for (let i = 0; i < g.w; i++) {
				const k = j * g.w + i;
				const o = (row + i) * 4;
				const c = wet[k] >= green[k] ? WATER : GREEN;
				const alpha = Math.round(Math.min(1, wet[k] + green[k]) * 255);
				data[o] = Math.round(c.r * 255);
				data[o + 1] = Math.round(c.g * 255);
				data[o + 2] = Math.round(c.b * 255);
				data[o + 3] = alpha;
			}
		}
		this.texture = new THREE.DataTexture(data, g.w, g.h, THREE.RGBAFormat);
		this.texture.colorSpace = THREE.SRGBColorSpace;
		this.texture.magFilter = THREE.LinearFilter;
		this.texture.minFilter = THREE.LinearFilter;
		this.texture.needsUpdate = true;

		const w = g.w * g.cell, h = g.h * g.cell;
		const geo = new THREE.PlaneGeometry(w, h);
		geo.rotateX(-Math.PI / 2);
		this.mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: this.texture, alphaTest: 0.5, roughness: 0.95, metalness: 0 }));
		this.mesh.position.set(g.x0 + w / 2, Y, g.z0 + h / 2);
		this.mesh.receiveShadow = true;
		this.mesh.name = 'city-ground';
		parent.add(this.mesh);
	}

	dispose(): void {
		this.mesh.removeFromParent();
		this.mesh.geometry.dispose();
		(this.mesh.material as THREE.Material).dispose();
		this.texture.dispose();
	}
}

/** 3×3 box blur in place (separable). */
function blur(a: Float32Array, w: number, h: number): void {
	const tmp = new Float32Array(a.length);
	for (let j = 0; j < h; j++) {
		for (let i = 0; i < w; i++) {
			const k = j * w + i;
			tmp[k] = (a[k] + (i > 0 ? a[k - 1] : a[k]) + (i < w - 1 ? a[k + 1] : a[k])) / 3;
		}
	}
	for (let j = 0; j < h; j++) {
		for (let i = 0; i < w; i++) {
			const k = j * w + i;
			a[k] = (tmp[k] + (j > 0 ? tmp[k - w] : tmp[k]) + (j < h - 1 ? tmp[k + w] : tmp[k])) / 3;
		}
	}
}
