/**
 * F-209: choose what the project is made of. Categories along the top, the types of the open category as
 * cards, and under them the parts chosen so far, each with a name and a count. One project can hold many
 * parts of many types. A type that is not built yet can be chosen too: it is kept, and says what it will do.
 */
import { useState } from 'react';
import type { ProjectPart } from './api.js';
import { CATEGORIES, typeOf, typesIn } from './catalog.js';

export function StatusBadge({ planned }: { planned: boolean }) {
  return <span className={`type-badge ${planned ? 'planned' : 'ready'}`}>{planned ? 'Planned' : 'Ready'}</span>;
}

export function TypePicker({ parts, onChange }: { parts: ProjectPart[]; onChange: (parts: ProjectPart[]) => void }) {
  const [category, setCategory] = useState(CATEGORIES[0]!.id);
  const open = CATEGORIES.find((c) => c.id === category)!;
  const chosen = (id: string) => parts.filter((p) => p.type === id).length;

  // Adding a type already chosen, with no name of its own, raises its count: ten towers are one row.
  const add = (id: string) => {
    const same = parts.findIndex((p) => p.type === id && !p.name);
    onChange(same >= 0 ? parts.map((p, i) => (i === same ? { ...p, count: Math.min(999, p.count + 1) } : p)) : [...parts, { type: id, count: 1 }]);
  };
  const patch = (index: number, change: Partial<ProjectPart>) => onChange(parts.map((p, i) => (i === index ? { ...p, ...change } : p)));
  const drop = (index: number) => onChange(parts.filter((_, i) => i !== index));

  return (
    <section className="type-picker" aria-label="More types">
      <div className="type-head">
        <h3>More types</h3>
        <p className="muted small">Choose as many as you like. You can add more to the project at any time.</p>
      </div>
      <div className="type-cats" role="tablist" aria-label="Categories">
        {CATEGORIES.map((c) => {
          const n = parts.filter((p) => typeOf(p.type)?.category === c.id).length;
          return (
            <button key={c.id} type="button" role="tab" aria-selected={c.id === category} className="type-cat" onClick={() => setCategory(c.id)}>
              {c.label}
              {n > 0 && <span className="type-count">{n}</span>}
            </button>
          );
        })}
      </div>
      <p className="muted small type-blurb">{open.blurb}</p>
      <div className="type-grid" role="group" aria-label={open.label}>
        {typesIn(category).map((t) => (
          <button key={t.id} type="button" className="type-card" aria-pressed={chosen(t.id) > 0} onClick={() => add(t.id)} title={t.status === 'planned' ? `${t.hint} Not built yet: it is kept with the project and shows what it will do.` : t.hint}>
            <span className="type-card-top">
              <strong>{t.label}</strong>
              <StatusBadge planned={t.status === 'planned'} />
            </span>
            <span className="muted small">{t.hint}</span>
            {/* F-216: a planned type is kept with the project but builds nothing yet, and its card says so. */}
            <span className="type-add">
              {t.status === 'planned' ? (chosen(t.id) > 0 ? 'Noted · not built yet' : '+ Note it for later') : chosen(t.id) > 0 ? `${chosen(t.id)} added · add another` : '+ Add'}
            </span>
          </button>
        ))}
      </div>

      {parts.length === 0 ? (
        <p className="type-empty" role="status">
          Nothing chosen yet. Pick at least one above to go on.
        </p>
      ) : (
        <ul className="type-parts" aria-label="Chosen for this project">
          {parts.map((part, index) => {
            const type = typeOf(part.type);
            if (!type) return null;
            return (
              <li key={`${part.type}-${index}`} className="type-part">
                <span className="type-part-name">
                  {type.label} <StatusBadge planned={type.status === 'planned'} />
                </span>
                <input
                  aria-label={`Name for ${type.label}`}
                  placeholder="Name (optional), e.g. Tower A"
                  value={part.name ?? ''}
                  maxLength={120}
                  onChange={(e) => patch(index, e.target.value ? { name: e.target.value } : { name: undefined })}
                />
                <span className="type-stepper" role="group" aria-label={`How many ${type.label}`}>
                  <button type="button" aria-label="Fewer" disabled={part.count <= 1} onClick={() => patch(index, { count: part.count - 1 })}>
                    −
                  </button>
                  <output>{part.count}</output>
                  <button type="button" aria-label="More" disabled={part.count >= 999} onClick={() => patch(index, { count: part.count + 1 })}>
                    +
                  </button>
                </span>
                <button type="button" className="icon-button" aria-label={`Remove ${type.label}`} title="Remove" onClick={() => drop(index)}>
                  ×
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
