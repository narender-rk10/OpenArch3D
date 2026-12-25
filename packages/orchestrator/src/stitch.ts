/**
 * F-196, the stitcher: the designed parts become one project. Choices (finishes, paint, facade colours)
 * are written into the spec, so the plan, the drawings, the 3D, the tour, the video and the marketing
 * all show them. Built parts (a garden, a park) are joined into one scene, placed where the plan puts
 * them, and shown round the buildings. @deterministic
 */
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildingSpec, insidePolygon, type Building, type DesignPart, type ProjectSpec, type Wall } from '@openarch3d/spec';
import { movesItself } from '@openarch3d/tour/scene-code';
import { ExteriorSchema, InteriorSchema } from './design.js';

export interface PlacedCode {
  partId: string;
  code: string;
  /** Metres east and north on the site. */
  at: [number, number];
  /** Degrees anticlockwise. */
  rotation?: number;
}

/**
 * One scene's code from many parts. Each part's own `build` runs in a scope of its own and its group is
 * moved to where the plan puts it; a part that throws is left out and the rest still stand.
 */
export function stitchSceneParts(parts: readonly PlacedCode[]): string {
  const entries = parts.map((part) => {
    // The scene's +x is east and +z south, so north on the plan is -z.
    const x = Math.round(part.at[0] * 1000) / 1000;
    const z = Math.round(-part.at[1] * 1000) / 1000;
    const turn = Math.round((((part.rotation ?? 0) * Math.PI) / 180) * 1e6) / 1e6;
    return `  [${JSON.stringify(part.partId)}, ${x}, ${z}, ${turn}, (function () {\n${part.code}\n;return typeof build === 'function' ? build : null;\n  })()],`;
  });
  return `// Stitched from ${parts.length} designed part(s).
function build({ THREE, kit, seed }) {
  const root = new THREE.Group();
  const moving = [];
  const parts = [
${entries.join('\n')}
  ];
  for (const [partId, x, z, turn, make] of parts) {
    if (!make) continue;
    let made;
    try {
      made = make({ THREE, kit, seed });
    } catch (error) {
      continue;
    }
    const group = made && made.scene ? made.scene : made;
    if (!group || !group.isObject3D) continue;
    const holder = new THREE.Group();
    holder.name = partId;
    holder.position.set(x, 0, z);
    holder.rotation.y = turn;
    holder.add(group);
    root.add(holder);
    if (made && typeof made.update === 'function') moving.push(made.update);
  }
  const first = parts[0];
  return {
    scene: root,
    update: moving.length > 0 ? (dt, t) => { for (const step of moving) step(dt, t); } : undefined,
    spawn: first ? [first[1], first[2] + 12, 0] : [0, 12, 0],
  };
}
`;
}

/** The two points just off a wall's middle: face b is on its left going from start to end, face a on its right. */
function probes(wall: Wall): { a: [number, number]; b: [number, number] } {
  const dx = wall.end[0] - wall.start[0];
  const dy = wall.end[1] - wall.start[1];
  const length = Math.hypot(dx, dy) || 1;
  const mid: [number, number] = [(wall.start[0] + wall.end[0]) / 2, (wall.start[1] + wall.end[1]) / 2];
  const off = wall.thickness / 2 + 0.05;
  // Left of the direction of travel.
  const left: [number, number] = [mid[0] - (dy / length) * off, mid[1] + (dx / length) * off];
  const right: [number, number] = [mid[0] + (dy / length) * off, mid[1] - (dx / length) * off];
  return { a: right, b: left };
}

