// Turn an Overpass export (copenhagen-inner.overpassql, "out geom") into the
// compact city file the game founds cities from.
//
//   node tools/osm-import/convert.mjs <overpass.json> <rail-tags.json|-> public/cities/copenhagen.json
//
// rail-tags.json is the result of rail-tags.overpassql (tunnel/bridge flags of
// the rail ways the routes use); pass "-" to fall back to defaults.
//
// Coordinates are metres on a local plane: x east, z south (north is -z),
// origin at LAT0/LON0. Everything is clipped to the flat-topped hex of
// circumradius R that the game's grid covers (GridConfig.townHexRadius).
import fs from 'node:fs';
import path from 'node:path';

const [, , inPath, railPath, outPath] = process.argv;
if (!inPath || !outPath) {
	console.error('usage: node convert.mjs <overpass.json> <rail-tags.json|-> <out.json>');
	process.exit(1);
}

const NAME = 'Copenhagen';
const LAT0 = 55.683, LON0 = 12.5705;
const R = 2250;
const SQRT3 = Math.sqrt(3);
const INR = (R * SQRT3) / 2;
const M_LAT = 111_320, M_LON = 111_320 * Math.cos((LAT0 * Math.PI) / 180);
const P = (lat, lon) => [(lon - LON0) * M_LON, -(lat - LAT0) * M_LAT];
const r1 = v => Math.round(v * 10) / 10;
const insideHex = (x, z, r = R) => {
	const inr = (r * SQRT3) / 2;
	return Math.abs(z) <= inr && Math.abs(x * SQRT3 + z) <= r * SQRT3 && Math.abs(x * SQRT3 - z) <= r * SQRT3;
};
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

const raw = JSON.parse(fs.readFileSync(inPath, 'utf8'));
const els = raw.elements;
const railTags = new Map();
if (railPath && railPath !== '-' && fs.existsSync(railPath)) {
	for (const e of JSON.parse(fs.readFileSync(railPath, 'utf8')).elements) railTags.set(e.id, e.tags ?? {});
}
console.log(`elements ${els.length}, rail way tags ${railTags.size}`);

const ways = els.filter(e => e.type === 'way' && e.geometry);
const rels = els.filter(e => e.type === 'relation');
const nodes = els.filter(e => e.type === 'node');
const wayPts = w => w.geometry.filter(Boolean).map(g => P(g.lat, g.lon));

// ── Geometry helpers ─────────────────────────────────────────────

function assembleRings(lines) {
	const key = p => `${p[0].toFixed(3)},${p[1].toFixed(3)}`;
	const open = lines.filter(l => l.length >= 2).map(l => l.slice());
	const rings = [];
	while (open.length) {
		let cur = open.pop();
		let grew = true;
		while (key(cur[0]) !== key(cur[cur.length - 1]) && grew) {
			grew = false;
			const end = key(cur[cur.length - 1]);
			for (let i = 0; i < open.length; i++) {
				const l = open[i];
				if (key(l[0]) === end) { cur = cur.concat(l.slice(1)); open.splice(i, 1); grew = true; break; }
				if (key(l[l.length - 1]) === end) { cur = cur.concat(l.slice().reverse().slice(1)); open.splice(i, 1); grew = true; break; }
			}
		}
		if (key(cur[0]) === key(cur[cur.length - 1]) && cur.length >= 4) rings.push(cur.slice(0, -1));
	}
	return rings;
}

function ringArea(r) {
	let a = 0;
	for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
	return Math.abs(a / 2);
}

function centroid(r) {
	let x = 0, z = 0;
	for (const p of r) { x += p[0]; z += p[1]; }
	return [x / r.length, z / r.length];
}

function pointInRing(p, r) {
	let inside = false;
	for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
		const [xi, zi] = r[i], [xj, zj] = r[j];
		if ((zi > p[1]) !== (zj > p[1]) && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside;
	}
	return inside;
}

/** Douglas–Peucker on an open polyline of [x, z, ...extra] points. */
function simplify(pts, tol) {
	if (pts.length <= 2) return pts.slice();
	const keep = new Uint8Array(pts.length);
	keep[0] = keep[pts.length - 1] = 1;
	const stack = [[0, pts.length - 1]];
	while (stack.length) {
		const [i0, i1] = stack.pop();
		const a = pts[i0], b = pts[i1];
		const dx = b[0] - a[0], dz = b[1] - a[1];
		const len2 = dx * dx + dz * dz || 1e-9;
		let best = -1, bestD = tol;
		for (let i = i0 + 1; i < i1; i++) {
			const p = pts[i];
			const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2));
			const d = Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz));
			if (d > bestD) { bestD = d; best = i; }
		}
		if (best >= 0) { keep[best] = 1; stack.push([i0, best], [best, i1]); }
	}
	return pts.filter((_, i) => keep[i]);
}

