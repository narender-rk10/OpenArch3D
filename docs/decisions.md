# Decisions where the build sheet is silent or contradicts itself

Each entry records a call made during implementation so it can be reviewed and overturned.

## Deployment: hosted remotely

The owner chose remote hosting on 2026-11-05. This overrides the PRD's "self-host + single tenant"
default for v1. `docker compose up` remains the way to run the whole stack, locally or on a server.

| Area | Decision | Effect on the build sheet |
| --- | --- | --- |
| Database | Postgres for specs, jobs, export records and editor state | Replaces SQLite in F-082 |
| Generated files | S3-compatible storage, with a local-disk adapter for development and self-hosters | Extends F-050's backend-agnostic approach to artifacts |
| Job queue | `pg-boss` on Postgres, so no Redis | Implements F-060's queue contract |
| MCP transport | HTTP for remote clients, stdio kept for local use | Already required by the PRD |
| Login | Per-user login on the studio and on remote MCP | New feature F-140 |
| Tenancy | Isolation per organization, enforced by Postgres row-level security | New feature F-141; partly overrides the PRD non-goal, and billing stays out of scope |
| Render spend | A per-organization GPU budget on top of per-request `maxGpuSeconds` | Extends F-061 |

Not yet chosen: the hosting provider and the auth provider. Compilers stay pure and never touch
the database, so none of this changes them.

## Brief to walls: deterministic layout solver

The build sheet says `parse_brief` never emits coordinates, but no feature created them. The owner
chose a deterministic solver (F-017) over letting the LLM place walls: the LLM outputs only the room
program, and the solver places the walls. It must land before the MCP router (F-091). Contracts for
F-017, F-140 and F-141 are in `features-proposed.md`.

## Spec package

| Topic | Gap in the build sheet | Decision |
| --- | --- | --- |
| `RoomProgram`, `RoomType` | Used but never defined | `{ roomId, label, type, levelId?, minArea?, targetArea?, adjacency?: { to, strength: 'require' \| 'prefer' }[] }`. `RoomType` adds `stair`, which F-023 needs as an egress terminal because the schema has no stair element. |
| `Issue` | Used but never defined | `{ code, severity, message, hint?, path?, refs? }` in `packages/spec/src/contracts.ts`. |
| Plan orientation | `F-004` says "moved 0.3m south" with no axis convention | +y is north and +x is east. |
| ID uniqueness | Scope not stated | `wallId` and `openingId` are unique across the whole spec, not per level. |
| Round-trip bytes | Key order not defined | Canonical JSON: sorted keys, 2-space indent, trailing newline. |
| `units` | Site and wall comments say metres | All stored values are metres. `units` only selects display. |

## Compiler 2D

| Topic | Gap in the build sheet | Decision |
| --- | --- | --- |
| X joints vs crossing walls | F-010 trims X joints but also fails on crossing walls | An X joint is four wall ends meeting at a shared node. Two walls passing through each other mid-span are an error; the hint says to split them. |
| T joint trimming | "Trim both walls" | Only the stem is trimmed, to the near face of the wall it meets. That already removes the overlap, and the through wall keeps a clean rectangle. |
| Collapsed walls | Which geometry survives is not stated | The longer wall survives unchanged, because a compiler must not move a wall the spec pinned. An opening on the dropped wall becomes an error. |
| `deriveRooms` signature | Matching needs the program, which the signature lacks | Added a third `program` parameter and an `issues` result. |
| Room matching | "Area + adjacency" swapped identities after a 0.4 m wall move | Added a shape cost: corridors must be elongated, and only corridors may be under 1.5 m wide. Also added an optional `RoomProgram.anchor` point, which decides identity outright. The solver always sets it. The field is optional and no spec has shipped, so the version stays 1.0. |
| `Layout2D` | Used but never defined | One level: see `packages/compiler-2d/src/types.ts`. |
| Door swing | `in`/`out`/`left`/`right` not defined | `in` swings to the left of the wall's start→end direction and `out` to the right. `-left` hinges at the jamb nearer the wall start. Exterior walls run counter-clockwise in the fixtures, so `in` means inside. |
| French doors | F-012 mentions `kind: 'french-door'`, which the F-001 schema does not allow | Not implemented. Exterior windows always need the 0.3 m sill. |
| Joint clearance | "10 cm" from what | From the face of the meeting wall, not its centerline. |
| Dimension overlap | F-015 covers dimensions only | Room labels count as obstacles too, so dimension text never prints over them. |
| Golden file names | One `plan.svg` per fixture, but fixture 04 has two levels | The first level is `plan.svg`; others are `plan-<levelId>.svg`. |
| Fixture wall count | F-011 says "adding a 6th wall"; a 4-room plan needs 7 walls | The test adds one more wall to fixture 02. |

## Compiler PDF

