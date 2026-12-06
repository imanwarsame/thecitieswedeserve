# Real-city import (OpenStreetMap → `public/cities/copenhagen.json`)

The game is founded on inner Copenhagen, cut from OpenStreetMap. To refresh the data:

1. Download the area and the rail tunnel/bridge flags from an Overpass server
   (overpass-api.de, or a mirror such as overpass.kumi.systems when it is busy):

   ```sh
   curl -s --data-urlencode "data@tools/osm-import/copenhagen-inner.overpassql" -o osm.json https://overpass-api.de/api/interpreter
   curl -s --data-urlencode "data@tools/osm-import/rail-tags.overpassql" -o rail.json https://overpass-api.de/api/interpreter
   ```

2. Convert:

   ```sh
   node tools/osm-import/convert.mjs osm.json rail.json public/cities/copenhagen.json
   ```

3. `npx vitest run src/sim/__tests__/realCity.test.ts` checks the result founds a working city.

What the converter produces (metres, x east, z south, clipped to the grid's hex, `R` in
`convert.mjs` = `GridConfig.townHexRadius`):

- **ground**: 4 m raster of land / water / green. The sea comes from the coastline (land left,
  water right), lakes and canals from water polygons, parks from leisure/landuse areas.
- **buildings**: footprints (with courtyards), height from `height` / `building:levels` or a
  default per building type, and use from the building tag plus shops/offices/schools mapped
  inside. Residential buildings keep a count of ground-floor shops.
- **roads**: centreline graph split at junctions, with class, lanes, one-way, bridge/tunnel, speed.
- **stations, tracks, lines**: metro and S-train, one line per stretch on the map; lines with
  identical stops (M1/M2, the S-train core) are merged into one service.

Changing the area means changing the bbox in both queries, `LAT0`/`LON0`/`R` in `convert.mjs`
and `GridConfig.townHexRadius`. Saves are tied to the map (`SAVE_VERSION`).

Map data © OpenStreetMap contributors, ODbL. The game shows this credit.
