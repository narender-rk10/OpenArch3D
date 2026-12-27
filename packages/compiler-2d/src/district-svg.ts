import type { Point, Zone } from '@openarch3d/spec';
import type { DistrictPlan } from './district.js';

/** Planning colours by zone, close to the usual land-use map. */
export const ZONE_COLOURS: Record<Zone, { fill: string; built: string; label: string }> = {
  residential: { fill: '#f6e3a1', built: '#d9b24a', label: 'Residential' },
  commercial: { fill: '#f4b9b0', built: '#d26b5c', label: 'Commercial' },
  office: { fill: '#bcd3f0', built: '#5d88c4', label: 'Office' },
  mixed: { fill: '#e6c3e8', built: '#a96bb0', label: 'Mixed use' },
  school: { fill: '#f8cfa2', built: '#e08a3c', label: 'School' },
  civic: { fill: '#d5c8ec', built: '#8a72c0', label: 'Civic' },
  industrial: { fill: '#dccdbd', built: '#9c8166', label: 'Industrial' },
  park: { fill: '#b9dfa9', built: '#6fae5b', label: 'Park / open space' },
  parking: { fill: '#dddddd', built: '#9a9a9a', label: 'Parking' },
};

export interface DistrictSvgOptions {
  /** Width of the drawing in pixels; the height follows. */
  width?: number;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n = (v: number) => (Math.round(v * 100) / 100).toString();
const fmtArea = (m2: number) => (m2 >= 10000 ? `${(m2 / 10000).toFixed(2)} ha` : `${Math.round(m2).toLocaleString('en-US')} m²`);

/**
 * F-155: the district's master plan as one SVG sheet, north up: roads, rail, zoned parcels with
 * setbacks and building footprints, trees, and a title block with the parcel table.
 * @deterministic
 */
export function renderDistrictSVG(plan: DistrictPlan, opts: DistrictSvgOptions = {}): string {
  const xs = plan.boundary.map((p) => p[0]);
  const ys = plan.boundary.map((p) => p[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const w = maxX - minX;
  const h = maxY - minY;
  const margin = Math.max(w, h) * 0.04;
  const panel = Math.max(w * 0.42, 150);
  const sheetW = w + margin * 3 + panel;
  const sheetH = h + margin * 2;
  const px = opts.width ?? 1800;
  const X = (x: number) => n(x - minX + margin);
  const Y = (y: number) => n(maxY - y + margin);
  const pts = (poly: readonly Point[]) => poly.map((p) => `${X(p[0])},${Y(p[1])}`).join(' ');
  const line = (poly: readonly Point[]) => poly.map((p, i) => `${i === 0 ? 'M' : 'L'}${X(p[0])} ${Y(p[1])}`).join(' ');
  const unit = Math.max(w, h) / 400;
  const out: string[] = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(sheetW)} ${n(sheetH)}" width="${px}" height="${Math.round((px * sheetH) / sheetW)}" font-family="Helvetica, Arial, sans-serif">`,
    `<rect width="${n(sheetW)}" height="${n(sheetH)}" fill="#fbfaf6"/>`,
    `<polygon points="${pts(plan.boundary)}" fill="#eef0e6"/>`,
  );

  // F-172: what stands there already, under everything designed: parks, water, platforms, buildings.
  const context = plan.context;
  if (context) {
    const fills = { park: '#c3e2b3', water: '#a9cde6', platform: '#d8d4ca' } as const;
    for (const area of context.areas) out.push(`<polygon points="${pts(area.polygon)}" fill="${fills[area.kind]}" stroke="${area.kind === 'platform' ? '#9a958a' : 'none'}" stroke-width="${n(0.3 * unit)}"/>`);
    for (const b of context.buildings) {
      // Darker is taller, so the skyline reads from above.
      const shade = Math.max(0.35, 0.82 - b.height / 160);
      const grey = Math.round(255 * shade);
      out.push(`<polygon points="${pts(b.outline)}" fill="rgb(${grey},${grey - 4},${grey - 10})" stroke="#6f6a60" stroke-width="${n(0.25 * unit)}"/>`);
    }
  }

  // Parcels: plot, setback line, building footprint.
  for (const parcel of plan.parcels) {
    const colour = ZONE_COLOURS[parcel.zone];
    out.push(`<polygon points="${pts(parcel.polygon)}" fill="${colour.fill}" stroke="#7b7b70" stroke-width="${n(0.35 * unit)}"/>`);
    if (parcel.buildable) out.push(`<polygon points="${pts(parcel.buildable)}" fill="none" stroke="#7b7b70" stroke-width="${n(0.3 * unit)}" stroke-dasharray="${n(2 * unit)} ${n(1.5 * unit)}"/>`);
    if (parcel.footprint) out.push(`<polygon points="${pts(parcel.footprint)}" fill="${colour.built}" stroke="#3d3d36" stroke-width="${n(0.5 * unit)}"/>`);
    if (parcel.zone === 'park') {
      for (const t of parcel.trees) {
        out.push(`<circle cx="${X(t[0])}" cy="${Y(t[1])}" r="${n(3.2 * unit)}" fill="#7fbf6a" stroke="#4f8a3f" stroke-width="${n(0.3 * unit)}"/>`);
      }
    }
  }

  // Roads: footpaths, then carriageways over them, so junctions join cleanly; then markings.
  for (const road of plan.roads) out.push(`<path d="${line(road.centerline)}" fill="none" stroke="#c9c6bd" stroke-width="${n(road.width)}" stroke-linecap="butt" stroke-linejoin="round"/>`);
  for (const road of plan.roads) out.push(`<path d="${line(road.centerline)}" fill="none" stroke="#5c5f63" stroke-width="${n(road.width - 2 * road.footpath)}" stroke-linecap="butt" stroke-linejoin="round"/>`);
  for (const road of plan.roads) {
    const lanes = road.lanes ?? 2;
    if (lanes >= 4) out.push(`<path d="${line(road.centerline)}" fill="none" stroke="#e9e3c4" stroke-width="${n(1.6 * unit)}"/>`);
    else out.push(`<path d="${line(road.centerline)}" fill="none" stroke="#f2f2f2" stroke-width="${n(0.35 * unit)}" stroke-dasharray="${n(3 * unit)} ${n(3 * unit)}"/>`);
  }

  // Rail: ballast, sleepers, rails. An elevated line is a translucent viaduct with piers.
  for (const rail of plan.rails) {
    const d = line(rail.centerline);
    const elevated = rail.level === 'elevated';
    const underground = rail.level === 'underground';
    if (underground) {
      out.push(`<path d="${d}" fill="none" stroke="#6a4c93" stroke-width="${n(rail.corridor * 0.6)}" stroke-opacity="0.35" stroke-dasharray="${n(6 * unit)} ${n(4 * unit)}"/>`);
      continue;
    }
    out.push(`<path d="${d}" fill="none" stroke="${elevated ? '#d7d4cc' : '#a39a8c'}" stroke-width="${n(rail.corridor - 2)}" ${elevated ? 'stroke-opacity="0.92"' : ''}/>`);
    const spread = rail.tracks === 1 ? [0] : Array.from({ length: rail.tracks }, (_, i) => (i - (rail.tracks - 1) / 2) * 4);
    for (const offset of spread) {
      const shifted = offsetLine(rail.centerline, offset);
      const ds = line(shifted);
      out.push(`<path d="${ds}" fill="none" stroke="#6b5a45" stroke-width="2.6" stroke-dasharray="0.25 0.65"/>`);
      for (const side of [-0.72, 0.72]) out.push(`<path d="${line(offsetLine(shifted, side))}" fill="none" stroke="#2f3236" stroke-width="0.22"/>`);
    }
    if (elevated) {
      for (const p of along(rail.centerline, 30)) out.push(`<rect x="${n(+X(p[0]) - 1.2)}" y="${n(+Y(p[1]) - 1.2)}" width="2.4" height="2.4" fill="#8d8a83"/>`);
    }
  }

  // Placed objects: their outlines, darker on the ground than up on a viaduct.
  for (const object of plan.objects) {
    out.push(`<polygon points="${pts(object.footprint)}" fill="${object.elevation > 3 ? '#6d7c8f' : '#3f4a57'}" fill-opacity="0.85" stroke="#1f1f1c" stroke-width="${n(0.2 * unit)}"/>`);
  }

  // F-272: what was placed outdoors by hand.
  for (const item of plan.items ?? []) {
    out.push(`<polygon points="${pts(item.footprint)}" fill="#5c7f4b" fill-opacity="0.8" stroke="#1f1f1c" stroke-width="${n(0.25 * unit)}"/>`);
  }

  // Labels.
  for (const parcel of plan.parcels) {
    const [cx, cy] = polygonCentroidOf(parcel.polygon);
    const size = Math.max(4 * unit, Math.min(7 * unit, Math.sqrt(parcel.area) / 12));
    const sub = parcel.floors > 0 ? `G+${parcel.floors - 1} · FSI ${parcel.fsi.toFixed(2)}` : fmtArea(parcel.area);
    const over = plan.maxFsi !== undefined && parcel.fsi > plan.maxFsi;
    out.push(
      `<text x="${X(cx)}" y="${Y(cy)}" font-size="${n(size)}" font-weight="700" text-anchor="middle" fill="#1f1f1c" paint-order="stroke" stroke="#ffffff" stroke-width="${n(size / 6)}">${esc(parcel.name)}</text>`,
      `<text x="${X(cx)}" y="${n(+Y(cy) + size * 1.2)}" font-size="${n(size * 0.72)}" text-anchor="middle" fill="${over ? '#b3261e' : '#3a3a35'}" paint-order="stroke" stroke="#ffffff" stroke-width="${n(size / 6)}">${esc(sub)}${over ? ' over limit' : ''}</text>`,
    );
  }
  for (const road of plan.roads) {
    if (!road.name) continue;
    const [a, b] = longestSegment(road.centerline);
    let angle = (-Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
    if (angle > 90) angle -= 180;
    if (angle < -90) angle += 180;
    // A quarter of the way along, clear of the junction in the middle; a wide road's name sits in
    // one carriageway, off its median.
    const shift = road.lanes && road.lanes >= 4 ? road.width * 0.27 : 0;
    const [p, q] = offsetLine([a, b], -shift) as [Point, Point];
    const f = clearestStretch(a, b, plan.roads.filter((other) => other !== road));
    const at: Point = [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f];
    out.push(`<text transform="translate(${X(at[0])} ${Y(at[1])}) rotate(${n(angle)})" font-size="${n(Math.min(road.width * 0.3, 5 * unit))}" fill="#ffffff" text-anchor="middle" dominant-baseline="middle" letter-spacing="0.5">${esc(road.name.toUpperCase())}</text>`);
  }
  // A line mapped track by track has one name on many pieces: label it once, on its longest.
  const lengthOf = (line: readonly Point[]) => line.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - line[i]![0], p[1] - line[i]![1]), 0);
  const named = new Map<string, (typeof plan.rails)[number]>();
  for (const rail of plan.rails) {
    if (!rail.name) continue;
    const best = named.get(rail.name);
    if (!best || lengthOf(rail.centerline) > lengthOf(best.centerline)) named.set(rail.name, rail);
  }
  for (const [name, rail] of named) {
    const [a] = longestSegment(rail.centerline);
    out.push(`<text x="${X(a[0] + 8)}" y="${n(+Y(a[1]) - rail.corridor / 2 - 1.5)}" font-size="${n(4 * unit)}" fill="#4a4036" font-style="italic">${esc(name)}${rail.level === 'elevated' ? ' (elevated)' : rail.level === 'underground' ? ' (underground)' : ''}</text>`);
  }
  if (context) {
    for (const label of context.labels) {
      out.push(`<text x="${X(label.at[0])}" y="${Y(label.at[1])}" font-size="${n(7 * unit)}" font-weight="700" text-anchor="middle" fill="#1f1f1c" paint-order="stroke" stroke="#ffffff" stroke-width="${n(1.4 * unit)}">${esc(label.text)}</text>`);
    }
    // The map's credit, which its licence asks for wherever it is shown.
    out.push(`<text x="${X(maxX - 4 * unit)}" y="${Y(minY + 4 * unit)}" font-size="${n(5 * unit)}" text-anchor="end" fill="#333" paint-order="stroke" stroke="#ffffff" stroke-width="${n(unit)}">${esc(context.source)}</text>`);
  }
  out.push(`<polygon points="${pts(plan.boundary)}" fill="none" stroke="#c0392b" stroke-width="${n(0.8 * unit)}" stroke-dasharray="${n(8 * unit)} ${n(3 * unit)} ${n(1.5 * unit)} ${n(3 * unit)}"/>`);

