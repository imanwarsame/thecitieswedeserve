/**
 * Shared primitive types for the simulation.
 *
 * The simulation is pure TypeScript: no three.js, no React, no DOM. It runs in
 * a Web Worker in the app and directly inside vitest. Everything stored in
 * `SimState` must be structured-clone / JSON friendly (plain objects, arrays,
 * numbers, strings) so it can be saved to IndexedDB and posted across threads.
 *
 * Coordinates: metres on the ground plane. `x` maps to three.js X, `z` maps to
 * three.js Z. Elevation `y` is metres above datum (water/ground = 0).
 */

export type Vec2 = { x: number; z: number };

/** Simulation minutes since the city was founded (tick = 1 minute). */
export type SimMinute = number;

export const MINUTES_PER_DAY = 1440;

// ── Network enums ─────────────────────────────────────────────

export type RoadClass = 'local' | 'collector' | 'arterial' | 'highway';
export const ROAD_CLASSES: readonly RoadClass[] = ['local', 'collector', 'arterial', 'highway'];

/** How a segment sits relative to the ground. */
export type Grade = 'ground' | 'bridge' | 'elevated' | 'tunnel';

/** What travels on a segment. */
export type SegmentKind = 'road' | 'rail';

// ── Transport modes ───────────────────────────────────────────

export type Mode = 'walk' | 'car' | 'bus' | 'metro';
export const MODES: readonly Mode[] = ['walk', 'car', 'bus', 'metro'];

export type TransitMode = 'bus' | 'metro';

// ── Land use ──────────────────────────────────────────────────

export type ZoneType = 'none' | 'residential' | 'residentialHigh' | 'commercial' | 'office' | 'industrial';
export const ZONE_TYPES: readonly ZoneType[] = ['none', 'residential', 'residentialHigh', 'commercial', 'office', 'industrial'];

/**
 * What a building does. Zoned kinds grow from zoning; the rest are placed
 * directly by the player (services, utilities).
 */
export type BuildingKind =
	| 'residential'
	| 'commercial'
	| 'office'
	| 'industrial'
	| 'school'
	| 'leisure'
	| 'park'
	| 'solar'
	| 'wind'
	| 'gas'
	| 'dataCentre'
	| 'serviceDepot';

export type BuildingOrigin = 'baseline' | 'grown' | 'placed';

export type TripPurpose = 'work' | 'school' | 'shop' | 'leisure' | 'home' | 'freight' | 'service';

export type PersonRole = 'worker' | 'student' | 'retiree';

/** Budget categories the player can fund between 50 % and 150 %. */
export type BudgetCategory = 'roads' | 'transit' | 'services';

/** Tax sectors. */
export type TaxSector = 'residential' | 'commercial' | 'office' | 'industrial';
