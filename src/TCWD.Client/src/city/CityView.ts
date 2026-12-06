import * as THREE from 'three';
import type { Engine } from '../core/Engine';
import type { SimClient } from '../sim/worker/SimClient';
import type { Vec2 } from '../sim/core/types';
import type { PathPlan, PathRequest } from '../sim/network/planner';
import type { Command, CommandResult } from '../sim/commands';
import { planPath } from '../sim/network/planner';
import { NetworkRenderer } from '../rendering/city/NetworkRenderer';
import { AgentRenderer } from '../rendering/city/AgentRenderer';
import { BuildingRenderer } from '../rendering/city/BuildingRenderer';
import { ParcelOverlay } from '../rendering/city/ParcelOverlay';
import { GroundRenderer } from '../rendering/city/GroundRenderer';
import { loadCityFile } from './cityFile';
import { cityUi, summarisePlan } from './store';
import { C3 } from '../rendering/city/palette3d';
import { SurfaceFader } from '../rendering/city/SurfaceFader';

/**
 * Glue between the simulation client, the city renderers and the player's
 * tools. Runs once per frame from the Engine loop. All edits go out as
 * commands through the SimClient (which logs them to IndexedDB first).
 */
const LINE_COLORS = ['#c8102e', '#1f5e9e', '#2f8f4e', '#d38b1a', '#7a3fa0', '#0f8a8a', '#a8503a', '#4b5058'];

export class CityView {
	readonly client: SimClient;
	private engine: Engine;
	private network: NetworkRenderer;
	private agents: AgentRenderer;
	private buildings: BuildingRenderer;
	private parcels: ParcelOverlay;
	private overlayScene = new THREE.Scene();
	private raycaster = new THREE.Raycaster();
	private ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
	private hit = new THREE.Vector3();
	private groundLayer: GroundRenderer | null = null;
	private disposed = false;
	private pathPoints: Vec2[] = [];
	private lastPreviewKey = '';
	private lastHover: Vec2 | null = null;
	private painting = false;
	private paintCells = new Set<number>();
	private lastDay = -1;
	private unsub: (() => void)[] = [];
	private keyHandler: (e: KeyboardEvent) => void;
	private busy = false;
	private fader: SurfaceFader;
	private overlayFader: SurfaceFader;
	private fadeTick = 0;

