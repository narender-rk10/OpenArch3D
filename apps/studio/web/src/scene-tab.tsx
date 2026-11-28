/**
 * F-188: a scene the assistant writes in three.js. Describe it and it is written, checked, pictured
 * and improved before it is kept; or change its code by hand and run it. Every run that passes is
 * saved as a version. Walk it in the Tour tab.
 */
import { useEffect, useState } from 'react';
import { api, type Project } from './api.js';

interface SceneInfo {
  scene: { prompt: string; code: string; animated: boolean } | null;
  /** The project is a plan of buildings, which a scene does not replace. */
  planned?: boolean;
}

interface SceneAnswer {
  shotUrls: string[];
  stats: { triangles: number; meshes: number; lights: number; animated: boolean };
  rounds: number;
  review?: { score: number; fixes: string[] };
  notes: string[];
}

export function SceneTab({ project, version, onChanged, onProject, go }: { project: Project; version: number; onChanged: () => void; onProject: () => void; go: (path: string) => void }) {
  const [info, setInfo] = useState<SceneInfo | null>(null);
  const [prompt, setPrompt] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'' | 'writing' | 'running'>('');
  const [answer, setAnswer] = useState<SceneAnswer | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    api<SceneInfo & { shotUrls?: string[]; stats?: SceneAnswer['stats'] }>(`/projects/${project.id}/scene-code`)
      .then((result) => {
        if (!live) return;
        setInfo(result);
        setCode(result.scene?.code ?? '');
        if (result.shotUrls && result.stats) setAnswer({ shotUrls: result.shotUrls, stats: result.stats, rounds: 0, notes: [] });
      })
      .catch((failure: Error) => live && setError(failure.message));
    return () => {
      live = false;
    };
  }, [project.id, version]);

  const send = async (body: { prompt: string; code?: string }, what: 'writing' | 'running') => {
    setBusy(what);
    setError('');
    try {
      const result = await api<SceneAnswer>(`/projects/${project.id}/scene-code`, body);
      setAnswer(result);
      setPrompt('');
      onProject();
      onChanged();
    } catch (failure) {
      const problem = failure as Error & { hint?: string };
      setError(`${problem.message}${problem.hint ? ` ${problem.hint}` : ''}`);
    } finally {
      setBusy('');
    }
  };

  if (!info && !error) return <div className="placeholder">Loading…</div>;
  if (info?.planned) {
    return (
      <div className="placeholder">
        <p>This project is a plan of buildings, drawn from its rooms. A written scene is a project of its own: start a new project and describe the scene, here or in the chat.</p>
      </div>
    );
  }
  const scene = info?.scene ?? null;
  return (
    <div className="scene-tab">
      <form
        className="scene-ask"
        onSubmit={(event) => {
          event.preventDefault();
          if (prompt.trim()) void send({ prompt: prompt.trim() }, 'writing');
        }}
      >
        <label htmlFor="scene-prompt">
          <strong>{scene ? 'Change the scene' : 'Describe a scene'}</strong>
          <span className="small muted"> The assistant writes it in three.js, checks it, looks at it and improves it before keeping it. It can take a few minutes.</span>
        </label>
        <textarea
          id="scene-prompt"
          rows={3}
          value={prompt}
          maxLength={4000}
          placeholder={scene ? 'Such as: add a fountain in the middle and make it evening traffic' : 'Such as: a tree-lined high street with shops, cafés with seating outside, buses and people'}
          onChange={(event) => setPrompt(event.target.value)}
        />
        <div className="scene-actions">
          <button className="button primary" disabled={Boolean(busy) || !prompt.trim()}>
            {busy === 'writing' ? 'Writing, checking and improving…' : scene ? 'Change it' : 'Write the scene'}
          </button>
          {scene && (
            <button type="button" className="button" onClick={() => go(`/s/${project.id}/tour`)}>
              Walk it
            </button>
          )}
        </div>
      </form>
      {error && (
        <p className="notice bad" role="alert">
          {error}
        </p>
      )}
      {answer && (
        <section className="scene-result" aria-label="The scene">
          <div className="scene-shots">
            {answer.shotUrls.map((url, i) => (
              <img key={url} src={url} alt={['The scene from above', 'The scene from the side', 'Where a walk starts'][i] ?? 'The scene'} />
            ))}
          </div>
          <p className="small muted">
            {answer.stats.triangles.toLocaleString()} triangles · {answer.stats.meshes} parts{answer.stats.animated ? ' · moves' : ''}
            {answer.review ? ` · looked at and scored ${answer.review.score}/10` : ''}
            {answer.rounds > 1 ? ` · ${answer.rounds} rounds` : ''}
          </p>
          {answer.notes.map((note) => (
            <p key={note} className="small">
              {note}
            </p>
          ))}
        </section>
      )}
      {scene && (
        <details className="scene-code">
          <summary>The code ({scene.code.split('\n').length} lines)</summary>
          <p className="small muted">Change it by hand and run it: it is checked the same way, and kept as a new version if it passes.</p>
          <textarea aria-label="Scene code" spellCheck={false} value={code} onChange={(event) => setCode(event.target.value)} />
          <button className="button" disabled={Boolean(busy) || code === scene.code} onClick={() => void send({ prompt: scene.prompt, code }, 'running')}>
            {busy === 'running' ? 'Running…' : 'Run my code'}
          </button>
        </details>
      )}
    </div>
  );
}
