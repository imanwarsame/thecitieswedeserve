import type { BuildingKind, Grade, RoadClass, TransitMode, ZoneType } from './core/types';

/**
 * Every tunable number in the simulation lives here so balancing does not
 * mean hunting through systems. Units are in the names.
 */

// ── Time ──────────────────────────────────────────────────────

/** Speed presets: simulated minutes per real second. */
export const SPEEDS = {
	paused: 0,
	normal: 6, // 1 game day ≈ 4 real minutes
	fast: 18,
	ultra: 60,
} as const;
export type SpeedName = keyof typeof SPEEDS;

/** Max ticks a runner may execute per real frame before letting game time lag (spiral-of-death guard). */
export const MAX_TICKS_PER_FRAME = 40;

// ── Roads ─────────────────────────────────────────────────────

export interface RoadClassSpec {
	defaultLanes: number; // per direction
	maxLanes: number;
	defaultSpeedKmh: number;
	capacityPerLane: number; // vehicles / hour / lane
	costPerMetre: number; // construction, at ground grade, per lane-direction pair
	upkeepPerMetreDay: number;
	walkable: boolean;
	zoningAccess: boolean; // can parcels front onto it
	noise: number; // relative noise weight per vehicle
}

export const ROAD_SPECS: Record<RoadClass, RoadClassSpec> = {
	local: { defaultLanes: 1, maxLanes: 1, defaultSpeedKmh: 30, capacityPerLane: 600, costPerMetre: 60, upkeepPerMetreDay: 0.24, walkable: true, zoningAccess: true, noise: 0.5 },
	collector: { defaultLanes: 1, maxLanes: 2, defaultSpeedKmh: 40, capacityPerLane: 900, costPerMetre: 100, upkeepPerMetreDay: 0.4, walkable: true, zoningAccess: true, noise: 0.8 },
	arterial: { defaultLanes: 2, maxLanes: 3, defaultSpeedKmh: 50, capacityPerLane: 1200, costPerMetre: 160, upkeepPerMetreDay: 0.64, walkable: true, zoningAccess: true, noise: 1.0 },
	highway: { defaultLanes: 3, maxLanes: 4, defaultSpeedKmh: 90, capacityPerLane: 1900, costPerMetre: 320, upkeepPerMetreDay: 1.28, walkable: false, zoningAccess: false, noise: 1.6 },
};

export interface GradeSpec {
	costMultiplier: number;
	upkeepMultiplier: number;
	/** Deck / track elevation in metres. */
	elevation: number;
}

export const GRADE_SPECS: Record<Grade, GradeSpec> = {
	ground: { costMultiplier: 1, upkeepMultiplier: 1, elevation: 0 },
	// Minimum deck heights: road clearance under a viaduct (5 m); low canal bridges like Copenhagen's.
	elevated: { costMultiplier: 3.5, upkeepMultiplier: 2.5, elevation: 5 },
	bridge: { costMultiplier: 5, upkeepMultiplier: 3.5, elevation: 5 },
	tunnel: { costMultiplier: 6, upkeepMultiplier: 4, elevation: -6 },
};

/** Max sustained gradient (rise/run). */
export const MAX_GRADE_ROAD = 0.08; // short urban ramps (underpasses, bridge approaches)
export const MAX_GRADE_RAIL = 0.04;
/** Vertical clearance needed above a crossing ground segment / water. */
export const MIN_CLEARANCE_M = 5;
export const WATER_CLEARANCE_M = 4.5;
/** A tunnel passing under water must be at least this deep (water + cover). */
export const TUNNEL_UNDER_WATER_M = -6;
/** Max depth difference considered "same level" when splitting at crossings. */
export const SAME_LEVEL_EPS_M = 1.0;
/** Snap radius for joining a new road onto an existing node / segment. */
export const SNAP_NODE_M = 14;
export const SNAP_SEGMENT_M = 10;
/** Sampling step when computing an elevation profile. */
export const PROFILE_STEP_M = 10;

export const RAIL = {
	costPerMetre: 260,
	upkeepPerMetreDay: 0.9,
	speedKmh: 70,
};

// ── Transit ───────────────────────────────────────────────────

export interface TransitSpec {
	vehicleCapacity: number;
	vehicleCost: number; // purchase
	vehicleUpkeepDay: number;
	stopCost: number;
	stopUpkeepDay: number;
	stopCapacityPerHour: number; // platform throughput before crowding delay
	fare: number;
	dwellMin: number;
	layoverMin: number;
	/** Bus pce for road congestion. */
	pce: number;
}

