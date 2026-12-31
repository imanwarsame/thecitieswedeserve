import { X, RotateCcw, RotateCw, Compass, TrainFrontTunnel } from 'lucide-react';
import { cityUi, useCityUi } from '../../city/store';
import type { NetworkOverlay } from '../../rendering/city/NetworkRenderer';
import type { ParcelLayer } from '../../rendering/city/ParcelOverlay';
import { ISO_BAND_HEX, LOAD_BAND_HEX } from '../../rendering/city/ParcelOverlay';
import { useEngine } from '../hooks/useEngine';
import s from './hud.module.css';

/**
 * Map layers. Exactly one layer (or none) shows at a time. The list lives in
 * the right-hand column like every other sheet; whatever is on gets a legend
 * chip bottom-left with an ✕, so it is always obvious what is showing and how
 * to turn it off.
 */
interface LayerDef {
	id: string;
	group: 'Supply' | 'Movement' | 'Land' | 'Access';
	label: string;
	about: string;
	net?: NetworkOverlay;
	land?: ParcelLayer;
	lo: string;
	hi: string;
	ramp: string;
}

const HEAT = 'linear-gradient(90deg, #e8e2d6, #d39a3a, #c8102e)';
const GOOD = 'linear-gradient(90deg, #ece7de, #7fa9a0, #1f5e63)';

const LAYERS: LayerDef[] = [
	{ id: 'power', group: 'Supply', land: 'power', label: 'Electricity districts', about: 'Which streets each substation feeds, and how close it is to its limit.', lo: '', hi: '', ramp: '' },
	{ id: 'water', group: 'Supply', land: 'water', label: 'Water districts', about: 'Which streets each pumping station serves, and how close it is to its limit.', lo: '', hi: '', ramp: '' },
	{ id: 'volume', group: 'Movement', net: 'volume', label: 'Car traffic', about: 'Cars per hour on each road. Wider, redder lines carry more traffic.', lo: 'few cars', hi: 'busiest', ramp: HEAT },
	{ id: 'vc', group: 'Movement', net: 'vc', label: 'Congestion', about: 'Traffic as a share of road capacity. Red roads are jammed and slow everyone down.', lo: 'free flow', hi: 'at capacity', ramp: HEAT },
	{ id: 'walk', group: 'Movement', net: 'walk', label: 'Pedestrians', about: 'People walking per hour, including walks to and from stops.', lo: 'quiet', hi: 'busiest', ramp: HEAT },
	{ id: 'ridership', group: 'Movement', net: 'ridership', label: 'Transit load', about: 'How full each bus and metro line is between stops.', lo: 'empty', hi: 'full', ramp: HEAT },
	{ id: 'free', group: 'Land', land: 'free', label: 'Open land', about: 'Where new buildings fit. Parks and existing buildings are left out.', lo: '', hi: '', ramp: '' },
	{ id: 'zones', group: 'Land', land: 'zones', label: 'Zoning', about: 'What each parcel is zoned for. Faint white parcels can be zoned (they are near a street).', lo: '', hi: '', ramp: '' },
	{ id: 'landValue', group: 'Land', land: 'landValue', label: 'Land value', about: 'Rises with access to jobs, stations and parks; falls with noise and pollution.', lo: 'low', hi: 'high', ramp: GOOD },
	{ id: 'access', group: 'Access', land: 'access', label: 'Jobs by transit', about: 'How many jobs people can reach within 30 minutes by walking and transit.', lo: 'few jobs', hi: 'most jobs', ramp: GOOD },
	{ id: 'carAccess', group: 'Access', land: 'carAccess', label: 'Jobs by car', about: 'How many jobs people can reach within 30 minutes by car, with current congestion.', lo: 'few jobs', hi: 'most jobs', ramp: GOOD },
];

const ISO_RAMP = `linear-gradient(90deg, ${ISO_BAND_HEX[0]} 0 33%, ${ISO_BAND_HEX[1]} 33% 66%, ${ISO_BAND_HEX[2]} 66%)`;
const ZONE_SWATCHES: [string, string][] = [['Res. low', '#9fbf8f'], ['Res. high', '#6f9a63'], ['Shops', '#7f9fc4'], ['Office', '#a59ac4'], ['Industry', '#c9a66b']];

function useActiveLayer(): LayerDef | 'isochrone' | null {
	const net = useCityUi(x => x.netOverlay);
	const land = useCityUi(x => x.parcelLayer);
	if (land === 'isochrone') return 'isochrone';
	return LAYERS.find(l => (l.net && l.net === net) || (l.land && l.land === land)) ?? null;
}

