import { MapPin } from 'lucide-react';
import type { UtilityKind } from '../../sim/core/types';
import { monthLabel, monthName } from '../../sim/calendar';
import { tightest } from '../../sim/utilities/utilities';
import { cityUi, useCityUi } from '../../city/store';
import { useCity, useSim } from './CityContext';
import { Meter, OutlookChart, SupplyChart, type StackBar } from './charts';
import { fig, int, pct, SERIES } from './format';
import { Section, Sheet } from './Sheet';
import s from './hud.module.css';
import g from './game.module.css';

/**
 * Electricity and water in the same shape: where it stands, the last 24
 * hours of supply against demand, the year ahead, and the local stations.
 */
export function UtilityPanel({ kind }: { kind: UtilityKind }) {
	const client = useSim('telemetry', 'buildings');
	const { view } = useCity();
	const layerOn = useCityUi(x => x.parcelLayer === kind);
	const tel = client.telemetry;
	const power = kind === 'power';
	const title = power ? 'Electricity' : 'Water';
	if (!tel) return <Sheet title={title}><p className={g.quiet}>Reading the meters…</p></Sheet>;
	const u = tel.utilities;
	const unit = power ? 'MW' : 'ML';
	const at = (h: number) => `${String(((h % 24) + 24) % 24).padStart(2, '0')}:00`;
	const tick = (h: number) => (h % 6 === 0 ? at(h) : '');
	const src = tel.waterSources;

	let names: string[], bars: StackBar[], now: number[];
	if (power) {
		names = ['Imported by cable', 'Gas', 'Wind', 'Solar', 'Batteries'];
		const hours = u.power.hours.slice(-24);
		bars = hours.map(h => ({ key: h.hour, label: at(h.hour), tick: tick(h.hour), parts: [h.imports, h.gas, h.wind, h.solar, Math.max(0, h.battery)], missing: h.unserved, limit: h.available }));
		now = bars[bars.length - 1]?.parts ?? [0, 0, 0, 0, 0];
	} else {
		names = ['Regional main', 'City wells', 'Waterworks', 'Desalination', 'From storage'];
		const hours = u.water.hours.slice(-24);
		bars = hours.map(h => ({ key: h.hour, label: at(h.hour), tick: tick(h.hour), parts: [h.mains, h.groundwater, h.works, h.desalination, Math.max(0, h.storage)], missing: h.unserved, limit: src.total / 24 + Math.max(0, h.storage) }));
		now = bars[bars.length - 1]?.parts ?? [0, 0, 0, 0, 0];
	}
	let rest = bars.length - 1;
	bars.forEach((b, i) => { if (b.limit > 0 && sum(b) / b.limit > sum(bars[rest]) / bars[rest].limit) rest = i; });

	const months = tel.outlook[kind];
	const t = tightest(months);
	const share = power ? tel.summary?.darkShare ?? 0 : tel.summary?.dryShare ?? 0;
	const thing = power ? 'power' : 'water';
	const station = power ? 'substation' : 'pumping station';

	const buildings = client.buildings.buildings;
	const stations = Object.entries(u.districts)
		.map(([id, d]) => ({ b: buildings[Number(id)], d, load: d.capacity > 0 ? Math.max(d.peak, d.peakToday) / d.capacity : 0 }))
		.filter(x => x.b && x.b.kind === (power ? 'substation' : 'pumpStation'))
		.sort((a, b) => b.load - a.load);
	const coming = buildings.filter(b => b && b.openAt > client.tick && (power ? ['gas', 'wind', 'solar', 'battery', 'substation'] : ['waterworks', 'desalination', 'waterTower', 'pumpStation']).includes(b.kind)).length;
	const storageNow = power ? u.power.batteryMWh : u.water.stored;
	const storageMax = tel.storage[kind];

	return (
		<Sheet title={title}>
			<p className={g.lead}>
				{share > 0.01 ? <b className={s.warn}>{pct(share)} of residents had {thing} cuts in the last day. </b> : null}
				{t.margin < 0
					? <>On today's path the city is <b className={s.warn}>{pct(-t.margin)} short in {monthLabel(t.day)}</b>.</>
					: <>The tightest month ahead is {monthLabel(t.day)}, with <b className={t.margin < 0.05 ? s.caution : s.ok}>{pct(t.margin)} to spare</b>.</>}
				{coming > 0 && ` ${coming} ${coming === 1 ? 'project is' : 'projects are'} being built.`}
			</p>
			<div className={g.btnRow}>
				<button type="button" className={g.fixBtn} onClick={() => { cityUi.setTool('inspect'); cityUi.set({ build: kind }); }}>Build {thing} supply</button>
				<button type="button" className={g.plainBtn} aria-pressed={layerOn} onClick={() => cityUi.setLayer(layerOn ? null : { land: kind })}>{layerOn ? 'Hide districts' : 'Show districts on map'}</button>
			</div>

			<Section title="Last 24 hours" aside={power ? 'MW by source' : 'million litres an hour'}>
				<SupplyChart bars={bars} unit={unit} rest={rest} title={`${title} supply by source against the most available, last 24 hours`} />
				<table className={g.sources}>
					<tbody>
						{names.map((n, i) => (now[i] > 0.001 || bars.some(b => b.parts[i] > 0.001)) && (
							<tr key={n}><td><span className={g.key} style={{ background: SERIES[i] }} />{n}</td><td>{fig(now[i])} {unit}</td></tr>
						))}
						<tr><td><span className={g.keyLine} />Most available</td><td>{fig(bars[bars.length - 1]?.limit ?? 0)} {unit}</td></tr>
						{storageMax > 0 && <tr><td>{power ? 'Charge in batteries' : 'Kept in reservoirs'}</td><td>{fig(storageNow)} of {fig(storageMax)} {power ? 'MWh' : 'ML'}</td></tr>}
					</tbody>
				</table>
			</Section>

			<Section title="The year ahead" aside={power ? 'MW at the evening peak' : 'million litres a day'}>
				<OutlookChart unit={unit} title={`${title}: expected need against dependable supply, next 12 months`}
					bars={months.map(m => ({ key: m.day, label: monthLabel(m.day), tick: monthName(m.day, true)[0], need: m.need, have: m.have }))} />
				<p className={g.quiet}>{power
					? 'Need peaks on winter evenings and creeps up as heat pumps and electric cars spread. The line is supply you can count on, including plants being built. Sun and wind count for little on a still winter night.'
					: 'People use most in summer, just as the wells run low. The line is supply you can count on, including works being built.'}</p>
			</Section>

			<Section title={power ? 'Substations' : 'Pumping stations'} aside="busiest hour against capacity">
				{stations.map(({ b, d, load }) => (
					<button key={b!.id} type="button" className={g.station} onClick={() => view.focus({ x: b!.x, z: b!.z })} title="Show on the map">
						<span><MapPin size={13} aria-hidden /> Serves {int(d.people)} people</span>
						<b className={load > 1 || d.cut ? s.warn : load > 0.9 ? s.caution : ''}>{d.cut ? 'Off now' : pct(load)}</b>
						<Meter value={load} max={1} />
					</button>
				))}
				<p className={g.quiet}>An overloaded {station} trips at busy hours. A new one nearby takes over half its streets.</p>
			</Section>
		</Sheet>
	);
}

const sum = (b: StackBar) => b.parts.reduce((a, c) => a + c, 0) + b.missing;