| Topic | Gap in the build sheet | Decision |
| --- | --- | --- |
| Deck length | F-031 lists 6 sections but requires 8 pages for fixture 03 | Cover, concept, a clean and a dimensioned plan per level, two material pages, area schedule, cost. That is 8 pages for one level and 10 for two, within the PRD's 6 to 10. |
| Spec book length | 5 sections but 3 pages for fixture 01 | Doors and windows, finishes, then electrical and plumbing each start a new page. Long tables flow onto more pages. |
| Dates | A title block needs a date, but `@deterministic` bans the clock | The caller passes the date. PDFs contain no creation or modification timestamp. |
| Deck images at 300 dpi | The deck has no raster images yet | Everything is vector, so the requirement holds. Recheck when F-063 adds a cover render. |
| Material board | F-031 wants catalog swatches | Swatches come from the catalog's `finishes.json`, shared with the 3D scene. They are flat colours until materials have real textures. |
| Finish overrides | "Overridable in spec extension", but the strict schema has no such field | Not implemented. Finishes come from room-type defaults only. |
| Electrical and plumbing points | The schema has no such data | Counts are defaults per room type in `finishes.json`, not an engineered design. |
| `costSummary` signature | Takes one layout, but a duplex has two | Accepts one layout or an array. |
| North arrow | `site.orientation` has no sign convention | Degrees that the plan's +y axis sits clockwise of true north. |
| Non-Latin text | The built-in PDF fonts cover Western characters only | Other scripts print as `?`. **Hindi labels need an embedded Unicode font before launch in India.** |
| Pricing | No real rates supplied | `pricing-eu-sample.json` holds **made-up rates for tests. Replace them before quoting anyone.** |

## Assets and compiler 3D

| Topic | Gap in the build sheet | Decision |
| --- | --- | --- |
| Catalog scope | F-050 needs a catalog, and none was supplied | `packages/assets` holds a small sample catalog of 24 items, with no models, thumbnails or prices. `thumbUrl` is a placeholder. F-051 (the download cache) is not built, because nothing downloads yet. |
| Furniture models | No models exist | Items render as plain boxes at their true size, using one fabric material. |
| `buildScene` signature | Takes one layout, but buildings have several levels | `buildScene` builds one level as specified, and `buildBuilding` combines them. |
| Node names | F-040 names nothing | `id` such as `wall:wall-south` in the scene graph. In the GLB, `:` and `.` become `_`, because three.js strips them on load. `extras.specRef` keeps the exact reference. |
| Doors | F-041 covers holes only | Each door is also a leaf mesh with its origin at the hinge, and `extras.openAngle` says which way it opens. |
| Wall finishes | F-043 keys finishes by room, but a wall borders two rooms | Walls are one mesh with one material, picked by `<wallId>.wall`. **So 3D bathrooms show painted walls, while the spec book says tile.** Fixing this needs a finish layer on each wall face. |
| Stairs | The schema has no stair element | A `stair` room is only a floor and walls, so the tour cannot climb between levels. Each level can be walked on its own. |
| `extractColliders` | Takes a scene but must read `Layout2D` | The scene graph keeps its source layouts. A wall is one collider made of several boxes, so "one collider per wall" holds while doorways stay open. |
| `placeFurniture` signature | Door checks need the layout | Added a third `{ layout }` parameter. |
| 0.6 m between furniture | F-045's rule also applies to a bed and its nightstand | Applied as written to solid items. Rugs and pendants are exempt. |

## Tour

| Topic | Gap in the build sheet | Decision |
| --- | --- | --- |
| Dimension key | F-071 uses D to strafe, and F-074 uses D to toggle dimensions | T toggles dimensions. |
| Stairs | The schema has no stair element | In a stair room, G jumps to the stair on the other level. There is no climbing animation. |
| `collidersUrl` | Only carries colliders, but the tour also needs rooms, doors and dimensions | The file holds `TourData`, which includes the colliders. |
| `guidedPath` signature | Takes `Layout2D`, but the browser has no compilers | Takes a `TourLevel`, which `buildTourData` derives from the layout on the server. |
| Exterior doors | They open, yet F-072 says a player can never leave | They open, and the building's bounds still stop the player at the threshold. |
| Guided doors | A route must pass through doors | Doors open as the camera approaches. Guided mode has no collision. |
| Swatch storage | F-077 writes to the spec, which had no field for it | Added optional `RoomProgram.finishes`. This also gives F-033 its overrides. |
| Furniture collision | F-044's colliders cover walls and doors only | **A player can walk through furniture.** |
| Lighting | Not specified | Flat ambient and sun light, with no shadows on any preset. |
| Mobile textures | F-076 asks for 512 px textures | Nothing has textures yet, so this has no effect. |

## MCP router

| Topic | Gap in the build sheet | Decision |
| --- | --- | --- |
| LLM provider | Not named | The owner chose LiteLLM as the one address for every provider (F-247), and a bring-your-own option. See F-142 in `features-proposed.md`. |
| Default model | Not named | `gemini/gemini-3.6-flash`, which Google labels stable, in `.env`. Each account can choose another in the studio. |
| Structured output | Providers differ | The router sends plain `json_object` with the schema in the prompt, then validates locally. LiteLLM's `response_schema` extension would tie it to LiteLLM. |
| Tool count | The PRD says 12, and the table lists 14 | 14: the 12 plus `get_spec` and `update_spec`, as the PRD's text says. |
| Spec input | Contracts pass the whole spec each time | Tools also accept `specId`, so a chat does not resend the spec on every turn. |
| Solving | Who calls F-017 is not stated | Tools that need geometry run it once when a spec has no walls, and save the result. |
| `compile_plan` output | `layout` is singular | An array, one per level. `svgUrl` and `dxfUrl` are the first level, and `levels` lists them all. |
| Furniture | The schema has no field for it | Stored beside the spec. It is not in the spec's diff. |
| Tour link | F-098 encodes state in the URL | The studio that would read it is not built, so the tour page is generated and served from a signed link. |
| Render and video | No provider exists yet | `queue_render` and `compose_video` return a failed job saying so, rather than pretending. |
| Storage | Postgres and S3 are decided, but not built | Local files behind `SpecStore` and `ArtifactStore`, and an in-process `JobQueue`. **Jobs do not survive a restart.** |
| Login | F-140 is not built | MCP over HTTP requires one shared `OPENARCH3D_API_TOKEN`, and all requests are one organization. The router refuses a public address without it. **This is not yet safe for outside customers.** |
| JSON Schema draft | Not specified | Draft-07. The default draft writes coordinate pairs in a form MCP validators reject. |
| Condition name | Our `source` export condition collided with one in `eventsource-parser` | Renamed `workspace-source`. |

