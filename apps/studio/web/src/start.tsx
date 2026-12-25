/**
 * F-193: one place to start any project. A large box for words, pictures beside it, and optional scope
 * chips. A chip only fills in details; typing alone is always enough. Each scope has a short guided step
 * that can be skipped, its own examples, and starter style boards in words (we ship no one's photos).
 */
import { useCallback, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { shrinkPicture } from './pictures.js';
import type { ProjectPart } from './api.js';
import { partsWords, primaryScope, readyParts, typeOf, type Scope } from './catalog.js';
import { TypePicker } from './type-picker.js';

export type { Scope } from './catalog.js';

export interface StartRequest {
  brief: string;
  scope?: Scope;
  /** F-209: what the project is made of, as chosen. A request with only planned parts makes the project and builds nothing. */
  parts?: ProjectPart[];
  images: string[];
  board?: string;
  /** F-199: what to make; wiring and plumbing are sub-projects added only when chosen. */
  outputs?: ('plan' | '3d' | 'tour' | 'video' | 'marketing' | 'electrical' | 'plumbing' | 'utilities')[];
  /** F-258: every room designed by the AI for this brief, unless catalogue furniture is asked for. */
  look?: 'rich' | 'standard';
}

const BASE_OUTPUTS = ['plan', '3d', 'tour', 'video', 'marketing'] as const;

export const SCOPES: { id: Scope | 'auto'; label: string; hint: string }[] = [
  { id: 'auto', label: 'Let the AI decide', hint: 'Just describe it.' },
  { id: 'room', label: 'Room', hint: 'One room, designed in full.' },
  { id: 'flat', label: 'Flat', hint: 'An apartment and its interiors.' },
  { id: 'house', label: 'House', hint: 'A home, its garden and approach.' },
  { id: 'building', label: 'Building', hint: 'Several floors, flats or offices.' },
  { id: 'township', label: 'Township', hint: 'Buildings, roads, trains, parks and rides.' },
  { id: 'city', label: 'City', hint: 'Districts, roads and rail lines.' },
];

export const EXAMPLES: Record<Scope | 'auto', string[]> = {
  auto: ['A calm two-bedroom flat of 85 m² with a big kitchen', 'A three-storey family home on a 12 × 20 m plot, with a garden', 'A 20-acre township with villas, a school and two parks'],
  room: ['A reading room of 12 m² with a window seat', 'A walk-in wardrobe and dressing room', 'A home office for two, 14 m²'],
  flat: ['A 2BHK of 90 m² with an open kitchen and a balcony', 'A studio of 40 m² for one person who cooks', 'A 3-bedroom flat of 130 m² with two bathrooms'],
  house: ['A villa of 250 m² with four bedrooms and a courtyard', 'A small cabin of 60 m² by a lake', 'A duplex on a 9 × 18 m plot, with parking'],
  building: ['A 12-storey residential tower, four flats per floor', 'A 5-storey office with shops at street level', 'A boutique hotel of 40 rooms'],
  township: ['3 towers I can walk into, a park with a merry-go-round, a train line and a shopping street', 'A gated community of 60 villas round a central park', 'A university campus of 30 hectares', 'A mixed-use neighbourhood of 25 hectares with a market street'],
  city: ['A new coastal city of 20 km² with a metro line', 'A city centre with a river front and a station'],
};

/** Starter style boards: words and a palette, given to every design task. */
export const BOARDS: { id: string; name: string; words: string; palette: string[] }[] = [
  { id: 'warm-minimal', name: 'Warm minimal', words: 'Warm minimal: white plaster, light oak, linen, stone, soft daylight, low simple furniture.', palette: ['#f4efe6', '#d8c3a5', '#a07d5a', '#3d3a35'] },
  { id: 'japandi', name: 'Japandi', words: 'Japandi: pale ash and dark walnut, paper screens, clay plaster, black steel, calm and uncluttered.', palette: ['#eee8de', '#c9b79c', '#6b5844', '#22211f'] },
  { id: 'indian-contemporary', name: 'Indian contemporary', words: 'Indian contemporary: terracotta and lime plaster, teak, brass, jaali screens, kota stone floors, a courtyard.', palette: ['#efe2cf', '#c4703f', '#8a5a2b', '#2f3b33'] },
  { id: 'scandinavian', name: 'Scandinavian', words: 'Scandinavian: white walls, pale birch floors, wool and linen, a few muted blues and greens, big windows.', palette: ['#f6f5f1', '#dcd6c8', '#8fa3a8', '#384548'] },
  { id: 'industrial', name: 'Industrial loft', words: 'Industrial loft: exposed brick and concrete, black steel windows, oak, leather, warm pendant light.', palette: ['#e7e2da', '#a4553a', '#5b5651', '#1f1f1e'] },
  { id: 'mediterranean', name: 'Mediterranean', words: 'Mediterranean: lime-washed walls, terracotta tiles, arches, olive wood, blue accents, shaded terraces.', palette: ['#f7f1e5', '#d9a77b', '#3f6f8f', '#5d6b3a'] },
  { id: 'art-deco', name: 'Art deco', words: 'Art deco: geometric patterns, polished stone, brass, deep green and navy, curved forms, rich timber.', palette: ['#efe6d6', '#b48f4f', '#1f4b43', '#1c2541'] },
  { id: 'tropical', name: 'Tropical modern', words: 'Tropical modern: deep overhangs, timber louvres, exposed concrete, lush planting, open-air living.', palette: ['#eef0e6', '#a8b88a', '#7a5c3e', '#2c3a2e'] },
];

const icon = (body: ReactNode) => (
  <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {body}
  </svg>
);
/** F-259: what most projects start with, one press each. Everything else is under More types. */
const QUICK: { type: string; label: string; hint: string; icon: ReactNode }[] = [
  { type: 'room', label: 'Room', hint: 'One room', icon: icon(<><path d="M4 11V5h16v6" /><path d="M2.5 11h19v7h-19zM5 18v2M19 18v2" /></>) },
  { type: 'flat', label: 'Flat', hint: 'One home, one floor', icon: icon(<><rect x="3.5" y="3.5" width="17" height="17" /><path d="M3.5 12h9v8.5M12.5 3.5v5M16 12h4.5" /></>) },
  { type: 'house', label: 'House', hint: 'A home and garden', icon: icon(<><path d="M3 11l9-7 9 7" /><path d="M5.5 9.5V20h13V9.5M10 20v-6h4v6" /></>) },
  { type: 'apartment-block', label: 'Tower', hint: 'Many floors of homes', icon: icon(<><path d="M7 21V3h10v18M4 21h16" /><path d="M10 7h1M13 7h1M10 11h1M13 11h1M10 15h1M13 15h1M11 21v-3h2v3" /></>) },
  { type: 'township', label: 'Township', hint: 'Buildings, roads and parks', icon: icon(<><path d="M3 20V9h6v11M9 20V4h6v16M15 20v-8h6v8M2 20h20" /><path d="M12 7.5v.01M12 11v.01M12 14.5v.01M6 12.5v.01M6 16v.01M18 15.5v.01" /></>) },
];

/** The guided step's fields, by scope. Every one is optional. */
interface Details {
  bedrooms: number;
  bathrooms: number;
  floors: number;
  size: string;
  plot: string;
  roomType: string;
  flatsPerFloor: number;
  use: string;
  hectares: string;
  openSpace: number;
  fullDesign: number;
}
const NO_DETAILS: Details = { bedrooms: 2, bathrooms: 2, floors: 1, size: '', plot: '', roomType: 'living room', flatsPerFloor: 4, use: 'residential', hectares: '', openSpace: 30, fullDesign: 2 };

/** The guided step as words to add to the brief. Nothing is added for what was not touched. */
function detailWords(scope: Scope, d: Details): string {
  const size = d.size.trim() ? `about ${d.size.trim()} m²` : '';
  switch (scope) {
    case 'room':
      return `One ${d.roomType.trim() || 'room'}${size ? ` of ${size}` : ''}.`;
    case 'flat':
      return `${d.bedrooms} bedroom${d.bedrooms === 1 ? '' : 's'}, ${d.bathrooms} bathroom${d.bathrooms === 1 ? '' : 's'}${size ? `, ${size} in all` : ''}.`;
    case 'house':
      return `${d.bedrooms} bedrooms, ${d.bathrooms} bathrooms, ${d.floors} floor${d.floors === 1 ? '' : 's'}${size ? `, ${size}` : ''}${d.plot.trim() ? `, on a ${d.plot.trim()} m plot` : ''}.`;
    case 'building':
      return `${d.floors} floors, ${d.use.trim() || 'residential'}, ${d.flatsPerFloor} units per floor.`;
    case 'township':
    case 'city':
      return [d.hectares.trim() ? `About ${d.hectares.trim()} hectares.` : '', `${d.openSpace}% open space.`, `Design ${d.fullDesign} building${d.fullDesign === 1 ? '' : 's'} in full, inside and out.`].filter(Boolean).join(' ');
  }
}

function Stepper({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  return (
    <div className="stepper">
      <span>{label}</span>
      <button type="button" aria-label={`Fewer ${label.toLowerCase()}`} onClick={() => onChange(Math.max(min, value - 1))} disabled={value <= min}>
        −
      </button>
      <b aria-live="polite">{value}</b>
      <button type="button" aria-label={`More ${label.toLowerCase()}`} onClick={() => onChange(Math.min(max, value + 1))} disabled={value >= max}>
        +
      </button>
    </div>
  );
}

const MAX_PICTURES = 8;

/** The home page's box, where a project starts. Inside a project the assistant is the one box (F-232). */
export function StartBox({ onStart, busy, secondary }: { onStart: (request: StartRequest) => void; busy: boolean; secondary?: { label: string; onClick: (brief: string, parts: ProjectPart[]) => void } }) {
  const [text, setText] = useState('');
  const [parts, setParts] = useState<ProjectPart[]>([]);
  const scope: Scope | 'auto' = primaryScope(parts) ?? 'auto';
  const area = scope === 'township' || scope === 'city';
  const [more, setMore] = useState(false);
  const quick = parts.length === 1 && parts[0]!.count === 1 && !parts[0]!.name ? parts[0]!.type : null;
  const onlyPlanned = parts.length > 0 && readyParts(parts).length === 0;
  const [guided, setGuided] = useState(false);
  const [details, setDetails] = useState<Details>(NO_DETAILS);
  const [board, setBoard] = useState<string | null>(null);
  const [pictures, setPictures] = useState<string[]>([]);
  const [rich, setRich] = useState(true);
  const [problem, setProblem] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const set = <K extends keyof Details>(key: K, value: Details[K]) => setDetails((d) => ({ ...d, [key]: value }));

  const addPictures = useCallback(async (files: Iterable<Blob>) => {
    setProblem('');
    try {
      const shrunk = await Promise.all([...files].filter((f) => f.type.startsWith('image/')).map(shrinkPicture));
      setPictures((list) => {
        const next = [...list, ...shrunk];
        if (next.length > MAX_PICTURES) setProblem(`Up to ${MAX_PICTURES} pictures.`);
        return next.slice(0, MAX_PICTURES);
      });
    } catch {
      setProblem('That picture could not be read. Try a JPEG or PNG.');
    }
  }, []);

  const brief = () => {
    const words = text.trim();
    const extra = guided && scope !== 'auto' ? detailWords(scope, details) : '';
    return [words, extra].filter(Boolean).join('\n');
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (parts.length === 0) return;
    const full = [brief(), partsWords(parts)].filter(Boolean).join('\n');
    if (!onlyPlanned && !full && pictures.length === 0) return;
    const chosen = BOARDS.find((b) => b.id === board);
    const extra = [...new Set(readyParts(parts).map((p) => typeOf(p.type)?.extra).filter((k): k is 'electrical' | 'plumbing' | 'utilities' => !!k))];
    onStart({ brief: full || 'Build what these pictures show.', parts, ...(scope !== 'auto' ? { scope } : {}), images: pictures, ...(chosen ? { board: chosen.words } : {}), ...(extra.length ? { outputs: [...BASE_OUTPUTS, ...extra] } : {}), ...(rich ? {} : { look: 'standard' as const }) });
  };

  return (
    <form className="start" onSubmit={submit}>
      <section className="quick-types" aria-labelledby="quick-title">
        <h2 id="quick-title">What are you starting with?</h2>
        <p className="muted small">One thing is enough. You can add more to the project at any time, and grow it into a township.</p>
        <div className="quick-row" role="group" aria-labelledby="quick-title">
          {QUICK.map((q) => (
            <button key={q.type} type="button" className="quick-type" aria-pressed={quick === q.type} onClick={() => (setParts([{ type: q.type, count: 1 }]), setMore(false))}>
              {q.icon}
              <strong>{q.label}</strong>
              <span className="muted small">{q.hint}</span>
            </button>
          ))}
        </div>
        <button type="button" className="button quiet" aria-expanded={more} onClick={() => setMore((m) => !m)}>
          {more ? 'Fewer types' : 'More types'}
        </button>
        {!more && !quick && parts.length > 0 && <span className="muted small"> Chosen: {parts.map((p) => `${p.name ?? typeOf(p.type)?.label ?? ''}${p.count > 1 ? ` × ${p.count}` : ''}`).join(', ')}</span>}
      </section>
      {more && <TypePicker parts={parts} onChange={setParts} />}
      <div
        className="start-box"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void addPictures(e.dataTransfer.files);
        }}
      >
        <label htmlFor="start-brief" className="visually-hidden">
          Describe what you want to build
        </label>
        <textarea
          id="start-brief"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            const files = [...e.clipboardData.files];
            if (files.length) void addPictures(files);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(e);
          }}
          placeholder={area ? 'Describe the township: how many buildings and which ones to walk into, the roads, a train, a park with a merry-go-round. Add photos of buildings, streets and rooms you like.' : 'Describe what you want to build: who it is for, the rooms, the size and the look. Add photos you like, a sketch or a plan.'}
        />
        {pictures.length > 0 && (
          <div className="start-pictures">
            {pictures.map((url, i) => (
              <figure key={i}>
                <img src={url} alt={`Reference ${i + 1}`} />
                <button type="button" aria-label={`Remove reference ${i + 1}`} onClick={() => setPictures((list) => list.filter((_, j) => j !== i))}>
                  ×
                </button>
              </figure>
            ))}
          </div>
        )}
        <div className="start-row">
          <button type="button" className="button quiet" onClick={() => picker.current?.click()} title="Photos you like, a sketch, a site photo or a printed plan">
            Add pictures
          </button>
          <input
            ref={picker}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files) void addPictures(e.target.files);
              e.target.value = '';
            }}
          />
          {scope !== 'auto' && (
            <button type="button" className="button quiet" aria-expanded={guided} onClick={() => setGuided((g) => !g)}>
              {guided ? 'Hide details' : 'Add details'}
            </button>
          )}
          <span className="start-also" role="group" aria-label="Also design">
            <button type="button" className="scope-chip" aria-pressed={rich} title="The AI designs every room for your brief: its own furniture, materials and light. Turn it off for ready-made furniture, which is quicker and uses fewer AI calls." onClick={() => setRich((r) => !r)}>
              {rich ? '✓ ' : '+ '}Designed for my brief
            </button>
          </span>
          <span className="spacer" />
          {secondary && (
            <button type="button" className="button quiet" disabled={busy || !brief() || parts.length === 0} onClick={() => secondary.onClick(brief(), parts)} title="Talk it through with the assistant first">
              {secondary.label}
            </button>
          )}
          <button className="button primary" disabled={busy || parts.length === 0 || (!onlyPlanned && !brief() && !partsWords(parts) && pictures.length === 0)} title={parts.length === 0 ? 'Choose what you are starting with first' : undefined}>
            {busy ? 'Starting…' : onlyPlanned ? 'Create project' : 'Build it'}
          </button>
        </div>
      </div>
      {problem && (
        <p className="notice bad" role="alert">
          {problem}
        </p>
      )}

      {guided && scope !== 'auto' && (
        <fieldset className="guided">
          <legend>Details for a {SCOPES.find((s) => s.id === scope)!.label.toLowerCase()} (optional)</legend>
          {scope === 'room' && (
            <>
              <label className="field-inline">
                Room
                {/* F-222: any room, in the person's words; the AI reads it. */}
                <input value={details.roomType} onChange={(e) => set('roomType', e.target.value)} placeholder="living room, home gym, prayer room…" />
              </label>
              <label className="field-inline">
                Size, m²
                <input inputMode="decimal" value={details.size} onChange={(e) => set('size', e.target.value)} placeholder="16" />
              </label>
            </>
          )}
          {(scope === 'flat' || scope === 'house') && (
            <>
              <Stepper label="Bedrooms" value={details.bedrooms} min={0} max={8} onChange={(n) => set('bedrooms', n)} />
              <Stepper label="Bathrooms" value={details.bathrooms} min={1} max={6} onChange={(n) => set('bathrooms', n)} />
              {scope === 'house' && <Stepper label="Floors" value={details.floors} min={1} max={4} onChange={(n) => set('floors', n)} />}
              <label className="field-inline">
                Size, m²
                <input inputMode="decimal" value={details.size} onChange={(e) => set('size', e.target.value)} placeholder="90" />
              </label>
              {scope === 'house' && (
                <label className="field-inline">
                  Plot, m
                  <input value={details.plot} onChange={(e) => set('plot', e.target.value)} placeholder="12 × 20" />
                </label>
              )}
            </>
          )}
          {scope === 'building' && (
            <>
              <Stepper label="Floors" value={details.floors} min={2} max={80} onChange={(n) => set('floors', n)} />
              <Stepper label="Per floor" value={details.flatsPerFloor} min={1} max={16} onChange={(n) => set('flatsPerFloor', n)} />
              <label className="field-inline">
                Use
                {/* F-222: any use, in the person's words; the AI reads it. */}
                <input value={details.use} onChange={(e) => set('use', e.target.value)} placeholder="flats, offices, hospital, school…" />
              </label>
            </>
          )}
          {(scope === 'township' || scope === 'city') && (
            <>
              <label className="field-inline">
                Area, hectares
                <input inputMode="decimal" value={details.hectares} onChange={(e) => set('hectares', e.target.value)} placeholder={scope === 'city' ? '2000' : '20'} />
              </label>
              <Stepper label="Open space %" value={details.openSpace} min={0} max={80} onChange={(n) => set('openSpace', n)} />
              <Stepper label="Buildings to walk into" value={details.fullDesign} min={0} max={3} onChange={(n) => set('fullDesign', n)} />
            </>
          )}
        </fieldset>
      )}

      <div className="boards" aria-label="Starter styles">
        <span className="muted small">Style</span>
        {BOARDS.map((b) => (
          <button key={b.id} type="button" className="board-chip" aria-pressed={board === b.id} title={b.words} onClick={() => setBoard(board === b.id ? null : b.id)}>
            <span className="swatches" aria-hidden="true">
              {b.palette.map((c) => (
                <i key={c} style={{ background: c }} />
              ))}
            </span>
            {b.name}
          </button>
        ))}
      </div>

      {area && <p className="muted small">4 to 8 photos work best: building fronts, an entrance, a street, a park and a room. The AI matches them. A township takes from 20 minutes to over an hour.</p>}
      <div className="examples" aria-label="Examples">
        {EXAMPLES[scope].map((example) => (
          <button key={example} type="button" className="chip" onClick={() => setText(example)}>
            {example}
          </button>
        ))}
      </div>
    </form>
  );
}
