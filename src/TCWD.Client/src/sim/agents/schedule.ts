import type { Person, PlanItem } from '../state';
import type { Simulation } from '../Simulation';
import type { TripPurpose } from '../core/types';
import { MINUTES_PER_DAY } from '../core/types';
import { AGENTS, KIND_SPECS } from '../config';
import { rand, randInt, randNormal, randRange } from '../core/rng';
import { recordTripEnd } from '../telemetry/telemetry';

/**
 * Daily activity schedules and the per-minute person state machine.
 *
 *   home ──depart──▶ travel ──arrive──▶ activity ──depart──▶ travel ──▶ … ──▶ home
 *
 * `plan` lists the trips of the day in order; `planIdx` points at the next
 * trip to depart for. Each person carries one `nextEventAt`: a departure when
 * at a location, an arrival when travelling.
 */
const FAR_FUTURE = 1e12;

export function planAllDays(sim: Simulation): void {
	for (const p of sim.state.persons) if (p) planDay(sim, p);
}

/** Build today's plan. Called at midnight and for newly arrived residents. */
export function planDay(sim: Simulation, p: Person, onlyFuture = false): void {
	const st = sim.state;
	const dayStart = sim.day * MINUTES_PER_DAY;
	const now = st.tick;
	const items: PlanItem[] = [];
	const home = p.home;

	// Still out at midnight → go home first.
	const whereNext = p.state === 'travel' ? (st.trips[p.tripId]?.dest ?? p.at) : p.at;
	if (whereNext !== home) {
		items.push({ kind: 'home', dest: home, departAt: p.state === 'travel' ? 0 : now, stayMin: 0 });
	}

	const job = p.work >= 0 ? st.buildings[p.work] : null;
	if (p.role === 'worker' && job && !job.abandoned) {
		// Personal habitual start time (stable per person), minus the expected commute.
		const habit = AGENTS.workStartMeanMin + personalOffset(p.id) * AGENTS.workStartSdMin;
		const depart = dayStart + Math.max(5 * 60, habit - p.expectedCommuteMin - 5);
		const stay = AGENTS.workHours * 60 + randRange(st.rng, -40, 40);
		items.push({ kind: 'work', dest: p.work, departAt: depart, stayMin: stay });
		if (rand(st.rng) < AGENTS.afterWorkLeisureProb) {
			const kind: TripPurpose = rand(st.rng) < 0.5 ? 'shop' : 'leisure';
			const dest = chooseDestination(sim, p.work, kind, p.car);
			if (dest >= 0) items.push({ kind, dest, departAt: 0, stayMin: randRange(st.rng, 40, 110) });
		}
	} else if (p.role === 'student' && job && !job.abandoned) {
		const depart = dayStart + AGENTS.schoolStartMin - p.expectedCommuteMin - 5;
		items.push({ kind: 'school', dest: p.work, departAt: depart, stayMin: AGENTS.schoolEndMin - AGENTS.schoolStartMin });
		if (rand(st.rng) < 0.25) {
			const dest = chooseDestination(sim, p.work, 'leisure', false);
			if (dest >= 0) items.push({ kind: 'leisure', dest, departAt: 0, stayMin: randRange(st.rng, 45, 120) });
		}
	} else {
		// Retirees, unemployed and unplaced students: errands and leisure.
		const outings = Math.max(0, Math.round(AGENTS.retireeOutings + randNormal(st.rng) * 0.8));
		let t = dayStart + 9 * 60 + randInt(st.rng, 120);
		for (let i = 0; i < outings; i++) {
			const kind: TripPurpose = rand(st.rng) < 0.55 ? 'shop' : 'leisure';
			const dest = chooseDestination(sim, home, kind, p.car);
			if (dest < 0) continue;
			const stay = randRange(st.rng, 40, 120);
			items.push({ kind, dest, departAt: t, stayMin: stay });
			items.push({ kind: 'home', dest: home, departAt: 0, stayMin: randRange(st.rng, 60, 180) });
			t += stay + 180 + randInt(st.rng, 120);
		}
	}
	if (items.length && items[items.length - 1].kind !== 'home') {
		items.push({ kind: 'home', dest: home, departAt: 0, stayMin: 0 });
	}

	p.plan = onlyFuture ? items.filter(it => it.departAt === 0 || it.departAt >= now) : items;
	p.planIdx = 0;
	if (p.state !== 'travel') {
		p.nextEventAt = p.plan.length ? Math.max(now, p.plan[0].departAt) : FAR_FUTURE;
	}
}

/** Deterministic per-person value in roughly [-2, 2]. */
function personalOffset(id: number): number {
	let h = (id * 2654435761) >>> 0;
	h ^= h >>> 15;
	h = Math.imul(h, 2246822519) >>> 0;
	h ^= h >>> 13;
	const u = (h >>> 0) / 4294967296;
	return (u - 0.5) * 3.2;
}

