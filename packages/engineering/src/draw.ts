import type { Layout2D } from '@openarch3d/compiler-2d';
import { bounds, type Mark, type Point } from './common.js';

interface Style {
  shape: 'circle' | 'square' | 'triangle' | 'diamond' | 'rect' | 'line' | 'area';
  color: string;
  r?: number;
  dash?: string;
  width?: number;
}

/** How each kind of mark is drawn. A kind not listed here is a grey dot. */
export const STYLES: Record<string, Style> = {
  // No two kinds in one report share a colour, as the 3D view tells them apart by it alone.
  column: { shape: 'rect', color: '#c2410c' },
  beam: { shape: 'line', color: '#2563eb', width: 0.09, dash: '0.3 0.15' },
  footing: { shape: 'rect', color: '#6b7280' },
  smoke: { shape: 'circle', color: '#dc2626', r: 0.15 },
  heat: { shape: 'circle', color: '#e08a00', r: 0.15 },
  sprinkler: { shape: 'diamond', color: '#0891b2', r: 0.14 },
  extinguisher: { shape: 'square', color: '#1d4ed8', r: 0.15 },
  callpoint: { shape: 'square', color: '#9333ea', r: 0.12 },
  exitsign: { shape: 'triangle', color: '#16a34a', r: 0.2 },
  route: { shape: 'line', color: '#16a34a', width: 0.07, dash: '0.25 0.12' },
  downlight: { shape: 'circle', color: '#ca8a04', r: 0.13 },
  panel: { shape: 'square', color: '#ca8a04', r: 0.18 },
  batten: { shape: 'rect', color: '#ca8a04' },
  solar: { shape: 'rect', color: '#1d4ed8' },
  data: { shape: 'square', color: '#7c3aed', r: 0.11 },
  ap: { shape: 'triangle', color: '#0284c7', r: 0.2 },
  cctv: { shape: 'triangle', color: '#be123c', r: 0.2 },
  reader: { shape: 'square', color: '#0f766e', r: 0.12 },
  doorphone: { shape: 'circle', color: '#ca8a04', r: 0.13 },
  alarm: { shape: 'diamond', color: '#ea580c', r: 0.13 },
  rack: { shape: 'square', color: '#475569', r: 0.25 },
  // F-254: rooms and doors by what the rules say of them, and the parts of the home the money goes to.
  meets: { shape: 'area', color: '#16a34a' },
  breaks: { shape: 'area', color: '#dc2626' },
  'cost-floor': { shape: 'area', color: '#ca8a04' },
  'cost-wall': { shape: 'area', color: '#6b7280' },
  'cost-door': { shape: 'area', color: '#c2410c' },
  'cost-window': { shape: 'area', color: '#0284c7' },
  'cost-bathroom': { shape: 'area', color: '#7c3aed' },
  'cost-kitchen': { shape: 'area', color: '#16a34a' },
  'cost-utility': { shape: 'area', color: '#be123c' },
};

const esc = (text: string) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const f = (n: number) => String(Math.round(n * 1000) / 1000);

/**
 * One level's plan with marks on it, as an SVG: rooms, walls, a symbol for each mark and a key. North is up.
 * @deterministic
 */
