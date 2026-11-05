import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type Project } from './api.js';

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
  language?: 'en' | 'hi' | 'mr';
  accent?: string;
  logoDataUrl?: string;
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
] as const;
const VIDEOS = [
  ['16:9', 'Wide video', 'For YouTube and websites.'],
  ['9:16', 'Tall video', 'For Reels, Shorts and Stories.'],
  ['1:1', 'Square video', 'For feeds.'],
] as const;
const NAMES: Record<string, string> = { flyer: 'Flyer', brochure: 'Brochure', 'social-square': 'Square post', 'social-story': 'Story', '16:9': 'Wide video', '9:16': 'Tall video', '1:1': 'Square video' };
const MAX_LOGO_BYTES = 2_000_000;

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

  return (
    <div className="stack">
      {!available && (
        <p className="notice" role="status">
          Videos and marketing files need Google Chrome on the server, and it was not found. Set CHROME_PATH and restart.
        </p>
      )}
      <form className="card" onSubmit={submit}>
        <h2>Your details</h2>
        <p className="muted small">The assistant can write the headline and highlights if you ask it to in the chat. It will never make up a price, contact details or a registration number, so add those here.</p>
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
      </div>
      <p className="notice">
        Pictures and videos show the real-time 3D model, not photo-real renders, and are labelled as an artist's impression. Advertising rules vary by market, so check yours before publishing.
      </p>

      {outputs.length > 0 && (
        <div className="card">
          <h2>Made so far</h2>
          <div className="outputs">
            {outputs.map((output) => (
              <div className="output" key={output.id}>
                {output.kind === 'video' ? (
                  <video src={output.url} controls preload="metadata" className="output-media" aria-label={NAMES[output.format] ?? output.format} />
                ) : output.format.startsWith('social') ? (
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
