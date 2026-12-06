import type {
	BudgetCategory, BuildingKind, BuildingOrigin, Grade, Mode, PersonRole, RoadClass,
	SegmentKind, TaxSector, TransitMode, TripPurpose, Vec2, ZoneType,
} from './core/types';
import type { RngState } from './core/rng';

/**
 * The complete, serialisable simulation state.
 *
 * Rule: anything needed to continue the simulation identically after a
 * save/load lives here. Anything derivable (spatial indices, routing graphs,
 * shortest-path trees, line geometry) is rebuilt by `Simulation` from this.
 *
 * Collections indexed by id are dense arrays with `null` holes for deleted
 * entries, so iteration order (and therefore the simulation) is deterministic.
 */
/** 2: the real Copenhagen map (OSM). Version-1 saves were founded on the old Nørrebro model and its grid. */
export const SAVE_VERSION = 2;

// ── World (static) ────────────────────────────────────────────

export interface ParcelDef {
	id: number;
	x: number;
	z: number;
	area: number;
	neighbors: number[];
	water: boolean;
}

export interface BaselineBuildingDef {
	/** Stable key the renderer uses to find the source mesh (e.g. "housing:41"). */
	ref: string;
	kind: BuildingKind;
	x: number;
	z: number;
	footprint: number; // m²
	heightM: number;
}

export interface WorldDef {
	parcels: ParcelDef[];
	/** Water as triangles (3 points each) for point-in-water tests. */
	waterTris: Vec2[][];
	bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
}

// ── Network ───────────────────────────────────────────────────

export interface NetNode {
	id: number;
	x: number;
	z: number;
	y: number; // elevation
	/** Transit stop at this node. Bus stops sit on road nodes, metro stations on rail nodes. */
	stop: TransitMode | null;
	stopName: string;
	depot: boolean;
}

export interface Segment {
	id: number;
	a: number;
	b: number;
	kind: SegmentKind;
	roadClass: RoadClass; // ignored for rail
	lanes: number; // per direction
	oneWay: boolean; // a → b only
	speedKmh: number;
	grade: Grade;
	length: number;
	busLane: boolean;
	condition: number; // 0..1, decays without road funding
}

export interface NetworkState {
	nodes: (NetNode | null)[];
	segments: (Segment | null)[];
	/** Bumped on every topology/attribute change; derived graphs key off it. */
	version: number;
	/** Segments split in two (e.g. by a station or junction): old id → the two pieces. Missing in older saves. */
	splitInto?: Record<number, [number, number]>;
}

// ── Transit ───────────────────────────────────────────────────

export interface TransitLine {
	id: number;
	name: string;
	mode: TransitMode;
	color: string;
	stops: number[]; // node ids, in order
	circular: boolean;
	vehicles: number;
}

// ── Land use & buildings ──────────────────────────────────────

export interface Building {
	id: number;
	kind: BuildingKind;
	origin: BuildingOrigin;
	ref: string; // render key ('' for procedurally rendered buildings)
	x: number;
	z: number;
	parcel: number; // -1 if not on a parcel (baseline buildings outside the grid)
	footprint: number;
	level: number;
	/** Persons (residential), jobs (work places), student places (school). */
	capacity: number;
	health: number; // 0..1
	abandoned: boolean;
	daysUnhealthy: number;
	daysAbandoned: number;
	/** Yesterday's counters (scaled agents), used for health and economics. */
	visitsYesterday: number;
	visitsToday: number;
	workersToday: number;
	workersYesterday: number;
	/** Commercial: truckloads received today. Industrial: truckloads shipped today. */
	goodsDelivered: number;
	goodsYesterday: number;
	goodsNeeded: number;
	/** Most recent land value at this building (for revenue and display). */
	landValue: number;
	servicedToday: boolean;
	daysUnserviced: number;
}

// ── Agents ────────────────────────────────────────────────────

export interface PlanItem {
	kind: TripPurpose;
	/** Destination building id. */
	dest: number;
	/** Planned departure minute-of-day for the trip that leads here. */
	departAt: number;
	/** Minutes to stay at the destination (Infinity-free: use large value for home). */
	stayMin: number;
}

export type PersonState = 'home' | 'travel' | 'activity' | 'away';

