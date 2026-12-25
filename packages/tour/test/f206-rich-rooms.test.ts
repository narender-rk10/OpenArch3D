import { describe, expect, it } from 'vitest';
import { codeProblems, ROOM_SYSTEM, roomPrompt, type RoomBrief } from '../src/scene-code/contract.js';
import { runSceneCode, type SceneBuild } from '../src/scene-code/run.js';

/** A living room of 6.4 by 4.4 m, furnished from every piece the kit has, as a model would write it. */
const LIVING = `
function build({ THREE, kit, seed }) {
  const scene = new THREE.Group();
  const outline = [[0.1, -0.1], [6.45, -0.1], [6.45, -4.45], [0.1, -4.45]];
  scene.add(kit.extrude(outline, 0.01, 'marble', { y: 0 }));
  scene.add(kit.fluted({ at: [3.2, 0, -4.42], width: 3, height: 2.6, finish: 'walnut' }));
  scene.add(kit.cabinet({ at: [3.2, 0, -4.2], width: 2.2, height: 0.35, depth: 0.4, float: 0.3, finish: 'travertine' }));
  scene.add(kit.tv({ at: [3.2, 0, -4.38], inches: 75 }));
  scene.add(kit.rug({ at: [3.2, 0, -2.2], width: 3, depth: 2.2 }));
  scene.add(kit.sofa({ at: [3.2, 0, -1.0], rotY: Math.PI, width: 2.8, fabric: 'boucle', corner: 'left' }));
  scene.add(kit.table({ at: [3.2, 0, -2.3], shape: 'round', width: 1, height: 0.4, top: 'travertine' }));
  scene.add(kit.armchair({ at: [1.2, 0, -2.4], rotY: Math.PI / 2, fabric: 'velvet' }));
  scene.add(kit.armchair({ at: [5.2, 0, -2.4], rotY: -Math.PI / 2, fabric: 'velvet', style: 'club' }));
  scene.add(kit.chandelier({ at: [3.2, 0, -2.3], ceiling: 2.7, light: true }));
  scene.add(kit.floorLamp({ at: [0.6, 0, -0.6], arc: true, light: true }));
  scene.add(kit.shelves({ at: [6.2, 0, -2.2], rotY: -Math.PI / 2, width: 1.2 }));
  scene.add(kit.plant({ at: [0.5, 0, -4.0], kind: 'fig', height: 1.8 }));
  scene.add(kit.plant({ at: [6.0, 0, -0.5], kind: 'snake' }));
  scene.add(kit.curtain({ at: [4.5, 0, -0.18], width: 2.4, height: 2.6, sheer: true }));
  scene.add(kit.artwork({ at: [0.12, 0, -2.4], rotY: Math.PI / 2 }));
  scene.add(kit.cove(outline, { ceiling: 2.7 }));
  scene.add(kit.chair({ at: [1, 0, -3.6], height: 0.7 }), kit.bed({ at: [9, 0, -7] }), kit.wardrobe({ at: [9, 0, -8.6] }), kit.kitchen({ at: [8, 0, -0.2], rotY: Math.PI, island: true }), kit.bath('vanity', { at: [5, 0, -8.6] }));
  return { scene };
}`;
const buildOf = (code: string) => new Function(`${code}\nreturn build;`)() as SceneBuild;

