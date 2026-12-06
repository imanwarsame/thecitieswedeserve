import { X } from 'lucide-react';
import { cityUi } from '../../city/store';
import s from './hud.module.css';

/** Right-hand column sheet with a title and a close button. */
export function Sheet({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<aside className={`${s.sheet} ${s.ticked} ${s.right}`} aria-label={title}>
			<div className={s.sheetHead}>
				<h2 className={s.heading}>{title}</h2>
				<button type="button" className={s.close} onClick={() => cityUi.set({ panel: 'none' })} aria-label="Close"><X size={14} /></button>
			</div>
			<div className={s.sheetBody}>{children}</div>
		</aside>
	);
}