/** A building with its designed interiors and exterior written in: room finishes and wall paint. */
function dressBuilding(project: ProjectSpec, building: Building, parts: readonly DesignPart[]): Building {
  const interiors = parts.filter((p) => p.kind === 'interior' && p.value);
  const exterior = parts.find((p) => p.kind === 'exterior' && p.partId === `exterior-${building.buildingId}` && p.value);
  if (interiors.length === 0 && !exterior) return building;
  const byType = new Map<string, ReturnType<typeof InteriorSchema.parse>>();
  for (const part of interiors) {
    const parsed = InteriorSchema.safeParse(part.value);
    const roomType = /^interior-(.+)$/.exec(part.partId)?.[1];
    if (parsed.success && roomType) byType.set(roomType, parsed.data);
  }
  const outside = exterior ? ExteriorSchema.safeParse(exterior.value) : undefined;
  const rooms = building.program.rooms.map((room) => {
    const look = byType.get(room.type);
    return look ? { ...room, finishes: { ...room.finishes, floor: look.floor, ceiling: look.ceiling } } : room;
  });
  let layouts: ReturnType<typeof compilePlan> = [];
  try {
    layouts = compilePlan(buildingSpec({ ...project, buildings: [building] }, building.buildingId));
  } catch {
    // A building that does not compile keeps its finishes in the program; its paint waits for a plan.
  }
  const wallColors: Record<string, { a?: string; b?: string }> = { ...(building.decor?.wallColors ?? {}) };
  for (const layout of layouts) {
    for (const wall of layout.level.walls) {
      const sides = probes(wall);
      const paint: { a?: string; b?: string } = { ...wallColors[wall.wallId] };
      for (const face of ['a', 'b'] as const) {
        const room = layout.rooms.find((r) => insidePolygon(sides[face], r.polygon));
        const look = room ? byType.get(room.type) : undefined;
        if (look) paint[face] = look.wall;
        else if (!room && wall.type === 'exterior' && outside?.success) paint[face] = outside.data.facade;
      }
      if (paint.a || paint.b) wallColors[wall.wallId] = paint;
    }
  }
  const decor = { ...(building.decor ?? {}), ...(Object.keys(wallColors).length > 0 ? { wallColors } : {}) };
  return { ...building, program: { rooms }, ...(Object.keys(decor).length > 0 ? { decor } : {}) };
}

/**
 * The project with every designed part written in: buildings dressed, built parts stitched into the
 * scene round them. The parts themselves stay in `design.parts`, so a later change remakes only one.
 * F-261: `inside` is the building being walked into: only its rooms' code is in the scene. The first by default.
 */
export function applyDesign(project: ProjectSpec, inside = project.buildings[0]?.buildingId): ProjectSpec {
  const design = project.design;
  if (!design) return project;
  const main = project.buildings[0]?.buildingId;
  const homeOf = (part: DesignPart) => (part.value?.['buildingId'] as string | undefined) ?? main;
  const origin = project.buildings.find((b) => b.buildingId === inside)?.origin;
  const buildings = project.buildings.map((b) => dressBuilding(project, b, design.parts));
  const built = design.parts
    .filter((p) => p.code && p.place && !p.fallback && (p.kind !== 'room' || homeOf(p) === inside))
    // Another building may have been moved since its rooms were made: they stand where it does now.
    .map((p) => (p.kind === 'room' && inside !== main && origin ? { ...p, place: { ...p.place!, at: [origin[0], origin[1]] as [number, number] } } : p));
  const seed = Number.parseInt(project.specId.replace(/[^0-9A-Z]/gi, '').slice(-6), 36) % 2 ** 31;
  const code = built.length > 0 ? stitchSceneParts(built.map((p) => ({ partId: p.partId, code: p.code!, at: p.place!.at as [number, number], ...(p.place!.rotation !== undefined ? { rotation: p.place!.rotation } : {}) }))) : undefined;
  const next: ProjectSpec = { ...project, buildings, design: { ...design } };
  // F-206: furnished rooms take the catalogue furniture's place.
  const rich = built.some((p) => p.kind === 'room');
  // Only the rooms whose code was made: a room that failed keeps its catalogue furniture.
  const rooms = built.filter((p) => p.kind === 'room').map((p) => (p.value?.['roomId'] as string | undefined) ?? p.partId.replace(/^room-/, ''));
  if (code) next.design = { ...design, dressing: { prompt: `${built.length} designed part(s): ${built.map((p) => p.title).join('; ')}`.slice(0, 4000), code, animated: movesItself(built.map((p) => p.code).join('\n')), seed, ...(rich ? { rich, rooms } : {}) } };
  else delete next.design!.dressing;
  return next;
}
