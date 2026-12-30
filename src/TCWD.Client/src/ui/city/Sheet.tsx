import { X } from 'lucide-react';
import { cityUi } from '../../city/store';
import s from './hud.module.css';
import g from './game.module.css';

/** Right-hand column sheet with a title and a close button. */
export function Sheet({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<aside className={`${s.sheet} ${s.right}`} aria-label={title}>
			<div className={s.sheetHead}>
				<h2 className={g.sheetTitle}>{title}</h2>
				<button type="button" className={s.close} onClick={() => cityUi.set({ panel: 'none' })} aria-label="Close"><X size={16} /></button>
			</div>
			<div className={s.sheetBody}>{children}</div>
		</aside>
	);
}

export function Section({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
	return (
		<section className={g.section}>
			<h3 className={g.sectionTitle}>{title}{aside && <span>{aside}</span>}</h3>
			{children}
		</section>
	);
}