/**
 * Destination choice for discretionary trips: sample candidates and weight by
 * attractiveness × exp(−β · generalised cost). Accessibility therefore shapes
 * where people shop and play, and which businesses get footfall.
 */
export function chooseDestination(sim: Simulation, from: number, kind: TripPurpose, car: boolean): number {
	const st = sim.state;
	const pool: number[] = [];
	if (kind === 'shop') pool.push(...(sim.byKind.get('commercial') ?? []));
	else {
		pool.push(...(sim.byKind.get('leisure') ?? []), ...(sim.byKind.get('park') ?? []));
		const com = sim.byKind.get('commercial') ?? [];
		// Restaurants, cinemas etc. live in commercial buildings too.
		for (let i = 0; i < com.length; i += 2) pool.push(com[i]);
	}
	if (pool.length === 0) return -1;
	const samples = Math.min(10, pool.length);
	let best = -1;
	let total = 0;
	const cand: number[] = [];
	const w: number[] = [];
	for (let i = 0; i < samples; i++) {
		const id = pool[randInt(st.rng, pool.length)];
		const b = st.buildings[id]!;
		const cost = sim.router.bestCost(from, id, car);
		if (!isFinite(cost)) continue;
		const attract = Math.sqrt(Math.max(10, b.capacity || 60) * (KIND_SPECS[b.kind].visitorsPerCapDay || 1)) * (0.4 + b.health);
		const weight = attract * Math.exp(-0.07 * cost);
		cand.push(id);
		w.push(weight);
		total += weight;
	}
	if (total <= 0) return -1;
	let r = rand(st.rng) * total;
	for (let i = 0; i < cand.length; i++) {
		if (r < w[i]) { best = cand[i]; break; }
		r -= w[i];
	}
	return best < 0 ? cand[cand.length - 1] : best;
}

/** Advance every person whose next event is due. */
export function processPeople(sim: Simulation): void {
	const st = sim.state;
	const now = st.tick;
	const scale = st.agentScale;
	for (const p of st.persons) {
		if (!p || p.nextEventAt > now) continue;
		if (p.state === 'travel') arrive(sim, p, now, scale);
		else depart(sim, p, now, scale);
	}
}

function depart(sim: Simulation, p: Person, now: number, scale: number): void {
	const st = sim.state;
	if (p.planIdx >= p.plan.length) {
		p.nextEventAt = FAR_FUTURE;
		return;
	}
	const item = p.plan[p.planIdx++];
	if (item.dest === p.at || !st.buildings[item.dest]) {
		// Already there (or destination vanished): just stay.
		p.state = p.at === p.home ? 'home' : 'activity';
		p.nextEventAt = nextDeparture(p, now + item.stayMin);
		return;
	}
	const trip = sim.router.planPersonTrip(p.at, item.dest, item.kind, p.car, now, p.id);
	if (!trip) {
		st.telemetry.failedTripsToday += scale;
		// Unreachable: the activity is skipped. Missing work counts against the employer.
		p.state = p.at === p.home ? 'home' : 'activity';
		p.nextEventAt = nextDeparture(p, now + 30);
		return;
	}
	sim.startTrip(trip, scale);
	p.state = 'travel';
	p.tripId = trip.id;
	p.stayMin = item.stayMin;
	p.nextEventAt = Math.max(now + 1, Math.ceil(trip.arrive));
}

function arrive(sim: Simulation, p: Person, now: number, scale: number): void {
	const st = sim.state;
	const trip = p.tripId >= 0 ? st.trips[p.tripId] : null;
	if (trip) {
		const minutes = trip.arrive - trip.depart;
		recordTripEnd(sim, trip, scale);
		const dest = st.buildings[trip.dest];
		if (trip.purpose === 'work' || trip.purpose === 'school') {
			p.lastCommuteMin = minutes;
			p.expectedCommuteMin = p.expectedCommuteMin * 0.7 + minutes * 0.3;
			if (dest) dest.workersToday += scale;
		} else if ((trip.purpose === 'shop' || trip.purpose === 'leisure') && dest) {
			dest.visitsToday += scale;
		}
		p.at = st.buildings[trip.dest] ? trip.dest : p.home; // destination demolished mid-trip
		sim.endTrip(trip);
	}
	p.tripId = -1;
	p.state = p.at === p.home ? 'home' : 'activity';
	p.nextEventAt = nextDeparture(p, now + p.stayMin);
}

function nextDeparture(p: Person, earliest: number): number {
	if (p.planIdx >= p.plan.length) return FAR_FUTURE;
	const it = p.plan[p.planIdx];
	return Math.max(earliest, it.departAt);
}
