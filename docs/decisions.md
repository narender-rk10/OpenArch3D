# Decisions where the build sheet is silent or contradicts itself

Each entry records a call made during implementation so it can be reviewed and overturned.

## Spec package

| Topic | Gap in the build sheet | Decision |
| --- | --- | --- |
| `RoomProgram`, `RoomType` | Used but never defined | `{ roomId, label, type, levelId?, minArea?, targetArea?, adjacency?: { to, strength: 'require' \| 'prefer' }[] }`. `RoomType` adds `stair`, which F-023 needs as an egress terminal because the schema has no stair element. |
| `Issue` | Used but never defined | `{ code, severity, message, hint?, path?, refs? }` in `packages/spec/src/contracts.ts`. |
| Plan orientation | `F-004` says "moved 0.3m south" with no axis convention | +y is north and +x is east. |
| ID uniqueness | Scope not stated | `wallId` and `openingId` are unique across the whole spec, not per level. |
| Round-trip bytes | Key order not defined | Canonical JSON: sorted keys, 2-space indent, trailing newline. |
| `units` | Site and wall comments say metres | All stored values are metres. `units` only selects display. |