## Web app

| Topic | Gap in the build sheet | Decision |
| --- | --- | --- |
| UI and backend | Not named | React and Vite for the UI, Hono for the backend. |
| Who picks tools | The PRD assumes a chat client's LLM | The owner wants users to write a requirement in our app, with the LLM picking from the MCP tools. See F-143. |
| Database driver | Not named | Plain SQL on `pg`, and PGlite when no server is set. One schema and migration list serve both. All database tests pass on both. |
| Isolation | F-141 | Queries run in a transaction as a non-superuser role with `app.org_id` set, so row-level security filters them even if a query forgets to. |
| Login | F-140 left the provider open | Built in: email and password hashed with scrypt, and random session tokens stored hashed, in HttpOnly SameSite=Lax cookies. **There is no password reset or email verification yet.** A provider can replace it later. |
| Organizations | F-140 allows several per user | Each user gets one of their own. There are no invitations yet. |
| Regions | Open question 5 asked which cost data to ship | The owner wants all markets. `REGIONS` sets currency, units, default rule set and pricing table per project. India, the US, Europe and International exist. **Their rates are made-up samples, and the UI says so.** |
| Area units | `units` only selects display | The UI shows m² and sq ft together. **PDFs and DXF stay metric, even for a US project.** |
| Plan on screen | The sheet is A3 with wide margins | The UI crops the view with an SVG view fragment. The file stays true A3 at 1:100. |
| Generated files | User text ends up inside them | They are served with a sandboxing CSP, and the tour frame is sandboxed, so neither can reach the app or its session. |
| Tour materials | F-077 writes to the spec from inside the tour | The sandboxed tour posts the change to the page around it. That page sends it to a route that accepts finish paths only. |
| Jobs | `pg-boss` was chosen | Not added yet: export jobs run in-process and are lost on restart. Exports are quick to recreate. |
| MCP for customers | F-140 | The web app has per-user login, but remote MCP still has one shared token and one organization. **Do not offer remote MCP to outside customers yet.** |

## Editor

The owner chose an open-source 3D editor (MIT; React Three Fiber and WebGPU) on 2026-11-05. F-080 calls
for a fork. It was first used from its published packages, then copied into this repository and renamed
on 2026-11-16, and removed on 2026-11-27; see "One editor" below.

## Validate

| Topic | Gap in the build sheet | Decision |
| --- | --- | --- |
| Profiles | F-025 types `rules: Rule[]` but says profiles are data in JSON | `rules` is a list of rule ids and `overrides` holds thresholds. Rule code stays out of the JSON. |
| `room.minWidth` | "Any dimension ≥ 2.1 m" would fail every corridor | Corridors, entries, stairs, storage and utility rooms are exempt. |
| Door vs egress width | A 0.8 m door is legal, yet egress paths need 0.9 m | Egress width applies to the rooms along the path, not to door leaves. |
| Accessible door width | F-021 says 0.85 m, F-026 says 0.815 m | Both rules run, so 0.85 m is the effective minimum under ADA. |
| `ada.turnRadius` | "1.525 m clear circle" | 1.525 m is the circle's diameter, the usual 60 in turning space. |
| `ada.threshold` | The schema has no threshold field | Reports as `info`, because it cannot be measured. |
| Egress terminals | No stair element in the schema | A room of type `stair` counts as an exit. |
| Profile thresholds | Only the bedroom numbers are specified | `IRC2021` and `NBC2016` contain only the build sheet's bedroom values and `IBC2021` has no overrides. **None has been checked against the published code, so passing a profile is not code compliance.** |

## Videos are recorded in the browser, not with ffmpeg

Each frame is stepped by hand and encoded with Chrome's WebCodecs H.264 encoder, then muxed with mp4-muxer.
Stepping keeps a video smooth however slowly a server renders without a GPU, and nothing needs installing
beyond Chrome, which marketing pictures need anyway. Chromium has no H.264 encoder, so servers need Google
Chrome. On software rendering a 40 s video took about 2 to 3 minutes on the development machine.

## Marketing files are HTML printed by Chrome, not pdf-lib

Adverts need image layout and good text shaping, which a browser does well. Unlike the drawing set they
are not byte-for-byte reproducible, because Chrome stamps them. Templates escape all text, allow only data
images, and run with scripts and network off, so user text cannot reach anything.

## Facts in an advert come from the compiler

Areas and room counts are computed from the plan and cannot be overridden by copy. The model is told never
to invent a price, contact details or a registration number, and the "artist's impression" line cannot be
turned off. That line, and the reminder about RERA numbers, are not legal advice for any market.

