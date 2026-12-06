import { useEffect, useState } from 'react';
import { Pause, Play, FastForward, ChevronsRight, Save, LogOut, Layers } from 'lucide-react';
import type { SpeedName } from '../../sim/config';
import { MODES } from '../../sim/core/types';
import { useCity, useSim, useTicker } from './CityContext';
import { cityUi, useCityUi } from '../../city/store';
import { clock, int, money, MODE_COLOR, MODE_LABEL, pct } from './format';
import s from './hud.module.css';

const SPEEDS: { v: SpeedName; label: string; icon: typeof Play; key: string }[] = [
	{ v: 'paused', label: 'Pause', icon: Pause, key: 'Space' },
	{ v: 'normal', label: 'Normal', icon: Play, key: '1' },
	{ v: 'fast', label: 'Fast', icon: FastForward, key: '2' },
	{ v: 'ultra', label: 'Ultra', icon: ChevronsRight, key: '3' },
];

const REQUESTED: Record<SpeedName, number> = { paused: 0, normal: 6, fast: 18, ultra: 60 };

/**
 * True only after the achieved rate has stayed under 70 % of the requested
 * speed for 3 s, and stays true for at least 3 s: no flicker on brief dips.
 */
function useLagging(speed: SpeedName, rate: number): boolean {
	const [on, setOn] = useState(false);
	const slow = speed !== 'paused' && rate > 0 && rate < 0.7 * REQUESTED[speed];
	// The effect only re-runs when `slow` flips, so each state must hold for 3 s before it shows.
	useEffect(() => {
		const t = setTimeout(() => setOn(slow), 3000);
		return () => clearTimeout(t);
	}, [slow]);
	return on && speed !== 'paused';
}

/** Drawing title block: project, sheet (day), time, scale; then city figures. */
export function TitleBlock() {
	const { close } = useCity();
	const client = useSim('frame', 'telemetry');
	useTicker(250);
	const panel = useCityUi(x => x.panel);
	const t = client.simTime();
	const { day, hhmm } = clock(t);
	const sum = client.telemetry?.summary;
	const eco = client.telemetry?.economy;
	const cash = eco?.cash ?? 0;
	const net = sum?.netPerDay ?? 0;
	const lagging = useLagging(client.speed, client.rate);
	const togglePanel = (p: typeof panel) => cityUi.set({ panel: panel === p ? 'none' : p });

	return (
		<div className={`${s.sheet} ${s.ticked} ${s.titleBlock}`}>
			<div className={s.cell}>
				<span className={s.label}>Project</span>
				<span className={s.project} title={client.name}>{client.name}</span>
			</div>
			<div className={`${s.cell} ${s.wDay}`}>
				<span className={s.label}>Sheet · Day</span>
				<span className={s.figure}>{String(day).padStart(3, '0')}</span>
			</div>
			<div className={`${s.cell} ${s.wTime}`}>
				<span className={s.label}>Time</span>
				<span className={s.clock}>{hhmm}</span>
			</div>
			<div className={`${s.cell} ${s.wRate}`}>
				<span className={s.label}>
					Rate
					<span className={s.lagDot} data-on={lagging} title={lagging ? `Simulation is running slower than requested (${client.rate.toFixed(0)} of ${REQUESTED[client.speed]} min/s): this machine is CPU bound at this speed.` : undefined} />
				</span>
				<div className={s.speedRow}>
					{SPEEDS.map(sp => {
						const Icon = sp.icon;
						return (
							<button
								key={sp.v}
								type="button"
								className={`${s.btn} ${client.speed === sp.v ? s.btnActive : ''}`}
								title={`${sp.label} (${sp.key})`}
								aria-label={sp.label}
								aria-pressed={client.speed === sp.v}
								onClick={() => client.setSpeed(sp.v)}
							>
								<Icon size={14} />
							</button>
						);
					})}
				</div>
			</div>
			<div className={`${s.cell} ${s.wPop}`}>
				<span className={s.label}>Population</span>
				<span className={s.figure}>{int(sum?.population ?? 0)}</span>
			</div>
			<div className={`${s.cell} ${s.wJobs}`}>
				<span className={s.label}>Jobs filled</span>
				<span className={s.figure}>{sum ? `${int(sum.employed)} / ${int(sum.jobs)}` : '—'}</span>
			</div>
			<button type="button" className={`${s.cell} ${s.wCash} ${s.btn} ${panel === 'budget' ? s.btnActive : ''}`} style={{ alignItems: 'flex-start', borderRadius: 0 }} onClick={() => togglePanel('budget')}>
				<span className={s.label}>Treasury · net/day</span>
				<span className={s.figure}>
					<span className={cash < 0 ? s.warn : ''}>{money(cash)}</span>
					<span className={net < 0 ? s.warn : s.ok}> {net >= 0 ? '+' : ''}{money(net)}</span>
				</span>
			</button>
			<button type="button" className={`${s.cell} ${s.grow} ${s.btn} ${panel === 'transport' ? s.btnActive : ''}`} style={{ alignItems: 'stretch', borderRadius: 0, minWidth: 180 }} onClick={() => togglePanel('transport')}>
				<span className={s.label}>Modal split · 24 h · avg commute {sum ? `${sum.avgCommuteMin.toFixed(0)} min` : '—'}</span>
				<div className={s.stack} aria-label="Modal split">
					{MODES.map(m => (
						<span key={m} style={{ width: pct(sum?.modalSplit[m] ?? 0, 1), background: MODE_COLOR[m] }} title={`${MODE_LABEL[m]} ${pct(sum?.modalSplit[m] ?? 0)}`} />
					))}
				</div>
			</button>
			<div className={s.cell} style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
				<button type="button" className={`${s.btn} ${panel === 'layers' ? s.btnActive : ''}`} onClick={() => togglePanel('layers')}><Layers size={14} />Layers</button>
				<button type="button" className={`${s.btn} ${panel === 'impacts' ? s.btnActive : ''}`} onClick={() => togglePanel('impacts')}>Impacts</button>
				<button type="button" className={`${s.btn} ${panel === 'lines' ? s.btnActive : ''}`} onClick={() => togglePanel('lines')}>Lines</button>
				<button type="button" className={s.btn} title="Save now" aria-label="Save now" onClick={() => { void client.saveNow().then(() => cityUi.toast('Saved to this browser.', 'ok')); }}>
					<Save size={14} />
				</button>
				<button type="button" className={s.btn} title="Save and close" aria-label="Save and close" onClick={close}>
					<LogOut size={14} />
				</button>
			</div>
		</div>
	);
}
