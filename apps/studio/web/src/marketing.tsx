import { useEffect, useRef, useState } from 'react';
import { api, type Project } from './api.js';
import { askAssistant } from './ask.js';
import { AskCard, type Idea } from './ask-card.js';
import { useConfirm } from './confirm.js';
import { doneMaking, making, MAKING_EVENT, type Making } from './making.js';

interface Copy {
  headline?: string;
  tagline?: string;
  description?: string;
  highlights?: string[];
  price?: string;
  contactName?: string;
  phone?: string;
  email?: string;
  website?: string;
  registrationNo?: string;
  callToAction?: string;
  language?: 'en' | 'hi' | 'mr';
  accent?: string;
  logoDataUrl?: string;
  audience?: 'builder' | 'architect' | 'homeowner';
  style?: 'modern' | 'warm' | 'luxury' | 'minimal';
  businessName?: string;
  location?: string;
  targetBuyer?: string;
  goal?: string;
}
const SOURCE_NAME: Record<Picture['source'], string> = { ai: 'made by AI', upload: 'your upload', base: '3D view', photo: 'photo-real render' };
interface Picture {
  id: string;
  source: 'ai' | 'upload' | 'base' | 'photo';
  label: string;
  url: string;
}
interface Output {
  id: string;
  kind: 'video' | 'marketing';
  format: string;
  createdAt: string;
  url: string;
}

const NAMES: Record<string, string> = {
  flyer: 'Flyer',
  brochure: 'Brochure',
  'social-square': 'Square post',
  'social-story': 'Story',
  infographic: 'Infographic',
  '16:9': 'Wide video',
  '9:16': 'Tall video',
  '1:1': 'Square video',
  'ad-15 9:16': '15-second advert, tall',
  'ad-15 1:1': '15-second advert, square',
  'ad-30 16:9': '30-second advert, wide',
};
/** F-233: everything that can be made, as words for the assistant. */
const IDEAS: Idea[] = [
  { label: 'Realistic pictures', words: 'Make realistic pictures of this home.', title: 'Made by AI from your 3D model, for the adverts to use' },
  { label: 'Flyer', words: 'Make a flyer.', title: 'One A4 page, ready to print or send' },
  { label: 'Brochure', words: 'Make a brochure.', title: 'Several A4 pages: pictures, plans and room sizes' },
  { label: 'Square post', words: 'Make a square social post.', title: '1080 × 1080, for Instagram and Facebook feeds' },
  { label: 'Story', words: 'Make a social story.', title: '1080 × 1920, for Stories and WhatsApp status' },
  { label: 'Infographic', words: 'Make an infographic.', title: 'The plan, room sizes, features and nearby places in one picture' },
  { label: 'Walkthrough video', words: 'Make a wide (16:9) walkthrough video.', title: 'Every room, with captions. Say tall or square for phones and feeds. Takes a few minutes' },
  { label: '15-second advert', words: 'Make a 15-second video advert, tall (9:16).', title: 'For Reels, Shorts and Stories. Takes a few minutes' },
  { label: '30-second advert', words: 'Make a 30-second video advert, wide (16:9).', title: 'For YouTube and websites. Takes a few minutes' },
];
const AUDIENCE = { builder: 'Builder or seller', architect: 'Architect, for a client', homeowner: 'Homeowner, for family' };
const STYLE = { modern: 'Modern', warm: 'Warm and natural', luxury: 'Luxury', minimal: 'Minimal' };
const LANGUAGE = { en: 'English', hi: 'हिन्दी (Hindi)', mr: 'मराठी (Marathi)' };
const MAX_LOGO_BYTES = 2_000_000;
const MAX_PICTURE_BYTES = 8_000_000;

const dataUrlOf = (file: File) =>
  new Promise<string>((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result));
    reader.onerror = () => fail(new Error('That file could not be read.'));
    reader.readAsDataURL(file);
  });

