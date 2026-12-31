import { X } from 'lucide-react';
import { cityUi, useCityUi } from '../../city/store';
import { useCity, useSim } from './CityContext';
import { HOUSING } from '../../sim/config';
import { BUILDING_NAME, effectText } from '../../sim/land/openings';
import { int, mins, pct, MODE_LABEL } from './format';
import { Dim } from './Dim';
import s from './hud.module.css';
import game from './game.module.css';

const ROLE: Record<string, string> = { worker: 'Worker', student: 'Pupil', retiree: 'Pensioner' };
const ROAD: Record<string, string> = { local: 'Local street', collector: 'Collector street', arterial: 'Main road', highway: 'Motorway' };
const GRADE: Record<string, string> = { ground: 'Street level', bridge: 'Bridge', elevated: 'Viaduct', tunnel: 'Tunnel' };

const KIND_LABEL: Record<string, string> = {
	residential: 'Homes', commercial: 'Shops', office: 'Offices', industrial: 'Industry', dataCentre: 'Data centre',
};
const PLANTS = ['solar', 'wind', 'gas', 'battery', 'substation', 'waterworks', 'desalination', 'waterTower', 'pumpStation'];

const PURPOSE: Record<string, string> = { work: 'to work', school: 'to school', shop: 'shopping', leisure: 'leisure', home: 'home', freight: 'freight delivery', service: 'service call' };

