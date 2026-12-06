import {
	MousePointer2, Route, TrainTrack, Bus, TrainFront, Warehouse, Spline, Paintbrush, Building2, CircleArrowUp, Eraser, Timer,
} from 'lucide-react';
import { useEffect } from 'react';
import { cityUi, useCityUi, type ToolId } from '../../city/store';
import { ROAD_SPECS, KIND_SPECS, GRADE_SPECS, TRANSIT_SPECS, DEPOT_COST } from '../../sim/config';
import type { BuildingKind, RoadClass, ZoneType } from '../../sim/core/types';
import type { GradeRequest } from '../../sim/network/planner';
import { useCity } from './CityContext';
import { Seg } from './Dim';
import { money } from './format';
import s from './hud.module.css';

const GROUPS: { label: string; tools: { id: ToolId; label: string; icon: typeof Route; key?: string }[] }[] = [
	{ label: 'Survey', tools: [
		{ id: 'inspect', label: 'Inspect', icon: MousePointer2, key: 'Q' },
		{ id: 'isochrone', label: 'Travel time', icon: Timer, key: 'T' },
	] },
	{ label: 'Network', tools: [
		{ id: 'road', label: 'Road', icon: Route, key: 'R' },
		{ id: 'rail', label: 'Metro track', icon: TrainTrack, key: 'M' },
		{ id: 'upgrade', label: 'Upgrade road', icon: CircleArrowUp, key: 'U' },
	] },
	{ label: 'Transit', tools: [
		{ id: 'busStop', label: 'Bus stop', icon: Bus, key: 'B' },
		{ id: 'metroStation', label: 'Metro station', icon: TrainFront, key: 'N' },
		{ id: 'depot', label: 'Depot', icon: Warehouse, key: 'G' },
		{ id: 'line', label: 'Line builder', icon: Spline, key: 'L' },
	] },
	{ label: 'Land', tools: [
		{ id: 'zone', label: 'Zoning', icon: Paintbrush, key: 'Z' },
		{ id: 'service', label: 'Services', icon: Building2, key: 'P' },
		{ id: 'bulldoze', label: 'Bulldoze', icon: Eraser, key: 'X' },
	] },
];

const KEYMAP: Record<string, ToolId> = {};
for (const g of GROUPS) for (const t of g.tools) if (t.key) KEYMAP[t.key.toLowerCase()] = t.id;

export function ToolPalette() {
	const tool = useCityUi(x => x.tool);
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const tag = (e.target as HTMLElement)?.tagName;
			if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.ctrlKey || e.metaKey || e.altKey) return;
			const id = KEYMAP[e.key.toLowerCase()];
			if (id) cityUi.setTool(id);
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, []);

	return (
		<>
			<nav className={`${s.sheet} ${s.ticked} ${s.palette}`} aria-label="Tools">
				{GROUPS.map(g => (
					<div key={g.label} className={s.group}>
						<div className={s.label}>{g.label}</div>
						{g.tools.map(t => {
							const Icon = t.icon;
							return (
								<button
									key={t.id}
									type="button"
									className={`${s.toolBtn} ${tool === t.id ? s.toolActive : ''}`}
									aria-pressed={tool === t.id}
									onClick={() => cityUi.setTool(tool === t.id && t.id !== 'inspect' ? 'inspect' : t.id)}
								>
									<Icon size={15} strokeWidth={1.6} />
									{t.label}
									{t.key && <span className={s.toolKey}>{t.key}</span>}
								</button>
							);
						})}
					</div>
				))}
			</nav>
			<ToolOptions />
		</>
	);
}