export function drawPlan(layout: Layout2D, marks: Mark[], legend: { kind: string; label: string }[], caption: string, roofOnly = false): string {
  const all: Point[] = [...layout.wallPolys.flatMap((w) => w.polygon as Point[]), ...marks.flatMap((m) => (m.to ? [m.at, m.to] : [m.at]))];
  if (all.length === 0) return '';
  const b = bounds(all);
  const pad = 0.8;
  const keyRows = Math.max(1, Math.ceil(legend.length / 3));
  const keyH = 0.6 + keyRows * 0.55;
  const width = b.w + pad * 2;
  const height = b.h + pad * 2 + keyH + 0.5;
  const X = (x: number) => x - b.x0 + pad;
  const Y = (y: number) => b.y1 - y + pad + 0.5;
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${f(width)} ${f(height)}" role="img" aria-label="${esc(caption)}" font-family="Inter, system-ui, sans-serif">`);
  out.push(`<rect width="${f(width)}" height="${f(height)}" fill="#ffffff"/>`);
  out.push(`<text x="${f(pad)}" y="0.45" font-size="0.32" font-weight="600" fill="#111827">${esc(caption)}</text>`);
  if (roofOnly) {
    // A roof is one surface: the outline of the building, with no rooms under it.
    for (const outline of layout.footprint) out.push(`<polygon points="${outline.map((p) => `${f(X(p[0]))},${f(Y(p[1]))}`).join(' ')}" fill="#e5e7eb" stroke="#374151" stroke-width="0.12" stroke-linejoin="round"/>`);
  } else {
    for (const room of layout.rooms) {
      out.push(`<polygon points="${room.polygon.map((p) => `${f(X(p[0]))},${f(Y(p[1]))}`).join(' ')}" fill="#f4efe6" stroke="none"/>`);
    }
    for (const wall of layout.wallPolys) {
      out.push(`<polygon points="${wall.polygon.map((p) => `${f(X(p[0]))},${f(Y(p[1]))}`).join(' ')}" fill="#374151"/>`);
    }
  }
  for (const room of roofOnly ? [] : layout.rooms) {
    const rb = bounds(room.polygon);
    const size = Math.min(0.24, Math.max(0.12, rb.w / Math.max(8, room.label.length * 0.6)));
    out.push(`<text x="${f(X(rb.x0 + rb.w / 2))}" y="${f(Y(rb.y0 + rb.h / 2) - 0.45)}" font-size="${f(size)}" fill="#6b7280" text-anchor="middle">${esc(room.label)}</text>`);
  }
  marks.forEach((m, index) => {
    const s = STYLES[m.kind] ?? { shape: 'circle' as const, color: '#6b7280', r: 0.12 };
    const x = X(m.at[0]);
    const y = Y(m.at[1]);
    // Named, so a page can show one kind alone, or the one picked.
    const tag = `data-kind="${esc(m.kind)}" data-mark="${index}"`;
    if (m.outline) {
      out.push(`<polygon ${tag} points="${m.outline.map((p) => `${f(X(p[0]))},${f(Y(p[1]))}`).join(' ')}" fill="${s.color}" fill-opacity="${m.tall ? 0.95 : 0.35}" stroke="${s.color}" stroke-width="0.03"/>`);
      return;
    }
    if (m.to && s.shape === 'line') {
      out.push(`<line ${tag} x1="${f(x)}" y1="${f(y)}" x2="${f(X(m.to[0]))}" y2="${f(Y(m.to[1]))}" stroke="${s.color}" stroke-width="${s.width ?? 0.07}"${s.dash ? ` stroke-dasharray="${s.dash}"` : ''} stroke-linecap="round"/>`);
      return;
    }
    const r = s.r ?? 0.14;
    if (s.shape === 'rect' && m.size) {
      const [w, h] = m.size;
      out.push(`<rect ${tag} x="${f(x - w / 2)}" y="${f(y - h / 2)}" width="${f(w)}" height="${f(h)}" fill="${s.color}" fill-opacity="${m.kind === 'footing' ? 0.18 : 0.9}" stroke="${s.color}" stroke-width="0.03"/>`);
    } else if (s.shape === 'square') out.push(`<rect ${tag} x="${f(x - r)}" y="${f(y - r)}" width="${f(r * 2)}" height="${f(r * 2)}" fill="${s.color}"/>`);
    else if (s.shape === 'diamond') out.push(`<polygon ${tag} points="${f(x)},${f(y - r)} ${f(x + r)},${f(y)} ${f(x)},${f(y + r)} ${f(x - r)},${f(y)}" fill="${s.color}"/>`);
    else if (s.shape === 'triangle') out.push(`<polygon ${tag} points="${f(x)},${f(y - r)} ${f(x + r)},${f(y + r)} ${f(x - r)},${f(y + r)}" fill="${s.color}"/>`);
    else out.push(`<circle ${tag} cx="${f(x)}" cy="${f(y)}" r="${f(r)}" fill="${s.color}"/>`);
  });
  // The key, three to a row, along the bottom.
  out.push('<g data-key="">');
  const colW = width / 3;
  legend.forEach((item, i) => {
    const s = STYLES[item.kind] ?? { shape: 'circle' as const, color: '#6b7280' };
    const cx = pad + (i % 3) * colW * 0.95;
    const cy = height - keyH + 0.45 + Math.floor(i / 3) * 0.55;
    if (s.shape === 'line') out.push(`<line x1="${f(cx)}" y1="${f(cy)}" x2="${f(cx + 0.45)}" y2="${f(cy)}" stroke="${s.color}" stroke-width="0.07"${s.dash ? ` stroke-dasharray="${s.dash}"` : ''}/>`);
    else if (s.shape === 'rect' || s.shape === 'square' || s.shape === 'area') out.push(`<rect x="${f(cx + 0.05)}" y="${f(cy - 0.12)}" width="0.3" height="0.24" fill="${s.color}"/>`);
    else out.push(`<circle cx="${f(cx + 0.2)}" cy="${f(cy)}" r="0.13" fill="${s.color}"/>`);
    out.push(`<text x="${f(cx + 0.55)}" y="${f(cy + 0.08)}" font-size="0.22" fill="#374151">${esc(item.label)}</text>`);
  });
  out.push('</g></svg>');
  return out.join('');
}
