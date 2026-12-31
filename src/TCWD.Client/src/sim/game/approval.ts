import type { ApprovalFactor } from '../state';
import type { Simulation } from '../Simulation';
import { TAXES } from '../config';
import { powerFactor } from '../utilities/demand';
import { counts } from '../agents/population';

/**
 * What residents think of the mayor: a neutral start plus points for things
 * they feel in daily life. Opinion drifts towards that target over about a
 * month, so a tax rise or a blackout shows quickly but isn't instant.
 */
/** A city that is simply looked after leans slightly towards its mayor. */
const NEUTRAL = 52;
const DRIFT_PER_HOUR = 1 / 26;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Resident-weighted mean hours a day without supply, and the share of residents affected. */
export function cutsFelt(sim: Simulation): { dark: number; dry: number; darkShare: number; dryShare: number } {
	const { residents } = counts(sim);
	let n = 0, dark = 0, dry = 0, darkN = 0, dryN = 0;
	for (const b of sim.state.buildings) {
		if (!b || !residents[b.id]) continue;
		const r = residents[b.id];
		// Today's cuts count as they happen; last month's fade out as today goes on.
		const left = 1 - sim.minuteOfDay / 1440;
		const d = b.darkToday + b.darkHours * left, w = b.dryToday + b.dryHours * left;
		n += r; dark += d * r; dry += w * r;
		if (d > 0.05) darkN += r;
		if (w > 0.05) dryN += r;
	}
	return n ? { dark: dark / n, dry: dry / n, darkShare: darkN / n, dryShare: dryN / n } : { dark: 0, dry: 0, darkShare: 0, dryShare: 0 };
}

export function approvalFactors(sim: Simulation): Record<ApprovalFactor, number> {
	const st = sim.state;
	const e = st.economy;
	const s = st.telemetry.lastSummary;
	const t = e.taxRates;
	const taxes = clamp(
		-(t.income - TAXES.income.default) * 100 * 2.8
		- (t.property - TAXES.property.default) * 1000 * 1.3
		- (t.business - TAXES.business.default) * 100 * 1.2, -40, 14);
	const cuts = cutsFelt(sim);

	const workforce = s ? s.employed + s.unemployed : 0;
	const unemployment = s && workforce ? s.unemployed / workforce : 0.07;
	const jobs = clamp((0.08 - unemployment) * 130, -15, 7);

	const homesTotal = s ? s.population + s.housingFree : 0;
	const vacancy = s && homesTotal ? s.housingFree / homesTotal : 0.05;
	// A tight market costs support, but people notice homes being built: 2% more in a year is worth 6 points.
	let opened = 0;
	for (const b of st.buildings) if (b?.kind === 'residential' && b.openAt > 0 && b.openAt <= st.tick && st.tick - b.openAt < 12 * 1440) opened += b.capacity;
	const homes = clamp((vacancy - 0.045) * 200, -6, 5) + clamp((opened / Math.max(1, homesTotal)) * 300, 0, 9);

	const commute = s && s.avgCommuteMin > 0 ? s.avgCommuteMin : 22;
	const travel = clamp((22 - commute) * 0.8, -12, 6)
		- e.policy.congestionCharge * 1
		- (e.policy.fareFactor - 1) * 6
		- clamp(((s?.congestedKm ?? 0) - 6) * 0.25, 0, 8);

	let students = 0, placed = 0, unserviced = 0, homesN = 0;
	for (const p of st.persons) if (p?.role === 'student') { students++; if (p.work >= 0) placed++; }
	for (const b of st.buildings) if (b?.kind === 'residential') { homesN++; if (b.daysUnserviced > 0) unserviced++; }
	const parks = (sim.byKind.get('park') ?? []).length + (sim.byKind.get('leisure') ?? []).filter(id => st.buildings[id]!.origin === 'placed').length;
	const services = clamp((e.funding.services - 1) * 45 + (e.funding.roads - 1) * 6 + (e.funding.transit - 1) * 8
		- (students ? (1 - placed / students) * 25 : 0)
		+ Math.min(5, parks * 0.7) + (homesN ? (1 - unserviced / homesN) * 3 : 0), -28, 14);

	const g = st.game;
	// The baseline was taken in April. Allow for the season, or every winter would count as a failure:
	// a bit over half of emissions come from electricity, which peaks in January.
	const expected = g.start.co2 * (1 + 0.55 * (powerFactor(sim.day % 12) / powerFactor(0) - 1));
	const co2 = s && expected > 0 ? (expected - s.co2TonnesDay) / expected : 0;
	const environment = clamp((s?.renewableShare ?? 0) * 12 + clamp(co2, -0.5, 0.5) * 12, -6, 12);

	return {
		taxes, jobs, homes, travel,
		power: cuts.dark > 0.005 ? -clamp(2 + cuts.dark * 8, 0, 40) : 1.5,
		water: cuts.dry > 0.005 ? -clamp(2 + cuts.dry * 9, 0, 40) : 1.5,
		services, environment,
	};
}

export function updateApproval(sim: Simulation): void {
	const g = sim.state.game;
	g.factors = approvalFactors(sim);
	let sum = NEUTRAL;
	for (const v of Object.values(g.factors)) sum += v;
	g.target = clamp(sum, 0, 100);
	g.approval += (g.target - g.approval) * DRIFT_PER_HOUR;
}
