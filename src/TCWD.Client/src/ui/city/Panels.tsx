import { Pencil, Trash2 } from 'lucide-react';
import { cityUi, useCityUi } from '../../city/store';
import { ECONOMY } from '../../sim/config';
import { MODES, type BudgetCategory, type TaxSector } from '../../sim/core/types';
import type { LedgerLine } from '../../sim/state';
import { useCity, useSim } from './CityContext';
import { Dim } from './Dim';
import { int, last24, mins, money, MODE_COLOR, MODE_LABEL, pct } from './format';
import { ImpactPanel } from './ImpactPanel';
import { LineDiagnosis } from './LineDiagnosis';
import { LayersPanel } from './Overlays';
import { Sheet } from './Sheet';
import s from './hud.module.css';

export function Panels() {
	const panel = useCityUi(x => x.panel);
	if (panel === 'budget') return <BudgetPanel />;
	if (panel === 'transport') return <TransportPanel />;
	if (panel === 'impacts') return <ImpactPanel />;
	if (panel === 'lines') return <LinesPanel />;
	if (panel === 'layers') return <LayersPanel />;
	return null;
}

// ── Budget ──

const LINE_LABEL: Record<LedgerLine, string> = {
	'tax:residentialLow': 'Residential tax (low)', 'tax:residentialHigh': 'Residential tax (high)', 'tax:commercial': 'Commercial tax',
	'tax:office': 'Office tax', 'tax:industrial': 'Industrial tax', 'fares:bus': 'Bus fares', 'fares:metro': 'Metro fares',
	'upkeep:roads': 'Roads', 'upkeep:bridges': 'Bridges & viaducts', 'upkeep:tunnels': 'Tunnels', 'upkeep:rail': 'Metro track',
	'upkeep:busFleet': 'Bus fleet', 'upkeep:metroFleet': 'Metro fleet', 'upkeep:stations': 'Stops & stations', 'upkeep:services': 'Services',
	'energy:imports': 'Energy imports', 'energy:fuel': 'Fuel', 'loan:interest': 'Loan interest', 'loan:principal': 'Loan repayment',
	'capital:construction': 'Construction',
};

const SECTORS: { v: TaxSector; label: string }[] = [
	{ v: 'residential', label: 'Residential' }, { v: 'commercial', label: 'Commercial' }, { v: 'office', label: 'Office' }, { v: 'industrial', label: 'Industrial' },
];
const FUNDING: { v: BudgetCategory; label: string; note: string }[] = [
	{ v: 'roads', label: 'Road maintenance', note: 'Below 100% roads decay and slow down' },
	{ v: 'transit', label: 'Transit service', note: 'Scales vehicles actually running' },
	{ v: 'services', label: 'City services', note: 'Schools, depots, parks' },
];

