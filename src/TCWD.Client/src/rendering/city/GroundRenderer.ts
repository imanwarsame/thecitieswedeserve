import * as THREE from 'three';
import { GROUND_GREEN, GROUND_WATER, groundRaster, type CityFile } from '../../city/cityFile';
import { insideHex } from '../../grid/TownMesh';

/**
 * The ground of the real city: water, parks and paved land from the city
 * file's 4 m raster, on one plane cut to the map's hexagon. The raster only
 * says how much water or grass covers each spot; the shader finds the shore
 * between samples, so quays and lawns have clean edges, and adds grain.
 */
const Y = 0.03;
const SOIL_M = 26;

export class GroundRenderer {
	readonly mesh: THREE.Mesh;
	private skirt: THREE.Mesh;
	private texture: THREE.DataTexture;

	constructor(parent: THREE.Object3D, file: CityFile) {
		const g = file.ground;
		const raster = groundRaster(file);
		const wet = new Float32Array(g.w * g.h);
		const green = new Float32Array(g.w * g.h);
		for (let k = 0; k < raster.length; k++) {
			if (raster[k] === GROUND_WATER) wet[k] = 1;
			else if (raster[k] === GROUND_GREEN) green[k] = 1;
		}
		blur(wet, g.w, g.h);
		blur(green, g.w, g.h);
		const data = new Uint8Array(g.w * g.h * 4);
		for (let j = 0; j < g.h; j++) {
			// Texture rows run south → north (v up); raster rows run north → south.
			const row = (g.h - 1 - j) * g.w;
			for (let i = 0; i < g.w; i++) {
				const k = j * g.w + i, o = (row + i) * 4;
				data[o] = Math.round(wet[k] * 255);
				data[o + 1] = Math.round(green[k] * 255);
				data[o + 3] = 255;
			}
		}
		this.texture = new THREE.DataTexture(data, g.w, g.h, THREE.RGBAFormat);
		this.texture.magFilter = THREE.LinearFilter;
		this.texture.minFilter = THREE.LinearFilter;
		this.texture.needsUpdate = true;

		// The map's hexagon, flat side north and south.
		const R = file.hexRadius;
		const w = g.w * g.cell, h = g.h * g.cell;
		const pos: number[] = [], uv: number[] = [], nor: number[] = [];
		const put = (x: number, z: number) => { pos.push(x, Y, z); nor.push(0, 1, 0); uv.push((x - g.x0) / w, 1 - (z - g.z0) / h); };
		for (let i = 0; i < 6; i++) {
			const a = (i * Math.PI) / 3, b = ((i + 1) * Math.PI) / 3;
			put(0, 0); put(Math.cos(b) * R, Math.sin(b) * R); put(Math.cos(a) * R, Math.sin(a) * R);
		}
		const geo = new THREE.BufferGeometry();
		geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
		geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
		geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
		this.mesh = new THREE.Mesh(geo, groundMaterial(this.texture));
		this.mesh.receiveShadow = true;
		this.mesh.name = 'city-ground';
		parent.add(this.mesh);

		// The city is a cut-out: earth shows at its edge.
		const side = new THREE.CylinderGeometry(R, R, SOIL_M, 6, 1, true);
		side.rotateY(Math.PI / 6);
		this.skirt = new THREE.Mesh(side, new THREE.MeshStandardMaterial({ color: '#8d7f6c', roughness: 1, metalness: 0, fog: false }));
		this.skirt.position.y = Y - SOIL_M / 2;
		this.skirt.name = 'city-earth';
		parent.add(this.skirt);
	}

	dispose(): void {
		for (const m of [this.mesh, this.skirt]) {
			m.removeFromParent();
			m.geometry.dispose();
			(m.material as THREE.Material).dispose();
		}
		this.texture.dispose();
	}
}

function groundMaterial(map: THREE.Texture): THREE.MeshStandardMaterial {
	const m = new THREE.MeshStandardMaterial({ roughness: 0.97, metalness: 0, fog: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
	m.onBeforeCompile = shader => {
		shader.uniforms.uCover = { value: map };
		shader.vertexShader = shader.vertexShader
			.replace('#include <common>', '#include <common>\nvarying vec2 vCover; varying vec2 vXz;')
			.replace('#include <begin_vertex>', '#include <begin_vertex>\nvCover = uv; vXz = position.xz;');
		shader.fragmentShader = shader.fragmentShader
			.replace('#include <common>', /* glsl */ `#include <common>
				uniform sampler2D uCover; varying vec2 vCover; varying vec2 vXz; float gWet;
				float gHash(vec2 p) { p = fract(p * vec2(0.1031, 0.1197)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
				float gNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
					return mix(mix(gHash(i), gHash(i + vec2(1, 0)), f.x), mix(gHash(i + vec2(0, 1)), gHash(i + vec2(1, 1)), f.x), f.y); }`)
			.replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
				{
					vec4 cover = texture2D(uCover, vCover);
					float soft = clamp(fwidth(vXz.x) * 0.08, 0.02, 0.4);
					gWet = smoothstep(0.5 - soft, 0.5 + soft, cover.r);
					float grass = smoothstep(0.5 - soft, 0.5 + soft, cover.g);
					float big = gNoise(vXz / 90.0), mid = gNoise(vXz / 17.0), fine = gNoise(vXz / 1.7);
					fine = mix(fine, 0.5, smoothstep(0.5, 2.0, fwidth(vXz.x)));
					vec3 paved = mix(vec3(0.33, 0.31, 0.275), vec3(0.42, 0.395, 0.35), mid) * (0.9 + 0.2 * fine);
					// Courtyards and verges: soft green patches between the buildings.
					paved = mix(paved, vec3(0.2, 0.26, 0.11), smoothstep(0.56, 0.72, gNoise(vXz / 26.0 + 40.0)) * 0.6);
					vec3 lawn = mix(vec3(0.1, 0.155, 0.05), vec3(0.18, 0.235, 0.09), mid * 0.6 + big * 0.4) * (0.82 + 0.36 * fine);
					vec3 sea = mix(vec3(0.03, 0.1, 0.135), vec3(0.055, 0.16, 0.19), big);
					sea *= 0.92 + 0.16 * fine;
					// Shallow edge along the quay
					sea = mix(sea * 1.35, sea, smoothstep(0.5, 0.95, cover.r));
					diffuseColor.rgb = mix(mix(paved, lawn, grass), sea, gWet);
				}`)
			.replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.42, gWet);')
			.replace('#include <normal_fragment_maps>', /* glsl */ `#include <normal_fragment_maps>
				{
					vec2 wv = vec2(gNoise(vXz / 5.0), gNoise(vXz / 5.0 + 77.0)) - 0.5;
					normal = normalize(normal + (viewMatrix * vec4(wv.x, 0.0, wv.y, 0.0)).xyz * 0.16 * gWet);
				}`);
	};
	m.customProgramCacheKey = () => 'city-ground-1';
	return m;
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

/** Class of ground a tree could stand on: 0 none, 1 paved land, 2 park. */
export function plantable(file: CityFile): (x: number, z: number) => 0 | 1 | 2 {
	const g = file.ground, raster = groundRaster(file);
	return (x, z) => {
		if (!insideHex(x, z, file.hexRadius - 6)) return 0;
		const i = Math.floor((x - g.x0) / g.cell), j = Math.floor((z - g.z0) / g.cell);
		if (i < 0 || j < 0 || i >= g.w || j >= g.h) return 0;
		const c = raster[j * g.w + i];
		return c === GROUND_WATER ? 0 : c === GROUND_GREEN ? 2 : 1;
	};
}