function simplifyRing(r, tol) {
	if (r.length < 4) return r;
	// Split at the vertex farthest from the first so DP sees two open halves.
	let far = 0, fd = -1;
	for (let i = 1; i < r.length; i++) { const d = dist(r[0], r[i]); if (d > fd) { fd = d; far = i; } }
	const a = simplify(r.slice(0, far + 1), tol);
	const b = simplify(r.slice(far).concat([r[0]]), tol);
	const out = a.concat(b.slice(1, -1));
	return out.length >= 3 ? out : r;
}

const flat = ring => ring.flatMap(p => [r1(p[0]), r1(p[1])]);

// ── Ground raster: 0 land, 1 water, 2 green ─────────────────────

const CELL = 4;
const X0 = -R - 40, Z0 = -INR - 40;
const W = Math.ceil((2 * R + 80) / CELL), H = Math.ceil((2 * INR + 80) / CELL);
const ground = new Uint8Array(W * H);

/** Even-odd scanline fill of a set of rings (holes included). */
function fillRings(rings, value, onlyWhere = -1) {
	let zMin = Infinity, zMax = -Infinity;
	for (const r of rings) for (const p of r) { zMin = Math.min(zMin, p[1]); zMax = Math.max(zMax, p[1]); }
	const j0 = Math.max(0, Math.floor((zMin - Z0) / CELL)), j1 = Math.min(H - 1, Math.ceil((zMax - Z0) / CELL));
	const xs = [];
	for (let j = j0; j <= j1; j++) {
		const zc = Z0 + (j + 0.5) * CELL;
		xs.length = 0;
		for (const r of rings) {
			for (let i = 0, k = r.length - 1; i < r.length; k = i++) {
				const a = r[k], b = r[i];
				if ((a[1] > zc) !== (b[1] > zc)) xs.push(a[0] + ((zc - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
			}
		}
		xs.sort((p, q) => p - q);
		for (let n = 0; n + 1 < xs.length; n += 2) {
			const i0 = Math.max(0, Math.ceil((xs[n] - X0) / CELL - 0.5));
			const i1 = Math.min(W - 1, Math.floor((xs[n + 1] - X0) / CELL - 0.5));
			for (let i = i0; i <= i1; i++) {
				const c = j * W + i;
				if (onlyWhere < 0 || ground[c] === onlyWhere) ground[c] = value;
			}
		}
	}
}

// Sea: the coastline (land on the left, water on the right) splits the raster
// into regions; each region votes land/water from samples beside the line.
{
	const coast = ways.filter(w => w.tags?.natural === 'coastline').map(wayPts);
	const barrier = new Uint8Array(W * H);
	const cellOf = (x, z) => [Math.floor((x - X0) / CELL), Math.floor((z - Z0) / CELL)];
	for (const line of coast) {
		for (let k = 0; k + 1 < line.length; k++) {
			let [x0, y0] = cellOf(...line[k]);
			const [x1, y1] = cellOf(...line[k + 1]);
			const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
			let err = dx + dy;
			for (let guard = 0; guard < 100000; guard++) {
				if (x0 >= 0 && y0 >= 0 && x0 < W && y0 < H) barrier[y0 * W + x0] = 1;
				if (x0 === x1 && y0 === y1) break;
				const e2 = 2 * err;
				if (e2 >= dy) { err += dy; x0 += sx; }
				if (e2 <= dx) { err += dx; y0 += sy; }
			}
		}
	}
	const comp = new Int32Array(W * H).fill(-1);
	let nComp = 0;
	const queue = new Int32Array(W * H);
	for (let s = 0; s < W * H; s++) {
		if (barrier[s] || comp[s] >= 0) continue;
		let head = 0, tail = 0;
		queue[tail++] = s;
		comp[s] = nComp;
		while (head < tail) {
			const c = queue[head++];
			const x = c % W, y = (c - x) / W;
			const nb = [x > 0 ? c - 1 : -1, x < W - 1 ? c + 1 : -1, y > 0 ? c - W : -1, y < H - 1 ? c + W : -1];
			for (const n of nb) if (n >= 0 && !barrier[n] && comp[n] < 0) { comp[n] = nComp; queue[tail++] = n; }
		}
		nComp++;
	}
	const votes = new Float64Array(nComp * 2);
	const vote = (x, z, water) => {
		const [i, j] = cellOf(x, z);
		if (i < 0 || j < 0 || i >= W || j >= H) return;
		const c = comp[j * W + i];
		if (c >= 0) votes[c * 2 + (water ? 1 : 0)]++;
	};
	for (const line of coast) {
		for (let k = 0; k + 1 < line.length; k++) {
			const a = line[k], b = line[k + 1];
			const len = dist(a, b);
			if (len < 0.1) continue;
			const rx = -(b[1] - a[1]) / len, rz = (b[0] - a[0]) / len; // right-hand normal in x/z (z = south)
			for (let t = 0.5; t < len; t += CELL) {
				const x = a[0] + ((b[0] - a[0]) * t) / len, z = a[1] + ((b[1] - a[1]) * t) / len;
				vote(x + rx * 6, z + rz * 6, true);
				vote(x - rx * 6, z - rz * 6, false);
			}
		}
	}
	let sea = 0;
	for (let c = 0; c < W * H; c++) {
		const k = comp[c];
		if (k >= 0 && votes[k * 2 + 1] > votes[k * 2]) { ground[c] = 1; sea++; }
	}
	for (let c = 0; c < W * H; c++) {
		if (!barrier[c]) continue;
		const x = c % W;
		let n = 0;
		if (x > 0 && ground[c - 1] === 1) n++;
		if (x < W - 1 && ground[c + 1] === 1) n++;
		if (c >= W && ground[c - W] === 1) n++;
		if (c + W < W * H && ground[c + W] === 1) n++;
		if (n >= 2) ground[c] = 1;
	}
	console.log(`sea: ${coast.length} coastline ways, ${nComp} regions, ${((sea / (W * H)) * 100).toFixed(1)}% of raster`);
}

function areaRings(e) {
	if (e.type === 'way') {
		const pts = wayPts(e);
		return pts.length >= 4 && dist(pts[0], pts[pts.length - 1]) < 0.01 ? [pts.slice(0, -1)] : [];
	}
	const lines = e.members.filter(m => m.type === 'way' && m.geometry).map(m => m.geometry.filter(Boolean).map(g => P(g.lat, g.lon)));
	return assembleRings(lines);
}

const GREEN_LEISURE = new Set(['park', 'garden', 'playground', 'pitch']);
const GREEN_LANDUSE = new Set(['grass', 'cemetery', 'recreation_ground', 'forest', 'meadow', 'village_green']);
let greens = 0, waters = 0;
for (const e of [...ways, ...rels]) {
	const t = e.tags ?? {};
	if (GREEN_LEISURE.has(t.leisure) || GREEN_LANDUSE.has(t.landuse)) {
		const rings = areaRings(e);
		if (rings.length) { fillRings(rings, 2, 0); greens++; }
	}
}
for (const e of [...ways, ...rels]) {
	const t = e.tags ?? {};
	if (t.natural === 'water' || t.waterway === 'riverbank' || t.waterway === 'dock') {
		const rings = areaRings(e);
		if (rings.length) { fillRings(rings, 1); waters++; }
	}
}
console.log(`green areas ${greens}, water bodies ${waters}`);

const groundAt = (x, z) => {
	const i = Math.floor((x - X0) / CELL), j = Math.floor((z - Z0) / CELL);
	return i < 0 || j < 0 || i >= W || j >= H ? 0 : ground[j * W + i];
};

const rle = [];
for (let c = 0; c < W * H;) {
	const v = ground[c];
	let n = 0;
	while (c < W * H && ground[c] === v) { c++; n++; }
	rle.push(v, n);
}

// Water rectangles for the simulation's point-in-water test (8 m cells, merged).
const waterRects = [];
{
	const C2 = CELL * 2, W2 = Math.floor(W / 2), H2 = Math.floor(H / 2);
	const wet = (i, j) => {
		let n = 0;
		for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) if (ground[(j * 2 + dj) * W + i * 2 + di] === 1) n++;
		return n >= 2;
	};
	let open = new Map(); // "i0,i1" → rect
	for (let j = 0; j <= H2; j++) {
		const runs = new Map();
		if (j < H2) {
			for (let i = 0; i < W2;) {
				if (!wet(i, j)) { i++; continue; }
				const i0 = i;
				while (i < W2 && wet(i, j)) i++;
				runs.set(`${i0},${i}`, [i0, i]);
			}
		}
		const next = new Map();
		for (const [k, r] of open) {
			if (runs.has(k)) { r[3] = j + 1; next.set(k, r); runs.delete(k); }
			else waterRects.push(r);
		}
		for (const [k, [i0, i1]] of runs) next.set(k, [i0, j, i1, j + 1]);
		open = next;
	}
	for (let n = 0; n < waterRects.length; n++) {
		const [i0, j0, i1, j1] = waterRects[n];
		waterRects[n] = [r1(X0 + i0 * C2), r1(Z0 + j0 * C2), r1(X0 + i1 * C2), r1(Z0 + j1 * C2)];
	}
	console.log(`water rects ${waterRects.length}`);
}

// ── Buildings ───────────────────────────────────────────────────

const POI_SHOP = new Set(['restaurant', 'cafe', 'bar', 'pub', 'fast_food', 'bank', 'pharmacy']);
const POI_OFFICE = new Set(['doctors', 'dentist', 'clinic', 'hospital', 'townhall', 'courthouse', 'police', 'post_office']);
const POI_SCHOOL = new Set(['school', 'kindergarten', 'university', 'college']);
const POI_LEISURE = new Set(['cinema', 'theatre', 'library']);
const pois = [];
for (const n of nodes) {
	const t = n.tags ?? {};
	let c = null;
	if (t.shop || POI_SHOP.has(t.amenity)) c = 'shop';
	else if (t.office || POI_OFFICE.has(t.amenity)) c = 'office';
	else if (POI_SCHOOL.has(t.amenity)) c = 'school';
	else if (POI_LEISURE.has(t.amenity)) c = 'leisure';
	if (c) pois.push({ p: P(n.lat, n.lon), c });
}
const POI_BIN = 50;
const poiGrid = new Map();
for (const q of pois) {
	const k = `${Math.floor(q.p[0] / POI_BIN)},${Math.floor(q.p[1] / POI_BIN)}`;
	if (!poiGrid.has(k)) poiGrid.set(k, []);
	poiGrid.get(k).push(q);
}
function poisIn(ring) {
	let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
	for (const p of ring) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
	const out = { shop: 0, office: 0, school: 0, leisure: 0 };
	for (let i = Math.floor(x0 / POI_BIN); i <= Math.floor(x1 / POI_BIN); i++) {
		for (let j = Math.floor(z0 / POI_BIN); j <= Math.floor(z1 / POI_BIN); j++) {
			for (const q of poiGrid.get(`${i},${j}`) ?? []) if (pointInRing(q.p, ring)) out[q.c]++;
		}
	}
	return out;
}

const RES = new Set(['apartments', 'residential', 'house', 'detached', 'terrace', 'semidetached_house', 'dormitory', 'bungalow']);
const OFF = new Set(['office', 'government', 'public', 'townhall', 'hospital', 'civic', 'fire_station']);
const COM = new Set(['retail', 'commercial', 'kiosk', 'supermarket', 'hotel', 'train_station']);
const IND = new Set(['industrial', 'warehouse', 'manufacture']);
const SCH = new Set(['school', 'kindergarten', 'university', 'college']);
const LEI = new Set(['church', 'cathedral', 'sports_centre', 'stadium', 'sports_hall', 'museum', 'theatre', 'cinema']);
const SKIP = new Set(['roof', 'bridge', 'construction', 'ruins', 'no', 'demolished']);
const FLOORS = {
	apartments: 5, residential: 5, dormitory: 5, office: 5, government: 4, public: 3, hotel: 6, retail: 2, commercial: 4,
	university: 4, college: 4, school: 3, kindergarten: 1, hospital: 5, church: 5, cathedral: 6, chapel: 2, train_station: 2,
	industrial: 2, warehouse: 2, house: 2, detached: 2, semidetached_house: 2, bungalow: 1, terrace: 3, sports_centre: 3,
	stadium: 4, museum: 4, theatre: 4, cinema: 3, townhall: 5, fire_station: 2,
};

function classify(t, area, poi, floors) {
	const b = t.building;
	if (SCH.has(b)) return 'sch';
	if (OFF.has(b)) return 'off';
	if (COM.has(b)) return 'com';
	if (IND.has(b)) return 'ind';
	if (LEI.has(b)) return 'lei';
	if (RES.has(b)) return 'res';
	if (b !== 'yes') return 'none'; // sheds, garages, allotment huts, boats…
	if (area < 40) return 'none';
	if (poi.school > 0) return 'sch';
	if (poi.office >= 2 || (poi.office >= 1 && poi.shop === 0 && area > 300)) return 'off';
	if (poi.leisure > 0 && area > 500) return 'lei';
	if (poi.shop >= 4 || (poi.shop >= 1 && floors <= 2)) return 'com';
	if (area > 4000 && poi.shop === 0) return 'off';
	return 'res';
}

function heightOf(t, area) {
	const h = parseFloat(t.height);
	if (h > 2 && h < 250) return { h, floors: Math.max(1, Math.round(h / 3.2)) };
	const lv = parseFloat(t['building:levels']);
	const rl = parseFloat(t['roof:levels']) || 0;
	if (lv > 0 && lv < 80) return { h: (lv + rl * 0.6) * 3.2 + 0.6, floors: Math.round(lv + rl * 0.6) };
	let floors = FLOORS[t.building];
	if (floors === undefined) floors = t.building === 'yes' ? (area < 60 ? 1 : area < 150 ? 2 : 5) : 1;
	return { h: floors * 3.2 + 0.6, floors };
}

const buildingWayIds = new Set(ways.filter(w => w.tags?.building).map(w => w.id));
const buildings = [];
const kindCount = {};
function addBuilding(t, outer, holes) {
	const area = ringArea(outer) - holes.reduce((s, h) => s + ringArea(h), 0);
	if (area < 12) return;
	const c = centroid(outer);
	if (!insideHex(c[0], c[1], R - 15)) return;
	const { h, floors } = heightOf(t, area);
	const poi = poisIn(outer);
	const k = classify(t, area, poi, floors);
	kindCount[k] = (kindCount[k] ?? 0) + 1;
	const rings = [simplifyRing(outer, 0.3), ...holes.map(hh => simplifyRing(hh, 0.3))].map(flat);
	buildings.push({ k, h: r1(h), f: floors, s: k === 'res' ? poi.shop : 0, r: rings });
}
for (const w of ways) {
	const t = w.tags ?? {};
	if (!t.building || SKIP.has(t.building)) continue;
	const rings = areaRings(w);
	if (rings.length) addBuilding(t, rings[0], []);
}
for (const rel of rels) {
	const t = rel.tags ?? {};
	if (!t.building || SKIP.has(t.building)) continue;
	const outerM = rel.members.filter(m => m.type === 'way' && m.role !== 'inner' && m.geometry);
	if (outerM.length && outerM.every(m => buildingWayIds.has(m.ref))) continue; // drawn by its own ways
	const outers = assembleRings(outerM.map(m => m.geometry.filter(Boolean).map(g => P(g.lat, g.lon))));
	const inners = assembleRings(rel.members.filter(m => m.type === 'way' && m.role === 'inner' && m.geometry).map(m => m.geometry.filter(Boolean).map(g => P(g.lat, g.lon))));
	for (const o of outers) addBuilding(t, o, inners.filter(i => pointInRing(i[0], o)));
}
console.log(`buildings ${buildings.length}`, kindCount);

// ── Roads ───────────────────────────────────────────────────────

const ROAD_CLS = {
	motorway: 'highway', trunk: 'highway', motorway_link: 'highway', trunk_link: 'arterial',
	primary: 'arterial', primary_link: 'arterial', secondary: 'arterial', secondary_link: 'collector',
	tertiary: 'collector', tertiary_link: 'collector', unclassified: 'local', residential: 'local', living_street: 'local',
};
const CLASS_IDX = { local: 0, collector: 1, arterial: 2, highway: 3 };
const GRADE_IDX = { ground: 0, bridge: 1, elevated: 2, tunnel: 3 };
const GRADE_Y = { ground: 0, bridge: 5, elevated: 5, tunnel: -6 };

const roadWays = ways.filter(w => ROAD_CLS[w.tags?.highway] && w.nodes?.length === w.geometry.length && w.tags.area !== 'yes');
const use = new Map();
for (const w of roadWays) {
	w.nodes.forEach((id, i) => use.set(id, (use.get(id) ?? 0) + (i === 0 || i === w.nodes.length - 1 ? 2 : 1)));
}
const gradeOfWay = t => (t.tunnel && t.tunnel !== 'no' && t.tunnel !== 'building_passage' ? 'tunnel' : t.bridge && t.bridge !== 'no' ? 'bridge' : 'ground');

const rNodes = []; // [x, z, y]
const rNodeKey = new Map();
const nodeGrades = new Map(); // node index → Set of grades touching it
function rNode(key, p, grade) {
	let id = key ? rNodeKey.get(key) : undefined;
	if (id === undefined) {
		id = rNodes.length;
		rNodes.push([p[0], p[1], 0]);
		if (key) rNodeKey.set(key, id);
	}
	if (!nodeGrades.has(id)) nodeGrades.set(id, new Set());
	nodeGrades.get(id).add(grade);
	return id;
}
const rSegs = []; // [a, b, cls, lanes, oneway, grade, speed]
for (const w of roadWays) {
	const t = w.tags;
	const cls = ROAD_CLS[t.highway];
	const grade = gradeOfWay(t);
	let pts = wayPts(w).map((p, i) => [p[0], p[1], w.nodes[i]]);
	let oneway = t.oneway === 'yes' || t.oneway === '1' || t.junction === 'roundabout' || t.highway === 'motorway' ? 1 : 0;
	if (t.oneway === '-1') { pts = pts.reverse(); oneway = 1; }
	const total = parseInt(t.lanes, 10);
	const lanes = total > 0 ? (oneway ? total : Math.max(1, Math.round(total / 2))) : 0;
	const speed = parseInt(t.maxspeed, 10) || 0;
	// Split at junctions, then clip each piece to the map.
	let piece = [pts[0]];
	const pieces = [];
	for (let i = 1; i < pts.length; i++) {
		piece.push(pts[i]);
		if ((use.get(pts[i][2]) ?? 0) >= 2 && i < pts.length - 1) { pieces.push(piece); piece = [pts[i]]; }
	}
	pieces.push(piece);
	for (const pc of pieces) {
		let run = [];
		const flush = () => {
			if (run.length >= 2) {
				const s = simplify(run, 2.5);
				let prev = -1;
				s.forEach((p, i) => {
					const isEnd = i === 0 || i === s.length - 1;
					const key = isEnd && p[3] ? `n${p[2]}` : null;
					const id = rNode(key, p, grade);
					if (!isEnd || !key) rNodes[id][2] = GRADE_Y[grade];
					if (prev >= 0 && prev !== id) rSegs.push([prev, id, CLASS_IDX[cls], lanes, oneway, GRADE_IDX[grade], speed]);
					prev = id;
				});
			}
			run = [];
		};
		for (const p of pc) {
			if (insideHex(p[0], p[1], R - 5)) run.push([p[0], p[1], p[2], 1]);
			else flush();
		}
		flush();
	}
}
// Junction elevation: ground if any ground road meets there.
for (const [id, set] of nodeGrades) {
	if (set.has('ground')) rNodes[id][2] = 0;
	else if (set.size === 1) rNodes[id][2] = GRADE_Y[[...set][0]];
}
// Keep connected pieces with enough road to matter.
{
	const parent = rNodes.map((_, i) => i);
	const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
	for (const s of rSegs) parent[find(s[0])] = find(s[1]);
	const len = new Map();
	for (const s of rSegs) {
		const k = find(s[0]);
		len.set(k, (len.get(k) ?? 0) + dist(rNodes[s[0]], rNodes[s[1]]));
	}
	console.log(`roads before pruning: ${rNodes.length} nodes, ${rSegs.length} segments, ${len.size} pieces`);
	const keepSeg = rSegs.filter(s => len.get(find(s[0])) >= 400);
	const used = new Map();
	const outNodes = [];
	const remap = i => {
		if (!used.has(i)) { used.set(i, outNodes.length); outNodes.push(rNodes[i].map(r1)); }
		return used.get(i);
	};
	const outSegs = keepSeg.map(s => [remap(s[0]), remap(s[1]), ...s.slice(2)]);
	rNodes.length = 0;
	rNodes.push(...outNodes);
	rSegs.length = 0;
	rSegs.push(...outSegs);
}
console.log(`roads: ${roadWays.length} ways → ${rNodes.length} nodes, ${rSegs.length} segments`);

// ── Rail: metro + S-train stations, tracks, lines ───────────────

const stationNodes = nodes
	.filter(n => n.tags && (n.tags.railway === 'station' || n.tags.railway === 'halt') && n.tags.name)
	.map(n => ({ name: n.tags.name, p: P(n.lat, n.lon), metro: n.tags.subway === 'yes' || n.tags.station === 'subway', stog: n.tags.light_rail === 'yes' || n.tags.station === 'light_rail' || n.tags.train === 'yes' }));

function railGrade(wayId, routeKind) {
	const t = railTags.get(wayId);
	if (!t) return routeKind === 'subway' ? 'tunnel' : 'ground';
	if (t.tunnel && t.tunnel !== 'no') return 'tunnel';
	if (t.bridge && t.bridge !== 'no') return 'elevated';
	if (t.layer && parseInt(t.layer, 10) < 0) return 'tunnel';
	return 'ground';
}

function chainOf(rel, kind) {
	const parts = rel.members
		.filter(m => m.type === 'way' && m.geometry && !/platform/.test(m.role))
		.map(m => {
			const g = railGrade(m.ref, kind);
			return m.geometry.filter(Boolean).map(q => [...P(q.lat, q.lon), g]);
		})
		.filter(p => p.length >= 2);
	if (!parts.length) return [];
	let chain = parts[0].slice();
	if (parts.length > 1) {
		const nx = parts[1];
		const dEnd = Math.min(dist(chain[chain.length - 1], nx[0]), dist(chain[chain.length - 1], nx[nx.length - 1]));
		const dStart = Math.min(dist(chain[0], nx[0]), dist(chain[0], nx[nx.length - 1]));
		if (dStart < dEnd) chain.reverse();
	}
	for (let i = 1; i < parts.length; i++) {
		let p = parts[i];
		const end = chain[chain.length - 1];
		if (dist(end, p[p.length - 1]) < dist(end, p[0])) p = p.slice().reverse();
		chain = chain.concat(dist(end, p[0]) < 0.5 ? p.slice(1) : p);
	}
	return chain;
}

function cumulative(chain) {
	const cum = [0];
	for (let i = 1; i < chain.length; i++) cum.push(cum[i - 1] + dist(chain[i - 1], chain[i]));
	return cum;
}

function project(chain, cum, p) {
	let best = { d: Infinity, s: 0, i: 0 };
	for (let i = 0; i + 1 < chain.length; i++) {
		const a = chain[i], b = chain[i + 1];
		const dx = b[0] - a[0], dz = b[1] - a[1];
		const l2 = dx * dx + dz * dz || 1e-9;
		const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
		const d = Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dz);
		if (d < best.d) best = { d, s: cum[i] + t * Math.sqrt(l2), i };
	}
	return best;
}

function pointAt(chain, cum, s) {
	let i = 0;
	while (i + 2 < chain.length && cum[i + 1] < s) i++;
	const seg = cum[i + 1] - cum[i] || 1e-9;
	const t = Math.max(0, Math.min(1, (s - cum[i]) / seg));
	const a = chain[i], b = chain[i + 1];
	return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, t < 0.5 ? a[2] : b[2]];
}

