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
| `06-tower-20-storeys` | Four flats a floor around a stair and lift core; the typical floor repeats for storeys 1 to 19 | 2 (20 storeys) |
| `07-township` | A 12 ha district: roads, an elevated metro, a railway, and seven zoned parcels with massing only | district |
| `08-township-tower` | The township with the 20-storey tower designed in full on one parcel, to walk from the street to a flat | district, 1 building |
| `09-lagoon-town` | Ratnasagar Lagoon Town, invented: a designed five-bedroom home to walk through, in a town with a lagoon, towers, a hotel and rides | district, 1 building, 2 levels |

Any of these can be opened in the studio with Import spec on the projects page.

Fixtures 01 to 05 were v1 specs. `packages/spec/test/v1` keeps them as they were, and a test checks that each
migrates to the v2 `spec.json` here byte for byte.

`expected/` contains:

- `plan.json`: the compiled layout, dimensions and area schedule for each level
- `lint.json`: lint issues under the default rules
- `plan.svg`, `plan.dxf`: the first level at 1:100 on A3
- `plan-<levelId>.svg`, `plan-<levelId>.dxf`: each further level
- `set.pdf`: the drawing set at 1:100 on A3
- `scene.glb.sha256`, `scene-stats.json`: the 3D scene's hash and node and triangle counts
- `colliders.json`: the walls, doors and bounds the tour collides against, for every storey

A project with more than one building puts each building's files in a folder named by its `buildingId`.

After an intended output change, run `pnpm update:fixtures` and say why in the commit message.
