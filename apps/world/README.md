# OpenArch3D World

An endless open world in the browser: a sunny coastal city that goes on forever, with mountains,
forests, beaches and ocean around it. Walk, fly, drive and build with no limits.

```
node apps/world/serve.mjs      # or: pnpm world
```

Open http://127.0.0.1:3300 and click **Play**. No install or build is needed; three.js loads from jsDelivr.

## What's in it

- **Infinite world**: 64 m chunks generate around you forever. City blocks with roads, lane markings, sidewalks,
  street lamps, parks with fountains, plazas, skyscrapers with setbacks and antennas. Outside the city:
  hills, ridged mountains with snow, pine and oak forests, palm beaches and the sea.
- **Horizon out to 8 km**: low-detail terrain and a far skyline so the view never ends.
- **Realistic look**: physical sky, moving sun and moon, stars, clouds, reflective ocean, soft shadows,
  image-based lighting, ACES tone mapping, bloom, fog, night lights in every window, rain, storms with lightning.
- **Unlimited blocks**: 27 block types (grass, wood, glass, brick, neon, glow lamps, gold, water, ice…),
  brush sizes 1/3/5, undo/redo.
- **Unlimited objects**: 30+ models — 8 vehicles, houses, villas, skyscrapers, ferris wheel, wind turbine,
  stunt ramps, billboards, trees, lamps, benches and more. Rotate, scale, pick.
- **Drive anything**: arcade physics with drift, nitro, jumps off ramps, wall sliding, 3 cameras, headlights.
  Take cars out of the traffic.
- **Living city**: AI traffic follows the road grid and turns at junctions; pedestrians walk the sidewalks
  and jump out of your way.
- **Your designs in the world**: drop a `.glb` exported by OpenArch3D (`build_3d`, `pnpm cli export`) on the page
  and place it as many times as you like. Imports are kept with your save.
- Minimap and big map, photo mode, save/load (IndexedDB, autosave), export/import world `.json`,
  seeds for new worlds, settings for render distance, traffic, time, weather and graphics.

## Controls

| Key | Action |
| --- | --- |
| WASD | move (Shift sprint / nitro) |
| Space / C | jump or fly up / fly down; handbrake / camera in a car |
| V | walk ⇄ fly |
| F | enter / exit vehicle |
| LMB / RMB / MMB | break · place · pick |
| 1–9, wheel, Tab | hotbar, inventory |
| R, [ ], B | rotate, scale, brush size |
| Z / Y | undo / redo |
| T, M, H, P, O | +1 hour, map, horn, photo, hide UI |

Render distance goes up to 16 chunks (about 2 km of full-detail world) with up to 150 traffic cars and
200 pedestrians. Turn them up as far as your GPU can take. Chunks far behind you are freed and come back
identically, and blocks and objects are looked up by grid and spatial hash, so the world can fill up
without the game slowing to a crawl.

Saving: the world saves to this browser ten seconds after any change, when you switch tabs and when you
close the page. If a close beats the save, a copy kept at that moment is recovered on your next visit.
Each object keeps its own seed, so a skyscraper or a car looks the same after a reload.

Fly mode: hold `Shift` to go fast and `Q` for turbo. (`Ctrl` is not used: `Ctrl+W` would close the tab.)

```
pnpm vitest run apps/world   # grid tests: block ray march, ground probe, spatial hash, seeds
```