/** One file the assistant started, followed until it is ready. A failure stays until it is read. */
function MakingRow({ projectId, item, onDone }: { projectId: string; item: Making; onDone: () => void }) {
  const [state, setState] = useState<{ progress?: number; error?: string }>({});
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    let live = true;
    void (async () => {
      let misses = 0;
      while (live) {
        try {
          const { job } = await api<any>(`/jobs/${item.jobId}`);
          if (!live) return;
          misses = 0;
          if (job.status === 'succeeded') {
            const failed: string[] = job.result?.failed ?? [];
            done.current();
            if (failed.length === 0) return doneMaking(projectId, item.jobId);
            return setState({ error: `these could not be made: ${failed.join(', ')}` });
          }
          if (job.status === 'failed' || job.status === 'cancelled') return setState({ error: job.error?.message ?? 'it did not finish' });
          setState({ progress: job.progress });
        } catch (failure) {
          if (live && ++misses >= 5) return setState({ error: (failure as Error).message });
        }
        await new Promise((next) => setTimeout(next, 1500));
      }
    })();
    return () => {
      live = false;
    };
  }, [projectId, item.jobId]);

  if (state.error) {
    return (
      <li className="notice bad" role="alert">
        {item.name}: {state.error}{' '}
        <button type="button" className="link-button" onClick={() => doneMaking(projectId, item.jobId)}>
          Dismiss
        </button>
      </li>
    );
  }
  return (
    <li className="muted small" role="status">
      <span className="spinner" /> {item.name}: being made{state.progress ? `, ${Math.round(state.progress * 100)}%` : '…'}
    </li>
  );
}

function BeingMade({ projectId, onDone }: { projectId: string; onDone: () => void }) {
  const [list, setList] = useState(() => making(projectId));
  useEffect(() => {
    const read = () => setList(making(projectId));
    read();
    window.addEventListener(MAKING_EVENT, read);
    return () => window.removeEventListener(MAKING_EVENT, read);
  }, [projectId]);
  if (list.length === 0) return null;
  return (
    <ul className="being-made" aria-label="Being made">
      {list.map((item) => (
        <MakingRow key={item.jobId} projectId={projectId} item={item} onDone={onDone} />
      ))}
    </ul>
  );
}

/** Pictures for adverts: realistic ones made from the 3D model, or the user's own, used exactly as they are. */
function Pictures({ project, pictures, onChange }: { project: Project; pictures: Picture[]; onChange: () => void }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [confirm, confirmDialog] = useConfirm();
  const views = new Map(pictures.filter((picture) => picture.source === 'base').map((picture) => [picture.label, picture.url]));
  const kept = pictures.filter((picture) => picture.source !== 'base');

  const upload = async (files: FileList | null) => {
    setError('');
    for (const file of Array.from(files ?? [])) {
      if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > MAX_PICTURE_BYTES) {
        setError('A picture must be a PNG or JPEG of at most 8 MB.');
        continue;
      }
      setBusy(`Uploading ${file.name}…`);
      try {
        await api(`/projects/${project.id}/pictures/upload`, { label: file.name.replace(/\.[^.]+$/, '').slice(0, 80), dataUrl: await dataUrlOf(file) });
      } catch (failure) {
        setError((failure as Error).message);
      }
    }
    setBusy('');
    onChange();
  };
  const remove = async (id: string, label: string) => {
    const yes = await confirm({ title: 'Remove this picture?', message: `"${label}" will be deleted from this project, and new adverts will not use it. You cannot undo this.`, action: 'Remove picture', danger: true });
    if (!yes) return;
    await api(`/projects/${project.id}/pictures/${id}`, undefined, 'DELETE').catch((failure: Error) => setError(failure.message));
    onChange();
  };

  return (
    <div className="card">
      {confirmDialog}
      <div className="row-between">
        <h2>Pictures</h2>
        <label className="button">
          Upload your own
          <input type="file" accept="image/png,image/jpeg" multiple hidden disabled={Boolean(busy)} onChange={(event) => void upload(event.target.files)} />
        </label>
      </div>
      <p className="muted small">Adverts use the pictures kept here, and the 3D model when there are none. Your own are used exactly as they are.</p>
      {busy && (
        <p className="muted small" role="status">
          {busy}
        </p>
      )}
      {error && (
        <p className="notice bad" role="alert">
          {error}
        </p>
      )}
      {kept.some((picture) => picture.source === 'ai') && (
        <p className="notice">AI can add things that are not in your plan, such as plants, extra windows or a view. Compare each picture with its 3D view and remove any that could mislead a buyer.</p>
      )}
      {kept.length > 0 && (
        <div className="pictures">
          {kept.map((picture) => (
            <figure className="picture" key={picture.id}>
              <div className="picture-pair">
                <img src={picture.url} alt={`${picture.label}, ${SOURCE_NAME[picture.source]}`} />
                {picture.source === 'ai' && views.get(picture.label) && <img src={views.get(picture.label)} alt={`${picture.label}, 3D view it was made from`} />}
              </div>
              <figcaption>
                <span>
                  {picture.label} <span className="muted small">{picture.source === 'ai' ? 'AI, beside its 3D view' : picture.source === 'photo' ? 'Photo-real render of your plan' : 'Your upload'}</span>
                </span>
                <button className="button quiet" type="button" onClick={() => void remove(picture.id, picture.label)}>
                  Remove
                </button>
              </figcaption>
            </figure>
          ))}
        </div>
      )}
    </div>
  );
}

