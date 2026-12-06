import { Fragment } from 'react';
import { TRANSIT_SPECS } from '../../sim/config';
import type { ImpactReport, ImpactTargetKind } from '../../sim/state';
import { useCity, useSim } from './CityContext';
import { clock, delta, int, last24, mins, money, pct } from './format';
import { LineDiagnosis } from './LineDiagnosis';
import { Sheet } from './Sheet';
import s from './hud.module.css';

/**
 * What each build is actually doing: live usage counted by the simulation
 * (vehicles on a new road, riders through new track, passengers at a station,
 * boardings on a line, visits to a service), as a 24-hour total, the hour in
 * progress and an hourly bar chart. The area before/after comparison is kept,
 * folded underneath.
 */
const UNIT: Record<ImpactTargetKind, string> = {
	road: 'vehicles',
	track: 'riders through',
	stop: 'passengers',
	line: 'boardings',
	service: 'visits',
};

const UNIT_ABOUT: Record<ImpactTargetKind, string> = {
	road: 'Vehicles that drove over the new road.',
	track: 'Passengers carried over the new track (busiest section).',
	stop: 'People boarding or leaving here.',
	line: 'People boarding this line.',
	service: 'People visiting.',
};

export function ImpactPanel() {
	const client = useSim('telemetry', 'lines');
	const impacts = [...(client.telemetry?.impacts ?? [])].reverse();
	return (
		<Sheet title="Usage & impacts">
			<p className={s.hint}>How much each thing you build is used, counted as it happens and refreshed every 10 game minutes.</p>
			{impacts.length === 0 && <p className={s.hint}>Build a road, stop, line or service to start tracking it.</p>}
			{impacts.map(r => <ImpactCard key={r.id} r={r} />)}
		</Sheet>
	);
}

function ImpactCard({ r }: { r: ImpactReport }) {
	const client = useSim('telemetry', 'lines', 'flows');
	const { view } = useCity();
	const tel = client.telemetry;
	const now = tel?.tick ?? client.tick;
	const ageH = Math.max(0, (now - r.createdAt) / 60);
	const kind = r.target?.kind;
	const hours = r.usage ?? [];
	const live = r.usageNow ?? 0;
	const total = last24(hours, live);
	const series = [...hours.slice(-23), live];
	// Completed hours end at the last full hour; find the busiest and name its start (HH:00).
	let peak = -1, peakHour = 0;
	const thisHour = Math.floor(now / 60);
	hours.slice(-24).forEach((v, i, arr) => {
		if (v > peak) { peak = v; peakHour = thisHour - (arr.length - i); }
	});

	// Context and empty-state guidance per kind.
	const extra: [string, string][] = [];
	let problem: string | null = null;
	if (kind === 'line') {
		const lid = r.lines[0];
		const p = client.patterns.get(lid);
		const line = client.lines.lines[lid];
		const lr = tel?.summary?.lineRidership[lid];
		if (!line) problem = 'This line has been deleted.';
		else if (p && !p.valid) problem = p.errors[0] ?? 'Line is not running.';
		else {
			const load = lr?.maxLoad ?? 0;
			extra.push(['Busiest section load', load > 0 && load < 0.01 ? '< 1%' : pct(load)]);
			extra.push(['Every', mins(p?.headwayMin ?? NaN)]);
			extra.push(['Fares, last 24 h', money(total * TRANSIT_SPECS[line.mode].fare)]);
		}
	} else if (kind === 'stop' && r.target?.node !== undefined) {
		const node = r.target.node;
		const serving = client.lines.lines.filter(l => l && l.stops.includes(node));
		if (!serving.length) problem = 'No line stops here yet: add it to a line with the line builder.';
		else extra.push(['Lines', serving.map(l => l!.name).join(', ')]);
	} else if (kind === 'track') {
		const segs = new Set(r.target?.segs ?? []);
		const using = [...client.patterns.values()].filter(p => p.valid && p.legs.some(l => l.segs.some(id => segs.has(id))));
		if (!using.length) problem = 'No line runs on this track yet: add stations, a depot and a line.';
		else extra.push(['Lines', using.map(p => client.lines.lines[p.lineId]?.name ?? '?').join(', ')]);
	} else if (kind === 'road') {
		const vc = client.flows?.vc;
		let worst = 0;
		if (vc) for (const id of r.target?.segs ?? []) worst = Math.max(worst, vc[id] ?? 0);
		extra.push(['Busiest section', `${pct(Math.min(worst, 9.99))} of capacity`]);
	}

	return (
		<div className={`${s.field} ${s.impactCard}`}>
			<div className={s.impactHead}>
				<strong>{r.label}</strong>
				<span className={s.muted}>{ageH < 1 ? 'just built' : `built ${ageH < 48 ? `${Math.floor(ageH)} h` : `${Math.floor(ageH / 24)} d`} ago`}</span>
				<button type="button" className={s.btn} style={{ marginLeft: 'auto' }} onClick={() => view.focus(r.at)}>Show</button>
			</div>

			{kind ? (
				<>
					<div className={s.impactBig} title={UNIT_ABOUT[kind]}>
						<span className={s.impactNum}>{int(total)}</span>
						<span className={s.muted}>{UNIT[kind]} {ageH < 24 ? `since built` : 'in the last 24 h'}</span>
					</div>
					<UsageBars values={series} />
					<div className={s.rows}>
						<span>This hour so far</span><span>{int(live)}</span>
						{peak > 0 && <><span>Busiest hour</span><span>{int(peak)} at {clock(peakHour * 60).hhmm}</span></>}
						{extra.map(([k, v]) => <Fragment key={k}><span>{k}</span><span>{v}</span></Fragment>)}
					</div>
					{problem && <div className={s.problem}>{problem}</div>}
					{kind === 'line' && !problem && client.lines.lines[r.lines[0]] && <LineDiagnosis line={r.lines[0]} riders={total} />}
				</>
			) : <p className={s.hint}>Built before usage tracking; see the area comparison below.</p>}

			<details className={s.impactDetails}>
				<summary>Area within 450 m: before vs. {r.after ? 'one day later' : `after (${Math.max(0, Math.ceil((r.readyAt - now) / 60))} h to go)`}</summary>
				<BeforeAfter r={r} />
			</details>
		</div>
	);
}

