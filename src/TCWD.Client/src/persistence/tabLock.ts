/**
 * One tab plays at a time: every tab opens the same saved city, and two of
 * them saving over each other would lose work. Browsers without Web Locks
 * simply skip the check.
 */
const NAME = 'tcwd-city';
let held = false;

/** Ask once. The answer is definite: `ifAvailable` never waits. */
function ask(onLost: () => void, options: LockOptions): Promise<boolean> {
	return new Promise(resolve => {
		navigator.locks.request(NAME, options, lock => {
			if (!lock) { resolve(false); return; }
			held = true;
			resolve(true);
			return new Promise<void>(() => { /* kept until the tab closes */ });
		}).catch(() => {
			// Taken over by another tab, or locks are blocked here: the first stops play, the second must not.
			if (held) { held = false; onLost(); } else resolve(true);
		});
	});
}

/** Take the city for this tab. False if another tab has it; `steal` takes it anyway. */
export async function claimCity(onLost: () => void, steal = false): Promise<boolean> {
	if (held || !navigator.locks) return true;
	if (steal) return ask(onLost, { steal: true });
	// A tab that is being reloaded lets go a moment later, so ask a few times.
	for (let i = 0; i < 6; i++) {
		if (await ask(onLost, { ifAvailable: true })) return true;
		await new Promise(r => setTimeout(r, 400));
	}
	return false;
}
