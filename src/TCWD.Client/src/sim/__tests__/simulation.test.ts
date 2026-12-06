import { describe, it, expect } from 'vitest';
import { makeCity } from './fixture';
import { Simulation } from '../Simulation';
import { deserialize, stateFingerprint } from '../serialize';
import { restore } from '../restore';
import { MINUTES_PER_DAY } from '../core/types';
import type { Simulation as Sim } from '../Simulation';
import type { PersonState } from '../state';

const bridgeCmd = { type: 'buildPath' as const, req: { kind: 'road' as const, points: [{ x: -300, z: 0 }, { x: 300, z: 0 }], roadClass: 'arterial' as const, lanes: 2, oneWay: false, grade: 'auto' as const } };

function stopAt(sim: Sim, mode: 'bus' | 'metro', x: number, z: number): number {
	const r = sim.apply({ type: 'placeStop', mode, at: { x, z } });
	expect(r.error).toBeUndefined();
	return r.created![0];
}

function cloneState<T>(x: T): T {
	return JSON.parse(JSON.stringify(x)) as T;
}

describe('fixed-step determinism & save/load', () => {
	it('a save/load round trip continues identically', () => {
		const a = makeCity(11);
		a.apply(bridgeCmd);
		const b = new Simulation(deserialize(cloneState(a.state)));
		a.stepN(MINUTES_PER_DAY + 300);
		b.stepN(MINUTES_PER_DAY + 300);
		expect(stateFingerprint(b.state)).toBe(stateFingerprint(a.state));

		// Save mid-run, reload, continue
		const c = new Simulation(deserialize(cloneState(a.state)));
		a.stepN(600);
		c.stepN(600);
		expect(stateFingerprint(c.state)).toBe(stateFingerprint(a.state));
	});

	it('snapshot + change log replay restores edits made after the last save', () => {
		const live = makeCity(13);
		live.stepN(120);
		const snapshot = cloneState(live.state); // autosave at lastCommandSeq 0
		const log = [
			{ seq: 1, cmd: bridgeCmd },
			{ seq: 2, cmd: { type: 'zone' as const, parcels: [0, 1, 2], zone: 'commercial' as const } },
			{ seq: 3, cmd: { type: 'placeStop' as const, mode: 'bus' as const, at: { x: -300, z: 200 } } },
		];
		for (const l of log) {
			live.apply(l.cmd);
			live.state.lastCommandSeq = l.seq;
		}
		const { sim: restored } = restore(snapshot, log);
		expect(stateFingerprint(restored.state)).toBe(stateFingerprint(live.state));

		// A later snapshot already contains seq 1–3: replaying the full log again is a no-op.
		const again = restore(cloneState(restored.state), log);
		expect(again.applied + again.failed).toBe(0);
		expect(stateFingerprint(again.sim.state)).toBe(stateFingerprint(live.state));
	});

	it('rejects saves from a newer version', () => {
		const a = makeCity(3);
		const raw = cloneState(a.state);
		raw.version = 999;
		expect(() => deserialize(raw)).toThrow(/newer/);
	});
});

describe('infrastructure changes movement', () => {
	it('a bridge connects homes to jobs: commuting starts and cars cross the river', () => {
		const sim = makeCity(5);
		sim.stepN(MINUTES_PER_DAY); // day 1 without bridge
		const before = sim.state.telemetry.lastSummary!;
		const crossBefore = sim.state.persons.filter(p => p && p.work >= 0 && sim.state.buildings[p.work]!.x > 0).length;
		expect(crossBefore).toBe(0); // east-bank jobs unreachable

		const r = sim.apply(bridgeCmd);
		expect(r.ok).toBe(true);
		expect(r.impactId).toBeGreaterThan(0);
		sim.stepN(MINUTES_PER_DAY * 2);
		const crossAfter = sim.state.persons.filter(p => p && p.work >= 0 && sim.state.buildings[p.work]!.x > 0).length;
		expect(crossAfter).toBeGreaterThan(10);

		// Traffic on the bridge segments
		const bridgeSegs = sim.state.network.segments.filter(s => s && s.grade === 'bridge');
		expect(bridgeSegs.length).toBeGreaterThan(0);
		const vol = bridgeSegs.reduce((acc, s) => acc + sim.state.flows.volAB[s!.id] + sim.state.flows.volBA[s!.id], 0);
		expect(vol).toBeGreaterThan(0);

		const after = sim.state.telemetry.lastSummary!;
		expect(after.employed).toBeGreaterThan(before.employed);

		// Impact report finished with before/after
		const rep = sim.state.telemetry.impacts.find(i => i.id === r.impactId)!;
		expect(rep.status).toBe('done');
		expect(rep.after!.catchment.jobs30).toBeGreaterThan(rep.before.catchment.jobs30);
	});
});

