/**
 * F-225: the 360° room tour. One photo-real picture taken all round from a spot in each room, made in
 * Blender; drag (or use the arrow keys) to look round, and go through a door by its label. Every picture
 * faces the same way, so you keep looking the way you went. Drawn only when something changes.
 */
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';

export interface TourLink {
  to: string;
  label: string;
  /** Where the door sits on the picture: across from the left edge, down from the top, 0 to 1. */
  u: number;
  v: number;
}
export interface TourSpot {
  id: string;
  label: string;
  level: string;
  url: string;
  /** Where to look on arriving (towards the furniture), across the picture. */
  view?: number;
  links: TourLink[];
}

const FOV = { min: 35, start: 90, max: 105 };
/** A little below the horizon: furniture stands low, and a level view of a room is mostly wall. */
const LOOK_DOWN = 0.54;
/** The direction a point of the picture lies in, on a sphere seen from inside. */
const toward = (u: number, v: number) => {
  const lon = 2 * Math.PI * u;
  const lat = Math.PI * v;
  return new THREE.Vector3(Math.cos(lon) * Math.sin(lat), Math.cos(lat), Math.sin(lon) * Math.sin(lat));
};
/** The studio serves its own files: ask for them from this page's address, whatever host the link names. */
const sameOrigin = (url: string) => {
  const parsed = new URL(url, window.location.href);
  return parsed.origin === window.location.origin ? parsed.href : `${parsed.pathname}${parsed.search}`;
};
const wrap = (u: number) => ((u % 1) + 1) % 1;

