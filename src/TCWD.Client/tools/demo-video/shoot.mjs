// Shoot the social demo video: a scripted camera plus a real in-game intervention (new metro line M5),
// captured from headless Chrome with the DevTools screencast.
//
//   node shoot.mjs <framesDir> [url=http://localhost:5199/]
//
// The page renders at 3840x2160 with the UI zoomed 2x, so the 3D view and the text are drawn at 4K.
// The 4K screencast only delivers ~20 fps, so everything is shot in slow motion (SLOW) and sped back up
// by encode.mjs. Needs the dev server running (npm run dev -- --port 5199).
import { chromium } from 'playwright-core';
import fs from 'fs';

const framesDir = process.argv[2];
const url = process.argv[3] ?? 'http://localhost:5199/';
if (!framesDir) { console.error('usage: node shoot.mjs <framesDir> [url]'); process.exit(1); }
fs.rmSync(framesDir, { recursive: true, force: true });
fs.mkdirSync(framesDir, { recursive: true });

const SLOW = 3.4;
const DURATION = 22.0;

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--enable-gpu'] });
const page = await (await browser.newContext({ viewport: { width: 3840, height: 2160 }, deviceScaleFactor: 1 })).newPage();
await page.addInitScript(() => {
	document.addEventListener('DOMContentLoaded', () => {
		const s = document.createElement('style');
		s.textContent = '#engine-root > *:not(canvas) { zoom: 2; }';
		document.head.appendChild(s);
	});
});
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(url);
await page.waitForSelector('text=Found city', { timeout: 120000 });
await page.click('button:has-text("Found city")');
await page.waitForSelector('[data-testid=project]', { timeout: 240000 });
await page.waitForTimeout(2000);

const cdp = await page.context().newCDPSession(page);
const frameLog = [];
cdp.on('Page.screencastFrame', f => {
	cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
	const name = `${String(frameLog.length).padStart(5, '0')}.jpg`;
	fs.writeFileSync(`${framesDir}/${name}`, Buffer.from(f.data, 'base64'));
	frameLog.push({ ts: f.metadata.timestamp, name });
});
await page.exposeFunction('__startCast', () => cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: 3840, maxHeight: 2160, everyNthFrame: 1 }));

