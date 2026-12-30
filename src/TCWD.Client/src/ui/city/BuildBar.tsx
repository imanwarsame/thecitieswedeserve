import { useEffect } from 'react';
import {
	BatteryCharging, Building, Building2, Bus, CircleArrowUp, Droplet, Droplets, Dumbbell, Eraser, Factory, Flame, Hammer, Home, House, Landmark, LayoutGrid,
	MousePointer2, Route, School, ShoppingBag, Spline, Sun, Timer, TrainFront, TrainTrack, TreePine, UtilityPole, Warehouse, Waves, Wind, Wrench, X, Zap,
} from 'lucide-react';
import { cityUi, useCityUi, type BuildCategory, type ToolId } from '../../city/store';
import { DEPOT_COST, GRADE_SPECS, HOUSING, KIND_SPECS, RAIL, ROAD_SPECS, TRANSIT_SPECS } from '../../sim/config';
import { BUILDING_NAME, effectText } from '../../sim/land/openings';
import type { BuildingKind, HousingProject, RoadClass, ZoneType } from '../../sim/core/types';
import type { GradeRequest } from '../../sim/network/planner';
import { useCity, useSim } from './CityContext';
import { Seg } from './Dim';
import { int, money } from './format';
import s from './hud.module.css';
import g from './game.module.css';

type Icon = typeof Route;
interface Card {
	id: string;
	icon: Icon;
	name: string;
	about: string;
	cost: string;
	/** Euros needed up front, to grey out what the fund can't cover. */
	price: number;
	time: string;
	on: boolean;
	pick: () => void;
}

const CATEGORIES: { id: BuildCategory; label: string; icon: Icon; key: string }[] = [
	{ id: 'homes', label: 'Homes', icon: Home, key: 'H' },
	{ id: 'power', label: 'Power', icon: Zap, key: 'E' },
	{ id: 'water', label: 'Water', icon: Droplets, key: 'O' },
	{ id: 'transport', label: 'Transport', icon: TrainFront, key: 'T' },
	{ id: 'services', label: 'Services', icon: Landmark, key: 'P' },
	{ id: 'zoning', label: 'Zoning', icon: LayoutGrid, key: 'Z' },
];

/** Direct shortcuts to the drawing tools. */
const TOOL_KEYS: Record<string, { tool: ToolId; build: BuildCategory | null }> = {
	q: { tool: 'inspect', build: null },
	r: { tool: 'road', build: 'transport' },
	m: { tool: 'rail', build: 'transport' },
	u: { tool: 'upgrade', build: 'transport' },
	b: { tool: 'busStop', build: 'transport' },
	n: { tool: 'metroStation', build: 'transport' },
	g: { tool: 'depot', build: 'transport' },
	l: { tool: 'line', build: 'transport' },
	i: { tool: 'isochrone', build: null },
	x: { tool: 'bulldoze', build: null },
};

const HOUSE_ICON: Record<HousingProject, Icon> = { terraces: House, courtyard: Building2, tower: Building };
const KIND_ICON: Partial<Record<BuildingKind, Icon>> = {
	solar: Sun, wind: Wind, gas: Flame, battery: BatteryCharging, substation: UtilityPole,
	waterworks: Droplets, desalination: Waves, waterTower: Droplet, pumpStation: Wrench,
	school: School, leisure: Dumbbell, park: TreePine, serviceDepot: Warehouse,
};
const KINDS: Partial<Record<BuildCategory, BuildingKind[]>> = {
	power: ['solar', 'wind', 'battery', 'gas', 'substation'],
	water: ['waterworks', 'desalination', 'waterTower', 'pumpStation'],
	services: ['school', 'leisure', 'park', 'serviceDepot'],
};
const SERVICE_ABOUT: Partial<Record<BuildingKind, string>> = {
	leisure: 'Gives people somewhere to go nearby and lifts approval',
	park: 'Raises land value and approval within 350 m',
	serviceDepot: 'Crews keep the streets around it in shape',
};

