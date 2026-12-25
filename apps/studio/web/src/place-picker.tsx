/**
 * F-210: set a project in any country or city. Type a place, a currency code or a currency name and pick
 * from what matches; a city sets its country, which is what the project keeps (units, currency, rules).
 */
import { useEffect, useId, useRef, useState } from 'react';
import { api } from './api.js';

export interface Place {
  kind: 'country' | 'city';
  id: string;
  label: string;
  currency: string;
}

export function PlacePicker({ value, label, currency, onChange }: { value: string; label: string; currency: string; onChange: (regionId: string) => void }) {
  const listId = useId();
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  /** Null until the first answer, so "nothing matches" is not said while still looking. */
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const found = places ?? [];
  const chosen = currency ? `${label} (${currency})` : label;
  const close = () => {
    setOpen(false);
    setText('');
  };

  useEffect(() => {
    if (!open) return;
    let live = true;
    const timer = setTimeout(() => {
      api<{ places: Place[] }>(`/places?q=${encodeURIComponent(text)}`)
        .then((reply) => {
          if (!live) return;
          setPlaces(reply.places);
          setActive(0);
        })
        .catch(() => live && setPlaces([]));
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [text, open]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && close();
    window.addEventListener('mousedown', away);
    return () => window.removeEventListener('mousedown', away);
  }, [open]);

  // The arrow keys keep the marked place in sight.
  useEffect(() => {
    if (open) list.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const pick = (place: Place) => {
    onChange(place.id);
    close();
  };
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      if (open) setActive((i) => Math.max(0, Math.min(found.length - 1, i + 1)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && open && found[active]) {
      e.preventDefault();
      pick(found[active]!);
    } else if (e.key === 'Escape' || e.key === 'Tab') close();
  };

  return (
    <div className={`place-picker${open ? ' open' : ''}`} ref={box}>
      <input
        ref={field}
        id="region"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && found[active] ? `${listId}-${active}` : undefined}
        autoComplete="off"
        placeholder="Search a country, city or currency"
        value={open ? text : chosen}
        data-region={value}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onChange={(e) => {
          // Typing while closed starts a new search, not an edit of the chosen place's name.
          setText(open ? e.target.value : e.target.value.replace(chosen, ''));
          setOpen(true);
        }}
        onKeyDown={key}
      />
      <button
        type="button"
        className="place-arrow"
        tabIndex={-1}
        aria-hidden="true"
        onMouseDown={(e) => {
          e.preventDefault();
          if (open) close();
          else {
            field.current?.focus();
            setOpen(true);
          }
        }}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {open && places && (
        <ul ref={list} id={listId} className="place-list" role="listbox" aria-label="Places">
          {places.length === 0 ? (
            <li role="option" aria-disabled="true" aria-selected={false} className="place-none muted small">No country, city or currency matches “{text}”.</li>
          ) : (
            places.map((p, i) => (
              <li key={`${p.kind}-${p.label}`} id={`${listId}-${i}`} role="option" aria-selected={p.kind === 'country' && p.id === value} className={i === active ? 'active' : ''} onMouseDown={(e) => (e.preventDefault(), pick(p))} onMouseEnter={() => setActive(i)}>
                <span>
                  {p.label}
                  {p.kind === 'city' ? <span className="muted small"> · city</span> : null}
                </span>
                <span className="muted small">
                  {p.kind === 'country' && p.id === value ? 'Chosen · ' : ''}
                  {p.currency}
                </span>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
