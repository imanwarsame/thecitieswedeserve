import { useCityUi } from '../../city/store';
import s from './hud.module.css';

export function Toasts() {
	const toasts = useCityUi(x => x.toasts);
	return (
		<div className={s.toasts} aria-live="polite">
			{toasts.map(t => (
				<div key={t.id} className={`${s.toast} ${t.tone === 'error' ? s.toastError : t.tone === 'ok' ? s.toastOk : ''}`}>{t.text}</div>
			))}
		</div>
	);
}