## One editor: the plan editor (the 3D editor was removed on 2026-11-27)

The plan editor moves walls and openings in the spec itself. It stays, because it is quick and works anywhere.

The 3D editor (F-080, F-082, F-101, F-181) was a full editor with its own scene model, copied in from
open-source code (MIT) on 2026-11-16. The owner removed it on 2026-11-27, with the Babylon.js township
app and the unused openhouse package, because the product is now AI-first (describe, compare options,
regenerate a part, change by chat, after drafted.ai) on one engine, three.js:

- It was 13 times the size of the rest of the code (about 650,000 lines in `scene-core`, `scene-viewer`,
  `scene-nodes`, `scene-editor`, `geometry-script`, `ifc-converter`, `units`, plus `scene-bridge` and
  `apps/editor3d`), with its own scene model kept in step with the spec by a two-way merge.
- It used another stack (React Three Fiber, WebGPU, Radix, Tailwind) beside the walkthrough's three.js,
  needed about 6 GB to type-check, so it sat outside `pnpm lint`, and took upstream changes by hand.
- Its interface was its own, not the studio's.

What stays from it:
- The furniture library: 144 models and thumbnails, now in `packages/assets/library/items` and served
  at `/items/<name>/…` as before, so saved projects that name `/items/<name>/model.glb` still work. The
  MIT notice is in `LICENSES/scene-packages.txt` and `packages/assets/library/LICENSE.txt`.
- `spec.decor` (wall colours and placed objects) is unchanged, and still drawn by the 3D tab and the tour.
- IFC (BIM) export is planned from the spec itself, using the removed converter's writer as a starting
  point.

What went:
- The 3D editor tab and the `/editor` page.
- The `/api/projects/:id/scene3d` and `/api/editor3d/open` routes.
- The `open_in_editor` MCP tool and `OPENARCH3D_EDITOR_URL`.
- The integrator's `editorArea`.
- `/township` and its link on the home page.
- `pnpm e2e:editor3d`, `demo:editor3d`, `build:scene-sandbox`, `e2e:township`, `township:models`,
  `setup:openhouse` and `video:openhouse`.

The removed code is kept outside the repository, in `../OpenArch3D-removed-2026-11-27`, and was never
part of a commit in this branch.

## Hand edits replace furniture

A wall that moves can leave a sofa inside it, so saved placements are dropped on an edit and placed afresh.
A room furnished with a particular intent loses that choice. Keeping it would need re-placement per item.

## FSI and setbacks come from the user

No city's rules are assumed. A limit is applied only if the brief or project states it. Verified rules per
city need data and a professional review, which we do not have.

## An open-plan room is one room

A kitchen open to the living room merges with it: one polygon with the combined area, and `includes` for
furniture. So schedules show one line for it, and rule checks treat the whole space as a living room.

## AI pictures start from the 3D model

Generating a home from words alone shows a home that does not exist. Starting from a view of the model keeps the room, camera and furniture close to the plan. Testing showed the model still changes things: a rug came out larger, and a loose instruction brought in plants, ceiling mouldings and a garden view. So the instruction forbids additions, each picture sits beside its source, and every advert says its images are AI-generated. Gemini's lightest image model made 5 pictures in about 50 s on a free key, through LiteLLM, so another provider needs only a config change.

## Customers are builders, architects and homeowners

The owner chose all three on 2026-11-06. They share one plan, one tool list and one brief, and differ in the design and the tone of the words.

## Real-time realism, not ray tracing

The tour runs in a browser on ordinary laptops, so light is a sun with shadow maps plus soft ambient light, not global illumination. Rooms that get no direct sun look flatter than a render. Baked light would look better but stops doors casting shadows, and needs a render step for each plan.

## Tools looked at for realism and motion

- OpenToonz (Modified BSD) is a desktop program for 2D cel animation. It does not suit a 3D walkthrough, and its README describes no way to run it as a service. Not used.
- SculptForge (GPL-3.0) is a desktop 3D sculpting program with a command line. It could help an artist make furniture models outside the product. Not built in, because of its licence and purpose.
- StableGen (GPL-3.0) is a Blender add-on that paints AI textures onto models through ComfyUI, and asks for about 8 GB of graphics memory or more. It is the closest match for lasting realism, but needs a GPU server. We borrow its idea of starting from camera views of the model. Worth another look if the product gets a render server. Some of its models are for non-commercial use only.
- Motion graphics with Claude: the search found Claude Code writing Remotion scenes, and a third-party page describing a Claude Motion product for Team and Enterprise plans, which we did not verify. Both make animation while building, not inside a customer's running app. Videos here stay recorded from the tour.

## F-062 without Remotion

The build sheet names Remotion. Its licence requires a paid company licence above a small team size, and it would add a second way of making video, since it renders in Chrome as the recorder already does. So F-062's behaviour (template registry, safe margins, asynchronous MP4, segment manifest) is built on the existing recorder, and `RenderEngine` keeps the name only for the contract. Choosing Remotion later would be another provider. Check the licence terms before relying on this summary of them.

## F-060 without pg-boss

An earlier decision named pg-boss. Work is still run in the server process, and records are saved in Postgres. A restart cannot resume running work, so such a job reads as failed and retryable. This suits one server. Running several servers, or separate workers, is when pg-boss becomes worth it: today a second server would mark the first server's running jobs as failed.