export interface Person {
	id: number;
	home: number; // building id
	role: PersonRole;
	work: number; // building id or -1 (job / school)
	car: boolean;
	state: PersonState;
	at: number; // building id currently at (or destination while travelling)
	nextEventAt: number; // absolute sim minute
	plan: PlanItem[];
	planIdx: number;
	tripId: number; // active trip id or -1
	stayMin: number; // how long to stay after the current trip arrives
	expectedCommuteMin: number;
	lastCommuteMin: number;
	longCommuteDays: number;
	unemployedDays: number;
}

export interface Leg {
	mode: Mode;
	/** Network node path for walk/car legs (walk legs may be empty when walking off-network). */
	nodes: number[];
	/** Transit legs: which line and pattern indices. */
	line: number;
	fromIdx: number;
	toIdx: number;
	t0: number; // absolute sim minute
	t1: number;
	/** Off-network start/end points for walk legs (building ↔ access node). */
	from: Vec2 | null;
	to: Vec2 | null;
}

export interface Trip {
	id: number;
	person: number; // -1 for freight/service vehicles
	purpose: TripPurpose;
	mode: Mode; // main mode
	origin: number; // building id
	dest: number; // building id
	depart: number;
	arrive: number;
	legs: Leg[];
	/** Segment with the worst volume/capacity ratio on the route when planned. */
	bottleneckSeg: number;
	bottleneckVC: number;
	genCost: number;
}

// ── Flows ─────────────────────────────────────────────────────

/** Per-segment traffic counters, indexed by segment id. */
export interface FlowState {
	/** Smoothed vehicles/hour in a→b and b→a direction (pce, scaled to real vehicles). */
	volAB: number[];
	volBA: number[];
	/** Counters for the hour in progress. */
	curAB: number[];
	curBA: number[];
	/** Pedestrians per hour (smoothed / current). */
	walk: number[];
	curWalk: number[];
	/** Transit riders per hour on each line pattern edge: key `${line}:${idx}`. */
	ride: Record<string, number>;
	curRide: Record<string, number>;
	/** Boardings+alightings per hour at each stop node id. */
	stopUse: Record<number, number>;
	curStopUse: Record<number, number>;
	/** Boardings per line in the hour in progress (missing in older saves). */
	curBoard?: Record<number, number>;
	/** Congestion epoch = absolute hour index the smoothed values describe. */
	epoch: number;
}

// ── Economy ───────────────────────────────────────────────────

export interface Loan {
	id: number;
	principal: number;
	remaining: number;
	dailyPayment: number;
	daysLeft: number;
}

export type LedgerLine =
	| 'tax:residentialLow' | 'tax:residentialHigh' | 'tax:commercial' | 'tax:office' | 'tax:industrial'
	| 'fares:bus' | 'fares:metro'
	| 'upkeep:roads' | 'upkeep:bridges' | 'upkeep:tunnels' | 'upkeep:rail'
	| 'upkeep:busFleet' | 'upkeep:metroFleet' | 'upkeep:stations'
	| 'upkeep:services' | 'energy:imports' | 'energy:fuel'
	| 'loan:interest' | 'loan:principal'
	| 'capital:construction';

export interface DayLedger {
	day: number;
	lines: Partial<Record<LedgerLine, number>>; // + revenue, − expense
	/** Operating result: every line except capital construction. */
	net: number;
	cashEnd: number;
}

export interface EconomyState {
	cash: number;
	taxRates: Record<TaxSector, number>;
	funding: Record<BudgetCategory, number>; // 0.5..1.5
	loans: Loan[];
	nextLoanId: number;
	today: Partial<Record<LedgerLine, number>>;
	history: DayLedger[]; // last 90 days
	daysNegative: number;
	demand: { residential: number; commercial: number; office: number; industrial: number };
	/**
	 * Pre-tax daily tax base per ledger line, measured from yesterday's activity
	 * (estimated from capacity on day one). Taxes accrue hourly as base × rate / 24,
	 * so a tax change takes effect within the hour. Missing in older saves.
	 */
	taxBase?: Partial<Record<LedgerLine, number>>;
}

// ── Telemetry ─────────────────────────────────────────────────

export interface HourSample {
	hour: number; // absolute hour index
	trips: Record<Mode, number>; // completed trips (scaled persons)
	commuteSum: number;
	commuteN: number;
	leisureSum: number;
	leisureN: number;
	vehKm: number;
	avgVC: number;
	co2Kg: number;
	energyDemandMWh: number;
	energySupplyMWh: number;
}

