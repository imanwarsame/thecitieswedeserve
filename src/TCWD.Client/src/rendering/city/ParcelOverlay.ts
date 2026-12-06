import * as THREE from 'three';
import type { BuiltGrid } from '../../grid/GridBuilder';
import type { NetNode } from '../../sim/state';
import type { ParcelsMirror, FlowsMirror } from '../../sim/worker/protocol';
import { SpatialHash } from '../../sim/core/SpatialHash';
import { C3, goodRamp } from './palette3d';

/** Travel-time band colours (≤15, ≤30, ≤45 min); shared with the HUD legend. */
export const ISO_BAND_HEX = ['#1f5e63', '#5f9a93', '#b9d3cc'];
const ISO_BANDS = ISO_BAND_HEX.map(h => new THREE.Color(h));

/**
 * Flat per-parcel colouring drawn above the city (overlay scene):
 * zoning, land value, job accessibility (30 min transit+walk) and
 * isochrones from a clicked point. One geometry, recoloured in place.
 */
export type ParcelLayer = 'none' | 'zones' | 'landValue' | 'access' | 'carAccess' | 'isochrone';

export class ParcelOverlay {
	private mesh: THREE.Mesh;
	private grid: BuiltGrid;
	private colors: Float32Array;
	private vertexStart: Int32Array;
	private vertexCount: Int32Array;
	private layer: ParcelLayer = 'none';
	private parcels: ParcelsMirror | null = null;
	private flows: FlowsMirror | null = null;
	private nodes: readonly (NetNode | null)[] = [];
	private iso: { node: number; minutes: number }[] | null = null;
	private hover = new Set<number>();
	private hoverColor = C3.redline;

