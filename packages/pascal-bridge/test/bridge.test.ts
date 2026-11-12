import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compilePlan } from '@openarch3d/compiler-2d';
import { checkEdited } from '@openarch3d/solver';
import { applyOps, applySpec, diffSpec, buildingSpec, parseBuilding, parseSpec, type BuildingSpec } from '@openarch3d/spec';
import { lintPlan } from '@openarch3d/validate';
import { describe, expect, it, vi } from 'vitest';
import { createSpecBridge, mergeEditorSave, patchBetween, sceneToSpec, specToScene, type SceneGraph } from '../src/index.js';

const load = (name: string): BuildingSpec => buildingSpec(parseSpec(JSON.parse(readFileSync(join('examples', name, 'spec.json'), 'utf8'))));
const FIXTURES = readdirSync('examples', { withFileTypes: true }).filter((entry) => entry.isDirectory() && existsSync(`examples/${entry.name}/expected`)).map((entry) => entry.name);

/** Move one wall end in a scene, as dragging it in the editor would. */
function moveWall(scene: SceneGraph, id: string, dx: number): SceneGraph {
  const next = structuredClone(scene);
  const wall = next.nodes[id]!;
  wall.start = [(wall.start as number[])[0]! + dx, (wall.start as number[])[1]!];
  wall.end = [(wall.end as number[])[0]! + dx, (wall.end as number[])[1]!];
  return next;
}

describe('F-080 scene translation', () => {
  it.each(FIXTURES)('%s comes back unchanged when nothing was edited', (name) => {
    const spec = load(name);
    expect(sceneToSpec(spec, specToScene(spec))).toEqual(spec);
    expect(patchBetween(spec, sceneToSpec(spec, specToScene(spec)))).toEqual([]);
  });

  it('flips north into Pascal\'s coordinates and stores openings along their wall', () => {
    const spec = load('03-2br-90m2');
    const scene = specToScene(spec);
    const wall = spec.levels[0]!.walls[0]!;
    expect(scene.nodes[`wall_${wall.wallId}`]).toMatchObject({ start: [wall.start[0], -wall.start[1]], end: [wall.end[0], -wall.end[1]] });
    const opening = spec.levels[0]!.openings.find((candidate) => candidate.kind === 'door')!;
    expect(scene.nodes[`door_${opening.openingId}`]).toMatchObject({ position: [opening.offset + opening.width / 2, opening.height / 2, 0] });
  });

  it('links parents and children both ways', () => {
    const scene = specToScene(load('04-duplex-180m2'));
    for (const node of Object.values(scene.nodes)) {
      for (const child of (node.children as string[] | undefined) ?? []) expect(scene.nodes[child]!.parentId).toBe(node.id);
      if (node.parentId) expect(scene.nodes[node.parentId]!.children).toContain(node.id);
    }
    expect(scene.rootNodeIds).toHaveLength(1);
  });

  it('gives a wall drawn in the editor a valid id and a default kind', () => {
    const spec = load('02-1br-55m2');
    const scene = structuredClone(specToScene(spec));
    const level = scene.nodes[`level_${spec.levels[0]!.levelId}`]!;
    scene.nodes.wall_Ab3X = { id: 'wall_Ab3X', type: 'wall', parentId: level.id, start: [1, -1], end: [2, -1], children: [] };
    level.children = [...(level.children as string[]), 'wall_Ab3X'];
    const wall = sceneToSpec(spec, scene).levels[0]!.walls.at(-1)!;
    expect(wall.wallId).toBe('ab3-x');
    expect(wall).toMatchObject({ type: 'interior', start: [1, 1], end: [2, 1] });
  });

  it('keeps whatever else was drawn in the editor apart from the building', () => {
    const spec = load('02-1br-55m2');
    const scene = structuredClone(specToScene(spec));
    const level = scene.nodes[`level_${spec.levels[0]!.levelId}`]!;
    scene.nodes.item_sofa = { id: 'item_sofa', type: 'item', parentId: level.id };
    level.children = [...(level.children as string[]), 'item_sofa'];
    const { decor, ...building } = sceneToSpec(spec, scene);
    expect(building).toEqual(spec);
    expect(Object.keys(decor!.editor!.nodes)).toEqual(['item_sofa']);
  });

  it('a removed door leaves the spec', () => {
    const spec = load('02-1br-55m2');
    const door = spec.levels[0]!.openings.find((opening) => opening.kind === 'door')!;
    const scene = structuredClone(specToScene(spec));
    const wall = scene.nodes[`wall_${door.wallId}`]!;
    wall.children = (wall.children as string[]).filter((id) => id !== `door_${door.openingId}`);
    expect(sceneToSpec(spec, scene).levels[0]!.openings.map((opening) => opening.openingId)).not.toContain(door.openingId);
  });
});

