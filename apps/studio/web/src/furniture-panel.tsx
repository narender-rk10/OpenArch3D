import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import type { CatalogueItem } from './furniture-fit.js';

const CATEGORIES: Record<string, string> = { mine: 'My models', realistic: 'Realistic', furniture: 'Furniture', appliance: 'Appliances', bathroom: 'Bathroom', kitchen: 'Kitchen', outdoor: 'Outdoor' };
const nameOf = (category: string) => CATEGORIES[category] ?? category.charAt(0).toUpperCase() + category.slice(1);
const pictureOf = (item: CatalogueItem) => (item.category === 'mine' ? null : item.category === 'realistic' ? item.src.replace(/\.glb$/, '.jpg') : item.src.replace(/model\.glb$/, 'thumbnail.jpg'));
export const metres = (size: readonly number[]) => `${size[0]!.toFixed(2)} × ${size[2]!.toFixed(2)} m`;

/** Send a model from the computer, and give back what it is as furniture. */
export async function uploadModel(file: File): Promise<CatalogueItem> {
  if (!/\.glb$/i.test(file.name)) throw new Error('Please choose a .glb file. Most 3D programs and model sites can export one.');
  const response = await fetch(`/api/objects?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'content-type': 'model/gltf-binary' }, body: file });
  const answer = await response.json().catch(() => null);
  if (!response.ok) throw new Error([answer?.error?.message ?? 'The model could not be uploaded.', answer?.error?.hint].filter(Boolean).join(' '));
  const { items } = await api<{ items: CatalogueItem[] }>('/furniture');
  const item = items.find((i) => i.src === answer.object.url);
  if (!item) throw new Error('The model was saved, but it could not be read as furniture.');
  return item;
}

/**
 * F-269: every piece there is to place. Drag one onto the model or the plan, or click it and then click where it goes;
 * chosen from the keyboard it is put in the room that is picked.
 */
export function FurniturePanel({ title = 'Furniture', outdoors = false, placing, uploads, coded, onHold, onPut, onUpload, onClose }: {
  title?: string;
  /** F-272: for the ground outside: garden things first, and nothing that hangs on a wall or a ceiling. */
  outdoors?: boolean;
  placing: CatalogueItem | null;
  /** Goes up when a model has been uploaded, so the list looks again. */
  uploads: number;
  /** Names of rooms whose furniture the assistant designed. */
  coded: string[];
  onHold: (item: CatalogueItem | null) => void;
  onPut: (item: CatalogueItem) => void;
  onUpload: (file: File) => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<CatalogueItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [category, setCategory] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const load = useCallback(() => {
    setFailed(false);
    api<{ items: CatalogueItem[] }>('/furniture').then((r) => setItems(r.items)).catch(() => setFailed(true));
  }, []);
  useEffect(load, [load, uploads]);
  const rank = (i: CatalogueItem) => (i.category === 'mine' ? 0 : i.category === 'outdoor' ? 1 : 2);
  const offered = outdoors ? (items ?? []).filter((i) => i.on === 'floor').sort((a, b) => rank(a) - rank(b)) : (items ?? []);
  const categories = [...new Set(offered.map((i) => i.category))];
  const shown = offered.filter((i) => !category || i.category === category);
  return (
    <div className="fp">
      <div className="fp-head">
        <h2>{title}</h2>
        <button type="button" className="button quiet small" onClick={onClose}>Close</button>
      </div>
      <button type="button" className="button small fp-upload" onClick={() => file.current?.click()}>Upload a GLB model</button>
      <input ref={file} type="file" accept=".glb,model/gltf-binary" hidden onChange={(e) => { const chosen = e.target.files?.[0]; e.target.value = ''; if (chosen) onUpload(chosen); }} />
      <select aria-label={outdoors ? 'Kind of item' : 'Kind of furniture'} value={category} onChange={(e) => setCategory(e.target.value)}>
        <option value="">Everything</option>
        {categories.map((c) => (
          <option key={c} value={c}>{nameOf(c)}</option>
        ))}
      </select>
      {coded.length > 0 && <p className="muted small">The assistant designed the furniture in {coded.length > 3 ? `${coded.length} rooms` : coded.join(', ')}. It shows in the walkthrough only; what you add here stands with it.</p>}
      {failed ? (
        <p className="small">The list did not load. <button type="button" className="button small" onClick={load}>Try again</button></p>
      ) : !items ? (
        <p className="muted small">Loading…</p>
      ) : (
        <ul className="fp-list">
          {shown.map((item) => {
            const picture = pictureOf(item);
            return (
              <li key={item.id}>
                <button
                  type="button"
                  className="fp-item"
                  aria-pressed={placing?.id === item.id}
                  title={`${item.name}, ${metres(item.size)}`}
                  onPointerDown={(e) => {
                    // A mouse carries it straight to the model. A finger scrolls the list, so it taps instead.
                    if (e.pointerType !== 'touch' && e.button === 0) onHold(item);
                  }}
                  onClick={(e) => (e.detail === 0 ? onPut(item) : onHold(item))}
                >
                  {picture ? <img src={picture} alt="" loading="lazy" draggable={false} /> : (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l8 4.500v9L12 21l-8-4.500v-9zM4 7.500l8 4.500 8-4.500M12 12v9" /></svg>
                  )}
                  <span>{item.name}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
