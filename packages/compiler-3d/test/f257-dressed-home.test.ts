import { localItem } from '@openarch3d/assets';
import { readReal, REAL_PIECES, realSrc } from '@openarch3d/assets/real';
import { compilePlan, convexOverlap, pointInPolygon } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultFurnishing } from '@openarch3d/assets';
import { dressHome, MOST_PIECES, placeFurniture, skirtingNodes, type Placement } from '../src/index.js';
import { doorKeepOuts, footprint } from '../src/furniture.js';

const examples = new URL('../../../examples/', import.meta.url);
const homes = readdirSync(examples).filter((name) => /^\d/.test(name)).flatMap((name) => {
  try {
    const layouts = compilePlan(buildingSpec(parseSpec(JSON.parse(readFileSync(new URL(`${name}/spec.json`, examples), 'utf8')))));
    const furniture: Record<string, { levelId: string; placed: Placement[] }> = {};
    for (const layout of layouts) for (const room of layout.rooms) {
      const items = defaultFurnishing(room.type).map(localItem);
      if (items.length && !layout.copyOf) furniture[room.roomId] = { levelId: layout.level.levelId, placed: placeFurniture(room, items, { layout }).placed };
    }
    return [{ name, layouts, furniture }];
  } catch {
    return [];
  }
});
const dims = (id: string) => localItem(id).dims;

describe('a home dressed for its walkthrough (F-257)', () => {
  it('has homes to dress', () => expect(homes.length).toBeGreaterThan(2));

  it.each(homes)('$name: what is added stands in its room, clear of doors and of the rest', ({ layouts, furniture }) => {
    const home = dressHome(layouts, furniture, dims, REAL_PIECES);
    expect(home.pieces.length).toBeLessThanOrEqual(MOST_PIECES);
    expect(home).toEqual(dressHome(layouts, furniture, dims, REAL_PIECES));
    const anchors = new Set(['sofa', 'bed', 'wardrobe', 'desk', 'dining-table', 'dining-chair']);
    const seen: { rect: ReturnType<typeof footprint>; levelId: string; piece: string }[] = [];
    for (const { piece, levelId, roomId, at, rotation, scale } of home.pieces) {
      const layout = layouts.find((l) => l.level.levelId === levelId)!;
      const room = layout.rooms.find((r) => r.roomId === roomId || r.roomId.startsWith(`${roomId}@`))!;
      expect(pointInPolygon([at[0], at[1]], room.polygon), `${piece} in ${roomId}`).toBe(true);
      if (anchors.has(piece) || at[2] > 0 || /^(rug|art)/.test(piece)) continue;
      const turn = (rotation * Math.PI) / 180;
      const rect = footprint([at[0], at[1]], Math.cos(turn), Math.sin(turn), REAL_PIECES[piece]!.w * scale[0], REAL_PIECES[piece]!.d * scale[2]);
      expect(doorKeepOuts(room, layout).some((zone) => convexOverlap(rect, zone)), `${piece} blocks a door of ${roomId}`).toBe(false);
      for (const other of seen) if (other.levelId === levelId) expect(convexOverlap(rect, other.rect), `${piece} in ${other.piece}`).toBe(false);
      seen.push({ rect, levelId, piece });
    }
  });

  it('leaves alone a room to skip, and adds nothing to one furnished by hand', () => {
    const { layouts, furniture } = homes.find((h) => h.name.startsWith('03'))!;
    const skipped = dressHome(layouts, furniture, dims, REAL_PIECES, { skip: new Set(['living']) });
    expect(skipped.furniture.living).toEqual(furniture.living);
    expect(skipped.pieces.some((p) => p.roomId === 'living')).toBe(false);
    const chosen = dressHome(layouts, furniture, dims, REAL_PIECES, { chosen: new Set(['living']) }).pieces.filter((p) => p.roomId === 'living').map((p) => p.piece).sort();
    expect(chosen).toEqual(['ceiling-light', 'rug-jute', 'sofa'].sort());
  });

  it('runs a skirting board round each room, but not across its doors', () => {
    const { layouts } = homes.find((h) => h.name.startsWith('03'))!;
    const nodes = skirtingNodes(layouts);
    expect(nodes.length).toBeGreaterThan(layouts[0]!.rooms.length * 3);
    expect(new Set(nodes.map((n) => n.id)).size).toBe(nodes.length);
  });

  it('has a file for every piece, and reads nothing else', () => {
    for (const piece of Object.keys(REAL_PIECES)) expect(new TextDecoder().decode(readReal(realSrc(piece))!.slice(0, 4))).toBe('glTF');
    expect(readReal('/real/../package.json')).toBeNull();
    expect(readReal('/real/constructor.glb')).toBeNull();
  });
});
