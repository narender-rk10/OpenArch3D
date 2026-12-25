// F-231: the drawing set as one CAD file, DWG (2018) or DXF (R2018), written with tsdraft.
// Model space in metres: the level plans in a row, the elevations below them and the sections below those,
// each at full size with its title, the text sized to plot at 1:100.
import { centroid, dimension, doorGeometry, resolveRef, type DxfExtra, type Layout2D } from '@openarch3d/compiler-2d';
import { segmentLength } from '@openarch3d/spec';
import { createDrawing, DASHED, fromPaper, lint, toDWG, toDXF, type Drawing } from 'tsdraft';

type P = readonly [number, number];

/** What the drawing set's views hold: the shape compiler-3d's `drawView` returns. */
export interface CadView {
  id: string;
  title: string;
  kind: 'elevation' | 'section';
  /** The way the view looks, in plan. */
  look?: [number, number];
  cut: { ref: string; loops: [number, number][][]; fill: boolean }[];
  lines: [number, number, number, number][];
  bounds: { u0: number; u1: number; z0: number; z1: number };
  levels: { name: string; elevation: number }[];
  ground: number;
  trace?: [[number, number], [number, number]];
  rooms?: { name: string; u: number; z: number }[];
}

export interface CadOptions {
  title: string;
  projectId: string;
  date: string;
  /** Elevations and sections, drawn from the 3D model. */
  views?: CadView[];
  /** The services drawn on each level, on layers of their own, by level id. */
  services?: Record<string, DxfExtra>;
}

export interface CadFiles {
  dxf: string;
  dwg: Uint8Array;
  /** What the CAD checks warned about, in words. Errors throw instead. */
  warnings: string[];
  /** Counts, for the reply. */
  counts: { plans: number; elevations: number; sections: number; dimensions: number };
}

/** The plot scale the text is sized for. */
export const CAD_RATIO = 100;
const VIEW = { ratio: CAD_RATIO, units: 'm' } as const;
const mm = (paper: number) => fromPaper(paper, 'mm', VIEW);
const GAP = 6;
const PER_ROW = 4;

/** AIA-style layer names, with a colour and a pen each. */
const LAYERS = {
  wallExt: { name: 'A-WALL-EXTR', color: 7, lineweight: 0.5 },
  wallInt: { name: 'A-WALL-INTR', color: 8, lineweight: 0.35 },
  wallParty: { name: 'A-WALL-PRTY', color: 9, lineweight: 0.5 },
  wallFill: { name: 'A-WALL-PATT', color: 252, lineweight: 0.13 },
  door: { name: 'A-DOOR', color: 3, lineweight: 0.25 },
  window: { name: 'A-GLAZ', color: 4, lineweight: 0.25 },
  rooms: { name: 'A-AREA-IDEN', color: 7, lineweight: 0.18 },
  dims: { name: 'A-ANNO-DIMS', color: 1, lineweight: 0.18 },
  titles: { name: 'A-ANNO-TTLB', color: 7, lineweight: 0.35 },
  marks: { name: 'A-SECT-MARK', color: 6, lineweight: 0.25 },
  elev: { name: 'A-ELEV', color: 7, lineweight: 0.18 },
  cut: { name: 'A-SECT-CUT', color: 7, lineweight: 0.5 },
  cutFill: { name: 'A-SECT-PATT', color: 250, lineweight: 0.13 },
  levels: { name: 'A-ANNO-LEVL', color: 5, lineweight: 0.18 },
  ground: { name: 'A-ELEV-GRND', color: 7, lineweight: 0.7 },
} as const;
const WALL = { exterior: LAYERS.wallExt, interior: LAYERS.wallInt, party: LAYERS.wallParty } as const;

