/**
 * Binary min-heap keyed by a numeric priority. Ties are broken by insertion
 * order so pops are deterministic.
 */
export class MinHeap<T> {
	private pri: number[] = [];
	private seq: number[] = [];
	private val: T[] = [];
	private counter = 0;

	get size(): number {
		return this.val.length;
	}

	push(priority: number, value: T): void {
		this.pri.push(priority);
		this.seq.push(this.counter++);
		this.val.push(value);
		this.up(this.val.length - 1);
	}

	peekPriority(): number {
		return this.val.length ? this.pri[0] : Infinity;
	}

	pop(): { priority: number; value: T } | undefined {
		const n = this.val.length;
		if (n === 0) return undefined;
		const out = { priority: this.pri[0], value: this.val[0] };
		const lastP = this.pri.pop()!;
		const lastS = this.seq.pop()!;
		const lastV = this.val.pop()!;
		if (n > 1) {
			this.pri[0] = lastP;
			this.seq[0] = lastS;
			this.val[0] = lastV;
			this.down(0);
		}
		return out;
	}

	clear(): void {
		this.pri.length = 0;
		this.seq.length = 0;
		this.val.length = 0;
	}

	private less(a: number, b: number): boolean {
		return this.pri[a] < this.pri[b] || (this.pri[a] === this.pri[b] && this.seq[a] < this.seq[b]);
	}

	private swap(a: number, b: number): void {
		[this.pri[a], this.pri[b]] = [this.pri[b], this.pri[a]];
		[this.seq[a], this.seq[b]] = [this.seq[b], this.seq[a]];
		[this.val[a], this.val[b]] = [this.val[b], this.val[a]];
	}

	private up(i: number): void {
		while (i > 0) {
			const p = (i - 1) >> 1;
			if (!this.less(i, p)) break;
			this.swap(i, p);
			i = p;
		}
	}

	private down(i: number): void {
		const n = this.val.length;
		for (;;) {
			const l = 2 * i + 1;
			const r = l + 1;
			let m = i;
			if (l < n && this.less(l, m)) m = l;
			if (r < n && this.less(r, m)) m = r;
			if (m === i) break;
			this.swap(i, m);
			i = m;
		}
	}
}