function BudgetPanel() {
	const client = useSim('telemetry');
	const { view } = useCity();
	const tel = client.telemetry;
	if (!tel) return <Sheet title="Budget"><p className={`${s.hint} ${s.loading}`}>Waiting for the first day to close…</p></Sheet>;
	const e = tel.economy;
	const last = tel.ledger[tel.ledger.length - 1];
	const lines = Object.entries(last?.lines ?? {}) as [LedgerLine, number][];
	lines.sort((a, b) => b[1] - a[1]);
	const loansLeft = ECONOMY.maxLoans - e.loans.length;
	return (
		<Sheet title="Budget">
			<div className={s.dimGrid}>
				<Dim label="Treasury" value={money(e.cash)} tone={e.cash < 0 ? 'warn' : undefined} />
				<Dim label={`Net · day ${last ? last.day + 1 : '—'}`} value={last ? money(last.net) : '—'} tone={last && last.net < 0 ? 'warn' : 'ok'} />
			</div>
			{e.daysNegative > 0 && <div className={s.problem}>In deficit for {e.daysNegative} day(s). At {ECONOMY.bankruptcyDays} days, austerity cuts all funding to 50%.</div>}
			<div>
				<div className={s.label}>Yesterday's ledger</div>
				{lines.length === 0 ? <p className={s.hint}>No closed day yet.</p> : (
					<table className={s.table}>
						<tbody>
							{lines.map(([k, v]) => (
								<tr key={k}><td>{LINE_LABEL[k] ?? k}</td><td className={`${s.num} ${v < 0 ? s.warn : ''}`}>{money(v)}</td></tr>
							))}
						</tbody>
					</table>
				)}
			</div>
			<hr className={s.rule} />
			<div className={s.field}>
				<div className={s.label}>Tax rates</div>
				{SECTORS.map(t => (
					<label key={t.v} className={s.field}>
						<span className={s.hint} style={{ display: 'flex' }}>{t.label}<span className={s.figure} style={{ marginLeft: 'auto' }}>{pct(e.taxRates[t.v], 1)}</span></span>
						<input className={s.range} type="range" min={ECONOMY.minTax} max={ECONOMY.maxTax} step={0.005} value={e.taxRates[t.v]}
							onChange={ev => void view.send({ type: 'setTax', sector: t.v, rate: Number(ev.target.value) })} />
					</label>
				))}
				<p className={s.hint}>Higher tax lowers demand for that sector and, above 15%, its health.</p>
			</div>
			<hr className={s.rule} />
			<div className={s.field}>
				<div className={s.label}>Funding</div>
				{FUNDING.map(f => (
					<label key={f.v} className={s.field} title={f.note}>
						<span className={s.hint} style={{ display: 'flex' }}>{f.label}<span className={s.figure} style={{ marginLeft: 'auto' }}>{pct(e.funding[f.v])}</span></span>
						<input className={s.range} type="range" min={0.5} max={1.5} step={0.05} value={e.funding[f.v]}
							onChange={ev => void view.send({ type: 'setFunding', category: f.v, level: Number(ev.target.value) })} />
					</label>
				))}
			</div>
			<hr className={s.rule} />
			<div className={s.field}>
				<div className={s.label}>Loans · {pct(ECONOMY.loanRateAnnual)} p.a. · {ECONOMY.loanTermDays} days</div>
				{e.loans.map(l => (
					<div key={l.id} className={s.cityRow}>
						<span className={s.figure}>{money(l.remaining)}</span>
						<span className={s.muted}>{money(l.dailyPayment)}/day · {l.daysLeft} d</span>
						<button type="button" className={s.btn} style={{ marginLeft: 'auto' }} disabled={e.cash < l.remaining} onClick={() => void view.send({ type: 'repayLoan', loan: l.id })}>Repay</button>
					</div>
				))}
				<div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
					{ECONOMY.loanSizes.map(a => (
						<button key={a} type="button" className={`${s.btn} ${s.btnLine}`} disabled={loansLeft <= 0} onClick={() => void view.send({ type: 'takeLoan', amount: a })}>Borrow {money(a)}</button>
					))}
				</div>
			</div>
			<div className={s.field}>
				<div className={s.label}>Demand</div>
				<div className={s.rows}>
					{(['residential', 'commercial', 'office', 'industrial'] as const).map(k => (
						<FragmentRow key={k} a={k[0].toUpperCase() + k.slice(1)} b={`${e.demand[k] >= 0 ? '+' : ''}${e.demand[k].toFixed(2)}`} tone={e.demand[k] < 0 ? s.warn : undefined} />
					))}
				</div>
			</div>
		</Sheet>
	);
}

function FragmentRow({ a, b, tone }: { a: string; b: string; tone?: string }) {
	return <><span>{a}</span><span className={tone}>{b}</span></>;
}

// ── Transport ──

