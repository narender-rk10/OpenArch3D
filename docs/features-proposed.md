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
4. GPU budgets are per organization, on top of the per-request `maxGpuSeconds`.
5. Asset cache entries shared between organizations hold catalog data only, never user files.

Acceptance

- ✅ A test with two organizations proves that reads, writes, jobs and file URLs cannot cross over,
  with the application's own filter removed.
- ✅ An organization over budget gets a coded error before any GPU time is spent.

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
