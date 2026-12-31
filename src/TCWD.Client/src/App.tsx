import { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import { bootstrap, shutdown } from './app/bootstrap';
import { EngineContext } from './ui/EngineContext';
import { DebugPanel } from './ui/controls/DebugPanel';
import { ViewportSettings } from './ui/controls/ViewportSettings';
import { EngineConfig } from './app/config';
import { SimClient } from './sim/worker/SimClient';
import { CityStore } from './persistence/CityStore';
import { claimCity } from './persistence/tabLock';
import { buildCityInit } from './city/worldImport';
import { cityUi } from './city/store';
import { CityContext, type CitySession } from './ui/city/CityContext';
import { CityHud } from './ui/city/CityHud';
import { StartScreen, type StartState } from './ui/city/StartScreen';
import type { Engine } from './core/Engine';
import './App.css';

type OpenCity = Omit<CitySession, 'restart'>;

/** The open city, for the callbacks that outlive a render. One per page, like the engine. */
let current: OpenCity | null = null;

const BUILDING: StartState = { kind: 'loading', text: 'Building Copenhagen: streets, harbour, homes and metro…' };
const OPENING: StartState = { kind: 'loading', text: 'Opening your city…' };

function has3d(): boolean {
	const gl = document.createElement('canvas').getContext('webgl2');
	gl?.getExtension('WEBGL_lose_context')?.loseContext();
	return !!gl;
}

/** The one city this device plays: the latest save, or null on a first visit or without storage. */
async function savedCity(): Promise<string | null> {
	try { return (await CityStore.list())[0]?.id ?? null; } catch { return null; }
}

function App() {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const [engine, setEngine] = useState<Engine | null>(null);
	const [session, setSession] = useState<OpenCity | null>(null);
	const [start, setStart] = useState<StartState>(() => (has3d() ? BUILDING : { kind: 'no3d' }));
	const can3d = start.kind !== 'no3d';

	/** Open the saved city, or found one, and go straight into play. */
	const play = useCallback(async (eng: Engine, opts: { fresh?: boolean; steal?: boolean } = {}) => {
		const detach = () => {
			const s = current;
			current = null;
			if (s) { s.client.discard(); eng.detachCity(); }
			setSession(null);
			cityUi.reset();
		};
		detach();
		setStart(opts.fresh ? BUILDING : OPENING);
		if (!await claimCity(() => { detach(); setStart({ kind: 'elsewhere' }); }, opts.steal)) {
			setStart({ kind: 'elsewhere' });
			return;
		}
		let id: string | null = null;
		try {
			id = await savedCity();
			if (id && opts.fresh) { await CityStore.remove(id); id = null; }
			let client: SimClient;
			if (id) client = await SimClient.load(id);
			else {
				setStart(BUILDING);
				const init = await buildCityInit(eng.getGrid(), 'Copenhagen', (Math.random() * 2 ** 31) | 0);
				client = await SimClient.create(crypto.randomUUID(), init);
			}
			cityUi.reset();
			const s: OpenCity = { client, view: eng.attachCity(client) };
			current = s;
			setSession(s);
			// First visit, or left before pressing start.
			if (!id || client.tick < 8 * 60) cityUi.set({ intro: true });
		} catch (e) {
			console.error('[App] Could not open the city.', e);
			setStart({ kind: 'failed', saved: !!id });
		}
	}, []);

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas || !can3d) return;
		let cancelled = false;
		bootstrap(canvas).then((eng) => {
			if (cancelled) { eng.stop(); return; }
			setEngine(eng);
			if (import.meta.env.DEV) Object.assign(window, { __engine: eng, __cityUi: cityUi }); // debugging hook
			void play(eng);
		}).catch((e) => {
			// Superseded during init (StrictMode remount) is fine; anything else means no 3D.
			if (!cancelled) { console.error(e); setStart({ kind: 'no3d' }); }
		});
		return () => {
			cancelled = true;
			const s = current;
			current = null;
			if (s) void s.client.dispose();
			shutdown();
			setEngine(null);
		};
	}, [play, can3d]);

	const restart = useCallback(() => { if (engine) void play(engine, { fresh: true }); }, [engine, play]);
	const city = useMemo<CitySession | null>(() => session && { ...session, restart }, [session, restart]);

	return (
		<EngineContext.Provider value={engine}>
			<div id="engine-root">
				<canvas ref={canvasRef} id="engine-canvas" />
				{!session && (
					<StartScreen state={start}
						onTakeOver={() => { if (engine) void play(engine, { steal: true }); }}
						onRetry={() => { if (engine) void play(engine); }}
						onNew={() => { if (engine) void play(engine, { fresh: true }); }} />
				)}
				{city && (
					<CityContext.Provider value={city}>
						<CityHud />
					</CityContext.Provider>
				)}
				{engine && session && <ViewportSettings />}
				{engine && EngineConfig.debug && <DebugPanel />}
			</div>
		</EngineContext.Provider>
	);
}

export default App;
