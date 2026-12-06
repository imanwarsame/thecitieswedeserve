import * as THREE from 'three';
import { Renderer } from './Renderer';
import { Loop } from './Loop';
import { Time } from './Time';
import { Input } from './Input';
import { Events, events } from './Events';
import { SceneManager } from './SceneManager';
import { GameScene } from '../scene/GameScene';
import { IsometricCamera } from '../camera/IsometricCamera';
import { CameraController } from '../camera/CameraController';
import { WorldClock } from '../gameplay/WorldClock';
import { AssetManager } from '../assets/AssetManager';
import { MaterialRegistry } from '../rendering/MaterialRegistry';
import { RenderPipeline } from '../rendering/RenderPipeline';
import { SelectionManager } from '../rendering/SelectionManager';
import { installRadialFog } from '../rendering/RadialFog';
import { ModelFactory } from '../assets/ModelFactory';
import { AssetCatalog, DefaultMaterialPresets } from '../assets/AssetCatalog';
import { GeometryFactory } from '../geometry/GeometryFactory';
import { EngineConfig } from '../app/config';
import { buildGrid, type BuiltGrid } from '../grid/GridBuilder';
import { updateBuildingLights } from '../rendering/BuildingModels';
import { CityView } from '../city/CityView';
import type { SimClient } from '../sim/worker/SimClient';
import type { UpdateCallback } from './Loop';

/**
 * Owns the renderer, scene, camera and frame loop. The city simulation lives
 * in a worker behind a SimClient; when a city is open, a CityView draws it
 * and turns pointer input into simulation commands.
 */
export class Engine {
	private renderer: Renderer;
	private renderPipeline!: RenderPipeline;
	private loop!: Loop;
	private time: Time;
	private input: Input;
	private worldClock: WorldClock;
	private isoCamera!: IsometricCamera;
	private cameraController!: CameraController;
	private selectionManager!: SelectionManager;
	private resizeObserver!: ResizeObserver;
	private sceneManager: SceneManager;
	private assetManager: AssetManager;
	private materialRegistry!: MaterialRegistry;
	private modelFactory!: ModelFactory;
	private geometryFactory!: GeometryFactory;
	private grid!: BuiltGrid;
	private city: CityView | null = null;

	constructor() {
		this.renderer = new Renderer();
		this.sceneManager = new SceneManager();
		this.time = new Time();
		this.input = new Input();
		this.worldClock = new WorldClock();
		this.assetManager = new AssetManager();
	}

