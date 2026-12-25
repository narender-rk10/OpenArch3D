/**
 * The homepage's models in three.js: they rise from the ground (the flat from its plan), cars, a lift
 * and a train move, the view sways and can be dragged round. It draws only while something changes and
 * is on screen. Colours come from landing.css, so it follows the light and dark themes.
 * Loaded on its own, after the page, so the words never wait for three.js.
 */
import * as THREE from 'three';
import type { Material, Mover, Part, SceneData } from './landing-scenes.js';

const COLOURS: Record<Material | 'leaf' | 'trunk', string> = {
  ground: '--iso-ground', road: '--iso-road', water: '--iso-water', park: '--iso-park', wall: '--iso-left', roof: '--iso-roof', wood: '--iso-wood', cloth: '--iso-cloth', stone: '--iso-stone', glass: '--iso-glass',
  roomA: '--fp-a', roomB: '--fp-b', roomC: '--fp-c', roomD: '--fp-d', roomE: '--fp-e', leaf: '--iso-tree', trunk: '--iso-trunk',
};

const rad = THREE.MathUtils.degToRad;
/** The view from which the ground's edges rise and fall evenly, as in a drawn isometric. */
const ISO = rad(35.26);
const SWAY = rad(14);
const SWAY_SECONDS = 18;
/** Where the clock is put when nothing should move: built, with cars and the train part of the way. */
const STILL = 4.5;

const clamp = THREE.MathUtils.clamp;
const easeOut = (t: number) => 1 - (1 - t) ** 3;
/** Rises, goes a little past, and settles. */
const settle = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : 1 + 2.4 * (t - 1) ** 3 + 1.4 * (t - 1) ** 2);

/** A pitched roof filling a unit box: two slopes, then the two triangular ends. */
function gableGeometry(): THREE.BufferGeometry {
  const A = [0, 0, 0], B = [1, 0, 0], C = [1, 0, 1], D = [0, 0, 1], E = [0, 1, 0.5], F = [1, 1, 0.5];
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([D, C, F, D, F, E, B, A, E, B, E, F, C, B, F, A, D, E].flat(), 3));
  geometry.addGroup(0, 12, 0);
  geometry.addGroup(12, 6, 1);
  geometry.computeVertexNormals();
  return geometry;
}

export interface Stage {
  show(data: SceneData): void;
  setPlaying(playing: boolean): void;
  dispose(): void;
}

