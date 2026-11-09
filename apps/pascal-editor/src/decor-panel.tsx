/** Our own sidebar panel: colour the home, and add models of things the library lacks. */
import { useScene } from '@pascal-app/core';
import { activateCatalogItem } from '@pascal-app/editor';
import { useViewer } from '@pascal-app/viewer';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Box3, Vector3 } from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

interface Upload {
  file: string;
  name: string;
  url: string;
}

const POLL_SECONDS = 3;
const WAIT_SECONDS = 300;
const COLORS = ['#f5f1e8', '#e8d9c0', '#c9d6c3', '#a9c3cf', '#d9b8a8', '#8fa58a', '#5f7f94', '#3f4a54'];
const THUMBNAIL = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#e5e7eb"/><path d="M32 12 50 22v20L32 52 14 42V22z" fill="none" stroke="#475569" stroke-width="3"/><path d="M14 22l18 10 18-10M32 32v20" fill="none" stroke="#475569" stroke-width="3"/></svg>')}`;

/** Walls chosen in the editor, or every wall when none is chosen. */
function targetWalls(): string[] {
  const nodes = useScene.getState().nodes as Record<string, { type: string }>;
  const chosen = (useViewer.getState().selection.selectedIds as string[]).filter((id) => nodes[id]?.type === 'wall');
  return chosen.length > 0 ? chosen : Object.keys(nodes).filter((id) => nodes[id]!.type === 'wall');
}

/** Measure a model, then arm the editor to place it at the height asked for, standing on the floor. */
async function placeModel(upload: Upload, height: number): Promise<void> {
  const url = new URL(upload.url, location.origin).href;
  const loader = new GLTFLoader();
  loader.setDRACOLoader(new DRACOLoader().setDecoderPath('/editor/draco/'));
  const gltf = await loader.loadAsync(url);
  const box = new Box3().setFromObject(gltf.scene);
  const size = box.getSize(new Vector3());
  const center = box.getCenter(new Vector3());
  if (size.y <= 0) throw new Error('This model has no height.');
  const scale = height / size.y;
  activateCatalogItem({
    id: `upload-${upload.file}`,
    category: 'decor',
    name: upload.name,
    thumbnail: THUMBNAIL,
    src: url,
    dimensions: [size.x * scale, height, size.z * scale],
    offset: [-center.x * scale, -box.min.y * scale, -center.z * scale],
    rotation: [0, 0, 0],
    scale: [scale, scale, scale],
    source: 'mine',
  });
}

