import type { SimState } from '../sim/state';
import type { Command } from '../sim/commands';

/**
 * Local persistence in IndexedDB. No server involved.
 *
 *  cities     { id, name, createdAt, updatedAt, day, population, cash }
 *  snapshots  { cityId, state, lastSeq, savedAt }   (latest full state per city)
 *  changes    { cityId, seq, tick, at, cmd }         (append-only change log)
 *
 * Loading = latest snapshot + every change with seq > snapshot.lastSeq,
 * replayed by the worker. So an edit is never lost even if the tab closes
 * before the next autosave.
 */
const DB_NAME = 'tcwd';
const DB_VERSION = 1;

export interface CityMeta {
	id: string;
	name: string;
	createdAt: number;
	updatedAt: number;
	day: number;
	population: number;
	cash: number;
}

export interface ChangeRecord {
	cityId: string;
	seq: number;
	tick: number;
	at: number;
	cmd: Command;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
	if (dbPromise) return dbPromise;
	dbPromise = new Promise((resolve, reject) => {
		const req = indexedDB.open(DB_NAME, DB_VERSION);
		req.onupgradeneeded = () => {
			const db = req.result;
			if (!db.objectStoreNames.contains('cities')) db.createObjectStore('cities', { keyPath: 'id' });
			if (!db.objectStoreNames.contains('snapshots')) db.createObjectStore('snapshots', { keyPath: 'cityId' });
			if (!db.objectStoreNames.contains('changes')) {
				const s = db.createObjectStore('changes', { keyPath: ['cityId', 'seq'] });
				s.createIndex('byCity', 'cityId');
			}
		};
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
	return dbPromise;
}

function tx<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => Promise<T> | T): Promise<T> {
	return open().then(db => new Promise<T>((resolve, reject) => {
		const t = db.transaction(stores, mode);
		let result: T;
		Promise.resolve(fn(t)).then(r => { result = r; }, reject);
		t.oncomplete = () => resolve(result);
		t.onerror = () => reject(t.error);
		t.onabort = () => reject(t.error);
	}));
}

function req<T>(r: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		r.onsuccess = () => resolve(r.result);
		r.onerror = () => reject(r.error);
	});
}

export const CityStore = {
	async list(): Promise<CityMeta[]> {
		const all = await tx(['cities'], 'readonly', t => req(t.objectStore('cities').getAll() as IDBRequest<CityMeta[]>));
		return all.sort((a, b) => b.updatedAt - a.updatedAt);
	},

	async saveSnapshot(cityId: string, state: SimState): Promise<void> {
		const summary = state.telemetry.lastSummary;
		await tx(['snapshots', 'cities', 'changes'], 'readwrite', async t => {
			const cities = t.objectStore('cities');
			const prev = (await req(cities.get(cityId))) as CityMeta | undefined;
			cities.put({
				id: cityId,
				name: state.name,
				createdAt: prev?.createdAt ?? Date.now(),
				updatedAt: Date.now(),
				day: Math.floor(state.tick / 1440),
				population: summary?.population ?? 0,
				cash: state.economy.cash,
			} satisfies CityMeta);
			t.objectStore('snapshots').put({ cityId, state, lastSeq: state.lastCommandSeq, savedAt: Date.now() });
			// Compact: changes already folded into this snapshot can go.
			const range = IDBKeyRange.bound([cityId, 0], [cityId, state.lastCommandSeq]);
			t.objectStore('changes').delete(range);
		});
	},

	async appendChange(rec: ChangeRecord): Promise<void> {
		await tx(['changes', 'cities'], 'readwrite', async t => {
			t.objectStore('changes').put(rec);
			const cities = t.objectStore('cities');
			const meta = (await req(cities.get(rec.cityId))) as CityMeta | undefined;
			if (meta) cities.put({ ...meta, updatedAt: Date.now() });
		});
	},

	async load(cityId: string): Promise<{ state: SimState; changes: ChangeRecord[] } | null> {
		return tx(['snapshots', 'changes'], 'readonly', async t => {
			const snap = (await req(t.objectStore('snapshots').get(cityId))) as { state: SimState; lastSeq: number } | undefined;
			if (!snap) return null;
			const range = IDBKeyRange.bound([cityId, snap.lastSeq + 1], [cityId, Number.MAX_SAFE_INTEGER]);
			const changes = (await req(t.objectStore('changes').getAll(range))) as ChangeRecord[];
			changes.sort((a, b) => a.seq - b.seq);
			return { state: snap.state, changes };
		});
	},

	async maxSeq(cityId: string): Promise<number> {
		return tx(['changes', 'snapshots'], 'readonly', async t => {
			const snap = (await req(t.objectStore('snapshots').get(cityId))) as { lastSeq: number } | undefined;
			const range = IDBKeyRange.bound([cityId, 0], [cityId, Number.MAX_SAFE_INTEGER]);
			const keys = (await req(t.objectStore('changes').getAllKeys(range))) as [string, number][];
			let max = snap?.lastSeq ?? 0;
			for (const k of keys) max = Math.max(max, k[1]);
			return max;
		});
	},

	async remove(cityId: string): Promise<void> {
		await tx(['cities', 'snapshots', 'changes'], 'readwrite', t => {
			t.objectStore('cities').delete(cityId);
			t.objectStore('snapshots').delete(cityId);
			t.objectStore('changes').delete(IDBKeyRange.bound([cityId, 0], [cityId, Number.MAX_SAFE_INTEGER]));
		});
	},

	async rename(cityId: string, name: string): Promise<void> {
		await tx(['cities'], 'readwrite', async t => {
			const s = t.objectStore('cities');
			const meta = (await req(s.get(cityId))) as CityMeta | undefined;
			if (meta) s.put({ ...meta, name });
		});
	},
};
