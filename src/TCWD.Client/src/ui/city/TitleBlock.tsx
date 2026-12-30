import { useEffect, useState } from 'react';
import { Pause, Play, FastForward, ChevronsRight, Save, LogOut, Layers, Coins, Users, ThumbsUp, Zap, Droplets, TramFront, ClipboardCheck } from 'lucide-react';
import { SPEEDS as RATES, TERM, type SpeedName } from '../../sim/config';
import { monthName } from '../../sim/calendar';
import { tightest } from '../../sim/utilities/utilities';
import { useCity, useSim, useTicker } from './CityContext';
import { cityUi, useCityUi, type PanelId } from '../../city/store';
import { clock, fig, int, money, pct, signed } from './format';
import { Meter } from './charts';
import s from './hud.module.css';
import g from './game.module.css';

const SPEEDS: { v: SpeedName; label: string; icon: typeof Play; key: string }[] = [
	{ v: 'paused', label: 'Pause', icon: Pause, key: 'Space' },
	{ v: 'normal', label: 'Normal: a month a minute', icon: Play, key: '1' },
	{ v: 'fast', label: 'Fast: a month in 20 seconds', icon: FastForward, key: '2' },
	{ v: 'ultra', label: 'Fastest: a month in 8 seconds', icon: ChevronsRight, key: '3' },
];

/**
 * True only after the achieved rate has stayed under 70 % of the requested
 * speed for 3 s, and stays true for at least 3 s: no flicker on brief dips.
 */
function useLagging(speed: SpeedName, rate: number): boolean {
	const [on, setOn] = useState(false);
	const slow = speed !== 'paused' && rate > 0 && rate < 0.7 * RATES[speed];
	// The effect only re-runs when `slow` flips, so each state must hold for 3 s before it shows.
	useEffect(() => {
		const t = setTimeout(() => setOn(slow), 3000);
		return () => clearTimeout(t);
	}, [slow]);
	return on && speed !== 'paused';
}

type Tone = 'ok' | 'warn' | 'caution' | undefined;

/** One city figure: what it is, how much, and where it is heading. Opens its panel. */
function Kpi({ id, icon: Icon, label, value, tone, sub, subTone, meter }: {
	id: PanelId; icon: typeof Play; label: string; value: string; tone?: Tone; sub: string; subTone?: Tone; meter?: { value: number; max: number };
}) {
	const open = useCityUi(x => x.panel === id);
	return (
		<button type="button" className={g.kpi} aria-pressed={open} onClick={() => cityUi.set({ panel: open ? 'none' : id, inspection: null })}>
			<Icon size={18} strokeWidth={1.7} aria-hidden />
			<span className={g.kpiText}>
				<span className={g.kpiLabel}>{label}</span>
				<span className={`${g.kpiValue} ${tone ? s[tone] : ''}`}>{value}</span>
				{meter && <Meter {...meter} />}
				<span className={`${g.kpiSub} ${subTone ? s[subTone] : ''}`}>{sub}</span>
			</span>
		</button>
	);
}

