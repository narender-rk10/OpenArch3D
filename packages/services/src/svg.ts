/**
 * F-199: a level's services drawing. The plan in grey, every cable or pipe in its colour with what flows
 * in it moving along it (power out from the board, water out to the taps, waste down to the stack), the
 * points as symbols, and a legend. @deterministic
 */
import type { Layout2D } from '@openarch3d/compiler-2d';
import { segmentLength, type Point } from '@openarch3d/spec';
import { isElectric, type Run, type ServicesCalc } from './calc.js';
import { WATER_COLORS } from './kinds.js';
import { roomLabelSpot } from './label.js';

export type DrawSystem = 'electrical' | 'plumbing' | 'both' | 'extras';
const PX = 42;
const n = (v: number) => String(Math.round(v * 10) / 10);
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const showRun = (run: Run, system: DrawSystem) => system === 'both' || (system === 'extras' ? !!run.group : !run.group && (system === 'electrical' ? isElectric(run.system) : !isElectric(run.system)));

/** The drawing of one level, as SVG. `animate` moves the flows (on screen); off for print. */
export function servicesSvg(layout: Layout2D, calc: ServicesCalc, opts: { system: DrawSystem; title: string; animate?: boolean }): string {
  const levelId = layout.level.levelId;
  const runs = calc.runs.filter((r) => r.levelId === levelId && showRun(r, opts.system) && r.path.length >= 2);
  const marks = calc.marks.filter((m) => m.levelId === levelId && (opts.system === 'both' || (opts.system === 'extras' ? !!m.group : !m.group && m.system === opts.system)));
  const pts: Point[] = [...layout.wallPolys.flatMap((w) => w.polygon), ...marks.map((m) => m.at), ...runs.flatMap((r) => r.path)];
  if (!pts.length) pts.push([0, 0], [10, 10]);
  const minX = Math.min(...pts.map((p) => p[0])) - 1.2;
  const maxX = Math.max(...pts.map((p) => p[0])) + 1.2;
  const minY = Math.min(...pts.map((p) => p[1])) - 1.2;
  const maxY = Math.max(...pts.map((p) => p[1])) + 1.2;
  const legendW = 300;
  const planW = (maxX - minX) * PX;
  const planH = (maxY - minY) * PX;
  const W = Math.ceil(planW + legendW);
  const planBottom = Math.ceil(Math.max(planH + 70, 420));
  const X = (x: number) => (x - minX) * PX;
  const Y = (y: number) => 60 + (maxY - y) * PX;
  const P = (p: Point) => `${n(X(p[0]))},${n(Y(p[1]))}`;

  const walls = new Map(layout.level.walls.map((w) => [w.wallId, w]));
  const rooms = layout.rooms.map((r) => `<polygon class="room" points="${r.polygon.map(P).join(' ')}"/>`).join('');
  const wallEls = layout.wallPolys.map((w) => `<polygon class="wall" points="${w.polygon.map(P).join(' ')}"/>`).join('');
  const gaps = layout.openings
    .map((o) => {
      const w = walls.get(o.wallId);
      if (!w) return '';
      const len = segmentLength(w.start, w.end) || 1;
      const ux = (w.end[0] - w.start[0]) / len;
      const uy = (w.end[1] - w.start[1]) / len;
      const h = w.thickness / 2 + 0.01;
      const at = (a: number, c: number): Point => [w.start[0] + ux * a - uy * c, w.start[1] + uy * a + ux * c];
      const [a, b] = [o.offset, o.offset + o.width];
      return `<polygon class="${o.kind === 'door' ? 'gap' : 'glass'}" points="${[at(a, -h), at(b, -h), at(b, h), at(a, h)].map(P).join(' ')}"/>`;
    })
    .join('');
  // F-216: each name where no symbol covers it, drawn over the runs with a white edge.
  const labels = layout.rooms
    .map((r) => {
      const c = roomLabelSpot(r.polygon, r.label, marks.map((m) => m.at), PX);
      return `<text class="rl" x="${n(X(c[0]))}" y="${n(Y(c[1]) + 4)}">${esc(r.label)}</text>`;
    })
    .join('');
  const width = (r: Run) => (r.system === 'cable' ? 2 : r.system === 'drain' ? (r.size.endsWith('110') ? 5 : 3.6) : 2.6);
  const runEls = runs
    .map((r) => {
      const pts = r.path.map(P).join(' ');
      const base = `<polyline class="run ${r.system}" points="${pts}" stroke="${r.color}" stroke-width="${width(r)}"${r.circuitId ? ` data-circuit="${r.circuitId}"` : ''}/>`;
      const flow = `<polyline class="flow" points="${pts}" stroke-width="${Math.max(1.4, width(r) - 0.8)}"/>`;
      return base + flow;
    })
    .join('');
  const markEls = marks
    .map((m) => {
      const x = n(X(m.at[0]));
      const y = n(Y(m.at[1]));
      const big = m.kind === 'board' || m.kind === 'stack' || m.kind === 'tank';
      const shape = big ? `<rect x="${n(X(m.at[0]) - 13)}" y="${n(Y(m.at[1]) - 8)}" width="26" height="16" rx="2" fill="#1f2933"/>` : `<circle cx="${x}" cy="${y}" r="8.5" fill="#ffffff" stroke="${m.color}" stroke-width="2"/>`;
      return `<g class="mark" data-id="${esc(m.id)}"><title>${esc(m.label)}</title>${shape}<text class="sym${big ? ' inv' : ''}" x="${x}" y="${n(Y(m.at[1]) + 2.6)}">${esc(m.symbol)}</text></g>`;
    })
    .join('');

  // The legend: what each colour is, and the totals.
  const lx = planW + 16;
  let ly = 70;
  const rows: string[] = [];
  const line = (color: string, text: string, dash = false) => {
    rows.push(`<line x1="${lx}" y1="${ly - 4}" x2="${lx + 26}" y2="${ly - 4}" stroke="${color}" stroke-width="4"${dash ? ' stroke-dasharray="6 4"' : ''}/><text class="lg" x="${lx + 34}" y="${ly}">${esc(text)}</text>`);
    ly += 20;
  };
  const head = (text: string) => {
    rows.push(`<text class="lh" x="${lx}" y="${ly}">${esc(text)}</text>`);
    ly += 20;
  };
  if ((opts.system === 'electrical' || opts.system === 'both') && calc.circuits.length) {
    head('Circuits');
    for (const c of calc.circuits.slice(0, 14)) line(c.color, `${c.circuit.name} · ${c.circuit.breaker.type} ${c.circuit.breaker.rating} A · ${c.circuit.cable} mm²`);
    if (calc.circuits.length > 14) {
      rows.push(`<text class="lg" x="${lx}" y="${ly}">and ${calc.circuits.length - 14} more</text>`);
      ly += 20;
    }
    rows.push(`<text class="lg" x="${lx}" y="${ly}">${calc.totals.points} points · ${(calc.totals.loadW / 1000).toFixed(1)} kW · ${calc.totals.cableM} m cable · ${calc.totals.boardSize}-way board</text>`);
    ly += 28;
  }
  if ((opts.system === 'plumbing' || opts.system === 'both') && calc.totals.fixtures) {
    head('Pipes');
    line(WATER_COLORS.cold, 'Cold water (CPVC)');
    line(WATER_COLORS.hot, 'Hot water (CPVC)');
    line(WATER_COLORS.drain, 'Soil and waste (uPVC SWR), falling to the stack', true);
    rows.push(`<text class="lg" x="${lx}" y="${ly}">${calc.totals.fixtures} fixtures · ${Math.round(calc.totals.coldM)} m cold · ${Math.round(calc.totals.hotM)} m hot · ${Math.round(calc.totals.drainM)} m drain</text>`);
    ly += 28;
  }
  // F-203: the extra systems drawn, by their colour.
  const groups = [...new Map(runs.filter((r) => r.group).map((r) => [r.color, r])).values()];
  if (groups.length) {
    head('Systems');
    for (const r of groups.slice(0, 10)) line(r.color, r.size);
    ly += 8;
  }
  head('Symbols');
  const seen = new Map<string, string>();
  for (const m of marks) if (!seen.has(m.symbol)) seen.set(m.symbol, m.label.split(',')[0]!);
  for (const [sym, label] of [...seen].slice(0, 24)) {
    rows.push(`<circle cx="${lx + 9}" cy="${ly - 4}" r="8.5" fill="#fff" stroke="#52606d" stroke-width="1.5"/><text class="sym" x="${lx + 9}" y="${ly - 1.4}">${esc(sym)}</text><text class="lg" x="${lx + 26}" y="${ly}">${esc(label)}</text>`);
    ly += 21;
  }
  // The drawing is as tall as its plan or its legend, whichever is taller.
  const H = Math.max(planBottom, ly + 50);
  const notes = `<text class="note" x="${lx}" y="${H - 34}">An indicative design, made from the plan.</text><text class="note" x="${lx}" y="${H - 18}">A licensed electrician and plumber check it before work.</text>`;

  const style = [
    '.bg{fill:#ffffff}',
    '.room{fill:#f6f3ee;stroke:none}',
    '.wall{fill:#9aa5b1}',
    '.gap{fill:#ffffff}',
    '.glass{fill:#d9e8f5}',
    '.rl{fill:#3e4c59;font:600 11px sans-serif;text-anchor:middle;letter-spacing:.02em;paint-order:stroke;stroke:#ffffff;stroke-width:3px;stroke-linejoin:round}',
    '.run{fill:none;stroke-linejoin:round;stroke-linecap:round;opacity:.9}',
    '.run.drain{stroke-dasharray:7 4}',
    `.flow{fill:none;stroke:#ffffff;stroke-linecap:round;stroke-dasharray:1.5 13;opacity:.95${opts.animate === false ? '' : ';animation:flow .9s linear infinite'}}`,
    '@keyframes flow{to{stroke-dashoffset:-14.5}}',
    '@media (prefers-reduced-motion:reduce){.flow{animation:none}}',
    '.sym{font:700 7.5px sans-serif;text-anchor:middle;fill:#1f2933}',
    '.sym.inv{fill:#ffffff;font-size:8.5px}',
    '.lh{font:700 13px sans-serif;fill:#1f2933}',
    '.lg{font:11px sans-serif;fill:#3e4c59}',
    '.note{font:italic 10.5px sans-serif;fill:#616e7c}',
    '.title{font:700 17px sans-serif;fill:#1f2933}',
    '.sub{font:12px sans-serif;fill:#52606d}',
  ].join('');
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" data-level="${esc(levelId)}" data-system="${opts.system}">`,
    `<style>${style}</style>`,
    `<rect class="bg" width="${W}" height="${H}"/>`,
    `<text class="title" x="16" y="28">${esc(opts.title)}</text>`,
    `<text class="sub" x="16" y="47">${esc(layout.level.name)} · north is up · moving dots show the flow</text>`,
    `<g id="rooms">${rooms}</g><g id="walls">${wallEls}${gaps}</g>`,
    `<g id="runs">${runEls}</g>`,
    `<g id="labels">${labels}</g>`,
    `<g id="marks">${markEls}</g>`,
    `<g id="legend">${rows.join('')}${notes}</g>`,
    '</svg>',
    '',
  ].join('\n');
}
