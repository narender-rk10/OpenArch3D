import { useState, type ReactNode } from 'react';
import { ColourPicker } from './colour-picker.js';
import { hexOf, nameOf, PAINT_SURFACES, type PaintMode } from './paint-areas.js';

const MODES: { id: PaintMode; label: string; hint: string; icon: ReactNode }[] = [
  { id: 'surface', label: 'One surface', hint: 'Click a wall, floor, door or window to paint it.', icon: <path d="M4 11l7-7 8 8-7 7a2 2 0 01-2.800 0L4 13.800A2 2 0 014 11zM4.500 12h14M20 15c1 1.500 1.500 2.400 1.500 3.200a1.500 1.500 0 01-3 0c0-.8.500-1.700 1.500-3.200z" /> },
  { id: 'room', label: 'All walls', hint: 'Click in a room to paint all its walls. Click an outside wall for the whole outside.', icon: <path d="M4 20V8l8-5 8 5v12zM4 8l8 4 8-4M12 12v8" /> },
  { id: 'ceiling', label: 'Ceiling', hint: 'Click in a room to paint its ceiling. It shows in the walkthrough.', icon: <path d="M3 5h18M6 5v4h12V5M12 9v3M8 15l4-3 4 3" /> },
  { id: 'erase', label: 'Eraser', hint: 'Click what was painted to take the paint off.', icon: <path d="M8 20h12M5 15l9-10 6 5-8 10H8zM9.500 10l6 5" /> },
  { id: 'pick', label: 'Dropper', hint: 'Click a surface to take up its paint.', icon: <path d="M14 6l4 4M12.500 7.500l4 4L8 20H4v-4zM15 5l2-2a2 2 0 013 0l1 1a2 2 0 010 3l-2 2z" /> },
];
export const modeHint = (mode: PaintMode) => MODES.find((m) => m.id === mode)!.hint;

const GROUPS = { colour: 'Colours', wood: 'Wood', tile: 'Tile', stone: 'Stone', brick: 'Brick', plaster: 'Plaster', fabric: 'Fabric' } as const;
type Group = keyof typeof GROUPS;
/** Paints people often choose, light to deep. */
const PALETTE: [string, string][] = [
  ['#f7f4ec', 'Soft white'], ['#e9dfcc', 'Cream'], ['#d9c7a8', 'Sand'], ['#c9a184', 'Clay'], ['#b5573a', 'Terracotta'], ['#7a2f2b', 'Brick red'],
  ['#f0d48a', 'Butter'], ['#d9a441', 'Mustard'], ['#a9b89a', 'Sage'], ['#6f8565', 'Olive green'], ['#2f4a3c', 'Forest'], ['#cfdfe3', 'Mist'],
  ['#8fb0bf', 'Dusty blue'], ['#3e5c76', 'Denim'], ['#22324a', 'Navy'], ['#e6c9c5', 'Blush'], ['#a98aa6', 'Mauve'], ['#8a8a86', 'Mid grey'], ['#4a4b4d', 'Graphite'], ['#1f2022', 'Black'],
];

const pressed = (on: boolean) => ({ 'aria-pressed': on });

/** F-274: what to paint with, and how much one click paints. */
export function PaintPanel({ finish, mode, recent, onFinish, onMode, onClose }: {
  finish: string;
  mode: PaintMode;
  /** Finishes used in this project lately, newest first. */
  recent: string[];
  onFinish: (finish: string) => void;
  onMode: (mode: PaintMode) => void;
  onClose: () => void;
}) {
  const [group, setGroup] = useState<Group>(() => PAINT_SURFACES.find((s) => s.id === finish)?.group ?? 'colour');
  const surface = (id: string, name: string, background: string) => (
    <li key={id}>
      <button type="button" className="pp-surface" title={name} {...pressed(finish === id)} onClick={() => onFinish(id)}>
        <span style={{ background }} />
        <small>{name}</small>
      </button>
    </li>
  );
  const picture = (id: string) => {
    const s = PAINT_SURFACES.find((x) => x.id === id);
    return s ? `${s.hex} center / cover url(/surfaces/${s.set}/color.jpg)` : hexOf(id);
  };
  const dot = (id: string, name: string) => <button key={id} type="button" className="pp-dot" title={name} aria-label={name} {...pressed(finish === id)} style={{ background: picture(id) }} onClick={() => onFinish(id)} />;
  return (
    <div className="fp pp">
      <div className="fp-head">
        <h2>Paint</h2>
        <button type="button" className="button quiet small" onClick={onClose}>Close</button>
      </div>
      <div className="pp-modes" role="group" aria-label="What a click paints">
        {MODES.map((m) => (
          <button key={m.id} type="button" title={m.hint} {...pressed(mode === m.id)} onClick={() => onMode(m.id)}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{m.icon}</svg>
            <small>{m.label}</small>
          </button>
        ))}
      </div>
      <div className="pp-now">
        <span style={{ background: picture(finish) }} />
        <strong>{nameOf(finish)}</strong>
      </div>
      <div className="pp-groups" role="group" aria-label="Kind of finish">
        {(Object.keys(GROUPS) as Group[]).map((g) => (
          <button key={g} type="button" {...pressed(group === g)} onClick={() => setGroup(g)}>{GROUPS[g]}</button>
        ))}
      </div>
      {group === 'colour' ? (
        <>
          <ColourPicker value={hexOf(finish)} onChange={(hex) => onFinish(`paint-${hex}`)} />
          <div className="pp-dots" role="group" aria-label="Ready colours">{PALETTE.map(([hex, name]) => dot(`paint-${hex}`, name))}</div>
        </>
      ) : (
        <ul className="fp-list">{PAINT_SURFACES.filter((s) => s.group === group).map((s) => surface(s.id, s.name, picture(s.id)))}</ul>
      )}
      {recent.length > 0 && (
        <>
          <h3 className="pp-title">Used here</h3>
          <div className="pp-dots" role="group" aria-label="Used here">{recent.map((id) => dot(id, nameOf(id)))}</div>
        </>
      )}
    </div>
  );
}
