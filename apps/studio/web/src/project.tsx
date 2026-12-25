import { Fragment, lazy, Suspense, useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { answerTourSounds } from './tour-sounds.js';
import { answerTourVoice, MicButton } from './voice-input.js';
import { SceneTab } from './scene-tab.js';
import { api, sendMessage, TOOL_LABELS, type Message, type Project, type Status } from './api.js';
import { parseChatText, type ChatInline } from './chat-text.js';
import { useConfirm } from './confirm.js';
import { EditTab } from './editor.js';
import { PickPanel } from './area-editor.js';
import type { Mood } from '@openarch3d/tour/realism';
import type { Layout2D } from '@openarch3d/compiler-2d';
import type { ServicesView } from '@openarch3d/services/three';
import { Brand } from './main.js';
import { MarketingTab } from './marketing.js';
import { FilmTab } from './film.js';
import { BuyerLinkCard, ShareCard } from './share.js';
import { ThemeSwitch } from './theme-switch.js';
import { VersionsMenu } from './versions.js';
import { ModelPicker, modelsChanged } from './models.js';
import { shrinkPicture } from './pictures.js';
import { ASK_EVENT, askAssistant, takeAsk, withAsk } from './ask.js';
import { followFilm, MARKETING_JOBS, startMaking } from './making.js';
import { BriefTab, DesignTab } from './design.js';
import { MapTab } from './map-tab.js';
import { formatMoney as money } from './money.js';
import { isEngineeringKind, shownKinds } from './catalog.js';
import { AskCard } from './ask-card.js';
import { Ribbon, RIBBON_COMMAND, type ProjectKinds, type RibbonCommandName } from './ribbon.js';
import './workspace.css';

const Viewer3D = lazy(() => import('./viewer.js'));
// F-199, F-200: a building's wiring and plumbing, or an area's utilities.
const ServicesTab = lazy(() => import('./utilities.js'));
const EngineeringTab = lazy(() => import('./engineering.js'));
type DetailTile = import('./viewer.js').DetailTile;

const SQFT_PER_M2 = 10.7639;
/** F-197: one flow across the top, from what was asked to what is handed over. */
/** After these succeed, what the tabs show is out of date. */
const CHANGES_PLAN = new Set(['parse_brief', 'compile_plan', 'fix_plan', 'update_spec', 'furnish_room', 'arrange_furniture', 'edit_district', 'add_building', 'make_object', 'versions', 'plan_options', 'design_services', 'edit_services', 'design_utilities', 'edit_utilities']);
/** F-233: after these, only the pages that show what was made look again; the model and walkthrough stay as they are. */
const MAKES_FILES = new Set(['engineering_report', 'make_film', 'create_marketing', 'compose_video', 'create_pictures', 'selling_details']);
/** The steps that are worth opening before anything is built. */
const BEFORE_BUILD = new Set(['map', 'brief', 'design', 'scene']);

interface Step {
  name: string;
  state: 'running' | 'ok' | 'failed';
  error?: string;
}

function Steps({ steps }: { steps: Step[] }) {
  return (
    <ul className="steps" aria-live="polite">
      {steps.map((step, i) => (
        <li key={i} className={step.state}>
          <span className="mark" aria-hidden="true">
            {step.state === 'running' ? <span className="spinner" /> : step.state === 'ok' ? '✓' : '!'}
          </span>
          <span>
            {TOOL_LABELS[step.name] ?? step.name}
            {step.error ? `: ${step.error}` : ''}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Inline({ parts }: { parts: ChatInline[] }) {
  return (
    <>
      {parts.map((part, i) => (part.bold ? <strong key={i}>{part.text}</strong> : part.italic ? <em key={i}>{part.text}</em> : <Fragment key={i}>{part.text}</Fragment>))}
    </>
  );
}

function AssistantText({ text }: { text: string }) {
  return (
    <div className="chat-text">
      {parseChatText(text).map((block, i) => {
        if (block.kind === 'list') {
          const List = block.ordered ? 'ol' : 'ul';
          return (
            <List key={i}>
              {block.items.map((item, j) => (
                <li key={j}>
                  <Inline parts={item} />
                </li>
              ))}
            </List>
          );
        }
        return block.kind === 'heading' ? (
          <p key={i} className="chat-heading">
            <Inline parts={block.parts} />
          </p>
        ) : (
          <p key={i}>
            <Inline parts={block.parts} />
          </p>
        );
      })}
    </div>
  );
}

const MAX_PICTURES = 8;

/**
 * F-190: what the chat asked the walkthrough to show, kept until the walkthrough is ready for it,
 * and the event that tells the Tour tab there is something waiting.
 */
let walkthroughWanted: string | null = null;
const WALKTHROUGH_EVENT = 'openarch3d-walkthrough';
const askWalkthrough = (show: string) => {
  walkthroughWanted = show;
  window.dispatchEvent(new Event(WALKTHROUGH_EVENT));
};
/** The message the walkthrough frame takes for each thing the chat or a button can ask of it. */
const walkthroughCommand = (show: string): Record<string, unknown> | null =>
  show === 'start-tour' || show === 'stop-tour'
    ? { type: 'tour-command', command: show }
    : show === 'walk' || show === 'fly' || show === 'top'
      ? { type: 'tour-command', command: 'view', view: show }
      : show === 'clay' || show === 'colour'
        ? { type: 'tour-command', command: 'clay', on: show === 'clay' }
        : show.startsWith('style-')
          ? { type: 'tour-command', command: 'style', style: show.slice('style-'.length) }
          : null;

function Chat({ project, onPlanChanged, onMade, onProject, onWalkthrough, onBuild, onBusy }: { project: Project; onBusy: (busy: boolean) => void; onPlanChanged: () => void; onMade: () => void; onProject: () => void; onWalkthrough: (show: string) => void; onBuild: () => void }) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [pictures, setPictures] = useState<string[]>([]);
  const [pictureError, setPictureError] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const addPictures = useCallback(async (files: Iterable<Blob>) => {
    setPictureError('');
    const images = [...files].filter((file) => file.type.startsWith('image/'));
    try {
      const shrunk = await Promise.all(images.map(shrinkPicture));
      setPictures((list) => {
        const next = [...list, ...shrunk];
        if (next.length > MAX_PICTURES) setPictureError(`Up to ${MAX_PICTURES} pictures a message.`);
        return next.slice(0, MAX_PICTURES);
      });
    } catch {
      setPictureError('That picture could not be read. Try a JPEG or PNG.');
    }
  }, []);
  const [steps, setSteps] = useState<Step[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => onBusy(busy), [busy, onBusy]);
  const [failure, setFailure] = useState<{ message: string; hint?: string } | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const started = useRef(false);

  const send = useCallback(
    async (message: string, images: string[] = []) => {
      setBusy(true);
      setFailure(null);
      setSteps([]);
      setMessages((list) => [...(list ?? []), { id: `local-${Date.now()}`, role: 'user', content: { text: message, ...(images.length ? { attachments: images.length } : {}) } }]);
      try {
        await sendMessage(project.id, message, ({ event, data }) => {
          if (event === 'tool_start') setSteps((list) => [...list, { name: data.name, state: 'running' }]);
          else if (event === 'tool_end') {
            // F-192: the chat chose other models; the pickers show it.
            if (data.name === 'ai_model' && data.ok) modelsChanged();
            setSteps((list) => {
              const next = [...list];
              const index = next.findLastIndex((step) => step.name === data.name && step.state === 'running');
              if (index >= 0) next[index] = { name: data.name, state: data.ok ? 'ok' : 'failed', ...(data.error ? { error: data.error } : {}) };
              return next;
            });
            if (data.ok && CHANGES_PLAN.has(data.name)) onPlanChanged();
            if (data.ok && MAKES_FILES.has(data.name)) {
              if (typeof data.jobId === 'string') {
                if (data.name === 'make_film') followFilm(project.id, data.jobId);
                else if (MARKETING_JOBS[data.name]) startMaking(project.id, { jobId: data.jobId, name: MARKETING_JOBS[data.name]! });
              }
              onMade();
            }
            // F-259: any of these can be a project's first design, such as a map, and the page looks at it at once.
            if (data.name === 'parse_brief' || (data.ok && (CHANGES_PLAN.has(data.name) || data.name === 'write_scene'))) onProject();
            if (data.ok && typeof data.show === 'string') onWalkthrough(data.show);
            // F-194: a build the chat started is followed on the Design step.
            if (data.ok && (data.name === 'run_plan' || data.name === 'redo_part')) onBuild();
          } else if (event === 'reply') {
            setSteps([]);
            setMessages((list) => [...(list ?? []), data]);
          }
          else if (event === 'fail') setFailure(data);
        }, images);
      } catch (error) {
        setFailure({ message: (error as Error).message });
      } finally {
        setBusy(false);
      }
    },
    [project.id, onPlanChanged, onMade, onProject, onWalkthrough, onBuild],
  );

  useEffect(() => {
    api<{ messages: Message[] }>(`/projects/${project.id}`).then((result) => {
      setMessages((list) => list ?? result.messages);
    });
    // A requirement typed on the home page starts here, once only.
    const key = `pending:${project.id}`;
    const pending = sessionStorage.getItem(key);
    if (pending && !started.current) {
      started.current = true;
      sessionStorage.removeItem(key);
      void send(pending);
    }
  }, [project.id, send]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [messages, steps, failure]);

  // F-232: a button on any screen put words here, to finish and send.
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const take = () => {
      const ask = takeAsk();
      if (!ask) return;
      setText((now) => withAsk(now, ask));
      requestAnimationFrame(() => {
        const area = box.current;
        if (!area) return;
        area.focus();
        area.setSelectionRange(area.value.length, area.value.length);
        area.scrollTop = area.scrollHeight;
      });
    };
    take();
    window.addEventListener(ASK_EVENT, take);
    return () => window.removeEventListener(ASK_EVENT, take);
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const typed = text.trim();
    if ((!typed && pictures.length === 0) || busy) return;
    const message = typed || 'Here is a picture to work from.';
    const images = pictures;
    setText('');
    setPictures([]);
    void send(message, images);
  };

  return (
    <section className="chat" aria-label="Conversation">
      <ModelPicker compact />
      <div className="messages">
        {messages?.length === 0 && !busy && <p className="muted">Tell me what you want to build, from one room to a city, and add photos you like, a sketch or a plan. You can ask me anything about it too.</p>}
        {messages?.map((message) => (
          <Fragment key={message.id}>
            {message.content.tools && message.content.tools.length > 0 && <Steps steps={message.content.tools.map((tool) => ({ name: tool.name, state: tool.ok ? 'ok' : 'failed' }))} />}
            <div className={`message ${message.role}`}>
              {message.role === 'assistant' ? <AssistantText text={message.content.text} /> : message.content.text}
              {message.content.attachments ? <span className="muted small"> ({message.content.attachments} picture{message.content.attachments > 1 ? 's' : ''} attached)</span> : null}
            </div>
          </Fragment>
        ))}
        {steps.length > 0 && <Steps steps={steps} />}
        {busy && steps.length === 0 && (
          <p className="muted small" role="status">
            <span className="spinner" /> Thinking…
          </p>
        )}
        {failure && (
          <div className="notice bad" role="alert">
            {failure.message}
            {failure.hint ? ` ${failure.hint}` : ''}
          </div>
        )}
        <div ref={end} />
      </div>
      {(pictures.length > 0 || pictureError) && (
        <div className="chat-pictures" aria-label="Pictures to send">
          {pictures.map((src, i) => (
            <span className="chat-picture" key={i}>
              <img src={src} alt={`Picture ${i + 1} to send`} />
              <button type="button" aria-label={`Remove picture ${i + 1}`} onClick={() => setPictures((list) => list.filter((_, k) => k !== i))}>
                ×
              </button>
            </span>
          ))}
          {pictureError && <span className="muted small" role="alert">{pictureError}</span>}
        </div>
      )}
      <form
        className="chat-form"
        onSubmit={submit}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void addPictures(e.dataTransfer.files);
        }}
      >
        <input ref={picker} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden onChange={(e) => {
          if (e.target.files) void addPictures(e.target.files);
          e.target.value = '';
        }} />
        <button type="button" className="button" title="Attach a sketch, a floor plan or a photo" aria-label="Attach a picture" disabled={busy || pictures.length >= MAX_PICTURES} onClick={() => picker.current?.click()}>
          +
        </button>
        <MicButton disabled={busy} onHeard={(heard) => setText((now) => (now.trim() ? `${now.trim()} ${heard}` : heard))} />
        <textarea
          ref={box}
          aria-label="Your message"
          rows={1}
          value={text}
          placeholder="Ask, request a change, or attach a sketch or photo…"
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            const files = [...e.clipboardData.files].filter((file) => file.type.startsWith('image/'));
            if (files.length > 0) {
              e.preventDefault();
              void addPictures(files);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) submit(e);
          }}
        />
        <button className="button primary" disabled={busy || (!text.trim() && pictures.length === 0)}>
          Send
        </button>
      </form>
    </section>
  );
}

