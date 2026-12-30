import type { SimState } from './state';
import { SAVE_VERSION } from './state';
import { createEconomy } from './economy/economy';
import { createTelemetry } from './telemetry/telemetry';
import { emptyUtilities } from './utilities/utilities';
import { createGame } from './game/game';

/**
 * Save format. The state is already plain data, so a save is the state
 * object itself (IndexedDB stores it via structured clone). This module
 * owns versioning: `migrate` upgrades older saves step by step and rejects
 * saves from the future.
 */
export function serialize(state: SimState): SimState {
	return state;
}

export function deserialize(raw: unknown): SimState {
	if (!raw || typeof raw !== 'object') throw new Error('Save is empty or corrupt.');
	const s = raw as Partial<SimState> & { version?: number };
	if (typeof s.version !== 'number') throw new Error('Save has no version.');
	if (s.version > SAVE_VERSION) throw new Error(`Save version ${s.version} is newer than this build (${SAVE_VERSION}).`);
	if (s.version < 2) throw new Error('This city was founded on the old Nørrebro map, which has been replaced by the real Copenhagen map. Found a new city to play on it.');
	const state = s as SimState;
	for (const key of ['network', 'buildings', 'persons', 'economy', 'telemetry', 'world', 'flows'] as const) {
		if (!(key in state)) throw new Error(`Save is missing "${key}".`);
	}
	if (state.version === 2) fromV2(state);
	return state;
}

/**
 * Version 2 had no utilities, approval or term, and its money was an abstract
 * currency per day. Streets, lines, zones, buildings and people carry over;
 * the books and measurements start again in euros and months. `restore` founds
 * the new networks once the simulation is running.
 */
function fromV2(state: SimState): void {
	for (const b of state.buildings) {
		if (!b) continue;
		Object.assign(b, { parcels: b.parcel >= 0 ? [b.parcel] : [], openAt: 0, rating: 0, darkToday: 0, darkHours: 0, dryToday: 0, dryHours: 0, homes: 0, floors: 0 });
		if (b.kind === 'gas') b.rating = 40;
		if (b.kind === 'wind') b.rating = 8;
		if (b.kind === 'solar') b.rating = 2;
	}
	state.telemetry = { ...createTelemetry(), accessSamples: state.telemetry.accessSamples };
	const funding = state.economy.funding;
	state.economy = { ...createEconomy(), funding };
	state.utilities = emptyUtilities();
	state.game = createGame();
	// The calendar and the term start afresh; the time of day carries on.
	const shift = Math.floor(state.tick / 1440) * 1440;
	state.tick -= shift;
	for (const p of state.persons) if (p && p.nextEventAt < 1e11) { p.nextEventAt -= shift; for (const i of p.plan) if (i.departAt > 0) i.departAt -= shift; }
	for (const t of state.trips) if (t) { t.depart -= shift; t.arrive -= shift; for (const l of t.legs) { l.t0 -= shift; l.t1 -= shift; } }
	for (const f of state.freightQueue) f.at -= shift;
	state.telemetry.current.hour = Math.floor(state.tick / 60);
	state.version = SAVE_VERSION;
}

/** Stable JSON for hashing / tests (drops nothing; key order is construction order). */
export function stateFingerprint(state: SimState): string {
	const json = JSON.stringify(state, (_k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1e6) / 1e6 : v));
	let h = 2166136261;
	for (let i = 0; i < json.length; i++) {
		h ^= json.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return (h >>> 0).toString(16) + ':' + json.length;
}