export const TRANSIT_SPECS: Record<TransitMode, TransitSpec> = {
	bus: { vehicleCapacity: 80, vehicleCost: 4_000, vehicleUpkeepDay: 260, stopCost: 400, stopUpkeepDay: 4, stopCapacityPerHour: 1_200, fare: 2, dwellMin: 0.4, layoverMin: 3, pce: 3 },
	metro: { vehicleCapacity: 900, vehicleCost: 60_000, vehicleUpkeepDay: 1_800, stopCost: 30_000, stopUpkeepDay: 120, stopCapacityPerHour: 9_000, fare: 3, dwellMin: 0.5, layoverMin: 4, pce: 0 },
};

export const DEPOT_COST = 50_000;
export const DEPOT_UPKEEP_DAY = 200;

// ── Behaviour / mode choice ───────────────────────────────────

export const BEHAVIOUR = {
	walkSpeedMPerMin: 80, // 4.8 km/h
	walkDetour: 1.3,
	maxWalkMin: 45,
	walkWeight: 1.5, // walking minutes feel longer
	waitWeight: 1.8,
	boardingPenaltyMin: 4, // also acts as the transfer penalty
	valueOfTimePerMin: 0.25, // currency per minute (15/h)
	/** Most regular riders hold passes, so the per-trip fare weighs far less than its cash value. */
	farePerception: 0.3,
	carCostPerKm: 0.22,
	carParkingMin: 5, // finding a space in a dense inner city
	/** Parking fee per car trip (currency): inner-city paid parking. */
	carParkingCharge: 1.5,
	carAccessMin: 2, // walking to and from where the car is parked
	logitTheta: 0.12, // per generalised minute
	carOwnership: 0.62,
	stationAccessRadiusM: 260,
	buildingAccessRadiusM: 320,
	congestionSmoothing: 0.5, // weight of the newest hour in the flow average
	bprAlpha: 0.15,
	bprBeta: 4,
	junctionDelayMin: 0.15,
	maxTripGenMin: 150,
};

// ── Agents ────────────────────────────────────────────────────

export const AGENTS = {
	/** Aim for roughly this many simulated agents; agentScale is chosen at city creation. */
	targetAgents: 9_000,
	shareWorkers: 0.58,
	shareStudents: 0.17, // remainder retirees / not in labour force
	workStartMeanMin: 8 * 60 + 30,
	workStartSdMin: 50,
	workHours: 8.5,
	schoolStartMin: 8 * 60,
	schoolEndMin: 15 * 60,
	afterWorkLeisureProb: 0.32,
	retireeOutings: 1.6,
	maxCommuteBeforeMoveMin: 80,
};

// ── Land use & buildings ──────────────────────────────────────

export interface KindSpec {
	/** Persons (residential) or jobs (others) per level per 100 m² of footprint (clamped). */
	perLevel: number;
	maxLevel: number;
	floorsPerLevel: number;
	cost: number; // only for player-placed kinds
	upkeepDay: number;
	energyKWhPerCapDay: number;
	visitorsPerCapDay: number; // leisure/shop attraction
}

