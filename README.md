# @project

Agent-native architecture and interior design pipeline. One `BuildingSpec` intermediate
representation compiles to a floor plan, PDFs, a 3D scene, a walkthrough, videos and marketing material.

`project`, `@project` and `PROJECT_` are placeholders until the name is chosen. To replace them:

```
pnpm rename <new-name>
pnpm install
```

## Develop

This repo pins pnpm through corepack. Run `corepack enable` once; Turborepo needs `pnpm` on your PATH.

```
pnpm install
pnpm test             # all unit and acceptance tests
pnpm lint             # typecheck and eslint
pnpm build            # compile every package
pnpm build:fixtures   # recompile examples/ and fail on drift from the goldens
pnpm update:fixtures  # regenerate goldens after an intended output change
pnpm tour <fixture>   # write dist/tours/<fixture>.html, a walkthrough you can open directly
pnpm e2e:tour         # drive tours in headless Chrome (set CHROME_PATH if it is not found)
pnpm e2e:studio [dir] # use the built web app in Chrome, with screenshots in dir
pnpm e2e:media [dir]  # make real videos and marketing files, kept in dir
```

## Run the web app

```
pnpm install
pnpm build
pnpm studio              # http://127.0.0.1:3200
```

This keeps data in `.data/` and needs no database server. Viewing and exporting work right away.

Reading a new requirement needs a model. With Docker running, copy `.env.example` to `.env`, add a
`GEMINI_API_KEY`, and run `docker compose up -d litellm`. Then set these in your shell before `pnpm studio`,
because it does not read `.env` itself:

```
PROJECT_LLM_BASE_URL=http://localhost:4000/v1
PROJECT_LLM_API_KEY=<your LITELLM_MASTER_KEY>
PROJECT_SIGNING_KEY=<any long random string, so file links survive a restart>
```

To use a Postgres server, run `docker compose up -d postgres` and set `PROJECT_DATABASE_URL`.

Videos and marketing files need Google Chrome on the server. It is found in its usual place, or set
`CHROME_PATH`. Use Chrome rather than Chromium, because recording needs its H.264 encoder. Without it the
rest of the app still works, and those features say what is missing.

## Run the MCP server

The router reaches a model through a [LiteLLM](https://docs.litellm.ai) proxy. Gemini is the default,
and `deploy/litellm.config.yaml` is the only place that names it.

```
cp .env.example .env     # add GEMINI_API_KEY, and a master key used for both key settings
docker compose up -d     # start LiteLLM on localhost:4000
pnpm mcp:smoke           # run a whole conversation against the real router
pnpm mcp                 # serve MCP over stdio, for a local client
pnpm mcp --http          # serve MCP at /mcp, which requires PROJECT_API_TOKEN
```

`pnpm mcp` does not load `.env` itself, so export those settings in your shell or client config.

To connect a local MCP client, run `pnpm mcp` from this folder as its command. Tools that need no model
(`compile_plan`, `build_3d`, `export_pdf`, `create_tour` and others) work with no LLM set up.

## Layout

- `packages/spec`: the IR, validation, migration and diffing (F-001 to F-004), and the shared job and error contracts
- `packages/compiler-2d`: walls, rooms, openings, dimensions, area schedule, SVG and DXF (F-010 to F-016)
- `packages/validate`: the lint engine, rules and code profiles (F-020 to F-026)
- `packages/compiler-pdf`: schedules, costs, and the drawing set, deck and spec book (F-030 to F-034)
- `packages/solver`: turns a room program into walls and openings, and checks hand edits (F-017, F-147, F-148)
- `packages/assets`: the catalog and finish data (F-050)
- `packages/compiler-3d`: scene, CSG cutouts, GLB, materials, colliders and furniture models (F-040 to F-045, F-146)
- `packages/tour`: the first-person walkthrough (F-070 to F-077)
- `apps/studio`: the web app: React UI in `web/`, Hono backend in `server/` (F-120, F-140)
- `packages/db`: Postgres schema, row-level security, accounts, projects and chat (F-141)
- `packages/media`: headless Chrome for MP4 videos, pictures, marketing PDFs and images (F-144, F-145)
- `packages/mcp-router`: the 15 MCP tools, the agent loop, the LLM layer, signed links (F-081, F-090 to F-101, F-133, F-142, F-143)
- `deploy/`: the LiteLLM gateway config
- `examples/`: the five fixtures every compiler is tested against (F-005)
- `scripts/`: the fixture harness and the rename codemod (F-130)
- `docs/decisions.md`: calls made where the build sheet was silent or contradictory
- `CHANGELOG.md`: one line per feature id

## Status

Done: the spec, the 2D compiler, lint, the PDFs, the layout solver, the catalog, the 3D compiler, the
tour, the MCP router, the agent loop, the database, the web app, the hand editor, MP4 videos, marketing
files and share links. Not built: photo-real renders and video, and S3 storage. Everything has run through
real LiteLLM against a stand-in model, but not yet against real Gemini. The product is planned for remote hosting on Postgres and
S3-compatible storage; see `docs/decisions.md`.
