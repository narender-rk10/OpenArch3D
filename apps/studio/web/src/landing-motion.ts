/** The homepage's motion: one switch for everything that keeps moving, and blocks that come in as they are reached. */
import { useEffect, useState } from 'react';

const KEY = 'homepage-motion';
const CHANGED = 'homepage-motion-changed';
const read = () => {
  // What was chosen here before wins; otherwise a device asking for less motion starts still.
  const chosen = localStorage.getItem(KEY);
  return chosen ? chosen === 'on' : !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
};

export function useMotion(): [boolean, () => void] {
  const [playing, setPlaying] = useState(read);
  useEffect(() => {
    const changed = () => setPlaying(read());
    window.addEventListener(CHANGED, changed);
    return () => window.removeEventListener(CHANGED, changed);
  }, []);
  const toggle = () => {
    localStorage.setItem(KEY, playing ? 'off' : 'on');
    window.dispatchEvent(new Event(CHANGED));
  };
  return [playing, toggle];
}

/** Marks every `.rv` block once it has been scrolled to. */
export function useReveal(): void {
  useEffect(() => {
    const seen = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add('in');
          seen.unobserve(entry.target);
        }
      },
      { rootMargin: '0px 0px -8% 0px' },
    );
    for (const block of document.querySelectorAll('.landing .rv')) seen.observe(block);
    return () => seen.disconnect();
  }, []);
}
