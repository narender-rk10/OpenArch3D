/** F-243: the key to a drawing's colours, shared by the Services page and the reports' 3D (F-245). */
import { useCallback, useRef, useState } from 'react';
import './colour-key.css';

/** Whether the editor is too narrow for its lists to stand beside the drawing, as model-editor.css has it. */
export function useNarrow(under = 860): [(el: HTMLElement | null) => void, boolean] {
  const [narrow, setNarrow] = useState(false);
  const watch = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLElement | null) => {
    watch.current?.disconnect();
    if (!el) return;
    watch.current = new ResizeObserver(() => setNarrow(el.clientWidth <= under));
    watch.current.observe(el);
  }, [under]);
  return [ref, narrow];
}

/**
 * F-243: what each colour is. Pressing one shows only what is in it. It heads the lists beside the
 * drawing; where there is no room for those it lies over the drawing, folded.
 */
export function ColourKey({ rows, only, note, over, onOnly }: { rows: { id: string; color: string; label: string; /** Whether it can be shown alone. */ pick: boolean }[]; only: string | null; note: string; over: boolean; onOnly: (id: string | null) => void }) {
  if (!rows.length) return null;
  return (
    <details key={String(over)} className="svc-3d-key" data-over={over} open={!over}>
      <summary>Colour key</summary>
      <ul>
        {rows.map((row) => {
          const what = (
            <>
              <span className="svc-key-pipe" style={{ background: row.color }} aria-hidden="true" />
              <span>{row.label}</span>
            </>
          );
          return (
            <li key={row.id}>
              {row.pick ? (
                <button type="button" className="svc-key-row" aria-pressed={only === row.id} title={only === row.id ? 'Show everything again' : `Show only this: ${row.label}`} onClick={() => onOnly(only === row.id ? null : row.id)}>
                  {what}
                </button>
              ) : (
                <span className="svc-key-row">{what}</span>
              )}
            </li>
          );
        })}
      </ul>
      {only ? (
        <button type="button" className="button small svc-key-all" onClick={() => onOnly(null)}>Show all colours</button>
      ) : (
        <p className="muted small">{note}{rows.filter((r) => r.pick).length > 1 && ' Press a colour to see only that.'}</p>
      )}
    </details>
  );
}
