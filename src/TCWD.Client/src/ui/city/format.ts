import type { Mode } from '../../sim/core/types';
import { monthLabel } from '../../sim/calendar';

export const money = (v: number): string => {
	const sign = v < 0 ? '−' : '';
	const a = Math.abs(v);
	if (a >= 9.995e8) return `${sign}€${(a / 1e9).toFixed(2)}bn`;
	if (a >= 1e6) return `${sign}€${(a / 1e6).toFixed(a >= 1e8 ? 0 : 1)}M`;
	if (a >= 1e4) return `${sign}€${(a / 1e3).toFixed(0)}k`;
	return `${sign}€${Math.round(a).toLocaleString('en-GB')}`;
};

export const int = (v: number): string => Math.round(v).toLocaleString('en-GB');
export const pct = (v: number, digits = 0): string => `${(v * 100).toFixed(digits)}%`;
/** Always signed: +€2.1M, −€400k. */
export const signed = (v: number, f: (v: number) => string = money): string => (v < 0 ? f(v) : `+${f(v)}`);
export const mins = (v: number): string => (v > 0 && isFinite(v) ? `${v.toFixed(1)} min` : '—');

export function clock(t: number): { month: string; hhmm: string } {
	const month = monthLabel(Math.floor(t / 1440));
	const m = Math.floor(((t % 1440) + 1440) % 1440);
	return { month, hhmm: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}` };
}

export const MODE_COLOR: Record<Mode, string> = {
	walk: '#7d828a',
	car: '#23262b',
	bus: '#b07a1c',
	metro: '#c8102e',
};

export const MODE_LABEL: Record<Mode, string> = { walk: 'Walk', car: 'Car', bus: 'Bus', metro: 'Metro' };

export function delta(before: number, after: number, goodWhenUp: boolean, fmt: (v: number) => string): { text: string; tone: 'ok' | 'warn' | 'muted' } {
	const d = after - before;
	if (Math.abs(d) < 1e-6 || !isFinite(d)) return { text: '±0', tone: 'muted' };
	const better = goodWhenUp ? d > 0 : d < 0;
	return { text: `${d > 0 ? '+' : '−'}${fmt(Math.abs(d))}`, tone: better ? 'ok' : 'warn' };
}

/** Total of a rolling hourly series plus the hour in progress. */
export const last24 = (hours: readonly number[] | undefined, now = 0): number => (hours ?? []).slice(-24).reduce((a, b) => a + b, 0) + now;

/** Source colours, fixed per source (validated categorical order; the panel's table names every value). */
export const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac'];

/** Three figures at most: 218, 36.4, 0.82. */
export function fig(v: number): string {
	const a = Math.abs(v);
	return a >= 100 ? Math.round(v).toLocaleString('en-GB') : a >= 10 ? (Math.round(v * 10) / 10).toString() : (Math.round(v * 100) / 100).toString();
}
