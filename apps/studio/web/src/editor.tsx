import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { RoomTypeSchema } from '@openarch3d/spec';
import type { ServicesCalc } from '@openarch3d/services';
import { servicesChoices, type ServicesShow } from '@openarch3d/services/three';
import { FullScreenButton } from './full-screen.js';
import { api, type Project } from './api.js';
import { describeOpening, describeWall, plainProblem } from './edit-words.js';
import { drawnSize, snapDraw, type DrawPoint, type ModelLevel, type ModelOpening, type ModelWall, type Point, type Selection } from './model-geometry.js';
import type { Look, Section, Tool } from './model-view.js';
import './model-editor.css';

const ModelView = lazy(() => import('./model-view.js'));

type Wall = ModelWall;
type Opening = ModelOpening;
type Level = ModelLevel;
type Canvas = '3d' | 'plan' | 'both' | 'sheet';

const MARGIN = 1;
const SNAP = 0.05;
const snap = (value: number) => Math.round(value / SNAP) * SNAP;
const length = (wall: Wall) => Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
const isStraight = (wall: Wall) => Math.abs(wall.start[0] - wall.end[0]) < 1e-6 || Math.abs(wall.start[1] - wall.end[1]) < 1e-6;
const isHorizontal = (wall: Wall) => Math.abs(wall.start[1] - wall.end[1]) < 1e-6;

function centroid(polygon: Point[]): Point {
  const sum = polygon.reduce<Point>((total, p) => [total[0] + p[0], total[1] + p[1]], [0, 0]);
  return [sum[0] / polygon.length, sum[1] / polygon.length];
}

const TOOLS: { id: Tool; label: string; hint: string; icon: ReactNode }[] = [
  { id: 'select', label: 'Select', hint: 'Click a wall, door, window or room. Drag what is selected to move it.', icon: <path d="M5 3l14 8-6 1.500L10 19z" /> },
  { id: 'door', label: 'Add door', hint: 'Click a wall to add a door.', icon: <path d="M6 21V3h12v18M3 21h18M14.500 12v1" /> },
  { id: 'window', label: 'Add window', hint: 'Click a wall to add a window.', icon: <path d="M4 4h16v16H4zM12 4v16M4 12h16" /> },
  { id: 'wall', label: 'Draw wall', hint: 'Click where the wall starts: on a wall, a corner or the floor.', icon: <path d="M3 6h18v12H3zM3 12h18M9 6v6M15 12v6" /> },
  { id: 'measure', label: 'Measure', hint: 'Click two points on the 3D model for the distance between them.', icon: <path d="M3 16L16 3l5 5L8 21zM7 12l2 2M10 9l2 2M13 6l2 2" /> },
];
const ROOM_USES = RoomTypeSchema.options;
const LOOKS: { id: Look; label: string }[] = [
  { id: 'shaded', label: 'Materials' },
  { id: 'white', label: 'White model' },
  { id: 'xray', label: 'See-through' },
  { id: 'lines', label: 'Lines only' },
];

/**
 * F-236: the one page for a building's plan: seen in 3D and flat, changed by hand, and read as the finished drawing
 * with its checks and areas. The server checks each change, and refuses any that would break the plan.
 * `sheet` is that drawing; it also says so when there is no plan to edit, and calls back once it has drawn one.
 */
