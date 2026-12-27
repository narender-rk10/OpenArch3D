/**
 * F-259: the Map page. One project can hold a township and any number of flats, houses, towers and schools on it.
 * This page shows the map with everything standing on it beside a list of the same things, and is where more is
 * added: every Add puts words in the assistant's message. A project can start with one flat and gain a township later,
 * or start as one (F-261). It takes the place of the two Parts pages.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { AreaEditor, type MapFocus } from './area-editor.js';
import { api, type Project, type ProjectPart } from './api.js';
import { askAssistant } from './ask.js';
import { AskCard } from './ask-card.js';
import { typeOf, type ProjectType } from './catalog.js';
import { StatusBadge } from './type-picker.js';

interface DistrictView {
  name: string;
  svg: string;
  totals: { builtArea: number; fsi: number; openSpaceShare: number };
  maxFsi?: number;
  roads: { name: string; kind: string; width: number }[];
  rails: { name: string; kind: string; level: string }[];
  parcels: { name: string; zone: string; area: number; floors: number; fsi: number; building?: string }[];
  objects: { name: string; placeId: string; elevation: number }[];
  items?: { name: string; itemId: string }[];
}
interface Entry {
  id: string;
  label: string;
  name: string;
  summary: string;
  depth: number;
}
interface MapData {
  district: DistrictView | null;
  parts?: { entries: Entry[]; issues: { partId: string; message: string; hint: string }[] } | null;
  /** The building the Plan and Services pages show. */
  main?: string | null;
  /** F-260: the buildings no one walks into: plain blocks, or drawn by the AI. */
  streets?: 'plain' | 'drawn' | null;
}

/** What Add offers. Each puts the start of a sentence in the assistant's message, to finish and send. */
const ADD: { label: string; words: string }[] = [
  { label: 'A house or villa', words: 'Add a house to this project: ' },
  { label: 'A tower or apartment block', words: 'Add a tower to this project: ' },
  { label: 'An office, shop or school', words: 'Add another building to this project: ' },
];
const ADD_TO_MAP: { label: string; words: string }[] = [
  { label: 'A park', words: 'Add a park to the map, ' },
  { label: 'A road', words: 'Add a road to the map, ' },
  { label: 'A train, ride or statue', words: 'Add to the township: ' },
];
const DRAW = 'Draw the buildings of this township. They should look like ';
const DRAW_AGAIN = 'Draw the buildings of this township again, but ';
const ROUND_IT = 'Plan a township round this building, with ';

function AddMenu({ hasMap }: { hasMap: boolean }) {
  const items = hasMap ? [...ADD, ...ADD_TO_MAP] : [...ADD, { label: 'A township round it', words: ROUND_IT }];
  return (
    <details className="menu map-add">
      <summary className="button primary">Add</summary>
      <div className="menu-list" role="menu">
        {items.map((item) => (
          <button key={item.label} type="button" role="menuitem" onClick={() => askAssistant(item.words)}>
            {item.label}
          </button>
        ))}
      </div>
    </details>
  );
}

