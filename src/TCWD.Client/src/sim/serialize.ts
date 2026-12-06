import type { SimState } from './state';
import { SAVE_VERSION } from './state';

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
	let state = s as SimState;
	// Future migrations: while (state.version < SAVE_VERSION) state = MIGRATIONS[state.version](state);
	for (const key of ['network', 'buildings', 'persons', 'economy', 'telemetry', 'world', 'flows'] as const) {
		if (!(key in state)) throw new Error(`Save is missing "${key}".`);
	}
	state = state as SimState;
	return state;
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
