import { getCatalogMaterialById, getLibraryMaterialIdFromRef, getSceneMaterialIdFromRef, nodeRegistry, parseMaterialColor, registerNode, useScene, type AnyNodeDefinition } from '@pascal-app/core';
import { DecorPanel } from './decor-panel.js';
import { activateCatalogItem, CATALOG_ITEMS, Editor, ItemsPanel } from '@pascal-app/editor';
import { Armchair, Palette, Settings, Trees } from 'lucide-react';
import { builtinPlugin } from '@pascal-app/nodes';
import { createSpecBridge, type ColorOf, type MergeConflict, type SceneGraph, type SpecBridge } from '@openarch3d/pascal-bridge';
import type { BuildingSpec, JsonPatchOp } from '@openarch3d/spec';
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './app.css';

// Node kinds must be registered before the first viewer mounts, or nothing draws.
for (const definition of builtinPlugin.nodes ?? []) {
  if (!nodeRegistry.has((definition as AnyNodeDefinition).kind)) registerNode(definition as AnyNodeDefinition);
}

const projectId = /^\/editor\/([^/]+)/.exec(location.pathname)?.[1] ?? '';

/** The colour a finish shows in the walkthrough. A textured finish becomes its nearest flat colour. */
const colorOf: ColorOf = (ref, scene) => {
  const plain = parseMaterialColor(ref);
  if (plain) return plain.length === 7 ? plain : undefined;
  const library = getLibraryMaterialIdFromRef(ref);
  if (library) return getCatalogMaterialById(library)?.previewColor?.toLowerCase();
  const own = getSceneMaterialIdFromRef(ref);
  const material = own ? (scene.materials as Record<string, { material?: { properties?: { color?: string } } }> | undefined)?.[own] : undefined;
  return material?.material?.properties?.color?.toLowerCase();
};

/** Pascal shows only the tabs its host lists. 'site' and 'settings' are its own, and their components go unused. */
const SIDE_TABS = [
  { id: 'items', label: 'Items', icon: <Armchair size={18} />, component: () => <ItemsPanel showSourceFilter={false} showTagFilters={false} /> },
  { id: 'decor', label: 'Colours and models', icon: <Palette size={18} />, component: DecorPanel },
  { id: 'site', label: 'Site', icon: <Trees size={18} />, component: () => null },
  { id: 'settings', label: 'Settings', icon: <Settings size={18} />, component: () => null },
];

// Automated browser checks drive the scene directly, because they cannot draw on a canvas reliably.
if (new URLSearchParams(location.search).has('e2e')) Object.assign(window, { pascalScene: useScene, pascalCatalog: { activateCatalogItem, CATALOG_ITEMS } });

interface Loaded {
  spec: BuildingSpec;
  scene: SceneGraph;
  title: string;
}

type Status = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved'; notes: string[] } | { kind: 'refused'; message: string };

interface Conflict {
  conflicts: MergeConflict[];
  patch: JsonPatchOp[];
  base: BuildingSpec;
}

