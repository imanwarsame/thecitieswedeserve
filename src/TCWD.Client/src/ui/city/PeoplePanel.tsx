import type { ApprovalFactor } from '../../sim/state';
import { TERM } from '../../sim/config';
import { monthLabel } from '../../sim/calendar';
import { useSim } from './CityContext';
import { Meter, Trend } from './charts';
import { int, pct } from './format';
import { Section, Sheet } from './Sheet';
import s from './hud.module.css';
import g from './game.module.css';

const FACTOR: Record<ApprovalFactor, string> = {
	taxes: 'Taxes', jobs: 'Jobs', homes: 'Finding a home', travel: 'Getting around',
	power: 'Electricity', water: 'Water', services: 'Schools and services', environment: 'Air and climate',
};

export function PeoplePanel() {
	const client = useSim('telemetry');
	const tel = client.telemetry;
	const sum = tel?.summary;
	if (!tel || !sum) return <Sheet title="People"><p className={g.quiet}>Counting heads…</p></Sheet>;
	const a = tel.game;
	const factors = (Object.entries(a.factors) as [ApprovalFactor, number][]).sort((x, y) => x[1] - y[1]);
	const span = Math.max(10, ...factors.map(f => Math.abs(f[1])));
	const drift = a.target - a.approval;
	const workforce = sum.employed + sum.unemployed;
	const homes = sum.population + sum.housingFree;
	return (
		<Sheet title="People">
			<div>
				<div className={g.hero}>{Math.round(a.approval)}% <small>approve</small></div>
				<p className={g.lead}>
					{Math.abs(drift) < 1.5 ? 'Holding steady.' : drift > 0 ? <>Heading up towards <b className={s.ok}>{Math.round(a.target)}%</b>.</> : <>Sliding towards <b className={s.warn}>{Math.round(a.target)}%</b>.</>}
					{a.mode === 'term' && ` You need ${TERM.winApproval}% in ${monthLabel(TERM.months)}.`}
				</p>
			</div>
			<Section title="What moves opinion" aside="points">
				<div className={g.factors}>
					{factors.map(([k, v]) => (
						<div key={k} className={g.factor}>
							<span>{FACTOR[k]}</span>
							<span className={g.diverge} data-neg={v < 0}><span style={{ width: `${(Math.abs(v) / span) * 50}%` }} /></span>
							<span className={s.figure}>{Math.abs(v) < 0.05 ? '0' : `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}`}</span>
						</div>
					))}
				</div>
			</Section>
			<Section title="Population" aside="month by month">
				<Trend title="Population by month" format={v => `${int(v)} people`} points={[...tel.daily.map(d => ({ label: monthLabel(d.day), v: d.summary.population })), { label: 'Now', v: sum.population }]} />
			</Section>
			<Section title="Homes and jobs">
				<div className={g.measure}><span>Homes filled</span><b>{pct(sum.population / Math.max(1, homes), 1)}</b><Meter value={sum.population} max={homes} /></div>
				<p className={g.quiet}>{sum.housingFree < homes * 0.02 ? 'Nobody new can move in until more homes open.' : `Room for ${int(sum.housingFree)} more people.`}</p>
				<div className={g.measure}><span>Out of work</span><b className={sum.unemployed / workforce > 0.08 ? s.warn : ''}>{pct(sum.unemployed / Math.max(1, workforce), 1)}</b></div>
				<div className={g.measure}><span>Jobs unfilled</span><b>{int(sum.jobs - sum.employed)}</b></div>
				<div className={g.measure}><span>Jobs within 30 minutes without a car</span><b>{int(sum.catchment.jobs30)}</b></div>
			</Section>
			<Section title="Who wants to build here" aside="private demand">
				<div className={g.factors}>
					{([['residential', 'Homes'], ['commercial', 'Shops'], ['office', 'Offices'], ['industrial', 'Industry']] as const).map(([k, label]) => {
						const v = tel.economy.demand[k];
						return (
							<div key={k} className={g.factor}>
								<span>{label}</span>
								<span className={g.diverge} data-neg={v < 0}><span style={{ width: `${Math.min(1, Math.abs(v)) * 50}%` }} /></span>
								<span>{v > 0.4 ? 'High' : v > 0.1 ? 'Some' : v > -0.1 ? 'Little' : 'None'}</span>
							</div>
						);
					})}
				</div>
			</Section>
		</Sheet>
	);
}
