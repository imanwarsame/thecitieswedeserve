import type { EconomyState, LedgerLine, SimState, VariableLine } from '../state';
import type { Simulation } from '../Simulation';
import type { TaxKind, TransitMode } from '../core/types';
import { DAYS_PER_MONTH } from '../calendar';
import { DEPOT_UPKEEP_MONTH, ECONOMY, KIND_SPECS, POWER, TAXES, TRANSIT_SPECS, WATER } from '../config';
import { segmentUpkeepMonth } from '../network/Network';
import { counts } from '../agents/population';
import { closeDay } from '../telemetry/telemetry';
import { rollUtilities } from '../utilities/utilities';
import { dayProfile } from '../utilities/demand';

/**
 * Municipal finance, in euros and months (one simulated day is the typical
 * day of a month, so daily use is billed × 30). Every flow is a signed amount
 * on a named ledger line and moves cash when it is posted. Fares, charges and
 * utility bills follow what people do each hour; taxes and running costs
 * settle hourly; construction is paid on the spot; loans are paid monthly.
 */
export function createEconomy(): EconomyState {
	return {
		cash: ECONOMY.startingCash,
		taxRates: { income: TAXES.income.default, property: TAXES.property.default, business: TAXES.business.default },
		policy: { congestionCharge: 0, fareFactor: 1 },
		funding: { roads: 1, transit: 1, services: 1 },
		loans: [],
		nextLoanId: 1,
		today: {},
		history: [],
		monthsNegative: 0,
		demand: { residential: 0.3, commercial: 0.2, office: 0.2, industrial: 0.1 },
		taxBase: { income: 0, property: 0, business: 0 },
		equalisation: 0,
		flowHours: [],
		flowNow: {},
		flowGuess: {},
	};
}

/** Lines that are not part of the monthly operating result. */
const ONE_OFF: ReadonlySet<string> = new Set<LedgerLine>(['capital:construction', 'state:grants']);

export function operatingNet(lines: Partial<Record<LedgerLine, number>>): number {
	let net = 0;
	for (const [k, v] of Object.entries(lines)) if (!ONE_OFF.has(k)) net += v as number;
	return net;
}

function post(st: SimState, line: LedgerLine, amount: number): void {
	st.economy.today[line] = (st.economy.today[line] ?? 0) + amount;
}

/** Post a flow and move cash at the same moment. */
export function settle(st: SimState, line: LedgerLine, amount: number): void {
	if (!amount) return;
	post(st, line, amount);
	st.economy.cash += amount;
}

/** A flow that follows use hour by hour; remembered so next month can be projected. */
export function settleFlow(st: SimState, line: VariableLine, amount: number): void {
	if (!amount) return;
	settle(st, line, amount);
	st.economy.flowNow[line] = (st.economy.flowNow[line] ?? 0) + amount;
}

export function accrueFare(st: SimState, mode: TransitMode, boardings: number): void {
	settleFlow(st, mode === 'bus' ? 'fares:bus' : 'fares:metro', boardings * TRANSIT_SPECS[mode].fare * st.economy.policy.fareFactor * DAYS_PER_MONTH);
}

export function accrueCongestionCharge(st: SimState, carTrips: number): void {
	settleFlow(st, 'charge:congestion', carTrips * st.economy.policy.congestionCharge * DAYS_PER_MONTH);
}

/**
 * Monthly pre-tax base of each tax from what happened on the last typical day:
 * wages of employed residents, the value of homes, and turnover of shops
 * (visits × goods in stock), offices (attendance) and industry (goods
 * shipped). Hours without power or water cost businesses turnover. Buildings
 * without a history yet are estimated from staffing.
 */
