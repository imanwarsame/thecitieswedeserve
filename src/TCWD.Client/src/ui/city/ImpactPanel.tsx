import { TRANSIT_SPECS } from '../../sim/config';
import { monthLabel } from '../../sim/calendar';
import type { ImpactMetrics, ImpactReport, ImpactTargetKind } from '../../sim/state';
import { useCity, useSim } from './CityContext';
import { CostBenefit } from './CostBenefit';
import { clock, fig, int, last24, mins, money, pct } from './format';
import { LineDiagnosis } from './LineDiagnosis';
import { Sheet } from './Sheet';
import s from './hud.module.css';
import g from './game.module.css';

/**
 * What each decision did. Every build and rate change is measured on the day
 * it was made and again one month after it opens, and the figures it was
 * meant to move are shown side by side.
 */
const USE: Partial<Record<ImpactTargetKind, string>> = {
	road: 'vehicles used it', track: 'riders passed through', stop: 'passengers', line: 'people boarded', service: 'visits', housing: 'people live here',
};

interface Row {
	label: string;
	get: (m: ImpactMetrics) => number;
	show: (v: number) => string;
	/** True if more is better, false if less is, null if neither. */
	up: boolean | null;
	/** Changes smaller than this are noise. */
	noise: number;
}
const transit = (m: ImpactMetrics) => m.modalSplit.bus + m.modalSplit.metro;
const minute = (v: number) => mins(v);
const R = {
	people: { label: 'Population', get: m => m.population, show: int, up: null, noise: 50 },
	local: { label: 'People within 400 m', get: m => m.localPeople, show: int, up: null, noise: 40 },
	jobs: { label: 'People in work', get: m => m.employed, show: int, up: true, noise: 100 },
	approval: { label: 'Approval', get: m => m.approval, show: v => `${v.toFixed(1)}%`, up: true, noise: 0.2 },
	net: { label: 'City budget a month', get: m => m.netPerMonth, show: money, up: true, noise: 50_000 },
	co2: { label: 'CO₂ a day', get: m => m.co2TonnesDay, show: v => `${int(v)} t`, up: false, noise: 2 },
	power: { label: 'Spare power, tightest month', get: m => m.powerMargin, show: v => pct(v, 1), up: true, noise: 0.002 },
	water: { label: 'Spare water, tightest month', get: m => m.waterMargin, show: v => pct(v, 1), up: true, noise: 0.002 },
	sub: { label: 'Load on local substation', get: m => m.localPower, show: v => pct(v), up: false, noise: 0.01 },
	pump: { label: 'Load on local pumping station', get: m => m.localWater, show: v => pct(v), up: false, noise: 0.01 },
	green: { label: 'Wind and solar share', get: m => m.renewableShare, show: v => pct(v, 1), up: true, noise: 0.002 },
	value: { label: 'Land value nearby', get: m => m.localLandValue, show: v => fig(v), up: true, noise: 0.5 },
	commute: { label: 'Average commute', get: m => m.avgCommuteMin, show: minute, up: false, noise: 0.1 },
	transit: { label: 'Trips by bus and metro', get: transit, show: v => pct(v, 1), up: true, noise: 0.002 },
	car: { label: 'Trips by car', get: m => m.modalSplit.car, show: v => pct(v, 1), up: false, noise: 0.002 },
	jam: { label: 'Traffic on streets nearby', get: m => m.corridorVC, show: v => pct(v), up: false, noise: 0.01 },
	reach: { label: 'Jobs within 30 min, no car', get: m => m.catchment.jobs30, show: int, up: true, noise: 50 },
} satisfies Record<string, Row>;

const ROWS: Record<ImpactTargetKind, Row[]> = {
	housing: [R.local, R.people, R.jobs, R.net, R.sub, R.pump, R.approval],
	power: [R.power, R.sub, R.green, R.co2, R.net, R.approval],
	water: [R.water, R.pump, R.net, R.approval],
	policy: [R.net, R.approval, R.car, R.transit, R.commute, R.people],
	service: [R.value, R.approval, R.net],
	road: [R.commute, R.jam, R.car, R.reach, R.net],
	track: [R.commute, R.transit, R.car, R.reach, R.co2],
	stop: [R.reach, R.transit, R.car, R.commute],
	line: [R.transit, R.car, R.commute, R.jam, R.reach, R.co2, R.net],
};

export function ImpactPanel() {
	const client = useSim('telemetry', 'lines');
	const impacts = [...(client.telemetry?.impacts ?? [])].reverse();
	return (
		<Sheet title="Results">
			<p className={g.quiet}>Was it worth it? Each project gets a cost-benefit analysis, then the city measured before and a month after it opens. City-wide figures also move with whatever else is going on.</p>
			{impacts.length === 0 && <p className={g.lead}>Nothing yet. Build something or change a tax, and what it did shows up here.</p>}
			{impacts.map(r => <ImpactCard key={r.id} r={r} />)}
		</Sheet>
	);
}