	constructor(overlayScene: THREE.Scene, grid: BuiltGrid) {
		this.grid = grid;
		const pos: number[] = [];
		const idx: number[] = [];
		this.vertexStart = new Int32Array(grid.cells.length);
		this.vertexCount = new Int32Array(grid.cells.length);
		for (const c of grid.cells) {
			const base = pos.length / 3;
			this.vertexStart[c.index] = base;
			pos.push(c.center.x, 0.6, c.center.y);
			for (const v of c.vertices) pos.push(c.center.x + (v.x - c.center.x) * 0.94, 0.6, c.center.y + (v.y - c.center.y) * 0.94);
			const n = c.vertices.length;
			this.vertexCount[c.index] = n + 1;
			for (let i = 0; i < n; i++) idx.push(base, base + 1 + ((i + 1) % n), base + 1 + i);
		}
		this.colors = new Float32Array(pos.length);
		const g = new THREE.BufferGeometry();
		g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
		g.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
		g.setAttribute('alpha', new THREE.BufferAttribute(new Float32Array(pos.length / 3), 1));
		g.setIndex(idx);
		const mat = new THREE.ShaderMaterial({
			transparent: true,
			depthTest: false,
			depthWrite: false,
			side: THREE.DoubleSide,
			vertexShader: `attribute vec3 color; attribute float alpha; varying vec3 vC; varying float vA;
				void main(){ vC = color; vA = alpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
			fragmentShader: `varying vec3 vC; varying float vA; void main(){ if (vA < 0.01) discard; gl_FragColor = vec4(vC, vA); }`,
		});
		this.mesh = new THREE.Mesh(g, mat);
		this.mesh.renderOrder = 5;
		this.mesh.frustumCulled = false;
		this.mesh.visible = false;
		overlayScene.add(this.mesh);
	}

	setLayer(layer: ParcelLayer): void {
		this.layer = layer;
		this.recolor();
	}

	getLayer(): ParcelLayer {
		return this.layer;
	}

	setParcels(p: ParcelsMirror): void {
		this.parcels = p;
		if (this.layer === 'zones' || this.layer === 'landValue') this.recolor();
	}

	setFlows(f: FlowsMirror, nodes: readonly (NetNode | null)[]): void {
		this.flows = f;
		this.nodes = nodes;
		if (this.layer === 'access' || this.layer === 'carAccess') this.recolor();
	}

	setIsochrone(iso: { node: number; minutes: number }[] | null, nodes: readonly (NetNode | null)[]): void {
		this.iso = iso;
		this.nodes = nodes;
		if (this.layer === 'isochrone') this.recolor();
	}

	/** Brush highlight for zoning. */
	setHover(cells: number[], color: THREE.Color = C3.redline): void {
		this.hover = new Set(cells);
		this.hoverColor = color;
		this.recolor();
	}

	private paint(cell: number, c: THREE.Color, a: number): void {
		const s = this.vertexStart[cell], n = this.vertexCount[cell];
		const alpha = this.mesh.geometry.getAttribute('alpha') as THREE.BufferAttribute;
		for (let i = 0; i < n; i++) {
			this.colors[(s + i) * 3] = c.r;
			this.colors[(s + i) * 3 + 1] = c.g;
			this.colors[(s + i) * 3 + 2] = c.b;
			alpha.setX(s + i, a);
		}
	}

	private recolor(): void {
		const cells = this.grid.cells;
		const alpha = this.mesh.geometry.getAttribute('alpha') as THREE.BufferAttribute;
		(alpha.array as Float32Array).fill(0);
		const color = new THREE.Color();
		const p = this.parcels;
		if (this.layer === 'zones' && p) {
			for (const c of cells) {
				const z = p.zones[c.index];
				if (z && z !== 'none') this.paint(c.index, C3.zone[z], 0.55);
				else if (p.zonable[c.index]) this.paint(c.index, new THREE.Color('#ffffff'), 0.18);
			}
		} else if (this.layer === 'landValue' && p) {
			let max = 1;
			for (const v of p.landValue) if (v > max) max = v;
			for (const c of cells) {
				const v = p.landValue[c.index] ?? 0;
				if (v <= 0) continue;
				this.paint(c.index, goodRamp(v / max, color), 0.6);
			}
		} else if ((this.layer === 'access' || this.layer === 'carAccess') && this.flows) {
			const samples = this.flows.accessSamples;
			const key = this.layer === 'access' ? 'jobs30' : 'carJobs30';
			let max = 1;
			for (const s of samples) max = Math.max(max, s[key]);
			const pts = samples.map(s => ({ n: this.nodes[s.node], v: s[key] })).filter(s => s.n);
			this.byNearest(pts.map(s => ({ x: s.n!.x, z: s.n!.z, v: s.v / max })), 260, (cell, v) => this.paint(cell, goodRamp(v, color), 0.6));
		} else if (this.layer === 'isochrone' && this.iso) {
			const pts = this.iso.map(i => ({ n: this.nodes[i.node], m: i.minutes })).filter(i => i.n).map(i => ({ x: i.n!.x, z: i.n!.z, v: i.m }));
			// Bands: within 15 / 30 / 45 min, darker = closer. Beyond 45 min is left unpainted.
			this.byNearest(pts, 120, (cell, m) => {
				if (m > 45) return;
				this.paint(cell, ISO_BANDS[m <= 15 ? 0 : m <= 30 ? 1 : 2], 0.55);
			});
		}
		for (const h of this.hover) if (h >= 0 && h < cells.length) this.paint(h, this.hoverColor, 0.7);
		this.mesh.visible = this.layer !== 'none' || this.hover.size > 0;
		(this.mesh.geometry.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
		alpha.needsUpdate = true;
	}

	/** Colour each parcel by its nearest sample within `radius` metres. */
	private byNearest(pts: { x: number; z: number; v: number }[], radius: number, fn: (cell: number, v: number) => void): void {
		if (!pts.length) return;
		const hash = new SpatialHash(radius);
		pts.forEach((p, i) => hash.insertPoint(i, p.x, p.z));
		const out: number[] = [];
		for (const c of this.grid.cells) {
			out.length = 0;
			hash.query(c.center.x, c.center.y, radius, out);
			let best = -1, bd = radius * radius;
			for (const i of out) {
				const d = (pts[i].x - c.center.x) ** 2 + (pts[i].z - c.center.y) ** 2;
				if (d < bd) { bd = d; best = i; }
			}
			if (best >= 0) fn(c.index, pts[best].v);
		}
	}

	dispose(): void {
		this.mesh.geometry.dispose();
		(this.mesh.material as THREE.Material).dispose();
		this.mesh.removeFromParent();
	}
}