## F-061 runs Blender as a program

No render service has been chosen, so the provider starts Blender on the same machine. On a GPU server this is the production path too. A hosted service would be another `RenderProvider`. Settings go through a JSON file, so nothing a user wrote is pasted into Python. Blender is not installed on the development laptop, so the script itself has never run, and F-061's "preview under 15 s" acceptance is **not yet met or measured**. Only stills are made. `final` makes no MP4 yet.

GPU limits are per request. The per-organization budget in F-141 is not built.

## F-063 judges pixels

A verdict reads the picture: mean brightness for lighting, share of pure black or white for exposure, and how many parts of an 8 x 8 grid have detail for composition. It is a cheap and repeatable check, and cannot tell a good view from a dull one.

## CLI runs from this checkout

`pnpm cli` and the `openarch3d` bin run from source, and `tour` and `serve` use files in this repository. It is not a package someone can install on their own, which can wait until there is a name and a registry to publish to.

## Metrics access

`/metrics` answers with no token only when the app's public address is local. Set `OPENARCH3D_METRICS_TOKEN` to read it elsewhere. Without one, it looks absent. Counts reset on restart, as is normal for Prometheus.


## Decor

`spec.decor` holds how the home looks: wall colours per wall face, objects placed in it, and the editor's own layer so it reopens as it was left. It changes no check or drawing. Saves are last-write-wins, because looks cannot make a plan invalid. Rooms that the 3D editor works out from walls (`zone` nodes) are not saved, as they would go stale.

The walkthrough and videos show wall colours and objects, and each tour page carries its object files so it still makes no outside requests. Textured finishes show there as their nearest flat colour, and you can walk through objects, because they have no collision. The GLB export, CLI tour, PDFs and photo-real renders do not show objects yet.

Uploaded models are GLB files of up to 40 MB, kept per organization. Library models are read from this repository. The server downloads only from the upstream library's storage, and only for an older project whose model is not kept here, so a spec cannot make it fetch anything else.

## AI 3D models

**Taken out on 2026-12-23 (F-246): no page offered it. The assistant designs objects itself (`make_object`).** The notes below are kept in case it returns.

The editor could make a model from a sentence through Tripo, chosen because it charges per model from a $1 top-up, with no monthly plan, and does not charge for failures. `ModelGenerator` keeps the service swappable. Set `OPENARCH3D_MODEL_GEN_API_KEY` to turn it on. Each organization is limited to 20 models a day by default, counted in memory, so a restart resets the count.

**Before offering this to customers, get Tripo's written consent or check it with them.** Its terms (updated 11 July 2025, section 3.2) bar making its model service available to third parties, including end users, without it. Those terms give ownership of outputs to paid users, but do not define "paid user", so it is unclear whether buying API credits counts. Result: fine for the owner's own testing; not cleared for sale.

## Video adverts are cut, not walked

A walkthrough at walking pace suits a website, but an advert has to say what it is in the first seconds. So `ad-15` and `ad-30` set every camera themselves, with the tour opened without a guided route, and cut between short shots with a 0.3 s blend. They reuse the same recorder, encoder and fonts as the walkthrough, so nothing new needs installing. The rooms are chosen by type and size, not by a model, so the same plan always gives the same advert.

The call to action is the user's, or a plain suggestion for the audience (builder: "Book a site visit"). The Hindi and Marathi suggestions should be checked by a native speaker before a real campaign. In the app's chat the model cannot write one, because it is a promise from the business, so it comes from the Marketing tab.

## Photo-real films through openhouse-3d (removed on 2026-11-27)

Chosen on 2026-11-09 for photo-real walkthrough films through Blender and Cycles, it was never called
by the studio or the router, so `packages/openhouse` and its scripts were removed with the 3D editor.
Still images and fly-overs from Blender stay possible later, as another engine choice.

## Spec v2: projects, buildings and repeated levels (F-154)