	constructor(engine: Engine, client: SimClient) {
		this.engine = engine;
		this.client = client;
		const scene = engine.getScene();
		const root = scene.root;
		this.network = new NetworkRenderer(root, this.overlayScene);
		this.agents = new AgentRenderer(root);
		this.buildings = new BuildingRenderer(root, engine.getGrid(), engine.getModelFactory());
		this.parcels = new ParcelOverlay(this.overlayScene, engine.getGrid());
		engine.getRenderPipeline().setOverlayScene(this.overlayScene);
		this.fader = new SurfaceFader(root, () => [this.network.underLayer, ...this.agents.undergroundObjects()]);
		// Parcel grid and map layers live in the overlay scene; fade them too, but keep the drawing preview.
		this.overlayFader = new SurfaceFader(this.overlayScene, () => [this.network.previewObject()], 0.25);

		// The real city: water, parks and building footprints come from the city file.
		loadCityFile().then(file => {
			if (this.disposed) return;
			this.groundLayer = new GroundRenderer(root, file);
			this.buildings.setCityFile(file);
		}).catch(e => console.error('[CityView] City map failed to load:', e));

		const on = (ch: Parameters<SimClient['on']>[0], fn: () => void) => {
			client.on(ch, fn);
			this.unsub.push(() => client.off(ch, fn));
		};
		on('network', () => this.network.setNetwork(client.network));
		on('lines', () => this.network.setLines(client.lines.lines, client.patterns));
		on('buildings', () => this.buildings.setBuildings(client.buildings.buildings));
		on('parcels', () => client.parcels && this.parcels.setParcels(client.parcels));
		on('flows', () => {
			if (!client.flows) return;
			this.network.setFlows(client.flows);
			this.parcels.setFlows(client.flows, client.network.nodes);
		});
		// Mirrors may already be populated.
		if (client.network.version >= 0) this.network.setNetwork(client.network);
		if (client.lines.version >= 0) this.network.setLines(client.lines.lines, client.patterns);
		if (client.buildings.version >= 0) this.buildings.setBuildings(client.buildings.buildings);
		if (client.parcels) this.parcels.setParcels(client.parcels);
		if (client.flows) { this.network.setFlows(client.flows); this.parcels.setFlows(client.flows, client.network.nodes); }

		let prev = cityUi.get();
		this.unsub.push(cityUi.subscribe(() => {
			const s = cityUi.get();
			const was = prev;
			prev = s; // update first: handlers below may set the store again (re-entrant)
			if (s.netOverlay !== was.netOverlay) this.network.setOverlay(s.netOverlay);
			if (s.parcelLayer !== was.parcelLayer) this.parcels.setLayer(s.parcelLayer);
			if (s.tool !== was.tool) this.onToolChanged(was.tool);
			if (s.showAgents !== was.showAgents) this.agents.setVisible(s.showAgents);
			if (s.underground !== was.underground) {
				this.network.setUnderground(s.underground);
				this.agents.underground = s.underground;
				this.fader.set(s.underground);
				this.overlayFader.set(s.underground);
				this.setDepthEffects(!s.underground);
				this.engine.getScene().getGridRenderer().setDim(s.underground ? 0.12 : 1); // its opacity is driven per frame by zoom
			}
			if (s.line !== was.line) this.network.setPreview(null);
			if (s.road !== was.road || s.railGrade !== was.railGrade) this.lastPreviewKey = '';
		}));

		this.keyHandler = (e: KeyboardEvent) => {
			const tag = (e.target as HTMLElement)?.tagName;
			if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
			const tool = cityUi.get().tool;
			if (e.key === 'Escape') {
				if (this.pathPoints.length) this.clearPath();
				else cityUi.set({ tool: 'inspect', inspection: null, inspectAt: null });
			} else if (e.key === 'Enter' && (tool === 'road' || tool === 'rail')) {
				void this.commitPath();
			} else if (e.key === 'Backspace' && this.pathPoints.length) {
				this.pathPoints.pop();
				this.lastPreviewKey = '';
			} else if (e.key === ' ') {
				e.preventDefault();
				client.setSpeed(client.speed === 'paused' ? 'normal' : 'paused');
			} else if (e.key === '1') client.setSpeed('normal');
			else if (e.key === '2') client.setSpeed('fast');
			else if (e.key === '3') client.setSpeed('ultra');
			else if (e.key.toLowerCase() === 'v' && !e.ctrlKey && !e.metaKey && !e.altKey) cityUi.set({ underground: !cityUi.get().underground });
		};
		window.addEventListener('keydown', this.keyHandler);
	}

	// ── Frame ──

	update(): void {
		const c = this.client;
		const t = c.simTime();
		const minuteOfDay = ((t % 1440) + 1440) % 1440;
		const clock = this.engine.getWorldClock();
		clock.setHour(minuteOfDay / 60);
		const day = Math.floor(t / 1440);
		if (day !== this.lastDay) {
			this.lastDay = day;
			clock.setDayOfYear(79 + day);
		}

		const zoom = this.engine.getIsometricCamera().getZoom();
		this.agents.sizeBoost = THREE.MathUtils.clamp(0.9 / Math.max(zoom, 0.05), 1, 6);
		const insp = cityUi.get().inspection;
		this.agents.selectedTrip = insp?.kind === 'agent' ? insp.trip.id : -1;
		this.agents.update(c.trips.values(), c.network.nodes, c.patterns, c.lines.lines, t);

		// Rebuilt geometry/materials appear over time; fade them too while underground.
		if (this.fader.on && ++this.fadeTick % 30 === 0) {
			this.fader.apply();
			this.overlayFader.apply();
		}

		this.handleInput();
	}

	private groundPoint(): Vec2 | null {
		const input = this.engine.getInput();
		this.raycaster.setFromCamera(input.mouse, this.engine.getIsometricCamera().getCamera());
		const p = this.raycaster.ray.intersectPlane(this.ground, this.hit);
		return p ? { x: p.x, z: p.z } : null;
	}