const ZONES: { v: ZoneType; icon: Icon; name: string; about: string }[] = [
	{ v: 'residential', icon: House, name: 'Low-rise homes', about: 'Private builders add houses where people want to live' },
	{ v: 'residentialHigh', icon: Building2, name: 'Flats', about: 'Denser homes, up to five storeys, as land value rises' },
	{ v: 'commercial', icon: ShoppingBag, name: 'Shops', about: 'Jobs, places to shop and business tax' },
	{ v: 'office', icon: Building, name: 'Offices', about: 'Many jobs and the most business tax' },
	{ v: 'industrial', icon: Factory, name: 'Industry', about: 'Goods for the shops, but noise, trucks and thirsty taps' },
	{ v: 'none', icon: Eraser, name: 'Clear zoning', about: 'Nothing new is built here' },
];

const months = (n: number) => (n <= 0 ? 'Opens at once' : n === 1 ? '1 month' : `${n} months`);

function useCards(cat: BuildCategory | null): Card[] {
	const ui = useCityUi(x => x);
	if (!cat) return [];
	const draw = (id: ToolId, icon: Icon, name: string, about: string, cost: string, price: number): Card =>
		({ id, icon, name, about, cost, price, time: 'Opens at once', on: ui.tool === id, pick: () => cityUi.setTool(id) });
	const zone = (z: typeof ZONES[number]): Card => ({
		id: `zone:${z.v}`, icon: z.icon, name: z.name, about: z.about, cost: 'Free', price: 0, time: 'Built by others', on: ui.tool === 'zone' && ui.zone === z.v,
		pick: () => { cityUi.set({ zone: z.v }); cityUi.setTool('zone'); },
	});
	if (cat === 'homes') {
		return [
			...(Object.keys(HOUSING) as HousingProject[]).map((id): Card => {
				const h = HOUSING[id];
				return {
					id, icon: HOUSE_ICON[id], name: h.name, about: `${h.homes} homes for ${int(h.people)} people`, cost: money(h.cost), price: h.cost, time: months(h.buildMonths),
					on: ui.tool === 'housing' && ui.project === id, pick: () => { cityUi.set({ project: id }); cityUi.setTool('housing'); },
				};
			}),
			zone(ZONES[1]),
		];
	}
	if (cat === 'zoning') return ZONES.map(zone);
	if (cat === 'transport') {
		return [
			draw('line', Spline, 'Bus or metro line', 'Join stops into a route and buy vehicles', `from ${money(TRANSIT_SPECS.bus.vehicleCost)}`, TRANSIT_SPECS.bus.vehicleCost),
			draw('busStop', Bus, 'Bus stop', 'Serves homes and jobs within 300 m', money(TRANSIT_SPECS.bus.stopCost), TRANSIT_SPECS.bus.stopCost),
			draw('metroStation', TrainFront, 'Metro station', 'Serves homes and jobs within 500 m', money(TRANSIT_SPECS.metro.stopCost), TRANSIT_SPECS.metro.stopCost),
			draw('rail', TrainTrack, 'Metro track', 'Tunnel or viaduct between stations', `from ${money(RAIL.costPerMetre)}/m`, 0),
			draw('depot', Warehouse, 'Metro depot', 'Every metro line needs one on its track', money(DEPOT_COST), DEPOT_COST),
			draw('road', Route, 'Road or bridge', 'New links shorten trips and ease jams', `from ${money(ROAD_SPECS.local.costPerMetre)}/m`, 0),
			draw('upgrade', CircleArrowUp, 'Upgrade a street', 'More lanes, or a bus lane that skips the queue', 'by length', 0),
		];
	}
	return (KINDS[cat] ?? []).map((k): Card => {
		const spec = KIND_SPECS[k];
		const effect = effectText({ kind: k, rating: spec.rating, capacity: k === 'school' ? 600 : 0, homes: 0 });
		return {
			id: k, icon: KIND_ICON[k] ?? Building2, name: BUILDING_NAME[k] ?? k,
			about: k === 'solar' ? 'Panels on the roofs around the spot you click' : SERVICE_ABOUT[k] ?? effect[0].toUpperCase() + effect.slice(1),
			cost: k === 'solar' ? `${money(spec.cost)} per 1,000 m²` : money(spec.cost), price: k === 'solar' ? 0 : spec.cost, time: months(spec.buildMonths),
			on: ui.tool === 'service' && ui.service === k, pick: () => { cityUi.set({ service: k }); cityUi.setTool('service'); },
		};
	});
}