/** Hourly bars for the last 24 hours; the last bar is the hour in progress. */
function UsageBars({ values }: { values: number[] }) {
	const max = Math.max(1, ...values);
	const W = 300, H = 44, n = 24, gap = 2;
	const bw = (W - gap * (n - 1)) / n;
	const pad = n - values.length;
	return (
		<svg className={s.usageBars} viewBox={`0 0 ${W} ${H + 12}`} role="img" aria-label={`Hourly usage, last ${values.length} hours`}>
			<line x1={0} x2={W} y1={H + 0.5} y2={H + 0.5} className={s.usageAxis} />
			{values.map((v, i) => {
				const h = v > 0 ? Math.max(1.5, (v / max) * H) : 0;
				const x = (pad + i) * (bw + gap);
				const current = i === values.length - 1;
				return <rect key={i} x={x} y={H - h} width={bw} height={h} className={current ? s.usageNow : s.usageBar}><title>{int(v)}{current ? ' (this hour so far)' : ''}</title></rect>;
			})}
			<text x={0} y={H + 11} className={s.usageLabel}>−24 h</text>
			<text x={W} y={H + 11} textAnchor="end" className={s.usageLabel}>now</text>
		</svg>
	);
}

function BeforeAfter({ r }: { r: ImpactReport }) {
	const a = r.after;
	const b = r.before;
	const rows: { label: string; before: string; after: string; d: ReturnType<typeof delta> | null }[] = [
		{ label: 'Avg commute', before: mins(b.avgCommuteMin), after: a ? mins(a.avgCommuteMin) : '…', d: a ? delta(b.avgCommuteMin, a.avgCommuteMin, false, v => `${v.toFixed(1)}′`) : null },
		{ label: 'Transit share', before: pct(b.modalSplit.bus + b.modalSplit.metro), after: a ? pct(a.modalSplit.bus + a.modalSplit.metro) : '…', d: a ? delta(b.modalSplit.bus + b.modalSplit.metro, a.modalSplit.bus + a.modalSplit.metro, true, v => pct(v, 1)) : null },
		{ label: 'Car share', before: pct(b.modalSplit.car), after: a ? pct(a.modalSplit.car) : '…', d: a ? delta(b.modalSplit.car, a.modalSplit.car, false, v => pct(v, 1)) : null },
		{ label: 'Road congestion', before: pct(b.corridorVC), after: a ? pct(a.corridorVC) : '…', d: a ? delta(b.corridorVC, a.corridorVC, false, v => pct(v)) : null },
		{ label: 'Jobs in 30 min', before: int(b.catchment.jobs30), after: a ? int(a.catchment.jobs30) : '…', d: a ? delta(b.catchment.jobs30, a.catchment.jobs30, true, int) : null },
	];
	return (
		<table className={s.table}>
			<thead><tr><th /><th className={s.num}>Before</th><th className={s.num}>After</th><th className={s.num}>Δ</th></tr></thead>
			<tbody>
				{rows.map(x => (
					<tr key={x.label}>
						<td>{x.label}</td>
						<td className={s.num}>{x.before}</td>
						<td className={s.num}>{x.after}</td>
						<td className={`${s.num} ${x.d ? s[x.d.tone] : s.muted}`}>{x.d?.text ?? '…'}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}
