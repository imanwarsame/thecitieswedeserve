import type { Building, SimState, Trip } from './state';
import type { BuildingKind, Vec2 } from './core/types';
import { MINUTES_PER_DAY } from './core/types';
import { WorldIndex } from './world';
import { NetworkIndex } from './network/Network';
import { RoadGraph } from './routing/RoadGraph';
import { TransitGraph } from './routing/TransitGraph';
import { Router, computeAccess, type Access } from './routing/Router';
import { deriveLinePattern, type LinePattern } from './transit/lines';
import { TRANSIT_SPECS, LAND, ROAD_SPECS } from './config';
import { processPeople, planAllDays } from './agents/schedule';
import { dailyPopulation, hourlyArrivals } from './agents/population';
import { scheduleDailyVehicles, processVehicleQueue } from './economy/freight';
import { dailyClose, accrueFare, hourlyAccrual } from './economy/economy';
import { energyHour } from './energy';
import { dailyLand } from './land/growth';
import { closeHour, recordTripEnd, updateImpacts, computeSummary } from './telemetry/telemetry';
import { applyCommand, type Command, type CommandResult } from './commands';
import { SpatialHash } from './core/SpatialHash';

/**
 * The simulation: owns the serialisable `SimState` plus all derived indices,
 * and advances in fixed one-minute ticks. Nothing here depends on wall-clock
 * time or frame rate; the runner decides how many ticks to execute per frame.
 *
 * Tick order (minute m of the day):
 *   00:00  daily close (economy), new day plans, vehicle schedules
 *   03:00  population dynamics (move in/out, job & school matching)
 *   04:00  land value, accessibility, building health, growth/abandonment
 *   every  people events, freight/service queue, trip completions
 *   :59    hour close: smooth flows, refresh congestion, telemetry, energy
 */
export class Simulation {
	state: SimState;
	world!: WorldIndex;
	net!: NetworkIndex;
	roads!: RoadGraph;
	patterns = new Map<number, LinePattern>();
	transit!: TransitGraph;
	router!: Router;
	access = new Map<number, Access>();
	busPceBySeg = new Map<number, number>();
	/** Parcels close enough to a zonable road to be built on. */
	parcelZonable: Uint8Array = new Uint8Array(0);
	buildingHash = new SpatialHash(60);
	/** Building ids by kind (non-abandoned), rebuilt on change. */
	byKind = new Map<BuildingKind, number[]>();

	/** Versions for change notification to the renderer. */
	buildingsVersion = 0;
	linesVersion = 0;
	parcelsVersion = 0;
	flowsVersion = 0;

	private derivedNetVersion = -1;
	private linesDirty = true;
	private buildingsDirty = true;
	/** Trips started since the last drain (for the renderer). */
	private startedTrips: Trip[] = [];
	private endedTrips: number[] = [];

	constructor(state: SimState) {
		this.state = state;
		this.world = new WorldIndex(state.world);
		this.ensureDerived(true);
	}

	// ── Derived state ─────────────────────────────────────────

	markLinesDirty(): void {
		this.linesDirty = true;
	}

	markBuildingsDirty(): void {
		this.buildingsDirty = true;
		this.buildingsVersion++;
	}

	ensureDerived(force = false): void {
		const st = this.state;
		const netChanged = force || st.network.version !== this.derivedNetVersion;
		if (netChanged) {
			this.net = new NetworkIndex(st.network);
			this.roads = new RoadGraph(st.network, this.net);
			this.derivedNetVersion = st.network.version;
			this.ensureFlowArrays();
			this.computeZonable();
			this.linesDirty = true;
			this.buildingsDirty = true;
		}
		if (netChanged || this.linesDirty) {
			this.rebuildPatterns();
			this.roads.updateTimes(st.flows, this.busPceBySeg);
			// Bus paths depend on road times, so derive once more with fresh times.
			this.rebuildPatterns();
		}
		if (this.buildingsDirty || netChanged) {
			this.rebuildBuildingIndex();
		}
		if (netChanged || this.linesDirty || this.buildingsDirty || !this.router) {
			this.transit = new TransitGraph(st.network, this.net, this.patterns, st.flows);
			this.router = new Router(st, this.roads, this.transit, this.patterns, this.access);
		}
		this.linesDirty = false;
		this.buildingsDirty = false;
	}

