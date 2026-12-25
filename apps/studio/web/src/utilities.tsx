/**
 * F-200: the Services step for an area: its utilities. Say what the place needs and the model plans the
 * plants; the mains are laid under the roads, sized, checked and priced. Drag a plant on the map and
 * everything re-lays; add or remove one from the toolbox; see the networks in 3D with their flows, how far
 * each home is from a school, a park and a bus, and what it all costs. A project with both a building and
 * an area switches between the building's wiring and plumbing and the area's utilities.
 */
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { FACILITY_INFO, localMoney, mapFrame, NETWORK_COLORS, NETWORK_LABELS, standardsFor, toEpanet, toPandapower, toSwmm, utilitiesSvg, withMapBuildings, type UtilitiesCalc, type UtilityEdit } from '@openarch3d/services';
import { buildUtilities } from '@openarch3d/services/city-three';
import type { DistrictPlan } from '@openarch3d/compiler-2d';
import { FACILITY_KINDS, type FacilityKind, type Point, type Utilities, type UtilityNetwork } from '@openarch3d/spec';
import { api, type Project } from './api.js';
import { AskCard, type Idea } from './ask-card.js';
import { RIBBON_COMMAND, type RibbonCommandName } from './ribbon.js';
import './services.css';

const ServicesTab = lazy(() => import('./services.js'));

interface Data {
  plan: DistrictPlan;
  utilities: Utilities | null;
  calc: UtilitiesCalc | null;
}
interface Report {
  summary: string;
  notes: string[];
}

/** The Services step: a building's wiring and plumbing, an area's utilities, or a switch between the two. */
/** A country the studio knows, as the status lists it. */
export type Region = { id: string; label: string; currency: string };

export type ServicesFocus = 'electrical' | 'plumbing' | 'extras' | 'all' | 'area';

export default function ServicesStep({ project, version, onChanged, focus }: { project: Project; version: number; onChanged: () => void; focus?: ServicesFocus }) {
  const [has, setHas] = useState<{ area: boolean; building: boolean } | null>(null);
  const [which, setWhich] = useState<'building' | 'area' | null>(null);
  useEffect(() => {
    if (!project.specId) return setHas({ area: false, building: true });
    let live = true;
    // F-216: what the project holds, asked once, so a building never calls /utilities nor an area /services.
    api<{ building: boolean; area: boolean }>(`/projects/${project.id}/kinds`).then(
      (k) => [k.area, k.building] as const,
      () => [false, true] as const,
    ).then(([area, building]) => {
      if (!live) return;
      setHas({ area, building });
      setWhich((cur) => cur ?? (focus === 'area' && area ? 'area' : area && !building ? 'area' : 'building'));
    });
    return () => {
      live = false;
    };
  }, [project.id, project.specId, version]);
  // F-208: the ribbon's Utilities tab opens the area, its Electrical, Plumbing and Mechanical tabs the building.
  useEffect(() => {
    if (!has || !focus) return;
    setWhich(focus === 'area' ? (has.area ? 'area' : 'building') : has.building ? 'building' : 'area');
  }, [focus, has]);
  if (!has || !which) return <div className="placeholder">Loading…</div>;
  return (
    <div className="stack services">
      {has.area && has.building && (
        <div className="segmented" role="group" aria-label="Which services">
          <button aria-pressed={which === 'building'} onClick={() => setWhich('building')}>
            Building: wiring and plumbing
          </button>
          <button aria-pressed={which === 'area'} onClick={() => setWhich('area')}>
            Area: utilities
          </button>
        </div>
      )}
      {which === 'area' && has.area ? (
        <UtilitiesPanel project={project} version={version} onChanged={onChanged} />
      ) : (
        <Suspense fallback={<div className="placeholder">Loading…</div>}>
          <ServicesTab project={project} version={version} onChanged={onChanged} {...(focus && focus !== 'area' ? { focus } : {})} />
        </Suspense>
      )}
    </div>
  );
}

type ToolName = 'select' | 'delete' | FacilityKind;

