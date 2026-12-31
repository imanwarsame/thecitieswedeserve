import type { Simulation } from '../Simulation';
import type { BuildingKind, UtilityKind } from '../core/types';
import { KIND_SPECS, POWER, WATER } from '../config';
import { monthOf } from '../calendar';
import { counts } from '../agents/population';

/**
 * How much electricity and water every building uses, hour by hour: a daily
 * profile per kind of building × the people in it × the season. Shares of a
 * day, normalised below so each profile sums to 1.
 */
type Profile = readonly number[];
const norm = (p: number[]): Profile => {
	const s = p.reduce((a, b) => a + b, 0);
	return p.map(v => v / s);
};

const POWER_PROFILE: Partial<Record<BuildingKind, Profile>> = {
	residential: norm([0.45, 0.4, 0.38, 0.38, 0.4, 0.45, 0.6, 0.8, 0.75, 0.6, 0.55, 0.55, 0.6, 0.6, 0.55, 0.6, 0.75, 0.95, 1.1, 1.1, 1, 0.85, 0.7, 0.55]),
	office: norm([0.3, 0.3, 0.3, 0.3, 0.3, 0.32, 0.4, 0.6, 0.85, 1, 1, 1, 0.95, 1, 1, 0.95, 0.85, 0.7, 0.5, 0.4, 0.35, 0.3, 0.3, 0.3]),
	commercial: norm([0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.35, 0.5, 0.7, 0.85, 1, 1, 1, 1, 1, 1, 1, 1, 0.9, 0.75, 0.55, 0.4, 0.35, 0.3]),
	industrial: norm([0.6, 0.6, 0.6, 0.6, 0.6, 0.7, 0.9, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0.9, 0.8, 0.7, 0.7, 0.6, 0.6, 0.6]),
	school: norm([0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.3, 0.6, 1, 1, 1, 1, 0.9, 1, 0.9, 0.7, 0.4, 0.3, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2]),
	leisure: norm([0.25, 0.2, 0.2, 0.2, 0.2, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 0.7, 0.7, 0.8, 0.9, 1, 1, 1, 1, 0.9, 0.7, 0.5, 0.3]),
	serviceDepot: norm(new Array(24).fill(1)),
	dataCentre: norm(new Array(24).fill(1)),
};

const WATER_PROFILE: Partial<Record<BuildingKind, Profile>> = {
	residential: norm([0.25, 0.15, 0.12, 0.12, 0.2, 0.5, 1.2, 1.7, 1.5, 1.1, 0.9, 0.85, 0.9, 0.85, 0.8, 0.85, 1, 1.25, 1.4, 1.35, 1.2, 1, 0.75, 0.45]),
	office: norm([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.3, 0.8, 1.2, 1.3, 1.3, 1.4, 1.5, 1.3, 1.2, 1.1, 0.9, 0.5, 0.3, 0.2, 0.15, 0.1, 0.1, 0.1]),
	commercial: norm([0.15, 0.1, 0.1, 0.1, 0.1, 0.2, 0.4, 0.7, 0.9, 1, 1.1, 1.3, 1.4, 1.2, 1, 1, 1.1, 1.3, 1.4, 1.2, 0.9, 0.6, 0.4, 0.2]),
	industrial: norm([0.7, 0.7, 0.7, 0.7, 0.7, 0.8, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0.9, 0.8, 0.8, 0.8, 0.7, 0.7, 0.7]),
	school: norm([0.05, 0.05, 0.05, 0.05, 0.05, 0.1, 0.3, 0.9, 1.3, 1.3, 1.3, 1.4, 1.3, 1.1, 0.9, 0.6, 0.3, 0.2, 0.1, 0.05, 0.05, 0.05, 0.05, 0.05]),
	leisure: norm([0.2, 0.1, 0.1, 0.1, 0.1, 0.2, 0.4, 0.6, 0.6, 0.7, 0.8, 0.9, 1, 0.9, 0.9, 1, 1.2, 1.3, 1.3, 1.2, 1, 0.8, 0.5, 0.3]),
	serviceDepot: norm(new Array(24).fill(1)),
};

