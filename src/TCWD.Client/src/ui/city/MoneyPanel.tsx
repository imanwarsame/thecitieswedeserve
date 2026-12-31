import { useEffect, useRef, useState } from 'react';
import { ECONOMY, POLICY, TAXES } from '../../sim/config';
import type { BudgetCategory, TaxKind } from '../../sim/core/types';
import type { LedgerLine } from '../../sim/state';
import { useCity, useSim } from './CityContext';
import { money, pct, signed } from './format';
import { Section, Sheet } from './Sheet';
import s from './hud.module.css';
import g from './game.module.css';

/** The ledger in the words a resident would use. */
const GROUPS: { label: string; lines: LedgerLine[] }[] = [
	{ label: 'Income tax', lines: ['tax:income'] },
	{ label: 'Property tax', lines: ['tax:property'] },
	{ label: 'Business tax', lines: ['tax:business'] },
	{ label: 'Electricity sales less costs', lines: ['sales:power', 'energy:imports', 'energy:fuel', 'upkeep:power'] },
	{ label: 'Water sales less costs', lines: ['sales:water', 'water:supply', 'upkeep:water'] },
	{ label: 'Fares less running buses and metro', lines: ['fares:bus', 'fares:metro', 'upkeep:busFleet', 'upkeep:metroFleet', 'upkeep:stations', 'upkeep:rail'] },
	{ label: 'Congestion charge', lines: ['charge:congestion'] },
	{ label: 'Schools, care and administration', lines: ['core:services'] },
	{ label: 'City buildings and parks', lines: ['upkeep:services'] },
	{ label: 'Streets, bridges and tunnels', lines: ['upkeep:roads', 'upkeep:bridges', 'upkeep:tunnels'] },
	{ label: 'Payment to the state', lines: ['state:equalisation'] },
	{ label: 'Loan payments', lines: ['loan:interest', 'loan:principal'] },
];

/** A slider that follows the hand at once and tells the simulation when it settles. */
function Rate({ label, value, min, max, step, show, note, onSet }: {
	label: string; value: number; min: number; max: number; step: number; show: (v: number) => string; note: (v: number) => React.ReactNode; onSet: (v: number) => void;
}) {
	// While dragging, and until the simulation answers with a new value, show what the hand set.
	const [held, setHeld] = useState<{ v: number; over: number } | null>(null);
	const v = held && held.over === value ? held.v : value;
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
	return (
		<label className={g.rate}>
			<span className={g.rateHead}>{label}<b>{show(v)}</b></span>
			<input className={s.range} type="range" min={min} max={max} step={step} value={v} aria-label={label}
				onChange={e => {
					const n = Number(e.target.value);
					setHeld({ v: n, over: value });
					if (timer.current) clearTimeout(timer.current);
					timer.current = setTimeout(() => { timer.current = null; onSet(n); }, 250);
				}} />
			<span className={g.rateNote}>{note(v)}</span>
		</label>
	);
}

const TAX_ABOUT: Record<TaxKind, string> = {
	income: 'Everyone notices this one most',
	property: 'Falls on home owners',
	business: 'High rates put firms off opening here',
};
const FUNDING: { v: BudgetCategory; label: string; note: string }[] = [
	{ v: 'services', label: 'Schools, care and services', note: 'Cuts are felt by everyone' },
	{ v: 'roads', label: 'Street maintenance', note: 'Below 100 % streets wear out and slow down' },
	{ v: 'transit', label: 'Buses and metro', note: 'Sets how many vehicles run' },
];