function HourlyModes() {
	const client = useSim('telemetry');
	const hours = (client.telemetry?.hourly ?? []).slice(-24);
	if (hours.length < 2) return <p className={`${s.hint} ${s.loading}`}>Collecting hourly trips…</p>;
	const W = 290, H = 90, pad = 18;
	const max = Math.max(1, ...hours.map(h => MODES.reduce((a, m) => a + h.trips[m], 0)));
	const bw = (W - pad) / hours.length;
	return (
		<svg width={W} height={H + 14} role="img" aria-label="Completed trips per hour by mode, last 24 hours">
			<line x1={pad} x2={W} y1={H} y2={H} stroke="var(--rule-heavy)" />
			<text x={0} y={10} fontSize={9} fill="var(--graphite-3)" fontFamily="var(--font-figure)">{int(max)}</text>
			{hours.map((h, i) => {
				let y = H;
				return (
					<g key={h.hour}>
						{MODES.map(m => {
							const hh = (h.trips[m] / max) * (H - 8);
							y -= hh;
							return <rect key={m} x={pad + i * bw + 1} y={y} width={Math.max(1, bw - 2)} height={hh} fill={MODE_COLOR[m]} />;
						})}
						{(h.hour % 24) % 6 === 0 && <text x={pad + i * bw} y={H + 11} fontSize={9} fill="var(--graphite-3)" fontFamily="var(--font-figure)">{String(h.hour % 24).padStart(2, '0')}h</text>}
					</g>
				);
			})}
		</svg>
	);
}

function TransportPanel() {
	const client = useSim('telemetry', 'lines');
	const sum = client.telemetry?.summary;
	if (!sum) return <Sheet title="Transport"><p className={`${s.hint} ${s.loading}`}>Waiting for the first hour…</p></Sheet>;
	return (
		<Sheet title="Transport">
			<div>
				<div className={s.label}>Modal split · rolling 24 h</div>
				<div className={s.stack} style={{ height: 12, margin: '6px 0' }}>
					{MODES.map(m => <span key={m} style={{ width: pct(sum.modalSplit[m], 1), background: MODE_COLOR[m] }} />)}
				</div>
				<div className={s.legend}>
					{MODES.map(m => <span key={m}><span className={s.swatch} style={{ background: MODE_COLOR[m] }} />{MODE_LABEL[m]} <span className={s.figure}>{pct(sum.modalSplit[m])}</span></span>)}
				</div>
			</div>
			<HourlyModes />
			<div className={s.dimGrid}>
				<Dim label="Avg commute" value={mins(sum.avgCommuteMin)} tone={sum.avgCommuteMin > 45 ? 'warn' : undefined} />
				<Dim label="Avg leisure trip" value={mins(sum.avgLeisureMin)} />
				<Dim label="Network V/C" value={sum.avgVC.toFixed(2)} tone={sum.avgVC > 0.85 ? 'warn' : sum.avgVC > 0.6 ? 'caution' : undefined} />
				<Dim label="Congested road" value={`${sum.congestedKm.toFixed(1)} km`} />
				<Dim label="Trips / day" value={int(sum.tripsPerDay)} />
				<Dim label="Failed trips today" value={int(client.telemetry?.failedTripsToday ?? 0)} tone={(client.telemetry?.failedTripsToday ?? 0) > 0 ? 'caution' : undefined} />
			</div>
			<div>
				<div className={s.label}>Jobs reachable per resident · walk + transit</div>
				<div className={s.dimGrid} style={{ gridTemplateColumns: 'repeat(3, 1fr)', marginTop: 6 }}>
					<Dim label="15 min" value={int(sum.catchment.jobs15)} />
					<Dim label="30 min" value={int(sum.catchment.jobs30)} />
					<Dim label="45 min" value={int(sum.catchment.jobs45)} />
				</div>
			</div>
			<div className={s.dimGrid}>
				<Dim label="CO₂ / day" value={`${sum.co2TonnesDay.toFixed(1)} t`} />
				<Dim label="Renewable share" value={pct(sum.renewableShare)} />
			</div>
			<LineTable />
		</Sheet>
	);
}

