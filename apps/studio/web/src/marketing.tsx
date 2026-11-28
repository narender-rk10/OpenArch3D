import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type Project } from './api.js';
import { useConfirm } from './confirm.js';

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

const FORMATS = [
  ['flyer', 'Flyer', 'One A4 page, ready to print or send.'],
  ['brochure', 'Brochure', 'Several A4 pages: pictures, plans and room sizes.'],
  ['social-square', 'Square post', '1080 × 1080 image for Instagram and Facebook feeds.'],
  ['social-story', 'Story', '1080 × 1920 image for Stories and WhatsApp status.'],
  ['infographic', 'Infographic', 'The plan, room sizes, features and nearby places, as one 1080 × 1350 image.'],
] as const;
const VIDEOS = [
  ['16:9', 'Wide video', 'For YouTube and websites.'],
  ['9:16', 'Tall video', 'For Reels, Shorts and Stories.'],
  ['1:1', 'Square video', 'For feeds.'],
] as const;
const ADS = [
  ['ad-15', '9:16', '15-second advert, tall', 'For Reels, Shorts and Stories.'],
  ['ad-15', '1:1', '15-second advert, square', 'For Instagram and Facebook feeds.'],
  ['ad-30', '16:9', '30-second advert, wide', 'For YouTube and websites.'],
] as const;
const NAMES: Record<string, string> = {
  flyer: 'Flyer',
  brochure: 'Brochure',
  'social-square': 'Square post',
  'social-story': 'Story',
  infographic: 'Infographic',
  '16:9': 'Wide video',
  '9:16': 'Tall video',
  '1:1': 'Square video',
  ...Object.fromEntries(ADS.map(([templateId, aspect, title]) => [`${templateId} ${aspect}`, title])),
};
const MAX_LOGO_BYTES = 2_000_000;
const MAX_PICTURE_BYTES = 8_000_000;

