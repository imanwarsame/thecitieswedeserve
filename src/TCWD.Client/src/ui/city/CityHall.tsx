import { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, CircleAlert, Lightbulb, MapPin, Target } from 'lucide-react';
import type { Issue } from '../../sim/game/advisor';
import { cityUi, type PanelId } from '../../city/store';
import { useCity, useSim } from './CityContext';
import { money } from './format';
import s from './hud.module.css';
import g from './game.module.css';

const LEVEL = {
	urgent: { icon: CircleAlert, word: 'Urgent' },
	warning: { icon: AlertTriangle, word: 'Soon' },
	hint: { icon: Lightbulb, word: 'Tip' },
} as const;

/** Take the player straight to what fixes a problem. */
function useFix() {
	const { view } = useCity();
	return (i: Issue) => {
		if (i.at) view.focus(i.at);
		if (i.fix.open === 'panel') {
			cityUi.set({ panel: (i.fix.panel === 'money' ? 'budget' : i.fix.panel) as PanelId, inspection: null });
			return;
		}
		cityUi.set({ build: i.fix.category });
		if (i.fix.item) {
			cityUi.set({ service: i.fix.item });
			cityUi.setTool('service');
		}
	};
}

/** Left column: what needs attention now, and what to aim for. */
export function CityHall() {
	const client = useSim('telemetry');
	const { view } = useCity();
	const fix = useFix();
	const [open, setOpen] = useState(() => window.innerWidth > 700);
	const [seen, setSeen] = useState<string | null>(null);
	const tel = client.telemetry;
	if (!tel) return null;
	return (
		<section className={`${s.sheet} ${g.cityHall}`} aria-label="City hall">
			<button type="button" className={g.hallHead} aria-expanded={open} onClick={() => setOpen(!open)}>
				<strong>City hall</strong>
				<span className={s.muted}>{tel.issues.length ? `${tel.issues.length} to look at` : 'All quiet'}</span>
				{open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
			</button>
			{open && (
				<div className={g.hallBody}>
					{tel.issues.map(i => {
						const L = LEVEL[i.level];
						const wide = seen === i.id || (seen === null && i === tel.issues[0]);
						return (
							<div key={i.id} className={g.issue} data-level={i.level}>
								<button type="button" className={g.issueHead} aria-expanded={wide} onClick={() => setSeen(wide ? '' : i.id)}>
									<L.icon size={15} aria-label={L.word} />
									<span>{i.title}</span>
								</button>
								{wide && (
									<>
										<p>{i.detail}</p>
										<div className={g.issueActs}>
											<button type="button" className={g.fixBtn} onClick={() => fix(i)}>{i.fixLabel}</button>
											{i.at && <button type="button" className={g.linkBtn} onClick={() => view.focus(i.at!)}><MapPin size={13} />Show</button>}
										</div>
									</>
								)}
							</div>
						);
					})}
					{tel.goals.length > 0 && <h3 className={g.hallTitle}><Target size={14} />Goals</h3>}
					{tel.goals.map(goal => (
						<div key={goal.id} className={g.goal} title={goal.why}>
							<div className={g.goalHead}><span>{goal.title}</span><span className={s.figure}>{money(goal.grant)}</span></div>
							<span className={g.progress}><span style={{ width: `${Math.round(goal.progress * 100)}%` }} /></span>
							<span className={g.goalNow}>{goal.now}</span>
						</div>
					))}
				</div>
			)}
		</section>
	);
}
