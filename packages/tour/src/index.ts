import { gltfNameOf } from './names.js';
import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { JsonPatchOp, Point } from '@project/spec';
import {
  CROUCH_EYE_HEIGHT,
  defaultStops,
  DoorSet,
  doorInFocus,
  EYE_HEIGHT,
  guidedPath,
  levelBoxes,
  movePlayer,
  ReachabilityTracker,
  reachableRooms,
  roomAt,
  sampleSpline,
  SPRINT_SPEED,
  swatchPatch,
  WALK_SPEED,
  type CameraSpline,
  type Surface,
  type TourData,
  type TourLevel,
  type TourRoom,
} from './core.js';

export * from './core.js';

export type TourEvent = 'ready' | 'progress' | 'error';

export interface TourOptions {
  glbUrl: string;
  /** Serves `TourData`: the colliders plus the rooms, doors and dimensions the tour draws. */
  collidersUrl: string;
  mode: 'free' | 'guided';
  /** Fixes the guided route's order. */
  seed: number;
  quality?: 'auto' | 'desktop' | 'mobile';
  /** Needed only if the GLB uses Draco. */
  dracoDecoderPath?: string;
  headBob?: boolean;
  onSpecPatch?: (op: JsonPatchOp) => void;
  /** For making videos and pictures: no HUD and no labels, and frames advance only when asked. */
  capture?: boolean;
}

/** Drives a tour one frame at a time, so a recording is smooth however slowly the machine renders. */
export interface TourCapture {
  /** Advance by exactly this many seconds and draw. */
  step(dt: number): { roomLabel: string | null; levelName: string; time: number; duration: number };
  /** A wide view across one room, from whichever corner is clear of furniture. */
  room(roomId: string): void;
  /** The level from above with its ceiling off, like a doll's house. */
  aerial(levelId: string): void;
  rooms(): { roomId: string; type: string; levelId: string; label: string }[];
  canvas: HTMLCanvasElement;
}

export interface TourState {
  position: Point;
  yaw: number;
  pitch: number;
  levelId: string;
  roomId: string | undefined;
  focusDoor: string | null;
  doors: Record<string, number>;
  dimsVisible: boolean;
  quality: 'desktop' | 'mobile';
  frames: number;
  reachable: string[];
  guided: { playing: boolean; time: number; duration: number } | null;
}

export interface Tour {
  on(event: TourEvent, listener: (detail?: unknown) => void): void;
  state(): TourState;
  play(): void;
  pause(): void;
  seek(time: number): void;
  /** Place the player directly, such as when a host page links to a room. */
  moveTo(x: number, y: number, yaw?: number): void;
  applySwatch(roomId: string, surface: Surface, materialId: string): void;
  dispose(): void;
  capture: TourCapture;
}

const GUIDED_SWEEP = Math.PI * 0.9;
const GUIDED_PITCH = -0.16;
const CAPTURE_PAN = 0.5;
const LOOK_SPEED = 1.6;
const MOUSE_SENSITIVITY = 0.0022;
const TOUCH_SENSITIVITY = 0.005;
const MAX_PITCH = 1.45;
const MOBILE_FRAME_SECONDS = 1 / 30;
const DOOR_AUTO_OPEN_RANGE = 1.3;
const LABEL_MIN_DISTANCE = 2.2;

const toWorld = (x: number, y: number, z: number) => new THREE.Vector3(x, z, -y);

