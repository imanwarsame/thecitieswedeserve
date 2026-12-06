import type { Mode } from '../../sim/core/types';

export const money = (v: number): string => {
	const sign = v < 0 ? '−' : '';
	const a = Math.abs(v);
	if (a >= 1e6) return `${sign}¤${(a / 1e6).toFixed(2)}M`;
	if (a >= 1e4) return `${sign}¤${(a / 1e3).toFixed(1)}k`;
	return `${sign}¤${Math.round(a).toLocaleString()}`;
};

export const int = (v: number): string => Math.round(v).toLocaleString();
export const pct = (v: number, digits = 0): string => `${(v * 100).toFixed(digits)}%`;
export const mins = (v: number): string => (v > 0 && isFinite(v) ? `${v.toFixed(1)} min` : '—');

export function clock(t: number): { day: number; hhmm: string } {
	const day = Math.floor(t / 1440) + 1;
	const m = Math.floor(((t % 1440) + 1440) % 1440);
	return { day, hhmm: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}` };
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
