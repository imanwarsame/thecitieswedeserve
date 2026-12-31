import type { BuildingKind, Grade, HousingProject, RoadClass, TaxKind, TransitMode, ZoneType } from './core/types';

/**
 * Every tunable number in the simulation lives here so balancing does not
 * mean hunting through systems. Units are in the names.
 */

// ── Time ──────────────────────────────────────────────────────

/** Speed presets: simulated minutes per real second. One simulated day stands for a month (see calendar.ts). */
export const SPEEDS = {
	paused: 0,
	normal: 24, // a month a minute
	fast: 72, // a month in 20 s
	ultra: 180, // a month in 8 s, if the machine keeps up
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
	costPerMetre: number; // euros, at ground level with the default lanes
	upkeepPerMetreMonth: number;
	walkable: boolean;
	zoningAccess: boolean; // can parcels front onto it
	noise: number; // relative noise weight per vehicle
}

export const ROAD_SPECS: Record<RoadClass, RoadClassSpec> = {
	local: { defaultLanes: 1, maxLanes: 1, defaultSpeedKmh: 30, capacityPerLane: 600, costPerMetre: 3_000, upkeepPerMetreMonth: 4, walkable: true, zoningAccess: true, noise: 0.5 },
	collector: { defaultLanes: 1, maxLanes: 2, defaultSpeedKmh: 40, capacityPerLane: 900, costPerMetre: 5_000, upkeepPerMetreMonth: 6, walkable: true, zoningAccess: true, noise: 0.8 },
	arterial: { defaultLanes: 2, maxLanes: 3, defaultSpeedKmh: 50, capacityPerLane: 1200, costPerMetre: 9_000, upkeepPerMetreMonth: 10, walkable: true, zoningAccess: true, noise: 1.0 },
	highway: { defaultLanes: 3, maxLanes: 4, defaultSpeedKmh: 90, capacityPerLane: 1900, costPerMetre: 20_000, upkeepPerMetreMonth: 20, walkable: false, zoningAccess: false, noise: 1.6 },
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
	elevated: { costMultiplier: 3, upkeepMultiplier: 2.5, elevation: 5 },
	bridge: { costMultiplier: 4, upkeepMultiplier: 3.5, elevation: 5 },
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
	costPerMetre: 20_000,
	upkeepPerMetreMonth: 25,
	speedKmh: 70,
};

// ── Transit ───────────────────────────────────────────────────

export interface TransitSpec {
	vehicleCapacity: number;
	vehicleCost: number; // purchase
	vehicleUpkeepMonth: number;
	stopCost: number;
	stopUpkeepMonth: number;
	stopCapacityPerHour: number; // platform throughput before crowding delay
	fare: number; // euros earned per boarding (most riders hold passes)
	dwellMin: number;
	layoverMin: number;
	/** Bus pce for road congestion. */
	pce: number;
}

export const TRANSIT_SPECS: Record<TransitMode, TransitSpec> = {
	bus: { vehicleCapacity: 80, vehicleCost: 400_000, vehicleUpkeepMonth: 22_000, stopCost: 40_000, stopUpkeepMonth: 150, stopCapacityPerHour: 1_200, fare: 1.6, dwellMin: 0.4, layoverMin: 3, pce: 3 },
	metro: { vehicleCapacity: 900, vehicleCost: 8_000_000, vehicleUpkeepMonth: 110_000, stopCost: 60_000_000, stopUpkeepMonth: 90_000, stopCapacityPerHour: 9_000, fare: 2, dwellMin: 0.5, layoverMin: 4, pce: 0 },
};