/** Bottom centre: what the city can build, one category at a time. */
export function BuildBar() {
	const build = useCityUi(x => x.build);
	const tool = useCityUi(x => x.tool);
	const side = useCityUi(x => x.panel !== 'none' || x.inspection !== null);
	const client = useSim('telemetry');
	const cards = useCards(build);
	const cash = client.telemetry?.economy.cash ?? 0;

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const tag = (e.target as HTMLElement)?.tagName;
			if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.ctrlKey || e.metaKey || e.altKey) return;
			const k = e.key.toLowerCase();
			const cat = CATEGORIES.find(c => c.key.toLowerCase() === k);
			if (cat) { openCategory(cat.id); return; }
			const t = TOOL_KEYS[k];
			if (t) { cityUi.set({ build: t.build }); cityUi.setTool(t.tool); }
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, []);

	return (
		<nav className={g.buildDock} data-panel={side} aria-label="Build">
			{build && (
				<div className={`${s.sheet} ${g.tray}`}>
					<div className={g.cards}>
						{cards.map(c => {
							const poor = c.price > cash;
							return (
								<button key={c.id} type="button" className={g.card} aria-pressed={c.on} onClick={() => (c.on ? cityUi.setTool('inspect') : c.pick())}>
									<span className={g.cardName}><c.icon size={18} strokeWidth={1.6} aria-hidden />{c.name}</span>
									<span className={g.cardAbout}>{c.about}</span>
									<span className={g.cardFoot}>
										<span className={`${g.cardCost} ${poor ? s.warn : ''}`} title={poor ? 'More than the city fund holds' : undefined}>{c.cost}</span>
										<span>{c.time}</span>
									</span>
								</button>
							);
						})}
					</div>
					<ToolOptions />
				</div>
			)}
			<div className={`${s.sheet} ${g.buildBar}`}>
				<button type="button" className={g.catBtn} aria-pressed={tool === 'inspect' && !build} title="Look around and click things (Q)" onClick={() => { cityUi.set({ build: null }); cityUi.setTool('inspect'); }}>
					<MousePointer2 size={19} strokeWidth={1.6} />Look
				</button>
				<span className={g.barRule} />
				{CATEGORIES.map(c => (
					<button key={c.id} type="button" className={g.catBtn} aria-pressed={build === c.id} title={`${c.label} (${c.key})`} onClick={() => openCategory(c.id)}>
						<c.icon size={19} strokeWidth={1.6} />{c.label}
					</button>
				))}
				<span className={g.barRule} />
				<button type="button" className={g.catBtn} aria-pressed={tool === 'isochrone'} title="How far people get from a spot in 15, 30 and 45 minutes (I)" onClick={() => { cityUi.set({ build: null }); cityUi.setTool(tool === 'isochrone' ? 'inspect' : 'isochrone'); }}>
					<Timer size={19} strokeWidth={1.6} />Reach
				</button>
				<button type="button" className={g.catBtn} aria-pressed={tool === 'bulldoze'} title="Demolish a building, street or stop (X)" onClick={() => { cityUi.set({ build: null }); cityUi.setTool(tool === 'bulldoze' ? 'inspect' : 'bulldoze'); }}>
					<Hammer size={19} strokeWidth={1.6} />Demolish
				</button>
			</div>
		</nav>
	);
}

function openCategory(id: BuildCategory): void {
	const open = cityUi.get().build === id;
	cityUi.setTool('inspect');
	cityUi.set({ build: open ? null : id });
}

