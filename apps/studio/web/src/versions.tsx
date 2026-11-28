import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type Project } from './api.js';
import { useConfirm } from './confirm.js';

/** F-178: one saved state of a project. */
export interface VersionInfo {
  version: number;
  at: string;
  label: string;
  /** F-187: a name someone gave it; named versions are kept for good. */
  name?: string;
}

interface Comparison {
  changes: string[];
  counts: { what: string; from: number; to: number }[];
  drawings: { from: string | null; to: string | null };
}

const svgSrc = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

/** F-187: two versions side by side, with what changed between them and the numbers before and after. */
function CompareDialog({ project, from, to, onClose, onRestore }: { project: Project; from: VersionInfo; to: VersionInfo; onClose: () => void; onRestore: (v: VersionInfo) => void }) {
  const [result, setResult] = useState<Comparison | { error: string } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
    let live = true;
    api<Comparison>(`/projects/${project.id}/versions/compare?from=${from.version}&to=${to.version}`)
      .then((answer) => live && setResult(answer))
      .catch((error: Error) => live && setResult({ error: error.message }));
    return () => {
      live = false;
    };
  }, [project.id, from.version, to.version]);
  const title = (v: VersionInfo) => v.name ?? v.label;
  return (
    <dialog
      ref={dialog}
      className="compare"
      aria-labelledby="compare-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      <header className="compare-head">
        <h2 id="compare-title">
          Version {from.version} and version {to.version}
        </h2>
        <button className="button quiet" onClick={onClose} aria-label="Close">
          ×
        </button>
      </header>
      {!result && <p className="muted">Comparing…</p>}
      {result && 'error' in result && (
        <p className="bad-text" role="alert">
          {result.error}
        </p>
      )}
      {result && 'changes' in result && (
        <>
          <div className="compare-sides">
            {(
              [
                [from, result.drawings.from],
                [to, result.drawings.to],
              ] as const
            ).map(([v, drawing]) => (
              <figure key={v.version} className="compare-side">
                <figcaption>
                  <strong>{title(v)}</strong>
                  <span className="small muted">
                    Version {v.version} · {when(v.at)}
                  </span>
                </figcaption>
                {drawing ? <img src={svgSrc(drawing)} alt={`Plan of version ${v.version}`} /> : <p className="small muted">No drawing for this version.</p>}
                <button className="button small-button" onClick={() => onRestore(v)}>
                  Go back to this one
                </button>
              </figure>
            ))}
          </div>
          <table className="compare-counts">
            <thead>
              <tr>
                <th scope="col">In the project</th>
                <th scope="col">Version {from.version}</th>
                <th scope="col">Version {to.version}</th>
              </tr>
            </thead>
            <tbody>
              {result.counts
                .filter((c) => c.from > 0 || c.to > 0)
                .map((c) => (
                  <tr key={c.what} className={c.from !== c.to ? 'changed' : ''}>
                    <th scope="row">{c.what}</th>
                    <td>{c.from}</td>
                    <td>{c.to}</td>
                  </tr>
                ))}
            </tbody>
          </table>
          <h3 className="compare-sub">What changed</h3>
          <ul className="compare-changes">
            {result.changes.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </>
      )}
    </dialog>
  );
}