/** Right-column sheet listing the layers. */
export function LayersPanel() {
	const active = useActiveLayer();
	const agents = useCityUi(x => x.showAgents);
	const activeId = active === 'isochrone' ? 'isochrone' : active?.id ?? 'none';
	const groups = ['Supply', 'Movement', 'Land', 'Access'] as const;
	return (
		<aside className={`${s.sheet} ${s.ticked} ${s.right}`} aria-label="Map layers">
			<div className={s.sheetHead}>
				<h2 className={s.heading}>Map layers</h2>
				<button type="button" className={s.close} onClick={() => cityUi.set({ panel: 'none' })} aria-label="Close"><X size={14} /></button>
			</div>
			<div className={s.sheetBody} role="radiogroup" aria-label="Map layer">
				<button type="button" role="radio" aria-checked={activeId === 'none'} className={`${s.layerRow} ${activeId === 'none' ? s.layerOn : ''}`} onClick={() => cityUi.setLayer(null)}>
					<span className={s.layerName}>No layer</span>
					<span className={s.layerAbout}>Just the city.</span>
				</button>
				{groups.map(g => (
					<div key={g} className={s.field}>
						<span className={s.label}>{g}</span>
						{LAYERS.filter(l => l.group === g).map(l => (
							<button key={l.id} type="button" role="radio" aria-checked={activeId === l.id}
								className={`${s.layerRow} ${activeId === l.id ? s.layerOn : ''}`}
								onClick={() => cityUi.setLayer(activeId === l.id ? null : { net: l.net, land: l.land })}>
								<span className={s.layerName}>{l.label}</span>
								<span className={s.layerAbout}>{l.about}</span>
							</button>
						))}
					</div>
				))}
				<p className={s.hint}>For travel times from a particular spot, use Reach at the bottom.</p>
				<hr className={s.rule} />
				<label className={s.check}><input type="checkbox" checked={agents} onChange={e => cityUi.set({ showAgents: e.target.checked })} /> Show travellers (cars, people, buses)</label>
			</div>
		</aside>
	);
}

/** Bottom-left chip: what the map is showing, how to read it, and an ✕ to turn it off. */
export function LayerLegend() {
	const active = useActiveLayer();
	const tool = useCityUi(x => x.tool);
	const isoMode = useCityUi(x => x.isoMode);
	if (!active) return null;
	const off = () => {
		if (active === 'isochrone') cityUi.set({ tool: 'inspect' });
		else cityUi.setLayer(null);
	};
	let title: string, body: React.ReactNode;
	if (active === 'isochrone') {
		title = `Travel time · ${isoMode === 'transit' ? 'walk + transit' : 'car'}`;
		body = tool === 'isochrone'
			? <><div className={s.rampBar} style={{ background: ISO_RAMP }} /><div className={s.legendScale}><span>≤ 15 min</span><span>≤ 30</span><span>≤ 45</span></div><span className={s.viewHint}>Click another spot to compare. Uncoloured areas are over 45 min away.</span></>
			: null;
	} else if (active.id === 'free') {
		title = active.label;
		body = <div className={s.legend}><span><span className={s.swatch} style={{ background: '#4f9d5b' }} />Can be built on</span></div>;
	} else if (active.id === 'power' || active.id === 'water') {
		title = active.label;
		body = <div className={s.legend}>{([['ok', 'Under 90%'], ['high', '90 to 100%'], ['over', 'Overloaded'], ['off', 'Cut off now']] as const).map(([k, n]) => <span key={k}><span className={s.swatch} style={{ background: LOAD_BAND_HEX[k] }} />{n}</span>)}</div>;
	} else if (active.id === 'zones') {
		title = active.label;
		body = <div className={s.legend}>{ZONE_SWATCHES.map(([n, c]) => <span key={n}><span className={s.swatch} style={{ background: c }} />{n}</span>)}</div>;
	} else {
		title = active.label;
		body = <><div className={s.rampBar} style={{ background: active.ramp }} /><div className={s.legendScale}><span>{active.lo}</span><span>{active.hi}</span></div></>;
	}
	return (
		<div className={`${s.sheet} ${s.legendChip}`} role="status" aria-label={`Showing ${title}`}>
			<div className={s.legendHead}>
				<span className={s.label}>Showing</span>
				<strong>{title}</strong>
				<button type="button" className={s.close} onClick={off} aria-label={`Turn off ${title}`} title="Turn off"><X size={13} /></button>
			</div>
			{body}
		</div>
	);
}

/** Bottom-right: rotate / reset the view. */
export function ViewControls() {
	const cam = useEngine().getCameraController();
	const under = useCityUi(x => x.underground);
	return (
		<div className={`${s.sheet} ${s.viewControls}`} role="group" aria-label="View">
			<button type="button" className={`${s.btn} ${under ? s.btnActive : ''}`} aria-pressed={under}
				title="Underground view (V): fade the surface to see tunnels, stations and depots"
				onClick={() => cityUi.set({ underground: !under })}>
				<TrainFrontTunnel size={16} aria-label="Underground view" />
			</button>
			<span className={s.viewSep} aria-hidden="true" />
			<button type="button" className={s.btn} title="Rotate left  [" aria-label="Rotate view left" onClick={() => cam.rotateBy(Math.PI / 4)}><RotateCcw size={15} /></button>
			<button type="button" className={s.btn} title="Reset the view. Right-drag turns and tilts, WASD or middle-drag moves, the wheel zooms" aria-label="Reset view" onClick={() => cam.resetRotation()}><Compass size={15} /></button>
			<button type="button" className={s.btn} title="Rotate right  ]" aria-label="Rotate view right" onClick={() => cam.rotateBy(-Math.PI / 4)}><RotateCw size={15} /></button>
			<span className={s.viewSep} aria-hidden="true" />
			<a className={s.viewHint} href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OSM</a>
		</div>
	);
}
