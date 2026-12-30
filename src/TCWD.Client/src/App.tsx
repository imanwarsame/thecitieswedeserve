import { useRef, useEffect, useState, useCallback } from 'react';
import { bootstrap, shutdown } from './app/bootstrap';
import { EngineContext } from './ui/EngineContext';
import { DebugPanel } from './ui/controls/DebugPanel';
import { ViewportSettings } from './ui/controls/ViewportSettings';
import { EngineConfig } from './app/config';
import { SimClient } from './sim/worker/SimClient';
import { buildCityInit } from './city/worldImport';
import { cityUi } from './city/store';
import { CityContext, type CitySession } from './ui/city/CityContext';
import { CityHud } from './ui/city/CityHud';
import { CityPicker } from './ui/city/CityPicker';
import type { Engine } from './core/Engine';
import './App.css';

function App() {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const [engine, setEngine] = useState<Engine | null>(null);
	const [session, setSession] = useState<CitySession | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const sessionRef = useRef<CitySession | null>(null);

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		let cancelled = false;
		bootstrap(canvas).then((eng) => {
			if (cancelled) { eng.stop(); return; }
			setEngine(eng);
			if (import.meta.env.DEV) Object.assign(window, { __engine: eng, __cityUi: cityUi }); // debugging hook
		}).catch(() => {
			// Engine superseded during init (StrictMode remount): safe to ignore
		});
		return () => {
			cancelled = true;
			const s = sessionRef.current;
			sessionRef.current = null;
			if (s) void s.client.dispose();
			shutdown();
			setEngine(null);
		};
	}, []);

	const attach = useCallback((eng: Engine, client: SimClient) => {
		cityUi.reset();
		const view = eng.attachCity(client);
		const s: CitySession = {
			client, view,
			close: () => {
				void client.dispose().then(() => {
					eng.detachCity();
					sessionRef.current = null;
					setSession(null);
					cityUi.reset();
				});
			},
		};
		sessionRef.current = s;
		setSession(s);
	}, []);

	const run = useCallback(async (label: string, fn: () => Promise<SimClient>, isNew = false) => {
		if (!engine) return;
		setBusy(label);
		setError(null);
		try {
			attach(engine, await fn());
			if (isNew) cityUi.set({ intro: true });
		} catch (e) {
			setError((e as Error).message || String(e));
		} finally {
			setBusy(null);
		}
	}, [engine, attach]);

	const onNew = (name: string) => void run('Laying out Copenhagen: streets, harbour, buildings, metro…', async () => {
		const init = await buildCityInit(engine!.getGrid(), name, (Math.random() * 2 ** 31) | 0);
		return SimClient.create(crypto.randomUUID(), init);
	}, true);
	const onOpen = (id: string) => void run('Loading city and replaying recent changes…', () => SimClient.load(id));

	return (
		<EngineContext.Provider value={engine}>
			<div id="engine-root">
				<canvas ref={canvasRef} id="engine-canvas" />
				{engine && !session && <CityPicker onNew={onNew} onOpen={onOpen} busy={busy} error={error} />}
				{engine && session && (
					<CityContext.Provider value={session}>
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
