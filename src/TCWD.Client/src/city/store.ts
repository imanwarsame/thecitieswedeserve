import { useSyncExternalStore } from 'react';
import type { BuildingKind, Grade, HousingProject, RoadClass, TransitMode, Vec2, ZoneType } from '../sim/core/types';
import type { GradeRequest, PathPlan } from '../sim/network/planner';
import type { Inspection } from '../sim/worker/protocol';
import type { NetworkOverlay } from '../rendering/city/NetworkRenderer';
import type { ParcelLayer } from '../rendering/city/ParcelOverlay';

/**
 * UI state shared between the 3D tool controller and the React HUD.
 * Small external store; React reads it through `useCityUi`.
 */
export type ToolId =
	| 'inspect'
	| 'road'
	| 'rail'
	| 'busStop'
	| 'metroStation'
	| 'depot'
	| 'line'
	| 'zone'
	| 'service'
	| 'housing'
	| 'upgrade'
	| 'bulldoze'
	| 'isochrone';

export interface RoadOptions {
	roadClass: RoadClass;
	lanes: number;
	oneWay: boolean;
	grade: GradeRequest;
}

export interface LineDraft {
	editing: number | null; // existing line id, or null for a new line
	mode: TransitMode;
	name: string;
	color: string;
	stops: number[];
	circular: boolean;
	vehicles: number;
}

/** The build menu's sections. */
export type BuildCategory = 'homes' | 'power' | 'water' | 'transport' | 'services' | 'zoning';

export type PanelId = 'none' | 'budget' | 'power' | 'water' | 'people' | 'transport' | 'impacts' | 'lines' | 'layers';

/** Where the building being placed would go, or why it can't. */
export interface SitePreview {
	ok: boolean;
	why: string;
	/** Rooftop solar: usable roof under the cursor. */
	roofM2: number;
}

export interface Toast {
	id: number;
	text: string;
	tone: 'info' | 'error' | 'ok';
}

export interface CityUiState {
	tool: ToolId;
	road: RoadOptions;
	railGrade: GradeRequest;
	zone: ZoneType;
	brush: number; // metres
	service: BuildingKind;
	project: HousingProject;
	build: BuildCategory | null;
	site: SitePreview | null;
	/** Welcome card, shown once per opened new city. */
	intro: boolean;
	upgrade: { roadClass: RoadClass; lanes: number; busLane: boolean; oneWay: boolean };
	isoMode: 'transit' | 'car';
	line: LineDraft | null;
	plan: { cost: number; length: number; errors: string[]; warnings: string[]; grades: Grade[]; ok: boolean } | null;
	inspection: Inspection | null;
	inspectAt: Vec2 | null;
	netOverlay: NetworkOverlay;
	parcelLayer: ParcelLayer;
	panel: PanelId;
	toasts: Toast[];
	/** Asking whether to give up this city for a new one. */
	confirmNew: boolean;
	showAgents: boolean;
	/** X-ray view: the surface fades under a soil veil so tunnels and stations stand out. */
	underground: boolean;
}

const initial: CityUiState = {
	tool: 'inspect',
	road: { roadClass: 'collector', lanes: 1, oneWay: false, grade: 'auto' },
	railGrade: 'tunnel',
	zone: 'residential',
	brush: 40,
	service: 'school',
	project: 'courtyard',
	build: null,
	site: null,
	intro: false,
	upgrade: { roadClass: 'arterial', lanes: 2, busLane: false, oneWay: false },
	isoMode: 'transit',
	line: null,
	plan: null,
	inspection: null,
	inspectAt: null,
	netOverlay: 'none',
	parcelLayer: 'none',
	panel: 'none',
	toasts: [],
	confirmNew: false,
	showAgents: true,
	underground: false,
};

let state: CityUiState = initial;
const listeners = new Set<() => void>();
let toastId = 1;

export const cityUi = {
	get(): CityUiState {
		return state;
	},
	set(patch: Partial<CityUiState>): void {
		state = { ...state, ...patch };
		for (const l of listeners) l();
	},
	subscribe(fn: () => void): () => void {
		listeners.add(fn);
		return () => listeners.delete(fn);
	},
	reset(): void {
		state = initial;
		for (const l of listeners) l();
	},
	toast(text: string, tone: Toast['tone'] = 'info'): void {
		const t = { id: toastId++, text, tone };
		cityUi.set({ toasts: [...state.toasts.slice(-3), t] });
		setTimeout(() => cityUi.set({ toasts: state.toasts.filter(x => x.id !== t.id) }), tone === 'error' ? 5000 : 3200);
	},
	setTool(tool: ToolId): void {
		cityUi.set({ tool, plan: null, site: null });
	},
	/** Only one map layer shows at a time: picking one turns any other off. */
	setLayer(layer: { net?: NetworkOverlay; land?: ParcelLayer } | null): void {
		cityUi.set({ netOverlay: layer?.net ?? 'none', parcelLayer: layer?.land ?? 'none' });
	},
};

export function useCityUi<T>(select: (s: CityUiState) => T): T {
	return useSyncExternalStore(cityUi.subscribe, () => select(state));
}

export function summarisePlan(plan: PathPlan | null): CityUiState['plan'] {
	if (!plan) return null;
	return {
		cost: plan.cost,
		length: plan.length,
		errors: plan.errors,
		warnings: plan.warnings,
		grades: [...new Set(plan.segments.map(s => s.grade))],
		ok: plan.ok,
	};
}