	private handleInput(): void {
		const input = this.engine.getInput();
		const ui = cityUi.get();
		const p = this.groundPoint();
		const dbl = input.consumeDoubleClick();
		const click = input.consumeClick();
		if (!p) return;
		const moved = !this.lastHover || Math.hypot(p.x - this.lastHover.x, p.z - this.lastHover.z) > 0.5;
		this.lastHover = p;

		switch (ui.tool) {
			case 'road':
			case 'rail': {
				if (click) this.addPathPoint(p);
				if (dbl) void this.commitPath();
				if (moved || click) this.updatePathPreview(p);
				break;
			}
			case 'zone': {
				const cells = this.client.world?.parcelsWithin(p, ui.brush) ?? [];
				const zonable = this.client.parcels?.zonable;
				const valid = cells.filter(id => ui.zone === 'none' || (zonable && zonable[id]));
				if (input.isDown) {
					this.painting = true;
					for (const id of valid) this.paintCells.add(id);
				} else if (this.painting) {
					this.painting = false;
					const parcels = [...this.paintCells];
					this.paintCells.clear();
					if (parcels.length) void this.send({ type: 'zone', parcels, zone: ui.zone });
				}
				if (moved || input.isDown) this.parcels.setHover([...valid, ...this.paintCells], ui.zone === 'none' ? C3.redline : C3.zone[ui.zone]);
				break;
			}
			case 'busStop':
			case 'metroStation':
				if (click) void this.send({ type: 'placeStop', mode: ui.tool === 'busStop' ? 'bus' : 'metro', at: p });
				break;
			case 'depot':
				if (click) void this.send({ type: 'placeDepot', at: p });
				break;
			case 'service':
				if (click) void this.send({ type: 'placeBuilding', kind: ui.service, at: p });
				break;
			case 'line':
				if (click) this.addLineStop(p);
				break;
			case 'bulldoze':
				if (moved) this.hoverSegment(p);
				if (click) void this.bulldoze(p);
				break;
			case 'upgrade':
				if (moved) this.hoverSegment(p);
				if (click) void this.upgrade(p);
				break;
			case 'isochrone':
				if (click) void this.isochrone(p);
				break;
			case 'inspect':
			default:
				if (click) void this.inspect(p);
				if (dbl) this.engine.getCameraController().zoomExtents(this.engine.getScene().root);
				break;
		}
	}

	private pickRadius(): number {
		const zoom = this.engine.getIsometricCamera().getZoom();
		return THREE.MathUtils.clamp(14 / Math.max(zoom, 0.05), 8, 120);
	}

	private onToolChanged(prevTool: string): void {
		this.clearPath();
		this.parcels.setHover([]);
		this.network.setHighlight(-1);
		const tool = cityUi.get().tool;
		// Tools that need a layer switch it on, and switch it off again when you leave them.
		if (prevTool === 'isochrone' && tool !== 'isochrone') {
			this.parcels.setIsochrone(null, this.client.network.nodes);
			if (cityUi.get().parcelLayer === 'isochrone') cityUi.setLayer(null);
		}
		if (prevTool === 'zone' && tool !== 'zone' && cityUi.get().parcelLayer === 'zones') cityUi.setLayer(null);
		if (tool === 'zone') cityUi.setLayer({ land: 'zones' });
		if (tool === 'isochrone') cityUi.setLayer({ land: 'isochrone' });
		if (tool === 'line' && !cityUi.get().line) this.newLineDraft('bus');
	}

	// ── Paths (roads, rail) ──

	private request(points: Vec2[]): PathRequest {
		const ui = cityUi.get();
		if (ui.tool === 'rail') return { kind: 'rail', points, roadClass: 'local', lanes: 1, oneWay: false, grade: ui.railGrade };
		return { kind: 'road', points, roadClass: ui.road.roadClass, lanes: ui.road.lanes, oneWay: ui.road.oneWay, grade: ui.road.grade };
	}

