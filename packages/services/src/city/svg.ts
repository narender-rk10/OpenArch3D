/**
 * F-200: a city's utilities drawn as a map: the plots and roads faint, every network's mains in its colour
 * and in proportion to their bore, with dashes moving the way water, sewage, rain and power flow.
 */
import { ZONE_COLOURS, type DistrictPlan } from '@openarch3d/compiler-2d';
import type { Point, UtilityNetwork } from '@openarch3d/spec';
import { localMoney, withMapBuildings, type LocalRate, type UtilitiesCalc } from './calc.js';
import { FACILITY_INFO, LT_COLOR, NETWORK_COLORS, NETWORK_LABELS, RAW_COLOR } from './rates.js';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface UtilitiesSvgOptions {
  /** The networks to draw; all by default. */
  networks?: readonly UtilityNetwork[];
  title?: string;
  /** F-222: the country's currency and price level, so the cost is said in it. */
  rate?: LocalRate | null;
  /** Moving flows. On by default. */
  animate?: boolean;
  /** Width of the drawing in pixels. */
  width?: number;
}

/** How a plan point maps to the drawing, north up. */
export function mapFrame(plan: DistrictPlan, width = 1400) {
  const xs = plan.boundary.map((p) => p[0]);
  const ys = plan.boundary.map((p) => p[1]);
  const minX = Math.min(...xs);
  const maxY = Math.max(...ys);
  const spanX = Math.max(1, Math.max(...xs) - minX);
  const spanY = Math.max(1, maxY - Math.min(...ys));
  const pad = 24;
  const s = (width - pad * 2) / spanX;
  const height = Math.round(spanY * s + pad * 2);
  const pt = (p: Point): [number, number] => [Math.round(((p[0] - minX) * s + pad) * 10) / 10, Math.round(((maxY - p[1]) * s + pad) * 10) / 10];
  const back = (x: number, y: number): Point => [(x - pad) / s + minX, maxY - (y - pad) / s];
  return { width, height, s, pt, back };
}

const SPEED: Partial<Record<UtilityNetwork, number>> = { water: 1.2, sewer: 2.2, storm: 1.8, power: 0.7, gas: 1.4, telecom: 0.6, waste: 3 };

