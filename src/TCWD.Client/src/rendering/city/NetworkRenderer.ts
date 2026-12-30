import * as THREE from 'three';
import { segmentWidth } from '../../sim/network/Network';
import type { NetNode, Segment, TransitLine } from '../../sim/state';
import type { LinePattern } from '../../sim/transit/lines';
import type { FlowsMirror, NetworkMirror } from '../../sim/worker/protocol';
import type { PathPlan } from '../../sim/network/planner';
import { C3, heat } from './palette3d';
import { RibbonBuilder, swapGeometry } from './ribbons';

/**
 * Draws the transport network from the worker's network mirror:
 * road ribbons sized by class and lanes at their real elevation, bridge and
 * viaduct piers, tunnels as faint ground traces, rail track, stops, depots,
 * and each transit line as a coloured band. Also draws flow heat maps on
 * the same ribbons and the planner preview.
 */
export type NetworkOverlay = 'none' | 'volume' | 'vc' | 'walk' | 'ridership';

const LIFT = 0.12; // ribbon height above ground, avoids z-fighting with terrain


function surfaceY(n: NetNode, s: Segment): number {
	if (s.grade === 'tunnel' && n.y < -0.5) return LIFT + 0.12; // trace drawn over the streets it runs under
	return Math.max(0, n.y) + LIFT;
}

/** Dashes down the middle of a main street, clear of its junctions. */
function centreLine(out: RibbonBuilder, ax: number, ay: number, az: number, bx: number, by: number, bz: number): void {
	const len = Math.hypot(bx - ax, bz - az);
	for (let d = 7; d + 3 < len - 7; d += 7) {
		const t0 = d / len, t1 = (d + 3) / len;
		out.quad(ax + (bx - ax) * t0, ay + (by - ay) * t0, az + (bz - az) * t0, ax + (bx - ax) * t1, ay + (by - ay) * t1, az + (bz - az) * t1, 0.22, C3.marking);
	}
}

export class NetworkRenderer {
	readonly group = new THREE.Group();
	readonly overlayScene: THREE.Scene;
	private roads: THREE.Mesh;
	private pavements: THREE.Mesh;
	private tunnels: THREE.Mesh;
	private structures: THREE.Mesh;
	private lineBands: THREE.Mesh;
	private stops: THREE.Mesh;
	private heat: THREE.Mesh;
	private preview: THREE.Mesh;
	private net: NetworkMirror | null = null;
	private lines: (TransitLine | null)[] = [];
	private patterns = new Map<number, LinePattern>();
	private flows: FlowsMirror | null = null;
	private overlay: NetworkOverlay = 'none';
	private underground = false;
	/** Separate meshes for the underground layer, so the surface fader can leave them solid. */
	readonly underLayer = new THREE.Group();
	private underTunnels: THREE.Mesh;
	private underStops: THREE.Mesh;
	private underLines: THREE.Mesh;
	private highlightSeg = -1;

