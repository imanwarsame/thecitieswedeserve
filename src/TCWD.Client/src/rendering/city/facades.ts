import * as THREE from 'three';

/**
 * Walls and roofs of every city building, in one material.
 *
 * Geometry carries metres along and up each wall; the shader divides that
 * into floors and bays and draws the windows, so thousands of buildings cost
 * no textures. Windows light up at night by use (homes, shops, offices) and
 * go dark where the power is cut. Up close edges are anti-aliased; far away
 * windows fade to their average so nothing shimmers.
 */
export const Surface = {
	plain: 0, home: 1, homeShop: 2, office: 3, industry: 4, public: 5, frame: 6,
	flatRoof: 10, tileRoof: 11, metalRoof: 12,
} as const;
export type SurfaceType = (typeof Surface)[keyof typeof Surface];

type Ring = THREE.Vector2[];

export interface Block {
	/** Outline first, then courtyards (x, z). */
	rings: Ring[];
	/** Full height including any pitched roof, metres. */
	h: number;
	/** Height the walls start at. */
	y0?: number;
	wall: SurfaceType;
	color: THREE.Color;
	roof: SurfaceType;
	roofColor: THREE.Color;
	/** 0–1, varies windows and bays between buildings. */
	seed: number;
}

export interface VertexRange { start: number; count: number }

export class FacadeBuilder {
	private pos: number[] = [];
	private nor: number[] = [];
	private col: number[] = [];
	private wall: number[] = [];
	private meta: number[] = [];

	get count(): number {
		return this.pos.length / 3;
	}

	private vert(x: number, y: number, z: number, n: THREE.Vector3, c: THREE.Color, u: number, v: number, len: number, h: number, type: number, seed: number): void {
		this.pos.push(x, y, z);
		this.nor.push(n.x, n.y, n.z);
		this.col.push(c.r, c.g, c.b);
		this.wall.push(u, v, len, h);
		this.meta.push(type, seed);
	}

	private tri(p: [number, number, number, number, number][], n: THREE.Vector3, c: THREE.Color, len: number, h: number, type: number, seed: number): void {
		const [a, b, d] = p;
		const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
		const e2x = d[0] - a[0], e2y = d[1] - a[1], e2z = d[2] - a[2];
		const dot = (e1y * e2z - e1z * e2y) * n.x + (e1z * e2x - e1x * e2z) * n.y + (e1x * e2y - e1y * e2x) * n.z;
		for (const q of dot < 0 ? [a, d, b] : [a, b, d]) this.vert(q[0], q[1], q[2], n, c, q[3], q[4], len, h, type, seed);
	}

	add(b: Block): VertexRange {
		const start = this.count;
		const y0 = b.y0 ?? 0;
		const inset = b.roof === Surface.flatRoof ? null : insetRings(b.rings, b.h - y0);
		const rise = inset ? inset.d * 0.85 : 0;
		const wallH = b.h - y0 - rise;
		const n = new THREE.Vector3();
		b.rings.forEach((ring, ri) => {
			const top = inset?.rings[ri];
			const outward = (THREE.ShapeUtils.area(ring) > 0) === (ri === 0);
			for (let k = 0; k < ring.length; k++) {
				const k1 = (k + 1) % ring.length;
				const p = ring[k], q = ring[k1];
				const dx = q.x - p.x, dz = q.y - p.y;
				const len = Math.hypot(dx, dz);
				if (len < 0.05) continue;
				n.set(outward ? dz / len : -dz / len, 0, outward ? -dx / len : dx / len);
				const y1 = y0 + wallH;
				this.tri([[p.x, y0, p.y, 0, 0], [q.x, y0, q.y, len, 0], [q.x, y1, q.y, len, wallH]], n, b.color, len, wallH, b.wall, b.seed);
				this.tri([[p.x, y0, p.y, 0, 0], [q.x, y1, q.y, len, wallH], [p.x, y1, p.y, 0, wallH]], n, b.color, len, wallH, b.wall, b.seed);
				if (!top || !inset) continue;
				// Pitched roof: from the eaves up and in.
				const s = Math.hypot(inset.d, rise);
				const nn = new THREE.Vector3(n.x * (rise / s), inset.d / s, n.z * (rise / s));
				const p2 = top[k], q2 = top[k1];
				this.tri([[p.x, y1, p.y, 0, 0], [q.x, y1, q.y, len, 0], [q2.x, b.h, q2.y, len, s]], nn, b.roofColor, len, s, b.roof, b.seed);
				this.tri([[p.x, y1, p.y, 0, 0], [q2.x, b.h, q2.y, len, s], [p2.x, b.h, p2.y, 0, s]], nn, b.roofColor, len, s, b.roof, b.seed);
			}
		});
		const rings = inset?.rings ?? b.rings;
		const all = rings.flat();
		n.set(0, 1, 0);
		// Too deep or intricate for a pitched roof: felt, whatever was asked for.
		const flat = b.roof === Surface.flatRoof ? b.roofColor : FELT[Math.floor(b.seed * 3.99)];
		for (const f of THREE.ShapeUtils.triangulateShape(rings[0], rings.slice(1))) {
			this.tri(f.map(i => [all[i].x, b.h, all[i].y, all[i].x, all[i].y]) as [number, number, number, number, number][], n, inset ? b.roofColor : flat, 1e4, 1e4, inset ? Surface.plain : Surface.flatRoof, b.seed);
		}
		return { start, count: this.count - start };
	}

