# OpenArch3D

Agent-native architecture and interior design pipeline. One `BuildingSpec` intermediate
representation compiles to a floor plan, PDFs, a 3D scene, a walkthrough, videos and marketing material.

`openarch3d`, `@openarch3d` and `OPENARCH3D_` are placeholders until the name is chosen. To replace them:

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
pnpm e2e:pascal [dir] # open a plan in the Pascal editor in Chrome and save an edit
pnpm cli <command>    # the command line: init, build, export, tour, serve, lint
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
OPENARCH3D_LLM_BASE_URL=http://localhost:4000/v1
OPENARCH3D_LLM_API_KEY=<your LITELLM_MASTER_KEY>
OPENARCH3D_SIGNING_KEY=<any long random string, so file links survive a restart>
```

To use a Postgres server, run `docker compose up -d postgres` and set `OPENARCH3D_DATABASE_URL`.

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
pnpm mcp --http          # serve MCP at /mcp, which requires OPENARCH3D_API_TOKEN
```

`pnpm mcp` does not load `.env` itself, so export those settings in your shell or client config.

To connect a local MCP client, run `pnpm mcp` from this folder as its command. Tools that need no model
(`compile_plan`, `build_3d`, `export_pdf`, `create_tour` and others) work with no LLM set up.

## Photo-real films (openhouse-3d)

[openhouse-3d](https://github.com/yunfanye/openhouse-3d) renders a walkthrough film in Blender with Cycles. It needs
[Blender 5.2](https://www.blender.org/download/) and Python 3.9 or later.

```
pnpm setup:openhouse                                   # clone it into .tools/openhouse-3d and install its venv
pnpm video:openhouse 03-2br-90m2 --quality preview     # a fast Workbench check of the camera path
pnpm video:openhouse 03-2br-90m2                       # draft: 960x540 with Cycles (the default)
pnpm video:openhouse 03-2br-90m2 --quality final --device OPTIX
```

The film is written to `dist/videos/`. Set `BLENDER_PATH` if Blender is not in its usual place. See
`docs/decisions.md` for how a spec becomes an openhouse-3d house.

## Layout

- `packages/spec`: the IR, validation, migration and diffing (F-001 to F-004), and the shared job and error contracts
- `packages/compiler-2d`: walls, rooms, openings, dimensions, area schedule, SVG and DXF (F-010 to F-016)
- `packages/validate`: the lint engine, rules and code profiles (F-020 to F-026)
- `packages/compiler-pdf`: schedules, costs, and the drawing set, deck and spec book (F-030 to F-034)
- `packages/solver`: turns a room program into walls and openings, and checks hand edits (F-017, F-147, F-148)
- `packages/assets`: the catalog, finish data and asset cache (F-050, F-051)
- `packages/compiler-3d`: scene, CSG cutouts, GLB, materials, colliders and furniture models (F-040 to F-045, F-146)
- `packages/tour`: the first-person walkthrough (F-070 to F-077)
- `apps/studio`: the web app: React UI in `web/`, Hono backend in `server/` (F-120, F-140)
- `apps/pascal-editor`: the Pascal 3D editor as its own page at `/editor` (F-080)
- `packages/pascal-bridge`: translates and merges between specs and Pascal scenes (F-080, F-082)
- `packages/render-client`: render jobs, the Blender provider and preview verdicts (F-060, F-061, F-063)
- `packages/cli`: the command line (F-110)
- `packages/db`: Postgres schema, row-level security, accounts, projects and chat (F-141)
- `packages/media`: headless Chrome for MP4 videos and templates, pictures, marketing PDFs and images (F-062, F-144, F-145)
- `packages/mcp-router`: the 16 MCP tools, the agent loop, the LLM layer, signed links (F-081, F-090 to F-101, F-133, F-142, F-143)
- `deploy/`: the LiteLLM gateway config
- `examples/`: the five fixtures every compiler is tested against (F-005)
- `scripts/`: the fixture harness and the rename codemod (F-130)
- `docs/decisions.md`: calls made where the build sheet was silent or contradictory
- `CHANGELOG.md`: one line per feature id

## Status

Done: the spec (v2: projects of several buildings, units and repeated levels), the 2D compiler, lint, the PDFs, the layout solver, the catalog, the 3D compiler, the
tour, the MCP router, the agent loop, the database, the web app, the plan editor, the Pascal editor, MP4 videos, marketing
files, share links, the command line and metrics. Realistic pictures are made by an image model through the gateway. Photo-real renders need Blender on the server (`OPENARCH3D_BLENDER_PATH`), and have not been run against real Blender. Not built: photo-real video, and S3 storage. Tool choice, writing and pictures have run through real LiteLLM against real Gemini. The product is planned for remote hosting on Postgres and
S3-compatible storage; see `docs/decisions.md`.

## License

Copyright (c) 2026 Narender Keswani. Licensed under
[Creative Commons Attribution-NonCommercial-NoDerivatives 4.0 International](https://creativecommons.org/licenses/by-nc-nd/4.0/)
(CC BY-NC-ND 4.0). See [LICENSE](LICENSE).

- ✅ Share: copy and redistribute in any medium or format
- ✅ Attribution: credit Narender Keswani and link to [this repository](https://github.com/narender-rk10/OpenArch3D)
- ❌ NonCommercial: no commercial use
- ❌ NoDerivatives: no modified distributions