describe('transit lines', () => {
	it('validates metro lines: depot required, connected track required', () => {
		const sim = makeCity(9);
		sim.state.economy.cash = 20_000_000;
		// Tunnel metro under the river from west to east bank
		const track = sim.apply({ type: 'buildPath', req: { kind: 'rail', points: [{ x: -650, z: 100 }, { x: 650, z: 100 }], roadClass: 'local', lanes: 1, oneWay: false, grade: 'tunnel' } });
		expect(track.error).toBeUndefined();
		const s1 = stopAt(sim, 'metro', -500, 100);
		const s2 = stopAt(sim, 'metro', 0, 100);
		const s3 = stopAt(sim, 'metro', 450, 100);
		const line = sim.apply({ type: 'createLine', mode: 'metro', name: 'M1', color: '#c8102e', stops: [s1, s2, s3], circular: false, vehicles: 4 });
		expect(line.ok).toBe(true);
		const id = line.created![0];
		expect(sim.patterns.get(id)!.valid).toBe(false);
		expect(sim.patterns.get(id)!.errors.join(' ')).toMatch(/depot/i);

		expect(sim.apply({ type: 'placeDepot', at: { x: -650, z: 100 } }).ok).toBe(true);
		sim.ensureDerived();
		const p = sim.patterns.get(id)!;
		expect(p.valid).toBe(true);
		expect(p.stops).toEqual([s1, s2, s3, s2]); // ping-pong pattern
		expect(p.headwayMin).toBeCloseTo(p.cycleMin / 4, 5);

		// Demolishing track breaks the line legibly
		const seg = sim.state.network.segments.find(s => s && s.kind === 'rail')!;
		sim.apply({ type: 'demolishSegment', seg: seg.id });
		expect(sim.patterns.get(id)!.valid).toBe(false);
	});

	it('circular bus lines need three stops and loop back', () => {
		const sim = makeCity(4);
		const a = stopAt(sim, 'bus', -700, -200);
		const b = stopAt(sim, 'bus', -300, -200);
		const c = stopAt(sim, 'bus', -300, 200);
		const two = sim.apply({ type: 'createLine', mode: 'bus', name: 'B0', color: '#333', stops: [a, b], circular: true, vehicles: 2 });
		expect(sim.patterns.get(two.created![0])!.valid).toBe(false);
		const loop = sim.apply({ type: 'createLine', mode: 'bus', name: 'B1', color: '#333', stops: [a, b, c], circular: true, vehicles: 3 });
		const p = sim.patterns.get(loop.created![0])!;
		expect(p.valid).toBe(true);
		expect(p.legs.length).toBe(3);
		expect(p.legs[2].nodes[p.legs[2].nodes.length - 1]).toBe(a);
	});

	it('counts real boardings within hours of opening, and the line report tracks usage hourly', () => {
		const sim = makeCity(21);
		sim.state.economy.cash = 20_000_000;
		sim.apply({ type: 'buildPath', req: { kind: 'rail', points: [{ x: -650, z: 100 }, { x: 650, z: 100 }], roadClass: 'local', lanes: 1, oneWay: false, grade: 'tunnel' } });
		const stops = [-550, -300, 300, 550].map(x => stopAt(sim, 'metro', x, 100));
		sim.apply({ type: 'placeDepot', at: { x: -650, z: 100 } });
		const r = sim.apply({ type: 'createLine', mode: 'metro', name: 'M1', color: '#c8102e', stops, circular: false, vehicles: 6 });
		const lid = r.created![0];
		sim.stepN(6 * 60); // a few hours, well inside the first day
		const hours = sim.state.telemetry.lineBoardHours![lid];
		expect(hours.length).toBeGreaterThanOrEqual(5);
		const counted = hours.reduce((a, b) => a + b, 0);
		expect(counted).toBeGreaterThan(0);
		expect(sim.state.telemetry.lastSummary!.lineRidership[lid].perDay).toBe(Math.round(counted + (sim.state.flows.curBoard?.[lid] ?? 0)));
		const report = sim.state.telemetry.impacts.find(x => x.id === r.impactId)!;
		expect(report.target?.kind).toBe('line');
		expect(report.usage!.length).toBeGreaterThanOrEqual(5);
		expect(report.usage!.reduce((a, b) => a + b, 0)).toBeCloseTo(counted, 6);
		const station = sim.state.telemetry.impacts.filter(x => x.target?.kind === 'stop');
		expect(station.some(x => (x.usage ?? []).some(v => v > 0))).toBe(true);
	});

	it('a metro under the river wins riders for cross-river commutes (multi-modal walk→metro→walk)', () => {
		const sim = makeCity(21);
		sim.state.economy.cash = 20_000_000;
		sim.apply({ type: 'buildPath', req: { kind: 'rail', points: [{ x: -650, z: 100 }, { x: 650, z: 100 }], roadClass: 'local', lanes: 1, oneWay: false, grade: 'tunnel' } });
		const stops = [-550, -300, 300, 550].map(x => stopAt(sim, 'metro', x, 100));
		expect(sim.apply({ type: 'placeDepot', at: { x: -650, z: 100 } }).ok).toBe(true);
		const r = sim.apply({ type: 'createLine', mode: 'metro', name: 'M1', color: '#c8102e', stops, circular: false, vehicles: 6 });
		expect(sim.patterns.get(r.created![0])!.valid).toBe(true);
		sim.stepN(MINUTES_PER_DAY * 2);
		const s = sim.state.telemetry.lastSummary!;
		expect(s.modalSplit.metro).toBeGreaterThan(0.05);
		expect(s.lineRidership[r.created![0]].perDay).toBeGreaterThan(0);
		// a metro trip has walk → metro → walk legs
		const anyMetro = sim.state.trips.find(t => t && t.mode === 'metro');
		if (anyMetro) {
			const modes = anyMetro.legs.map(l => l.mode);
			expect(modes[0]).toBe('walk');
			expect(modes).toContain('metro');
			expect(modes[modes.length - 1]).toBe('walk');
		}
	});
});