/** The bar across the top: date and speed, then the figures the game is about. */
export function TitleBlock() {
	const { close } = useCity();
	const client = useSim('frame', 'telemetry');
	useTicker(250);
	const panel = useCityUi(x => x.panel);
	const { month, hhmm } = clock(client.simTime());
	const tel = client.telemetry;
	const sum = tel?.summary;
	const cash = tel?.economy.cash ?? 0;
	const net = sum?.netPerMonth ?? 0;
	const lagging = useLagging(client.speed, client.rate);
	const last = tel?.daily[tel.daily.length - 1]?.summary;
	const game = tel?.game;

	const supply = (kind: 'power' | 'water') => {
		if (!tel || !sum) return { sub: '', tone: undefined as Tone, short: false };
		const share = kind === 'power' ? sum.darkShare : sum.dryShare;
		if (share > 0.01) return { sub: `${pct(share)} of people had cuts`, tone: 'warn' as Tone, short: true };
		const t = tightest(tel.outlook[kind]);
		if (t.margin < 0) return { sub: `Short in ${monthName(t.day)}`, tone: 'warn' as Tone, short: false };
		return { sub: `${pct(t.margin)} spare in ${monthName(t.day, true)}`, tone: (t.margin < 0.05 ? 'caution' : 'ok') as Tone, short: false };
	};
	const power = supply('power'), water = supply('water');
	const monthsLeft = TERM.months - Math.floor(client.simTime() / 1440);
	const toggle = (p: PanelId) => cityUi.set({ panel: panel === p ? 'none' : p, inspection: null });

	return (
		<header className={`${s.sheet} ${g.topBar}`}>
			<div className={g.when} data-testid="project">
				<span className={g.cityName} title={client.name}>{client.name}</span>
				<span className={g.date}>{month} <span className={g.time}>{hhmm}</span></span>
			</div>
			<div className={g.speeds} role="group" aria-label="Speed">
				{SPEEDS.map(sp => {
					const Icon = sp.icon;
					return (
						<button key={sp.v} type="button" className={g.speed} title={`${sp.label} (${sp.key})`} aria-label={sp.label} aria-pressed={client.speed === sp.v} onClick={() => client.setSpeed(sp.v)}>
							<Icon size={16} />
						</button>
					);
				})}
				<span className={s.lagDot} data-on={lagging} title={lagging ? 'Running slower than asked: this computer is at its limit at this speed.' : undefined} />
			</div>
			<div className={g.kpis}>
				<Kpi id="budget" icon={Coins} label="City fund" value={money(cash)} tone={cash < 0 ? 'warn' : undefined} sub={`${signed(net)} a month`} subTone={net < 0 ? 'warn' : 'ok'} />
				<Kpi id="people" icon={Users} label="People" value={int(sum?.population ?? 0)}
					sub={last && sum ? `${signed(sum.population - last.population, int)} this month` : `${int(sum?.housingFree ?? 0)} free places`}
					subTone={last && sum && sum.population < last.population ? 'warn' : undefined} />
				<Kpi id="people" icon={ThumbsUp} label="Approval" value={`${Math.round(game?.approval ?? 0)}%`} tone={game && game.approval < 40 ? 'warn' : game && game.approval < TERM.winApproval ? 'caution' : undefined}
					sub={game?.mode === 'term' ? (monthsLeft > 0 ? `Vote in ${monthsLeft} months` : 'Election day') : 'No election'} />
				<Kpi id="power" icon={Zap} label="Electricity" value={sum?.powerAvailableMW ? `${fig(sum.powerPeakMW)} of ${fig(sum.powerAvailableMW)} MW` : 'Measuring'} tone={power.short ? 'warn' : undefined}
					meter={{ value: sum?.powerPeakMW ?? 0, max: sum?.powerAvailableMW ?? 1 }} sub={power.sub} subTone={power.tone} />
				<Kpi id="water" icon={Droplets} label="Water" value={sum?.waterUseML ? `${fig(sum.waterUseML)} of ${fig(sum.waterCapacityML)} ML` : 'Measuring'} tone={water.short ? 'warn' : undefined}
					meter={{ value: sum?.waterUseML ?? 0, max: sum?.waterCapacityML ?? 1 }} sub={water.sub} subTone={water.tone} />
				<Kpi id="transport" icon={TramFront} label="Commute" value={last && sum && sum.avgCommuteMin > 0 ? `${sum.avgCommuteMin.toFixed(0)} min` : 'Measuring'}
					sub={last && sum ? `${pct(sum.modalSplit.car)} of trips by car` : 'After a full day'} />
			</div>
			<div className={g.barTools}>
				<button type="button" className={g.barBtn} aria-pressed={panel === 'impacts'} onClick={() => toggle('impacts')}><ClipboardCheck size={16} />Results</button>
				<button type="button" className={g.barBtn} aria-pressed={panel === 'layers'} onClick={() => toggle('layers')}><Layers size={16} />Map</button>
				<button type="button" className={g.barBtn} title="Save now" aria-label="Save now" onClick={() => { void client.saveNow().then(() => cityUi.toast('Saved to this browser.', 'ok')); }}><Save size={16} /></button>
				<button type="button" className={g.barBtn} title="Save and close" aria-label="Save and close" onClick={close}><LogOut size={16} /></button>
			</div>
		</header>
	);
}
