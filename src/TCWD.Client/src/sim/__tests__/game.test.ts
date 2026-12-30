import { describe, it, expect } from 'vitest';
import { makeCity } from './fixture';
import { deserialize, stateFingerprint } from '../serialize';
import { restore } from '../restore';
import { Simulation } from '../Simulation';
import type { SimState } from '../state';
import { HOUSING, KIND_SPECS, TERM } from '../config';
import { daylight, monthLabel } from '../calendar';
import { MINUTES_PER_DAY } from '../core/types';
import { gameMonth } from '../game/game';
import { advise } from '../game/advisor';
import { activeGoals } from '../game/goals';
import { powerFactor } from '../utilities/demand';
import { approvalFactors } from '../game/approval';
import { ANNUITY, appraise, cutsAvoided, rideBreakEven, rideLines, serviceBreakEven, serviceLines, supplyLines } from '../game/costBenefit';
import { outlook, tightest } from '../utilities/utilities';

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const spot = { x: -600, z: 200 };

function rich(seed = 7) {
	const sim = makeCity(seed);
	sim.state.economy.cash = 1e9;
	return sim;
}

describe('electricity', () => {
	it('every hour, sources add up to demand: nothing is made or lost', () => {
		const sim = makeCity(21);
		sim.stepN(MINUTES_PER_DAY);
		const hours = sim.state.utilities.power.hours;
		expect(hours.length).toBeGreaterThanOrEqual(24);
		for (const h of hours) {
			expect(h.imports + h.gas + h.wind + h.solar + h.battery + h.unserved).toBeCloseTo(h.demand, 5);
			expect(h.unserved).toBeGreaterThanOrEqual(0);
		}
	});

	it('losing the import cable causes cuts that people feel and approval reflects', () => {
		const calm = makeCity(22), dark = makeCity(22);
		dark.state.utilities.power.importLimitMW = 0;
		calm.stepN(MINUTES_PER_DAY * 2);
		dark.stepN(MINUTES_PER_DAY * 2);
		expect(calm.state.telemetry.lastSummary!.darkShare).toBe(0);
		expect(dark.state.telemetry.lastSummary!.darkShare).toBeGreaterThan(0.3);
		expect(approvalFactors(dark).power).toBeLessThan(approvalFactors(calm).power - 5);
		expect(dark.state.game.approval).toBeLessThan(calm.state.game.approval);
		expect(advise(dark).some(i => i.id.startsWith('power') && i.level === 'urgent')).toBe(true);
	});

	it('a gas plant counts in the outlook only from the month it opens', () => {
		const sim = rich(23);
		const before = outlook(sim, 'power');
		const r = sim.apply({ type: 'placeBuilding', kind: 'gas', at: spot });
		expect(r.error).toBeUndefined();
		const after = outlook(sim, 'power');
		const opens = KIND_SPECS.gas.buildMonths;
		for (let i = 0; i < 12; i++) expect(after[i].have - before[i].have).toBeCloseTo(i >= opens ? KIND_SPECS.gas.rating : 0, 5);
	});
});

describe('water', () => {
	it('is tightest in the dry season and a waterworks fixes it', () => {
		const sim = rich(24);
		sim.stepN(MINUTES_PER_DAY);
		const t = tightest(outlook(sim, 'water'));
		expect(['July', 'August', 'September'].some(m => monthLabel(t.day).startsWith(m))).toBe(true);
		expect(sim.apply({ type: 'placeBuilding', kind: 'waterworks', at: spot }).error).toBeUndefined();
		expect(tightest(outlook(sim, 'water').slice(KIND_SPECS.waterworks.buildMonths)).margin).toBeGreaterThan(t.margin);
	});

	it('supply plus shortfall matches demand, and storage stays within its tanks', () => {
		const sim = makeCity(25);
		sim.state.utilities.water.mainsMLDay *= 0.5;
		sim.stepN(MINUTES_PER_DAY);
		for (const h of sim.state.utilities.water.hours) {
			expect(h.mains + h.groundwater + h.works + h.desalination + h.storage + h.unserved).toBeCloseTo(h.demand, 5);
		}
		expect(sim.state.utilities.water.stored).toBeGreaterThanOrEqual(0);
		expect(sim.state.telemetry.lastSummary!.dryShare).toBeGreaterThan(0);
	});
});

