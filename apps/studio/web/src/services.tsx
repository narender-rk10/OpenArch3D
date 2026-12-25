/**
 * F-199, F-237: a building's services: wiring, plumbing, air conditioning and the rest, on one page. The assistant
 * designs them; here they are seen in 3D and on the plan and changed by hand, with their tables underneath.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { addStacks, applyServiceEdits, cite, CODE_NAMES, computeServices, rulesWith, isElectric, ELECTRIC, FIXTURE, roomLabelSpot, servicesIsometrics, servicesSvg, type IsometricSheet, type P3, type Run, type ServiceEdit, type ServicesCalc } from '@openarch3d/services';
import { EXTRA_NAMES, servicesChoices, plainWiring, servicesLegend, type ServicesShow } from '@openarch3d/services/three';
import type { Layout2D } from '@openarch3d/compiler-2d';
import type { ExtraSystem, Services } from '@openarch3d/spec';
import { FullScreenButton } from './full-screen.js';
import { api, type Project } from './api.js';
import { AskCard, type Idea } from './ask-card.js';
import { ColourKey, useNarrow } from './colour-key.js';
import { modelLevels } from './model-geometry.js';
import { waysOf, type ServicePick, type ServicesEditing } from './model-services.js';
import ModelView, { type Look } from './model-view.js';
import './model-editor.css';
import './services.css';

type System = 'electrical' | 'plumbing' | 'both' | 'extras';

/** F-233: what to ask for when a system has no design yet. */
const WIRING: Idea = { label: 'Wiring', words: 'Design the electrical wiring.' };
const PLUMBING: Idea = { label: 'Plumbing', words: 'Design the plumbing.' };
const AIR: Idea = { label: 'AC and ventilation', words: 'Design the air conditioning and ventilation, with the wiring and plumbing they need.' };
const REST: Idea = { label: 'Tanks, solar, gas and the rest', words: 'Add tanks and a pump, rooftop solar, earthing, smoke detectors, Wi-Fi and CCTV, and a gas line.' };
const START: Record<'electrical' | 'plumbing' | 'extras' | 'both', { title: string; ideas: Idea[] }> = {
  electrical: { title: 'No wiring yet', ideas: [WIRING] },
  plumbing: { title: 'No plumbing yet', ideas: [PLUMBING] },
  extras: { title: 'No air conditioning yet', ideas: [AIR, REST] },
  both: { title: 'No wiring or plumbing yet', ideas: [WIRING, PLUMBING, AIR, REST] },
};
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
const P_TOOLS = ['wc', 'basin', 'shower', 'sink', 'washer', 'tap', 'trap', 'stack', 'heater'] as const;
const toolLabel = (t: (typeof E_TOOLS)[number] | (typeof P_TOOLS)[number]) =>
  t === 'trap' ? 'Floor trap' : t === 'stack' ? 'Drain stack' : t === 'heater' ? 'Water heater' : t in ELECTRIC ? ELECTRIC[t as keyof typeof ELECTRIC].label : FIXTURE[t as keyof typeof FIXTURE].label;

/** Wiring and plumbing are a tab each (F-264); the switch on the third offers the rest once designed, and everything together. */
const AC: { id: ServicesShow; label: string } = { id: 'hvac', label: EXTRA_NAMES.hvac };
const ALL: { id: ServicesShow; label: string } = { id: 'both', label: 'All together' };
const NAMES: Partial<Record<ServicesShow, string>> = { electrical: 'Electrical wiring', plumbing: 'Plumbing', both: 'All services' };
const FOCUS = { electrical: 'electrical', plumbing: 'plumbing', extras: 'hvac', all: 'both' } as const;
type Focus = keyof typeof FOCUS;
type Canvas = '3d' | 'plan' | 'both';
type Adding = (typeof E_TOOLS)[number] | (typeof P_TOOLS)[number];
type Tool = { do: 'select' } | { do: 'delete' } | { do: 'add'; kind: Adding };
const EVERY = -1;

const hasSystem = (s: Services | null, system: ServicesShow) => !!s && (system === 'electrical' ? !!s.electrical : system === 'plumbing' ? !!s.plumbing : system === 'both' ? true : !!s.extras?.systems.includes(system as ExtraSystem));
const inSystem = (x: { group?: string | undefined }, electric: boolean, system: ServicesShow) => system === 'both' || (x.group ? x.group === system : system === (electric ? 'electrical' : 'plumbing'));
const lengthOf = (path: readonly P3[]) => path.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - path[i - 1]![0], p[1] - path[i - 1]![1], p[2] - path[i - 1]![2]) : 0), 0);
const RUN_NAME: Record<Run['system'], string> = { cable: 'Cable', cold: 'Cold water pipe', hot: 'Hot water pipe', drain: 'Drain', vent: 'Vent pipe', refrigerant: 'Refrigerant pipe', condensate: 'Condensate drain', data: 'Data cable', gas: 'Gas pipe', earth: 'Earth conductor', dc: 'Solar cable' };
const runName = (r: Run) => (r.system === 'vent' && /duct/.test(r.size) ? 'Duct' : RUN_NAME[r.system]);
const SIDE_WORDS = (v: P3) => (Math.abs(v[0]) > Math.abs(v[1]) ? (v[0] > 0 ? ['east', 'west'] : ['west', 'east']) : v[1] > 0 ? ['north', 'south'] : ['south', 'north']) as [string, string];
/** The straight piece now nearest to where one was moved, so it stays picked after the change. */
function legNear(run: Run, at: P3, along: P3): number {
  let best = { away: Infinity, leg: 0 };
  for (let i = 1; i < run.path3.length; i++) {
    const [a, b] = [run.path3[i - 1]!, run.path3[i]!];
    const d: P3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const square = 1 - Math.abs(d[0] * along[0] + d[1] * along[1] + d[2] * along[2]) / ((Math.hypot(...d) || 1) * (Math.hypot(...along) || 1));
    const away = Math.hypot((a[0] + b[0]) / 2 - at[0], (a[1] + b[1]) / 2 - at[1], (a[2] + b[2]) / 2 - at[2]) + square * 5;
    if (away < best.away) best = { away, leg: i - 1 };
  }
  return best.leg;
}

/**
 * F-237: the one page for a building's services. Every pipe, duct, cable and device in 3D and on the plan, one system
 * or all of them; picked where it stands, moved, added or taken out. The server checks each change and works out the
 * sizes and quantities again. Designing them is asked of the assistant.
 */
