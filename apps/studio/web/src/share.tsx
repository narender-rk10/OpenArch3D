import { useEffect, useRef, useState } from 'react';
import { api, type Project } from './api.js';
import { askAssistant } from './ask.js';
import { useConfirm } from './confirm.js';
import { Brand } from './main.js';
import { ThemeSwitch } from './theme-switch.js';
import { answerTourSounds } from './tour-sounds.js';
import { answerTourVoice } from './voice-input.js';

const SQFT_PER_M2 = 10.7639;

/** On the Export page: make, copy and withdraw a read-only link for an architect or builder. */
export function ShareCard({ project }: { project: Project }) {
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const [confirm, confirmDialog] = useConfirm();
  useEffect(() => {
    api(`/projects/${project.id}/share`)
      .then((result) => setExpiresAt(result.share?.expiresAt ?? null))
      .catch((failure: Error) => setError(failure.message));
  }, [project.id]);

  const make = async () => {
    setError('');
    try {
      const result = await api(`/projects/${project.id}/share`, {});
      setExpiresAt(result.expiresAt);
      setLink(`${location.origin}${result.path}`);
    } catch (failure) {
      setError((failure as Error).message);
    }
  };
  const withdraw = async () => {
    const yes = await confirm({ title: 'Withdraw the share link?', message: 'The link stops working at once for everyone you sent it to. You can make a new link later, but you will have to send it again.', action: 'Withdraw link', danger: true });
    if (!yes) return;
    setError('');
    try {
      await api(`/projects/${project.id}/share`, undefined, 'DELETE');
      setExpiresAt(null);
      setLink('');
    } catch (failure) {
      setError((failure as Error).message);
    }
  };

  return (
    <div className="card">
      {confirmDialog}
      <h2>Share with an architect or builder</h2>
      <p className="muted small">A private link to view the plans and walkthrough, and download the drawings, with no account. It does not show your chat or marketing details. A licensed professional must review any plan before construction.</p>
      {link && (
        <label className="field">
          Anyone with this link can view the project
          <input readOnly value={link} onFocus={(event) => event.target.select()} />
        </label>
      )}
      <div className="toolbar" style={{ marginTop: 8 }}>
        {link && (
          <button className="button primary" onClick={() => void navigator.clipboard?.writeText(link)}>
            Copy link
          </button>
        )}
        <button className={`button ${link ? '' : 'primary'}`} onClick={make}>
          {expiresAt ? 'Make a new link' : 'Create a link'}
        </button>
        {expiresAt && (
          <button className="button quiet" onClick={withdraw}>
            Withdraw link
          </button>
        )}
      </div>
      {expiresAt && (
        <p className="muted small" style={{ marginTop: 8 }}>
          {link ? 'A new link replaces the old one.' : 'A link is active. For safety it can only be shown once, so make a new one to copy it again.'} It expires on {new Date(expiresAt).toLocaleDateString()}.
        </p>
      )}
      {error && (
        <p className="notice bad" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * F-191: the link for buyers, beside the walkthrough: make it, copy it, try it, withdraw it. It shows
 * the latest saved design, with the name, address, price and contact kept as the selling details.
 */
export function BuyerLinkCard({ project, onClose }: { project: Project; onClose: () => void }) {
  const [state, setState] = useState<{ expiresAt: string | null; listing: Record<string, string> } | null>(null);
  const [link, setLink] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [confirm, confirmDialog] = useConfirm();
  useEffect(() => {
    api<{ share: { expiresAt: string } | null; listing: Record<string, string> }>(`/projects/${project.id}/buyer-link`)
      .then((result) => setState({ expiresAt: result.share?.expiresAt ?? null, listing: result.listing }))
      .catch((failure: Error) => setError(failure.message));
  }, [project.id]);
  const make = async () => {
    setError('');
    try {
      const result = await api<{ path: string; expiresAt: string }>(`/projects/${project.id}/buyer-link`, {});
      setState((was) => ({ listing: was?.listing ?? {}, expiresAt: result.expiresAt }));
      setLink(`${location.origin}${result.path}`);
    } catch (failure) {
      setError((failure as Error).message);
    }
  };
  const withdraw = async () => {
    const yes = await confirm({ title: 'Withdraw the buyer link?', message: 'The walkthrough stops opening for everyone you sent it to. You can make a new link later.', action: 'Withdraw link', danger: true });
    if (!yes) return;
    try {
      await api(`/projects/${project.id}/buyer-link`, undefined, 'DELETE');
      setState((was) => ({ listing: was?.listing ?? {}, expiresAt: null }));
      setLink('');
    } catch (failure) {
      setError((failure as Error).message);
    }
  };
  const listing = state?.listing ?? {};
  const missing = [!listing.location && 'address', !listing.price && 'price', !(listing.phone || listing.email) && 'phone or email'].filter(Boolean) as string[];
  const missingText = missing.length > 1 ? `${missing.slice(0, -1).join(', ')} or ${missing.at(-1)}` : missing[0];
  return (
    <div className="card buyer-card" role="dialog" aria-label="Share with buyers">
      {confirmDialog}
      <h2>Share with buyers</h2>
      <p className="muted small">
        A link that opens the walkthrough on a phone or computer, with no account: a welcome screen with {listing.headline ? `"${listing.headline}"` : 'the project name'}, then the tour of every room, styles and the view from above. It always shows your latest saved design.
      </p>
      {state && missing.length > 0 && (
        <p className="notice small">
          The welcome screen has no {missingText} yet.{' '}
          <button className="link-button" onClick={() => askAssistant('For the adverts and the buyers’ link: ')}>
            Tell the assistant
          </button>
        </p>
      )}
      {link && (
        <label className="field">
          Send this link to buyers
          <input readOnly value={link} onFocus={(event) => event.target.select()} />
        </label>
      )}
      <div className="toolbar" style={{ marginTop: 8 }}>
        {link && (
          <button
            className="button primary"
            onClick={() => {
              void navigator.clipboard?.writeText(link);
              setCopied(true);
            }}
          >
            {copied ? 'Copied' : 'Copy link'}
          </button>
        )}
        {link && (
          <a className="button" href={link} target="_blank" rel="noopener noreferrer">
            Open it as a buyer
          </a>
        )}
        <button className={`button ${link ? '' : 'primary'}`} onClick={() => void make()}>
          {state?.expiresAt ? 'Make a new link' : 'Create the link'}
        </button>
        {state?.expiresAt && (
          <button className="button quiet" onClick={() => void withdraw()}>
            Withdraw link
          </button>
        )}
        <button className="button quiet" onClick={onClose}>
          Close
        </button>
      </div>
      {state?.expiresAt && (
        <p className="muted small" style={{ marginTop: 8 }}>
          {link ? 'A new link replaces the old one.' : 'A link is active. For safety it is shown only once: make a new one to copy it again.'} It expires on {new Date(state.expiresAt).toLocaleDateString()}.
        </p>
      )}
      {error && (
        <p className="notice bad" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** F-191: what a buyer's link opens: the walkthrough, the whole screen, and nothing of the studio. */
export function BuyerPage({ token }: { token: string }) {
  const [view, setView] = useState<{ title: string; tourUrl: string } | null>(null);
  const [error, setError] = useState('');
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => void (answerTourSounds(event, frame.current?.contentWindow) || answerTourVoice(event, frame.current?.contentWindow));
    addEventListener('message', onMessage);
    return () => removeEventListener('message', onMessage);
  }, []);
  useEffect(() => {
    api<{ title: string; tourUrl: string }>(`/view/${token}`)
      .then((result) => {
        setView(result);
        document.title = result.title;
      })
      .catch((failure: Error) => setError(failure.message));
  }, [token]);
  if (error) return <div className="placeholder">{error}</div>;
  if (!view) return <div className="placeholder">Preparing the walkthrough… the first visit can take a minute.</div>;
  const url = `${view.tourUrl}${view.tourUrl.includes('?') ? '&' : '?'}buyer=1`;
  return (
    <iframe
      ref={frame}
      className="buyer-tour"
      title={view.title}
      src={url}
      sandbox="allow-scripts allow-pointer-lock allow-popups allow-popups-to-escape-sandbox"
      allow="fullscreen; microphone"
      allowFullScreen
      onLoad={() => frame.current?.focus()}
    />
  );
}

/** What the professional sees. Read only, with no way into the owner's account. */
export function SharedPage({ token, go }: { token: string; go: (to: string) => void }) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const [level, setLevel] = useState(0);
  const [tourOpen, setTourOpen] = useState(false);
  const tourFrame = useRef<HTMLIFrameElement>(null);
  // F-182: the walkthrough asks this page for its sounds.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => void (answerTourSounds(event, tourFrame.current?.contentWindow) || answerTourVoice(event, tourFrame.current?.contentWindow));
    addEventListener('message', onMessage);
    return () => removeEventListener('message', onMessage);
  }, []);
  useEffect(() => {
    api(`/shared/${token}`)
      .then(setData)
      .catch((failure: Error) => setError(failure.message));
  }, [token]);

  if (error) return <div className="placeholder">{error}</div>;
  if (!data) return <div className="placeholder">Preparing the project…</div>;
  const current = data.levels[level] ?? data.levels[0];
  const rows = data.schedule[level] ?? data.schedule[0];
  return (
    <>
      <header className="topbar">
        <Brand go={go} />
        <span className="muted small topbar-text">Shared project, view only</span>
        <span className="spacer" />
        <ThemeSwitch />
      </header>
      <main className="shared">
        <h1>{data.title}</h1>
        <p className="notice">This is an early design proposal to review. Rule checks and areas are not an approval. It expires on {new Date(data.expiresAt).toLocaleDateString()}.</p>
        <div className="toolbar">
          {data.drawingUrl && (
            <a className="button primary" href={data.drawingUrl} target="_blank" rel="noreferrer">
              Drawing set (PDF)
            </a>
          )}
          {data.specUrl && (
            <a className="button" href={data.specUrl} target="_blank" rel="noreferrer">
              Schedules (PDF)
            </a>
          )}
          {data.levels.map((item: any) => (
            <a key={item.levelId} className="button" href={item.dxfUrl}>
              CAD: {item.levelId}
            </a>
          ))}
          {data.tourUrl && (
            <button className="button" onClick={() => setTourOpen(!tourOpen)}>
              {tourOpen ? 'Hide walkthrough' : 'Walk through it'}
            </button>
          )}
        </div>
        {tourOpen && <iframe ref={tourFrame} className="shared-tour" title="Walkthrough" src={data.tourUrl} sandbox="allow-scripts allow-pointer-lock" />}
        {data.levels.length > 1 && (
          <div className="toolbar" role="group" aria-label="Level">
            {data.levels.map((item: any, i: number) => (
              <button key={item.levelId} className={`button ${i === level ? 'primary' : ''}`} onClick={() => setLevel(i)}>
                {item.levelId}
              </button>
            ))}
          </div>
        )}
        <img className="drawing" src={`${current.svgUrl}#svgView(viewBox(${current.viewBox.join(',')}))`} alt={`Floor plan of level ${current.levelId}`} />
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
            </table>
          </div>
        </div>
        {data.warnings.length > 0 && (
          <div className="card">
            <h2>Points to review</h2>
            <ul className="issues">
              {data.warnings.map((warning: string) => (
                <li key={warning} className="warning">
                  {warning}
                </li>
              ))}
            </ul>
          </div>
        )}
      </main>
    </>
  );
}