| Topic | Decision |
| --- | --- |
| Two shapes | The stored document is a `ProjectSpec` (version 2.0): site, constraints, brief and render settings, plus `buildings[]`. Compilers still take a `BuildingSpec`: one building with the project fields it shares, from `buildingSpec(project, buildingId?)`. `withBuilding` writes one back. So no compiler had to learn about projects, and v1 outputs stay byte-identical. |
| Migration | `1.0->2.0` makes one building, `main`, holding one unit with every room. Its use is `office` when it has office rooms and no bedroom, else `residential`. Old rows in Postgres and old files are migrated when read, not rewritten. |
| Building fields | `buildingId`, `name`, `use`, `origin` (where its [0, 0] sits on the site), `levels`, `program`, `units` and `decor`. The footprint is not stored, because the exterior walls already define it. |
| Units | `{ unitId, name, kind, roomIds }`. A room in no unit is a shared part of the building: the stair and lift core, a lobby, shafts, parking. New room types `lift`, `shaft`, `lobby` and `parking` say what they are. `lobby`, `lift` and `shaft` are exempt from the 2.1 m room width, as corridors and stairs are. |
| Units after edits | Editing a building can drop a room a unit names, such as the solver merging an open-plan kitchen. A building view is allowed to name it; the stored project is not. Saving tidies the units: a building whose one unit held every room keeps every room, new ones too; otherwise a missing room leaves its unit, an empty unit goes, and a new room is shared until someone places it. |
| Repeat | `repeat: { from, to }` on a level, in storeys counted from 0. `from` must equal the number of storeys below, so it cannot overlap or skip. The level's `elevation` is storey `from`'s, and each copy is one `height` higher. A level above must start above the top copy. |
| What repeats where | Plans, lint, schedules and PDFs show a repeated level once, titled "Typical floor (storeys 1–19)". Cost and FSI count it once per storey. 3D, colliders and the tour get every storey from `storeyLayouts`. |
| Copies | A copy above the first gets `@<storey>` on its level, wall, opening and room ids, so each storey's doors open on their own. The first copy keeps the level's ids, so furniture, decor and material picks on the level land there and not on the copies yet. `specIdOf` strips the mark. |
| Instancing | A repeated level is cut by CSG once. Copies reuse its mesh data, raised, and the GLB writer stores a mesh once for every node that shares it. The 20-storey fixture has 1,421 nodes and the meshes of 2 levels. |
| Unit areas | Carpet is the rooms' floor area. Built-up adds the walls, shared over a level's rooms by floor area. Saleable adds a share of the shared parts' built-up area, by built-up area. So units plus shared parts give the gross area exactly. Indian practice differs by city and RERA rules; F-167 can replace the loading rule. |
| Tools and the web app | Tools address one building, the first unless `buildingId` is given. The chat does not offer `buildingId` yet, so the assistant works on the first building until the canvas (F-157) chooses one. Patch paths are unchanged, so prompts are unchanged. The store keeps the whole project; furniture is keyed by room id in the first building and `<buildingId>/<roomId>` in any other. |
| Tour | G goes up a storey and Shift+G down, so a tall building does not need 19 presses to come down. Touch keeps one Stairs button that goes up and round to the ground. |
| Solver | Still lays out one home or office from a program. Floors of flats are drawn by hand until building types (F-156), so the tower fixture is not solved from its program. |
| Client deck | The 6 to 10 page limit is for a single home or office. A building of flats has more levels and a longer area schedule; the tower's deck is 11 pages. |

## A model that reads as a real building

| Topic | Decision |
| --- | --- |
| Where details come from | Every detail is derived from the plan when the 3D model is built: nothing new is stored in the spec, and plans, PDFs, lint and costs are unchanged. The goldens that changed are the scene hashes and stats; fixture 06's plans changed only because its windows were made larger. |
| Facade | The outside face of an exterior wall is `plaster-facade`, found by testing which side of the wall lies outside the level's footprint. A wall colour the user picked still wins on either face. Such a wall is two nodes over one set of vertices, which together are closed. |
| Frames | Each door gets a timber architrave and each window an aluminium frame, with a mullion when it is wider than 1.4 m. They are nodes of their own (`frame:<openingId>`), so the door leaf still swings alone. |
| Stairs | A rectangular stair room with a floor above gets a dog-leg stair: a flight up from the door end, a half landing, and a flight back to the floor above, with a steel rail on each inner edge. Risers are at most 175 mm and goings 200 to 280 mm; a room too small for that gets no stair rather than a wrong one. The top storey has none. The flights are not colliders yet, so the walker passes through them; G arrives on the landing inside the stair door, clear of them. |
| Lifts | A door into a lift room is brushed steel, frame and leaf. It still swings; a sliding pair needs its own animation. |
| Slabs, roof and plinth | A concrete band marks each floor above the ground, a roof slab and a 0.9 m parapet cap the top storey, and a 0.45 m stone plinth sits under the lowest. Ceilings now always sit under the slab or roof above. |
| Repeated storeys | Furniture placed on a repeated level is placed alike on every storey, sharing the meshes, with its own colliders on each. A choice made for one storey alone is not possible yet. |
| Lighting | The tour adds a ceiling light to every room without a pendant, and moves a few warm point lights to the rooms nearest the viewer, so the number of lights, and the shaders, never change. Software rendering gets the fittings but no point lights. In a building over 18 m across, sun shadows cover the area round the viewer and follow them, because one map over a 60 m tower is too coarse to see. |
| Captured light | On a graphics card the light round the viewer is captured from the model itself, every 1.2 m walked, and lights and reflects in the room: corners away from a window are darker, and floors and glass reflect what is there. Bounced light is damped, the flat ambient light is cut to a quarter, and timber and tile floors are a little glossier. A soft bloom lets windows and lamps glow. Seen from outside, glass turns dark and mirror-like, as it is by day, and paving runs 4 m round the building. Software rendering keeps the old, flat light. |
| Outside view | O (or the Outside button on touch) steps out to see the whole building from the street; drag or A and D walk round it, W and S go nearer or further, and O goes back in where you were. The sky is drawn round the camera so it never ends. |
| Import | The studio imports a spec file as a new project, v1 or v2, after every check a saved spec passes. It gets a new specId, so the same file imported twice is two projects. |

## Furniture that looks made, and balconies