// ── Options of the drawing tools ──────────────────────────────

const ROAD_LABEL: Record<RoadClass, string> = { local: 'Local', collector: 'Collector', arterial: 'Main road', highway: 'Motorway' };
const GRADE_OPTS: { v: GradeRequest; label: string; title: string }[] = [
	{ v: 'auto', label: 'Auto', title: 'At street level; crosses water on a low bridge that meets quay roads at junctions' },
	{ v: 'ground', label: 'Ground', title: 'At grade: junctions where it crosses' },
	{ v: 'elevated', label: 'Raised', title: `Viaduct at least ${GRADE_SPECS.elevated.elevation} m up, ${GRADE_SPECS.elevated.costMultiplier} times the cost; needs ramp room at each end` },
	{ v: 'tunnel', label: 'Tunnel', title: `Bored at ${GRADE_SPECS.tunnel.elevation} m, ${GRADE_SPECS.tunnel.costMultiplier} times the cost; needs ramp room at each end` },
];

function ToolOptions() {
	const ui = useCityUi(x => x);
	const { view } = useCity();
	const tool = ui.tool;
	const lanes = (max: number) => Array.from({ length: max }, (_, i) => ({ v: i + 1, label: String(i + 1) }));
	const classes = (Object.keys(ROAD_LABEL) as RoadClass[]).map(v => ({ v, label: ROAD_LABEL[v] }));

	let body: React.ReactNode = null;
	if (tool === 'road') {
		const spec = ROAD_SPECS[ui.road.roadClass];
		const setRoad = (patch: Partial<typeof ui.road>) => cityUi.set({ road: { ...ui.road, ...patch } });
		body = (
			<>
				<Seg value={ui.road.roadClass} options={classes} onChange={v => setRoad({ roadClass: v, lanes: Math.min(ROAD_SPECS[v].maxLanes, Math.max(ROAD_SPECS[v].defaultLanes, 1)) })} />
				<label className={g.opt}>Lanes each way <Seg value={ui.road.lanes} options={lanes(spec.maxLanes)} onChange={v => setRoad({ lanes: v })} /></label>
				<Seg value={ui.road.grade} options={GRADE_OPTS} onChange={v => setRoad({ grade: v })} />
				<label className={s.check}><input type="checkbox" checked={ui.road.oneWay} onChange={e => setRoad({ oneWay: e.target.checked })} /> One-way</label>
				<p className={g.how}>Click points on the map, then double-click or press <kbd>Enter</kbd> to build. <kbd>Backspace</kbd> undoes a point. {money(spec.costPerMetre * ui.road.lanes)} a metre at street level.</p>
			</>
		);
	} else if (tool === 'rail') {
		body = (
			<>
				<Seg value={ui.railGrade} options={GRADE_OPTS.filter(o => o.v !== 'ground')} onChange={v => cityUi.set({ railGrade: v })} />
				<p className={g.how}>Click points, then double-click to build. Next: put stations and a depot on the track, then draw a line. Press <kbd>V</kbd> to see underground.</p>
			</>
		);
	} else if (tool === 'busStop') body = <p className={g.how}>Click streets to place stops, then join them with “Bus or metro line”.</p>;
	else if (tool === 'metroStation') body = <p className={g.how}>Click on metro track, or place the station first and bring track to it. Press <kbd>V</kbd> to see underground.</p>;
	else if (tool === 'depot') body = <p className={g.how}>Click on or beside metro track. Press <kbd>V</kbd> to see underground.</p>;
	else if (tool === 'line') body = <LineDraftEditor onSave={() => void view.saveLine()} onNew={m => view.newLineDraft(m)} />;
	else if (tool === 'zone') {
		body = (
			<>
				<label className={g.opt}>Brush {ui.brush} m <input className={s.range} style={{ width: 160 }} type="range" min={10} max={160} step={5} value={ui.brush} onChange={e => cityUi.set({ brush: Number(e.target.value) })} /></label>
				<p className={g.how}>Drag over the pale parcels beside streets. Builders follow when there is demand.</p>
			</>
		);
	} else if (tool === 'upgrade') {
		const u = ui.upgrade;
		const set = (patch: Partial<typeof u>) => cityUi.set({ upgrade: { ...u, ...patch } });
		body = (
			<>
				<Seg value={u.roadClass} options={classes} onChange={v => set({ roadClass: v, lanes: Math.min(u.lanes, ROAD_SPECS[v].maxLanes) })} />
				<label className={g.opt}>Lanes each way <Seg value={u.lanes} options={lanes(ROAD_SPECS[u.roadClass].maxLanes)} onChange={v => set({ lanes: v })} /></label>
				<label className={s.check}><input type="checkbox" checked={u.busLane} onChange={e => set({ busLane: e.target.checked })} /> Bus lane</label>
				<label className={s.check}><input type="checkbox" checked={u.oneWay} onChange={e => set({ oneWay: e.target.checked })} /> One-way</label>
				<p className={g.how}>Click a street to apply. You pay the difference.</p>
			</>
		);
	} else if (tool === 'service' || tool === 'housing') {
		body = <p className={g.how}>{ui.service === 'wind' && tool === 'service' ? 'Click open land or the harbour.' : ui.service === 'solar' && tool === 'service' ? 'Click among buildings: every roof within 110 m gets panels.' : 'Click open land, shown in green on the map.'} <kbd>Esc</kbd> stops.</p>;
	}
	return body ? <div className={g.options}>{body}</div> : null;
}

