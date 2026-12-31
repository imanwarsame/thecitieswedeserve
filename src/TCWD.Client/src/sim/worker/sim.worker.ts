/// <reference lib="webworker" />
import type { FromWorker, ToWorker, Frame } from './protocol';
import type { Command } from '../commands';
import type { Simulation } from '../Simulation';
import { createCity } from '../create';
import { restore } from '../restore';
import { MAX_TICKS_PER_FRAME, SPEEDS, type SpeedName } from '../config';
import { inspectAt } from '../telemetry/inspect';
import { reportUsageNow } from '../telemetry/telemetry';
import { diagnoseLine } from '../telemetry/diagnose';
import { isochrone, catchmentAt } from '../land/accessibility';
import { projectedLines } from '../economy/economy';
import { batteryCapacity, outlook, storageCapacity, waterSources } from '../utilities/utilities';
import { activeGoals } from '../game/goals';
import { advise } from '../game/advisor';

/**
 * Simulation runner. Fixed-timestep accumulator: real elapsed time × speed
 * gives a budget of simulated minutes; whole minutes are stepped, capped per
 * frame so a slow machine makes game time lag rather than freeze the worker.
 * Frame rate never changes simulation results, only how fast they arrive.
 */
const ctx = self as unknown as DedicatedWorkerGlobalScope;

let sim: Simulation | null = null;
let speed: SpeedName = 'normal';
let acc = 0;
let last = 0;
let lastFrameSent = 0;
let achieved = 0;
// Ticks counted over a ~1 s window: per-loop counts are 0/1 and far too noisy.
let windowTicks = 0;
let windowStart = 0;
const pending: { seq: number; cmd: Command; reqId: number }[] = [];
const sent = { net: -1, lines: -1, buildings: -1, parcels: -1, flows: -1, hour: -1 };

function post(msg: FromWorker, transfer: Transferable[] = []): void {
	ctx.postMessage(msg, transfer);
}

function start(s: Simulation): void {
	sim = s;
	Object.assign(sent, { net: -1, lines: -1, buildings: -1, parcels: -1, flows: -1, hour: -1 });
	const st = s.state;
	post({ type: 'ready', name: st.name, agentScale: st.agentScale, tick: st.tick, activeTrips: st.trips.filter((t): t is NonNullable<typeof t> => !!t) });
	s.drainTripChanges();
	publish(true);
	last = performance.now();
	acc = 0;
}

function publish(force = false): void {
	if (!sim) return;
	const st = sim.state;
	if (force || st.network.version !== sent.net) {
		sent.net = st.network.version;
		post({ type: 'network', data: { version: st.network.version, nodes: st.network.nodes, segments: st.network.segments } });
	}
	if (force || sim.linesVersion !== sent.lines) {
		sent.lines = sim.linesVersion;
		post({ type: 'lines', data: { version: sim.linesVersion, lines: st.lines, patterns: [...sim.patterns.values()] } });
	}
	if (force || sim.buildingsVersion !== sent.buildings) {
		sent.buildings = sim.buildingsVersion;
		post({ type: 'buildings', data: { version: sim.buildingsVersion, buildings: st.buildings, access: [...sim.access].map(([id, a]) => [id, a.node]), powerDistrict: sim.powerDistrict, waterDistrict: sim.waterDistrict } });
	}
	if (force || sim.parcelsVersion !== sent.parcels) {
		sent.parcels = sim.parcelsVersion;
		const free = new Uint8Array(st.zones.length);
		for (let i = 0; i < free.length; i++) if (sim.isFree(i)) free[i] = 1;
		post({ type: 'parcels', data: { version: sim.parcelsVersion, zones: st.zones, landValue: st.landValue, zonable: sim.parcelZonable, free } });
	}
	if (force || sim.flowsVersion !== sent.flows) {
		sent.flows = sim.flowsVersion;
		const n = st.network.segments.length;
		const volAB = new Float32Array(n), volBA = new Float32Array(n), walk = new Float32Array(n), vc = new Float32Array(n);
		for (let i = 0; i < n; i++) {
			volAB[i] = st.flows.volAB[i] ?? 0;
			volBA[i] = st.flows.volBA[i] ?? 0;
			walk[i] = st.flows.walk[i] ?? 0;
		}
		for (let e = 0; e < sim.roads.edgeCount; e++) {
			const s = sim.roads.seg[e];
			if (s < n) vc[s] = Math.max(vc[s], sim.roads.vc[e]);
		}
		post({ type: 'flows', data: { version: sim.flowsVersion, volAB, volBA, walk, vc, ride: st.flows.ride, stopUse: st.flows.stopUse, accessSamples: st.telemetry.accessSamples } }, [volAB.buffer, volBA.buffer, walk.buffer, vc.buffer]);
	}
	// Every 10 simulated minutes, so live counts (this hour so far) keep moving.
	const slot = Math.floor(st.tick / 10);
	if (force || slot !== sent.hour) {
		sent.hour = slot;
		publishTelemetry();
	}
}

