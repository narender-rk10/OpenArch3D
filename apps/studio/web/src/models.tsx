import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';

/** F-192, F-247: a model on offer, as the server lists it. */
export interface ModelInfo {
  id: string;
  name: string;
  kind: 'chat' | 'image' | 'other';
  provider?: string;
  inputTokens?: number;
  inputPrice?: number;
  outputPrice?: number;
  tools?: boolean;
  pictures?: boolean;
}

interface Provider {
  id: string;
  name: string;
  ready: boolean;
  keyName: string;
  count: number;
}

interface Models {
  canChoose: boolean;
  chat: string | null;
  image: string | null;
  defaults: { chat: string; image: string } | null;
  models: ModelInfo[];
  providers: Provider[];
  /** Models that need a key first. Sent only when asked for. */
  more?: ModelInfo[];
}

/** Sent when the chat changes the models, so every picker on the page shows it. */
export const MODELS_CHANGED = 'oa3d-models-changed';
/** The studio's other tabs hear of it too. */
const tabs = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(MODELS_CHANGED);
tabs?.addEventListener('message', () => window.dispatchEvent(new Event(MODELS_CHANGED)));
export const modelsChanged = () => {
  window.dispatchEvent(new Event(MODELS_CHANGED));
  tabs?.postMessage('');
};

const tokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 > 100_000 ? 1 : 0)}M` : `${Math.round(n / 1000)}K`);
const dollars = (n: number) => `$${n < 1 && Math.round(n * 1000) % 10 ? n.toFixed(3) : n.toFixed(2)}`;
const priceOf = (m: ModelInfo) => (m.inputPrice === undefined || m.outputPrice === undefined ? '' : m.inputPrice + m.outputPrice === 0 ? 'No charge listed' : `${dollars(m.inputPrice)} in, ${dollars(m.outputPrice)} out`);
/** The server's name for "none was named". */
const UNNAMED = 'default';
const nameOf = (models: Models, id: string | null) => (id === UNNAMED && !models.models.some((m) => m.id === id) ? 'choose a model' : id ? (models.models.find((m) => m.id === id)?.name ?? id) : 'none');
/** Suits the studio unless it is known to lack something. A model released today is not known yet, so it shows. */
const suits = (m: ModelInfo) => m.tools !== false && m.pictures !== false;
const matches = (m: ModelInfo, provider: string, words: string[]) => {
  const text = `${m.id} ${m.name} ${provider}`.toLowerCase();
  return words.every((w) => text.includes(w));
};
/** Rows shown of one provider before "Show all" is pressed. */
const FEW = 8;

/**
 * The AI model that answers this account, and the one that makes realistic pictures. The list is read live
 * from every provider that has a key, so a model released today is here today. Everything 3D is still made by
 * the app in three.js; the model only decides what to make. The chat can change this too ("use Gemini 4 Neon").
 */
export function ModelPicker({ compact = false, inPage = false, connecting = false, fresh = null }: {
  compact?: boolean;
  /** Part of the page, as in Settings: the list pushes what is under it down, and stays open until closed. */
  inPage?: boolean;
  /** A key was just saved or removed, and its models are on their way. */
  connecting?: boolean;
  /** The provider whose key was just connected: the list opens with all of its models first. */
  fresh?: { provider: string } | null;
}) {
  const [models, setModels] = useState<Models | null>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [wide, setWide] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  // The list could not be read again: the old one stays in sight, and it is asked for until it can.
  const [failed, setFailed] = useState(false);
  const asked = useRef(0);
  const load = useCallback(() => {
    // An answer that a later question has overtaken is dropped: it may be the list from before a key changed.
    const turn = ++asked.current;
    api<Models>('/models')
      .then((found) => {
        if (turn !== asked.current) return;
        setModels(found);
        setError('');
        setFailed(false);
      })
      .catch((failure: Error) => {
        if (turn !== asked.current) return;
        setError(failure.message);
        setFailed(true);
      });
  }, []);
  useEffect(() => {
    load();
    const again = () => {
      load();
      setMore(null);
    };
    window.addEventListener(MODELS_CHANGED, again);
    return () => window.removeEventListener(MODELS_CHANGED, again);
  }, [load]);
  useEffect(() => {
    if (!fresh) return;
    setSearch('');
    setWide((now) => new Set(now).add(fresh.provider));
    setOpen(true);
  }, [fresh]);

  // The gateway needs up to a minute after the studio starts, so an empty list is asked for again.
  const waiting = failed || (models ? models.canChoose && models.models.length === 0 : Boolean(error));
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(load, 8000);
    return () => clearInterval(timer);
  }, [waiting, load]);

  // The models that need a key are many, so they are fetched when the list is first opened.
  const [more, setMore] = useState<ModelInfo[] | null>(null);
  useEffect(() => {
    if (!open || more || waiting) return;
    api<Models>('/models?more=1')
      .then((found) => setMore(found.more ?? []))
      .catch(() => undefined);
  }, [open, more, waiting]);

  // Low on a page, the list opens under the edge of the window: bring it into sight.
  useEffect(() => {
    if (open && !inPage) root.current?.querySelector('.model-card')?.scrollIntoView({ block: 'nearest' });
  }, [open, inPage]);

  // Escape, or a click anywhere else, closes the list.
  useEffect(() => {
    // In a page it stays: closing it would move the page under a click on something else, and that click would be lost.
    if (!open || inPage) return;
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const away = (e: MouseEvent) => root.current && !root.current.contains(e.target as Node) && setOpen(false);
    window.addEventListener('keydown', key);
    window.addEventListener('mousedown', away);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('mousedown', away);
    };
  }, [open, inPage]);

  const choose = async (field: 'chat' | 'image', id: string) => {
    setSaving(true);
    setError('');
    try {
      setModels(await api<Models>('/models', { [field]: id }, 'PUT'));
      modelsChanged();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (!models) {
    return error ? (
      <div className={`model-picker${compact ? ' compact' : ''}`}>
        <span className="muted small">AI models: {error}</span>
      </div>
    ) : null;
  }
  if (!models.canChoose) return null;
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const chat = models.models.filter((m) => m.kind === 'chat');
  const pictures = models.models.filter((m) => m.kind === 'image');
  const groups = [
    ...models.providers.filter((p) => p.ready).map((p) => ({ id: p.id, name: p.name, list: chat.filter((m) => m.provider === p.id) })),
    // A gateway that is not LiteLLM only names its models.
    { id: '', name: 'Models', list: chat.filter((m) => !m.provider) },
  ]
    .map((g) => {
      // While searching, everything that matches shows. Otherwise the ones that suit the studio, a few at a time.
      const found = g.list.filter((m) => (words.length ? matches(m, g.name, words) : suits(m) || wide.has(g.id) || m.id === models.chat));
      const shown = words.length || wide.has(g.id) ? found : found.filter((m, i) => i < FEW || m.id === models.chat);
      return { ...g, shown, hidden: words.length ? 0 : g.list.length - shown.length };
    })
    .filter((g) => g.shown.length > 0)
    .sort((a, b) => Number(b.id === fresh?.provider) - Number(a.id === fresh?.provider));
  const locked = models.providers
    .filter((p) => !p.ready)
    .map((p) => ({ ...p, list: (more ?? []).filter((m) => m.provider === p.id && (words.length === 0 || matches(m, p.name, words))) }))
    .filter((p) => words.length === 0 || p.list.length > 0);

  const facts = (m: ModelInfo) =>
    [priceOf(m), m.inputTokens ? `reads ${tokens(m.inputTokens)}` : '', m.tools === false ? 'cannot build' : m.pictures === false ? 'cannot read pictures' : ''].filter(Boolean).join(' · ');

  return (
    <div ref={root} className={`model-picker${compact ? ' compact' : ''}${inPage ? ' in-page' : ''}`}>
      <button type="button" className="button quiet model-chip" aria-expanded={open} title="The AI model that answers you. Click to choose another." onClick={() => setOpen(!open)}>
        <span>AI: {nameOf(models, models.chat)}</span>
        <span className="open-arrow" aria-hidden="true" />
      </button>
      {connecting && (
        <p className="muted small model-status" role="status">
          Updating the list of models…
        </p>
      )}
      {open && (
        <div className="card model-card" role={inPage ? 'region' : 'dialog'} aria-label="AI models">
          <h2>AI model</h2>
          <p className="muted small">
            It reads what you ask and decides what to build. A new choice answers from your next message. Prices are the provider's list prices in US dollars for a million tokens.
          </p>
          <input type="search" className="model-search" aria-label="Find a model" placeholder="Find a model or provider" value={search} onChange={(e) => setSearch(e.target.value)} />
          {error && (
            <p className="notice bad" role="alert">
              {error}
            </p>
          )}
          {waiting && (
            <p className="muted" role="status">
              Getting the list of models. This can take a minute after the studio starts.
            </p>
          )}
          {groups.map((g) => (
            <section key={g.id} className="model-group" aria-label={g.name}>
              <h3>{g.name}</h3>
              <ul>
                {g.shown.map((m) => (
                  <li key={m.id} className={m.id === models.chat ? 'in-use' : ''}>
                    <div>
                      <strong>{m.name}</strong>
                      {m.id === models.defaults?.chat && <span className="muted small"> (default)</span>}
                      <div className="muted small">{facts(m) || 'New: no price or details yet'}</div>
                    </div>
                    {m.id === models.chat ? (
                      <span className="muted small">In use</span>
                    ) : m.tools === false ? null : (
                      <button type="button" className="button" disabled={saving} aria-label={`Use ${m.name}`} onClick={() => void choose('chat', m.id)}>
                        Use
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {(g.hidden > 0 || wide.has(g.id)) && words.length === 0 && (
                <button
                  type="button"
                  className="button quiet"
                  onClick={() => {
                    const next = new Set(wide);
                    if (!next.delete(g.id)) next.add(g.id);
                    setWide(next);
                  }}
                >
                  {wide.has(g.id) ? 'Show fewer' : `Show all ${g.list.length}`}
                </button>
              )}
            </section>
          ))}
          {pictures.length > 0 && words.length === 0 && (
            <label className="model-row">
              <span>Realistic pictures, in Marketing</span>
              <select value={models.image ?? ''} disabled={saving} onChange={(e) => void choose('image', e.target.value)}>
                {!pictures.some((m) => m.id === models.image) && models.image && <option value={models.image}>{models.image}</option>}
                {pictures.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                    {m.id === models.defaults?.image ? ' (default)' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          {locked.length > 0 && (
            <section className="model-group" aria-label="Needs a key">
              <h3>Needs a key</h3>
              <p className="muted small">Add the provider's key in Settings. Its models then join the list above.</p>
              {locked.map((p) => (
                <details key={p.id}>
                  <summary>
                    {p.name}{' '}
                    <span className="muted small">
                      {words.length ? p.list.length : p.count} {(words.length ? p.list.length : p.count) === 1 ? 'model' : 'models'}
                    </span>
                  </summary>
                  <p className="small">
                    <a href={`/settings?provider=${encodeURIComponent(p.id)}`}>Add a {p.name} key in Settings</a>
                  </p>
                  <ul>
                    {p.list.map((m) => (
                      <li key={m.id}>
                        <div>
                          {m.name}
                          <div className="muted small">{facts(m)}</div>
                        </div>
                      </li>
                    ))}
                  </ul>
                </details>
              ))}
            </section>
          )}
          {words.length > 0 && groups.length === 0 && locked.length === 0 && <p className="muted">No model matches "{search}".</p>}
          <button type="button" className="button quiet" onClick={() => setOpen(false)}>
            Close
          </button>
        </div>
      )}
    </div>
  );
}