	async init(canvas: HTMLCanvasElement): Promise<void> {
		// Install radial fog shader patches BEFORE any materials are created
		installRadialFog();

		await this.renderer.init(canvas);

		// Material registry & presets
		this.materialRegistry = new MaterialRegistry();
		for (const preset of DefaultMaterialPresets) {
			this.materialRegistry.definePreset(preset);
		}

		// Model factory & catalog registration
		this.modelFactory = new ModelFactory(this.assetManager, this.materialRegistry);
		this.modelFactory.registerCatalog(AssetCatalog);

		// Geometry factory
		this.geometryFactory = new GeometryFactory(this.materialRegistry);

		await this.assetManager.preload();

		// Build the organic grid
		this.grid = buildGrid();

		const gameScene = new GameScene(this.assetManager, this.grid, this.materialRegistry, this.modelFactory, this.geometryFactory);
		this.sceneManager.loadScene(gameScene);
		gameScene.setWorldClock(this.worldClock);

		// Load HDR environment if configured, otherwise use fallback
		if (EngineConfig.environment.hdrPath) {
			await gameScene.loadEnvironmentHdr(
				this.renderer.getWebGLRenderer(),
				EngineConfig.environment.hdrPath,
			);
		} else {
			gameScene.initEnvironmentMap(this.renderer.getWebGLRenderer());
		}

		this.isoCamera = new IsometricCamera(canvas.clientWidth, canvas.clientHeight);
		const camera = this.isoCamera.getCamera();

		this.cameraController = new CameraController();
		this.cameraController.init(this.isoCamera, canvas);

		this.input.init(canvas);

		this.renderPipeline = new RenderPipeline(this.renderer);
		this.renderPipeline.init(this.renderer.getWebGLRenderer(), gameScene.root, camera);

		// Set up selection manager with outline passes
		this.selectionManager = new SelectionManager();
		const pp = this.renderPipeline.getPostProcessing();
		this.selectionManager.init(
			this.input,
			camera,
			gameScene.getGroup('entity'),
			pp.getHoverOutlinePass(),
			pp.getSelectOutlinePass(),
		);

		// Enable mesh-level selection on Forma GLB models
		const formaGroup = gameScene.getFormaGroup();
		if (formaGroup) this.selectionManager.setFormaGroup(formaGroup);

		this.loop = new Loop(this.renderPipeline, gameScene.root, camera, this.time);

		this.loop.register((delta, unscaledDelta) => {
			if (this.city) this.city.update();
			else this.worldClock.update(delta);
			updateBuildingLights(this.worldClock.getHour());
			if (!this.city) this.selectionManager.updateHoverOnly();
			this.sceneManager.update(delta);
			this.cameraController.update(unscaledDelta);

			// Track fog centre and shadow frustum centre to the camera's ground target
			const env = gameScene.getEnvironment();
			const cameraTarget = this.cameraController.getTargetPosition();
			env.setFogCenter(cameraTarget);
			const lighting = gameScene.getLighting();
			lighting.setShadowCenter(cameraTarget);
			// Cover what's on screen: the ground view is stretched vertically by the camera tilt.
			const cam = this.isoCamera.getCamera();
			lighting.setShadowExtent(Math.max(cam.right, cam.top / 0.55) / cam.zoom * 1.1);

			// Adaptive grid: fade lines with zoom
			const zoom = this.isoCamera.getZoom();
			gameScene.getGridRenderer().setOpacity(THREE.MathUtils.smoothstep(zoom, 0.2, 1.0) * 0.35);

			if (!this.city && this.input.consumeDoubleClick()) {
				this.cameraController.zoomExtents(gameScene.root);
			}
			this.input.consumeClick();
		});

		this.resizeObserver = new ResizeObserver(entries => {
			for (const entry of entries) {
				const { width, height } = entry.contentRect;
				if (width === 0 || height === 0) continue;
				this.renderPipeline.resize(width, height);
				this.isoCamera.resize(width, height);
			}
		});
		this.resizeObserver.observe(canvas);

		console.log('[Engine] Initialized.');
	}

	start(): void {
		this.loop.start();
		// Start with zoom extents so the full scene is visible on page load
		this.cameraController.zoomExtents(this.sceneManager.getActiveScene().root);
		console.log('[Engine] Started.');
	}

	stop(): void {
		this.loop?.stop();
		this.detachCity();
		this.selectionManager?.dispose();
		this.input?.dispose();
		this.cameraController?.dispose();
		this.resizeObserver?.disconnect();
		this.sceneManager.dispose();
		this.materialRegistry?.dispose();
		this.assetManager.dispose();
		this.renderPipeline?.dispose();
		this.renderer.dispose();
		// NOTE: Do NOT call events.clear() here. Each component's dispose()
		// already removes its own listeners. A blanket clear() on the global
		// singleton destroys listeners belonging to a *new* Engine instance
		// when React StrictMode causes overlapping init/teardown cycles.
		console.log('[Engine] Stopped.');
	}

	/** Show a running city: renderers + tools bound to this simulation client. */
	attachCity(client: SimClient): CityView {
		this.detachCity();
		this.city = new CityView(this, client);
		return this.city;
	}

	detachCity(): void {
		this.city?.dispose();
		this.city = null;
	}

	getCity(): CityView | null {
		return this.city;
	}

	pause(): void {
		this.time.pause();
	}

	resume(): void {
		this.time.resume();
	}

	registerUpdate(callback: UpdateCallback): void {
		this.loop.register(callback);
	}

	getRenderer(): Renderer {
		return this.renderer;
	}

	getRenderPipeline(): RenderPipeline {
		return this.renderPipeline;
	}

	getTime(): Time {
		return this.time;
	}

	getInput(): Input {
		return this.input;
	}

	getEvents(): Events {
		return events;
	}

	getWorldClock(): WorldClock {
		return this.worldClock;
	}


	getAssetManager(): AssetManager {
		return this.assetManager;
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

	getScene(): GameScene {
		return this.sceneManager.getActiveScene();
	}

	getSelectionManager(): SelectionManager {
		return this.selectionManager;
	}

	getIsometricCamera(): IsometricCamera {
		return this.isoCamera;
	}

	getCameraController(): CameraController {
		return this.cameraController;
	}

	getLoop(): Loop {
		return this.loop;
	}

	getGrid(): BuiltGrid {
		return this.grid;
	}

	getSceneManager(): SceneManager {
		return this.sceneManager;
	}
}
