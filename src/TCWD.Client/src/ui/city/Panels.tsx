import { Pencil, Trash2 } from 'lucide-react';
import { cityUi, useCityUi } from '../../city/store';
import { MODES } from '../../sim/core/types';
import { useCity, useSim } from './CityContext';
import { Dim } from './Dim';
import { int, last24, mins, MODE_COLOR, MODE_LABEL, pct } from './format';
import { MoneyPanel } from './MoneyPanel';
import { PeoplePanel } from './PeoplePanel';
import { UtilityPanel } from './UtilityPanel';
import { ImpactPanel } from './ImpactPanel';
import { LineDiagnosis } from './LineDiagnosis';
import { LayersPanel } from './Overlays';
import { Sheet } from './Sheet';
import s from './hud.module.css';

export function Panels() {
	const panel = useCityUi(x => x.panel);
	if (panel === 'budget') return <MoneyPanel />;
	if (panel === 'power' || panel === 'water') return <UtilityPanel kind={panel} />;
	if (panel === 'people') return <PeoplePanel />;
	if (panel === 'transport') return <TransportPanel />;
	if (panel === 'impacts') return <ImpactPanel />;
	if (panel === 'lines') return <LinesPanel />;
	if (panel === 'layers') return <LayersPanel />;
	return null;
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
				<div className={s.label}>How people travel · last 24 h</div>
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
				<Dim label="Average road use" value={pct(sum.avgVC)} tone={sum.avgVC > 0.85 ? 'warn' : sum.avgVC > 0.6 ? 'caution' : undefined} />
				<Dim label="Jammed streets" value={`${sum.congestedKm.toFixed(1)} km`} />
				<Dim label="Trips a day" value={int(sum.tripsPerDay)} />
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
				<Dim label="CO₂ a day" value={`${sum.co2TonnesDay.toFixed(1)} t`} />
				<Dim label="Renewable share" value={pct(sum.renewableShare)} />
			</div>
			<LineTable />
			<button type="button" className={`${s.btn} ${s.btnLine}`} onClick={() => cityUi.set({ panel: 'lines' })}>Manage lines</button>
		</Sheet>
	);
}

function LineTable() {
	const client = useSim('telemetry', 'lines');
	const sum = client.telemetry?.summary;
	const lines = client.lines.lines.filter((l): l is NonNullable<typeof l> => !!l);
	if (!lines.length) return <p className={s.hint}>No lines yet. Place stops, then join them with “Bus or metro line”.</p>;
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
				<button type="button" className={`${s.btn} ${s.btnLine}`} onClick={() => { view.newLineDraft('bus'); cityUi.set({ tool: 'line', build: 'transport', panel: 'none' }); }}>New bus line</button>
				<button type="button" className={`${s.btn} ${s.btnLine}`} onClick={() => { view.newLineDraft('metro'); cityUi.set({ tool: 'line', build: 'transport', panel: 'none' }); }}>New metro line</button>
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

