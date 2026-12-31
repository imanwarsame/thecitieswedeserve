import { ECONOMY, GRADE_SPECS, RAIL, TRANSIT_SPECS } from '../../sim/config';
import type { ImpactReport } from '../../sim/state';
import type { SimClient } from '../../sim/worker/SimClient';
import { firmSupply } from '../../sim/utilities/utilities';
import { appraise, housingLines, rideBreakEven, rideLines, roadBreakEven, roadLines, serviceBreakEven, serviceLines, supplyLines, type Appraisal, type CityRates } from '../../sim/game/costBenefit';
import { int, last24, money } from './format';

export function cityRates(client: SimClient): CityRates {
	const tel = client.telemetry!;
	const sum = tel.summary;
	return { taxRates: tel.economy.taxRates, servicesFunding: tel.economy.funding.services, workShare: sum?.population ? ((sum.employed + sum.unemployed) / sum.population) * ECONOMY.settledEmployment : 0.57 };
}

/** "€1.80 back for every €1" */
export const perEuro = (ratio: number): string => `€${ratio.toFixed(2)}`;

export function fundText(a: Appraisal): string {
	if (a.fundYears === null) return `Costs the city fund ${money(-a.fundPerYear)} a year to run`;
	return a.fundYears <= 100 ? `Repays the city fund in ${Math.max(1, Math.round(a.fundYears))} years` : 'Never repays the city fund';
}

interface Result { a: Appraisal; basis: string }

/** The analysis for a finished or planned project, or a sentence saying why there is none yet. */
export function analyse(client: SimClient, r: ImpactReport, now: number): Result | string | null {
	const tel = client.telemetry;
	if (!tel) return null;
	const kind = r.target?.kind;
	const open = now >= r.opensAt;
	const fullDay = now >= r.opensAt + 1440;
	const uses = last24(r.usage, r.usageNow ?? 0);
	const building = r.target?.building !== undefined ? client.buildings.buildings[r.target.building] : undefined;

	switch (kind) {
		case 'housing': {
			if (!building) return null;
			const people = fullDay ? r.usageNow ?? 0 : building.capacity;
			return { a: appraise(r.cost, housingLines(building.homes, building.capacity, people, cityRates(client))), basis: fullDay ? `with the ${int(people)} people living here now` : 'once every home is taken' };
		}
		case 'power': case 'water':
			if (!building) return null;
			return { a: appraise(r.cost, supplyLines(building.kind, building.rating, firmSupply(building.kind, building.rating), r.avoided ?? 0)), basis: open ? 'at its rated output and today\'s prices' : 'forecast, once it is open' };
		case 'service': {
			if (!building) return null;
			const need = serviceBreakEven(building.kind);
			if (need === null) return null;
			if (!fullDay) return `Worth its price at about ${int(need)} visits a day. The analysis follows once it has been open for a day.`;
			return { a: appraise(r.cost, serviceLines(building.kind, uses)!), basis: `at the last day's ${int(uses)} visits; worth its price from ${int(need)}` };
		}
		case 'road': {
			if (!r.after) return 'The analysis follows after a day of traffic.';
			const saved = r.before.avgCommuteMin - r.after.avgCommuteMin;
			// Smaller changes than this are day-to-day noise, not the road.
			if (Math.abs(saved) < 0.05) return `Too small to show in the average commute. It is worth its price if it saves each commuter ${roadBreakEven(r.cost, r.after.employed).toFixed(1)} seconds a trip.`;
			return { a: appraise(r.cost, roadLines(r.cost, saved, r.after.employed)), basis: 'from the change in the average commute, which other projects also move' };
		}
		case 'track': case 'stop': return 'Counted with the line that uses it.';
		case 'line': {
			const line = client.lines.lines[r.lines[0]];
			const p = client.patterns.get(r.lines[0]);
			if (!line || !p?.valid) return null;
			// The line pays for the track and stations the player built for it.
			const segs = new Set(p.legs.flatMap(l => l.segs));
			const built = tel.impacts.filter(o => (o.target?.kind === 'track' && o.target.segs?.some(x => segs.has(x))) || (o.target?.kind === 'stop' && o.target.node !== undefined && line.stops.includes(o.target.node)));
			const cost = r.cost + built.reduce((sum, o) => sum + o.cost, 0);
			const spec = TRANSIT_SPECS[line.mode];
			let track = 0;
			const mine = new Set(built.flatMap(o => o.target?.segs ?? []));
			for (const id of mine) { const seg = client.network.segments[id]; if (seg) track += seg.length * RAIL.upkeepPerMetreMonth * GRADE_SPECS[seg.grade].upkeepMultiplier; }
			const upkeep = line.vehicles * spec.vehicleUpkeepMonth + built.filter(o => o.target?.kind === 'stop').length * spec.stopUpkeepMonth + track;
			const fares = tel.economy.policy.fareFactor;
			const need = rideBreakEven(line.mode, cost, fares, upkeep);
			if (!fullDay) return `Worth its price at about ${int(need)} riders a day. The analysis follows after a day of service.`;
			return { a: appraise(cost, rideLines(line.mode, uses, fares, upkeep)), basis: `at the last day's ${int(uses)} riders; worth its price from ${int(need)}${built.length ? (line.mode === 'bus' ? '. Includes its stops' : '. Includes the track and stations built for it, not the depot') : ''}` };
		}
		case 'policy': {
			const [group, tax] = (r.policyKey ?? '').split(':');
			const rates = r.label.match(/([\d.]+)% → ([\d.]+)%/);
			if (group !== 'tax' || !rates || !(tax in tel.economy.taxBase)) return null;
			const base = tel.economy.taxBase[tax as keyof typeof tel.economy.taxBase];
			const move = (base * 12 * (Number(rates[2]) - Number(rates[1]))) / 100;
			if (!move) return null;
			return move > 0
				? `Moves about ${money(move)} a year from ${tax === 'business' ? 'businesses' : 'residents'} to the city fund. It creates no value by itself: that depends on what you spend it on.`
				: `Leaves about ${money(-move)} a year more with ${tax === 'business' ? 'businesses' : 'residents'}, and the city fund that much poorer.`;
		}
		default: return null;
	}
}