  // Title block.
  const left = w + margin * 2;
  const top = margin;
  const fs = panel / 30;
  let y = top + fs * 1.6;
  out.push(`<rect x="${n(left)}" y="${n(top)}" width="${n(panel)}" height="${n(h)}" fill="#ffffff" stroke="#2b2b27" stroke-width="${n(fs / 10)}"/>`);
  const text = (x: number, yy: number, s: string, size: number, extra = '') =>
    out.push(`<text x="${n(x)}" y="${n(yy)}" font-size="${n(size)}"${extra.includes('fill=') ? '' : ' fill="#1f1f1c"'} ${extra}>${esc(s)}</text>`);
  const pad = fs;
  text(left + pad, y, plan.name, fs * 1.5, 'font-weight="700"');
  y += fs * 1.5;
  text(left + pad, y, 'Master plan · land use and massing', fs * 0.9, 'fill="#555"');
  y += fs * 1.8;
  const t = plan.totals;
  for (const [k, v] of [
    ['Site area', fmtArea(plan.area)],
    ['Built-up area', fmtArea(t.builtArea)],
    ['District FSI', plan.maxFsi !== undefined ? `${t.fsi.toFixed(2)} of ${plan.maxFsi}` : t.fsi.toFixed(2)],
    ['Open space', `${(t.openSpaceShare * 100).toFixed(1)} %`],
    ['Roads', `${plan.roads.length}`],
    ['Rail lines', `${plan.rails.length}`],
    ...(context ? ([['Existing buildings', `${context.buildings.length}${context.buildings.some((b) => b.estimated) ? ` (${context.buildings.filter((b) => b.estimated).length} heights estimated)` : ''}`]] as const) : []),
  ] as const) {
    text(left + pad, y, k, fs * 0.85, 'fill="#555"');
    text(left + panel - pad, y, v, fs * 0.85, 'text-anchor="end" font-weight="700"');
    y += fs * 1.25;
  }
  y += fs * 0.6;
  text(left + pad, y, 'Parcels', fs, 'font-weight="700"');
  y += fs * 1.3;
  const cols = [left + pad, left + panel * 0.47, left + panel * 0.66, left + panel * 0.8, left + panel - pad];
  for (const [i, head] of ['Parcel', 'Area', 'Floors', 'FSI', 'Built'].entries()) {
    text(cols[i]!, y, head, fs * 0.7, `fill="#777" ${i > 0 ? 'text-anchor="end"' : ''}`.trim());
  }
  y += fs * 0.5;
  out.push(`<line x1="${n(left + pad)}" x2="${n(left + panel - pad)}" y1="${n(y)}" y2="${n(y)}" stroke="#bbb" stroke-width="${n(fs / 12)}"/>`);
  y += fs * 1.05;
  for (const parcel of plan.parcels) {
    out.push(`<rect x="${n(cols[0]!)}" y="${n(y - fs * 0.7)}" width="${n(fs * 0.8)}" height="${n(fs * 0.8)}" fill="${ZONE_COLOURS[parcel.zone].fill}" stroke="#777" stroke-width="${n(fs / 20)}"/>`);
    text(cols[0]! + fs * 1.2, y, parcel.name, fs * 0.75);
    text(cols[1]!, y, fmtArea(parcel.area), fs * 0.75, 'text-anchor="end"');
    text(cols[2]!, y, parcel.floors > 0 ? String(parcel.floors) : '–', fs * 0.75, 'text-anchor="end"');
    const over = plan.maxFsi !== undefined && parcel.fsi > plan.maxFsi;
    text(cols[3]!, y, parcel.floors > 0 ? parcel.fsi.toFixed(2) : '–', fs * 0.75, `text-anchor="end"${over ? ' fill="#b3261e" font-weight="700"' : ''}`);
    text(cols[4]!, y, parcel.builtArea > 0 ? fmtArea(parcel.builtArea) : '–', fs * 0.75, 'text-anchor="end"');
    y += fs * 1.2;
  }
  y += fs * 0.6;
  text(left + pad, y, 'Legend', fs, 'font-weight="700"');
  y += fs * 1.2;
  const used = [...new Set(plan.parcels.map((p) => p.zone))];
  for (const [i, zone] of used.entries()) {
    const cx = left + pad + (i % 2) * (panel / 2 - pad / 2);
    const cy = y + Math.floor(i / 2) * fs * 1.2;
    out.push(`<rect x="${n(cx)}" y="${n(cy - fs * 0.7)}" width="${n(fs * 0.8)}" height="${n(fs * 0.8)}" fill="${ZONE_COLOURS[zone].fill}" stroke="#777" stroke-width="${n(fs / 20)}"/>`);
    text(cx + fs * 1.2, cy, ZONE_COLOURS[zone].label, fs * 0.72);
  }
  y += Math.ceil(used.length / 2) * fs * 1.2 + fs * 0.2;
  const legend: [string, string][] = [
    ['#d9b24a', 'Building footprint (massing)'],
    ['#5c5f63', 'Carriageway, with footpaths'],
    ['#a39a8c', 'Railway at ground level'],
    ['#d7d4cc', 'Elevated metro viaduct'],
  ];
  for (const [colour, label] of legend) {
    out.push(`<rect x="${n(left + pad)}" y="${n(y - fs * 0.7)}" width="${n(fs * 0.8)}" height="${n(fs * 0.8)}" fill="${colour}" stroke="#777" stroke-width="${n(fs / 20)}"/>`);
    text(left + pad + fs * 1.2, y, label, fs * 0.72);
    y += fs * 1.2;
  }
  out.push(`<line x1="${n(left + pad)}" x2="${n(left + pad * 3)}" y1="${n(y - fs * 0.35)}" y2="${n(y - fs * 0.35)}" stroke="#7b7b70" stroke-width="${n(fs / 12)}" stroke-dasharray="${n(fs / 3)} ${n(fs / 4)}"/>`);
  text(left + pad * 3.4, y, 'Setback line', fs * 0.72);

