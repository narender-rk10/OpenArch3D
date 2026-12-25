/**
 * F-242: a drawing or model with its tools fills the screen; Esc or the same button brings the page back. Where a
 * browser cannot or will not go full screen, as on an iPhone, it fills the browser's window instead.
 */
import { useEffect, useRef, useState } from 'react';

const WIDE = 'fills-window';

export function FullScreenButton({ of, name }: { of: string; name: string }) {
  const button = useRef<HTMLButtonElement>(null);
  const [full, setFull] = useState(false);
  const box = () => button.current?.closest(of) ?? null;

  useEffect(() => {
    const changed = () => setFull(!!document.fullscreenElement && document.fullscreenElement === button.current?.closest(of));
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !button.current?.closest(of)?.classList.contains(WIDE)) return;
      button.current.closest(of)!.classList.remove(WIDE);
      setFull(false);
    };
    document.addEventListener('fullscreenchange', changed);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('fullscreenchange', changed);
      document.removeEventListener('keydown', key);
    };
  }, [of]);

  const toggle = () => {
    const target = box();
    if (!target) return;
    if (document.fullscreenElement) return void document.exitFullscreen().catch(() => undefined);
    if (target.classList.contains(WIDE)) {
      target.classList.remove(WIDE);
      return setFull(false);
    }
    const fillWindow = () => {
      target.classList.add(WIDE);
      setFull(true);
    };
    if (!document.fullscreenEnabled || !target.requestFullscreen) return fillWindow();
    target.requestFullscreen().catch(fillWindow);
  };

  const label = full ? 'Exit full screen' : 'Full screen';
  return (
    <button ref={button} type="button" className="button small me-full" aria-label={label} title={full ? 'Back to the page (Esc)' : `Full screen: ${name}. Esc comes back.`} onClick={toggle}>
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={full ? 'M9 4v5H4M15 4v5h5M20 15h-5v5M4 15h5v5' : 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5'} />
      </svg>
    </button>
  );
}
