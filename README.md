# @project

Agent-native architecture and interior design pipeline. One `BuildingSpec` intermediate
representation compiles to a floor plan, PDFs, a 3D scene and a walkthrough.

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
```

## Layout

- `packages/spec`: the IR, validation, migration and diffing (F-001 to F-004), and the shared job and error contracts
- `packages/compiler-2d`: walls, rooms, openings, dimensions, area schedule, SVG and DXF (F-010 to F-016)
- `packages/validate`: the lint engine, rules and code profiles (F-020 to F-026)
- `packages/compiler-pdf`: schedules, costs, and the drawing set, deck and spec book (F-030 to F-034)
- `packages/solver`: turns a room program into walls and openings (F-017)
- `packages/assets`: the catalog and finish data (F-050)
- `packages/compiler-3d`: scene, CSG cutouts, GLB, materials, colliders and furniture (F-040 to F-045)
- `packages/tour`: the first-person walkthrough (F-070 to F-077)
- `examples/`: the five fixtures every compiler is tested against (F-005)
- `scripts/`: the fixture harness and the rename codemod (F-130)
- `docs/decisions.md`: calls made where the build sheet was silent or contradictory
- `CHANGELOG.md`: one line per feature id

## Status

Done: the spec, the 2D compiler, lint, the PDFs, the layout solver, the catalog, the 3D compiler and
the tour. The editor, render, MCP and studio packages are not built yet. No LLM is connected yet. The product is planned for remote hosting on Postgres and
S3-compatible storage; see `docs/decisions.md`.
