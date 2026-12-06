/**
 * Deterministic, serialisable PRNG (mulberry32).
 *
 * The whole state is one uint32 held in `RngState`, which lives inside the
 * saved simulation state, so a save/load round-trip continues the exact same
 * random sequence.
 */
export interface RngState {
	s: number;
}

export function createRng(seed: number): RngState {
	return { s: (seed >>> 0) || 0x9e3779b9 };
}

/** Uniform float in [0, 1). */
export function rand(r: RngState): number {
	r.s = (r.s + 0x6d2b79f5) >>> 0;
	let t = r.s;
	t = Math.imul(t ^ (t >>> 15), t | 1);
	t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** Integer in [0, n). */
export function randInt(r: RngState, n: number): number {
	return Math.floor(rand(r) * n);
}

/** Uniform in [a, b). */
export function randRange(r: RngState, a: number, b: number): number {
	return a + (b - a) * rand(r);
}

/** Approximately normal (Irwin–Hall, 4 samples), mean 0, sd ~1. */
export function randNormal(r: RngState): number {
	return (rand(r) + rand(r) + rand(r) + rand(r) - 2) * 1.7320508;
}

/** Stochastic rounding: 2.3 → 2 (70 %) or 3 (30 %). Keeps scaled totals unbiased. */
export function stochasticRound(r: RngState, v: number): number {
	const f = Math.floor(v);
	return f + (rand(r) < v - f ? 1 : 0);
}

/** Pick an index with probability proportional to weights. Returns -1 if all weights are 0. */
export function weightedPick(r: RngState, weights: readonly number[]): number {
	let total = 0;
	for (const w of weights) total += w > 0 ? w : 0;
	if (total <= 0) return -1;
	let x = rand(r) * total;
	for (let i = 0; i < weights.length; i++) {
		const w = weights[i] > 0 ? weights[i] : 0;
		if (x < w) return i;
		x -= w;
	}
	return weights.length - 1;
}
