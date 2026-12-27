/**
 * F-194 to F-197 in the studio: the Brief step (what was designed, and ideas for the assistant), the Design step (a live board of every part as it is made, its picture, score and
 * Redo), and the Options step (other layouts of the same rooms, A to E, side by side).
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, type Project } from './api.js';
import { askAssistant } from './ask.js';
import { primaryScope, readyParts } from './catalog.js';
import { BOARDS, EXAMPLES } from './start.js';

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
  stage: 'routing' | 'structure' | 'design' | 'stitching' | 'checking' | 'done' | 'failed';
  step?: string;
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
/** F-288: the last look at the whole project. */
interface Check {
  at: string;
  score?: number;
  stale: boolean;
  problems: string[];
  fixes: { part?: string; what: string }[];
  notes: string[];
  pictures: { label: string; night: boolean; url: string }[];
}
interface BuildView {
  board: Board | null;
  budget: number;
  check?: Check | null;
  today?: { left: number; limit: number };
  design: DesignView | null;
}

const STAGES: [Board['stage'], string][] = [
  ['routing', 'Reading the brief'],
  ['structure', 'Laying out'],
  ['design', 'Designing the parts'],
  ['stitching', 'Joining them'],
  ['checking', 'Checking the whole'],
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

/** F-270: a picture of each part, taken in the walkthrough. The first look at a version waits while they are made. */
function useDesignPictures(project: Project, version: number, ready: boolean) {
  const [state, setState] = useState<{ pictures: Record<string, string>; making: boolean; problem?: string }>({ pictures: {}, making: false });
  useEffect(() => {
    if (!ready || !project.specId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      try {
        const next = await api<typeof state>(`/projects/${project.id}/design/pictures`);
        if (stopped) return;
        setState(next);
        if (next.making) timer = setTimeout(ask, 3000);
      } catch {
        if (!stopped) setState((now) => ({ ...now, making: false, problem: 'The pictures did not load.' }));
      }
    };
    void ask();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [project.id, project.specId, version, ready]);
  return state;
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

/** F-232: what to change is said to the assistant, which makes only this part again. */
function Redo({ title }: { title: string }) {
  return (
    <button className="button quiet small-button" onClick={() => askAssistant(`Redo "${title}": `)} aria-label={`Redo ${title}`} title="Say what to change in the assistant, such as darker, more wood">
      Redo
    </button>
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

/** F-288: the whole project by day and by night, what is wrong in the pictures, and what could be better. */
function FinalCheck({ project, check, parts, onStarted }: { project: Project; check: Check | null; parts: Part[]; onStarted: () => void }) {
  const [night, setNight] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const start = async (fix: boolean) => {
    setBusy(true);
    setFailure('');
    try {
      await api(`/projects/${project.id}/check`, { fix });
      onStarted();
    } catch (error) {
      setFailure((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const titleOf = (partId?: string) => parts.find((p) => p.partId === partId)?.title;
  const pictures = check?.pictures.filter((p) => p.night === night) ?? [];
  const list = (title: string, rows: ReactNode[]) =>
    rows.length > 0 && (
      <div>
        <h3>{title}</h3>
        <ul className="small notes">{rows}</ul>
      </div>
    );
  return (
    <div className="card final-check">
      <div className="section-row">
        <h2>Final check</h2>
        {check?.score !== undefined && <span className={`badge ${check.score >= 8 ? 'state-done' : 'state-fallback'}`}>{check.score}/10 as a whole</span>}
        <span className="spacer" />
        {check && check.pictures.length > 0 && (
          <div className="day-night" role="group" aria-label="Pictures by day or at night">
            <button type="button" aria-pressed={!night} onClick={() => setNight(false)}>
              Day
            </button>
            <button type="button" aria-pressed={night} onClick={() => setNight(true)}>
              Night
            </button>
          </div>
        )}
      </div>
      {!check && <p className="muted small">See the whole project in pictures, by day and by night, with anything dark, blank or unfinished pointed out before you show it to anyone.</p>}
      {check?.stale && <p className="notice">The design has changed since this check. Check again to see it as it is now.</p>}
      {pictures.length > 0 && (
        <div className="check-grid">
          {pictures.map((p, i) => (
            <figure key={`${night}-${i}`}>
              <img src={p.url} alt={`${p.label}, ${night ? 'at night' : 'by day'}`} loading="lazy" />
              <figcaption className="small">{p.label}</figcaption>
            </figure>
          ))}
        </div>
      )}
      {check && check.problems.length === 0 && check.pictures.length > 0 && <p className="small">No picture is dark, blank or burnt out, and no part is unfinished.</p>}
      {check && list('Seen in the pictures', check.problems.map((p) => <li key={p}>{p}</li>))}
      {check &&
        list(
          'What could be better',
          check.fixes.map((f) => {
            const title = titleOf(f.part);
            return (
              <li key={f.what}>
                {title && <b>{title}: </b>}
                {f.what}{' '}
                {title && (
                  <button type="button" className="button quiet small-button" onClick={() => askAssistant(`Redo "${title}": ${f.what}`)} aria-label={`Ask the assistant to change ${title}`}>
                    Change it
                  </button>
                )}
              </li>
            );
          }),
        )}
      {check?.notes.map((n) => (
        <p key={n} className="muted small">
          {n}
        </p>
      ))}
      {failure && (
        <p className="notice bad" role="alert">
          {failure}
        </p>
      )}
      <div className="section-row">
        <button type="button" className="button primary" disabled={busy} onClick={() => void start(false)}>
          {check ? 'Check again' : 'Check the whole project'}
        </button>
        {parts.length > 0 && (
          <button type="button" className="button" disabled={busy} onClick={() => void start(true)} title="The AI improves up to three parts and keeps the better version">
            Check and improve
          </button>
        )}
        <span className="muted small">A check takes a few minutes and 1 model call; improving takes up to 12.</span>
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
  const shots = useDesignPictures(project, version, Boolean(view?.design && !live(view.board)));
  if (!view) return <div className="placeholder">Loading…</div>;
  const { board, design } = view;
  if (!board && !design)
    return (
      <div className="placeholder">
        <div>
          {/* F-219: reached only by a direct link; the Design tool is hidden for such a project. */}
          <p>There is no AI design to show for this project.</p>
          <p className="muted small">Its plan was imported or drawn by hand. To change it, tell the assistant.</p>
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
            <h2>{board.route?.title ?? design?.title ?? 'Building'}</h2>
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
          {live(board) && board.step && (
            <p className="small" role="status">
              {board.step}
            </p>
          )}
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
      {!live(board) && project.specId && <FinalCheck project={project} check={view.check ?? null} parts={design?.parts ?? []} onStarted={refresh} />}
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
      {(shots.making || shots.problem) && (
        <p className="muted small" role="status">
          {shots.making ? 'Taking pictures of the rooms from the walkthrough. This takes about a minute the first time.' : shots.problem}
        </p>
      )}
      <div className="part-grid">
        {(board?.statuses.length ? board.statuses : (design?.parts ?? []).map((p): TaskStatus => ({ taskId: p.partId, kind: p.kind, title: p.title, state: (p.fallback ? 'fallback' : 'done') as State, calls: 0, ...(p.score !== undefined ? { score: p.score } : {}) })))
          .filter((s) => s.kind !== 'bible' || s.state !== 'kept')
          .map((status) => {
            const part = saved.get(status.taskId);
            const picture = shots.pictures[status.taskId] ?? status.pictureUrl;
            const redoable = !live(board) && part && status.kind !== 'structure' && status.kind !== 'bible';
            return (
              <div key={status.taskId} className={`part-card state-${status.state}`}>
                {picture ? <img src={picture} alt={status.title} /> : <div className={`part-picture kind-${status.kind}${shots.making ? ' making' : ''}`} aria-hidden="true" />}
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
                  {redoable && <Redo title={status.title} />}
                </div>
              </div>
            );
          })}
      </div>
      {design?.dressed && <p className="muted small">The garden, park and other built parts stand round the buildings in the Tour.</p>}
    </div>
  );
}

const styleWords = (board: (typeof BOARDS)[number]) => `Style: ${board.words}`;
const STYLE_WORDS = BOARDS.map(styleWords);
/** F-258: every room is designed for the brief, so what helps most is who it is for. */
const WHO_WORDS = 'It is for (who lives here, what they do at home, what they love, the budget): ';

/**
 * F-193 on a project with nothing built yet: ideas for the assistant. F-232: it has no box of its own; a style or an
 * example goes into the assistant's message, to finish and send there. F-242: once built, the assistant alone is enough.
 */
export function BriefTab({ project, version, onProject }: { project: Project; version: number; onProject: () => void }) {
  const [view] = useBuild(project, version, onProject);
  const parts = project.types ?? [];
  if (parts.length > 0 && readyParts(parts).length === 0) {
    return (
      <p className="notice" role="status">
        Every part of this project is planned and not built yet, so there is nothing to build. See what each will do on the Map page.
      </p>
    );
  }
  const examples = EXAMPLES[primaryScope(parts) ?? 'auto'];
  return (
    <div className="stack">
      <div className="card brief-ideas">
        <div className="brief-head">
          <h2>Tell the assistant what to build</h2>
          <button type="button" className="button primary" onClick={() => askAssistant('')}>
            Ask the assistant
          </button>
        </div>
        <p className="muted small">
          Any size, from one room to a city. Add photos you like, a sketch or a plan with its + button. Pick an idea below to put it in your message, then press Send.
          {view?.today ? ` A build uses up to ${view.budget} model calls; ${view.today.left} of ${view.today.limit} are left today.` : ''}
        </p>
        <div className="boards" role="group" aria-label="Styles to ask for">
          <span className="muted small">Style</span>
          {BOARDS.map((b) => (
            <button key={b.id} type="button" className="board-chip" title={b.words} onClick={() => askAssistant(styleWords(b), STYLE_WORDS)}>
              <span className="swatches" aria-hidden="true">
                {b.palette.map((c) => (
                  <i key={c} style={{ background: c }} />
                ))}
              </span>
              {b.name}
            </button>
          ))}
        </div>
        <div className="examples" role="group" aria-label="Ideas to ask for">
          <button type="button" className="chip" title="The AI designs every room round the people in your brief: the more you say about them, the less it looks like anyone else's" onClick={() => askAssistant(WHO_WORDS)}>
            Say who it is for
          </button>
          {examples.map((example) => (
            <button key={example} type="button" className="chip" onClick={() => askAssistant(example, examples)}>
              {example}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
