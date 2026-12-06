import { X } from 'lucide-react';
import { cityUi, useCityUi } from '../../city/store';
import { useCity, useSim } from './CityContext';
import { int, mins, money, pct, MODE_LABEL } from './format';
import { Dim } from './Dim';
import s from './hud.module.css';

const KIND_LABEL: Record<string, string> = {
	residential: 'Housing', commercial: 'Shops', office: 'Offices', industrial: 'Industry', school: 'School', leisure: 'Leisure',
	park: 'Park', solar: 'Solar', wind: 'Wind', gas: 'Gas plant', dataCentre: 'Data centre', serviceDepot: 'Service depot',
};

const PURPOSE: Record<string, string> = { work: 'to work', school: 'to school', shop: 'shopping', leisure: 'leisure', home: 'home', freight: 'freight delivery', service: 'service call' };

/** Click-to-inspect sheet. Data comes from the worker at the moment of the click. */
export function Inspector() {
	const insp = useCityUi(x => x.inspection);
	const panel = useCityUi(x => x.panel);
	const { view } = useCity();
	useSim('telemetry');
	if (!insp || panel !== 'none') return null;
	const close = () => cityUi.set({ inspection: null, inspectAt: null });

	let title = '';
	let body: React.ReactNode = null;

	switch (insp.kind) {
		case 'agent': {
			const t = insp.trip;
			const freight = t.person < 0;
			title = freight ? (t.purpose === 'service' ? 'Service vehicle' : 'Freight truck') : `Citizen #${insp.person?.id ?? '?'}`;
			const legs = t.legs.map(l => MODE_LABEL[l.mode]).join(' → ');
			body = (
				<>
					<p className={s.hint}>{freight ? `On a ${PURPOSE[t.purpose]}` : `${insp.person?.role ?? ''} travelling ${PURPOSE[t.purpose]}`}, from {insp.homeName} to {insp.destName}.</p>
					<div className={s.rows}>
						<span>Route</span><span>{legs}</span>
						<span>Trip time</span><span>{mins(t.arrive - t.depart)}</span>
						<span>Generalised cost</span><span>{t.genCost.toFixed(1)}</span>
						{insp.person && <><span>Owns a car</span><span>{insp.person.car ? 'yes' : 'no'}</span></>}
						{insp.person && insp.person.expectedCommuteMin > 0 && <><span>Usual commute</span><span>{mins(insp.person.expectedCommuteMin)}</span></>}
					</div>
					{insp.bottleneck && insp.bottleneck.vc > 0.85 && (
						<div className={s.problem}>Bottleneck: {insp.bottleneck.name} at V/C {insp.bottleneck.vc.toFixed(2)}</div>
					)}
				</>
			);
			break;
		}
		case 'vehicle': {
			title = `${insp.mode === 'bus' ? 'Bus' : 'Metro'} · line ${insp.lineName}`;
			body = (
				<>
					<div className={s.dimGrid}>
						<Dim label="Load factor" value={pct(insp.load)} tone={insp.load > 1 ? 'warn' : insp.load > 0.8 ? 'caution' : undefined} />
						<Dim label="Headway" value={mins(insp.headwayMin)} />
					</div>
					<div className={s.rows}>
						<span>Next stop</span><span>{insp.nextStop || '—'}</span>
						<span>Line capacity</span><span>{int(insp.capacityPerHour)} pax/h</span>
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
						<Dim label="Boardings / h" value={int(insp.usePerHour)} />
						<Dim label="Platform use" value={pct(insp.crowding)} tone={insp.crowding > 1 ? 'warn' : insp.crowding > 0.8 ? 'caution' : undefined} />
					</div>
					{insp.lines.length === 0 ? <p className={s.hint}>No line serves this stop yet. Use the line builder.</p> : (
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
			title = g.kind === 'rail' ? 'Metro track' : `${g.roadClass[0].toUpperCase()}${g.roadClass.slice(1)} road`;
			const delay = insp.freeMin > 0 ? insp.timeMin / insp.freeMin : 1;
			body = (
				<>
					<div className={s.dimGrid}>
						<Dim label="Volume / capacity" value={insp.vc.toFixed(2)} tone={insp.vc > 1 ? 'warn' : insp.vc > 0.85 ? 'caution' : undefined} />
						<Dim label="Travel time" value={`${(insp.timeMin * 60).toFixed(0)} s (×${delay.toFixed(2)})`} />
					</div>
					<div className={s.rows}>
						<span>Grade</span><span>{g.grade}</span>
						<span>Length</span><span>{g.length.toFixed(0)} m</span>
						{g.kind === 'road' && <><span>Lanes</span><span>{g.lanes}{g.oneWay ? ' one-way' : ' × 2'}{g.busLane ? ' + bus lane' : ''}</span></>}
						<span>Speed limit</span><span>{g.speedKmh} km/h</span>
						{g.kind === 'road' && <><span>Cars/h A→B · B→A</span><span>{int(insp.volAB)} · {int(insp.volBA)}</span></>}
						{g.kind === 'road' && <><span>Pedestrians/h</span><span>{int(insp.walk)}</span></>}
						{insp.busPerHour > 0 && <><span>Buses/h</span><span>{insp.busPerHour.toFixed(1)}</span></>}
						<span>Condition</span><span className={g.condition < 0.5 ? s.warn : ''}>{pct(g.condition)}</span>
					</div>
				</>
			);
			break;
		}
		case 'building': {
			const b = insp.building;
			title = `${KIND_LABEL[b.kind] ?? b.kind}${b.level > 1 ? ` · level ${b.level}` : ''}`;
			const isHome = b.kind === 'residential';
			body = (
				<>
					<div className={s.dimGrid}>
						<Dim label={isHome ? 'Residents' : b.kind === 'school' ? 'Students' : 'Jobs'} value={`${int(isHome ? insp.residents : insp.assigned)} / ${int(b.capacity)}`} />
						<Dim label="Health" value={pct(b.health)} tone={b.health < 0.4 ? 'warn' : b.health < 0.65 ? 'caution' : 'ok'} />
					</div>
					<div className={s.rows}>
						<span>Land value</span><span>{money(insp.landValue)}</span>
						{isHome && <><span>Avg commute</span><span>{mins(insp.commute)}</span></>}
						{!isHome && <><span>Workers yesterday</span><span>{int(insp.workers)}</span></>}
						{b.kind === 'commercial' && <><span>Customers yesterday</span><span>{int(b.visitsYesterday)}</span></>}
						{(b.kind === 'commercial' || b.kind === 'industrial') && <><span>Truckloads</span><span>{b.goodsYesterday} / {b.goodsNeeded || '—'}</span></>}
						<span>Origin</span><span>{b.origin}</span>
					</div>
					{insp.problems.map(p => <div key={p} className={s.problem}>{p}</div>)}
					<button type="button" className={`${s.btn} ${s.btnDanger}`} onClick={() => { void view.send({ type: 'demolishBuilding', building: b.id }); close(); }}>Demolish</button>
				</>
			);
			break;
		}
		default:
			return null;
	}

	return (
		<aside className={`${s.sheet} ${s.ticked} ${s.right}`} aria-label="Inspector">
			<div className={s.sheetHead}>
				<h2 className={s.heading}>{title}</h2>
				<button type="button" className={s.close} onClick={close} aria-label="Close"><X size={14} /></button>
			</div>
			<div className={s.sheetBody}>{body}</div>
		</aside>
	);
}
