import { useState } from 'react';
import { fig, SERIES } from './format';
import g from './game.module.css';

/**
 * Small charts for the city panels. Each has a readout line above the plot
 * that follows the pointer and rests on the latest or most telling bar, so
 * values never depend on reading a colour or an axis.
 */

export interface StackBar {
	key: string | number;
	/** Shown in the readout: "18:00". */
	label: string;
	/** Tick under the axis, or ''. */
	tick: string;
	/** Segment sizes, bottom to top, in series order. */
	parts: number[];
	/** Need that went unmet, drawn on top in red. */
	missing: number;
	/** Most that could have been supplied. */
	limit: number;
}

const W = 320, H = 116, PAD_L = 28, PAD_B = 16, PAD_T = 6;

export function SupplyChart({ bars, unit, title, rest }: { bars: StackBar[]; unit: string; title: string; rest?: number }) {
	const [hover, setHover] = useState<number | null>(null);
	if (!bars.length) return <p className={g.quiet}>Filling in hour by hour…</p>;
	const max = niceMax(Math.max(...bars.map(b => Math.max(b.limit, b.parts.reduce((a, c) => a + c, 0) + b.missing))));
	const plotH = H - PAD_B - PAD_T;
	const bw = (W - PAD_L) / Math.max(bars.length, 12);
	const y = (v: number) => PAD_T + plotH * (1 - v / max);
	const b = bars[hover ?? rest ?? bars.length - 1];
	const used = b.parts.reduce((a, c) => a + c, 0) + b.missing;
	return (
		<figure className={g.figure}>
			<figcaption className={g.readout}>
				<strong>{b.label}</strong> {fig(used)} {unit} needed, {fig(b.limit)} available{b.missing > 0.005 ? <em className={g.badText}>, {fig(b.missing)} {unit} short</em> : null}
			</figcaption>
			<svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title} onPointerLeave={() => setHover(null)}>
				{[0, max / 2, max].map(v => (
					<g key={v}>
						<line x1={PAD_L} x2={W} y1={y(v)} y2={y(v)} className={v ? g.gridLine : g.axis} />
						<text x={PAD_L - 5} y={y(v) + 3} textAnchor="end" className={g.tick}>{fig(v)}</text>
					</g>
				))}
				{bars.map((d, i) => {
					let at = 0;
					const x = PAD_L + i * bw + 1;
					const w = Math.max(2, bw - 2);
					return (
						<g key={d.key} onPointerEnter={() => setHover(i)}>
							<rect x={PAD_L + i * bw} y={0} width={bw} height={H} fill={hover === i ? 'var(--rule-faint)' : 'transparent'} />
							{d.parts.map((v, s) => {
								if (v <= 0) return null;
								const y1 = y(at);
								at += v;
								return <rect key={s} x={x} y={y(at)} width={w} height={Math.max(0.5, y1 - y(at) - 1)} fill={SERIES[s]} />;
							})}
							{d.missing > 0.005 && <rect x={x} y={y(at + d.missing)} width={w} height={Math.max(1.5, y(at) - y(at + d.missing) - 1)} className={g.missing} />}
							{d.tick && <text x={x + w / 2} y={H - 4} textAnchor="middle" className={g.tick}>{d.tick}</text>}
						</g>
					);
				})}
				<path className={g.limitLine} d={bars.map((d, i) => `${i ? 'L' : 'M'}${PAD_L + i * bw},${y(d.limit)}H${PAD_L + (i + 1) * bw}`).join('')} />
			</svg>
		</figure>
	);
}

export interface NeedBar { key: number; label: string; tick: string; need: number; have: number }