describe('homes', () => {
	it('a project costs what it says, opens on time and is measured before and after', () => {
		const sim = rich(26);
		sim.stepN(60);
		const cash = sim.state.economy.cash;
		const r = sim.apply({ type: 'placeHousing', project: 'terraces', at: spot });
		expect(r.error).toBeUndefined();
		expect(cash - sim.state.economy.cash).toBe(HOUSING.terraces.cost);
		const b = sim.state.buildings[r.created![0]]!;
		expect(b.capacity).toBe(HOUSING.terraces.people);
		expect(b.openAt).toBe(sim.state.tick + HOUSING.terraces.buildMonths * MINUTES_PER_DAY);
		const lives = () => sim.state.persons.filter(p => p && p.home === b.id).length;
		sim.stepN(MINUTES_PER_DAY);
		expect(lives()).toBe(0); // still a building site
		sim.stepN(MINUTES_PER_DAY * 2 + 60);
		expect(lives()).toBeGreaterThan(0);
		const report = sim.state.telemetry.impacts.find(i => i.id === r.impactId)!;
		expect(report.after).not.toBeNull();
		expect(report.after!.localPeople).toBeGreaterThan(report.before.localPeople);
	});

	it('refuses a site with no room and says why', () => {
		const r = rich(27).apply({ type: 'placeHousing', project: 'tower', at: { x: 5000, z: 0 } });
		expect(r.ok).toBe(false);
		expect(r.error).toBeTruthy();
	});
});

describe('taxes and policy', () => {
	it('a higher income tax raises the monthly balance and costs approval', () => {
		const low = makeCity(28), high = makeCity(28);
		expect(high.apply({ type: 'setTax', tax: 'income', rate: 0.27 }).ok).toBe(true);
		low.stepN(MINUTES_PER_DAY);
		high.stepN(MINUTES_PER_DAY);
		expect(high.state.telemetry.lastSummary!.netPerMonth).toBeGreaterThan(low.state.telemetry.lastSummary!.netPerMonth);
		expect(approvalFactors(high).taxes).toBeLessThan(approvalFactors(low).taxes);
	});

	it('dragging a slider makes one report, not one per step', () => {
		const sim = makeCity(29);
		sim.stepN(60);
		const n = sim.state.telemetry.impacts.length;
		for (const f of [0.9, 0.7, 0.5]) sim.apply({ type: 'setPolicy', policy: { fareFactor: f } });
		expect(sim.state.telemetry.impacts.length).toBe(n + 1);
		expect(sim.state.economy.policy.fareFactor).toBe(0.5);
	});
});

describe('approval', () => {
	it('gives credit for homes opened in the last year', () => {
		const sim = rich(41);
		sim.stepN(120);
		const before = approvalFactors(sim).homes;
		const r = sim.apply({ type: 'placeHousing', project: 'terraces', at: spot });
		expect(approvalFactors(sim).homes).toBe(before); // nothing for a building site
		sim.state.buildings[r.created![0]]!.openAt = sim.state.tick;
		expect(approvalFactors(sim).homes).toBeGreaterThan(before);
	});
});

describe('environment', () => {
	it('does not blame the mayor for winter', () => {
		const sim = makeCity(42);
		sim.stepN(120);
		const s = sim.state.telemetry.lastSummary!;
		sim.state.game.start.co2 = 100;
		const at = (day: number, co2: number) => { sim.state.tick = day * MINUTES_PER_DAY; s.co2TonnesDay = co2; return approvalFactors(sim).environment; };
		const april = at(0, 100);
		// Same city in January: the electricity half rises with the season.
		expect(at(9, 100 * (1 + 0.55 * (powerFactor(9 % 12) / powerFactor(0) - 1)))).toBeCloseTo(april, 5);
		expect(at(9, 150)).toBeLessThan(april);
	});
});

describe('the term', () => {
	const atElection = (approval: number) => {
		const sim = makeCity(30);
		sim.state.tick = TERM.months * MINUTES_PER_DAY;
		sim.state.game.approval = approval;
		gameMonth(sim);
		return sim;
	};

	it('is won or lost on approval at the election, and play can go on', () => {
		expect(atElection(TERM.winApproval + 1).state.game.result).toBe('won');
		const lost = atElection(TERM.winApproval - 5);
		expect(lost.state.game.result).toBe('lost');
		expect(lost.apply({ type: 'keepPlaying' }).ok).toBe(true);
		expect(lost.state.game.mode).not.toBe('term');
	});

	it('ends early when the city stays overdrawn', () => {
		const sim = makeCity(31);
		sim.state.economy.monthsNegative = 99;
		gameMonth(sim);
		expect(sim.state.game.result).toBe('lost');
		expect(sim.state.game.resultReason).toMatch(/overdrawn/);
	});

	it('starts with goals to aim for', () => {
		const goals = activeGoals(makeCity(32));
		expect(goals.length).toBeGreaterThan(0);
		for (const g of goals) { expect(g.done).toBe(false); expect(g.grant).toBeGreaterThan(0); }
	});
});