	constructor(parent: THREE.Object3D, overlayScene: THREE.Scene) {
		this.group.name = 'network';
		this.overlayScene = overlayScene;
		const vc = (opts: THREE.MeshStandardMaterialParameters = {}) =>
			new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, side: THREE.DoubleSide, fog: false, ...opts });
		this.roads = new THREE.Mesh(new THREE.BufferGeometry(), vc({ polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
		this.pavements = new THREE.Mesh(new THREE.BufferGeometry(), vc({ polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
		this.pavements.receiveShadow = true;
		this.roads.receiveShadow = true;
		this.tunnels = new THREE.Mesh(new THREE.BufferGeometry(), vc({ transparent: true, opacity: 0.6, depthWrite: false }));
		this.tunnels.renderOrder = 2;
		this.structures = new THREE.Mesh(new THREE.BufferGeometry(), vc());
		this.structures.castShadow = true;
		this.structures.receiveShadow = true;
		this.lineBands = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, fog: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
		this.stops = new THREE.Mesh(new THREE.BufferGeometry(), vc());
		this.stops.castShadow = true;
		this.heat = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, opacity: 0.92, depthTest: false, fog: false }));
		this.heat.renderOrder = 10;
		this.preview = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, opacity: 0.75, depthTest: false, fog: false }));
		this.preview.renderOrder = 20;
		this.underTunnels = new THREE.Mesh(new THREE.BufferGeometry(), vc({ emissive: new THREE.Color('#2a2d31') }));
		this.underStops = new THREE.Mesh(new THREE.BufferGeometry(), vc({ emissive: new THREE.Color('#2a2d31') }));
		this.underLines = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, fog: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
		// Drawn after the see-through surface (which is transparent and so drawn late), so nothing
		// is blended over the underground layer: it reads fully solid.
		for (const m of [this.underTunnels, this.underStops, this.underLines]) {
			(m.material as THREE.Material).transparent = true;
			m.renderOrder = 100;
		}
		this.underLines.renderOrder = 101;
		this.underLayer.name = 'underground';
		this.underLayer.add(this.underTunnels, this.underStops, this.underLines);
		this.underLayer.visible = false;
		this.group.add(this.pavements, this.roads, this.tunnels, this.structures, this.lineBands, this.stops, this.underLayer);
		parent.add(this.group);
		overlayScene.add(this.heat, this.preview);
	}

	setNetwork(net: NetworkMirror): void {
		this.net = net;
		this.rebuildNetwork();
		this.rebuildLines();
		this.rebuildHeat();
	}

	setLines(lines: (TransitLine | null)[], patterns: Map<number, LinePattern>): void {
		this.lines = lines;
		this.patterns = patterns;
		this.rebuildLines();
		this.rebuildStops();
		if (this.overlay === 'ridership') this.rebuildHeat();
	}

	setFlows(flows: FlowsMirror): void {
		this.flows = flows;
		if (this.overlay !== 'none') this.rebuildHeat();
	}

	setOverlay(o: NetworkOverlay): void {
		this.overlay = o;
		this.rebuildHeat();
	}

	setHighlight(seg: number): void {
		if (seg === this.highlightSeg) return;
		this.highlightSeg = seg;
		this.rebuildHeat();
	}

	/**
	 * Underground view: tunnels, underground stations, depots and the metro line
	 * colours on them are drawn at their real depth (the surface is made
	 * see-through by SurfaceFader). The usual ground traces are hidden meanwhile.
	 */
	/** The drawing preview stays solid in the underground view. */
	previewObject(): THREE.Object3D {
		return this.preview;
	}

	setUnderground(on: boolean): void {
		if (on === this.underground) return;
		this.underground = on;
		this.underLayer.visible = on;
		this.tunnels.visible = !on;
		this.rebuildNetwork();
		this.rebuildLines();
	}

	// ── Build ──

	private rebuildNetwork(): void {
		const net = this.net;
		if (!net) return;
		const nodes = net.nodes;
		const road = new RibbonBuilder(), pave = new RibbonBuilder(), tun = new RibbonBuilder(), str = new RibbonBuilder();
		const degreeWidth = new Map<number, { w: number; y: number; c: THREE.Color }>();
		for (const s of net.segments) {
			if (!s) continue;
			const a = nodes[s.a], b = nodes[s.b];
			if (!a || !b) continue;
			const w = segmentWidth(s);
			const color = s.kind === 'rail' ? C3.rail
				: s.grade === 'bridge' || s.grade === 'elevated' ? C3.deck
					: s.roadClass === 'highway' ? C3.asphaltHighway
						: s.roadClass === 'arterial' ? C3.asphaltArterial : C3.asphalt;
			const ya = surfaceY(a, s), yb = surfaceY(b, s);
			if (s.grade === 'tunnel' && a.y < -0.5 && b.y < -0.5) {
				tun.quad(a.x, ya, a.z, b.x, yb, b.z, s.kind === 'rail' ? 3 : w * 0.8, s.kind === 'rail' ? C3.rail : C3.tunnel);
				continue;
			}
			road.quad(a.x, ya, a.z, b.x, yb, b.z, w, color);
			if (s.kind === 'road' && s.grade === 'ground') {
				if (s.roadClass !== 'highway') pave.quad(a.x, ya - 0.05, a.z, b.x, yb - 0.05, b.z, w + 4.4, C3.pavement);
				if (s.roadClass !== 'local') centreLine(road, a.x, ya + 0.02, a.z, b.x, yb + 0.02, b.z);
			}
			if (s.kind === 'rail') {
				// sleepers suggestion: two dark rails
				road.quad(a.x, ya + 0.03, a.z, b.x, yb + 0.03, b.z, 0.25, C3.stopBus, 0.75);
				road.quad(a.x, ya + 0.03, a.z, b.x, yb + 0.03, b.z, 0.25, C3.stopBus, -0.75);
			}
			if (s.busLane) road.quad(a.x, ya + 0.02, a.z, b.x, yb + 0.02, b.z, 0.6, C3.redline, w / 2 - 0.8);
			// Piers under raised deck, every ~28 m
			const raised = Math.max(a.y, b.y) > 2;
			if (raised) {
				const len = Math.hypot(b.x - a.x, b.z - a.z);
				const n = Math.max(1, Math.floor(len / 28));
				for (let i = 0; i <= n; i++) {
					const f = i / n;
					const y = a.y + (b.y - a.y) * f;
					if (y < 2) continue;
					str.box(a.x + (b.x - a.x) * f, -0.5, a.z + (b.z - a.z) * f, 1.6, y + 0.5, 1.6, C3.pier);
				}
				// deck edge (thickness)
				str.quad(a.x, ya - 0.9, a.z, b.x, yb - 0.9, b.z, w, C3.pier);
			}
			for (const id of [s.a, s.b]) {
				const n = nodes[id]!;
				if (s.kind === 'road' && s.grade === 'ground' && s.roadClass !== 'highway') pave.disc(n.x, surfaceY(n, s) - 0.045, n.z, w / 2 + 2.2, C3.pavement, 10);
				const prev = degreeWidth.get(id);
				const y = surfaceY(n, s);
				if (!prev || w > prev.w) degreeWidth.set(id, { w, y, c: color });
			}
		}
		// Junction caps hide the seams where ribbons meet.
		for (const [id, j] of degreeWidth) {
			const n = nodes[id]!;
			if (n.y < -0.5) continue;
			road.disc(n.x, j.y + 0.005, n.z, j.w / 2, j.c, 12);
		}
		swapGeometry(this.roads, road.build());
		swapGeometry(this.pavements, pave.build());
		swapGeometry(this.tunnels, tun.build());
		swapGeometry(this.underTunnels, this.underground ? this.buildUnderTunnels() : new THREE.BufferGeometry());
		swapGeometry(this.structures, str.build());
		this.rebuildStops();
	}

	/** Tunnels at true depth and all metro track at its own level, for the underground view. */
	private buildUnderTunnels(): THREE.BufferGeometry {
		const net = this.net!;
		const t = new RibbonBuilder();
		for (const s of net.segments) {
			// Every tunnel, plus all metro track at any level: the whole metro network stays solid.
			if (!s || (s.grade !== 'tunnel' && s.kind !== 'rail')) continue;
			const a = net.nodes[s.a], b = net.nodes[s.b];
			if (!a || !b) continue;
			const w = segmentWidth(s);
			const lvl = (y: number) => (s.grade === 'tunnel' ? Math.min(y, 0) : Math.max(0, y) + LIFT);
			const ya = lvl(a.y), yb = lvl(b.y);
			const c = s.kind === 'rail' ? C3.tunnelUnder : C3.tunnel;
			t.quad(a.x, ya, a.z, b.x, yb, b.z, w + 1.2, c);
			if (s.kind === 'rail') {
				t.quad(a.x, ya + 0.05, a.z, b.x, yb + 0.05, b.z, 0.3, C3.stopBus, 0.75);
				t.quad(a.x, ya + 0.05, a.z, b.x, yb + 0.05, b.z, 0.3, C3.stopBus, -0.75);
			}
		}
		return t.build();
	}

	private rebuildStops(): void {
		const net = this.net;
		if (!net) return;
		const b = new RibbonBuilder();
		const served = new Map<number, string>();
		for (const l of this.lines) if (l) for (const s of l.stops) if (!served.has(s)) served.set(s, l.color);
		for (const n of net.nodes) {
			if (!n) continue;
			const y = Math.max(0, n.y) + LIFT;
			if (n.stop === 'bus') {
				b.box(n.x, y, n.z, 3, 2.6, 3, C3.stopBus);
				const c = served.get(n.id);
				if (c) b.box(n.x, y + 2.6, n.z, 3.4, 0.5, 3.4, new THREE.Color(c));
			} else if (n.stop === 'metro') {
				const below = n.y < -0.5;
				b.box(n.x, below ? 0 : y, n.z, 10, below ? 3.5 : 4, 10, C3.stopMetro);
				const c = served.get(n.id);
				if (c) b.box(n.x, (below ? 0 : y) + (below ? 3.5 : 4), n.z, 10.6, 0.8, 10.6, new THREE.Color(c));
			}
			if (n.depot) b.box(n.x + 12, Math.max(0, n.y), n.z, 18, 6, 12, C3.depot);
		}
		swapGeometry(this.stops, b.build());

		// Underground layer: station halls and depots at their real depth, with a shaft to the street.
		const u = new RibbonBuilder();
		if (this.underground) {
			for (const n of net.nodes) {
				if (!n) continue;
				if (n.y >= -0.5) {
					// Metro stations and depots at street level or on viaducts stay solid too.
					const y = Math.max(0, n.y) + LIFT;
					if (n.stop === 'metro') {
						u.box(n.x, y, n.z, 10, 4, 10, C3.stopMetro);
						const c = served.get(n.id);
						if (c) u.box(n.x, y + 4, n.z, 10.6, 0.8, 10.6, new THREE.Color(c));
					}
					if (n.depot) u.box(n.x + 12, Math.max(0, n.y), n.z, 18, 6, 12, C3.depot);
					continue;
				}
				if (n.stop === 'metro') {
					u.box(n.x, n.y - 1, n.z, 18, 5, 18, C3.stopMetro); // platform hall
					u.box(n.x, n.y + 4, n.z, 4, -n.y - 4, 4, C3.stopMetro); // stair/lift shaft
					const c = served.get(n.id);
					if (c) u.box(n.x, n.y + 4, n.z, 18.6, 0.6, 18.6, new THREE.Color(c));
				}
				if (n.depot) u.box(n.x + 16, n.y - 1, n.z, 26, 6, 16, C3.depot);
			}
		}
		swapGeometry(this.underStops, u.build());
	}

	private rebuildLines(): void {
		const net = this.net;
		if (!net) return;
		const b = new RibbonBuilder();
		const under = new RibbonBuilder();
		let k = 0;
		for (const l of this.lines) {
			if (!l) continue;
			const p = this.patterns.get(l.id);
			if (!p) continue;
			const c = new THREE.Color(l.color);
			if (!p.valid) c.lerp(new THREE.Color('#9a958d'), 0.6);
			const offset = ((k++ % 4) - 1.5) * 1.3;
			const seen = new Set<string>();
			for (const leg of p.legs) {
				for (let i = 0; i + 1 < leg.nodes.length; i++) {
					const key = leg.nodes[i] < leg.nodes[i + 1] ? `${leg.nodes[i]}-${leg.nodes[i + 1]}` : `${leg.nodes[i + 1]}-${leg.nodes[i]}`;
					if (seen.has(key)) continue;
					seen.add(key);
					const a = net.nodes[leg.nodes[i]], bn = net.nodes[leg.nodes[i + 1]];
					if (!a || !bn) continue;
					const ya = a.y < -0.5 ? 0.3 : a.y + LIFT + 0.25, yb = bn.y < -0.5 ? 0.3 : bn.y + LIFT + 0.25;
					b.quad(a.x, ya, a.z, bn.x, yb, bn.z, 1.6, c, offset);
					if (this.underground && (l.mode === 'metro' || a.y < -0.5 || bn.y < -0.5)) {
						const lv = (y: number) => (y < -0.5 ? y + 0.2 : Math.max(0, y) + LIFT + 0.3);
						under.quad(a.x, lv(a.y), a.z, bn.x, lv(bn.y), bn.z, 1.6, c, offset);
					}
				}
			}
		}
		swapGeometry(this.lineBands, b.build());
		swapGeometry(this.underLines, under.build());
	}

	private rebuildHeat(): void {
		const net = this.net;
		const b = new RibbonBuilder();
		if (net && this.overlay !== 'none' && this.flows) {
			const f = this.flows;
			const color = new THREE.Color();
			if (this.overlay === 'ridership') {
				let max = 1;
				const loads: { a: number; b: number; v: number }[] = [];
				for (const p of this.patterns.values()) {
					if (!p.valid) continue;
					p.legs.forEach((leg, k) => {
						const v = f.ride[`${p.lineId}:${k}`] ?? 0;
						const load = p.capacityPerHour > 0 ? v / p.capacityPerHour : 0;
						max = Math.max(max, v);
						for (let i = 0; i + 1 < leg.nodes.length; i++) loads.push({ a: leg.nodes[i], b: leg.nodes[i + 1], v: load });
					});
				}
				for (const l of loads) {
					const a = net.nodes[l.a], bn = net.nodes[l.b];
					if (!a || !bn) continue;
					b.quad(a.x, 1.5, a.z, bn.x, 1.5, bn.z, 2 + Math.min(1.2, l.v) * 9, heat(l.v, color), 0);
				}
			} else {
				let max = 1;
				const value = (s: Segment): number => {
					if (this.overlay === 'vc') return f.vc[s.id] ?? 0;
					if (this.overlay === 'walk') return f.walk[s.id] ?? 0;
					return (f.volAB[s.id] ?? 0) + (f.volBA[s.id] ?? 0);
				};
				for (const s of net.segments) if (s) max = Math.max(max, value(s));
				for (const s of net.segments) {
					if (!s) continue;
					if (this.overlay === 'walk' ? s.kind !== 'road' : s.kind !== 'road') continue;
					const a = net.nodes[s.a], bn = net.nodes[s.b];
					if (!a || !bn) continue;
					const v = value(s);
					const t = this.overlay === 'vc' ? v : Math.sqrt(v / max);
					if (t < 0.02) continue;
					const w = this.overlay === 'vc' ? segmentWidth(s) * 0.9 : 2 + t * 14;
					b.quad(a.x, Math.max(0, a.y) + 1, a.z, bn.x, Math.max(0, bn.y) + 1, bn.z, w, heat(t, color));
				}
			}
		}
		if (net && this.highlightSeg >= 0) {
			const s = net.segments[this.highlightSeg];
			const a = s && net.nodes[s.a], bn = s && net.nodes[s.b];
			if (s && a && bn) b.quad(a.x, Math.max(0, a.y) + 1.2, a.z, bn.x, Math.max(0, bn.y) + 1.2, bn.z, segmentWidth(s) + 3, C3.redline);
		}
		swapGeometry(this.heat, b.build());
	}

	/** Show the planner's proposal: grade-coloured profile, errors in redline. */
	setPreview(plan: PathPlan | null): void {
		const b = new RibbonBuilder();
		if (plan) {
			const w = plan.request.kind === 'rail' ? 4.5 : Math.max(4, (plan.request.oneWay ? plan.request.lanes : plan.request.lanes * 2) * 3.2 + 1.5);
			const ok = plan.ok ? new THREE.Color('#23262b') : C3.redline;
			const pr = plan.profile;
			for (let i = 0; i + 1 < pr.length; i++) {
				const a = pr[i], bb = pr[i + 1];
				const under = a.y < -0.5;
				const c = !plan.ok ? ok : under ? C3.tunnel : a.y > 2 ? C3.caution : ok;
				b.quad(a.p.x, Math.max(0, a.y) + 1.4, a.p.z, bb.p.x, Math.max(0, bb.y) + 1.4, bb.p.z, w, c);
			}
			for (const pt of plan.points) b.disc(pt.p.x, Math.max(0, pt.y) + 1.6, pt.p.z, w * 0.7, pt.anchor.type === 'new' ? ok : C3.ok, 14);
		}
		swapGeometry(this.preview, b.build());
	}

	dispose(): void {
		for (const m of [this.roads, this.pavements, this.tunnels, this.structures, this.lineBands, this.stops, this.heat, this.preview]) {
			m.geometry.dispose();
			(m.material as THREE.Material).dispose();
			m.removeFromParent();
		}
		this.group.removeFromParent();
	}
}