const START: Idea[] = [
  { label: 'All the utilities', words: 'Design the utilities: water, sewers, storm drains, power, streetlights, telecom and waste.' },
  { label: 'Water and drainage', words: 'Design the water supply, sewers and storm drains.' },
  { label: 'Power and streetlights', words: 'Design the power network and streetlights.' },
];

function UtilitiesPanel({ project, version, onChanged }: { project: Project; version: number; onChanged: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  // F-222: the country's currency and price level, from the AI, so costs are said in its money.
  const [rate, setRate] = useState<{ currency: string; perRupee: number; country: string } | null>(null);
  useEffect(() => {
    if (!project.region) return;
    let live = true;
    api<{ facts: { country: string; prices: { currency: string; perRupee: number } } | null }>(`/country/${project.region}`)
      .then((a) => live && a.facts && setRate({ ...a.facts.prices, country: a.facts.country }))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [project.region]);
  const rupees = (n: number) => localMoney(n, rate);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [report, setReport] = useState<Report | null>(null);
  const [shown, setShown] = useState<UtilityNetwork[] | null>(null);
  const [view, setView] = useState<'map' | '3d'>('map');
  const [tool, setTool] = useState<ToolName>('select');
  const [selected, setSelected] = useState<string | null>(null);
  // F-208: the ribbon's tools.
  const downloadRef = useRef<() => void>(() => {});
  useEffect(() => {
    const on = (e: Event) => {
      const name = (e as CustomEvent<RibbonCommandName>).detail;
      if (name === 'view-map' || name === 'view-plan') setView('map');
      else if (name === 'view-3d') setView('3d');
      else if (name === 'download') downloadRef.current();
    };
    window.addEventListener(RIBBON_COMMAND, on);
    return () => window.removeEventListener(RIBBON_COMMAND, on);
  }, []);

  useEffect(() => {
    setError('');
    api<Data>(`/projects/${project.id}/utilities`)
      .then(setData)
      .catch((failure: Error) => setError(failure.message));
  }, [project.id, version]);

  const networks = data?.utilities?.networks ?? [];
  const visible = shown ?? networks;
  const apply = (d: Data & { report?: Report }) => {
    setData(d);
    if (d.report) setReport(d.report);
    onChanged();
  };
  const edit = async (edits: UtilityEdit[]) => {
    setBusy('Laying the mains again…');
    setError('');
    try {
      apply(await api(`/projects/${project.id}/utilities/edit`, { edits }));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy('');
    }
  };
  const download = (downloadRef.current = () => {
    if (!data?.calc) return;
    const blob = new Blob([utilitiesSvg(data.plan, data.calc, { networks: visible, animate: false, rate })], { type: 'image/svg+xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${data.plan.name.replace(/[^\w-]+/g, '-').toLowerCase()}-utilities.svg`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  /** A text file to the viewer's downloads. */
  const save = (text: string, name: string) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    a.download = `${(data?.plan.name ?? 'area').replace(/[^\w-]+/g, '-').toLowerCase()}-${name}`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  if (error && !data) return <p className="notice error">{error}</p>;
  if (!data) return <div className="placeholder">Loading…</div>;
  const calc = data.calc;
  const t = calc?.totals;
  const facility = data.utilities?.facilities.find((f) => f.facilityId === selected);
  const far = standardsFor(data.utilities?.code).planning.reach.value;

  return (
    <>
      {/* F-233: designing is asked of the assistant, once; a designed area shows only its networks. */}
      {!calc && (
        <AskCard title="No utilities yet" ideas={START}>
          The AI decides where the plants go; the mains are laid under the roads, sized, checked and priced. Add what the place needs before you send it, such as “24-hour water, storm drains to the creek”. Indicative, for a utilities engineer to check.
        </AskCard>
      )}
      {busy && <p className="muted small" role="status">{busy}</p>}
        {error && <p className="notice error">{error}</p>}
        {report && (
          <div className="notice good">
            <p>{report.summary}</p>
            {report.notes.map((n) => (
              <p key={n} className="muted">
                {n}
              </p>
            ))}
          </div>
        )}

      {calc && t && data.utilities && (
        <>
          <div className="svc-tiles">
            <Tile label="People" value={t.population.toLocaleString('en-IN')} sub={`${t.residents.toLocaleString('en-IN')} living there`} />
            {networks.includes('water') && <Tile label="Water" value={`${t.waterMld} MLD`} sub={`${t.reservoirKl.toLocaleString('en-IN')} kl reservoir`} />}
            {networks.includes('sewer') && <Tile label="Sewage" value={`${t.sewageMld} MLD`} sub="to the treatment plant" />}
            {networks.includes('storm') && <Tile label="Storm peak" value={`${t.stormPeak} m³/s`} sub={`${t.harvestM3.toLocaleString('en-IN')} m³ a year to harvest`} />}
            {networks.includes('power') && <Tile label="Power" value={`${t.powerMva} MVA`} sub={`${t.transformers} transformers · ${t.substationMva}`} />}
            {networks.includes('streetlight') && <Tile label="Streetlights" value={t.streetlights.toLocaleString('en-IN')} sub={`${(t.roadLength / 1000).toFixed(1)} km of road`} />}
            {networks.includes('waste') && <Tile label="Waste" value={`${t.wasteTonnes} t/day`} sub="about 55% wet" />}
            {t.solarKwp > 0 && <Tile label="Rooftop solar" value={`${t.solarKwp.toLocaleString('en-IN')} kWp`} sub="on half the roofs" />}
            <Tile label="Cost" value={rupees(t.cost)} sub={t.residents ? `${rupees(t.cost / Math.max(1, t.residents))} a resident` : ''} />
          </div>

          <div className="section-row svc-bar">
            <div className="segmented" role="group" aria-label="Networks shown">
              <button aria-pressed={visible.length === networks.length} onClick={() => setShown(null)}>
                All
              </button>
              {networks.map((n) => (
                <button key={n} aria-pressed={visible.length < networks.length && visible.includes(n)} onClick={() => setShown(toggled(visible, networks, n))}>
                  <span className="swatch" style={{ background: NETWORK_COLORS[n] }} /> {NETWORK_LABELS[n]}
                </button>
              ))}
            </div>
            <div className="segmented" role="group" aria-label="View">
              <button aria-pressed={view === 'map'} onClick={() => setView('map')}>
                Map
              </button>
              <button aria-pressed={view === '3d'} onClick={() => setView('3d')}>
                3D
              </button>
            </div>
            <select aria-label="Standards" value={data.utilities.code ?? 'IN'} onChange={(e) => void edit([{ op: 'set', code: e.target.value as 'IN' }])}>
              <option value="IN">India (CPHEEO, URDPFI)</option>
              <option value="US">US (AWWA, Ten States)</option>
              <option value="EU">Europe (EN 805, EN 752)</option>
            </select>
            <select aria-label="Water supply" value={data.utilities.supply ?? '24x7'} onChange={(e) => void edit([{ op: 'set', supply: e.target.value as '24x7' }])}>
              <option value="24x7">Water 24×7</option>
              <option value="intermittent">Water some hours a day</option>
            </select>
            <button onClick={download}>Download map</button>
            {calc.models.water && <button onClick={() => save(toEpanet(calc.models.water!, `${data.plan.name}: water`), 'water.inp')} title="Opens in EPANET, WaterGEMS or InfoWater">Water for EPANET</button>}
            {calc.models.sewer && <button onClick={() => save(toSwmm(calc.models.sewer!, `${data.plan.name}: sewers`, 'sewer'), 'sewer.inp')} title="Opens in SWMM or SewerGEMS">Sewers for SWMM</button>}
            {calc.models.storm && <button onClick={() => save(toSwmm(calc.models.storm!, `${data.plan.name}: storm drains`, 'storm'), 'storm.inp')} title="Opens in SWMM">Drains for SWMM</button>}
            {calc.models.power && <button onClick={() => save(toPandapower(calc.models.power!, `${data.plan.name}: power`), 'power.py')} title="A pandapower script that runs a load flow">Power for pandapower</button>}
          </div>

          {view === 'map' ? (
            <div className="svc-editor">
              <div className="svc-toolbox" role="toolbar" aria-label="Utilities toolbox">
                {(['select', 'delete', ...FACILITY_KINDS] as ToolName[]).map((k) => (
                  <button key={k} className={`svc-tool ${tool === k ? 'on' : ''}`} onClick={() => setTool(k)} title={k === 'select' ? 'Drag a plant to move it' : k === 'delete' ? 'Click a plant to remove it' : `Click the map to add a ${FACILITY_INFO[k as FacilityKind].label.toLowerCase()}`}>
                    {k === 'select' ? 'Select & move' : k === 'delete' ? 'Delete' : `+ ${FACILITY_INFO[k as FacilityKind].label}`}
                  </button>
                ))}
              </div>
              <UtilityMap
                rate={rate}
                data={{ ...data, calc }}
                networks={visible}
                tool={tool}
                selected={selected}
                onSelect={setSelected}
                onEdit={(e) => {
                  void edit([e]);
                  if (e.op === 'remove') setSelected(null);
                }}
              />
              <aside className="svc-side">
                {facility ? (
                  <div className="card">
                    <h3>{facility.name ?? FACILITY_INFO[facility.kind].label}</h3>
                    <p className="muted">
                      {FACILITY_INFO[facility.kind].label} · {facility.facilityId}
                    </p>
                    <label>
                      Name
                      <input
                        defaultValue={facility.name ?? ''}
                        key={facility.facilityId}
                        onBlur={(e) => {
                          const name = e.target.value.trim();
                          if (name && name !== facility.name) void edit([{ op: 'rename', id: facility.facilityId, name }]);
                        }}
                      />
                    </label>
                    <button className="danger" onClick={() => (void edit([{ op: 'remove', id: facility.facilityId }]), setSelected(null))}>
                      Remove
                    </button>
                  </div>
                ) : (
                  <p className="muted">Drag a plant to move it; the mains re-lay under the roads. Pick a plant from the toolbox and click the map to add one.</p>
                )}
                <div className="card">
                  <h3>Checks</h3>
                  <ul className="svc-checks">
                    {calc.warnings.map((w, i) => (
                      <li key={i} className={w.level}>
                        <strong>{w.level === 'error' ? 'Fix' : w.level === 'warn' ? 'Check' : 'Note'}</strong> {w.text}
                        {w.rule && <span className="muted small svc-rule"> {w.rule}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              </aside>
            </div>
          ) : (
            <Utilities3D plan={data.plan} calc={calc} networks={visible} />
          )}

          {calc.reach.length > 0 && (
            <section className="card">
              <h3>Reach from homes, by road</h3>
              <p className="muted">
                By road: a school within {far.school} m, a park within {far.park} m, shops within {far.shops} m, health within {far.health} m, a bus route within {far.bus} m. {standardsFor(data.utilities?.code).planning.reach.source}.
              </p>
              <div className="svc-scroll">
                <table className="svc-table">
                  <thead>
                    <tr>
                      <th>Plot</th>
                      <th>People</th>
                      <th>School</th>
                      <th>Park</th>
                      <th>Shops</th>
                      <th>Health</th>
                      <th>Bus</th>
                    </tr>
                  </thead>
                  <tbody>
                    {calc.reach.slice(0, 200).map((r) => (
                      <tr key={r.parcelId}>
                        <td>{r.name}</td>
                        <td>{r.residents.toLocaleString('en-IN')}</td>
                        <Dist d={r.school} max={far.school} />
                        <Dist d={r.park} max={far.park} />
                        <Dist d={r.shops} max={far.shops} />
                        <Dist d={r.health} max={far.health} />
                        <Dist d={r.bus} max={far.bus} />
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section className="card">
            <h3>Quantities and cost</h3>
            <p className="muted">
              Rough 2026 rates{rate ? `, in ${rate.currency} by the AI’s price level for ${rate.country}` : ', in rupees'}. Sized to Indian city norms (CPHEEO water and sewer manuals, URDPFI planning); the local authority’s own may differ. Phase 1, plants and trunk mains: {rupees(t.costByPhase[0])}; phase 2, mains: {rupees(t.costByPhase[1])}; phase 3, connections and fittings: {rupees(t.costByPhase[2])}.
            </p>
            <div className="svc-scroll">
              <table className="svc-table">
                <thead>
                  <tr>
                    <th>Network</th>
                    <th>Item</th>
                    <th>Qty</th>
                    <th>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {[...calc.items]
                    .sort((a, b) => a.network.localeCompare(b.network) || b.amount - a.amount)
                    .map((i) => (
                      <tr key={`${i.network}|${i.name}|${i.rate}`}>
                        <td>{i.network in NETWORK_LABELS ? NETWORK_LABELS[i.network as UtilityNetwork] : i.network === 'fire' ? 'Fire' : 'Planning'}</td>
                        <td>{i.name}</td>
                        <td>
                          {i.qty.toLocaleString('en-IN')} {i.unit}
                        </td>
                        <td>{rupees(i.amount)}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </>
  );
}

/** Show one more network, or one fewer; from all, just the one clicked; none left means all again. */
function toggled(visible: UtilityNetwork[], all: UtilityNetwork[], n: UtilityNetwork): UtilityNetwork[] | null {
  if (visible.length === all.length) return [n];
  const next = visible.includes(n) ? visible.filter((x) => x !== n) : [...visible, n];
  return next.length === 0 || next.length === all.length ? null : next;
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="svc-tile">
      <span className="muted">{label}</span>
      <strong>{value}</strong>
      {sub && <span className="muted small">{sub}</span>}
    </div>
  );
}

function Dist({ d, max }: { d: number | null; max: number }) {
  return <td className={d === null || d > max ? 'bad' : ''}>{d === null ? 'none' : `${d.toLocaleString('en-IN')} m`}</td>;
}

/** The map: the drawing underneath, and the plants on top to drag, click or add to. */
function UtilityMap({
  data,
  networks,
  tool,
  selected,
  onSelect,
  onEdit,
  rate,
}: {
  rate: { currency: string; perRupee: number } | null;
  data: Data & { calc: UtilitiesCalc };
  networks: UtilityNetwork[];
  tool: ToolName;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onEdit: (e: UtilityEdit) => void;
}) {
  const frame = useMemo(() => mapFrame(data.plan, 1400), [data.plan]);
  const svg = useMemo(() => utilitiesSvg(data.plan, data.calc, { networks, rate }), [data.plan, data.calc, networks, rate]);
  const over = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<{ id: string; at: Point } | null>(null);
  const toPlan = (e: ReactPointerEvent): Point => {
    const box = over.current!.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * frame.width;
    const y = ((e.clientY - box.top) / box.height) * (frame.height + 120);
    const p = frame.back(x, y);
    return [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10];
  };
  const facilities = data.utilities?.facilities ?? [];
  return (
    <div className="svc-map" style={{ position: 'relative' }}>
      <div className="svc-plan" dangerouslySetInnerHTML={{ __html: svg }} />
      <svg
        ref={over}
        className={`svc-over tool-${tool}`}
        viewBox={`0 0 ${frame.width} ${frame.height + 120}`}
        onPointerDown={(e) => {
          if (tool !== 'select' && tool !== 'delete' && (e.target as Element).tagName === 'svg') onEdit({ op: 'add', kind: tool, at: toPlan(e) });
          else if ((e.target as Element).tagName === 'svg') onSelect(null);
        }}
        onPointerMove={(e) => {
          if (drag) setDrag({ ...drag, at: toPlan(e) });
        }}
        onPointerUp={() => {
          if (drag) {
            const f = facilities.find((x) => x.facilityId === drag.id);
            if (f && Math.hypot(f.at[0] - drag.at[0], f.at[1] - drag.at[1]) > 1) onEdit({ op: 'move', id: drag.id, at: drag.at });
            setDrag(null);
          }
        }}
      >
        {facilities.map((f) => {
          const [x, y] = frame.pt(drag?.id === f.facilityId ? drag.at : f.at);
          const info = FACILITY_INFO[f.kind];
          const w = 16 + info.symbol.length * 11;
          return (
            <g
              key={f.facilityId}
              className={`svc-handle ${selected === f.facilityId ? 'sel' : ''}`}
              onPointerDown={(e) => {
                e.stopPropagation();
                if (tool === 'delete') return onEdit({ op: 'remove', id: f.facilityId });
                onSelect(f.facilityId);
                if (tool === 'select') {
                  setDrag({ id: f.facilityId, at: f.at });
                  try {
                    over.current?.setPointerCapture(e.pointerId);
                  } catch {
                    // A pointer that cannot be captured still drags while it stays over the map.
                  }
                }
              }}
            >
              <rect x={x - w / 2 - 4} y={y - 19} width={w + 8} height={38} rx={10} fill="transparent" stroke={selected === f.facilityId ? '#f5a524' : 'transparent'} strokeWidth={3} />
              {drag?.id === f.facilityId && (
                <rect x={x - w / 2} y={y - 15} width={w} height={30} rx={8} fill={info.network === 'transit' ? '#455a64' : NETWORK_COLORS[info.network]} opacity={0.8} />
              )}
              <title>{f.name ?? info.label}</title>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** The area in 3D: its ground, roads and blocks faint, the networks under it with their flows. */
function Utilities3D({ plan, calc, networks }: { plan: DistrictPlan; calc: UtilitiesCalc; networks: UtilityNetwork[] }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<ReturnType<typeof buildUtilities> | null>(null);
  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    el.append(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#f3f1ec');
    const xs = plan.boundary.map((p) => p[0]);
    const ys = plan.boundary.map((p) => p[1]);
    const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 50);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.5, span * 10);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    scene.add(new THREE.HemisphereLight('#ffffff', '#b9b2a6', 2.6));
    const to = (x: number, y: number, z: number) => new THREE.Vector3(x, z, -y);
    const flat = (polygon: readonly Point[], color: string, opacity: number, y: number) => {
      const geo = new THREE.ShapeGeometry(new THREE.Shape(polygon.map((p) => new THREE.Vector2(p[0], p[1]))));
      geo.rotateX(-Math.PI / 2);
      geo.translate(0, y, 0);
      const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide }));
      scene.add(mesh);
    };
    flat(plan.boundary, '#d9d4c8', 0.35, 0);
    for (const road of plan.roads)
      for (let i = 1; i < road.centerline.length; i++) {
        const a = road.centerline[i - 1]!;
        const b = road.centerline[i]!;
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const n: Point = [(-(b[1] - a[1]) / len) * (road.width / 2), ((b[0] - a[0]) / len) * (road.width / 2)];
        flat([[a[0] + n[0], a[1] + n[1]], [b[0] + n[0], b[1] + n[1]], [b[0] - n[0], b[1] - n[1]], [a[0] - n[0], a[1] - n[1]]], '#8f96a0', 0.35, 0.02);
      }
    const blocks = new THREE.MeshLambertMaterial({ color: '#ffffff', transparent: true, opacity: 0.18, depthWrite: false });
    for (const p of withMapBuildings(plan).parcels) {
      if (!p.footprint || p.height <= 0) continue;
      const geo = new THREE.ExtrudeGeometry(new THREE.Shape(p.footprint.map((q) => new THREE.Vector2(q[0], q[1]))), { depth: p.height, bevelEnabled: false });
      geo.rotateX(-Math.PI / 2);
      scene.add(new THREE.Mesh(geo, blocks));
    }
    const u = buildUtilities(THREE, calc, { to, exaggerate: Math.max(2.5, span / 400) });
    view.current = u;
    u.show(networks);
    scene.add(u.group);
    const c = to((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2, 0);
    camera.position.set(c.x + span * 0.35, span * 0.55, c.z + span * 0.6);
    controls.target.copy(c);
    const resize = () => {
      const w = el.clientWidth;
      const h = Math.max(420, Math.round(w * 0.58));
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    let last = performance.now();
    let raf = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      u.update(dt);
      controls.update();
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      u.dispose();
      controls.dispose();
      renderer.dispose();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) {
          m.geometry.dispose();
          (m.material as THREE.Material).dispose?.();
        }
      });
      renderer.domElement.remove();
      view.current = null;
    };
    // The networks shown change without a rebuild, below.
  }, [plan, calc]);
  useEffect(() => view.current?.show(networks), [networks]);
  return <div ref={host} className="svc-3d-host" />;
}
