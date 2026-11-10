import { StrictMode, useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { api, ApiError, type Project, type Status } from './api.js';
import { useConfirm } from './confirm.js';
import { Landing } from './landing.js';
import { ProjectPage } from './project.js';
import { SharedPage } from './share.js';
import { ThemeSwitch } from './theme-switch.js';
import './styles.css';

const MIN_PASSWORD = 10;

/** One tiny shared route value: the URL path. */
function usePath(): [string, (to: string) => void] {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const onPop = () => setPath(location.pathname);
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);
  const go = useCallback((to: string) => {
    history.pushState(null, '', to);
    setPath(to);
    scrollTo(0, 0);
  }, []);
  return [path, go];
}

export function Brand({ go }: { go: (to: string) => void }) {
  return (
    <a
      className="brand"
      href="/"
      onClick={(event) => {
        event.preventDefault();
        go('/');
      }}
    >
      <svg viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="6" fill="var(--accent)" />
        <path d="M8 24V8h16v16M8 16h9m0-8v16" fill="none" stroke="var(--accent-ink)" strokeWidth="2.5" />
      </svg>
      OpenArch3D
    </a>
  );
}

function SignIn({ onDone, go, initial }: { onDone: (email: string) => void; go: (to: string) => void; initial: 'login' | 'signup' }) {
  const [mode, setMode] = useState<'login' | 'signup'>(initial);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const signup = mode === 'signup';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await api<{ email: string }>(signup ? '/signup' : '/login', { email, password });
      onDone(result.email);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="auth">
      <div className="auth-theme">
        <Brand go={go} />
        <span className="spacer" />
        <ThemeSwitch />
      </div>
      <form className="auth-card" onSubmit={submit}>
        <h1>{signup ? 'Create your account' : 'Welcome back'}</h1>
        <p className="muted">Turn a written requirement into a floor plan, documents and a walkthrough. Your projects are saved to your account.</p>
        <label className="field">
          Email
          <input type="email" name="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="field">
          Password
          <input
            type="password"
            name="password"
            autoComplete={signup ? 'new-password' : 'current-password'}
            required
            minLength={signup ? MIN_PASSWORD : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          {signup && <span className="muted small">At least {MIN_PASSWORD} characters.</span>}
        </label>
        {error && (
          <p className="notice bad" role="alert">
            {error}
          </p>
        )}
        <button className="button primary" disabled={busy}>
          {busy ? 'One moment…' : signup ? 'Create account' : 'Sign in'}
        </button>
        <button type="button" className="button quiet" onClick={() => setMode(signup ? 'login' : 'signup')}>
          {signup ? 'I already have an account' : 'Create a new account'}
        </button>
      </form>
    </main>
  );
}

const EXAMPLES = [
  'A 2-bedroom apartment of about 90 m², with an en-suite for the main bedroom.',
  'A 1,200 sq ft home with 3 bedrooms and a study.',
  'A small office of 120 m² with reception, a meeting room and an open workspace.',
];

