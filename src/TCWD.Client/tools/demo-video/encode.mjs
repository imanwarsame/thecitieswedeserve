// Turn the slow-motion 4K screencast frames from shoot.mjs into a real-time 1080p30 MP4, plus review stills.
//
//   node encode.mjs <framesDir> <out.mp4>
//
// Uses ffmpeg/ffprobe from PATH, or set FFMPEG_DIR to the folder holding them.
// Downscaling from 4K keeps text and edges sharper than capturing at 1080p.
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const [framesDir, outFile] = process.argv.slice(2);
if (!framesDir || !outFile) { console.error('usage: node encode.mjs <framesDir> <out.mp4>'); process.exit(1); }
const bin = name => (process.env.FFMPEG_DIR ? path.join(process.env.FFMPEG_DIR, name) : name);
const FPS = 30;
const idx = JSON.parse(fs.readFileSync(path.join(framesDir, 'index.json'), 'utf8'));
const SLOW = idx.slow ?? 1;
const F = idx.frames, n = Math.round(idx.duration * FPS);

// For each output frame take the captured frame nearest its (slow-motion) moment.
let j = 0, list = '';
const used = new Set();
for (let k = 0; k < n; k++) {
	const t = idx.t0 + (k / FPS) * SLOW;
	while (j + 1 < F.length && F[j + 1].ts <= t) j++;
	const pick = j + 1 < F.length && Math.abs(F[j + 1].ts - t) < Math.abs(F[j].ts - t) ? j + 1 : j;
	used.add(pick);
	list += `file '${F[pick].name}'\nduration ${(1 / FPS).toFixed(6)}\n`;
}
list += `file '${F[j].name}'\n`;
fs.writeFileSync(path.join(framesDir, 'list.txt'), list);
console.log(`output frames ${n}, distinct ${used.size}`);

fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
const ff = args => execFileSync(bin('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
ff(['-f', 'concat', '-safe', '0', '-i', path.join(framesDir, 'list.txt'), '-fps_mode', 'cfr', '-r', String(FPS),
	'-vf', 'scale=1920:1080:flags=lanczos', '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-profile:v', 'high',
	'-pix_fmt', 'yuv420p', '-movflags', '+faststart', outFile]);

const stills = path.join(path.dirname(outFile), 'stills');
fs.mkdirSync(stills, { recursive: true });
for (let t = 0.5; t < idx.duration; t += 1.5) ff(['-ss', t.toFixed(1), '-i', outFile, '-frames:v', '1', path.join(stills, `t${t.toFixed(1).padStart(4, '0')}.jpg`)]);
console.log(execFileSync(bin('ffprobe'), ['-v', 'error', '-show_entries', 'stream=width,height,r_frame_rate:format=duration,size', '-of', 'csv=p=0', outFile]).toString().trim().replace(/\s+/g, ' '));