/** Throws where the browser cannot draw in 3D. */
export function createStage(host: HTMLElement): Stage {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const canvas = renderer.domElement;
  canvas.setAttribute('aria-hidden', 'true');
  host.append(canvas);

  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
  scene.add(new THREE.AmbientLight(0xffffff, 1.7));
  const sun = new THREE.DirectionalLight(0xffffff, 1.9);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target);

  const materials = new Map(Object.keys(COLOURS).map((name) => [name, new THREE.MeshLambertMaterial()]));
  const paint = (name: Material | 'leaf' | 'trunk') => materials.get(name)!;
  const unitBox = new THREE.BoxGeometry(1, 1, 1).translate(0.5, 0.5, 0.5);
  const unitGable = gableGeometry();
  const trunk = new THREE.CylinderGeometry(0.14, 0.18, 1, 8).translate(0, 0.5, 0);
  const crown = new THREE.IcosahedronGeometry(1, 2);

  function mesh(part: Part, low: number): THREE.Object3D {
    if (part.kind === 'tree') {
      const tree = new THREE.Group();
      const stem = new THREE.Mesh(trunk, paint('trunk'));
      stem.scale.set(part.r, part.r * 1.7, part.r);
      const leaves = new THREE.Mesh(crown, paint('leaf'));
      leaves.scale.setScalar(part.r);
      leaves.position.y = part.r * 1.7;
      stem.castShadow = leaves.castShadow = true;
      tree.add(stem, leaves);
      tree.position.set(part.x, part.z - low, part.y);
      return tree;
    }
    const shape = part.kind === 'gable' ? new THREE.Mesh(unitGable, [paint(part.m), paint('wall')]) : new THREE.Mesh(unitBox, paint(part.m));
    shape.position.set(part.x, part.z - low, part.y);
    shape.scale.set(part.w, part.h, part.d);
    shape.castShadow = part.h > 0.1;
    shape.receiveShadow = true;
    return shape;
  }

  const group = (parts: Part[], low = 0) => {
    const made = new THREE.Group();
    made.add(...parts.map((part) => mesh(part, low)));
    return made;
  };

  let world = new THREE.Group();
  let rising: { node: THREE.Group; at: number }[] = [];
  let movers: { node: THREE.Group; mover: Mover }[] = [];
  let data: SceneData | null = null;
  let radius = 1;
  let height = 1;
  /** Seconds the present model has been playing. */
  let clock = 0;
  let turned = 0;
  let playing = true;
  /** A model shown still has not been seen building itself: the first play shows that. */
  let unplayed = false;
  let onScreen = true;
  let frame = 0;
  let last = 0;

  function pose() {
    if (!data) return;
    for (const { node, at } of rising) {
      const t = settle((clock - at) / 0.7);
      node.visible = t > 0;
      node.scale.y = Math.max(t, 0.001);
    }
    for (const { node, mover } of movers) {
      const gone = (clock - (mover.delay ?? 0)) / mover.seconds;
      // Nothing drives before the ground is ready.
      node.visible = clock > 1.2;
      let t = clamp(gone, 0, 1);
      if (mover.run === 'once') t = easeOut(t);
      else if (gone > 0 && mover.run === 'loop') t = gone % 1;
      else if (gone > 0) {
        const there = gone % 2;
        t = THREE.MathUtils.smoothstep(there > 1 ? 2 - there : there, 0, 1);
      }
      const [a, b] = [mover.from, mover.to];
      node.position.set(a[0] + (b[0] - a[0]) * t, a[2] + (b[2] - a[2]) * t, a[1] + (b[1] - a[1]) * t);
    }

    // The camera: a short swing in, then a slow sway. The flat starts as a plan, seen from above.
    const intro = easeOut(clamp((clock - (data.fromPlan ? 0.5 : 0)) / 2.2, 0, 1));
    const sway = SWAY * Math.sin((Math.max(clock - 2.2, 0) / SWAY_SECONDS) * Math.PI * 2);
    const home = data.fromPlan ? rad(28) : rad(45);
    const from = data.fromPlan ? 0 : home - rad(35);
    const around = from + (home - from) * intro + sway * intro + turned;
    const up = data.fromPlan ? rad(89.9) + (rad(42) - rad(89.9)) * intro : ISO;

    const aspect = host.clientWidth / Math.max(host.clientHeight, 1);
    let halfW = radius * 1.02;
    let halfH = (height * Math.cos(up) + 2 * radius * Math.sin(up)) * 0.52;
    if (halfW / halfH > aspect) halfH = halfW / aspect;
    else halfW = halfH * aspect;
    Object.assign(camera, { left: -halfW, right: halfW, top: halfH, bottom: -halfH });
    camera.updateProjectionMatrix();
    const far = radius * 4 + height;
    camera.position.set(Math.sin(around) * Math.cos(up) * far, height / 2 + Math.sin(up) * far, Math.cos(around) * Math.cos(up) * far);
    camera.lookAt(0, height / 2, 0);
  }

  const draw = () => {
    pose();
    renderer.render(scene, camera);
  };

  function tick(now: number) {
    // A long gap, such as a hidden tab, does not jump the model forward.
    clock += Math.min((now - last) / 1000, 0.1);
    last = now;
    draw();
    frame = requestAnimationFrame(tick);
  }

  function run() {
    cancelAnimationFrame(frame);
    if (playing && onScreen) {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    } else draw();
  }

  function retheme() {
    const style = getComputedStyle(host);
    for (const [name, variable] of Object.entries(COLOURS)) {
      const colour = style.getPropertyValue(variable).trim();
      if (colour) materials.get(name)!.color.setStyle(colour);
    }
    // At night, in the dark theme, the windows are lit.
    const page = new THREE.Color().setStyle(style.getPropertyValue('--bg').trim() || '#ffffff');
    const night = page.r + page.g + page.b < 0.3;
    if (night) paint('glass').color.set(0x3a2e1a);
    paint('glass').emissive.set(night ? 0xb07c2e : 0x000000);
    draw();
  }

  const resize = new ResizeObserver(() => {
    renderer.setSize(host.clientWidth, host.clientHeight, false);
    draw();
  });
  resize.observe(host);
  const seen = new IntersectionObserver((entries) => {
    onScreen = entries[entries.length - 1]!.isIntersecting;
    run();
  });
  seen.observe(host);
  const themes = new MutationObserver(retheme);
  themes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  system.addEventListener('change', retheme);

  // Dragging sideways turns the model; up and down still scrolls the page.
  let held: number | null = null;
  const down = (event: PointerEvent) => {
    held = event.clientX;
    canvas.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent) => {
    if (held === null) return;
    turned -= ((event.clientX - held) / Math.max(host.clientWidth, 1)) * Math.PI;
    held = event.clientX;
    if (!playing) draw();
  };
  const release = () => (held = null);
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);

  retheme();

  return {
    show(next) {
      scene.remove(world);
      data = next;
      world = new THREE.Group();
      const model = new THREE.Group();
      model.add(group(next.base));

      // Where everything stands, fully built, to centre it and fit the view round it.
      const whole = new THREE.Box3().setFromObject(group([...next.base, ...next.items.flat()]));
      const size = whole.getSize(new THREE.Vector3());
      const middle = whole.getCenter(new THREE.Vector3());
      radius = Math.hypot(size.x, size.z) / 2;
      height = size.y;
      model.position.set(-middle.x, -whole.min.y, -middle.z);

      // Items rise one after another, from the far corner to the near one.
      rising = next.items.map((parts) => {
        const low = Math.min(...parts.map((part) => part.z));
        const node = group(parts, low);
        node.position.y = low;
        model.add(node);
        const first = parts[0]!;
        const nearness = clamp((first.x - whole.min.x + first.y - whole.min.z) / (size.x + size.z), 0, 1);
        return { node, at: (next.fromPlan ? 0.6 : 0.15) + nearness * 1.3 };
      });
      movers = next.movers.map((mover) => {
        const node = group(mover.parts);
        model.add(node);
        return { node, mover };
      });
      world.add(model);
      scene.add(world);

      sun.position.set(radius * 0.7, height / 2 + radius * 2.2, radius * 1.5);
      sun.target.position.set(0, height / 2, 0);
      const reach = radius + height / 2;
      Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 0.1, far: radius * 6 + height });
      sun.shadow.camera.updateProjectionMatrix();

      clock = playing ? 0 : STILL;
      unplayed = !playing;
      turned = 0;
      run();
    },
    setPlaying(next) {
      if (next === playing) return;
      playing = next;
      // Pausing part of the way through the build finishes it.
      if (!playing) clock = Math.max(clock, STILL);
      else if (unplayed) clock = 0;
      if (playing) unplayed = false;
      run();
    },
    dispose() {
      cancelAnimationFrame(frame);
      resize.disconnect();
      seen.disconnect();
      themes.disconnect();
      system.removeEventListener('change', retheme);
      for (const geometry of [unitBox, unitGable, trunk, crown]) geometry.dispose();
      for (const material of materials.values()) material.dispose();
      sun.shadow.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
