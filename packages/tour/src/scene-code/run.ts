/**
 * F-188: run a written scene's `build` with the kit, and measure what it made: its size and cost
 * against the budget, what stops a walker (one box per solid part, turned with it), and where a
 * walk starts. The same code and seed make the same scene, so the server's check run and the
 * walkthrough agree.
 */
import * as THREE from 'three';
import type { ColliderBox } from '@openarch3d/compiler-3d/colliders';
import { SCENE_BUDGET, type RoomBrief, type SceneStats } from './contract.js';
import { layFinishes } from './finish.js';
import { createKit } from './kit.js';

export type SceneBuild = (args: { THREE: typeof THREE; kit: ReturnType<typeof createKit>; seed: number; room?: Pick<RoomBrief, 'outline' | 'floorY' | 'ceilingY' | 'openings'> }) => unknown;

export interface SceneRun {
  root: THREE.Object3D;
  /** Moves the scene on, for one that moves. Errors in it stop it, not the walkthrough. */
  update: ((dt: number, t: number) => void) | null;
  stats: SceneStats;
  /** In plan metres (x east, y north). */
  colliders: ColliderBox[];
  /** Where to start walking, in plan metres, and the way to face. */
  spawn: { x: number; y: number; yaw: number };
  /** Ground a walker may cross, as one outline in plan metres. */
  bounds: [number, number][];
  /** What is over budget or wrong; empty when the scene may be shown. */
  problems: string[];
}

const MOST_COLLIDERS = 4000;
/** Parts this far apart still touch; anything higher off everything else floats. */
const TOUCH = 0.03;
const MOST_FLOAT_CHECKS = 3000;

/**
 * Parts that hang in the air with nothing under or beside them: a mistake in placing, as when a roof
 * is set a storey too high. A part marked `userData.floats` (a bird, a cloud, a hanging sign) is meant to.
 */
function floatingParts(root: THREE.Object3D): string[] {
  const boxes: { box: THREE.Box3; name: string; floats: boolean }[] = [];
  const part = new THREE.Box3();
  const instance = new THREE.Matrix4();
  const world = new THREE.Matrix4();
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || mesh.name === 'horizon' || boxes.length >= MOST_FLOAT_CHECKS) return;
    let floats = false;
    for (let up: THREE.Object3D | null = mesh; up; up = up.parent) if (up.userData.floats || up.userData.solid === false) floats = true;
    const geometry = mesh.geometry;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const many = mesh as unknown as THREE.InstancedMesh;
    if (many.isInstancedMesh) {
      for (let i = 0; i < many.count && boxes.length < MOST_FLOAT_CHECKS; i++) {
        many.getMatrixAt(i, instance);
        boxes.push({ box: geometry.boundingBox!.clone().applyMatrix4(world.multiplyMatrices(many.matrixWorld, instance)), name: mesh.name || 'a repeated part', floats });
      }
    } else boxes.push({ box: part.copy(geometry.boundingBox!).applyMatrix4(mesh.matrixWorld).clone(), name: mesh.name || (mesh.material as THREE.Material).name || 'a part', floats });
  });
  const ground = Math.min(0, ...boxes.map((b) => b.box.min.y));
  const grown = new THREE.Box3();
  const found: string[] = [];
  for (const [i, { box, name, floats }] of boxes.entries()) {
    if (floats || box.isEmpty() || box.min.y <= ground + TOUCH) continue;
    grown.copy(box).expandByScalar(TOUCH);
    const touches = boxes.some((other, j) => j !== i && !other.box.isEmpty() && grown.intersectsBox(other.box));
    if (!touches) {
      const c = box.getCenter(new THREE.Vector3());
      found.push(`${name} at (${c.x.toFixed(1)}, ${box.min.y.toFixed(1)}, ${c.z.toFixed(1)})`);
    }
  }
  return found;
}

/** Call `build` with Math.random seeded, so code that forgot kit.random is still repeatable. */
function withSeededRandom<T>(random: () => number, work: () => T): T {
  const original = Math.random;
  Math.random = random;
  try {
    return work();
  } finally {
    Math.random = original;
  }
}