export function RoomTour({ spots, made }: { spots: TourSpot[]; made: string }) {
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const marks = useRef<(HTMLButtonElement | null)[]>([]);
  // Start facing the way in: outside, that is the front door.
  const view = useRef({ u: spots[0]?.links[0]?.u ?? 0.5, v: LOOK_DOWN, fov: FOV.start });
  const gl = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; sphere: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial> } | null>(null);
  const frame = useRef(0);
  const [current, setCurrent] = useState(spots[0]?.id ?? '');
  const [state, setState] = useState<'loading' | 'ready' | 'failed' | 'no-webgl'>('loading');
  const spot = spots.find((s) => s.id === current) ?? spots[0];
  // The drawing is set up once; it reads the spot shown now from here.
  const shown = useRef(spot);
  shown.current = spot;

  // Draw once on the next frame, however many changes asked for it.
  const draw = () => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const g = gl.current;
      const box = stage.current;
      if (!g || !box) return;
      const { u, v, fov } = view.current;
      g.camera.fov = fov;
      g.camera.aspect = box.clientWidth / Math.max(1, box.clientHeight);
      g.camera.updateProjectionMatrix();
      g.camera.lookAt(toward(u, v));
      g.renderer.render(g.scene, g.camera);
      // Each door's label sits where the door is, and hides when it is behind you.
      (shown.current?.links ?? []).forEach((link, i) => {
        const mark = marks.current[i];
        if (!mark) return;
        const p = toward(link.u, link.v).multiplyScalar(10).project(g.camera);
        const inView = p.z < 1 && Math.abs(p.x) < 1.05 && Math.abs(p.y) < 1.05;
        mark.style.visibility = inView ? 'visible' : 'hidden';
        mark.style.transform = `translate(-50%, -50%) translate(${((p.x + 1) / 2) * box.clientWidth}px, ${((1 - p.y) / 2) * box.clientHeight}px)`;
      });
    });
  };

  // The renderer, once.
  useEffect(() => {
    const box = stage.current;
    const surface = canvas.current;
    if (!box || !surface) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas: surface, antialias: false });
    } catch {
      setState('no-webgl');
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(FOV.start, 1, 0.1, 100);
    const geometry = new THREE.SphereGeometry(50, 96, 48);
    geometry.scale(-1, 1, 1);
    const sphere = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: 0x000000 }));
    scene.add(sphere);
    gl.current = { renderer, scene, camera, sphere };
    const resize = () => {
      renderer.setSize(box.clientWidth, box.clientHeight, false);
      draw();
    };
    const watch = new ResizeObserver(resize);
    watch.observe(box);
    resize();
    return () => {
      watch.disconnect();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      sphere.material.map?.dispose();
      sphere.material.dispose();
      geometry.dispose();
      renderer.dispose();
      gl.current = null;
    };
  }, []);

  // The spot's picture; the rooms it leads to are fetched meanwhile, so going through a door is quick.
  useEffect(() => {
    const g = gl.current;
    if (!g || !spot) return;
    let live = true;
    setState('loading');
    new THREE.TextureLoader()
      .loadAsync(sameOrigin(spot.url))
      .then((texture) => {
        if (!live) return texture.dispose();
        texture.colorSpace = THREE.SRGBColorSpace;
        const old = g.sphere.material.map;
        g.sphere.material.map = texture;
        g.sphere.material.color.set(0xffffff);
        g.sphere.material.needsUpdate = true;
        old?.dispose();
        setState('ready');
        draw();
        for (const link of spot.links) {
          const next = spots.find((s) => s.id === link.to);
          if (next) new Image().src = sameOrigin(next.url);
        }
      })
      .catch(() => live && setState('failed'));
    return () => {
      live = false;
    };
  }, [spot?.id, spot?.url]);

  // Labels change with the spot: place them.
  useEffect(draw);

  // Looking round: drag with a finger or the mouse, pinch or scroll to zoom.
  useEffect(() => {
    const box = stage.current;
    if (!box) return;
    const pointers = new Map<number, { x: number; y: number }>();
    let spread = 0;
    const down = (e: PointerEvent) => {
      if ((e.target as HTMLElement).closest('button')) return;
      try {
        box.setPointerCapture(e.pointerId);
      } catch {
        // A pointer the browser no longer tracks: follow it while it stays over the view.
      }
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        spread = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      }
    };
    const move = (e: PointerEvent) => {
      const last = pointers.get(e.pointerId);
      if (!last) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const vw = view.current;
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const now = Math.hypot(a!.x - b!.x, a!.y - b!.y);
        if (spread > 0) vw.fov = Math.min(FOV.max, Math.max(FOV.min, vw.fov * (spread / now)));
        spread = now;
      } else {
        // Grab the room: dragging it right turns you left.
        const across = (vw.fov * box.clientWidth) / Math.max(1, box.clientHeight);
        vw.u = wrap(vw.u - ((e.clientX - last.x) / box.clientWidth) * (across / 360));
        vw.v = Math.min(0.95, Math.max(0.05, vw.v - ((e.clientY - last.y) / box.clientHeight) * (vw.fov / 180)));
      }
      draw();
    };
    const up = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      spread = 0;
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      view.current.fov = Math.min(FOV.max, Math.max(FOV.min, view.current.fov + Math.sign(e.deltaY) * 5));
      draw();
    };
    box.addEventListener('pointerdown', down);
    box.addEventListener('pointermove', move);
    box.addEventListener('pointerup', up);
    box.addEventListener('pointercancel', up);
    box.addEventListener('wheel', wheel, { passive: false });
    return () => {
      box.removeEventListener('pointerdown', down);
      box.removeEventListener('pointermove', move);
      box.removeEventListener('pointerup', up);
      box.removeEventListener('pointercancel', up);
      box.removeEventListener('wheel', wheel);
    };
  }, []);

  const key = (e: React.KeyboardEvent) => {
    const vw = view.current;
    const moves: Record<string, () => void> = {
      ArrowLeft: () => (vw.u = wrap(vw.u - 0.025)),
      ArrowRight: () => (vw.u = wrap(vw.u + 0.025)),
      ArrowUp: () => (vw.v = Math.max(0.05, vw.v - 0.03)),
      ArrowDown: () => (vw.v = Math.min(0.95, vw.v + 0.03)),
      '+': () => zoom(-10),
      '=': () => zoom(-10),
      '-': () => zoom(10),
    };
    const act = moves[e.key];
    if (!act) return;
    e.preventDefault();
    act();
    draw();
  };
  const zoom = (by: number) => {
    view.current.fov = Math.min(FOV.max, Math.max(FOV.min, view.current.fov + by));
    draw();
  };
  // Arriving in a room: look at its furniture; with none, keep looking the way you went.
  const arrive = (id: string, heading: number) => {
    view.current.u = spots.find((s) => s.id === id)?.view ?? heading;
    view.current.v = LOOK_DOWN;
    setCurrent(id);
  };
  const go = (link: TourLink) => arrive(link.to, link.u);
  const full = () => {
    const box = stage.current?.parentElement;
    if (!box) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void box.requestFullscreen?.();
  };

  if (!spot) return null;
  const levels = [...new Set(spots.map((s) => s.level))];
  return (
    <section className="card photos-tour" aria-label="360° room tour">
      <div className="tour-head">
        <h3>360° room tour</h3>
        <p className="muted small">
          Made {made}. Drag to look round, or use the arrow keys; go through a door by its label, or pick a room below. An artist’s impression: furniture and finishes are suggestions.
        </p>
      </div>
      <div className="tour-frame">
        <div
          ref={stage}
          className="tour-stage"
          tabIndex={0}
          role="group"
          aria-roledescription="360° view"
          aria-label={`${spot.label}. Use the arrow keys to look round, plus and minus to zoom.`}
          onKeyDown={key}
        >
          <canvas ref={canvas} aria-hidden="true" className={state === 'ready' ? 'shown' : ''} />
          {state === 'ready' &&
            spot.links.map((link, i) => (
              <button
                key={`${spot.id}-${link.to}`}
                ref={(el) => {
                  marks.current[i] = el;
                }}
                type="button"
                className="tour-door"
                style={{ visibility: 'hidden' }}
                onClick={() => go(link)}
              >
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                  <path d="M5 12h14M13 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                {link.label}
              </button>
            ))}
          <p className="tour-where" aria-live="polite">
            {spot.label}
            {levels.length > 1 ? <span>{spot.level}</span> : null}
          </p>
          {state === 'loading' && <p className="tour-note">Loading {spot.label}…</p>}
          {state === 'failed' && <p className="tour-note">This room’s picture could not be loaded. Pick another room, or make the tour again.</p>}
          {state === 'no-webgl' && <p className="tour-note">This browser cannot show 3D. Open the pictures from the list below instead.</p>}
          <div className="tour-tools">
            <button type="button" className="tour-tool" onClick={() => zoom(-10)} aria-label="Zoom in" title="Zoom in">
              <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                <path d="M12 6v12M6 12h12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
              </svg>
            </button>
            <button type="button" className="tour-tool" onClick={() => zoom(10)} aria-label="Zoom out" title="Zoom out">
              <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                <path d="M6 12h12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
              </svg>
            </button>
            <button type="button" className="tour-tool" onClick={full} aria-label="Full screen" title="Full screen">
              <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
        </div>
        <nav className="tour-rooms" aria-label="Rooms in the tour">
          {levels.map((level) => (
            <div key={level} className="tour-level">
              {levels.length > 1 && <span className="muted small">{level}</span>}
              <ul>
                {spots
                  .filter((s) => s.level === level)
                  .map((s) => (
                    <li key={s.id}>
                      <button type="button" className="chip tour-room" aria-current={s.id === spot.id ? 'location' : undefined} onClick={() => arrive(s.id, view.current.u)}>
                        {s.label}
                      </button>
                    </li>
                  ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>
    </section>
  );
}
