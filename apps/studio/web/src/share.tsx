import { useEffect, useState } from 'react';
import { api, type Project } from './api.js';
import { useConfirm } from './confirm.js';
import { Brand } from './main.js';
import { ThemeSwitch } from './theme-switch.js';

const SQFT_PER_M2 = 10.7639;

/** In the Exports tab: make, copy and withdraw a read-only link for an architect or builder. */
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

/** What the professional sees. Read only, with no way into the owner's account. */
export function SharedPage({ token, go }: { token: string; go: (to: string) => void }) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const [level, setLevel] = useState(0);
  const [tourOpen, setTourOpen] = useState(false);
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
        {tourOpen && <iframe className="shared-tour" title="Walkthrough" src={data.tourUrl} sandbox="allow-scripts allow-pointer-lock" />}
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