/** Seasonal and long-run factor on electricity use in month `day` of the game. */
export function powerFactor(day: number): number {
	const winter = Math.cos((monthOf(day) / 12) * Math.PI * 2); // January 1, July −1
	return (1 + POWER.winterSwing * winter) * Math.pow(1 + POWER.electrificationPerMonth, Math.max(0, day));
}

/** Seasonal factor on water use. */
export function waterFactor(day: number): number {
	return 1 + WATER.summerSwing * Math.cos(((monthOf(day) - 6) / 12) * Math.PI * 2); // July peak
}

/** Share of their yearly best that the wells yield this month. */
export function wellYield(day: number): number {
	return 1 - WATER.summerYieldDrop * Math.max(0, Math.cos(((monthOf(day) - 7) / 12) * Math.PI * 2)); // lowest in August
}

/** Daylight curve: MW per MW installed. Copenhagen gets ~17 h of light in June and ~7 h in December. */
export function solarFactor(day: number, hour: number): number {
	const summer = Math.cos(((monthOf(day) - 5.5) / 12) * Math.PI * 2);
	const half = 6 + 2.5 * summer;
	const x = (hour + 0.5 - 12.5) / half;
	return Math.abs(x) >= 1 ? 0 : Math.cos((x * Math.PI) / 2) * (0.5 + 0.24 * summer);
}

/** Wind: windier in winter, gusty through the day; repeatable for a given hour. */
export function windFactor(day: number, hour: number): number {
	const season = 0.42 + 0.1 * Math.cos((monthOf(day) / 12) * Math.PI * 2);
	const t = day * 24 + hour;
	const gust = 0.17 * Math.sin(t * 0.21 + 1.3) + 0.09 * Math.sin(t * 0.063) + 0.05 * Math.sin(t * 0.9);
	return Math.max(0.05, Math.min(0.95, season + gust));
}

/** People using a building's utilities: real residents, or typical staffing. */
function users(sim: Simulation, residents: Float64Array, id: number): number {
	const b = sim.state.buildings[id]!;
	return b.kind === 'residential' ? residents[id] * sim.state.agentScale : b.capacity * 0.85;
}

/**
 * Average daily use per building at the yearly-mean season (MWh or ML), before
 * the monthly factor. The hourly loop multiplies this by the profile.
 */
export function dailyUse(sim: Simulation, kind: UtilityKind): Float64Array {
	const st = sim.state;
	const out = new Float64Array(st.buildings.length);
	const { residents } = counts(sim);
	for (const b of st.buildings) {
		if (!b || b.abandoned || b.openAt > st.tick) continue;
		const spec = KIND_SPECS[b.kind];
		const perCap = kind === 'power' ? spec.kWhPerCapDay / 1000 : spec.litresPerCapDay / 1e6;
		if (perCap > 0) out[b.id] = perCap * users(sim, residents, b.id);
		else if (b.kind === 'dataCentre' && kind === 'power') out[b.id] = 8 * 24;
	}
	return out;
}

export function profileOf(kind: UtilityKind, building: BuildingKind): Profile {
	return (kind === 'power' ? POWER_PROFILE : WATER_PROFILE)[building] ?? (kind === 'power' ? POWER_PROFILE : WATER_PROFILE).serviceDepot!;
}

/** Trains drawing traction current, MW averaged over an hour. */
export function tractionMW(sim: Simulation): number {
	let mw = 0;
	for (const p of sim.patterns.values()) {
		if (!p.valid || p.mode !== 'metro' || !isFinite(p.headwayMin)) continue;
		mw += ((60 / p.headwayMin) * (p.lengthM / 1000) * POWER.metroKWhPerTrainKm) / 1000;
	}
	return mw;
}

/** City totals for each hour of the day at the yearly mean, from the current buildings and people. */
export function dayProfile(sim: Simulation, kind: UtilityKind, use = dailyUse(sim, kind)): number[] {
	const out = new Array<number>(24).fill(0);
	for (const b of sim.state.buildings) {
		if (!b || !use[b.id]) continue;
		const p = profileOf(kind, b.kind);
		for (let h = 0; h < 24; h++) out[h] += use[b.id] * p[h];
	}
	return out;
}
