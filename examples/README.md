# Fixtures

Each directory holds one `spec.json` and the output compiled from it in `expected/`. Tests and CI
recompile every fixture and fail on any byte of drift.

| Fixture | Plan | Levels |
| --- | --- | --- |
| `01-studio-40m2` | Studio with a separate kitchen and bathroom | 1 |
| `02-1br-55m2` | One-bedroom apartment | 1 |
| `03-2br-90m2` | Two-bedroom apartment with an en-suite | 1 |
| `04-duplex-180m2` | Three-bedroom duplex, connected by a stair | 2 |
| `05-small-office-120m2` | Reception, meeting room and offices | 1 |

`expected/` contains:

- `plan.json`: the compiled layout, dimensions and area schedule for each level
- `lint.json`: lint issues under the default rules
- `plan.svg`, `plan.dxf`: the first level at 1:100 on A3
- `plan-<levelId>.svg`, `plan-<levelId>.dxf`: each further level
- `set.pdf`: the drawing set at 1:100 on A3
- `scene.glb.sha256`, `scene-stats.json`: the 3D scene's hash and node and triangle counts
- `colliders.json`: the walls, doors and bounds the tour collides against

After an intended output change, run `pnpm update:fixtures` and say why in the commit message.
