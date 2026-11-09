/**
 * F-080, F-082: translates between our BuildingSpec and a Pascal editor scene. The spec is always the
 * source of truth. Walls, doors and windows travel back as the building. Paint and everything else
 * placed in the editor travel back as `decor`, which changes how the home looks and not its checks.
 *
 * Pascal stands on the ground plane with x east and z south. Plan coordinates have y north, so z = -y.
 */
import { diffSpec, type BuildingSpec, type JsonPatchOp } from '@openarch3d/spec';

export type SceneNode = Record<string, unknown> & { id: string; type: string; parentId: string | null };

export interface SceneGraph {
  nodes: Record<string, SceneNode>;
  rootNodeIds: string[];
  [key: string]: unknown;
}

type Wall = BuildingSpec['levels'][number]['walls'][number];
type Opening = BuildingSpec['levels'][number]['openings'][number];
type Swing = NonNullable<Opening['swing']>;

const WALL_HEIGHT_DEFAULT = 2.7;
const WALL_THICKNESS_DEFAULT = 0.15;
const DEFAULT_SILL = 0.9;

const round = (value: number) => Math.round(value * 1000) / 1000;
const STRUCTURE = new Set(['site', 'building', 'level', 'wall', 'door', 'window']);
const PAINT_FIELD = /^(material|materialPreset|interiorMaterial|interiorMaterialPreset|exteriorMaterial|exteriorMaterialPreset|slots|legacyFaceMaterials|faceRegions)$/;
/** Worked out afresh from the walls on every open, so saving one would only go stale. */
const DERIVED = new Set(['zone']);
const SITE_ID = 'site_plan';
const BUILDING_ID = 'building_plan';

/** Pascal mints ids such as `wall_Ab3x`. Our ids are lowercase slugs. */
function slugOf(id: string, prefix: string): string {
  const bare = id.startsWith(`${prefix}_`) ? id.slice(prefix.length + 1) : id;
  // Case is kept apart with a marker, so ids that differ only by case stay different.
  const slug = bare
    .replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || prefix;
}

function swingToPascal(swing: Swing | undefined): { hingesSide: 'left' | 'right'; swingDirection: 'inward' | 'outward' } {
  const [direction, side] = (swing ?? 'in-left').split('-') as ['in' | 'out', 'left' | 'right'];
  return { hingesSide: side, swingDirection: direction === 'in' ? 'inward' : 'outward' };
}

function swingFromPascal(node: SceneNode): Swing {
  const direction = node.swingDirection === 'outward' ? 'out' : 'in';
  const side = node.hingesSide === 'right' ? 'right' : 'left';
  return `${direction}-${side}`;
}

/** Build the scene the editor opens with. */
export function specToScene(spec: BuildingSpec): SceneGraph {
  const nodes: Record<string, SceneNode> = {};
  const add = (node: SceneNode) => {
    nodes[node.id] = node;
    return node.id;
  };
  const levelIds = spec.levels.map((level, index) => {
    const levelId = `level_${level.levelId}`;
    const children = level.walls.map((wall) => {
      const wallNodeId = `wall_${wall.wallId}`;
      const openings = level.openings
        .filter((opening) => opening.wallId === wall.wallId)
        .map((opening) => {
          const common = {
            parentId: wallNodeId,
            wallId: wallNodeId,
            width: opening.width,
            height: opening.height,
            name: opening.openingId,
            metadata: { specId: opening.openingId },
          };
          if (opening.kind === 'door') {
            return add({
              id: `door_${opening.openingId}`,
              type: 'door',
              position: [round(opening.offset + opening.width / 2), round(opening.height / 2), 0],
              ...swingToPascal(opening.swing),
              ...common,
            });
          }
          const sill = opening.sillHeight ?? DEFAULT_SILL;
          return add({ id: `window_${opening.openingId}`, type: 'window', position: [round(opening.offset + opening.width / 2), round(sill + opening.height / 2), 0], ...common });
        });
      return add({
        id: wallNodeId,
        type: 'wall',
        parentId: levelId,
        name: wall.wallId,
        start: [wall.start[0], -wall.start[1]],
        end: [wall.end[0], -wall.end[1]],
        thickness: wall.thickness,
        height: wall.height,
        children: openings,
        metadata: { specId: wall.wallId, wallType: wall.type },
      });
    });
    return add({ id: levelId, type: 'level', parentId: BUILDING_ID, name: level.name, level: index, height: level.height, children, metadata: { specId: level.levelId } });
  });
  add({ id: BUILDING_ID, type: 'building', parentId: SITE_ID, children: levelIds, groundLevelId: levelIds[0] });
  add({
    id: SITE_ID,
    type: 'site',
    parentId: null,
    children: [BUILDING_ID],
    polygon: {
      type: 'polygon',
      points: [
        [0, 0],
        [spec.site.width, 0],
        [spec.site.width, -spec.site.depth],
        [0, -spec.site.depth],
      ],
    },
  });
  const scene: SceneGraph = { nodes, rootNodeIds: [SITE_ID] };
  restoreDecor(spec, scene);
  return scene;
}

