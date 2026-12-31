import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { NetNode, Trip, TransitLine } from '../../sim/state';
import type { LinePattern } from '../../sim/transit/lines';
import { tripPosition } from '../../sim/agents/position';
import { vehiclePositions, type VehiclePos } from '../../sim/transit/vehicles';
import { C3 } from './palette3d';

/**
 * Instanced moving agents. Positions are recomputed every frame from trip
 * legs and line patterns at the extrapolated simulation time, so there is no
 * per-agent state on the main thread and motion stays smooth at any speed.
 */
const MAX_CARS = 6000;
const MAX_PEDS = 6000;
const MAX_TRUCKS = 800;
const MAX_TRANSIT = 600;

interface Pool {
	mesh: THREE.InstancedMesh;
	n: number;
	max: number;
}

function pool(geo: THREE.BufferGeometry, color: THREE.Color, max: number, parent: THREE.Object3D, perInstanceColor = false): Pool {
	const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.7, metalness: 0.1, fog: false });
	const mesh = new THREE.InstancedMesh(geo, mat, max);
	mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
	if (perInstanceColor) mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
	mesh.count = 0;
	mesh.frustumCulled = false;
	mesh.castShadow = false;
	parent.add(mesh);
	return { mesh, n: 0, max };
}

const CAR_PAINT = ['#d8d8d6', '#23262b', '#8b9095', '#3c4a5e', '#b9bcbd', '#7a2f2b', '#4c5054', '#e6e4de', '#5d7488'].map(c => new THREE.Color(c));

/** Body and a darker glasshouse, tinted per car. */
function carGeometry(): THREE.BufferGeometry {
	const part = (g: THREE.BufferGeometry, k: number) => {
		g.setAttribute('color', new THREE.Float32BufferAttribute(new Array(g.getAttribute('position').count * 3).fill(k), 3));
		return g;
	};
	return mergeGeometries([
		part(new THREE.BoxGeometry(1.85, 0.75, 4.3).translate(0, 0.6, 0), 1),
		part(new THREE.BoxGeometry(1.6, 0.55, 2.2).translate(0, 1.22, -0.15), 0.18),
	])!;
}

export class AgentRenderer {
	readonly group = new THREE.Group();
	private cars: Pool;
	private peds: Pool;
	private trucks: Pool;
	private buses: Pool;
	private trains: Pool;
	private m = new THREE.Matrix4();
	private q = new THREE.Quaternion();
	private v = new THREE.Vector3();
	private s = new THREE.Vector3(1, 1, 1);
	private up = new THREE.Vector3(0, 1, 0);
	private vbuf: VehiclePos[] = [];
	private color = new THREE.Color();
	/** Scales pedestrians/cars with zoom so they stay legible when zoomed out. */
	sizeBoost = 1;
	selectedTrip = -1;
	private undergroundOn = false;

	/** Underground view: draw metro trains in their tunnels at true depth, solid over the ghosted surface. */
	get underground(): boolean {
		return this.undergroundOn;
	}

	set underground(on: boolean) {
		this.undergroundOn = on;
		const mat = this.trains.mesh.material as THREE.Material;
		mat.transparent = on;
		mat.needsUpdate = true;
		this.trains.mesh.renderOrder = on ? 102 : 0;
	}
	private marker: THREE.Mesh;