function Home({ go, email, status, onSignOut }: { go: (to: string) => void; email: string; status: Status; onSignOut: () => void }) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [text, setText] = useState('');
  const [region, setRegion] = useState(() => localStorage.getItem('region') ?? 'generic');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, confirmDialog] = useConfirm();

  const signOut = async () => {
    if (await confirm({ title: 'Sign out?', message: `You will need your password to sign in to ${email} again. Your projects stay saved.`, action: 'Sign out' })) onSignOut();
  };

  useEffect(() => {
    api<{ projects: Project[] }>('/projects')
      .then((result) => setProjects(result.projects))
      .catch((failure: Error) => setError(failure.message));
  }, []);

  const start = async (event: FormEvent) => {
    event.preventDefault();
    const brief = text.trim();
    if (!brief) return;
    setBusy(true);
    try {
      localStorage.setItem('region', region);
      const title = brief.length > 70 ? `${brief.slice(0, 67)}…` : brief;
      const { project } = await api<{ project: Project }>('/projects', { title, region });
      sessionStorage.setItem(`pending:${project.id}`, brief);
      go(`/s/${project.id}/plan`);
    } catch (failure) {
      setError((failure as Error).message);
      setBusy(false);
    }
  };

  const regionLabel = (id: string) => status.regions.find((r) => r.id === id)?.label ?? id;

  /** Open a spec file made elsewhere, such as one of the examples, as a new project. */
  const importSpec = async (file: File) => {
    setError('');
    let spec: unknown;
    try {
      spec = JSON.parse(await file.text());
    } catch {
      setError(`${file.name} is not a JSON file.`);
      return;
    }
    setBusy(true);
    try {
      const title = file.name.replace(/\.json$/i, '').replace(/^spec$/i, '');
      const { project } = await api<{ project: Project }>('/projects/import', { spec, region, ...(title ? { title } : {}) });
      go(`/s/${project.id}/plan`);
    } catch (failure) {
      const hint = failure instanceof ApiError && failure.hint ? ` ${failure.hint}` : '';
      setError(`${(failure as Error).message}${hint}`);
      setBusy(false);
    }
  };

  return (
    <>
      <header className="topbar">
        <Brand go={go} />
        <span className="spacer" />
        <span className="muted small topbar-text topbar-email">{email}</span>
        <ThemeSwitch />
        <button className="button quiet" onClick={() => void signOut()}>
          Sign out
        </button>
        {confirmDialog}
      </header>
      <main className="home">
        <h1>Describe the building you want.</h1>
        <p className="lede">The assistant picks the right tools to draw a checked floor plan, then builds the documents, a 3D model and a walkthrough from it.</p>
        {!status.llmConfigured && (
          <p className="notice" role="status" style={{ marginTop: 16 }}>
            The AI assistant is not connected, so new requirements cannot be read yet. Set <code>OPENARCH3D_LLM_BASE_URL</code> and restart the server.
          </p>
        )}
        <form className="composer-card" onSubmit={start}>
          <label htmlFor="brief" className="muted small">
            Your requirement
          </label>
          <textarea
            id="brief"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) start(e);
            }}
            placeholder="How many rooms, what size, and anything else that matters to you…"
          />
          <div className="composer-row">
            <label className="muted small" htmlFor="region">
              Region
            </label>
            <select id="region" className="plain" value={region} onChange={(e) => setRegion(e.target.value)}>
              {status.regions.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label} ({r.currency})
                </option>
              ))}
            </select>
            <span className="spacer" />
            <button className="button primary" disabled={busy || !text.trim()}>
              {busy ? 'Starting…' : 'Design it'}
            </button>
          </div>
        </form>
        <div className="examples" aria-label="Examples">
          {EXAMPLES.map((example) => (
            <button key={example} type="button" className="chip" onClick={() => setText(example)}>
              {example}
            </button>
          ))}
        </div>

        <div className="section-row">
          <h2 className="section-title">Your projects</h2>
          <span className="spacer" />
          <label className={`button quiet${busy ? ' disabled' : ''}`} title="Open a spec.json file, such as one of the examples, as a new project">
            Import spec
            <input
              type="file"
              accept=".json,application/json"
              hidden
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void importSpec(file);
              }}
            />
          </label>
        </div>
        {error && (
          <p className="notice bad" role="alert">
            {error}
          </p>
        )}
        {projects === null && !error && <p className="muted">Loading…</p>}
        {projects?.length === 0 && <p className="empty">Nothing here yet. Describe a building above to start your first project.</p>}
        {projects && projects.length > 0 && (
          <div className="project-grid">
            {projects.map((project) => (
              <a
                key={project.id}
                className="project-card"
                href={`/s/${project.id}/plan`}
                onClick={(event) => {
                  event.preventDefault();
                  go(`/s/${project.id}/plan`);
                }}
              >
                <strong>{project.title}</strong>
                <span className="muted small">
                  {regionLabel(project.region)} · {project.specId ? 'Plan ready' : 'No plan yet'} · {new Date(project.updatedAt).toLocaleDateString()}
                </span>
              </a>
            ))}
          </div>
        )}
      </main>
    </>
  );
}

function App() {
  const [path, go] = usePath();
  const [email, setEmail] = useState<string | null | undefined>(undefined);
  const [status, setStatus] = useState<Status | null>(null);

  useEffect(() => {
    api<Status>('/status').then(setStatus).catch(() => setStatus({ llmConfigured: false, regions: [] }));
    api<{ email: string }>('/me')
      .then((me) => setEmail(me.email))
      .catch((failure) => {
        if (failure instanceof ApiError && failure.status === 401) setEmail(null);
        else setEmail(null);
      });
  }, []);

  const signOut = async () => {
    await api('/logout', {});
    setEmail(null);
    go('/');
  };

  // A shared project opens for anyone with the link, signed in or not.
  const shared = /^\/shared\/([^/]+)/.exec(path);
  if (shared) return <SharedPage token={shared[1]!} go={go} />;

  let page: ReactNode;
  if (email === undefined || !status) page = <div className="placeholder">Loading…</div>;
  else if (email === null) {
    // The homepage is for visitors. A deep link, such as to a project, asks them to sign in instead.
    const signedIn = (address: string) => {
      setEmail(address);
      if (path === '/login' || path === '/signup') go('/');
    };
    page = path === '/' ? <Landing go={go} brand={<Brand go={go} />} /> : <SignIn key={path} onDone={signedIn} go={go} initial={path === '/login' ? 'login' : 'signup'} />;
  }
  else {
    const match = /^\/s\/([^/]+)(?:\/([^/]+))?/.exec(path);
    page = match ? <ProjectPage key={match[1]} id={match[1]!} tab={match[2] ?? 'plan'} go={go} status={status} /> : <Home go={go} email={email} status={status} onSignOut={signOut} />;
  }
  return page;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
