import * as THREE from 'three';
import { SceneGraph } from './SceneGraph';
import type { WorldClock } from '../gameplay/WorldClock';

/** Latitude in degrees — affects sun arc height and seasonal variation. */
const LATITUDE = 55.68; // Copenhagen

/**
 * Radius of the sky dome around the map centre (metres): beyond the map's edge, so the
 * bodies sit behind the city like a horizon. They are fixed in the world, so they pan
 * with the map like everything else. Only bodies in the half of the sky the camera
 * faces are drawn, which keeps them in front of the camera.
 */
const ORBIT_RADIUS = 4200;

/** Minimum height (below this the body is "below horizon"). */
const HORIZON_Y = -25;

/** Extra rotation of the sky. Zero: the map is real, so the sun keeps its true bearing. */
const AZIMUTH_OFFSET = 0; // the map is real: north is -z, east is +x

const DEG2RAD = Math.PI / 180;

// ── Helpers ──────────────────────────────────────────────────

/** Solar declination for a given day of year (0-365). */
function solarDeclination(dayOfYear: number): number {
	return 23.45 * Math.sin(DEG2RAD * (360 / 365) * (dayOfYear + 284));
}

/**
 * Compute altitude & azimuth of the sun.
 * Returns { altitude, azimuth } in radians.
 */
function sunPosition(hour: number, dayOfYear: number): { altitude: number; azimuth: number } {
	const decl = solarDeclination(dayOfYear) * DEG2RAD;
	const lat = LATITUDE * DEG2RAD;
	const hourAngle = (hour - 12) * 15 * DEG2RAD;

	const sinAlt = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(hourAngle);
	const altitude = Math.asin(THREE.MathUtils.clamp(sinAlt, -1, 1));

	const cosAz = (Math.sin(decl) - Math.sin(lat) * sinAlt) / (Math.cos(lat) * Math.cos(altitude) + 1e-10);
	let azimuth = Math.acos(THREE.MathUtils.clamp(cosAz, -1, 1));
	if (hourAngle > 0) azimuth = Math.PI * 2 - azimuth;

	// Rotate so the path is diagonal in the isometric view
	azimuth += AZIMUTH_OFFSET;

	return { altitude, azimuth };
}

/** Convert altitude + azimuth to a world-space Vector3 on a sphere of given radius. */
function celestialToWorld(altitude: number, azimuth: number, radius: number, out: THREE.Vector3): void {
	const y = Math.sin(altitude) * radius;
	const proj = Math.cos(altitude) * radius;
	const x = proj * Math.sin(azimuth); // azimuth clockwise from north; east = +x
	const z = -proj * Math.cos(azimuth);
	out.set(x, y, z);
}

// ── Sun / Moon mesh builders ─────────────────────────────────

function createSunMesh(): THREE.Group {
	const group = new THREE.Group();
	group.name = 'celestial-sun';

	const core = new THREE.Mesh(
		new THREE.SphereGeometry(30, 24, 24),
		new THREE.MeshBasicMaterial({ color: 0xf0f0f0, fog: false }),
	);
	group.add(core);

	const glow = new THREE.Mesh(
		new THREE.SphereGeometry(60, 24, 24),
		new THREE.MeshBasicMaterial({
			color: 0xe0e0e0,
			transparent: true,
			opacity: 0.25,
			depthWrite: false,
			fog: false,
		}),
	);
	group.add(glow);

	const halo = new THREE.Mesh(
		new THREE.SphereGeometry(110, 24, 24),
		new THREE.MeshBasicMaterial({
			color: 0xeaeaea,
			transparent: true,
			opacity: 0.08,
			depthWrite: false,
			fog: false,
		}),
	);
	group.add(halo);

	return group;
}

function createMoonMesh(): THREE.Group {
	const group = new THREE.Group();
	group.name = 'celestial-moon';

	const core = new THREE.Mesh(
		new THREE.SphereGeometry(20, 20, 20),
		new THREE.MeshBasicMaterial({ color: 0x9aa4bf, fog: false }),
	);
	group.add(core);

	const glow = new THREE.Mesh(
		new THREE.SphereGeometry(36, 20, 20),
		new THREE.MeshBasicMaterial({
			color: 0x7080a0,
			transparent: true,
			opacity: 0.08,
			depthWrite: false,
			fog: false,
		}),
	);
	group.add(glow);

	return group;
}

// ── Main class ───────────────────────────────────────────────

export class CelestialBodies {
	private sun: THREE.Group;
	private moon: THREE.Group;
	private worldClock: WorldClock | null = null;
	private readonly sunPos = new THREE.Vector3();
	private readonly moonPos = new THREE.Vector3();
	private readonly forward = new THREE.Vector3(-1, -1, -1).normalize();

	constructor() {
		this.sun = createSunMesh();
		this.moon = createMoonMesh();
	}

	init(graph: SceneGraph): void {
		graph.addToGroup('environment', this.sun);
		graph.addToGroup('environment', this.moon);
		console.log('[CelestialBodies] Initialized.');
	}

	setWorldClock(clock: WorldClock): void {
		this.worldClock = clock;
	}

	/**
	 * Follow the camera's facing. A body in the half of the sky behind the viewer is
	 * hidden: drawn there it would hang in front of the city (the camera is
	 * orthographic), where a real sun could never be seen.
	 */
	setView(camera: THREE.Camera): void {
		camera.getWorldDirection(this.forward);
		this.place();
	}

	private place(): void {
		this.sun.position.copy(this.sunPos);
		this.moon.position.copy(this.moonPos);
		this.sun.visible = this.sunPos.y > HORIZON_Y && this.sunPos.dot(this.forward) > 0;
		this.moon.visible = this.moonPos.y > HORIZON_Y && this.moonPos.dot(this.forward) > 0;
	}

	/** Returns the current sun world-space position (for directional light alignment). */
	getSunPosition(): THREE.Vector3 {
		return this.sunPos;
	}

	update(): void {
		if (!this.worldClock) return;

		const hour = this.worldClock.getHour();
		const dayOfYear = this.worldClock.getDayOfYear();

		// ── Sun ──
		const { altitude: sunAlt, azimuth: sunAz } = sunPosition(hour, dayOfYear);
		celestialToWorld(sunAlt, sunAz, ORBIT_RADIUS, this.sunPos);

		// ── Moon ── offset by ~12 hours + opposite seasonal declination
		const moonHour = (hour + 12) % 24;
		const moonDayOffset = (dayOfYear + 182) % 365;
		const { altitude: moonAlt, azimuth: moonAz } = sunPosition(moonHour, moonDayOffset);
		celestialToWorld(moonAlt, moonAz, ORBIT_RADIUS, this.moonPos);
		this.place();
	}

	dispose(): void {
		this.sun.traverse(child => {
			if (child instanceof THREE.Mesh) {
				child.geometry.dispose();
				(child.material as THREE.Material).dispose();
			}
		});
		this.moon.traverse(child => {
			if (child instanceof THREE.Mesh) {
				child.geometry.dispose();
				(child.material as THREE.Material).dispose();
			}
		});
	}
}
