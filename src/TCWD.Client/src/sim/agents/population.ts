import type { Building, Person } from '../state';
import type { Simulation } from '../Simulation';
import type { BuildingKind, PersonRole } from '../core/types';
import { AGENTS, BEHAVIOUR } from '../config';
import { rand, randInt, stochasticRound } from '../core/rng';
import { planDay } from './schedule';

/**
 * Population dynamics and labour/school matching.
 *
 * One agent stands for `agentScale` persons. Building capacities are in
 * persons, so a building houses `capacity / agentScale` agents.
 */
export const WORKPLACE_KINDS: readonly BuildingKind[] = ['commercial', 'office', 'industrial', 'leisure', 'serviceDepot'];

export function createPerson(sim: Simulation, home: number, role: PersonRole): Person {
	const st = sim.state;
	const p: Person = {
		id: st.persons.length,
		home,
		role,
		work: -1,
		car: rand(st.rng) < BEHAVIOUR.carOwnership,
		state: 'home',
		at: home,
		nextEventAt: 1e12,
		plan: [],
		planIdx: 0,
		tripId: -1,
		stayMin: 0,
		expectedCommuteMin: 20,
		lastCommuteMin: 0,
		longCommuteDays: 0,
		unemployedDays: 0,
	};
	st.persons.push(p);
	return p;
}

function pickRole(sim: Simulation): PersonRole {
	const r = rand(sim.state.rng);
	if (r < AGENTS.shareWorkers) return 'worker';
	if (r < AGENTS.shareWorkers + AGENTS.shareStudents) return 'student';
	return 'retiree';
}

export function removePerson(sim: Simulation, p: Person): void {
	const st = sim.state;
	if (p.tripId >= 0) {
		const t = st.trips[p.tripId];
		if (t) sim.endTrip(t);
	}
	st.persons[p.id] = null;
}

/** Occupancy / assignment counts in agents, recomputed on demand. */
export function counts(sim: Simulation): { residents: Float64Array; assigned: Float64Array } {
	const n = sim.state.buildings.length;
	const residents = new Float64Array(n);
	const assigned = new Float64Array(n);
	for (const p of sim.state.persons) {
		if (!p) continue;
		residents[p.home]++;
		if (p.work >= 0) assigned[p.work]++;
	}
	return { residents, assigned };
}

/** Fill residential buildings to a fraction of capacity (city founding). */
export function seedPopulation(sim: Simulation, fill = 0.85): void {
	const st = sim.state;
	for (const b of st.buildings) {
		if (!b || b.kind !== 'residential' || b.abandoned) continue;
		const agents = stochasticRound(st.rng, (b.capacity * fill) / st.agentScale);
		for (let i = 0; i < agents; i++) createPerson(sim, b.id, pickRole(sim));
	}
	// Each round samples a few workplaces; three rounds settle a working city.
	for (let i = 0; i < 3; i++) matchJobsAndSchools(sim, Infinity);
	for (const p of st.persons) if (p) planDay(sim, p, true);
}

/** Daily: departures, arrivals, job & school matching. */
export function dailyPopulation(sim: Simulation): void {
	const st = sim.state;
	// An unpopular city loses people a little at a time; long cuts drive out the homes they hit.
	const discontent = Math.max(0, 42 - st.game.approval) / 42 * 0.035;

	// ── Leave: abandoned homes, long-term unemployment, unbearable commutes ──
	for (const p of st.persons) {
		if (!p) continue;
		const home = st.buildings[p.home];
		if (!home || home.abandoned) { removePerson(sim, p); continue; }
		const leave = discontent + Math.min(0.12, home.darkHours * 0.012 + home.dryHours * 0.016);
		if (leave > 0 && rand(st.rng) < leave) { removePerson(sim, p); continue; }
		if (p.role === 'worker') {
			if (p.work < 0) p.unemployedDays++;
			else p.unemployedDays = 0;
			if (p.lastCommuteMin > AGENTS.maxCommuteBeforeMoveMin) p.longCommuteDays++;
			else p.longCommuteDays = 0;
			if (p.longCommuteDays > 3) {
				// quit and look for something closer
				p.work = -1;
				p.longCommuteDays = 0;
			}
			if (p.unemployedDays > 6 && rand(st.rng) < 0.25) removePerson(sim, p);
		}
	}

	matchJobsAndSchools(sim, 4000);
}