	private ensureFlowArrays(): void {
		const f = this.state.flows;
		const n = this.state.network.segments.length;
		for (const arr of [f.volAB, f.volBA, f.curAB, f.curBA, f.walk, f.curWalk]) {
			while (arr.length < n) arr.push(0);
		}
		// Clear counters for deleted segments
		this.state.network.segments.forEach((s, i) => {
			if (!s) { f.volAB[i] = 0; f.volBA[i] = 0; f.curAB[i] = 0; f.curBA[i] = 0; f.walk[i] = 0; f.curWalk[i] = 0; }
		});
	}

	private rebuildPatterns(): void {
		const st = this.state;
		this.patterns.clear();
		this.busPceBySeg.clear();
		for (const line of st.lines) {
			if (!line) continue;
			const p = deriveLinePattern(line, st.network, this.net, this.roads, st.economy.funding.transit);
			this.patterns.set(line.id, p);
			if (p.valid && line.mode === 'bus' && isFinite(p.headwayMin)) {
				const perHour = 60 / p.headwayMin;
				for (const leg of p.legs) for (const sid of leg.segs) {
					this.busPceBySeg.set(sid, (this.busPceBySeg.get(sid) ?? 0) + perHour * TRANSIT_SPECS.bus.pce);
				}
			}
		}
		this.linesVersion++;
	}

	private computeZonable(): void {
		const st = this.state;
		const parcels = st.world.parcels;
		this.parcelZonable = new Uint8Array(parcels.length);
		for (const p of parcels) {
			if (p.water) continue;
			const near = this.net.nearestSegment(p, LAND.zoneAccessM, s => s.kind === 'road' && s.grade === 'ground' && ROAD_SPECS[s.roadClass].zoningAccess);
			if (near) this.parcelZonable[p.id] = 1;
		}
		this.parcelsVersion++;
	}

	private rebuildBuildingIndex(): void {
		const st = this.state;
		this.access.clear();
		this.buildingHash.clear();
		this.byKind.clear();
		for (const b of st.buildings) {
			if (!b) continue;
			this.buildingHash.insertPoint(b.id, b.x, b.z);
			const a = computeAccess(st, this.net, b);
			if (a) this.access.set(b.id, a);
			if (!b.abandoned) {
				const list = this.byKind.get(b.kind) ?? [];
				list.push(b.id);
				this.byKind.set(b.kind, list);
			}
		}
	}

	buildingsNear(p: Vec2, radius: number): Building[] {
		const out: Building[] = [];
		for (const id of this.buildingHash.query(p.x, p.z, radius)) {
			const b = this.state.buildings[id];
			if (b && Math.hypot(b.x - p.x, b.z - p.z) <= radius) out.push(b);
		}
		return out.sort((a, b) => a.id - b.id);
	}

	// ── Trips ────────────────────────────────────────────────

	/** Register a planned trip: assign id, load flows, collect fares. */
	startTrip(trip: Trip, scale: number, pce = 1): Trip {
		const st = this.state;
		trip.id = st.nextTripId++;
		st.trips[trip.id] = trip;
		const f = st.flows;
		const sample = st.telemetry.current;
		for (const leg of trip.legs) {
			if (leg.mode === 'car') {
				for (let i = 1; i < leg.nodes.length; i++) {
					const sid = this.segmentBetween(leg.nodes[i - 1], leg.nodes[i]);
					if (sid < 0) continue;
					const s = st.network.segments[sid]!;
					if (s.a === leg.nodes[i - 1]) f.curAB[sid] += scale * pce;
					else f.curBA[sid] += scale * pce;
					sample.vehKm += (s.length / 1000) * scale;
					sample.co2Kg += (s.length / 1000) * scale * (pce > 1 ? 0.9 : 0.17);
				}
			} else if (leg.mode === 'walk') {
				for (let i = 1; i < leg.nodes.length; i++) {
					const sid = this.segmentBetween(leg.nodes[i - 1], leg.nodes[i]);
					if (sid >= 0) f.curWalk[sid] += scale;
				}
			} else {
				const p = this.patterns.get(leg.line);
				if (!p) continue;
				const n = p.stops.length;
				const board = (f.curBoard ??= {});
				board[leg.line] = (board[leg.line] ?? 0) + scale;
				f.curStopUse[p.stops[leg.fromIdx]] = (f.curStopUse[p.stops[leg.fromIdx]] ?? 0) + scale;
				f.curStopUse[p.stops[leg.toIdx]] = (f.curStopUse[p.stops[leg.toIdx]] ?? 0) + scale;
				for (let k = leg.fromIdx, g = 0; k !== leg.toIdx && g <= n; k = (k + 1) % n, g++) {
					const key = `${leg.line}:${k}`;
					f.curRide[key] = (f.curRide[key] ?? 0) + scale;
				}
				accrueFare(st, p.mode, TRANSIT_SPECS[p.mode].fare * scale);
			}
		}
		this.startedTrips.push(trip);
		return trip;
	}

