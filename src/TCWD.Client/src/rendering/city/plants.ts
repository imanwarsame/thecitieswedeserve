import * as THREE from 'three';
import type { BuildingKind } from '../../sim/core/types';
import { RibbonBuilder } from './ribbons';

/**
 * Models for power and water plants, built from boxes and drums at their real
 * size in metres around the origin. Each is one mesh with vertex colours.
 */
const C = {
	concrete: new THREE.Color('#b5b0a6'), white: new THREE.Color('#e6e6e2'), steel: new THREE.Color('#9aa1a6'), dark: new THREE.Color('#4a4f55'),
	brick: new THREE.Color('#a5664d'), tile: new THREE.Color('#7f4738'), water: new THREE.Color('#3b7288'), green: new THREE.Color('#78a892'),
	red: new THREE.Color('#b8402f'), yellow: new THREE.Color('#e0a92e'), yard: new THREE.Color('#a39e94'), blue: new THREE.Color('#3f7fa6'), glass: new THREE.Color('#5d7380'),
};

class Kit extends RibbonBuilder {
	/** Drum or cone, standing upright, with a flat lid. */
	drum(x: number, y0: number, z: number, r0: number, r1: number, h: number, color: THREE.Color, lid = color, sides = 20): void {
		for (let i = 0; i < sides; i++) {
			const a = (i / sides) * Math.PI * 2, b = ((i + 1) / sides) * Math.PI * 2;
			this.face(
				[x + Math.cos(a) * r0, y0, z + Math.sin(a) * r0], [x + Math.cos(b) * r0, y0, z + Math.sin(b) * r0],
				[x + Math.cos(a) * r1, y0 + h, z + Math.sin(a) * r1], [x + Math.cos(b) * r1, y0 + h, z + Math.sin(b) * r1], color);
		}
		if (r1 > 0.05) this.disc(x, y0 + h, z, r1, lid, sides);
	}
}

const MODELS: Partial<Record<BuildingKind, (k: Kit) => void>> = {
	gas(k) {
		k.box(0, 0, 0, 44, 0.3, 34, C.yard);
		k.box(-6, 0, -4, 26, 16, 18, C.steel);
		k.box(-6, 16, -4, 27, 1, 19, C.dark);
		k.box(-6, 5, 5.2, 24, 4, 0.5, C.glass);
		k.box(12, 0, -4, 8, 9, 14, C.white);
		for (const x of [8, 15]) { k.drum(x, 0, 9, 1.8, 1.4, 46, C.concrete); k.drum(x, 40, 9, 1.55, 1.5, 3, C.red); }
		k.drum(-14, 0, 11, 4, 4, 8, C.white);
	},
	battery(k) {
		k.box(0, 0, 0, 34, 0.3, 26, C.yard);
		for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) { k.box(-12 + c * 7, 0.3, -9 + r * 6, 6.1, 2.9, 2.5, C.white); k.box(-12 + c * 7, 3.2, -9 + r * 6, 5, 0.3, 1.8, C.green); }
		k.box(14.5, 0.3, 0, 3, 3.5, 8, C.dark);
	},
	substation(k) {
		k.box(0, 0, 0, 26, 0.3, 20, C.yard);
		k.box(-7, 0, 0, 9, 6, 16, C.brick);
		k.box(-7, 6, 0, 9.6, 0.6, 16.6, C.dark);
		for (const z of [-5, 3]) { k.box(5, 0.3, z, 5, 3.4, 3.6, C.steel); for (const x of [3.8, 5, 6.2]) k.drum(x, 3.7, z, 0.25, 0.15, 1.6, C.brick, C.brick, 8); }
		for (const x of [1, 11]) for (const z of [-8, 8]) k.box(x, 0.3, z, 0.4, 9, 0.4, C.steel);
		for (const x of [1, 11]) k.box(x, 9, 0, 0.5, 0.5, 16.4, C.steel);
		for (const z of [-8, 8]) k.box(6, 9, z, 10.4, 0.5, 0.5, C.steel);
	},
	waterworks(k) {
		k.box(0, 0, 0, 50, 0.25, 36, new THREE.Color('#8b9a69'));
		for (const [x, z] of [[-14, -7], [2, -7], [-14, 9]]) { k.drum(x, 0, z, 7, 7, 2, C.concrete); k.disc(x, 2.05, z, 6.3, C.water, 24); k.box(x, 2.1, z, 13, 0.4, 0.8, C.steel); k.drum(x, 2, z, 0.8, 0.8, 1.2, C.steel); }
		k.box(16, 0, 0, 13, 9, 26, C.brick);
		k.box(16, 9, 0, 13.8, 0.8, 26.8, C.tile);
		k.box(9.3, 3, 0, 0.3, 3.5, 22, C.glass);
		k.box(2, 0, 9, 10, 4, 9, C.white);
	},
	desalination(k) {
		k.box(0, 0, 0, 48, 0.3, 32, C.yard);
		k.box(-6, 0, -3, 30, 10, 18, C.white);
		k.box(-6, 10, -3, 30.6, 0.6, 18.6, C.blue);
		k.box(-6, 4, 6.2, 27, 2.2, 0.4, C.glass);
		for (const z of [-9, 2]) k.drum(17, 0, z, 4.6, 4.6, 9, C.blue, C.white);
		for (let i = 0; i < 5; i++) k.box(-16 + i * 5, 0.3, 11, 3.6, 1.6, 6, C.steel);
	},
	waterTower(k) {
		k.drum(0, 0, 0, 4.5, 3.2, 22, C.brick);
		k.drum(0, 22, 0, 3.4, 8.5, 5, C.concrete);
		k.drum(0, 27, 0, 8.5, 8.5, 8, C.brick);
		k.drum(0, 35, 0, 9, 0.5, 5, C.green);
	},
	pumpStation(k) {
		k.box(0, 0, 0, 16, 0.25, 13, C.yard);
		k.box(-1, 0, 0, 10, 5, 8, C.brick);
		k.box(-1, 5, 0, 10.8, 0.7, 8.8, C.green);
		k.box(-1, 1.2, 4.1, 7, 2.2, 0.2, C.glass);
		k.drum(6, 0, 0, 1.6, 1.6, 3.2, C.blue, C.white, 14);
	},
};

