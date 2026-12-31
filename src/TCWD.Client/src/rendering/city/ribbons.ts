import * as THREE from 'three';

/**
 * Accumulates flat ribbons (quads between two 3D points with a width) and
 * discs into one BufferGeometry with vertex colours. Rebuilding the whole
 * network this way is a few milliseconds for thousands of segments.
 */
export class RibbonBuilder {
	private pos: number[] = [];
	private col: number[] = [];
	private idx: number[] = [];

	get empty(): boolean {
		return this.idx.length === 0;
	}

	quad(ax: number, ay: number, az: number, bx: number, by: number, bz: number, width: number, color: THREE.Color, offset = 0): void {
		const dx = bx - ax, dz = bz - az;
		const len = Math.hypot(dx, dz);
		if (len < 1e-3) return;
		const nx = -dz / len, nz = dx / len; // left normal
		const h = width / 2;
		const ox = nx * offset, oz = nz * offset;
		const base = this.pos.length / 3;
		this.pos.push(
			ax + ox + nx * h, ay, az + oz + nz * h,
			ax + ox - nx * h, ay, az + oz - nz * h,
			bx + ox + nx * h, by, bz + oz + nz * h,
			bx + ox - nx * h, by, bz + oz - nz * h,
		);
		for (let i = 0; i < 4; i++) this.col.push(color.r, color.g, color.b);
		this.idx.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
	}

	disc(x: number, y: number, z: number, r: number, color: THREE.Color, sides = 10): void {
		const base = this.pos.length / 3;
		this.pos.push(x, y, z);
		this.col.push(color.r, color.g, color.b);
		for (let i = 0; i <= sides; i++) {
			const a = (i / sides) * Math.PI * 2;
			this.pos.push(x + Math.cos(a) * r, y, z + Math.sin(a) * r);
			this.col.push(color.r, color.g, color.b);
		}
		for (let i = 0; i < sides; i++) this.idx.push(base, base + 2 + i, base + 1 + i);
	}

	/** Upright box (for piers, depots). */
	box(x: number, y0: number, z: number, sx: number, h: number, sz: number, color: THREE.Color): void {
		const x0 = x - sx / 2, x1 = x + sx / 2, z0 = z - sz / 2, z1 = z + sz / 2, y1 = y0 + h;
		const faces: number[][] = [
			[x0, y1, z0, x1, y1, z0, x0, y1, z1, x1, y1, z1], // top
			[x0, y0, z1, x1, y0, z1, x0, y1, z1, x1, y1, z1], // +z
			[x1, y0, z0, x0, y0, z0, x1, y1, z0, x0, y1, z0], // -z
			[x1, y0, z1, x1, y0, z0, x1, y1, z1, x1, y1, z0], // +x
			[x0, y0, z0, x0, y0, z1, x0, y1, z0, x0, y1, z1], // -x
		];
		for (const f of faces) {
			const base = this.pos.length / 3;
			this.pos.push(...f);
			for (let i = 0; i < 4; i++) this.col.push(color.r, color.g, color.b);
			this.idx.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
		}
	}

	/** One flat quad: bottom a→b, top c→d. */
	face(a: number[], b: number[], c: number[], d: number[], color: THREE.Color): void {
		const base = this.pos.length / 3;
		this.pos.push(...a, ...b, ...c, ...d);
		for (let i = 0; i < 4; i++) this.col.push(color.r, color.g, color.b);
		this.idx.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
	}

	build(): THREE.BufferGeometry {
		const g = new THREE.BufferGeometry();
		g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
		g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
		g.setIndex(this.idx);
		g.computeVertexNormals();
		return g;
	}
}

/** Replace a mesh's geometry, disposing the old one. */
export function swapGeometry(mesh: THREE.Mesh, g: THREE.BufferGeometry): void {
	mesh.geometry.dispose();
	mesh.geometry = g;
}
