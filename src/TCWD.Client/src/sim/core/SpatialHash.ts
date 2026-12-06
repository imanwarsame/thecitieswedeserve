/**
 * Uniform-grid spatial hash for points and axis-aligned boxes on the XZ plane.
 * Rebuildable and not serialised; derived from state on load.
 */
export class SpatialHash {
	private cells = new Map<number, number[]>();

	private readonly cellSize: number;

	constructor(cellSize: number) {
		this.cellSize = cellSize;
	}

	private key(ix: number, iz: number): number {
		// Pack two signed 16-bit cell coords into one number.
		return ((ix + 32768) << 16) | ((iz + 32768) & 0xffff);
	}

	clear(): void {
		this.cells.clear();
	}

	insertPoint(id: number, x: number, z: number): void {
		const k = this.key(Math.floor(x / this.cellSize), Math.floor(z / this.cellSize));
		let list = this.cells.get(k);
		if (!list) this.cells.set(k, (list = []));
		list.push(id);
	}

	insertBox(id: number, minX: number, minZ: number, maxX: number, maxZ: number): void {
		const x0 = Math.floor(minX / this.cellSize), x1 = Math.floor(maxX / this.cellSize);
		const z0 = Math.floor(minZ / this.cellSize), z1 = Math.floor(maxZ / this.cellSize);
		for (let ix = x0; ix <= x1; ix++) {
			for (let iz = z0; iz <= z1; iz++) {
				const k = this.key(ix, iz);
				let list = this.cells.get(k);
				if (!list) this.cells.set(k, (list = []));
				list.push(id);
			}
		}
	}

	remove(id: number): void {
		for (const list of this.cells.values()) {
			const i = list.indexOf(id);
			if (i >= 0) list.splice(i, 1);
		}
	}

	/** Candidate ids whose cells overlap the query circle (may contain duplicates for boxes). */
	query(x: number, z: number, radius: number, out: number[] = []): number[] {
		const x0 = Math.floor((x - radius) / this.cellSize), x1 = Math.floor((x + radius) / this.cellSize);
		const z0 = Math.floor((z - radius) / this.cellSize), z1 = Math.floor((z + radius) / this.cellSize);
		for (let ix = x0; ix <= x1; ix++) {
			for (let iz = z0; iz <= z1; iz++) {
				const list = this.cells.get(this.key(ix, iz));
				if (list) for (const id of list) out.push(id);
			}
		}
		return out;
	}

	/** Deduplicated candidate ids. */
	queryUnique(x: number, z: number, radius: number): number[] {
		const raw = this.query(x, z, radius);
		if (raw.length < 2) return raw;
		return [...new Set(raw)].sort((a, b) => a - b);
	}
}