  // Scale bar and north arrow at the foot of the panel.
  const barY = top + h - fs * 2;
  const bar = niceLength(panel * 0.55);
  out.push(`<rect x="${n(left + pad)}" y="${n(barY)}" width="${n(bar / 2)}" height="${n(fs * 0.4)}" fill="#1f1f1c"/>`);
  out.push(`<rect x="${n(left + pad + bar / 2)}" y="${n(barY)}" width="${n(bar / 2)}" height="${n(fs * 0.4)}" fill="#ffffff" stroke="#1f1f1c" stroke-width="${n(fs / 15)}"/>`);
  text(left + pad, barY - fs * 0.3, '0', fs * 0.7, 'text-anchor="middle"');
  text(left + pad + bar / 2, barY - fs * 0.3, `${bar / 2}`, fs * 0.7, 'text-anchor="middle"');
  text(left + pad + bar, barY - fs * 0.3, `${bar} m`, fs * 0.7, 'text-anchor="middle"');
  const nx = left + panel - pad * 2;
  const ny = barY - fs;
  out.push(`<path d="M${n(nx)} ${n(ny - fs * 1.6)} L${n(nx + fs * 0.7)} ${n(ny + fs * 0.6)} L${n(nx)} ${n(ny)} L${n(nx - fs * 0.7)} ${n(ny + fs * 0.6)} Z" fill="#1f1f1c"/>`);
  text(nx, ny - fs * 1.9, 'N', fs * 0.9, 'text-anchor="middle" font-weight="700"');
  out.push('</svg>');
  return out.join('\n') + '\n';
}

