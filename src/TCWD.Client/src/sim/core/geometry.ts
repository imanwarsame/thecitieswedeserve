import type { Vec2 } from './types';

export function dist(a: Vec2, b: Vec2): number {
	return Math.hypot(b.x - a.x, b.z - a.z);
}

export function lerp2(a: Vec2, b: Vec2, t: number): Vec2 {
	return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
}

/** Closest point on segment ab to p; returns parameter t in [0,1] and distance. */
export function projectOnSegment(p: Vec2, a: Vec2, b: Vec2): { t: number; d: number; point: Vec2 } {
	const dx = b.x - a.x;
	const dz = b.z - a.z;
	const len2 = dx * dx + dz * dz;
	let t = len2 > 0 ? ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2 : 0;
	t = Math.max(0, Math.min(1, t));
	const point = { x: a.x + dx * t, z: a.z + dz * t };
	return { t, d: dist(p, point), point };
}

/**
 * Proper intersection of segments p1p2 and p3p4 (excluding shared endpoints
 * within `eps` of the ends). Returns parameters along each segment.
 */
export function segmentIntersection(
	p1: Vec2, p2: Vec2, p3: Vec2, p4: Vec2, eps = 1e-6,
): { t: number; u: number; point: Vec2 } | null {
	const d1x = p2.x - p1.x, d1z = p2.z - p1.z;
	const d2x = p4.x - p3.x, d2z = p4.z - p3.z;
	const den = d1x * d2z - d1z * d2x;
	if (Math.abs(den) < 1e-12) return null;
	const ex = p3.x - p1.x, ez = p3.z - p1.z;
	const t = (ex * d2z - ez * d2x) / den;
	const u = (ex * d1z - ez * d1x) / den;
	if (t <= eps || t >= 1 - eps || u <= eps || u >= 1 - eps) return null;
	return { t, u, point: { x: p1.x + d1x * t, z: p1.z + d1z * t } };
}

/** Even-odd point-in-polygon test on the XZ plane. */
export function pointInPolygon(p: Vec2, poly: readonly Vec2[]): boolean {
	let inside = false;
	for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
		const a = poly[i], b = poly[j];
		if ((a.z > p.z) !== (b.z > p.z) && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) {
			inside = !inside;
		}
	}
	return inside;
}

export function pointInTriangle(p: Vec2, a: Vec2, b: Vec2, c: Vec2): boolean {
	const d1 = (p.x - b.x) * (a.z - b.z) - (a.x - b.x) * (p.z - b.z);
	const d2 = (p.x - c.x) * (b.z - c.z) - (b.x - c.x) * (p.z - c.z);
	const d3 = (p.x - a.x) * (c.z - a.z) - (c.x - a.x) * (p.z - a.z);
	const neg = d1 < 0 || d2 < 0 || d3 < 0;
	const pos = d1 > 0 || d2 > 0 || d3 > 0;
	return !(neg && pos);
}

export function polylineLength(pts: readonly Vec2[]): number {
	let l = 0;
	for (let i = 1; i < pts.length; i++) l += dist(pts[i - 1], pts[i]);
	return l;
}

/** Point at arc-length `s` along a polyline (clamped). */
export function pointAlong(pts: readonly Vec2[], s: number): Vec2 {
	if (pts.length === 0) return { x: 0, z: 0 };
	if (s <= 0) return { ...pts[0] };
	for (let i = 1; i < pts.length; i++) {
		const l = dist(pts[i - 1], pts[i]);
		if (s <= l) return lerp2(pts[i - 1], pts[i], l > 0 ? s / l : 0);
		s -= l;
	}
	return { ...pts[pts.length - 1] };
}