describe('cost-benefit', () => {
	it('values are discounted against the price, and break-even points give exactly €1 per €1', () => {
		const a = appraise(10e6, [{ label: 'x', perYear: 1e6, to: 'fund' }]);
		expect(a.value).toBeCloseTo(1e6 * ANNUITY, 0);
		expect(a.ratio).toBeCloseTo(1.839, 2);
		expect(a.fundYears).toBeCloseTo(10, 5);
		const riders = rideBreakEven('bus', 3e6, 1, 100_000);
		expect(appraise(3e6, rideLines('bus', riders, 1, 100_000)).ratio).toBeCloseTo(1, 5);
		expect(appraise(KIND_SPECS.park.cost, serviceLines('park', serviceBreakEven('park')!)!).ratio).toBeCloseTo(1, 5);
	});

	it('a plant is worth far more when it prevents cuts than when there is plenty', () => {
		const months = (have: number) => Array.from({ length: 12 }, (_, day) => ({ day, need: 100, have }));
		const worth = (have: number) => appraise(KIND_SPECS.gas.cost, supplyLines('gas', 40, 40, cutsAvoided('power', months(have), 40))).ratio;
		expect(cutsAvoided('power', months(120), 40)).toBe(0);
		expect(worth(120)).toBeLessThan(1);
		expect(worth(90)).toBeGreaterThan(1);
	});

	it('records the shortage a plant prevents, whatever month it opens', () => {
		const sim = rich(40);
		sim.state.utilities.water.mainsMLDay *= 0.8;
		const gap = cutsAvoided('water', outlook(sim, 'water'), KIND_SPECS.waterworks.rating);
		const r = sim.apply({ type: 'placeBuilding', kind: 'waterworks', at: spot });
		expect(gap).toBeGreaterThan(0);
		expect(sim.state.telemetry.impacts.find(i => i.id === r.impactId)!.avoided).toBeCloseTo(gap, 5);
	});
});

describe('saves', () => {
	it('building, taxing and policy replay to the same city', () => {
		const a = rich(33);
		a.apply({ type: 'placeHousing', project: 'courtyard', at: spot });
		a.apply({ type: 'setTax', tax: 'business', rate: 0.02 });
		a.stepN(600);
		const b = new Simulation(deserialize(clone(a.state)));
		a.stepN(MINUTES_PER_DAY);
		b.stepN(MINUTES_PER_DAY);
		expect(stateFingerprint(b.state)).toBe(stateFingerprint(a.state));
	});

	it('a version 2 save opens with networks founded and keeps its people', () => {
		const old = clone(makeCity(34).state) as unknown as Record<string, unknown> & { buildings: (Record<string, unknown> | null)[]; persons: unknown[] };
		old.version = 2;
		delete old.utilities;
		delete old.game;
		old.buildings = old.buildings.filter(b => !b || (b.kind !== 'substation' && b.kind !== 'pumpStation'));
		for (const b of old.buildings) if (b) for (const k of ['parcels', 'openAt', 'rating', 'darkToday', 'darkHours', 'dryToday', 'dryHours', 'homes', 'floors']) delete b[k];
		const people = old.persons.length;
		const { sim } = restore(old as unknown as SimState, []);
		expect(Object.keys(sim.state.utilities.districts).length).toBeGreaterThan(0);
		expect(sim.state.persons.length).toBeGreaterThanOrEqual(people);
		sim.stepN(120);
		expect(sim.state.telemetry.lastSummary).not.toBeNull();
	});
});

describe('calendar', () => {
	it('gives long Copenhagen days in June and short ones in December', () => {
		const june = daylight(2), december = daylight(8);
		expect(june.set - june.rise).toBeGreaterThan(17);
		expect(december.set - december.rise).toBeLessThan(7.5);
	});
});
