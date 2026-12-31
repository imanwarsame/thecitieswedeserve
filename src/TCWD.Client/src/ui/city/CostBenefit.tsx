import { APPRAISAL } from '../../sim/config';
import type { ImpactReport } from '../../sim/state';
import { ANNUITY, type ValueLine } from '../../sim/game/costBenefit';
import { analyse, fundText, perEuro } from './appraisal';
import { useSim } from './CityContext';
import { money, signed } from './format';
import s from './hud.module.css';
import g from './game.module.css';

/** Was it worth it? What a project costs against everything it does over 30 years. */
export function CostBenefit({ r, now }: { r: ImpactReport; now: number }) {
	const client = useSim('telemetry', 'lines');
	const res = analyse(client, r, now);
	if (!res) return null;
	if (typeof res === 'string') return <p className={g.quiet}>{res}</p>;
	const { a, basis } = res;
	if (a.cost <= 0) return null;
	const max = Math.max(a.cost, a.value, 1);
	const good = a.ratio >= 1;
	const people = a.lines.filter(l => l.to === 'people'), fund = a.lines.filter(l => l.to === 'fund');
	return (
		<section className={g.cba} aria-label="Cost-benefit analysis">
			{a.ratio < 0
				? <p className={g.use}><strong className={s.warn}>Costs more to run than it gives back</strong></p>
				: <p className={g.use}><b className={good ? s.ok : s.warn}>{perEuro(a.ratio)}</b> of value for every €1 spent</p>}
			<div className={g.cbaBars}>
				<span>Cost to build</span><span className={g.cbaTrack}><i style={{ width: `${(a.cost / max) * 100}%` }} /></span><b>{money(a.cost)}</b>
				<span>Value, {APPRAISAL.years} years</span><span className={g.cbaTrack}><i data-tone={good ? 'good' : 'bad'} style={{ width: `${(Math.max(0, a.value) / max) * 100}%` }} /></span><b>{money(a.value)}</b>
			</div>
			<details className={g.cbaMore}>
				<summary>{fundText(a)}. See the sums</summary>
				<table className={g.compare}>
					<thead><tr><th scope="col">Each year</th><th scope="col">Value</th></tr></thead>
					<Group name="City fund" lines={fund} />
					<Group name="People and climate" lines={people} />
				</table>
				<p className={g.quiet}>Worked out {basis}. Later years count for less ({(APPRAISAL.discountRate * 100).toFixed(1)}% a year), so €1 a year for {APPRAISAL.years} years is worth €{ANNUITY.toFixed(1)} today.</p>
			</details>
		</section>
	);
}

function Group({ name, lines }: { name: string; lines: ValueLine[] }) {
	if (!lines.length) return null;
	return (
		<tbody>
			<tr className={g.cbaGroup}><th scope="rowgroup">{name}</th><td>{signed(lines.reduce((t, l) => t + l.perYear, 0))}</td></tr>
			{lines.map(l => <tr key={l.label}><th scope="row">{l.label}</th><td>{signed(l.perYear)}</td></tr>)}
		</tbody>
	);
}
