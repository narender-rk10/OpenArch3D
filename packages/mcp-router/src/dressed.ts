/** F-257: a home as its walkthrough shows it: scanned furniture, dressed rooms and skirting boards. */
import { localItem, materialFor } from '@openarch3d/assets';
import { readReal, REAL_PIECES, realSrc } from '@openarch3d/assets/real';
import { compilePlan, pointInPolygon } from '@openarch3d/compiler-2d';
import { dressHome, skirtingNodes, type DressedHome, type SceneGraph } from '@openarch3d/compiler-3d';
import type { TourObject } from '@openarch3d/tour/core';
import { realPiecesIn } from '@openarch3d/tour/scene-code';
import { withDefaultFurniture } from './marketing.js';
import type { SpecRecord } from './store.js';

/** Rooms furnished in code are left to their code; so is a room someone has placed objects in. */
export function dressRecord(current: SpecRecord, inCode: readonly string[] | 'all'): { record: SpecRecord; home: DressedHome } {
  const record = withDefaultFurniture(current);
  const layouts = compilePlan(current.spec);
  const plain = withDefaultFurniture({ ...current, furniture: {} }).furniture;
  const rooms = layouts.flatMap((layout) => layout.rooms.map((room) => ({ room, levelId: layout.level.levelId })));
  const theirs = rooms.filter(({ room, levelId }) => current.spec.decor?.objects?.some((o) => o.levelId === levelId && pointInPolygon([o.position[0], -o.position[2]], room.polygon)));
  const skip = new Set([...(inCode === 'all' ? rooms.map(({ room }) => room.roomId) : inCode), ...theirs.map(({ room }) => room.roomId)]);
  // Saved furniture that is only the default, room for room, was not chosen by anyone.
  const chosen = new Set(Object.keys(current.furniture).filter((id) => JSON.stringify(current.furniture[id]) !== JSON.stringify(plain[id])));
  const home = dressHome(layouts, record.furniture, (id) => localItem(id).dims, REAL_PIECES, { chosen, skip });
  return { record: { ...record, furniture: home.furniture }, home };
}

/** The scans a written room asks for. */
export function realFiles(code: string | undefined): Record<string, Uint8Array> {
  return Object.fromEntries(realPiecesIn(code ?? '').map((piece) => [realSrc(piece), readReal(realSrc(piece))!]));
}

export function dressedHome(current: SpecRecord, inCode: readonly string[] | 'all', build: (record: SpecRecord) => SceneGraph): { scene: SceneGraph; objects: TourObject[]; files: Record<string, Uint8Array> } {
  const { record, home } = dressRecord(current, inCode);
  const built = build(record);
  const skirting = skirtingNodes(built.layouts);
  const materials = { ...built.materials };
  for (const node of skirting) materials[node.material] ??= materialFor(node.material);
  const scene: SceneGraph = { ...built, materials, nodes: [...built.nodes, ...skirting], furniture: [...(built.furniture ?? []), ...home.boxes] };
  const files: Record<string, Uint8Array> = {};
  const objects = home.pieces.map(({ piece, levelId, at, rotation, scale, tilt }): TourObject => {
    const src = realSrc(piece);
    files[src] ??= readReal(src)!;
    return {
      src,
      levelId,
      position: [at[0], at[2], -at[1]],
      rotation: [0, (rotation * Math.PI) / 180, 0],
      scale: [1, 1, 1],
      model: { offset: [0, 0, 0], rotation: [((tilt ?? 0) * Math.PI) / 180, 0, 0], scale },
    };
  });
  return { scene, objects, files };
}
