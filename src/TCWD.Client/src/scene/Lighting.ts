import * as THREE from 'three';
import { SceneGraph } from './SceneGraph';
import { Palette } from '../rendering/Palette';
import { WorldClock } from '../gameplay/WorldClock';
import type { CelestialBodies } from './CelestialBodies';
import { loadHdr } from '../assets/loaders/HdrLoader';

const LIGHTING_KEYS: {
	hour: number;
	sun: number;
	sunIntensity: number;
	skyColor: number;
	groundColor: number;
	hemiIntensity: number;
}[] = [
	//                                                    sky (hemisphere top)    ground (hemisphere bottom)
	{ hour: 0,  sun: 0xb0b0cc, sunIntensity: 0.6,  skyColor: 0x9898b0, groundColor: 0x707088, hemiIntensity: 0.45 },  // midnight — soft twilight
	{ hour: 5,  sun: 0xb0b0cc, sunIntensity: 0.6,  skyColor: 0x9898b0, groundColor: 0x707088, hemiIntensity: 0.45 },
	{ hour: 6,  sun: 0xe0e0e0, sunIntensity: 1.0,  skyColor: 0xd8d8d8, groundColor: 0xa0a0a0, hemiIntensity: 0.55 },  // dawn
	{ hour: 7,  sun: 0xf0f0f0, sunIntensity: 1.6,  skyColor: 0xeaeaea, groundColor: 0xc0c0c0, hemiIntensity: 0.70 },  // morning
	{ hour: 10, sun: Palette.sun, sunIntensity: 2.0, skyColor: Palette.ambient, groundColor: 0xd0d0d0, hemiIntensity: 0.90 },
	{ hour: 14, sun: Palette.sun, sunIntensity: 2.0, skyColor: Palette.ambient, groundColor: 0xd0d0d0, hemiIntensity: 0.90 },
	{ hour: 17, sun: 0xf0f0f0, sunIntensity: 1.7,  skyColor: 0xeaeaea, groundColor: 0xc0c0c0, hemiIntensity: 0.75 },  // afternoon
	{ hour: 18, sun: 0xd8d8d8, sunIntensity: 1.1,  skyColor: 0xc8c8c8, groundColor: 0x909090, hemiIntensity: 0.55 },  // evening
	{ hour: 19, sun: 0xc0c0d0, sunIntensity: 0.8,  skyColor: 0xb0b0b8, groundColor: 0x808090, hemiIntensity: 0.50 },  // dusk — twilight
	{ hour: 21, sun: 0xb0b0cc, sunIntensity: 0.6,  skyColor: 0x9898b0, groundColor: 0x707088, hemiIntensity: 0.45 },  // night — soft twilight
	{ hour: 24, sun: 0xb0b0cc, sunIntensity: 0.6,  skyColor: 0x9898b0, groundColor: 0x707088, hemiIntensity: 0.45 },
];

const SUN_ORBIT_RADIUS = 2000;
const SUN_HEIGHT = 1500;
const MOON_ORBIT_RADIUS = 1800;
const MOON_HEIGHT = 1200;

const _colorA = new THREE.Color();
const _colorB = new THREE.Color();
const _colorResult = new THREE.Color();

export class Lighting {
	private directional!: THREE.DirectionalLight;
	private fill!: THREE.DirectionalLight;
	private hemisphere!: THREE.HemisphereLight;
	private envMap: THREE.Texture | null = null;
	private worldClock: WorldClock | null = null;
	private readonly shadowCenter = new THREE.Vector3();
	/** Sun/moon direction as an offset from the shadow centre (keeps light direction fixed while panning). */
	private readonly lightOffset = new THREE.Vector3(1, 1, 0.3);
	private shadowExtent = 400;
	private readonly _snap = { right: new THREE.Vector3(), up: new THREE.Vector3(), dir: new THREE.Vector3() };
	private lastHour = -1;