export function EditTab({ project, version, onChanged, sheet }: { project: Project; version: number; onChanged: () => void; sheet: (drawn: () => void) => ReactNode }) {
  const [levels, setLevels] = useState<Level[] | null | undefined>(undefined);
  const [levelIndex, setLevelIndex] = useState(0);
  const [selection, setSelection] = useState<Selection>(null);
  /** F-235: the 3D model, the flat plan or both, and how the model is shown. */
  const [canvas, setCanvas] = useState<Canvas>(() => (['3d', 'plan', 'both'].includes(localStorage.getItem('oa3d.canvas') ?? '') ? (localStorage.getItem('oa3d.canvas') as Canvas) : '3d'));
  const [tool, setTool] = useState<Tool>('select');
  const [draft, setDraft] = useState<Point[]>([]);
  const [look, setLook] = useState<Look>('shaded');
  const [section, setSection] = useState<Section>(null);
  const [alone, setAlone] = useState(true);
  const [labels, setLabels] = useState(true);
  const [calc, setCalc] = useState<ServicesCalc | null>(null);
  const [services, setServices] = useState<ServicesShow>('none');
  const [planHover, setPlanHover] = useState<DrawPoint | null>(null);
  const [drawnOnce, setDrawnOnce] = useState(false);
  const adding = tool === 'door' || tool === 'window' ? tool : null;
  const [problem, setProblem] = useState<{ message: string; hint?: string } | null>(null);
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState<{ wallId: string; by: number } | { openingId: string; offset: number } | null>(null);
  const [rename, setRename] = useState('');
  /** The picture the plan was read from, shown faded under it so the plan can be corrected against it. */
  const [references, setReferences] = useState<{ url: string; levelId: string; box: [number, number, number, number]; outline: [number, number, number, number] }[]>([]);
  const [showReference, setShowReference] = useState(true);
  /** The project is an outer area with no building yet, such as a place from a map. */
  const [districtOnly, setDistrictOnly] = useState(false);
  const history = useRef<unknown[]>([]);
  const future = useRef<unknown[]>([]);
  const spec = useRef<unknown>(null);
  const svg = useRef<SVGSVGElement>(null);
  const dragStart = useRef<{ pointer: number; origin: number } | null>(null);
  const ownEdits = useRef(0);

  useEffect(() => {
    if (!project.specId) return;
    // Our own edit already has its result. Only a change from elsewhere, such as the assistant, reloads.
    if (ownEdits.current > 0) {
      ownEdits.current--;
      return;
    }
    let live = true;
    api(`/projects/${project.id}/editor`)
      .then((result) => {
        if (!live) return;
        setLevels(result.levels);
        setDistrictOnly(result.districtOnly === true);
        setReferences(result.references ?? []);
        spec.current = result.spec;
        history.current = [];
        future.current = [];
      })
      .catch((error: Error) => live && setProblem({ message: error.message }));
    return () => {
      live = false;
    };
  }, [project.id, project.specId, version, drawnOnce]);

  // The services drawn in the model, when any are designed. A project without them simply has no such layer.
  useEffect(() => {
    if (!project.specId || !levels) return;
    let live = true;
    api<{ calc: ServicesCalc | null }>(`/projects/${project.id}/services`)
      .then((answer) => live && setCalc(answer.calc))
      .catch(() => live && setCalc(null));
    return () => {
      live = false;
    };
  }, [project.id, project.specId, levels]);
  const servicesView = useMemo(() => (calc ? { runs: calc.runs, marks: calc.marks } : null), [calc]);
  const layers = useMemo(() => (servicesView ? servicesChoices(servicesView) : []), [servicesView]);
  const shownServices = useMemo(() => (servicesView && services !== 'none' ? { view: servicesView, show: services } : null), [servicesView, services]);

  const send = useCallback(
    async (body: unknown, note: string | ((result: { levels: Level[] }) => string), step: 'edit' | 'undo' | 'redo' = 'edit'): Promise<boolean> => {
      setBusy(true);
      setProblem(null);
      setSaved('');
      const previous = spec.current;
      try {
        const result = await api(`/projects/${project.id}/edit`, body);
        setLevels(result.levels);
        spec.current = result.spec;
        if (step === 'undo') future.current.push(previous);
        else history.current.push(previous);
        if (step === 'edit') future.current = [];
        // F-235: a room just parted off is picked, to be named.
        const made = step === 'edit' ? (result.levels as Level[]).flatMap((l) => l.rooms).find((r) => /^room-added-/.test(r.roomId) && !(levels ?? []).some((l) => l.rooms.some((old) => old.roomId === r.roomId))) : undefined;
        if (made) setRename(made.label);
        // What was selected may be gone: a wall taken out, or an undo.
        setSelection((now) => {
          if (made) return { kind: 'room', id: made.roomId };
          if (!now) return now;
          const has = (result.levels as Level[]).some((l) => (now.kind === 'wall' ? l.walls.some((w) => w.wallId === now.id) : now.kind === 'opening' ? l.openings.some((o) => o.openingId === now.id) : l.rooms.some((r) => r.roomId === now.id)));
          return has ? now : null;
        });
        setSaved([typeof note === 'string' ? note : note(result), ...(result.notes ?? [])].join(' '));
        ownEdits.current++;
        onChanged();
        return true;
      } catch (error) {
        const failure = error as Error & { hint?: string };
        setProblem({ message: failure.message, ...(failure.hint ? { hint: failure.hint } : {}) });
        return false;
      } finally {
        setBusy(false);
        setDrag(null);
      }
    },
    [project.id, onChanged, levels],
  );

  if (!project.specId) return <div className="placeholder">You can edit the plan by hand once there is one.</div>;
  if (levels === undefined) return <div className="placeholder">{problem ? problem.message : 'Loading the plan…'}</div>;
  // F-259: the map is changed on its own page.
  if (levels === null && districtOnly) return <div className="placeholder">This project is a map with no building of yours yet. Add one on the Map page.</div>;
  // No walls yet, or no plan at all: the drawing places them, or says what is there instead.
  if (levels === null) return sheet(() => setDrawnOnce(true));

  const level = levels[levelIndex] ?? levels[0]!;
  const xs = level.walls.flatMap((wall) => [wall.start[0], wall.end[0]]);
  const ys = level.walls.flatMap((wall) => [wall.start[1], wall.end[1]]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  // Plan y runs north and screen y runs down, so y is flipped once here.
  const Y = (y: number) => maxY + minY - y;
  const viewBox = `${minX - MARGIN} ${minY - MARGIN} ${maxX - minX + MARGIN * 2} ${maxY - minY + MARGIN * 2}`;

  const toPlan = (event: { clientX: number; clientY: number }): Point => {
    const box = svg.current!.getScreenCTM()!.inverse();
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(box);
    return [p.x, Y(p.y)];
  };
  const wallOf = (id: string) => level.walls.find((wall) => wall.wallId === id);
  const selectedWall = selection?.kind === 'wall' ? wallOf(selection.id) : undefined;
  const selectedOpening = selection?.kind === 'opening' ? level.openings.find((o) => o.openingId === selection.id) : undefined;
  const selectedRoom = selection?.kind === 'room' ? level.rooms.find((r) => r.roomId === selection.id) : undefined;

  const pointAlong = (wall: Wall, at: number): Point => {
    const total = length(wall);
    return [wall.start[0] + ((wall.end[0] - wall.start[0]) / total) * at, wall.start[1] + ((wall.end[1] - wall.start[1]) / total) * at];
  };
  const alongOf = (wall: Wall, p: Point) => {
    const total = length(wall);
    return ((p[0] - wall.start[0]) * (wall.end[0] - wall.start[0]) + (p[1] - wall.start[1]) * (wall.end[1] - wall.start[1])) / total;
  };

  const startWallDrag = (event: ReactPointerEvent, wall: Wall) => {
    event.stopPropagation();
    if (adding) {
      const width = adding === 'door' ? 0.9 : 1.2;
      const offset = Math.max(0, snap(alongOf(wall, toPlan(event)) - width / 2));
      void send({ edit: { type: 'addOpening', wallId: wall.wallId, kind: adding, offset } }, adding === 'door' ? 'Door added.' : 'Window added.');
      setTool('select');
      return;
    }
    setSelection({ kind: 'wall', id: wall.wallId });
    if (!isStraight(wall)) return;
    (event.target as Element).setPointerCapture(event.pointerId);
    const p = toPlan(event);
    dragStart.current = { pointer: isHorizontal(wall) ? p[1] : p[0], origin: 0 };
    setDrag({ wallId: wall.wallId, by: 0 });
  };
  const startOpeningDrag = (event: ReactPointerEvent, opening: Opening) => {
    event.stopPropagation();
    setSelection({ kind: 'opening', id: opening.openingId });
    const wall = wallOf(opening.wallId);
    if (!wall) return;
    (event.target as Element).setPointerCapture(event.pointerId);
    dragStart.current = { pointer: alongOf(wall, toPlan(event)), origin: opening.offset };
    setDrag({ openingId: opening.openingId, offset: opening.offset });
  };
  const onMove = (event: ReactPointerEvent) => {
    if (!drag || !dragStart.current) return;
    const p = toPlan(event);
    if ('wallId' in drag) {
      const wall = wallOf(drag.wallId)!;
      setDrag({ wallId: drag.wallId, by: snap((isHorizontal(wall) ? p[1] : p[0]) - dragStart.current.pointer) });
    } else {
      const opening = level.openings.find((o) => o.openingId === drag.openingId)!;
      const wall = wallOf(opening.wallId)!;
      const offset = snap(dragStart.current.origin + alongOf(wall, p) - dragStart.current.pointer);
      setDrag({ openingId: drag.openingId, offset: Math.max(0, Math.min(length(wall) - opening.width, offset)) });
    }
  };
  const onUp = () => {
    const finished = drag;
    dragStart.current = null;
    if (!finished) return;
    if ('wallId' in finished) {
      if (Math.abs(finished.by) < SNAP / 2) setDrag(null);
      else void send({ edit: { type: 'moveWall', wallId: finished.wallId, by: finished.by } }, `Wall moved ${Math.abs(finished.by).toFixed(2)} m.`);
    } else {
      const opening = level.openings.find((o) => o.openingId === finished.openingId);
      if (!opening || Math.abs(opening.offset - finished.offset) < SNAP / 2) setDrag(null);
      else void send({ edit: { type: 'moveOpening', openingId: finished.openingId, offset: finished.offset } }, 'Moved.');
    }
  };

  /** A nudge from the keyboard or a button, so the editor works without a mouse. */
  const nudge = (direction: 1 | -1) => {
    if (selectedWall) void send({ edit: { type: 'moveWall', wallId: selectedWall.wallId, by: direction * 0.1 } }, 'Wall moved 0.10 m.');
    else if (selectedOpening) void send({ edit: { type: 'moveOpening', openingId: selectedOpening.openingId, offset: Math.max(0, selectedOpening.offset + direction * 0.1) } }, 'Moved.');
  };
  const undo = () => {
    const previous = history.current.pop();
    if (previous) void send({ restore: previous }, 'Undone.', 'undo');
  };
  const redo = () => {
    const next = future.current.pop();
    if (next) void send({ restore: next }, 'Done again.', 'redo');
  };
  const addOpening = (wallId: string, kind: 'door' | 'window', offset: number) => {
    setTool('select');
    return send({ edit: { type: 'addOpening', wallId, kind, offset } }, kind === 'door' ? 'Door added.' : 'Window added.');
  };
  const dropDraft = () => {
    setDraft([]);
    setPlanHover(null);
  };
  const drawWalls = async (points: Point[]) => {
    const made = (result: { levels: Level[] }) =>
      result.levels.reduce((n, l) => n + l.rooms.length, 0) > levels.reduce((n, l) => n + l.rooms.length, 0)
        ? 'Wall added, with a door in it. Name the new room and say what it is for.'
        : 'Wall added. It does not close off a space, so no room was made.';
    // Refused: the last point comes off, so another end can be tried.
    if (await send({ edit: { type: 'drawWalls', levelId: level.levelId, points } }, made)) {
      dropDraft();
      setTool('select');
    } else setDraft(points.slice(0, -1));
  };
  /** F-236: a click while drawing. Reaching a wall, or clicking the last point again, ends it. */
  const drawPoint = (point: DrawPoint) => {
    if (busy) return;
    const last = draft.at(-1);
    if (last && Math.hypot(last[0] - point.at[0], last[1] - point.at[1]) < 0.01) {
      if (draft.length > 1) void drawWalls(draft);
      return;
    }
    const next = [...draft, point.at];
    if (draft.length > 0 && point.on) void drawWalls(next);
    else setDraft(next);
  };
  const remove = () => {
    if (selectedOpening) void send({ edit: { type: 'removeOpening', openingId: selectedOpening.openingId } }, 'Removed.');
    else if (selectedWall?.type === 'interior') void send({ edit: { type: 'removeWall', wallId: selectedWall.wallId } }, (result) => (result.levels.reduce((n, l) => n + l.rooms.length, 0) < levels.reduce((n, l) => n + l.rooms.length, 0) ? 'Wall taken out. The two rooms are one.' : 'Wall taken out.'));
  };
  const pick = (next: Selection, index = levelIndex) => {
    setSelection(next);
    if (index !== levelIndex) setLevelIndex(index);
    const picked = next?.kind === 'room' ? levels[index]?.rooms.find((r) => r.roomId === next.id) : undefined;
    if (picked) setRename(picked.label);
  };
  const showCanvas = (next: Canvas) => {
    setCanvas(next);
    if (next !== 'sheet') localStorage.setItem('oa3d.canvas', next);
  };
  const onKey = (event: React.KeyboardEvent) => {
    const on = event.target as HTMLElement;
    if (on.closest('input, select, textarea') || busy) return;
    if (tool === 'wall' && draft.length > 0) {
      const back = event.key === 'Backspace' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z');
      if (back) setDraft(draft.slice(0, -1));
      else if (event.key === 'Enter' && !on.closest('button') && draft.length > 1) void drawWalls(draft);
      else if (event.key === 'Escape') dropDraft();
      else return;
      event.preventDefault();
      return;
    }
    const step = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowDown' || event.key === 'ArrowLeft' ? -1 : 0;
    if (step && (selectedWall || selectedOpening)) nudge(step);
    else if (event.key === 'Escape') {
      setTool('select');
      setSelection(null);
      dropDraft();
    } else if (event.key === 'Delete' || event.key === 'Backspace') remove();
    else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') (event.shiftKey ? redo : undo)();
    else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') redo();
    else return;
    event.preventDefault();
  };

  const shown = (wall: Wall): Wall => {
    if (!drag || !('wallId' in drag) || drag.by === 0) return wall;
    const moved = wallOf(drag.wallId)!;
    const horizontal = isHorizontal(moved);
    const axis = horizontal ? 1 : 0;
    const along = horizontal ? 0 : 1;
    const line = moved.start[axis];
    const [lo, hi] = [Math.min(moved.start[along], moved.end[along]), Math.max(moved.start[along], moved.end[along])];
    const shift = (p: Point): Point => {
      const on = Math.abs(p[axis] - line) < 1e-6 && p[along] > lo - 1e-6 && p[along] < hi + 1e-6;
      if (!on) return p;
      return horizontal ? [p[0], p[1] + drag.by] : [p[0] + drag.by, p[1]];
    };
    return { ...wall, start: shift(wall.start), end: shift(wall.end) };
  };

  const item = (kind: 'wall' | 'opening' | 'room', id: string, name: string, size: string) => (
    <li key={id}>
      <button type="button" className="me-item" aria-pressed={selection?.kind === kind && selection.id === id} onClick={() => pick({ kind, id })}>
        <span>{name}</span>
        <span className="muted">{size}</span>
      </button>
    </li>
  );
  const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  /** A size typed in: sent when it is left or Enter is pressed, and only if it changed. */
  const size = (label: string, value: number, step: number, save: (next: number) => void) => (
    <label className="me-field" key={`${label}-${selection?.id}-${value}`}>
      <span>{label}</span>
      <span className="me-unit">
        <input
          type="number"
          step={step}
          min="0"
          defaultValue={value.toFixed(2)}
          disabled={busy}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          onBlur={(e) => {
            const next = Number(e.currentTarget.value);
            if (Number.isFinite(next) && Math.abs(next - value) > 0.004) save(next);
          }}
        />
        m
      </span>
    </label>
  );
  const current = TOOLS.find((t) => t.id === tool)!;
  // Measuring needs the model; the plan alone has nothing to click for it.
  const tools = canvas === 'plan' ? TOOLS.filter((t) => t.id !== 'measure') : TOOLS;

  return (
    <div className="editor model-editor" tabIndex={-1} onKeyDown={onKey}>
      <div className="me-top" role="toolbar" aria-label="What is shown">
        <div className="segmented" role="group" aria-label="View">
          {([['3d', '3D'], ['plan', 'Plan'], ['both', 'Both'], ['sheet', 'Drawing & checks']] as const).map(([id, label]) => (
            <button key={id} aria-pressed={canvas === id} onClick={() => { showCanvas(id); dropDraft(); if (id === 'sheet' || (id === 'plan' && tool === 'measure')) setTool('select'); }}>
              {label}
            </button>
          ))}
        </div>
        {levels.length > 1 && canvas !== 'sheet' && (
          <select aria-label="Floor" value={levelIndex} onChange={(e) => { setLevelIndex(Number(e.target.value)); setSelection(null); dropDraft(); }}>
            {levels.map((l, i) => (
              <option key={l.levelId} value={i}>{l.name}</option>
            ))}
          </select>
        )}
        {(canvas === '3d' || canvas === 'both') && (
          <>
            <select aria-label="Style" value={look} onChange={(e) => setLook(e.target.value as Look)}>
              {LOOKS.map((l) => (
                <option key={l.id} value={l.id}>{l.label}</option>
              ))}
            </select>
            {layers.length > 0 && (
              <select aria-label="Services shown" value={services} onChange={(e) => setServices(e.target.value as ServicesShow)}>
                <option value="none">No services</option>
                <option value="both">All services</option>
                {layers.map((l) => (
                  <option key={l.id} value={l.id}>{l.label}</option>
                ))}
              </select>
            )}
            <select aria-label="Cut through" value={section?.axis ?? ''} onChange={(e) => setSection(e.target.value ? { axis: e.target.value as NonNullable<Section>['axis'], at: 0.5 } : null)}>
              <option value="">No section</option>
              <option value="height">Cut level</option>
              <option value="north">Cut front to back</option>
              <option value="east">Cut left to right</option>
            </select>
            {section && <input type="range" className="me-cut" aria-label="Where the cut is" min="0.02" max="1" step="0.01" value={section.at} onChange={(e) => setSection({ ...section, at: Number(e.target.value) })} />}
          </>
        )}
        <span className="spacer" />
        <button className="button small" title="Undo (Ctrl+Z)" disabled={busy || history.current.length === 0} onClick={undo}>
          Undo
        </button>
        <button className="button small" title="Redo (Ctrl+Y)" disabled={busy || future.current.length === 0} onClick={redo}>
          Redo
        </button>
        <FullScreenButton of=".model-editor" name="the plan and its tools" />
      </div>

      {canvas === 'sheet' ? (
        <div className="me-sheet">{sheet(() => undefined)}</div>
      ) : (
      <div className="me-body">
        <aside className="me-side me-browser" aria-label="What the building is made of">
          {levels.some((l) => l.elevation < level.elevation) && canvas !== 'plan' && (
            <label className="me-check">
              <input type="checkbox" checked={!alone} onChange={(e) => setAlone(!e.target.checked)} /> Show the floors below
            </label>
          )}
          {canvas !== 'plan' && (
            <label className="me-check">
              <input type="checkbox" checked={labels} onChange={(e) => setLabels(e.target.checked)} /> Room names
            </label>
          )}
          {canvas !== '3d' && references.some((r) => r.levelId === level.levelId) && (
            <label className="me-check">
              <input type="checkbox" checked={showReference} onChange={(event) => setShowReference(event.target.checked)} /> Show sketch
            </label>
          )}
          <details open>
            <summary>Rooms <span className="muted">{level.rooms.length}</span></summary>
            <ul>{level.rooms.map((r) => item('room', r.roomId, r.label, `${r.area.toFixed(1)} m²`))}</ul>
          </details>
          <details>
            <summary>Doors <span className="muted">{level.openings.filter((o) => o.kind === 'door').length}</span></summary>
            <ul>{level.openings.filter((o) => o.kind === 'door').map((o) => item('opening', o.openingId, cap(describeOpening(level, o.openingId).replace(/^the /, '')), `${o.width.toFixed(2)} m`))}</ul>
          </details>
          <details>
            <summary>Windows <span className="muted">{level.openings.filter((o) => o.kind === 'window').length}</span></summary>
            <ul>{level.openings.filter((o) => o.kind === 'window').map((o) => item('opening', o.openingId, cap(describeOpening(level, o.openingId).replace(/^the /, '')), `${o.width.toFixed(2)} m`))}</ul>
          </details>
          <details>
            <summary>Walls <span className="muted">{level.walls.length}</span></summary>
            <ul>{level.walls.map((w) => item('wall', w.wallId, cap(describeWall(level, w.wallId).replace(/^the /, '')), `${length(w).toFixed(2)} m`))}</ul>
          </details>
        </aside>

        <div className="me-canvas">
          {problem &&
            (() => {
              const plain = plainProblem(problem, level);
              return (
                <div className="notice bad me-problem" role="alert">
                  <span>
                    Not changed: {plain.message}
                    {plain.hint ? ` ${plain.hint}` : ''}
                  </span>
                  <button type="button" className="button quiet small" onClick={() => setProblem(null)}>
                    Close
                  </button>
                </div>
              );
            })()}
          <div className={`me-views ${canvas}`}>
            {canvas !== 'plan' && (
              <Suspense fallback={<div className="placeholder">Standing the model up…</div>}>
                <ModelView
                  levels={levels}
                  levelIndex={levelIndex}
                  alone={alone}
                  selection={selection}
                  tool={tool}
                  draft={draft}
                  look={look}
                  section={section}
                  labels={labels}
                  services={shownServices}
                  onSelect={pick}
                  onAddOpening={(wallId, kind, offset) => void addOpening(wallId, kind, offset)}
                  onDraw={drawPoint}
                  onMoveWall={(wallId, by) => send({ edit: { type: 'moveWall', wallId, by } }, `Wall moved ${Math.abs(by).toFixed(2)} m.`)}
                  onMoveOpening={(openingId, offset) => send({ edit: { type: 'moveOpening', openingId, offset } }, 'Moved.')}
                />
              </Suspense>
            )}
            {canvas !== '3d' && (
              <div className="me-plan">
            <svg
              ref={svg}
              className="plan-editor"
              viewBox={viewBox}
              role="application"
              aria-label={`Floor plan of ${level.name}. Select a wall, door or window, then drag it or use the arrow keys.`}
              tabIndex={0}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerDown={() => setSelection(null)}
            >
              {showReference && references.filter((r) => r.levelId === level.levelId).map((reference) => {
                // Stretch the whole picture so the walls drawn in it land on the plan's walls.
                const [left, top, right, bottom] = reference.box;
                const [west, south, east, north] = reference.outline;
                const width = (east - west) / (right - left);
                const height = (north - south) / (bottom - top);
                return (
                  <image
                    className="pe-reference"
                    href={reference.url}
                    x={west - left * width}
                    y={Y(north) - top * height}
                    width={width}
                    height={height}
                    preserveAspectRatio="none"
                    opacity={0.35}
                    key={reference.url}
                    pointerEvents="none"
                  />
                );
              })}
              {level.rooms.map((room) => {
                const center = centroid(room.polygon);
                return (
                  <g key={room.roomId}>
                    <polygon
                      className={`pe-room ${selection?.kind === 'room' && selection.id === room.roomId ? 'selected' : ''}`}
                      points={room.polygon.map((p) => `${p[0]},${Y(p[1])}`).join(' ')}
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        pick({ kind: 'room', id: room.roomId });
                      }}
                    />
                    <text className="pe-label" x={center[0]} y={Y(center[1])} textAnchor="middle">
                      {room.label}
                    </text>
                    <text className="pe-area" x={center[0]} y={Y(center[1]) + 0.32} textAnchor="middle">
                      {room.area.toFixed(1)} m²
                    </text>
                  </g>
                );
              })}
              {level.walls.map((wall) => {
                const view = shown(wall);
                const selected = selection?.kind === 'wall' && selection.id === wall.wallId;
                return (
                  <g key={wall.wallId}>
                    <line className={`pe-wall ${wall.type} ${selected ? 'selected' : ''}`} x1={view.start[0]} y1={Y(view.start[1])} x2={view.end[0]} y2={Y(view.end[1])} strokeWidth={wall.thickness} />
                    {/* A wider invisible line, so a thin wall is easy to grab, including by touch. */}
                    <line className={`pe-grab ${isStraight(wall) ? (isHorizontal(wall) ? 'ns' : 'ew') : ''}`} x1={view.start[0]} y1={Y(view.start[1])} x2={view.end[0]} y2={Y(view.end[1])} strokeWidth={0.45} onPointerDown={(event) => startWallDrag(event, wall)} />
                  </g>
                );
              })}
              {level.openings.map((opening) => {
                const wall = wallOf(opening.wallId);
                if (!wall) return null;
                const offset = drag && 'openingId' in drag && drag.openingId === opening.openingId ? drag.offset : opening.offset;
                const view = shown(wall);
                const a = pointAlong(view, offset);
                const b = pointAlong(view, offset + opening.width);
                const selected = selection?.kind === 'opening' && selection.id === opening.openingId;
                return (
                  <g key={opening.openingId}>
                    <line className="pe-gap" x1={a[0]} y1={Y(a[1])} x2={b[0]} y2={Y(b[1])} strokeWidth={wall.thickness + 0.02} />
                    <line className={`pe-opening ${opening.kind} ${selected ? 'selected' : ''}`} x1={a[0]} y1={Y(a[1])} x2={b[0]} y2={Y(b[1])} />
                    <line className="pe-grab move" x1={a[0]} y1={Y(a[1])} x2={b[0]} y2={Y(b[1])} strokeWidth={0.5} onPointerDown={(event) => startOpeningDrag(event, opening)} />
                  </g>
                );
              })}
              {tool === 'wall' &&
                (() => {
                  const path = planHover ? [...draft, planHover.at] : draft;
                  const last = draft.at(-1);
                  return (
                    <g>
                      <polyline className="pe-ghost" points={path.map((p) => `${p[0]},${Y(p[1])}`).join(' ')} strokeWidth={0.1} />
                      {path.length > 0 && <circle className="pe-ghost-end" cx={path.at(-1)![0]} cy={Y(path.at(-1)![1])} r={planHover?.on ? 0.16 : 0.08} />}
                      {last && planHover && (
                        <text className="pe-label" x={(last[0] + planHover.at[0]) / 2} y={Y((last[1] + planHover.at[1]) / 2) - 0.2} textAnchor="middle">
                          {drawnSize(last, planHover.at)}
                        </text>
                      )}
                      {/* Over everything, so a click on a wall or door draws and does not pick it. */}
                      <rect
                        className="pe-draw"
                        x={minX - MARGIN}
                        y={minY - MARGIN}
                        width={maxX - minX + MARGIN * 2}
                        height={maxY - minY + MARGIN * 2}
                        onPointerDown={(event) => {
                          event.stopPropagation();
                          drawPoint(snapDraw(level.walls, toPlan(event), draft));
                        }}
                        onPointerMove={(event) => setPlanHover(snapDraw(level.walls, toPlan(event), draft))}
                        onPointerLeave={() => setPlanHover(null)}
                      />
                    </g>
                  );
                })()}
            </svg>
              </div>
            )}
          </div>
          <div className="me-dock">
            <div className="me-tools" role="toolbar" aria-label="Tools">
              {tools.map((t) => (
                <button key={t.id} type="button" className="me-tool" aria-pressed={tool === t.id} title={t.hint} onClick={() => { setTool(tool === t.id ? 'select' : t.id); dropDraft(); }}>
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    {t.icon}
                  </svg>
                  <span>{t.label}</span>
                </button>
              ))}
              {tool === 'wall' && draft.length > 1 && (
                <button type="button" className="me-tool" title="End the wall at the last point (Enter)" disabled={busy} onClick={() => void drawWalls(draft)}>
                  <span>Finish</span>
                </button>
              )}
            </div>
            <span className="me-status small" role="status" aria-live="polite">
              {busy ? 'Checking…' : tool === 'wall' && draft.length > 0 ? 'Click the next point. It ends when it meets a wall, or click the last point again. Esc starts over.' : tool !== 'select' ? current.hint : saved || current.hint}
            </span>
          </div>
        </div>

        <aside className="me-side me-props" aria-label="Properties">
          {!selection && (
            <>
              <h2>{level.name}</h2>
              <dl>
                <dt>Rooms</dt><dd>{level.rooms.length}</dd>
                <dt>Room area</dt><dd>{level.rooms.reduce((sum, r) => sum + r.area, 0).toFixed(1)} m²</dd>
                <dt>Floor height</dt><dd>{level.height.toFixed(2)} m</dd>
                <dt>Level</dt><dd>{level.elevation.toFixed(2)} m</dd>
              </dl>
              <p className="muted small">Select anything to see its sizes and change it. Every change is checked, and one that would break the plan is refused with the reason.</p>
            </>
          )}
          {selectedWall && (
            <>
              <h2>{selectedWall.type === 'interior' ? 'Inside wall' : 'Outside wall'}</h2>
              <p className="muted small">{cap(describeWall(level, selectedWall.wallId))}</p>
              <dl>
                <dt>Length</dt><dd>{length(selectedWall).toFixed(2)} m</dd>
                <dt>Thickness</dt><dd>{Math.round(selectedWall.thickness * 1000)} mm</dd>
                <dt>Height</dt><dd>{selectedWall.height.toFixed(2)} m</dd>
              </dl>
              <div className="me-buttons">
                <button className="button small" disabled={busy} onClick={() => nudge(-1)}>Move back 10 cm</button>
                <button className="button small" disabled={busy} onClick={() => nudge(1)}>Move forward 10 cm</button>
                {selectedWall.type === 'interior' && <button className="button small danger" disabled={busy} onClick={remove}>Take out</button>}
              </div>
            </>
          )}
          {selectedOpening && (
            <>
              <h2>{selectedOpening.kind === 'door' ? 'Door' : 'Window'}</h2>
              <p className="muted small">{cap(describeOpening(level, selectedOpening.openingId))}</p>
              {size('Width', selectedOpening.width, 0.05, (width) => void send({ edit: { type: 'setOpening', openingId: selectedOpening.openingId, width } }, 'Resized.'))}
              {size('Height', selectedOpening.height, 0.05, (height) => void send({ edit: { type: 'setOpening', openingId: selectedOpening.openingId, height } }, 'Resized.'))}
              {selectedOpening.kind === 'window' && size('Above floor', selectedOpening.sill, 0.05, (sillHeight) => void send({ edit: { type: 'setOpening', openingId: selectedOpening.openingId, sillHeight } }, 'Moved.'))}
              {size('From corner', selectedOpening.offset, 0.05, (offset) => void send({ edit: { type: 'moveOpening', openingId: selectedOpening.openingId, offset } }, 'Moved.'))}
              <div className="me-buttons">
                {selectedOpening.kind === 'door' && (
                  <button className="button small" disabled={busy} onClick={() => void send({ edit: { type: 'flipDoor', openingId: selectedOpening.openingId } }, 'Door swing changed.')}>
                    Change swing
                  </button>
                )}
                <button className="button small danger" disabled={busy} onClick={remove}>Remove</button>
              </div>
            </>
          )}
          {selectedRoom && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void send({ edit: { type: 'renameRoom', roomId: selectedRoom.roomId, label: rename } }, 'Renamed.');
              }}
            >
              <h2>Room</h2>
              <label className="me-field">
                <span>Room name</span>
                <input value={rename} maxLength={80} onChange={(event) => setRename(event.target.value)} />
              </label>
              <label className="me-field">
                <span>Used as</span>
                <select value={selectedRoom.type} disabled={busy} onChange={(e) => void send({ edit: { type: 'setRoomUse', roomId: selectedRoom.roomId, use: e.target.value } }, 'Use changed.')}>
                  {ROOM_USES.map((use) => (
                    <option key={use} value={use}>{cap(use)}</option>
                  ))}
                </select>
              </label>
              <dl>
                <dt>Area</dt><dd>{selectedRoom.area.toFixed(1)} m²</dd>
              </dl>
              <div className="me-buttons">
                <button className="button small" disabled={busy || !rename.trim() || rename.trim() === selectedRoom.label}>Rename</button>
              </div>
            </form>
          )}
        </aside>
      </div>
      )}
    </div>
  );
}