const HUD_CSS = `
.tour-hud{position:fixed;inset:0;pointer-events:none;font:14px/1.4 system-ui,sans-serif;color:#fff}
.tour-cross{position:absolute;left:50%;top:50%;width:6px;height:6px;margin:-3px;border-radius:50%;background:#fffc;box-shadow:0 0 2px #000}
.tour-prompt{position:absolute;left:50%;top:58%;transform:translateX(-50%);padding:6px 12px;background:#000a;border-radius:6px;display:none}
.tour-room{position:absolute;left:16px;top:16px;padding:6px 12px;background:#000a;border-radius:6px}
.tour-help{position:absolute;right:16px;top:16px;padding:6px 12px;background:#000a;border-radius:6px;max-width:320px}
.tour-sheet{position:absolute;left:0;right:0;bottom:0;padding:12px 16px;background:#101418ee;display:none;pointer-events:auto;max-height:45%;overflow:auto}
.tour-sheet h2{font-size:14px;margin:6px 0}
.tour-swatches{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px}
.tour-swatch{min-width:44px;min-height:44px;padding:6px 10px;border:2px solid #fff4;border-radius:6px;color:#111;font:12px system-ui,sans-serif;cursor:pointer}
.tour-swatch[aria-pressed=true]{border-color:#fff;outline:2px solid #4af}
.tour-stick{position:absolute;left:24px;bottom:24px;width:110px;height:110px;border-radius:50%;background:#fff2;display:none;pointer-events:auto;touch-action:none}
.tour-stick-knob{position:absolute;left:35px;top:35px;width:40px;height:40px;border-radius:50%;background:#fff8}
.tour-button{position:absolute;right:24px;min-width:64px;min-height:44px;background:#000a;color:#fff;border:1px solid #fff6;border-radius:8px;display:none;pointer-events:auto;font:14px system-ui,sans-serif}
@media (max-width:700px){.tour-help{left:16px;right:16px;top:60px;max-width:none}}
`;

function labelSprite(text: string, big: boolean): THREE.Sprite {
  const canvas = document.createElement('canvas');
  const SCALE = 2;
  const size = big ? 30 : 22;
  const ctx = canvas.getContext('2d')!;
  ctx.font = `600 ${size * SCALE}px system-ui, sans-serif`;
  const width = Math.ceil(ctx.measureText(text).width) + 24 * SCALE;
  canvas.width = width;
  canvas.height = (size + 16) * SCALE;
  ctx.font = `600 ${size * SCALE}px system-ui, sans-serif`;
  ctx.fillStyle = 'rgba(16,20,24,0.78)';
  ctx.beginPath();
  ctx.roundRect(0, 0, canvas.width, canvas.height, 10 * SCALE);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  // Depth testing keeps a label from showing through the walls in front of it.
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: true }));
  const height = big ? 0.34 : 0.2;
  sprite.scale.set((height * canvas.width) / canvas.height, height, 1);
  return sprite;
}

