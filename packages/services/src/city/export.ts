/**
 * F-202: a city's networks in the files engineers check them with: water as an EPANET input file (which
 * WaterGEMS and InfoWater also open), sewers and storm drains as SWMM input files (SewerGEMS and
 * InfoSWMM open them), and power as a pandapower script that builds the grid and runs a load flow. The
 * design is indicative; these let an engineer test it in the tools they trust.
 */
import type { NetModel, PowerModel } from './calc.js';
import { CABLES } from './rates.js';

const pad = (s: string | number, n: number) => String(s).padEnd(n);
const f = (n: number, d = 2) => (Math.round(n * 10 ** d) / 10 ** d).toString();
const header = (title: string, note: string) => [`;${title}`, `;${note}`, ';Indicative design from OpenArch3D: check before use.'];

/** Hazen-Williams C by pipe material. */
const roughness = (size: string) => (/HDPE|MDPE/.test(size) ? 140 : /PVC/.test(size) ? 150 : 130);

/** EPANET 2.2 input: junctions with peak demands, the reservoirs at their water level, and the pipes. */
export function toEpanet(model: NetModel, title: string): string {
  const sources = model.nodes.filter((n) => n.kind === 'source');
  const staging = (model.head ?? 20) - Math.max(0, ...sources.map((n) => n.ground));
  const out = ['[TITLE]', title, 'Peak-hour demands in litres a second; reservoirs at their top water level.', ''];
  out.push('[JUNCTIONS]', ';ID              Elev        Demand');
  for (const n of model.nodes) if (n.kind === 'junction') out.push(`${pad(n.id, 16)} ${pad(f(n.ground), 11)} ${f(n.flow, 3)}`);
  out.push('', '[RESERVOIRS]', ';ID              Head');
  for (const n of sources) out.push(`${pad(n.id, 16)} ${f(n.ground + staging)}`);
  out.push('', '[PIPES]', ';ID              Node1           Node2           Length      Diameter    Roughness   MinorLoss   Status');
  for (const l of model.links) out.push(`${pad(l.id, 16)} ${pad(l.from, 15)} ${pad(l.to, 15)} ${pad(f(l.length, 1), 11)} ${pad(l.dia, 11)} ${pad(roughness(l.size), 11)} 0           Open`);
  out.push('', '[OPTIONS]', 'Units               LPS', 'Headloss            H-W', 'Demand Multiplier   1.0', '', '[TIMES]', 'Duration            0:00', '', '[COORDINATES]', ';Node            X-Coord         Y-Coord');
  for (const n of model.nodes) out.push(`${pad(n.id, 16)} ${pad(f(n.at[0]), 15)} ${f(n.at[1])}`);
  out.push('', '[END]', '');
  return out.join('\n');
}

/** A link's cross-section for SWMM: circular pipes, or a closed box for the largest drains. */
const section = (l: NetModel['links'][number]) => (l.size.includes('box') ? `RECT_CLOSED      ${f(l.dia / 1000)}             ${f(l.dia / 1000)}` : `CIRCULAR         ${f(l.dia / 1000, 3)}            0`);

/**
 * SWMM 5 input. Sewage enters as dry-weather flow at each plot's connection; storm water as a steady
 * inflow of the design storm's peak, so a run shows whether every drain carries it.
 */