describe('F-206 rooms furnished in code', () => {
  const run = runSceneCode(buildOf(LIVING), 7);

  it('builds every piece of the furniture kit, within a room’s budget, with nothing left floating', () => {
    expect(codeProblems(LIVING)).toEqual([]);
    expect(run.problems).toEqual([]);
    expect(run.stats.triangles).toBeLessThan(600_000);
    expect(run.stats.lights).toBeLessThanOrEqual(4);
    // Each piece names itself, so a check can say which one is wrong.
    const names = new Set<string>();
    run.root.traverse((o) => names.add(o.name));
    for (const piece of ['sofa', 'armchair', 'table', 'bed', 'wardrobe', 'shelves', 'rug', 'curtain', 'plant', 'chandelier', 'artwork', 'kitchen', 'cove', 'fluted']) expect(names.has(piece), piece).toBe(true);
  });

  it('stops a walker at the sofa, but not at the rug, the curtains or the lights overhead', () => {
    const at = (x: number, y: number) => run.colliders.some((b) => Math.abs(x - b.x) < b.halfLength + 0.05 && Math.abs(y - b.y) < b.halfThickness + 0.05 && b.zMax > 0.25);
    expect(at(3.2, 1.0)).toBe(true);
    // The rug, the cove and the chandelier make no box a walker could bump into below head height.
    expect(run.colliders.some((b) => b.zMax < 0.05 && b.halfLength > 1.2)).toBe(false);
  });

  it('tells the room’s writer its outline, heights and openings, and the furniture it has', () => {
    const room: RoomBrief = { roomId: 'living', label: 'Living', type: 'living', outline: [[0.1, -0.1], [6.45, -0.1], [6.45, -4.45], [0.1, -4.45]], floorY: 0, ceilingY: 2.7, openings: [{ kind: 'window', from: [3.4, 0], to: [5.6, 0], sill: 0.9, head: 2.3 }] };
    const text = roomPrompt(room, 'Luxury contemporary Indian');
    expect(text).toMatch(/Luxury contemporary Indian/);
    expect(text).toMatch(/window from \[3.4,0\] to \[5.6,0\], 0.9 to 2.3 m up/);
    for (const call of ['kit.sofa', 'kit.bed', 'kit.kitchen', 'kit.chandelier', 'kit.cove']) expect(ROOM_SYSTEM).toContain(call);
  });
});

describe('F-206 the code check reads three.js as three.js', () => {
  it('lets a scene use an object’s parent, but not the page’s', () => {
    const ok = `function build({ THREE, kit }) { const scene = new THREE.Group(); const m = new THREE.Mesh(); scene.add(m); m.parent.add(new THREE.Group()); const b = { top: 1 }; b.top.toFixed(); return { scene }; }`;
    expect(codeProblems(ok)).toEqual([]);
    for (const bad of ['parent.document', 'top.location.href', 'self.fetch', 'window.x', 'location.reload()'])
      expect(codeProblems(`function build({ THREE }) { ${bad}; return { scene: new THREE.Group() }; }`).length, bad).toBeGreaterThan(0);
  });
});

describe('F-206 what hangs on a room’s walls', () => {
  const outline: [number, number][] = [[0, 0], [5, 0], [5, -4], [0, -4]];
  const room = (extra: string) => `function build({ THREE, kit }) {
  const scene = new THREE.Group();
  scene.add(kit.extrude(${JSON.stringify(outline)}, 0.01, 'oak', { y: 0 }));
  const art = new THREE.Mesh(new THREE.BoxGeometry(1, 0.7, 0.04), new THREE.MeshStandardMaterial());
  art.position.set(2.5, 1.6, -0.03);
  scene.add(art);
  ${extra}
  return { scene };
}`;
  it('takes art on a wall as hung, but still finds a part floating in the middle of the room', async () => {
    const { withWalls } = await import('../src/scene-code/contract.js');
    const hung = runSceneCode(buildOf(withWalls(room(''), { outline, floorY: 0 })), 3);
    expect(hung.problems.join(' ')).not.toMatch(/float/);
    expect(codeProblems(withWalls(room(''), { outline, floorY: 0 }))).toEqual([]);
    const loose = runSceneCode(buildOf(withWalls(room("const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.2), new THREE.MeshStandardMaterial()); lamp.position.set(2.5, 1.2, -2); scene.add(lamp);"), { outline, floorY: 0 })), 3);
    expect(loose.problems.join(' ')).toMatch(/float/);
  });
});
