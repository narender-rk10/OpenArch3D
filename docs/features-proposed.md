# Features added beyond the build sheet

The owner approved these directions on 2026-11-05. They follow the build sheet's contract format.
IDs continue from unused numbers. F-017, F-142 and F-143 are implemented. F-140 and F-141 are
implemented for the web app; remote MCP still uses one shared token.

## F-143 · Agent loop (packages/mcp-router, apps/studio)

Purpose: in our own app, the user writes a requirement and the model picks tools from the MCP server.

Behavior

1. The backend connects to the MCP server through a real MCP client, and offers its tool list to the
   model. External MCP clients see the same tools.
2. The model chooses. Each call runs through MCP, and a short summary goes back, until the model replies.
3. The server fills in scope: spec id, pricing table and region defaults. Whatever the model sends for
   those is replaced, so it cannot reach another project.
4. Models never see signed links or raw geometry. The UI gets those directly.
5. A failed tool goes back to the model with its hint. There is a limit of 12 steps per turn and, by
   default, 60 messages per organization per hour.

## F-017 · Layout solver (packages/solver)

It is its own package because it runs lint, and lint already depends on compiler-2d.

Purpose: turn a room program into walls and openings, so an LLM never authors coordinates.

```ts
function solveLayout(spec: BuildingSpec, opts?: { seed?: number }): {
  spec: BuildingSpec;      // levels[] filled with walls and openings
  score: number;           // lower is better
  issues: Issue[];         // why a program could not be placed
};
```

Behavior

1. Input is `site`, `program.rooms` and `constraints`. Any authored walls are replaced.
2. The same input and seed produce byte-identical output (`@deterministic`).
3. Output passes F-002 and is scored by the F-020 lint rules. A candidate with lint errors is never
   returned as a success.
4. Room ids come from the program, and each room's `anchor` point is stored so identity survives edits.
5. With too many rooms for a corridor-less plan, it adds a hall and records that in `metadata.assumptions`.

Current limits

- Every plan is one rectangle, with one spine (a corridor or the main room) and a row of rooms on each
  side. It produces no L-shapes, courtyards or wings.
- Every room opens onto the spine. A kitchen beside a living room gets no direct door between them, and
  it never produces a true open-plan kitchen.
- It does not use orientation or the brief's preferences, such as a north-facing living room.
- A multi-level plan shares one outline, so a level with less program gets larger rooms.

Acceptance

- ✅ The program from each F-005 fixture solves to a layout with zero lint errors.
- ✅ Two runs produce identical bytes.
- ✅ A program that cannot fit returns a coded issue naming the rooms that do not fit.

Deps: F-010–F-012, F-020–F-024. Blocks: F-091.

## F-142 · Bring your own LLM (packages/mcp-router)

Purpose: no part of the product depends on one model provider, and a customer can use their own.

There are three routes behind one `Llm` interface. Only the router uses it; compilers never do.

| Route | How it works | Who pays | Status |
| --- | --- | --- | --- |
| Gateway | Calls LiteLLM's OpenAI-compatible API. `deploy/litellm.config.yaml` says which model answers, and the router only asks for `default`. | The operator | Built. Gemini is the default. |
| Own endpoint | The same client, pointed at any OpenAI-compatible address, key and model. | The customer | Built per server, by environment. Per organization needs F-140. |
| Client sampling | The connected MCP client answers with its own model. | The chat user's plan | Built, and tested against the SDK's client. Support varies between real clients. |

Behavior

1. Every answer must match a strict schema. A bad one goes back once with the exact errors, then the
   call fails with a coded error.
2. The brief schema has no field for a coordinate, so no provider can place a wall.
3. Briefs and specs are treated as data, never as instructions, and are never logged.
4. A provider key is only ever sent in a request header, and never appears in a tool result or log.

Still to do for per-organization keys: encrypted storage, and blocking endpoints that point at
internal addresses, because a customer-supplied URL is a server-side request forgery risk.

## F-140 · Organizations and login (apps/studio, packages/mcp-router)

Purpose: every hosted request belongs to a user acting in one organization.

Behavior

1. A user belongs to one or more organizations and acts in one at a time.
2. Studio routes need a session. Remote MCP needs a token scoped to one organization.
3. Stdio MCP and local development run as a single implicit organization.
4. Signed handoff links (F-081) still open without login, read-only, for that one spec. Saving needs
   a session. This keeps the F-120 zero-login tour working.

Acceptance

- ✅ A request with no valid session or token returns 401.
- ✅ A token for one organization cannot act in another.

Open: which auth provider to use. Deps: F-133.

## F-141 · Organization isolation (all stored data)

Purpose: one organization can never read or change another's data.

Behavior

1. Every table has a non-null `org_id`, enforced by Postgres row-level security rather than by
   application code alone.
2. Generated files live under an `org/<orgId>/` prefix, and signed URLs cover that exact path.
3. The job envelope's `meta.tenantId` holds the organization id.
4. Planned: GPU budgets per organization, on top of the per-request `maxGpuSeconds`, which is built.
5. Asset cache entries shared between organizations hold catalog data only, never user files.

Acceptance

- ✅ A test with two organizations proves that reads, writes, jobs and file URLs cannot cross over,
  with the application's own filter removed.
- A request over its own GPU limit gets a coded error before any GPU time is spent. A budget per organization is not built.

Deps: F-060, F-140.

## F-144 · Marketing files (packages/media, packages/mcp-router, apps/studio)

Purpose: advertising material made from the plan, in the languages of the market.

```ts
create_marketing({ specId, format: 'flyer' | 'brochure' | 'social-square' | 'social-story', ...copy }) => { job }
```

1. Areas, room counts and plans come from the compiled plan. Copy cannot change them.
2. English, Hindi and Marathi, with fonts embedded, so output does not depend on the server.
3. Every piece says its images are an artist's impression. A registration number prints if one is given.
4. All text is escaped, only data images are allowed, and scripts and network are off while printing.

## F-145 · Walkthrough videos (packages/tour, packages/media)

```ts
compose_video({ specId, aspect: '16:9' | '9:16' | '1:1', durationS?, ...copy }) => { job }
```

1. An H.264 MP4 of the guided route through every level, with a title, room captions and a closing card.
2. It shows the real-time model and says so on screen. Photo-real output is a separate, unbuilt provider.
3. `durationS` is honoured within walking pace limits of half to two and a half times normal speed.

## F-146 · Furniture models (packages/compiler-3d)

Each catalog item is several simple solids, one node per material, within its catalog footprint apart from
headboards and chairs. Solid items become colliders, and rugs and lamps do not.

## F-147 · Layout requests (packages/solver)

`openTo` merges a room into another. `facing` is a preference, reported when unmet. Plots much deeper than
they are wide also try the layout turned a quarter. `constraints.maxFsi` is enforced by the solver and lint.