export const DEPOT_COST = 40_000_000;
export const DEPOT_UPKEEP_MONTH = 120_000;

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
	/** Share of a congestion charge that drivers feel on each trip (exemptions, employers paying). */
	chargePerception: 0.55,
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
	targetAgents: 6_500,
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
	cost: number; // euros; only for player-placed kinds
	upkeepMonth: number;
	/** Months from ordering to opening. */
	buildMonths: number;
	/** Free land needed, m². */
	siteM2: number;
	/** Electricity on a typical spring day, per resident / job / pupil. */
	kWhPerCapDay: number;
	/** Drinking water per resident / job / pupil per day. */
	litresPerCapDay: number;
	visitorsPerCapDay: number; // leisure/shop attraction
	/** Plants: MW; battery: MWh; waterworks and desalination: ML/day; water tower: ML; pumping station: ML/hour. */
	rating: number;
}

const base = { perLevel: 0, maxLevel: 1, floorsPerLevel: 0, cost: 0, upkeepMonth: 0, buildMonths: 0, siteM2: 150, kWhPerCapDay: 0, litresPerCapDay: 0, visitorsPerCapDay: 0, rating: 0 };

export const KIND_SPECS: Record<BuildingKind, KindSpec> = {
	residential: { ...base, perLevel: 14, maxLevel: 5, floorsPerLevel: 1, buildMonths: 2, kWhPerCapDay: 4, litresPerCapDay: 103 },
	commercial: { ...base, perLevel: 10, maxLevel: 4, floorsPerLevel: 1, buildMonths: 2, kWhPerCapDay: 14, litresPerCapDay: 60, visitorsPerCapDay: 4 },
	office: { ...base, perLevel: 24, maxLevel: 6, floorsPerLevel: 2, buildMonths: 3, kWhPerCapDay: 9, litresPerCapDay: 25 },
	industrial: { ...base, perLevel: 16, maxLevel: 3, floorsPerLevel: 1, buildMonths: 2, kWhPerCapDay: 40, litresPerCapDay: 250 },
	school: { ...base, floorsPerLevel: 2, cost: 28_000_000, upkeepMonth: 260_000, buildMonths: 4, siteM2: 1_100, kWhPerCapDay: 1.2, litresPerCapDay: 15 },
	leisure: { ...base, floorsPerLevel: 2, cost: 18_000_000, upkeepMonth: 140_000, buildMonths: 3, siteM2: 700, kWhPerCapDay: 12, litresPerCapDay: 150, visitorsPerCapDay: 6 },
	park: { ...base, cost: 2_500_000, upkeepMonth: 15_000, buildMonths: 1, siteM2: 600, visitorsPerCapDay: 3 },
	// Rooftop panels on the buildings around the point clicked: cost, upkeep and MW are per 1,000 m² of roof.
	solar: { ...base, cost: 110_000, upkeepMonth: 400, buildMonths: 1, siteM2: 0, rating: 0.13 },
	wind: { ...base, cost: 16_000_000, upkeepMonth: 45_000, buildMonths: 3, siteM2: 150, rating: 8 },
	gas: { ...base, floorsPerLevel: 1, cost: 38_000_000, upkeepMonth: 220_000, buildMonths: 5, siteM2: 900, rating: 40 },
	battery: { ...base, floorsPerLevel: 1, cost: 14_000_000, upkeepMonth: 25_000, buildMonths: 2, siteM2: 450, rating: 60 },
	substation: { ...base, floorsPerLevel: 1, cost: 9_000_000, upkeepMonth: 18_000, buildMonths: 2, siteM2: 300, rating: 30 },
	waterworks: { ...base, floorsPerLevel: 1, cost: 26_000_000, upkeepMonth: 130_000, buildMonths: 3, siteM2: 900, rating: 5 },
	desalination: { ...base, floorsPerLevel: 1, cost: 60_000_000, upkeepMonth: 320_000, buildMonths: 5, siteM2: 1_000, rating: 10 },
	waterTower: { ...base, floorsPerLevel: 5, cost: 7_000_000, upkeepMonth: 12_000, buildMonths: 2, siteM2: 250, rating: 4 },
	pumpStation: { ...base, floorsPerLevel: 1, cost: 6_000_000, upkeepMonth: 15_000, buildMonths: 2, siteM2: 200, rating: 0.3 },
	dataCentre: { ...base, floorsPerLevel: 2 },
	serviceDepot: { ...base, floorsPerLevel: 1, cost: 12_000_000, upkeepMonth: 160_000, buildMonths: 2, siteM2: 700, kWhPerCapDay: 10, litresPerCapDay: 80 },
};

