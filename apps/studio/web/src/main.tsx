import { StrictMode, useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { api, ApiError, type Project, type Status } from './api.js';
import { useConfirm } from './confirm.js';
import { Landing } from './landing.js';
import { ProjectPage } from './project.js';
import { BuyerPage, SharedPage } from './share.js';
import { ThemeSwitch } from './theme-switch.js';
import { ModelPicker } from './models.js';
import { StartBox, type StartRequest } from './start.js';
import './styles.css';
import './studio-f197.css';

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

function Home({ go, email, status, onSignOut }: { go: (to: string) => void; email: string; status: Status; onSignOut: () => void }) {
  const [projects, setProjects] = useState<Project[] | null>(null);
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

  /** Make the project, then either build it part by part or talk it through in the chat first. */
  const begin = async (brief: string, then: (project: Project) => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      localStorage.setItem('region', region);
      const first = brief.split('\n')[0]!.trim();
      const title = first.length > 70 ? `${first.slice(0, 67)}…` : first || 'New project';
      const { project } = await api<{ project: Project }>('/projects', { title, region });
      await then(project);
    } catch (failure) {
      setError((failure as Error).message);
      setBusy(false);
    }
  };
  const build = (request: StartRequest) =>
    begin(request.brief, async (project) => {
      await api(`/projects/${project.id}/build`, request);
      go(`/s/${project.id}/design`);
    });
  const talk = (brief: string) =>
    begin(brief, async (project) => {
      sessionStorage.setItem(`pending:${project.id}`, brief);
      go(`/s/${project.id}/plan`);
    });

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
        <ModelPicker />
        <a className="button quiet" href="/world/" title="An endless open world: a city with mountains and sea round it, to walk, fly, drive and build in. Open a project in it from its Tour tab.">
          World
        </a>
        <span className="muted small topbar-text topbar-email">{email}</span>
        <ThemeSwitch />
        <button className="button quiet" onClick={() => void signOut()}>
          Sign out
        </button>
        {confirmDialog}
      </header>
      <main className="home">
        <p className="eyebrow">From one room to a whole city</p>
        <h1>What would you like to build?</h1>
        <p className="lede">Describe it in your words, add pictures you like, and it is laid out, designed part by part in that style, and ready as a plan, a 3D model, a walkthrough, a video and marketing.</p>
        {!status.llmConfigured && (
          <p className="notice" role="status" style={{ marginTop: 16 }}>
            The AI assistant is not connected, so new requirements cannot be read yet. Set <code>OPENARCH3D_LLM_BASE_URL</code> and restart the server.
          </p>
        )}
        <StartBox busy={busy} onStart={(request) => void build(request)} secondary={{ label: 'Talk it through first', onClick: (brief) => void talk(brief) }} />
        <div className="composer-row region-row">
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
          <span className="muted small">Sets units, rough costs and building rules.</span>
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
        {projects?.length === 0 && <p className="empty">Nothing here yet. Describe anything above to start your first project.</p>}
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
  // F-191: a buyer's link opens the walkthrough alone.
  const buyer = /^\/view\/([^/]+)/.exec(path);
  if (buyer) return <BuyerPage token={buyer[1]!} />;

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
  return (
    <>
      {status?.version && <UpdateNotice version={status.version} />}
      {page}
    </>
  );
}

/**
 * A tab left open while the studio is updated keeps running the old page, with its old 3D and tools.
 * It asks every minute, and when the tab comes back into view, and offers a reload once it changes.
 */
function UpdateNotice({ version }: { version: string }) {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      api<Status>('/status')
        .then((now) => now.version && now.version !== version && setStale(true))
        .catch(() => undefined);
    };
    const timer = setInterval(check, 60_000);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [version]);
  if (!stale) return null;
  return (
    <div className="notice update-notice" role="status">
      The studio has been updated. Reload to use the new version; your work is saved.
      <button className="button primary" onClick={() => location.reload()}>
        Reload
      </button>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
