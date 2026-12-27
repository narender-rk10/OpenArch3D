import { useCallback, useEffect, useRef, useState } from 'react';

/** F-270: a length in metres. It saves itself a moment after it was last changed, by typing or its arrows, not only when left. */
export function SizeField({ label, value, step, onSave }: { label: string; value: number; step: number; onSave: (next: number) => void }) {
  const [text, setText] = useState(value.toFixed(2));
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef({ text, value, onSave });
  latest.current = { text, value, onSave };
  const typing = useRef(false);
  const save = useCallback(() => {
    clearTimeout(timer.current);
    if (!typing.current) return;
    typing.current = false;
    const now = latest.current;
    const next = now.text.trim() === '' ? NaN : Number(now.text);
    if (Number.isFinite(next) && next >= 0 && Math.abs(next - now.value) > 0.004) now.onSave(next);
    else setText(now.value.toFixed(2));
  }, []);
  // Changed elsewhere, or held to what is allowed. Not while it is being typed in.
  useEffect(() => {
    if (!typing.current) setText(value.toFixed(2));
  }, [value]);
  return (
    <label className="me-field">
      <span>{label}</span>
      <span className="me-unit">
        <input
          type="number"
          step={step}
          min="0"
          value={text}
          onChange={(e) => {
            typing.current = true;
            setText(e.target.value);
            latest.current.text = e.target.value;
            clearTimeout(timer.current);
            // An empty box is a number half typed.
            if (e.target.value.trim() !== '') timer.current = setTimeout(save, 700);
          }}
          onKeyDown={(e) => e.key === 'Enter' && save()}
          onBlur={save}
        />
        m
      </span>
    </label>
  );
}