	build(): THREE.BufferGeometry {
		const g = new THREE.BufferGeometry();
		g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.pos), 3));
		g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.nor), 3));
		g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.col), 3));
		g.setAttribute('aWall', new THREE.BufferAttribute(new Float32Array(this.wall), 4));
		g.setAttribute('aMeta', new THREE.BufferAttribute(new Float32Array(this.meta), 2));
		// Changes while playing: power on, solar panels, abandoned, unused.
		const state = new Uint8Array(this.count * 4);
		for (let i = 0; i < state.length; i += 4) state[i] = 255;
		g.setAttribute('aState', new THREE.BufferAttribute(state, 4, true));
		if (this.count) g.computeBoundingSphere();
		return g;
	}
}

/**
 * The outline moved inwards for a pitched roof, as far as the building's
 * depth allows (4 m, then less). Null when it is too narrow or too intricate:
 * every moved corner must really be that far from every wall.
 */
function insetRings(rings: Ring[], h: number): { rings: Ring[]; d: number } | null {
	const corners = rings.reduce((a, r) => a + r.length, 0);
	if (corners > 160) return null;
	outer: for (const d of [4, 2.6, 1.6]) {
		if (d > h * 0.45) continue;
		const out: Ring[] = [];
		for (let ri = 0; ri < rings.length; ri++) {
			const ring = rings[ri];
			const sign = (THREE.ShapeUtils.area(ring) > 0) === (ri === 0) ? 1 : -1; // inside is to the left of a ccw outline
			const moved: Ring = [];
			for (let k = 0; k < ring.length; k++) {
				const a = ring[(k + ring.length - 1) % ring.length], p = ring[k], b = ring[(k + 1) % ring.length];
				const l1 = Math.hypot(p.x - a.x, p.y - a.y) || 1, l2 = Math.hypot(b.x - p.x, b.y - p.y) || 1;
				const n1x = (-(p.y - a.y) / l1) * sign, n1y = ((p.x - a.x) / l1) * sign;
				const n2x = (-(b.y - p.y) / l2) * sign, n2y = ((b.x - p.x) / l2) * sign;
				const den = 1 + n1x * n2x + n1y * n2y;
				if (den < 0.25) continue outer;
				moved.push(new THREE.Vector2(p.x + ((n1x + n2x) / den) * d, p.y + ((n1y + n2y) / den) * d));
			}
			out.push(moved);
		}
		for (const ring of out) for (const v of ring) for (const r of rings) {
			for (let k = 0; k < r.length; k++) if (segDist(v, r[k], r[(k + 1) % r.length]) < d * 0.9) continue outer;
		}
		return { rings: out, d };
	}
	return null;
}

