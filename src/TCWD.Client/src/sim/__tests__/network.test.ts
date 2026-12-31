import { describe, it, expect } from 'vitest';
import { makeCity, makeWorld, makeRoadPolygons } from './fixture';
import { createNetwork, NetworkIndex, componentOf } from '../network/Network';
import { buildBaselineRoads } from '../network/baseline';
import { planPath, applyPlan, type PathRequest } from '../network/planner';
import { WorldIndex } from '../world';

const road = (points: { x: number; z: number }[], extra: Partial<PathRequest> = {}): PathRequest => ({
	kind: 'road', points, roadClass: 'arterial', lanes: 2, oneWay: false, grade: 'auto', ...extra,
});

describe('baseline road import', () => {
	it('turns street polygons into one connected graph per river bank', () => {
		const net = createNetwork();
		const r = buildBaselineRoads(net, makeRoadPolygons());
		expect(r.segments).toBeGreaterThan(40);
		const index = new NetworkIndex(net);
		const west = index.nearestNode({ x: -700, z: -400 }, 15)!;
		const east = index.nearestNode({ x: 700, z: 400 }, 15)!;
		expect(west).toBeTruthy();
		expect(east).toBeTruthy();
		const comp = componentOf(net, index, west.id, 'road');
		expect(comp.has(east.id)).toBe(false); // river separates the banks
		const nw = index.nearestNode({ x: -100, z: 400 }, 15)!;
		expect(comp.has(nw.id)).toBe(true);
	});
});

describe('road planner', () => {
	const setup = () => {
		const net = createNetwork();
		buildBaselineRoads(net, makeRoadPolygons());
		return { net, index: new NetworkIndex(net), world: new WorldIndex(makeWorld()) };
	};

	it('auto grade crosses water on a low quay-level bridge between land segments', () => {
		const { net, index, world } = setup();
		const plan = planPath(net, index, world, road([{ x: -300, z: 0 }, { x: 300, z: 0 }]));
		expect(plan.errors).toEqual([]);
		const grades = plan.segments.map(s => s.grade);
		expect(grades).toContain('bridge');
		expect(grades[0]).not.toBe('bridge');
		// Every piece over water is a bridge; pieces on land are not.
		for (const sg of plan.segments) {
			const a = plan.points[sg.from].p, b = plan.points[sg.to].p;
			if (world.isWater({ x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 })) expect(sg.grade).toBe('bridge');
		}
		for (let i = 1; i < plan.points.length; i++) {
			const a = plan.points[i - 1], b = plan.points[i];
			const run = Math.hypot(b.p.x - a.p.x, b.p.z - a.p.z);
			expect(Math.abs(b.y - a.y) / run).toBeLessThanOrEqual(0.0801);
		}
		// bridge costs more per metre than ground
		const bridge = plan.segments.find(s => s.grade === 'bridge')!;
		const ground = plan.segments.find(s => s.grade === 'ground')!;
		expect(bridge.cost / bridge.length).toBeGreaterThan(ground.cost / ground.length * 3);
	});

	it('connects both banks once the bridge is built', () => {
		const { net, index, world } = setup();
		const plan = planPath(net, index, world, road([{ x: -300, z: 0 }, { x: 300, z: 0 }]));
		applyPlan(net, plan);
		const idx2 = new NetworkIndex(net);
		const west = idx2.nearestNode({ x: -700, z: -400 }, 15)!;
		const east = idx2.nearestNode({ x: 700, z: 400 }, 15)!;
		expect(componentOf(net, idx2, west.id, 'road').has(east.id)).toBe(true);
	});

	it('auto bridges a canal even when quay roads run along both banks (junctions, no clearance errors)', () => {
		const { net, index, world } = setup();
		// Quay roads along the river banks at x = ±60, then cross between them.
		for (const x of [-60, 60]) expect(planPath(net, index, world, road([{ x, z: -380 }, { x, z: 380 }], { roadClass: 'local', lanes: 1 })).ok).toBe(true);
		for (const x of [-60, 60]) applyPlan(net, planPath(net, index, world, road([{ x, z: -380 }, { x, z: 380 }], { roadClass: 'local', lanes: 1 })));
		const idx2 = new NetworkIndex(net);
		const plan = planPath(net, idx2, world, road([{ x: -200, z: 100 }, { x: 200, z: 100 }]));
		expect(plan.errors).toEqual([]);
		expect(plan.junctions).toBe(4); // both quay roads plus the street grid at x = ±100
		expect(plan.segments.some(s => s.grade === 'bridge')).toBe(true);
	});

	it('an elevated road crosses the river: water under the ramps is respected', () => {
		const { net, index, world } = setup();
		const plan = planPath(net, index, world, road([{ x: -200, z: 100 }, { x: 200, z: 100 }], { grade: 'elevated' }));
		expect(plan.errors).toEqual([]);
		for (const p of plan.profile) if (world.isWater(p.p)) expect(p.y).toBeGreaterThanOrEqual(4.5);
		expect(plan.segments.some(s => s.grade === 'bridge' || s.grade === 'elevated')).toBe(true);
	});

	it('a road tunnel goes under the river deep enough and clears the streets it passes under', () => {
		const { net, index, world } = setup();
		const plan = planPath(net, index, world, road([{ x: -400, z: 100 }, { x: 400, z: 100 }], { grade: 'tunnel' }));
		expect(plan.errors).toEqual([]);
		for (const p of plan.profile) if (world.isWater(p.p)) expect(p.y).toBeLessThanOrEqual(-6);
		expect(plan.segments.some(s => s.grade === 'tunnel')).toBe(true);
		expect(plan.junctions).toBe(0);
	});

	it('explains how far back to start when a viaduct begins right at the bank', () => {
		const { net, index, world } = setup();
		const plan = planPath(net, index, world, road([{ x: -75, z: 100 }, { x: 260, z: 100 }], { grade: 'elevated' }));
		expect(plan.ok).toBe(false);
		expect(plan.errors.join(' ')).toMatch(/start about \d+ m back from the water/);
	});

	it('rejects a ground-grade road over water', () => {
		const { net, index, world } = setup();
		const plan = planPath(net, index, world, road([{ x: -300, z: 0 }, { x: 300, z: 0 }], { grade: 'ground' }));
		expect(plan.ok).toBe(false);
		expect(plan.errors.join(' ')).toMatch(/water/i);
	});

	it('rejects a viaduct whose approach is too short for the gradient', () => {
		const { net, index, world } = setup();
		const plan = planPath(net, index, world, road([{ x: -70, z: 100 }, { x: 70, z: 100 }], { grade: 'elevated' }));
		expect(plan.ok).toBe(false);
	});

	it('splits crossing ground roads into a junction', () => {
		const { net, index, world } = setup();
		const plan = planPath(net, index, world, road([{ x: -600, z: -300 }, { x: -600, z: 300 }], { roadClass: 'local', lanes: 1 }));
		expect(plan.ok).toBe(true);
		expect(plan.junctions).toBeGreaterThanOrEqual(2); // crosses z=-200, 0, 200
		const before = net.segments.filter(Boolean).length;
		applyPlan(net, plan);
		const after = new NetworkIndex(net);
		const j = after.nearestNode({ x: -600, z: 0 }, 2)!;
		expect(j).toBeTruthy();
		expect(after.segmentsAt(j.id).length).toBe(4);
		expect(net.segments.filter(Boolean).length).toBeGreaterThan(before);
	});

	it('grade-separates a tunnel from the roads above (no junctions)', () => {
		const { net, index, world } = setup();
		const plan = planPath(net, index, world, { ...road([{ x: -650, z: -400 }, { x: -650, z: 400 }]), grade: 'tunnel' });
		expect(plan.errors).toEqual([]);
		expect(plan.junctions).toBe(0);
		expect(plan.segments.some(s => s.grade === 'tunnel')).toBe(true);
	});

	it('refuses metro track crossing a road at grade', () => {
		const { net, index, world } = setup();
		const plan = planPath(net, index, world, { kind: 'rail', points: [{ x: -650, z: -300 }, { x: -650, z: 300 }], roadClass: 'local', lanes: 1, oneWay: false, grade: 'ground' });
		expect(plan.ok).toBe(false);
	});

	it('metro tunnel runs underground end to end: short spans under streets and water need no ramps', () => {
		const { net, index, world } = setup();
		const rail = (points: { x: number; z: number }[]): PathRequest => ({ kind: 'rail', points, roadClass: 'local', lanes: 1, oneWay: false, grade: 'tunnel' });
		for (const pts of [[{ x: -150, z: -80 }, { x: 150, z: -80 }], [{ x: -60, z: 40 }, { x: 60, z: 40 }]]) {
			const plan = planPath(net, index, world, rail(pts));
			expect(plan.errors).toEqual([]);
			expect(plan.junctions).toBe(0);
			expect(plan.segments.every(seg => seg.grade === 'tunnel')).toBe(true);
		}
	});
});