export const KIND_SPECS: Record<BuildingKind, KindSpec> = {
	residential: { perLevel: 14, maxLevel: 5, floorsPerLevel: 1, cost: 0, upkeepDay: 0, energyKWhPerCapDay: 6, visitorsPerCapDay: 0 },
	commercial: { perLevel: 10, maxLevel: 4, floorsPerLevel: 1, cost: 0, upkeepDay: 0, energyKWhPerCapDay: 25, visitorsPerCapDay: 4 },
	office: { perLevel: 24, maxLevel: 6, floorsPerLevel: 2, cost: 0, upkeepDay: 0, energyKWhPerCapDay: 18, visitorsPerCapDay: 0 },
	industrial: { perLevel: 16, maxLevel: 3, floorsPerLevel: 1, cost: 0, upkeepDay: 0, energyKWhPerCapDay: 40, visitorsPerCapDay: 0 },
	school: { perLevel: 0, maxLevel: 1, floorsPerLevel: 2, cost: 40_000, upkeepDay: 300, energyKWhPerCapDay: 4, visitorsPerCapDay: 0 },
	leisure: { perLevel: 0, maxLevel: 1, floorsPerLevel: 2, cost: 30_000, upkeepDay: 180, energyKWhPerCapDay: 8, visitorsPerCapDay: 6 },
	park: { perLevel: 0, maxLevel: 1, floorsPerLevel: 0, cost: 8_000, upkeepDay: 40, energyKWhPerCapDay: 0, visitorsPerCapDay: 3 },
	solar: { perLevel: 0, maxLevel: 1, floorsPerLevel: 0, cost: 25_000, upkeepDay: 30, energyKWhPerCapDay: 0, visitorsPerCapDay: 0 },
	wind: { perLevel: 0, maxLevel: 1, floorsPerLevel: 0, cost: 35_000, upkeepDay: 50, energyKWhPerCapDay: 0, visitorsPerCapDay: 0 },
	gas: { perLevel: 0, maxLevel: 1, floorsPerLevel: 0, cost: 90_000, upkeepDay: 400, energyKWhPerCapDay: 0, visitorsPerCapDay: 0 },
	dataCentre: { perLevel: 0, maxLevel: 1, floorsPerLevel: 2, cost: 0, upkeepDay: 0, energyKWhPerCapDay: 0, visitorsPerCapDay: 0 },
	serviceDepot: { perLevel: 0, maxLevel: 1, floorsPerLevel: 1, cost: 45_000, upkeepDay: 350, energyKWhPerCapDay: 10, visitorsPerCapDay: 0 },
};

/** Fixed capacities for player-placed service buildings. */
export const SERVICE_CAPACITY: Partial<Record<BuildingKind, number>> = {
	school: 600, // student places
	leisure: 80, // jobs
	serviceDepot: 40, // jobs
};

export const ZONE_TO_KIND: Record<Exclude<ZoneType, 'none'>, BuildingKind> = {
	residential: 'residential',
	residentialHigh: 'residential',
	commercial: 'commercial',
	office: 'office',
	industrial: 'industrial',
};

export const ZONE_MAX_LEVEL: Record<Exclude<ZoneType, 'none'>, number> = {
	residential: 2,
	residentialHigh: 5,
	commercial: 3,
	office: 5,
	industrial: 3,
};

export const LAND = {
	zoneAccessM: 70, // parcel centre must be this close to a zonable road
	baseLandValue: 100,
	metroCatchmentM: 500,
	busCatchmentM: 300,
	parkRadiusM: 350,
	schoolRadiusM: 900,
	industryPollutionM: 300,
	accessSampleGridM: 220,
	maxSpawnsPerDay: 24,
	abandonAfterDays: 5,
	demolishAbandonedAfterDays: 12,
	upgradeLandValue: [0, 110, 140, 175, 215, 260],
};

// ── Energy ────────────────────────────────────────────────────

export const ENERGY = {
	solarMW: 5,
	windMW: 3,
	gasMW: 60,
	dataCentreMW: 8,
	gasCO2tPerMWh: 0.4,
	importCO2tPerMWh: 0.3,
	importPricePerMWh: 140,
	gasFuelPerMWh: 55,
	carKgCO2PerKm: 0.17,
	truckKgCO2PerKm: 0.9,
	busKgCO2PerKm: 1.1,
	metroKWhPerTrainKm: 12,
};

// ── Economy ───────────────────────────────────────────────────

export const ECONOMY = {
	startingCash: 5_000_000,
	defaultTax: 0.09,
	minTax: 0,
	maxTax: 0.25,
	wagePerWorkerDay: 140,
	officeProductivityDay: 230,
	shopSpendPerVisit: 22,
	freightValuePerTruck: 1_600,
	propertyValuePerResidentDay: 4,
	loanRateAnnual: 0.06,
	loanTermDays: 360,
	maxLoans: 3,
	loanSizes: [250_000, 750_000, 2_000_000],
	trucksPerCommercialJobDay: 1 / 30,
	trucksPerIndustrialJobDay: 1 / 18,
	serviceTripsPerResidentialBuilding: 0.12,
	serviceRadiusM: 2_500,
	importTruckPremium: 0.6, // extra cost share when goods are imported
	bankruptcyDays: 7,
};

/** Speed reduction curve for roads in poor condition. */
export function conditionSpeedFactor(condition: number): number {
	return 0.55 + 0.45 * Math.max(0, Math.min(1, condition));
}