function LineDraftEditor({ onSave, onNew }: { onSave: () => void; onNew: (m: 'bus' | 'metro') => void }) {
	const d = useCityUi(x => x.line);
	const { client } = useCity();
	if (!d) {
		return (
			<>
				<button type="button" className={g.fixBtn} onClick={() => onNew('bus')}>New bus line</button>
				<button type="button" className={g.fixBtn} onClick={() => onNew('metro')}>New metro line</button>
			</>
		);
	}
	const set = (patch: Partial<typeof d>) => cityUi.set({ line: { ...d, ...patch } });
	const spec = TRANSIT_SPECS[d.mode];
	return (
		<>
			{d.editing === null && <Seg value={d.mode} options={[{ v: 'bus' as const, label: 'Bus' }, { v: 'metro' as const, label: 'Metro' }]} onChange={v => set({ mode: v, stops: [] })} />}
			<input className={s.input} style={{ width: 90 }} value={d.name} onChange={e => set({ name: e.target.value })} aria-label="Line name" />
			<input className={s.swatchInput} type="color" value={d.color} onChange={e => set({ color: e.target.value })} aria-label="Line colour" />
			<label className={g.opt}>{d.vehicles} vehicles <input className={s.range} style={{ width: 120 }} type="range" min={1} max={d.mode === 'bus' ? 30 : 16} value={d.vehicles} onChange={e => set({ vehicles: Number(e.target.value) })} /></label>
			<label className={s.check}><input type="checkbox" checked={d.circular} onChange={e => set({ circular: e.target.checked })} /> Loop</label>
			<button type="button" className={g.fixBtn} disabled={d.stops.length < (d.circular ? 3 : 2)} onClick={onSave}>{d.editing === null ? 'Open line' : 'Apply changes'}</button>
			<button type="button" className={g.linkBtn} onClick={() => cityUi.set({ line: null })}><X size={13} />Discard</button>
			<p className={g.how}>
				{d.stops.length === 0
					? `Click ${d.mode === 'bus' ? 'bus stops' : 'metro stations'} on the map in order.`
					: `${d.stops.length} stops: ${d.stops.map(id => client.network.nodes[id]?.stopName || `#${id}`).join(' → ')}.`}
				{' '}{money(spec.vehicleCost)} per vehicle, {money(spec.vehicleUpkeepMonth)} a month to run each.
			</p>
		</>
	);
}
