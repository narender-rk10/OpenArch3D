/**
 * F-245, F-254: a report in the frame of Pipes & wiring: what is placed and the key to its colours on the left, the
 * home in 3D and the plan side by side in the middle, and the numbers and checks on the right.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { pointInPolygon, type Layout2D } from '@openarch3d/compiler-2d';
import { api } from './api.js';
import { ColourKey, useNarrow } from './colour-key.js';
import { FullScreenButton } from './full-screen.js';
import { modelLevels } from './model-geometry.js';
import ModelView, { type Look } from './model-view.js';
import type { ReportMark } from './report-marks.js';
import './model-editor.css';
import './services.css';

const nothing = () => undefined;
const nowhere = () => Promise.resolve();
const NO_POINTS: [number, number][] = [];
/** Lines and surfaces that are not things a person would look for in a list. */
const UNLISTED = new Set(['route', 'beam', 'cost-wall']);

type Canvas = '3d' | 'plan' | 'both';
const savedCanvas = (): Canvas => {
  const saved = localStorage.getItem('oa3d.canvas');
  return saved === '3d' || saved === 'plan' ? saved : 'both';
};

/** A level's drawing, with one kind alone and the picked one ringed. The studio's own drawing, its words escaped. */
function PlanDrawing({ svg, label, only, pick }: { svg: string; label: string; only: string | null; pick: number | null }) {
  const host = useRef<HTMLDivElement>(null);
  const html = useMemo(() => ({ __html: svg }), [svg]);
  useEffect(() => {
    host.current?.querySelectorAll<SVGElement>('[data-kind]').forEach((el) => {
      el.style.display = !only || el.dataset.kind === only ? '' : 'none';
      el.classList.toggle('picked', pick !== null && el.dataset.mark === String(pick));
    });
  }, [html, only, pick]);
  return <div ref={host} className="eng-plan" role="img" aria-label={label} dangerouslySetInnerHTML={html} />;
}