/** Where along a-b, from 0 to 1, a label sits furthest from every road that crosses it. */
function clearestStretch(a: Point, b: Point, others: readonly { centerline: Point[] }[]): number {
  const cuts = [0, 1];
  for (const other of others) {
    for (let i = 1; i < other.centerline.length; i++) {
      const c = other.centerline[i - 1]!;
      const d = other.centerline[i]!;
      const r = [b[0] - a[0], b[1] - a[1]];
      const s = [d[0] - c[0], d[1] - c[1]];
      const den = r[0]! * s[1]! - r[1]! * s[0]!;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((c[0] - a[0]) * s[1]! - (c[1] - a[1]) * s[0]!) / den;
      const u = ((c[0] - a[0]) * r[1]! - (c[1] - a[1]) * r[0]!) / den;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
    }
  }
  cuts.sort((x, y) => x - y);
  let best = 0.5;
  let gap = -1;
  for (let i = 1; i < cuts.length; i++) {
    if (cuts[i]! - cuts[i - 1]! > gap) {
      gap = cuts[i]! - cuts[i - 1]!;
      best = (cuts[i]! + cuts[i - 1]!) / 2;
    }
  }
  return best;
}

function niceLength(max: number): number {
  for (const v of [500, 400, 200, 100, 50, 40, 20, 10]) if (v <= max) return v;
  return 10;
}

