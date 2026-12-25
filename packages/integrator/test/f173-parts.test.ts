import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkDistrict, partTree, polygonWithin, validateSpec, type Part, type PartTree, type ProjectSpec } from '@openarch3d/spec';
import { describeParts, findSpot, integrate, settle } from '../src/index.js';

const example = (name: string): ProjectSpec => JSON.parse(readFileSync(join(__dirname, `../../../examples/${name}/spec.json`), 'utf8'));

/** Every part inside this one, at any depth. */
const innerParts = (tree: PartTree, id: string): Part[] => tree.parts[id]!.parts.flatMap((inner) => [tree.parts[inner]!, ...innerParts(tree, inner)]);
/** A part and every part it is inside, outermost first. */
const outerChain = (tree: PartTree, id: string): Part[] => {
  const part = tree.parts[id]!;
  return part.outer ? [...outerChain(tree, part.outer), part] : [part];
};

/** The township with the two-bedroom home added to it, on no plot, as after designing a home in a mapped place. */
function homeInTownship(): ProjectSpec {
  const town = example('07-township');
  const home = example('03-2br-90m2');
  return { ...town, buildings: home.buildings };
}

describe('F-173 parts: outer and inner', () => {
  it('a single home is its own outermost part, holding its floor, its unit and the unit’s rooms', () => {
    const project = example('03-2br-90m2');
    const tree = partTree(project);
    expect(tree.root).toBe('building:main');
    const root = tree.parts[tree.root]!;
    expect(root.outer).toBeNull();
    const inner = innerParts(tree, tree.root);
    expect(inner.filter((p) => p.kind === 'floor')).toHaveLength(1);
    expect(inner.filter((p) => p.kind === 'unit')).toHaveLength(1);
    const rooms = inner.filter((p) => p.kind === 'room');
    expect(rooms).toHaveLength(project.buildings[0]!.program.rooms.length);
    // Every room of a home's one unit is inside that unit.
    for (const room of rooms) expect(tree.parts[room.outer!]!.kind).toBe('unit');
  });

  it('a tower holds its floors, and a typical floor is named for the storeys it stands for', () => {
    const tree = partTree(example('06-tower-20-storeys'));
    const floors = tree.parts[tree.root]!.parts.map((id) => tree.parts[id]!).filter((p) => p.kind === 'floor');
    expect(floors).toHaveLength(2);
    expect(floors.some((f) => /storeys \d+–\d+/.test(f.name))).toBe(true);
    expect(tree.parts[tree.root]!.top).toBeGreaterThan(50);
  });

  it('an area is outermost: plots in it, the designed building on its plot, rooms deepest', () => {
    const tree = partTree(example('08-township-tower'));
    expect(tree.root).toBe('area');
    expect(tree.parts.area!.scale).toBe('neighbourhood');
    const building = tree.parts['building:tower']!;
    expect(tree.parts[building.outer!]!.kind).toBe('plot');
    const room = Object.values(tree.parts).find((p) => p.kind === 'room')!;
    expect(outerChain(tree, room.id).map((p) => p.kind).slice(0, 3)).toEqual(['area', 'plot', 'building']);
    // The building's outline is placed by its origin, inside its plot.
    expect(polygonWithin(building.outline!, tree.parts[building.outer!]!.outline!)).toBe(true);
  });

  it('a project with an area of any size names it by that size', () => {
    const town = example('07-township');
    const city = { ...town, district: { ...town.district!, scale: 'city' as const, name: 'Mumbai' } };
    expect(validateSpec(city).ok).toBe(true);
    expect(describeParts(city)).toMatch(/^The outermost part is a city, "Mumbai"/);
    expect(integrate(city).entries[0]!.label).toBe('City');
  });

  it('several buildings with no area round them stand on their site', () => {
    const home = example('03-2br-90m2');
    const second = { ...home.buildings[0]!, buildingId: 'annexe', name: 'Annexe', origin: [20, 0] as [number, number] };
    const tree = partTree({ ...home, buildings: [home.buildings[0]!, second] });
    expect(tree.root).toBe('area');
    expect(tree.parts.area!.scale).toBe('site');
    expect(tree.parts.area!.parts).toEqual(['building:main', 'building:annexe']);
  });

  it('the integrator says when a building stands in an area on no plot', () => {
    const { issues } = integrate(homeInTownship());
    expect(issues.map((i) => i.code)).toContain('FIT_NO_PLOT');
    expect(describeParts(homeInTownship())).toMatch(/on no plot/);
  });

  it('settling gives that building a clear plot of its own, so the area and the home are one place', () => {
    const before = homeInTownship();
    const { project, placed, unplaced } = settle(before);
    expect(unplaced).toEqual([]);
    expect(placed).toHaveLength(1);
    expect(checkDistrict(project)).toEqual([]);
    expect(validateSpec(project).ok).toBe(true);
    const tree = partTree(project);
    const building = tree.parts['building:main']!;
    const plot = tree.parts[building.outer!]!;
    expect(plot.kind).toBe('plot');
    expect(polygonWithin(building.outline!, plot.outline!)).toBe(true);
    expect(integrate(project).issues).toEqual([]);
    // Settling again changes nothing.
    expect(settle(project).project).toBe(project);
  });

  it('in a city with no empty land, the fewest existing buildings give way', () => {
    const town = example('07-township');
    const boundary = town.district!.boundary;
    const xs = boundary.map((p) => p[0]);
    const ys = boundary.map((p) => p[1]);
    // Cover the open land between the plots with one existing building after another.
    const existing = [];
    for (let x = Math.min(...xs); x < Math.max(...xs); x += 25) {
      for (let y = Math.min(...ys); y < Math.max(...ys); y += 25) {
        existing.push({ outline: [[x + 1, y + 1], [x + 24, y + 1], [x + 24, y + 24], [x + 1, y + 24]] as [number, number][], height: 12 });
      }
    }
    const area = { ...town.district!, roads: [], rails: [], parcels: [], context: { source: 'test', buildings: existing, areas: [], labels: [] } };
    const spot = findSpot(area, 16, 16)!;
    expect(spot).not.toBeNull();
    expect(spot.replaces.length).toBeGreaterThan(0);
    expect(spot.replaces.length).toBeLessThanOrEqual(4);
  });

  it('a building with no walls yet waits for its plan', () => {
    const before = homeInTownship();
    const bare = { ...before, buildings: [{ ...before.buildings[0]!, levels: before.buildings[0]!.levels.map((l) => ({ ...l, walls: [], rooms: [] })) }] };
    expect(settle(bare).unplaced[0]!.reason).toMatch(/no walls/);
  });
});

