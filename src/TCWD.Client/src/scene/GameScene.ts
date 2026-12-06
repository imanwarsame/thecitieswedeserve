import * as THREE from 'three';
import { SceneGraph } from './SceneGraph';
import { Terrain } from './Terrain';
import { Lighting } from './Lighting';
import { Environment } from './Environment';
import { CelestialBodies } from './CelestialBodies';
import { Palette } from '../rendering/Palette';
import type { MaterialRegistry } from '../rendering/MaterialRegistry';
import { WorldClock } from '../gameplay/WorldClock';
import { AssetManager } from '../assets/AssetManager';
import type { ModelFactory } from '../assets/ModelFactory';

import type { GeometryFactory } from '../geometry/GeometryFactory';
import { EntityManager } from '../entities/EntityManager';

import { GridHighlighter } from '../grid/GridHighlighter';
import { GridPlacement } from '../grid/GridPlacement';
import type { BuiltGrid } from '../grid/GridBuilder';
import { VegetationInstancer } from './VegetationInstancer';
import type { BuildingType } from '../rendering/BuildingModels';


/** Describes a batch of Forma meshes that map to a simulation entity type. */
export interface FormaManifestEntry {
	catalogId: string;
	simulationType: BuildingType;
	meshCount: number;
	/** World-space positions of individual meshes (computed after centering transform). */
	positions: THREE.Vector3[];
	/** References to individual meshes so each can become its own entity. */
	meshes: THREE.Mesh[];
}

const GROUPS = ['environment', 'terrain', 'entity', 'effects', 'debug'] as const;

export class GameScene {
	readonly root: THREE.Scene;
	private graph: SceneGraph;
	private terrain: Terrain;
	private lighting: Lighting;
	private environment: Environment;
	private celestialBodies: CelestialBodies;
	private assetManager: AssetManager;
	private materialRegistry: MaterialRegistry;
	private modelFactory: ModelFactory;
	private geometryFactory: GeometryFactory;
	private entityManager!: EntityManager;
	private grid: BuiltGrid;
	private gridHighlighter: GridHighlighter;
	private gridPlacement: GridPlacement;
	private vegetation: VegetationInstancer;
	private formaGroup: THREE.Group | null = null;
	private formaManifest: FormaManifestEntry[] = [];
	private formaRoadPositions: THREE.Vector3[] = [];
	private formaModels = new Map<string, THREE.Object3D>();

	constructor(assetManager: AssetManager, grid: BuiltGrid, materialRegistry: MaterialRegistry, modelFactory: ModelFactory, geometryFactory: GeometryFactory) {
		this.root = new THREE.Scene();
		this.root.background = new THREE.Color(Palette.background);

		this.graph = new SceneGraph(this.root);
		this.terrain = new Terrain();
		this.lighting = new Lighting();
		this.environment = new Environment();
		this.celestialBodies = new CelestialBodies();
		this.assetManager = assetManager;
		this.materialRegistry = materialRegistry;
		this.modelFactory = modelFactory;
		this.geometryFactory = geometryFactory;
		this.grid = grid;
		this.gridHighlighter = new GridHighlighter();
		this.gridPlacement = new GridPlacement(grid);
		this.vegetation = new VegetationInstancer();
	}

	init(): void {
		for (const name of GROUPS) {
			this.graph.createGroup(name);
		}

		this.entityManager = new EntityManager(this.graph.getGroup('entity'));
		this.entityManager.setMaterialRegistry(this.materialRegistry);

		this.terrain.init(this.graph, this.grid);
		this.lighting.init(this.graph);
		this.lighting.setCelestialBodies(this.celestialBodies);
		this.environment.init(this.root);
		this.celestialBodies.init(this.graph);

		// Add cell highlighter objects to the effects group
		for (const obj of this.gridHighlighter.getObjects()) {
			this.graph.addToGroup('effects', obj);
		}

		// The old Forma city model (Nørrebro GLBs) is no longer loaded: the city is
		// founded from the real-city file (public/cities) and drawn by the city renderers.

		console.log('[GameScene] Initialized.');
	}

	setWorldClock(clock: WorldClock): void {
		this.lighting.setWorldClock(clock);
		this.environment.setWorldClock(clock);
		this.celestialBodies.setWorldClock(clock);
	}