| Topic | Decision |
| --- | --- |
| Furniture source | Models stay generated in code rather than downloaded. The tour runs offline and every build is byte-identical, which a third-party model library would break, and its licences are unknown. The editor's own library is still there for anyone who wants a particular piece. |
| Furniture shape | Upholstery, mattresses, cushions, headboards and worktops have rounded edges; legs taper; doors have gaps and bar handles; beds have a duvet turned back, pillows and a throw; tables a bowl, desks a laptop and lamp, shelves a plant and a vase, kitchens a kettle and hob rings. Every model still fits its catalog footprint. Rounding under 1 cm is left out, as no one could see it. |
| Shading | In the GLB, furniture and fittings are shaded smooth where faces meet at under 60°, weighted by each face's corner angle, so curves look round and box edges stay sharp. The building itself stays flat-shaded, as its mitred wall corners would smear. |
| Shared models | One model per catalog item and size serves every room and storey, so a GLB stores each piece of furniture once. The tower's tour is no larger than before. |
| Balconies in the spec | A level may list `balconies`: a wall, an offset along it, a width and a depth, as for an opening. The wall must be exterior and the balcony within it, at least 0.9 m wide and 0.6 to 3 m deep, since deeper needs a column. A balcony is not a room: it adds no floor area, cost or lint, and a door in the wall is how you reach it. |
| Which side | The compiler puts a balcony on whichever side of its wall is outside the building, as it does for the facade. On a wall with the building on both sides, the balcony is left out with a warning. |
| Drawings | The plan and the PDF draw the slab and the balustrade on its three open sides. Dimension chains on that wall move out past the deepest balcony. Plans of levels with no balconies are unchanged. DXF does not show them yet. |
| 3D and the walk | A 180 mm concrete slab, a tiled deck flush with the floor inside, a glass balustrade between steel posts and a handrail at 1.1 m. The walker may step out through the door, onto the deck and as far as the balustrade. |
| The tower | Each typical floor has four balconies, 3.4 by 1.5 m, off the living rooms, through a 1 m door beside a narrower window. The ground floor has none. |

## Photo-real photos, from the toolbox, the portal and chat

| Topic | Decision |
| --- | --- |
| Three ways in | Every user-facing action should be reachable from the walkthrough's toolbox, the portal and chat. A photo is the first: the Photo tool (or P) in the walkthrough, the Photo button beside Walk and Guided in the Tour tab, and `queue_render` in chat. All three take the same picture. |
| Toolbox | The walkthrough now has a toolbox on the right on desktop: Photo, Outside (in Walk), Dimensions and Materials, each with its key. On a touch screen the same tools are the big buttons, with Photo added. |
| How a photo is taken | `three-gpu-pathtracer` (MIT) traces the view the walker sees, with light bouncing four times, so shadows are soft, colour bleeds and floors and glass reflect what is there. It is pinned at 0.0.27 with `three-mesh-bvh` 0.9.16; its WebGL tracer is marked as replaced by a WebGPU one, kept here because a server's headless Chrome has no WebGPU. |
| What changes for the photo | The shader sky becomes an image of itself and lights the scene; trees and lamp fittings become plain meshes; labels, dust and dimension lines are left out; small glowing surfaces stop glowing, as the speck each chance hit leaves is noise, while lamps still shine. Inside, only the viewer's storey and the one above are traced. Exposure is opened up as a camera indoors does. Everything is put back afterwards. |
| Keeping the graphics card safe | Windows resets a graphics card that spends over two seconds on one draw, and Chrome then turns 3D off until it restarts. So a photo is traced at no more than a million pixels, in tiles of about 40,000, with as many tiles a frame as keep frames under about 35 to 70 ms. If the card stops anyway, the photo ends with a message. |
| Time | The first photo on a page waits for the tracer's shader, which took about 70 s on one Windows laptop; that wait is not counted in the photo's time limit. A photo then runs up to 256 samples or 60 s. On a server with no graphics card it is software rendering: about 5 minutes for a small, grainy preview. |
| Noise | Few samples leave lone bright pixels; a pass replaces any pixel far brighter than all its neighbours before the library's denoiser. A graphics card reaches enough samples that little noise is left. |
| Where photos go | In the portal, a photo is kept with the project's pictures as `photo`, shown in the Marketing tab as a photo-real render and usable in adverts. From chat, `queue_render` keeps its photo there too. A standalone tour offers a download. |
| Chat | `queue_render` takes an optional `roomId`. With Blender set up nothing else changes. Without it, if the server has Chrome, the walkthrough takes the photo in headless Chrome: a preview at 800 by 500 and 48 samples, which answers in the same call when it can, or a final at 1600 by 1000 and 512 samples. No new tool was added, and the tool list stays under its size limit. |

## Districts (F-155, first part)

