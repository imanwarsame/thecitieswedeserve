import type { Simulation } from '../Simulation';
import type { Vec2 } from '../core/types';
import type { Inspection } from '../worker/protocol';
import { tripPosition } from '../agents/position';
import { vehiclePositions } from '../transit/vehicles';
import { segmentFreeFlowMin } from '../network/Network';
import { counts } from '../agents/population';
import { TRANSIT_SPECS } from '../config';
import { BUILDING_NAME } from '../land/openings';
import { monthLabel } from '../calendar';

/**
 * Click inspection. Picks the closest thing under the cursor in priority
 * order: moving agent → transit vehicle → stop → building → road segment.
 */
export function inspectAt(sim: Simulation, at: Vec2, time: number, radius: number): Inspection {
	const st = sim.state;
	const nodes = st.network.nodes;

	// Agents and freight
	let bestTrip = -1, bestD = radius * 0.6;
	for (const t of st.trips) {
		if (!t) continue;
		const p = tripPosition(t, nodes, sim.patterns, time);
		if (!p || p.leg.mode === 'bus' || p.leg.mode === 'metro') continue;
		const d = Math.hypot(p.x - at.x, p.z - at.z);
		if (d < bestD) { bestD = d; bestTrip = t.id; }
	}
	if (bestTrip >= 0) {
		const trip = st.trips[bestTrip]!;
		const person = trip.person >= 0 ? st.persons[trip.person] : null;
		const seg = trip.bottleneckSeg >= 0 ? st.network.segments[trip.bottleneckSeg] : null;
		return {
			kind: 'agent', trip,
			person: person ? { id: person.id, role: person.role, home: person.home, work: person.work, car: person.car, expectedCommuteMin: person.expectedCommuteMin } : null,
			homeName: buildingName(sim, trip.origin),
			destName: buildingName(sim, trip.dest),
			bottleneck: seg ? { seg: seg.id, vc: trip.bottleneckVC, name: 'the busiest street on the way' } : null,
		};
	}

	// Transit vehicles
	for (const p of sim.patterns.values()) {
		for (const v of vehiclePositions(p, nodes, time)) {
			if (Math.hypot(v.x - at.x, v.z - at.z) > radius * 0.8) continue;
			const line = st.lines[p.lineId]!;
			const load = p.capacityPerHour > 0 ? (st.flows.ride[`${p.lineId}:${v.legIdx}`] ?? 0) / p.capacityPerHour : 0;
			const next = nodes[p.stops[(v.legIdx + 1) % p.stops.length]];
			return { kind: 'vehicle', line: p.lineId, lineName: line.name, mode: p.mode, load, capacityPerHour: p.capacityPerHour, headwayMin: p.headwayMin, nextStop: next?.stopName ?? '' };
		}
	}

	// Stops
	const stop = sim.net.nearestNode(at, radius, n => !!n.stop);
	if (stop) {
		const lines = st.lines.filter(l => l && l.stops.includes(stop.id)).map(l => ({ id: l!.id, name: l!.name, color: l!.color }));
		const cap = TRANSIT_SPECS[stop.stop!].stopCapacityPerHour;
		const use = st.flows.stopUse[stop.id] ?? 0;
		return { kind: 'stop', node: stop.id, name: stop.stopName, mode: stop.stop!, lines, usePerHour: use, capacityPerHour: cap, crowding: use / cap };
	}

	// Buildings
	let bestB = -1;
	let bd = radius * 1.5;
	for (const b of sim.buildingsNear(at, radius * 1.5)) {
		const d = Math.hypot(b.x - at.x, b.z - at.z);
		if (d < bd) { bd = d; bestB = b.id; }
	}
	const segHit = sim.net.nearestSegment(at, radius);
	if (bestB >= 0 && (!segHit || bd < segHit.d * 1.5)) return inspectBuilding(sim, bestB);

	if (segHit) {
		const s = segHit.seg;
		let timeMin = segmentFreeFlowMin(s);
		let vc = 0;
		for (let e = 0; e < sim.roads.edgeCount; e++) {
			if (sim.roads.seg[e] !== s.id) continue;
			timeMin = Math.max(timeMin, sim.roads.time[e]);
			vc = Math.max(vc, sim.roads.vc[e]);
		}
		return {
			kind: 'segment', seg: s,
			volAB: st.flows.volAB[s.id] ?? 0, volBA: st.flows.volBA[s.id] ?? 0, vc,
			timeMin, freeMin: segmentFreeFlowMin(s), walk: st.flows.walk[s.id] ?? 0,
			busPerHour: (sim.busPceBySeg.get(s.id) ?? 0) / TRANSIT_SPECS.bus.pce,
		};
	}
	return { kind: 'none' };
}

export function inspectBuilding(sim: Simulation, id: number): Inspection {
	const st = sim.state;
	const b = st.buildings[id]!;
	const { residents, assigned } = counts(sim);
	let commuteSum = 0, n = 0;
	for (const p of st.persons) {
		if (!p || p.home !== id || p.lastCommuteMin <= 0) continue;
		commuteSum += p.lastCommuteMin;
		n++;
	}
	const problems: string[] = [];
	const access = sim.access.get(id);
	if (b.openAt > st.tick) problems.push(`Being built. Opens ${monthLabel(Math.round(b.openAt / 1440))}.`);
	if (b.darkHours >= 1) problems.push(`No electricity for ${Math.round(b.darkHours)} hours on a typical day last month.`);
	if (b.dryHours >= 1) problems.push(`No water for ${Math.round(b.dryHours)} hours on a typical day last month.`);
	if (!access) problems.push('No street access within 320 m: nobody can get here.');
	if (b.abandoned) problems.push('Abandoned.');
	if (b.kind === 'commercial') {
		if (b.goodsNeeded > 0 && b.goodsYesterday < b.goodsNeeded * 0.6) problems.push(`Short of goods (${b.goodsYesterday}/${b.goodsNeeded} truckloads).`);
		if (b.visitsYesterday < b.capacity * 1.2) problems.push('Few customers: hard to reach, or too much competition.');
	}
	if ((b.kind === 'office' || b.kind === 'commercial' || b.kind === 'industrial') && assigned[id] * st.agentScale < b.capacity * 0.5 && b.openAt <= st.tick) {
		problems.push('Not enough workers can reach this place.');
	}
	if (b.kind === 'residential') {
		if (n && commuteSum / n > 50) problems.push(`Long commutes (${Math.round(commuteSum / n)} minutes on average).`);
		if (b.daysUnserviced > 4 && sim.day > 3) problems.push('No service vehicle visits: build a service depot nearby.');
	}
	return {
		kind: 'building', building: b,
		residents: residents[id] * st.agentScale,
		workers: b.workersYesterday,
		assigned: assigned[id] * st.agentScale,
		landValue: b.landValue,
		accessNode: access?.node ?? -1,
		commute: n ? commuteSum / n : 0,
		problems,
	};
}

function buildingName(sim: Simulation, id: number): string {
	const b = sim.state.buildings[id];
	if (!b) return id < 0 ? 'Outside the city' : '—';
	if (b.kind === 'residential') return 'home';
	return (BUILDING_NAME[b.kind] ?? b.kind).toLowerCase();
}
