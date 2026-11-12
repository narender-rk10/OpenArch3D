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