function ImpactCard({ r }: { r: ImpactReport }) {
	const client = useSim('telemetry', 'lines');
	const { view } = useCity();
	const tel = client.telemetry;
	const now = tel?.tick ?? client.tick;
	const kind = r.target?.kind;
	const building = r.target?.building !== undefined ? client.buildings.buildings[r.target.building] : undefined;
	const waiting = now < r.opensAt;
	const progress = waiting ? (now - r.createdAt) / Math.max(1, r.opensAt - r.createdAt) : 1;
	const use = kind ? USE[kind] : undefined;
	const hours = r.usage ?? [];
	const live = r.usageNow ?? 0;
	const total = kind === 'housing' ? live : last24(hours, live);

	let problem = '';
	if (kind === 'line') {
		const line = client.lines.lines[r.lines[0]];
		const p = client.patterns.get(r.lines[0]);
		if (!line) problem = 'This line has been closed.';
		else if (p && !p.valid) problem = p.errors[0] ?? 'This line is not running.';
	} else if (kind === 'stop' && r.target?.node !== undefined && !client.lines.lines.some(l => l?.stops.includes(r.target!.node!))) problem = 'No line stops here yet. Join it to others with “Bus or metro line”.';
	else if (kind === 'track') {
		const segs = new Set(r.target?.segs ?? []);
		if (![...client.patterns.values()].some(p => p.valid && p.legs.some(l => l.segs.some(id => segs.has(id))))) problem = 'No line runs here yet. Add stations, a depot and a line.';
	} else if (r.target?.building !== undefined && !building) problem = 'Demolished.';

	return (
		<article className={g.result}>
			<header className={g.resultHead}>
				<strong>{r.label}</strong>
				<span className={s.muted}>{r.cost > 0 ? `${money(r.cost)}, ` : ''}{monthLabel(Math.floor(r.createdAt / 1440), true)}</span>
				{kind !== 'policy' && <button type="button" className={g.linkBtn} onClick={() => view.focus(r.at)}>Show</button>}
			</header>
			{problem && <p className={s.problem}>{problem}</p>}
			{!problem && waiting && (
				<>
					<span className={g.progress}><span style={{ width: `${Math.round(progress * 100)}%` }} /></span>
					<p className={g.quiet}>Being built. Opens {monthLabel(Math.round(r.opensAt / 1440))}.</p>
				</>
			)}
			{!problem && !waiting && use && (
				<p className={g.use}><b>{int(total)}</b> {use}{kind !== 'housing' && (now - r.opensAt < 1440 ? ' so far' : ' in the last 24 hours')}{kind === 'line' && client.lines.lines[r.lines[0]] ? `, paying ${money(total * TRANSIT_SPECS[client.lines.lines[r.lines[0]]!.mode].fare * (tel?.economy.policy.fareFactor ?? 1))}` : ''}</p>
			)}
			{!problem && !waiting && kind && kind !== 'housing' && use && hours.length > 1 && <UsageBars values={[...hours.slice(-23), live]} now={now} />}
			{!problem && <CostBenefit r={r} now={now} />}
			{!problem && !waiting && <BeforeAfter r={r} now={now} />}
			{kind === 'line' && !problem && !waiting && <LineDiagnosis line={r.lines[0]} riders={total} />}
		</article>
	);
}

/** Hourly use over the last day; the last bar is the hour in progress. */
function UsageBars({ values, now }: { values: number[]; now: number }) {
	const max = Math.max(1, ...values);
	const W = 300, H = 36, n = 24, gap = 2;
	const bw = (W - gap * (n - 1)) / n;
	const pad = n - values.length;
	const hour = Math.floor(now / 60);
	return (
		<svg className={s.usageBars} viewBox={`0 0 ${W} ${H + 1}`} role="img" aria-label="Use by hour, last 24 hours">
			<line x1={0} x2={W} y1={H + 0.5} y2={H + 0.5} className={s.usageAxis} />
			{values.map((v, i) => {
				const h = v > 0 ? Math.max(1.5, (v / max) * H) : 0;
				const current = i === values.length - 1;
				return (
					<g key={i}>
						<title>{`${clock((hour - (values.length - 1 - i)) * 60).hhmm}: ${int(v)}${current ? ' so far' : ''}`}</title>
						<rect x={(pad + i) * (bw + gap)} y={0} width={bw + gap} height={H} fill="transparent" />
						<rect x={(pad + i) * (bw + gap)} y={H - h} width={bw} height={h} className={current ? s.usageNow : s.usageBar} />
					</g>
				);
			})}
		</svg>
	);
}

function BeforeAfter({ r, now }: { r: ImpactReport; now: number }) {
	const rows = ROWS[r.target?.kind ?? 'service'];
	const hoursLeft = Math.max(0, Math.ceil((r.readyAt - now) / 60));
	return (
		<table className={g.compare}>
			<thead><tr><th scope="col">{r.after ? '' : `Result in ${hoursLeft} h`}</th><th scope="col">Before</th><th scope="col">After</th><th scope="col">Change</th></tr></thead>
			<tbody>
				{rows.map(row => {
					const b = row.get(r.before);
					const a = r.after ? row.get(r.after) : null;
					const d = a === null ? 0 : a - b;
					const flat = Math.abs(d) < row.noise;
					const tone = a === null || flat || row.up === null ? '' : (d > 0) === row.up ? s.ok : s.warn;
					return (
						<tr key={row.label}>
							<th scope="row">{row.label}</th>
							<td>{row.show(b)}</td>
							<td>{a === null ? '…' : row.show(a)}</td>
							<td className={tone}>{a === null ? '' : flat ? 'Same' : `${d > 0 ? '▲' : '▼'} ${row.show(Math.abs(d))}`}</td>
						</tr>
					);
				})}
			</tbody>
		</table>
	);
}
