/** F-274: what can be painted, and what it is painted with now, worked out from the plan the page holds. */
import { PAINT_SURFACES, paintSurface } from '@openarch3d/assets';
import { wallSpans, type BuildingSpec } from '@openarch3d/spec';
import * as THREE from 'three';
import { wallAxes, wallLength, type ModelLevel, type ModelOpening, type ModelWall, type Point } from './model-geometry.js';

export type PaintTarget =
  | { kind: 'wall'; wallId: string; face: 'a' | 'b'; roomId?: string }
  | { kind: 'floor' | 'ceiling'; roomId: string }
  | { kind: 'opening'; openingId: string };
export type PaintMode = 'surface' | 'room' | 'ceiling' | 'erase' | 'pick';
/** Every painted thing by its key, with a colour written paint-#rrggbb or a surface's id. */
export type Coat = Record<string, string>;

export const keyOf = (t: PaintTarget) => (t.kind === 'wall' ? `wall|${t.wallId}|${t.face}|${t.roomId ?? ''}` : t.kind === 'opening' ? `opening|${t.openingId}` : `${t.kind}|${t.roomId}`);

export function coatOf(spec: unknown): Coat {
  const plan = spec as BuildingSpec | null;
  const coat: Coat = {};
  if (!plan) return coat;
  for (const [wallId, colours] of Object.entries(plan.decor?.wallColors ?? {})) for (const face of ['a', 'b'] as const) if (colours[face]) coat[keyOf({ kind: 'wall', wallId, face })] = `paint-${colours[face].toLowerCase()}`;
  for (const p of plan.decor?.paint ?? []) coat['wallId' in p ? keyOf({ kind: 'wall', wallId: p.wallId, face: p.face, ...(p.roomId ? { roomId: p.roomId } : {}) }) : keyOf({ kind: 'opening', openingId: p.openingId })] = p.finish;
  for (const room of plan.program.rooms) for (const kind of ['floor', 'ceiling'] as const) if (room.finishes?.[kind]) coat[keyOf({ kind, roomId: room.roomId })] = room.finishes[kind];
  return coat;
}
export const finishOf = (coat: Coat, t: PaintTarget): string | undefined => coat[keyOf(t)] ?? (t.kind === 'wall' && t.roomId ? coat[keyOf({ kind: 'wall', wallId: t.wallId, face: t.face })] : undefined);