/** What is saved, to read. It is told to the assistant, which never makes up a price or a contact. */
function Details({ project, copy, region, onChange }: { project: Project; copy: Copy; region: string; onChange: () => void }) {
  const [error, setError] = useState('');
  const setLogo = async (logo: File | null) => {
    setError('');
    if (logo && (!['image/png', 'image/jpeg'].includes(logo.type) || logo.size > MAX_LOGO_BYTES)) return setError('A logo must be a PNG or JPEG of at most 2 MB.');
    try {
      // Read again first, so a detail the assistant has just saved is not put back.
      const { copy: now } = await api<{ copy: Copy }>(`/projects/${project.id}/marketing`);
      if (logo) now.logoDataUrl = await dataUrlOf(logo);
      else delete now.logoDataUrl;
      await api(`/projects/${project.id}/marketing`, now, 'PUT');
      onChange();
    } catch (failure) {
      setError((failure as Error).message);
    }
  };
  const contact = [copy.contactName, copy.phone, copy.email, copy.website].filter(Boolean).join(' · ');
  const rows: [string, string | undefined][] = [
    ['Advertised by', [copy.businessName, copy.audience && AUDIENCE[copy.audience]].filter(Boolean).join(' · ')],
    ['Location', copy.location],
    ['Price', copy.price],
    ['Contact', contact],
    ['Registration number', copy.registrationNo],
    ['Headline', copy.headline],
    ['Tagline', copy.tagline],
    ['Description', copy.description],
    ['Highlights', copy.highlights?.join(' · ')],
    ['Call to action', copy.callToAction],
    ['For', copy.targetBuyer],
    ['Goal', copy.goal],
    ['Look', copy.style && STYLE[copy.style]],
    ['Language', copy.language && LANGUAGE[copy.language]],
  ];
  const said = rows.filter(([, value]) => value);
  const missing = [!copy.businessName && 'who is selling', !copy.location && 'the location', !copy.price && 'the price', !contact && 'a contact', region === 'in' && !copy.registrationNo && 'the RERA number'].filter((x): x is string => Boolean(x));

  return (
    <section className="card selling">
      <div className="row-between">
        <h2>Selling details</h2>
        <button type="button" className="button" onClick={() => askAssistant('For the adverts: ')}>
          {said.length > 0 ? 'Change' : 'Tell the assistant'}
        </button>
      </div>
      {missing.length > 0 && <p className="muted small">Not given yet: {missing.join(', ')}. The assistant never makes these up.</p>}
      {region === 'in' && !copy.registrationNo && <p className="muted small">RERA projects in India must show their number in adverts. Check the rules for your state.</p>}
      {said.length > 0 && (
        <dl className="selling-list">
          {said.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
          {copy.accent && (
            <div>
              <dt>Brand colour</dt>
              <dd>
                <span className="selling-colour" style={{ background: copy.accent }} aria-hidden="true" /> {copy.accent}
              </dd>
            </div>
          )}
        </dl>
      )}
      {copy.language && copy.language !== 'en' && <p className="muted small">Have a native speaker check the printed wording before a real campaign.</p>}
      <div className="toolbar">
        {copy.logoDataUrl && (
          <span className="logo-row">
            <img src={copy.logoDataUrl} alt="Your logo" />
            <button type="button" className="button quiet" onClick={() => void setLogo(null)}>
              Remove logo
            </button>
          </span>
        )}
        <label className="button quiet">
          {copy.logoDataUrl ? 'Change logo' : 'Add a logo'}
          <input
            type="file"
            accept="image/png,image/jpeg"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void setLogo(file);
            }}
          />
        </label>
      </div>
      {error && (
        <p className="notice bad" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** Adverts and videos: what was made, and what they say. All of it is asked of the assistant (F-233). */
export function MarketingTab({ project, version }: { project: Project; version: number }) {
  const [copy, setCopy] = useState<Copy | null>(null);
  const [outputs, setOutputs] = useState<Output[]>([]);
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [available, setAvailable] = useState(true);
  const [region, setRegion] = useState('');
  const [error, setError] = useState('');

  const refresh = () =>
    api(`/projects/${project.id}/marketing`).then((result) => {
      setCopy(result.copy);
      setOutputs(result.outputs);
      setPictures(result.pictures ?? []);
      setAvailable(result.available);
      setRegion(result.region);
    });
  const again = () => void refresh().catch(() => undefined);
  useEffect(() => {
    if (!project.specId) return;
    void refresh().catch((failure: Error) => setError(failure.message));
    // The assistant may be making something, so keep the list fresh while this tab is open.
    const timer = setInterval(again, 10000);
    return () => clearInterval(timer);
  }, [project.id, project.specId, version]);

  if (!copy) return <div className="placeholder">{error || 'Loading…'}</div>;

  return (
    <div className="stack">
      {!available && (
        <p className="notice" role="status">
          Videos and marketing files need Google Chrome on the server, and it was not found. Set CHROME_PATH and restart.
        </p>
      )}
      <AskCard title="Make something to share" ideas={IDEAS}>
        Pick any, then send it to the assistant. Videos show the real-time 3D model, not photo-real footage, and every advert says how its pictures were made. Advertising rules vary by market, so check yours before publishing.
      </AskCard>
      <BeingMade projectId={project.id} onDone={again} />

      {outputs.length > 0 && (
        <div className="card">
          <h2>Made so far</h2>
          <div className="outputs">
            {outputs.map((output) => (
              <div className="output" key={output.id}>
                {output.kind === 'video' ? (
                  <video src={output.url} controls preload="metadata" className="output-media" aria-label={NAMES[output.format] ?? output.format} />
                ) : output.format.startsWith('social') || output.format === 'infographic' ? (
                  <img src={output.url} alt={NAMES[output.format] ?? output.format} className="output-media" />
                ) : null}
                <a className="button" href={output.url} target="_blank" rel="noreferrer">
                  Open {NAMES[output.format] ?? output.format}
                </a>
                <span className="muted small">{new Date(output.createdAt).toLocaleString()}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <Details project={project} copy={copy} region={region} onChange={again} />
      <Pictures project={project} pictures={pictures} onChange={again} />
    </div>
  );
}