async function hasWebGpu(): Promise<boolean> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) return false;
  try {
    return Boolean(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

function Notice({ title, text }: { title: string; text: string }) {
  return (
    <main className="notice-page">
      <h1>{title}</h1>
      <p>{text}</p>
      <p>
        <a href={`/s/${projectId}/edit`}>Use the plan editor instead</a>
      </p>
    </main>
  );
}

function App() {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState<{ title: string; text: string } | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const bridge = useRef<SpecBridge | null>(null);
  const base = useRef<BuildingSpec | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      // A signed link from the assistant names a plan, and the server finds its project.
      if (!projectId) {
        const opened = await fetch('/api/pascal/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fragment: location.hash.slice(1) }) });
        if (opened.status === 401) return location.assign('/');
        const answer = (await opened.json().catch(() => ({}))) as { projectId?: string; error?: { message?: string } };
        if (answer.projectId) return location.replace(`/editor/${answer.projectId}`);
        if (live) setProblem({ title: 'This link cannot be opened', text: answer.error?.message ?? 'Please ask for a new link.' });
        return;
      }
      if (!(await hasWebGpu())) {
        if (live) setProblem({ title: 'This browser cannot run the 3D editor', text: 'It needs WebGPU, which needs a recent Chrome or Edge with graphics acceleration turned on.' });
        return;
      }
      const response = await fetch(`/api/projects/${projectId}/pascal`);
      if (!live) return;
      if (response.status === 401) location.assign('/');
      else if (!response.ok) setProblem({ title: 'This plan cannot be opened', text: ((await response.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message ?? 'Please try again.' });
      else setLoaded((await response.json()) as Loaded);
    })().catch(() => live && setProblem({ title: 'This plan cannot be opened', text: 'Please check your connection and try again.' }));
    return () => {
      live = false;
    };
  }, []);

  const save = useCallback(async (patch: JsonPatchOp[], from: BuildingSpec, force = false) => {
    setStatus({ kind: 'saving' });
    const response = await fetch(`/api/projects/${projectId}/pascal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ base: from, patch, force }),
    });
    const body = (await response.json().catch(() => ({}))) as { spec?: BuildingSpec; notes?: string[]; conflicts?: MergeConflict[]; error?: { message?: string; hint?: string } };
    if (response.status === 409 && body.conflicts) {
      setConflict({ conflicts: body.conflicts, patch, base: from });
      setStatus({ kind: 'idle' });
      return;
    }
    if (!response.ok || !body.spec) {
      // Nothing was saved, so the next edit is still measured from the last accepted plan.
      bridge.current?.reset(from);
      setStatus({ kind: 'refused', message: `${body.error?.message ?? 'That change could not be saved.'} ${body.error?.hint ?? ''}`.trim() });
      return;
    }
    base.current = body.spec;
    bridge.current?.reset(body.spec);
    setConflict(null);
    setStatus({ kind: 'saved', notes: body.notes ?? [] });
  }, []);

  useMemo(() => {
    if (!loaded || bridge.current) return;
    base.current = loaded.spec;
    bridge.current = createSpecBridge(loaded.spec, (patch) => {
      const from = base.current!;
      void save(patch, from);
    }, { colorOf });
  }, [loaded, save]);

  const onLoad = useCallback(async () => (loaded?.scene ?? null) as never, [loaded]);
  const onSave = useCallback(async (scene: unknown) => {
    bridge.current?.sceneChanged(scene as SceneGraph);
  }, []);

  if (problem) return <Notice {...problem} />;
  if (!loaded) return <main className="notice-page">Opening the 3D editor…</main>;
  return (
    <>
      <div style={{ height: '100%' }}>
        <Editor layoutVersion="v2" sidebarTabs={SIDE_TABS} projectId={projectId} projectName={loaded.title} onLoad={onLoad} onSave={onSave as never} navbarSlot={<a href={`/s/${projectId}/plan`} style={{ padding: '0 12px', font: '14px system-ui, sans-serif' }}>Back to project</a>} />
      </div>
      {status.kind === 'saving' && <div className="save-bar" role="status">Checking and saving…</div>}
      {status.kind === 'saved' && <div className="save-bar" role="status">Saved. {status.notes.join(' ')}</div>}
      {status.kind === 'refused' && <div className="save-bar" role="alert">Not saved: {status.message} Undo this change to carry on.</div>}
      {conflict && (
        <div className="merge-dialog" role="dialog" aria-modal="true" aria-labelledby="merge-title">
          <div className="merge-card">
            <h1 id="merge-title">This plan also changed elsewhere</h1>
            <p>These parts were changed both here and somewhere else, such as by the assistant, since you opened the editor:</p>
            <ul>
              {conflict.conflicts.map((item) => (
                <li key={item.path}>{item.path}</li>
              ))}
            </ul>
            <div className="merge-actions">
              <button className="primary" onClick={() => void save(conflict.patch, conflict.base, true)}>Keep my changes</button>
              <button onClick={() => location.reload()}>Discard mine and reload</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