	init(graph: SceneGraph): void {
		// Main directional (sun)
		this.directional = new THREE.DirectionalLight(Palette.sun, 2.0);
		this.directional.position.set(15, 25, 15);
		this.directional.castShadow = true;

		const shadow = this.directional.shadow;
		shadow.mapSize.width = 4096;
		shadow.mapSize.height = 4096;
		shadow.camera.near = 1;
		shadow.camera.far = 5000;
		shadow.camera.left = -400;
		shadow.camera.right = 400;
		shadow.camera.top = 400;
		shadow.camera.bottom = -400;
		shadow.bias = -0.0003;
		shadow.normalBias = 0.2;
		shadow.radius = 1;

		graph.addToGroup('environment', this.directional);

		// Fill light — opposite side, no shadows
		this.fill = new THREE.DirectionalLight(Palette.ambient, 0.5);
		this.fill.position.set(-10, 15, -10);
		this.fill.castShadow = false;
		graph.addToGroup('environment', this.fill);

		// Hemisphere light — sky/ground gradient replaces flat ambient
		this.hemisphere = new THREE.HemisphereLight(Palette.sun, Palette.shadow, 0.9);
		graph.addToGroup('environment', this.hemisphere);

		console.log('[Lighting] Initialized.');
	}

	/** Generate a fallback IBL environment map from a simple hemisphere scene. */
	initEnvironmentMap(renderer: THREE.WebGLRenderer, scene: THREE.Scene): void {
		const pmrem = new THREE.PMREMGenerator(renderer);

		const envScene = new THREE.Scene();
		envScene.add(new THREE.HemisphereLight(0xffffff, 0xe0e0e0, 1.5));

		this.envMap = pmrem.fromScene(envScene, 0, 0.1, 100).texture;
		scene.environment = this.envMap;

		pmrem.dispose();
		console.log('[Lighting] Fallback environment map generated.');
	}

	/**
	 * Load an HDR equirectangular texture for IBL.
	 * Supports .hdr (RGBE) and .hdr.jpg (UltraHDR).
	 * Sets scene.environment only (not background — background stays palette-controlled).
	 */
	async loadEnvironmentHdr(
		renderer: THREE.WebGLRenderer,
		scene: THREE.Scene,
		path: string,
	): Promise<void> {
		try {
			const texture = await loadHdr(path);
			const pmrem = new THREE.PMREMGenerator(renderer);
			const envMap = pmrem.fromEquirectangular(texture).texture;

			if (this.envMap) this.envMap.dispose();
			this.envMap = envMap;
			scene.environment = envMap;

			texture.dispose();
			pmrem.dispose();
			console.log(`[Lighting] HDR environment loaded from "${path}".`);
		} catch {
			console.warn('[Lighting] HDR load failed, using fallback environment map.');
			this.initEnvironmentMap(renderer, scene);
		}
	}

	setWorldClock(clock: WorldClock): void {
		this.worldClock = clock;
	}

	setCelestialBodies(_cb: CelestialBodies): void {
	}

	setShadowCenter(pos: THREE.Vector3): void {
		this.shadowCenter.copy(pos);
		this.placeLight();
	}

	/** Half-size of the shadow map's coverage in metres; follow the visible area so its edge never shows. */
	setShadowExtent(halfSize: number): void {
		const h = THREE.MathUtils.clamp(halfSize, 150, 1500);
		if (Math.abs(h - this.shadowExtent) / this.shadowExtent < 0.08) return;
		this.shadowExtent = h;
		const cam = this.directional.shadow.camera;
		cam.left = -h; cam.right = h; cam.top = h; cam.bottom = -h;
		cam.updateProjectionMatrix();
		// Bias scales with texel size so acne/peter-panning stay balanced at any extent.
		this.directional.shadow.normalBias = 0.2 * (h / 400);
		this.placeLight();
	}