const FALLBACK: Record<string, string> = { 'paint-white': '#f8f7f5', 'paint-moisture': '#f6f7f7', 'oak-floor': '#d9c3a0', 'porcelain-tile': '#e4e3df', 'carpet-tile': '#b9bbbf', 'concrete-sealed': '#d4d4d1' };
export const hexOf = (finish: string) => (/^paint-#/.test(finish) ? finish.slice(6) : (paintSurface(finish)?.hex ?? FALLBACK[finish] ?? '#e8e4dc'));
export const nameOf = (finish: string) => (/^paint-#/.test(finish) ? finish.slice(6).toUpperCase() : (paintSurface(finish)?.name ?? 'Usual finish'));
export { PAINT_SURFACES };

/** The side of a wall, and the room that sees it, at a point on the plan. */
export function wallAt(level: ModelLevel, wall: ModelWall, p: Point): PaintTarget {
  const { u, n } = wallAxes(wall);
  const [dx, dy] = [p[0] - wall.start[0], p[1] - wall.start[1]];
  const face = dx * n[0] + dy * n[1] > 0 ? 'b' : 'a';
  const s = dx * u[0] + dy * u[1];
  const spans = wallSpans(wall, level.rooms).filter((x) => x.face === face);
  // On the end of a wall between two rooms, the nearer one.
  const away = (x: { from: number; to: number }) => Math.max(0, x.from - s, s - x.to);
  const near = spans.sort((x, y) => away(x) - away(y))[0];
  return { kind: 'wall', wallId: wall.wallId, face, ...(near && away(near) < 0.6 ? { roomId: near.roomId } : {}) };
}

/** Everything one click paints in a mode. */
export function areasFor(level: ModelLevel, at: PaintTarget, mode: PaintMode): PaintTarget[] {
  if (mode === 'ceiling') return at.kind !== 'opening' && at.kind !== 'ceiling' && at.roomId ? [{ kind: 'ceiling', roomId: at.roomId }] : [];
  if (mode !== 'room' || at.kind === 'opening') return [at];
  const spans = level.walls.map((wall) => ({ wall, spans: wallSpans(wall, level.rooms) }));
  const targets: PaintTarget[] = at.roomId
    ? spans.flatMap(({ wall, spans: own }) => own.filter((s) => s.roomId === at.roomId).map((s) => ({ kind: 'wall' as const, wallId: wall.wallId, face: s.face, roomId: s.roomId })))
    : spans.flatMap(({ wall, spans: own }) => (wall.type !== 'exterior' ? [] : (['a', 'b'] as const).filter((face) => !own.some((s) => s.face === face)).map((face) => ({ kind: 'wall' as const, wallId: wall.wallId, face }))));
  return [...new Map(targets.map((t) => [keyOf(t), t])).values()];
}

/** The area of one side of a wall as a sheet just off its surface, in the wall's own frame. */
export function wallSheet(level: ModelLevel, wall: ModelWall, openings: readonly ModelOpening[], t: Extract<PaintTarget, { kind: 'wall' }>, off = 0.002): THREE.BufferGeometry | null {
  const length = wallLength(wall);
  const all = wallSpans(wall, level.rooms).filter((s) => s.face === t.face);
  // The usual finish of a whole side reaches past its rooms; a room's own ends where the room does.
  const spans = t.roomId ? all.filter((s) => s.roomId === t.roomId) : [{ from: all.length > 0 ? 0 : -wall.thickness / 2, to: length + (all.length > 0 ? 0 : wall.thickness / 2) }];
  const shapes = spans.map(({ from, to }) => {
    const shape = new THREE.Shape([new THREE.Vector2(from, 0), new THREE.Vector2(to, 0), new THREE.Vector2(to, wall.height), new THREE.Vector2(from, wall.height)]);
    for (const o of openings) {
      const [left, right] = [Math.max(from + 0.001, o.offset), Math.min(to - 0.001, o.offset + o.width)];
      if (right - left < 0.01) continue;
      const [bottom, top] = [Math.max(0.001, o.sill), Math.min(o.sill + o.height, wall.height - 0.01)];
      shape.holes.push(new THREE.Path([new THREE.Vector2(left, bottom), new THREE.Vector2(left, top), new THREE.Vector2(right, top), new THREE.Vector2(right, bottom)]));
    }
    return shape;
  });
  if (shapes.length === 0) return null;
  const geometry = new THREE.ShapeGeometry(shapes);
  // The frame's z runs to the wall's right, which is face a. The other side is seen from behind.
  if (t.face === 'a') return geometry.translate(0, 0, wall.thickness / 2 + off);
  const index = geometry.getIndex()!;
  for (let i = 0; i < index.count; i += 3) {
    const [b, c] = [index.getX(i + 1), index.getX(i + 2)];
    index.setX(i + 1, c);
    index.setX(i + 2, b);
  }
  geometry.translate(0, 0, -wall.thickness / 2 - off);
  geometry.computeVertexNormals();
  return geometry;
}

const loader = new THREE.TextureLoader();
/** What a finish looks like. Its picture arrives after it; `ready` says when to draw again. */
export function coatMaterial(finish: string, ready: () => void): THREE.MeshStandardMaterial {
  const surface = /^paint-/.test(finish) ? undefined : paintSurface(finish);
  const material = new THREE.MeshStandardMaterial({ color: hexOf(finish), roughness: surface ? Math.max(0.35, surface.roughness) : 0.85, metalness: 0, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  if (surface)
    loader.load(`/surfaces/${surface.set}/color.jpg`, (map) => {
      map.colorSpace = THREE.SRGBColorSpace;
      map.wrapS = map.wrapT = THREE.RepeatWrapping;
      map.repeat.setScalar(1 / surface.size);
      map.anisotropy = 4;
      material.map = map;
      material.color.set('#ffffff');
      material.needsUpdate = true;
      ready();
    });
  return material;
}

/** F-274: a finished model's painted surfaces, shown with their pictures: its file has only their colours. */
export function dressPainted(root: THREE.Object3D, ready: () => void): void {
  const made = new Map<string, THREE.MeshStandardMaterial>();
  const [a, b, c, normal] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  root.updateWorldMatrix(true, true);
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    const id = mesh.isMesh && !Array.isArray(mesh.material) ? mesh.material.name : '';
    if (!id || !paintSurface(id)) return;
    const geometry = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    const at = geometry.getAttribute('position');
    const uv = new Float32Array(at.count * 2);
    for (let i = 0; i + 2 < at.count; i += 3) {
      [a, b, c].forEach((v, k) => v.fromBufferAttribute(at, i + k).applyMatrix4(mesh.matrixWorld));
      normal.copy(b).sub(a).cross(c.clone().sub(a));
      const [nx, ny, nz] = [Math.abs(normal.x), Math.abs(normal.y), Math.abs(normal.z)];
      [a, b, c].forEach((v, k) => uv.set(ny >= nx && ny >= nz ? [v.x, v.z] : nx >= nz ? [v.z, v.y] : [v.x, v.y], (i + k) * 2));
    }
    geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    mesh.geometry.dispose();
    mesh.geometry = geometry;
    if (!made.has(id)) {
      const material = coatMaterial(id, ready);
      material.name = id;
      material.polygonOffset = false;
      made.set(id, material);
    }
    mesh.material = made.get(id)!;
  });
}
