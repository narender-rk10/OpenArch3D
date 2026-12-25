/** F-256: Settings: the AI providers' keys, and the model that answers. Keys are typed here, not in a file or the chat. */
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api } from './api.js';
import { useConfirm } from './confirm.js';
import { ModelPicker, modelsChanged } from './models.js';

interface Provider {
  id: string;
  name: string;
  needs: 'key' | 'address';
  from: 'settings' | 'env' | 'unreadable' | null;
  shown?: string;
  /** Models that answer now; null while that is not known. */
  models: number | null;
}
interface Keys {
  canSet: boolean;
  applying: boolean;
  problem: string | null;
  providers: Provider[];
}

const stateOf = (p: Provider, keys: Keys): { tone: string; text: string } => {
  if (p.from === 'unreadable') return { tone: 'bad', text: 'This key can no longer be read. Enter it again.' };
  if (keys.applying) return { tone: 'muted', text: 'Connecting…' };
  if (keys.problem) return { tone: 'bad', text: 'Not in use yet' };
  if (p.models === null) return { tone: 'muted', text: 'Checking…' };
  if (p.models > 0) return { tone: 'good', text: `Connected, ${p.models} ${p.models === 1 ? 'model' : 'models'}` };
  return { tone: 'bad', text: p.needs === 'key' ? 'No models came back. Check the key.' : 'No models came back. Check that it is running at this address.' };
};