export function measureTaxBase(sim: Simulation): Record<TaxKind, number> {
	const st = sim.state;
	const scale = st.agentScale;
	const { residents, assigned } = counts(sim);
	const base = { income: 0, property: 0, business: 0 };
	for (const p of st.persons) if (p && p.role === 'worker' && p.work >= 0) base.income += scale * ECONOMY.wageMonth;
	for (const b of st.buildings) {
		if (!b || b.abandoned || b.openAt > st.tick) continue;
		const lost = 1 - Math.min(0.8, (b.darkHours + b.dryHours * 0.5) / 12);
		const staffed = assigned[b.id] * scale * 0.85;
		switch (b.kind) {
			case 'residential':
				base.property += (residents[b.id] * scale * ECONOMY.propertyValuePerResident * (b.landValue || 100)) / 100 / 12;
				break;
			case 'commercial': {
				const visits = b.visitsYesterday || b.capacity * KIND_SPECS.commercial.visitorsPerCapDay * 0.5;
				const goodsRatio = b.goodsNeeded > 0 && b.visitsYesterday ? Math.min(1, b.goodsYesterday / b.goodsNeeded) : 1;
				base.business += visits * ECONOMY.shopSpendPerVisit * DAYS_PER_MONTH * (0.4 + 0.6 * goodsRatio) * lost;
				break;
			}
			case 'office':
				base.business += (b.workersYesterday || staffed) * ECONOMY.officeTurnoverMonth * lost;
				break;
			case 'industrial':
				base.business += (b.goodsYesterday || staffed * ECONOMY.trucksPerIndustrialJobDay) * ECONOMY.freightValuePerTruck * DAYS_PER_MONTH * lost;
				break;
		}
	}
	return base;
}

function population(st: SimState): number {
	let n = 0;
	for (const p of st.persons) if (p) n++;
	return n * st.agentScale;
}

/** Everything that runs on the clock rather than on use: taxes, transfers, core services, upkeep. */
export function steadyLines(sim: Simulation): Partial<Record<LedgerLine, number>> {
	const st = sim.state;
	const e = st.economy;
	const out: Partial<Record<LedgerLine, number>> = {
		'tax:income': e.taxBase.income * e.taxRates.income,
		'tax:property': e.taxBase.property * e.taxRates.property,
		'tax:business': e.taxBase.business * e.taxRates.business,
		'state:equalisation': e.equalisation,
		'core:services': -population(st) * ECONOMY.coreServicesPerResidentMonth * e.funding.services,
	};
	for (const [k, v] of Object.entries(upkeepBreakdown(sim)) as [LedgerLine, number][]) out[k] = -v;
	return out;
}

/** A month of the variable lines: the last 24 hours, topped up with the founding estimate until a full day exists. */
export function variableLines(sim: Simulation): Partial<Record<LedgerLine, number>> {
	const e = sim.state.economy;
	const out: Partial<Record<LedgerLine, number>> = {};
	for (const h of e.flowHours) for (const [k, v] of Object.entries(h) as [LedgerLine, number][]) out[k] = (out[k] ?? 0) + v;
	const missing = (24 - e.flowHours.length) / 24;
	if (missing > 0) for (const [k, v] of Object.entries(e.flowGuess) as [LedgerLine, number][]) out[k] = (out[k] ?? 0) + v * missing;
	return out;
}

/** Expected month at current rates and use, line by line. */
export function projectedLines(sim: Simulation): Partial<Record<LedgerLine, number>> {
	const out = { ...steadyLines(sim), ...variableLines(sim) };
	const r = ECONOMY.loanRateAnnual / 12;
	for (const l of sim.state.economy.loans) {
		out['loan:interest'] = (out['loan:interest'] ?? 0) - l.remaining * r;
		out['loan:principal'] = (out['loan:principal'] ?? 0) - Math.min(l.remaining, l.monthlyPayment - l.remaining * r);
	}
	return out;
}

export function projectedNetPerMonth(sim: Simulation): number {
	return operatingNet(projectedLines(sim));
}