const deg = (dx: number, dy: number) => {
  const a = (Math.atan2(dy, dx) * 180) / Math.PI;
  return a < 0 ? a + 360 : a;
};
/** Text as CAD stores it (UTF-8 in R2018): dashes and minus signs as hyphens, no "%%" control codes. */
const plain = (s: string) => s.replace(/[–—−]/g, '-').replace(/%%/g, '% %').replace(/[\u0000-\u001f]/g, ' ');
const signed = (z: number) => (Math.abs(z) < 0.0005 ? '±0.000' : `${z > 0 ? '+' : '-'}${Math.abs(z).toFixed(3)}`);

function boundsOf(layout: Layout2D) {
  const pts = layout.wallPolys.flatMap((w) => w.polygon);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/**
 * Write the drawing set as DXF and DWG. Throws tsdraft's `DrawingError` if the CAD checks find an error.
 * @deterministic
 */
export function buildCadFiles(layouts: Layout2D[], opts: CadOptions): CadFiles {
  const d = createDrawing({ units: 'm', linetypeScale: mm(5) });
  d.textStyle({ name: 'NOTES', font: 'Arial' });
  d.dimensionStyle({ name: 'PLAN', textStyle: 'NOTES', textHeight: 2.5, arrowhead: 'architectural-tick', arrowSize: 2, extensionOffset: 1.5, extensionBeyond: 1.5, textGap: 1, scale: mm(1), precision: 2 });
  const small = mm(2.5);
  const big = mm(5);
  const counts = { plans: 0, elevations: 0, sections: 0, dimensions: 0 };

  // Unit symbols, as the old DXF had: a door hinged at the origin closing along +x, a window along +x.
  d.block('DOOR', {}, () => {
    d.line([0, 0], [0, 1]);
    d.arc([0, 0], 1, 0, 90);
  });
  d.block('WINDOW', {}, () => {
    d.line([0, -0.5], [1, -0.5]);
    d.line([0, 0], [1, 0]);
    d.line([0, 0.5], [1, 0.5]);
    d.line([0, -0.5], [0, 0.5]);
    d.line([1, -0.5], [1, 0.5]);
  });

  const layer = (l: { name: string; color: number; lineweight: number }, draw: () => void, linetype?: typeof DASHED) =>
    d.layer(l.name, { color: l.color, lineweight: l.lineweight, ...(linetype ? { linetype } : {}) }, draw);
  const title = (x: number, y: number, text: string, note: string) =>
    layer(LAYERS.titles, () => {
      d.text([x, y], plain(text), { height: big, style: 'NOTES' });
      d.text([x, y - big * 1.7], plain(note), { height: small, style: 'NOTES' });
    });

  // The heading: what the file is, and what it is not.
  const planBoxes = layouts.map(boundsOf);
  const rows: (typeof planBoxes)[] = [];
  for (let i = 0; i < planBoxes.length; i += PER_ROW) rows.push(planBoxes.slice(i, i + PER_ROW));
  // The plans hang down from y = 0; their dimensions reach about 3 m above that.
  const top = 4;
  layer(LAYERS.titles, () => {
    d.text([0, top + big * 3], plain(opts.title), { height: big * 1.4, style: 'NOTES' });
    d.text([0, top + big * 1.4], plain(`${opts.projectId} | ${opts.date} | metres, text sized for 1:${CAD_RATIO} | draft: check every dimension before building`), { height: small, style: 'NOTES' });
  });

  // 1. The plans, a row of up to four.
  let y = 0;
  let index = 0;
  for (const row of rows) {
    let x = 0;
    const rowHeight = Math.max(...row.map((b) => b.y1 - b.y0));
    for (const box of row) {
      const layout = layouts[index++]!;
      const dx = x - box.x0;
      const dy = y - box.y1;
      const at = (p: readonly [number, number]): P => [p[0] + dx, p[1] + dy];
      drawPlan(layout, at);
      title(x, y - (box.y1 - box.y0) - 2.2, `${layout.level.name ?? layout.level.levelId} plan`, `Scale 1:${CAD_RATIO}`);
      // The section marks: where each section cuts, and which way it looks.
      for (const v of opts.views ?? []) if (v.kind === 'section' && v.trace) sectionMark(v, at);
      counts.plans++;
      x += box.x1 - box.x0 + GAP;
    }
    y -= rowHeight + GAP + 4;
  }

  // 2. The elevations, then 3. the sections, each a row below the last.
  for (const kind of ['elevation', 'section'] as const) {
    const views = (opts.views ?? []).filter((v) => v.kind === kind);
    if (!views.length) continue;
    const height = Math.max(...views.map((v) => v.bounds.z1 - Math.min(v.bounds.z0, v.ground)));
    let x = 0;
    for (const v of views) {
      const at = (u: number, z: number): P => [x + (u - v.bounds.u0), y - height + (z - Math.min(v.bounds.z0, v.ground))];
      drawView(v, at);
      title(x, y - height - 2.2, v.title, `Scale 1:${CAD_RATIO}`);
      counts[kind === 'elevation' ? 'elevations' : 'sections']++;
      x += v.bounds.u1 - v.bounds.u0 + GAP + 4;
    }
    y -= height + GAP + 6;
  }

  function drawPlan(layout: Layout2D, at: (p: readonly [number, number]) => P) {
    const walls = new Map(layout.level.walls.map((w) => [w.wallId, w]));
    layer(LAYERS.wallFill, () => {
      for (const { polygon } of layout.wallPolys) if (polygon.length >= 3) d.hatch(polygon.map(at));
    });
    for (const { wallId, polygon } of layout.wallPolys) {
      const wall = walls.get(wallId);
      if (!wall || polygon.length < 3) continue;
      layer(WALL[wall.type], () => d.polyline(polygon.map(at), true));
    }
    for (const opening of layout.openings) {
      const wall = walls.get(opening.wallId);
      if (!wall) continue;
      const length = segmentLength(wall.start, wall.end);
      const ux = (wall.end[0] - wall.start[0]) / length;
      const uy = (wall.end[1] - wall.start[1]) / length;
      if (opening.kind === 'window') {
        const p = at([wall.start[0] + ux * opening.offset, wall.start[1] + uy * opening.offset]);
        layer(LAYERS.window, () => d.insert('WINDOW', p, { scale: [opening.width, wall.thickness], rotation: deg(ux, uy) }));
      } else {
        const door = doorGeometry(opening, wall);
        const cx = door.closedEnd[0] - door.hinge[0];
        const cy = door.closedEnd[1] - door.hinge[1];
        const ox = door.openEnd[0] - door.hinge[0];
        const oy = door.openEnd[1] - door.hinge[1];
        const mirror = cx * oy - cy * ox < 0;
        layer(LAYERS.door, () => d.insert('DOOR', at(door.hinge), { scale: [opening.width, mirror ? -opening.width : opening.width], rotation: deg(cx, cy) }));
      }
    }
    // Dimensions as dimension objects, pushed outward from the building, one step per chain.
    const box = boundsOf(layout);
    const mid: P = [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2];
    layer(LAYERS.dims, () => {
      for (const dim of dimension(layout.level, layout).dims) {
        const a = resolveRef(dim.from, layout);
        const b = resolveRef(dim.to, layout);
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 0.05) continue;
        // Left of a→b is (−dy, dx): use it if it points away from the middle of the plan.
        const lx = -(b[1] - a[1]) / len;
        const ly = (b[0] - a[0]) / len;
        const away = lx * ((a[0] + b[0]) / 2 - mid[0]) + ly * ((a[1] + b[1]) / 2 - mid[1]) >= 0 ? 1 : -1;
        d.alignedDimension(at(a), at(b), away * (0.9 + 0.6 * dim.chain), { style: 'PLAN' });
        counts.dimensions++;
      }
    });
    layer(LAYERS.rooms, () => {
      for (const room of layout.rooms) {
        const c = at(centroid(room.polygon));
        d.text(c, plain(room.label), { height: small, style: 'NOTES', align: 'center', valign: 'middle' });
      }
    });
    const extra = opts.services?.[layout.level.levelId];
    for (const l of extra?.layers ?? []) {
      d.layer(`S-${l.name}`.slice(0, 64), { color: Math.min(255, Math.max(1, l.color)) }, () => {
        for (const run of extra!.lines.filter((r) => r.layer === l.name)) if (run.points.length >= 2) d.polyline(run.points.map(at), false);
        for (const t of extra!.texts.filter((r) => r.layer === l.name)) d.text(at(t.at), plain(t.value), { height: Math.max(t.height, small * 0.8), style: 'NOTES' });
      });
    }
  }

  function sectionMark(v: CadView, at: (p: readonly [number, number]) => P) {
    const [a, b] = v.trace!;
    const letter = v.title.match(/section\s+([A-Z])/i)?.[1]?.toUpperCase() ?? v.id.slice(-1).toUpperCase();
    layer(LAYERS.marks, () => {
      d.line(at(a), at(b), { linetype: DASHED });
      const r = mm(4);
      for (const p of [a, b]) {
        d.circle(at(p), r);
        d.text(at(p), letter, { height: small, style: 'NOTES', align: 'center', valign: 'middle' });
        // An arrow from the circle the way the section looks.
        if (v.look) {
          const [lx, ly] = v.look;
          const tip: P = at([p[0] + lx * r * 2.6, p[1] + ly * r * 2.6]);
          const base = [p[0] + lx * r * 1.3, p[1] + ly * r * 1.3] as const;
          d.hatch([at([base[0] - ly * r * 0.7, base[1] + lx * r * 0.7]), tip, at([base[0] + ly * r * 0.7, base[1] - lx * r * 0.7])]);
        }
      }
    });
  }

  function drawView(v: CadView, at: (u: number, z: number) => P) {
    layer(v.kind === 'section' ? LAYERS.cutFill : LAYERS.elev, () => {
      for (const c of v.cut) if (c.fill) for (const loop of c.loops) if (loop.length >= 3) d.hatch(loop.map(([u, z]) => at(u, z)));
    });
    layer(LAYERS.cut, () => {
      for (const c of v.cut) for (const loop of c.loops) if (loop.length >= 3) d.polyline(loop.map(([u, z]) => at(u, z)), true);
    });
    layer(LAYERS.elev, () => {
      for (const [u0, z0, u1, z1] of v.lines) if (Math.hypot(u1 - u0, z1 - z0) > 0.002) d.line(at(u0, z0), at(u1, z1));
    });
    layer(LAYERS.ground, () => d.line(at(v.bounds.u0 - 1.5, v.ground), at(v.bounds.u1 + 1.5, v.ground)));
    layer(LAYERS.levels, () => {
      const marks = [...v.levels.map((l) => ({ name: l.name, z: l.elevation })), { name: 'Top', z: v.bounds.z1 }];
      for (const m of marks) {
        d.line(at(v.bounds.u1 + 0.3, m.z), at(v.bounds.u1 + 1.3, m.z));
        d.text(at(v.bounds.u1 + 1.5, m.z), plain(`${m.name} ${signed(m.z)}`), { height: small, style: 'NOTES', valign: 'middle' });
      }
      d.text(at(v.bounds.u1 + 1.5, v.ground - small * 1.6), plain(`Site level ${signed(v.ground)}`), { height: small, style: 'NOTES', valign: 'middle' });
    });
    layer(LAYERS.rooms, () => {
      for (const r of v.rooms ?? []) d.text(at(r.u, r.z), plain(r.name), { height: small, style: 'NOTES', align: 'center', valign: 'middle' });
    });
  }

  const drawing: Drawing = d.build();
  const errorsOf = (list: readonly { severity: string; message: string }[]) => list.filter((x) => x.severity === 'error');
  const all = lint(drawing);
  const warnings = all.filter((x) => x.severity !== 'error').map((x) => x.message);
  if (errorsOf(all).length) throw new Error(`The CAD checks failed: ${errorsOf(all).slice(0, 3).map((x) => x.message).join(' | ')}`);
  // toDWG runs its own checks, and throws a DrawingError naming what it refuses.
  return { dxf: toDXF(drawing), dwg: toDWG(drawing), warnings, counts };
}