/** The year ahead: need as bars, dependable supply as a line. Bars that poke through the line are shortages. */
export function OutlookChart({ bars, unit, title }: { bars: NeedBar[]; unit: string; title: string }) {
	const [hover, setHover] = useState<number | null>(null);
	if (!bars.length) return null;
	let worst = 0;
	bars.forEach((b, i) => { if (b.have / b.need < bars[worst].have / bars[worst].need) worst = i; });
	const max = niceMax(Math.max(...bars.map(b => Math.max(b.need, b.have))));
	const plotH = H - PAD_B - PAD_T;
	const bw = (W - PAD_L) / bars.length;
	const y = (v: number) => PAD_T + plotH * (1 - v / max);
	const b = bars[hover ?? worst];
	const spare = b.have - b.need;
	return (
		<figure className={g.figure}>
			<figcaption className={g.readout}>
				<strong>{b.label}</strong> needs {fig(b.need)} of {fig(b.have)} {unit}: <em className={spare < 0 ? g.badText : g.goodText}>{fig(Math.abs(spare))} {spare < 0 ? 'short' : 'spare'}</em>
			</figcaption>
			<svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title} onPointerLeave={() => setHover(null)}>
				{[0, max / 2, max].map(v => (
					<g key={v}>
						<line x1={PAD_L} x2={W} y1={y(v)} y2={y(v)} className={v ? g.gridLine : g.axis} />
						<text x={PAD_L - 5} y={y(v) + 3} textAnchor="end" className={g.tick}>{fig(v)}</text>
					</g>
				))}
				{bars.map((d, i) => {
					const ok = Math.min(d.need, d.have);
					const x = PAD_L + i * bw + 2, w = bw - 4;
					return (
						<g key={d.key} onPointerEnter={() => setHover(i)}>
							<rect x={PAD_L + i * bw} y={0} width={bw} height={H} fill={hover === i ? 'var(--rule-faint)' : 'transparent'} />
							<rect x={x} y={y(ok)} width={w} height={y(0) - y(ok)} className={g.needBar} />
							{d.need > d.have && <rect x={x} y={y(d.need)} width={w} height={Math.max(2, y(d.have) - y(d.need) - 1)} className={g.missing} />}
							<text x={x + w / 2} y={H - 4} textAnchor="middle" className={g.tick}>{d.tick}</text>
						</g>
					);
				})}
				<path className={g.limitLine} d={bars.map((d, i) => `${i ? 'L' : 'M'}${PAD_L + i * bw},${y(d.have)}H${PAD_L + (i + 1) * bw}`).join('')} />
			</svg>
		</figure>
	);
}

/** One measure over months. */
export function Trend({ points, title, format }: { points: { label: string; v: number }[]; title: string; format: (v: number) => string }) {
	const [hover, setHover] = useState<number | null>(null);
	if (points.length < 2) return <p className={g.quiet}>A line appears here after two months.</p>;
	const h = 64;
	let lo = Math.min(...points.map(p => p.v)), hi = Math.max(...points.map(p => p.v));
	const pad = Math.max((hi - lo) * 0.15, Math.abs(hi) * 0.002, 1e-6);
	lo -= pad; hi += pad;
	const x = (i: number) => 4 + (i / (points.length - 1)) * (W - 8);
	const y = (v: number) => 4 + (h - 8) * (1 - (v - lo) / (hi - lo));
	const i = hover ?? points.length - 1;
	return (
		<figure className={g.figure}>
			<figcaption className={g.readout}><strong>{points[i].label}</strong> {format(points[i].v)}</figcaption>
			<svg viewBox={`0 0 ${W} ${h}`} role="img" aria-label={title} onPointerLeave={() => setHover(null)}
				onPointerMove={e => {
					const r = e.currentTarget.getBoundingClientRect();
					setHover(Math.max(0, Math.min(points.length - 1, Math.round(((e.clientX - r.left) / r.width) * (points.length - 1)))));
				}}>
				<line x1={0} x2={W} y1={h - 0.5} y2={h - 0.5} className={g.axis} />
				<path d={points.map((p, k) => `${k ? 'L' : 'M'}${x(k).toFixed(1)},${y(p.v).toFixed(1)}`).join('')} className={g.trendLine} />
				{hover !== null && <line x1={x(i)} x2={x(i)} y1={0} y2={h} className={g.gridLine} />}
				<circle cx={x(i)} cy={y(points[i].v)} r={4} className={g.trendDot} />
			</svg>
		</figure>
	);
}

/** Used against available. The bar turns amber near the limit and red past it; the numbers say the same. */
export function Meter({ value, max }: { value: number; max: number }) {
	const share = max > 0 ? value / max : 0;
	return (
		<span className={g.meter} data-level={share > 1 ? 'over' : share > 0.92 ? 'high' : 'ok'}>
			<span style={{ width: `${Math.min(100, share * 100)}%` }} />
		</span>
	);
}

function niceMax(v: number): number {
	if (v <= 0) return 1;
	const p = 10 ** Math.floor(Math.log10(v));
	for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
	return 10 * p;
}