/** Fixed capacities for player-placed service buildings. */
export const SERVICE_CAPACITY: Partial<Record<BuildingKind, number>> = {
	school: 600, // student places
	leisure: 80, // jobs
	serviceDepot: 40, // jobs
};

export interface HousingSpec {
	name: string;
	homes: number;
	people: number;
	floors: number;
	siteM2: number;
	/** What the city pays: land, streets and the affordable share. Buyers fund the rest. */
	cost: number;
	buildMonths: number;
}

export const HOUSING: Record<HousingProject, HousingSpec> = {
	terraces: { name: 'Terraced houses', homes: 60, people: 150, floors: 3, siteM2: 900, cost: 4_000_000, buildMonths: 2 },
	courtyard: { name: 'Courtyard block', homes: 240, people: 520, floors: 6, siteM2: 1_500, cost: 13_000_000, buildMonths: 3 },
	tower: { name: 'Residential tower', homes: 520, people: 1_080, floors: 24, siteM2: 1_100, cost: 30_000_000, buildMonths: 5 },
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
	/** Clear strip either side of a carriageway that nothing is built on. */
	roadSetbackM: 3,
	zoneAccessM: 70, // parcel centre must be this close to a zonable road
	baseLandValue: 100,
	metroCatchmentM: 500,
	busCatchmentM: 300,
	parkRadiusM: 350,
	schoolRadiusM: 900,
	industryPollutionM: 300,
	accessSampleGridM: 220,
	maxSpawnsPerMonth: 30,
	abandonAfterMonths: 5,
	demolishAbandonedAfterMonths: 8,
	upgradeLandValue: [0, 110, 140, 175, 215, 260],
};

// ── Utilities ─────────────────────────────────────────────────

export const POWER = {
	/** Radius of roofs a rooftop-solar scheme covers. */
	solarRadiusM: 110,
	batteryMW: 20, // charge / discharge rate per battery site
	gasCO2tPerMWh: 0.4,
	importCO2tPerMWh: 0.16, // Nordic grid mix
	importPricePerMWh: 92,
	gasFuelPerMWh: 78,
	/** What customers pay the city's utility per MWh supplied. */
	tariffPerMWh: 125,
	metroKWhPerTrainKm: 12,
	desalinationMWhPerML: 3.5,
	/** Heat pumps and electric cars: demand creeps up every month. */
	electrificationPerMonth: 0.004,
	/** Winter evenings need this much more than the yearly mean. */
	winterSwing: 0.2,
	/** Size of the existing system relative to the expected first-winter peak. */
	importShareOfWinterPeak: 0.9,
	gasShareOfWinterPeak: 0.1,
	/** One existing substation per this many MW of winter peak. */
	mwPerDistrict: 22,
} as const;

export const WATER = {
	/** Long-distance main from the regional lakes, relative to the average day's demand. */
	mainsShareOfDemand: 0.94,
	/** The city's own groundwater wells, same basis. */
	groundwaterShareOfDemand: 0.14,
	/** Existing reservoirs, as a share of a day's demand. */
	storageShareOfDemand: 0.3,
	/** Wells yield less when the water table drops in summer. */
	summerYieldDrop: 0.3,
	/** Hot months push demand up by this much over the yearly mean. */
	summerSwing: 0.13,
	purchasePerML: 620,
	treatmentPerML: 260,
	desalinationPerML: 540,
	tariffPerML: 1_350,
	mlPerDistrict: 3.6,
} as const;