function publishTelemetry(): void {
	if (!sim) return;
	const st = sim.state;
	const e = st.economy;
	for (const r of st.telemetry.impacts) r.usageNow = reportUsageNow(sim, r);
	post({
		type: 'telemetry',
		data: {
			summary: st.telemetry.lastSummary,
			hourly: st.telemetry.hourly.slice(-72),
			daily: st.telemetry.daily,
			impacts: st.telemetry.impacts,
			ledger: e.history,
			today: e.today,
			projected: projectedLines(sim),
			economy: { cash: e.cash, taxRates: e.taxRates, policy: e.policy, taxBase: e.taxBase, funding: e.funding, loans: e.loans, demand: e.demand, monthsNegative: e.monthsNegative },
			utilities: st.utilities,
			outlook: { power: outlook(sim, 'power'), water: outlook(sim, 'water') },
			storage: { power: batteryCapacity(sim).mwh, water: storageCapacity(sim) },
			waterSources: waterSources(sim),
			game: st.game,
			goals: activeGoals(sim),
			issues: advise(sim),
			failedTripsToday: st.telemetry.failedTripsToday,
			lineBoardHours: st.telemetry.lineBoardHours ?? {},
			lineBoardNow: st.flows.curBoard ?? {},
			stopUseHours: st.telemetry.stopUseHours ?? {},
			stopUseNow: st.flows.curStopUse,
			tick: st.tick,
		},
	});
}

function loop(): void {
	const now = performance.now();
	const dt = Math.min(0.25, (now - last) / 1000);
	last = now;
	if (sim) {
		// Commands are applied between ticks, in arrival order.
		while (pending.length) {
			const p = pending.shift()!;
			let result;
			try {
				result = sim.apply(p.cmd);
			} catch (err) {
				result = { ok: false, error: `Internal error: ${(err as Error).message}` };
			}
			sim.state.lastCommandSeq = Math.max(sim.state.lastCommandSeq, p.seq);
			post({ type: 'commandResult', reqId: p.reqId, seq: p.seq, result });
			publishTelemetry();
		}

		acc += dt * SPEEDS[speed];
		let ticks = Math.floor(acc);
		if (ticks > MAX_TICKS_PER_FRAME) {
			ticks = MAX_TICKS_PER_FRAME;
			acc = 0; // drop the backlog: game time lags instead of spiralling
		} else {
			acc -= ticks;
		}
		const t0 = performance.now();
		let ran = 0;
		for (let i = 0; i < ticks; i++) {
			sim.step();
			ran++;
			if (performance.now() - t0 > 40) { acc = 0; break; } // keep the worker responsive
		}
		ticks = ran;
		windowTicks += ticks;
		if (now - windowStart >= 1000) {
			achieved = (windowTicks * 1000) / (now - windowStart);
			windowTicks = 0;
			windowStart = now;
		}

		if (now - lastFrameSent > 90) {
			lastFrameSent = now;
			const { started, ended } = sim.drainTripChanges();
			const frame: Frame = { tick: sim.state.tick, speed, rate: achieved, started, ended };
			post({ type: 'frame', frame });
			publish();
		}
	}
	setTimeout(loop, 16);
}

ctx.onmessage = (ev: MessageEvent<ToWorker>) => {
	const msg = ev.data;
	try {
		switch (msg.type) {
			case 'create':
				start(createCity(msg.init));
				break;
			case 'load': {
				start(restore(msg.state, msg.replay).sim);
				break;
			}
			case 'command':
				pending.push({ seq: msg.seq, cmd: msg.cmd, reqId: msg.reqId });
				break;
			case 'speed':
				speed = msg.speed;
				acc = 0;
				windowTicks = 0;
				windowStart = performance.now();
				achieved = SPEEDS[speed];
				break;
			case 'snapshot':
				if (sim) post({ type: 'snapshot', reqId: msg.reqId, state: sim.state });
				break;
			case 'query': {
				if (!sim) break;
				const q = msg.query;
				let data: unknown = null;
				if (q.kind === 'inspect') data = inspectAt(sim, q.at, q.time, q.radius);
				else if (q.kind === 'isochrone') data = isochrone(sim, q.at, q.mode);
				else if (q.kind === 'catchment') data = catchmentAt(sim, q.at);
				else if (q.kind === 'diagnoseLine') data = diagnoseLine(sim, q.line);
				post({ type: 'queryResult', reqId: msg.reqId, data });
				break;
			}
		}
	} catch (err) {
		post({ type: 'error', message: (err as Error).message ?? String(err) });
	}
};

loop();