export interface MetricsSummary {
	population: number;
	jobs: number;
	employed: number;
	unemployed: number;
	students: number;
	modalSplit: Record<Mode, number>; // fraction, rolling 24 h
	avgCommuteMin: number;
	avgLeisureMin: number;
	tripsPerDay: number;
	avgVC: number; // network mean volume/capacity
	congestedKm: number; // km of road above V/C 0.85
	co2TonnesDay: number;
	energyDemandMWhDay: number;
	renewableShare: number;
	lineRidership: Record<number, { perDay: number; maxLoad: number; headwayMin: number }>;
	catchment: { jobs15: number; jobs30: number; jobs45: number }; // city mean per resident (transit+walk)
	cash: number;
	netPerDay: number;
}

export type ImpactTargetKind = 'road' | 'track' | 'stop' | 'line' | 'service';

/** What a report watches for usage. */
export interface ImpactTarget {
	kind: ImpactTargetKind;
	segs?: number[]; // new segments (road / track)
	node?: number; // stop node
	building?: number; // service building
}

export interface ImpactReport {
	id: number;
	label: string;
	/** Usage tracking (missing in older saves). */
	target?: ImpactTarget;
	/** Usage per completed hour since it was built (most recent last, up to 48). */
	usage?: number[];
	/** Usage in the hour in progress; filled in when telemetry is published. */
	usageNow?: number;
	/** Building visit counter at the last hourly sample (service buildings). */
	usageMark?: number;
	createdAt: number; // sim minute
	at: Vec2;
	status: 'measuring' | 'done';
	readyAt: number;
	corridorSegs: number[];
	lines: number[];
	before: ImpactMetrics;
	after: ImpactMetrics | null;
}

export interface ImpactMetrics {
	modalSplit: Record<Mode, number>;
	avgCommuteMin: number;
	avgLeisureMin: number;
	corridorVC: number; // mean V/C on road segments within the corridor buffer
	corridorVolume: number;
	catchment: { jobs15: number; jobs30: number; jobs45: number }; // from the change location, transit+walk
	ridership: number; // riders/day on lines touching the corridor
}

export interface TelemetryState {
	hourly: HourSample[]; // last 7 days
	daily: { day: number; summary: MetricsSummary }[]; // last 90 days
	current: HourSample;
	tripLog: { mode: Mode; purpose: TripPurpose; minutes: number; arrive: number; scale: number }[]; // rolling 24 h
	failedTripsToday: number;
	impacts: ImpactReport[];
	nextImpactId: number;
	accessSamples: { node: number; jobs15: number; jobs30: number; jobs45: number; carJobs30: number }[];
	lastSummary: MetricsSummary | null;
	/** Real counts for the last 24 completed hours (oldest first). Missing in older saves. */
	lineBoardHours?: Record<number, number[]>;
	stopUseHours?: Record<number, number[]>;
}

// ── Root ──────────────────────────────────────────────────────

export interface SimState {
	version: number;
	seed: number;
	name: string;
	createdAt: number; // epoch ms (wall clock, informational)
	tick: number; // simulated minutes since founding
	agentScale: number; // persons represented by one agent
	rng: RngState;
	world: WorldDef;
	network: NetworkState;
	lines: (TransitLine | null)[];
	zones: ZoneType[]; // per parcel
	landValue: number[]; // per parcel
	parcelBuilding: number[]; // per parcel, building id or -1
	buildings: (Building | null)[];
	persons: (Person | null)[];
	trips: (Trip | null)[]; // active trips only (finished trips are nulled)
	nextTripId: number;
	freightQueue: { at: number; origin: number; dest: number; purpose: TripPurpose; returnTrip: boolean }[];
	flows: FlowState;
	economy: EconomyState;
	telemetry: TelemetryState;
	/** Seq number of the last applied player command (for change-log replay). */
	lastCommandSeq: number;
}

export function emptyHourSample(hour: number): HourSample {
	return {
		hour,
		trips: { walk: 0, car: 0, bus: 0, metro: 0 },
		commuteSum: 0, commuteN: 0, leisureSum: 0, leisureN: 0,
		vehKm: 0, avgVC: 0, co2Kg: 0, energyDemandMWh: 0, energySupplyMWh: 0,
	};
}