function polygonCentroidOf(poly: readonly Point[]): Point {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i]!;
    const [x2, y2] = poly[(i + 1) % poly.length]!;
    const f = x1 * y2 - x2 * y1;
    a += f;
    cx += (x1 + x2) * f;
    cy += (y1 + y2) * f;
  }
  return [cx / (3 * a), cy / (3 * a)];
}

function longestSegment(line: readonly Point[]): [Point, Point] {
  let best: [Point, Point] = [line[0]!, line[1]!];
  let len = -1;
  for (let i = 1; i < line.length; i++) {
    const l = Math.hypot(line[i]![0] - line[i - 1]![0], line[i]![1] - line[i - 1]![1]);
    if (l > len) {
      len = l;
      best = [line[i - 1]!, line[i]!];
    }
  }
  return best;
}

/** A polyline moved sideways by `offset` (left is positive), with mitred corners. */
export function offsetLine(line: readonly Point[], offset: number): Point[] {
  if (offset === 0) return line.map((p) => [p[0], p[1]]);
  const normals = line.slice(1).map((b, i) => {
    const a = line[i]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return [-(b[1] - a[1]) / len, (b[0] - a[0]) / len] as Point;
  });
  return line.map((p, i) => {
    const before = normals[Math.max(0, i - 1)]!;
    const after = normals[Math.min(normals.length - 1, i)]!;
    let mx = before[0] + after[0];
    let my = before[1] + after[1];
    const ml = Math.hypot(mx, my) || 1;
    mx /= ml;
    my /= ml;
    const cos = mx * after[0] + my * after[1];
    const k = offset / Math.max(cos, 0.3);
    return [p[0] + mx * k, p[1] + my * k];
  });
}

/** Points every `step` metres along a polyline. */
function along(line: readonly Point[], step: number): Point[] {
  const out: Point[] = [];
  let carry = step / 2;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!;
    const b = line[i]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (let d = carry; d <= len; d += step) out.push([a[0] + ((b[0] - a[0]) * d) / len, a[1] + ((b[1] - a[1]) * d) / len]);
    carry = (carry - len) % step;
    if (carry < 0) carry += step;
  }
  return out;
}
