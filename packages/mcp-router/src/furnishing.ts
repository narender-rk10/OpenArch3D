import { defaultFurnishing, localItem } from '@openarch3d/assets';
import { compilePlan, PAPER_MM, planFrame, type Layout2D } from '@openarch3d/compiler-2d';
import { isLoose, placeFurniture } from '@openarch3d/compiler-3d';
import type { SpecRecord } from './store.js';

/** The part of an A3 sheet a level's drawing fills, with room for its dimension chains. */
export function drawingBounds(layout: Layout2D, MARGIN = 42): number[] {
  const [paperW, paperH] = PAPER_MM.A3;
  const frame = planFrame(layout, 100, { x: 0, y: 0, w: paperW, h: paperH });
  const points = layout.footprint.flat();
  const xs = points.map((p) => frame.X(p[0]));
  const ys = points.map((p) => frame.Y(p[1]));
  const x = Math.max(0, Math.min(...xs) - MARGIN);
  const y = Math.max(0, Math.min(...ys) - MARGIN);
  return [x, y, Math.min(paperW, Math.max(...xs) + MARGIN) - x, Math.min(paperH, Math.max(...ys) + MARGIN) - y].map((n) => Math.round(n * 10) / 10);
}

/** Rooms nobody furnished get the defaults for their type, so pictures and tours do not look empty. */
export function withDefaultFurniture(current: SpecRecord): SpecRecord {
  const furniture = { ...current.furniture };
  for (const layout of compilePlan(current.spec)) {
    for (const room of layout.rooms) {
      if (furniture[room.roomId]) continue;
      const program = current.spec.program.rooms.find((entry) => entry.roomId === room.roomId);
      const ids = [...defaultFurnishing(room.type), ...(program?.includes ?? []).flatMap((type) => defaultFurnishing(type))];
      const unique = [...new Set(ids)].map(localItem);
      if (unique.length === 0) continue;
      furniture[room.roomId] = { levelId: layout.level.levelId, placed: placeFurniture(room, unique, { layout }).placed };
    }
  }
  // F-269: in a room arranged by hand only the fixtures are left; its loose furniture is among the placed objects.
  for (const roomId of current.spec.decor?.arranged ?? []) {
    const room = furniture[roomId];
    if (room) furniture[roomId] = { ...room, placed: room.placed.filter((item) => !isLoose(item.itemId)) };
  }
  return { spec: current.spec, furniture };
}

/** Crop a plan's sheet to its drawing, and let the page size it. */
export function cropPlanSvg(svg: string, viewBox: number[]): string {
  return svg.replace(/<svg\b[^>]*>/, (tag) =>
    tag
      .replace(/\s(width|height|viewBox)="[^"]*"/g, '')
      .replace('<svg', `<svg viewBox="${viewBox.join(' ')}" preserveAspectRatio="xMidYMid meet"`),
  );
}
