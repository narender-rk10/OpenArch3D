/**
 * F-199: the Services step. Electrical wiring and plumbing as parts of the project: say what was built
 * or is wanted and the model designs it; then edit by hand with the toolbox, on the plan, while every
 * cable and pipe re-routes as you drag, and see it in 3D with power and water flowing.
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { applyServiceEdits, computeServices, ELECTRIC, FIXTURE, servicesSvg, type ServiceEdit, type ServicesCalc } from '@openarch3d/services';
import { buildServices } from '@openarch3d/services/three';
import type { Layout2D } from '@openarch3d/compiler-2d';
import type { Services } from '@openarch3d/spec';
import { api, type Project } from './api.js';
import './services.css';

type System = 'electrical' | 'plumbing' | 'both';
interface Data {
  layouts: Layout2D[];
  services: Services | null;
  calc: ServicesCalc | null;
}
interface Report {
  summary: string;
  notes: string[];
}

const E_TOOLS = ['switch', 'socket', 'socket2', 'power', 'light', 'fan', 'ac', 'geyser', 'data', 'light_wall', 'socket_wet'] as const;
const P_TOOLS = ['wc', 'basin', 'shower', 'sink', 'washer', 'tap', 'trap', 'heater'] as const;
type ToolName = 'select' | 'delete' | (typeof E_TOOLS)[number] | (typeof P_TOOLS)[number];
const toolLabel = (t: ToolName) =>
  t === 'select' ? 'Select & move' : t === 'delete' ? 'Delete' : t === 'trap' ? 'Floor trap' : t === 'heater' ? 'Water heater' : t in ELECTRIC ? ELECTRIC[t as keyof typeof ELECTRIC].label : FIXTURE[t as keyof typeof FIXTURE].label;

const EXAMPLES = ['A 3BHK we built in Pune: ACs in all bedrooms and the living room, geysers in both bathrooms, a chimney and microwave in the kitchen, an inverter.', 'Plumbing only: WC, basin and shower in each bathroom, a sink and a washing machine point, solar hot water on the roof.'];

export default function ServicesTab({ project, version, onChanged }: { project: Project; version: number; onChanged: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [report, setReport] = useState<Report | null>(null);
  const [brief, setBrief] = useState('');
  const [want, setWant] = useState({ electrical: true, plumbing: true });
  const [system, setSystem] = useState<System>('both');
  const [levelId, setLevelId] = useState('');
  const [view, setView] = useState<'plan' | '3d'>('plan');
  const [tool, setTool] = useState<ToolName>('select');
  const [selected, setSelected] = useState<string | null>(null);
  /** While dragging: the services as they would be, routed live in the page. */
  const [draft, setDraft] = useState<Services | null>(null);

  useEffect(() => {
    if (!project.specId) return;
    setError('');
    api<Data>(`/projects/${project.id}/services`)
      .then((d) => {
        setData(d);
        setLevelId((cur) => (d.layouts.some((l) => l.level.levelId === cur) ? cur : (d.layouts[0]?.level.levelId ?? '')));
      })
      .catch((failure: Error) => setError(failure.message));
  }, [project.id, project.specId, version]);

  const services = draft ?? data?.services ?? null;
  const calc = useMemo(() => (draft && data ? computeServices(draft, data.layouts) : (data?.calc ?? null)), [draft, data]);
  const layout = data?.layouts.find((l) => l.level.levelId === levelId) ?? data?.layouts[0];

  if (!project.specId) return <div className="placeholder">The wiring and plumbing follow the plan's rooms: make a plan first.</div>;
  if (error && !data) return <p className="notice bad">{error}</p>;
  if (!data || !layout) return <div className="placeholder">Loading the services…</div>;

  const design = async (rulesOnly = false) => {
    const systems = (['electrical', 'plumbing'] as const).filter((s) => want[s]);
    if (!systems.length) return setError('Pick wiring, plumbing or both.');
    setBusy(rulesOnly ? 'Laying it out…' : 'The model is designing it…');
    setError('');
    try {
      const r = await api<Data & { report: Report }>(`/projects/${project.id}/services`, { systems, ...(brief.trim() ? { brief: brief.trim() } : {}), ...(rulesOnly ? { rulesOnly } : {}) });
      setData(r);
      setReport(r.report);
      setSystem(systems.length === 2 ? 'both' : systems[0]!);
      onChanged();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy('');
    }
  };
  const edit = async (edits: ServiceEdit[]) => {
    setError('');
    try {
      const r = await api<Data & { report: Report }>(`/projects/${project.id}/services/edit`, { edits });
      setData(r);
      setDraft(null);
      onChanged();
    } catch (failure) {
      setDraft(null);
      setError((failure as Error).message);
    }
  };
  const preview = (edits: ServiceEdit[]) => {
    if (!data?.services) return;
    try {
      setDraft(applyServiceEdits(data.services, edits, data.layouts));
    } catch {
      // A move the plan cannot take is simply not previewed.
    }
  };

  const designer = (
    <div className="card svc-ask">
      <h3 className="section-title">{services ? 'Design again' : 'Electrical wiring and plumbing'}</h3>
      <p className="muted small">Say what you built, or what you want: the rooms are known from the plan. The model decides what goes where; every cable and pipe is then routed along the walls, sized and checked.</p>
      <textarea aria-label="What was built or is wanted" rows={3} value={brief} placeholder={EXAMPLES[0]} onChange={(e) => setBrief(e.target.value)} />
      <div className="svc-examples">
        {EXAMPLES.map((text) => (
          <button key={text} className="chip" onClick={() => setBrief(text)}>
            {text.slice(0, 52)}…
          </button>
        ))}
      </div>
      <div className="section-row">
        <label>
          <input type="checkbox" checked={want.electrical} onChange={(e) => setWant({ ...want, electrical: e.target.checked })} /> Electrical wiring
        </label>
        <label>
          <input type="checkbox" checked={want.plumbing} onChange={(e) => setWant({ ...want, plumbing: e.target.checked })} /> Plumbing
        </label>
        <span className="spacer" />
        <button className="button" disabled={!!busy} onClick={() => void design(true)}>
          Usual layout, no AI
        </button>
        <button className="button primary" disabled={!!busy} onClick={() => void design()}>
          {busy || 'Design with AI'}
        </button>
      </div>
    </div>
  );

  if (!services) return <div className="stack services">{designer}{error && <p className="notice bad">{error}</p>}</div>;

  const tools: ToolName[] = ['select', ...(system !== 'plumbing' ? E_TOOLS : []), ...(system !== 'electrical' ? P_TOOLS : []), 'delete'];
  const onPlanClick = (at: [number, number], hit: string | null) => {
    if (tool === 'select') return setSelected(hit);
    if (tool === 'delete') {
      if (hit && hit !== 'board') void edit([{ op: 'remove', id: hit }]);
      return;
    }
    const kind = tool === 'heater' ? 'geyser' : tool;
    void edit([{ op: 'add', kind, levelId: layout.level.levelId, at, ...(tool === 'heater' ? { system: 'plumbing' as const } : {}) } as ServiceEdit]);
  };
  const point = services.electrical?.points.find((p) => p.id === selected);
  const node = services.plumbing?.nodes.find((n) => n.id === selected);
  const download = () => {
    const svg = servicesSvg(layout, calc!, { system, title: `${system === 'plumbing' ? 'Plumbing' : system === 'electrical' ? 'Electrical' : 'Services'} layout: ${project.title}` });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    a.download = `${system}-${layout.level.levelId}.svg`;
    a.click();
  };

  return (
    <div className="stack services">
      {report && <p className="notice">{report.summary}{report.notes.length ? ` ${report.notes.join(' ')}` : ''}</p>}
      {error && <p className="notice bad" role="alert">{error}</p>}
      <div className="section-row svc-bar">
        <div className="segmented" role="group" aria-label="Which services">
          {(['electrical', 'plumbing', 'both'] as const).map((s) => (
            <button key={s} aria-pressed={system === s} onClick={() => setSystem(s)} disabled={(s === 'electrical' && !services.electrical) || (s === 'plumbing' && !services.plumbing)}>
              {s === 'electrical' ? 'Wiring' : s === 'plumbing' ? 'Plumbing' : 'Both'}
            </button>
          ))}
        </div>
        <div className="segmented" role="group" aria-label="View">
          <button aria-pressed={view === 'plan'} onClick={() => setView('plan')}>Plan</button>
          <button aria-pressed={view === '3d'} onClick={() => setView('3d')}>3D</button>
        </div>
        {data.layouts.length > 1 && (
          <select aria-label="Level" value={layout.level.levelId} onChange={(e) => setLevelId(e.target.value)}>
            {data.layouts.map((l) => (
              <option key={l.level.levelId} value={l.level.levelId}>{l.level.name}</option>
            ))}
          </select>
        )}
        <span className="spacer" />
        {services.electrical && <button className="button small" onClick={() => void edit([{ op: 'regroup' }])}>Regroup circuits</button>}
        <button className="button small" onClick={download}>Download drawing</button>
      </div>
      {view === 'plan' ? (
        <div className="svc-editor">
          <div className="svc-toolbox" role="toolbar" aria-label="Toolbox">
            {tools.map((t) => (
              <button key={t} className={`svc-tool${tool === t ? ' on' : ''}`} aria-pressed={tool === t} title={toolLabel(t)} onClick={() => setTool(t)}>
                {toolLabel(t)}
              </button>
            ))}
          </div>
          <PlanEditor layout={layout} calc={calc!} system={system} selected={selected} tool={tool} onClick={onPlanClick} onDrag={(id, at) => preview([{ op: 'move', id, at }])} onDrop={(id, at) => void edit([{ op: 'move', id, at }])} />
          <aside className="svc-side">
            {point || node || selected === 'board' ? (
              <div className="card">
                <h3 className="section-title">{selected === 'board' ? 'Distribution board' : point ? ELECTRIC[point.kind].label : node!.fixture ? FIXTURE[node!.fixture].label : node!.label ?? node!.kind}</h3>
                <p className="muted small">{selected}. Drag it on the plan to move it; its run follows.</p>
                {point && (
                  <label className="small">
                    Circuit{' '}
                    <select value={point.circuitId ?? ''} onChange={(e) => void edit([{ op: 'set', id: point.id, circuitId: e.target.value }])}>
                      {services.electrical!.circuits.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </label>
                )}
                {(point || node) && (
                  <label className="small">
                    Height above floor (m){' '}
                    <input type="number" step="0.05" min="0" max="10" defaultValue={(point?.height ?? node?.height ?? 0).toFixed(2)} key={selected} onBlur={(e) => void edit([{ op: 'set', id: selected!, height: Number(e.target.value) }])} />
                  </label>
                )}
                {node?.kind === 'fixture' && (
                  <label className="small">
                    <input type="checkbox" checked={!!node.hot} onChange={(e) => void edit([{ op: 'set', id: node.id, hot: e.target.checked }])} /> Hot water
                  </label>
                )}
                {selected !== 'board' && <button className="button danger" onClick={() => void edit([{ op: 'remove', id: selected! }]).then(() => setSelected(null))}>Delete</button>}
              </div>
            ) : (
              <p className="muted small">Pick a tool, then click the plan to add it on the nearest wall. With Select, drag a point to move it, or click it to change it.</p>
            )}
            <Checks calc={calc!} onPick={(ref) => setSelected(ref?.split(':')[1] ?? null)} />
          </aside>
        </div>
      ) : (
        <Services3D layouts={data.layouts} calc={calc!} system={system} />
      )}
      {calc!.circuits.length > 0 && system !== 'plumbing' && <Circuits calc={calc!} onEdit={(e) => void edit([e])} />}
      <Quantities calc={calc!} system={system} />
      {designer}
    </div>
  );
}