function LineTable() {
	const client = useSim('telemetry', 'lines');
	const sum = client.telemetry?.summary;
	const lines = client.lines.lines.filter((l): l is NonNullable<typeof l> => !!l);
	if (!lines.length) return <p className={s.hint}>No transit lines yet. Place stops, then use the line builder.</p>;
	return (
		<table className={s.table}>
			<thead><tr><th>Line</th><th className={s.num} title="Boardings counted over the last 24 hours">Riders · 24 h</th><th className={s.num}>Peak load</th><th className={s.num}>Headway</th></tr></thead>
			<tbody>
				{lines.map(l => {
					const r = sum?.lineRidership[l.id];
					const riders = last24(client.telemetry?.lineBoardHours[l.id], client.telemetry?.lineBoardNow[l.id] ?? 0);
					const p = client.patterns.get(l.id);
					return (
						<tr key={l.id}>
							<td><span className={s.swatch} style={{ background: l.color }} />{l.name}{p && !p.valid && <span className={s.warn}> · invalid</span>}</td>
							<td className={s.num}>{int(riders)}</td>
							<td className={`${s.num} ${(r?.maxLoad ?? 0) > 1 ? s.warn : ''}`}>{(r?.maxLoad ?? 0) > 0 && (r?.maxLoad ?? 0) < 0.01 ? '< 1%' : pct(r?.maxLoad ?? 0)}</td>
							<td className={s.num}>{r && r.headwayMin > 0 ? `${r.headwayMin.toFixed(1)}′` : '—'}</td>
						</tr>
					);
				})}
			</tbody>
		</table>
	);
}

// ── Lines ──

function LinesPanel() {
	const client = useSim('lines', 'telemetry');
	const { view } = useCity();
	const lines = client.lines.lines.filter((l): l is NonNullable<typeof l> => !!l);
	return (
		<Sheet title="Transit lines">
			<div style={{ display: 'flex', gap: 4 }}>
				<button type="button" className={`${s.btn} ${s.btnLine}`} onClick={() => { view.newLineDraft('bus'); cityUi.set({ tool: 'line', panel: 'none' }); }}>New bus line</button>
				<button type="button" className={`${s.btn} ${s.btnLine}`} onClick={() => { view.newLineDraft('metro'); cityUi.set({ tool: 'line', panel: 'none' }); }}>New metro line</button>
			</div>
			{lines.length === 0 && <p className={s.hint}>No lines yet.</p>}
			{lines.map(l => {
				const p = client.patterns.get(l.id);
				const r = client.telemetry?.summary?.lineRidership[l.id];
				const riders = last24(client.telemetry?.lineBoardHours[l.id], client.telemetry?.lineBoardNow[l.id] ?? 0);
				return (
					<div key={l.id} className={s.field} style={{ borderLeft: `3px solid ${l.color}`, paddingLeft: 8 }}>
						<div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
							<strong>{l.mode === 'bus' ? 'Bus' : 'Metro'} {l.name}</strong>
							<span className={s.muted}>{l.stops.length} stops{l.circular ? ' · loop' : ''}</span>
							<button type="button" className={s.btn} style={{ marginLeft: 'auto' }} title="Edit" aria-label={`Edit line ${l.name}`} onClick={() => { view.editLineDraft(l.id); cityUi.set({ panel: 'none' }); }}><Pencil size={13} /></button>
							<button type="button" className={`${s.btn} ${s.btnDanger}`} title="Delete" aria-label={`Delete line ${l.name}`} onClick={() => { if (confirm(`Delete line ${l.name}? Vehicles are sold for nothing.`)) void view.send({ type: 'deleteLine', line: l.id }); }}><Trash2 size={13} /></button>
						</div>
						{p && !p.valid ? p.errors.map(e => <div key={e} className={s.problem}>{e}</div>) : p && (
							<div className={s.rows}>
								<span>Vehicles running</span><span>{p.effectiveVehicles.toFixed(1)} / {l.vehicles}</span>
								<span>Headway · cycle</span><span>{mins(p.headwayMin)} · {mins(p.cycleMin)}</span>
								<span>Capacity</span><span>{int(p.capacityPerHour)} pax/h</span>
								<span>Length</span><span>{(p.lengthM / 1000).toFixed(2)} km</span>
								<span>Riders, last 24 h · peak load</span><span>{int(riders)} · {(r?.maxLoad ?? 0) > 0 && (r?.maxLoad ?? 0) < 0.01 ? '< 1%' : pct(r?.maxLoad ?? 0)}</span>
							</div>
						)}
						<LineDiagnosis line={l.id} riders={riders} />
					</div>
				);
			})}
		</Sheet>
	);
}

