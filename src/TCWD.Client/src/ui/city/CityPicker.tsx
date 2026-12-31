import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { CityStore, type CityMeta } from '../../persistence/CityStore';
import { monthLabel } from '../../sim/calendar';
import { int, money } from './format';
import s from './hud.module.css';

/**
 * Start screen: found a new city on the Copenhagen model, or continue one
 * saved in this browser (IndexedDB). Nothing leaves the machine.
 */
export function CityPicker({ onNew, onOpen, busy, error }: { onNew: (name: string) => void; onOpen: (id: string) => void; busy: string | null; error: string | null }) {
	const [cities, setCities] = useState<CityMeta[] | null>(null);
	const [name, setName] = useState('Copenhagen');

	const refresh = () => { CityStore.list().then(setCities, () => setCities([])); };
	useEffect(refresh, []);

	return (
		<div className={`${s.sheet} ${s.ticked} ${s.picker}`} role="dialog" aria-label="Choose a city">
			<div className={s.pickerHead}>
				<span className={s.label}>The Cities We Deserve</span>
				<h1 className={s.pickerTitle}>Run Copenhagen for four years.</h1>
				<p className={s.hint}>Build homes, power, water and transport with the city's money, set the taxes, and see what each decision does to the people who live there. Cities are saved in this browser.</p>
			</div>
			<div className={s.pickerBody}>
				<form className={s.field} onSubmit={e => { e.preventDefault(); if (name.trim()) onNew(name.trim()); }}>
					<span className={s.label}>New city</span>
					<div style={{ display: 'flex', gap: 8 }}>
						<input className={s.input} value={name} onChange={e => setName(e.target.value)} maxLength={48} aria-label="City name" disabled={!!busy} />
						<button type="submit" className={`${s.btn} ${s.btnPrimary}`} disabled={!!busy || !name.trim()}>Found city</button>
					</div>
				</form>
				<p className={s.hint}>Founded on the real inner city: about 4.5 × 3.9 km of streets, harbour, 8,700 buildings and the metro and S-train as they run today. Map data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>.</p>
				{busy && <p className={`${s.hint} ${s.loading}`}>{busy}</p>}
				{error && <p className={s.problem}>{error}</p>}
				<div className={s.field}>
					<span className={s.label}>Continue</span>
					{cities === null && <p className={`${s.hint} ${s.loading}`}>Reading saved cities…</p>}
					{cities?.length === 0 && <p className={s.hint}>No saved cities yet.</p>}
					{cities?.map(c => (
						<div key={c.id} className={s.cityRow}>
							<div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
								<strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</strong>
								<span className={s.muted}>
									<span className={s.figure} style={{ fontSize: 11 }}>{monthLabel(c.day)} · {int(c.population)} pop · {money(c.cash)}</span>
									{' · '}{new Date(c.updatedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}
								</span>
							</div>
							<button type="button" className={`${s.btn} ${s.btnLine}`} style={{ marginLeft: 'auto' }} disabled={!!busy} onClick={() => onOpen(c.id)}>Open</button>
							<button type="button" className={`${s.btn} ${s.btnDanger}`} aria-label={`Delete ${c.name}`} disabled={!!busy}
								onClick={() => { if (confirm(`Delete "${c.name}" from this browser? This cannot be undone.`)) void CityStore.remove(c.id).then(refresh); }}>
								<Trash2 size={14} />
							</button>
						</div>
					))}
				</div>
			</div>
		</div>
	);
}