/** Start a tour on a canvas. Loads the GLB and data in parallel, then fires `ready` exactly once. */
export function initTour(canvas: HTMLCanvasElement, opts: TourOptions): Tour {
  const listeners = new Map<TourEvent, ((detail?: unknown) => void)[]>();
  const emit = (event: TourEvent, detail?: unknown) => (listeners.get(event) ?? []).forEach((listener) => listener(detail));

  const isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
  const quality: 'desktop' | 'mobile' = !opts.quality || opts.quality === 'auto' ? (isTouch ? 'mobile' : 'desktop') : opts.quality;

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: quality === 'desktop', preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, quality === 'mobile' ? 1.5 : 2));
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xcfdde8);
  const camera = new THREE.PerspectiveCamera(70, 1, 0.05, 200);
  camera.rotation.order = 'YXZ';
  // Two low lights from different sides give each wall direction its own tone, so corners read
  // clearly. The light from below stays pale, because it is what lights the ceilings.
  scene.add(new THREE.HemisphereLight(0xffffff, 0xe6e2da, 1.7));
  const keyLight = new THREE.DirectionalLight(0xfff4e6, 1.3);
  keyLight.position.set(5, 6, 3);
  scene.add(keyLight);
  const fillLight = new THREE.DirectionalLight(0xe6efff, 0.55);
  fillLight.position.set(-6, 4, -5);
  scene.add(fillLight);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshStandardMaterial({ color: 0x8f9a7d, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.08;
  scene.add(ground);

  const resize = () => {
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };
  window.addEventListener('resize', resize);
  resize();

  let data: TourData | null = null;
  let doors: DoorSet;
  let level: TourLevel;
  let tracker: ReachabilityTracker;
  const position: Point = [0, 0];
  let yaw = 0;
  let pitch = 0;
  let focus: string | null = null;
  let dimsVisible = false;
  let frames = 0;
  let disposed = false;
  let raf = 0;
  let bobPhase = 0;

  const doorNodes = new Map<string, { object: THREE.Object3D; base: number; openAngle: number }>();
  const labels = new Map<string, THREE.Sprite>();
  const dimGroups = new Map<string, THREE.Group>();
  const surfaces = new Map<string, THREE.Mesh>();
  let root: THREE.Object3D | null = null;

  // Guided playback: one route per level, visited in turn.
  let segments: { level: TourLevel; spline: CameraSpline; start: number }[] = [];
  let guidedDuration = 0;
  let guidedTime = 0;
  let playing = false;

  // Input.
  const keys = new Set<string>();
  let lookX = 0;
  let lookY = 0;
  const stick = { x: 0, y: 0 };

  // HUD. Built with DOM nodes so that labels and materials are always plain text.
  const hud = document.createElement('div');
  hud.className = 'tour-hud';
  const style = document.createElement('style');
  style.textContent = HUD_CSS;
  hud.append(style);
  const make = (cls: string, parent: HTMLElement = hud, tag = 'div') => {
    const el = document.createElement(tag);
    el.className = cls;
    parent.append(el);
    return el;
  };
  make('tour-cross');
  const prompt = make('tour-prompt');
  const roomTag = make('tour-room');
  const help = make('tour-help');
  help.textContent = isTouch
    ? 'Left stick walks. Drag the right side to look.'
    : 'Click to look with the mouse. WASD walk, arrows look, Shift sprint, Space crouch, E door, G stairs, T dimensions, M materials.';
  const sheet = make('tour-sheet');
  const stickEl = make('tour-stick');
  const knob = make('tour-stick-knob', stickEl);
  const makeButton = (text: string, bottom: number, action: () => void) => {
    const button = make('tour-button', hud, 'button') as HTMLButtonElement;
    button.textContent = text;
    button.style.bottom = `${bottom}px`;
    button.addEventListener('click', action);
    if (isTouch) button.style.display = 'block';
    return button;
  };
  if (!opts.capture) document.body.append(hud);

  const activeDoor = () => {
    if (focus) {
      doors.toggle(focus);
      tracker.notifyChange();
    }
  };
  const canChangeLevel = () => data !== null && data.levels.length > 1 && roomAt(level, position)?.type === 'stair';
  const changeLevel = () => {
    if (!data || !canChangeLevel()) return;
    const index = data.levels.indexOf(level);
    const next = data.levels[(index + 1) % data.levels.length]!;
    const stair = next.rooms.find((room) => room.type === 'stair');
    if (!stair) return;
    level = next;
    position[0] = stair.center[0];
    position[1] = stair.center[1];
    tracker.current = reachableRooms(level, stair.roomId, doors);
  };
  const toggleDims = () => {
    dimsVisible = !dimsVisible;
  };
  const toggleSheet = () => {
    const open = sheet.style.display === 'block';
    sheet.style.display = open ? 'none' : 'block';
    if (!open) renderSheet();
  };
  if (isTouch) {
    stickEl.style.display = 'block';
    makeButton('Door', 170, activeDoor);
    makeButton('Materials', 110, toggleSheet);
    makeButton('Dimensions', 50, toggleDims);
    makeButton('Stairs', 230, changeLevel);
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.repeat) return;
    keys.add(event.code);
    if (event.code === 'KeyE') activeDoor();
    if (event.code === 'KeyG') changeLevel();
    if (event.code === 'KeyM') toggleSheet();
    if (event.code === 'KeyT') toggleDims();
    if (event.code === 'Space' || event.code.startsWith('Arrow')) event.preventDefault();
  };
  const onKeyUp = (event: KeyboardEvent) => keys.delete(event.code);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  const onCanvasClick = () => {
    if (!isTouch) canvas.requestPointerLock?.();
  };
  const onMouseMove = (event: MouseEvent) => {
    if (document.pointerLockElement === canvas) {
      lookX += event.movementX;
      lookY += event.movementY;
    }
  };
  canvas.addEventListener('click', onCanvasClick);
  document.addEventListener('mousemove', onMouseMove);

  // Touch: a joystick for walking, and anywhere else on the canvas for looking.
  let stickTouch: number | null = null;
  const lookTouches = new Map<number, { x: number; y: number }>();
  const moveKnob = (touch: Touch) => {
    const box = stickEl.getBoundingClientRect();
    const r = box.width / 2;
    let dx = (touch.clientX - box.left - r) / r;
    let dy = (touch.clientY - box.top - r) / r;
    const length = Math.hypot(dx, dy);
    if (length > 1) {
      dx /= length;
      dy /= length;
    }
    stick.x = dx;
    stick.y = dy;
    knob.style.transform = `translate(${dx * 35}px,${dy * 35}px)`;
  };
  const onStickStart = (event: TouchEvent) => {
    event.preventDefault();
    const touch = event.changedTouches[0]!;
    stickTouch = touch.identifier;
    moveKnob(touch);
  };
  const onStickMove = (event: TouchEvent) => {
    event.preventDefault();
    for (const touch of Array.from(event.changedTouches)) if (touch.identifier === stickTouch) moveKnob(touch);
  };
  const onStickEnd = (event: TouchEvent) => {
    for (const touch of Array.from(event.changedTouches)) {
      if (touch.identifier === stickTouch) {
        stickTouch = null;
        stick.x = stick.y = 0;
        knob.style.transform = '';
      }
    }
  };
  stickEl.addEventListener('touchstart', onStickStart, { passive: false });
  stickEl.addEventListener('touchmove', onStickMove, { passive: false });
  stickEl.addEventListener('touchend', onStickEnd);
  stickEl.addEventListener('touchcancel', onStickEnd);
  const onLookStart = (event: TouchEvent) => {
    for (const touch of Array.from(event.changedTouches)) lookTouches.set(touch.identifier, { x: touch.clientX, y: touch.clientY });
  };
  const onLookMove = (event: TouchEvent) => {
    event.preventDefault();
    for (const touch of Array.from(event.changedTouches)) {
      const last = lookTouches.get(touch.identifier);
      if (!last) continue;
      yaw -= (touch.clientX - last.x) * TOUCH_SENSITIVITY;
      pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch - (touch.clientY - last.y) * TOUCH_SENSITIVITY));
      lookTouches.set(touch.identifier, { x: touch.clientX, y: touch.clientY });
    }
  };
  const onLookEnd = (event: TouchEvent) => {
    for (const touch of Array.from(event.changedTouches)) lookTouches.delete(touch.identifier);
  };
  canvas.addEventListener('touchstart', onLookStart, { passive: true });
  canvas.addEventListener('touchmove', onLookMove, { passive: false });
  canvas.addEventListener('touchend', onLookEnd);
  canvas.addEventListener('touchcancel', onLookEnd);

  function applySwatch(roomId: string, surface: Surface, materialId: string): void {
    if (!data) return;
    const room = data.levels.flatMap((l) => l.rooms).find((candidate) => candidate.roomId === roomId);
    const mesh = surfaces.get(`${surface}:${roomId}`);
    const source = data.materials[materialId];
    if (!room || !mesh || !source) return;
    // Each surface owns a clone, because the GLB shares one material across rooms using it.
    const material = mesh.material as THREE.MeshStandardMaterial;
    material.color.setRGB(source.color[0], source.color[1], source.color[2], THREE.SRGBColorSpace);
    material.roughness = source.roughness;
    material.metalness = source.metalness;
    const op = swatchPatch(room, surface, materialId);
    room[surface] = materialId;
    room.finishes = { ...room.finishes, [surface]: materialId };
    opts.onSpecPatch?.(op);
    if (sheet.style.display === 'block') renderSheet();
  }

  function renderSheet(): void {
    sheet.replaceChildren();
    if (!data) return;
    const room: TourRoom | undefined = roomAt(level, position);
    const title = document.createElement('h2');
    title.textContent = room ? `Materials: ${room.label}` : 'Walk into a room to change its materials';
    sheet.append(title);
    if (!room) return;
    for (const surface of ['floor', 'ceiling'] as const) {
      const label = document.createElement('h2');
      label.textContent = surface === 'floor' ? 'Floor' : 'Ceiling';
      const row = document.createElement('div');
      row.className = 'tour-swatches';
      for (const id of data.swatches[surface]) {
        const material = data.materials[id]!;
        const button = document.createElement('button');
        button.className = 'tour-swatch';
        button.textContent = material.name;
        button.dataset.material = id;
        button.setAttribute('aria-pressed', String(room[surface] === id));
        button.style.background = `rgb(${material.color.map((c) => Math.round(c * 255)).join(',')})`;
        button.addEventListener('click', () => applySwatch(room.roomId, surface, id));
        row.append(button);
      }
      sheet.append(label, row);
    }
  }

  function buildLabelsAndDims(d: TourData): void {
    for (const lvl of d.levels) {
      for (const room of lvl.rooms) {
        const sprite = labelSprite(room.label, true);
        sprite.position.copy(toWorld(room.center[0], room.center[1], lvl.elevation + 1.95));
        sprite.visible = !opts.capture;
        scene.add(sprite);
        labels.set(room.roomId, sprite);
      }
      const group = new THREE.Group();
      const DIM_Z = lvl.elevation + 1.1;
      const points: THREE.Vector3[] = [];
      for (const dim of lvl.dims) {
        const a = toWorld(dim.a[0], dim.a[1], DIM_Z);
        const b = toWorld(dim.b[0], dim.b[1], DIM_Z);
        points.push(a, b);
        const sprite = labelSprite(dim.label, false);
        sprite.position.copy(a.clone().add(b).multiplyScalar(0.5));
        group.add(sprite);
      }
      group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: 0xff5a36 })));
      group.visible = false;
      scene.add(group);
      dimGroups.set(lvl.levelId, group);
    }
  }

  function indexScene(gltfRoot: THREE.Object3D, d: TourData): void {
    root = gltfRoot;
    for (const door of d.colliders.doors) {
      const object = gltfRoot.getObjectByName(gltfNameOf(`door:${door.openingId}`));
      if (object) {
        const quaternion = new THREE.Euler().setFromQuaternion(object.quaternion, 'YXZ');
        doorNodes.set(door.openingId, { object, base: quaternion.y, openAngle: door.openAngle });
      }
    }
    for (const lvl of d.levels) {
      for (const room of lvl.rooms) {
        for (const [surface, prefix] of [['floor', 'floor'], ['ceiling', 'ceiling']] as const) {
          const object = gltfRoot.getObjectByName(gltfNameOf(`${prefix}:${room.roomId}`));
          const mesh = object as THREE.Mesh | undefined;
          if (mesh?.isMesh) {
            mesh.material = (mesh.material as THREE.Material).clone();
            surfaces.set(`${surface}:${room.roomId}`, mesh);
          }
        }
      }
    }
  }

  function applyDoors(): void {
    for (const [id, node] of doorNodes) {
      node.object.quaternion.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, node.base + node.openAngle * doors.fraction(id));
    }
  }

  function updatePlayer(dt: number, d: TourData): void {
    lookX *= MOUSE_SENSITIVITY;
    lookY *= MOUSE_SENSITIVITY;
    yaw -= lookX;
    pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch - lookY));
    lookX = lookY = 0;
    if (keys.has('ArrowLeft')) yaw += LOOK_SPEED * dt;
    if (keys.has('ArrowRight')) yaw -= LOOK_SPEED * dt;
    if (keys.has('ArrowUp')) pitch = Math.min(MAX_PITCH, pitch + LOOK_SPEED * dt);
    if (keys.has('ArrowDown')) pitch = Math.max(-MAX_PITCH, pitch - LOOK_SPEED * dt);

    const forward = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0) - stick.y;
    const strafe = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0) + stick.x;
    const length = Math.hypot(forward, strafe);
    if (length > 0.01) {
      const speed = (keys.has('ShiftLeft') || keys.has('ShiftRight') ? SPRINT_SPEED : WALK_SPEED) * dt * Math.min(1, length);
      const [fx, fy] = [forward / Math.max(1, length), strafe / Math.max(1, length)];
      const delta: Point = [(-Math.sin(yaw) * fx + Math.cos(yaw) * fy) * speed, (Math.cos(yaw) * fx + Math.sin(yaw) * fy) * speed];
      const bounds = d.colliders.bounds.find((b) => b.levelId === level.levelId)!.polygons;
      const next = movePlayer(position, delta, levelBoxes(d.colliders, level, doors), bounds);
      position[0] = next[0];
      position[1] = next[1];
      if (opts.headBob) bobPhase += speed * 6;
    }
  }

  /** The corner with the longest clear view across a room, kept away from the furniture. */
  function viewpoint(room: TourRoom, lvl: TourLevel, d: TourData): Point {
    const blocks = d.colliders.furniture?.filter((item) => item.levelId === lvl.levelId) ?? [];
    const spots = room.polygon.map((corner) => {
      const reach = Math.hypot(room.center[0] - corner[0], room.center[1] - corner[1]) || 1;
      const inset = Math.min(0.55, reach / 2);
      const spot: Point = [corner[0] + ((room.center[0] - corner[0]) / reach) * inset, corner[1] + ((room.center[1] - corner[1]) / reach) * inset];
      const clearance = Math.min(9, ...blocks.map((item) => Math.hypot(item.x - spot[0], item.y - spot[1]) - Math.max(item.halfLength, item.halfThickness)));
      // Being close to something fills the picture with it, so clearance counts for more than reach.
      return { spot, score: Math.min(clearance, 1.5) * 2 + reach * 0.3 };
    });
    return spots.reduce((best, next) => (next.score > best.score + 1e-9 ? next : best)).spot;
  }

  function updateGuided(dt: number): void {
    if (segments.length === 0) return;
    if (playing) {
      guidedTime = Math.min(guidedDuration, guidedTime + dt);
      if (guidedTime >= guidedDuration) playing = false;
    }
    const segment = segments.findLast((candidate) => candidate.start <= guidedTime) ?? segments[0]!;
    const changedLevel = segment.level !== level;
    level = segment.level;
    const pose = sampleSpline(segment.spline, guidedTime - segment.start);
    if (!pose) return;
    position[0] = pose.position[0];
    position[1] = pose.position[1];
    let lookAt = pose.lookAt;
    let sweep = (pose.dwell ?? 0) * GUIDED_SWEEP;
    // A recording steps back to the room's best corner and looks across it, as a photographer would.
    const dwellRoom = opts.capture && pose.dwell !== undefined && data ? level.rooms.find((room) => room.roomId === pose.roomId) : undefined;
    if (dwellRoom && data) {
      const spot = viewpoint(dwellRoom, level, data);
      const x = Math.min(1, pose.dwell! / 0.45);
      const eased = x * x * (3 - 2 * x);
      position[0] = pose.position[0] + (spot[0] - pose.position[0]) * eased;
      position[1] = pose.position[1] + (spot[1] - pose.position[1]) * eased;
      lookAt = dwellRoom.center;
      sweep = (pose.dwell! - 0.5) * CAPTURE_PAN;
      // Close to the centre the direction to it swings wildly, so look past it from the start.
      if (eased < 0.35) lookAt = [dwellRoom.center[0] + (dwellRoom.center[0] - spot[0]), dwellRoom.center[1] + (dwellRoom.center[1] - spot[1])];
    }
    // Turn smoothly toward the target rather than snapping at each leg.
    // While standing in a room, sweep across it, so the view takes in more than one corner.
    const target = Math.atan2(-(lookAt[0] - position[0]), lookAt[1] - position[1]) + sweep;
    let diff = target - yaw;
    while (diff > Math.PI) diff -= 2 * Math.PI;
    while (diff < -Math.PI) diff += 2 * Math.PI;
    yaw = changedLevel ? target : yaw + diff * Math.min(1, dt * 3);
    pitch += (GUIDED_PITCH - pitch) * Math.min(1, dt * 3);
    // Doors open ahead of the camera, because a guided route passes through them.
    for (const link of level.links) {
      const near = Math.hypot(link.at[0] - position[0], link.at[1] - position[1]) < DOOR_AUTO_OPEN_RANGE;
      if (near !== doors.isOpen(link.doorId) && (near || playing)) doors.toggle(link.doorId);
    }
  }

  let last = 0;
  let accumulated = 0;
  function frame(now: number): void {
    if (disposed) return;
    raf = requestAnimationFrame(frame);
    const raw = last === 0 ? 0 : Math.min(0.1, (now - last) / 1000);
    last = now;
    accumulated += raw;
    // The mobile preset holds a steady 30 fps rather than draining the battery on 60.
    if (quality === 'mobile' && accumulated < MOBILE_FRAME_SECONDS - 0.002) return;
    const dt = accumulated;
    accumulated = 0;
    if (data) advance(dt, data);
  }

  function advance(dt: number, d: TourData): void {
    if (opts.mode === 'guided') updateGuided(dt);
    else updatePlayer(dt, d);
    doors.update(dt);
    tracker.update(dt);

    applyDoors();
    const crouching = keys.has('Space');
    const bob = opts.headBob ? Math.sin(bobPhase) * 0.015 : 0;
    camera.position.copy(toWorld(position[0], position[1], level.elevation + (crouching ? CROUCH_EYE_HEIGHT : EYE_HEIGHT) + bob));
    camera.rotation.set(pitch, yaw, 0);

    const wallBoxes = d.colliders.walls.flatMap((wall) => wall.boxes).filter((box) => box.zMin === level.elevation);
    focus = opts.mode === 'free' ? doorInFocus(position, yaw, doors, wallBoxes, level) : null;
    const canStairs = canChangeLevel();
    const doorWord = focus && doors.isOpen(focus) ? 'close' : 'open';
    const doorPrompt = isTouch ? `Tap Door to ${doorWord}` : `E: ${doorWord} door`;
    const stairPrompt = isTouch ? 'Tap Stairs to change level' : 'G: change level';
    prompt.textContent = focus ? doorPrompt : canStairs ? stairPrompt : '';
    prompt.style.display = prompt.textContent ? 'block' : 'none';
    const here = roomAt(level, position);
    roomTag.textContent = here ? `${level.name}: ${here.label}` : level.name;

    for (const lvl of d.levels) {
      const visible = lvl === level;
      dimGroups.get(lvl.levelId)!.visible = visible && dimsVisible;
      for (const room of lvl.rooms) {
        const sprite = labels.get(room.roomId)!;
        // Up close a label fills the view, and the room tag already names this room.
        sprite.visible = !opts.capture && visible && Math.hypot(room.center[0] - position[0], room.center[1] - position[1]) > LABEL_MIN_DISTANCE;
        sprite.material.opacity = tracker.current.has(room.roomId) || room.roomId === here?.roomId ? 1 : 0.55;
      }
    }

    renderer.render(scene, camera);
    frames++;
  }

  const fail = (error: unknown) => emit('error', error);

  const loadAll = async () => {
    const loader = new GLTFLoader();
    if (opts.dracoDecoderPath) {
      const draco = new DRACOLoader();
      draco.setDecoderPath(opts.dracoDecoderPath);
      loader.setDRACOLoader(draco);
    }
    const [gltf, response] = await Promise.all([
      loader.loadAsync(opts.glbUrl, (event) => {
        if (event.total > 0) emit('progress', event.loaded / event.total);
      }),
      fetch(opts.collidersUrl),
    ]);
    if (disposed) return;
    if (!response.ok) throw new Error(`Could not load tour data: ${response.status}`);
    const d = (await response.json()) as TourData;
    data = d;
    level = d.levels.find((l) => l.levelId === d.start.levelId) ?? d.levels[0]!;
    position[0] = d.start.x;
    position[1] = d.start.y;
    yaw = d.start.yaw;
    doors = new DoorSet(d.colliders.doors);
    tracker = new ReachabilityTracker(() => reachableRooms(level, roomAt(level, position)?.roomId, doors));
    scene.add(gltf.scene);
    indexScene(gltf.scene, d);
    buildLabelsAndDims(d);
    if (opts.mode === 'guided') {
      let start = 0;
      const ordered = [level, ...d.levels.filter((candidate) => candidate !== level)];
      segments = ordered.map((lvl, i) => {
        const stair = lvl.rooms.find((room) => room.type === 'stair');
        const entry: Point = i === 0 ? [d.start.x, d.start.y] : (stair?.center ?? lvl.rooms[0]!.center);
        let stops = defaultStops(lvl, entry, opts.seed);
        // A video walks through halls and stairs but does not stop to stare at their walls.
        if (opts.capture) {
          const worthStopping = stops.filter((stop) => !['corridor', 'stair'].includes(lvl.rooms.find((room) => room.roomId === stop.roomId)?.type ?? ''));
          if (worthStopping.length > 0) stops = worthStopping;
        }
        // Finish a level at its stair, so the cut to the next level follows a real route.
        if (stair && i < ordered.length - 1) stops = [...stops.filter((stop) => stop.roomId !== stair.roomId), ...stops.filter((stop) => stop.roomId === stair.roomId)];
        const spline = guidedPath(lvl, { entry, stops });
        const segment = { level: lvl, spline, start };
        start += spline.duration;
        return segment;
      });
      guidedDuration = start;
      playing = true;
    }
    if (!opts.capture) raf = requestAnimationFrame(frame);
    emit('progress', 1);
    emit('ready');
  };
  // Listeners attach after this returns, so loading starts on the next tick.
  queueMicrotask(() => {
    loadAll().catch(fail);
  });

  return {
    on(event, listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    state() {
      const empty = !data;
      return {
        position: [position[0], position[1]],
        yaw,
        pitch,
        levelId: empty ? '' : level.levelId,
        roomId: empty ? undefined : roomAt(level, position)?.roomId,
        focusDoor: focus,
        doors: empty ? {} : Object.fromEntries(doors.doors.map((door) => [door.openingId, doors.fraction(door.openingId)])),
        dimsVisible,
        quality,
        frames,
        reachable: empty ? [] : [...tracker.current].sort(),
        guided: segments.length > 0 ? { playing, time: guidedTime, duration: guidedDuration } : null,
      };
    },
    play() {
      if (segments.length > 0) playing = true;
    },
    pause() {
      playing = false;
    },
    seek(time) {
      if (segments.length > 0) guidedTime = Math.max(0, Math.min(guidedDuration, time));
    },
    moveTo(x, y, nextYaw) {
      position[0] = x;
      position[1] = y;
      if (nextYaw !== undefined) yaw = nextYaw;
    },
    applySwatch,
    capture: {
      canvas,
      step(dt) {
        if (!data) throw new Error('The tour has not loaded yet.');
        advance(dt, data);
        return { roomLabel: roomAt(level, position)?.label ?? null, levelName: level.name, time: guidedTime, duration: guidedDuration };
      },
      rooms() {
        return (data?.levels ?? []).flatMap((lvl) => lvl.rooms.map((room) => ({ roomId: room.roomId, type: room.type, levelId: lvl.levelId, label: room.label })));
      },
      room(roomId) {
        const lvl = data?.levels.find((candidate) => candidate.rooms.some((room) => room.roomId === roomId));
        const room = lvl?.rooms.find((candidate) => candidate.roomId === roomId);
        if (!data || !lvl || !room) throw new Error(`No room "${roomId}".`);
        const spot = viewpoint(room, lvl, data);
        level = lvl;
        // Closed doors, because an open leaf near the camera can fill the whole picture.
        for (const door of doors.doors) doors.set(door.openingId, false);
        applyDoors();
        camera.position.copy(toWorld(spot[0], spot[1], lvl.elevation + 1.35));
        camera.lookAt(toWorld(room.center[0], room.center[1], lvl.elevation + 0.75));
        renderer.render(scene, camera);
      },
      aerial(levelId) {
        const lvl = data?.levels.find((candidate) => candidate.levelId === levelId);
        if (!data || !lvl || !root) throw new Error(`No level "${levelId}".`);
        const points = lvl.rooms.flatMap((room) => room.polygon);
        const xs = points.map((p) => p[0]);
        const ys = points.map((p) => p[1]);
        const [cx, cy] = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
        const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
        const hidden: THREE.Object3D[] = [];
        const top = lvl.elevation + lvl.height - 0.01;
        root.traverse((object) => {
          if (!(object as THREE.Mesh).isMesh || !object.visible) return;
          const box = new THREE.Box3().setFromObject(object);
          if (object.name.startsWith(gltfNameOf('ceiling:')) || box.min.y >= top) {
            object.visible = false;
            hidden.push(object);
          }
        });
        for (const door of doors.doors) doors.set(door.openingId, true);
        applyDoors();
        camera.position.copy(toWorld(cx + span * 0.35, cy - span * 0.75, lvl.elevation + span * 0.95));
        camera.lookAt(toWorld(cx, cy, lvl.elevation));
        renderer.render(scene, camera);
        for (const object of hidden) object.visible = true;
      },
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('mousemove', onMouseMove);
      canvas.removeEventListener('click', onCanvasClick);
      hud.remove();
      if (root) scene.remove(root);
      renderer.dispose();
    },
  };
}
