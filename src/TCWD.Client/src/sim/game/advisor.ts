import type { Simulation } from '../Simulation';
import type { BuildingKind, Vec2 } from '../core/types';
import { ECONOMY, TERM } from '../config';
import { monthLabel } from '../calendar';
import { districtOutlook, outlook, tightest, STATION } from '../utilities/utilities';

/**
 * The city's advisers: the few things that most need the player's attention,
 * worst first, each with the place it concerns and what would fix it.
 */
export type IssueFix =
	| { open: 'build'; category: 'homes' | 'power' | 'water' | 'transport' | 'services' | 'zoning'; item?: BuildingKind }
	| { open: 'panel'; panel: 'money' | 'power' | 'water' | 'people' | 'transport' };

export interface Issue {
	id: string;
	level: 'urgent' | 'warning' | 'hint';
	title: string;
	detail: string;
	fix: IssueFix;
	fixLabel: string;
	at: Vec2 | null;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

export function advise(sim: Simulation): Issue[] {
	const st = sim.state;
	const s = st.telemetry.lastSummary;
	const out: Issue[] = [];
	const u = st.utilities;

	for (const kind of ['power', 'water'] as const) {
		const word = kind === 'power' ? 'electricity' : 'water';
		const station = kind === 'power' ? 'substation' : 'pumping station';
		const months = outlook(sim, kind);
		// A shortage now or next month outranks a worse one later in the year.
		const near = tightest(months.slice(0, 2));
		const t = near.margin < 0 ? near : tightest(months);
		const soon = t.day - sim.day <= 1;
		if (t.margin < 0.03) {
			out.push({
				id: `${kind}:city`, level: t.margin < 0 && soon ? 'urgent' : 'warning',
				title: t.margin < 0 ? (soon ? `Not enough ${word}` : `${kind === 'power' ? 'Electricity' : 'Water'} runs short in ${monthLabel(t.day)}`) : `Little spare ${word} in ${monthLabel(t.day)}`,
				detail: t.margin < 0 ? `Demand will be ${Math.max(1, Math.ceil(-t.margin * 100))}% above what the city can supply. ${kind === 'power' ? 'Plants take 2–5 months to build.' : 'Waterworks take 3 months to build.'}` : `Only ${pct(t.margin)} to spare. One fault or a growing population would cause cuts.`,
				fix: { open: 'build', category: kind, item: kind === 'power' ? 'gas' : 'waterworks' },
				fixLabel: 'Add supply', at: null,
			});
		}
		// The worst local network not already being relieved.
		let worst = -1, load = 0;
		for (const id of sim.byKind.get(STATION[kind]) ?? []) {
			const d = u.districts[id];
			if (!d || d.capacity <= 0) continue;
			const v = districtOutlook(sim, kind, d);
			if (v > load) { load = v; worst = id; }
		}
		if (worst >= 0 && load > 0.95) {
			const b = st.buildings[worst]!;
			const now = Math.max(u.districts[worst].peak, u.districts[worst].peakToday) / u.districts[worst].capacity;
			const relief = st.buildings.some(o => o && o.kind === STATION[kind] && o.openAt > st.tick && Math.hypot(o.x - b.x, o.z - b.z) < 900);
			if (!relief) out.push({
				id: `${kind}:district`, level: now > 1 ? 'urgent' : load > 1 ? 'warning' : 'hint',
				title: now > 1 ? `Overloaded ${station}` : load > 1 ? `A ${station} will overload next ${kind === 'power' ? 'winter' : 'summer'}` : `A ${station} is nearly full`,
				detail: `It ${now > 1 ? `peaks at ${pct(now)}` : `is heading for ${pct(load)}`} of capacity and serves ${Math.round(u.districts[worst].people / 100) / 10}k people. ${load > 1 ? 'The area loses supply at busy hours.' : 'More homes here will overload it.'} Build another next to the area to share the load.`,
				fix: { open: 'build', category: kind, item: STATION[kind] }, fixLabel: `Add a ${station}`, at: { x: b.x, z: b.z },
			});
		}
	}

	const net = s?.netPerMonth ?? 0;
	if (st.economy.cash < 0) out.push({ id: 'cash', level: 'urgent', title: 'The city is overdrawn', detail: `${ECONOMY.bankruptcyMonths - st.economy.monthsNegative} months until the state takes over.`, fix: { open: 'panel', panel: 'money' }, fixLabel: 'Open budget', at: null });
	else if (net < 0) out.push({ id: 'deficit', level: st.economy.cash + net * 12 < 0 ? 'urgent' : 'warning', title: 'Spending more than you earn', detail: `Losing €${(-net / 1e6).toFixed(1)}M a month. The fund lasts about ${Math.max(1, Math.floor(st.economy.cash / -net))} months.`, fix: { open: 'panel', panel: 'money' }, fixLabel: 'Open budget', at: null });

	if (s && sim.day >= 1) {
		const homes = s.population + s.housingFree;
		const vacancy = homes ? s.housingFree / homes : 1;
		const coming = st.buildings.reduce((n, b) => n + (b && b.kind === 'residential' && b.openAt > st.tick ? b.capacity : 0), 0);
		if (vacancy < 0.03 && coming < 1500) out.push({ id: 'homes', level: vacancy < 0.015 ? 'warning' : 'hint', title: 'The city is almost full', detail: `Only ${pct(vacancy)} of homes are free, so nobody new can move in. Build homes or zone land for them.`, fix: { open: 'build', category: 'homes' }, fixLabel: 'Build homes', at: null });
		const work = s.employed + s.unemployed;
		if (work && s.unemployed / work > 0.1) out.push({ id: 'jobs', level: 'warning', title: 'Too few jobs within reach', detail: `${pct(s.unemployed / work)} are out of work. Zone offices and shops, or connect people to jobs with better transport.`, fix: { open: 'build', category: 'zoning' }, fixLabel: 'Zone for jobs', at: null });
		if (s.congestedKm > 6) {
			let seg = -1, vc = 0;
			for (const g of st.network.segments) {
				if (!g || g.kind !== 'road') continue;
				const v = Math.max(st.flows.volAB[g.id] ?? 0, st.flows.volBA[g.id] ?? 0) / (Math.max(1, g.lanes) * 900);
				if (v > vc) { vc = v; seg = g.id; }
			}
			const n = seg >= 0 ? st.network.nodes[st.network.segments[seg]!.a] : null;
			out.push({ id: 'traffic', level: 'hint', title: 'Roads are jammed', detail: `${s.congestedKm.toFixed(1)} km of street is over capacity. A bus line, metro or congestion charge takes cars off the road.`, fix: { open: 'build', category: 'transport' }, fixLabel: 'Improve transport', at: n ? { x: n.x, z: n.z } : null });
		}
	}
	if (st.game.mode === 'term' && !st.game.result && st.game.approval < TERM.winApproval - 4) {
		const worst = Object.entries(st.game.factors).sort((a, b) => a[1] - b[1])[0];
		out.push({ id: 'approval', level: st.game.approval < TERM.ousterApproval + 5 ? 'urgent' : 'warning', title: `Approval is down to ${Math.round(st.game.approval)}%`, detail: `The biggest complaint is ${worst[0]}. You need ${TERM.winApproval}% on election day.`, fix: { open: 'panel', panel: 'people' }, fixLabel: 'See why', at: null });
	}
	const rank = { urgent: 0, warning: 1, hint: 2 };
	return out.sort((a, b) => rank[a.level] - rank[b.level]).slice(0, 5);
}
