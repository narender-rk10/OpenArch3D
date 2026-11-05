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
| LLM provider | Not named | The owner chose LiteLLM, with Gemini for now, and a bring-your-own option. See F-142 in `features-proposed.md`. |
| Default model | Not named | `gemini/gemini-3.6-flash`, which Google labels stable, in `deploy/litellm.config.yaml`. Editing that file changes it. |
| Structured output | Providers differ | The router sends plain `json_object` with the schema in the prompt, then validates locally. LiteLLM's `response_schema` extension would tie it to LiteLLM. |
| Tool count | The PRD says 12, and the table lists 14 | 14: the 12 plus `get_spec` and `update_spec`, as the PRD's text says. |
| Spec input | Contracts pass the whole spec each time | Tools also accept `specId`, so a chat does not resend the spec on every turn. |
| Solving | Who calls F-017 is not stated | Tools that need geometry run it once when a spec has no walls, and save the result. |
| `compile_plan` output | `layout` is singular | An array, one per level. `svgUrl` and `dxfUrl` are the first level, and `levels` lists them all. |
| Furniture | The schema has no field for it | Stored beside the spec. It is not in the handoff link or the spec's diff. |
| Tour link | F-098 encodes state in the URL | The studio that would read it is not built, so the tour page is generated and served from a signed link. |
| Render and video | No provider exists yet | `queue_render` and `compose_video` return a failed job saying so, rather than pretending. |
| Storage | Postgres and S3 are decided, but not built | Local files behind `SpecStore` and `ArtifactStore`, and an in-process `JobQueue`. **Jobs do not survive a restart.** |
| Login | F-140 is not built | MCP over HTTP requires one shared `PROJECT_API_TOKEN`, and all requests are one organization. The router refuses a public address without it. **This is not yet safe for outside customers.** |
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

Pascal Editor (github.com/pascalorg/editor) is MIT licensed. It uses React Three Fiber and WebGPU, is
built with Bun and Turborepo, publishes `@pascal-app/*` packages, and has its own MCP service and local
database. The owner supplied the link on 2026-11-05. F-080 calls for a fork; its published packages may
make that unnecessary, which should be decided when the editor work starts.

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

## Our own hand editor, not the Pascal editor

The hand editor moves walls and openings in the spec itself and runs each edit through the real compiler and
lint, so a plan can never be saved in a broken state by hand. Pascal is a full 3D editor with its own data
model, and adopting it means translating both ways and keeping those in step. It remains an option for free
3D editing later. Adding or removing rooms stays with the assistant in this version.

## Hand edits replace furniture

A wall that moves can leave a sofa inside it, so saved placements are dropped on an edit and placed afresh.
A room furnished with a particular intent loses that choice. Keeping it would need re-placement per item.

## FSI and setbacks come from the user

No city's rules are assumed. A limit is applied only if the brief or project states it. Verified rules per
city need data and a professional review, which we do not have.

## An open-plan room is one room

A kitchen open to the living room merges with it: one polygon with the combined area, and `includes` for
furniture. So schedules show one line for it, and rule checks treat the whole space as a living room.
