import type { Simulation } from '../Simulation';
import { addNode, addSegment } from '../network/Network';
import { GRADE_BY_INDEX } from '../network/baseline';
import { GRADE_SPECS } from '../config';
import type { Grade } from '../core/types';

/**
 * The city's existing rail network, founded with the city: stations, the
 * track between them and the lines that run on it (city file from OSM).
 */
export interface TransitDef {
	stations: { name: string; x: number; z: number; y: number }[];
	/** Track between two stations: pts = [x, z, gradeIndex, ...], first and last at the stations. */
	tracks: { a: number; b: number; pts: number[] }[];
	lines: { name: string; color: string; stops: number[]; circular: boolean; headwayMin: number }[];
}

const RAIL_SPEED_KMH = 70;

export function importTransit(sim: Simulation, t: TransitDef): void {
	const st = sim.state;
	const net = st.network;
	const station = t.stations.map(s => {
		const id = addNode(net, s.x, s.z, s.y);
		const n = net.nodes[id]!;
		n.stop = 'metro';
		n.stopName = s.name;
		return id;
	});
	for (const tr of t.tracks) {
		const count = tr.pts.length / 3;
		let prev = station[tr.a];
		let prevGrade: Grade = GRADE_BY_INDEX[tr.pts[2]] ?? 'ground';
		for (let i = 1; i < count; i++) {
			const g: Grade = GRADE_BY_INDEX[tr.pts[i * 3 + 2]] ?? 'ground';
			const id = i === count - 1 ? station[tr.b] : addNode(net, tr.pts[i * 3], tr.pts[i * 3 + 1], GRADE_SPECS[g].elevation);
			// Portals: a segment between grades takes the deeper/higher one so it renders as a ramp.
			const grade: Grade = g === prevGrade ? g : g === 'tunnel' || prevGrade === 'tunnel' ? 'tunnel' : 'elevated';
			if (id !== prev) addSegment(net, prev, id, { kind: 'rail', roadClass: 'local', lanes: 1, oneWay: false, speedKmh: RAIL_SPEED_KMH, grade });
			prev = id;
			prevGrade = g;
		}
	}
	// Each line needs a depot on its track; put one at its first station.
	for (const l of t.lines) {
		const n = net.nodes[station[l.stops[0]]];
		if (n) n.depot = true;
	}
	net.version++;

	const created: number[] = [];
	for (const l of t.lines) {
		const id = st.lines.length;
		st.lines.push({ id, name: l.name, mode: 'metro', color: l.color, stops: l.stops.map(i => station[i]), circular: l.circular, vehicles: 1 });
		created.push(id);
	}
	sim.markLinesDirty();
	sim.ensureDerived();
	// Enough trains for the real timetable's frequency.
	t.lines.forEach((l, k) => {
		const line = st.lines[created[k]]!;
		const p = sim.patterns.get(line.id);
		if (p?.valid && p.cycleMin > 0) line.vehicles = Math.max(2, Math.ceil(p.cycleMin / l.headwayMin));
	});
	sim.markLinesDirty();
	sim.ensureDerived();
}
