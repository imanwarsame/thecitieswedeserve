import type { Building } from '../state';
import type { Simulation } from '../Simulation';
import { HOUSING, KIND_SPECS, POWER } from '../config';
import { addNews } from '../game/events';

/** What a plant or building adds, in words the player can weigh up. */
export function effectText(b: Pick<Building, 'kind' | 'rating' | 'capacity' | 'homes'>): string {
	const n = (v: number) => (v >= 10 ? Math.round(v).toLocaleString('en-GB') : (Math.round(v * 10) / 10).toString());
	switch (b.kind) {
		case 'wind': return `up to ${n(b.rating)} MW when the wind blows`;
		case 'solar': return `up to ${n(b.rating)} MW at midday`;
		case 'gas': return `${n(b.rating)} MW whenever it is needed`;
		case 'battery': return `stores ${n(b.rating)} MWh and gives back ${POWER.batteryMW} MW at the peak`;
		case 'substation': return `${n(b.rating)} MW for the streets around it`;
		case 'waterworks': case 'desalination': return `${n(b.rating)} million litres a day`;
		case 'waterTower': return `stores ${n(b.rating)} million litres for busy hours`;
		case 'pumpStation': return `${n(b.rating * 24)} million litres a day for the streets around it`;
		case 'residential': return b.homes ? `${b.homes} homes for ${n(b.capacity)} people` : `room for ${n(b.capacity)} people`;
		case 'school': return `${n(b.capacity)} school places`;
		default: return KIND_SPECS[b.kind].visitorsPerCapDay ? 'open to visitors' : 'open';
	}
}

export const BUILDING_NAME: Partial<Record<Building['kind'], string>> = {
	wind: 'Wind turbine', solar: 'Rooftop solar', gas: 'Gas power station', battery: 'Battery site', substation: 'Substation',
	waterworks: 'Waterworks', desalination: 'Desalination plant', waterTower: 'Water tower', pumpStation: 'Pumping station',
	school: 'School', leisure: 'Leisure centre', park: 'Park', serviceDepot: 'Street services depot',
};

export function buildingTitle(b: Pick<Building, 'kind' | 'homes' | 'floors'>): string {
	if (b.kind === 'residential') {
		const h = Object.values(HOUSING).find(x => x.homes === b.homes);
		return h?.name ?? 'Homes';
	}
	return BUILDING_NAME[b.kind] ?? b.kind;
}

/** Top of the hour: whatever finished building since the last check opens. Returns true if anything did. */
export function openBuildings(sim: Simulation): boolean {
	const st = sim.state;
	let opened = false;
	for (const b of st.buildings) {
		if (!b || b.openAt <= st.tick - 60 || b.openAt > st.tick || b.openAt === 0) continue;
		opened = true;
		if (b.origin === 'placed') addNews(sim, 'good', `${buildingTitle(b)} opened`, `Adds ${effectText(b)}.`, { x: b.x, z: b.z });
	}
	if (opened) sim.markBuildingsDirty();
	return opened;
}