export function runSceneCode(build: SceneBuild, seed: number): SceneRun {
  const kit = createKit(seed);
  const started = performance.now();
  let made: unknown;
  try {
    made = withSeededRandom(kit.random, () => build({ THREE, kit, seed }));
  } catch (error) {
    throw new Error(`The scene's code failed: ${(error as Error)?.message ?? String(error)}`);
  }
  const seconds = (performance.now() - started) / 1000;
  const answer = (made && typeof made === 'object' && 'scene' in made ? made : { scene: made }) as { scene?: unknown; update?: unknown; spawn?: unknown };
  if (!(answer.scene instanceof THREE.Object3D)) throw new Error('build() must return { scene } with a THREE.Group, or the group itself.');
  const root = answer.scene;
  // A part given a material's name, or nothing, where three.js wants a material: it gets one rather than failing the scene.
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || Array.isArray(mesh.material) || (mesh.material as THREE.Material | undefined)?.isMaterial) return;
    const given = mesh.material as unknown;
    mesh.material = kit.material(typeof given === 'string' ? given : 'white-plaster');
  });
  layFinishes(root);
  // Ground out to the horizon, a little below the scene's own, so it never ends at a cliff into the sky.
  // The realism layer gives it scanned grass and fades it into the haze.
  const horizon = new THREE.Mesh(new THREE.CircleGeometry(6000, 72).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x6f8048, roughness: 1 }));
  (horizon.material as THREE.MeshStandardMaterial).name = 'site-ground';
  horizon.name = 'horizon';
  horizon.position.y = -0.15;
  horizon.receiveShadow = true;
  horizon.userData.walkable = true;
  root.add(horizon);
  root.updateMatrixWorld(true);

  const problems: string[] = [];
  let triangles = 0;
  let meshes = 0;
  let lights = 0;
  let broken = false;
  const colliders: ColliderBox[] = [];
  const box = new THREE.Box3();
  const local = new THREE.Box3();
  const matrix = new THREE.Matrix4();
  const instance = new THREE.Matrix4();
  const centre = new THREE.Vector3();
  const size = new THREE.Vector3();
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const solid = (world: THREE.Matrix4, geometry: THREE.BufferGeometry) => {
    if (colliders.length >= MOST_COLLIDERS) return;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    local.copy(geometry.boundingBox!);
    world.decompose(position, quaternion, scale);
    euler.setFromQuaternion(quaternion, 'YXZ');
    const upright = Math.abs(euler.x) < 1e-3 && Math.abs(euler.z) < 1e-3;
    if (!upright) {
      // Tilted parts stand in for their whole box, square to the plan.
      const world3 = local.clone().applyMatrix4(world);
      world3.getCenter(centre);
      world3.getSize(size);
      if (size.y < 0.4 || world3.min.y > 2 || (size.x > 150 && size.z > 150)) return;
      colliders.push({ x: centre.x, y: -centre.z, halfLength: size.x / 2, halfThickness: size.z / 2, angle: 0, zMin: world3.min.y, zMax: world3.max.y });
      return;
    }
    local.getCenter(centre).applyMatrix4(world);
    local.getSize(size).multiply(scale);
    const bottom = centre.y - Math.abs(size.y) / 2;
    if (Math.abs(size.y) < 0.4 || bottom > 2 || (Math.abs(size.x) > 150 && Math.abs(size.z) > 150)) return;
    // A part turned by θ round y runs along (cos θ, sin θ) in the plan, whose y is north.
    colliders.push({ x: centre.x, y: -centre.z, halfLength: Math.abs(size.x) / 2, halfThickness: Math.abs(size.z) / 2, angle: euler.y, zMin: bottom, zMax: bottom + Math.abs(size.y) });
  };
  // F-206: a piece of furniture stops a walker as one box the size of the whole piece, turned with it,
  // however low its parts are: a sofa's seat or a coffee table is in the way though under 0.4 m.
  const pieceBox = new THREE.Box3();
  const inverse = new THREE.Matrix4();
  const part = new THREE.Box3();
  root.updateMatrixWorld(true);
  root.traverse((object) => {
    if (!object.userData.piece || colliders.length >= MOST_COLLIDERS) return;
    for (let up: THREE.Object3D | null = object; up; up = up.parent) if (up.userData.solid === false) return;
    pieceBox.makeEmpty();
    inverse.copy(object.matrixWorld).invert();
    object.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh || mesh.userData.solid === false) return;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      pieceBox.union(part.copy(mesh.geometry.boundingBox!).applyMatrix4(matrix.multiplyMatrices(inverse, mesh.matrixWorld)));
    });
    if (pieceBox.isEmpty()) return;
    object.matrixWorld.decompose(position, quaternion, scale);
    euler.setFromQuaternion(quaternion, 'YXZ');
    pieceBox.getCenter(centre).applyMatrix4(object.matrixWorld);
    pieceBox.getSize(size).multiply(scale);
    const bottom = centre.y - Math.abs(size.y) / 2;
    if (bottom > 2) return;
    colliders.push({ x: centre.x, y: -centre.z, halfLength: Math.abs(size.x) / 2, halfThickness: Math.abs(size.z) / 2, angle: euler.y, zMin: bottom, zMax: bottom + Math.abs(size.y) });
  });
  root.traverse((object) => {
    // The horizon is the viewer's, not the scene's: it is not counted against the budget.
    if (object === horizon) return;
    if ((object as THREE.Light).isLight) lights++;
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const geometry = mesh.geometry;
    const count = geometry.index ? geometry.index.count / 3 : (geometry.attributes.position?.count ?? 0) / 3;
    const copies = (mesh as unknown as THREE.InstancedMesh).isInstancedMesh ? (mesh as unknown as THREE.InstancedMesh).count : 1;
    triangles += count * copies;
    meshes++;
    const positions = geometry.attributes.position?.array;
    if (positions) for (let i = 0; i < Math.min(positions.length, 3000); i++) if (!Number.isFinite(positions[i]!)) broken = true;
    // Ground to walk on, and things that move, stop no one; a piece of furniture already has its box.
    if (mesh.userData.walkable) return;
    for (let up: THREE.Object3D | null = mesh; up; up = up.parent) if (up.userData.solid === false || up.userData.piece) return;
    if ((mesh as unknown as THREE.InstancedMesh).isInstancedMesh) {
      const many = mesh as unknown as THREE.InstancedMesh;
      for (let i = 0; i < many.count; i++) {
        many.getMatrixAt(i, instance);
        solid(matrix.multiplyMatrices(many.matrixWorld, instance), geometry);
      }
    } else solid(mesh.matrixWorld, geometry);
  });
  box.makeEmpty();
  for (const child of root.children) if (child !== horizon) box.union(new THREE.Box3().setFromObject(child));
  if (box.isEmpty()) problems.push('The scene is empty: nothing was added to the group returned.');
  const floating = floatingParts(root);
  if (floating.length > 0) {
    problems.push(
      `${floating.length} part${floating.length === 1 ? ' floats' : 's float'} in the air, touching nothing: ${floating.slice(0, 5).join('; ')}${floating.length > 5 ? '; …' : ''}. Set them on what holds them up (x, lowest y, z given), or mark one that is meant to hang with userData.floats = true.`,
    );
  }
  const told: unknown = root.userData.problems;
  if (Array.isArray(told)) problems.push(...told.filter((p): p is string => typeof p === 'string').slice(0, 5));
  if (broken) problems.push('Some geometry has positions that are not numbers (NaN or Infinity).');
  if (triangles > SCENE_BUDGET.triangles) problems.push(`The scene has ${Math.round(triangles).toLocaleString('en-US')} triangles; at most ${SCENE_BUDGET.triangles.toLocaleString('en-US')}. Use fewer segments or kit.instances.`);
  if (meshes > SCENE_BUDGET.meshes) problems.push(`The scene has ${meshes} meshes; at most ${SCENE_BUDGET.meshes}. Repeat things with kit.instances.`);
  if (lights > SCENE_BUDGET.lights) problems.push(`The scene has ${lights} lights; at most ${SCENE_BUDGET.lights}.`);
  const reach = box.isEmpty() ? 0 : Math.max(...box.min.toArray().map(Math.abs), ...box.max.toArray().map(Math.abs));
  if (reach > SCENE_BUDGET.reach) problems.push(`The scene reaches ${Math.round(reach)} m from the middle; at most ${SCENE_BUDGET.reach} m.`);
  if (seconds > SCENE_BUDGET.buildSeconds) problems.push(`build() took ${seconds.toFixed(1)} s; at most ${SCENE_BUDGET.buildSeconds} s.`);

  // The walk starts where the code says, or at the south edge looking north at the scene.
  const given = Array.isArray(answer.spawn) && answer.spawn.length === 3 && answer.spawn.every((n) => typeof n === 'number' && Number.isFinite(n)) ? (answer.spawn as [number, number, number]) : null;
  const middle = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
  const spawn = given ? { x: given[0], y: -given[1], yaw: given[2] } : { x: middle.x, y: -(box.isEmpty() ? 0 : box.max.z + 4), yaw: 0 };
  const pad = 30;
  const [x0, x1] = box.isEmpty() ? [-50, 50] : [Math.min(box.min.x, spawn.x) - pad, Math.max(box.max.x, spawn.x) + pad];
  const [y0, y1] = box.isEmpty() ? [-50, 50] : [Math.min(-box.max.z, spawn.y) - pad, Math.max(-box.min.z, spawn.y) + pad];

  const own = typeof answer.update === 'function' ? (answer.update as (dt: number, t: number) => void) : null;
  // F-286: the kit's rides, fountains and boats move by themselves, whether or not the code has an update.
  const ticks: ((t: number) => void)[] = [];
  root.traverse((object) => {
    if (typeof object.userData.tick === 'function') ticks.push(object.userData.tick as (t: number) => void);
  });
  const update =
    own || ticks.length > 0
      ? (dt: number, t: number) => {
          for (const tick of ticks) tick(t);
          own?.(dt, t);
        }
      : null;
  return {
    root,
    update,
    stats: {
      triangles: Math.round(triangles),
      meshes,
      lights,
      box: box.isEmpty() ? [0, 0, 0, 0, 0, 0] : [...box.min.toArray(), ...box.max.toArray()].map((n) => Math.round(n * 100) / 100) as SceneStats['box'],
      animated: Boolean(update),
    },
    colliders,
    spawn,
    bounds: [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ],
    problems,
  };
}
