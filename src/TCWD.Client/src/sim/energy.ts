import type { Simulation } from './Simulation';
import type { BuildingKind } from './core/types';
import { ENERGY, KIND_SPECS } from './config';

/**
 * Hourly electricity balance: building demand by kind-specific daily profile,
 * metro traction, then renewables → gas → imports. Feeds CO₂ and renewable
 * share into telemetry.
 */
const PROFILES: Partial<Record<BuildingKind, number[]>> = {
	residential: [0.3, 0.2, 0.2, 0.2, 0.2, 0.3, 0.5, 0.8, 0.7, 0.5, 0.4, 0.4, 0.5, 0.5, 0.4, 0.5, 0.6, 0.8, 1.0, 0.9, 0.8, 0.6, 0.5, 0.4],
	office: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.15, 0.3, 0.7, 1, 1, 1, 0.9, 1, 1, 1, 0.9, 0.6, 0.3, 0.15, 0.1, 0.1, 0.1, 0.1],
	commercial: [0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.1, 0.2, 0.5, 0.7, 0.9, 1, 1, 1, 1, 0.9, 0.9, 0.8, 0.7, 0.5, 0.3, 0.15, 0.1, 0.05],
	industrial: [0.6, 0.6, 0.6, 0.6, 0.6, 0.7, 0.9, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0.9, 0.8, 0.7, 0.7, 0.6, 0.6, 0.6],
	school: [0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.1, 0.3, 0.8, 1, 1, 1, 0.9, 1, 1, 0.8, 0.3, 0.1, 0.05, 0.05, 0.05, 0.05, 0.05, 0.05],
	leisure: [0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.1, 0.2, 0.3, 0.5, 0.6, 0.7, 0.7, 0.8, 0.9, 1, 1, 1, 0.9, 0.8, 0.6, 0.3, 0.1],
};

function profileSum(p: number[]): number {
	return p.reduce((a, b) => a + b, 0);
}

export function energyHour(sim: Simulation): void {
	const st = sim.state;
	const hour = Math.floor(sim.minuteOfDay / 60);
	let demandMWh = 0;
	let solarMW = 0, windMW = 0, gasMW = 0;

	for (const b of st.buildings) {
		if (!b || b.abandoned) continue;
		switch (b.kind) {
			case 'solar': solarMW += ENERGY.solarMW; continue;
			case 'wind': windMW += ENERGY.windMW; continue;
			case 'gas': gasMW += ENERGY.gasMW; continue;
			case 'dataCentre': demandMWh += ENERGY.dataCentreMW; continue;
		}
		const prof = PROFILES[b.kind];
		const perDay = KIND_SPECS[b.kind].energyKWhPerCapDay * Math.max(0, b.capacity);
		if (!prof || perDay <= 0) continue;
		demandMWh += (perDay * prof[hour]) / profileSum(prof) / 1000;
	}

	// Metro traction: trains running this hour × route length
	for (const p of sim.patterns.values()) {
		if (!p.valid || p.mode !== 'metro' || !isFinite(p.headwayMin)) continue;
		const trainKm = (60 / p.headwayMin) * (p.lengthM / 1000);
		demandMWh += (trainKm * ENERGY.metroKWhPerTrainKm) / 1000;
	}

	// Supply stack
	const sun = Math.max(0, Math.sin(((hour - 6) / 12) * Math.PI));
	const solar = solarMW * sun;
	const wind = windMW * (0.25 + 0.2 * Math.sin((sim.day * 0.9 + hour / 5) % (Math.PI * 2)) + 0.1);
	const renewable = Math.min(demandMWh, solar + wind);
	const gas = Math.min(gasMW, Math.max(0, demandMWh - renewable));
	const imports = Math.max(0, demandMWh - renewable - gas);

	const sample = st.telemetry.current;
	sample.energyDemandMWh += demandMWh;
	sample.energySupplyMWh += renewable;
	sample.co2Kg += (gas * ENERGY.gasCO2tPerMWh + imports * ENERGY.importCO2tPerMWh) * 1000;
	// Electricity is bought by households and firms, not the city: energy is
	// tracked for CO₂ and renewable share only. City-owned plants cost upkeep
	// through the services budget.
}
