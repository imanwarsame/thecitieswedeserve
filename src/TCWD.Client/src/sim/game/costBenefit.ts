import { APPRAISAL as A, ECONOMY, KIND_SPECS, POWER, TRANSIT_SPECS, TRAFFIC_CO2 } from '../config';

import type { BuildingKind, TaxKind, TransitMode } from '../core/types';
import type { OutlookMonth } from '../utilities/utilities';
import { solarFactor, windFactor } from '../utilities/demand';

/**
 * Cost-benefit analysis of one project. It counts only what the project itself
 * does (its residents, riders, visits or supply), never the rest of the city's
 * ups and downs, and values it the way a public appraisal does: yearly effects
 * over 30 years, discounted, against the price of building it.
 */
export interface ValueLine {
	label: string;
	/** Euros a year; negative is a cost. */
	perYear: number;
	/** Who gains or pays: the city fund, or people and the climate. */
	to: 'fund' | 'people';
}

export interface Appraisal {
	cost: number;
	lines: ValueLine[];
	/** Today's value of 30 years of effects, after running costs. */
	value: number;
	/** Value for every euro spent on building. */
	ratio: number;
	fundPerYear: number;
	/** Years until the city fund has its money back; null if it never does. */
	fundYears: number | null;
}

/** Today's worth of one euro a year for the whole period. */
export const ANNUITY = (1 - Math.pow(1 + A.discountRate, -A.years)) / A.discountRate;

export function appraise(cost: number, lines: ValueLine[]): Appraisal {
	const kept = lines.filter(l => Math.abs(l.perYear) >= 500);
	const sum = (ls: ValueLine[]) => ls.reduce((s, l) => s + l.perYear, 0);
	const value = sum(kept) * ANNUITY;
	const fundPerYear = sum(kept.filter(l => l.to === 'fund'));
	return { cost, lines: kept, value, ratio: cost > 0 ? value / cost : 0, fundPerYear, fundYears: fundPerYear > 0 ? cost / fundPerYear : null };
}

export interface CityRates {
	taxRates: Record<TaxKind, number>;
	servicesFunding: number;
	/** Employed people per resident. */
	workShare: number;
}

export function housingLines(homes: number, places: number, people: number, c: CityRates): ValueLine[] {
	const tax = people * (c.workShare * ECONOMY.wageMonth * 12 * c.taxRates.income + ECONOMY.propertyValuePerResident * c.taxRates.property);
	return [
		{ label: 'Taxes from residents', perYear: tax, to: 'fund' },
		{ label: 'Schools, care and other services for them', perYear: -people * ECONOMY.coreServicesPerResidentMonth * 12 * c.servicesFunding, to: 'fund' },
		{ label: 'Better housed, lower rents', perYear: homes * (people / places) * A.homePerYear, to: 'people' },
		{ label: 'Emissions from extra electricity', perYear: -(people * KIND_SPECS.residential.kWhPerCapDay * 365 / 1000) * POWER.importCO2tPerMWh * A.co2PerTonne, to: 'people' },
	];
}

/** Shortage a plant would prevent over the coming year: MWh or ML. */
export function cutsAvoided(utility: 'power' | 'water', months: readonly OutlookMonth[], firm: number): number {
	const short = months.reduce((s, m) => s + Math.min(firm, Math.max(0, m.need - m.have)), 0);
	return short * 30 * (utility === 'power' ? A.peakHours : 1);
}

let yearly: { wind: number; sun: number } | null = null;
/** Average output over a year as a share of the rating. */
function capacityFactors(): { wind: number; sun: number } {
	if (yearly) return yearly;
	let wind = 0, sun = 0;
	for (let d = 0; d < 12; d++) for (let h = 0; h < 24; h++) { wind += windFactor(d, h); sun += solarFactor(d, h); }
	return yearly = { wind: wind / 288, sun: sun / 288 };
}

