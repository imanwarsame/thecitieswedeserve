import { createContext, useContext, useEffect, useReducer } from 'react';
import type { SimClient, Channel } from '../../sim/worker/SimClient';
import type { CityView } from '../../city/CityView';

export interface CitySession {
	client: SimClient;
	view: CityView;
	/** Give up this city and start a new one. */
	restart: () => void;
}

export const CityContext = createContext<CitySession | null>(null);

export function useCity(): CitySession {
	const c = useContext(CityContext);
	if (!c) throw new Error('useCity must be used inside an open city');
	return c;
}

/** Re-render when any of the given SimClient channels fire. */
export function useSim(...channels: Channel[]): SimClient {
	const { client } = useCity();
	const [, bump] = useReducer((x: number) => x + 1, 0);
	const key = channels.join(',');
	useEffect(() => {
		const chs = key.split(',') as Channel[];
		for (const ch of chs) client.on(ch, bump);
		return () => { for (const ch of chs) client.off(ch, bump); };
	}, [client, key]);
	return client;
}

/** Re-render on a timer (for the clock), independent of worker messages. */
export function useTicker(ms: number): void {
	const [, bump] = useReducer((x: number) => x + 1, 0);
	useEffect(() => {
		const id = setInterval(bump, ms);
		return () => clearInterval(id);
	}, [ms]);
}