export function MoneyPanel() {
	const client = useSim('telemetry');
	const { view } = useCity();
	const tel = client.telemetry;
	if (!tel) return <Sheet title="City fund"><p className={g.quiet}>Opening the books…</p></Sheet>;
	const e = tel.economy;
	const rows = GROUPS.map(x => ({ label: x.label, v: x.lines.reduce((a, l) => a + (tel.projected[l] ?? 0), 0) })).filter(r => Math.abs(r.v) >= 1000).sort((a, b) => b.v - a.v);
	const net = tel.summary?.netPerMonth ?? 0;
	const max = Math.max(1, ...rows.map(r => Math.abs(r.v)));
	return (
		<Sheet title="City fund">
			<div>
				<div className={g.hero}>{money(e.cash)}</div>
				<p className={g.lead}><span className={net < 0 ? s.warn : s.ok}>{signed(net)}</span> a month at today's rates{net < 0 ? `, enough for ${Math.max(0, Math.floor(e.cash / -net))} months` : ''}. Spend it on anything in the build menu.</p>
			</div>
			{e.monthsNegative > 0 && <p className={s.problem}>Overdrawn for {e.monthsNegative} {e.monthsNegative === 1 ? 'month' : 'months'}. After {ECONOMY.bankruptcyMonths} the state takes over.</p>}

			<Section title="Taxes">
				{(Object.keys(TAXES) as TaxKind[]).map(k => {
					const t = TAXES[k];
					const from = e.taxRates[k];
					return (
						<Rate key={k} label={t.name} value={from} min={t.min} max={t.max} step={t.step} show={v => `${(v * 100).toFixed(k === 'income' ? 1 : 2)}%`}
							note={v => {
								const change = e.taxBase[k] * (v - from);
								return <>{Math.abs(change) > 1000 ? <b className={change < 0 ? s.warn : s.ok}>{signed(change)} a month</b> : `Brings in ${money(e.taxBase[k] * v)} a month`} · {TAX_ABOUT[k]}</>;
							}}
							onSet={v => void view.send({ type: 'setTax', tax: k, rate: v })} />
					);
				})}
			</Section>

			<Section title="Getting around">
				<Rate label="Congestion charge" value={e.policy.congestionCharge} min={0} max={POLICY.maxCongestionCharge} step={0.5} show={v => (v ? `€${v.toFixed(2)} a car trip` : 'Off')}
					note={() => 'Fewer cars and cleaner air, but drivers grumble'} onSet={v => void view.send({ type: 'setPolicy', policy: { congestionCharge: v } })} />
				<Rate label="Bus and metro fares" value={e.policy.fareFactor} min={0} max={POLICY.maxFareFactor} step={0.1} show={v => (v === 0 ? 'Free' : v === 1 ? 'Normal' : `${Math.round(v * 100)}%`)}
					note={() => 'Cheaper fares fill trains and empty the fund'} onSet={v => void view.send({ type: 'setPolicy', policy: { fareFactor: v } })} />
			</Section>

			<Section title="Service budgets">
				{FUNDING.map(f => (
					<Rate key={f.v} label={f.label} value={e.funding[f.v]} min={0.5} max={1.5} step={0.05} show={v => pct(v)} note={() => f.note}
						onSet={v => void view.send({ type: 'setFunding', category: f.v, level: v })} />
				))}
			</Section>

			<Section title="Where the money goes" aside="expected each month">
				<div className={g.flows}>
					{rows.map(r => (
						<div key={r.label} className={g.flow}>
							<span>{r.label}</span>
							<span className={s.figure}>{signed(r.v)}</span>
							<span className={g.flowBar} data-out={r.v < 0}><span style={{ width: `${(Math.abs(r.v) / max) * 100}%` }} /></span>
						</div>
					))}
				</div>
			</Section>

			<Section title="Borrow" aside={`${pct(ECONOMY.loanRateAnnual)} a year over ${ECONOMY.loanTermMonths / 12} years`}>
				{e.loans.map(l => (
					<div key={l.id} className={g.row}>
						<span>{money(l.remaining)} left<small>{money(l.monthlyPayment)} a month, {l.monthsLeft} to go</small></span>
						<button type="button" className={g.linkBtn} disabled={e.cash < l.remaining} onClick={() => void view.send({ type: 'repayLoan', loan: l.id })}>Pay off</button>
					</div>
				))}
				<div className={g.btnRow}>
					{ECONOMY.loanSizes.map(a => (
						<button key={a} type="button" className={g.plainBtn} disabled={e.loans.length >= ECONOMY.maxLoans} onClick={() => void view.send({ type: 'takeLoan', amount: a })}>{money(a).replace('.0M', 'M')}</button>
					))}
				</div>
			</Section>
		</Sheet>
	);
}