/** Opening books: measure the bases, estimate a month of use, and fix the state's equalisation payment. */
export function foundEconomy(sim: Simulation): void {
	const st = sim.state;
	const e = st.economy;
	const people = population(st);
	// On founding day many people are still between jobs. Budget for the settled
	// city, or the first hires would turn into a windfall every month after.
	const now = measureTaxBase(sim);
	const workers = st.persons.reduce((n, p) => n + (p && p.role === 'worker' ? 1 : 0), 0);
	const income = workers * st.agentScale * ECONOMY.settledEmployment * ECONOMY.wageMonth;
	e.taxBase = { ...now, income: Math.max(now.income, income), business: now.business * (now.income > 0 ? Math.max(1, income / now.income) : 1) };
	const mwhMonth = dayProfile(sim, 'power').reduce((a, b) => a + b, 0) * DAYS_PER_MONTH;
	const mlMonth = dayProfile(sim, 'water').reduce((a, b) => a + b, 0) * DAYS_PER_MONTH;
	const lines = st.lines.filter(l => !!l);
	const boardings = people * ECONOMY.expectedBoardings * DAYS_PER_MONTH;
	e.flowGuess = {
		'sales:power': mwhMonth * POWER.tariffPerMWh, 'energy:imports': -mwhMonth * POWER.importPricePerMWh,
		'sales:water': mlMonth * WATER.tariffPerML, 'water:supply': -mlMonth * WATER.purchasePerML,
	};
	if (lines.some(l => l!.mode === 'metro')) e.flowGuess['fares:metro'] = boardings * TRANSIT_SPECS.metro.fare;
	else if (lines.length) e.flowGuess['fares:bus'] = boardings * TRANSIT_SPECS.bus.fare;
	e.equalisation = 0;
	e.equalisation = Math.round((people * ECONOMY.openingSurplusPerResident - projectedNetPerMonth(sim)) / 1000) * 1000;
}

/**
 * Hourly settlement: 1/24 of the month's taxes (at current rates), transfers
 * and running costs, so cash visibly follows the city.
 */
export function hourlyAccrual(sim: Simulation): void {
	const st = sim.state;
	for (const [k, v] of Object.entries(steadyLines(sim)) as [LedgerLine, number][]) settle(st, k, v / 24);
}

/** End of the hour: file the hour's variable flows. Call after everything that bills by use. */
export function closeFlowHour(st: SimState): void {
	const e = st.economy;
	e.flowHours.push(e.flowNow);
	if (e.flowHours.length > 24) e.flowHours.shift();
	e.flowNow = {};
}

/** Pay for construction now. Returns false (and charges nothing) when unaffordable. */
export function chargeConstruction(st: SimState, amount: number): boolean {
	if (amount <= 0) return true;
	if (st.economy.cash < amount) return false;
	settle(st, 'capital:construction', -amount);
	return true;
}

export function loanPayment(amount: number): number {
	const r = ECONOMY.loanRateAnnual / 12;
	return (amount * r) / (1 - Math.pow(1 + r, -ECONOMY.loanTermMonths));
}

export function takeLoan(st: SimState, amount: number): boolean {
	const e = st.economy;
	if (e.loans.length >= ECONOMY.maxLoans || !ECONOMY.loanSizes.includes(amount)) return false;
	e.loans.push({ id: e.nextLoanId++, principal: amount, remaining: amount, monthlyPayment: loanPayment(amount), monthsLeft: ECONOMY.loanTermMonths });
	e.cash += amount;
	return true;
}

export function repayLoan(st: SimState, id: number): boolean {
	const e = st.economy;
	const loan = e.loans.find(l => l.id === id);
	if (!loan || e.cash < loan.remaining) return false;
	settle(st, 'loan:principal', -loan.remaining);
	e.loans = e.loans.filter(l => l.id !== id);
	return true;
}

const POWER_KINDS = new Set(['solar', 'wind', 'gas', 'battery', 'substation']);
const WATER_KINDS = new Set(['waterworks', 'desalination', 'waterTower', 'pumpStation']);