export function DecorPanel() {
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [height, setHeight] = useState('1.7');
  const [message, setMessage] = useState('');
  const [color, setColor] = useState('#c9d6c3');
  const [canGenerate, setCanGenerate] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [making, setMaking] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    const response = await fetch('/api/objects');
    if (!response.ok) return;
    const body = (await response.json()) as { objects: Upload[]; canGenerate?: boolean };
    setUploads(body.objects);
    setCanGenerate(Boolean(body.canGenerate));
  }, []);
  useEffect(() => void refresh().catch(() => setMessage('Your models could not be listed.')), [refresh]);

  const paint = (value: string) => {
    setColor(value);
    const walls = targetWalls();
    const state = useScene.getState();
    for (const id of walls) state.updateNode(id as never, { slots: { ...((state.nodes as Record<string, { slots?: object }>)[id]?.slots ?? {}), a: value, b: value } } as never);
    setMessage(`Painted ${walls.length} ${walls.length === 1 ? 'wall' : 'walls'}.`);
  };

  const upload = async (file: File) => {
    setMessage(`Adding ${file.name}…`);
    const response = await fetch(`/api/objects?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'content-type': 'model/gltf-binary' }, body: file });
    const body = (await response.json().catch(() => ({}))) as { object?: Upload; error?: { message?: string } };
    if (!body.object) return setMessage(body.error?.message ?? 'That model could not be added.');
    await refresh();
    setMessage(`${body.object.name} is ready. Set its height, then press Place.`);
  };

  /** Ask for a model, then wait for it. A service usually takes a minute or two. */
  const generate = async () => {
    setMaking(true);
    setMessage('Starting…');
    try {
      const started = await fetch('/api/objects/generate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt }) });
      const task = (await started.json().catch(() => ({}))) as { token?: string; name?: string; error?: { message?: string } };
      if (!task.token) return setMessage(task.error?.message ?? 'The model could not be started.');
      const query = `token=${encodeURIComponent(task.token)}&name=${encodeURIComponent(task.name ?? '')}`;
      for (let waited = 0; waited < WAIT_SECONDS; waited += POLL_SECONDS) {
        await new Promise((done) => setTimeout(done, POLL_SECONDS * 1000));
        const answer = await fetch(`/api/objects/generate/status?${query}`);
        const body = (await answer.json().catch(() => ({}))) as { status?: string; progress?: number; message?: string; object?: Upload; error?: { message?: string } };
        if (body.error) return setMessage(body.error.message ?? 'The model could not be checked.');
        if (body.status === 'failed') return setMessage(body.message ?? 'The model could not be made.');
        if (body.object) {
          await refresh();
          setPrompt('');
          return setMessage(`${body.object.name} is ready. Set its height, then press Place.`);
        }
        setMessage(`Making it… ${body.progress ?? 0}%`);
      }
      setMessage('This is taking too long, so it was stopped. Please try again.');
    } catch {
      setMessage('The model could not be made. Please check your connection.');
    } finally {
      setMaking(false);
    }
  };

  const place = async (item: Upload) => {
    const metres = Number(height);
    if (!(metres > 0 && metres <= 50)) return setMessage('Please enter a height between 0.01 and 50 metres.');
    setMessage(`Loading ${item.name}…`);
    try {
      await placeModel(item, metres);
      setMessage(`Click in the home to place ${item.name}.`);
    } catch {
      setMessage(`${item.name} could not be opened. It may be damaged.`);
    }
  };

  return (
    <div className="decor-panel">
      <h2>Wall colour</h2>
      <p>Paints the walls you have selected, or every wall if none is selected.</p>
      <div className="decor-swatches">
        {COLORS.map((value) => (
          <button key={value} aria-label={`Paint ${value}`} style={{ background: value }} onClick={() => paint(value)} />
        ))}
      </div>
      <label>
        Any colour <input type="color" value={color} onChange={(event) => paint(event.target.value)} />
      </label>

      <h2>Make a model with AI</h2>
      {canGenerate ? (
        <>
          <p>Describe one object. It takes a minute or two. Your words go to Tripo, an outside AI service, and each model has a cost.</p>
          <textarea rows={3} maxLength={1000} value={prompt} placeholder="A tabby cat sitting, realistic" onChange={(event) => setPrompt(event.target.value)} />
          <button className="primary" disabled={making || prompt.trim().length < 3} onClick={() => void generate()}>{making ? 'Making…' : 'Make it'}</button>
        </>
      ) : (
        <p>Not set up yet. It needs a key for the AI model service on the server.</p>
      )}

      <h2>Your own 3D models</h2>
      <p>For anything not in Items, such as a person, a pet or a train. Use a .glb file up to 40 MB.</p>
      <button className="primary" onClick={() => input.current?.click()}>Add a model</button>
      <input
        ref={input}
        hidden
        type="file"
        accept=".glb,model/gltf-binary"
        data-testid="decor-upload"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void upload(file).catch(() => setMessage('That model could not be added.'));
        }}
      />
      <label>
        Real height in metres <input type="number" min="0.01" max="50" step="0.05" value={height} onChange={(event) => setHeight(event.target.value)} />
      </label>
      <ul>
        {uploads.map((item) => (
          <li key={item.file}>
            <span>{item.name}</span>
            <button onClick={() => void place(item)}>Place</button>
          </li>
        ))}
      </ul>
      <p role="status">{message}</p>
    </div>
  );
}
