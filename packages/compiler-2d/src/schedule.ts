import { area, perimeter } from './geometry.js';
import type { Layout2D } from './types.js';

export interface AreaSchedule {
  rows: { roomId: string; label: string; area: number; perimeter: number }[];
  total: number;
  /** Net room area over gross area inside the outer wall faces. */
  efficiency: number;
}

const round = (value: number, places: number) => {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
};

/** @deterministic */
export function areaSchedule(layout: Layout2D): AreaSchedule {
  const rows = layout.rooms
    .map((room) => ({
      roomId: room.roomId,
      label: room.label,
      // 1e-6 m² is 1 mm², the tolerance the schedule must hold against the drawing.
      area: round(area(room.polygon), 6),
      perimeter: round(perimeter(room.polygon), 6),
    }))
    .sort((a, b) => (a.roomId < b.roomId ? -1 : 1));
  const total = round(
    rows.reduce((sum, row) => sum + row.area, 0),
    6,
  );
  const gross = layout.footprint.reduce((sum, polygon) => sum + area(polygon), 0);
  return { rows, total, efficiency: gross > 0 ? round(total / gross, 4) : 0 };
}
