import type {
	BuildingsMirror, Frame, FlowsMirror, FromWorker, Inspection, LinesMirror, NetworkMirror, ParcelsMirror, Query, TelemetryMirror, ToWorker,
} from './protocol';
import type { Command, CommandResult } from '../commands';
import type { CityInit } from '../create';
import type { SimState, Trip } from '../state';
import type { LinePattern } from '../transit/lines';
import type { Vec2 } from '../core/types';
import { SPEEDS, type SpeedName } from '../config';
import { NetworkIndex } from '../network/Network';
import { WorldIndex } from '../world';
import { CityStore } from '../../persistence/CityStore';
import { loadCityFile } from '../../city/cityFile';
import { parcelCover } from '../../city/worldImport';

/**
 * Main-thread handle on the simulation worker.
 *
 * Holds read-only mirrors of the parts of the state the renderer and UI need,
 * extrapolates simulation time between frames for smooth motion, sends
 * commands (logging each to IndexedDB first), and autosaves snapshots.
 */
type Listener = () => void;
export type Channel = 'frame' | 'network' | 'lines' | 'buildings' | 'parcels' | 'flows' | 'telemetry' | 'ready' | 'error';

const AUTOSAVE_MS = 45_000;

export class SimClient {
	readonly cityId: string;
	private worker: Worker;
	private listeners = new Map<Channel, Set<Listener>>();
	private reqId = 1;
	private waiting = new Map<number, (v: unknown) => void>();
	private seq = 0;
	private autosaveTimer: ReturnType<typeof setInterval> | null = null;
	private saveQueued: ReturnType<typeof setTimeout> | null = null;
	private disposed = false;

	// ── Mirrors ──
	name = '';
	agentScale = 1;
	tick = 0;
	speed: SpeedName = 'normal';
	rate = 0;
	private tickAt = performance.now();
	network: NetworkMirror = { version: -1, nodes: [], segments: [] };
	netIndex: NetworkIndex | null = null;
	lines: LinesMirror = { version: -1, lines: [], patterns: [] };
	patterns = new Map<number, LinePattern>();
	buildings: BuildingsMirror = { version: -1, buildings: [], access: [], powerDistrict: new Int32Array(0), waterDistrict: new Int32Array(0) };
	parcels: ParcelsMirror | null = null;
	flows: FlowsMirror | null = null;
	telemetry: TelemetryMirror | null = null;
	trips = new Map<number, Trip>();
	lastError = '';
	ready = false;
	/** False once the browser has refused to save (private windows, some in-app browsers). Play goes on. */
	storageOk = true;
	world: WorldIndex | null = null;

	private constructor(cityId: string) {
		this.cityId = cityId;
		this.worker = new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' });
		this.worker.onmessage = (e: MessageEvent<FromWorker>) => this.onMessage(e.data);
		this.worker.onerror = e => {
			this.lastError = e.message;
			this.emit('error');
		};
	}

	static async create(cityId: string, init: CityInit): Promise<SimClient> {
		const c = new SimClient(cityId);
		c.world = new WorldIndex(init.world);
		c.post({ type: 'create', init });
		await c.waitReady();
		await c.saveNow();
		c.startAutosave();
		return c;
	}

	static async load(cityId: string): Promise<SimClient> {
		const saved = await CityStore.load(cityId);
		if (!saved) throw new Error('City not found in local storage.');
		// Cities saved before land occupancy existed learn what already stands on each parcel.
		saved.state.world.cover ??= parcelCover(await loadCityFile(), saved.state.world.parcels);
		const c = new SimClient(cityId);
		c.world = new WorldIndex(saved.state.world);
		c.seq = Math.max(saved.state.lastCommandSeq, ...saved.changes.map(ch => ch.seq), 0);
		c.post({ type: 'load', state: saved.state, replay: saved.changes.map(ch => ({ seq: ch.seq, cmd: ch.cmd })) });
		await c.waitReady();
		c.startAutosave();
		return c;
	}

	private waitReady(): Promise<void> {
		return new Promise((resolve, reject) => {
			const ok = () => { this.off('ready', ok); this.off('error', bad); resolve(); };
			const bad = () => { this.off('ready', ok); this.off('error', bad); reject(new Error(this.lastError)); };
			this.on('ready', ok);
			this.on('error', bad);
		});
	}

	private post(msg: ToWorker): void {
		this.worker.postMessage(msg);
	}

	// ── Events ──

	on(ch: Channel, fn: Listener): void {
		(this.listeners.get(ch) ?? this.listeners.set(ch, new Set()).get(ch)!).add(fn);
	}

	off(ch: Channel, fn: Listener): void {
		this.listeners.get(ch)?.delete(fn);
	}

	private emit(ch: Channel): void {
		for (const fn of this.listeners.get(ch) ?? []) fn();
	}