const result = await page.evaluate(async ({ SLOW, DURATION }) => {
	const e = window.__engine, cc = e.getCameraController(), iso = e.getIsometricCamera(), view = e.getCity();
	const { cityUi } = await import('/src/city/store.ts');
	cityUi.set({ intro: false });
	const key = k => window.dispatchEvent(new KeyboardEvent('keydown', { key: k }));
	const sleep = ms => new Promise(r => setTimeout(r, ms));
	const ms = v => Math.round(v * SLOW);
	const ease = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
	const lerp = (a, b, t) => a + (b - a) * t;

	// ── Camera keyframes: time, x, z, zoom, yaw, pitch offset (zoom eases in log space) ──
	const K = [
		[0.0, 1060, 330, 2.9, 0.55, -0.32],   // low over Nyhavn / Kongens Nytorv, long morning shadows
		[2.3, 1000, 360, 2.3, 0.30, -0.26],
		[4.5, 320, 90, 0.118, -0.18, 0.0],    // the reveal: all of it
		[5.0, 330, 110, 0.13, -0.20, 0.0],
		[7.3, 430, 340, 0.42, 0.12, -0.08],   // rush hour, orbiting
		[8.4, -700, -330, 0.43, 0.0, 0.0],    // Nørrebro, from above
		[12.3, -720, -340, 0.43, 0.0, 0.0],
		[15.6, -690, -360, 0.47, 0.05, 0.0],
		[19.0, -260, -160, 0.2, -0.22, -0.04],
		[22.0, 250, 60, 0.12, -0.40, 0.0],
	];
	const camAt = t => {
		let i = 0; while (i < K.length - 2 && t > K[i + 1][0]) i++;
		const a = K[i], b = K[i + 1], u = ease(Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))));
		return { x: lerp(a[1], b[1], u), z: lerp(a[2], b[2], u), zoom: Math.exp(lerp(Math.log(a[3]), Math.log(b[3]), u)), yaw: lerp(a[4], b[4], u), pitch: lerp(a[5], b[5], u) };
	};
	const apply = t => {
		const c = camAt(t);
		cc.targetLookAt.set(c.x, 0, c.z); cc.currentLookAt.set(c.x, 0, c.z);
		cc.targetZoom = c.zoom; iso.setZoom(c.zoom);
		cc.targetRotationYaw = c.yaw; cc.rotationYaw = c.yaw;
		cc.targetRotationPitch = c.pitch; cc.rotationPitch = c.pitch;
	};

	// ── Overlays (zoomed 2x like the game UI, so sizes are in 1080p units) ──
	const css = document.createElement('style');
	css.textContent = `
	html.demo-noui #engine-root > *:not(canvas) { opacity: 0; }
	#engine-root > *:not(canvas) { transition: opacity ${ms(600)}ms cubic-bezier(0.2,0,0,1); }
	.demo-type { position: fixed; left: 50%; bottom: 120px; z-index: 9999; zoom: 2; transform: translateX(-50%); text-align: center; pointer-events: none;
		font-family: 'Barlow', system-ui, sans-serif; color: #23262b; white-space: nowrap; }
	.demo-type .big { font-weight: 700; font-size: 84px; line-height: 1; letter-spacing: -0.015em;
		text-shadow: 0 0 2px rgba(250,248,244,0.9), 0 0 18px rgba(250,248,244,0.95), 0 0 42px rgba(250,248,244,0.85); }
	.demo-type .small { font-weight: 500; font-size: 30px; margin-top: 16px; color: #23262b;
		text-shadow: 0 0 2px rgba(250,248,244,0.95), 0 0 14px rgba(250,248,244,0.95), 0 0 30px rgba(250,248,244,0.85); }
	.demo-type .rule { width: 0; height: 6px; background: #c8102e; margin: 0 auto 22px; transition: width ${ms(500)}ms cubic-bezier(0.2,0,0,1); }
	.demo-type.on .rule { width: 96px; }
	.demo-type .big, .demo-type .small { opacity: 0; transform: translateY(26px); transition: opacity ${ms(380)}ms cubic-bezier(0.2,0,0,1), transform ${ms(380)}ms cubic-bezier(0.2,0,0,1); }
	.demo-type .small { transition-delay: ${ms(120)}ms; }
	.demo-type.on .big, .demo-type.on .small { opacity: 1; transform: none; }
	.demo-end { position: fixed; inset: 0; z-index: 9998; zoom: 2; display: flex; flex-direction: column; align-items: center; justify-content: center;
		background: rgba(236,232,225,0.9); opacity: 0; transition: opacity ${ms(800)}ms cubic-bezier(0.2,0,0,1); color: #23262b; font-family: 'Barlow', system-ui, sans-serif; pointer-events: none; }
	.demo-end.on { opacity: 1; }
	.demo-end .rule { width: 96px; height: 6px; background: #c8102e; margin-bottom: 30px; }
	.demo-end .t { font-weight: 700; font-size: 96px; letter-spacing: -0.01em; line-height: 1; }
	.demo-end .s { font-size: 30px; color: #4b5058; margin-top: 24px; }
	.demo-end .c { font: 17px 'IBM Plex Mono', ui-monospace, monospace; color: #7d828a; margin-top: 56px; }
	.demo-cur { position: fixed; left: 0; top: 0; z-index: 10000; zoom: 2; width: 30px; height: 30px; pointer-events: none; opacity: 0; transition: opacity ${ms(200)}ms; filter: drop-shadow(0 2px 3px rgba(0,0,0,0.35)); }
	.demo-cur.on { opacity: 1; }
	.demo-ripple { position: fixed; z-index: 9999; zoom: 2; width: 18px; height: 18px; margin: -9px 0 0 -9px; border-radius: 50%; border: 3px solid #c8102e; pointer-events: none; animation: demo-rip ${ms(550)}ms ease-out forwards; }
	@keyframes demo-rip { from { transform: scale(0.4); opacity: 1; } to { transform: scale(3.2); opacity: 0; } }`;
	document.head.appendChild(css);
	document.documentElement.classList.add('demo-noui');

	const type = document.createElement('div'); type.className = 'demo-type';
	type.innerHTML = '<div class="rule"></div><div class="big"></div><div class="small"></div>';
	document.body.appendChild(type);
	const end = document.createElement('div'); end.className = 'demo-end';
	end.innerHTML = '<div class="rule"></div><div class="t">The Cities We Deserve</div><div class="s">A city-builder on real Copenhagen data.</div><div class="c">Map data © OpenStreetMap contributors</div>';
	document.body.appendChild(end);
	const cur = document.createElement('div'); cur.className = 'demo-cur';
	cur.innerHTML = '<svg viewBox="0 0 24 24" width="30" height="30"><path d="M3 2 L3 19 L7.6 14.8 L10.6 21.5 L13.4 20.3 L10.4 13.7 L16.6 13.6 Z" fill="#fff" stroke="#23262b" stroke-width="1.4" stroke-linejoin="round"/></svg>';
	document.body.appendChild(cur);

	const _v = iso.getCamera().position.clone();
	const toScreen = p => { _v.set(p.x, 0, p.z).project(iso.getCamera()); return { x: (_v.x + 1) / 4 * innerWidth, y: (1 - _v.y) / 4 * innerHeight }; }; // in 2x-zoomed CSS px
	let curWorld = null;
	const ripple = p => { const s = toScreen(p); const r = document.createElement('div'); r.className = 'demo-ripple'; r.style.left = `${s.x}px`; r.style.top = `${s.y}px`; document.body.appendChild(r); setTimeout(() => r.remove(), ms(650)); };

	// Lines of type: [from, to, big, small]
	const lines = [
		[0.15, 2.25, 'This is Copenhagen.', ''],
		[2.45, 4.45, 'Street by street.', 'Central Copenhagen · 260,000 simulated residents'],
		[4.8, 7.25, 'Every commute, simulated.', 'Morning rush hour, as it happens'],
		[7.55, 8.5, 'Now change it.', ''],
		[8.6, 10.75, 'Dig a metro line.', '€160 million of tunnel under Nørrebro'],
		[10.9, 12.35, 'Add stations. Run trains.', ''],
		[12.5, 15.5, 'Within an hour, people ride it.', 'Riders, fares and upkeep, counted live'],
		[15.9, 18.8, 'Was it worth €450 million?', ''],
	];

	// ── The intervention: metro line M5 across Nørrebro ──
	const S = [{ x: -1450, z: -320 }, { x: -910, z: -400 }, { x: -520, z: -330 }, { x: -157, z: -390 }];
	const NAMES = ['Ågade', 'Blågårds Plads', 'Dronning Louises Bro', 'Botanisk Have'];
	const stopNodes = [];
	const DRAW0 = 8.6, DRAW1 = 10.5;
	const drawCursor = t => {
		const u = Math.min(1, Math.max(0, (t - DRAW0) / (DRAW1 - DRAW0))) * (S.length - 1);
		const i = Math.min(S.length - 2, Math.floor(u)), f = ease(u - i);
		return { x: lerp(S[i].x, S[i + 1].x, f), z: lerp(S[i].z, S[i + 1].z, f) };
	};
	let added = 0;
	const actions = [
		[4.7, () => cityUi.setLayer({ net: 'volume' })],
		[7.4, () => { cityUi.setLayer(null); cityUi.set({ underground: true }); document.documentElement.classList.remove('demo-noui'); }],
		[8.4, () => { cityUi.set({ railGrade: 'tunnel' }); cityUi.setTool('rail'); curWorld = S[0]; cur.classList.add('on'); key(' '); }], // pause to build, as a player would
		[10.65, () => { ripple(S[3]); void view.commitPath(); }],
		[10.85, () => cityUi.setTool('metroStation')],
		...S.map((p, i) => [11.0 + i * 0.22, () => { curWorld = p; ripple(p); view.client.command({ type: 'placeStop', mode: 'metro', at: p, name: NAMES[i] }).then(r => { if (r.ok) stopNodes[i] = r.created[0]; }); }]),
		[11.9, () => { cityUi.setTool('depot'); curWorld = S[0]; }],
		[12.05, () => { ripple(S[0]); void view.client.command({ type: 'placeDepot', at: S[0] }); }],
		[12.3, () => { void view.client.command({ type: 'createLine', mode: 'metro', name: 'M5', color: '#e8a33d', stops: stopNodes.slice(), circular: false, vehicles: 6 }); cityUi.setTool('inspect'); cur.classList.remove('on'); key('2'); }],
		[13.2, () => cityUi.set({ panel: 'impacts' })],
		[15.7, () => { cityUi.set({ panel: 'budget', underground: false }); key('1'); }],
		[18.9, () => { cityUi.set({ panel: 'none' }); key(' '); }],
		[19.1, () => end.classList.add('on')],
	];

	// ── Rehearsal: warm geometry, shaders, layers and panels at normal speed (keeps it morning) ──
	key('1');
	for (const t of [0, 4.5, 7.3, 10, 19, 22]) { apply(t); await sleep(700); }
	cityUi.setLayer({ net: 'volume' }); apply(7.3); await sleep(1200); cityUi.setLayer(null);
	cityUi.set({ underground: true }); apply(10); await sleep(1500); cityUi.set({ underground: false });
	cityUi.set({ panel: 'impacts' }); await sleep(500); cityUi.set({ panel: 'budget' }); await sleep(500); cityUi.set({ panel: 'none' });
	// A four-station metro costs about €450 million, so borrow for it before the camera rolls.
	for (const amount of [400_000_000, 50_000_000]) await view.client.command({ type: 'takeLoan', amount });
	apply(0); await sleep(1500);

	await window.__startCast(); await sleep(600);
	let frames = 0, t0 = 0, ai = 0;
	await new Promise(resolve => {
		const tick = now => {
			if (!t0) { t0 = now; window.__t0 = Date.now() / 1000; }
			const t = (now - t0) / 1000 / SLOW;
			frames++;
			apply(Math.min(t, DURATION));
			while (ai < actions.length && t >= actions[ai][0]) actions[ai++][1]();
			if (t >= DRAW0 && t < 10.65) {
				// Drawing the track: drop a path point as the cursor reaches each station; the preview follows the cursor.
				const p = drawCursor(t); curWorld = p;
				const reached = Math.min(S.length, Math.floor(Math.min(1, (t - DRAW0) / (DRAW1 - DRAW0)) * (S.length - 1) + 1e-6) + 1);
				while (added < reached) { view.addPathPoint(S[added]); ripple(S[added]); added++; }
				view.updatePathPreview(p);
			}
			if (curWorld) { const s = toScreen(curWorld); cur.style.transform = `translate(${s.x - 4}px, ${s.y - 3}px)`; }
			const l = lines.find(l => t >= l[0] && t < l[1]);
			if (l) {
				if (type.dataset.id !== l[2]) { type.dataset.id = l[2]; type.classList.remove('on'); void type.offsetWidth; type.children[1].textContent = l[2]; type.children[2].textContent = l[3]; type.children[2].style.display = l[3] ? '' : 'none'; }
				type.classList.add('on');
			} else { type.classList.remove('on'); type.dataset.id = ''; }
			if (t < DURATION) requestAnimationFrame(tick); else resolve();
		};
		requestAnimationFrame(tick);
	});
	return { t0: window.__t0, frames, stopNodes, lines: view.client.lines.lines.filter(Boolean).map(l => l.name) };
}, { SLOW, DURATION });

await page.waitForTimeout(300);
await cdp.send('Page.stopScreencast');
fs.writeFileSync(`${framesDir}/index.json`, JSON.stringify({ t0: result.t0, duration: DURATION, slow: SLOW, frames: frameLog }));
console.log(JSON.stringify({ ...result, captured: frameLog.length }));
console.log('errors:', errors.slice(0, 8).join(' || ') || 'none');
await browser.close();
process.exit(0);
