import type { CityEvent, NewsItem } from '../state';
import type { Simulation } from '../Simulation';
import type { Vec2 } from '../core/types';
import { MINUTES_PER_DAY } from '../core/types';
import { TERM } from '../config';
import { monthName, monthOf } from '../calendar';
import { rand, randInt } from '../core/rng';

/** Things that happen to the city, and the news feed that reports them. */

export function addNews(sim: Simulation, tone: NewsItem['tone'], title: string, detail = '', where: Vec2 | null = null): void {
	const g = sim.state.game;
	g.news.push({ id: g.nextId++, at: sim.state.tick, tone, title, detail, where });
	if (g.news.length > 40) g.news.shift();
}

/** Report something at most once every `quietMin` simulated minutes. */
export function reportOnce(sim: Simulation, key: string, quietMin: number, tone: NewsItem['tone'], title: string, detail = '', where: Vec2 | null = null): void {
	const g = sim.state.game;
	const last = g.reported[key];
	if (last !== undefined && sim.state.tick - last < quietMin) return;
	g.reported[key] = sim.state.tick;
	addNews(sim, tone, title, detail, where);
}

export function eventActive(sim: Simulation, kind: CityEvent['kind']): CityEvent | null {
	const now = sim.state.tick;
	for (const e of sim.state.game.events) if (e.kind === kind && e.from <= now && now < e.until) return e;
	return null;
}

/** Once a month: maybe something happens. Weather follows the season; equipment fails at any time. */
export function monthlyEvents(sim: Simulation): void {
	const st = sim.state;
	const g = st.game;
	g.events = g.events.filter(e => e.until > st.tick);
	if (sim.day < TERM.firstEventMonth || g.events.length) return;
	if (rand(st.rng) >= TERM.eventChancePerMonth) return;
	const m = monthOf(sim.day);
	const options: CityEvent['kind'][] = ['burstMain', 'cableFault', 'employer'];
	if (m >= 5 && m <= 7) options.push('heatwave', 'heatwave');
	if (m === 11 || m <= 1) options.push('coldSnap', 'coldSnap');
	const kind = options[randInt(st.rng, options.length)];
	const event: CityEvent = { id: g.nextId++, kind, title: '', detail: '', from: st.tick, until: st.tick + MINUTES_PER_DAY, building: -1 };
	let where: Vec2 | null = null;
	let tone: NewsItem['tone'] = 'bad';
	switch (kind) {
		case 'heatwave':
			event.title = `Heatwave in ${monthName(sim.day)}`;
			event.detail = 'Gardens, showers and cooling push water use up 12 % this month.';
			break;
		case 'coldSnap':
			event.title = `Cold snap in ${monthName(sim.day)}`;
			event.detail = 'Heating pushes electricity use up 10 % this month.';
			break;
		case 'burstMain': {
			const pumps = (sim.byKind.get('pumpStation') ?? []).slice().sort((a, b) => a - b);
			if (!pumps.length) return;
			event.building = pumps[randInt(st.rng, pumps.length)];
			const b = st.buildings[event.building]!;
			where = { x: b.x, z: b.z };
			event.title = 'Burst water main';
			event.detail = 'One pumping station runs at half capacity for a month. A second station nearby would share its load.';
			break;
		}
		case 'cableFault':
			event.title = 'Fault on the import cable';
			event.detail = 'The city can import 20 % less electricity for a month.';
			break;
		case 'employer':
			event.title = 'A large employer is looking for space';
			event.detail = 'Demand for offices is up. Zone land for offices to bring the jobs here.';
			event.until = st.tick + 3 * MINUTES_PER_DAY;
			tone = 'good';
			break;
	}
	g.events.push(event);
	addNews(sim, tone, event.title, event.detail, where);
}