export function SettingsPage({ header, onChanged }: { header: ReactNode; onChanged: () => void }) {
  const [keys, setKeys] = useState<Keys | null>(null);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState(() => new URLSearchParams(location.search).get('provider') ?? '');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, confirmDialog] = useConfirm();
  const field = useRef<HTMLInputElement>(null);

  const load = useCallback(() => api<Keys>('/ai-keys').then(setKeys).catch((failure: Error) => setError(failure.message)), []);
  useEffect(() => void load(), [load]);

  // The gateway takes up to a minute to start with a new key; ask until it has, then let the model lists follow.
  const settling = Boolean(keys?.canSet && !keys.problem && (keys.applying || keys.providers.some((p) => p.from && p.from !== 'unreadable' && p.models === null)));
  useEffect(() => {
    if (!settling) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [settling, load]);
  // A provider that gave no models may only have been slow: asked again for a while before that is taken as its answer.
  const [tries, setTries] = useState(0);
  const silent = Boolean(keys?.canSet && !keys.problem && !settling && keys.providers.some((p) => p.from && p.models === 0));
  useEffect(() => {
    if (!silent || tries >= 6) return;
    const timer = setTimeout(() => void load().then(() => setTries((n) => n + 1)), 6000);
    return () => clearTimeout(timer);
  }, [silent, tries, load]);

  // Whenever what the keys give has changed, every list of models on show is read again, in the other tabs too.
  const [saved, setSaved] = useState('');
  const [fresh, setFresh] = useState<{ provider: string } | null>(null);
  const gives = keys && !settling ? JSON.stringify(keys.providers.filter((p) => p.from).map((p) => [p.id, p.shown, p.models])) : null;
  const gave = useRef<string | null>(null);
  useEffect(() => {
    if (gives === null) return;
    if (gave.current !== null && gave.current !== gives) modelsChanged();
    gave.current = gives;
  }, [gives]);
  useEffect(() => {
    if (settling || !saved || !keys?.providers.some((p) => p.id === saved && p.models)) return;
    setFresh({ provider: saved });
    setSaved('');
  }, [settling, saved, keys]);

  const change = async (id: string, body: { value: string } | undefined) => {
    setBusy(true);
    setError('');
    try {
      setKeys(await api<Keys>(`/ai-keys/${encodeURIComponent(id)}`, body, body ? 'PUT' : 'DELETE'));
      setValue('');
      setPicked('');
      setTries(0);
      setSaved(body ? id : '');
      if (!body) setFresh(null);
      onChanged();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (picked) void change(picked, { value });
  };
  const remove = async (p: Provider) => {
    const what = p.needs === 'key' ? 'key' : 'address';
    if (await confirm({ title: `Remove the ${p.name} ${what}?`, message: `Its models stop answering here. The ${what} itself stays valid at ${p.name}.`, action: `Remove ${what}`, danger: true })) await change(p.id, undefined);
  };
  const edit = (id: string) => {
    setPicked(id);
    setValue('');
    setError('');
    requestAnimationFrame(() => field.current?.focus());
  };

  const inUse = keys?.providers.filter((p) => p.from) ?? [];
  const provider = keys?.providers.find((p) => p.id === picked);
  const address = provider?.needs === 'address';
  const byName = [...(keys?.providers ?? [])].sort((a, b) => a.name.localeCompare(b.name));

  return (
    <>
      {header}
      <main className="home settings">
        <h1>Settings</h1>
        <section aria-labelledby="settings-keys">
          <h2 id="settings-keys">AI providers</h2>
          <p className="muted">Add a key from any provider you have an account with. Its models can then be chosen below. The provider bills you for what you use.</p>
          {!keys && !error && <p className="muted">Loading…</p>}
          {keys && !keys.canSet && <p className="notice">Keys for this server can only be changed on the computer it runs on, or in its gateway’s own settings.</p>}
          {keys?.problem && (
            <p className="notice bad" role="alert">
              {keys.problem}
            </p>
          )}
          {keys?.canSet && inUse.length === 0 && <p className="empty">No provider yet, so the assistant cannot answer. Add your first key here.</p>}
          {inUse.length > 0 && (
            <ul className="key-list" aria-live="polite">
              {inUse.map((p) => {
                const state = stateOf(p, keys!);
                return (
                  <li key={p.id} data-provider={p.id}>
                    <div>
                      <strong>{p.name}</strong> <span className="muted small key-shown">{p.shown}</span>
                      <div className={`small key-state ${state.tone}`}>{state.text}</div>
                      {p.from === 'env' && <div className="muted small">From the .env file. A key saved here is used instead.</div>}
                    </div>
                    <div className="key-actions">
                      <button type="button" className="button" disabled={busy} aria-label={`Replace the ${p.name} ${p.needs}`} onClick={() => edit(p.id)}>
                        Replace
                      </button>
                      {p.from !== 'env' && (
                        <button type="button" className="button quiet danger-text" disabled={busy} aria-label={`Remove the ${p.name} ${p.needs}`} onClick={() => void remove(p)}>
                          Remove
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {keys?.canSet && (
            <form className="card key-form" onSubmit={save} autoComplete="off">
              <h3>{provider?.from ? `Replace the ${provider.name} ${provider.needs}` : 'Add a provider'}</h3>
              <label className="field">
                Provider
                <select value={provider ? picked : ''} required onChange={(e) => edit(e.target.value)}>
                  <option value="" disabled>
                    Choose a provider
                  </option>
                  {byName.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                {address ? 'Address' : 'API key'}
                <input
                  ref={field}
                  type={address ? 'url' : 'password'}
                  name="provider-key"
                  autoComplete={address ? 'off' : 'new-password'}
                  spellCheck={false}
                  required
                  placeholder={address ? 'http://127.0.0.1:11434' : 'Paste the key from the provider’s website'}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                />
              </label>
              {error && (
                <p className="notice bad" role="alert">
                  {error}
                </p>
              )}
              <div className="key-actions">
                <button className="button primary" disabled={busy || !provider || !value.trim()}>
                  {busy ? 'Saving…' : address ? 'Save address' : 'Save key'}
                </button>
              </div>
              <p className="muted small">Saved encrypted on this computer, and used for every account on it. It is not shown again. The assistant pauses for up to a minute while a new key connects, so wait for a running build to finish first.</p>
            </form>
          )}
          {!keys && error && (
            <p className="notice bad" role="alert">
              {error}
            </p>
          )}
        </section>
        <section aria-labelledby="settings-model">
          <h2 id="settings-model">AI model</h2>
          <p className="muted">The model that reads what you ask and decides what to build.</p>
          <ModelPicker inPage connecting={settling} fresh={fresh} />
        </section>
        {confirmDialog}
      </main>
    </>
  );
}