function segDist(p: THREE.Vector2, a: THREE.Vector2, b: THREE.Vector2): number {
	const dx = b.x - a.x, dy = b.y - a.y;
	const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
	return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
}

const uniforms = {
	uNight: { value: 0 },
	/** Share of windows lit: homes, shops, offices. */
	uLit: { value: new THREE.Vector3(0.1, 0.5, 0.5) },
};

/** Share of windows lit at a clock hour, and how dark it is outside (0 day to 1 night). */
export function setFacadeTime(hour: number, night: number): void {
	const bump = (from: number, to: number, soft: number) => THREE.MathUtils.smoothstep(hour, from - soft, from + soft) * (1 - THREE.MathUtils.smoothstep(hour, to - soft, to + soft));
	uniforms.uNight.value = night;
	uniforms.uLit.value.set(
		0.05 + 0.4 * bump(6.5, 9, 0.8) + 0.62 * bump(17, 23, 1.2),
		0.12 + 0.8 * bump(8, 21, 1),
		0.06 + 0.75 * bump(7.5, 18, 1.2),
	);
}

export function facadeMaterial(): THREE.MeshStandardMaterial {
	const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, fog: false });
	m.onBeforeCompile = shader => {
		Object.assign(shader.uniforms, uniforms);
		shader.vertexShader = shader.vertexShader
			.replace('#include <common>', /* glsl */ `#include <common>
				attribute vec4 aWall; attribute vec2 aMeta; attribute vec4 aState;
				varying vec4 vWall; flat varying vec2 vMeta; flat varying vec4 vState;`)
			.replace('#include <begin_vertex>', /* glsl */ `#include <begin_vertex>
				vWall = aWall; vMeta = aMeta; vState = aState;`);
		shader.fragmentShader = shader.fragmentShader
			.replace('#include <common>', /* glsl */ `#include <common>
				uniform float uNight; uniform vec3 uLit;
				varying vec4 vWall; flat varying vec2 vMeta; flat varying vec4 vState;
				vec3 fGlow; float fGlass;
				float fHash(vec2 p) { p = fract(p * vec2(0.1031, 0.1197)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
				float fBox(vec2 f, vec2 c, vec2 h, vec2 w) { vec2 d = abs(f - c) - h; vec2 e = 1.0 - smoothstep(-w, w, d); return e.x * e.y; }`)
			.replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
				fGlow = vec3(0.0); fGlass = 0.0;
				{
					float type = vMeta.x, seed = vMeta.y;
					vec2 px = fwidth(vWall.xy);
					vec3 base = diffuseColor.rgb;
					if (type > 0.5 && type < 5.5) {
						float fh = type > 3.5 && type < 4.5 ? 4.6 : type > 2.5 ? 3.5 : 3.1;
						float floors = max(1.0, floor(vWall.w / fh + 0.4));
						fh = vWall.w / floors;
						float bay = type > 3.5 && type < 4.5 ? 5.0 : type > 2.5 && type < 3.5 ? 2.2 : 2.5 + seed * 0.7;
						float bays = floor(vWall.z / bay + 0.25);
						base *= mix(0.8, 1.0, smoothstep(0.0, 5.0, vWall.y));
						if (bays > 0.5) {
							bay = vWall.z / bays;
							vec2 gp = vec2(vWall.x / bay, vWall.y / fh);
							vec2 id = floor(gp), f = fract(gp), w = px / vec2(bay, fh);
							bool ground = id.y < 0.5;
							bool shop = ground && type > 1.5 && type < 2.5;
							vec2 c = vec2(0.5, 0.53), hs = vec2(0.2, 0.27);
							if (shop) { c.y = 0.46; hs = vec2(0.43, 0.36); }
							else if (type > 2.5 && type < 3.5) { c.y = 0.55; hs = vec2(0.44, 0.31); }
							else if (type > 3.5 && type < 4.5) { c.y = 0.74; hs = vec2(0.38, 0.13); }
							else if (type > 4.5) hs = vec2(0.31, 0.32);
							float far = smoothstep(0.25, 0.7, max(w.x, w.y));
							float win = mix(fBox(f, c, hs, w), 4.0 * hs.x * hs.y, far);
							float trim = mix(fBox(f, c, hs + vec2(0.035, 0.03), w), win, far);
							float r = fHash(id + seed * 91.0);
							base = mix(base, mix(base, vec3(0.75), 0.5), trim * (type < 2.5 ? 0.75 : 0.35));
							// A mullion splits home windows in two.
							float bar = type < 2.5 && !shop ? fBox(f, vec2(0.5, c.y), vec2(0.012, hs.y), w) * (1.0 - far) : 0.0;
							vec3 glass = mix(vec3(0.05, 0.065, 0.08), vec3(0.2, 0.26, 0.31), 0.25 + 0.6 * r * smoothstep(0.1, 0.9, f.y));
							base = mix(base, mix(glass, vec3(0.6), bar), win);
							fGlass = win * (1.0 - bar);
							float share = shop ? uLit.y : type > 2.5 ? uLit.z : uLit.x;
							float on = mix(step(1.0 - share, fHash(id * 1.7 + seed * 57.0 + 5.0)), share, far);
							vec3 warm = type > 2.5 && type < 4.5 ? vec3(0.95, 0.88, 0.7) : mix(vec3(1.0, 0.6, 0.28), vec3(1.0, 0.8, 0.52), r);
							fGlow = warm * win * on * (0.55 + 0.6 * r) * uNight * vState.x * (1.0 - vState.z) * 1.5;
						}
						base *= 1.0 - 0.25 * smoothstep(0.35, 0.0, abs(vWall.w - vWall.y - 0.35)) * (1.0 - smoothstep(0.2, 0.8, px.y));
					} else if (type > 5.5 && type < 6.5) {
						// Building site: bare slabs and columns.
						float fy = fract(vWall.y / 3.1), fx = fract(vWall.x / 5.0);
						float solid = max(step(fy, 0.14), step(fx, 0.09));
						base = mix(vec3(0.09, 0.085, 0.08), base, mix(solid, 0.35, smoothstep(0.6, 2.0, max(px.x, px.y))));
					} else if (type > 9.5) {
						float n = fHash(floor(vWall.xy / 3.0) + seed * 13.0);
						base *= 0.93 + 0.12 * n * (1.0 - smoothstep(1.0, 3.0, max(px.x, px.y)));
						if (type > 10.5) {
							float course = type > 11.5 ? 0.6 : 0.4;
							float along = type > 11.5 ? vWall.x : vWall.y;
							float line = smoothstep(0.75, 1.0, fract(along / course));
							base *= 1.0 - 0.22 * line * (1.0 - smoothstep(0.12, 0.4, max(px.x, px.y)));
							// Roof windows
							float bays = floor(vWall.z / 4.2);
							if (type < 11.5 && bays > 0.5 && vWall.w > 3.0) {
								vec2 gp = vec2(vWall.x / (vWall.z / bays), vWall.y / vWall.w);
								vec2 id = floor(gp);
								float win = fBox(fract(gp), vec2(0.5, 0.45), vec2(0.11, 0.15), px / vec2(vWall.z / bays, vWall.w)) * step(0.35, fHash(id + seed * 71.0));
								base = mix(base, vec3(0.06, 0.08, 0.1), win);
								fGlow = vec3(1.0, 0.72, 0.4) * win * step(1.0 - uLit.x, fHash(id + seed * 23.0)) * uNight * vState.x * 1.3;
								fGlass = win;
							}
						}
						// Solar panels in rows
						vec2 pv = vWall.xy / vec2(1.8, 2.6);
						vec2 pw = px / vec2(1.8, 2.6);
						float panel = mix(fBox(fract(pv), vec2(0.5), vec2(0.46, type < 10.5 ? 0.33 : 0.46), pw), 0.62, smoothstep(0.3, 0.8, max(pw.x, pw.y)));
						if (type > 10.5) panel *= step(0.5, vWall.y) * step(vWall.y, vWall.w - 0.5);
						base = mix(base, vec3(0.012, 0.028, 0.075), panel * vState.y);
						fGlass = max(fGlass, panel * vState.y * 0.8);
					}
					base = mix(base, vec3(dot(base, vec3(0.3, 0.5, 0.2))) * 0.62, vState.z);
					diffuseColor.rgb = base;
				}`)
			.replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.28, fGlass);')
			.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += fGlow;');
	};
	m.customProgramCacheKey = () => 'city-facades-1';
	return m;
}

// ── Looks ─────────────────────────────────────────────────────

/** Paint and brick a little muted: weathered, not fresh from the tin. */
const hex = (list: string[]) => list.map(c => {
	const col = new THREE.Color(c), hsl = { h: 0, s: 0, l: 0 };
	col.getHSL(hsl);
	return col.setHSL(hsl.h, hsl.s * 0.68, hsl.l);
});
/** Copenhagen's brick, render and limewash. */
const HOME_WALLS = hex(['#a5664d', '#b98a63', '#cfa96a', '#d9c39a', '#e3dac7', '#dcd6ca', '#bdb5a8', '#c99580', '#93594a', '#b7b59f', '#cf9f5a', '#a8715a']);
const SHOP_WALLS = hex(['#d9cfbd', '#c7a883', '#b27a5e', '#cbc6bb', '#e2dccf']);
const OFFICE_WALLS = hex(['#b9c0c4', '#a8aeb1', '#cfcfc9', '#8f999f', '#c2b8a6', '#a07b66']);
const INDUSTRY_WALLS = hex(['#a9a297', '#97816f', '#b8b4aa', '#8c9296']);
const PUBLIC_WALLS = hex(['#b0694f', '#cba36c', '#ddd2bd', '#9d5e4b']);
const TILES = hex(['#9c523a', '#8f4c38', '#a65f43', '#7f4738']);
const SLATE = hex(['#55585e', '#615f5f', '#4d5054']);
const COPPER = new THREE.Color('#78a892');
const FELT = hex(['#8f8c86', '#a19d95', '#7f7e7c', '#aeaaa1']);

/** Repeatable 0–1 number for a building. */
export function seedOf(n: number): number {
	const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
	return x - Math.floor(x);
}

export type Look = 'res' | 'com' | 'off' | 'ind' | 'sch' | 'lei' | 'none';

export function lookOf(k: Look, seed: number, h: number, shops: boolean): Pick<Block, 'wall' | 'color' | 'roof' | 'roofColor' | 'seed'> {
	const r1 = seedOf(seed * 977 + 1), r2 = seedOf(seed * 613 + 2), r3 = seedOf(seed * 389 + 3);
	const pick = <T,>(a: T[], r: number) => a[Math.min(a.length - 1, Math.floor(r * a.length))];
	const pitched = (share: number) => r2 < share && h < 30;
	const sloped = (share: number) => pitched(share)
		? { roof: Surface.tileRoof, roofColor: r3 < 0.68 ? pick(TILES, r3 / 0.68) : pick(SLATE, (r3 - 0.68) / 0.32) }
		: { roof: Surface.flatRoof, roofColor: pick(FELT, r3) };
	switch (k) {
		case 'com': return { seed, wall: Surface.homeShop, color: pick(SHOP_WALLS, r1), ...sloped(0.5) };
		case 'off': return { seed, wall: Surface.office, color: pick(OFFICE_WALLS, r1), ...sloped(0.15) };
		case 'ind': return { seed, wall: Surface.industry, color: pick(INDUSTRY_WALLS, r1), ...sloped(0.1) };
		case 'sch': return { seed, wall: Surface.public, color: pick(PUBLIC_WALLS, r1), ...sloped(0.7) };
		case 'lei': return pitched(0.45)
			? { seed, wall: Surface.public, color: pick(PUBLIC_WALLS, r1), roof: Surface.metalRoof, roofColor: COPPER }
			: { seed, wall: Surface.public, color: pick(PUBLIC_WALLS, r1), ...sloped(0.4) };
		case 'none': return { seed, wall: h > 6 ? Surface.home : Surface.plain, color: pick(HOME_WALLS, r1), ...sloped(0.4) };
		default: return { seed, wall: shops ? Surface.homeShop : Surface.home, color: pick(HOME_WALLS, r1), ...sloped(0.82) };
	}
}
