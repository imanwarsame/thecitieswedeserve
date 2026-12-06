import type { EconomyState, LedgerLine, SimState } from '../state';
import type { Simulation } from '../Simulation';
import type { TaxSector, TransitMode } from '../core/types';
import { DEPOT_UPKEEP_DAY, ECONOMY, KIND_SPECS, TRANSIT_SPECS } from '../config';
import { segmentUpkeepDay } from '../network/Network';
import { counts } from '../agents/population';
import { closeDay } from '../telemetry/telemetry';

/**
 * Municipal finance. A ledger per day: every flow is a signed amount on a
 * named line (+ revenue, − expense) and moves cash when it is posted. Fares
 * arrive as people board; taxes and upkeep settle hourly; construction is
 * paid on the spot; loan payments are daily. Tax revenue follows what really
 * happened yesterday: residents and wages, shop visits, office attendance,
 * goods shipped.
 */
export function createEconomy(): EconomyState {
	return {
		cash: ECONOMY.startingCash,
		taxRates: { residential: ECONOMY.defaultTax, commercial: ECONOMY.defaultTax, office: ECONOMY.defaultTax, industrial: ECONOMY.defaultTax },
		funding: { roads: 1, transit: 1, services: 1 },
		loans: [],
		nextLoanId: 1,
		today: {},
		history: [],
		daysNegative: 0,
		demand: { residential: 0.3, commercial: 0.2, office: 0.2, industrial: 0.1 },
	};
}

export function post(st: SimState, line: LedgerLine, amount: number): void {
	st.economy.today[line] = (st.economy.today[line] ?? 0) + amount;
}

/** Post an operating flow and move cash at the same moment. */
function settle(st: SimState, line: LedgerLine, amount: number): void {
	post(st, line, amount);
	st.economy.cash += amount;
}

export function accrueFare(st: SimState, mode: TransitMode, amount: number): void {
	settle(st, mode === 'bus' ? 'fares:bus' : 'fares:metro', amount);
}

const TAX_SECTOR: Partial<Record<LedgerLine, TaxSector>> = {
	'tax:residentialLow': 'residential', 'tax:residentialHigh': 'residential',
	'tax:commercial': 'commercial', 'tax:office': 'office', 'tax:industrial': 'industrial',
};

/**
 * Pre-tax daily base per tax line from what actually happened yesterday:
 * residents and their wages, shop visits (scaled by goods supply), office
 * attendance, goods shipped. Where a building has no history yet (day one,
 * or newly grown), estimate from its staffed capacity.
 */
export function measureTaxBase(sim: Simulation): Partial<Record<LedgerLine, number>> {
	const st = sim.state;
	const scale = st.agentScale;
	const { residents, assigned } = counts(sim);
	const employedAt = new Float64Array(st.buildings.length);
	for (const p of st.persons) if (p && p.role === 'worker' && p.work >= 0) employedAt[p.home]++;
	const base: Partial<Record<LedgerLine, number>> = {};
	const add = (k: LedgerLine, v: number) => { base[k] = (base[k] ?? 0) + v; };
	for (const b of st.buildings) {
		if (!b || b.abandoned) continue;
		const lvFactor = (b.landValue || 100) / 100;
		const staffed = assigned[b.id] * scale * 0.85;
		switch (b.kind) {
			case 'residential': {
				const persons = residents[b.id] * scale;
				const high = b.level >= 3 || st.zones[b.parcel] === 'residentialHigh';
				add(high ? 'tax:residentialHigh' : 'tax:residentialLow', persons * ECONOMY.propertyValuePerResidentDay * lvFactor + employedAt[b.id] * scale * ECONOMY.wagePerWorkerDay * 0.08);
				break;
			}
			case 'commercial': {
				const visits = b.visitsYesterday || b.capacity * KIND_SPECS.commercial.visitorsPerCapDay * 0.5;
				const goodsRatio = b.goodsNeeded > 0 && b.visitsYesterday ? Math.min(1, b.goodsYesterday / b.goodsNeeded) : 1;
				add('tax:commercial', visits * ECONOMY.shopSpendPerVisit * (0.4 + 0.6 * goodsRatio));
				break;
			}
			case 'office':
				add('tax:office', (b.workersYesterday || staffed) * ECONOMY.officeProductivityDay);
				break;
			case 'industrial':
				add('tax:industrial', (b.goodsYesterday || staffed * ECONOMY.trucksPerIndustrialJobDay) * ECONOMY.freightValuePerTruck);
				break;
		}
	}
	return base;
}

/** Expected operating result per day at current rates: what the HUD shows before (and between) day closes. */
export function projectedNetPerDay(sim: Simulation): number {
	const e = sim.state.economy;
	const base = e.taxBase ?? measureTaxBase(sim);
	let net = 0;
	for (const [k, v] of Object.entries(base) as [LedgerLine, number][]) {
		const sector = TAX_SECTOR[k];
		if (sector) net += v * e.taxRates[sector];
	}
	for (const v of Object.values(upkeepBreakdown(sim))) net -= v;
	const last = e.history[e.history.length - 1];
	if (last) net += (last.lines['fares:bus'] ?? 0) + (last.lines['fares:metro'] ?? 0);
	for (const l of e.loans) net -= l.dailyPayment;
	return net;
}

/**
 * Hourly settlement: 1/24 of the day's taxes (at current rates) and upkeep
 * hit the treasury every hour, so cash visibly follows the city's activity
 * instead of jumping once at midnight.
 */