describe('F-080 bridge', () => {
  it('editing a wall emits exactly one patch per commit, however many changes led to it', async () => {
    vi.useFakeTimers();
    try {
      const spec = load('03-2br-90m2');
      const scene = specToScene(spec);
      const id = `wall_${spec.levels[0]!.walls[0]!.wallId}`;
      const onChange = vi.fn();
      const bridge = createSpecBridge(spec, onChange);
      for (let step = 1; step <= 5; step++) {
        bridge.sceneChanged(moveWall(scene, id, step * 0.01));
        await vi.advanceTimersByTimeAsync(100);
      }
      expect(onChange).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(300);
      expect(onChange).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the patch round-trips through F-004', () => {
    const spec = load('03-2br-90m2');
    const id = `wall_${spec.levels[0]!.walls[0]!.wallId}`;
    let received: { patch: Parameters<typeof applyOps>[1]; next: BuildingSpec } | undefined;
    const bridge = createSpecBridge(spec, (patch, next) => {
      received = { patch, next };
    });
    bridge.sceneChanged(moveWall(specToScene(spec), id, 0.1));
    bridge.flush();
    expect(applyOps(spec, received!.patch)).toEqual(received!.next);
    expect(applySpec(diffSpec(spec, received!.next), spec)).toEqual(received!.next);
  });

  it('emits nothing when only the view or selection changed', () => {
    const spec = load('03-2br-90m2');
    const onChange = vi.fn();
    const bridge = createSpecBridge(spec, onChange);
    bridge.sceneChanged(specToScene(spec));
    bridge.flush();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('the next patch is measured from the last commit', () => {
    const spec = load('03-2br-90m2');
    const id = `wall_${spec.levels[0]!.walls[0]!.wallId}`;
    const patches: unknown[][] = [];
    const bridge = createSpecBridge(spec, (patch) => patches.push(patch));
    const scene = specToScene(spec);
    bridge.sceneChanged(moveWall(scene, id, 0.1));
    bridge.flush();
    bridge.sceneChanged(moveWall(scene, id, 0.1));
    bridge.flush();
    expect(patches).toHaveLength(1);
  });
});

/** Slide an inner wall and everything that joins it, by editing the spec as the editor would. */
function sized(spec: BuildingSpec, levelIndex: number, openingId: string, width: number): BuildingSpec {
  const next = structuredClone(spec);
  next.levels[levelIndex]!.openings.find((opening) => opening.openingId === openingId)!.width = width;
  return next;
}

describe('F-082 sync', () => {
  it('an edit in the editor updates the spec, recompiles and lints clean', () => {
    const spec = load('03-2br-90m2');
    const opening = spec.levels[0]!.openings.find((candidate) => candidate.kind === 'window')!;
    const scene = structuredClone(specToScene(spec));
    (scene.nodes[`window_${opening.openingId}`]!.width as number) = opening.width - 0.1;
    scene.nodes[`window_${opening.openingId}`]!.width = opening.width - 0.1;
    const edited = sceneToSpec(spec, scene);
    expect(edited.levels[0]!.openings.find((candidate) => candidate.openingId === opening.openingId)!.width).toBeCloseTo(opening.width - 0.1);
    expect(lintPlan(compilePlan(edited), edited).passed).toBe(true);
  });

  it('a concurrent spec edit and an editor save produce a valid merged spec with both changes', () => {
    const base = load('03-2br-90m2');
    const [first, second] = base.levels[0]!.openings.filter((opening) => opening.kind === 'window');
    const theirs = sized(base, 0, first!.openingId, first!.width - 0.1);
    const mine = sized(base, 0, second!.openingId, second!.width - 0.1);
    const { spec, conflicts } = mergeEditorSave(base, theirs, mine);
    expect(conflicts).toEqual([]);
    const widths = new Map(spec.levels[0]!.openings.map((opening) => [opening.openingId, opening.width]));
    expect(widths.get(first!.openingId)).toBeCloseTo(first!.width - 0.1);
    expect(widths.get(second!.openingId)).toBeCloseTo(second!.width - 0.1);
    expect(checkEdited(spec).lint.passed).toBe(true);
  });

  it('when both change one field, the editor\'s save wins and the clash is listed', () => {
    const base = load('03-2br-90m2');
    const window = base.levels[0]!.openings.find((opening) => opening.kind === 'window')!;
    const theirs = sized(base, 0, window.openingId, window.width - 0.2);
    const mine = sized(base, 0, window.openingId, window.width - 0.1);
    const { spec, conflicts } = mergeEditorSave(base, theirs, mine);
    expect(spec.levels[0]!.openings.find((opening) => opening.openingId === window.openingId)!.width).toBeCloseTo(window.width - 0.1);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.path).toContain(`${window.openingId} / width`);
  });

  it('gives the same answer every time', () => {
    const base = load('03-2br-90m2');
    const window = base.levels[0]!.openings.find((opening) => opening.kind === 'window')!;
    const theirs = sized(base, 0, window.openingId, 1);
    const mine = sized(base, 0, window.openingId, 1.1);
    expect(JSON.stringify(mergeEditorSave(base, theirs, mine))).toBe(JSON.stringify(mergeEditorSave(base, theirs, mine)));
  });

  it('keeps what was added elsewhere, keeps what the editor added, and honours its removals', () => {
    const base = load('02-1br-55m2');
    const wall = base.levels[0]!.walls[0]!;
    const theirs = structuredClone(base);
    theirs.levels[0]!.openings.push({ openingId: 'added-elsewhere', kind: 'window', wallId: wall.wallId, offset: 0.1, width: 0.5, height: 1, sillHeight: 1 });
    const mine = structuredClone(base);
    mine.levels[0]!.openings.push({ openingId: 'added-here', kind: 'window', wallId: wall.wallId, offset: 1, width: 0.5, height: 1, sillHeight: 1 });
    const gone = base.levels[0]!.openings[0]!.openingId;
    mine.levels[0]!.openings = mine.levels[0]!.openings.filter((opening) => opening.openingId !== gone);
    const ids = mergeEditorSave(base, theirs, mine).spec.levels[0]!.openings.map((opening) => opening.openingId);
    expect(ids).toEqual(expect.arrayContaining(['added-elsewhere', 'added-here']));
    expect(ids).not.toContain(gone);
  });

  it('flags a removal in the editor of something changed elsewhere', () => {
    const base = load('02-1br-55m2');
    const window = base.levels[0]!.openings.find((opening) => opening.kind === 'window')!;
    const theirs = sized(base, 0, window.openingId, window.width - 0.1);
    const mine = structuredClone(base);
    mine.levels[0]!.openings = mine.levels[0]!.openings.filter((opening) => opening.openingId !== window.openingId);
    const { conflicts } = mergeEditorSave(base, theirs, mine);
    expect(conflicts[0]!.path).toContain(window.openingId);
  });
});

describe('paint and placed objects', () => {
  const spec = load('03-2br-90m2');
  const walls = spec.levels[0]!.walls;
  const item = (id: string, parentId: string, position: number[]) => ({
    id,
    type: 'item',
    parentId,
    position,
    rotation: [0, 0.5, 0],
    scale: [1, 1, 1],
    children: [],
    asset: { name: 'Cat', src: 'https://example.test/api/objects/abc-cat.glb', offset: [0, 0.1, 0], rotation: [0, 0, 0], scale: [2, 2, 2] },
  });
  const decorated = () => {
    const scene = specToScene(spec);
    const levelId = `level_${spec.levels[0]!.levelId}`;
    scene.nodes.item_cat = item('item_cat', levelId, [1, 0, -2]) as never;
    (scene.nodes[levelId]!.children as string[]).push('item_cat');
    scene.nodes[`wall_${walls[0]!.wallId}`]!.slots = { a: '#112233' };
    return scene;
  };

  it('saves them, and an unchanged reopen saves nothing more', () => {
    const next = sceneToSpec(spec, decorated());
    expect(next.decor?.wallColors).toEqual({ [walls[0]!.wallId]: { a: '#112233' } });
    expect(next.decor?.objects).toEqual([
      { objectId: 'item_cat', name: 'Cat', levelId: spec.levels[0]!.levelId, src: 'https://example.test/api/objects/abc-cat.glb', position: [1, 0, -2], rotation: [0, 0.5, 0], scale: [1, 1, 1], model: { offset: [0, 0.1, 0], rotation: [0, 0, 0], scale: [2, 2, 2] } },
    ]);
    expect(next.levels).toEqual(spec.levels);
    const reopened = specToScene(next);
    expect(reopened.nodes.item_cat).toBeDefined();
    expect(reopened.nodes[`level_${spec.levels[0]!.levelId}`]!.children).toContain('item_cat');
    expect(reopened.nodes[`wall_${walls[0]!.wallId}`]!.slots).toEqual({ a: '#112233' });
    expect(patchBetween(next, sceneToSpec(next, reopened))).toEqual([]);
  });

  it('passes the full spec checks', () => {
    expect(() => checkEdited(sceneToSpec(spec, decorated()), spec)).not.toThrow();
  });

  it('places an object hung on a wall in the home\'s coordinates', () => {
    const scene = specToScene(spec);
    const wallNode = scene.nodes[`wall_${walls[0]!.wallId}`]!;
    scene.nodes.item_art = item('item_art', wallNode.id, [1, 1.5, 0.1]) as never;
    (wallNode.children as string[]).push('item_art');
    const object = sceneToSpec(spec, scene).decor!.objects![0]!;
    const [sx, sz] = wallNode.start as [number, number];
    const [ex, ez] = wallNode.end as [number, number];
    const length = Math.hypot(ex - sx, ez - sz);
    const [cos, sin] = [(ex - sx) / length, (ez - sz) / length];
    expect(object.position[0]).toBeCloseTo(sx + cos - 0.1 * sin, 2);
    expect(object.position[1]).toBeCloseTo(1.5, 2);
    expect(object.position[2]).toBeCloseTo(sz + sin + 0.1 * cos, 2);
  });

  it('places an object resting on another one, following what holds it', () => {
    const scene = decorated();
    const table = scene.nodes.item_cat!;
    table.rotation = [0, Math.PI / 2, 0];
    scene.nodes.item_vase = item('item_vase', 'item_cat', [1, 0.7, 0]) as never;
    (table.children as string[]).push('item_vase');
    const objects = sceneToSpec(spec, scene).decor!.objects!;
    const vase = objects.find((object) => object.objectId === 'item_vase')!;
    expect(objects).toHaveLength(2);
    expect(vase.position[0]).toBeCloseTo(1, 2);
    expect(vase.position[1]).toBeCloseTo(0.7, 2);
    expect(vase.position[2]).toBeCloseTo(-3, 2);
    expect(vase.rotation[1]).toBeCloseTo(0.5 + Math.PI / 2, 2);
  });

  it('keeps every object on a level when another is added', () => {
    const first = sceneToSpec(spec, decorated());
    const scene = specToScene(first);
    const levelId = `level_${spec.levels[0]!.levelId}`;
    scene.nodes.item_a = item('item_a', levelId, [3, 0, -3]) as never;
    (scene.nodes[levelId]!.children as string[]).push('item_a');
    const second = sceneToSpec(first, scene);
    const saved = applyOps(first, patchBetween(first, second));
    expect(saved.decor!.objects!.map((object) => object.objectId)).toEqual(['item_a', 'item_cat']);
    expect(saved).toEqual(second);
  });

  it('drops an object whose wall has gone, and keeps the rest', () => {
    const scene = decorated();
    scene.nodes.item_lost = { ...item('item_lost', 'wall_gone', [0, 0, 0]) } as never;
    const reopened = specToScene(sceneToSpec(spec, scene));
    expect(reopened.nodes.item_lost).toBeUndefined();
    expect(reopened.nodes.item_cat).toBeDefined();
  });

  it('does not save a model still following the pointer', () => {
    const scene = specToScene(spec);
    const levelId = `level_${spec.levels[0]!.levelId}`;
    scene.nodes.item_draft = { ...item('item_draft', levelId, [0, 0, 0]), metadata: { isTransient: true } } as never;
    expect(sceneToSpec(spec, scene).decor).toBeUndefined();
  });

  it('keeps the last saved looks when the plan also changed elsewhere', () => {
    const mine = sceneToSpec(spec, decorated());
    const theirs = structuredClone(spec);
    theirs.metadata.brief = 'Changed by the assistant';
    const merged = mergeEditorSave(spec, theirs, mine);
    expect(merged.conflicts).toEqual([]);
    expect(merged.spec.decor).toEqual(mine.decor);
    expect(merged.spec.metadata.brief).toBe('Changed by the assistant');
  });

  it('refuses a model from an unknown address', () => {
    const next = sceneToSpec(spec, decorated());
    next.decor!.objects![0]!.src = 'https://evil.test/track.glb';
    expect(() => parseBuilding(next)).toThrow();
  });
});
