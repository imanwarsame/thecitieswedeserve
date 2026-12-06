import { useCityUi } from '../../city/store';
import { money } from './format';
import s from './hud.module.css';

const GRADE_WORD: Record<string, string> = { ground: 'at grade', bridge: 'bridge', elevated: 'viaduct', tunnel: 'tunnel' };

/** Live readout of the planner while drawing a road or track. */
export function PlanChip() {
	const plan = useCityUi(x => x.plan);
	const tool = useCityUi(x => x.tool);
	const line = useCityUi(x => x.line);
	if (tool === 'line' && line) {
		return (
			<div className={s.planChip} role="status">
				<span className={s.label}>Line {line.name}</span>
				<span className={s.figure}>{line.stops.length} stops</span>
				<span className={s.muted}>click stops in order</span>
			</div>
		);
	}
	if (!plan || (tool !== 'road' && tool !== 'rail')) return null;
	return (
		<div className={s.planChip} role="status">
			<span className={s.label}>{tool === 'rail' ? 'Track' : 'Road'}</span>
			<span className={s.figure}>{plan.length.toFixed(0)} m</span>
			<span className={s.figure}>{money(plan.cost)}</span>
			<span className={s.muted}>{plan.grades.map(g => GRADE_WORD[g] ?? g).join(' + ')}</span>
			{plan.errors.length > 0 && <span className={s.warn}>{plan.errors[0]}</span>}
			{plan.errors.length === 0 && plan.warnings.length > 0 && <span className={s.caution}>{plan.warnings[0]}</span>}
		</div>
	);
}