	update(delta: number): void {
		this.entityManager.update(delta);
		this.celestialBodies.update();
		this.lighting.update(delta);
		this.environment.update(delta);
	}

	getGroup(name: string): THREE.Group {
		return this.graph.getGroup(name);
	}

	getEnvironment(): Environment {
		return this.environment;
	}

	getAssetManager(): AssetManager {
		return this.assetManager;
	}

	getEntityManager(): EntityManager {
		return this.entityManager;
	}

	getGrid(): BuiltGrid {
		return this.grid;
	}

	getGridHighlighter(): GridHighlighter {
		return this.gridHighlighter;
	}

	getMaterialRegistry(): MaterialRegistry {
		return this.materialRegistry;
	}

	getModelFactory(): ModelFactory {
		return this.modelFactory;
	}

	getGeometryFactory(): GeometryFactory {
		return this.geometryFactory;
	}

	getGridPlacement(): GridPlacement {
		return this.gridPlacement;
	}

	getCelestialBodies(): CelestialBodies {
		return this.celestialBodies;
	}

	getLighting(): Lighting {
		return this.lighting;
	}

	getFormaGroup(): THREE.Group | null {
		return this.formaGroup;
	}

	/** Remove all children from the Forma models group (imported GLBs, Copenhagen city model, vegetation). */
	clearFormaModels(): void {
		if (!this.formaGroup) return;
		// Dispose vegetation instancer first (nulls its mesh refs)
		this.vegetation.dispose();
		// Dispose geometry/materials for every descendant mesh
		this.formaGroup.traverse((obj) => {
			if (obj instanceof THREE.Mesh) {
				obj.geometry?.dispose();
				if (Array.isArray(obj.material)) {
					for (const m of obj.material) m.dispose();
				} else if (obj.material) {
					obj.material.dispose();
				}
			}
		});
		this.formaGroup.clear();
	}

	/** A loaded Forma model by catalog id ('roads', 'water', 'housing', …). */
	getFormaModel(id: string): THREE.Object3D | undefined {
		return this.formaModels.get(id);
	}

	/** Manifest of Forma GLB models that have simulation type mappings. */
	getFormaManifest(): readonly FormaManifestEntry[] {
		return this.formaManifest;
	}

	/** World-space positions of Forma road meshes (for transport network registration). */
	getFormaRoadPositions(): readonly THREE.Vector3[] {
		return this.formaRoadPositions;
	}

	initEnvironmentMap(renderer: THREE.WebGLRenderer): void {
		this.lighting.initEnvironmentMap(renderer, this.root);
	}

	async loadEnvironmentHdr(renderer: THREE.WebGLRenderer, path: string): Promise<void> {
		await this.lighting.loadEnvironmentHdr(renderer, this.root, path);
	}

	/** Raycast against Forma models; remove the hit mesh. Protects water and road meshes. */
	removeFormaMeshAt(raycaster: THREE.Raycaster): boolean {
		if (!this.formaGroup) return false;

		const hits = raycaster.intersectObject(this.formaGroup, true);
		for (const hit of hits) {
			const mesh = hit.object;
			if (!(mesh instanceof THREE.Mesh)) continue;

			// Walk up to check if this mesh belongs to a protected model
			let node: THREE.Object3D | null = mesh;
			let isProtected = false;
			while (node && node !== this.formaGroup) {
				if (node.name === 'model_water' || node.name === 'model_roads') {
					isProtected = true;
					break;
				}
				node = node.parent;
			}
			if (isProtected) continue;

			mesh.geometry.dispose();
			if (mesh.parent) mesh.parent.remove(mesh);
			console.log(`[GameScene] Removed Forma mesh: ${mesh.name || '(unnamed)'}`);
			return true;
		}
		return false;
	}

	/** Get the terrain grid renderer to control line opacity. */
	getGridRenderer() {
		return this.terrain.getGridRenderer();
	}

	dispose(): void {
		this.vegetation.dispose();
		this.lighting.dispose();
		this.celestialBodies.dispose();
		this.terrain.dispose();
		this.gridHighlighter.dispose();
		this.entityManager.clear();
		this.graph.dispose();
		console.log('[GameScene] Disposed.');
	}
}
