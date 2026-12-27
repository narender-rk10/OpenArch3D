/**
 * F-273: the homepage's first picture: a real flat from the examples, compiled by the studio (scripts/landing-media.ts),
 * whose plan is drawn, whose walls then rise and whose furniture arrives. After that it can be turned round.
 * Loaded on its own, after the page, so the words never wait for three.js.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import flat from './landing-media/flat.json';
import { dressPainted } from './paint-areas.js';

const FILES = import.meta.glob<string>('./landing-media/*.glb', { query: '?url', import: 'default', eager: true });
const file = (name: string) => FILES[`./landing-media/${name}.glb`]!;
const WIDTH = 10;
const DEPTH = 9;
/** Seconds at which each thing begins. */
export const TIMES = { plan: 2.6, walls: 5.4, openings: 7.4, furniture: 8.4, done: 11.6 };
const ease = (t: number) => 1 - (1 - THREE.MathUtils.clamp(t, 0, 1)) ** 4;

export interface BuildStage {
  setPlaying(on: boolean): void;
  setPlan(on: boolean): void;
  /** Put the clock to a time: 0 plays it again, `done` skips to the end. */
  seek(seconds: number): void;
  dispose(): void;
}

/** Throws where the browser cannot draw in 3D. `tick` hears the clock, and `labels` are the room names to place. */
export async function createBuild(host: HTMLElement, labels: HTMLElement[], tick: (seconds: number) => void): Promise<BuildStage> {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const canvas = renderer.domElement;
  canvas.setAttribute('aria-hidden', 'true');

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.5, 120);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb9b2a4, 2.1));
  const sun = new THREE.DirectionalLight(0xfff2dd, 2.6);
  sun.position.set(-7, 14, 6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.normalBias = 0.03;
  Object.assign(sun.shadow.camera, { left: -9, right: 9, top: 9, bottom: -9, near: 1, far: 40 });
  scene.add(sun);
  const grid = new THREE.GridHelper(60, 60);
  const lines = grid.material as THREE.LineBasicMaterial;
  lines.transparent = true;
  lines.opacity = 0.16;
  grid.position.y = -0.36;
  scene.add(grid);

  const world = new THREE.Group();
  world.position.set(-WIDTH / 2, 0, DEPTH / 2);
  scene.add(world);
  const loader = new GLTFLoader();
  const names = [...new Set(flat.pieces.map((p) => p.id))];
  const [shell, ...models] = await Promise.all([file('flat'), ...names.map(file)].map((src) => loader.loadAsync(src)));
  let dirty = true;
  dressPainted(shell!.scene, () => (dirty = true));
  world.add(shell!.scene);

  // Each thing has its own moment, from the far corner to the near one.
  const rising: { node: THREE.Object3D; at: number; how: 'wall' | 'drop' }[] = [];
  const box = new THREE.Box3();
  const nearness = (node: THREE.Object3D) => {
    const c = box.setFromObject(node).getCenter(new THREE.Vector3());
    return THREE.MathUtils.clamp((c.x + WIDTH / 2 + c.z + DEPTH / 2) / (WIDTH + DEPTH), 0, 1);
  };
  scene.updateMatrixWorld(true);
  const shadows = (root: THREE.Object3D) =>
    root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.castShadow = o.receiveShadow = true;
    });
  shadows(shell!.scene);
  for (const [group, at, how] of [['walls', TIMES.walls, 'wall'], ['openings', TIMES.openings, 'wall']] as const)
    for (const node of [...(shell!.scene.getObjectByName(group)?.children ?? [])]) rising.push({ node, at: at + nearness(node) * 1.1, how });
  for (const piece of flat.pieces) {
    const model = models[names.indexOf(piece.id)]!.scene.clone();
    const holder = new THREE.Group();
    holder.position.set(...(piece.offset as [number, number, number]));
    holder.rotation.set(...(piece.rotation as [number, number, number]));
    holder.scale.set(...(piece.scale as [number, number, number]));
    holder.add(model);
    const node = new THREE.Group();
    node.position.set(piece.x, 0, -piece.y);
    node.rotation.y = (piece.turn * Math.PI) / 2;
    node.add(holder);
    shadows(node);
    world.add(node);
    node.updateWorldMatrix(true, true);
    rising.push({ node, at: TIMES.furniture + nearness(node) * 1.8, how: 'drop' });
  }
  const floors = shell!.scene.getObjectByName('floors');
  // The plan drawn first: each wall as a glowing line on the floor.
  const ink = new THREE.MeshBasicMaterial({ color: 0x9fd3ff });
  const outline = new THREE.Group();
  const walls = [...(shell!.scene.getObjectByName('walls')?.children ?? [])];
  const strokes = walls.map((node, i) => {
    const b = new THREE.Box3().setFromObject(node);
    const [size, centre] = [b.getSize(new THREE.Vector3()), b.getCenter(new THREE.Vector3())];
    const along = size.x > size.z;
    const stroke = new THREE.Mesh(new THREE.BoxGeometry(along ? size.x : 0.09, 0.03, along ? 0.09 : size.z).translate(along ? size.x / 2 : 0, 0, along ? 0 : size.z / 2), ink);
    stroke.position.set(along ? b.min.x : centre.x, 0.05, along ? centre.z : b.min.z);
    outline.add(stroke);
    return { stroke, along, at: TIMES.plan + (i / walls.length) * 1.6 };
  });
  scene.add(outline);

  let clock = 0;
  let playing = true;
  let onScreen = true;
  let frame = 0;
  let last = 0;
  let turned = 0;
  let plan = false;
  /** 0 in 3D, 1 straight above. */
  let above = 0;
  let told = -1;
  const at = new THREE.Vector3();
  const draw = () => {
    for (const { node, at: start, how } of rising) {
      const t = ease((clock - start) / 0.9);
      node.visible = t > 0.001;
      if (how === 'wall') node.scale.y = Math.max(t, 0.001);
      else {
        node.position.y = (1 - t) * 1.4;
        node.scale.setScalar(0.6 + 0.4 * t);
      }
    }
    for (const { stroke, along, at: start } of strokes) {
      const t = ease((clock - start) / 0.7);
      stroke.visible = t > 0.001;
      stroke.scale.set(along ? Math.max(t, 0.001) : 1, 1, along ? 1 : Math.max(t, 0.001));
    }
    outline.visible = clock < TIMES.openings;
    if (floors) floors.visible = clock > TIMES.plan + 0.6;

    const swing = ease((clock - TIMES.walls) / 3.5);
    const idle = Math.max(0, clock - TIMES.done);
    const around = (1 - above) * (0.35 + 0.3 * swing + 0.22 * Math.sin(idle / 5) + turned);
    const up = THREE.MathUtils.lerp(THREE.MathUtils.lerp(1.05, 0.72, swing), Math.PI / 2 - 0.001, above);
    // Far enough for the whole flat, in a wide frame or a narrow one.
    const far = 24 / Math.min(1, camera.aspect / 1.15);
    camera.position.set(Math.sin(around) * Math.cos(up) * far, Math.sin(up) * far, Math.cos(around) * Math.cos(up) * far);
    camera.lookAt(0, 0.3 * (1 - above), 0);
    renderer.render(scene, camera);
    flat.rooms.forEach((room, i) => {
      const label = labels[i];
      if (!label) return;
      at.set(room.at[0]! - WIDTH / 2, 0.4, DEPTH / 2 - room.at[1]!).project(camera);
      label.style.opacity = String(ease((clock - TIMES.plan - 1.4 - i * 0.12) / 0.5));
      label.style.transform = `translate(${(((at.x + 1) / 2) * host.clientWidth).toFixed(1)}px, ${(((1 - at.y) / 2) * host.clientHeight).toFixed(1)}px) translate(-50%, -50%)`;
    });
    const now = Math.floor(clock * 10);
    if (now !== told) tick((told = now) / 10);
  };
  const loop = (now: number) => {
    frame = requestAnimationFrame(loop);
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    const goal = plan ? 1 : 0;
    const moving = Math.abs(goal - above) > 0.001;
    if (moving) above += (goal - above) * Math.min(1, dt * 6);
    else above = goal;
    if (playing) clock += dt;
    if (!playing && !moving && !dirty) return;
    dirty = false;
    draw();
  };
  const run = () => {
    cancelAnimationFrame(frame);
    last = performance.now();
    dirty = true;
    if (onScreen) frame = requestAnimationFrame(loop);
  };

  host.append(canvas);
  const resize = new ResizeObserver(() => {
    renderer.setSize(host.clientWidth, host.clientHeight, false);
    camera.aspect = host.clientWidth / Math.max(1, host.clientHeight);
    camera.updateProjectionMatrix();
    draw();
  });
  resize.observe(host);
  const seen = new IntersectionObserver((entries) => {
    onScreen = entries[entries.length - 1]!.isIntersecting;
    run();
  });
  seen.observe(host);

  // Dragging sideways turns it; up and down still scrolls the page.
  let held: number | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    held = e.clientX;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (held === null) return;
    turned -= ((e.clientX - held) / Math.max(1, host.clientWidth)) * Math.PI;
    held = e.clientX;
    dirty = true;
  });
  for (const end of ['pointerup', 'pointercancel'] as const) canvas.addEventListener(end, () => (held = null));

  return {
    setPlaying(on) {
      playing = on;
      // Stopped part of the way through, it is shown finished.
      if (!on) clock = Math.max(clock, TIMES.done + 1);
      dirty = true;
    },
    setPlan(on) {
      plan = on;
    },
    seek(seconds) {
      clock = seconds;
      dirty = true;
    },
    dispose() {
      cancelAnimationFrame(frame);
      resize.disconnect();
      seen.disconnect();
      scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        for (const m of [mesh.material].flat()) {
          (m as THREE.MeshStandardMaterial).map?.dispose();
          m.dispose();
        }
      });
      sun.shadow.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