function sliceChain(chain, cum, s0, s1) {
	const out = [pointAt(chain, cum, s0)];
	if (s0 <= s1) { for (let i = 0; i < chain.length; i++) if (cum[i] > s0 && cum[i] < s1) out.push(chain[i]); }
	else { for (let i = chain.length - 1; i >= 0; i--) if (cum[i] < s0 && cum[i] > s1) out.push(chain[i]); }
	out.push(pointAt(chain, cum, s1));
	return out;
}

/** DP per run of equal grade, so tunnel portals stay where they are. */
function simplifyTrack(pts) {
	const out = [];
	let start = 0;
	for (let i = 1; i <= pts.length; i++) {
		if (i === pts.length || pts[i][2] !== pts[start][2]) {
			const run = simplify(pts.slice(start, Math.min(i + 1, pts.length)), 2);
			out.push(...(out.length ? run.slice(1) : run));
			start = i;
		}
	}
	return out;
}

const routesByRef = new Map();
for (const rel of rels) {
	const t = rel.tags ?? {};
	if ((t.route !== 'subway' && t.route !== 'light_rail') || !t.ref) continue;
	const stops = rel.members.filter(m => m.type === 'node' && /^stop/.test(m.role) && m.lat !== undefined);
	const inMap = stops.filter(m => { const p = P(m.lat, m.lon); return insideHex(p[0], p[1], R - 40); }).length;
	const prev = routesByRef.get(t.ref);
	if (!prev || inMap > prev.inMap) routesByRef.set(t.ref, { rel, inMap });
}

