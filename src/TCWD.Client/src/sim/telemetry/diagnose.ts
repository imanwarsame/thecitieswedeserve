import type { Simulation } from '../Simulation';
import { BEHAVIOUR } from '../config';
import { WORKPLACE_KINDS } from '../agents/population';

/** Walking distance people accept to reach a station when deciding where it "serves". */
const CATCHMENT_M = 600;
const SAMPLE_MAX = 400;

export interface StationDiagnosis {
	node: number;
	name: string;
	/** Streets within reach of the entrance; 0 means nobody can get in. */
	streetLinks: number;
	residents: number;
	jobs: number;
	/** Boardings + alightings over the last 24 hours. */
	usage24: number;
}

export interface LineDiagnosis {
	line: number;
	valid: boolean;
	errors: string[];
	stations: StationDiagnosis[];
	avgSpacingM: number;
	/** People who live near one station and work near another (scaled to real people). */
	commuters: number;
	/** …for whom a route using this line is the cheapest option. */
	lineBest: number;
	walkBest: number;
	carBest: number;
	otherTransitBest: number;
	/** Plain-language findings, most important first. */
	findings: string[];
}

/**
 * Why is (or isn't) a line used? Looks at station access, homes and jobs
 * around each station, and, for real commuters who live near one station and
 * work near another, compares what each mode would cost them right now.
 */
export function diagnoseLine(sim: Simulation, lineId: number): LineDiagnosis | null {
	const st = sim.state;
	const line = st.lines[lineId];
	const p = sim.patterns.get(lineId);
	if (!line || !p) return null;
	const scale = st.agentScale;
	const nodes = st.network.nodes;
	const stopIds = [...new Set(line.stops)];

	// Station catchments.
	const stationOf = (x: number, z: number): number => {
		let best = -1, bd = Infinity;
		for (const id of stopIds) {
			const n = nodes[id];
			if (!n) continue;
			const d = (x - n.x) ** 2 + (z - n.z) ** 2;
			if (d <= CATCHMENT_M ** 2 && d < bd) { bd = d; best = id; }
		}
		return best;
	};

	const residents = new Map<number, number>();
	const jobs = new Map<number, number>();
	for (const b of st.buildings) {
		if (!b || b.abandoned) continue;
		const s = stationOf(b.x, b.z);
		if (s < 0) continue;
		if (WORKPLACE_KINDS.includes(b.kind)) jobs.set(s, (jobs.get(s) ?? 0) + b.capacity);
	}
	for (const person of st.persons) {
		if (!person) continue;
		const h = st.buildings[person.home];
		if (!h) continue;
		const s = stationOf(h.x, h.z);
		if (s >= 0) residents.set(s, (residents.get(s) ?? 0) + scale);
	}

	const stations: StationDiagnosis[] = stopIds.map(id => {
		const n = nodes[id]!;
		const links = n ? sim.net.nodesWithin(n, BEHAVIOUR.stationAccessRadiusM, o => o.id !== id && sim.net.nodeHasKind(o.id, 'road')).length : 0;
		const hours = st.telemetry.stopUseHours?.[id] ?? [];
		return {
			node: id,
			name: n?.stopName || `#${id}`,
			streetLinks: links,
			residents: residents.get(id) ?? 0,
			jobs: Math.round(jobs.get(id) ?? 0),
			usage24: Math.round(hours.reduce((a, b) => a + b, 0) + (st.flows.curStopUse[id] ?? 0)),
		};
	});

	let spacing = 0, gaps = 0;
	for (let i = 1; i < line.stops.length; i++) {
		const a = nodes[line.stops[i - 1]], b = nodes[line.stops[i]];
		if (a && b && a.id !== b.id) { spacing += Math.hypot(a.x - b.x, a.z - b.z); gaps++; }
	}
	const avgSpacingM = gaps ? spacing / gaps : 0;
	const lineLengthM = p.lengthM / (line.circular ? 1 : 2); // ping-pong patterns cover the line twice

	// Commuters between different station catchments, and their cheapest mode.
	let commuters = 0, lineBest = 0, walkBest = 0, carBest = 0, otherTransitBest = 0, sampled = 0;
	const sample: { home: number; work: number; car: boolean }[] = [];
	for (const person of st.persons) {
		if (!person || person.work < 0) continue;
		const h = st.buildings[person.home], w = st.buildings[person.work];
		if (!h || !w) continue;
		const sh = stationOf(h.x, h.z), sw = stationOf(w.x, w.z);
		if (sh < 0 || sw < 0 || sh === sw) continue;
		commuters += scale;
		if (sample.length < SAMPLE_MAX) sample.push({ home: person.home, work: person.work, car: person.car });
	}
	if (p.valid) {
		for (const c of sample) {
			const m = sim.router.modeCosts(c.home, c.work, c.car);
			const best = Math.min(m.walk, m.car, m.transit);
			if (!isFinite(best)) continue;
			sampled++;
			if (m.transit === best && m.transitLines.includes(lineId)) lineBest++;
			else if (m.transit === best) otherTransitBest++;
			else if (m.walk === best) walkBest++;
			else carBest++;
		}
	}
	const k = sampled ? commuters / sampled : 0;
	const d: LineDiagnosis = {
		line: lineId, valid: p.valid, errors: p.errors, stations, avgSpacingM,
		commuters: Math.round(commuters),
		lineBest: Math.round(lineBest * k), walkBest: Math.round(walkBest * k), carBest: Math.round(carBest * k), otherTransitBest: Math.round(otherTransitBest * k),
		findings: [],
	};

	// Findings, most important first.
	const f = d.findings;
	if (!p.valid) f.push(`The line is not running: ${p.errors[0] ?? 'see the line settings'}.`);
	for (const s of stations) if (s.streetLinks === 0) f.push(`Station ${s.name} has no street within ${BEHAVIOUR.stationAccessRadiusM} m, so nobody can walk to it. Move it next to a street or build a road to it.`);
	const quiet = stations.filter(s => s.residents < 50 && s.jobs < 50);
	if (quiet.length && quiet.length < stations.length) f.push(`${quiet.map(s => s.name).join(', ')} ${quiet.length === 1 ? 'has' : 'have'} almost no homes or jobs within ${CATCHMENT_M} m.`);
	if (p.valid && d.commuters === 0) {
		f.push(`Nobody lives near one of its stations and works near another, so it doesn't connect any commutes yet. Extend it from where people live to where they work.`);
	} else if (p.valid && sampled) {
		const share = lineBest / sampled;
		if (share >= 0.15) f.push(`About ${d.lineBest.toLocaleString()} of the ${d.commuters.toLocaleString()} commuters between its stations would be quickest by this line. Riders build up through the day: the busiest hours are 7–9 and 16–18.`);
		else {
			const top = Math.max(walkBest, carBest, otherTransitBest);
			if (top === walkBest) {
				f.push(avgSpacingM < 650
					? `For most trips between its stations, walking is quicker: stations are only ${Math.round(avgSpacingM)} m apart. Space them 800 m or more apart so each ride saves real time.`
					: `For most trips between its stations, walking is quicker: they are short (the line is ${(lineLengthM / 1000).toFixed(1)} km end to end). A metro wins on longer trips, so extend it across the city to where people travel further.`);
			}
			else if (top === carBest) f.push(`For most trips between its stations, driving is quicker. More frequent trains, more stations near homes, or tolls/parking limits would shift them.`);
			else f.push(`Most trips between its stations are quicker on another transit line.`);
		}
	}
	return d;
}
