import { useState } from 'react';
import type { LineDiagnosis as Diagnosis } from '../../sim/telemetry/diagnose';
import { useCity } from './CityContext';
import { int } from './format';
import s from './hud.module.css';

/**
 * "Why so few riders?": asks the simulation to check a line's stations
 * (street access, homes and jobs nearby, passengers) and, for people who
 * live near one station and work near another, which mode is quickest.
 */
export function LineDiagnosis({ line, riders }: { line: number; riders: number }) {
	const { client } = useCity();
	const [d, setD] = useState<Diagnosis | null>(null);
	const [busy, setBusy] = useState(false);
	const run = async () => {
		setBusy(true);
		setD(await client.query<Diagnosis | null>({ kind: 'diagnoseLine', line }));
		setBusy(false);
	};
	return (
		<div className={s.diag}>
			<button type="button" className={s.btn} onClick={() => void run()} disabled={busy} aria-expanded={!!d}>
				{busy ? 'Checking…' : d ? 'Check again' : riders < 50 ? 'Why so few riders?' : 'Check this line'}
			</button>
			{d && (
				<>
					<ul className={s.diagFindings}>
						{d.findings.length ? d.findings.map(f => <li key={f}>{f}</li>) : <li>No problems found.</li>}
					</ul>
					{d.commuters > 0 && (
						<div className={s.rows}>
							<span>Commuters between its stations</span><span>{int(d.commuters)}</span>
							<span>…quickest by this line</span><span>{int(d.lineBest)}</span>
							<span>…quickest on foot</span><span>{int(d.walkBest)}</span>
							<span>…quickest by car</span><span>{int(d.carBest)}</span>
							{d.otherTransitBest > 0 && <><span>…quickest by another line</span><span>{int(d.otherTransitBest)}</span></>}
						</div>
					)}
					<table className={s.table}>
						<thead><tr><th>Station</th><th className={s.num} title="Residents within 600 m">Homes</th><th className={s.num} title="Jobs within 600 m">Jobs</th><th className={s.num} title="Boardings + alightings, last 24 h">Pax 24 h</th></tr></thead>
						<tbody>
							{d.stations.map(st => (
								<tr key={st.node}>
									<td>{st.name}{st.streetLinks === 0 && <span className={s.warn}> · no street access</span>}</td>
									<td className={s.num}>{int(st.residents)}</td>
									<td className={s.num}>{int(st.jobs)}</td>
									<td className={s.num}>{int(st.usage24)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</>
			)}
		</div>
	);
}