describe('metro stations', () => {
	it('can be placed before any track, and new tunnel track snaps to them', () => {
		const sim = makeCity(5);
		sim.state.economy.cash = 1e9; // this is about geometry, not money
		const a = sim.apply({ type: 'placeStop', mode: 'metro', at: { x: -300, z: -250 } });
		const b = sim.apply({ type: 'placeStop', mode: 'metro', at: { x: 300, z: -250 } });
		expect(a.ok && b.ok).toBe(true);
		const r = sim.apply({ type: 'buildPath', req: { kind: 'rail', points: [{ x: -300, z: -250 }, { x: 300, z: -250 }], roadClass: 'local', lanes: 1, oneWay: false, grade: 'tunnel' } });
		expect(r.error).toBeUndefined();
		const sa = sim.state.network.nodes[a.created![0]]!, sb = sim.state.network.nodes[b.created![0]]!;
		expect(sa.stop).toBe('metro');
		expect(sim.net.segmentsAt(sa.id).length + sim.net.segmentsAt(sb.id).length).toBeGreaterThanOrEqual(2);
	});

	it('a depot can be placed anywhere along tunnel track, splitting it', () => {
		const sim = makeCity(5);
		const r = sim.apply({ type: 'buildPath', req: { kind: 'rail', points: [{ x: -300, z: -250 }, { x: 300, z: -250 }], roadClass: 'local', lanes: 1, oneWay: false, grade: 'tunnel' } });
		expect(r.error).toBeUndefined();
		const d = sim.apply({ type: 'placeDepot', at: { x: 13, z: -244 } });
		expect(d.error).toBeUndefined();
		const n = sim.state.network.nodes[d.created![0]]!;
		expect(n.depot).toBe(true);
		expect(sim.net.segmentsAt(n.id).length).toBe(2);
	});
});

describe('city creation', () => {
	it('builds network, buildings, population and accessibility', () => {
		const sim = makeCity();
		const st = sim.state;
		expect(st.buildings.filter(Boolean).length).toBeGreaterThan(20);
		expect(st.persons.filter(Boolean).length).toBeGreaterThan(100);
		expect(st.telemetry.accessSamples.length).toBeGreaterThan(5);
		// all residential baseline buildings have street access
		for (const b of st.buildings) if (b && b.kind === 'residential') expect(sim.access.has(b.id)).toBe(true);
	});
});
