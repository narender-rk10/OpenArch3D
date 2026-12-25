/**
 * The homepage's examples, one for each scale the start box offers, and the model beside them: live in
 * three.js, or a still drawing of the same model where the browser cannot draw in 3D.
 */
import { useEffect, useRef, useState } from 'react';
import type { Stage } from './landing-3d.js';
import { SCENES, type Part, type SceneData } from './landing-scenes.js';
import type { Scope } from './start.js';

/** The scales of the start box, each with one of its example briefs and what comes of it. */
export const SCALES: { id: Scope; label: string; brief: string; gets: string[] }[] = [
  { id: 'room', label: 'Room', brief: 'A reading room of 12 m² with a window seat', gets: ['Furnished plan', '3D room', 'Walkthrough'] },
  { id: 'flat', label: 'Flat', brief: 'A flat of about 125 m² with two bedrooms and an open kitchen', gets: ['Checked plan', 'Other layouts', 'Walkthrough'] },
  { id: 'house', label: 'House', brief: 'A duplex on a 9 × 18 m plot, with parking', gets: ['Drawing set', 'Wiring and plumbing', 'Link for buyers'] },
  { id: 'building', label: 'Building', brief: 'A 12-storey residential tower, four flats per floor', gets: ['Lift and stairs', 'IFC for BIM', 'Brochure and video'] },
  { id: 'township', label: 'Township', brief: 'A gated community of 60 villas round a central park', gets: ['Roads and plots', 'Water, sewers and power', 'Streets to walk'] },
  { id: 'city', label: 'City', brief: 'A city centre with a river front and a station', gets: ['Places from the map', 'Roads and rail', 'A drive through it'] },
];

/** Isometric view: x runs down to the right, y down to the left, z up. */
const iso = (x: number, y: number, z: number) => `${((x - y) * 0.866).toFixed(2)},${((x + y) * 0.5 - z).toFixed(2)}`;

/** The faces of a part that a still view shows. */
function faces(part: Part): { points: [number, number, number][]; className: string }[] {
  if (part.kind === 'tree') return [];
  const { x, y, z, w, d, h, m } = part;
  if (part.kind === 'gable') {
    const ridge = y + d / 2;
    return [
      { className: `m-${m} m-right`, points: [[x, y, z], [x + w, y, z], [x + w, ridge, z + h], [x, ridge, z + h]] },
      { className: 'm-wall m-right', points: [[x + w, y, z], [x + w, y + d, z], [x + w, ridge, z + h]] },
      { className: `m-${m} m-top`, points: [[x, y + d, z], [x + w, y + d, z], [x + w, ridge, z + h], [x, ridge, z + h]] },
    ];
  }
  return [
    { className: `m-${m} m-left`, points: [[x, y + d, z], [x + w, y + d, z], [x + w, y + d, z + h], [x, y + d, z + h]] },
    { className: `m-${m} m-right`, points: [[x + w, y, z], [x + w, y + d, z], [x + w, y + d, z + h], [x + w, y, z + h]] },
    { className: `m-${m} m-top`, points: [[x, y, z + h], [x + w, y, z + h], [x + w, y + d, z + h], [x, y + d, z + h]] },
  ];
}

function Still({ data }: { data: SceneData }) {
  const depth = (parts: Part[]) => {
    const p = parts[0]!;
    return p.kind === 'tree' ? p.x + p.y : p.x + p.w / 2 + p.y + p.d / 2;
  };
  const ordered = [data.base, ...[...data.items].sort((a, b) => depth(a) - depth(b))];
  const corners = ordered.flat().flatMap((p) => (p.kind === 'tree' ? [iso(p.x, p.y, p.z + p.r * 2.7)] : faces(p).flatMap((f) => f.points.map((c) => iso(...c))))).map((c) => c.split(',').map(Number));
  const xs = corners.map((c) => c[0]!);
  const ys = corners.map((c) => c[1]!);
  const view = [Math.min(...xs) - 1, Math.min(...ys) - 1, Math.max(...xs) - Math.min(...xs) + 2, Math.max(...ys) - Math.min(...ys) + 2];
  return (
    <svg className="model" viewBox={view.join(' ')} aria-hidden="true">
      {ordered.flat().map((part, i) => {
        if (part.kind !== 'tree')
          return faces(part).map((face, k) => <polygon key={`${i}-${k}`} className={face.className} points={face.points.map((c) => iso(...c)).join(' ')} />);
        const [fx, fy] = iso(part.x, part.y, part.z).split(',').map(Number);
        const [cx, cy] = iso(part.x, part.y, part.z + part.r * 1.7).split(',').map(Number);
        return (
          <g key={i}>
            <line className="m-trunk" x1={fx} y1={fy} x2={cx} y2={cy} strokeWidth={part.r * 0.28} />
            <circle className="m-crown" cx={cx} cy={cy} r={part.r} />
          </g>
        );
      })}
    </svg>
  );
}

const MOTION = 'homepage-motion';

/** The model of the chosen scale. One 3D view is made for the page and the models are swapped in it. */
export function Model({ id }: { id: Scope }) {
  const data = SCENES[id];
  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<Stage | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'still'>('loading');
  // What was chosen here before wins; otherwise a device asking for less motion starts still.
  const [playing, setPlaying] = useState(() => {
    const chosen = localStorage.getItem(MOTION);
    return chosen ? chosen === 'on' : !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });
  const toggle = () => {
    localStorage.setItem(MOTION, playing ? 'off' : 'on');
    setPlaying(!playing);
  };

  useEffect(() => {
    let gone = false;
    import('./landing-3d.js')
      .then(({ createStage }) => {
        if (gone) return;
        stage.current = createStage(host.current!);
        setState('ready');
      })
      .catch(() => !gone && setState('still'));
    return () => {
      gone = true;
      stage.current?.dispose();
      stage.current = null;
    };
  }, []);
  // Playing is set first, so a model shown to someone who wants less motion arrives built and still.
  useEffect(() => stage.current?.setPlaying(playing), [state, playing]);
  useEffect(() => stage.current?.show(data), [state, data]);

  return (
    <div className="showcase-stage">
      <div ref={host} className="showcase-view" role="img" aria-label={data.label}>
        {state === 'still' && <Still data={data} />}
      </div>
      {state === 'ready' && (
        <button type="button" className="showcase-pause" aria-label={playing ? 'Pause the animation' : undefined} title={playing ? 'Pause' : undefined} onClick={toggle}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d={playing ? 'M8 5v14M16 5v14' : 'M8 5l11 7-11 7z'} />
          </svg>
          {!playing && 'Play animation'}
        </button>
      )}
    </div>
  );
}