| Topic | Decision |
| --- | --- |
| Where it lives | An optional `district` on the project, beside `buildings`. Coordinates are metres east and north on the district; a building's `origin` places it there. A project with a district may have no buildings yet. Saving one building keeps the district. |
| Parcels | A parcel holds either massing (floors, the share of its plot inside the setback it covers, and a storey height, 3.2 m by default) or a `buildingId`, not both. A park holds neither. FSI is the massing's floor area over the plot's area; the project's `maxFsi` marks a plot over it in red on the plan. That the designed building fits inside its plot is not checked yet. |
| Roads and rail | Roads and lines are centre lines with a width or a number of tracks. A rail corridor is 4 m a track and 1 m each side. A line in the air or under the ground may pass over plots; one on the ground may not. Junctions are not modelled: crossing roads simply overlap. |
| Model | The district is drawn from scratch with the same solid library as buildings. Massing reads as storeys: glass inside, a slab band at each floor for offices and shops, a solid band under each ribbon window for the rest. Trees stand in parks and along footpaths at least 2 m wide. |
| Walking | The district model loads beside the building, moved back by the building's origin, so the building's own plan and tour code are unchanged. Only the ground storey reaches the street. Other buildings are solid until designed; viaduct piers and the railway's fences stop the walker; roads can be crossed anywhere. |
| Lifts and stairs | G in a lift opens a panel of every floor; the ride takes 2.5 s plus 0.6 s a storey. G on a stair climbs to the floor above in about 4 s a storey, by the half landing. You cannot walk during either. |
| Chat | `edit_district` takes a JSON Patch on the project, so the same tool creates a district and changes one part of it. In chat it can start a project before there is a plan. The chat tool list's size limit was raised from 8,000 to 8,500 characters for it. |
| From words | The model never writes coordinates. It reads a brief as a program: a name, the land if stated, each use with a count and any floors, a metro and a railway if asked, and an FSI limit if stated. `solveDistrict` turns that into a layout that always passes the district checks: the grid with the fewest spare blocks and the squarest blocks; a 30 m avenue between the middle rows; 18 m streets between the rest; parks chosen first and toward the middle, shops, offices and civic uses on the avenue; spare blocks left green. With no land given it allows a typical plot a use plus 22 % for roads. A metro on the ground is raised onto a viaduct rather than cut the district in two. |
| Not yet | No district page in the studio, no drawing tools for roads or plots in the toolbox, no master-plan PDF, no stations, no level crossings, no traffic. |


## Parts inside parts (F-173)

| Topic | Decision |
| --- | --- |
| Words | The outer part holds the inner parts. The outermost area is called by its size (site, campus, neighbourhood, city, region, country), never "district" in what users read. The stored key stays `district` so earlier projects load unchanged. |
| Derived, not stored | The tree is read from the project each time. Storing it beside the buildings would let the two disagree. |
| Placing a building | A building in an area on no plot is put on one when it is saved: a planned, undesigned plot first, else the clearest ground nearest the middle. In a city with no empty land, the fewest existing map buildings give way, and the reply says how many. A building already on a plot is never moved. |
| No new tool | The chat tool list is near its size limit, so the scale is set with a patch on `/district/scale` and the parts reach chat through the project notes. |

## One box, an orchestrator, and parts stitched into the spec (F-193 to F-198, 2026-11-28)

| Question | Decision | Why |
|---|---|---|
| Who makes the structure | The solvers: rooms from the plan solver, roads and plots from the district planner. The model never places walls. | Plans, areas, costs, drawings and IFC stay exact and checkable. |
| What the model designs | Choices (finishes, paint, facade colours, marketing words) as checked JSON, and built parts (a garden, a park) as three.js code under F-188's contract. | Choices land in the spec, so every tab shows them; code is only for what the spec cannot say. |
| Where parts live | `spec.design`: the route, the style bible, the stored references and one record per part with its key, version, score and the model that made it. | Every change is a project version (F-187), and a part whose key has not changed is never made again. |
| How parts join | The stitcher writes finishes into the program and paint onto the walls round each room type and the outside faces; built parts are wrapped, each in its own scope, into one scene shown round the buildings in the walkthrough. A part that throws is left out. | One broken part never breaks the project. |
| How quality is held | The style bible and 2–4 reference pictures go with every task. Built parts run alone in headless Chrome, then a critic scores their pictures against the references; under 7 they are made again with its fixes, at most twice; the best is kept, or a plain stand-in. | Text alone makes scenes that look like old games. |
| Cost | A budget of model calls per run, 60 by default. A spent budget skips what is left; nothing half-made is saved. Options A–E come from the solver, so they cost nothing. | Predictable cost at any scope. |
| When the solver finds no layout | The brief is loosened one step at a time, each written into the assumptions: a roomier site (only an assumed one), "must be next to" read as "best next to", the entrance taken into the hallway, small storage left out, open plans as wide doors, then no adjacency at all. | Seen live with Gemini 4 Neon: its room lists often had an entrance beside a hallway, which the solver cannot place. |
| The look | Warm paper, a serif for headings from the system's own fonts (the page's security policy loads none from outside), black pill buttons, one numbered flow across the top. | After drafted.ai's workflow and calm feel, in our own design. |

## One gateway for every AI provider (F-247, 2026-12-23)

| Question | Decision | Why |
|---|---|---|
| How providers are reached | Only through LiteLLM, run on the same machine by `scripts/litellm.ts`. The direct route to Google was removed. | The owner wants one address for all of them, and no account with a reselling service. |
| Where the models come from | LiteLLM asks each provider that has a key for its list; its catalogue adds abilities, prices and the models of providers without a key. Nothing is named in our code. | A model released today is offered today. |
| Which providers | Any that LiteLLM knows and one API key turns on. `NAME_API_KEY` in `.env` is enough. Azure, Vertex and Bedrock need accounts and regions as well, so they are left out. | Adding one is a line in `.env`. |
| How it is run | Python in `.tools/litellm`, not Docker. A release is a week old before it is installed. | Docker needs far more memory; a bad release is found before it reaches us. |
| What LiteLLM is given | The master key, the providers' keys and system settings. Not the database address or the signing key. | It has no use for them. |
| When the list can be short | LiteLLM reads the first 50 models of a provider. When a list is a full page, the catalogue fills in the rest. | Google lists 75. |
| Refusals | No other model is tried by itself; the message says what is wrong. | Another model can cost more, and the account chose this one. |