describe('citizen schedules', () => {
	it('workers go home → work → home within a day and states stay valid', () => {
		const sim = makeCity(13);
		sim.apply(bridgeCmd);
		sim.stepN(MINUTES_PER_DAY); // let matching happen
		const valid: PersonState[] = ['home', 'travel', 'activity', 'away'];
		const seen = new Map<number, Set<string>>();
		const dayStart = sim.state.tick - (sim.state.tick % MINUTES_PER_DAY) + MINUTES_PER_DAY;
		while (sim.state.tick < dayStart) sim.step();
		for (let m = 0; m < MINUTES_PER_DAY; m++) {
			sim.step();
			if (m % 10 !== 0) continue;
			for (const p of sim.state.persons) {
				if (!p) continue;
				expect(valid).toContain(p.state);
				if (p.state === 'travel') expect(sim.state.trips[p.tripId]).toBeTruthy();
				const set = seen.get(p.id) ?? new Set();
				set.add(p.state === 'activity' ? `at:${sim.state.buildings[p.at]?.kind}` : p.state);
				seen.set(p.id, set);
			}
		}
		const workers = sim.state.persons.filter(p => p && p.role === 'worker' && p.work >= 0);
		expect(workers.length).toBeGreaterThan(20);
		const completed = workers.filter(p => {
			const s = seen.get(p!.id)!;
			return s.has('home') && s.has('travel') && [...s].some(x => x.startsWith('at:office') || x.startsWith('at:commercial') || x.startsWith('at:school'));
		});
		expect(completed.length / workers.length).toBeGreaterThan(0.6);
		expect(sim.state.telemetry.lastSummary!.avgCommuteMin).toBeGreaterThan(0);
	});
});

