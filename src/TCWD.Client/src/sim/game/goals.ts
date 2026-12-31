import type { Simulation } from '../Simulation';
import { districtOutlook, outlook, tightest } from '../utilities/utilities';
import { monthLabel } from '../calendar';

/**
 * Goals give the term a direction and the treasury a boost. They run in
 * order, three at a time; each measures the real simulation, so any way of
 * getting there counts.
 */
export interface GoalStatus {
	id: string;
	title: string;
	why: string;
	/** "Now" and "goal" in words. */
	now: string;
	progress: number; // 0..1
	grant: number;
	done: boolean;
}

interface Goal {
	id: string;
	title: string;
	why: string;
	grant: number;
	measure: (sim: Simulation) => { progress: number; now: string };
}

const int = (v: number) => Math.round(v).toLocaleString('en-GB');
const pct = (v: number) => `${Math.round(v * 100)}%`;
const ratio = (v: number) => Math.max(0, Math.min(1, v));

function margin(kind: 'power' | 'water', need: number) {
	return (sim: Simulation) => {
		const t = tightest(outlook(sim, kind));
		return {
			progress: t.margin >= need ? 1 : ratio(0.5 + (t.margin / need) * 0.49),
			now: t.margin < 0 ? `${Math.max(1, Math.ceil(-t.margin * 100))}% short in ${monthLabel(t.day, true)}` : `${Math.round(t.margin * 100)}% spare in ${monthLabel(t.day, true)}`,
		};
	};
}

const GOALS: Goal[] = [
	{
		id: 'water', title: 'Keep the taps running this summer', grant: 15_000_000,
		why: 'Wells run low in August just as people use most. Get at least 5 % spare water in every month ahead.',
		measure: margin('water', 0.05),
	},
	{
		id: 'homes', title: 'Open homes for 2,500 people', grant: 20_000_000,
		why: 'The city is nearly full. New residents pay tax, fill jobs, and need power, water and transport.',
		measure: sim => {
			let open = 0, coming = 0;
			for (const b of sim.state.buildings) {
				if (!b || b.kind !== 'residential' || b.origin === 'baseline' || b.abandoned) continue;
				if (b.openAt > sim.state.tick) coming += b.capacity;
				else open += b.capacity;
			}
			return { progress: ratio(open / 2500), now: `Room for ${int(open)}${coming ? `, ${int(coming)} more being built` : ' so far'}` };
		},
	},
	{
		id: 'power', title: 'Be ready for winter', grant: 20_000_000,
		why: 'Electricity use peaks on January evenings and grows every year. Get at least 8 % spare in every month ahead.',
		measure: margin('power', 0.08),
	},
	{
		id: 'transport', title: 'Open a transport route people use', grant: 20_000_000,
		why: 'A new road, bus or metro line carrying 2,000 people or vehicles a day.',
		measure: sim => {
			let best = 0;
			for (const r of sim.state.telemetry.impacts) {
				if (!r.target || !['road', 'track', 'line'].includes(r.target.kind)) continue;
				best = Math.max(best, (r.usage ?? []).slice(-24).reduce((a, b) => a + b, 0));
			}
			return { progress: ratio(best / 2000), now: `${int(best)} a day on your busiest route` };
		},
	},
	{
		id: 'districts', title: 'Relieve every overloaded district', grant: 15_000_000,
		why: 'No substation or pumping station expected above 95% of its capacity in the year ahead.',
		measure: sim => {
			const all = Object.entries(sim.state.utilities.districts).filter(([, d]) => d.capacity > 0 && d.peak > 0);
			const over = all.filter(([id, d]) => districtOutlook(sim, sim.state.buildings[Number(id)]?.kind === 'substation' ? 'power' : 'water', d) > 0.95).length;
			return { progress: all.length ? 1 - over / all.length : 0, now: over ? `${over} of ${all.length} stations above 95%` : 'All below 95%' };
		},
	},
	{
		id: 'green', title: 'Get 20 % of electricity from wind and sun', grant: 30_000_000,
		why: 'Local renewables cut import bills and emissions.',
		measure: sim => {
			const v = sim.state.telemetry.lastSummary?.renewableShare ?? 0;
			return { progress: ratio(v / 0.2), now: `${pct(v)} now` };
		},
	},
	{
		id: 'cars', title: 'Cut car trips by 5 points', grant: 25_000_000,
		why: 'Better routes, cheaper fares or a congestion charge move people out of cars.',
		measure: sim => {
			const s = sim.state;
			const now = s.telemetry.lastSummary?.modalSplit.car ?? 0;
			const from = s.game.start.carShare;
			return { progress: from > 0 && now > 0 ? ratio((from - now) / 0.05) : 0, now: `${pct(now)} of trips by car, ${pct(from)} at the start` };
		},
	},
	{
		id: 'approval', title: 'Win over the city: 62 % approval', grant: 20_000_000,
		why: 'Check the approval breakdown to see what matters most to people.',
		measure: sim => ({ progress: ratio((sim.state.game.approval - 40) / 22), now: `${Math.round(sim.state.game.approval)}% now` }),
	},
	{
		id: 'metropolis', title: 'Grow the city by 10,000 people', grant: 40_000_000,
		why: 'With homes, jobs, power, water and transport all keeping up.',
		measure: sim => {
			const s = sim.state;
			const grown = (s.telemetry.lastSummary?.population ?? 0) - s.game.start.population;
			return { progress: ratio(grown / 10_000), now: `${int(Math.max(0, grown))} of 10,000` };
		},
	},
];

export const GOAL_COUNT = GOALS.length;

/** The next three unfinished goals. */
export function activeGoals(sim: Simulation): GoalStatus[] {
	const done = new Set(sim.state.game.goalsDone);
	return GOALS.filter(g => !done.has(g.id)).slice(0, 3).map(g => {
		const m = g.measure(sim);
		return { id: g.id, title: g.title, why: g.why, grant: g.grant, now: m.now, progress: m.progress, done: m.progress >= 1 };
	});
}