/** Pictures for adverts: realistic ones made from the 3D model, or the user's own, used exactly as they are. */
function Pictures({ project, pictures, canMake, onChange }: { project: Project; pictures: Picture[]; canMake: boolean; onChange: () => void }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [confirm, confirmDialog] = useConfirm();
  const views = new Map(pictures.filter((picture) => picture.source === 'base').map((picture) => [picture.label, picture.url]));
  const kept = pictures.filter((picture) => picture.source !== 'base');

  const makeAi = async () => {
    setError('');
    setBusy('Making pictures…');
    try {
      let { job } = await api<any>(`/projects/${project.id}/pictures`, {});
      if (job.status === 'failed') throw new Error(job.error?.message ?? 'The pictures could not be made.');
      const { jobId } = job;
      for (let i = 0; i < 400 && job.status !== 'succeeded' && job.status !== 'failed'; i++) {
        await new Promise((done) => setTimeout(done, 1500));
        ({ job } = await api<any>(`/jobs/${jobId}`));
        setBusy(`Making pictures… ${Math.round((job.progress ?? 0) * 100)}%`);
      }
      if (job.status !== 'succeeded') throw new Error(job.error?.message ?? 'The pictures did not finish.');
      if (job.result?.failed?.length) setError(`These could not be made: ${job.result.failed.join(', ')}.`);
      onChange();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy('');
    }
  };
  const upload = async (files: FileList | null) => {
    setError('');
    for (const file of Array.from(files ?? [])) {
      if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > MAX_PICTURE_BYTES) {
        setError('A picture must be a PNG or JPEG of at most 8 MB.');
        continue;
      }
      setBusy(`Uploading ${file.name}…`);
      const dataUrl = await new Promise<string>((done, fail) => {
        const reader = new FileReader();
        reader.onload = () => done(String(reader.result));
        reader.onerror = () => fail(new Error('That file could not be read.'));
        reader.readAsDataURL(file);
      });
      await api(`/projects/${project.id}/pictures/upload`, { label: file.name.replace(/\.[^.]+$/, '').slice(0, 80), dataUrl }).catch((failure: Error) => setError(failure.message));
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
      <h2>Pictures</h2>
      <p className="muted small">Use realistic pictures made by AI from your 3D model, or upload your own photos, which are used exactly as they are. Adverts use what you keep here, and use the 3D model if you keep none.</p>
      <div className="toolbar">
        <button className="button primary" type="button" disabled={Boolean(busy) || !canMake} onClick={makeAi}>
          Create with AI
        </button>
        <label className="button">
          Upload your own
          <input type="file" accept="image/png,image/jpeg" multiple hidden disabled={Boolean(busy)} onChange={(event) => void upload(event.target.files)} />
        </label>
        <span className="muted small" role="status">
          {busy}
        </span>
      </div>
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

function Field({ label, value, onChange, hint, type = 'text', maxLength }: { label: string; value: string | undefined; onChange: (next: string) => void; hint?: string; type?: string; maxLength: number }) {
  return (
    <label className="field">
      {label}
      <input type={type} value={value ?? ''} maxLength={maxLength} onChange={(event) => onChange(event.target.value)} />
      {hint && <span className="muted small">{hint}</span>}
    </label>
  );
}

function MakeButton({ project, path, body, label, prepare, onDone, slow }: { project: Project; path: string; body: unknown; label: string; prepare: () => Promise<void>; onDone: () => void; slow?: boolean }) {
  const [state, setState] = useState<{ busy?: boolean; progress?: number; error?: string }>({});
  const run = async () => {
    setState({ busy: true });
    try {
      // Save first, so what gets made always matches what is on screen.
      await prepare();
      const started = await api<any>(`/projects/${project.id}/${path}`, body);
      let { job } = started;
      if (job.status === 'failed') throw new Error(job.error?.message ?? 'This could not be made.');
      const { jobId } = job;
      for (let i = 0; i < 2400 && job.status !== 'succeeded' && job.status !== 'failed'; i++) {
        await new Promise((done) => setTimeout(done, 1500));
        ({ job } = await api<any>(`/jobs/${jobId}`));
        setState({ busy: true, progress: job.progress });
      }
      if (job.status !== 'succeeded') throw new Error(job.error?.message ?? 'This did not finish.');
      setState({});
      onDone();
    } catch (error) {
      setState({ error: (error as Error).message });
    }
  };
  return (
    <>
      <button className="button" type="button" disabled={state.busy} onClick={run}>
        {state.busy ? (slow && state.progress ? `Recording… ${Math.round(state.progress * 100)}%` : 'Making…') : label}
      </button>
      {state.error && (
        <p className="notice bad" role="alert">
          {state.error}
        </p>
      )}
    </>
  );
}

/** Adverts and videos. Facts come from the plan, and the user writes everything else. */
export function MarketingTab({ project, version }: { project: Project; version: number }) {
  const [copy, setCopy] = useState<Copy | null>(null);
  const [outputs, setOutputs] = useState<Output[]>([]);
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [drafting, setDrafting] = useState(false);
  const [available, setAvailable] = useState(true);
  const [region, setRegion] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const loaded = useRef(false);

  const refresh = () =>
    api(`/projects/${project.id}/marketing`).then((result) => {
      if (!loaded.current) {
        setCopy(result.copy);
        loaded.current = true;
      }
      setOutputs(result.outputs);
      setPictures(result.pictures ?? []);
      setAvailable(result.available);
      setRegion(result.region);
    });
  useEffect(() => {
    if (!project.specId) return;
    void refresh().catch((failure: Error) => setError(failure.message));
    // The assistant may be making something, so keep the list fresh while this tab is open.
    const timer = setInterval(() => void refresh().catch(() => undefined), 10000);
    return () => clearInterval(timer);
  }, [project.id, project.specId, version]);

  if (!project.specId) return <div className="placeholder">Adverts and videos can be made once there is a plan.</div>;
  if (!copy) return <div className="placeholder">{error || 'Loading…'}</div>;

  const set = (key: keyof Copy) => (value: string) => setCopy({ ...copy, [key]: value });
  const save = async () => {
    const clean = copy.highlights ? { ...copy, highlights: copy.highlights.map((line) => line.trim()).filter(Boolean) } : copy;
    await api(`/projects/${project.id}/marketing`, clean, 'PUT');
    setNote('Saved. New files will use these details.');
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setNote('');
    await save().catch((failure: Error) => setError(failure.message));
  };
  const onLogo = (file: File | undefined) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > MAX_LOGO_BYTES) {
      setError('A logo must be a PNG or JPEG of at most 2 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setCopy({ ...copy, logoDataUrl: String(reader.result) });
    reader.readAsDataURL(file);
  };
  const saveThenRefresh = () => {
    void refresh();
  };
  const writeWords = async () => {
    setError('');
    setNote('');
    setDrafting(true);
    try {
      await save();
      const { draft } = await api<{ draft: Pick<Copy, 'headline' | 'tagline' | 'description' | 'highlights'> }>(`/projects/${project.id}/marketing/draft`, {});
      setCopy({ ...copy, ...draft });
      setNote('Written from your brief. Read it through, change anything, and save.');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setDrafting(false);
    }
  };

  return (
    <div className="stack">
      {!available && (
        <p className="notice" role="status">
          Videos and marketing files need Google Chrome on the server, and it was not found. Set CHROME_PATH and restart.
        </p>
      )}
      <form className="card" onSubmit={submit}>
        <h2>Your business</h2>
        <p className="muted small">This chooses the design and guides the words and pictures.</p>
        <div className="form-grid">
          <label className="field">
            Who is this for?
            <select value={copy.audience ?? 'builder'} onChange={(event) => setCopy({ ...copy, audience: event.target.value as Copy['audience'] })}>
              <option value="builder">Builder or seller: an advert to sell</option>
              <option value="architect">Architect: a client presentation</option>
              <option value="homeowner">Homeowner: to share with family</option>
            </select>
          </label>
          <label className="field">
            Look
            <select value={copy.style ?? 'modern'} onChange={(event) => setCopy({ ...copy, style: event.target.value as Copy['style'] })}>
              <option value="modern">Modern</option>
              <option value="warm">Warm and natural</option>
              <option value="luxury">Luxury</option>
              <option value="minimal">Minimal</option>
            </select>
          </label>
          <Field label="Business or family name" value={copy.businessName} onChange={set('businessName')} maxLength={100} />
          <Field label="Location" value={copy.location} onChange={set('location')} maxLength={100} hint="Printed as you write it." />
          <Field label="Who are you trying to reach?" value={copy.targetBuyer} onChange={set('targetBuyer')} maxLength={200} hint="Such as first-time buyers, or a client family of five." />
          <Field label="What should this achieve?" value={copy.goal} onChange={set('goal')} maxLength={200} hint="Such as bookings for a site visit." />
        </div>
        <div className="toolbar" style={{ marginTop: 12 }}>
          <button className="button" type="button" disabled={drafting} onClick={() => void writeWords()}>
            {drafting ? 'Writing…' : 'Write the words with AI'}
          </button>
        </div>
        <h2 style={{ marginTop: 20 }}>Your details</h2>
        <p className="muted small">The assistant will never make up a price, contact details or a registration number, so add those here. Text that disagrees with the plan, such as the wrong number of bedrooms, is refused. The headline, address, price and contact also open the walkthrough for buyers, on its welcome screen (Tour tab, Share with buyers).</p>
        <div className="form-grid">
          <Field label="Headline" value={copy.headline} onChange={set('headline')} maxLength={120} />
          <Field label="Tagline" value={copy.tagline} onChange={set('tagline')} maxLength={200} />
          <label className="field wide">
            Description
            <textarea rows={2} value={copy.description ?? ''} maxLength={800} onChange={(event) => setCopy({ ...copy, description: event.target.value })} />
          </label>
          <label className="field wide">
            Highlights, one per line
            <textarea rows={3} value={(copy.highlights ?? []).join('\n')} onChange={(event) => setCopy({ ...copy, highlights: event.target.value.split('\n').slice(0, 6) })} />
          </label>
          <Field label="Call to action" value={copy.callToAction} onChange={set('callToAction')} maxLength={60} hint="Ends a video advert, such as Book a site visit. Left empty, one is suggested for who is advertising." />
          <Field label="Price" value={copy.price} onChange={set('price')} maxLength={60} />
          <Field label="Registration number" value={copy.registrationNo} onChange={set('registrationNo')} maxLength={80} hint={region === 'in' ? 'RERA projects in India must show this in adverts. Check the rules for your state.' : 'If your market requires one in adverts.'} />
          <Field label="Name" value={copy.contactName} onChange={set('contactName')} maxLength={100} />
          <Field label="Phone" type="tel" value={copy.phone} onChange={set('phone')} maxLength={40} />
          <Field label="Email" type="email" value={copy.email} onChange={set('email')} maxLength={120} />
          <Field label="Website" value={copy.website} onChange={set('website')} maxLength={120} />
          <label className="field">
            Language
            <select value={copy.language ?? 'en'} onChange={(event) => setCopy({ ...copy, language: event.target.value as Copy['language'] })}>
              <option value="en">English</option>
              <option value="hi">हिन्दी (Hindi)</option>
              <option value="mr">मराठी (Marathi)</option>
            </select>
            {copy.language && copy.language !== 'en' && <span className="muted small">Have a native speaker check the printed wording before a real campaign.</span>}
          </label>
          <label className="field">
            Brand colour
            <input type="color" value={copy.accent ?? '#1f6f5c'} onChange={(event) => setCopy({ ...copy, accent: event.target.value })} />
          </label>
          <label className="field">
            Logo
            <input type="file" accept="image/png,image/jpeg" onChange={(event) => onLogo(event.target.files?.[0])} />
            {copy.logoDataUrl && (
              <span className="logo-row">
                <img src={copy.logoDataUrl} alt="Your logo" />
                <button type="button" className="button quiet" onClick={() => setCopy(Object.fromEntries(Object.entries(copy).filter(([key]) => key !== 'logoDataUrl')))}>
                  Remove
                </button>
              </span>
            )}
          </label>
        </div>
        <div className="toolbar" style={{ marginTop: 12 }}>
          <button className="button primary">Save details</button>
          <span className="muted small" role="status">
            {note}
          </span>
        </div>
        {error && (
          <p className="notice bad" role="alert">
            {error}
          </p>
        )}
      </form>

      <Pictures project={project} pictures={pictures} canMake={available} onChange={saveThenRefresh} />

      <div className="export-grid">
        {FORMATS.map(([format, title, text]) => (
          <div className="card" key={format}>
            <h2>{title}</h2>
            <p className="muted small">{text}</p>
            <MakeButton project={project} path="marketing" body={{ format }} label="Create" prepare={save} onDone={saveThenRefresh} />
          </div>
        ))}
        {VIDEOS.map(([aspect, title, text]) => (
          <div className="card" key={aspect}>
            <h2>{title}</h2>
            <p className="muted small">{text} A walk through every room, with captions. Takes a few minutes.</p>
            <MakeButton project={project} path="video" body={{ aspect }} label="Record" slow prepare={save} onDone={saveThenRefresh} />
          </div>
        ))}
        {ADS.map(([templateId, aspect, title, text]) => (
          <div className="card" key={`${templateId} ${aspect}`}>
            <h2>{title}</h2>
            <p className="muted small">{text} A view from above under your headline, quick shots of the best rooms, the plan's facts, and your logo, call to action and contact details. Takes a few minutes.</p>
            <MakeButton project={project} path="video" body={{ aspect, templateId }} label="Record" slow prepare={save} onDone={saveThenRefresh} />
          </div>
        ))}
      </div>
      <p className="notice">
        Videos show the real-time 3D model, not photo-real footage. Every advert says how its pictures were made. Advertising rules vary by market, so check yours before publishing.
      </p>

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
    </div>
  );
}
