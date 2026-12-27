import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

type Hsv = [number, number, number];
export const toRgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
export const toHex = (rgb: readonly number[]) => `#${rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
export function rgbToHsv([r, g, b]: readonly [number, number, number]): Hsv {
  const [max, min] = [Math.max(r, g, b), Math.min(r, g, b)];
  const d = max - min;
  const h = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, max === 0 ? 0 : d / max, max / 255];
}
export function hsvToRgb([h, s, v]: Hsv): [number, number, number] {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255;
  };
  return [f(5), f(3), f(1)];
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** F-274: any colour: by eye on the square and the hue bar, or exactly by its red, green and blue or its hex code. */
export function ColourPicker({ value, onChange }: { value: string; onChange: (hex: string) => void }) {
  // Kept here too, as grey has no hue of its own: the bar must not jump back while the square is dragged.
  const [hsv, setHsv] = useState<Hsv>(() => rgbToHsv(toRgb(value)));
  const [typed, setTyped] = useState(value);
  const square = useRef<HTMLDivElement>(null);
  const own = useRef(value);
  useEffect(() => {
    setTyped(value);
    if (own.current === value) return;
    own.current = value;
    setHsv(rgbToHsv(toRgb(value)));
  }, [value]);
  const set = (next: Hsv) => {
    const hex = toHex(hsvToRgb(next));
    setHsv(next);
    own.current = hex;
    onChange(hex);
  };
  const [h, s, v] = hsv;
  const rgb = toRgb(value);
  const drag = (e: PointerEvent) => {
    const box = square.current!.getBoundingClientRect();
    set([h, clamp((e.clientX - box.left) / box.width), 1 - clamp((e.clientY - box.top) / box.height)]);
  };
  const key = (e: KeyboardEvent) => {
    const by = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] } as Record<string, [number, number]>)[e.key];
    if (!by) return;
    e.preventDefault();
    e.stopPropagation();
    const step = e.shiftKey ? 0.1 : 0.02;
    set([h, clamp(s + by[0] * step), clamp(v + by[1] * step)]);
  };
  return (
    <div className="cp">
      <div
        ref={square}
        className="cp-square"
        style={{ backgroundColor: `hsl(${h} 100% 50%)` }}
        role="slider"
        tabIndex={0}
        aria-label="Strength and brightness"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(s * 100)}
        aria-valuetext={`Strength ${Math.round(s * 100)}%, brightness ${Math.round(v * 100)}%`}
        onKeyDown={key}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag(e);
        }}
        onPointerMove={(e) => e.buttons && drag(e)}
      >
        <span style={{ left: `${s * 100}%`, top: `${(1 - v) * 100}%`, background: value }} />
      </div>
      <input type="range" className="cp-hue" aria-label="Hue" min="0" max="359" step="1" value={Math.round(h)} onChange={(e) => set([Number(e.target.value), s, v])} />
      <div className="cp-fields">
        {(['R', 'G', 'B'] as const).map((name, i) => (
          <label key={name}>
            <input
              type="number"
              min="0"
              max="255"
              aria-label={['Red', 'Green', 'Blue'][i]}
              value={rgb[i]}
              onChange={(e) => {
                const next = [...rgb];
                next[i] = Number(e.target.value) || 0;
                onChange(toHex(next));
              }}
            />
            <span aria-hidden="true">{name}</span>
          </label>
        ))}
        <label className="cp-hex">
          <input
            value={typed}
            maxLength={7}
            spellCheck={false}
            aria-label="Hex code"
            onChange={(e) => {
              setTyped(e.target.value);
              const hex = e.target.value.trim().replace(/^#?/, '#').toLowerCase();
              if (/^#[0-9a-f]{6}$/.test(hex)) onChange(hex);
            }}
            onBlur={() => setTyped(value)}
          />
          <span aria-hidden="true">Hex</span>
        </label>
      </div>
    </div>
  );
}