const PX = 46;
function PlanEditor({ layout, calc, system, selected, tool, onClick, onDrag, onDrop }: { layout: Layout2D; calc: ServicesCalc; system: System; selected: string | null; tool: ToolName; onClick: (at: [number, number], hit: string | null) => void; onDrag: (id: string, at: [number, number]) => void; onDrop: (id: string, at: [number, number]) => void }) {
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ id: string; moved: boolean; at: [number, number] } | null>(null);
  const pts = layout.wallPolys.flatMap((w) => w.polygon);
  const minX = Math.min(...pts.map((p) => p[0])) - 1;
  const maxX = Math.max(...pts.map((p) => p[0])) + 1;
  const minY = Math.min(...pts.map((p) => p[1])) - 1;
  const maxY = Math.max(...pts.map((p) => p[1])) + 1;
  const W = (maxX - minX) * PX;
  const H = (maxY - minY) * PX;
  const X = (x: number) => (x - minX) * PX;
  const Y = (y: number) => (maxY - y) * PX;
  const P = (p: readonly number[]) => `${X(p[0]!).toFixed(1)},${Y(p[1]!).toFixed(1)}`;
  const toPlan = (e: { clientX: number; clientY: number }): [number, number] => {
    const svg = svgRef.current!;
    const box = svg.getBoundingClientRect();
    const sx = ((e.clientX - box.left) / box.width) * W;
    const sy = ((e.clientY - box.top) / box.height) * H;
    return [Math.round((sx / PX + minX) * 1000) / 1000, Math.round((maxY - sy / PX) * 1000) / 1000];
  };
  const levelId = layout.level.levelId;
  const runs = calc.runs.filter((r) => r.levelId === levelId && r.path.length >= 2 && (system === 'both' || (system === 'electrical') === (r.system === 'cable')));
  const marks = calc.marks.filter((m) => m.levelId === levelId && (system === 'both' || m.system === system));
  const down = (id: string) => (e: ReactPointerEvent) => {
    e.stopPropagation();
    if (tool !== 'select') return onClick(toPlan(e), id);
    (e.target as Element).setPointerCapture?.(e.pointerId);
    drag.current = { id, moved: false, at: toPlan(e) };
  };
  const move = (e: ReactPointerEvent) => {
    if (!drag.current) return;
    drag.current.moved = true;
    drag.current.at = toPlan(e);
    onDrag(drag.current.id, drag.current.at);
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.moved) onDrop(d.id, d.at);
    else onClick(d.at, d.id);
  };
  return (
    <svg ref={svgRef} className={`svc-plan tool-${tool}`} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Services on ${layout.level.name}`} onPointerMove={move} onPointerUp={up} onPointerDown={(e) => !drag.current && onClick(toPlan(e), null)}>
      {layout.rooms.map((r) => <polygon key={r.roomId} className="svc-room" points={r.polygon.map(P).join(' ')} />)}
      {layout.wallPolys.map((w) => <polygon key={w.wallId} className="svc-wall" points={w.polygon.map(P).join(' ')} />)}
      {layout.rooms.map((r) => {
        const xs = r.polygon.map((p) => p[0]);
        const ys = r.polygon.map((p) => p[1]);
        return (
          <text key={r.roomId} className="svc-room-label" x={X((Math.min(...xs) + Math.max(...xs)) / 2)} y={Y((Math.min(...ys) + Math.max(...ys)) / 2)}>
            {r.label}
          </text>
        );
      })}
      {runs.map((r, i) => {
        const points = r.path.map(P).join(' ');
        const w = r.system === 'cable' ? 2.2 : r.system === 'drain' ? (r.size.endsWith('110') ? 5 : 3.6) : 2.8;
        return (
          <g key={i}>
            <polyline className={`svc-run ${r.system}`} points={points} stroke={r.color} strokeWidth={w} />
            <polyline className="svc-flow" points={points} strokeWidth={Math.max(1.4, w - 0.8)} />
          </g>
        );
      })}
      {marks.map((m) => {
        const big = m.kind === 'board' || m.kind === 'stack' || m.kind === 'tank';
        return (
          <g key={m.id} className={`svc-mark${selected === m.id ? ' sel' : ''}`} transform={`translate(${X(m.at[0]).toFixed(1)} ${Y(m.at[1]).toFixed(1)})`} onPointerDown={down(m.id)}>
            <title>{m.label}</title>
            {big ? <rect x={-14} y={-9} width={28} height={18} rx={3} className="big" /> : <circle r={9.5} stroke={m.color} />}
            <text y={3}>{m.symbol}</text>
          </g>
        );
      })}
    </svg>
  );
}

function Checks({ calc, onPick }: { calc: ServicesCalc; onPick: (ref: string | undefined) => void }) {
  if (!calc.warnings.length) return <p className="notice good small">Every check passes: breakers suit their cables, wet areas are protected, drains fall to the stack.</p>;
  return (
    <div className="card">
      <h3 className="section-title">Checks ({calc.warnings.length})</h3>
      <ul className="svc-checks">
        {calc.warnings.slice(0, 20).map((w, i) => (
          <li key={i} className={w.level}>
            <button className="link" onClick={() => onPick(w.ref)}>
              <strong>{w.level === 'error' ? 'Fix' : w.level === 'warn' ? 'Check' : 'Note'}:</strong> {w.text}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Circuits({ calc, onEdit }: { calc: ServicesCalc; onEdit: (edit: ServiceEdit) => void }) {
  return (
    <div className="card">
      <h3 className="section-title">Circuits · {calc.totals.boardSize}-way board · {(calc.totals.loadW / 1000).toFixed(1)} kW</h3>
      <div className="table-wrap">
        <table className="svc-table">
          <thead>
            <tr><th>Circuit</th><th>Breaker</th><th>Cable</th><th>Points</th><th>Load</th><th>Current</th><th>Cable run</th><th>Voltage drop</th></tr>
          </thead>
          <tbody>
            {calc.circuits.map((c) => (
              <tr key={c.circuit.id}>
                <td><span className="swatch" style={{ background: c.color }} aria-hidden="true" /> {c.circuit.name}</td>
                <td>
                  <select aria-label={`Breaker of ${c.circuit.name}`} value={`${c.circuit.breaker.type} ${c.circuit.breaker.rating}`} onChange={(e) => { const [type, rating] = e.target.value.split(' '); onEdit({ op: 'circuit', id: c.circuit.id, breaker: { type: type as 'MCB', rating: Number(rating) } }); }}>
                    {['MCB', 'RCBO'].flatMap((t) => [6, 10, 16, 20, 25, 32].map((r) => <option key={`${t}${r}`} value={`${t} ${r}`}>{t} {r} A</option>))}
                  </select>
                </td>
                <td>
                  <select aria-label={`Cable of ${c.circuit.name}`} value={c.circuit.cable} onChange={(e) => onEdit({ op: 'circuit', id: c.circuit.id, cable: e.target.value })}>
                    {['3x1.5', '3x2.5', '3x4', '3x6', '3x10'].map((cab) => <option key={cab} value={cab}>{cab} mm²</option>)}
                  </select>
                </td>
                <td>{c.points}</td>
                <td>{Math.round(c.loadW)} W</td>
                <td>{c.currentA.toFixed(1)} A</td>
                <td>{c.cableM} m</td>
                <td className={c.dropPct !== null && c.dropPct > 5 ? 'bad' : ''}>{c.dropPct === null ? '' : `${c.dropPct.toFixed(2)}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Quantities({ calc, system }: { calc: ServicesCalc; system: System }) {
  const groups = system === 'electrical' ? ['Cable', 'Conduit', 'Devices', 'Board'] : system === 'plumbing' ? ['Fixtures', 'Cold water', 'Hot water', 'Drainage'] : null;
  const items = calc.items.filter((i) => !groups || groups.includes(i.group));
  if (!items.length) return null;
  return (
    <div className="card">
      <h3 className="section-title">Bill of quantities</h3>
      <p className="muted small">Lengths include drops to each point and a 15% reserve on cable. For pricing, add your rates.</p>
      <div className="table-wrap">
        <table className="svc-table">
          <thead><tr><th>Group</th><th>Item</th><th>Quantity</th></tr></thead>
          <tbody>
            {items.map((i) => (
              <tr key={`${i.group}${i.name}`}><td>{i.group}</td><td>{i.name}</td><td>{i.qty} {i.unit === 'm' ? 'm' : 'nos'}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** The building as glass, with the services inside it and their flows moving. */
function Services3D({ layouts, calc, system }: { layouts: Layout2D[]; calc: ServicesCalc; system: System }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    el.append(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#f3f1ec');
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 500);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    scene.add(new THREE.HemisphereLight('#ffffff', '#b9b2a6', 2.4));
    const ghost = new THREE.MeshLambertMaterial({ color: '#d8d3ca', transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide });
    const floorMat = new THREE.MeshLambertMaterial({ color: '#e6e0d6', transparent: true, opacity: 0.55, depthWrite: false });
    const edges = new THREE.LineBasicMaterial({ color: '#9aa5b1', transparent: true, opacity: 0.6 });
    const to = (x: number, y: number, z: number) => new THREE.Vector3(x, z, -y);
    const box = new THREE.Box3();
    for (const l of layouts) {
      for (const w of l.wallPolys) {
        const shape = new THREE.Shape(w.polygon.map((p) => new THREE.Vector2(p[0], p[1])));
        const geo = new THREE.ExtrudeGeometry(shape, { depth: l.level.height, bevelEnabled: false });
        geo.rotateX(-Math.PI / 2);
        geo.translate(0, l.level.elevation, 0);
        scene.add(new THREE.Mesh(geo, ghost));
        scene.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), edges));
        box.expandByObject(scene.children.at(-1)!);
      }
      for (const r of l.rooms) {
        const shape = new THREE.Shape(r.polygon.map((p) => new THREE.Vector2(p[0], p[1])));
        const geo = new THREE.ShapeGeometry(shape);
        geo.rotateX(-Math.PI / 2);
        geo.translate(0, l.level.elevation - 0.01, 0);
        scene.add(new THREE.Mesh(geo, floorMat));
      }
    }
    const services = buildServices(THREE, calc, { to });
    services.show(system);
    scene.add(services.group);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3()).length();
    camera.position.set(center.x + size * 0.55, center.y + size * 0.7, center.z + size * 0.65);
    controls.target.copy(center);
    const resize = () => {
      const w = el.clientWidth;
      const h = Math.max(380, Math.round(w * 0.6));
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
      services.update(dt);
      controls.update();
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      services.dispose();
      controls.dispose();
      renderer.dispose();
      el.replaceChildren();
    };
  }, [layouts, calc, system]);
  return (
    <div className="card svc-3d">
      <div ref={host} className="svc-3d-host" aria-label="The services in 3D" />
      <p className="muted small">Drag to turn, scroll to zoom. Beads show the flow: power out from the board, water out to the taps, waste down to the stack.</p>
    </div>
  );
}
