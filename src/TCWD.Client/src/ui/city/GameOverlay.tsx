import { useEffect, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, Info } from 'lucide-react';
import { TERM } from '../../sim/config';
import { GOAL_COUNT } from '../../sim/game/goals';
import { monthLabel } from '../../sim/calendar';
import type { NewsItem } from '../../sim/state';
import { cityUi, useCityUi } from '../../city/store';
import { useCity, useSim } from './CityContext';
import { int, money, pct } from './format';
import s from './hud.module.css';
import g from './game.module.css';

const ICON = { good: CircleCheck, bad: CircleAlert, info: Info };

/** City news as it happens: each item shows for a few seconds under the top bar. */
export function News() {
	const { client, view } = useCity();
	const last = useRef(-1);
	const [items, setItems] = useState<NewsItem[]>([]);
	useEffect(() => {
		const read = () => {
			const news = client.telemetry?.game.news;
			if (!news) return;
			// Opening a saved city shouldn't replay old headlines.
			const fresh = last.current < 0 ? [] : news.filter(n => n.id > last.current);
			last.current = news[news.length - 1]?.id ?? 0;
			if (!fresh.length) return;
			setItems(cur => [...cur, ...fresh].slice(-3));
			for (const n of fresh) setTimeout(() => setItems(cur => cur.filter(x => x.id !== n.id)), 9000);
		};
		client.on('telemetry', read);
		return () => client.off('telemetry', read);
	}, [client]);
	return (
		<div className={g.news} aria-live="polite">
			{items.map(n => {
				const I = ICON[n.tone];
				return (
					<button key={n.id} type="button" className={g.newsItem} data-tone={n.tone} onClick={() => { if (n.where) view.focus(n.where); setItems(cur => cur.filter(x => x.id !== n.id)); }}>
						<I size={18} aria-hidden />
						<span><strong>{n.title}</strong>{n.detail && <span>{n.detail}</span>}</span>
					</button>
				);
			})}
		</div>
	);
}

/** First minute of a new city: the job, in three lines, with the clock stopped. */
export function Intro() {
	const { client } = useCity();
	const show = useCityUi(x => x.intro);
	useEffect(() => { if (show) client.setSpeed('paused'); }, [show, client]);
	if (!show) return null;
	return (
		<div className={g.scrim}>
			<div className={g.modal} role="dialog" aria-label="Welcome">
				<h1>You run {client.name} now</h1>
				<p className={g.lead}>You have a fund, a growing city and four years until the vote. This is the real inner city, with real streets, buildings and metro lines.</p>
				<dl className={g.brief}>
					<div><dt>Spend the fund</dt><dd>Pick homes, power, water or transport below and click the map. Before you pay, you see the cost, the opening month and what it changes.</dd></div>
					<div><dt>Stay ahead of demand</dt><dd>Water runs short first, in summer. Electricity follows on winter evenings. Building takes months, so order early.</dd></div>
					<div><dt>Keep people with you</dt><dd>Set taxes, fares and budgets. Approval must be {TERM.winApproval}% or more in {monthLabel(TERM.months)}.</dd></div>
				</dl>
				<button type="button" className={g.goBtn} autoFocus onClick={() => { cityUi.set({ intro: false }); client.setSpeed('normal'); }}>Start in {monthLabel(0)}</button>
				<p className={g.quiet}>{client.storageOk ? 'No sign-up. Your city saves itself in this browser, so you can come back to it on this device.' : "This browser won't let the game save, so your city lasts until you close this tab. Open the link in your normal browser to keep it."}</p>
			</div>
		</div>
	);
}

/** Election night, or the day it ended early. */
export function TermResult() {
	const client = useSim('telemetry');
	const { view, restart } = useCity();
	const tel = client.telemetry;
	const game = tel?.game;
	const over = !!game && game.mode === 'term' && !!game.result;
	useEffect(() => { if (over) client.setSpeed('paused'); }, [over, client]);
	if (!over || !tel?.summary || !game) return null;
	const m = tel.summary;
	const rows: [string, string, string][] = [
		['Population', int(game.start.population), int(m.population)],
		['Approval', `${Math.round(game.start.approval)}%`, `${Math.round(game.approval)}%`],
		['Trips by car', pct(game.start.carShare), pct(m.modalSplit.car)],
		['CO₂ a day', `${int(game.start.co2)} t`, `${int(m.co2TonnesDay)} t`],
		['Wind and solar share', pct(game.start.renewables), pct(m.renewableShare)],
	];
	return (
		<div className={g.scrim}>
			<div className={g.modal} role="dialog" aria-label="End of term">
				<h1>{game.result === 'won' ? 'Re-elected' : 'Out of office'}</h1>
				<p className={g.lead}>{game.resultReason} You reached {game.goalsDone.length} of {GOAL_COUNT} goals and leave {money(tel.economy.cash)} in the fund.</p>
				<table className={g.compare}>
					<thead><tr><th scope="col" /><th scope="col">Start</th><th scope="col">Now</th></tr></thead>
					<tbody>{rows.map(([k, a, b]) => <tr key={k}><th scope="row">{k}</th><td>{a}</td><td>{b}</td></tr>)}</tbody>
				</table>
				<div className={g.btnRow}>
					<button type="button" className={g.goBtn} onClick={() => { void view.send({ type: 'keepPlaying' }).then(() => client.setSpeed('normal')); }}>Keep playing without elections</button>
					<button type="button" className={s.btn} onClick={restart}>Run for office again</button>
				</div>
			</div>
		</div>
	);
}

/** Starting over replaces the only saved city, so ask first. */
export function ConfirmNew() {
	const { client, restart } = useCity();
	const show = useCityUi(x => x.confirmNew);
	if (!show) return null;
	return (
		<div className={g.scrim}>
			<div className={g.modal} role="alertdialog" aria-label="Start a new city">
				<h1>Start a new city?</h1>
				<p className={g.lead}>This replaces your {client.name} of {monthLabel(Math.floor(client.simTime() / 1440))}. You can't get it back.</p>
				<div className={g.btnRow}>
					<button type="button" className={g.goBtn} autoFocus onClick={() => cityUi.set({ confirmNew: false })}>Keep playing</button>
					<button type="button" className={`${s.btn} ${s.btnDanger}`} onClick={restart}>Start a new city</button>
				</div>
			</div>
		</div>
	);
}