	private onMessage(msg: FromWorker): void {
		switch (msg.type) {
			case 'ready':
				this.name = msg.name;
				this.agentScale = msg.agentScale;
				this.tick = msg.tick;
				this.tickAt = performance.now();
				this.trips.clear();
				for (const t of msg.activeTrips) this.trips.set(t.id, t);
				this.ready = true;
				this.emit('ready');
				break;
			case 'frame': {
				const f: Frame = msg.frame;
				this.tick = f.tick;
				this.tickAt = performance.now();
				this.speed = f.speed;
				this.rate = f.rate;
				for (const id of f.ended) this.trips.delete(id);
				for (const t of f.started) if (t.arrive > f.tick) this.trips.set(t.id, t);
				// Trips whose arrival passed are dropped even if the end message raced.
				for (const [id, t] of this.trips) if (t.arrive < f.tick - 2) this.trips.delete(id);
				this.emit('frame');
				break;
			}
			case 'network':
				this.network = msg.data;
				this.netIndex = new NetworkIndex({ nodes: msg.data.nodes, segments: msg.data.segments, version: msg.data.version });
				this.emit('network');
				break;
			case 'lines':
				this.lines = msg.data;
				this.patterns = new Map(msg.data.patterns.map(p => [p.lineId, p]));
				this.emit('lines');
				break;
			case 'buildings':
				this.buildings = msg.data;
				this.emit('buildings');
				break;
			case 'parcels':
				this.parcels = msg.data;
				this.emit('parcels');
				break;
			case 'flows':
				this.flows = msg.data;
				this.emit('flows');
				break;
			case 'telemetry':
				this.telemetry = msg.data;
				this.emit('telemetry');
				break;
			case 'commandResult':
			case 'snapshot':
			case 'queryResult': {
				const fn = this.waiting.get(msg.reqId);
				this.waiting.delete(msg.reqId);
				fn?.(msg.type === 'commandResult' ? msg.result : msg.type === 'snapshot' ? msg.state : msg.data);
				break;
			}
			case 'error':
				this.lastError = msg.message;
				console.error('[sim worker]', msg.message);
				this.emit('error');
				break;
		}
	}

	// ── Time ──

	private shown = -1;
	private shownAt = 0;

	/**
	 * Simulation time (fractional minutes) for rendering: advances smoothly every
	 * frame at the current rate and eases toward the worker's authoritative tick,
	 * never stepping backwards (so the sun, moon and agents don't stutter when a
	 * worker frame corrects the estimate).
	 */
	simTime(): number {
		const now = performance.now();
		const perSec = this.speed === 'paused' ? 0 : Math.min(SPEEDS[this.speed], this.rate > 0 ? this.rate * 1.1 : SPEEDS[this.speed]);
		const target = this.tick + Math.min(perSec * ((now - this.tickAt) / 1000), 6);
		if (this.shown < 0 || Math.abs(target - this.shown) > 30) {
			this.shown = target; // first frame, load, or a big jump: snap
		} else {
			const dt = Math.min(0.1, (now - this.shownAt) / 1000);
			const next = this.shown + perSec * dt + (target - this.shown) * Math.min(1, dt * 2.5);
			this.shown = Math.max(this.shown, next);
		}
		this.shownAt = now;
		return this.shown;
	}

	setSpeed(speed: SpeedName): void {
		this.speed = speed;
		this.post({ type: 'speed', speed });
	}

	// ── Commands ──

	/** Log the change locally first (so it survives a crash), then apply. */
	async command(cmd: Command): Promise<CommandResult> {
		const seq = ++this.seq;
		const reqId = this.reqId++;
		const result = new Promise<CommandResult>(resolve => this.waiting.set(reqId, v => resolve(v as CommandResult)));
		try { await CityStore.appendChange({ cityId: this.cityId, seq, tick: this.tick, at: Date.now(), cmd }); } catch { this.storageOk = false; }
		this.post({ type: 'command', seq, cmd, reqId });
		const r = await result;
		this.queueSave();
		return r;
	}

	query<T = unknown>(query: Query): Promise<T> {
		const reqId = this.reqId++;
		const p = new Promise<T>(resolve => this.waiting.set(reqId, v => resolve(v as T)));
		this.post({ type: 'query', reqId, query });
		return p;
	}

	inspect(at: Vec2, radius: number): Promise<Inspection> {
		return this.query<Inspection>({ kind: 'inspect', at, time: this.simTime(), radius });
	}

	// ── Persistence ──

	private startAutosave(): void {
		this.autosaveTimer = setInterval(() => { void this.saveNow(); }, AUTOSAVE_MS);
		document.addEventListener('visibilitychange', this.onVisibility);
	}

	private resumeAt: SpeedName | null = null;

	/** Away from the tab: save, and hold the clock so nobody loses an election they weren't watching. */
	private onVisibility = (): void => {
		if (document.hidden) {
			if (this.speed !== 'paused') { this.resumeAt = this.speed; this.setSpeed('paused'); }
			void this.saveNow();
		} else if (this.resumeAt) {
			this.setSpeed(this.resumeAt);
			this.resumeAt = null;
		}
	};

	private queueSave(): void {
		if (this.saveQueued) clearTimeout(this.saveQueued);
		this.saveQueued = setTimeout(() => { this.saveQueued = null; void this.saveNow(); }, 2500);
	}

	async saveNow(): Promise<void> {
		if (this.disposed) return;
		const reqId = this.reqId++;
		const state = await new Promise<SimState>(resolve => {
			this.waiting.set(reqId, v => resolve(v as SimState));
			this.post({ type: 'snapshot', reqId });
		});
		if (this.disposed) return;
		try {
			await CityStore.saveSnapshot(this.cityId, state);
			this.storageOk = true;
		} catch (e) {
			this.storageOk = false;
			console.warn('[SimClient] Could not save in this browser.', e);
		}
	}

	/** Stop without saving: the city is being replaced, or another tab has it. */
	discard(): void {
		this.stop();
	}

	async dispose(): Promise<void> {
		if (this.disposed) return;
		await this.saveNow();
		this.stop();
	}

	private stop(): void {
		if (this.disposed) return;
		this.disposed = true;
		if (this.autosaveTimer) clearInterval(this.autosaveTimer);
		if (this.saveQueued) clearTimeout(this.saveQueued);
		document.removeEventListener('visibilitychange', this.onVisibility);
		this.worker.terminate();
		this.listeners.clear();
	}
}