export default function ServicesTab({ project, version, onChanged, focus }: { project: Project; version: number; onChanged: () => void; focus?: Focus }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [problem, setProblem] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const [system, setSystem] = useState<ServicesShow>(FOCUS[focus ?? 'all']);
  /** The floor in hand, or every floor. */
  const [floor, setFloor] = useState(EVERY);
  const [canvas, setCanvas] = useState<Canvas>(() => (['plan', 'both'].includes(localStorage.getItem('oa3d.canvas') ?? '') ? (localStorage.getItem('oa3d.canvas') as Canvas) : '3d'));
  const [look, setLook] = useState<Look>('xray');
  const [labels, setLabels] = useState(false);
  // F-265: moving every time the page opens, as asked, whatever the device says of motion; its button stops it.
  const [flow, setFlow] = useState(true);
  /** A colour of the key, to see only what is drawn in it. */
  const [only, setOnly] = useState<string | null>(null);
  const [body, narrow] = useNarrow();
  const [tool, setTool] = useState<Tool>({ do: 'select' });
  const [pick, setPick] = useState<ServicePick>(null);
  /** While dragging a point on the plan: the services as they would be, routed live in the page. */
  const [draft, setDraft] = useState<Services | null>(null);
  const [zoom, setZoom] = useState<ServicesEditing['zoom']>({ to: 'shown', n: 0 });
  const showSystem = (next: ServicesShow) => {
    setSystem(next);
    setOnly(null);
    setPick(null);
    setTool({ do: 'select' });
    setZoom((z) => ({ to: 'shown', n: z.n + 1 }));
  };
  // F-264: another tab shows its system on the page already open.
  const [shownFor, setShownFor] = useState(focus);
  if (focus !== shownFor) {
    setShownFor(focus);
    showSystem(FOCUS[focus ?? 'all']);
  }
  const past = useRef<Services[]>([]);
  const future = useRef<Services[]>([]);
  const ownEdits = useRef(0);

  /** The plan stays the same object when it has not changed, so the building is not drawn again for a moved pipe. */
  const take = (next: Data) => setData((cur) => (cur && JSON.stringify(cur.layouts) === JSON.stringify(next.layouts) ? { ...next, layouts: cur.layouts } : next));
  useEffect(() => {
    if (!project.specId) return;
    // Our own change already has its result. Only one from elsewhere, such as the assistant, reloads.
    if (ownEdits.current > 0) {
      ownEdits.current--;
      return;
    }
    let live = true;
    setError('');
    api<Data>(`/projects/${project.id}/services`)
      .then((d) => {
        if (!live) return;
        take(d);
        past.current = [];
        future.current = [];
      })
      .catch((failure: Error) => live && setError(failure.message));
    return () => {
      live = false;
    };
  }, [project.id, project.specId, version]);
  const services = data?.services ?? null;
  const layouts = data?.layouts;
  // F-243: with every system shown, the wiring is one colour, so no circuit is taken for a water pipe.
  const mixed = system === 'both';
  const calc = useMemo(() => (data?.calc && mixed ? { ...data.calc, ...plainWiring(data.calc.runs, data.calc.marks) } : (data?.calc ?? null)), [data?.calc, mixed]);
  const planCalc = useMemo(() => {
    if (!draft || !layouts) return calc;
    const next = computeServices(draft, layouts);
    return mixed ? { ...next, ...plainWiring(next.runs, next.marks) } : next;
  }, [draft, layouts, calc, mixed]);
  // F-240: whether some bathroom or kitchen has no drain stack in reach, as in projects made before.
  const farDrains = useMemo(() => !!(services?.plumbing && layouts && addStacks(services.plumbing, layouts) !== services.plumbing), [services, layouts]);
  const levels = useMemo(() => (layouts ? modelLevels(layouts) : []), [layouts]);
  const view = useMemo(() => (calc ? { runs: calc.runs, marks: calc.marks, circuitNames: calc.circuits.map((c) => ({ id: c.circuit.id, name: c.circuit.name })) } : null), [calc]);
  const choices = useMemo(() => {
    const more = view ? servicesChoices(view).filter((c) => !['electrical', 'plumbing', 'hvac'].includes(c.id)) : [];
    return [AC, ...more, ALL];
  }, [view]);
  const every = floor === EVERY && levels.length > 1;
  const levelIndex = Math.min(levels.length - 1, every ? levels.length - 1 : Math.max(0, floor));
  const layout = layouts?.[Math.max(0, levelIndex)];
  const levelId = every ? null : (layout?.level.levelId ?? null);

  const send = async (body: { edits: ServiceEdit[] } | { restore: Services }, note: string, step: 'edit' | 'undo' | 'redo' = 'edit'): Promise<Data | null> => {
    const before = data?.services;
    setBusy(true);
    setProblem('');
    try {
      const r = await api<Data & { report?: Report }>(`/projects/${project.id}/services/edit`, body);
      if (before && step === 'edit') {
        past.current = [...past.current.slice(-29), before];
        future.current = [];
      }
      const let_go = (before?.moves?.length ?? 0) + ('edits' in body && body.edits.some((e) => e.op === 'moveRun') ? 1 : 0) - (r.services?.moves?.length ?? 0);
      setSaved(step === 'edit' && let_go > 0 && 'edits' in body && !body.edits.some((e) => e.op === 'relay') ? `${note} A pipe or cable you had moved by hand is laid along the walls again.` : note);
      take(r);
      ownEdits.current++;
      onChanged();
      return r;
    } catch (failure) {
      setProblem((failure as Error).message);
      return null;
    } finally {
      setDraft(null);
      setBusy(false);
    }
  };
  const edit = (edits: ServiceEdit[], note = 'Changed.') => send({ edits }, note);
  const undo = async () => {
    const [last, now] = [past.current.at(-1), services];
    if (!last || !now || busy) return;
    if (await send({ restore: last }, 'Undone.', 'undo')) {
      past.current = past.current.slice(0, -1);
      future.current = [...future.current, now];
      setPick(null);
    }
  };
  const redo = async () => {
    const [next, now] = [future.current.at(-1), services];
    if (!next || !now || busy) return;
    if (await send({ restore: next }, 'Done again.', 'redo')) {
      future.current = future.current.slice(0, -1);
      past.current = [...past.current, now];
      setPick(null);
    }
  };
  const choosePick = (next: ServicePick) => {
    setPick(next);
    setSaved('');
  };
  const byHand = (id: string) => !!services && (id === 'board' || !!services.electrical?.points.some((p) => p.id === id) || !!services.plumbing?.nodes.some((n) => n.id === id));
  const runOf = (id: string) => calc?.runs.find((r) => r.id === id);
  const moveRun = async (id: string, leg: number, by: P3) => {
    const run = runOf(id);
    const r = await edit([{ op: 'moveRun', run: id, leg, by }], `${run ? runName(run) : 'Run'} moved ${Math.hypot(...by).toFixed(2)} m. Lengths and checks are worked out again.`);
    const after = r?.calc?.runs.find((x) => x.id === id);
    if (!run || !after) return;
    const [a, b] = [run.path3[leg]!, run.path3[leg + 1]!];
    setPick({ kind: 'run', id, leg: legNear(after, [(a[0] + b[0]) / 2 + by[0], (a[1] + b[1]) / 2 + by[1], (a[2] + b[2]) / 2 + by[2]], [b[0] - a[0], b[1] - a[1], b[2] - a[2]]) });
  };
  const chooseTool = (next: Tool) => {
    setTool(next);
    setSaved('');
  };
  const moveMark = (id: string, at: [number, number]) => edit([{ op: 'move', id, at: [Math.round(at[0] * 1000) / 1000, Math.round(at[1] * 1000) / 1000] }], 'Moved. What serves it follows.');
  const add = async (at: [number, number]) => {
    if (tool.do !== 'add' || !layout) return;
    const kind = tool.kind === 'heater' ? 'geyser' : tool.kind;
    await edit([{ op: 'add', kind, levelId: layout.level.levelId, at: [Math.round(at[0] * 1000) / 1000, Math.round(at[1] * 1000) / 1000], ...(tool.kind === 'heater' ? { system: 'plumbing' as const } : {}) } as ServiceEdit], `${toolLabel(tool.kind)} added, with its ${(P_TOOLS as readonly string[]).includes(tool.kind) ? 'pipes' : 'cable'}.`);
  };
  const remove = async (hit: NonNullable<ServicePick>) => {
    if (hit.kind === 'run') {
      const run = runOf(hit.id);
      return setProblem(run?.fixed ?? `A pipe or cable is there for what it serves. Take out the ${run?.to ?? 'point it goes to'}, and it goes too.`);
    }
    if (hit.id === 'board') return setProblem('The distribution board feeds every circuit, so it can be moved but not taken out.');
    if (!byHand(hit.id)) return setProblem('This was placed by the layout rules. Ask the assistant to change or leave out that system.');
    const mark = calc?.marks.find((m) => m.id === hit.id);
    if (await edit([{ op: 'remove', id: hit.id }], `${mark?.label ?? 'Point'} taken out, with what served it.`)) setPick(null);
  };

  // The 3D view's part of all this: remade only when something it shows changes, with the handlers always the latest.
  const latest = useRef({ moveRun, moveMark, add, remove, byHand });
  latest.current = { moveRun, moveMark, add, remove, byHand };
  const editing = useMemo<ServicesEditing | undefined>(
    () =>
      view && calc && layouts
        ? {
            view,
            runs: calc.runs,
            layouts,
            show: system,
            levelId,
            selection: pick,
            tool: tool.do,
            flow,
            only,
            zoom,
            canMove: (id) => latest.current.byHand(id),
            onPick: choosePick,
            onAdd: (at) => void latest.current.add(at),
            onRemove: (hit) => void latest.current.remove(hit),
            onMove: (id, at) => latest.current.moveMark(id, at),
            onMoveRun: (id, leg, by) => latest.current.moveRun(id, leg, by),
          }
        : undefined,
    [view, calc, layouts, system, levelId, pick, tool, flow, only, zoom],
  );

  if (!project.specId) return <div className="placeholder">The wiring and plumbing follow the plan's rooms: make a plan first.</div>;
  if (error && !data) return <p className="notice bad">{error}</p>;
  if (!data || !layout) return <div className="placeholder">Loading the services…</div>;

  const systems = (system !== 'electrical' && system !== 'plumbing') && (
    <div className="segmented svc-systems" role="group" aria-label="Which services">
      {choices.map((c) => (
        <button key={c.id} type="button" aria-pressed={system === c.id} onClick={() => showSystem(c.id)}>
          {c.label}
        </button>
      ))}
    </div>
  );
  // F-233: designing is asked of the assistant, once. A system that has its design shows only that.
  if (!services || !calc || !hasSystem(services, system)) {
    const wanted = START[system === 'electrical' || system === 'plumbing' || system === 'both' ? system : 'extras'];
    return (
      <div className="stack services">
        {services && systems}
        {error && <p className="notice bad">{error}</p>}
        <AskCard title={wanted.title} ideas={wanted.ideas}>
          Every cable, pipe and duct is routed along the walls of your plan, sized and checked. Add what you have or want before you send it, such as “ACs in every bedroom, a geyser in each bathroom”.
        </AskCard>
      </div>
    );
  }

  /** The tables under the model are by discipline: every extra system shares one. */
  const tables: System = system === 'both' || system === 'electrical' || system === 'plumbing' ? system : 'extras';
  const onFloor = <T extends { levelId: string }>(list: readonly T[]) => (levelId ? list.filter((x) => x.levelId === levelId) : [...list]);
  const marks = onFloor(calc.marks).filter((m) => inSystem(m, m.system === 'electrical', system));
  const runs = onFloor(calc.runs).filter((r) => inSystem(r, isElectric(r.system), system));
  const drawnIn = new Set(runs.map((r) => r.color));
  const legend = servicesLegend({ runs, marks, circuitNames: mixed ? [] : view!.circuitNames }, system).map((row) => ({
    id: row.color,
    color: row.color,
    label: row.label === 'Cable' ? 'Electrical wiring' : row.label.replace(/^Circuit: /, ''),
    pick: drawnIn.has(row.color),
  }));
  const key = <ColourKey over={narrow} rows={legend} only={only} note={flow && canvas !== 'plan' ? 'Moving light shows the way it flows.' : ''} onOnly={(color) => { setOnly(color); if (color && pick?.kind === 'run' && runOf(pick.id)?.color !== color) choosePick(null); }} />;
  const run = pick?.kind === 'run' ? runOf(pick.id) : undefined;
  const mark = pick?.kind === 'mark' ? calc.marks.find((m) => m.id === pick.id) : undefined;
  const point = services.electrical?.points.find((p) => p.id === mark?.id);
  const node = services.plumbing?.nodes.find((n) => n.id === mark?.id);
  const canAdd: { label: string; kinds: readonly Adding[] }[] = [...(system === 'both' || system === 'electrical' ? [{ label: 'Electrical', kinds: E_TOOLS }] : []), ...(system === 'both' || system === 'plumbing' ? [{ label: 'Plumbing', kinds: P_TOOLS }] : [])];
  const download = () => {
    const svg = servicesSvg(layout, calc, { system: tables, title: `${tables === 'plumbing' ? 'Plumbing' : tables === 'electrical' ? 'Electrical' : 'Services'} layout: ${project.title}` });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    a.download = `${tables}-${layout.level.levelId}.svg`;
    a.click();
  };
  const item = (p: NonNullable<ServicePick>, name: string, size: string) => (
    <li key={`${p.kind}${p.id}`}>
      <button type="button" className="me-item" aria-pressed={pick?.kind === p.kind && pick.id === p.id} onClick={() => { choosePick(p); setZoom((z) => ({ to: 'pick', n: z.n + 1 })); }}>
        <span>{name}</span>
        <span className="muted">{size}</span>
      </button>
    </li>
  );
  /** The piece of a run to start with when it is picked from the list: its longest level one. */
  const mainLeg = (r: Run) => r.path3.slice(1).reduce((best, p, i) => { const a = r.path3[i]!; const l = Math.hypot(p[0] - a[0], p[1] - a[1]); return l > best.l ? { l, i } : best; }, { l: -1, i: 0 }).i;
  const onKey = (e: ReactKeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, select, textarea')) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.key.toLowerCase() === 'z') void (e.shiftKey ? redo() : undo());
    else if (ctrl && e.key.toLowerCase() === 'y') void redo();
    else if (e.key === 'Escape') {
      setTool({ do: 'select' });
      setPick(null);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && pick) void remove(pick);
    else return;
    e.preventDefault();
  };
  const hint = tool.do === 'add' ? `Click where the ${toolLabel(tool.kind).toLowerCase()} goes. It joins the nearest wall and is connected by itself.` : tool.do === 'delete' ? 'Click a fixture, socket or light to take it out.' : canvas === 'plan' ? 'Click a point, pipe or cable. Drag what is picked to move it.' : 'Click a pipe, cable, duct or device. Drag what is picked to move it, or use its arrows.';

  return (
    <div className="stack services">
      <div className="editor model-editor svc-page svc-3d" tabIndex={-1} onKeyDown={onKey}>
        <div className="me-top" role="toolbar" aria-label="What is shown">
          {systems}
          <div className="segmented" role="group" aria-label="View">
            {([['3d', '3D'], ['plan', 'Plan'], ['both', 'Both']] as const).map(([id, label]) => (
              <button key={id} type="button" aria-pressed={canvas === id} onClick={() => { setCanvas(id); localStorage.setItem('oa3d.canvas', id); }}>
                {label}
              </button>
            ))}
          </div>
          {levels.length > 1 && (
            <select aria-label="Floor" value={every ? EVERY : levelIndex} onChange={(e) => { setFloor(Number(e.target.value)); setPick(null); }}>
              <option value={EVERY}>Every floor</option>
              {levels.map((l, i) => (
                <option key={l.levelId} value={i}>{l.name}</option>
              ))}
            </select>
          )}
          {canvas !== 'plan' && (
            <select aria-label="Walls" value={look} onChange={(e) => setLook(e.target.value as Look)}>
              <option value="xray">See-through walls</option>
              <option value="shaded">Solid walls</option>
            </select>
          )}
          <span className="spacer" />
          <button type="button" className="button small" title="Undo (Ctrl+Z)" disabled={busy || past.current.length === 0} onClick={() => void undo()}>Undo</button>
          <button type="button" className="button small" title="Redo (Ctrl+Y)" disabled={busy || future.current.length === 0} onClick={() => void redo()}>Redo</button>
          {canvas !== '3d' && <button type="button" className="button small" onClick={download}>Download drawing</button>}
          <FullScreenButton of=".model-editor" name="the pipes and wiring" />
        </div>
        <div className="me-body" ref={body}>
          <aside className="me-side me-browser" aria-label="What the services are made of">
            {!narrow && key}
            {canvas !== 'plan' && (
              <label className="me-check">
                <input type="checkbox" checked={labels} onChange={(e) => setLabels(e.target.checked)} /> Room names
              </label>
            )}
            <details open>
              <summary>Fixtures and devices <span className="muted">{marks.length}</span></summary>
              <ul>{marks.map((m) => item({ kind: 'mark', id: m.id }, m.label, every ? (levels.find((l) => l.levelId === m.levelId)?.name ?? '') : ''))}</ul>
            </details>
            <details>
              <summary>Pipes and cables <span className="muted">{runs.length}</span></summary>
              <ul>{runs.filter((r) => r.id).map((r) => item({ kind: 'run', id: r.id!, leg: mainLeg(r) }, `${runName(r)}${r.to ? ` to ${r.to}` : ''}`, `${lengthOf(r.path3).toFixed(1)} m`))}</ul>
            </details>
          </aside>
          <div className="me-canvas">
            {problem && (
              <div className="notice bad me-problem" role="alert">
                <span>Not changed: {problem}</span>
                <button type="button" className="button quiet small" onClick={() => setProblem('')}>Close</button>
              </div>
            )}
            <div className={`me-views ${canvas}`}>
              {canvas !== 'plan' && (
                <ModelView
                  levels={levels}
                  levelIndex={levelIndex}
                  alone={!every}
                  selection={null}
                  tool="select"
                  draft={NO_POINTS}
                  look={look}
                  section={null}
                  labels={labels}
                  services={null}
                  {...(editing ? { editing } : {})}
                  onSelect={nothing}
                  onAddOpening={nothing}
                  onDraw={nothing}
                  onMoveWall={nowhere}
                  onMoveOpening={nowhere}
                />
              )}
              {canvas !== '3d' && (
                <div className="me-plan">
                  <PlanEditor
                    layout={layout}
                    calc={only ? { ...planCalc!, runs: planCalc!.runs.filter((r) => r.color === only) } : planCalc!}
                    system={system}
                    pick={pick}
                    tool={tool.do}
                    canMove={byHand}
                    onPick={choosePick}
                    onAdd={(at) => void add(at)}
                    onRemove={(hit) => void remove(hit)}
                    onDrag={(id, at) => {
                      try {
                        setDraft(applyServiceEdits(services, [{ op: 'move', id, at }], data.layouts));
                      } catch {
                        // A move the plan cannot take is simply not previewed.
                      }
                    }}
                    onDrop={(id, at) => void moveMark(id, at)}
                    onMoveRun={(id, leg, by) => void moveRun(id, leg, by)}
                  />
                </div>
              )}
            </div>
            {narrow && key}
            <div className="me-dock">
              <div className="me-tools" role="toolbar" aria-label="Tools">
                <button type="button" className="me-tool" aria-pressed={tool.do === 'select'} onClick={() => chooseTool({ do: 'select' })}>
                  {TOOL_ICONS.select}
                  <span>Select</span>
                </button>
                {canAdd.length > 0 && (
                  <select className="me-tool svc-add" aria-label="Add" data-on={tool.do === 'add'} value={tool.do === 'add' ? tool.kind : ''} onChange={(e) => { chooseTool(e.target.value ? { do: 'add', kind: e.target.value as Adding } : { do: 'select' }); setPick(null); }}>
                    <option value="">Add…</option>
                    {canAdd.map((g) => (
                      <optgroup key={g.label} label={g.label}>
                        {g.kinds.map((k) => (
                          <option key={k} value={k}>{toolLabel(k)}</option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                )}
                <button type="button" className="me-tool" aria-pressed={tool.do === 'delete'} onClick={() => chooseTool({ do: tool.do === 'delete' ? 'select' : 'delete' })}>
                  {TOOL_ICONS.delete}
                  <span>Take out</span>
                </button>
                {canvas !== 'plan' && (
                  <button type="button" className="me-tool" aria-pressed={flow} title="Moving light shows which way power, water, waste and air go" onClick={() => setFlow(!flow)}>
                    {TOOL_ICONS.flow}
                    <span>{flow ? 'Stop the flow' : 'Show the flow'}</span>
                  </button>
                )}
              </div>
              <span className="me-status small" role="status" aria-live="polite">
                {busy ? 'Checking…' : saved || hint}
              </span>
            </div>
          </div>
          <aside className="me-side me-props" aria-label="Properties">
            {run && pick?.kind === 'run' && <RunPanel run={run} leg={pick.leg} elevation={levels.find((l) => l.levelId === run.levelId)?.elevation ?? 0} circuit={calc.circuits.find((c) => c.circuit.id === run.circuitId)?.circuit.name} busy={busy} moved={!!services.moves?.some((m) => m.run === run.id)} onMove={(by) => void moveRun(run.id!, pick.leg, by)} onRelay={() => void edit([{ op: 'relay', run: run.id! }], 'Laid along the walls again.').then((r) => r && setPick(null))} />}
            {mark && (
              <>
                <h2>{mark.label}</h2>
                {!byHand(mark.id) && <p className="muted small">Placed by the layout rules. Ask the assistant to change it, such as “put the AC on the north wall” or “no gas line”.</p>}
                {point && (
                  <label className="me-field">
                    <span>Circuit</span>
                    <select value={point.circuitId ?? ''} disabled={busy} onChange={(e) => void edit([{ op: 'set', id: point.id, circuitId: e.target.value }], 'Put on that circuit.')}>
                      {services.electrical!.circuits.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </label>
                )}
                {(point || node) && <Metres key={`${mark.id}${point?.height ?? node?.height}`} label="Above floor" value={point?.height ?? node?.height ?? 0} busy={busy} onSave={(height) => void edit([{ op: 'set', id: mark.id, height }], 'Height changed.')} />}
                {node?.kind === 'fixture' && (
                  <label className="me-check">
                    <input type="checkbox" checked={!!node.hot} disabled={busy} onChange={(e) => void edit([{ op: 'set', id: node.id, hot: e.target.checked }], e.target.checked ? 'Hot water added.' : 'Hot water taken off.')} /> Hot water
                  </label>
                )}
                {byHand(mark.id) && <p className="muted small">Drag it to move it. What serves it follows, and the sizes are worked out again.</p>}
                {byHand(mark.id) && mark.id !== 'board' && (
                  <div className="me-buttons">
                    <button type="button" className="button small danger" disabled={busy} onClick={() => void remove({ kind: 'mark', id: mark.id })}>Take out</button>
                  </div>
                )}
              </>
            )}
            {!run && !mark && (
              <>
                <h2>{NAMES[system] ?? choices.find((c) => c.id === system)?.label}</h2>
                <dl>
                  <dt>Devices</dt><dd>{marks.length}</dd>
                  <dt>Runs</dt><dd>{runs.length}</dd>
                  <dt>Length</dt><dd>{Math.round(runs.reduce((s, r) => s + lengthOf(r.path3), 0))} m</dd>
                  {!!services.moves?.length && <><dt>Moved by hand</dt><dd>{services.moves.length}</dd></>}
                </dl>
                {!!services.moves?.length && <div className="me-buttons"><button type="button" className="button small" disabled={busy} onClick={() => void edit([{ op: 'relay' }], 'Every run is laid along the walls again.')}>Undo all hand moves</button></div>}
                <Checks calc={calc} hide={(w) => { const of = w.ref?.split(':')[0]; return system !== 'both' && (((of === 'node' || of === 'water') && system !== 'plumbing') || ((of === 'point' || of === 'circuit' || of === 'supply') && system !== 'electrical')); }} onPick={(ref) => { const id = ref?.split(':')[1]; if (!id || !calc.marks.some((m) => m.id === id)) return; choosePick({ kind: 'mark', id }); setZoom((z) => ({ to: 'pick', n: z.n + 1 })); }} />
              </>
            )}
          </aside>
        </div>
      </div>
      {calc.circuits.length > 0 && (tables === 'electrical' || tables === 'both') && <Circuits calc={calc} onEdit={(e) => void edit([e], 'Circuit changed.')} onRegroup={() => void edit([{ op: 'regroup' }], 'Circuits grouped again.')} />}
      {calc.engineering && <EngineeringCard calc={calc} services={services} system={tables} onEdit={(e) => void edit([e])} {...(farDrains ? { onStacks: () => void edit([{ op: 'stacks' }], 'Drain stacks added near the far bathrooms and kitchens.') } : {})} />}
      <Quantities calc={calc} system={tables} />
    </div>
  );
}
const NO_POINTS: [number, number][] = [];
const nothing = () => undefined;
const nowhere = () => Promise.resolve();
const icon = (d: string) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
const TOOL_ICONS = { select: icon('M5 3l14 8-6 1.500L10 19z'), delete: icon('M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13'), flow: icon('M3 8h11M10 4l4 4-4 4M21 16H10M14 12l-4 4 4 4') };

/** A length typed in: sent when it is left or Enter is pressed, and only if it changed. */
function Metres({ label, value, busy, onSave }: { label: string; value: number; busy: boolean; onSave: (next: number) => void }) {
  return (
    <label className="me-field">
      <span>{label}</span>
      <span className="me-unit">
        <input
          type="number"
          step={0.05}
          defaultValue={value.toFixed(2)}
          disabled={busy}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          onBlur={(e) => {
            const next = Number(e.currentTarget.value);
            if (e.currentTarget.value !== '' && Number.isFinite(next) && Math.abs(next - value) > 0.004) onSave(next);
          }}
        />
        m
      </span>
    </label>
  );
}

/** A picked pipe, duct or cable: what it is, where it goes, and ways to move the piece in hand without a mouse. */
function RunPanel({ run, leg, elevation, circuit, busy, moved, onMove, onRelay }: { run: Run; leg: number; elevation: number; circuit: string | undefined; busy: boolean; moved: boolean; onMove: (by: P3) => void; onRelay: () => void }) {
  const ways = waysOf(run, leg);
  const a = run.path3[leg];
  const b = run.path3[leg + 1];
  const height = a && b ? (a[2] + b[2]) / 2 - elevation : 0;
  const words = ways?.side ? SIDE_WORDS(ways.side) : null;
  const by = (v: P3, d: number): P3 => [v[0] * d, v[1] * d, v[2] * d];
  return (
    <>
      <h2>{runName(run)}</h2>
      {run.to && <p className="muted small">To {run.to}</p>}
      <dl>
        <dt>Size</dt><dd>{run.size}{run.system === 'cable' ? ' mm²' : /^(uPVC|CPVC) \d+$/.test(run.size) ? ' mm' : ''}</dd>
        {circuit && <><dt>Circuit</dt><dd>{circuit}</dd></>}
        <dt>Whole run</dt><dd>{lengthOf(run.path3).toFixed(2)} m</dd>
        {ways && <><dt>This piece</dt><dd>{ways.length.toFixed(2)} m</dd></>}
        {(!ways?.up || run.system === 'drain') && <><dt>Above floor</dt><dd>{height.toFixed(2)} m</dd></>}
      </dl>
      {ways?.up && <Metres key={`${run.id}${leg}${height.toFixed(3)}`} label="Above floor" value={height} busy={busy} onSave={(next) => onMove([0, 0, next - height])} />}
      {words && ways?.side && (
        <div className="me-buttons">
          <button type="button" className="button small" disabled={busy} onClick={() => onMove(by(ways.side!, 0.1))}>Move {words[0]} 10 cm</button>
          <button type="button" className="button small" disabled={busy} onClick={() => onMove(by(ways.side!, -0.1))}>Move {words[1]} 10 cm</button>
        </div>
      )}
      {!ways?.side && !ways?.up && <p className="small">{run.fixed ?? `This piece goes straight to the ${run.to ?? 'point it serves'}. Move that, or pick another piece of the run.`}</p>}
      {run.system === 'drain' && !run.fixed && <p className="muted small">Its height is set by its fall to the stack.</p>}
      {moved && (
        <div className="me-buttons">
          <button type="button" className="button small" disabled={busy} onClick={onRelay}>Lay it along the walls again</button>
        </div>
      )}
    </>
  );
}

const PX = 46;
function PlanEditor({ layout, calc, system, pick, tool, canMove, onPick, onAdd, onRemove, onDrag, onDrop, onMoveRun }: { layout: Layout2D; calc: ServicesCalc; system: ServicesShow; pick: ServicePick; tool: 'select' | 'delete' | 'add'; canMove: (id: string) => boolean; onPick: (pick: ServicePick) => void; onAdd: (at: [number, number]) => void; onRemove: (pick: NonNullable<ServicePick>) => void; onDrag: (id: string, at: [number, number]) => void; onDrop: (id: string, at: [number, number]) => void; onMoveRun: (id: string, leg: number, by: P3) => void }) {
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ hit: NonNullable<ServicePick>; moved: boolean; from: [number, number]; at: [number, number]; side: P3 | null } | null>(null);
  /** A pipe being slid on the plan: how far, along its own way. */
  const [slid, setSlid] = useState(0);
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
    // The drawing keeps its shape inside the box it is given, so the page's own matrix says where the pointer is.
    const m = svgRef.current!.getScreenCTM()!.inverse();
    const q = new DOMPoint(e.clientX, e.clientY).matrixTransform(m);
    return [Math.round((q.x / PX + minX) * 1000) / 1000, Math.round((maxY - q.y / PX) * 1000) / 1000];
  };
  const levelId = layout.level.levelId;
  const runs = calc.runs.filter((r) => r.levelId === levelId && r.path.length >= 2 && inSystem(r, isElectric(r.system), system));
  const marks = calc.marks.filter((m) => m.levelId === levelId && inSystem(m, m.system === 'electrical', system));
  const chosen = pick?.kind === 'run' ? runs.find((r) => r.id === pick.id) : undefined;
  const chosenLeg = pick?.kind === 'run' ? pick.leg : -1;
  const down = (hit: NonNullable<ServicePick>) => (e: ReactPointerEvent) => {
    e.stopPropagation();
    if (tool === 'add') return onAdd(toPlan(e));
    if (tool === 'delete') return onRemove(hit);
    svgRef.current?.setPointerCapture(e.pointerId);
    const same = pick?.id === hit.id && (hit.kind === 'mark' || (pick?.kind === 'run' && pick.leg === hit.leg));
    const run = hit.kind === 'run' ? runs.find((r) => r.id === hit.id) : undefined;
    drag.current = { hit, moved: false, from: toPlan(e), at: toPlan(e), side: same && run && hit.kind === 'run' ? (waysOf(run, hit.leg)?.side ?? null) : null };
  };
  const slide = (d: NonNullable<typeof drag.current>) => (d.side ? Math.round(((d.at[0] - d.from[0]) * d.side[0] + (d.at[1] - d.from[1]) * d.side[1]) / 0.05) * 0.05 : 0);
  const move = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    d.at = toPlan(e);
    if (Math.hypot(d.at[0] - d.from[0], d.at[1] - d.from[1]) > 0.04) d.moved = true;
    if (!d.moved) return;
    if (d.hit.kind === 'run') setSlid(slide(d));
    else if (canMove(d.hit.id)) onDrag(d.hit.id, d.at);
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    setSlid(0);
    if (!d) return;
    if (d.moved && d.hit.kind === 'mark' && canMove(d.hit.id)) return onDrop(d.hit.id, d.at);
    const by = slide(d);
    if (d.moved && d.hit.kind === 'run' && d.side && by) return onMoveRun(d.hit.id, d.hit.leg, [d.side[0] * by, d.side[1] * by, 0]);
    onPick(d.hit);
  };
  const side = chosen && waysOf(chosen, chosenLeg)?.side;
  return (
    <svg ref={svgRef} className={`svc-plan tool-${tool}`} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Services on ${layout.level.name}`} onPointerMove={move} onPointerUp={up} onPointerDown={(e) => (drag.current ? undefined : tool === 'add' ? onAdd(toPlan(e)) : onPick(null))}>
      {layout.rooms.map((r) => <polygon key={r.roomId} className="svc-room" points={r.polygon.map(P).join(' ')} />)}
      {layout.wallPolys.map((w) => <polygon key={w.wallId} className="svc-wall" points={w.polygon.map(P).join(' ')} />)}
      {runs.map((r, i) => {
        const points = r.path.map(P).join(' ');
        const w = r.system === 'cable' ? 2.2 : r.system === 'drain' ? (r.size.endsWith('110') ? 5 : 3.6) : 2.8;
        return (
          <g key={r.id ?? i}>
            <polyline className={`svc-run ${r.system}`} points={points} stroke={r.color} strokeWidth={w} />
            <polyline className="svc-flow" points={points} strokeWidth={Math.max(1.4, w - 0.8)} />
            {r.id &&
              r.path3.slice(1).map((q, k) => {
                const p = r.path3[k]!;
                if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 0.02) return null;
                return <line key={k} className="svc-hit" x1={X(p[0])} y1={Y(p[1])} x2={X(q[0])} y2={Y(q[1])} onPointerDown={down({ kind: 'run', id: r.id!, leg: k })} />;
              })}
          </g>
        );
      })}
      {chosen?.path3[chosenLeg + 1] && (
        <>
          <polyline className="svc-picked soft" points={chosen.path3.map(P).join(' ')} />
          <line className="svc-picked" x1={X(chosen.path3[chosenLeg]![0] + (side?.[0] ?? 0) * slid)} y1={Y(chosen.path3[chosenLeg]![1] + (side?.[1] ?? 0) * slid)} x2={X(chosen.path3[chosenLeg + 1]![0] + (side?.[0] ?? 0) * slid)} y2={Y(chosen.path3[chosenLeg + 1]![1] + (side?.[1] ?? 0) * slid)} />
        </>
      )}
      {/* F-216: names over the runs, where no symbol covers them. */}
      {layout.rooms.map((r) => {
        const [x, y] = roomLabelSpot(r.polygon, r.label, marks.map((m) => m.at), PX);
        return (
          <text key={r.roomId} className="svc-room-label" x={X(x)} y={Y(y) + 4}>
            {r.label}
          </text>
        );
      })}
      {marks.map((m) => {
        const big = m.kind === 'board' || m.kind === 'stack' || m.kind === 'tank';
        return (
          <g key={m.id} className={`svc-mark${pick?.kind === 'mark' && pick.id === m.id ? ' sel' : ''}`} transform={`translate(${X(m.at[0]).toFixed(1)} ${Y(m.at[1]).toFixed(1)})`} onPointerDown={down({ kind: 'mark', id: m.id })}>
            <title>{m.label}</title>
            {big ? <rect x={-14} y={-9} width={28} height={18} rx={3} className="big" /> : <circle r={9.5} stroke={m.color} />}
            <text y={3}>{m.symbol}</text>
          </g>
        );
      })}
    </svg>
  );
}

function Checks({ calc, hide, onPick }: { calc: ServicesCalc; hide?: (w: ServicesCalc['warnings'][number]) => boolean; onPick: (ref: string | undefined) => void }) {
  const shown = calc.warnings.filter((w) => !hide?.(w));
  if (!shown.length) return <p className="notice good small">Every check passes: breakers suit their cables, wet areas are protected, drains fall to the stack.</p>;
  return (
    <div className="card">
      <h3 className="section-title">Checks ({shown.length})</h3>
      <ul className="svc-checks">
        {shown.slice(0, 20).map((w, i) => (
          <li key={i} className={w.level}>
            <button className="link" onClick={() => onPick(w.ref)}>
              <strong>{w.level === 'error' ? 'Fix' : w.level === 'warn' ? 'Check' : 'Note'}:</strong> {w.text}
              {w.rule && <span className="muted small svc-rule"> {w.rule}</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Circuits({ calc, onEdit, onRegroup }: { calc: ServicesCalc; onEdit: (edit: ServiceEdit) => void; onRegroup: () => void }) {
  return (
    <div className="card">
      <button type="button" className="button small svc-regroup" title="Group the points into circuits again" onClick={onRegroup}>
        Regroup circuits
      </button>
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

/** F-207: the engineering behind the layout: supply and board, single-line, water and drains, ducts, fittings. */
function EngineeringCard({ calc, services, system, onEdit, onStacks }: { calc: ServicesCalc; services: Services; system: System; onEdit: (edit: ServiceEdit) => void; onStacks?: () => void }) {
  const e = calc.engineering!;
  const el = e.electrical;
  const pl = e.plumbing;
  // Each discipline's own engineering: the board for wiring, sizing for plumbing, AC, ducts and gas for the rest.
  const showE = (system === 'electrical' || system === 'both') && el;
  const showP = (system === 'plumbing' || system === 'both') && pl;
  const showM = system === 'extras' || system === 'both';
  return (
    <div className="card" id="engineering">
      <h3 className="section-title">Engineering · {e.region === 'IN' ? 'India' : e.region === 'US' ? 'United States' : 'Europe'}</h3>
      <p className="muted small">Design estimates from the layout by the region’s rules; an engineer checks and signs the real design. The board schedule, single-line diagram and sizing tables are in the drawing set.</p>
      <p className="small svc-rules-from">
        {e.rulesFrom
          ? `Sized to ${e.rulesFrom.country ?? 'the country'}’s own figures as the AI gave them${e.rulesFrom.model ? ` (${e.rulesFrom.model}${e.rulesFrom.askedAt ? `, ${e.rulesFrom.askedAt.slice(0, 10)}` : ''})` : ''}: ${e.rulesFrom.source}. ${e.rulesFrom.notes ?? ''} A local engineer confirms them.`
          : `Sized to the cited ${CODE_NAMES[e.region]} rule set. When the project has a country, designing the services again asks the AI for that country’s own figures; these are used when it cannot answer.`}
      </p>
      {showE && (
        <>
          <h4>Supply and board</h4>
          <dl className="svc-facts">
            <dt>Demand</dt>
            <dd>{el.demandKw} kW of {el.connectedKw} kW connected · {el.currentA} A</dd>
            <dt>Supply</dt>
            <dd>
              <select aria-label="Supply" value={el.supply} onChange={(ev) => onEdit({ op: 'supply', supply: ev.target.value as 'single' | 'three' })}>
                <option value="single">Single phase</option>
                <option value="three">Three phase</option>
              </select>
              {el.recommended !== el.supply && <span className="bad"> · {el.recommended} phase recommended</span>}
            </dd>
            <dt>Incomer</dt>
            <dd>{el.incomerA} A, {el.poles}-pole · {el.serviceCable}, {el.serviceM} m</dd>
            <dt>Voltage drop</dt>
            <dd className={el.worstDropPct > 5 ? 'bad' : ''}>{el.serviceDropPct}% in the service · {el.worstDropPct}% to the farthest point</dd>
            <dt>Fault level</dt>
            <dd className={el.faultKaBoard > el.breakingKa ? 'bad' : ''}>{el.faultKaBoard} kA at the board{el.motorKa > 0 ? ` (${el.motorKa} kA from the AC motors)` : ''} · breakers of {el.breakingKa} kA</dd>
            {el.phases && (
              <>
                <dt>Phases</dt>
                <dd>R {(el.phases.R / 1000).toFixed(1)} · Y {(el.phases.Y / 1000).toFixed(1)} · B {(el.phases.B / 1000).toFixed(1)} kW · {el.phases.imbalancePct}% out of balance</dd>
              </>
            )}
          </dl>
          <OneLine nodes={el.oneLine} />
          <div className="table-wrap">
            <table className="svc-table">
              <thead>
                <tr><th>Way</th><th>Circuit</th><th>Phase</th><th>Demand</th><th>Breaker</th><th>Earth loop</th></tr>
              </thead>
              <tbody>
                {el.schedule.map((r) => (
                  <tr key={r.circuitId}>
                    <td>{r.way}</td>
                    <td>{r.name}</td>
                    <td>{r.phase === 'L' ? '' : r.phase}</td>
                    <td>{r.demandW} W</td>
                    <td>{r.breaker}</td>
                    <td className={r.zs !== null && r.zsMax !== null && r.zs > r.zsMax ? 'bad' : ''}>{r.zs === null ? '' : `${r.zs} Ω${r.zsMax === null ? ' (RCD)' : ` of ${r.zsMax}`}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {showP && (
        <>
          <h4>Water and drains</h4>
          <dl className="svc-facts">
            <dt>Peak flow</dt>
            <dd>{pl.peakLps} L/s from {pl.fixtures} fixtures ({pl.method === 'hunter' ? 'fixture units' : 'DIN 1988-300'})</dd>
            <dt>Riser</dt>
            <dd>{pl.riser.size} mm at {pl.riser.velocity} m/s</dd>
            {pl.headM !== null && (
              <>
                <dt>Head at the top outlet</dt>
                <dd className={pl.headM < 2 ? 'bad' : ''}>{Math.max(0, pl.headM).toFixed(1)} m from the tank</dd>
              </>
            )}
            <dt>{pl.stack.count > 1 ? 'Soil stacks' : 'Soil stack'}</dt>
            <dd className={pl.stack.fitted > 0 && pl.stack.fitted < pl.stack.needed ? 'bad' : ''}>{pl.stack.count > 1 ? `${pl.stack.count}, ${pl.stack.needed} mm for the ${pl.stack.most} ${pl.drainUnit === 'DFU' ? 'fixture units' : 'discharge units'} of the busiest` : `${pl.stack.needed} mm for ${pl.drainUnits} ${pl.drainUnit === 'DFU' ? 'fixture units' : 'discharge units'}`}</dd>
          </dl>
          <div className="table-wrap">
            <table className="svc-table">
              <thead>
                <tr><th>Floor</th><th>Fixtures</th><th>Peak</th><th>Main</th><th>Drain</th></tr>
              </thead>
              <tbody>
                {pl.levels.map((l) => (
                  <tr key={l.levelId}>
                    <td>{l.name}</td>
                    <td>{l.fixtures}</td>
                    <td>{l.peakLps} L/s</td>
                    <td>{l.size} mm, {l.velocity} m/s</td>
                    <td>{l.drain} mm, {l.dfu} units</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <RiserDiagram pl={pl} />
          {onStacks && (
            <p className="notice">
              Some bathrooms or kitchens are too far from a drain stack.{' '}
              <button type="button" className="button small" onClick={onStacks}>Add drain stacks</button>
            </p>
          )}
          <TrapArms pl={pl} rule={`Limits: ${cite(rulesWith(e.region, services.rules).trapArm)}.`} />
        </>
      )}
      {showP && (
        <div className="svc-isos">
          {servicesIsometrics(calc).map((iso) => (
            <Isometric key={iso.number} iso={iso} />
          ))}
        </div>
      )}
      {showM && services.extras?.systems.includes('hvac') && (
        <>
          <h4>Air conditioning</h4>
          <label className="small">
            Kind{' '}
            <select aria-label="Air conditioning kind" value={services.extras.acType ?? 'split'} onChange={(ev) => onEdit({ op: 'extras', acType: ev.target.value as 'split' | 'ducted' })}>
              <option value="split">Split units, one a room</option>
              <option value="ducted">Ducted, one unit a floor</option>
            </select>
          </label>
          {e.supplyAir.length > 0 && (
            <div className="table-wrap">
              <table className="svc-table">
                <thead>
                  <tr><th>Supply duct</th><th>Air</th><th>Speed</th><th>Friction</th><th>Length</th></tr>
                </thead>
                <tbody>
                  {e.supplyAir.map((d, i) => (
                    <tr key={i}>
                      <td>{d.rect ? `${d.rect} mm (Ø${d.duct})` : `Ø${d.duct} mm`}</td>
                      <td>{d.m3h} m³/h</td>
                      <td>{d.velocity} m/s</td>
                      <td>{d.paPerM} Pa/m</td>
                      <td>{d.length} m</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {showM && e.gas.length > 0 && (
        <>
          <h4>Gas</h4>
          <div className="table-wrap">
            <table className="svc-table">
              <thead>
                <tr><th>To</th><th>Load</th><th>Flow</th><th>Pipe</th><th>Length</th><th>Pressure drop</th></tr>
              </thead>
              <tbody>
                {e.gas.map((g, i) => (
                  <tr key={i}>
                    <td>{g.appliance}</td>
                    <td>{g.kw} kW</td>
                    <td>{g.m3h} m³/h</td>
                    <td>{g.pipe}</td>
                    <td>{g.lengthM} m</td>
                    <td className={g.dropMbar > g.allowedMbar ? 'bad' : ''}>{g.dropMbar} of {g.allowedMbar} mbar</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {showM && e.ventilation.length > 0 && (
        <>
          <h4>Ducts</h4>
          <div className="table-wrap">
            <table className="svc-table">
              <thead>
                <tr><th>Exhaust</th><th>Air</th><th>Duct</th><th>Speed</th><th>Friction</th></tr>
              </thead>
              <tbody>
                {e.ventilation.map((v) => (
                  <tr key={v.roomId}>
                    <td>{v.room}</td>
                    <td>{v.m3h} m³/h</td>
                    <td>Ø{v.duct} mm</td>
                    <td>{v.velocity} m/s</td>
                    <td>{v.paPerM} Pa/m</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <h4>Fittings</h4>
      <p className="small">
        {e.fittings
          .filter((f) => (f.elbows || f.tees) && (system === 'both' || (system === 'electrical') === isElectric(f.system)))
          .map((f) => `${FITTING_LABEL[f.system] ?? f.system}: ${f.elbows} bends, ${f.tees} tees`)
          .join(' · ')}
      </p>
    </div>
  );
}

const FITTING_LABEL: Record<string, string> = { cable: 'Conduit', data: 'Data', cold: 'Cold water', hot: 'Hot water', drain: 'Drains', vent: 'Ducts and vents', gas: 'Gas', refrigerant: 'Refrigerant', condensate: 'Condensate', earth: 'Earthing', dc: 'Solar' };

/** F-207: an isometric riser drawing, from the runs as laid. */
function Isometric({ iso }: { iso: IsometricSheet }) {
  const all = iso.lines.flatMap((l) => l.pts);
  const xs = all.map((p) => p[0]);
  const ys = all.map((p) => p[1]);
  const [x0, y0] = [Math.min(...xs) - 0.6, Math.min(...ys) - 0.6];
  const w = Math.max(...xs) - x0 + 1.6;
  const h = Math.max(...ys) - y0 + 0.6;
  const k = Math.min(520 / w, 360 / h);
  const P = (p: [number, number]) => `${((p[0] - x0) * k).toFixed(1)},${((p[1] - y0) * k).toFixed(1)}`;
  return (
    <figure className="svc-iso">
      <figcaption className="small">{iso.title}</figcaption>
      <svg width={w * k} height={h * k} viewBox={`0 0 ${w * k} ${h * k}`} role="img" aria-label={iso.title} style={{ maxWidth: '100%', height: 'auto' }}>
        {iso.lines.map((l, i) => (
          <polyline key={i} points={l.pts.map(P).join(' ')} fill="none" stroke={l.color} strokeWidth={l.width * 6} strokeDasharray={l.dashed ? '5 4' : undefined} strokeLinejoin="round" />
        ))}
        {iso.labels.map((l, i) => {
          const [x, y] = P(l.at).split(',').map(Number) as [number, number];
          return (
            <text key={i} x={x + 3} y={y - 3} className={l.text.length <= 4 ? 'svc-ol-label' : 'svc-ol-detail'}>{l.text}</text>
          );
        })}
      </svg>
    </figure>
  );
}

/** The single-line diagram: the chain from the supply to the busbar, and the circuits off it. */
function OneLine({ nodes }: { nodes: { id: string; kind: string; label: string; detail: string }[] }) {
  const chain = nodes.filter((n) => n.kind !== 'circuit');
  const circuits = nodes.filter((n) => n.kind === 'circuit');
  const step = 92;
  const width = Math.max(520, circuits.length * step + 20);
  const busY = chain.length * 44 + 10;
  return (
    <div className="svc-oneline" role="img" aria-label={`Single-line diagram: ${nodes.map((n) => n.label).join(', ')}`}>
      <svg width={width} height={busY + 80} viewBox={`0 0 ${width} ${busY + 80}`} style={{ maxWidth: '100%', height: 'auto' }}>
        {chain.map((n, i) => (
          <g key={n.id}>
            <rect x={10} y={10 + i * 44} width={180} height={26} rx={3} className="svc-ol-box" />
            <text x={18} y={27 + i * 44} className="svc-ol-label">{n.label}</text>
            <text x={200} y={27 + i * 44} className="svc-ol-detail">{n.detail}</text>
            <line x1={100} y1={36 + i * 44} x2={100} y2={54 + i * 44} className="svc-ol-wire" />
          </g>
        ))}
        <line x1={10} y1={busY} x2={Math.max(110, 30 + (circuits.length - 1) * step)} y2={busY} className="svc-ol-bus" />
        {circuits.map((n, i) => (
          <g key={n.id}>
            <line x1={20 + i * step} y1={busY} x2={20 + i * step} y2={busY + 22} className="svc-ol-wire" />
            <rect x={14 + i * step} y={busY + 22} width={12} height={14} className="svc-ol-box" />
            <text x={10 + i * step} y={busY + 52} className="svc-ol-label">{n.label.length > 14 ? `${n.label.slice(0, 13)}…` : n.label}</text>
            <text x={10 + i * step} y={busY + 66} className="svc-ol-detail">{n.detail.split(', ')[0]}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}

type Plumbed = NonNullable<NonNullable<ServicesCalc['engineering']>['plumbing']>;

/**
 * F-228: the plumbing riser diagram: the water riser and the soil stack up through every floor with
 * fixtures, each floor's main and drain as the engineering sized them. Floors are evenly spaced, not to scale.
 */
function RiserDiagram({ pl }: { pl: Plumbed }) {
  const floors = [...pl.levels].reverse();
  const gap = 78;
  const top = 58;
  const height = top + floors.length * gap + 70;
  const waterX = 150;
  const stackX = 380;
  const fromTank = pl.source === 'tank';
  const groundY = top + floors.length * gap;
  const desc = `Riser diagram: a ${pl.riser.size} mm water riser ${fromTank ? 'down from the overhead tank' : 'up from the supply'} and ${pl.stack.count > 1 ? `${pl.stack.count} soil stacks` : 'a soil stack'} of ${pl.stack.needed} mm, through ${floors.map((f) => `${f.name} (${f.fixtures} fixtures, ${f.size} mm main, ${f.drain} mm drain)`).join(', ')}.`;
  return (
    <figure className="svc-riser">
      <figcaption className="small">Riser diagram · not to scale</figcaption>
      <svg viewBox={`0 0 600 ${height}`} width={600} height={height} role="img" aria-label={desc}>
        {/* Top: the tank or nothing; the stack's vent above the roof. */}
        {fromTank && (
          <g>
            <rect x={waterX - 40} y={6} width={80} height={24} rx={3} className="svc-ol-box" />
            <text x={waterX} y={22} textAnchor="middle" className="svc-ol-label">Overhead tank</text>
          </g>
        )}
        <text x={stackX} y={20} textAnchor="middle" className="svc-ol-detail">Vent above the roof</text>
        <line x1={stackX} y1={26} x2={stackX} y2={groundY + 30} className="svc-rd-drain" />
        <line x1={waterX} y1={fromTank ? 30 : top} x2={waterX} y2={groundY + (fromTank ? 0 : 30)} className="svc-rd-water" />
        <text x={waterX - 8} y={top - 10} textAnchor="end" className="svc-ol-label">{pl.riser.size} mm riser</text>
        <text x={stackX + 8} y={top - 10} className="svc-ol-label">{pl.stack.count > 1 ? `${pl.stack.count} × ` : ''}{pl.stack.needed} mm stack{pl.stack.count > 1 ? 's' : ''}</text>
        {floors.map((f, i) => {
          const y = top + i * gap + gap / 2;
          return (
            <g key={f.levelId}>
              <line x1={10} y1={top + (i + 1) * gap} x2={590} y2={top + (i + 1) * gap} className="svc-rd-floor" />
              <text x={14} y={top + (i + 1) * gap - 6} className="svc-ol-label">{f.name}</text>
              <line x1={waterX} y1={y} x2={waterX + 90} y2={y} className="svc-rd-water" />
              <circle cx={waterX} cy={y} r={3} className="svc-rd-joint" />
              <text x={waterX + 6} y={y - 8} className="svc-ol-detail">{f.size} mm main</text>
              <text x={waterX + 6} y={y + 16} className="svc-ol-detail">{f.peakLps} L/s, {f.fixtures} fixtures</text>
              <line x1={stackX - 90} y1={y + 6} x2={stackX} y2={y + 12} className="svc-rd-drain" />
              <circle cx={stackX} cy={y + 12} r={3} className="svc-rd-joint" />
              <text x={stackX + 8} y={y + 4} className="svc-ol-detail">{f.drain} mm drain</text>
              <text x={stackX + 8} y={y + 20} className="svc-ol-detail">{f.dfu} {pl.drainUnit === 'DFU' ? 'fixture units' : 'L/s'}</text>
            </g>
          );
        })}
        {!fromTank && (
          <text x={waterX} y={groundY + 46} textAnchor="middle" className="svc-ol-detail">{pl.source === 'mains' ? 'From the mains' : 'Supply'}</text>
        )}
        <text x={stackX} y={groundY + 46} textAnchor="middle" className="svc-ol-detail">To the inspection chamber and sewer</text>
      </svg>
    </figure>
  );
}

/** F-228: each fixture's drain against the longest a trap may be from its vent. */
function TrapArms({ pl, rule }: { pl: Plumbed; rule: string }) {
  const [all, setAll] = useState(false);
  if (!pl.trapArms.length) return null;
  const far = pl.trapArms.filter((a) => !a.ok);
  const rows = all ? pl.trapArms : [...far, ...pl.trapArms.filter((a) => a.ok)].slice(0, Math.max(6, far.length));
  return (
    <>
      <h4>Traps and their vent</h4>
      <p className="muted small">
        {far.length ? `${far.length} of ${pl.trapArms.length} traps are farther from the stack’s vent than allowed: they can be siphoned dry and let drain smells in.` : `All ${pl.trapArms.length} traps are within reach of the stack’s vent.`} WCs are not limited. {rule}
      </p>
      <div className="table-wrap">
        <table className="svc-table">
          <thead>
            <tr><th>Fixture</th><th>Drain</th><th>To the stack</th><th>Allowed</th></tr>
          </thead>
          <tbody>
            {rows.map((a) => (
              <tr key={a.nodeId}>
                <td>{a.label}</td>
                <td>{a.dia} mm</td>
                <td className={a.ok ? '' : 'bad'}>{a.lengthM.toFixed(1)} m</td>
                <td>{a.maxM} m</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pl.trapArms.length > rows.length || all ? (
        <button type="button" className="button quiet" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${pl.trapArms.length}`}
        </button>
      ) : null}
    </>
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

