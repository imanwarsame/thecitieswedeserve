import * as THREE from 'three';

/**
 * 3D colours for the city layer: asphalt, stone and concrete as they look in
 * daylight. Transit lines carry the saturated colour, and the redline marks
 * tools and problems.
 */
export const C3 = {
	asphalt: new THREE.Color('#85837f'),
	asphaltArterial: new THREE.Color('#74736f'),
	asphaltHighway: new THREE.Color('#686764'),
	pavement: new THREE.Color('#b9b3a7'),
	marking: new THREE.Color('#e4e1d8'),
	deck: new THREE.Color('#8b8883'),
	pier: new THREE.Color('#aaa59b'),
	tunnel: new THREE.Color('#5b6068'),
	tunnelUnder: new THREE.Color('#33373d'),
	rail: new THREE.Color('#4b5058'),
	stopBus: new THREE.Color('#23262b'),
	stopMetro: new THREE.Color('#23262b'),
	depot: new THREE.Color('#7d828a'),
	car: new THREE.Color('#4b5058'),
	truck: new THREE.Color('#a8916b'),
	service: new THREE.Color('#7d828a'),
	walker: new THREE.Color('#23262b'),
	redline: new THREE.Color('#c8102e'),
	ok: new THREE.Color('#3f7a4f'),
	caution: new THREE.Color('#b07a1c'),
	water: new THREE.Color('#3f7fa6'),
	zone: {
		residential: new THREE.Color('#9fbf8f'),
		residentialHigh: new THREE.Color('#6f9a63'),
		commercial: new THREE.Color('#7f9fc4'),
		office: new THREE.Color('#a59ac4'),
		industrial: new THREE.Color('#c9a66b'),
	} as Record<string, THREE.Color>,
	building: {
		commercial: new THREE.Color('#ece6dc'),
		office: new THREE.Color('#e6e8ec'),
		industrial: new THREE.Color('#ddd3c2'),
		abandoned: new THREE.Color('#9a958d'),
	} as Record<string, THREE.Color>,
};

/**
 * Sequential ramp for heat maps: vellum → caution amber → redline.
 * t in [0,1]; one hue family so it reads as "more", not "different".
 */
export function heat(t: number, out = new THREE.Color()): THREE.Color {
	const x = Math.max(0, Math.min(1, t));
	const a = new THREE.Color('#e8e2d6'), b = new THREE.Color('#d39a3a'), c = new THREE.Color('#c8102e');
	return x < 0.5 ? out.copy(a).lerp(b, x / 0.5) : out.copy(b).lerp(c, (x - 0.5) / 0.5);
}

/** Cool ramp for "good" quantities (accessibility, land value): vellum → teal-ink. */
export function goodRamp(t: number, out = new THREE.Color()): THREE.Color {
	const x = Math.max(0, Math.min(1, t));
	const a = new THREE.Color('#ece7de'), b = new THREE.Color('#7fa9a0'), c = new THREE.Color('#1f5e63');
	return x < 0.5 ? out.copy(a).lerp(b, x / 0.5) : out.copy(b).lerp(c, (x - 0.5) / 0.5);
}

export function mat(color: THREE.Color | string, opts: THREE.MeshStandardMaterialParameters = {}): THREE.MeshStandardMaterial {
	return new THREE.MeshStandardMaterial({ color, roughness: 0.9, metalness: 0, fog: false, ...opts });
}
