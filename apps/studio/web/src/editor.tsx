import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { api, type Project } from './api.js';
import { AreaEditor } from './area-editor.js';

type Point = [number, number];
interface Wall {
  wallId: string;
  start: Point;
  end: Point;
  thickness: number;
  type: string;
}
interface Opening {
  openingId: string;
  kind: 'door' | 'window';
  wallId: string;
  offset: number;
  width: number;
  swing: string | null;
}
interface Room {
  roomId: string;
  label: string;
  area: number;
  polygon: Point[];
}
interface Level {
  levelId: string;
  name: string;
  walls: Wall[];
  openings: Opening[];
  rooms: Room[];
}
type Selection = { kind: 'wall'; id: string } | { kind: 'opening'; id: string } | { kind: 'room'; id: string } | null;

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

/** Hand edits to the plan. The server checks each one, and refuses any that would break the plan. */
export function EditTab({ project, version, onChanged }: { project: Project; version: number; onChanged: () => void }) {
  const [levels, setLevels] = useState<Level[] | null | undefined>(undefined);
  const [levelIndex, setLevelIndex] = useState(0);
  const [selection, setSelection] = useState<Selection>(null);
  const [adding, setAdding] = useState<'door' | 'window' | null>(null);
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
  /** F-175: the project also has an outer area, and which of the two is being edited. */
  const [hasArea, setHasArea] = useState(false);
  const [editing, setEditing] = useState<'building' | 'area'>('building');
  const history = useRef<unknown[]>([]);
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
        setHasArea(result.hasArea === true);
        setReferences(result.references ?? []);
        spec.current = result.spec;
        history.current = [];
      })
      .catch((error: Error) => live && setProblem({ message: error.message }));
    return () => {
      live = false;
    };
  }, [project.id, project.specId, version]);

  const send = useCallback(
    async (body: unknown, note: string, isUndo = false) => {
      setBusy(true);
      setProblem(null);
      setSaved('');
      const previous = spec.current;
      try {
        const result = await api(`/projects/${project.id}/edit`, body);
        setLevels(result.levels);
        spec.current = result.spec;
        if (!isUndo) history.current.push(previous);
        setSaved([note, ...(result.notes ?? [])].join(' '));
        ownEdits.current++;
        onChanged();
      } catch (error) {
        const failure = error as Error & { hint?: string };
        setProblem({ message: failure.message, ...(failure.hint ? { hint: failure.hint } : {}) });
      } finally {
        setBusy(false);
        setDrag(null);
      }
    },
    [project.id, onChanged],
  );

  if (!project.specId) return <div className="placeholder">You can edit the plan by hand once there is one.</div>;
  if (levels === undefined) return <div className="placeholder">{problem ? problem.message : 'Loading the plan…'}</div>;
  if (levels === null && districtOnly) return <AreaEditor project={project} version={version} onChanged={onChanged} />;
  if (hasArea && editing === 'area') {
    return (
      <>
        <EditSwitch editing={editing} onSwitch={setEditing} />
        <AreaEditor project={project} version={version} onChanged={onChanged} />
      </>
    );
  }
  if (levels === null) return <div className="placeholder">Open the Plan tab first, so the assistant can place the walls.</div>;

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
      setAdding(null);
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
    if (previous) void send({ restore: previous }, 'Undone.', true);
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

  return (
    <div className="editor">
      {hasArea && <EditSwitch editing={editing} onSwitch={setEditing} />}
      <div className="toolbar" role="toolbar" aria-label="Edit the plan">
        {levels.length > 1 &&
          levels.map((item, i) => (
            <button key={item.levelId} className={`button ${i === levelIndex ? 'primary' : ''}`} onClick={() => { setLevelIndex(i); setSelection(null); }}>
              {item.name}
            </button>
          ))}
        <button className={`button ${adding === 'door' ? 'primary' : ''}`} aria-pressed={adding === 'door'} onClick={() => setAdding(adding === 'door' ? null : 'door')}>
          Add door
        </button>
        <button className={`button ${adding === 'window' ? 'primary' : ''}`} aria-pressed={adding === 'window'} onClick={() => setAdding(adding === 'window' ? null : 'window')}>
          Add window
        </button>
        <button className="button" disabled={busy || history.current.length === 0} onClick={undo}>
          Undo
        </button>
        {references.some((r) => r.levelId === level?.levelId) && (
          <label className="small">
            <input type="checkbox" checked={showReference} onChange={(event) => setShowReference(event.target.checked)} /> Show sketch
          </label>
        )}
        <span className="muted small" role="status" aria-live="polite">
          {busy ? 'Checking…' : adding ? `Click a wall to add a ${adding}.` : saved}
        </span>
      </div>

      {problem && (
        <div className="notice bad" role="alert">
          Not changed: {problem.message}
          {problem.hint ? ` ${problem.hint}` : ''}
        </div>
      )}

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
        onKeyDown={(event) => {
          if (event.key === 'ArrowUp' || event.key === 'ArrowRight') { event.preventDefault(); nudge(1); }
          if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') { event.preventDefault(); nudge(-1); }
        }}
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
                  setSelection({ kind: 'room', id: room.roomId });
                  setRename(room.label);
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
      </svg>

      <div className="card pe-panel">
        {!selection && <p className="muted small">Select a wall to move it, a door or window to move or resize it, or a room to rename it. Every change is checked, and one that would break the plan is refused with the reason.</p>}
        {selectedWall && (
          <div className="pe-actions">
            <strong>{selectedWall.type === 'exterior' ? 'Outside wall' : 'Inside wall'}</strong>
            <span className="muted small">{length(selectedWall).toFixed(2)} m long. Drag it, or nudge it.</span>
            <button className="button" disabled={busy} onClick={() => nudge(-1)}>
              Move back 10 cm
            </button>
            <button className="button" disabled={busy} onClick={() => nudge(1)}>
              Move forward 10 cm
            </button>
          </div>
        )}
        {selectedOpening && (
          <div className="pe-actions">
            <strong>{selectedOpening.kind === 'door' ? 'Door' : 'Window'}</strong>
            <span className="muted small">{selectedOpening.width.toFixed(2)} m wide. Drag it along its wall.</span>
            <button className="button" disabled={busy} onClick={() => send({ edit: { type: 'resizeOpening', openingId: selectedOpening.openingId, width: selectedOpening.width - 0.1 } }, 'Resized.')}>
              Narrower
            </button>
            <button className="button" disabled={busy} onClick={() => send({ edit: { type: 'resizeOpening', openingId: selectedOpening.openingId, width: selectedOpening.width + 0.1 } }, 'Resized.')}>
              Wider
            </button>
            {selectedOpening.kind === 'door' && (
              <button className="button" disabled={busy} onClick={() => send({ edit: { type: 'flipDoor', openingId: selectedOpening.openingId } }, 'Door swing changed.')}>
                Change swing
              </button>
            )}
            <button
              className="button"
              disabled={busy}
              onClick={() => {
                setSelection(null);
                void send({ edit: { type: 'removeOpening', openingId: selectedOpening.openingId } }, 'Removed.');
              }}
            >
              Remove
            </button>
          </div>
        )}
        {selectedRoom && (
          <form
            className="pe-actions"
            onSubmit={(event) => {
              event.preventDefault();
              void send({ edit: { type: 'renameRoom', roomId: selectedRoom.roomId, label: rename } }, 'Renamed.');
            }}
          >
            <label className="field-inline">
              Room name
              <input value={rename} maxLength={80} onChange={(event) => setRename(event.target.value)} />
            </label>
            <span className="muted small">{selectedRoom.area.toFixed(1)} m²</span>
            <button className="button" disabled={busy || !rename.trim() || rename.trim() === selectedRoom.label}>
              Rename
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

/** F-175: a project with an outer area edits either its building's plan or the area round it. */
function EditSwitch({ editing, onSwitch }: { editing: 'building' | 'area'; onSwitch: (to: 'building' | 'area') => void }) {
  return (
    <div className="tabs small edit-switch" role="tablist" aria-label="What to edit">
      <button role="tab" className="tab" aria-selected={editing === 'building'} onClick={() => onSwitch('building')}>
        Building plan
      </button>
      <button role="tab" className="tab" aria-selected={editing === 'area'} onClick={() => onSwitch('area')}>
        Area
      </button>
    </div>
  );
}
