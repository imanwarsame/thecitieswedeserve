import s from './hud.module.css';
import g from './game.module.css';

export type StartState =
	| { kind: 'loading'; text: string }
	| { kind: 'elsewhere' }
	| { kind: 'no3d' }
	| { kind: 'failed'; saved: boolean };

/** Shown while the city loads, or when it can't. There is nothing to choose: play starts by itself. */
export function StartScreen({ state, onTakeOver, onRetry, onNew }: { state: StartState; onTakeOver: () => void; onRetry: () => void; onNew: () => void }) {
	return (
		<div className={`${s.sheet} ${s.picker}`} role="status">
			<div className={s.pickerBody}>
				<h1 className={s.pickerTitle}>The Cities We Deserve</h1>
				{state.kind === 'loading' && (
					<>
						<span className={g.loadBar} aria-hidden><i /></span>
						<p className={g.quiet}>{state.text}</p>
					</>
				)}
				{state.kind === 'elsewhere' && (
					<>
						<p className={g.lead}>Your city is open in another tab.</p>
						<div className={g.btnRow}><button type="button" className={g.goBtn} onClick={onTakeOver}>Play here instead</button></div>
					</>
				)}
				{state.kind === 'no3d' && (
					<p className={g.lead}>This browser can't show the 3D city. Open the link in Chrome, Edge, Safari or Firefox, or on another device. If you came from an app, use its “Open in browser” option.</p>
				)}
				{state.kind === 'failed' && (
					<>
						<p className={g.lead}>{state.saved ? "Your saved city didn't open." : "The city didn't load. Check your connection."}</p>
						<div className={g.btnRow}>
							<button type="button" className={g.goBtn} onClick={onRetry}>Try again</button>
							{state.saved && <button type="button" className={s.btn} onClick={onNew}>Start a new city</button>}
						</div>
					</>
				)}
			</div>
		</div>
	);
}
