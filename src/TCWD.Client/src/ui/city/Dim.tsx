import s from './hud.module.css';

/** Dimension-string metric: caption above, figure centred on a ticked hairline. */
export function Dim({ label, value, tone }: { label: string; value: string; tone?: 'ok' | 'warn' | 'caution' }) {
	return (
		<div className={s.dim}>
			<span className={s.label}>{label}</span>
			<div className={s.dimLine}>
				<span className={`${s.dimValue} ${tone ? s[tone] : ''}`}>{value}</span>
			</div>
		</div>
	);
}

export function Seg<T extends string | number | boolean>({ value, options, onChange }: { value: T; options: { v: T; label: string; title?: string }[]; onChange: (v: T) => void }) {
	return (
		<div className={s.seg} role="radiogroup">
			{options.map(o => (
				<button
					key={String(o.v)}
					type="button"
					role="radio"
					aria-checked={o.v === value}
					title={o.title}
					className={`${s.segBtn} ${o.v === value ? s.segActive : ''}`}
					onClick={() => onChange(o.v)}
				>
					{o.label}
				</button>
			))}
		</div>
	);
}
