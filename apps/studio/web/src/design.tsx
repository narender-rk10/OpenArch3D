/**
 * F-194 to F-197 in the studio: the Brief step (what was asked, the style bible, the references, and
 * building again), the Design step (a live board of every part as it is made, its picture, score and
 * Redo), and the Options step (other layouts of the same rooms, A to E, side by side).
 */
import { useCallback, useEffect, useState } from 'react';
import { api, type Project } from './api.js';
import { StartBox, type StartRequest } from './start.js';

type State = 'waiting' | 'running' | 'done' | 'kept' | 'fallback' | 'failed' | 'skipped';
interface TaskStatus {
  taskId: string;
  kind: string;
  title: string;
  state: State;
  calls: number;
  score?: number;
  pictureUrl?: string;
  note?: string;
}
interface Board {
  jobId: string;
  route: { scope: string; title: string; style: string; questions: string[]; assumptions: string[] } | null;
  specId?: string;
  statuses: TaskStatus[];
  used: number;
  limit: number;
  stage: 'routing' | 'structure' | 'design' | 'stitching' | 'done' | 'failed';
  notes: string[];
}
interface Part {
  partId: string;
  kind: string;
  title: string;
  version: number;
  score?: number;
  fallback?: boolean;
  notes: string[];
  model?: string;
  madeAt: string;
  value?: Record<string, unknown>;
}
interface DesignView {
  scope: string;
  title: string;
  style: string;
  bible: { summary: string; palette: string[]; materials: string[]; windows: string; roofs: string; era: string; furniture: string; light: string } | null;
  references: string[];
  parts: Part[];
  dressed: boolean;
}
interface BuildView {
  board: Board | null;
  budget: number;
  today?: { left: number; limit: number };
  design: DesignView | null;
}

const STAGES: [Board['stage'], string][] = [
  ['routing', 'Reading the brief'],
  ['structure', 'Laying out'],
  ['design', 'Designing the parts'],
  ['stitching', 'Joining them'],
  ['done', 'Done'],
];
/** Every state says what it is in words, never by colour alone. */
const STATE_WORDS: Record<State, string> = { waiting: 'Waiting', running: 'Working', done: 'Made', kept: 'Kept', fallback: 'Plain stand-in', failed: 'Failed', skipped: 'Skipped' };
const live = (board: Board | null) => Boolean(board && board.stage !== 'done' && board.stage !== 'failed');

/** The board and the saved design, polled while a run goes on. */
export function useBuild(project: Project, version: number, onFinished: () => void): [BuildView | null, () => void] {
  const [view, setView] = useState<BuildView | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wasLive = false;
    const poll = async () => {
      try {
        const next = await api<BuildView>(`/projects/${project.id}/build`);
        if (stopped) return;
        setView(next);
        if (live(next.board)) {
          wasLive = true;
          timer = setTimeout(poll, 1500);
        } else if (wasLive) onFinished();
      } catch {
        if (!stopped) timer = setTimeout(poll, 4000);
      }
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [project.id, version, tick, onFinished]);
  return [view, refresh];
}

function Swatches({ colours }: { colours: string[] }) {
  return (
    <span className="swatches large" aria-label={`Colours: ${colours.join(', ')}`}>
      {colours.map((c, i) => (
        <i key={`${c}-${i}`} style={{ background: c }} title={c} />
      ))}
    </span>
  );
}