export function toSwmm(model: NetModel, title: string, kind: 'sewer' | 'storm'): string {
  const out = ['[TITLE]', ...header(title, kind === 'sewer' ? 'Dry-weather flow (average) at each node, litres a second.' : 'Design-storm peak inflow at each node, litres a second.').map((l) => l.slice(1)), ''];
  out.push('[OPTIONS]', 'FLOW_UNITS           LPS', 'INFILTRATION         HORTON', 'FLOW_ROUTING         DYNWAVE', 'START_DATE           01/01/2026', 'START_TIME           00:00:00', 'END_DATE             01/01/2026', 'END_TIME             06:00:00', 'REPORT_STEP          00:15:00', 'WET_STEP             00:05:00', 'DRY_STEP             01:00:00', 'ROUTING_STEP         0:00:05', '');
  out.push('[JUNCTIONS]', ';Name           Elevation  MaxDepth   InitDepth  SurDepth   Aponded');
  for (const n of model.nodes) if (n.kind === 'junction') out.push(`${pad(n.id, 16)} ${pad(f(n.invert ?? n.ground - 1.2), 10)} ${pad(f(n.ground - (n.invert ?? n.ground - 1.2)), 10)} 0          0          0`);
  out.push('', '[OUTFALLS]', ';Name           Elevation  Type       Stage Data       Gated');
  for (const n of model.nodes) if (n.kind === 'outfall') out.push(`${pad(n.id, 16)} ${pad(f(n.invert ?? n.ground - 2), 10)} FREE                        NO`);
  // Our links run from the outlet outward; SWMM's run the way the water goes.
  out.push('', '[CONDUITS]', ';Name           From Node        To Node          Length     Roughness  InOffset   OutOffset  InitFlow   MaxFlow');
  for (const l of model.links) out.push(`${pad(l.id, 16)} ${pad(l.to, 16)} ${pad(l.from, 16)} ${pad(f(l.length, 1), 10)} ${pad(kind === 'sewer' ? 0.013 : 0.015, 10)} 0          0          0          0`);
  out.push('', '[XSECTIONS]', ';Link           Shape            Geom1            Geom2      Geom3      Geom4      Barrels');
  for (const l of model.links) out.push(`${pad(l.id, 16)} ${section(l)}          0          0          1`);
  if (kind === 'sewer') {
    out.push('', '[DWF]', ';Node           Constituent      Baseline');
    for (const n of model.nodes) if (n.kind === 'junction' && n.flow > 0) out.push(`${pad(n.id, 16)} FLOW             ${f(n.flow, 3)}`);
  } else {
    out.push('', '[INFLOWS]', ';Node           Constituent      Time Series      Type     Mfactor  Sfactor  Baseline');
    for (const n of model.nodes) if (n.kind === 'junction' && n.flow > 0) out.push(`${pad(n.id, 16)} FLOW             ""               FLOW     1.0      1.0      ${f(n.flow, 3)}`);
  }
  out.push('', '[COORDINATES]', ';Node           X-Coord            Y-Coord');
  for (const n of model.nodes) out.push(`${pad(n.id, 16)} ${pad(f(n.at[0]), 18)} ${f(n.at[1])}`);
  out.push('');
  return out.join('\n');
}


/** A Python script that builds the power network in pandapower, runs a load flow and prints what to check. */
export function toPandapower(model: PowerModel, title: string): string {
  const q = (s: string) => JSON.stringify(s);
  const out = [
    `"""${title}: the 11 kV and low-voltage network, for pandapower (pip install pandapower).`,
    'Indicative design from OpenArch3D. Loads are after diversity at power factor 0.9; cable data are typical',
    'aluminium XLPE values. Run it, then check the lowest voltage and the most loaded cable and transformer."""',
    'import pandapower as pp',
    '',
    `net = pp.create_empty_network(name=${q(title)})`,
    'b = {}',
  ];
  for (const bus of model.buses) out.push(`b[${q(bus.id)}] = pp.create_bus(net, vn_kv=${bus.kv}, name=${q(bus.id)}, geodata=(${f(bus.at[0])}, ${f(bus.at[1])}))`);
  for (const s of model.sources) out.push(`pp.create_ext_grid(net, b[${q(s)}], vm_pu=1.0, name="substation")`);
  for (const l of model.lines) {
    const c = CABLES[l.cable] ?? CABLES['3C 240']!;
    out.push(`pp.create_line_from_parameters(net, b[${q(l.from)}], b[${q(l.to)}], length_km=${f(l.length / 1000, 4)}, r_ohm_per_km=${c.r}, x_ohm_per_km=${c.x}, c_nf_per_km=${c.c}, max_i_ka=${c.i}, parallel=${l.parallel}, name=${q(`${l.id} ${l.cable}`)})`);
  }
  for (const t of model.transformers) out.push(`pp.create_transformer_from_parameters(net, b[${q(t.hv)}], b[${q(t.lv)}], sn_mva=${f(t.kva / 1000, 3)}, vn_hv_kv=11, vn_lv_kv=0.433, vkr_percent=1.0, vk_percent=${t.kva > 630 ? 5 : 4.5}, pfe_kw=${f(t.kva * 0.0025, 2)}, i0_percent=0.3, name=${q(t.id)})`);
  for (const l of model.loads) out.push(`pp.create_load(net, b[${q(l.bus)}], p_mw=${f((l.kva * 0.9) / 1000, 4)}, q_mvar=${f((l.kva * 0.436) / 1000, 4)})`);
  out.push(
    '',
    'pp.runpp(net)',
    'print("Lowest voltage (pu):", round(net.res_bus.vm_pu.min(), 3))',
    'print("Most loaded cable (%):", round(net.res_line.loading_percent.max(), 1))',
    'print("Most loaded transformer (%):", round(net.res_trafo.loading_percent.max(), 1))',
    'low = net.res_bus[net.res_bus.vm_pu < 0.94]',
    'print(len(low), "buses below 0.94 pu")',
    '',
  );
  return out.join('\n');
}