/** A type chosen for the project that is not built yet: what it will do, said plainly. */
function PlannedCard({ type, part, onRemove }: { type: ProjectType; part: ProjectPart; onRemove: () => void }) {
  return (
    <section className="card planned-card">
      <h3>
        {part.name || type.label} <StatusBadge planned />
      </h3>
      <p className="muted small">This is not built yet, so nothing is made for it today. Here is what it will do:</p>
      <ul className="small">
        {(type.will ?? []).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <button type="button" className="button quiet" onClick={onRemove}>
        Remove from this project
      </button>
    </section>
  );
}

/** The numbers behind the map: its sheet, its plots and its objects. */
function MapNumbers({ d }: { d: DistrictView }) {
  // The sheet is drawn on the server; showing it as a picture keeps its text from ever running as markup.
  const sheet = useMemo(() => URL.createObjectURL(new Blob([d.svg], { type: 'image/svg+xml' })), [d.svg]);
  useEffect(() => () => URL.revokeObjectURL(sheet), [sheet]);
  return (
    <details className="map-numbers">
      <summary>Plan sheet and numbers</summary>
      <p className="muted small">
        Built-up {Math.round(d.totals.builtArea).toLocaleString()} m² · FSI {d.totals.fsi.toFixed(2)}
        {d.maxFsi !== undefined ? ` of ${d.maxFsi}` : ''} · open space {(d.totals.openSpaceShare * 100).toFixed(1)} % · {d.roads.length} roads · {d.rails.length} rail lines · {d.objects.length} objects
      </p>
      <img className="district-sheet" src={sheet} alt={`Plan sheet of ${d.name}`} />
      {d.parcels.length > 0 && (
        <div className="map-table">
          <table className="schedule">
            <thead>
              <tr>
                <th>Plot</th>
                <th>Use</th>
                <th>Area</th>
                <th>Floors</th>
                <th>FSI</th>
                <th>Building</th>
              </tr>
            </thead>
            <tbody>
              {d.parcels.map((p, i) => (
                <tr key={`${p.name}-${i}`}>
                  <td>{p.name}</td>
                  <td>{p.zone}</td>
                  <td>{p.area.toLocaleString()} m²</td>
                  <td>{p.floors || '–'}</td>
                  <td className={d.maxFsi !== undefined && p.fsi > d.maxFsi ? 'bad' : ''}>{p.floors ? p.fsi.toFixed(2) : '–'}</td>
                  <td>{p.building ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(d.items?.length ?? 0) > 0 && <p className="small">Placed outdoors: {[...new Set(d.items!.map((i) => i.name))].join(', ')}.</p>}
      {d.objects.length > 0 && (
        <ul className="district-objects">
          {d.objects.map((o) => (
            <li key={o.placeId}>
              {o.name}
              {o.elevation > 3 ? ' (on the viaduct)' : ''}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

export function MapTab({ project, version, working, go, onChanged, onProject, onWalk }: { project: Project; version: number; working: boolean; go: (to: string) => void; onChanged: () => void; onProject: () => void; onWalk: (building: { buildingId: string; name: string }) => void }) {
  const [data, setData] = useState<MapData | null>(null);
  const [error, setError] = useState('');
  const [focus, setFocus] = useState<MapFocus | null>(null);
  useEffect(() => {
    let live = true;
    api<MapData>(`/projects/${project.id}/district`)
      .then((result) => {
        if (!live) return;
        setData(result);
        setError('');
      })
      .catch((failure: Error) => live && setError(failure.message));
    return () => {
      live = false;
    };
  }, [project.id, project.specId, version]);

  const chosen = project.types ?? [];
  const planned = chosen.flatMap((part, index) => {
    const type = typeOf(part.type);
    return type?.status === 'planned' ? [{ part, type, index }] : [];
  });
  const removeType = async (index: number) => {
    try {
      await api(`/projects/${project.id}/types`, { types: chosen.filter((_, i) => i !== index) }, 'PUT');
      onProject();
    } catch (failure) {
      setError((failure as Error).message);
    }
  };
  const later = planned.map(({ part, type, index }) => <PlannedCard key={`${type.id}-${index}`} type={type} part={part} onRemove={() => void removeType(index)} />);
  const problem = error && (
    <p className="notice bad" role="alert">
      {error}
    </p>
  );

  if (!project.specId) {
    return (
      <div className="stack">
        {problem}
        {chosen.length === 0 || planned.length < chosen.length ? (
          <section className="card map-empty">
            <h2>{working ? 'The assistant is on it' : 'Nothing is here yet'}</h2>
            <p className="muted" role="status">
              {working
                ? 'What you asked for appears here as soon as it is made.'
                : 'Tell the assistant what to make first. You can add more to this project later, and grow it into a township.'}
            </p>
            {!working && (
              <button type="button" className="button primary" onClick={() => askAssistant('')}>
                Ask the assistant
              </button>
            )}
          </section>
        ) : null}
        {later}
      </div>
    );
  }
  if (!data) return problem || <div className="placeholder">Loading the map…</div>;

  const d = data.district;
  const entries = data.parts?.entries ?? [];
  const buildings = entries.filter((e) => /^building:[^/]+$/.test(e.id));
  const plots = entries.filter((e) => e.id.startsWith('plot:'));
  const idOf = (e: Entry) => e.id.slice(e.id.indexOf(':') + 1);
  const show = (kind: MapFocus['kind'], id: string) => setFocus((now) => ({ kind, id, turn: (now?.turn ?? 0) + 1 }));
  const named = (e: Entry, kind: MapFocus['kind']): ReactNode =>
    d ? (
      <button type="button" className="map-item-name" title={`Show ${e.name} on the map`} aria-pressed={focus?.kind === kind && focus.id === idOf(e)} onClick={() => show(kind, idOf(e))}>
        {e.name}
      </button>
    ) : (
      <strong className="map-item-name">{e.name}</strong>
    );

  const list = (
    <section className="map-list" aria-label="In this project">
      <h3>In this project</h3>
      {buildings.length === 0 ? (
        <p className="muted small">No building of yours yet. Press Add, or choose an old building on the map to replace it.</p>
      ) : (
        <ul>
          {buildings.map((b) => {
            const inside = entries.filter((e) => e.id.startsWith(`${b.id}/`) && !/\/room:/.test(e.id));
            return (
              <li key={b.id} className="map-item">
                {named(b, 'building')}
                <span className="muted small">{b.summary}</span>
                {inside.length > 1 && (
                  <details>
                    <summary>Floors and homes</summary>
                    <ul className="map-inside small">
                      {inside.slice(0, 120).map((e) => (
                        <li key={e.id} className={/\/unit:/.test(e.id) ? 'unit' : ''}>
                          {e.name} <span className="muted">{e.summary}</span>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                <span className="map-item-actions">
                  {idOf(b) === data.main && (
                    <button type="button" className="button" onClick={() => go(`/s/${project.id}/plan`)}>
                      Open plan
                    </button>
                  )}
                  <button type="button" className="button" onClick={() => onWalk({ buildingId: idOf(b), name: b.name })}>
                    Walk inside
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {buildings.length > 1 && <p className="muted small">The Plan and Services pages show {buildings.find((b) => idOf(b) === data.main)?.name ?? 'the first building'}. The others can be walked for now.</p>}
      {plots.length > 0 && (
        <details>
          <summary>
            {plots.length} {plots.length === 1 ? 'plot' : 'plots'}
          </summary>
          <ul>
            {plots.slice(0, 400).map((p) => (
              <li key={p.id} className="map-item">
                {named(p, 'plot')}
                <span className="muted small">{p.summary}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
  const issues = data.parts?.issues ?? [];

  return (
    <div className="map-page">
      <div className="map-head">
        <div>
          <h2>{d ? d.name : project.title}</h2>
          <p className="muted small">{d ? 'Press Add for something new, or choose anything on the map to change it.' : 'Everything you make is listed here. Add more whenever you like.'}</p>
        </div>
        <div className="map-head-actions">
          {d && data.streets && (
            <button type="button" className="button" onClick={() => askAssistant(data.streets === 'drawn' ? DRAW_AGAIN : DRAW)}>
              {data.streets === 'drawn' ? 'Change how its buildings look' : 'Draw its buildings'}
            </button>
          )}
          <AddMenu hasMap={!!d} />
        </div>
      </div>
      {problem}
      {issues.length > 0 && (
        <ul className="notice bad map-issues">
          {issues.slice(0, 5).map((issue, i) => (
            <li key={i}>
              {issue.message} {issue.hint}
            </li>
          ))}
        </ul>
      )}
      {d ? (
        <>
          <AreaEditor project={project} version={version} onChanged={onChanged} list={list} focus={focus} />
          <MapNumbers d={d} />
        </>
      ) : (
        <>
          <div className="card">{list}</div>
          {buildings.length > 0 && (
            <AskCard title="Build a township round it" ideas={[{ label: 'Plan a township', words: ROUND_IT }]}>
              Give it streets, other buildings, a park, even a train, and walk out of its door. Tell the assistant what you want, with photos if you have them.
            </AskCard>
          )}
        </>
      )}
      {later}
    </div>
  );
}
