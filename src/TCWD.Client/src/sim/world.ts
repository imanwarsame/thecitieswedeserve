import type { Vec2 } from './core/types';
import type { WorldDef } from './state';
import { SpatialHash } from './core/SpatialHash';
import { pointInTriangle } from './core/geometry';

/** Derived lookups over the static world definition. */
export class WorldIndex {
	private waterHash = new SpatialHash(80);
	private parcelHash = new SpatialHash(40);

	readonly def: WorldDef;

	constructor(def: WorldDef) {
		this.def = def;
		def.waterTris.forEach((t, i) => {
			const xs = t.map(p => p.x), zs = t.map(p => p.z);
			this.waterHash.insertBox(i, Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs));
		});
		for (const p of def.parcels) this.parcelHash.insertPoint(p.id, p.x, p.z);
	}

	isWater(p: Vec2): boolean {
		for (const i of this.waterHash.query(p.x, p.z, 0)) {
			const t = this.def.waterTris[i];
			if (pointInTriangle(p, t[0], t[1], t[2])) return true;
		}
		return false;
	}

	nearestParcel(p: Vec2, radius = 30): number {
		let best = -1;
		let bestD = radius;
		for (const id of this.parcelHash.query(p.x, p.z, radius)) {
			const c = this.def.parcels[id];
			const d = Math.hypot(c.x - p.x, c.z - p.z);
			if (d <= bestD) {
				bestD = d;
				best = id;
			}
		}
		return best;
	}

	parcelsWithin(p: Vec2, radius: number): number[] {
		const out: number[] = [];
		for (const id of this.parcelHash.query(p.x, p.z, radius)) {
			const c = this.def.parcels[id];
			if (Math.hypot(c.x - p.x, c.z - p.z) <= radius) out.push(id);
		}
		return out.sort((a, b) => a - b);
	}
}