/** Put saved paint and placed objects back. An object whose wall has since gone goes with it. */
function restoreDecor(spec: BuildingSpec, scene: SceneGraph): void {
  const { decor } = spec;
  if (!decor) return;
  for (const [wallId, colors] of Object.entries(decor.wallColors ?? {})) {
    const wall = scene.nodes[`wall_${wallId}`];
    if (wall) wall.slots = { ...colors };
  }
  const layer = decor.editor;
  if (!layer) return;
  for (const [id, fields] of Object.entries(layer.paint)) {
    if (scene.nodes[id]) Object.assign(scene.nodes[id]!, structuredClone(fields));
  }
  const extras = layer.nodes as Record<string, SceneNode>;
  const attached = (node: SceneNode, seen = new Set<string>()): boolean => {
    if (!node.parentId || seen.has(node.id)) return false;
    seen.add(node.id);
    if (scene.nodes[node.parentId]) return true;
    const parent = extras[node.parentId];
    return Boolean(parent) && attached(parent!, seen);
  };
  for (const id of Object.keys(extras).sort()) {
    const node = extras[id]!;
    if (!attached(node)) continue;
    scene.nodes[id] = structuredClone(node);
  }
  for (const id of Object.keys(extras).sort()) {
    const node = scene.nodes[id];
    const parent = node?.parentId ? scene.nodes[node.parentId] : undefined;
    if (!node || !parent || !STRUCTURE.has(parent.type)) continue;
    parent.children = [...((parent.children as string[] | undefined) ?? []), id];
  }
  if (layer.materials) scene.materials = structuredClone(layer.materials);
}

