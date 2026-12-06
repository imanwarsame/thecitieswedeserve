export const GridConfig = {
	/** World-space size of the grid (square side for voronoi, hex diameter for town). */
	size: 1600,

	/** Random seed for deterministic generation. Same seed = same grid. */
	seed: 42,

	/** Grid generation mode: 'voronoi' (Lloyd-relaxed) or 'town' (Townscaper hex pipeline). */
	gridType: 'town' as 'voronoi' | 'town',

	metersPerUnit: 1,

	/* ── Voronoi mode ──────────────────────────────────────────────── */
	density: 20,
	jitter: 0.5,
	relaxIterations: 6,
	relaxWeight: 0.6,

	/* ── Town mode (Townscaper pipeline) ───────────────────────────── */

	/**
	 * Circumradius of the flat-topped hex boundary (metres). Must match the
	 * radius the city file was cut to (tools/osm-import/convert.mjs, R).
	 * 2250 → 4.5 km east–west, 3.9 km north–south: inner Copenhagen.
	 */
	townHexRadius: 2250,

	/**
	 * Triangle edge length for the base lattice (metres).
	 * 20 → cells ~20m across (building-footprint scale).
	 * Forma buildings: 8-25m footprint → buildings span 1-2 cells.
	 */
	townTriEdge: 28,

	/**
	 * Global Laplacian relaxation iterations (smoothing).
	 */
	townRelaxIterations: 5,
};