## F-148 · Hand editor (packages/solver, apps/studio)

```ts
function editPlan(spec, edit: PlanEdit): { spec, lint, notes };
```

Move walls; move, resize, add and remove doors and windows; flip a door; rename a room. Moves snap to 5 cm.
An edit that adds a lint error, leaves a room with no door, or leaves the buildable area is refused with the
reason, and nothing is saved. Losing a main room's last window gives a warning.

## F-149 · Share links (packages/db, apps/studio)

A read-only link to plans, drawings, schedules, CAD files and the tour, with no account. Only a hash of the
token is stored, so it cannot be shown twice. It lasts 30 days, one per project, and can be withdrawn. It
never includes the chat, costs or marketing details.

## F-150 · Business brief and designs (packages/media, packages/mcp-router, apps/studio)

Purpose: adverts that suit who is making them, written from what the business wants.

1. The brief holds who is advertising (builder, architect, homeowner), the business name, location, who it is for, the goal and a look (modern, warm, luxury, minimal).
2. Audience chooses the layout: a sale flyer, an editorial sheet with the plan as large as the picture, or a friendly page to share. Look chooses the colours, and a brand colour overrides the accent.
3. `POST /projects/:id/marketing/draft` writes the words from the brief and the plan's facts.
4. `copyProblems` refuses counts and areas that disagree with the plan, whoever wrote them, before anything is printed.

## F-151 · Pictures (packages/mcp-router, apps/studio)

```ts
create_pictures({ specId, style?, location? }) => { job }
```

1. Each main room's view from the 3D model goes to the gateway's `image` model with an instruction not to add or move anything.
2. The picture is stored beside the view it came from, so the user can compare them and remove any. Models do not always obey, so this check matters.
3. Uploads are PNG or JPEG up to 8 MB, and are used as they are. A layout may crop them to fit, but nothing else changes them.
4. Adverts use what is kept, newest per room, and the 3D model if nothing is. The small print says which.

## F-152 · Realism layer (packages/tour)

```ts
addRealism(renderer, scene, root, { quality, capture?, fans?, dust? }) => Realism
```

It dresses the picture and changes no data: walls, rooms, colliders and the spec stay as compiled. Sun direction is chosen from the windows. All motion comes from `update(dt)`, so videos stay repeatable. Contact shading turns off if more than half of 20 frames are slower than 22 fps. With no graphics card, live views and videos drop sun shadows and contact shading, because they ran at about 2 fps, and still pictures keep sun shadows. On an Intel UHD 630 the tour held 60 fps at 1280 x 720 with everything on. Textures are drawn in code, so nothing is downloaded.

## F-153 · Video adverts (packages/media, packages/tour, packages/mcp-router, apps/studio)

```ts
compose_video({ specId, templateId: 'ad-15' | 'ad-30', aspect, ...copy }) => { job }
planAd(levels, seconds): { shots, closingSeconds, seconds }
```

1. A slow turn around the home from above under the headline, quick push-in shots of the best rooms (living, kitchen, the largest bedroom, then the rest; never halls or stairs), the plan's facts over a view from above, and a closing card in the brand colour with the logo, business name, a call to action and contact details.
2. Facts are the compiler's bedroom, bathroom and floor counts and area. Wording that contradicts the plan, the call to action included, is refused before anything records. Contact details come only from the user. With no call to action, one is suggested for the audience in the chosen language.
3. A small home gives a shorter advert rather than lingering: a room shot lasts 1.8 to 4 s.
4. The legal notice sits just above the strip each platform covers with its buttons, on a dark band, and every other word sits above it.
5. Views from above leave out the floor above, its curtains and fans, and any tree between the camera and the home. Tall frames stand further back so the whole level fits.
6. No sound yet. A 15 s advert took about 1.4 minutes on the development machine, with no graphics card.

# Proposed on 2026-11-09 (not built)

The owner chose these on 2026-11-09 for the product direction: generate a room, flat, building, office or
city from a prompt; walk it with a real feeling; add any object; make motion-graphics and real videos and
promotional PDFs from prompts; and work on an infinite canvas. F-154 is built; the rest are not. The rules already in
place still hold: a model never authors coordinates, nothing is shown that fails lint, and marketing never
contradicts the plan.

## F-154 · Spec hierarchy (packages/spec, every compiler) · built

Built on 2026-11-09. Decisions are in `docs/decisions.md` under "Spec v2". The proposal as written:

Purpose: one spec that can hold a single room, a flat, a building with many units, or several buildings on a site.

```ts
site → buildings[] → levels[] (with repeat) → units[] → rooms[] → objects[]
```

1. Spec v2 adds `buildings[]`, each with its own footprint, levels and use. A level can say
   `repeat: { from, to }`, so a 20-storey tower stores one typical floor.
2. `units[]` groups rooms into a flat, an office suite or a shop, each with its own carpet, built-up and
   saleable area.
3. Shared parts (stair and lift core, shafts, lobby, parking) belong to the building, not to a unit.
4. A v1 spec migrates to v2 as one building with one unit, through the F-003 migration path. Every golden
   file stays byte-identical after the migration.
5. Plans, lint, PDFs, 3D, the tour and the hand editor read v2. A repeated level is compiled once and
   instanced in 3D.

Acceptance

- Every v1 fixture migrates, and its plan, lint, SVG and DXF goldens are unchanged.
- A 20-storey tower with 4 flats a floor compiles, lints and opens in the tour, with each floor reachable by stair.
- Unit areas add up to the building's area less the shared parts.

Deps: F-001, F-003. Every later feature here that goes beyond one home depends on this one.

## F-155 · Master plan and city scale (packages/spec, packages/solver, apps/studio) · part built

Purpose: prompt for a township, campus or city block and get roads, plots, zoning and building massing.

1. A new top level, `district`, holds a boundary, roads with widths, parcels, open spaces and zoning per parcel.
2. Parcels hold massing blocks (footprint, floors, use), not interiors. Any block can be opened as a full
   F-154 building and designed in detail.
3. Each parcel is checked for FSI, ground coverage, setbacks from road widths and open space share, using
   the bylaw profile (F-167).
4. Views: a zoning plan, a massing model in 3D, and a fly-over route for the tour and videos.
5. The model proposes a program (how many plots, what uses, what share of open space). A deterministic
   solver lays out the roads and parcels, as F-017 does for rooms.

Acceptance

- A prompt for "a 10 acre township with 6 residential towers, a school and a park" gives roads, parcels
  and massing that pass every parcel check, or explains which limit cannot be met.

Open: whether to read real terrain or map data. Deps: F-154, F-167.

## F-156 · Building types (packages/spec, packages/lint, packages/solver)

Purpose: design offices, shops, hotels, clinics, schools and warehouses, not only homes.

