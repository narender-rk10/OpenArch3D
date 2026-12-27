import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import type { Layout2D } from '@openarch3d/compiler-2d';
import { wallPlacer } from '@openarch3d/services';
import { dressPainted } from './paint-areas.js';
import { addRealism, clock, DAY, DAY_TIMES, hourOf, partOfDay, type Mood, type Realism } from '@openarch3d/tour/realism';
import { buildServices, plainWiring, servicesLegend, type ServicesObject, type ServicesShow, type ServicesView } from '@openarch3d/services/three';

/** A square of detail beside the coarse model (F-174): its middle in model metres (x east, z south), half its side, and its file. */
export interface DetailTile {
  url: string;
  center: [number, number];
  half: number;
}

/** Detail loads within this distance of the camera, counting its height, and goes again past the second. */
const DETAIL_NEAR = 450;
const DETAIL_FAR = 700;
/** Squares loading at once: enough to keep up with a walk, few enough not to stall the page. */
const DETAIL_AT_ONCE = 2;

type Flows = { water: boolean; power: boolean };
const FLOWS: { id: keyof Flows; label: string; shows: ServicesShow; title: string }[] = [
  { id: 'water', label: 'Water', shows: 'plumbing', title: 'Water running to the taps, and waste to the drains' },
  { id: 'power', label: 'Power', shows: 'electrical', title: 'Electricity running from the board to the lights and sockets' },
];
/** A cutaway model viewer: the ceilings are hidden so the rooms can be seen from above. */
export default function Viewer3D({
  url,
  note,
  tiles,
  mood: startMood,
  services,
  onPick,
}: {
  url: string;
  note?: string;
  tiles?: DetailTile[];
  /** F-176: the weather the project is shown in, as asked for in the chat. */
  mood?: Mood;
  /** F-250: the building's wiring and plumbing, drawn through its walls with what flows in them. */
  services?: ServicesView & { layouts: Layout2D[] };
  /** Called with the spot clicked, in plan metres east and north, its height, and the part's spec reference. */
  onPick?: (pick: { at: [number, number]; height: number; specRef?: string } | null) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  /** Bumped by Try again, to load the model afresh. */
  const [attempt, setAttempt] = useState(0);
  const mood = startMood ?? 'sunny';
  const realismRef = useRef<Realism | null>(null);
  const moodRef = useRef(mood);
  moodRef.current = mood;
  const pickRef = useRef(onPick);
  pickRef.current = onPick;
  // F-253: the hour on the slider; until it is moved, the project's own weather and time.
  const [hour, setHour] = useState<number | null>(null);
  const hourRef = useRef(hour);
  hourRef.current = hour;
  useEffect(() => {
    realismRef.current?.setMood(mood);
    setHour(null);
  }, [mood]);
  useEffect(() => {
    if (hour !== null) realismRef.current?.setHour(hour);
  }, [hour]);
  const hourShown = hour ?? hourOf(mood);
  const timeShown = `${clock(hourShown)} · ${partOfDay(hourShown)}`;
  const sceneRef = useRef<THREE.Scene | null>(null);
  const flowing = useRef<ServicesObject | null>(null);
  const [flows, setFlows] = useState<Flows>({ water: true, power: true });
  // Water and power only: with the air and the rest the home itself could not be seen.
  const view = useMemo<ServicesView | null>(() => (services ? plainWiring(services.runs.filter((r) => !r.group), services.marks.filter((m) => !m.group)) : null), [services]);
  const offered = view ? FLOWS.filter((f) => servicesLegend(view, f.shows).length > 0) : [];
  const on = offered.filter((f) => flows[f.id]);
  const show: ServicesShow = on.length === 2 ? 'both' : (on[0]?.shows ?? 'none');
  const legend = view ? servicesLegend(view, show) : [];

  useEffect(() => {
    const element = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    } catch {
      setError('3D graphics are off in this browser. In Chrome or Edge, open Settings, then System, turn on "Use graphics acceleration when available", and relaunch. If that does not help, update the graphics driver. Your plan is safe, and the other tabs still work.');
      return;
    }
    const onContextLost = () => setError('The 3D view stopped, usually because the computer ran short of memory. Close other programs and reload this page.');
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    element.append(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xdfe8ee);
    sceneRef.current = scene;
    let realism: Realism | null = null;

    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 400);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI / 2.05;
    // It turns slowly by itself until the user takes over, unless they asked for less motion.
    controls.autoRotate = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    controls.autoRotateSpeed = 0.5;
    controls.addEventListener('start', () => {
      controls.autoRotate = false;
    });

    const resize = () => {
      const { clientWidth: width, clientHeight: height } = element;
      if (width === 0 || height === 0) return;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      const drawn = renderer.getDrawingBufferSize(new THREE.Vector2());
      realism?.resize(drawn.x, drawn.y);
    };
    // F-175: a click that is not the end of a drag picks what is under the pointer.
    const pointer = new THREE.Vector2();
    const ray = new THREE.Raycaster();
    let downAt: [number, number] | null = null;
    const onDown = (event: PointerEvent) => (downAt = [event.clientX, event.clientY]);
    const onUp = (event: PointerEvent) => {
      if (!downAt || !model || !pickRef.current) return;
      const moved = Math.hypot(event.clientX - downAt[0], event.clientY - downAt[1]);
      downAt = null;
      if (moved > 5) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
      ray.setFromCamera(pointer, camera);
      const hit = ray.intersectObject(model, true).find((h) => h.object.visible && (h.object as THREE.Mesh).isMesh);
      if (!hit) return pickRef.current(null);
      let ref: string | undefined;
      for (let o: THREE.Object3D | null = hit.object; o && !ref; o = o.parent) ref = o.userData?.specRef as string | undefined;
      // glTF axes to plan: east is +x, north is -z.
      pickRef.current({ at: [hit.point.x, -hit.point.z], height: hit.point.y, ...(ref ? { specRef: ref } : {}) });
    };
    renderer.domElement.addEventListener('pointerdown', onDown);
    renderer.domElement.addEventListener('pointerup', onUp);
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();

    /** The model's radius, which sets its haze with the camera's distance; 0 until it loads. */
    let site = 0;
    // F-174: squares of detail, loaded near the camera and dropped far from it.
    const loader = new GLTFLoader();
    const detail = new Map<DetailTile, { object: THREE.Object3D | null }>();
    let model: THREE.Object3D | null = null;
    let streamClock = 0;
    const away = (tile: DetailTile) => {
      const dx = Math.max(0, Math.abs(camera.position.x - tile.center[0]) - tile.half);
      const dz = Math.max(0, Math.abs(camera.position.z - tile.center[1]) - tile.half);
      return Math.hypot(dx, dz, Math.max(0, camera.position.y));
    };
    const drop = (object: THREE.Object3D) => {
      object.removeFromParent();
      object.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) material.dispose();
      });
    };
    const stream = (dt: number) => {
      streamClock += dt;
      if (!model || !tiles?.length || streamClock < 0.3) return;
      streamClock = 0;
      let loading = [...detail.values()].filter((entry) => !entry.object).length;
      for (const tile of [...tiles].sort((a, b) => away(a) - away(b))) {
        const entry = detail.get(tile);
        const distance = away(tile);
        if (!entry && distance < Math.max(DETAIL_NEAR, tile.half * 3) && loading < DETAIL_AT_ONCE) {
          loading++;
          const wanted = { object: null as THREE.Object3D | null };
          detail.set(tile, wanted);
          loader.load(
            tile.url,
            (gltf) => {
              // Gone while it loaded: the camera moved away, or the viewer closed.
              if (disposed || detail.get(tile) !== wanted) return drop(gltf.scene);
              realism?.dress(gltf.scene);
              model!.add(gltf.scene);
              wanted.object = gltf.scene;
            },
            undefined,
            () => detail.delete(tile),
          );
        } else if (entry?.object && distance > Math.max(DETAIL_FAR, tile.half * 5)) {
          drop(entry.object);
          detail.delete(tile);
        }
      }
    };
    let disposed = false;
    let frame = 0;
    let last = performance.now();
    const loop = (now = performance.now()) => {
      if (disposed) return;
      frame = requestAnimationFrame(loop);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      controls.update(dt);
      // Depth is only so fine between the near and far planes. Keeping the near plane a set share of
      // the way to what is looked at stops ground layers a few centimetres apart flickering from afar.
      const near = Math.max(0.1, camera.position.distanceTo(controls.target) / 300);
      if (Math.abs(near - camera.near) > camera.near * 0.05) {
        camera.near = near;
        camera.updateProjectionMatrix();
      }
      // A district a kilometre or two across: haze only the far edge a little, from wherever the camera is.
      if (site) realism!.haze(0.3 / (camera.position.distanceTo(controls.target) + site));
      stream(dt);
      flowing.current?.update(dt);
      realism!.update(dt, camera);
      realism!.render(camera);
    };

    loader.load(
      url,
      (gltf) => {
        if (disposed) return;
        model = gltf.scene;
        const ceilings = gltf.scene.getObjectByName('ceilings');
        if (ceilings) ceilings.visible = false;
        // One building is seen into, so its roof and parapet are off as well. In a whole area each keeps its own.
        const lamps: { at: THREE.Vector3; fitting: boolean }[] = [];
        if (!pickRef.current) {
          gltf.scene.traverse((o) => {
            if (/^(roof|parapet)_/.test(o.name)) o.visible = false;
            if (/^floor_/.test(o.name)) lamps.push({ at: new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3()).add(new THREE.Vector3(0, 2.4, 0)), fitting: false });
          });
        }
        dressPainted(gltf.scene, () => undefined);
        scene.add(gltf.scene);
        const box = new THREE.Box3().setFromObject(gltf.scene);
        const center = box.getCenter(new THREE.Vector3());
        const radius = box.getSize(new THREE.Vector3()).length() / 2;
        // Far enough back that the whole building fits, whatever the shape of the window.
        const halfHeight = (camera.fov * Math.PI) / 360;
        const halfWidth = Math.atan(Math.tan(halfHeight) * camera.aspect);
        const distance = radius / Math.sin(Math.min(halfHeight, halfWidth));
        camera.position.copy(center).addScaledVector(new THREE.Vector3(0.35, 0.85, 0.75).normalize(), distance);
        controls.target.copy(center);
        controls.maxDistance = distance * 2;
        realism = addRealism(renderer, scene, gltf.scene, { quality: 'ontouchstart' in window ? 'mobile' : 'desktop', lamps });
        realismRef.current = realism;
        realism.setMood(moodRef.current);
        if (hourRef.current !== null) realism.setHour(hourRef.current);
        // A district is a kilometre across, not a building of twenty metres: see all of it, through
        // haze that thins with its size rather than hides it.
        camera.far = Math.max(400, distance * 4);
        camera.updateProjectionMatrix();
        // Haze for the model's size and the camera's distance: a room-sized haze seen from 200 m away
        // turns most of a building and its garden the colour of the sky.
        site = radius;
        loop();
      },
      undefined,
      (failure) => {
        // Say why, so a short connection or a browser out of memory can be told apart.
        const reason = failure instanceof Error ? failure.message : String((failure as { message?: unknown })?.message ?? failure ?? '');
        const memory = /memory|allocation|array buffer/i.test(reason);
        setError(
          memory
            ? 'The 3D model is too big for the memory this browser has left. Close other tabs and programs, then try again.'
            : `The 3D model could not be loaded${reason ? ` (${reason.slice(0, 160)})` : ''}. Check that the studio is running, then try again.`,
        );
      },
    );

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      for (const entry of detail.values()) if (entry.object) drop(entry.object);
      observer.disconnect();
      controls.dispose();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointerup', onUp);
      realismRef.current = null;
      sceneRef.current = null;
      realism?.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [url, tiles, attempt]);

  // F-250: after the scene above, which it is drawn into.
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !view) return;
    const drawn = buildServices(THREE, view, { xray: true, solid: { place: wallPlacer(services!.layouts) }, lines: { LineMaterial, LineSegments2, LineSegmentsGeometry } });
    // F-265: it flows every time the page opens, as asked, whatever the device says of motion; the buttons turn it off.
    drawn.flow(true);
    flowing.current = drawn;
    scene.add(drawn.group);
    return () => {
      flowing.current = null;
      drawn.group.removeFromParent();
      drawn.dispose();
    };
  }, [view, services, url, tiles, attempt]);
  useEffect(() => flowing.current?.show(show), [show, view, url, tiles, attempt]);

  return (
    <>
      <div ref={host} className="viewer" />
      <div className="viewer-tools">
        {!error &&
          offered.map((f) => (
            <button
              key={f.id}
              type="button"
              className="viewer-button"
              aria-pressed={flows[f.id]}
              title={f.title}
              onClick={() => setFlows({ ...flows, [f.id]: !flows[f.id] })}
            >
              {f.label}
            </button>
          ))}
        <button
          className="viewer-button"
          title="Fill the screen with the 3D view. Esc comes back."
          onClick={() => {
            const box = host.current;
            if (!box) return;
            if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
            else void box.requestFullscreen?.().catch(() => undefined);
          }}
        >
          Full screen
        </button>
      </div>
      {!error && legend.length > 0 && (
        <ul className="viewer-key" aria-label="Colour key">
          {legend.map((row) => (
            <li key={row.color}>
              <span style={{ background: row.color }} aria-hidden="true" />
              {row.label === 'Cable' ? 'Electrical wiring' : row.label}
            </li>
          ))}
        </ul>
      )}
      {!error && (
        <div className="viewer-time" role="group" aria-label="Time of day">
          <label htmlFor="viewer-time">
            Time of day <strong>{timeShown}</strong>
          </label>
          <input id="viewer-time" type="range" min={DAY.from} max={DAY.to} step={DAY.step} value={hourShown} aria-valuetext={timeShown} onChange={(e) => setHour(Number(e.target.value))} />
          <div>
            {DAY_TIMES.map((time) => (
              <button key={time.label} type="button" aria-pressed={partOfDay(hourShown) === time.label} onClick={() => setHour(time.hour)}>
                {time.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {error && (
        <button
          className="button primary viewer-retry"
          onClick={() => {
            setError('');
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </button>
      )}
      <span className="viewer-note">{error || note || 'Drag to turn. Scroll to zoom. The roof is off. Garden and curtains are illustrative.'}</span>
    </>
  );
}