export function utilitiesSvg(area: DistrictPlan, calc: UtilitiesCalc, opts: UtilitiesSvgOptions = {}): string {
  const plan = withMapBuildings(area);
  const shown = new Set<UtilityNetwork>(opts.networks ?? (Object.keys(NETWORK_LABELS) as UtilityNetwork[]));
  const { width, height, s, pt } = mapFrame(plan, opts.width ?? 1400);
  const poly = (ps: readonly Point[]) => ps.map((p) => pt(p).join(',')).join(' ');
  const animate = opts.animate !== false;
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height + 120}" width="${width}" height="${height + 120}" font-family="Inter, Arial, sans-serif">`);
  out.push(`<style>
.flow{fill:none;stroke:#fff;stroke-linecap:round;stroke-dasharray:2 16;${animate ? 'animation:flow linear infinite;' : ''}}
@keyframes flow{to{stroke-dashoffset:-18}}
@media (prefers-reduced-motion:reduce){.flow{animation:none}}
.run{fill:none;stroke-linecap:round;stroke-linejoin:round}
.lbl{font-size:11px;fill:#1f2933}
</style>`);
  out.push(`<rect width="${width}" height="${height + 120}" fill="#ffffff"/>`);
  out.push(`<polygon points="${poly(plan.boundary)}" fill="#f7f5f0" stroke="#9aa5b1" stroke-width="1.5" stroke-dasharray="6 4"/>`);
  for (const a of plan.context?.areas ?? []) if (a.kind === 'water') out.push(`<polygon points="${poly(a.polygon)}" fill="#cfe6f7"/>`);
  for (const p of plan.parcels) out.push(`<polygon points="${poly(p.polygon)}" fill="${ZONE_COLOURS[p.zone].fill}" fill-opacity="0.45" stroke="#ffffff" stroke-width="1"/>`);
  for (const r of plan.roads) out.push(`<polyline points="${poly(r.centerline)}" fill="none" stroke="#d5d9de" stroke-width="${Math.max(1.5, r.width * s).toFixed(1)}" stroke-linecap="round" stroke-linejoin="round"/>`);

  // Mains, thickest last so the trunks read on top.
  const runs = calc.runs.filter((r) => shown.has(r.network)).sort((a, b) => a.dia - b.dia);
  const widthOf = (r: (typeof runs)[number]) => (r.role === 'service' ? 0.7 : r.role === 'route' ? 1.2 : Math.max(1, Math.min(6, 0.8 + r.dia / 200)));
  for (const r of runs) {
    const dash = r.network === 'storm' ? ' stroke-dasharray="7 3"' : r.network === 'waste' ? ' stroke-dasharray="2 4"' : r.network === 'telecom' ? ' stroke-dasharray="5 2 1 2"' : '';
    out.push(`<polyline class="run ${r.network}" points="${poly(r.path)}" stroke="${r.color}" stroke-width="${widthOf(r).toFixed(1)}"${dash}><title>${esc(`${NETWORK_LABELS[r.network]}: ${r.size}${r.flow ? `, ${r.flow}` : ''}, ${Math.round(r.length)} m`)}</title></polyline>`);
  }
  if (animate)
    for (const r of runs) {
      if (r.role === 'service' || r.role === 'route' || r.length < 15) continue;
      out.push(`<polyline class="flow" points="${poly(r.path)}" stroke-width="${Math.max(1, widthOf(r) - 0.6).toFixed(1)}" style="animation-duration:${SPEED[r.network] ?? 1}s"/>`);
    }

  // Marks: the many small ones only when there are not too many to read.
  const marks = calc.marks.filter((m) => m.network === 'fire' ? shown.has('water') : m.network === 'transit' ? true : shown.has(m.network));
  const lights = marks.filter((m) => m.kind === 'light');
  if (lights.length <= 6000) for (const m of lights) out.push(`<circle cx="${pt(m.at)[0]}" cy="${pt(m.at)[1]}" r="1.4" fill="${m.color}"/>`);
  const hydrants = marks.filter((m) => m.kind === 'hydrant');
  if (hydrants.length <= 3000) for (const m of hydrants) out.push(`<circle cx="${pt(m.at)[0]}" cy="${pt(m.at)[1]}" r="2" fill="#ffffff" stroke="${m.color}" stroke-width="1.4"/>`);
  for (const m of marks.filter((m) => m.kind === 'tower')) {
    const [x, y] = pt(m.at);
    out.push(`<circle cx="${x}" cy="${y}" r="${((m.radius ?? 500) * s).toFixed(1)}" fill="${m.color}" fill-opacity="0.05" stroke="${m.color}" stroke-opacity="0.3" stroke-dasharray="3 3"/>`);
    out.push(`<path d="M${x} ${y - 7} L${x - 4} ${y + 4} L${x + 4} ${y + 4} Z" fill="${m.color}"><title>${esc(m.label)}</title></path>`);
  }
  for (const m of marks.filter((m) => m.kind === 'transformer' || m.kind === 'bin' || m.kind === 'lift')) {
    const [x, y] = pt(m.at);
    const r = m.kind === 'transformer' ? 3.5 : 3;
    out.push(`<rect x="${x - r}" y="${y - r}" width="${r * 2}" height="${r * 2}" rx="${m.kind === 'bin' ? r : 1}" fill="${m.color}" stroke="#ffffff" stroke-width="1"><title>${esc(m.label)}</title></rect>`);
  }
  for (const m of marks.filter((m) => m.facilityId)) {
    const [x, y] = pt(m.at);
    const sym = FACILITY_INFO[m.kind as keyof typeof FACILITY_INFO]?.symbol ?? m.kind;
    const w = 16 + sym.length * 11;
    out.push(`<g class="facility" data-id="${esc(m.facilityId!)}"><rect x="${x - w / 2}" y="${y - 15}" width="${w}" height="30" rx="8" fill="${m.color}" stroke="#ffffff" stroke-width="2.5"/><text x="${x}" y="${y + 6}" text-anchor="middle" font-size="17" font-weight="700" fill="#ffffff">${esc(sym)}</text><title>${esc(m.label)}</title></g>`);
  }

  // Legend and the totals.
  const y0 = height + 8;
  out.push(`<text x="24" y="${y0 + 16}" font-size="16" font-weight="700" fill="#1f2933">${esc(opts.title ?? `${plan.name}: utilities`)}</text>`);
  const legend: [string, string][] = [];
  for (const n of shown) if (calc.runs.some((r) => r.network === n) || calc.marks.some((m) => m.network === n)) legend.push([NETWORK_LABELS[n], NETWORK_COLORS[n]]);
  if (shown.has('power') && calc.runs.some((r) => r.role === 'lt')) legend.push(['Low voltage', LT_COLOR]);
  if (shown.has('water') && calc.runs.some((r) => r.role === 'raw')) legend.push(['Rising main', RAW_COLOR]);
  legend.forEach(([label, color], i) => {
    const x = 24 + (i % 6) * 170;
    const y = y0 + 38 + Math.floor(i / 6) * 20;
    out.push(`<rect x="${x}" y="${y - 9}" width="22" height="5" rx="2" fill="${color}"/><text class="lbl" x="${x + 28}" y="${y - 3}">${esc(label)}</text>`);
  });
  const t = calc.totals;
  const facts = [
    `${t.population.toLocaleString('en-IN')} people`,
    t.waterMld ? `water ${t.waterMld} MLD` : '',
    t.sewageMld ? `sewage ${t.sewageMld} MLD` : '',
    t.powerMva ? `power ${t.powerMva} MVA, ${t.transformers} transformers` : '',
    t.streetlights ? `${t.streetlights.toLocaleString('en-IN')} streetlights` : '',
    t.cost ? `about ${localMoney(t.cost, opts.rate)}` : '',
  ].filter(Boolean);
  out.push(`<text class="lbl" x="24" y="${y0 + 90}">${esc(facts.join(' · '))}</text>`);
  out.push(`<text x="24" y="${y0 + 108}" font-size="10" fill="#66727f">Indicative design from the plan, with level ground assumed. A utilities engineer must check it against surveys and the local authority’s rules.</text>`);
  out.push('</svg>');
  return out.join('\n');
}