export function supplyLines(kind: BuildingKind, rating: number, firm: number, avoided: number): ValueLine[] {
	const spec = KIND_SPECS[kind];
	const units = kind === 'solar' ? rating / spec.rating : 1;
	const out: ValueLine[] = [{ label: 'Running costs', perYear: -spec.upkeepMonth * 12 * units, to: 'fund' }];
	if (kind === 'wind' || kind === 'solar') {
		const f = capacityFactors();
		const mwh = rating * (kind === 'wind' ? f.wind : f.sun) * 8760;
		out.push({ label: 'Electricity no longer bought in', perYear: mwh * POWER.importPricePerMWh, to: 'fund' });
		out.push({ label: 'CO₂ avoided', perYear: mwh * POWER.importCO2tPerMWh * A.co2PerTonne, to: 'people' });
	}
	if (kind === 'gas') out.push({ label: 'CO₂ when it runs, about 100 hours', perYear: -rating * 100 * POWER.gasCO2tPerMWh * A.co2PerTonne, to: 'people' });
	const water = kind === 'waterworks' || kind === 'desalination';
	if (avoided > 0) out.push({ label: water ? 'Water cuts avoided' : 'Power cuts avoided', perYear: avoided * (water ? A.waterCutPerML : A.powerCutPerMWh), to: 'people' });
	if (firm > 0) out.push({ label: water ? 'Reserve for dry summers' : 'Reserve for cold winters', perYear: firm * (water ? A.reservePerMLDay : A.reservePerMW), to: 'people' });
	if (kind === 'substation') out.push({ label: 'Room to grow on the local grid', perYear: rating * A.stationPerMW, to: 'people' });
	if (kind === 'pumpStation') out.push({ label: 'Room to grow on the local mains', perYear: rating * 24 * A.stationPerMLDay, to: 'people' });
	if (kind === 'waterTower') out.push({ label: 'Pressure in busy hours', perYear: rating * A.stationPerMLDay * 2, to: 'people' });
	return out;
}

export function serviceLines(kind: BuildingKind, visitsPerDay: number): ValueLine[] | null {
	const each = A.visit[kind];
	if (!each) return null;
	const days = kind === 'school' ? A.workdaysPerYear : 365;
	return [
		{ label: 'Staff and upkeep', perYear: -KIND_SPECS[kind].upkeepMonth * 12, to: 'fund' },
		{ label: kind === 'school' ? 'Education' : 'Health and leisure', perYear: visitsPerDay * days * each, to: 'people' },
	];
}

/** Visits a day at which a service is worth its price. */
export function serviceBreakEven(kind: BuildingKind): number | null {
	const one = serviceLines(kind, 1);
	return one ? (KIND_SPECS[kind].cost / ANNUITY - one[0].perYear) / one[1].perYear : null;
}

export function rideLines(mode: TransitMode, ridesPerDay: number, fareFactor: number, upkeepMonth: number): ValueLine[] {
	const rides = ridesPerDay * 365;
	return [
		{ label: 'Fares', perYear: rides * TRANSIT_SPECS[mode].fare * fareFactor, to: 'fund' },
		{ label: 'Vehicles, stops and track', perYear: -upkeepMonth * 12, to: 'fund' },
		{ label: 'Time saved by passengers', perYear: (rides * A.minutesSavedPerRide * A.timePerHour) / 60, to: 'people' },
		{ label: 'Fewer cars and less CO₂', perYear: rides * A.carKmAvoidedPerRide * (A.carHarmPerKm + (TRAFFIC_CO2.carKgPerKm / 1000) * A.co2PerTonne), to: 'people' },
	];
}

/** Riders a day at which track, stations or a line are worth their price. */
export function rideBreakEven(mode: TransitMode, cost: number, fareFactor: number, upkeepMonth: number): number {
	const each = rideLines(mode, 1, fareFactor, 0).reduce((s, l) => s + l.perYear, 0);
	return (cost / ANNUITY + upkeepMonth * 12) / each;
}

const commuterMinute = (employed: number) => (employed * 2 * A.workdaysPerYear * A.timePerHour) / 60;

export function roadLines(cost: number, commuteMinutesSaved: number, employed: number): ValueLine[] {
	return [
		{ label: 'Upkeep', perYear: -cost * A.roadUpkeepShare, to: 'fund' },
		{ label: 'Commuting time across the city', perYear: commuteMinutesSaved * commuterMinute(employed), to: 'people' },
	];
}

/** Seconds a road must take off the average commute to be worth its price. */
export function roadBreakEven(cost: number, employed: number): number {
	return (60 * cost * (1 / ANNUITY + A.roadUpkeepShare)) / Math.max(1, commuterMinute(employed));
}