	constructor(parent: THREE.Object3D) {
		this.group.name = 'agents';
		parent.add(this.group);
		this.cars = pool(carGeometry(), new THREE.Color('#ffffff'), MAX_CARS, this.group, true);
		(this.cars.mesh.material as THREE.MeshStandardMaterial).vertexColors = true;
		this.trucks = pool(new THREE.BoxGeometry(2.4, 3, 8).translate(0, 1.5, 0), C3.truck, MAX_TRUCKS, this.group, true);
		this.peds = pool(new THREE.CylinderGeometry(0.45, 0.45, 1.8, 6).translate(0, 0.9, 0), C3.walker, MAX_PEDS, this.group);
		this.buses = pool(new THREE.BoxGeometry(2.6, 3.1, 12).translate(0, 1.55, 0), new THREE.Color('#ffffff'), MAX_TRANSIT, this.group, true);
		this.trains = pool(new THREE.BoxGeometry(3, 3.6, 60).translate(0, 1.8, 0), new THREE.Color('#ffffff'), MAX_TRANSIT, this.group, true);
		this.marker = new THREE.Mesh(new THREE.RingGeometry(4, 5.5, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: C3.redline, depthTest: false, transparent: true, fog: false }));
		this.marker.renderOrder = 30;
		this.marker.visible = false;
		this.group.add(this.marker);
	}

	private put(p: Pool, x: number, y: number, z: number, heading: number, scale = 1, color?: THREE.Color): void {
		if (p.n >= p.max) return;
		this.q.setFromAxisAngle(this.up, heading);
		this.v.set(x, y, z);
		this.s.setScalar(scale);
		this.m.compose(this.v, this.q, this.s);
		p.mesh.setMatrixAt(p.n, this.m);
		if (color && p.mesh.instanceColor) p.mesh.setColorAt(p.n, color);
		p.n++;
	}

	update(trips: Iterable<Trip>, nodes: readonly (NetNode | null)[], patterns: ReadonlyMap<number, LinePattern>, lines: readonly (TransitLine | null)[], time: number): void {
		for (const p of [this.cars, this.peds, this.trucks, this.buses, this.trains]) p.n = 0;
		const boost = this.sizeBoost;
		this.marker.visible = false;
		for (const t of trips) {
			if (time < t.depart || time >= t.arrive) continue;
			const pos = tripPosition(t, nodes, patterns, time);
			if (!pos) continue;
			const mode = pos.leg.mode;
			if (mode === 'bus' || mode === 'metro') continue; // riders are inside the vehicles
			const y = pos.y < -0.5 ? -100 : Math.max(0, pos.y) + 0.15; // hide underground
			if (y < -50) continue;
			// keep right: offset by lane
			const off = mode === 'walk' ? 4.5 : 1.8;
			const ox = Math.cos(pos.heading) * off, oz = -Math.sin(pos.heading) * off;
			const x = pos.x - ox, z = pos.z - oz;
			if (mode === 'walk') this.put(this.peds, x, y, z, pos.heading, boost);
			else if (t.person < 0) {
				this.color.copy(t.purpose === 'service' ? C3.service : C3.truck);
				this.put(this.trucks, x, y, z, pos.heading, Math.min(boost, 2), this.color);
			} else this.put(this.cars, x, y, z, pos.heading, Math.min(boost, 2.2), CAR_PAINT[t.id % CAR_PAINT.length]);
			if (t.id === this.selectedTrip) {
				this.marker.position.set(x, y + 0.5, z);
				this.marker.scale.setScalar(boost);
				this.marker.visible = true;
			}
		}
		for (const p of patterns.values()) {
			const line = lines[p.lineId];
			if (!line) continue;
			this.color.set(line.color);
			this.vbuf.length = 0;
			for (const v of vehiclePositions(p, nodes, time, this.vbuf)) {
				if (p.mode === 'metro') {
					if (v.y < -0.5 && !this.underground) continue; // underground: only in the underground view
					this.put(this.trains, v.x, (v.y < -0.5 ? v.y : Math.max(0, v.y)) + 0.2, v.z, v.heading, 1, this.color);
				} else {
					const ox = Math.cos(v.heading) * 1.8, oz = -Math.sin(v.heading) * 1.8;
					this.put(this.buses, v.x - ox, Math.max(0, v.y) + 0.15, v.z - oz, v.heading, Math.min(boost, 1.8), this.color);
				}
			}
		}
		for (const p of [this.cars, this.peds, this.trucks, this.buses, this.trains]) {
			p.mesh.count = p.n;
			p.mesh.instanceMatrix.needsUpdate = true;
			if (p.mesh.instanceColor) p.mesh.instanceColor.needsUpdate = true;
		}
	}

	counts(): { cars: number; peds: number; trucks: number; transit: number } {
		return { cars: this.cars.n, peds: this.peds.n, trucks: this.trucks.n, transit: this.buses.n + this.trains.n };
	}

	/** Meshes that belong to the underground layer (kept solid in the underground view). */
	undergroundObjects(): THREE.Object3D[] {
		return [this.trains.mesh];
	}

	setVisible(v: boolean): void {
		this.group.visible = v;
	}

	dispose(): void {
		for (const p of [this.cars, this.peds, this.trucks, this.buses, this.trains]) {
			p.mesh.geometry.dispose();
			(p.mesh.material as THREE.Material).dispose();
			p.mesh.dispose();
		}
		this.marker.geometry.dispose();
		(this.marker.material as THREE.Material).dispose();
		this.group.removeFromParent();
	}
}