/** What a saved finish looks like as one colour. A plain colour needs nothing more. */
export type ColorOf = (ref: string, scene: SceneGraph) => string | undefined;
const plainColor: ColorOf = (ref) => (/^#[0-9a-f]{6}$/i.test(ref) ? ref.toLowerCase() : undefined);

const jsonCopy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

type Triple = [number, number, number];

/** Follow a node up through whatever holds it, such as a vase on a table on a wall shelf, to its level. */
function placeInLevel(node: SceneNode, scene: SceneGraph, seen = new Set<string>()): { position: Triple; rotation: Triple; levelNode: SceneNode } | null {
  if (seen.has(node.id) || !node.parentId) return null;
  seen.add(node.id);
  const parent = scene.nodes[node.parentId];
  if (!parent) return null;
  const position = (node.position as Triple | undefined) ?? [0, 0, 0];
  const rotation = (node.rotation as Triple | undefined) ?? [0, 0, 0];
  if (parent.type === 'level') return { position, rotation, levelNode: parent };
  let origin: Triple;
  let turn: number;
  let levelNode: SceneNode | undefined;
  if (parent.type === 'wall') {
    // A wall's frame runs from its start along its length, with height up and its normal out.
    const start = parent.start as [number, number];
    const end = parent.end as [number, number];
    origin = [start[0], 0, start[1]];
    turn = -Math.atan2(end[1] - start[1], end[0] - start[0]);
    levelNode = parent.parentId ? scene.nodes[parent.parentId] : undefined;
    if (levelNode?.type !== 'level') return null;
  } else {
    const above = placeInLevel(parent, scene, seen);
    if (!above) return null;
    origin = above.position;
    turn = above.rotation[1];
    levelNode = above.levelNode;
  }
  return {
    position: [origin[0] + position[0] * Math.cos(turn) + position[2] * Math.sin(turn), origin[1] + position[1], origin[2] - position[0] * Math.sin(turn) + position[2] * Math.cos(turn)],
    rotation: [rotation[0], rotation[1] + turn, rotation[2]],
    levelNode,
  };
}

/** One thing standing in the home, placed relative to its level's floor. */
function objectOf(node: SceneNode, scene: SceneGraph, spec: BuildingSpec): NonNullable<NonNullable<BuildingSpec['decor']>['objects']>[number] | null {
  const asset = node.asset as { src?: string; offset?: number[]; rotation?: number[]; scale?: number[] } | undefined;
  if (!asset?.src || !node.parentId) return null;
  const placed = placeInLevel(node, scene);
  // Only something with no level above it stays in the editor alone.
  if (!placed) return null;
  const { position, rotation, levelNode } = placed;
  const levelId = ((levelNode.metadata ?? {}) as { specId?: string }).specId;
  if (!levelId || !spec.levels.some((level) => level.levelId === levelId)) return null;
  const triple = (value: number[] | undefined, fallback: number): [number, number, number] => [round(value?.[0] ?? fallback), round(value?.[1] ?? fallback), round(value?.[2] ?? fallback)];
  return {
    objectId: node.id,
    name: typeof (node.asset as { name?: unknown }).name === 'string' ? ((node.asset as { name: string }).name) : node.id,
    levelId,
    src: asset.src,
    position: [round(position[0]), round(position[1]), round(position[2])],
    rotation: [round(rotation[0]), round(rotation[1]), round(rotation[2])],
    scale: triple(node.scale as number[] | undefined, 1),
    model: { offset: triple(asset.offset, 0), rotation: triple(asset.rotation, 0), scale: triple(asset.scale, 1) },
  };
}

/** Read paint and placed objects out of a scene. Nothing there means no decor at all. */
function decorOf(spec: BuildingSpec, scene: SceneGraph, colorOf: ColorOf): BuildingSpec['decor'] {
  const nodes: Record<string, unknown> = {};
  const paint: Record<string, Record<string, unknown>> = {};
  const wallColors: Record<string, { a?: string; b?: string }> = {};
  const objects: NonNullable<NonNullable<BuildingSpec['decor']>['objects']> = [];
  for (const id of Object.keys(scene.nodes).sort()) {
    const node = scene.nodes[id]!;
    if (!STRUCTURE.has(node.type)) {
      // A model still following the pointer is not placed yet.
      if ((node.metadata as { isTransient?: boolean } | undefined)?.isTransient || DERIVED.has(node.type)) continue;
      nodes[id] = jsonCopy(node);
      if (node.type === 'item') {
        const object = objectOf(node, scene, spec);
        if (object) objects.push(object);
      }
      continue;
    }
    const fields = Object.fromEntries(Object.entries(node).filter(([key, value]) => PAINT_FIELD.test(key) && value !== undefined));
    if (Object.keys(fields).length > 0) paint[id] = jsonCopy(fields);
    if (node.type !== 'wall') continue;
    const wallId = ((node.metadata ?? {}) as { specId?: string }).specId ?? slugOf(node.id, 'wall');
    const slots = (node.slots ?? {}) as Record<string, string | undefined>;
    const a = slots.a ? colorOf(slots.a, scene) : undefined;
    const b = slots.b ? colorOf(slots.b, scene) : undefined;
    if (a || b) wallColors[wallId] = { ...(a ? { a } : {}), ...(b ? { b } : {}) };
  }
  const materials = scene.materials as Record<string, unknown> | undefined;
  const hasMaterials = materials && Object.keys(materials).length > 0;
  if (Object.keys(nodes).length === 0 && Object.keys(paint).length === 0 && !hasMaterials) return undefined;
  return {
    ...(Object.keys(wallColors).length > 0 ? { wallColors } : {}),
    ...(objects.length > 0 ? { objects } : {}),
    editor: { nodes, paint, ...(hasMaterials ? { materials: jsonCopy(materials) } : {}) },
  };
}

/** Read an edited scene back into the spec it came from. Rooms and everything else it holds are kept. */
export function sceneToSpec(spec: BuildingSpec, scene: SceneGraph, colorOf: ColorOf = plainColor): BuildingSpec {
  const nodesOf = (parent: SceneNode, type: string) =>
    ((parent.children as string[] | undefined) ?? []).map((id) => scene.nodes[id]).filter((node): node is SceneNode => node?.type === type);

  const rest: BuildingSpec = { ...spec };
  delete rest.decor;
  const decor = decorOf(spec, scene, colorOf);
  return {
    ...rest,
    ...(decor ? { decor } : {}),
    levels: spec.levels.map((level) => {
      const levelNode = scene.nodes[`level_${level.levelId}`];
      if (!levelNode) return level;
      const before = new Map(level.walls.map((wall) => [wall.wallId, wall]));
      const openingsBefore = new Map(level.openings.map((opening) => [opening.openingId, opening]));
      const walls: Wall[] = [];
      const openings: Opening[] = [];
      for (const node of nodesOf(levelNode, 'wall')) {
        const metadata = (node.metadata ?? {}) as { specId?: string; wallType?: Wall['type'] };
        const wallId = metadata.specId ?? slugOf(node.id, 'wall');
        const start = node.start as [number, number];
        const end = node.end as [number, number];
        const old = before.get(wallId);
        walls.push({
          wallId,
          start: [round(start[0]), round(-start[1]) + 0],
          end: [round(end[0]), round(-end[1]) + 0],
          thickness: (node.thickness as number | undefined) ?? old?.thickness ?? WALL_THICKNESS_DEFAULT,
          height: (node.height as number | undefined) ?? old?.height ?? level.height ?? WALL_HEIGHT_DEFAULT,
          type: metadata.wallType ?? old?.type ?? 'interior',
        });
        for (const kind of ['door', 'window'] as const) {
          for (const child of nodesOf(node, kind)) {
            const openingId = ((child.metadata ?? {}) as { specId?: string }).specId ?? slugOf(child.id, kind);
            const old2 = openingsBefore.get(openingId);
            const position = child.position as [number, number, number];
            const width = child.width as number;
            const height = child.height as number;
            const bottom = round(position[1] - height / 2);
            const opening: Opening = { openingId, kind, wallId, offset: Math.max(0, round(position[0] - width / 2)), width, height };
            if (kind === 'door') {
              opening.swing = swingFromPascal(child);
            } else if (old2?.sillHeight !== undefined || bottom !== 0) {
              opening.sillHeight = Math.max(0, bottom);
            }
            openings.push(opening);
          }
        }
      }
      // Keep the spec's order for what it already had, so an unchanged scene is an unchanged spec.
      const order = <T>(items: T[], idOf: (item: T) => string, earlier: string[]) => {
        const rank = new Map(earlier.map((id, index) => [id, index]));
        return items
          .map((item, index) => ({ item, rank: rank.get(idOf(item)) ?? earlier.length + index }))
          .sort((a, b) => a.rank - b.rank)
          .map(({ item }) => item);
      };
      return {
        ...level,
        walls: order(walls, (wall) => wall.wallId, level.walls.map((wall) => wall.wallId)),
        openings: order(openings, (opening) => opening.openingId, level.openings.map((opening) => opening.openingId)),
      };
    }),
  };
}

/** The patch that turns one spec into another, in the order F-004 applies it. */
export function patchBetween(from: BuildingSpec, to: BuildingSpec): JsonPatchOp[] {
  const { removed, changed, added } = diffSpec(from, to);
  return [...removed, ...changed, ...added];
}

const DEBOUNCE_MS = 300;

export interface SpecBridge {
  /** Tell the bridge the editor's scene changed. Rapid changes become one commit. */
  sceneChanged(scene: SceneGraph): void;
  /** Send anything still waiting, as when the editor closes. */
  flush(): void;
  /** What the editor has edited from, once the server has accepted or replaced a spec. */
  reset(spec: BuildingSpec): void;
  current(): BuildingSpec;
}

/** F-080: turns editor changes into at most one patch per commit, 300 ms after the last change. */
export function createSpecBridge(
  spec: BuildingSpec,
  onSpecChange: (patch: JsonPatchOp[], next: BuildingSpec) => void,
  opts: { debounceMs?: number; colorOf?: ColorOf } = {},
): SpecBridge {
  let current = spec;
  let waiting: SceneGraph | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const commit = () => {
    timer = null;
    if (!waiting) return;
    const next = sceneToSpec(current, waiting, opts.colorOf);
    waiting = null;
    const patch = patchBetween(current, next);
    if (patch.length === 0) return; // Selecting or moving the view changes the scene, not the building.
    current = next;
    onSpecChange(patch, next);
  };

  return {
    sceneChanged(scene) {
      waiting = scene;
      if (timer) clearTimeout(timer);
      timer = setTimeout(commit, opts.debounceMs ?? DEBOUNCE_MS);
    },
    flush() {
      if (timer) clearTimeout(timer);
      commit();
    },
    reset(next) {
      if (timer) clearTimeout(timer);
      timer = null;
      waiting = null;
      current = next;
    },
    current: () => current,
  };
}

export interface MergeConflict {
  /** A readable place, such as `ground / wall-north / start`. */
  path: string;
  mine: unknown;
  theirs: unknown;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Merge one list of records by id: for each field, a change made in the editor wins. */
function mergeRecords<T extends Wall | Opening>(base: T[], theirs: T[], mine: T[], idOf: (item: T) => string, where: string, conflicts: MergeConflict[]): T[] {
  const baseById = new Map(base.map((item) => [idOf(item), item]));
  const mineById = new Map(mine.map((item) => [idOf(item), item]));
  const out: T[] = [];
  for (const item of theirs) {
    const id = idOf(item);
    const original = baseById.get(id);
    const edited = mineById.get(id);
    if (!edited) {
      // Removed in the editor. If it never existed in the base, it was added elsewhere, so it stays.
      if (!original) out.push(item);
      else if (!same(original, item)) conflicts.push({ path: `${where} / ${id}`, mine: null, theirs: item });
      continue;
    }
    const merged = { ...item } as Record<string, unknown>;
    for (const key of new Set([...Object.keys(item), ...Object.keys(edited)])) {
      const baseValue = original ? (original as Record<string, unknown>)[key] : undefined;
      const mineValue = (edited as Record<string, unknown>)[key];
      const theirValue = (item as Record<string, unknown>)[key];
      if (same(mineValue, baseValue)) continue;
      if (!same(theirValue, baseValue) && !same(theirValue, mineValue)) conflicts.push({ path: `${where} / ${id} / ${key}`, mine: mineValue, theirs: theirValue });
      if (mineValue === undefined) delete merged[key];
      else merged[key] = mineValue;
    }
    out.push(merged as T);
  }
  for (const item of mine) {
    const id = idOf(item);
    if (!baseById.has(id) && !out.some((kept) => idOf(kept) === id)) out.push(item);
  }
  return out;
}

/**
 * F-082: combine an editor save with changes made to the spec since the editor opened. The result is
 * the same whichever machine computes it. Where both changed a field, the editor's save wins (last write
 * per path), and the clash is listed so the person can review it.
 */
export function mergeEditorSave(base: BuildingSpec, theirs: BuildingSpec, mine: BuildingSpec): { spec: BuildingSpec; conflicts: MergeConflict[] } {
  const conflicts: MergeConflict[] = [];
  const others: BuildingSpec = { ...theirs };
  delete others.decor;
  const spec: BuildingSpec = {
    ...others,
    // Looks follow the last save: paint and placed objects cannot make a plan invalid.
    ...(mine.decor ? { decor: mine.decor } : {}),
    levels: theirs.levels.map((level) => {
      const baseLevel = base.levels.find((candidate) => candidate.levelId === level.levelId);
      const mineLevel = mine.levels.find((candidate) => candidate.levelId === level.levelId);
      if (!baseLevel || !mineLevel) return level;
      return {
        ...level,
        walls: mergeRecords(baseLevel.walls, level.walls, mineLevel.walls, (wall) => wall.wallId, `${level.levelId} / walls`, conflicts),
        openings: mergeRecords(baseLevel.openings, level.openings, mineLevel.openings, (opening) => opening.openingId, `${level.levelId} / openings`, conflicts),
      };
    }),
  };
  return { spec, conflicts };
}
