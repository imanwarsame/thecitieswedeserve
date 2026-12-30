import { useCityUi } from '../../city/store';
import { HOUSING, KIND_SPECS, RAIL } from '../../sim/config';
import { monthLabel } from '../../sim/calendar';
import { BUILDING_NAME, effectText } from '../../sim/land/openings';
import { firmSupply, tightest } from '../../sim/utilities/utilities';
import { powerFactor, waterFactor } from '../../sim/utilities/demand';
import { appraise, cutsAvoided, housingLines, rideBreakEven, roadBreakEven, serviceBreakEven, supplyLines } from '../../sim/game/costBenefit';
import { cityRates, fundText, perEuro } from './appraisal';
import { useSim } from './CityContext';
import { fig, int, money, pct } from './format';
import s from './hud.module.css';
import g from './game.module.css';

const GRADE_WORD: Record<string, string> = { ground: 'at street level', bridge: 'bridge', elevated: 'viaduct', tunnel: 'tunnel' };

/** What the thing in hand would do here: cost, opening date and effect, before a click commits to it. */
export function PlanChip() {
	const ui = useCityUi(x => x);
	const client = useSim('telemetry');
	const tel = client.telemetry;

	if (ui.tool === 'road' || ui.tool === 'rail') {
		if (!ui.plan) return null;
		const p = ui.plan;
		return (
			<div className={g.planChip} data-bad={p.errors.length > 0} role="status">
				<strong>{ui.tool === 'rail' ? 'Metro track' : 'Road'}</strong>
				<span className={s.figure}>{p.length.toFixed(0)} m, {p.grades.map(x => GRADE_WORD[x] ?? x).join(' + ')}</span>
				<span className={s.figure}>{money(p.cost)}</span>
				{!p.errors.length && p.cost > 0 && <span>{ui.tool === 'rail'
					? <>Worth it from about <b>{int(rideBreakEven('metro', p.cost, tel?.economy.policy.fareFactor ?? 1, p.length * RAIL.upkeepPerMetreMonth))}</b> riders a day, before trains and stations</>
					: <>Worth it if it cuts the average commute by <b>{Math.max(1, Math.round(roadBreakEven(p.cost, tel?.summary?.employed ?? 0)))} seconds</b></>}</span>}
				{p.errors.length > 0 ? <span className={s.warn}>{p.errors[0]}</span> : p.warnings.length > 0 && <span className={s.caution}>{p.warnings[0]}</span>}
			</div>
		);
	}
	if (ui.tool !== 'service' && ui.tool !== 'housing') return null;
	if (!tel || !ui.site) return null;

	const housing = ui.tool === 'housing' ? HOUSING[ui.project] : null;
	const kind = housing ? 'residential' : ui.service;
	const spec = KIND_SPECS[kind];
	const scale = kind === 'solar' ? ui.site.roofM2 / 1000 : 1;
	const rating = spec.rating * scale;
	const cost = housing ? housing.cost : spec.cost * scale;
	const buildMonths = housing ? housing.buildMonths : spec.buildMonths;
	const day = Math.floor(client.tick / 1440) + buildMonths;
	const tooDear = cost > tel.economy.cash;

	// Before → after on the figure this building is for, from the same year-ahead outlook the panels use.
	const effects: React.ReactNode[] = [];
	const utility = kind === 'solar' || kind === 'wind' || kind === 'gas' || kind === 'battery' ? 'power' : kind === 'waterworks' || kind === 'desalination' ? 'water' : null;
	if (housing) {
		const now = tel.summary?.population ?? 0;
		effects.push(<span key="p">Room for <b>+{housing.people.toLocaleString('en-GB')}</b> people ({pct(housing.people / Math.max(1, now), 1)})</span>);
		effects.push(<span key="u">Needs about {fig((housing.people * spec.kWhPerCapDay * 1.7 * powerFactor(9)) / 24_000)} MW and {fig((housing.people * spec.litresPerCapDay * waterFactor(3)) / 1e6)} ML a day at the peak</span>);
	} else if (utility) {
		const before = tel.outlook[utility];
		const after = before.map(m => (m.day >= day ? { ...m, have: m.have + firmSupply(kind, rating) } : m));
		const a = tightest(before.filter(m => m.day >= day)), b = tightest(after.filter(m => m.day >= day));
		effects.push(<span key="e">Adds {effectText({ kind, rating, capacity: 0, homes: 0 })}</span>);
		if (firmSupply(kind, rating) > 0 && isFinite(a.margin)) {
			effects.push(<span key="m">Spare {utility === 'power' ? 'power' : 'water'} at the tightest: {pct(a.margin)} → <b className={b.margin < 0 ? s.warn : s.ok}>{pct(b.margin)}</b></span>);
		} else if (kind === 'solar') effects.push(<span key="m">Cuts bills and emissions, but does nothing after dark</span>);
	} else effects.push(<span key="e">{kind === 'school' ? 'Adds ' : ''}{effectText({ kind, rating, capacity: kind === 'school' ? 600 : 0, homes: 0 })}</span>);

	// What it is worth over 30 years against its price, on the same terms as Results.
	const need = serviceBreakEven(kind);
	if (need !== null) effects.push(<span key="cba">Worth its price from about <b>{int(need)}</b> visits a day</span>);
	else if (cost > 0 && (housing || kind !== 'serviceDepot')) {
		const firm = firmSupply(kind, rating);
		const a = appraise(cost, housing ? housingLines(housing.homes, housing.people, housing.people, cityRates(client))
			: supplyLines(kind, rating, firm, utility ? cutsAvoided(utility, tel.outlook[utility], firm) : 0));
		effects.push(<span key="cba">{a.ratio < 0 ? <b className={s.warn}>Costs more to run than it gives back</b> : <><b className={a.ratio >= 1 ? s.ok : s.warn}>{perEuro(a.ratio)}</b> of value per €1 over 30 years</>}</span>, <span key="fund">{fundText(a)}</span>);
	}

	const bad = !ui.site.ok ? ui.site.why : tooDear ? `Costs ${money(cost - tel.economy.cash)} more than the fund holds` : '';
	return (
		<div className={g.planChip} data-bad={!!bad} role="status">
			<strong>{housing?.name ?? BUILDING_NAME[kind] ?? kind}</strong>
			{bad ? <span className={s.warn}>{bad}</span> : (
				<>
					<span className={s.figure}>{money(cost)}</span>
					<span>Opens {monthLabel(day)}</span>
					{effects}
				</>
			)}
		</div>
	);
}