	/**
	 * Put the light at centre + offset so its direction depends only on the time of
	 * day, and snap the centre to whole shadow-map texels in light space so shadows
	 * don't crawl while the camera pans.
	 */
	private placeLight(): void {
		const { right, up, dir } = this._snap;
		dir.copy(this.lightOffset).normalize().negate();
		right.crossVectors(dir, Math.abs(dir.y) > 0.99 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize();
		up.crossVectors(right, dir).normalize();
		const texel = (this.shadowExtent * 2) / this.directional.shadow.mapSize.width;
		const c = this.shadowCenter;
		const r = Math.round(c.dot(right) / texel) * texel;
		const u = Math.round(c.dot(up) / texel) * texel;
		const d = c.dot(dir);
		const snapped = new THREE.Vector3().addScaledVector(right, r).addScaledVector(up, u).addScaledVector(dir, d);
		this.directional.target.position.copy(snapped);
		this.directional.target.updateMatrixWorld();
		this.directional.position.copy(snapped).add(this.lightOffset);
	}

	setDirectionalPosition(x: number, y: number, z: number): void {
		this.lightOffset.set(x, y, z);
		this.placeLight();
	}

	update(_delta: number): void {
		if (!this.worldClock) return;

		const hour = this.worldClock.getHour();
		if (Math.abs(hour - this.lastHour) < 0.0005) return; // ~2 s game time: smooth at every speed
		this.lastHour = hour;

		this.updateSunPosition(hour);
		this.updateColors(hour);
	}

	dispose(): void {
		if (this.envMap) {
			this.envMap.dispose();
			this.envMap = null;
		}
	}

	private updateSunPosition(hour: number): void {
		const isDay = hour >= 5.5 && hour <= 18.5;

		if (isDay) {
			// Sun arc: rises at 6, sets at 18
			const sunProgress = THREE.MathUtils.clamp((hour - 6) / 12, 0, 1);
			const angle = sunProgress * Math.PI;
			const x = Math.cos(angle) * SUN_ORBIT_RADIUS;
			const y = Math.sin(angle) * SUN_HEIGHT;
			const z = SUN_ORBIT_RADIUS * 0.3;
			this.lightOffset.set(x, Math.max(y, 1), z);
			this.placeLight();
			this.directional.castShadow = true;
		} else {
			// Moon arc: rises at 19, peaks at midnight, sets at 5
			// Map night hours (19→5) to 0→1, wrapping across midnight
			const nightStart = 19;
			const nightDuration = 10; // 19 → 5 = 10 hours
			const nightHour = hour >= nightStart ? hour - nightStart : hour + (24 - nightStart);
			const moonProgress = THREE.MathUtils.clamp(nightHour / nightDuration, 0, 1);
			const angle = moonProgress * Math.PI;
			// Moon orbits from the opposite side (negative x)
			const x = -Math.cos(angle) * MOON_ORBIT_RADIUS;
			const y = Math.sin(angle) * MOON_HEIGHT;
			const z = -MOON_ORBIT_RADIUS * 0.3;
			this.lightOffset.set(x, Math.max(y, 1), z);
			this.placeLight();
			this.directional.castShadow = true;
		}
	}

	private updateColors(hour: number): void {
		let lower = LIGHTING_KEYS[0];
		let upper = LIGHTING_KEYS[1];

		for (let i = 0; i < LIGHTING_KEYS.length - 1; i++) {
			if (hour >= LIGHTING_KEYS[i].hour && hour < LIGHTING_KEYS[i + 1].hour) {
				lower = LIGHTING_KEYS[i];
				upper = LIGHTING_KEYS[i + 1];
				break;
			}
		}

		const t = (hour - lower.hour) / (upper.hour - lower.hour || 1);

		// Sun color + intensity
		_colorA.set(lower.sun);
		_colorB.set(upper.sun);
		_colorResult.copy(_colorA).lerp(_colorB, t);
		this.directional.color.copy(_colorResult);
		this.directional.intensity = THREE.MathUtils.lerp(lower.sunIntensity, upper.sunIntensity, t);

		// Hemisphere sky color
		_colorA.set(lower.skyColor);
		_colorB.set(upper.skyColor);
		_colorResult.copy(_colorA).lerp(_colorB, t);
		this.hemisphere.color.copy(_colorResult);

		// Hemisphere ground color
		_colorA.set(lower.groundColor);
		_colorB.set(upper.groundColor);
		_colorResult.copy(_colorA).lerp(_colorB, t);
		this.hemisphere.groundColor.copy(_colorResult);

		this.hemisphere.intensity = THREE.MathUtils.lerp(lower.hemiIntensity, upper.hemiIntensity, t);

		// Fill light tracks hemisphere sky at lower intensity
		this.fill.color.copy(this.hemisphere.color);
		this.fill.intensity = this.hemisphere.intensity * 0.5;
	}
}