export const hasPlantModel = (k: BuildingKind): boolean => !!MODELS[k] || k === 'wind';

export function plantGeometry(kind: BuildingKind): THREE.BufferGeometry {
	const k = new Kit();
	MODELS[kind]?.(k);
	return k.build();
}

const HUB = 70, BLADE = 40;

/** A 2 MW class harbour turbine: 70 m to the hub. The returned rotor turns. */
export function turbine(material: THREE.Material): { root: THREE.Group; rotor: THREE.Mesh } {
	const k = new Kit();
	k.drum(0, -2, 0, 4.2, 4.2, 3.5, C.yellow);
	k.drum(0, 1.5, 0, 2.2, 1.2, HUB - 1.5, C.white);
	k.box(0, HUB - 1.6, -1.5, 3.2, 3.2, 9, C.white);
	const root = new THREE.Group();
	root.add(new THREE.Mesh(k.build(), material));
	const blades: number[] = [];
	for (let i = 0; i < 3; i++) {
		const a = (i / 3) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
		const p = (r: number, w: number, z: number) => [ca * r - sa * w, sa * r + ca * w, z];
		blades.push(...p(1, -1, 0), ...p(9, 2.2, 0.2), ...p(BLADE, 0, 0), ...p(1, -1, 0), ...p(BLADE, 0, 0), ...p(9, -1.2, 0.2), ...p(1, 1, 0), ...p(9, 2.2, 0.2), ...p(1, -1, 0));
	}
	const g = new THREE.BufferGeometry();
	g.setAttribute('position', new THREE.Float32BufferAttribute(blades, 3));
	g.setAttribute('color', new THREE.Float32BufferAttribute(new Array(blades.length).fill(0.8), 3));
	g.computeVertexNormals();
	const rotor = new THREE.Mesh(g, material);
	rotor.position.set(0, HUB, 3.6);
	root.add(rotor);
	return { root, rotor };
}

/** Tower crane beside a building site of the given final height. */
export function crane(b: RibbonBuilder, x: number, z: number, h: number): void {
	const top = Math.max(18, h + 12);
	b.box(x, 0, z, 1.3, top, 1.3, C.yellow);
	b.box(x + 9, top, z, 30, 1.1, 1.1, C.yellow);
	b.box(x - 5, top - 1.6, z, 3, 1.8, 1.8, C.concrete);
	b.box(x, top + 1, z, 0.9, 4, 0.9, C.yellow);
	b.box(x + 18, top - 9, z, 0.15, 9, 0.15, C.dark);
}