const when = (iso: string) => {
  const at = new Date(iso);
  const today = new Date().toDateString() === at.toDateString();
  return today ? at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : at.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

/** Go back to a version, after asking. Resolves to whether it was done. */
function useRestore(project: Project, onChanged: () => void) {
  const [confirm, dialog] = useConfirm();
  const [error, setError] = useState('');
  const restore = useCallback(
    async (target: VersionInfo, title: string) => {
      const yes = await confirm({
        title,
        message: `The project goes back to version ${target.version} (${target.label.toLowerCase()}, ${when(target.at)}). Nothing is lost: today's state stays in the list, so you can come back to it.`,
        action: 'Go back',
      });
      if (!yes) return false;
      setError('');
      try {
        await api(`/projects/${project.id}/versions/${target.version}/restore`, {});
        onChanged();
        return true;
      } catch (failure) {
        setError((failure as Error).message);
        return false;
      }
    },
    [confirm, onChanged, project.id],
  );
  return { restore, dialog, error };
}

/**
 * F-178: the saved versions of a project, newest first, from the top bar. Any of them can be gone
 * back to; going back is saved as a new version, so it can itself be undone.
 */
export function VersionsMenu({ project, version, onChanged }: { project: Project; version: number; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [versions, setVersions] = useState<VersionInfo[] | null>(null);
  const { restore, dialog, error } = useRestore(project, onChanged);
  const box = useRef<HTMLDivElement>(null);
  /** F-187: the version being named, and the two picked to compare. */
  const [naming, setNaming] = useState<{ version: number; name: string } | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [comparing, setComparing] = useState<[VersionInfo, VersionInfo] | null>(null);
  const [nameError, setNameError] = useState('');
  const saveName = async () => {
    if (!naming) return;
    try {
      const result = await api<{ versions: VersionInfo[] }>(`/projects/${project.id}/versions/${naming.version}/name`, { name: naming.name });
      setVersions(result.versions);
      setNaming(null);
      setNameError('');
    } catch (failure) {
      setNameError((failure as Error).message);
    }
  };
  const toggle = (version: number) => setPicked((now) => (now.includes(version) ? now.filter((v) => v !== version) : [...now.slice(-1), version]));

  useEffect(() => {
    if (!open) return;
    let live = true;
    api<{ versions: VersionInfo[] }>(`/projects/${project.id}/versions`)
      .then((result) => live && setVersions(result.versions))
      .catch(() => live && setVersions([]));
    return () => {
      live = false;
    };
  }, [open, project.id, version]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      // The comparison is its own window over the page: closing it leaves the list open.
      if (document.querySelector('dialog.compare[open]')) return;
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  if (!project.specId) return null;
  return (
    <div className="versions" ref={box}>
      <button className="button quiet" aria-expanded={open} onClick={() => setOpen((o) => !o)} title="Every saved change to this project. Go back to any of them.">
        Versions
      </button>
      {open && (
        <div className="versions-menu" role="dialog" aria-label="Versions">
          <p className="versions-head">Versions</p>
          {versions === null && <p className="small muted">Loading…</p>}
          {versions?.length === 0 && <p className="small muted">No versions yet. Each change you make from now on is kept here.</p>}
          <ol className="versions-list">
            {versions?.map((v, i) => (
              <li key={v.version}>
                <input type="checkbox" aria-label={`Pick version ${v.version} to compare`} checked={picked.includes(v.version)} onChange={() => toggle(v.version)} />
                <span className="versions-label">
                  {naming?.version === v.version ? (
                    <form
                      className="versions-name"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void saveName();
                      }}
                    >
                      <input aria-label={`Name for version ${v.version}`} autoFocus maxLength={60} value={naming.name} placeholder="Such as Client review" onChange={(event) => setNaming({ version: v.version, name: event.target.value })} />
                      <button className="button small-button primary">Save</button>
                    </form>
                  ) : (
                    <strong>
                      {v.name ? <span className="versions-tag">{v.name}</span> : null}
                      {v.name ? ' ' : ''}
                      <span className={v.name ? 'small muted' : ''}>{v.label}</span>
                    </strong>
                  )}
                  <span className="small muted">
                    Version {v.version} · {when(v.at)}
                    {naming?.version !== v.version && (
                      <>
                        {' · '}
                        <button className="link-button" onClick={() => setNaming({ version: v.version, name: v.name ?? '' })}>
                          {v.name ? 'Rename' : 'Name it'}
                        </button>
                      </>
                    )}
                  </span>
                </span>
                {i === 0 ? (
                  <span className="pill">Current</span>
                ) : (
                  <button className="button quiet small-button" onClick={() => void restore(v, `Go back to version ${v.version}?`).then((done) => done && setOpen(false))}>
                    Go back
                  </button>
                )}
              </li>
            ))}
          </ol>
          {(error || nameError) && (
            <p className="small bad-text" role="alert">
              {error || nameError}
            </p>
          )}
          <button
            className="button small-button"
            disabled={picked.length !== 2}
            onClick={() => {
              const [a, b] = [...picked].sort((x, y) => x - y).map((n) => versions!.find((v) => v.version === n)!);
              setComparing([a!, b!]);
            }}
          >
            {picked.length === 2 ? `Compare version ${Math.min(...picked)} and ${Math.max(...picked)}` : 'Tick two to compare them'}
          </button>
          <p className="small muted">The last 50 are kept, and every named one. You can also ask in chat, such as “undo that”, “name this Client review” or “what changed since version 3?”.</p>
        </div>
      )}
      {comparing && (
        <CompareDialog
          project={project}
          from={comparing[0]}
          to={comparing[1]}
          onClose={() => setComparing(null)}
          onRestore={(v) => {
            setComparing(null);
            void restore(v, `Go back to version ${v.version}?`).then((done) => done && setOpen(false));
          }}
        />
      )}
      {dialog}
    </div>
  );
}

/** F-178: one click back to the version before the newest, for the 3D view's own tools. */
export function UndoButton({ project, version, onChanged }: { project: Project; version: number; onChanged: () => void }) {
  const [previous, setPrevious] = useState<VersionInfo | null>(null);
  const { restore, dialog, error } = useRestore(project, onChanged);
  useEffect(() => {
    let live = true;
    api<{ versions: VersionInfo[] }>(`/projects/${project.id}/versions`)
      .then((result) => live && setPrevious(result.versions[1] ?? null))
      .catch(() => live && setPrevious(null));
    return () => {
      live = false;
    };
  }, [project.id, version]);
  if (!previous) return null;
  return (
    <>
      <button className="viewer-button" onClick={() => void restore(previous, 'Undo the last change?')} title={`Go back to version ${previous.version}: ${previous.label}`}>
        Undo
      </button>
      {error && (
        <span className="viewer-error small" role="alert">
          {error}
        </span>
      )}
      {dialog}
    </>
  );
}