	segmentBetween(a: number, b: number): number {
		for (const sid of this.net.segmentsAt(a)) {
			const s = this.state.network.segments[sid];
			if (s && ((s.a === a && s.b === b) || (s.b === a && s.a === b))) return sid;
		}
		return -1;
	}

	endTrip(trip: Trip): void {
		this.state.trips[trip.id] = null;
		this.endedTrips.push(trip.id);
	}

	/** Renderer feed: trips started and ended since the last call. */
	drainTripChanges(): { started: Trip[]; ended: number[] } {
		const out = { started: this.startedTrips, ended: this.endedTrips };
		this.startedTrips = [];
		this.endedTrips = [];
		return out;
	}

	// ── Commands ─────────────────────────────────────────────

	apply(cmd: Command): CommandResult {
		const r = applyCommand(this, cmd);
		this.ensureDerived();
		return r;
	}

	// ── Time ─────────────────────────────────────────────────

	get minuteOfDay(): number {
		return this.state.tick % MINUTES_PER_DAY;
	}

	get day(): number {
		return Math.floor(this.state.tick / MINUTES_PER_DAY);
	}

	/** Advance exactly one simulated minute. */
	step(): void {
		const st = this.state;
		this.ensureDerived();
		const m = this.minuteOfDay;

		if (m === 0) {
			dailyClose(this);
			planAllDays(this);
			scheduleDailyVehicles(this);
		}
		if (m === 3 * 60) {
			dailyPopulation(this);
		}
		if (m === 4 * 60) {
			dailyLand(this);
			this.ensureDerived();
		}

		processPeople(this);
		processVehicleQueue(this);

		// Complete trips that arrive this minute
		const now = st.tick;
		for (const trip of st.trips) {
			if (!trip || trip.arrive > now) continue;
			if (trip.person < 0) {
				recordTripEnd(this, trip, 1);
				const dest = st.buildings[trip.dest];
				const delivery = trip.person === -1;
				if (delivery && dest && trip.purpose === 'freight') {
					dest.goodsDelivered++;
					const src = st.buildings[trip.origin];
					if (src && src.kind === 'industrial') src.goodsDelivered++;
				}
				if (delivery && dest && trip.purpose === 'service') dest.servicedToday = true;
				this.endTrip(trip);
			}
			// person trips are completed by processPeople at nextEventAt == arrive
		}

		if (m % 60 === 30) {
			hourlyArrivals(this);
		}

		if (m % 60 === 59) {
			hourlyAccrual(this);
			energyHour(this);
			closeHour(this);
			this.roads.updateTimes(st.flows, this.busPceBySeg);
			this.router.invalidate();
			// Crowding changed → transit graph costs change.
			this.transit = new TransitGraph(st.network, this.net, this.patterns, st.flows);
			this.router = new Router(st, this.roads, this.transit, this.patterns, this.access);
			this.flowsVersion++;
			updateImpacts(this);
			st.telemetry.lastSummary = computeSummary(this);
		}

		st.tick++;
	}

	stepN(n: number): void {
		for (let i = 0; i < n; i++) this.step();
	}
}