describe('F-173 one model of the whole project', () => {
  it('puts the area and each building in one scene, the building moved to where it stands', async () => {
    const { assembleScene } = await import('../src/index.js');
    const project = example('08-township-tower');
    const tower = project.buildings[0]!;
    const own = { specId: project.specId, nodes: [{ id: 'wall:a', group: 'walls' as const, levelId: 'l0', material: 'm', mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }, translation: [1, 2, 3] as [number, number, number], rotationY: 0, specRef: 'wall:a' }], materials: {}, layouts: [] };
    const { scene, parts } = assembleScene(project, () => own);
    expect(parts).toEqual([{ partId: 'area' }, { partId: 'building:tower' }]);
    const placed = scene.nodes.find((n) => n.id === 'building:tower/wall:a')!;
    // glTF axes: east is +x and north is -z.
    expect(placed.translation).toEqual([1 + tower.origin[0], 2, 3 - tower.origin[1]]);
    expect(scene.nodes.some((n) => n.id.startsWith('area/'))).toBe(true);
    expect(new Set(scene.nodes.map((n) => n.id)).size).toBe(scene.nodes.length);
  });

  it('a building that cannot be made is left out and said so, and the rest still shows', async () => {
    const { assembleScene } = await import('../src/index.js');
    const { scene, parts } = assembleScene(example('08-township-tower'), () => {
      throw new Error('its plan does not solve');
    });
    expect(parts[1]).toEqual({ partId: 'building:tower', missing: 'its plan does not solve' });
    expect(scene.nodes.length).toBeGreaterThan(0);
  });
});

describe('F-174 detail levels', () => {
  it('keeps the big things coarse and cuts the small ones into squares, losing no triangle', async () => {
    const { assembleScene, splitDetail } = await import('../src/index.js');
    const whole = assembleScene(example('08-township-tower'), () => null).scene;
    const { coarse, tiles } = splitDetail(whole, 100);
    const triangles = (nodes: { mesh: { indices: number[] } }[]) => nodes.reduce((n, node) => n + node.mesh.indices.length / 3, 0);
    expect(triangles(coarse.nodes) + tiles.reduce((n, t) => n + triangles(t.scene.nodes), 0)).toBe(triangles(whole.nodes));
    expect(tiles.length).toBeGreaterThan(1);
    // Sleepers, markings and trees are detail; roads and ground are not.
    expect(coarse.nodes.some((n) => n.material === 'road-marking' || n.material === 'foliage')).toBe(false);
    expect(coarse.nodes.some((n) => n.material === 'asphalt')).toBe(true);
    // Every triangle of a square has its middle inside that square.
    for (const tile of tiles) {
      for (const node of tile.scene.nodes) {
        const { positions, indices } = node.mesh;
        for (let t = 0; t < indices.length; t += 3) {
          const x = (positions[indices[t]! * 3]! + positions[indices[t + 1]! * 3]! + positions[indices[t + 2]! * 3]!) / 3 + node.translation[0];
          expect(Math.abs(x - tile.center[0])).toBeLessThanOrEqual(tile.half + 1e-6);
        }
      }
    }
  });
});