export function hourlyAccrual(sim: Simulation): void {
	const st = sim.state;
	const e = st.economy;
	// Until the first day closes there is no history: re-estimate every hour so
	// businesses start paying as soon as they are staffed.
	if (!e.taxBase || e.history.length === 0) e.taxBase = measureTaxBase(sim);
	for (const [k, v] of Object.entries(e.taxBase) as [LedgerLine, number][]) {
		const sector = TAX_SECTOR[k];
		if (sector) settle(st, k, (v * e.taxRates[sector]) / 24);
	}
	for (const [k, v] of Object.entries(upkeepBreakdown(sim)) as [LedgerLine, number][]) settle(st, k, -v / 24);
}

/** Pay for construction now. Returns false (and charges nothing) when unaffordable. */
export function chargeConstruction(st: SimState, amount: number): boolean {
	if (amount <= 0) return true;
	if (st.economy.cash < amount) return false;
	st.economy.cash -= amount;
	post(st, 'capital:construction', -amount);
	return true;
}

export function takeLoan(st: SimState, amount: number): boolean {
	const e = st.economy;
	if (e.loans.length >= ECONOMY.maxLoans) return false;
	const r = ECONOMY.loanRateAnnual / 360;
	const n = ECONOMY.loanTermDays;
	const payment = (amount * r) / (1 - Math.pow(1 + r, -n));
	e.loans.push({ id: e.nextLoanId++, principal: amount, remaining: amount, dailyPayment: payment, daysLeft: n });
	e.cash += amount;
	return true;
}

export function repayLoan(st: SimState, id: number): boolean {
	const e = st.economy;
	const loan = e.loans.find(l => l.id === id);
	if (!loan || e.cash < loan.remaining) return false;
	e.cash -= loan.remaining;
	post(st, 'loan:principal', -loan.remaining);
	e.loans = e.loans.filter(l => l.id !== id);
	return true;
}

/** Upkeep per day by ledger line at current funding (positive numbers). */
export function upkeepBreakdown(sim: Simulation): Partial<Record<LedgerLine, number>> {
	const st = sim.state;
	const f = st.economy.funding;
	const out: Partial<Record<LedgerLine, number>> = {};
	const add = (k: LedgerLine, v: number) => { out[k] = (out[k] ?? 0) + v; };
	for (const s of st.network.segments) {
		if (!s) continue;
		const u = segmentUpkeepDay(s) * f.roads;
		if (s.kind === 'rail') add('upkeep:rail', u);
		else if (s.grade === 'bridge' || s.grade === 'elevated') add('upkeep:bridges', u);
		else if (s.grade === 'tunnel') add('upkeep:tunnels', u);
		else add('upkeep:roads', u);
	}
	for (const n of st.network.nodes) {
		if (!n) continue;
		if (n.stop) add('upkeep:stations', TRANSIT_SPECS[n.stop].stopUpkeepDay * f.transit);
		if (n.depot) add('upkeep:stations', DEPOT_UPKEEP_DAY * f.transit);
	}
	for (const l of st.lines) {
		if (!l) continue;
		add(l.mode === 'bus' ? 'upkeep:busFleet' : 'upkeep:metroFleet', l.vehicles * TRANSIT_SPECS[l.mode].vehicleUpkeepDay * f.transit);
	}
	for (const b of st.buildings) {
		if (!b || b.origin !== 'placed') continue;
		add('upkeep:services', KIND_SPECS[b.kind].upkeepDay * f.services);
	}
	return out;
}

/** Midnight: close yesterday's books, then roll per-building day counters. */
export function dailyClose(sim: Simulation): void {
	const st = sim.state;
	const e = st.economy;
	if (st.tick === 0) {
		rollCounters(sim);
		return;
	}

	// Taxes and upkeep were settled hourly through the day (hourlyAccrual).

	// ── Loans: one payment per day ──
	const r = ECONOMY.loanRateAnnual / 360;
	for (const loan of e.loans) {
		const interest = loan.remaining * r;
		const principal = Math.min(loan.remaining, loan.dailyPayment - interest);
		settle(st, 'loan:interest', -interest);
		settle(st, 'loan:principal', -principal);
		loan.remaining -= principal;
		loan.daysLeft--;
	}
	e.loans = e.loans.filter(l => l.daysLeft > 0 && l.remaining > 0.5);

	// ── Close the day's books ──
	let net = 0;
	for (const [k, v] of Object.entries(e.today)) {
		if (k === 'capital:construction') continue;
		net += v as number;
	}
	e.history.push({ day: sim.day - 1, lines: { ...e.today }, net, cashEnd: e.cash });
	if (e.history.length > 90) e.history.shift();
	e.today = {};

	// ── Failure mode: sustained deficit forces austerity ──
	if (e.cash < 0) e.daysNegative++;
	else e.daysNegative = 0;
	if (e.daysNegative >= ECONOMY.bankruptcyDays) {
		e.funding = { roads: 0.5, transit: 0.5, services: 0.5 };
		sim.markLinesDirty();
	}

	// ── Road condition: traffic wears roads, funding repairs them ──
	for (const s of st.network.segments) {
		if (!s || s.kind !== 'road') continue;
		const vc = Math.max(st.flows.volAB[s.id] ?? 0, st.flows.volBA[s.id] ?? 0) / (s.lanes * 900);
		const wear = 0.004 + 0.006 * Math.min(2, vc);
		const repair = 0.007 * (e.funding.roads - 0.4);
		s.condition = Math.max(0.1, Math.min(1, s.condition - wear + repair));
	}
	st.network.version++; // condition changes edge times

	closeDay(sim);
	rollCounters(sim);
	e.taxBase = measureTaxBase(sim); // tomorrow's taxes follow today's activity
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