describe('budget accounting', () => {
	it('cash moves exactly by the posted ledger lines', () => {
		const sim = makeCity(17);
		const cash0 = sim.state.economy.cash;
		const cost = sim.apply(bridgeCmd).cost!;
		expect(sim.state.economy.cash).toBeCloseTo(cash0 - cost, 6);
		const afterBuild = sim.state.economy.cash;
		sim.stepN(MINUTES_PER_DAY * 2);
		const hist = sim.state.economy.history;
		expect(hist.length).toBeGreaterThanOrEqual(1);
		// Every operating flow moves cash when posted: closed days plus today's running lines.
		const closed = hist.reduce((s, d) => s + d.net, 0);
		const today = Object.entries(sim.state.economy.today).reduce((s, [k, v]) => s + (k === 'capital:construction' ? 0 : (v as number)), 0);
		expect(sim.state.economy.cash).toBeCloseTo(afterBuild + closed + today, 4);
		// Taxes arrive through the day, not only at midnight.
		const t = sim.state.economy.today;
		expect((t['tax:residentialLow'] ?? 0) + (t['tax:residentialHigh'] ?? 0)).toBeGreaterThan(0);
		const last = hist[hist.length - 1];
		expect(last.lines['upkeep:bridges']).toBeLessThan(0);
		expect((last.lines['tax:residentialLow'] ?? 0) + (last.lines['tax:residentialHigh'] ?? 0)).toBeGreaterThan(0);
	});

	it('taxes reach the treasury every hour, and day one already collects business tax and projects a net', () => {
		const sim = makeCity(23);
		const e = sim.state.economy;
		const taxes = () => Object.entries(e.today).reduce((s, [k, v]) => s + (k.startsWith('tax:') ? (v as number) : 0), 0);
		const operating = () => Object.entries(e.today).reduce((s, [k, v]) => s + (k === 'capital:construction' ? 0 : (v as number)), 0);
		let prevTax = taxes(), prevCash = e.cash, prevOp = operating();
		for (let h = 0; h < 6; h++) {
			sim.stepN(60);
			expect(taxes()).toBeGreaterThan(prevTax); // revenue arrived this hour
			expect(e.cash - prevCash).toBeCloseTo(operating() - prevOp, 6); // and moved cash immediately
			prevTax = taxes(); prevCash = e.cash; prevOp = operating();
		}
		expect((e.today['tax:office'] ?? 0) + (e.today['tax:commercial'] ?? 0)).toBeGreaterThan(0);
		expect(sim.state.telemetry.lastSummary!.netPerDay).not.toBe(0);
	});

	it('refuses construction it cannot afford', () => {
		const sim = makeCity(2);
		sim.state.economy.cash = 10;
		const r = sim.apply(bridgeCmd);
		expect(r.ok).toBe(false);
		expect(r.error).toMatch(/funds/i);
		expect(sim.state.network.segments.some(s => s?.grade === 'bridge')).toBe(false);
	});

	it('loans add cash now and are repaid daily with interest', () => {
		const sim = makeCity(2);
		const c0 = sim.state.economy.cash;
		expect(sim.apply({ type: 'takeLoan', amount: 250_000 }).ok).toBe(true);
		expect(sim.state.economy.cash).toBe(c0 + 250_000);
		sim.stepN(MINUTES_PER_DAY * 2);
		const last = sim.state.economy.history[sim.state.economy.history.length - 1];
		expect(last.lines['loan:interest']).toBeLessThan(0);
		expect(sim.state.economy.loans[0].remaining).toBeLessThan(250_000);
	});
});

describe('population', () => {
	it('households move in through the day, not only once at 03:00', () => {
		const sim = makeCity(29);
		// Free space so there is somewhere to move into.
		for (const b of sim.state.buildings) if (b && b.kind === 'residential') b.capacity *= 1.5;
		sim.markBuildingsDirty();
		const live = () => sim.state.persons.filter(Boolean).length;
		const n0 = live();
		sim.stepN(6 * 60); // 06:00 → 12:00, no 03:00 batch in this window
		expect(live()).toBeGreaterThan(n0);
	});
});

describe('zoning & growth', () => {
	it('zoned parcels next to roads grow buildings when there is demand', () => {
		const sim = makeCity(8);
		sim.apply(bridgeCmd);
		const parcels = sim.state.world.parcels.filter(p => !p.water && sim.parcelZonable[p.id] && sim.state.parcelBuilding[p.id] < 0 && p.x < -150).slice(0, 40).map(p => p.id);
		expect(parcels.length).toBeGreaterThan(10);
		expect(sim.apply({ type: 'zone', parcels, zone: 'residential' }).ok).toBe(true);
		sim.state.economy.demand.residential = 0.8;
		sim.stepN(MINUTES_PER_DAY * 2);
		const grown = sim.state.buildings.filter(b => b && b.origin === 'grown');
		expect(grown.length).toBeGreaterThan(0);
	});
});
