import type {
	Building, DayLedger, EconomyState, HourSample, ImpactReport, MetricsSummary, NetNode, Segment, SimState,
	TransitLine, Trip, Loan, UtilitiesState, GameState,
} from '../state';
import type { Command, CommandResult } from '../commands';
import type { CityInit } from '../create';
import type { LinePattern } from '../transit/lines';
import type { SpeedName } from '../config';
import type { Vec2, ZoneType } from '../core/types';
import type { OutlookMonth } from '../utilities/utilities';
import type { GoalStatus } from '../game/goals';
import type { Issue } from '../game/advisor';

/**
 * Messages between the main thread (renderer/UI) and the simulation worker.
 * The worker owns the authoritative `SimState`; the main thread receives
 * versioned mirrors of what it needs to draw and display.
 */

// ── main → worker ─────────────────────────────────────────────

export type ToWorker =
	| { type: 'create'; init: CityInit }
	| { type: 'load'; state: SimState; replay: { seq: number; cmd: Command }[] }
	| { type: 'command'; seq: number; cmd: Command; reqId: number }
	| { type: 'speed'; speed: SpeedName }
	| { type: 'snapshot'; reqId: number }
	| { type: 'query'; reqId: number; query: Query };

export type Query =
	| { kind: 'inspect'; at: Vec2; time: number; radius: number }
	| { kind: 'isochrone'; at: Vec2; mode: 'transit' | 'car' }
	| { kind: 'catchment'; at: Vec2 }
	| { kind: 'diagnoseLine'; line: number };

// ── worker → main ─────────────────────────────────────────────

export interface NetworkMirror {
	version: number;
	nodes: (NetNode | null)[];
	segments: (Segment | null)[];
}

export interface LinesMirror {
	version: number;
	lines: (TransitLine | null)[];
	patterns: LinePattern[];
}

export interface BuildingsMirror {
	version: number;
	buildings: (Building | null)[];
	access: [number, number][]; // building id → access node
	/** Building id → its substation / pumping station, or -1. */
	powerDistrict: Int32Array;
	waterDistrict: Int32Array;
}

export interface ParcelsMirror {
	version: number;
	zones: ZoneType[];
	landValue: number[];
	zonable: Uint8Array;
	/** 1 = open land that can be built on. */
	free: Uint8Array;
}

export interface FlowsMirror {
	version: number;
	volAB: Float32Array;
	volBA: Float32Array;
	walk: Float32Array;
	vc: Float32Array; // per segment, max direction
	ride: Record<string, number>;
	stopUse: Record<number, number>;
	accessSamples: SimState['telemetry']['accessSamples'];
}

export interface TelemetryMirror {
	summary: MetricsSummary | null;
	hourly: HourSample[];
	daily: { day: number; summary: MetricsSummary }[];
	impacts: ImpactReport[];
	ledger: DayLedger[];
	today: EconomyState['today'];
	economy: { cash: number; taxRates: EconomyState['taxRates']; policy: EconomyState['policy']; taxBase: EconomyState['taxBase']; funding: EconomyState['funding']; loans: Loan[]; demand: EconomyState['demand']; monthsNegative: number };
	/** Expected month, line by line, at today's rates and use. */
	projected: EconomyState['today'];
	utilities: UtilitiesState;
	outlook: { power: OutlookMonth[]; water: OutlookMonth[] };
	/** Storage installed: MWh and ML. */
	storage: { power: number; water: number };
	/** ML a day available now, by source. */
	waterSources: { mains: number; groundwater: number; works: number; desalination: number; total: number };
	game: GameState;
	goals: GoalStatus[];
	issues: Issue[];
	failedTripsToday: number;
	/** Real boardings per line: last 24 completed hours, and the hour in progress. */
	lineBoardHours: Record<number, number[]>;
	lineBoardNow: Record<number, number>;
	/** Passengers per stop (boardings + alightings): last 24 completed hours, and now. */
	stopUseHours: Record<number, number[]>;
	stopUseNow: Record<number, number>;
	/** Sim minute the telemetry was taken at. */
	tick: number;
}

export interface Frame {
	tick: number;
	speed: SpeedName;
	/** Sim minutes per real second actually achieved (≤ requested when overloaded). */
	rate: number;
	started: Trip[];
	ended: number[];
}

export type FromWorker =
	| { type: 'ready'; name: string; agentScale: number; tick: number; activeTrips: Trip[] }
	| { type: 'frame'; frame: Frame }
	| { type: 'network'; data: NetworkMirror }
	| { type: 'lines'; data: LinesMirror }
	| { type: 'buildings'; data: BuildingsMirror }
	| { type: 'parcels'; data: ParcelsMirror }
	| { type: 'flows'; data: FlowsMirror }
	| { type: 'telemetry'; data: TelemetryMirror }
	| { type: 'commandResult'; reqId: number; seq: number; result: CommandResult }
	| { type: 'snapshot'; reqId: number; state: SimState }
	| { type: 'queryResult'; reqId: number; data: unknown }
	| { type: 'error'; message: string };

// ── inspection payloads ───────────────────────────────────────

export type Inspection =
	| { kind: 'agent'; trip: Trip; person: { id: number; role: string; home: number; work: number; car: boolean; expectedCommuteMin: number } | null; homeName: string; destName: string; bottleneck: { seg: number; vc: number; name: string } | null }
	| { kind: 'vehicle'; line: number; lineName: string; mode: string; load: number; capacityPerHour: number; headwayMin: number; nextStop: string }
	| { kind: 'stop'; node: number; name: string; mode: string; lines: { id: number; name: string; color: string }[]; usePerHour: number; capacityPerHour: number; crowding: number }
	| { kind: 'segment'; seg: Segment; volAB: number; volBA: number; vc: number; timeMin: number; freeMin: number; walk: number; busPerHour: number }
	| { kind: 'building'; building: Building; residents: number; workers: number; assigned: number; landValue: number; accessNode: number; commute: number; problems: string[] }
	| { kind: 'none' };