	private plan(points: Vec2[]): PathPlan | null {
		const c = this.client;
		if (!c.netIndex || !c.world || points.length < 2) return null;
		try {
			return planPath({ nodes: c.network.nodes, segments: c.network.segments, version: c.network.version }, c.netIndex, c.world, this.request(points));
		} catch {
			return null;
		}
	}

	private addPathPoint(p: Vec2): void {
		const last = this.pathPoints[this.pathPoints.length - 1];
		if (last && Math.hypot(last.x - p.x, last.z - p.z) < 3) return;
		this.pathPoints.push(p);
		this.lastPreviewKey = '';
	}

	private updatePathPreview(cursor: Vec2): void {
		if (!this.pathPoints.length) {
			this.network.setPreview(null);
			return;
		}
		const pts = [...this.pathPoints, cursor];
		const key = pts.map(q => `${q.x.toFixed(0)},${q.z.toFixed(0)}`).join('|');
		if (key === this.lastPreviewKey) return;
		this.lastPreviewKey = key;
		const plan = this.plan(pts);
		this.network.setPreview(plan);
		cityUi.set({ plan: summarisePlan(plan) });
	}

	private async commitPath(): Promise<void> {
		const pts = this.pathPoints.slice();
		if (pts.length < 2) return;
		const r = await this.send({ type: 'buildPath', req: this.request(pts) });
		if (r.ok) this.clearPath();
	}

	private clearPath(): void {
		this.pathPoints = [];
		this.lastPreviewKey = '';
		this.network.setPreview(null);
		cityUi.set({ plan: null });
	}

	// ── Lines ──

	newLineDraft(mode: 'bus' | 'metro'): void {
		const n = this.client.lines.lines.filter(Boolean).length;
		cityUi.set({
			line: {
				editing: null, mode,
				name: mode === 'bus' ? `${n + 1}` : `M${n + 1}`,
				color: LINE_COLORS[n % LINE_COLORS.length],
				stops: [], circular: false, vehicles: mode === 'bus' ? 4 : 3,
			},
		});
	}

	editLineDraft(lineId: number): void {
		const l = this.client.lines.lines[lineId];
		if (!l) return;
		cityUi.set({ tool: 'line', line: { editing: l.id, mode: l.mode, name: l.name, color: l.color, stops: l.stops.slice(), circular: l.circular, vehicles: l.vehicles } });
	}

	private addLineStop(p: Vec2): void {
		const draft = cityUi.get().line;
		const idx = this.client.netIndex;
		if (!draft || !idx) return;
		const n = idx.nearestNode(p, this.pickRadius() * 1.5, nn => nn.stop === draft.mode);
		if (!n) {
			cityUi.toast(`Click an existing ${draft.mode === 'bus' ? 'bus stop' : 'metro station'}. Place stops first with the stop tool.`, 'error');
			return;
		}
		const stops = draft.stops.slice();
		if (stops.length && stops[stops.length - 1] === n.id) stops.pop(); // click again to undo
		else stops.push(n.id);
		cityUi.set({ line: { ...draft, stops } });
	}

	async saveLine(): Promise<void> {
		const d = cityUi.get().line;
		if (!d) return;
		const r = d.editing === null
			? await this.send({ type: 'createLine', mode: d.mode, name: d.name, color: d.color, stops: d.stops, circular: d.circular, vehicles: d.vehicles })
			: await this.send({ type: 'editLine', line: d.editing, name: d.name, color: d.color, stops: d.stops, circular: d.circular, vehicles: d.vehicles });
		if (r.ok) {
			cityUi.toast(d.editing === null ? `Line ${d.name} opened.` : `Line ${d.name} updated.`, 'ok');
			cityUi.set({ line: null, tool: 'inspect', panel: 'lines' });
		}
	}

	// ── Segment tools ──

	private hoverSegment(p: Vec2): void {
		const hit = this.client.netIndex?.nearestSegment(p, this.pickRadius());
		this.network.setHighlight(hit ? hit.seg.id : -1);
	}

