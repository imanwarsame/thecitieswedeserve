import type { BaselineBuildingDef, SimState, WorldDef } from './state';
import type { Vec2 } from './core/types';
import { SAVE_VERSION } from './state';
import { createRng } from './core/rng';
import { createNetwork } from './network/Network';
import { buildBaselineRoads, buildRoadGraph, type RoadGraphDef } from './network/baseline';
import { importTransit, type TransitDef } from './transit/importTransit';
import { createEconomy, foundEconomy } from './economy/economy';
import { emptyUtilities, foundUtilities } from './utilities/utilities';
import { createGame } from './game/game';
import { addNews } from './game/events';
import { createTelemetry, computeSummary } from './telemetry/telemetry';
import { Simulation } from './Simulation';
import { addBuilding, capacityFor, computeLandValues } from './land/growth';
import { seedPopulation } from './agents/population';
import { computeAccessibility } from './land/accessibility';
import { AGENTS, KIND_SPECS } from './config';
import { WorldIndex } from './world';

/**
 * Found a new city from the imported world: parcels + water from the grid,
 * baseline roads (centreline graph, or road surface polygons to derive one
 * from), baseline buildings, and optionally the existing rail network.
 */
export interface CityInit {
	name: string;
	seed: number;
	world: WorldDef;
	roadPolygons?: Vec2[][];
	roadGraph?: RoadGraphDef;
	baselineBuildings: BaselineBuildingDef[];
	transit?: TransitDef;
	/** Start time of day in minutes (default 06:00). */
	startMinute?: number;
}

export function emptyState(name: string, seed: number, world: WorldDef): SimState {
	const n = world.parcels.length;
	return {
		version: SAVE_VERSION,
		seed,
		name,
		createdAt: Date.now(),
		tick: 0,
		agentScale: 1,
		rng: createRng(seed),
		world,
		network: createNetwork(),
		lines: [],
		zones: new Array(n).fill('none'),
		landValue: new Array(n).fill(100),
		parcelBuilding: new Array(n).fill(-1),
		buildings: [],
		persons: [],
		trips: [],
		nextTripId: 0,
		freightQueue: [],
		flows: { volAB: [], volBA: [], curAB: [], curBA: [], walk: [], curWalk: [], ride: {}, curRide: {}, stopUse: {}, curStopUse: {}, epoch: 0 },
		economy: createEconomy(),
		utilities: emptyUtilities(),
		game: createGame(),
		telemetry: createTelemetry(),
		lastCommandSeq: 0,
	};
}

/** Copenhagen is nearly full: growth needs new homes. */
const FOUNDING_FILL = 0.965;

/** Networks, books and the opening message. Also run on cities saved before these existed. */
export function foundGame(sim: Simulation): void {
	foundUtilities(sim);
	foundEconomy(sim);
	addNews(sim, 'info', 'Welcome to City Hall', 'You have four years until the election. Keep the lights on, the taps running and people on your side.');
}

export function createCity(init: CityInit): Simulation {
	const st = emptyState(init.name, init.seed, init.world);
	if (init.roadGraph) buildRoadGraph(st.network, init.roadGraph);
	else buildBaselineRoads(st.network, init.roadPolygons ?? []);

	const sim = new Simulation(st);
	const world = new WorldIndex(init.world);

	// Baseline buildings: capacity from footprint × floors.
	let resCapacity = 0;
	for (const def of init.baselineBuildings) {
		const floors = Math.max(1, Math.round(def.heightM / 3.2));
		const parcel = world.nearestParcel(def, 14);
		const free = parcel >= 0 && st.parcelBuilding[parcel] < 0 ? parcel : -1;
		const gross = def.footprint * floors;
		const spec = KIND_SPECS[def.kind];
		let capacity: number;
		switch (def.kind) {
			case 'residential': capacity = Math.round(gross / 45); break; // ~45 m² gross per person
			case 'office': capacity = Math.round(gross / 22); break;
			case 'commercial': capacity = Math.round(gross / 40); break;
			case 'industrial': capacity = Math.round(gross / 60); break;
			default: capacity = capacityFor(def.kind, 1, def.footprint);
		}
		if (capacity <= 0 && spec.perLevel > 0) continue;
		const b = addBuilding(sim, {
			kind: def.kind, origin: 'baseline', ref: def.ref, x: def.x, z: def.z, parcel: free,
			footprint: def.footprint, level: Math.min(spec.maxLevel, Math.max(1, Math.round(floors / 2))), capacity,
		});
		if (def.kind === 'residential') resCapacity += b.capacity;
	}

	st.agentScale = Math.max(1, Math.ceil((resCapacity * FOUNDING_FILL) / AGENTS.targetAgents));
	st.tick = 0;
	if (init.transit) importTransit(sim, init.transit);
	sim.ensureDerived();
	computeAccessibility(sim);
	computeLandValues(sim);
	seedPopulation(sim, FOUNDING_FILL);
	foundGame(sim);

	// Fast-forward to the start time of day without simulating trips.
	const start = init.startMinute ?? 6 * 60;
	st.tick = start;
	for (const p of st.persons) {
		if (!p) continue;
		p.nextEventAt = p.plan.length ? Math.max(start, p.plan[0].departAt) : 1e12;
	}
	st.telemetry.current.hour = Math.floor(start / 60);
	st.telemetry.lastSummary = computeSummary(sim);
	return sim;
}