const stations = []; // { name, x, z, y, kind }
const stationIdx = new Map();
const tracks = new Map(); // "a-b" → { a, b, pts }
const lines = [];
for (const [ref, { rel }] of [...routesByRef].sort((a, b) => a[0].localeCompare(b[0]))) {
	const t = rel.tags;
	const kind = t.route === 'subway' ? 'metro' : 'stog';
	const chain = chainOf(rel, t.route);
	if (chain.length < 2) continue;
	const cum = cumulative(chain);
	// Stops on the track, named after the nearest station of the same system.
	const stops = [];
	for (const m of rel.members) {
		if (m.type !== 'node' || !/^stop/.test(m.role) || m.lat === undefined) continue;
		const p = P(m.lat, m.lon);
		const st = stationNodes
			.filter(s => (kind === 'metro' ? s.metro : s.stog || !s.metro))
			.map(s => ({ s, d: dist(s.p, p) }))
			.sort((a, b) => a.d - b.d)[0];
		const name = st && st.d < 400 ? st.s.name : null;
		if (!name || (stops.length && stops[stops.length - 1].name === name)) continue;
		const pr = project(chain, cum, p);
		stops.push({ name, p, s: pr.s, off: pr.d, inside: insideHex(p[0], p[1], R - 40) });
	}
	const circular = ref === 'M3' || (stops.length > 2 && stops[0].name === stops[stops.length - 1].name);
	if (circular && stops.length > 2 && stops[0].name === stops[stops.length - 1].name) stops.pop();
	let seq = stops;
	if (circular) {
		const firstOut = seq.findIndex(s => !s.inside);
		if (firstOut >= 0) seq = seq.slice(firstOut).concat(seq.slice(0, firstOut));
	}
	const runs = [];
	let cur = [];
	for (const s of seq) {
		if (s.inside && s.off < 60) cur.push(s);
		else { if (cur.length) runs.push(cur); cur = []; }
	}
	if (cur.length) runs.push(cur);
	const kept = runs.filter(r => r.length >= 2);
	if (!kept.length) { console.log(`line ${ref}: fewer than two stations on the map, skipped`); continue; }
	// A line that leaves the map and comes back (the City Circle) becomes one line per stretch.
	for (const run of kept) {
	const allInside = runs.length === 1 && run.length === seq.length;
	const ids = [];
	for (const s of run) {
		const key = `${kind}:${s.name}`;
		if (!stationIdx.has(key)) {
			const q = pointAt(chain, cum, s.s);
			stationIdx.set(key, stations.length);
			stations.push({ name: s.name, x: r1(q[0]), z: r1(q[1]), y: GRADE_Y[q[2]], kind });
		}
		ids.push(stationIdx.get(key));
	}
	const pairs = [];
	for (let i = 0; i + 1 < run.length; i++) pairs.push([i, i + 1]);
	if (circular && allInside) pairs.push([run.length - 1, 0]);
	for (const [i, j] of pairs) {
		const a = ids[i], b = ids[j];
		const key = a < b ? `${a}-${b}` : `${b}-${a}`;
		if (tracks.has(key)) continue;
		let s0 = run[i].s, s1 = run[j].s;
		let pts = sliceChain(chain, cum, s0, s1);
		const along = pts.reduce((acc, p, k) => (k ? acc + dist(pts[k - 1], p) : 0), 0);
		const straight = dist([stations[a].x, stations[a].z], [stations[b].x, stations[b].z]);
		if (along > straight * 2.5 + 300) {
			if (circular && s1 < s0) {
				// The ring wraps past the chain's start.
				pts = sliceChain(chain, cum, s0, cum[cum.length - 1]).concat(sliceChain(chain, cum, 0, s1).slice(1));
			} else pts = [[stations[a].x, stations[a].z, pts[0][2]], [stations[b].x, stations[b].z, pts[pts.length - 1][2]]];
		}
		pts = simplifyTrack(pts);
		pts[0] = [stations[a].x, stations[a].z, pts[0][2]];
		pts[pts.length - 1] = [stations[b].x, stations[b].z, pts[pts.length - 1][2]];
		tracks.set(key, { a, b, pts: pts.flatMap(p => [r1(p[0]), r1(p[1]), GRADE_IDX[p[2]]]) });
	}
	const name = kind === 'metro' ? ref : `S-tog ${ref}`;
	lines.push({ ref, name, color: t.colour || (kind === 'metro' ? '#007d58' : '#e64415'), kind, stops: ids, circular: circular && allInside });
	console.log(`line ${name}: ${run.map(s => s.name).join(' → ')}${circular && allInside ? ' (ring)' : ''}`);
	}
}
// Lines calling at exactly the same stations (M1/M2, the S-train core) run as one
// service with their combined frequency: riders take whichever train comes first.
{
	const merged = new Map();
	for (const l of lines) {
		const fwd = l.stops.join(','), rev = l.stops.slice().reverse().join(',');
		const key = `${l.kind}|${fwd < rev ? fwd : rev}|${l.circular}`;
		const m = merged.get(key);
		if (m) { m.refs.push(l.ref); m.services++; }
		else merged.set(key, { ...l, refs: [l.ref], services: 1 });
	}
	lines.length = 0;
	for (const m of merged.values()) {
		const refs = m.refs.filter((r, i) => m.refs.indexOf(r) === i);
		m.name = m.kind === 'metro' ? refs.join('/') : `S-tog ${refs.join('/')}`;
		delete m.refs;
		lines.push(m);
		console.log(`service ${m.name}: ${m.services} line(s)`);
	}
}
// Stretches of one line (the City Circle cut by the map edge) get told apart by their ends.
for (const l of lines) {
	if (lines.filter(o => o.name === l.name).length > 1) l.name = `${l.name} ${stations[l.stops[0]].name}–${stations[l.stops[l.stops.length - 1]].name}`;
}
console.log(`stations ${stations.length}, track sections ${tracks.size}, lines ${lines.length}: ${lines.map(l => l.name).join(', ')}`);

// ── Write ───────────────────────────────────────────────────────

const out = {
	name: NAME,
	source: 'OpenStreetMap contributors (ODbL)',
	osmTimestamp: raw.osm3s?.timestamp_osm_base,
	origin: { lat: LAT0, lon: LON0 },
	hexRadius: R,
	ground: { x0: X0, z0: Z0, cell: CELL, w: W, h: H, rle },
	waterRects,
	buildings,
	roads: { nodes: rNodes, segs: rSegs },
	stations,
	tracks: [...tracks.values()],
	lines,
};
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(out));
console.log(`wrote ${outPath} (${(fs.statSync(outPath).size / 1e6).toFixed(1)} MB)`);
