import * as THREE from 'three';

interface Saved {
	transparent: boolean;
	opacity: number;
	depthWrite: boolean;
	/** Custom shaders carry their own opacity uniform. */
	uniform?: { name: string; value: number };
}

const OPACITY_UNIFORMS = ['uOpacity', 'opacity', 'uAlpha'];

/**
 * Underground view: makes everything at or above ground (terrain, water,
 * buildings, roads, traffic) see-through, so tunnels and stations drawn at
 * their real depth show through. Original material settings are remembered
 * and restored exactly when the view is turned off.
 *
 * Renderers rebuild geometry and swap materials over time, so `apply()` is
 * cheap to call again: it only touches materials it has not faded yet.
 */
export class SurfaceFader {
	private savedMats = new Map<THREE.Material, Saved>();
	private savedShadow = new Map<THREE.Object3D, boolean>();
	/** Custom-shader objects with no opacity control are hidden instead. */
	private hidden = new Set<THREE.Object3D>();
	private active = false;

	private readonly root: THREE.Object3D;
	/** Objects (and their children) that stay solid: the underground layer. */
	private readonly keep: () => readonly THREE.Object3D[];
	private readonly opacity: number;

	constructor(root: THREE.Object3D, keep: () => readonly THREE.Object3D[], opacity = 0.12) {
		this.root = root;
		this.keep = keep;
		this.opacity = opacity;
	}

	get on(): boolean {
		return this.active;
	}

	set(on: boolean): void {
		if (on === this.active) return;
		this.active = on;
		if (on) this.apply();
		else this.restore();
	}

	apply(): void {
		if (!this.active) return;
		const keep = new Set(this.keep());
		const visit = (o: THREE.Object3D): void => {
			if (keep.has(o)) return;
			const mesh = o as THREE.Mesh;
			if (mesh.isMesh || (o as THREE.Points).isPoints || (o as THREE.Line).isLine) {
				if (!this.savedShadow.has(o)) {
					this.savedShadow.set(o, o.castShadow);
					o.castShadow = false; // a ghosted surface must not shade the tunnels below
				}
				const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
				for (const m of mats) {
					if (!m || this.savedMats.has(m)) continue;
					const saved: Saved = { transparent: m.transparent, opacity: m.opacity, depthWrite: m.depthWrite };
					const shader = m as THREE.ShaderMaterial;
					if (shader.isShaderMaterial) {
						const name = OPACITY_UNIFORMS.find(n => typeof shader.uniforms[n]?.value === 'number');
						if (!name) {
							if (o.visible && !this.hidden.has(o)) { this.hidden.add(o); o.visible = false; }
							continue;
						}
						saved.uniform = { name, value: shader.uniforms[name].value as number };
						shader.uniforms[name].value = saved.uniform.value * this.opacity;
					}
					this.savedMats.set(m, saved);
					m.transparent = true;
					m.opacity = m.opacity * this.opacity;
					m.depthWrite = false;
					m.needsUpdate = true;
				}
			}
			for (const c of o.children) visit(c);
		};
		visit(this.root);
	}

	private restore(): void {
		for (const [m, s] of this.savedMats) {
			m.transparent = s.transparent;
			m.opacity = s.opacity;
			m.depthWrite = s.depthWrite;
			if (s.uniform) (m as THREE.ShaderMaterial).uniforms[s.uniform.name].value = s.uniform.value;
			m.needsUpdate = true;
		}
		for (const o of this.hidden) o.visible = true;
		this.hidden.clear();
		for (const [o, cast] of this.savedShadow) o.castShadow = cast;
		this.savedMats.clear();
		this.savedShadow.clear();
	}
}