/**
 * Arrivals, spread through the day: residential demand pulls households into
 * free homes a little every hour (same daily total as one big batch), so the
 * population visibly responds to what the player does.
 */
export function hourlyArrivals(sim: Simulation): void {
	const st = sim.state;
	const scale = st.agentScale;
	const demand = st.economy.demand.residential;
	// People move to a city they hear good things about.
	const pullDay = Math.max(0, Math.min(1, (0.05 + demand * 0.16) * Math.min(1.3, st.game.approval / 50)));
	if (pullDay <= 0) return;
	const pullHour = 1 - Math.pow(1 - pullDay, 1 / 24);
	const { residents } = counts(sim);
	let arrived = 0;
	for (const b of st.buildings) {
		if (!b || b.kind !== 'residential' || b.abandoned || b.openAt > st.tick || !sim.access.has(b.id)) continue;
		const free = b.capacity / scale - residents[b.id];
		if (free < 0.5) continue;
		const n = stochasticRound(st.rng, free * pullHour * (0.5 + b.health * 0.5));
		for (let i = 0; i < n; i++) {
			const p = createPerson(sim, b.id, pickRole(sim));
			p.state = 'home';
			arrived++;
		}
	}
	if (!arrived) return;
	matchJobsAndSchools(sim, 600);
	// New residents get a plan for the rest of today.
	for (const p of st.persons) if (p && p.plan.length === 0 && p.state === 'home') planDay(sim, p, true);
}

/**
 * Gravity-model matching: each unemployed worker samples workplaces with
 * vacancies and picks one with probability ∝ √vacancies · exp(−β · cost).
 * Jobs that no one can reach stay vacant, which hurts those businesses.
 */
export function matchJobsAndSchools(sim: Simulation, budget: number): void {
	const st = sim.state;
	const scale = st.agentScale;
	const { assigned } = counts(sim);
	const workplaces: number[] = [];
	for (const k of WORKPLACE_KINDS) workplaces.push(...(sim.byKind.get(k) ?? []));
	workplaces.sort((a, b) => a - b);
	const schools = (sim.byKind.get('school') ?? []).slice();

	// Drop assignments to vanished/abandoned places.
	for (const p of st.persons) {
		if (!p || p.work < 0) continue;
		const w = st.buildings[p.work];
		if (!w || w.abandoned) {
			if (w) assigned[w.id]--;
			p.work = -1;
		}
	}

	let tries = 0;
	for (const p of st.persons) {
		if (!p || p.work >= 0 || tries >= budget) continue;
		if (p.role === 'retiree') continue;
		const pool = p.role === 'worker' ? workplaces : schools;
		if (pool.length === 0) continue;
		tries++;
		const picked = pickPlace(sim, p, pool, assigned, scale);
		if (picked >= 0) {
			p.work = picked;
			assigned[picked]++;
		}
	}
}

function pickPlace(sim: Simulation, p: Person, pool: readonly number[], assigned: Float64Array, scale: number): number {
	const st = sim.state;
	const samples = Math.min(14, pool.length);
	const cand: number[] = [];
	const w: number[] = [];
	let total = 0;
	for (let i = 0; i < samples; i++) {
		const id = pool[randInt(st.rng, pool.length)];
		const b: Building = st.buildings[id]!;
		const vacancy = b.capacity / scale - assigned[id];
		if (vacancy < 0.5) continue;
		const cost = sim.router.bestCost(p.home, id, p.car);
		if (!isFinite(cost) || cost > BEHAVIOUR.maxTripGenMin) continue;
		const weight = Math.sqrt(vacancy) * Math.exp(-0.05 * cost);
		cand.push(id);
		w.push(weight);
		total += weight;
	}
	if (total <= 0) return -1;
	let r = rand(st.rng) * total;
	for (let i = 0; i < cand.length; i++) {
		if (r < w[i]) return cand[i];
		r -= w[i];
	}
	return cand[cand.length - 1];
}