1. A building type is data: its room types, sizes, adjacencies, furniture defaults and the lint rules that apply.
2. First types: residential tower, office, retail, hospitality, clinic, school, warehouse.
3. Room types grow with each type (open office, cabin, pantry, server room, guest room, ward, classroom,
   loading bay). An unknown room from a prompt maps to the nearest type and says so.
4. Lint loads the rules for the type, such as occupant load and exit counts for offices and schools.

Acceptance

- One fixture per type compiles, lints clean and furnishes from that type's catalog.

Deps: F-154, F-025.

## F-157 · Infinite canvas (apps/studio)

Purpose: one board for the whole project, from the city down to a room, with everything made beside the plan it came from.

1. A pan-and-zoom board holding cards: plans, 3D views, tours, renders, brochures, videos, notes and images.
2. Each card links to a spec version. When the spec changes, its cards show they are out of date and
   offer to remake themselves.
3. Prompt from the canvas: select cards and write a request, such as "three variations of this flat" or
   "a brochure from this one". New cards appear beside the source, joined by a line.
4. Zooming in on a district's parcel opens its building, then a unit, then a room, on the same board.
5. Comments pinned to any card or point, live cursors for teammates, and a present mode that steps
   through chosen cards.

Acceptance

- A board of 200 cards pans and zooms at 60 fps on the development machine.
- Every card can be traced to the spec version and the prompt that made it.

Open: whether to build on tldraw or another canvas library (check its licence). Deps: F-120, F-154.

## F-158 · Prompt library (apps/studio, packages/mcp-router)

Purpose: users start from good prompts instead of a blank box.