const ROAD_LABEL: Record<RoadClass, string> = { local: 'Local', collector: 'Collector', arterial: 'Arterial', highway: 'Highway' };
const GRADE_OPTS: { v: GradeRequest; label: string; title: string }[] = [
	{ v: 'auto', label: 'Auto', title: 'At street level; crosses water on a low bridge that meets quay roads at junctions' },
	{ v: 'ground', label: 'Ground', title: 'At grade: junctions where it crosses' },
	{ v: 'elevated', label: 'Elevated', title: `Viaduct ≥ ${GRADE_SPECS.elevated.elevation} m over roads and water, ×${GRADE_SPECS.elevated.costMultiplier} cost; needs ramp room at each end` },
	{ v: 'tunnel', label: 'Tunnel', title: `Bored at ${GRADE_SPECS.tunnel.elevation} m, ×${GRADE_SPECS.tunnel.costMultiplier} cost; needs ramp room at each end` },
];
const ZONES: { v: ZoneType; label: string }[] = [
	{ v: 'residential', label: 'Res. low' },
	{ v: 'residentialHigh', label: 'Res. high' },
	{ v: 'commercial', label: 'Commercial' },
	{ v: 'office', label: 'Office' },
	{ v: 'industrial', label: 'Industrial' },
	{ v: 'none', label: 'Dezone' },
];
const SERVICES: { v: BuildingKind; label: string }[] = [
	{ v: 'school', label: 'School' },
	{ v: 'leisure', label: 'Leisure' },
	{ v: 'park', label: 'Park' },
	{ v: 'serviceDepot', label: 'Service depot' },
	{ v: 'solar', label: 'Solar' },
	{ v: 'wind', label: 'Wind' },
	{ v: 'gas', label: 'Gas plant' },
];

