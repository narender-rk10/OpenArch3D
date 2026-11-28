import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { answerTourSounds } from './tour-sounds.js';
import { answerTourVoice, MicButton } from './voice-input.js';
import { SceneTab } from './scene-tab.js';
import { api, sendMessage, TOOL_LABELS, type Message, type Project, type Status } from './api.js';
import { parseChatText, type ChatInline } from './chat-text.js';
import { useConfirm } from './confirm.js';
import { EditTab } from './editor.js';
import { PickPanel } from './area-editor.js';
import type { Mood } from '@openarch3d/tour/realism';
import { Brand } from './main.js';
import { MarketingTab } from './marketing.js';
import { BuyerLinkCard, ShareCard } from './share.js';
import { ThemeSwitch } from './theme-switch.js';
import { UndoButton, VersionsMenu } from './versions.js';
import { RealLookButton } from './real-look.js';
import { ModelPicker, MODELS_CHANGED } from './models.js';
import { shrinkPicture } from './pictures.js';
import { BriefTab, DesignTab, OptionsTab } from './design.js';

const Viewer3D = lazy(() => import('./viewer.js'));
const ServicesTab = lazy(() => import('./services.js'));
type DetailTile = import('./viewer.js').DetailTile;

const SQFT_PER_M2 = 10.7639;
/** F-197: one flow across the top, from what was asked to what is handed over. */
const FLOW = [
  ['brief', 'Brief'],
  ['options', 'Options'],
  ['plan', 'Plan'],
  ['design', 'Design'],
  ['services', 'Services'],
  ['3d', '3D'],
  ['tour', 'Tour'],
  ['marketing', 'Video & marketing'],
  ['exports', 'Export'],
] as const;
/** Tools beside the flow, for working on one part by hand. */
const MORE = [
  ['parts', 'Parts'],
  ['edit', 'Edit'],
  ['scene', 'Scene'],
] as const;
/** After these succeed, what the tabs show is out of date. */
const CHANGES_PLAN = new Set(['parse_brief', 'compile_plan', 'fix_plan', 'update_spec', 'furnish_room', 'edit_district', 'make_object', 'versions', 'plan_options', 'design_services', 'edit_services']);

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

const MAX_PICTURES = 3;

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
/**
 * F-183: open the project in the endless world, in a new tab. The tab opens at once, on the click, so
 * no browser blocks it; it is sent on to the world once the project's model is ready.
 */
async function openInWorld(project: Project, tab: Window | null): Promise<string | null> {
  try {
    const model = await api<{ glbUrl: string }>(`/projects/${project.id}/scene`, {});
    const file = new URL(model.glbUrl, location.href);
    const url = `/world/?project=${encodeURIComponent(project.title.slice(0, 80))}&model=${encodeURIComponent(file.pathname + file.search)}`;
    if (tab) tab.location.href = url;
    else window.open(url, '_blank');
    return null;
  } catch (error) {
    tab?.close();
    return (error as Error).message;
  }
}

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