1. Ready prompts for each building type, audience and output: plans ("3 BHK Vastu flat, 1,200 sq ft,
   east facing"), brochures ("luxury villa launch, gold look"), videos ("15 s Instagram teaser").
2. Prompts can have blanks such as `{plot size}`, `{budget}`, `{city}` or `{language}`, which show as a
   short form before the prompt runs.
3. Users save their own prompts. An organization has a shared library, and an owner can pin prompts for the team.
4. Each prompt records which outputs it made, so the best ones can be ranked by use.

Acceptance

- Every built-in prompt runs end to end on a fixture project without a lint error or a refused claim.

Deps: F-143, F-150.

## F-159 · AI video, voice-over and motion graphics (packages/media, packages/mcp-router)

Purpose: videos that feel real and sound finished, from a prompt.

1. Image-to-video: a render or tour still becomes a short moving shot through a video model behind the
   gateway, as a new `RenderProvider`.
2. Voice-over written from the plan's facts and the brief, spoken in English, Hindi or Marathi, with the
   words shown as captions.
3. A music library of licensed tracks chosen by mood, with the music lowered under the voice.
4. Motion-graphics styles from a prompt ("launch teaser", "price reveal", "luxury reel"), built on the
   existing templates (F-062): titles, transitions, plan reveals and fact cards.
5. Every AI-made shot is labelled as an artist's impression. Spoken words go through the same check as
   written ones, so a voice-over cannot contradict the plan.

Acceptance

- A 30 s advert with voice-over and music renders in each aspect, and its script passes the plan check.

Open: which video, voice and music providers, and their licences. Deps: F-062, F-145, F-153.

## F-160 · Sketch or photo to plan, with renovation (packages/mcp-router, packages/solver, apps/studio)

Purpose: start from a hand sketch, a printed plan or photos of an existing home.

1. A photo of a sketch or printed plan is read by a vision model into rooms, approximate sizes,
   adjacencies and openings. As in F-091, the model gives a room program and sizes, never coordinates.
   The solver and hand editor build the plan.
2. The user sees the sketch faded under the result, and corrects it with the hand editor (F-148) before saving.
3. Renovation mode marks existing walls as fixed or removable. Removing a wall that is likely structural
   says it should be checked by an engineer.
4. Drawings show existing, to remove and new in the usual colours.

Acceptance

- Ten hand sketches in a test set give plans whose room count matches and whose room areas are within 15%.

Deps: F-017, F-148.

## F-161 · Sun, wind and heat per room (packages/compiler-3d, packages/lint)

Purpose: tell the buyer and designer how each room will feel to live in.

1. From the site's latitude and the building's orientation, hours of direct sun per room in winter and summer.
2. Cross-ventilation per room from windows on opposite or adjacent walls and the prevailing wind.
3. A heat warning for large west or south-west glass in hot climates, with a suggested fix (shade, smaller window).
4. Results show on the plan as a colour overlay, in the tour as a sun-path slider, and as facts marketing may quote.

Acceptance

- Sun hours for a fixture room agree with a reference sun-path calculation within 15 minutes.

Deps: F-040, F-063.

## F-162 · Live cost meter and trade-off explorer (packages/assets, packages/solver, apps/studio)

Purpose: see what each choice costs, and compare many options at once.

1. Quantities from the spec: masonry, concrete, steel by rule of thumb, flooring, paint, doors and
   windows. The cost summary (F-034) prices them from the region's table.
2. A meter in the editor shows the total and the change from each edit as it happens.
3. The solver makes many options from one brief, with different seeds and settings.
4. The explorer plots options by cost, area, efficiency, sun (F-161) and Vastu score (F-166). Sliders
   filter them, and any option opens on the canvas.

Acceptance

- Twenty options from one brief appear within a minute, each lint-clean.

Open: steel and concrete need an engineer's figures; until then they are labelled as estimates. Deps: F-017, F-034.

## F-163 · Launch kit from one prompt (packages/mcp-router, apps/studio)

Purpose: a builder writes one prompt and gets everything needed to start selling.

1. One request makes the plan, 3D model, tour, drawing set, brochure, social posts, a 15 s and a 30 s
   advert, a project microsite and a lead form, all from the same spec version.
2. The microsite is a public page with the tour, gallery, plans, video and enquiry form, under the
   organization's address.
3. Leads go to the project's lead list and, if set, to WhatsApp or email.
4. The kit appears on the canvas as a group. A failed piece says why, and the rest still arrive.

Acceptance

- One prompt produces every piece of the kit, with no claim refused and every piece tied to one spec version.

Deps: F-143, F-144, F-149, F-153, F-157.

## F-164 · Tour heatmaps (packages/tour, apps/studio)

Purpose: the sales team sees what each buyer cared about.

1. A tour from a share link or microsite records rooms visited, time in each, doors opened and finishes changed.
2. A heatmap over the plan for each visitor and for all visitors to a project.
3. A visitor is anonymous unless they fill in the lead form. The tour asks before recording, and works the same if refused.
4. Recording stores no IP address or device fingerprint, and is deleted after 180 days.

Acceptance

- A test visit gives the expected time per room, and a refusal records nothing.

Open: check the consent wording against India's DPDP Act and the GDPR. Deps: F-149, F-163.

## F-165 · Brochures and videos for one buyer (packages/media, apps/studio)

Purpose: each lead gets material made for them.

1. From a lead, make a brochure and a short video with their name, the unit they asked about and the
   finishes they chose in the tour.
2. Rooms they spent the most time in (F-164) come first.
3. The same plan check applies, and the buyer's name is the only personal data used.

Acceptance

- A brochure and video for a test lead show their unit's real areas and their chosen finishes.

Deps: F-144, F-153, F-164.

## F-166 · Vastu checks (packages/lint)

Purpose: plans that suit buyers who follow Vastu, without forcing it on anyone.

1. A lint profile, off by default, with rules such as main entrance direction, kitchen in the south-east,
   master bedroom in the south-west, puja room in the north-east, toilets away from the north-east, and
   the stair's direction.
2. Rules give warnings and a score out of 100, never errors. Each says which tradition it follows,
   since practices differ.
3. The solver can take Vastu as a preference, as it does for `facing` (F-147).

Acceptance

- Each rule has a passing and a failing fixture, and the score is the same on every run.

Open: the rule set should be reviewed by a Vastu consultant. Deps: F-020, F-025, F-147.

## F-167 · Indian city bylaws (packages/lint)

Purpose: plans checked against the rules where they will be built.

1. Code profiles as JSON for Mumbai (DCPR 2034), Pune (UDCPR), Bengaluru (BBMP) and Delhi (MPD 2041): FSI
   by road width, setbacks, ground coverage, height, parking and open space.
2. The site's city and road width choose the limits. The user's own FSI (F-147) still overrides.
3. Each limit records its source clause and the date it was checked.

Acceptance

- Each city has fixtures at and just over each limit.

Open: every number must be checked against the official text before release, and profiles need a way to
be updated when bylaws change. Deps: F-025, F-147.

## F-168 · 4D build animation (packages/tour, packages/media)

Purpose: show buyers and investors how the building will go up.

1. From the spec, a construction sequence: excavation, foundation, frame floor by floor, walls, openings, finishes.
2. Each stage has a planned week, and the schedule can be edited.
3. A video and an interactive slider in 3D show the building at any week.

Acceptance

- The animation for a 4-storey fixture plays in stage order, with nothing appearing before what supports it.

Deps: F-040, F-145, F-154.

## F-169 · Site progress against the plan (packages/mcp-router, apps/studio)

Purpose: compare site photos with the design and the schedule.

1. Upload photos tagged by floor and room. A vision model says which stage each shows.
2. Progress per floor appears beside the 4D schedule (F-168), with late stages highlighted.
3. A clear difference from the plan, such as a missing window or a moved door, is flagged for a person
   to check, never decided automatically.

Acceptance

- In a labelled set of site photos, the stage is right for at least 80%.

Deps: F-168.

## F-170 · Every object in the project, inside and outside (packages/spec, packages/assets, every compiler)

Purpose: one object model for everything that is not a wall, a room or an opening, so a project can
hold every object a builder would list, from a tap to a railway line, and each one is drawn, modelled,
checked and costed.

1. Three shapes of object, each stored with an id, a kind from the catalog and its own fields:
   - **Point**: one position and a turn, such as a tap, a sofa, a street light, a tree, a manhole or a
     transformer.
   - **Run**: a polyline with a size, such as a pipe, a duct, a cable tray, a road, a railway track, a
     drain or a fence. A run may be buried (a depth below ground), at ground, or raised.
   - **Area**: a polygon, such as parking, a lawn, paving, a pool or a playground.
2. Where an object lives sets its coordinates: a **level** (inside, in building metres, repeated with the
   level as F-154 does) or the **site** (outside, in site metres). Objects inside move with their
   building; objects outside are part of the site.
3. The catalog (packages/assets) grows from 24 items to every common object, each with its category,
   size, whether it blocks walking, a plan symbol, a 3D model built in code (as F-146 does), a cost per
   item or per metre, and whether it belongs inside, outside or both. Groups to start with: furniture per
   room type, kitchen and appliances, sanitary fittings, lighting and electrical points, building
   services (F-171), landscape, vehicles and parking, street furniture, utilities and infrastructure (F-172).
4. Existing furniture placements and decor objects become point objects, migrated in place.
5. Every object can be added, moved and removed from all three places: chat (through `update_spec`
   patches, so the tool list does not grow), the portal's editor, and the walkthrough's toolbox (an
   **Add** tool that places a catalog item where the walker looks).

Acceptance

- Each catalog item has a model, a plan symbol and a cost, and a project holding one of every item
  compiles, draws, lints and costs.
- An object added in chat appears in the plan, the 3D model and the bill of quantities.

Deps: F-154, F-146.

## F-171 · Building services: plumbing, drainage, electrical, HVAC, fire (packages/solver, every compiler)

Purpose: the pipes, ducts and cables inside a building, routed from what they serve to the shafts, and
checked the way a services engineer would.

1. Systems: cold and hot water, soil and waste drainage, rainwater, gas, fire sprinklers and hydrants,
   HVAC supply and return, power, lighting and data. Each is a run (F-170) with a system, a size and a
   height above the floor or below the ceiling.
2. Terminals are point objects on the same system: taps, WCs, floor traps, sprinkler heads, AC units,
   switchboards, sockets and lights.
3. A deterministic router lays the runs: every wet fitting drains to the nearest soil stack in a shaft;
   water and power come from the shaft or the distribution board; risers pass through the shafts on
   every storey of a repeated level. The model asks for systems; it never draws a run.
4. Drawings per level and system (plumbing, drainage, electrical, HVAC), and a services view in 3D: an
   X-ray toggle in the toolbox that shows runs through walls and ceilings.
5. Checks: drains fall at 1 in 40 to 1 in 60; no fitting is further from its stack than the code allows;
   no run crosses a door or window opening; runs of different systems keep their clearances; every room
   has light and power points for its type.
6. Costs: pipe, duct and cable by system, size and metre, and each terminal, in the bill of quantities.

Acceptance

- The tower (fixture 06) gets every system routed on every storey, lints clean, and its bill lists
  services by system.

Deps: F-170, F-154.

## F-172 · Site infrastructure: roads, railway tracks, pipelines and utilities (packages/spec, packages/lint, every compiler)

Purpose: everything outside the buildings, from the compound wall to a railway line passing the site,
as site objects (F-170).

1. Runs: roads and footpaths (with widths and kerbs), railway and metro tracks (gauge, sleepers and
   ballast), water mains, sewers and storm drains (buried, with depth and fall), gas pipelines, power
   and telecom cables, nalas and open drains, compound walls, fences and boundary railings.
2. Points: gates, guard rooms, street lights, transformers, DG sets, overhead and underground water
   tanks, septic tanks and STPs, borewells, manholes and inspection chambers, hydrants, trees, benches,
   bus stops.
3. Areas: parking with bays, driveways, lawns, paving, pools, play areas, solar arrays.
4. A site plan sheet and a utilities sheet, with a legend, in the drawing set; buried runs drawn dashed.
5. 3D: everything on the site is modelled; buried runs show under an X-ray ground in the toolbox.
6. Checks: setbacks from railway tracks, high-tension lines and road widths (from F-167 when there is a
   bylaw profile); water and sewer kept apart (sewer below, at least 3 m across or 0.3 m below); no
   building over a buried main; trees clear of pipelines; every parking bay reachable from the gate.
7. Costs per metre and per item, in the bill of quantities.

Acceptance

- A site with a road, a railway line beyond its boundary, water and sewer connections to the building,
  a compound wall, parking and trees compiles, draws on the site sheet, lints with the expected
  clearance results, and costs.

Deps: F-170, F-155 (shares roads with the master plan), F-167.

## F-173 · Parts inside parts, and the main integrator (packages/spec, packages/integrator, apps/studio)

Purpose: a project is not "a flat" or "a district". It is parts inside parts, and any kind can be the
outermost: one flat, one tower, a campus, a city or a country.

1. `partTree(project)` (packages/spec) reads the stored project as a tree. The outer part holds the
   inner ones: an area holds plots, buildings and objects; a plot holds its building; a building
   holds floors (and duplex units); a floor holds units and rooms; a unit holds its rooms. The tree is
   derived, never stored, so it cannot drift from the project.
2. The outer area has a `scale`: site, campus, neighbourhood, city, region or country. It is still
   stored under `district` so that earlier projects load unchanged; an area saved before F-173 reads
   as a neighbourhood.
3. Each kind of part is a module (packages/integrator): what it is called, how it is summed up, and how
   it must sit in its outer part. New kinds are added as modules.
4. The integrator (`integrate`) walks the tree, asks each module, and lists every part outer first
   with any fit problems: outside its plot or area, on a road or ground railway, on top of another
   building, or in an area on no plot.
5. `settle` puts a designed building that is in an area but on no plot onto one: first an undesigned
   plot it fits, in the zone of its use, nearest the middle; else clear ground nearest the middle (off
   roads, ground railways, water, platforms, plots and objects), replacing the fewest existing map
   buildings. It runs on every building save and after every `edit_district`, so a home and its city
   are one place and the walkthrough goes out onto the street.
6. Three ways in: the portal's Parts tab lists the parts and problems above the area's plan and 3D;
   chat is told the parts outer to inner with every message; `edit_district` sets the area and its
   scale (by patch on `/district/scale`).

Acceptance

- A home alone, a tower, a township with a tower on its plot, and several buildings on a site each
  give the right tree, outermost first.
- A home designed into a mapped place gets a plot, passes the area checks, and settles only once.

Not yet: one viewer for every part (the 3D, Tour and Parts tabs still load separate models), areas
inside areas, and detail levels that load inner parts only as the camera nears them.

Deps: F-154, F-155, F-172.

## F-175 · Area editor (apps/studio, packages/mcp-router)

Purpose: change an outer area of any size, from a site to a city such as Dadar, by hand.

1. The Edit tab opens the area editor for a project that is only an area; a project with an area and
   a building switches between "Building plan" and "Area".
2. The map is drawn from above: roads at their width, rail lines by corridor, plots by use, existing
   map buildings, designed buildings and placed objects. Drag the ground to pan; scroll to zoom.
3. Choose anything to see and change its details (road name, kind, width and lanes; line level and
   tracks; plot name, use and planned floors; an existing building's height; the area's name and
   size), drag it to move it, or remove it. A designed building moves with its plot.
4. Draw a plot corner by corner, or a road point by point; double-click or Enter finishes.
5. Every change is JSON Patch on `/district` (and a building's `/origin`), checked by the server as
   any saved project, then settled; a change that fails a check is not saved and its reason is shown.
   Undo restores the area as it was.

Not yet: reshaping by dragging single corners, snapping, and drawing rail lines.

## F-177 · Real places up to 100 km, in three tiers (packages/mcp-router, packages/solver, packages/compiler-3d)

Purpose: import anything from a street to a whole region, or the land between two places, without
overwhelming the map servers or an ordinary laptop.

1. `edit_district` `map` takes a size up to 100 km, or `to`: a second place, for the box round both
   with 400 m to spare.
2. Up to 6 km, every building, street and track is asked for; past it, only motorway, trunk and
   primary roads (and secondary up to 30 km), rail lines, water, stations and place names, with lines
   simplified to 8 m.
3. The map is asked for in squares (2 km, or 25 km for a region), one at a time, each kept on disk.
4. Drawing: up to 2 km and Dadar-like density (at most 600 roads, 80 tracks, 3,000 buildings) gets
   the full drawing; anything bigger or denser gets the light one: roads and rails as flat strips,
   existing buildings as plain blocks, no sleepers, markings or street trees, ground a metre down so
   it never shows through from afar. The reply says which.
5. Detail squares grow with the area (a thirtieth of it, at least 200 m); a clear plot is looked for
   within 2 km of the middle; road markings are cut only by roads that reach them.

Measured on an 8 GB laptop with realistic map pieces: a Kalyan-sized 4.5 × 1.5 km strip (2,000 roads,
a 150-track yard, 8,000 buildings) builds in 0.4 s to a 5.4 MB model at about 420 MB of memory; a
100 km region (30,000 road pieces, 1,500 rail pieces) in 0.5 s to 4.1 MB. Before, the strip did not
finish at all.

Not yet: buildings that appear as the camera nears in a region, terrain heights, and a lighter
master plan drawing for regions (12 MB).

## F-178 · Versions of a project, and going back to one (packages/mcp-router, packages/db, apps/studio)

Purpose: anyone working on a project can see what changed and undo it, however the change was made.

1. Every save of a project that changes something is kept as a version, with when and what changed
   in a few words ("Area changed", "Furniture changed", "Building added, weather and light changed").
   A save that changes nothing adds no version. The last 30 are kept.
2. Going back to a version saves it again as a new version ("Went back to version 4"), so nothing in
   between is lost and the step back can itself be undone.
3. Postgres keeps them in `spec_versions`, under the same row-level security as `specs`; the file
   store keeps them beside the project, with an index.
4. Reached from the top bar (Versions), the 3D view (Undo) and chat (the `versions` tool: "undo
   that", "go back to the version before the weather change").

## F-179 · Walking speed in the walkthrough (packages/tour)

Slow (×0.5), Walk, Fast (×2), Faster (×5) and Fastest (×12), from the toolbox's Speed button or the
- and + keys; Shift still sprints at each. Fastest crosses an area of kilometres in a minute or two.
The choice is kept on that device. Movement is still checked every 5 cm, so no speed passes through a
wall. Recordings keep their own pace.

## F-180 · Real look: a realistic picture of any view (apps/studio, packages/tour, packages/mcp-router)

The live 3D draws in a browser, many times a second, on an ordinary laptop, so its furniture and
light are simple. Real look sends the view on screen to the image model, which redraws it with real
materials and daylight and is told to keep every wall, opening, building and piece of furniture
where it is. The picture is kept with the project's pictures.

1. Walkthrough: toolbox Real look (R) and a Real look button under the frame; 3D tab: Real look
   beside Undo; chat: `create_pictures` for the main rooms.
2. Rooms use the advert picture instruction; views from outside, of a building or an area, use one
   that forbids adding or removing buildings, roads and tracks.
3. At most 40 a day per organization; with no image model connected it says so.

Not live: it takes up to a minute a picture, and as with any AI picture, details can differ a
little from the design.

## F-181 · Furniture and the area round the building in the 3D editor (packages/scene-bridge, packages/integrator, apps/studio, apps/editor3d)

The 3D editor shows what the 3D tab shows round the walls: the project's furniture, as library models
scaled to each item, and the area round the building within 400 m (roads, rails, plots, parks, water,
buildings from the map, and the project's other buildings), placed in the building's own frame. Neither is
saved into the plan; furniture moved, turned or removed in the editor is saved to the project's furniture.

Acceptance: a home on a township plot opens with its furniture and the township round it; moving a sofa
and reopening keeps it moved; the plan saved from the editor is unchanged by either.

## F-182 · Sound in the walkthrough (packages/tour, packages/assets, apps/studio)

The walkthrough was silent. Now the outside sounds as the saved weather and time of day are (birds by
day, crickets at night with an owl now and then, rain with thunder, wind in winter, traffic on a street of
a district); a fridge hums in each kitchen and the ceiling fans turn; doors are heard opening and closing
where they are; and the walker's steps sound like the floor under them (wood, tile, carpet, grass, stairs).
Indoors, the outside and other rooms come through the walls, duller and quieter. The recordings and the
way they are mixed come from Homescape (packages/assets/sounds/SOURCES.md).

1. Walkthrough: toolbox Sound (N), and a Sound button on touch screens; the choice is kept in the browser.
2. Portal and share links: the page round the walkthrough hands it the sounds, which the server serves
   once, cached, at `/tour-sounds/`; the tour page itself carries none, so it loads as fast as before.
3. A tour file opened on its own (`pnpm tour`, the CLI) carries its sounds after the walkthrough's script.
4. Chat: none. Sound is how this viewer listens, not part of the design, and the weather it follows is
   already set from chat.

Browsers start sound only after a click, a tap or a key, so it begins with the first one. Videos and
pictures stay silent.

# Proposed on 2026-11-18: one world to build, walk, drive and edit

The owner's direction on 2026-11-18: anyone designs on a canvas with chat and tools, from a room to a
city; walks it with the feeling of an open-world game, by voice too, among traffic, people and trains;
clicks anything to tour it (inside if it is designed, round it outside if not), changes or removes it;
and every change is a version. One engine: the walkthrough's (three.js, read from the spec). The
World and Township prototypes give their ideas, not their engines. Their looks stay original.

## F-183 · One world viewer (apps/studio, packages/tour) · not built

The 3D, Tour and Parts tabs become one scene, from the whole area down to a room, with detail loading
as the camera nears it (what F-173 and F-177 leave as "not yet"). Everything below is built so that it
moves into this one viewer unchanged.

## F-184 · Click to tour, and change in place (packages/tour, apps/studio) · built

1. In the walkthrough, with the view held, a click picks what is under the cross; from outside, what is
   under the mouse.
2. A building still in massing, or one from the map, is walked round from outside (the outside view
   centred on it). O comes back.
3. Another designed building of the project: in the studio, "Walk inside <name>" opens its own
   walkthrough (`/projects/:id/tour` takes `buildingId`), and "Leave" comes back. A file opened on its
   own walks round it instead and says its walkthrough opens from the studio.
4. Whatever was clicked shows the 3D tab's panel beside the walkthrough, to change or remove it with
   the same checked changes; the walkthrough is built again with the change.
5. A car says F drives it; a train and a person say what they are.

Chat already removes and changes parts (`edit_district`, `update_spec`), and the 3D tab's click panel
is unchanged.

## F-185 · Life on the streets: traffic, people, trains and driving (packages/tour) · built

1. `TourSite.streets` carries the roads and rail lines within 1.5 km of the building (3 km for rail; at
   most 300 roads and 40 lines), with lanes, footpaths and each line's rail height.
2. `traffic.ts` (no drawing, the same for the same seed): half the lanes each way, kept to the left
   unless the project is budgeted in a keep-right currency; about a car every 45 m of lane (at most 90,
   30 on a phone); a gap of 3 m plus 1.5 s; cars stop for the walker and for parked or driven cars;
   at a road's end they drive into a joining road or turn round. People walk the footpaths. Trains of
   2 to 6 cars run each track, opposite ways side by side, slow into each end and wait 14 s.
3. `city.ts` draws each kind of part as one instanced mesh: body, windows, wheels and a soft shadow for
   cars, body and head for people, body and window band for trains. Cars are solid to the walker.
4. Drive (F, and a touch button): into the nearest car within 4.5 m; W and S drive and brake, A and D
   steer, Shift faster, Space handbrake; a chase camera; the tag shows the road and the speed. Walls,
   fences and other cars stop it. F again parks it and the walker gets out beside it.
5. Recordings and guided tours have no traffic, so videos stay as they were.

Added on 2026-11-18 for quality: cars, SUVs, vans and buses with shaped bodies, glass, bumpers, rims and
head and tail lights that glow after dark with pools of headlight on the road; people whose arms and
legs swing as they walk; trains with rounded cars, a window band and a livery; traffic lights at every
junction, each road in turn, which cars stop at on red and amber; and an engine and road roar while
driving, made in the browser. The street stays within about 60 draw calls and 160,000 triangles.

Not yet: turning at junctions in the middle of a road, riding a train, horns.

## F-186 · Walking by voice (packages/tour, apps/studio) · built

1. `parseVoice` turns a phrase into one command: go to a room (by its label, its type's everyday words
   such as lounge, toilet or pooja room, and a number: "the second bedroom"), walk on, stop, turn,
   open or close the door, outside, inside, up or down a floor, faster or slower, drive, get out, photo,
   sound, dimensions, materials. Weather words are answered with "ask in the chat".
2. Walkthrough: Voice (V, and a touch button) where the browser can hear speech. What was heard and
   what was done show at the top.
3. In the studio and on share links the walkthrough is sandboxed, so the page round it listens and
   sends the words in; the chat has a microphone button that fills the message box.

## F-157 · Infinite canvas · still not built

As proposed above; it becomes the studio's home once F-183 gives it one viewer to hold.

## F-187 · Versions, named and compared (packages/mcp-router, packages/db, apps/studio) · part built

1. Name any version ("Client review"); a named version is never cleared away. The last 50 unnamed
   are kept (was 30). Postgres keeps the name in `spec_versions.name`.
2. Tick two versions and compare them: each one's plan drawn side by side (or the area's master plan),
   a table of buildings, storeys, rooms, roads, plots, objects and furniture before and after, and what
   changed in plain lines; go back to either from there.
3. Top bar (Versions), and chat (`versions` with `name` or `compare`).

Not yet: branches, and cards, videos and PDFs that say which version they came from.

## F-188 · Whole scenes written in three.js (packages/tour, packages/mcp-router, packages/media, apps/studio) · built

The owner chose on 2026-11-18 that the assistant may write whole scenes as three.js code, checked and
saved as a model, and run live in the walkthrough. A project of this kind has no plan, so lint, areas,
costs and drawings do not apply to it; projects of buildings are unchanged.

1. The model writes `build({ THREE, kit, seed })` returning the scene, an optional `update(dt, t)` and a
   spawn point. The kit's materials carry the ids the realism layer dresses (scanned asphalt, paving,
   grass, brick, concrete and plaster; wood, tile and stone textures; glass), and its parts are modelled
   with care: walls with real openings, frames, sills and glass; buildings with plinths, slabs,
   parapets, gable roofs, balconies and shopfronts; roads with kerbs, footpaths and lane lines; trees,
   vehicles, people and lamps. `examples/scenes/high-street.js` is the reference.
2. Before it runs, the code is checked as text: no network, storage, page, timers, imports or code built
   at run time. It runs from an inline script with those names hidden, in a block of its own.
3. It runs in a walkthrough in a headless Chrome with no network (a content policy and blocked URLs)
   and is stopped after 45 s. The run measures it against the budget (1.5 million triangles, 2,500
   meshes, 16 lights, 5 km, 15 s), finds parts floating with nothing touching them, takes three
   pictures and finds any that are blown out or black, works out what stops a walker (one box per solid
   part, turned with it; moving things and people are not walls) and saves the scene as a GLB.
4. Problems go back to the model to mend, and a review of the pictures against the request asks for one
   more pass below 8/10; four rounds at most. Code from the person's own editor is checked, not rewritten.
5. Only a scene that passes is saved, in the project's `scene`, so each change is a version. Ground runs
   out to the horizon under every scene.
6. Portal: the Scene tab (describe, change, see the pictures, edit the code and run it, walk it). Chat:
   `write_scene`. Walkthrough: the Tour tab builds it from its code, the 3D tab shows its saved model.

`pnpm e2e:scene` writes the reference scene through the real tool, walks it, and checks that code
reaching the network, code that makes nothing and code that never ends are each refused.

## Photos: a guided denoiser (packages/tour) · built

Path-traced photos were cleaned by a filter that saw only colour, so speckle stayed at low sample
counts. The view is now also drawn as guides (each surface's colour, normal and distance); the light is
divided by the colour, smoothed over five widening steps that stop at edges, corners and jumps in
distance, and the colour put back, so the noise goes and textures stay sharp. The view through windows
is smoothed among itself. Every photo, picture and advert still goes through it.

## Crucible, looked at on 2026-11-18

[codepawl/crucible](https://github.com/codepawl/crucible) (MIT) is a WebGL2 engine with a path tracer and
an MCP server. Its CPU path tracer was tried on the same view of 03-2br-90m2 (`scripts/compare-cook.ts`):
clean, but it traced our glass as opaque and our materials as plain, so the room came out dark. It is not
adopted; its ideas are: the scene checks (floating parts, blown-out or black pictures) went into F-188,
and its denoising showed what our photos lacked.

# Proposed on 2026-11-27: one box for anything, an orchestrator behind it, and a new studio

The owner's direction on 2026-11-27. A user comes with text, pictures, or both, and asks for whatever
they need: one room, a flat, a house, a building, a township, a campus or a whole city map. They choose
what they are making, or leave it to the app with only the text box. The app works out the scope and
builds it part by part. A model writes the interior and exterior design, an orchestrator decides the
parts, and a stitcher joins them. Every project gives the same outputs: a 2D plan, a 3D model, a tour, a
video and marketing (pictures, flyers and infographics). The look of the studio is rebuilt after
[drafted.ai](https://www.drafted.ai) (the workflow and its calm, editorial feel), in our own design.

For now: one engine, three.js (as F-183 and F-188 already decided). Any LLM through the LiteLLM gateway
and the per-account model choice (F-192), with Gemini 4 Neon for testing. Other engines and models stay
possible because the project is kept as spec plus scene modules plus GLB, not as one engine's file.

What is proven (2026-11-26, `scripts/gemini-poc/stitch`): a host and a written contract, and 13 parts
written by Gemini 4 Neon in parallel, none truncated, all running together with no errors. Interiors
are entered from the street, lifts work and walls stop the walker. A three.js path-traced room
(`scripts/gemini-poc/room`) reached a near-photo look from a single reference picture.

## What drafted.ai does, and what we take

Seen on its landing page on 2026-11-27; the app itself needs an account, so it was not opened.

1. Choose rooms (a stepper per room type), shape (drag a rectangle) and lot size.
2. Five plan options, A to E, side by side, to compare room sizes, bedroom places and use of the space.
3. Edit: place doors, openings and windows; select an area and generate it again.
4. Furnish & Render: the 3D model, then an exterior render and a furnished plan, with materials, colours
   and finishes chosen.
5. Export to PDF, CAD and BIM.
6. The look: warm off-white paper, a large serif for headings, a plain sans for text, watercolour-sketch
   pictures of houses and plans, black pill buttons, soft beige cards, and short animations that turn a
   plan into its 3D model.

We take the workflow (guided steps, options to compare, regenerate a part, furnish and render, export)
and the calm, editorial feel. We do not copy their brand, words, pictures or code. We add what they do
not have: any scale from a room to a city, pictures as input, the walkthrough, video and marketing.

## F-193 · The start box and the scope picker (apps/studio) · built 2026-11-28

Purpose: one place to start any project.

1. One large box: "Describe what you want to build". It takes text, pictures (references, sketches,
   photos of a site or a plan) and PDFs.
2. Above it are optional scope chips: Room, Flat, House, Building, Township, City, and Let the AI decide
   (the default). A chip only fills in details; typing alone is always enough.
3. After a chip, a short guided step like drafted.ai's, which can be skipped:
   - Room, Flat or House: room steppers, a shape and the lot size.
   - Building: floors, use and flats per floor.
   - Township or City: area, districts, a share of open space, how many buildings are designed in full,
     and the real place on the map, if any.
4. Each scope has its own example prompts and starter pictures. Weather and time of day stay chat-only.

## F-194 · The orchestrator: read the brief, plan the parts, run them (packages/orchestrator, packages/mcp-router) · built 2026-11-28

Purpose: any request, from a room to a city, becomes a plan of small parts that run in parallel and join
into one project.

1. Router: reads the text and the pictures and decides the scope, the outputs wanted, which buildings
   are designed in full (their plans and interiors) and which are outside only, and the style. Anything
   unclear becomes at most three questions before it starts.
2. Planner: writes a task graph. Each task has a type, its contract, its reference pictures, the tasks it
   depends on and a budget. Structure comes from our solvers, never from the model's coordinates: rooms
   from F-017, roads and plots from F-155, and a real place from F-172. The model's tasks are the design.
   - The exterior: the facade, roof and landscape of each building style.
   - The interior: each room or interior type.
   - Street life, the HUD and marketing pieces.
3. Scale is in the plan, not the code. A flat is about 10 tasks (one per room plus its exterior).
   A city is a few hundred, because outside-only buildings come from about 30 seeded style kits, not one
   call each.
4. Runner: fans the tasks out (4 at a time by default), retries network failures, can be stopped and
   resumed, and keeps within a model-call budget per project. Progress is shown live (F-197).
5. Registry: every part is kept as a version with its pictures, its score and the call that made it. A
   change ("make the kitchen darker", "more brick in the old town") runs only the parts it touches.
6. Model per role: router, planner, writer, critic. Each comes from F-192's choice or a server default,
   through LiteLLM, so any provider works.
7. Chat tools: `plan_project`, `run_plan`, `redo_part`. They are also on the page and in the toolbox.

## F-195 · Parts written from pictures, and checked (packages/orchestrator, packages/tour) · built 2026-11-28, except real models placed by the model (item 4)

Purpose: every part looks like its references and works before it joins.

1. Each task carries a style bible, written by the model from the pictures: palette, materials, window
   and roof types, era, furniture language and light. It also carries 2–4 of the pictures, sent as
   images.
2. Contracts from the prototype: building styles `build(ctx)` / `upper(ctx, info)`, interiors per room
   type, and systems `init(city)`. There are no imports, no network and no lights. Collisions, doors and
   lifts come from the host.
3. Checks, in order:
   - Text checks: syntax, exports, and what is forbidden (F-188's list).
   - A run alone in headless Chrome (SwiftShader), against a budget per type.
   - F-188's picture checks.
   - A picture critic: the model compares the part's pictures with the references, scores them out of 10
     and says what to change. Below 7 it gets one more pass, at most twice; after that it keeps the last
     good version or a plain fallback.
4. Real models (Poly Haven and licensed sets) are placed where they beat code-built ones: furniture,
   trees and cars.

## F-196 · The stitcher: one project, every output (packages/orchestrator, packages/tour) · built 2026-11-28, except the city-scale streaming and the fps aim (item 2)

Purpose: the parts become one project that every tab reads.

1. Joins the solver's structure with the written parts: rooms are furnished, facades dressed, and plots
   built and placed.
2. Keeps it fast at any size. Still geometry is merged per chunk and material, detail drops with
   distance, districts load as the walker moves, and an interior is built only when someone goes in. On
   a GTX 1650 at 1080p the aim is at least 45 fps outdoors.
3. Saves the project as its spec (plans, areas, costs and drawings still work), the scene modules and a
   GLB. Every change is a version (F-187).
4. Each output reads the same project:
   - 2D plan and exports from the spec.
   - 3D and the tour from the stitched scene.
   - Video and pictures from the tour and the path tracer.
   - Marketing (F-198).

## F-197 · The new studio (apps/studio) · built 2026-11-28

Purpose: a studio people enjoy, after drafted.ai's workflow and feel, in our own design.

1. Look: warm paper background, a serif for headings and a clean sans for text, soft cards, black pill
   buttons, gentle motion (a plan rising into its 3D model). Light and dark themes are kept.
2. Home: the start box (F-193), recent projects as cards with their picture, and examples at every
   scale.
3. Project page: one flow across the top, Brief → Options → Plan → Design → 3D & Tour → Video →
   Marketing → Export, with the chat beside it on every step.
   - Options: two to five versions side by side (A–E) to compare and pick from.
   - Design: interior and exterior styles from the reference pictures, plus "regenerate this part".
4. While the orchestrator works, a live board shows every part with its state, its picture as it
   arrives, its score, and Redo.
5. Every feature is still reachable from the page, the chat and the walkthrough's toolbox.
6. `pnpm e2e:studio` walks the new screens. The journey in `docs/user-journey.md` is rewritten to match.

## F-198 · Marketing infographics (packages/media, apps/studio) · built 2026-11-28

Next to the existing pictures, flyers, posts and videos (step 10 of the journey):
- Infographics drawn from the project's real data: a plan with room sizes, area and price per m²,
  features and amenities with icons, the location and the distances from the map, and a before-and-after
  of options.
- In the studio's styles, with the price and contact never invented.

## Order of work

| Step | Builds | Shows |
|---|---|---|
| 1 | F-197 design system and home with F-193 start box (on the current back end) | The new look and the scope picker working |
| 2 | F-194 router and planner, with the prototype's runner and registry | One flat and one small township planned and built from text |
| 3 | F-195 style bible, pictures in every task, picture critic | The same flat before and after reference pictures |
| 4 | F-196 stitcher saving spec + scene + GLB; every tab reads it | Plan, 3D, tour, video and marketing from one orchestrated project |
| 5 | F-197 project flow with options A–E and the live board; F-198 | The full journey on the new studio |
| 6 | Scale: style kits, interior pool, detail levels and streaming | A city map at the fps aim |

## To settle with the owner

1. Plans and drawings come from our solver (exact sizes, costs, CAD), and the model designs the look
   (the skeleton and skin of 2026-11-19). A project written only as three.js (F-188) has no plan, so
   orchestrated projects keep the spec.
2. Whether the new studio replaces the current pages in place, keeping the server and its API (the
   recommendation), or is a separate app.
3. Options A–E multiply the model calls by the number of options; the default could be 3.
4. A model-call budget per project and per account, and what a user sees when it runs out.
5. Reference pictures: what the app ships with for each scope and style, as starter boards.

### Settled on 2026-11-28 (the recommendations, taken when "implement all remaining items" was asked)

1. The solver makes the skeleton (plans, sizes, costs, drawings, IFC) and the model the skin: orchestrated projects keep the spec, and designed parts are stored in `spec.design`.
2. The new studio replaces the current pages in place, on the same server and API.
3. Options A–E come from the solver with other seeds, so they cost no model calls; three by default.
4. 60 model calls per run by default (`OPENARCH3D_BUILD_BUDGET`, at most 400 per run), and 600 per account per day (`OPENARCH3D_BUILD_DAILY_CALLS`): a build sets its budget aside when it starts and gives back what it did not use. When calls run out, the parts not made are listed as skipped, the rest is kept, and Redo makes them later. The daily count is kept in the server's memory, so a restart clears it.
5. Starter boards are words and a palette, not pictures: eight styles ship. Users add their own pictures.
