import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';

/** F-192: a model the provider offers, as the server lists it. */
export interface ModelInfo {
  id: string;
  name: string;
  kind: 'chat' | 'image' | 'other';
  description?: string;
  inputTokens?: number;
  outputTokens?: number;
}

interface Models {
  canChoose: boolean;
  chat: string | null;
  image: string | null;
  defaults: { chat: string; image: string } | null;
  models: ModelInfo[];
}

/** Sent when the chat changes the models, so every picker on the page shows it. */
export const MODELS_CHANGED = 'oa3d-models-changed';

const KIND_LABEL: Record<ModelInfo['kind'], string> = { chat: 'Chat', image: 'Pictures', other: 'Other (not used here)' };
const tokens = (n?: number) => (n ? (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M` : `${Math.round(n / 1000)}K`) : '');
const nameOf = (models: Models, id: string | null) => (id ? (models.models.find((m) => m.id === id)?.name ?? id) : 'none');

/**
 * The AI models that answer this account: which one chats and picks the tools, and which makes the
 * realistic pictures. Everything 3D (plans, walkthroughs, cities, World) is still made by the app in
 * three.js; the model only decides what to make. The chat can change this too ("use Gemini 4 Hydrogen").
 */
export function ModelPicker({ compact = false }: { compact?: boolean }) {
  const [models, setModels] = useState<Models | null>(null);
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    api<Models>('/models')
      .then((found) => {
        setModels(found);
        setError('');
      })
      .catch((failure: Error) => setError(failure.message));
  }, []);
  useEffect(() => {
    load();
    window.addEventListener(MODELS_CHANGED, load);
    return () => window.removeEventListener(MODELS_CHANGED, load);
  }, [load]);

  const choose = async (field: 'chat' | 'image', id: string) => {
    setSaving(true);
    setError('');
    try {
      setModels(await api<Models>('/models', { [field]: id }, 'PUT'));
      window.dispatchEvent(new Event(MODELS_CHANGED));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (!models) return error && !compact ? <span className="muted small">{error}</span> : null;
  if (!models.canChoose) return null;
  const chat = models.models.filter((m) => m.kind === 'chat');
  const image = models.models.filter((m) => m.kind === 'image');

  const select = (field: 'chat' | 'image', list: ModelInfo[]) => {
    const current = models[field] ?? '';
    const known = list.some((m) => m.id === current);
    return (
      <select aria-label={field === 'chat' ? 'Chat model' : 'Picture model'} value={current} disabled={saving} onChange={(e) => void choose(field, e.target.value)}>
        {!known && current && <option value={current}>{current}</option>}
        {list.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
            {m.id === models.defaults?.[field] ? ' (default)' : ''}
          </option>
        ))}
      </select>
    );
  };

  return (
    <div className={`model-picker${compact ? ' compact' : ''}`}>
      <button type="button" className="button quiet model-chip" aria-expanded={open} title="The AI models that answer you. Click to choose others." onClick={() => setOpen(!open)}>
        AI: {nameOf(models, models.chat)}
      </button>
      {open && (
        <div className="card model-card" role="dialog" aria-label="AI models">
          <h2>AI models</h2>
          <p className="muted small">
            The chat model reads what you ask and decides what to build. The 3D (plans, walkthroughs, cities and the World) is always made by the app itself in three.js. The picture model is used only for Real look pictures.
          </p>
          <label className="model-row">
            <span>Chat and building</span>
            {select('chat', chat)}
          </label>
          <label className="model-row">
            <span>Realistic pictures</span>
            {select('image', image)}
          </label>
          {error && (
            <p className="notice bad" role="alert">
              {error}
            </p>
          )}
          <p className="muted small">Takes effect from your next message. You can also say it in the chat: "use Gemini 4 Hydrogen".</p>
          <div className="toolbar">
            <button type="button" className="button" onClick={() => setShowAll(!showAll)}>
              {showAll ? 'Hide' : 'Show'} all {models.models.length} models
            </button>
            <button type="button" className="button quiet" onClick={() => setOpen(false)}>
              Close
            </button>
          </div>
          {showAll && (
            <div className="model-table-wrap">
              <table className="model-table">
                <thead>
                  <tr>
                    <th>Model</th>
                    <th>For</th>
                    <th>In / out</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {models.models.map((m) => {
                    const inUse = m.id === models.chat || m.id === models.image;
                    return (
                      <tr key={m.id} className={inUse ? 'in-use' : ''}>
                        <td>
                          <strong>{m.name}</strong>
                          <div className="muted small">{m.id}</div>
                        </td>
                        <td>{KIND_LABEL[m.kind]}</td>
                        <td className="muted small">{[tokens(m.inputTokens), tokens(m.outputTokens)].filter(Boolean).join(' / ')}</td>
                        <td>
                          {inUse ? (
                            <span className="muted small">In use</span>
                          ) : m.kind === 'other' ? null : (
                            <button type="button" className="button quiet small" disabled={saving} onClick={() => void choose(m.kind as 'chat' | 'image', m.id)}>
                              Use
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