/** Click-to-inspect sheet. Data comes from the worker at the moment of the click. */
export function Inspector() {
	const insp = useCityUi(x => x.inspection);
	const panel = useCityUi(x => x.panel);
	const { view } = useCity();
	const client = useSim('telemetry', 'buildings');
	if (!insp || panel !== 'none') return null;
	const close = () => cityUi.set({ inspection: null, inspectAt: null });

	let title = '';
	let body: React.ReactNode = null;

	switch (insp.kind) {
		case 'agent': {
			const t = insp.trip;
			const freight = t.person < 0;
			title = freight ? (t.purpose === 'service' ? 'Service vehicle' : 'Delivery truck') : ROLE[insp.person?.role ?? ''] ?? 'Resident';
			const legs = t.legs.map(l => MODE_LABEL[l.mode]).join(' → ');
			body = (
				<>
					<p className={s.hint}>{freight ? `On a ${PURPOSE[t.purpose]}` : `Going ${PURPOSE[t.purpose]}`}, from {insp.homeName} to {insp.destName}.</p>
					<div className={s.rows}>
						<span>Route</span><span>{legs}</span>
						<span>Trip time</span><span>{mins(t.arrive - t.depart)}</span>
						{insp.person && <><span>Owns a car</span><span>{insp.person.car ? 'yes' : 'no'}</span></>}
						{insp.person && insp.person.expectedCommuteMin > 0 && <><span>Usual commute</span><span>{mins(insp.person.expectedCommuteMin)}</span></>}
					</div>
					{insp.bottleneck && insp.bottleneck.vc > 0.85 && (
						<div className={s.problem}>Slowed by {insp.bottleneck.name}, at {pct(insp.bottleneck.vc)} of what it can carry.</div>
					)}
				</>
			);
			break;
		}
		case 'vehicle': {
			title = `${insp.mode === 'bus' ? 'Bus' : 'Metro'}, line ${insp.lineName}`;
			body = (
				<>
					<div className={s.dimGrid}>
						<Dim label="Seats and standing taken" value={pct(insp.load)} tone={insp.load > 1 ? 'warn' : insp.load > 0.8 ? 'caution' : undefined} />
						<Dim label="One every" value={mins(insp.headwayMin)} />
					</div>
					<div className={s.rows}>
						<span>Next stop</span><span>{insp.nextStop || '—'}</span>
						<span>Line can carry</span><span>{int(insp.capacityPerHour)} people an hour</span>
					</div>
					<button type="button" className={`${s.btn} ${s.btnLine}`} onClick={() => view.editLineDraft(insp.line)}>Edit line</button>
				</>
			);
			break;
		}
		case 'stop': {
			title = `${insp.mode === 'bus' ? 'Bus stop' : 'Metro station'} ${insp.name}`;
			body = (
				<>
					<div className={s.dimGrid}>
						<Dim label="Boarding an hour" value={int(insp.usePerHour)} />
						<Dim label="Platform use" value={pct(insp.crowding)} tone={insp.crowding > 1 ? 'warn' : insp.crowding > 0.8 ? 'caution' : undefined} />
					</div>
					{insp.lines.length === 0 ? <p className={s.hint}>No line serves this stop yet. Join it to others with “Bus or metro line”.</p> : (
						<div className={s.legend}>
							{insp.lines.map(l => (
								<button key={l.id} type="button" className={s.btn} onClick={() => view.editLineDraft(l.id)}>
									<span className={s.swatch} style={{ background: l.color }} />{l.name}
								</button>
							))}
						</div>
					)}
				</>
			);
			break;
		}
		case 'segment': {
			const g = insp.seg;
			title = g.kind === 'rail' ? 'Metro track' : ROAD[g.roadClass];
			const delay = insp.freeMin > 0 ? insp.timeMin / insp.freeMin : 1;
			body = (
				<>
					<div className={s.dimGrid}>
						<Dim label="How full" value={pct(insp.vc)} tone={insp.vc > 1 ? 'warn' : insp.vc > 0.85 ? 'caution' : undefined} />
						<Dim label="Travel time" value={`${(insp.timeMin * 60).toFixed(0)} s${delay > 1.05 ? `, ${delay.toFixed(1)}× slower` : ''}`} />
					</div>
					<div className={s.rows}>
						<span>Level</span><span>{GRADE[g.grade] ?? g.grade}</span>
						<span>Length</span><span>{g.length.toFixed(0)} m</span>
						{g.kind === 'road' && <><span>Lanes</span><span>{g.lanes}{g.oneWay ? ' one-way' : ' × 2'}{g.busLane ? ' + bus lane' : ''}</span></>}
						<span>Speed limit</span><span>{g.speedKmh} km/h</span>
						{g.kind === 'road' && <><span>Cars an hour</span><span>{int(insp.volAB + insp.volBA)}</span></>}
						{g.kind === 'road' && <><span>People on foot an hour</span><span>{int(insp.walk)}</span></>}
						{insp.busPerHour > 0 && <><span>Buses an hour</span><span>{insp.busPerHour.toFixed(1)}</span></>}
						<span>Condition</span><span className={g.condition < 0.5 ? s.warn : ''}>{pct(g.condition)}</span>
					</div>
				</>
			);
			break;
		}
		case 'building': {
			const b = insp.building;
			const plant = PLANTS.includes(b.kind);
			const project = b.homes ? Object.values(HOUSING).find(h => h.homes === b.homes) : undefined;
			title = project?.name ?? KIND_LABEL[b.kind] ?? BUILDING_NAME[b.kind] ?? b.kind;
			const isHome = b.kind === 'residential';
			const districts = client.telemetry?.utilities.districts ?? {};
			const load = (id: number) => {
				const d = districts[id];
				if (!d || d.capacity <= 0) return null;
				const v = Math.max(d.peak, d.peakToday) / d.capacity;
				return <span className={d.cut || v > 1 ? s.warn : ''}>{d.cut ? 'Off now' : `${pct(v)} loaded`}</span>;
			};
			const own = districts[b.id];
			body = (
				<>
					{plant ? (
						<div className={s.dimGrid}>
							<Dim label="Capacity" value={effectText({ kind: b.kind, rating: b.rating, capacity: 0, homes: 0 })} />
							{own && <Dim label="Serves" value={`${int(own.people)} people`} />}
						</div>
					) : b.kind !== 'park' && (
						<div className={s.dimGrid}>
							<Dim label={isHome ? 'People living here' : b.kind === 'school' ? 'Pupils and staff' : 'People working here'} value={`${int(isHome ? insp.residents : insp.assigned)} of ${int(b.capacity)}`} />
							<Dim label="Doing well" value={pct(b.health)} tone={b.health < 0.4 ? 'warn' : b.health < 0.65 ? 'caution' : 'ok'} />
						</div>
					)}
					<div className={s.rows}>
						{!plant && <><span>Substation</span>{load(client.buildings.powerDistrict[b.id]) ?? <span>None</span>}</>}
						{!plant && <><span>Pumping station</span>{load(client.buildings.waterDistrict[b.id]) ?? <span>None</span>}</>}
						{own && <><span>Busiest hour</span>{load(b.id)}</>}
						{!plant && <><span>Land value</span><span>{Math.round(insp.landValue)}<small> (city average 100)</small></span></>}
						{isHome && insp.commute > 0 && <><span>Average commute</span><span>{mins(insp.commute)}</span></>}
						{b.kind === 'commercial' && <><span>Customers a day</span><span>{int(b.visitsYesterday)}</span></>}
						{(b.kind === 'commercial' || b.kind === 'industrial') && b.goodsNeeded > 0 && <><span>Truckloads a day</span><span>{b.goodsYesterday} of {b.goodsNeeded}</span></>}
						{b.floors > 0 && <><span>Floors</span><span>{b.floors}</span></>}
					</div>
					{insp.problems.map(p => <div key={p} className={s.problem}>{p}</div>)}
					<button type="button" className={`${s.btn} ${s.btnDanger}`} onClick={() => { void view.send({ type: 'demolishBuilding', building: b.id }); close(); }}>Buy out and demolish</button>
				</>
			);
			break;
		}
		default:
			return null;
	}

	return (
		<aside className={`${s.sheet} ${s.right}`} aria-label="Inspector">
			<div className={s.sheetHead}>
				<h2 className={game.sheetTitle}>{title}</h2>
				<button type="button" className={s.close} onClick={close} aria-label="Close"><X size={14} /></button>
			</div>
			<div className={s.sheetBody}>{body}</div>
		</aside>
	);
}
