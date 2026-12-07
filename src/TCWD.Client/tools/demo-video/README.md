# Demo video

Records the short social video (about 22 s, 1080p30) straight from the running game. The camera,
captions and the in-game intervention are scripted. The intervention is a new metro line, M5,
across Nørrebro, drawn with the real tools, so its cost, riders and fares come from the simulation.

## Requirements

- Google Chrome (driven headless through `playwright-core`).
- ffmpeg and ffprobe on `PATH`, or `FFMPEG_DIR` set to their folder.
- `npm install` in this folder, once.

## Steps

```sh
# 1. In src/TCWD.Client, start the dev server:
npm run dev -- --port 5199

# 2. In this folder, shoot. This takes about 2 minutes and writes about 2 GB of 4K frames:
node shoot.mjs <framesDir>

# 3. Encode a 1080p MP4, plus stills every 1.5 s for review:
node encode.mjs <framesDir> <out.mp4>
```

## Notes

- The page renders at 3840×2160, with the UI zoomed 2× so the layout matches 1080p. The DevTools
  screencast only manages about 20 fps at that size, so the whole sequence is shot 3.4× slower
  (`SLOW` in `shoot.mjs`). `encode.mjs` speeds it back up.
- The script lives in `shoot.mjs`:
  - camera keyframes are in `K`;
  - on-screen text is in `lines`;
  - the build steps are in `actions`.
- The end card credits OpenStreetMap. The map data's licence (ODbL) requires that credit.