function ToolOptions() {
	const ui = useCityUi(x => x);
	const { view } = useCity();
	const tool = ui.tool;
	if (tool === 'inspect') return null;

	let body: React.ReactNode = null;
	if (tool === 'road') {
		const spec = ROAD_SPECS[ui.road.roadClass];
		const setRoad = (patch: Partial<typeof ui.road>) => cityUi.set({ road: { ...ui.road, ...patch } });
		body = (
			<>
				<div className={s.field}>
					<span className={s.label}>Class</span>
					<Seg value={ui.road.roadClass} options={(Object.keys(ROAD_LABEL) as RoadClass[]).map(v => ({ v, label: ROAD_LABEL[v] }))}
						onChange={v => setRoad({ roadClass: v, lanes: Math.min(ROAD_SPECS[v].maxLanes, Math.max(ROAD_SPECS[v].defaultLanes, 1)) })} />
				</div>
				<div className={s.field}>
					<span className={s.label}>Lanes per direction</span>
					<Seg value={ui.road.lanes} options={Array.from({ length: spec.maxLanes }, (_, i) => ({ v: i + 1, label: String(i + 1) }))} onChange={v => setRoad({ lanes: v })} />
				</div>
				<label className={s.check}><input type="checkbox" checked={ui.road.oneWay} onChange={e => setRoad({ oneWay: e.target.checked })} /> One-way (direction drawn)</label>
				<div className={s.field}>
					<span className={s.label}>Grade</span>
					<Seg value={ui.road.grade} options={GRADE_OPTS} onChange={v => setRoad({ grade: v })} />
				</div>
				<div className={s.rows}>
					<span>Speed</span><span>{spec.defaultSpeedKmh} km/h</span>
					<span>Capacity</span><span>{spec.capacityPerLane * ui.road.lanes} veh/h/dir</span>
					<span>Cost at grade</span><span>{money(spec.costPerMetre * ui.road.lanes)}/m</span>
					<span>Walkable · zoning</span><span>{spec.walkable ? 'yes' : 'no'} · {spec.zoningAccess ? 'yes' : 'no'}</span>
				</div>
				<p className={s.hint}>Click to place points, double-click or <kbd>Enter</kbd> to build. <kbd>Backspace</kbd> removes a point, <kbd>Esc</kbd> cancels. Ends snap to roads; crossings become junctions at grade. Auto bridges canals at street level; Elevated and Tunnel need about 65–75 m of ramp on land at each end.</p>
			</>
		);
	} else if (tool === 'rail') {
		body = (
			<>
				<div className={s.field}>
					<span className={s.label}>Grade</span>
					<Seg value={ui.railGrade} options={GRADE_OPTS} onChange={v => cityUi.set({ railGrade: v })} />
				</div>
				<p className={s.hint}>Metro track can't cross roads at grade, so use tunnel or elevated. Max gradient 4%: ramps need room. Then add stations and a depot on the track. Press V for the underground view.</p>
			</>
		);
	} else if (tool === 'busStop' || tool === 'metroStation') {
		const m = tool === 'busStop' ? 'bus' : 'metro';
		body = <p className={s.hint}>{m === 'bus'
			? <>Click a road to place a stop ({money(TRANSIT_SPECS.bus.stopCost)}). Stops serve a 300 m walking catchment.</>
			: <>Click on metro track, or anywhere to place a station first and connect track to it later ({money(TRANSIT_SPECS.metro.stopCost)}). Stations serve a 500 m walking catchment. Press V for the underground view.</>}</p>;
	} else if (tool === 'depot') {
		body = <p className={s.hint}>Metro lines need a depot on connected track ({money(DEPOT_COST)}). Click on or next to metro track; press V to see tunnels.</p>;
	} else if (tool === 'line') {
		body = <LineDraftEditor onSave={() => void view.saveLine()} onNew={m => view.newLineDraft(m)} />;
	} else if (tool === 'zone') {
		body = (
			<>
				<div className={s.field}>
					<span className={s.label}>Zone</span>
					<Seg value={ui.zone} options={ZONES} onChange={v => cityUi.set({ zone: v })} />
				</div>
				<div className={s.field}>
					<span className={s.label}>Brush · {ui.brush} m</span>
					<input className={s.range} type="range" min={10} max={160} step={5} value={ui.brush} onChange={e => cityUi.set({ brush: Number(e.target.value) })} />
				</div>
				<p className={s.hint}>Drag to paint. Only parcels within 70 m of a ground-level road can be zoned. Buildings grow when there is demand and access.</p>
			</>
		);
	} else if (tool === 'service') {
		const k = KIND_SPECS[ui.service];
		body = (
			<>
				<div className={s.field}>
					<span className={s.label}>Building</span>
					<Seg value={ui.service} options={SERVICES} onChange={v => cityUi.set({ service: v })} />
				</div>
				<div className={s.rows}>
					<span>Cost</span><span>{money(k.cost)}</span>
					<span>Upkeep</span><span>{money(k.upkeepDay)}/day</span>
				</div>
			</>
		);
	} else if (tool === 'upgrade') {
		const u = ui.upgrade;
		const set = (patch: Partial<typeof u>) => cityUi.set({ upgrade: { ...u, ...patch } });
		body = (
			<>
				<div className={s.field}>
					<span className={s.label}>Class</span>
					<Seg value={u.roadClass} options={(Object.keys(ROAD_LABEL) as RoadClass[]).map(v => ({ v, label: ROAD_LABEL[v] }))} onChange={v => set({ roadClass: v, lanes: Math.min(u.lanes, ROAD_SPECS[v].maxLanes) })} />
				</div>
				<div className={s.field}>
					<span className={s.label}>Lanes per direction</span>
					<Seg value={u.lanes} options={Array.from({ length: ROAD_SPECS[u.roadClass].maxLanes }, (_, i) => ({ v: i + 1, label: String(i + 1) }))} onChange={v => set({ lanes: v })} />
				</div>
				<label className={s.check}><input type="checkbox" checked={u.busLane} onChange={e => set({ busLane: e.target.checked })} /> Bus lane (buses skip congestion, one fewer car lane)</label>
				<label className={s.check}><input type="checkbox" checked={u.oneWay} onChange={e => set({ oneWay: e.target.checked })} /> One-way</label>
				<p className={s.hint}>Click a road segment to apply. You pay the difference in construction cost.</p>
			</>
		);
	} else if (tool === 'bulldoze') {
		body = <p className={s.hint}>Click a segment, stop, depot or building to remove it. Demolishing a road under a bus line breaks the line until rerouted.</p>;
	} else if (tool === 'isochrone') {
		body = (
			<>
				<div className={s.field}>
					<span className={s.label}>Mode</span>
					<Seg value={ui.isoMode} options={[{ v: 'transit' as const, label: 'Walk + transit' }, { v: 'car' as const, label: 'Car' }]} onChange={v => cityUi.set({ isoMode: v })} />
				</div>
				<p className={s.hint}>Click anywhere to show 15 / 30 / 45 min reach under current congestion and service.</p>
			</>
		);
	}

	return (
		<div className={`${s.sheet} ${s.options}`}>
			{body}
		</div>
	);
}

