/**
 * Binary min-heap of integer node ids for the shortest-path trees.
 *
 * Typed arrays and hole-moving instead of swaps make it several times faster
 * than a generic heap, and one instance is reused for every search. Ties are
 * broken by insertion order, so the pop order (and the simulation) stays
 * deterministic.
 */
export class NodeHeap {
	private pri = new Float64Array(1024);
	private seq = new Uint32Array(1024);
	private val = new Int32Array(1024);
	private counter = 0;
	size = 0;
	/** Priority of the last popped entry. */
	priority = 0;

	clear(): void {
		this.size = 0;
		this.counter = 0;
	}

	push(priority: number, value: number): void {
		if (this.size === this.pri.length) this.growArrays();
		const { pri, seq, val } = this;
		const s = this.counter++;
		let i = this.size++;
		while (i > 0) {
			const p = (i - 1) >> 1;
			if (pri[p] <= priority) break; // an equal parent was inserted earlier, so it stays above
			pri[i] = pri[p]; seq[i] = seq[p]; val[i] = val[p];
			i = p;
		}
		pri[i] = priority; seq[i] = s; val[i] = value;
	}

	/** Remove and return the smallest entry's value; its priority is in `priority`. */
	pop(): number {
		const { pri, seq, val } = this;
		const out = val[0];
		this.priority = pri[0];
		const n = --this.size;
		if (n > 0) {
			const p = pri[n], s = seq[n], v = val[n];
			let i = 0;
			for (;;) {
				let c = 2 * i + 1;
				if (c >= n) break;
				const r = c + 1;
				if (r < n && (pri[r] < pri[c] || (pri[r] === pri[c] && seq[r] < seq[c]))) c = r;
				if (pri[c] > p || (pri[c] === p && seq[c] > s)) break;
				pri[i] = pri[c]; seq[i] = seq[c]; val[i] = val[c];
				i = c;
			}
			pri[i] = p; seq[i] = s; val[i] = v;
		}
		return out;
	}

	private growArrays(): void {
		const n = this.pri.length * 2;
		const pri = new Float64Array(n), seq = new Uint32Array(n), val = new Int32Array(n);
		pri.set(this.pri); seq.set(this.seq); val.set(this.val);
		this.pri = pri; this.seq = seq; this.val = val;
	}
}
