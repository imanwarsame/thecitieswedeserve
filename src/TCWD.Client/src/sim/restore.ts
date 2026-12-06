import type { SimState } from './state';
import type { Command } from './commands';
import { Simulation } from './Simulation';
import { deserialize } from './serialize';

/**
 * Rebuild a simulation from a saved snapshot plus the change log written
 * after it. Changes already folded into the snapshot (seq <= lastCommandSeq)
 * are skipped, so replaying the same log twice is harmless.
 */
export function restore(snapshot: SimState, changes: { seq: number; cmd: Command }[]): { sim: Simulation; applied: number; failed: number } {
	const sim = new Simulation(deserialize(snapshot));
	let applied = 0, failed = 0;
	for (const r of [...changes].sort((a, b) => a.seq - b.seq)) {
		if (r.seq <= sim.state.lastCommandSeq) continue;
		const res = sim.apply(r.cmd);
		sim.state.lastCommandSeq = r.seq;
		if (res.ok) applied++;
		else failed++;
	}
	return { sim, applied, failed };
}