export const TRAFFIC_CO2 = { carKgPerKm: 0.17, truckKgPerKm: 0.9 } as const;

// ── Economy ───────────────────────────────────────────────────

export interface TaxSpec { name: string; min: number; max: number; step: number; default: number; unit: string }

export const TAXES: Record<TaxKind, TaxSpec> = {
	income: { name: 'Income tax', min: 0.18, max: 0.32, step: 0.005, default: 0.235, unit: 'of wages' },
	property: { name: 'Property tax', min: 0, max: 0.015, step: 0.0005, default: 0.005, unit: 'of value a year' },
	business: { name: 'Business tax', min: 0, max: 0.05, step: 0.0025, default: 0.015, unit: 'of turnover' },
};

export const POLICY = {
	maxCongestionCharge: 10,
	maxFareFactor: 2,
};

export const ECONOMY = {
	startingCash: 150_000_000,
	wageMonth: 4_330,
	/** Schools, care, culture and administration per resident. */
	coreServicesPerResidentMonth: 455,
	propertyValuePerResident: 60_000,
	officeTurnoverMonth: 8_000,
	shopSpendPerVisit: 22,
	freightValuePerTruck: 1_600,
	/** Opening surplus per resident; the state's equalisation payment is set to land on it. */
	openingSurplusPerResident: 14,
	/** Share of workers with a job once the founding hires are done. */
	settledEmployment: 0.98,
	/** Typical bus/metro boardings per resident per day, until real ones are counted. */
	expectedBoardings: 0.35,
	loanRateAnnual: 0.04,
	loanTermMonths: 120,
	maxLoans: 4,
	loanSizes: [50_000_000, 150_000_000, 400_000_000],
	trucksPerCommercialJobDay: 1 / 30,
	trucksPerIndustrialJobDay: 1 / 18,
	serviceRadiusM: 2_500,
	/** Months in the red before the state steps in. */
	bankruptcyMonths: 6,
};

// ── Cost-benefit ──────────────────────────────────────────────

/** What a project is worth to the city as a whole. Rounded values in the range European appraisals use. */
export const APPRAISAL = {
	years: 30,
	discountRate: 0.035,
	timePerHour: 16,
	workdaysPerYear: 230,
	/** Typical door-to-door time a bus or metro ride saves its passenger. */
	minutesSavedPerRide: 6,
	/** Car kilometres each ride takes off the road, and what each costs others in jams, noise and accidents. */
	carKmAvoidedPerRide: 1.2,
	carHarmPerKm: 0.25,
	co2PerTonne: 120,
	/** What a cut costs homes and businesses. */
	powerCutPerMWh: 8_000,
	waterCutPerML: 20_000,
	/** Worth of supply held ready for a cold winter, a dry summer or a failure, a year. */
	reservePerMW: 60_000,
	reservePerMLDay: 300_000,
	stationPerMW: 40_000,
	stationPerMLDay: 80_000,
	/** What an extra home is worth a year to those who would otherwise go without or pay more. */
	homePerYear: 3_000,
	visit: { park: 2.5, leisure: 8, school: 40 } as Partial<Record<BuildingKind, number>>,
	/** Yearly road upkeep as a share of what it cost to build. */
	roadUpkeepShare: 0.015,
	/** Hours of peak in a day that a supply gap lasts. */
	peakHours: 3,
};

// ── The term ──────────────────────────────────────────────────

export const TERM = {
	months: 48,
	/** Approval needed on election day. */
	winApproval: 50,
	startApproval: 55,
	/** Lose office after this many months in a row below `ousterApproval`. */
	ousterApproval: 25,
	ousterMonths: 6,
	eventChancePerMonth: 0.22,
	firstEventMonth: 3,
};

/** Speed reduction curve for roads in poor condition. */
export function conditionSpeedFactor(condition: number): number {
	return 0.55 + 0.45 * Math.max(0, Math.min(1, condition));
}
