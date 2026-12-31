import type { GameState } from '../state';
import type { Simulation } from '../Simulation';
import { ECONOMY, TERM } from '../config';
import { settle } from '../economy/economy';
import { monthLabel } from '../calendar';
import { STATION } from '../utilities/utilities';
import { updateApproval } from './approval';
import { addNews, reportOnce } from './events';
import { activeGoals } from './goals';

/** The mayor's term: approval, goals and grants, elections, and how it can end early. */
export function createGame(): GameState {
	return {
		approval: TERM.startApproval, target: TERM.startApproval,
		factors: { taxes: 0, jobs: 0, homes: 0, travel: 0, power: 0, water: 0, services: 0, environment: 0 },
		mode: 'term', result: null, resultReason: '', monthsUnpopular: 0, goalsDone: [],
		start: { population: 0, approval: TERM.startApproval, carShare: 0, co2: 0, renewables: 0 },
		events: [], news: [], nextId: 1, reported: {},
	};
}

export function electionDay(): number {
	return TERM.months;
}

/** Hourly, after telemetry: opinion, goals, supply news. */
export function gameHour(sim: Simulation): void {
	const st = sim.state;
	const g = st.game;
	const s = st.telemetry.lastSummary;
	if (!s) return;

	// Travel and CO₂ baselines need a full day of trips.
	if (!g.start.population) g.start.population = s.population;
	if (!g.start.co2 && st.telemetry.hourly.length >= 24) {
		g.start.co2 = s.co2TonnesDay;
		g.start.carShare = s.modalSplit.car;
		g.start.renewables = s.renewableShare;
	}
	updateApproval(sim);

	// Goals compare with a settled city, so they start counting after the first full day.
	if (st.telemetry.hourly.length >= 24) {
		for (const goal of activeGoals(sim)) {
			if (!goal.done) continue;
			g.goalsDone.push(goal.id);
			settle(st, 'state:grants', goal.grant);
			addNews(sim, 'good', `Goal reached: ${goal.title}`, `The state pays out a grant of €${Math.round(goal.grant / 1e6)}M.`);
		}
	}

	for (const kind of ['power', 'water'] as const) {
		const cut = (sim.byKind.get(STATION[kind]) ?? []).filter(id => st.utilities.districts[id]?.cut);
		if (!cut.length) continue;
		let people = 0;
		for (const id of cut) people += st.utilities.districts[id].people;
		const b = st.buildings[cut[0]]!;
		reportOnce(sim, `cut:${kind}`, 1440, 'bad',
			kind === 'power' ? 'Power cuts' : 'Taps run dry',
			`About ${Math.round(people / 1000).toLocaleString('en-GB')},000 people are affected. ${kind === 'power' ? 'Businesses are losing trade.' : 'Homes and businesses have no pressure.'}`,
			{ x: b.x, z: b.z });
	}
}

/** Once a month, after the books close: election, bankruptcy, no confidence. */
export function gameMonth(sim: Simulation): void {
	const st = sim.state;
	const g = st.game;
	g.monthsUnpopular = g.approval < TERM.ousterApproval ? g.monthsUnpopular + 1 : 0;
	if (st.economy.cash < 0) reportOnce(sim, 'cash', 2880, 'bad', 'The city is overdrawn', `After ${ECONOMY.bankruptcyMonths} months in the red the state takes over. Raise taxes, cut costs or borrow.`);
	if (g.mode !== 'term' || g.result) return;

	const end = (result: 'won' | 'lost', reason: string) => {
		g.result = result;
		g.resultReason = reason;
		addNews(sim, result === 'won' ? 'good' : 'bad', result === 'won' ? 'Re-elected' : 'Out of office', reason);
	};
	if (st.economy.monthsNegative >= ECONOMY.bankruptcyMonths) end('lost', `The city was overdrawn for ${ECONOMY.bankruptcyMonths} months and the state took over its finances.`);
	else if (g.monthsUnpopular >= TERM.ousterMonths) end('lost', `Approval stayed below ${TERM.ousterApproval}% for ${TERM.ousterMonths} months and the council voted you out.`);
	else if (sim.day >= electionDay()) {
		const v = Math.round(g.approval);
		if (g.approval >= TERM.winApproval) end('won', `${v}% of voters backed you in the ${monthLabel(sim.day)} election.`);
		else end('lost', `Only ${v}% of voters backed you in the ${monthLabel(sim.day)} election.`);
	} else if (sim.day === electionDay() - 6) addNews(sim, 'info', 'Six months to the election', `You need ${TERM.winApproval}% approval on the day.`);
}