/** Running costs per month by ledger line at current funding (positive numbers). */
export function upkeepBreakdown(sim: Simulation): Partial<Record<LedgerLine, number>> {
	const st = sim.state;
	const f = st.economy.funding;
	const out: Partial<Record<LedgerLine, number>> = {};
	const add = (k: LedgerLine, v: number) => { out[k] = (out[k] ?? 0) + v; };
	for (const s of st.network.segments) {
		if (!s) continue;
		const u = segmentUpkeepMonth(s) * f.roads;
		if (s.kind === 'rail') add('upkeep:rail', u);
		else if (s.grade === 'bridge' || s.grade === 'elevated') add('upkeep:bridges', u);
		else if (s.grade === 'tunnel') add('upkeep:tunnels', u);
		else add('upkeep:roads', u);
	}
	for (const n of st.network.nodes) {
		if (!n) continue;
		if (n.stop) add('upkeep:stations', TRANSIT_SPECS[n.stop].stopUpkeepMonth * f.transit);
		if (n.depot) add('upkeep:stations', DEPOT_UPKEEP_MONTH * f.transit);
	}
	for (const l of st.lines) {
		if (!l) continue;
		add(l.mode === 'bus' ? 'upkeep:busFleet' : 'upkeep:metroFleet', l.vehicles * TRANSIT_SPECS[l.mode].vehicleUpkeepMonth * f.transit);
	}
	for (const b of st.buildings) {
		if (!b || b.origin === 'grown' || b.openAt > st.tick) continue;
		if (POWER_KINDS.has(b.kind)) add('upkeep:power', plantUpkeep(b.kind, b.footprint));
		else if (WATER_KINDS.has(b.kind)) add('upkeep:water', plantUpkeep(b.kind, b.footprint));
		else if (b.origin === 'placed') add('upkeep:services', KIND_SPECS[b.kind].upkeepMonth * f.services);
	}
	return out;
}

function plantUpkeep(kind: keyof typeof KIND_SPECS, footprint: number): number {
	const u = KIND_SPECS[kind].upkeepMonth;
	return kind === 'solar' ? (u * footprint) / 1000 : u;
}

/** Midnight: close last month's books, then roll per-building day counters. */
export function dailyClose(sim: Simulation): void {
	const st = sim.state;
	const e = st.economy;
	if (st.tick === 0) {
		rollCounters(sim);
		return;
	}

	// ── Loans: one payment per month ──
	const r = ECONOMY.loanRateAnnual / 12;
	for (const loan of e.loans) {
		const interest = loan.remaining * r;
		const principal = Math.min(loan.remaining, loan.monthlyPayment - interest);
		settle(st, 'loan:interest', -interest);
		settle(st, 'loan:principal', -principal);
		loan.remaining -= principal;
		loan.monthsLeft--;
	}
	e.loans = e.loans.filter(l => l.monthsLeft > 0 && l.remaining > 0.5);

	e.history.push({ day: sim.day - 1, lines: { ...e.today }, net: operatingNet(e.today), cashEnd: e.cash });
	if (e.history.length > 90) e.history.shift();
	e.today = {};
	e.monthsNegative = e.cash < 0 ? e.monthsNegative + 1 : 0;

	// ── Road condition: traffic wears roads, funding repairs them ──
	for (const s of st.network.segments) {
		if (!s || s.kind !== 'road') continue;
		const vc = Math.max(st.flows.volAB[s.id] ?? 0, st.flows.volBA[s.id] ?? 0) / (s.lanes * 900);
		const wear = 0.004 + 0.006 * Math.min(2, vc);
		const repair = 0.012 * (e.funding.roads - 0.4);
		s.condition = Math.max(0.1, Math.min(1, s.condition - wear + repair));
	}
	st.network.version++; // condition changes edge times

	closeDay(sim);
	rollCounters(sim);
	rollUtilities(sim);
	e.taxBase = measureTaxBase(sim); // next month's taxes follow this month's activity
	sim.markLinesDirty(); // funding affects effective vehicles
}

function rollCounters(sim: Simulation): void {
	for (const b of sim.state.buildings) {
		if (!b) continue;
		b.visitsYesterday = b.visitsToday;
		b.visitsToday = 0;
		b.workersYesterday = b.workersToday;
		b.workersToday = 0;
		b.goodsYesterday = b.goodsDelivered;
		b.goodsDelivered = 0;
		if (b.kind === 'residential') {
			b.daysUnserviced = b.servicedToday ? 0 : b.daysUnserviced + 1;
			b.servicedToday = false;
		}
	}
	sim.state.telemetry.failedTripsToday = 0;
}