function Redo({ project, part, onStarted }: { project: Project; part: { partId: string; title: string }; onStarted: () => void }) {
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      await api(`/projects/${project.id}/build/redo`, { partId: part.partId, ...(words.trim() ? { instruction: words.trim() } : {}) });
      setOpen(false);
      setWords('');
      onStarted();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!open)
    return (
      <button className="button quiet small-button" onClick={() => setOpen(true)} aria-label={`Redo ${part.title}`}>
        Redo
      </button>
    );
  return (
    <div className="redo">
      <input value={words} onChange={(e) => setWords(e.target.value)} placeholder="What to change, such as darker, more wood" aria-label={`What to change in ${part.title}`} onKeyDown={(e) => e.key === 'Enter' && void go()} />
      <button className="button primary small-button" disabled={busy} onClick={() => void go()}>
        {busy ? 'Starting…' : 'Make again'}
      </button>
      <button className="button quiet small-button" onClick={() => setOpen(false)}>
        Cancel
      </button>
      {error && (
        <p className="notice bad" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** What a choice part decided, shown as the swatches and words it chose. */
function PartValue({ part }: { part: Part }) {
  const v = part.value;
  if (!v) return null;
  if (part.kind === 'interior')
    return (
      <p className="muted small">
        <Swatches colours={[String(v.wall)]} /> {String(v.floor).replace(/-/g, ' ')} · {String(v.furniture ?? '')}
      </p>
    );
  if (part.kind === 'exterior')
    return (
      <p className="muted small">
        <Swatches colours={[String(v.facade), String(v.trim)]} /> Facade and trim
      </p>
    );
  if (part.kind === 'services') return <p className="muted small">{String(v.summary ?? '')} Open the Services step to see and edit it.</p>;
  if (part.kind === 'copy')
    return (
      <p className="small">
        <b>{String(v.headline ?? '')}</b> {String(v.tagline ?? '')}
      </p>
    );
  return null;
}

/**
 * F-197: the plan rising into its 3D model. The drawing tilts back and copies of it lift off one
 * another, so the walls seem to grow out of the paper. Still for anyone who asks for less motion.
 */
export function PlanRise({ project, version }: { project: Project; version: number }) {
  const [svgUrl, setSvgUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!project.specId) return;
    let made: string | null = null;
    // The drawing alone, cropped from its sheet, so the plan fills the stage.
    api<{ plan: { levels: { svgUrl: string; viewBox: number[] }[] } | null }>(`/projects/${project.id}/plan`)
      .then(async (r) => {
        const level = r.plan?.levels[0];
        if (!level) return setSvgUrl(null);
        const svg = await (await fetch(level.svgUrl)).text();
        const cropped = svg.replace(/<svg\b[^>]*>/, (tag) => tag.replace(/\s(width|height|viewBox)="[^"]*"/g, '').replace('<svg', `<svg viewBox="${level.viewBox.join(' ')}" preserveAspectRatio="xMidYMid meet"`));
        made = URL.createObjectURL(new Blob([cropped], { type: 'image/svg+xml' }));
        setSvgUrl(made);
      })
      .catch(() => setSvgUrl(null));
    return () => {
      if (made) URL.revokeObjectURL(made);
    };
  }, [project.id, project.specId, version]);
  if (!svgUrl) return null;
  const layers = 10;
  return (
    <div className="plan-rise" aria-label="The plan rising into its 3D model" role="img">
      <div className="plan-rise-stage">
        {Array.from({ length: layers }, (_, i) => (
          <img key={i} src={svgUrl} alt="" style={{ ['--i' as string]: i, opacity: i === 0 ? 1 : 0.16 + (0.5 * i) / layers }} />
        ))}
      </div>
    </div>
  );
}

/** F-197: the live board while a run goes on, and the saved parts after it. */
export function DesignTab({ project, version, onChanged, onProject }: { project: Project; version: number; onChanged: () => void; onProject: () => void }) {
  const finished = useCallback(() => {
    onProject();
    onChanged();
  }, [onChanged, onProject]);
  const [view, refresh] = useBuild(project, version, finished);
  if (!view) return <div className="placeholder">Loading…</div>;
  const { board, design } = view;
  if (!board && !design)
    return (
      <div className="placeholder">
        <div>
          <p>This project was not designed part by part yet.</p>
          <p className="muted small">Describe it on the Brief step, with pictures you like, and every part is designed here as you watch.</p>
        </div>
      </div>
    );
  const stageIndex = board ? STAGES.findIndex(([s]) => s === board.stage) : STAGES.length - 1;
  const saved = new Map((design?.parts ?? []).map((p) => [p.partId, p]));
  return (
    <div className="stack design">
      {board && (
        <div className="card">
          <div className="section-row">
            <h2>{board.route?.title ?? 'Building'}</h2>
            <span className="spacer" />
            <span className="muted small">
              {board.used} of {board.limit} model calls{view.today ? ` · ${view.today.left} of ${view.today.limit} left today` : ''}
            </span>
          </div>
          <ol className="stages" aria-label="Progress">
            {STAGES.map(([stage, label], i) => (
              <li key={stage} aria-current={board.stage === stage ? 'step' : undefined} className={i < stageIndex || board.stage === 'done' ? 'past' : i === stageIndex ? 'now' : ''}>
                {label}
              </li>
            ))}
          </ol>
          <div className="meter" role="progressbar" aria-valuemin={0} aria-valuemax={board.limit} aria-valuenow={board.used} aria-label="Model calls used">
            <span style={{ width: `${Math.min(100, (board.used / Math.max(1, board.limit)) * 100)}%` }} />
          </div>
          {board.stage === 'failed' && (
            <p className="notice bad" role="alert">
              {board.notes.at(-1) ?? 'The run stopped.'}
            </p>
          )}
          {board.route?.assumptions.length ? <p className="muted small">Assumed: {board.route.assumptions.join('; ')}.</p> : null}
          {board.notes.length > 0 && board.stage !== 'failed' && (
            <ul className="muted small notes">
              {board.notes.map((note, i) => (
                <li key={i}>{note}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {board?.stage === 'done' || (!board && design) ? (
        <div className="card rise-card">
          <PlanRise project={project} version={version} />
          <div>
            <h2>{design?.title ?? 'Designed'}</h2>
            <p className="muted small">The plan, its 3D model and the walkthrough all show the designed parts. Open 3D or Tour to look round.</p>
          </div>
        </div>
      ) : null}
      {design?.bible && (
        <div className="card bible">
          <h2>Style bible</h2>
          <Swatches colours={design.bible.palette} />
          <p>{design.bible.summary}</p>
          <p className="muted small">
            {design.bible.materials.join(', ')} · windows: {design.bible.windows} · roofs: {design.bible.roofs} · {design.bible.era} · furniture: {design.bible.furniture} · light: {design.bible.light}
          </p>
          {design.references.length > 0 && (
            <div className="references">
              {design.references.map((url, i) => (
                <img key={url} src={url} alt={`Reference ${i + 1}`} />
              ))}
            </div>
          )}
        </div>
      )}
      <div className="part-grid">
        {(board?.statuses.length ? board.statuses : (design?.parts ?? []).map((p): TaskStatus => ({ taskId: p.partId, kind: p.kind, title: p.title, state: (p.fallback ? 'fallback' : 'done') as State, calls: 0, ...(p.score !== undefined ? { score: p.score } : {}) })))
          .filter((s) => s.kind !== 'bible' || s.state !== 'kept')
          .map((status) => {
            const part = saved.get(status.taskId);
            const redoable = !live(board) && part && status.kind !== 'structure' && status.kind !== 'bible';
            return (
              <div key={status.taskId} className={`part-card state-${status.state}`}>
                {status.pictureUrl ? <img src={status.pictureUrl} alt={status.title} /> : <div className={`part-picture kind-${status.kind}`} aria-hidden="true" />}
                <div className="part-body">
                  <div className="section-row">
                    <strong>{status.title}</strong>
                  </div>
                  <p className="small">
                    <span className={`badge state-${status.state}`}>{STATE_WORDS[status.state]}</span>
                    {status.score !== undefined && <span className="muted"> · scored {status.score}/10</span>}
                    {status.calls > 0 && <span className="muted"> · {status.calls} call{status.calls === 1 ? '' : 's'}</span>}
                    {part && <span className="muted"> · version {part.version}</span>}
                  </p>
                  {part && <PartValue part={part} />}
                  {status.note && <p className="muted small">{status.note}</p>}
                  {redoable && <Redo project={project} part={{ partId: status.taskId, title: status.title }} onStarted={refresh} />}
                </div>
              </div>
            );
          })}
      </div>
      {design?.dressed && <p className="muted small">The garden, park and other built parts stand round the buildings in the Tour.</p>}
    </div>
  );
}

/** F-193 on a project: what was asked, and building it (again) from words and pictures. */
export function BriefTab({ project, version, go, onProject }: { project: Project; version: number; go: (to: string) => void; onProject: () => void }) {
  const [view] = useBuild(project, version, onProject);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const start = async (request: StartRequest, fresh: boolean) => {
    setBusy(true);
    setError('');
    try {
      await api(`/projects/${project.id}/build`, { ...request, fresh });
      go(`/s/${project.id}/design`);
    } catch (failure) {
      setError((failure as Error).message);
      setBusy(false);
    }
  };
  const design = view?.design;
  return (
    <div className="stack">
      {design && (
        <div className="card">
          <h2>{design.title}</h2>
          <p className="muted small">
            A {design.scope} · {design.parts.length} designed part{design.parts.length === 1 ? '' : 's'}
            {design.style ? ` · ${design.style}` : ''}
          </p>
        </div>
      )}
      <div className="card">
        <h2>{project.specId ? 'Design further, or start again' : 'Describe what you want to build'}</h2>
        <p className="muted small">
          {project.specId ? 'Words and pictures here design this project further. Start again lays it out anew.' : 'Any scope, from one room to a city. Pictures you like make it look like them.'}
          {view?.today ? ` A build uses up to ${view.budget} model calls; ${view.today.left} of ${view.today.limit} are left today.` : ''}
        </p>
        <StartBox busy={busy} submitLabel={project.specId ? 'Design further' : 'Build it'} onStart={(r) => void start(r, false)} {...(project.specId ? { secondary: { label: 'Start again', onClick: (brief: string) => void start({ brief, images: [] }, true) } } : {})} />
        {error && (
          <p className="notice bad" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

interface Option {
  label: string;
  seed: number;
  score: number;
  svgUrl: string;
  rooms: { roomId: string; label: string; area: number }[];
  current: boolean;
}

/** F-197: two to five layouts of the same rooms, side by side, to compare and keep one. */
export function OptionsTab({ project, version, onChanged }: { project: Project; version: number; onChanged: () => void }) {
  const [count, setCount] = useState(3);
  const [options, setOptions] = useState<Option[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<number | null>(null);
  useEffect(() => {
    if (!project.specId) return;
    setOptions(null);
    setError('');
    api<{ options: Option[] }>(`/projects/${project.id}/options?count=${count}`)
      .then((r) => setOptions(r.options))
      .catch((failure: Error) => setError(failure.message));
  }, [project.id, project.specId, version, count]);
  if (!project.specId) return <div className="placeholder">Options appear once there is a plan.</div>;
  const keep = async (seed: number) => {
    setBusy(seed);
    try {
      const r = await api<{ options: Option[] }>(`/projects/${project.id}/options`, { seed, count });
      setOptions(r.options);
      onChanged();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const roomIds = [...new Set((options ?? []).flatMap((o) => o.rooms.map((r) => r.roomId)))];
  return (
    <div className="stack">
      <div className="section-row">
        <p className="muted small">The same rooms, laid out in other ways. Keeping one saves it as a new version, so you can go back.</p>
        <span className="spacer" />
        <label className="muted small">
          Options{' '}
          <select value={count} onChange={(e) => setCount(Number(e.target.value))}>
            {[2, 3, 4, 5].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
      </div>
      {error && (
        <p className="notice bad" role="alert">
          {error}
        </p>
      )}
      {!options && !error && <p className="muted">Laying out the options…</p>}
      {options && (
        <div className="options-grid">
          {options.map((o) => (
            <div key={o.seed} className={`card option${o.current ? ' current' : ''}`}>
              <div className="section-row">
                <h2>Option {o.label}</h2>
                <span className="spacer" />
                {o.current ? <span className="badge state-done">In use</span> : null}
              </div>
              <img src={o.svgUrl} alt={`Plan of option ${o.label}`} className="option-plan" />
              <table className="option-rooms">
                <tbody>
                  {roomIds.map((id) => {
                    const room = o.rooms.find((r) => r.roomId === id);
                    return (
                      <tr key={id}>
                        <td>{room?.label ?? id}</td>
                        <td className="num">{room ? `${room.area} m²` : '–'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {!o.current && (
                <button className="button primary" disabled={busy !== null} onClick={() => void keep(o.seed)}>
                  {busy === o.seed ? 'Keeping…' : `Keep option ${o.label}`}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