function Chat({ project, onPlanChanged, onProject, onWalkthrough, onBuild }: { project: Project; onPlanChanged: () => void; onProject: () => void; onWalkthrough: (show: string) => void; onBuild: () => void }) {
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
            if (data.name === 'ai_model' && data.ok) window.dispatchEvent(new Event(MODELS_CHANGED));
            setSteps((list) => {
              const next = [...list];
              const index = next.findLastIndex((step) => step.name === data.name && step.state === 'running');
              if (index >= 0) next[index] = { name: data.name, state: data.ok ? 'ok' : 'failed', ...(data.error ? { error: data.error } : {}) };
              return next;
            });
            if (data.ok && CHANGES_PLAN.has(data.name)) onPlanChanged();
            if (data.name === 'parse_brief') onProject();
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
    [project.id, onPlanChanged, onProject, onWalkthrough, onBuild],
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
        {messages?.length === 0 && !busy && <p className="muted">Tell me about the home you have in mind, or ask me anything about it.</p>}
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

function PlanTab({ project, version, go }: { project: Project; version: number; go: (path: string) => void }) {
  const [data, setData] = useState<any>(null);
  const [level, setLevel] = useState(0);

  useEffect(() => {
    let live = true;
    setData(null);
    api(`/projects/${project.id}/plan`)
      .then((result) => live && setData(result))
      .catch((error: Error) => live && setData({ plan: null, error: { message: error.message } }));
    return () => {
      live = false;
    };
  }, [project.id, version]);

  if (!project.specId) return <div className="placeholder">Your floor plan appears here once the assistant has read your requirement.</div>;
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
    return <div className="placeholder">This project is an outer area with no building designed in it yet. See it on the Parts tab, or ask the assistant to design a building in it.</div>;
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

interface DistrictView {
  name: string;
  svg: string;
  totals: { builtArea: number; fsi: number; openSpaceShare: number };
  maxFsi?: number;
  roads: { name: string; kind: string; width: number }[];
  rails: { name: string; kind: string; level: string }[];
  parcels: { name: string; zone: string; area: number; floors: number; fsi: number; building?: string }[];
  objects: { name: string; placeId: string; elevation: number }[];
}

interface PartsView {
  entries: { id: string; label: string; name: string; summary: string; depth: number }[];
  issues: { partId: string; message: string; hint: string }[];
}

/** F-173: every part of the project, outer to inner, and anything that does not sit right in its outer part. */
function PartsList({ parts }: { parts: PartsView }) {
  return (
    <div className="parts">
      <ul className="parts-tree">
        {parts.entries.slice(0, 400).map((e) => (
          <li key={e.id} style={{ paddingLeft: `${e.depth * 1.25}rem` }}>
            <span className="muted small">{e.label}</span> <strong>{e.name}</strong> <span className="muted small">· {e.summary}</span>
          </li>
        ))}
      </ul>
      {parts.entries.length > 400 && <p className="muted small">And {parts.entries.length - 400} more parts.</p>}
      {parts.issues.length > 0 && (
        <ul className="parts-issues">
          {parts.issues.map((issue, i) => (
            <li key={i} className="bad">{issue.message} <span className="muted">{issue.hint}</span></li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** F-155, F-173: the project as parts, then its outer area, of any size: master plan, numbers, plots, objects and model. */
function DistrictTab({ project, version }: { project: Project; version: number }) {
  const [data, setData] = useState<{ district: DistrictView | null; parts?: PartsView | null; error?: string } | null>(null);
  useEffect(() => {
    let live = true;
    setData(null);
    api<{ district: DistrictView | null }>(`/projects/${project.id}/district`)
      .then((result) => live && setData(result))
      .catch((error: Error) => live && setData({ district: null, error: error.message }));
    return () => {
      live = false;
    };
  }, [project.id, version]);
  // The sheet is drawn on the server; showing it as a picture keeps its text from ever running as markup.
  const sheet = useMemo(() => (data?.district ? URL.createObjectURL(new Blob([data.district.svg], { type: 'image/svg+xml' })) : ''), [data]);
  useEffect(() => () => void (sheet && URL.revokeObjectURL(sheet)), [sheet]);

  if (!data) return <div className="placeholder">Reading the parts…</div>;
  if (data.error) return <div className="placeholder">{data.error}</div>;
  const d = data.district;
  const parts = data.parts ? <PartsList parts={data.parts} /> : null;
  if (!d) {
    return (
      <div className="district">
        {parts}
        <div className="placeholder">
          No outer area yet. Ask in the chat, for example: "Put this home in Dadar, Mumbai", or "Plan a 25 acre township with 5 towers of 20 floors, a school, two parks and a metro line."
        </div>
      </div>
    );
  }
  const pct = (n: number) => `${(n * 100).toFixed(1)} %`;
  return (
    <div className="district">
      {parts}
      <div className="district-head">
        <h2>{d.name}</h2>
      </div>
      <p className="muted small">
        Built-up {Math.round(d.totals.builtArea).toLocaleString()} m² · FSI {d.totals.fsi.toFixed(2)}{d.maxFsi !== undefined ? ` of ${d.maxFsi}` : ''} · open space {pct(d.totals.openSpaceShare)} · {d.roads.length} roads · {d.rails.length} rail lines · {d.objects.length} objects
      </p>
      <img className="district-sheet" src={sheet} alt={`Master plan of ${d.name}`} />
      <p className="muted small">The whole project in 3D, with this area and every building in it, is on the 3D tab.</p>
      <h3>Plots</h3>
      <table className="schedule">
        <thead>
          <tr><th>Plot</th><th>Use</th><th>Area</th><th>Floors</th><th>FSI</th><th>Building</th></tr>
        </thead>
        <tbody>
          {d.parcels.map((p) => (
            <tr key={p.name}>
              <td>{p.name}</td>
              <td>{p.zone}</td>
              <td>{p.area.toLocaleString()} m²</td>
              <td>{p.floors || '–'}</td>
              <td className={d.maxFsi !== undefined && p.fsi > d.maxFsi ? 'bad' : ''}>{p.floors ? p.fsi.toFixed(2) : '–'}</td>
              <td>{p.building ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {d.objects.length > 0 && (
        <>
          <h3>Objects</h3>
          <ul className="district-objects">
            {d.objects.map((o) => (
              <li key={o.placeId}>{o.name}{o.elevation > 3 ? ' (on the viaduct)' : ''}</li>
            ))}
          </ul>
        </>
      )}
      <p className="muted small">Change it in the chat: add a road or a metro line, make a plot taller, or add a train, station or kiosk.</p>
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

  if (!project.specId) return <div className="placeholder">The 3D model appears here once there is a plan.</div>;
  if (!scene) return <div className="placeholder">Building the 3D model…</div>;
  if (scene.error) return <div className="placeholder">{scene.error}</div>;
  return (
    <Suspense fallback={<div className="placeholder">Loading the viewer…</div>}>
      <Viewer3D
        url={scene.glbUrl!}
        {...(scene.mood ? { mood: scene.mood } : {})}
        {...(scene.whole ? { onPick: setPick } : {})}
        tools={
          <>
            <RealLookButton project={project} outside label={scene.whole ? 'the whole project, its buildings and the area round them' : 'the building'} />
            <UndoButton project={project} version={version} onChanged={onChanged} />
          </>
        }
        {...(scene.tiles ? { tiles: scene.tiles } : {})}
        {...(scene.whole ? { note: `The whole project: every part in its place. Click a building, road or plot to change or remove it.${scene.note ? ` ${scene.note}` : ''}` } : {})} />
      {pick && <PickPanel project={project} version={version} pick={pick} onChanged={onChanged} onClose={() => setPick(null)} />}
    </Suspense>
  );
}

function TourTab({ project, version, go }: { project: Project; version: number; go: (to: string) => void }) {
  /** F-191: the panel for the buyers' link, opened by its button or from the chat. */
  const [sharing, setSharing] = useState(false);
  /** F-183: the chat asked to open the project in the world; a click opens the tab. */
  const [worldOffer, setWorldOffer] = useState(false);
  const [worldError, setWorldError] = useState('');
  const toWorld = () => {
    setWorldOffer(false);
    setWorldError('');
    const tab = window.open('about:blank', '_blank');
    void openInWorld(project, tab).then((error) => error && setWorldError(`It could not be opened in the world: ${error}`));
  };
  const [mode, setMode] = useState<'free' | 'guided'>('free');
  const [tour, setTour] = useState<{ url?: string; error?: string } | null>(null);
  const [saved, setSaved] = useState('');
  const frame = useRef<HTMLIFrameElement>(null);
  /** Bumped after an object is added from the toolbox, so the walkthrough is built again with it. */
  const [reload, setReload] = useState(0);
  /** F-184: the designed building being walked, when one was opened by a click; the first by default. */
  const [walking, setWalking] = useState<{ buildingId: string; name: string } | null>(null);
  /** F-184: what was clicked in the walkthrough, to change, remove or walk into. */
  const [pick, setPick] = useState<{ at: [number, number]; height: number; specRef?: string; buildingId?: string; name?: string } | null>(null);
  /** F-190: whether the walkthrough in the frame has loaded, so what the chat asked can go to it. */
  const ready = useRef(false);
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
    if (show === 'world') {
      walkthroughWanted = null;
      setWorldOffer(true);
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
  useEffect(() => {
    window.addEventListener(WALKTHROUGH_EVENT, deliver);
    return () => window.removeEventListener(WALKTHROUGH_EVENT, deliver);
  }, [deliver]);
  const show = (what: string) => {
    walkthroughWanted = what;
    deliver();
  };

  useEffect(() => {
    if (!project.specId) return;
    let live = true;
    setTour(null);
    setPick(null);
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
      if (event.data?.type === 'tour-real-look' && typeof event.data.image === 'string') {
        const reply = (answer: { dataUrl?: string; error?: string }) => frame.current?.contentWindow?.postMessage({ type: 'tour-real-look-result', ...answer }, '*');
        api<{ dataUrl: string }>(`/projects/${project.id}/real-look`, { image: event.data.image, label: String(event.data.label ?? 'this view').slice(0, 80), outside: event.data.outside === true })
          .then((result) => {
            reply({ dataUrl: result.dataUrl });
            setSaved('Realistic picture kept with your pictures, in the Marketing tab.');
          })
          .catch((error: Error) => reply({ error: error.message }));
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

  if (!project.specId) return <div className="placeholder">The walkthrough appears here once there is a plan.</div>;
  if (!tour) return <div className="placeholder">Preparing the walkthrough…</div>;
  if (tour.error) return <div className="placeholder">{tour.error}</div>;
  return (
    <>
      <iframe ref={frame} className="frame" title="Walkthrough" src={tour.url} sandbox="allow-scripts allow-pointer-lock" allow="fullscreen" allowFullScreen onLoad={() => frame.current?.focus()} />
      {sharing && <BuyerLinkCard project={project} go={go} onClose={() => setSharing(false)} />}
      {(worldOffer || worldError) && (
        <div className="card buyer-card" role="dialog" aria-label="Open in World">
          <h2>Open in World</h2>
          <p className="muted small">The whole project stands on a plot in the middle of an endless city, with mountains and sea round it. Walk in, fly over it, or drive round it.</p>
          {worldError && (
            <p className="notice bad" role="alert">
              {worldError}
            </p>
          )}
          <div className="toolbar">
            <button className="button primary" onClick={toWorld}>
              Open in World
            </button>
            <button
              className="button quiet"
              onClick={() => {
                setWorldOffer(false);
                setWorldError('');
              }}
            >
              Close
            </button>
          </div>
        </div>
      )}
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
      <div className="frame-bar">
        {walking && (
          <button className="button" title="Back to the walkthrough the project opens with" onClick={() => setWalking(null)}>
            ← Leave {walking.name}
          </button>
        )}
        <button className={`button ${mode === 'free' ? 'primary' : ''}`} onClick={() => setMode('free')}>
          Walk
        </button>
        <button className={`button ${mode === 'guided' ? 'primary' : ''}`} onClick={() => setMode('guided')}>
          Guided
        </button>
        <button className="button" title="A showing for a buyer: up to the door, through every room with its size, then up above the whole home, with soft music." onClick={() => show('start-tour')}>
          ▶ Start tour
        </button>
        <button
          className="button"
          title="A photo-real picture of the view in the walkthrough. It is kept with your pictures."
          onClick={() => {
            frame.current?.contentWindow?.postMessage({ type: 'tour-command', command: 'photo' }, '*');
            frame.current?.focus();
          }}
        >
          Photo
        </button>
        <button
          className="button"
          title="A realistic picture of the view in the walkthrough, made by AI: real materials and daylight. Takes up to a minute."
          onClick={() => {
            frame.current?.contentWindow?.postMessage({ type: 'tour-command', command: 'real-look' }, '*');
            frame.current?.focus();
          }}
        >
          Real look
        </button>
        <button
          className="button"
          title="Fill the screen with the walkthrough. Esc comes back."
          onClick={() => {
            void frame.current?.requestFullscreen?.().catch(() => undefined);
            frame.current?.focus();
          }}
        >
          Full screen
        </button>
        <button className="button primary" title="A link for buyers: the walkthrough on any phone or computer, opening on a welcome screen with the price and your contact." onClick={() => setSharing(true)}>
          Share with buyers
        </button>
        <button className="button" title="The whole project in the middle of an endless city, in a new tab: walk, fly and drive round it." onClick={toWorld}>
          Open in World
        </button>
        <a className="button" href={tour.url} target="_blank" rel="noopener noreferrer" title="The walkthrough on its own page, to share or keep open beside the studio.">
          Open in new tab
        </a>
      </div>
      {saved && (
        <span className="viewer-note" role="status">
          {saved}
        </span>
      )}
    </>
  );
}

const money = (value: number, currency: string) => `${currency} ${value.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;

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

function ExportsTab({ project, version }: { project: Project; version: number }) {
  const [plan, setPlan] = useState<any>(null);
  const [cost, setCost] = useState<any>(null);
  useEffect(() => {
    if (!project.specId) return;
    api(`/projects/${project.id}/plan`).then(setPlan).catch(() => setPlan(null));
    api(`/projects/${project.id}/cost`).then(setCost).catch(() => setCost(null));
  }, [project.id, project.specId, version]);

  if (!project.specId) return <div className="placeholder">Documents can be created once there is a plan.</div>;
  if (plan?.sceneOnly) return <div className="placeholder">Drawings and documents are made from a floor plan. This project is a 3D scene the AI wrote as code, with no plan: see it on the Scene tab.</div>;
  if (plan?.districtOnly) return <div className="placeholder">Drawings and documents are made for a building. This project is an outer area with none yet: its master plan is on the Parts tab.</div>;
  return (
    <div className="stack">
      <ShareCard project={project} />
      <div className="export-grid">
        {EXPORTS.map(([type, title, text]) => (
          <ExportCard key={type} project={project} type={type} title={title} text={text} />
        ))}
        <IfcCard project={project} />
        <div className="card">
          <h2>CAD drawing</h2>
          <p className="muted small">DXF files that open in AutoCAD and similar tools.</p>
          {plan?.plan?.levels.map((level: any) => (
            <a key={level.levelId} className="button" href={level.dxfUrl}>
              Download {levelName(level.levelId)}
            </a>
          ))}
        </div>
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

export function ProjectPage({ id, tab: asked, go, status }: { id: string; tab: string; go: (to: string) => void; status: Status }) {
  // Links saved before F-173 name the Parts tab by its old name.
  const tab = asked === 'district' ? 'parts' : asked;
  const [project, setProject] = useState<Project | null>(null);
  const [missing, setMissing] = useState(false);
  const [version, setVersion] = useState(0);
  const [deleteError, setDeleteError] = useState('');
  const [confirm, confirmDialog] = useConfirm();

  const load = useCallback(() => {
    api<{ project: Project }>(`/projects/${id}`)
      .then((result) => setProject(result.project))
      .catch(() => setMissing(true));
  }, [id]);
  useEffect(load, [load]);
  const onPlanChanged = useCallback(() => setVersion((v) => v + 1), []);
  // F-190: the chat asked the walkthrough for something: open it, and it is passed on once loaded.
  const onWalkthrough = useCallback(
    (what: string) => {
      askWalkthrough(what);
      if (tab !== 'tour') go(`/s/${id}/tour`);
    },
    [tab, go, id],
  );

  const onBuild = useCallback(() => go(`/s/${id}/design`), [go, id]);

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
  const full = tab === '3d' || tab === 'tour';

  return (
    <div className="project">
      <header className="topbar">
        <Brand go={go} />
        <span className="muted small topbar-text">{project.title}</span>
        <span className="spacer" />
        <ThemeSwitch />
        <VersionsMenu project={project} version={version} onChanged={onPlanChanged} />
        {project.specId && (
          <a className="button quiet" href={`/api/projects/${project.id}/spec`} download title="The saved design as a JSON file: every building, the area round them and the furniture.">
            Download spec
          </a>
        )}
        <button className="button quiet" onClick={() => void remove()}>
          Delete
        </button>
        {confirmDialog}
      </header>
      {deleteError && (
        <p className="notice bad" role="alert" style={{ margin: 0, borderRadius: 0 }}>
          {deleteError}
        </p>
      )}
      <div className="workspace">
        <Chat project={project} onPlanChanged={onPlanChanged} onProject={load} onWalkthrough={onWalkthrough} onBuild={onBuild} />
        <section className="panel" aria-label="Results">
          <div className="tabs flow" role="tablist" aria-label="Steps">
            {FLOW.map(([key, label], i) => (
              <button key={key} role="tab" aria-selected={tab === key} aria-label={label} className="tab step" onClick={() => go(`/s/${project.id}/${key}`)}>
                <span className="step-number" aria-hidden="true">{i + 1}</span>
                {label}
              </button>
            ))}
            <span className="spacer" />
            {MORE.map(([key, label]) => (
              <button key={key} role="tab" aria-selected={tab === key} className="tab more" onClick={() => go(`/s/${project.id}/${key}`)}>
                {label}
              </button>
            ))}
          </div>
          <div className={`tab-body ${full ? 'full' : ''}`} role="tabpanel">
            {!status.llmConfigured && !project.specId && (
              <p className="notice" style={{ margin: full ? 16 : '0 0 16px' }}>
                The AI assistant is not connected, so this project cannot start yet.
              </p>
            )}
            {tab === 'brief' && <BriefTab project={project} version={version} go={go} onProject={load} />}
            {tab === 'options' && <OptionsTab project={project} version={version} onChanged={onPlanChanged} />}
            {tab === 'design' && <DesignTab project={project} version={version} onChanged={onPlanChanged} onProject={load} />}
            {tab === 'services' && (
              <Suspense fallback={<div className="placeholder">Loading…</div>}>
                <ServicesTab project={project} version={version} onChanged={onPlanChanged} />
              </Suspense>
            )}
            {tab === 'plan' && <PlanTab project={project} version={version} go={go} />}
            {tab === 'parts' && <DistrictTab project={project} version={version} />}
            {tab === 'edit' && <EditTab project={project} version={version} onChanged={onPlanChanged} />}
            {tab === 'scene' && <SceneTab project={project} version={version} onChanged={onPlanChanged} onProject={load} go={go} />}
            {tab === 'marketing' && <MarketingTab project={project} version={version} />}
            {tab === '3d' && <ThreeTab project={project} version={version} onChanged={onPlanChanged} />}
            {tab === 'tour' && <TourTab project={project} version={version} go={go} />}
            {tab === 'exports' && <ExportsTab project={project} version={version} />}
          </div>
        </section>
      </div>
    </div>
  );
}