function LineDraftEditor({ onSave, onNew }: { onSave: () => void; onNew: (m: 'bus' | 'metro') => void }) {
	const d = useCityUi(x => x.line);
	const { client } = useCity();
	if (!d) {
		return (
			<div className={s.field}>
				<button type="button" className={`${s.btn} ${s.btnLine}`} onClick={() => onNew('bus')}>New bus line</button>
				<button type="button" className={`${s.btn} ${s.btnLine}`} onClick={() => onNew('metro')}>New metro line</button>
			</div>
		);
	}
	const set = (patch: Partial<typeof d>) => cityUi.set({ line: { ...d, ...patch } });
	const spec = TRANSIT_SPECS[d.mode];
	const minStops = d.circular ? 3 : 2;
	return (
		<>
			<div className={s.field}>
				<span className={s.label}>{d.editing === null ? 'New' : 'Editing'} {d.mode} line</span>
				<div style={{ display: 'flex', gap: 8 }}>
					<input className={s.input} value={d.name} onChange={e => set({ name: e.target.value })} aria-label="Line name" />
					<input className={s.swatchInput} type="color" value={d.color} onChange={e => set({ color: e.target.value })} aria-label="Line colour" />
				</div>
			</div>
			{d.editing === null && (
				<Seg value={d.mode} options={[{ v: 'bus' as const, label: 'Bus' }, { v: 'metro' as const, label: 'Metro' }]} onChange={v => set({ mode: v, stops: [] })} />
			)}
			<div className={s.field}>
				<span className={s.label}>Stops · {d.stops.length}</span>
				{d.stops.length === 0
					? <p className={s.hint}>Click {d.mode === 'bus' ? 'bus stops' : 'metro stations'} on the map in order. Click the last one again to undo.</p>
					: <ol className={s.stopList}>{d.stops.map((id, i) => <li key={`${id}-${i}`}>{client.network.nodes[id]?.stopName || `#${id}`}</li>)}</ol>}
			</div>
			<label className={s.check}><input type="checkbox" checked={d.circular} onChange={e => set({ circular: e.target.checked })} /> Loop (last stop returns to first)</label>
			<div className={s.field}>
				<span className={s.label}>Vehicles · {d.vehicles} × {spec.vehicleCapacity} pax</span>
				<input className={s.range} type="range" min={1} max={d.mode === 'bus' ? 30 : 16} value={d.vehicles} onChange={e => set({ vehicles: Number(e.target.value) })} />
				<span className={s.muted}>{money(spec.vehicleCost)} each · {money(spec.vehicleUpkeepDay)}/day each</span>
			</div>
			<div style={{ display: 'flex', gap: 8 }}>
				<button type="button" className={`${s.btn} ${s.btnPrimary}`} disabled={d.stops.length < minStops} onClick={onSave}>
					{d.editing === null ? 'Open line' : 'Apply changes'}
				</button>
				<button type="button" className={s.btn} onClick={() => cityUi.set({ line: null })}>Discard</button>
			</div>
		</>
	);
}
