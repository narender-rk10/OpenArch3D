/** F-273: a window like the studio's own, in which a flat is asked for and built. An example that plays by itself; no AI runs here. */
import { useEffect, useRef, useState } from 'react';
import type { BuildStage } from './landing-build.js';
import flat from './landing-media/flat.json';
import still from './landing-media/model.jpg';
import { useMotion } from './landing-motion.js';

const BRIEF = 'A two-bedroom flat of 90 m², with an open living room and sage walls in the main bedroom.';
/** When each line of the assistant's appears, in step with landing-build.ts. */
const SAID: { at: number; title: string; text: string }[] = [
  { at: 2.6, title: 'Plan drawn', text: `${flat.rooms.length} rooms, ${flat.walls} walls` },
  { at: 4.4, title: 'Plan checked', text: 'Room sizes, doors and ways out' },
  { at: 5.6, title: 'Walls raised', text: `${flat.openings} doors and windows cut` },
  { at: 8.4, title: 'Furnished and painted', text: `${flat.pieces.length} pieces, 6 finishes` },
];
const DONE = 11.6;

export function HeroBuild() {
  const host = useRef<HTMLDivElement>(null);
  const names = useRef<(HTMLSpanElement | null)[]>([]);
  const stage = useRef<BuildStage | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'still'>('loading');
  const [clock, setClock] = useState(0);
  const [plan, setPlan] = useState(false);
  const [playing, toggle] = useMotion();
  useEffect(() => {
    let gone = false;
    import('./landing-build.js')
      .then(({ createBuild }) => createBuild(host.current!, names.current.filter((n) => n !== null), (at) => !gone && setClock(at)))
      .then((made) => {
        if (gone) return made.dispose();
        stage.current = made;
        setState('ready');
      })
      .catch(() => !gone && setState('still'));
    return () => {
      gone = true;
      stage.current?.dispose();
      stage.current = null;
    };
  }, []);
  useEffect(() => stage.current?.setPlaying(playing), [state, playing]);
  useEffect(() => stage.current?.setPlan(plan), [state, plan]);

  const now = state === 'still' || !playing ? DONE + 1 : clock;
  const done = now >= DONE;
  const typed = BRIEF.slice(0, Math.round((Math.min(now, 2) / 2) * BRIEF.length));
  return (
    <div className="hb">
      <div className="hb-bar">
        <span className="hb-crumb">
          Projects <i>/</i> <strong>Two-bedroom flat</strong>
        </span>
        <span className="hb-live">{done ? 'Ready to change' : 'Building'}</span>
      </div>
      <div className="hb-chat">
        <p className="hb-who">Assistant</p>
        {/* Read out once, whole, not letter by letter. */}
        <p className="hb-brief">
          <span className="visually-hidden">{BRIEF}</span>
          <span aria-hidden="true">
            {typed}
            {now < 2 && <i className="hb-caret" />}
          </span>
        </p>
        <ol>
          {SAID.map((line, i) => (
            <li key={line.title} className={now >= line.at ? 'on' : ''} aria-hidden={now < line.at}>
              <span className={now >= (SAID[i + 1]?.at ?? DONE) ? 'hb-tick' : 'hb-spin'} aria-hidden="true" />
              <div>
                <strong>{line.title}</strong>
                <small>{line.text}</small>
              </div>
            </li>
          ))}
        </ol>
      </div>
      <div className="hb-stage">
        <div ref={host} className="hb-view" role="img" aria-label="A two-bedroom flat of 90 m² being built in 3D: its plan, then its walls, then its furniture">
          {state === 'still' && <img src={still} alt="" />}
          <div className="hb-names" aria-hidden="true">
            {flat.rooms.map((room, i) => (
              <span key={room.label} ref={(el) => void (names.current[i] = el)}>
                {room.label}
              </span>
            ))}
          </div>
        </div>
        {state === 'ready' && (
          <>
            <div className="hb-switch" role="group" aria-label="View">
              <button type="button" aria-pressed={!plan} onClick={() => setPlan(false)}>3D</button>
              <button type="button" aria-pressed={plan} onClick={() => setPlan(true)}>Plan</button>
            </div>
            <div className="hb-foot">
              <span>{done ? 'Drag to turn it' : 'An example, built from its brief'}</span>
              {playing && <button type="button" onClick={() => stage.current?.seek(done ? 0 : DONE)}>{done ? 'Build again' : 'Skip'}</button>}
              <button type="button" onClick={toggle}>{playing ? 'Pause' : 'Play'}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