const levelName = (id: string) => `${id.charAt(0).toUpperCase()}${id.slice(1).replace(/-/g, ' ')}`;

const area = (m2: number) => `${m2.toFixed(1)} m² · ${Math.round(m2 * SQFT_PER_M2).toLocaleString()} sq ft`;

/** The finished drawing with its checks and areas. F-236: a view of the one Plan page. */
function PlanSheet({ project, version, go, onDrawn }: { project: Project; version: number; go: (path: string) => void; onDrawn: () => void }) {
  const [data, setData] = useState<any>(null);
  const [level, setLevel] = useState(0);

  useEffect(() => {
    let live = true;
    setData(null);
    api(`/projects/${project.id}/plan`)
      .then((result) => {
        if (!live) return;
        setData(result);
        if (result.plan) onDrawn();
      })
      .catch((error: Error) => live && setData({ plan: null, error: { message: error.message } }));
    return () => {
      live = false;
    };
  }, [project.id, version]);

  if (!data) return <div className="placeholder">Loading the plan…</div>;
  if (data.sceneOnly) {
    return (
      <div className="placeholder">
        <p>This project is a 3D scene the AI wrote as code. It has no floor plan, so there is nothing to draw here.</p>
        <button className="button primary" onClick={() => go(`/s/${project.id}/scene`)}>
          See the scene
        </button>
      </div>
    );
  }
  if (data.districtOnly) {
    return <div className="placeholder">This project is a map with no building of yours yet. Add one on the Map page.</div>;
  }
  if (!data.plan) {
    return (
      <div className="stack">
        <div className="notice bad" role="alert">
          This plan has problems to fix: {data.error?.message}
          {data.error?.hint ? ` ${data.error.hint}` : ''}
        </div>
        <p className="muted">Ask the assistant to fix it, or change the requirement.</p>
      </div>
    );
  }
  const { levels, schedule, lint } = data.plan;
  const current = levels[level] ?? levels[0];
  const rows = schedule[level] ?? schedule[0];
  const visibleIssues = lint.issues.filter((issue: any) => issue.severity !== 'info');
  return (
    <div className="stack">
      {levels.length > 1 && (
        <div className="toolbar" role="group" aria-label="Level">
          {levels.map((item: any, i: number) => (
            <button key={item.levelId} className={`button ${i === level ? 'primary' : ''}`} onClick={() => setLevel(i)}>
              {levelName(item.levelId)}
            </button>
          ))}
        </div>
      )}
      <img className="drawing" src={`${current.svgUrl}#svgView(viewBox(${current.viewBox.join(',')}))`} alt={`Floor plan of level ${current.levelId}`} />
      <div className="card">
        <h2>Checks</h2>
        {visibleIssues.length === 0 ? (
          <p className="pass">The plan passes the built-in dimension, door and exit checks.</p>
        ) : (
          <ul className="issues">
            {visibleIssues.map((issue: any, i: number) => (
              <li key={i} className={issue.severity}>
                {issue.message}
              </li>
            ))}
          </ul>
        )}
        <p className="muted small" style={{ marginTop: 8 }}>
          These are design checks, not a building-code approval. A licensed professional must review any plan before construction.
        </p>
      </div>
      <div className="card">
        <h2>Areas</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Room</th>
                <th className="num">m²</th>
                <th className="num">sq ft</th>
              </tr>
            </thead>
            <tbody>
              {rows.rows.map((row: any) => (
                <tr key={row.roomId}>
                  <td>{row.label}</td>
                  <td className="num">{row.area.toFixed(1)}</td>
                  <td className="num">{Math.round(row.area * SQFT_PER_M2).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td>
                <td className="num">{rows.total.toFixed(1)}</td>
                <td className="num">{Math.round(rows.total * SQFT_PER_M2).toLocaleString()}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
      {data.assumptions?.length > 0 && (
        <div className="card">
          <h2>What was assumed</h2>
          <ul className="plain-list">
            {data.assumptions.map((assumption: string) => (
              <li key={assumption}>{assumption}</li>
            ))}
          </ul>
        </div>
      )}
      {data.unresolved?.length > 0 && (
        <div className="card">
          <h2>Still to decide</h2>
          <ul className="plain-list">
            {data.unresolved.map((question: string) => (
              <li key={question}>{question}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ThreeTab({ project, version, onChanged }: { project: Project; version: number; onChanged: () => void }) {
  const [scene, setScene] = useState<{ glbUrl?: string; whole?: boolean; note?: string; tiles?: DetailTile[]; mood?: Mood; error?: string } | null>(null);
  const [pick, setPick] = useState<{ at: [number, number]; height: number; specRef?: string } | null>(null);
  useEffect(() => {
    if (!project.specId) return;
    let live = true;
    setScene(null);
    api<{ glbUrl: string; whole?: boolean; note?: string; tiles?: DetailTile[]; mood?: Mood }>(`/projects/${project.id}/scene`, {})
      .then((result) => live && setScene(result))
      .catch((error: Error) => live && setScene({ error: error.message }));
    return () => {
      live = false;
    };
  }, [project.id, project.specId, version]);
  // F-250: the water and power of one building. In a whole area each building stands on its plot, so they would not line up.
  const [services, setServices] = useState<(ServicesView & { layouts: Layout2D[] }) | 'none' | null>(null);
  const single = Boolean(scene?.glbUrl && !scene.whole);
  useEffect(() => {
    setServices(null);
    if (!single) return;
    let live = true;
    api<{ layouts?: Layout2D[]; calc?: ServicesView | null }>(`/projects/${project.id}/services`)
      .then(({ layouts, calc }) => live && layouts?.length && setServices(calc ? { runs: calc.runs, marks: calc.marks, layouts } : 'none'))
      .catch(() => undefined); // The model is shown without them.
    return () => {
      live = false;
    };
  }, [project.id, project.specId, version, single]);

  if (!scene) return <div className="placeholder">Building the 3D model…</div>;
  if (scene.error) return <div className="placeholder">{scene.error}</div>;
  return (
    <Suspense fallback={<div className="placeholder">Loading the viewer…</div>}>
      <Viewer3D
        url={scene.glbUrl!}
        {...(scene.mood ? { mood: scene.mood } : {})}
        {...(services && services !== 'none' ? { services } : {})}
        {...(services === 'none' ? { note: 'Drag to turn. Scroll to zoom. To see water and power flow here, ask the assistant for wiring and plumbing.' } : {})}
        {...(scene.whole ? { onPick: setPick } : {})}
        {...(scene.tiles ? { tiles: scene.tiles } : {})}
        {...(scene.whole ? { note: `The whole project: every part in its place. Click a building, road or plot to change or remove it.${scene.note ? ` ${scene.note}` : ''}` } : {})} />
      {pick && <PickPanel project={project} version={version} pick={pick} onChanged={onChanged} onClose={() => setPick(null)} />}
    </Suspense>
  );
}

/** F-262: the walkthrough's address, opening on the home's pipes and cables, on a background as dark as this page's. */
const withServices = (url: string) => {
  const theme = document.documentElement.dataset.theme;
  const dark = theme ? theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  return `${url}${url.includes('?') ? '&' : '?'}services=first${dark ? '&dark' : ''}`;
};

/** F-262: on foot among the pipes, cables and devices, drawn as on the Services page. */
function ServicesWalk({ project, version }: { project: Project; version: number }) {
  const [has, setHas] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    // F-267: the home's own, or else the networks under the area's streets.
    void (async () => {
      const home = await api<{ calc?: ServicesView | null }>(`/projects/${project.id}/services`).then(({ calc }) => Boolean(calc && calc.runs.length + calc.marks.length > 0)).catch((failure: Error) => failure);
      const any = home === true || (await api<{ utilities?: unknown }>(`/projects/${project.id}/utilities`).then(({ utilities }) => Boolean(utilities)).catch(() => null));
      if (!live) return;
      if (any === null && home instanceof Error) setError(home.message);
      else setHas(any === true);
    })();
    return () => {
      live = false;
    };
  }, [project.id, version]);
  if (error) return <div className="placeholder">{error}</div>;
  if (has === null) return <div className="placeholder">Preparing the walkthrough…</div>;
  if (!has)
    return (
      <AskCard title="No services yet" ideas={[{ label: 'Wiring and plumbing', words: 'Design the electrical wiring and the plumbing.' }]}>
        Once the services are designed, you can walk among them here, inside see-through walls.
      </AskCard>
    );
  return <TourTab project={project} version={version} into={null} services />;
}

function TourTab({ project, version, into, services = false }: { project: Project; version: number; into: { buildingId: string; name: string } | null; services?: boolean }) {
  /** F-191: the panel for the buyers' link, opened by its button or from the chat. */
  const [sharing, setSharing] = useState(false);
  const [mode, setMode] = useState<'free' | 'guided'>('free');
  const tourCommand = useRef<(name: RibbonCommandName) => void>(() => {});
  useEffect(() => {
    const on = (e: Event) => tourCommand.current((e as CustomEvent<RibbonCommandName>).detail);
    window.addEventListener(RIBBON_COMMAND, on);
    return () => window.removeEventListener(RIBBON_COMMAND, on);
  }, []);
  const [tour, setTour] = useState<{ url?: string; error?: string } | null>(null);
  const [saved, setSaved] = useState('');
  const frame = useRef<HTMLIFrameElement>(null);
  /** Bumped after an object is added from the toolbox, so the walkthrough is built again with it. */
  const [reload, setReload] = useState(0);
  /** F-184: the designed building being walked, when one was opened by a click; the first by default. */
  const [walking, setWalking] = useState(into);
  /** F-184: what was clicked in the walkthrough, to change, remove or walk into. */
  const [pick, setPick] = useState<{ at: [number, number]; height: number; specRef?: string; buildingId?: string; name?: string } | null>(null);
  /** F-190: whether the walkthrough in the frame has loaded, so what the chat asked can go to it. */
  const ready = useRef(false);
  /** F-216: the walkthrough has drawn its first view; until then a loading note covers the frame. */
  const [shown, setShown] = useState(false);
  const modeNow = useRef(mode);
  modeNow.current = mode;
  const deliver = useCallback(() => {
    const show = walkthroughWanted;
    // The link for buyers needs no walkthrough loaded: its panel opens at once.
    if (show === 'share-buyers') {
      walkthroughWanted = null;
      setSharing(true);
      return;
    }
    if (!show || !ready.current) return;
    // The guided route keeps its own camera: views and showings are walked.
    if (show !== 'clay' && show !== 'colour' && !show.startsWith('style-') && modeNow.current === 'guided') {
      setMode('free');
      return;
    }
    walkthroughWanted = null;
    const command = walkthroughCommand(show);
    if (command) frame.current?.contentWindow?.postMessage(command, '*');
    frame.current?.focus();
  }, []);
  // A walkthrough that fails never says it is ready: after a while the note steps aside so its own message shows.
  useEffect(() => {
    if (shown) return;
    const timer = setTimeout(() => setShown(true), 30_000);
    return () => clearTimeout(timer);
  }, [shown, tour]);
  useEffect(() => {
    window.addEventListener(WALKTHROUGH_EVENT, deliver);
    return () => window.removeEventListener(WALKTHROUGH_EVENT, deliver);
  }, [deliver]);
  useEffect(() => {
    if (!project.specId) return;
    let live = true;
    setTour(null);
    setPick(null);
    setShown(false);
    ready.current = false;
    api<{ tourUrl: string }>(`/projects/${project.id}/tour`, { mode, ...(walking ? { buildingId: walking.buildingId } : {}) })
      .then((result) => live && setTour({ url: result.tourUrl }))
      .catch((error: Error) => live && setTour({ error: error.message }));
    return () => {
      live = false;
    };
  }, [project.id, project.specId, mode, version, reload, walking]);

  // The tour runs sandboxed and cannot reach the server, so this page saves its material choices.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      if (answerTourSounds(event, frame.current?.contentWindow)) return;
      if (answerTourVoice(event, frame.current?.contentWindow)) return;
      if (event.data?.type === 'tour-pick' && Array.isArray(event.data.at) && typeof event.data.height === 'number') {
        const [x, y] = event.data.at as unknown[];
        if (typeof x !== 'number' || typeof y !== 'number') return;
        setPick({
          at: [x, y],
          height: event.data.height,
          ...(typeof event.data.specRef === 'string' ? { specRef: event.data.specRef } : {}),
          ...(typeof event.data.buildingId === 'string' ? { buildingId: event.data.buildingId, name: String(event.data.name ?? event.data.buildingId).slice(0, 80) } : {}),
        });
        return;
      }
      if (event.data?.type === 'tour-ready') {
        api('/metrics/tour', { seconds: event.data.seconds, preset: event.data.preset }).catch(() => undefined);
        ready.current = true;
        setShown(true);
        deliver();
        return;
      }
      if (event.data?.type === 'tour-photo' && typeof event.data.dataUrl === 'string') {
        setSaved('Saving the photo…');
        const label = `Photo · ${String(event.data.label ?? 'View').slice(0, 60)}`;
        api(`/projects/${project.id}/pictures/upload`, { dataUrl: event.data.dataUrl, label, source: 'photo' })
          .then(() => setSaved('Photo saved with your pictures, in the Marketing tab.'))
          .catch((error: Error) => setSaved(error.message));
        return;
      }
      if (event.data?.type === 'tour-make-object' && typeof event.data.description === 'string' && Array.isArray(event.data.at)) {
        setSaved('Designing the object… this can take a minute or two.');
        api<{ name: string; placed: string }>(`/projects/${project.id}/objects`, {
          description: event.data.description,
          at: event.data.at,
          ...(typeof event.data.image === 'string' ? { image: event.data.image } : {}),
        })
          .then((result) => {
            setSaved(`${result.name}: ${result.placed}. Reloading the walkthrough…`);
            setReload((n) => n + 1);
          })
          .catch((error: Error) => setSaved(error.message));
        return;
      }
      if (event.data?.type !== 'tour-patch') return;
      api(`/projects/${project.id}/finish`, { op: event.data.op })
        .then(() => setSaved('Material saved to your project.'))
        .catch((error: Error) => setSaved(error.message));
    };
    addEventListener('message', onMessage);
    return () => removeEventListener('message', onMessage);
  }, [project.id, deliver]);

  if (!tour) return <div className="placeholder">Preparing the walkthrough…</div>;
  if (tour.error) return <div className="placeholder">{tour.error}</div>;
  tourCommand.current = (name) => {
    if (name === 'tour-walk') setMode('free');
    else if (name === 'tour-guided') setMode('guided');
    else if (name === 'tour-full') void frame.current?.requestFullscreen?.().catch(() => undefined);
    else if (name === 'tour-share') setSharing(true);
    else if (name === 'tour-newtab') window.open(tour.url, '_blank', 'noopener,noreferrer');
    frame.current?.focus();
  };
  return (
    <>
      <iframe ref={frame} className="frame" title={services ? 'Services walk' : 'Walkthrough'} src={services ? withServices(tour.url!) : tour.url} sandbox="allow-scripts allow-pointer-lock" allow="fullscreen" allowFullScreen onLoad={() => frame.current?.focus()} />
      {!shown && (
        <div className="frame-loading" role="status" aria-live="polite">
          Loading the walkthrough…
        </div>
      )}
      {sharing && <BuyerLinkCard project={project} onClose={() => setSharing(false)} />}
      {pick && (
        <PickPanel
          project={project}
          version={version}
          pick={pick}
          onChanged={() => setReload((n) => n + 1)}
          onClose={() => {
            setPick(null);
            frame.current?.focus();
          }}
          extra={
            pick.buildingId && pick.buildingId !== walking?.buildingId ? (
              <p>
                <button className="button primary" onClick={() => setWalking({ buildingId: pick.buildingId!, name: pick.name ?? pick.buildingId! })}>
                  Walk inside {pick.name}
                </button>
              </p>
            ) : undefined
          }
        />
      )}
      {/* F-208: the walkthrough's actions are in the ribbon; only leaving a building stays over it. */}
      {walking && (
        <div className="frame-bar">
          <button className="button" title="Back to the walkthrough the project opens with" onClick={() => setWalking(null)}>
            ← Leave {walking.name}
          </button>
        </div>
      )}
      {saved && (
        <span className="viewer-note" role="status">
          {saved}
        </span>
      )}
    </>
  );
}


const EXPORTS = [
  ['drawing', 'Drawing set', 'Sheets at 1:100 with dimensions, for a contractor. A3, or A1 for a large home.'],
  ['deck', 'Client deck', 'Plans, materials, areas and cost, for a client.'],
  ['spec', 'Spec book', 'Door, window, finish and service schedules.'],
] as const;

function ExportCard({ project, type, title, text }: { project: Project; type: string; title: string; text: string }) {
  const [state, setState] = useState<{ busy?: boolean; url?: string; error?: string }>({});
  const run = async () => {
    setState({ busy: true });
    try {
      const started = await api<any>(`/projects/${project.id}/export`, { type });
      const { jobId } = started;
      let { job } = started;
      for (let i = 0; i < 120 && job.status !== 'succeeded' && job.status !== 'failed'; i++) {
        await new Promise((done) => setTimeout(done, 500));
        ({ job } = await api<any>(`/jobs/${jobId}`));
      }
      setState(job.status === 'succeeded' ? { url: job.result.url } : { error: job.error?.message ?? 'The export did not finish.' });
    } catch (error) {
      setState({ error: (error as Error).message });
    }
  };
  return (
    <div className="card">
      <h2>{title}</h2>
      <p className="muted small">{text}</p>
      {state.url ? (
        <a className="button primary" href={state.url} target="_blank" rel="noreferrer">
          Open PDF
        </a>
      ) : (
        <button className="button" disabled={state.busy} onClick={run}>
          {state.busy ? 'Preparing…' : 'Create PDF'}
        </button>
      )}
      {state.error && (
        <p className="notice bad" role="alert">
          {state.error}
        </p>
      )}
    </div>
  );
}

/** The plan as a BIM model, which opens in Revit, ArchiCAD and BlenderBIM. */
function IfcCard({ project }: { project: Project }) {
  const [state, setState] = useState<{ busy?: boolean; url?: string; note?: string; error?: string }>({});
  const run = async () => {
    setState({ busy: true });
    try {
      const made = await api<any>(`/projects/${project.id}/ifc`, {});
      setState({ url: made.ifcUrl, note: `${made.counts.storeys} storeys, ${made.counts.walls} walls, ${made.counts.doors + made.counts.windows} doors and windows, ${made.counts.spaces} rooms.` });
    } catch (error) {
      setState({ error: (error as Error).message });
    }
  };
  return (
    <div className="card">
      <h2>BIM model</h2>
      <p className="muted small">An IFC file for Revit, ArchiCAD and BlenderBIM: storeys, walls, doors, windows, floors and rooms with their areas.</p>
      {state.url ? (
        <a className="button primary" href={state.url} download>
          Download IFC
        </a>
      ) : (
        <button className="button" disabled={state.busy} onClick={run}>
          {state.busy ? 'Preparing…' : 'Create IFC'}
        </button>
      )}
      {state.note && <p className="muted small">{state.note}</p>}
      {state.error && (
        <p className="notice bad" role="alert">
          {state.error}
        </p>
      )}
    </div>
  );
}

/** F-231: the drawing set as one DWG and one DXF: plans, elevations and sections, for AutoCAD and similar programs. */
function CadCard({ project, levels }: { project: Project; levels: { levelId: string; dxfUrl: string }[] }) {
  const [state, setState] = useState<{ busy?: boolean; dwg?: string; dxf?: string; note?: string; error?: string }>({});
  const run = async () => {
    setState({ busy: true });
    try {
      const made = await api<any>(`/projects/${project.id}/cad`, {});
      const c = made.counts;
      setState({
        dwg: made.dwgUrl,
        dxf: made.dxfUrl,
        note: `${c.plans} ${c.plans === 1 ? 'plan' : 'plans'}, ${c.elevations} elevations, ${c.sections} sections and ${c.dimensions} dimensions, in metres, with text sized for 1:100.`,
      });
    } catch (error) {
      setState({ error: (error as Error).message });
    }
  };
  return (
    <div className="card">
      <h2>CAD drawings</h2>
      <p className="muted small">One DWG or DXF for AutoCAD and similar programs, with every plan, the elevations and the sections. Walls, doors, windows, dimensions and services are on layers of their own.</p>
      {state.dwg ? (
        <div className="export-row">
          <a className="button primary" href={state.dwg} download>
            Download DWG
          </a>
          <a className="button" href={state.dxf} download>
            Download DXF
          </a>
        </div>
      ) : (
        <button className="button" disabled={state.busy} onClick={run}>
          {state.busy ? 'Preparing…' : 'Create CAD drawings'}
        </button>
      )}
      {state.note && <p className="muted small">{state.note}</p>}
      {state.error && (
        <p className="notice bad" role="alert">
          {state.error}
        </p>
      )}
      {levels.length > 0 && (
        <details className="small">
          <summary>One plan per file (older DXF)</summary>
          <div className="export-row">
            {levels.map((level) => (
              <a key={level.levelId} className="button quiet" href={level.dxfUrl}>
                {levelName(level.levelId)}
              </a>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

function ExportsTab({ project, version }: { project: Project; version: number }) {
  const [plan, setPlan] = useState<any>(null);
  const [cost, setCost] = useState<any>(null);
  useEffect(() => {
    if (!project.specId) return;
    api(`/projects/${project.id}/plan`).then(setPlan).catch(() => setPlan(null));
    api(`/projects/${project.id}/cost`).then(setCost).catch(() => setCost(null));
  }, [project.id, project.specId, version]);

  if (plan?.sceneOnly) return <div className="placeholder">Drawings and documents are made from a floor plan. This project is a 3D scene the AI wrote as code, with no plan: see it on the Scene tab.</div>;
  if (plan?.districtOnly) return <div className="placeholder">Drawings and documents are made for a building. This project is a map with none yet: its plan sheet is on the Map page.</div>;
  return (
    <div className="stack">
      <ShareCard project={project} />
      <div className="export-grid">
        {EXPORTS.map(([type, title, text]) => (
          <ExportCard key={type} project={project} type={type} title={title} text={text} />
        ))}
        <IfcCard project={project} />
        <CadCard project={project} levels={plan?.plan?.levels ?? []} />
      </div>
      {cost?.cost && (
        <div className="card">
          <h2>Rough cost estimate</h2>
          <div className="notice" style={{ marginBottom: 10 }}>
            These are sample rates for trying the product, not real prices. Do not use them for a quote.
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="num">Quantity</th>
                  <th className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {cost.cost.lines.map((line: any) => (
                  <tr key={line.item}>
                    <td>{line.item}</td>
                    <td className="num">
                      {line.unit === 'm²' ? area(line.qty) : `${line.qty} ${line.unit}`}
                    </td>
                    <td className="num">{money(line.total, cost.cost.currency)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={2}>Total, with contingency</td>
                  <td className="num">{money(cost.cost.total, cost.cost.currency)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

const topIcon = (body: ReactNode) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {body}
  </svg>
);
/** F-223: the top bar's icons. */
const TOP_ICONS = {
  export: topIcon(<><path d="M12 15V3M8 7l4-4 4 4" /><path d="M5 13v7h14v-7" /></>),
  trash: topIcon(<><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" /></>),
  signOut: topIcon(<><path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10" /></>),
};

export function ProjectPage({ id, tab: asked, go, status, email, onSignOut }: { id: string; tab: string; go: (to: string, replace?: boolean) => void; status: Status; email?: string; onSignOut?: () => void }) {
  // F-259: the Map page took the place of the two Parts pages; their old links open it.
  // F-221: the Options step is gone (the chat lays the rooms out again on request); an old link opens the plan.
  const wanted = asked === 'district' || asked === 'parts' || asked === 'overview' ? 'map' : asked === 'options' || asked === 'edit' ? 'plan' : asked;
  const [project, setProject] = useState<Project | null>(null);
  // F-208: what the project has, so the ribbon offers only the tools that apply to it.
  const [kinds, setKinds] = useState<ProjectKinds | null>(null);
  // F-242: the Brief step is only for starting; once something is built, its links open what was built: a township's map (F-261), else the plan.
  const tab = wanted === 'brief' && project?.specId ? (kinds?.area ? 'map' : kinds?.scene && !kinds.building ? 'scene' : 'plan') : wanted === 'check' || wanted === 'services' ? 'electrical' : wanted === 'photos' ? 'film' : wanted === 'plan' && project && kinds?.area && !kinds.building ? 'map' : wanted;
  /** F-259: the building to walk into, chosen on the Map page. */
  const [walkInto, setWalkInto] = useState<{ buildingId: string; name: string } | null>(null);
  /** F-259: the assistant is at work, so an empty page says so. */
  const [working, setWorking] = useState(false);
  const [missing, setMissing] = useState(false);
  const [version, setVersion] = useState(0);
  const [deleteError, setDeleteError] = useState('');
  const [confirm, confirmDialog] = useConfirm();
  // F-208: the assistant is a side panel that folds away, remembered between visits.
  const [chatOpen, setChatOpenState] = useState(() => {
    try {
      // F-259: a request typed on the home page is sent by the assistant, so it opens for it, on a phone too.
      if (sessionStorage.getItem(`pending:${id}`)) return true;
      const saved = localStorage.getItem('oa3d.chat');
      // On a phone the assistant is a full-screen sheet, so it starts folded unless it was left open.
      return saved ? saved !== 'closed' : !window.matchMedia('(max-width: 900px)').matches;
    } catch {
      return true;
    }
  });
  const setChatOpen = (on: boolean) => {
    setChatOpenState(on);
    try {
      localStorage.setItem('oa3d.chat', on ? 'open' : 'closed');
    } catch {
      /* private window: not remembered */
    }
  };

  // F-261: a township without a building opens its map; it stays there when its first building is added.
  const settled = asked === 'plan' && tab === 'map';
  useEffect(() => {
    if (settled) go(`/s/${id}/map`, true);
  }, [settled, go, id]);

  const load = useCallback(() => {
    api<{ project: Project }>(`/projects/${id}`)
      .then((result) => setProject(result.project))
      .catch(() => setMissing(true));
  }, [id]);
  useEffect(load, [load]);
  const onPlanChanged = useCallback(() => setVersion((v) => v + 1), []);
  const [made, setMade] = useState(0);
  const onMade = useCallback(() => setMade((n) => n + 1), []);
  // F-190: the chat asked the walkthrough for something: open it, and it is passed on once loaded.
  const onWalkthrough = useCallback(
    (what: string) => {
      // F-234: the services have a 3D page of their own.
      if (what === 'services-3d' || what === 'services-walk') return go(`/s/${id}/${what}`);
      askWalkthrough(what);
      if (tab !== 'tour') go(`/s/${id}/tour`);
    },
    [tab, go, id],
  );

  // The version moves on too, so a Design step already open follows the new build.
  const onBuild = useCallback(() => {
    onPlanChanged();
    go(`/s/${id}/design`);
  }, [go, id, onPlanChanged]);
  // F-232: a screen's button has words for the assistant: open it, and it takes them.
  useEffect(() => {
    const open = () => setChatOpen(true);
    window.addEventListener(ASK_EVENT, open);
    return () => window.removeEventListener(ASK_EVENT, open);
  }, []);
  useEffect(() => {
    // F-209: before anything is built the chosen types decide what shows. F-259: after that, what is built does,
    // so a flat that is put on a map gains its Utilities.
    const chosen = project ? shownKinds(project.types ?? []) : null;
    if (!project?.specId) return setKinds(project ? { building: chosen?.building ?? true, area: chosen?.area ?? false, scene: false, designed: false, empty: true } : null);
    let live = true;
    // F-216: one question to the server, instead of probing routes that answer 400 for the kind a project lacks.
    void api<{ building: boolean; area: boolean; scene: boolean; planned: boolean; designed: boolean }>(`/projects/${project.id}/kinds`).then(
      (k) => {
        // A written scene has its code, or is a project with nothing else in it yet.
        const scene = k.scene || (!k.planned && !k.building && !k.area);
        if (live) setKinds({ building: k.building, area: k.area, scene, designed: k.designed, empty: false });
      },
      () => live && setKinds({ building: true, area: false, scene: false, designed: true, empty: false }),
    );
    return () => {
      live = false;
    };
  }, [project?.id, project?.specId, version]);
  // A menu in the top bar closes once something in it is chosen, on a click anywhere else, and on Escape.
  useEffect(() => {
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent && event.key !== 'Escape') return;
      for (const menu of document.querySelectorAll<HTMLDetailsElement>('details.menu[open]')) {
        const inside = event.target instanceof Element && menu.contains(event.target);
        if (event instanceof KeyboardEvent) {
          menu.open = false;
          if (inside) menu.querySelector('summary')?.focus();
        } else if (!inside || (event.target as Element).closest('.menu-list')) menu.open = false;
      }
    };
    document.addEventListener('click', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('click', close);
      document.removeEventListener('keydown', close);
    };
  }, []);
  // F-208: a new step opens at its top.
  useEffect(() => {
    document.querySelector('.project .tab-body')?.scrollTo({ top: 0 });
  }, [tab]);

  if (missing) {
    return (
      <div className="placeholder">
        <div>
          <p>This project does not exist, or is not yours.</p>
          <button className="button" style={{ marginTop: 12 }} onClick={() => go('/')}>
            Back to your projects
          </button>
        </div>
      </div>
    );
  }
  if (!project) return <div className="placeholder">Loading…</div>;

  const remove = async () => {
    const yes = await confirm({
      title: 'Delete this project?',
      message: `"${project.title}" and its chat will be deleted, and its share link will stop working. You cannot undo this.`,
      action: 'Delete project',
      danger: true,
    });
    if (!yes) return;
    try {
      await api(`/projects/${project.id}`, undefined, 'DELETE');
      go('/');
    } catch (failure) {
      setDeleteError(`The project could not be deleted: ${(failure as Error).message}`);
    }
  };
  const signOut = async () => {
    if (!onSignOut) return;
    if (await confirm({ title: 'Sign out?', message: `You will need your password to sign in${email ? ` to ${email}` : ''} again. Your projects stay saved.`, action: 'Sign out' })) onSignOut();
  };
  const full = tab === '3d' || tab === 'tour' || tab === 'services-walk';
  // F-237: one Services page, open on the system its tab names (F-264).
  const focus = tab === 'electrical' ? 'electrical' : tab === 'plumbing' ? 'plumbing' : tab === 'mechanical' ? 'extras' : tab === 'services-3d' ? 'all' : tab === 'utilities' ? 'area' : null;
  const open = (step: string) => go(`/s/${project.id}/${step}`);

  return (
    <div className="project">
      <header className="topbar">
        <button className="button quiet back" onClick={() => go('/')} title="Back to your projects">
          ←<span className="back-label"> Projects</span>
        </button>
        <Brand go={go} />
        <h1 className="topbar-title" title={project.title}>
          {project.title}
        </h1>
        <span className="spacer" />
        <ThemeSwitch />
        <VersionsMenu project={project} version={version} onChanged={onPlanChanged} />
        {/* F-223: export, delete and sign out, each one click from the top. */}
        <details className="menu">
          <summary className="button quiet top-icon" aria-label="Export" title="Export">
            {TOP_ICONS.export}
          </summary>
          <div className="menu-list" role="menu">
            <button role="menuitem" onClick={(e) => { (e.currentTarget.closest('details') as HTMLDetailsElement).open = false; open('exports'); }}>
              Drawings, PDF, DXF, IFC, 3D…
            </button>
            {project.specId && (
              <a role="menuitem" href={`/api/projects/${project.id}/spec`} download title="The saved design as a JSON file: every building, the area round them and the furniture.">
                Design file (JSON)
              </a>
            )}
          </div>
        </details>
        <button className="button quiet top-icon danger-text" aria-label="Delete project" title="Delete project" onClick={() => void remove()}>
          {TOP_ICONS.trash}
        </button>
        {onSignOut && (
          <button className="button quiet icon-label" title="Sign out" aria-label="Sign out" onClick={() => void signOut()}>
            {TOP_ICONS.signOut}
            <span className="icon-label-text">Sign out</span>
          </button>
        )}
        {confirmDialog}
      </header>
      {deleteError && (
        <p className="notice bad" role="alert" style={{ margin: 0, borderRadius: 0 }}>
          {deleteError}
        </p>
      )}
      <Ribbon step={tab} open={(step) => (setWalkInto(null), open(step))} has={kinds} />
      <div className={`workspace ${chatOpen ? '' : 'chat-closed'}`}>
        <aside className="side" aria-label="Assistant">
          {chatOpen ? (
            <>
              <div className="side-head">
                <span>Assistant</span>
                <button className="icon-button" onClick={() => setChatOpen(false)} aria-label="Hide the assistant" title="Hide">
                  «
                </button>
              </div>
              <Chat project={project} onPlanChanged={onPlanChanged} onMade={onMade} onProject={load} onWalkthrough={onWalkthrough} onBuild={onBuild} onBusy={setWorking} />
            </>
          ) : (
            <button className="side-rail" onClick={() => setChatOpen(true)} aria-label="Show the assistant" title="Ask the assistant">
              <span>»</span>
              <span className="side-rail-label">Assistant</span>
            </button>
          )}
        </aside>
        <section className="panel" aria-label="Results">
          <div className={`tab-body ${full ? 'full' : ''}`} role="tabpanel">
            {!status.llmConfigured && !project.specId && (
              <p className="notice" style={{ margin: full ? 16 : '0 0 16px' }}>
                The AI assistant is not connected, so this project cannot start yet. <a href="/settings">Add an AI provider’s key in Settings</a>.
              </p>
            )}
            {tab === 'map' && <MapTab project={project} version={version} working={working} go={go} onChanged={onPlanChanged} onProject={load} onWalk={(building) => (setWalkInto(building), open('tour'))} />}
            {tab === 'brief' && <BriefTab project={project} version={version} onProject={load} />}
            {tab === 'design' && <DesignTab project={project} version={version} onChanged={onPlanChanged} onProject={load} />}
            {tab === 'scene' && <SceneTab project={project} version={version} onChanged={onPlanChanged} onProject={load} go={go} />}
            {/* F-233: every other step shows something built, so with nothing built they all say one thing. */}
            {!project.specId && !BEFORE_BUILD.has(tab) && (
              <div className="placeholder">
                <div>
                  <p>Nothing is built yet, so there is nothing to show here.</p>
                  <button type="button" className="button primary" style={{ marginTop: 12 }} onClick={() => askAssistant('')}>
                    Ask the assistant
                  </button>
                </div>
              </div>
            )}
            {project.specId && (
              <>
                {focus && (
                  <Suspense fallback={<div className="placeholder">Loading…</div>}>
                    <ServicesTab project={project} version={version} onChanged={onPlanChanged} focus={focus} />
                  </Suspense>
                )}
                {isEngineeringKind(tab) && (
                  <Suspense fallback={<div className="placeholder">Loading…</div>}>
                    <EngineeringTab project={project} version={version + made} kind={tab} currency={status.regions.find((r) => r.id === project.region)?.currency ?? ''} regions={status.regions} />
                  </Suspense>
                )}
                {(tab === 'plan' || tab === 'furniture') && <EditTab project={project} version={version} furnishing={tab === 'furniture'} onFurnishing={(on) => go(`/s/${project.id}/${on ? 'furniture' : 'plan'}`)} onChanged={onPlanChanged} sheet={(drawn) => <PlanSheet project={project} version={version} go={go} onDrawn={drawn} />} />}
                {tab === 'marketing' && <MarketingTab project={project} version={version + made} />}
                {tab === 'film' && <FilmTab project={project} version={version + made} />}
                {tab === '3d' && <ThreeTab project={project} version={version} onChanged={onPlanChanged} />}
                {tab === 'tour' && <TourTab key="tour" project={project} version={version} into={walkInto} />}
                {tab === 'services-walk' && <ServicesWalk project={project} version={version} />}
                {tab === 'exports' && <ExportsTab project={project} version={version} />}
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