	private async bulldoze(p: Vec2): Promise<void> {
		const r = this.pickRadius();
		const b = this.nearestBuilding(p, r);
		const seg = this.client.netIndex?.nearestSegment(p, r);
		const stop = this.client.netIndex?.nearestNode(p, r, n => !!n.stop || n.depot);
		if (stop) await this.send({ type: 'removeStop', node: stop.id });
		else if (seg && (!b || seg.d < b.d)) await this.send({ type: 'demolishSegment', seg: seg.seg.id });
		else if (b) await this.send({ type: 'demolishBuilding', building: b.id });
	}

	private async upgrade(p: Vec2): Promise<void> {
		const seg = this.client.netIndex?.nearestSegment(p, this.pickRadius(), s => s.kind === 'road');
		if (!seg) return;
		const u = cityUi.get().upgrade;
		await this.send({ type: 'upgradeSegment', seg: seg.seg.id, roadClass: u.roadClass, lanes: u.lanes, busLane: u.busLane, oneWay: u.oneWay });
	}

	private nearestBuilding(p: Vec2, r: number): { id: number; d: number } | null {
		let best: { id: number; d: number } | null = null;
		for (const b of this.client.buildings.buildings) {
			if (!b) continue;
			const d = Math.hypot(b.x - p.x, b.z - p.z) - Math.sqrt(b.footprint) / 2;
			if (d < r && (!best || d < best.d)) best = { id: b.id, d };
		}
		return best;
	}

	// ── Inspect / query ──

	private async inspect(p: Vec2): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		try {
			const insp = await this.client.inspect(p, this.pickRadius());
			cityUi.set({ inspection: insp.kind === 'none' ? null : insp, inspectAt: p });
			this.network.setHighlight(insp.kind === 'segment' ? insp.seg.id : -1);
		} finally {
			this.busy = false;
		}
	}

	private async isochrone(p: Vec2): Promise<void> {
		const mode = cityUi.get().isoMode;
		const iso = await this.client.query<{ node: number; minutes: number }[]>({ kind: 'isochrone', at: p, mode });
		this.parcels.setIsochrone(iso, this.client.network.nodes);
		if (!iso.length) cityUi.toast('No street within 400 m of that point.', 'error');
	}

	/** Pan the camera to a point of interest. */
	focus(at: Vec2): void {
		this.engine.getCameraController().setTargetLookAt(at.x, at.z);
	}

	async send(cmd: Command): Promise<CommandResult> {
		const r = await this.client.command(cmd);
		if (!r.ok) cityUi.toast(r.error ?? 'Could not do that.', 'error');
		else if (r.cost && r.cost > 0) cityUi.toast(`Built for ¤${Math.round(r.cost).toLocaleString()}.`, 'ok');
		return r;
	}

	/**
	 * Edge lines and ambient occlusion are computed from a depth render that
	 * ignores transparency, so they would keep drawing the faded surface.
	 * Turn them off in the underground view and restore what was on before.
	 */
	private savedEffects: { edges: boolean; ao: boolean } | null = null;
	private setDepthEffects(on: boolean): void {
		const pp = this.engine.getRenderPipeline().getPostProcessing();
		if (!on) {
			if (!this.savedEffects) this.savedEffects = { edges: pp.isEffectEnabled('edges'), ao: pp.isEffectEnabled('ao') };
			pp.setEffectEnabled('edges', false);
			pp.setEffectEnabled('ao', false);
		} else if (this.savedEffects) {
			pp.setEffectEnabled('edges', this.savedEffects.edges);
			pp.setEffectEnabled('ao', this.savedEffects.ao);
			this.savedEffects = null;
		}
	}

	dispose(): void {
		this.setDepthEffects(true);
		this.engine.getScene().getGridRenderer().setDim(1);
		this.fader.set(false);
		this.overlayFader.set(false);
		window.removeEventListener('keydown', this.keyHandler);
		for (const u of this.unsub) u();
		this.network.dispose();
		this.agents.dispose();
		this.buildings.dispose();
		this.parcels.dispose();
		this.groundLayer?.dispose();
		this.disposed = true;
		this.engine.getRenderPipeline().removeOverlayScene(this.overlayScene);
	}
}