export default function ReportFrame({ projectId, version, title, marks, legend, drawings, note, tools, side }: { projectId: string; version: number; title: string; marks: ReportMark[]; legend: { kind: string; label: string; color?: string }[]; drawings: { levelId: string; name: string; svg: string }[]; note?: string; tools?: ReactNode; side: ReactNode }) {
  const [layouts, setLayouts] = useState<Layout2D[] | null>(null);
  const [failed, setFailed] = useState('');
  const [floor, setFloor] = useState(-1);
  const [only, setOnly] = useState<string | null>(null);
  const [pick, setPick] = useState<number | null>(null);
  const [canvas, setCanvas] = useState<Canvas>(savedCanvas);
  const [look, setLook] = useState<Look>('xray');
  const [labels, setLabels] = useState(false);
  const [body, narrow] = useNarrow();
  useEffect(() => {
    let live = true;
    api<{ layouts: Layout2D[] }>(`/projects/${projectId}/services`)
      .then((r) => live && setLayouts(r.layouts))
      .catch((e: Error) => live && setFailed(e.message));
    return () => {
      live = false;
    };
  }, [projectId, version]);
  const levels = useMemo(() => (layouts ? modelLevels([...layouts].sort((a, b) => a.level.elevation - b.level.elevation)) : []), [layouts]);
  // Amounts are in the label already; the rest are counted.
  const rows = useMemo(() => legend.filter((l) => marks.some((m) => m.kind === l.kind)).map((l) => ({ id: l.kind, color: l.color ?? '#6b7280', label: `${l.label}${l.kind.startsWith('cost-') || UNLISTED.has(l.kind) ? '' : ` (${marks.filter((m) => m.kind === l.kind).length})`}`, pick: true })), [legend, marks]);
  const placed = useMemo(() => ({ marks, colours: Object.fromEntries(legend.map((l) => [l.kind, l.color ?? '#6b7280'])), only, pick }), [marks, legend, only, pick]);
  const rooms = useMemo(() => marks.map((m) => layouts?.find((l) => l.level.levelId === m.levelId)?.rooms.find((r) => pointInPolygon(m.at, r.polygon))?.label ?? ''), [marks, layouts]);
  if (failed) return <p className="notice bad" role="alert">The drawing could not be opened: {failed}</p>;
  if (!levels.length) return <div className="placeholder eng-opening">Opening the drawing…</div>;

  const every = floor < 0 || floor >= levels.length;
  const levelId = every ? null : levels[floor]!.levelId;
  // The frame and the roof are drawn once, for the floor they belong to.
  const drawing = drawings.find((d) => d.levelId === (pick !== null ? marks[pick]!.levelId : levelId)) ?? drawings[0];
  /** The drawing numbers its own level's marks; the list numbers them all. */
  const here = drawing ? marks.flatMap((m, i) => (m.levelId === drawing.levelId ? [i] : [])) : [];
  const listed = marks.map((m, i) => ({ m, i })).filter(({ m }) => !UNLISTED.has(m.kind) && (!only || m.kind === only) && (!levelId || m.levelId === levelId));
  const name = new Map(legend.map((l) => [l.kind, l.label]));
  const key = <ColourKey rows={rows} only={only} over={narrow} note={note ?? ''} onOnly={(kind) => { setOnly(kind); if (pick !== null && kind && marks[pick]!.kind !== kind) setPick(null); }} />;
  const download = () => {
    if (!drawing) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([drawing.svg], { type: 'image/svg+xml' }));
    a.download = `${title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${drawing.levelId}.svg`;
    a.click();
  };
  return (
    <div className="editor model-editor svc-page svc-3d eng-frame">
      <div className="me-top" role="toolbar" aria-label="What is shown">
        <div className="segmented" role="group" aria-label="View">
          {([['3d', '3D'], ['plan', 'Plan'], ['both', 'Both']] as const).map(([id, label]) => (
            <button key={id} type="button" aria-pressed={canvas === id} onClick={() => { setCanvas(id); localStorage.setItem('oa3d.canvas', id); }}>
              {label}
            </button>
          ))}
        </div>
        {levels.length > 1 && (
          <select aria-label="Floor" value={every ? -1 : floor} onChange={(e) => { setFloor(Number(e.target.value)); setPick(null); }}>
            <option value={-1}>Every floor</option>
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
        {canvas !== '3d' && drawing && <button type="button" className="button small" onClick={download}>Download drawing</button>}
        {tools}
        <FullScreenButton of=".model-editor" name={title} />
      </div>
      <div className="me-body" ref={body}>
        <aside className="me-side me-browser" aria-label="What is shown">
          {!narrow && key}
          {canvas !== 'plan' && (
            <label className="me-check">
              <input type="checkbox" checked={labels} onChange={(e) => setLabels(e.target.checked)} /> Room names
            </label>
          )}
          <details open>
            <summary>On the plan <span className="muted">{listed.length}</span></summary>
            <ul>
              {listed.map(({ m, i }) => {
                const what = m.outline ? (m.label ?? name.get(m.kind)!) : (name.get(m.kind) ?? m.label ?? m.kind);
                return (
                  <li key={i}>
                    <button type="button" className="me-item" aria-pressed={pick === i} onClick={() => setPick(pick === i ? null : i)}>
                      <span><i className="eng-dot" style={{ background: placed.colours[m.kind] }} aria-hidden="true" />{what}</span>
                      <span className="muted">{m.outline ? (every && levels.length > 1 ? levels.find((l) => l.levelId === m.levelId)?.name : '') : rooms[i]}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </details>
        </aside>
        <div className="me-canvas">
          <div className={`me-views ${canvas}`}>
            {canvas !== 'plan' && (
              <ModelView
                levels={levels}
                levelIndex={every ? levels.length - 1 : floor}
                alone={!every}
                selection={null}
                tool="select"
                draft={NO_POINTS}
                look={look}
                section={null}
                labels={labels}
                services={null}
                placed={placed}
                onSelect={nothing}
                onAddOpening={nothing}
                onDraw={nothing}
                onMoveWall={nowhere}
                onMoveOpening={nowhere}
              />
            )}
            {canvas !== '3d' && drawing && (
              <div className="me-plan">
                <PlanDrawing svg={drawing.svg} label={`${drawing.name}: ${title} drawn on the plan. ${legend.map((l) => l.label).join(', ')}.`} only={only} pick={pick === null ? null : here.indexOf(pick)} />
              </div>
            )}
          </div>
          {narrow && key}
        </div>
        <aside className="me-side me-props" aria-label="Numbers and checks">{side}</aside>
      </div>
    </div>
  );
}
