import { describe, it, expect, beforeAll } from 'vitest';
import cityJson from '../../../public/cities/copenhagen.json?raw';
import { buildGrid } from '../../grid/GridBuilder';
import { cityInitFromFile } from '../../city/worldImport';
import type { CityFile } from '../../city/cityFile';
import { createCity } from '../create';
import type { Simulation } from '../Simulation';

/** The shipped real-city file founds a working city: streets, water, buildings, metro. */
describe('real city file (Copenhagen)', () => {
	let file: CityFile;
	let sim: Simulation;

	beforeAll(() => {
		file = JSON.parse(cityJson) as CityFile;
		const grid = buildGrid();
		sim = createCity(cityInitFromFile(file, grid, 'Copenhagen', 7));
	}, 120_000);

	it('has the harbour and lakes as water parcels', () => {
		const water = sim.state.world.parcels.filter(p => p.water).length;
		expect(water / sim.state.world.parcels.length).toBeGreaterThan(0.05);
		expect(water / sim.state.world.parcels.length).toBeLessThan(0.3);
	});

	it('founds homes and jobs from real footprints', () => {
		const cap = (kind: string) => sim.state.buildings.reduce((s, b) => s + (b && b.kind === kind ? b.capacity : 0), 0);
		expect(cap('residential')).toBeGreaterThan(100_000);
		expect(cap('office') + cap('commercial')).toBeGreaterThan(50_000);
		expect(sim.state.persons.length).toBeGreaterThan(1000);
	});

	it('builds the street network from OSM centrelines', () => {
		const roads = sim.state.network.segments.filter(s => s && s.kind === 'road');
		expect(roads.length).toBeGreaterThan(2000);
	});

	it('starts with the metro and S-train running', () => {
		expect(sim.state.lines.length).toBe(file.lines.length);
		for (const l of sim.state.lines) {
			const p = sim.patterns.get(l!.id);
			expect(p?.valid, `${l!.name}: ${p?.errors.join('; ')}`).toBe(true);
			expect(l!.vehicles).toBeGreaterThanOrEqual(2);
		}
		expect(sim.state.lines.map(l => l!.name)).toContain('M1/M2');
	});
});
