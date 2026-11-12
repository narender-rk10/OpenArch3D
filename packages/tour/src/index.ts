import { gltfNameOf } from './names.js';
import * as THREE from 'three';
import { addRealism, type ScanTextures, type Realism } from './realism.js';
import { takePhoto, type PhotoOptions } from './photo.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { JsonPatchOp, Point } from '@openarch3d/spec';
import {
  CROUCH_EYE_HEIGHT,
  defaultStops,
  DoorSet,
  doorInFocus,
  EYE_HEIGHT,
  guidedPath,
  groundLevel,
  movePlayer,
  placeAt,
  ReachabilityTracker,
  reachableRooms,
  roomAt,
  stairLanding,
  sampleSpline,
  SPRINT_SPEED,
  swatchPatch,
  walkArea,
  WALK_SPEED,
  type CameraSpline,
  type Surface,
  type TourData,
  type TourLevel,
  type TourRoom,
} from './core.js';

export * from './core.js';

/**
 * `photo` comes with `{ blob, label }` when a photo taken from the toolbox is ready, and
 * `make-object` with `{ description, image?, at }` when the user asks for an object where they stand.
 */
export type TourEvent = 'ready' | 'progress' | 'error' | 'photo' | 'make-object';
export type { PhotoOptions } from './photo.js';

export interface TourOptions {
  glbUrl: string;
  /** The file of each object in `TourData.objects`, by its `src`. One with no file is left out. */
  objectUrls?: Record<string, string>;
  /** Serves `TourData`: the colliders plus the rooms, doors and dimensions the tour draws. */
  collidersUrl: string;
  mode: 'free' | 'guided';
  /** Fixes the guided route's order. */
  seed: number;
  quality?: 'auto' | 'desktop' | 'mobile';
  /** Needed only if the GLB uses Draco. */
  dracoDecoderPath?: string;
  /** The district round the building (F-155), when `TourData.site` is set. */
  siteGlbUrl?: string;
  /** Photo-scanned surfaces, and a captured sky to light the scene. */
  scans?: ScanTextures;
  skyUrl?: string;
  headBob?: boolean;
  onSpecPatch?: (op: JsonPatchOp) => void;
  /** For making videos and pictures: no HUD and no labels, and frames advance only when asked. */
  capture?: boolean;
}

/** `turn` starts an orbit from another side of the level, in radians. */
export type TourShot = { kind: 'room'; roomId: string } | { kind: 'orbit'; levelId: string; turn?: number };

/** Drives a tour one frame at a time, so a recording is smooth however slowly the machine renders. */
export interface TourCapture {
  /** Advance by exactly this many seconds and draw. */
  step(dt: number): { roomLabel: string | null; levelName: string; time: number; duration: number };
  /** A wide view across one room, from whichever corner is clear of furniture. */
  room(roomId: string): void;
  /** The level from above with its ceiling off, like a doll's house. */
  aerial(levelId: string): void;
  /**
   * One frame of a moving shot for an advert: a slow push across a room, or a slow turn around a level
   * seen from above. `t` runs from 0 to 1 across the shot, and `dt` moves fans and dust.
   */
  shot(shot: TourShot, t: number, dt: number): void;
  rooms(): { roomId: string; type: string; levelId: string; label: string }[];
  /** A path-traced photo of the view as it stands, as a data URL: JPEG unless PNG is asked for. */
  photo(opts?: Pick<PhotoOptions, 'samples' | 'maxSeconds' | 'type'>): Promise<string>;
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
  /** How many placed objects are standing in the home. */
  objects: number;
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
  moveTo(x: number, y: number, yaw?: number, pitch?: number): void;
  applySwatch(roomId: string, surface: Surface, materialId: string): void;
  /** A path-traced photo of the current view. The walkthrough pauses while it is taken. */
  photo(opts?: PhotoOptions): Promise<Blob>;
  /** Take a photo as the toolbox's Photo button does: with progress, a preview, and the `photo` event. */
  shootPhoto(): Promise<void>;
  dispose(): void;
  capture: TourCapture;
}

const GUIDED_SWEEP = Math.PI * 0.9;
const GUIDED_PITCH = -0.16;
const CAPTURE_PAN = 0.5;
/** Metres an advert's room shot moves forward, and radians it turns. */
const ROOM_PUSH = 0.6;
const ROOM_PAN = 0.18;
/** Where the view from above stands, as an angle and a share of the level's size, and how far an orbit turns. */
const AERIAL_ANGLE = Math.atan2(-0.75, 0.35);
const AERIAL_REACH = Math.hypot(0.35, 0.75);
const ORBIT_TURN = 0.7;
const LOOK_SPEED = 1.6;
const MOUSE_SENSITIVITY = 0.0022;
const TOUCH_SENSITIVITY = 0.005;
const MAX_PITCH = 1.45;
const MOBILE_FRAME_SECONDS = 1 / 30;
const DOOR_AUTO_OPEN_RANGE = 1.3;
const LABEL_MIN_DISTANCE = 2.2;
const FAN_ROOMS = new Set<string>(['living', 'bedroom', 'dining']);
/** The outside view: how far back it starts, as a share of the building's size, and how fast it turns and zooms. */
const OUTSIDE_REACH = 0.95;
const OUTSIDE_TURN = 0.9;
const OUTSIDE_ZOOM = 0.8;
const OUTSIDE_EYE = 1.6;
const LAMP_DROP = 0.12;
/** Rooms furnished with a pendant by default, which is their ceiling light. */
const PENDANT_ROOMS = new Set<string>(['living', 'bedroom', 'kitchen', 'dining']);
const MIN_FAN_CEILING = 2.6;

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
.tour-tools{position:absolute;right:16px;top:50%;transform:translateY(-50%);display:flex;flex-direction:column;gap:6px;pointer-events:auto}
.tour-tool{min-width:112px;min-height:38px;padding:4px 12px;background:#000a;color:#fff;border:1px solid #fff6;border-radius:8px;font:14px system-ui,sans-serif;text-align:left;cursor:pointer}
.tour-tool:hover{background:#000d;border-color:#fff}
.tour-tool kbd{float:right;margin-left:10px;opacity:.7;font:12px system-ui,sans-serif}
.tour-tool:disabled{opacity:.5;cursor:default}
.tour-lift{position:absolute;left:50%;bottom:90px;transform:translateX(-50%);display:none;flex-wrap:wrap;justify-content:center;gap:6px;max-width:min(560px,92vw);padding:10px;background:#101418e6;border-radius:10px;pointer-events:auto;font:14px system-ui,sans-serif;color:#fff}
.tour-lift button{min-width:44px;min-height:38px;border-radius:8px;border:1px solid #fff6;background:#000a;color:#fff;font:14px system-ui,sans-serif;cursor:pointer}
.tour-lift button[aria-current]{background:#e8b04a;color:#101418}
.tour-object{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(440px,90vw);padding:14px;background:#101418f2;border-radius:10px;display:none;flex-direction:column;gap:8px;pointer-events:auto;color:#fff;font:14px system-ui,sans-serif}
.tour-object textarea{min-height:60px;border-radius:6px;padding:6px;font:14px system-ui,sans-serif}
.tour-object button{min-height:36px;border-radius:8px;border:1px solid #fff6;background:#000a;color:#fff;cursor:pointer}
.tour-photo{position:absolute;inset:0;margin:auto;width:min(720px,92vw);height:fit-content;padding:14px;background:#101418f2;border-radius:10px;display:none;pointer-events:auto}
.tour-photo img{display:block;width:100%;border-radius:6px;margin-bottom:10px}
.tour-photo p{margin:0 0 10px}
.tour-photo a,.tour-photo button{display:inline-block;margin-right:8px;padding:8px 14px;border-radius:8px;border:1px solid #fff6;background:#fff1;color:#fff;font:14px system-ui,sans-serif;text-decoration:none;cursor:pointer}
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
  // Light, sky and garden come from the realism layer, once the model has loaded.
  let realism: Realism | null = null;

  const resize = () => {
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    const drawn = renderer.getDrawingBufferSize(new THREE.Vector2());
    realism?.resize(drawn.x, drawn.y);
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
  const doorShadows = new Map<string, number>();
  const labels = new Map<string, THREE.Sprite>();
  const dimGroups = new Map<string, THREE.Group>();
  const surfaces = new Map<string, THREE.Mesh>();
  let root: THREE.Object3D | null = null;
  /** The district round the building, when it has one. */
  let siteRoot: THREE.Object3D | null = null;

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
    : 'Click or drag to look with the mouse. Hold WASD to walk, arrows look, Shift sprint, Space crouch, E door, G stairs, T dimensions, M materials, O outside, P photo.';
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
  const coreHere = () => {
    const type = roomAt(level, position)?.type;
    return type === 'stair' || type === 'lift' ? type : null;
  };
  const canChangeLevel = () => data !== null && data.levels.length > 1 && coreHere() !== null;
  /**
   * A climb or a lift ride under way: the walker moves from one storey to another over `duration`
   * seconds and cannot walk meanwhile.
   */
  let move: { from: Point; to: Point; fromZ: number; toZ: number; target: TourLevel; roomId: string; t: number; duration: number; kind: 'stair' | 'lift' } | null = null;
  const liftPanel = make('tour-lift');
  liftPanel.setAttribute('role', 'dialog');
  liftPanel.setAttribute('aria-label', 'Lift');
  /** Where a stair or lift comes out on another storey: the same core, found by its type and place. */
  const coreOn = (target: TourLevel, kind: 'stair' | 'lift'): TourRoom | undefined => {
    const here = roomAt(level, position);
    const candidates = target.rooms.filter((room) => room.type === kind);
    if (!here) return candidates[0];
    const away = (room: TourRoom) => Math.hypot(room.center[0] - here.center[0], room.center[1] - here.center[1]);
    return [...candidates].sort((a, b) => away(a) - away(b))[0];
  };
  const travel = (target: TourLevel, kind: 'stair' | 'lift') => {
    if (move || target === level) return;
    const core = coreOn(target, kind);
    if (!core) return;
    const storeys = Math.max(1, Math.round(Math.abs(target.elevation - level.elevation) / Math.max(level.height, 2.4)));
    const to = kind === 'stair' ? stairLanding(target, core) : core.center;
    move = {
      from: [position[0], position[1]],
      to: [to[0], to[1]],
      fromZ: level.elevation,
      toZ: target.elevation,
      target,
      roomId: core.roomId,
      t: 0,
      // A flight of stairs is about four seconds a storey; a lift starts, runs and stops.
      duration: kind === 'stair' ? 4 * storeys : 2.5 + 0.6 * storeys,
      kind,
    };
    liftPanel.style.display = 'none';
  };
  const showLift = () => {
    if (!data) return;
    const buttons = [...data.levels]
      .sort((a, b) => a.elevation - b.elevation)
      .map((lvl, i) => {
        const button = document.createElement('button');
        button.textContent = i === 0 ? 'G' : String(i);
        button.title = lvl.name;
        if (lvl === level) button.setAttribute('aria-current', 'true');
        button.addEventListener('click', (event) => {
          travel(lvl, 'lift');
          (event.currentTarget as HTMLButtonElement).blur();
        });
        return button;
      });
    const title = document.createElement('p');
    title.style.cssText = 'width:100%;margin:0 0 4px;text-align:center';
    title.textContent = 'Lift: choose a floor';
    liftPanel.replaceChildren(title, ...buttons);
    liftPanel.style.display = 'flex';
  };
  /** Up a storey, or round to the ground from the top; down with `-1` (Shift+G). In a lift, pick the floor. */
  const changeLevel = (step: 1 | -1 = 1) => {
    if (!data || !canChangeLevel() || move) return;
    const kind = coreHere()!;
    if (kind === 'lift') {
      if (liftPanel.style.display === 'flex') liftPanel.style.display = 'none';
      else showLift();
      return;
    }
    const ordered = [...data.levels].sort((a, b) => a.elevation - b.elevation);
    const index = ordered.indexOf(level);
    travel(ordered[(index + step + ordered.length) % ordered.length]!, 'stair');
  };
  /** Carry a climb or ride along. Returns the floor level the eye stands on meanwhile. */
  const advanceMove = (dt: number): number | null => {
    if (!move) return null;
    move.t = Math.min(1, move.t + dt / move.duration);
    const ease = move.t * move.t * (3 - 2 * move.t);
    if (move.kind === 'stair') {
      // Up the first flight to the half landing, turn, and up the second to the floor above.
      const mid: Point = [(move.from[0] + move.to[0]) / 2 + (move.to[1] - move.from[1]) * 0.15, (move.from[1] + move.to[1]) / 2 - (move.to[0] - move.from[0]) * 0.15];
      const half = Math.min(1, ease * 2);
      const back = Math.max(0, ease * 2 - 1);
      const [ax, ay, bx, by, k] = ease < 0.5 ? [move.from[0], move.from[1], mid[0], mid[1], half] : [mid[0], mid[1], move.to[0], move.to[1], back];
      position[0] = ax + (bx - ax) * k;
      position[1] = ay + (by - ay) * k;
      bobPhase += dt * 9;
    } else {
      const k = Math.min(1, ease * 3);
      position[0] = move.from[0] + (move.to[0] - move.from[0]) * k;
      position[1] = move.from[1] + (move.to[1] - move.from[1]) * k;
    }
    const z = move.fromZ + (move.toZ - move.fromZ) * ease;
    if (move.t >= 1) {
      level = move.target;
      position[0] = move.to[0];
      position[1] = move.to[1];
      tracker.current = reachableRooms(level, move.roomId, doors);
      move = null;
      return null;
    }
    return z;
  };
  /** Step outside to look at the whole building, standing on the ground; O again goes back in. */
  let outside: { angle: number; pitch: number; distance: number; center: THREE.Vector3; size: number } | null = null;
  const toggleOutside = () => {
    if (outside || !root) {
      outside = null;
      realism?.clearView();
      camera.near = 0.05;
      camera.far = 200;
      camera.updateProjectionMatrix();
      return;
    }
    // A building seen whole is far off, so the view reaches further and starts a little out.
    camera.near = 0.3;
    camera.far = 900;
    camera.updateProjectionMatrix();
    const box = new THREE.Box3().setFromObject(root);
    const center = box.getCenter(new THREE.Vector3());
    const extent = box.getSize(new THREE.Vector3());
    const size = Math.max(extent.x, extent.y, extent.z);
    // Start facing the building from where the walker stands, looking up at it from the street.
    const from = toWorld(position[0], position[1], 0).sub(center);
    outside = { angle: Math.atan2(from.z, from.x), pitch: 0, distance: size * OUTSIDE_REACH, center: new THREE.Vector3(center.x, box.min.y, center.z), size };
  };
  const toggleDims = () => {
    dimsVisible = !dimsVisible;
  };
  const toggleSheet = () => {
    const open = sheet.style.display === 'block';
    sheet.style.display = open ? 'none' : 'block';
    if (!open) renderSheet();
  };
  // Add an object where the walker stands: a description, and a photo if there is one. The page round
  // the walkthrough makes it, because the walkthrough cannot reach the server.
  const objectPanel = make('tour-object');
  objectPanel.setAttribute('role', 'dialog');
  objectPanel.setAttribute('aria-label', 'Add an object here');
  const openObjectPanel = () => {
    const site = data?.site;
    const title = document.createElement('strong');
    const close = document.createElement('button');
    close.textContent = 'Close';
    close.addEventListener('click', () => (objectPanel.style.display = 'none'));
    if (!site || window.parent === window) {
      title.textContent = site ? 'Objects are added from the studio.' : 'Objects can be placed in a district round the building.';
      objectPanel.replaceChildren(title, close);
      objectPanel.style.display = 'flex';
      return;
    }
    title.textContent = 'Add an object here';
    const text = document.createElement('textarea');
    text.placeholder = 'What is it? For example: a bus shelter, a bench, a food stall…';
    text.maxLength = 1000;
    const file = document.createElement('input');
    file.type = 'file';
    file.accept = 'image/png,image/jpeg,image/webp';
    const go = document.createElement('button');
    go.textContent = 'Make it here';
    const status = document.createElement('p');
    status.style.margin = '0';
    go.addEventListener('click', async () => {
      const description = text.value.trim() || (file.files?.[0] ? 'The object in this photo.' : '');
      if (!description) {
        status.textContent = 'Describe it, or add a photo.';
        return;
      }
      let image: string | undefined;
      const picked = file.files?.[0];
      if (picked) {
        const bitmap = await createImageBitmap(picked);
        const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(bitmap.width * scale);
        canvas.height = Math.round(bitmap.height * scale);
        const context2d = canvas.getContext('2d')!;
        context2d.fillStyle = '#ffffff';
        context2d.fillRect(0, 0, canvas.width, canvas.height);
        context2d.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        image = canvas.toDataURL('image/jpeg', 0.85);
      }
      // A step ahead of the walker, so it does not stand on them; in district metres.
      const ahead: Point = [position[0] - Math.sin(yaw) * 3, position[1] + Math.cos(yaw) * 3];
      emit('make-object', { description, ...(image ? { image } : {}), at: [ahead[0] + site.origin[0], ahead[1] + site.origin[1]] });
      status.textContent = 'Designing it… this can take a minute or two.';
      go.disabled = true;
    });
    objectPanel.replaceChildren(title, text, file, go, status, close);
    objectPanel.style.display = 'flex';
    text.focus();
  };
  // The toolbox: what you can do here besides walking. On a touch screen its tools are big buttons.
  const photoPanel = make('tour-photo');
  const photoTools: HTMLButtonElement[] = [];
  if (isTouch) {
    stickEl.style.display = 'block';
    makeButton('Door', 170, activeDoor);
    makeButton('Materials', 110, toggleSheet);
    makeButton('Dimensions', 50, toggleDims);
    makeButton('Stairs', 230, () => changeLevel(1));
    makeButton('Outside', 290, toggleOutside);
    photoTools.push(makeButton('Photo', 350, () => void shootPhoto()));
    makeButton('Add object', 410, openObjectPanel);
  } else {
    const tools = make('tour-tools');
    tools.setAttribute('role', 'toolbar');
    tools.setAttribute('aria-label', 'Tools');
    const tool = (text: string, key: string, title: string, action: () => void) => {
      const button = make('tour-tool', tools, 'button') as HTMLButtonElement;
      button.textContent = text;
      button.title = title;
      const hint = document.createElement('kbd');
      hint.textContent = key;
      button.append(hint);
      // The tool runs, and the keyboard stays with the walk.
      button.addEventListener('click', (event) => {
        action();
        (event.currentTarget as HTMLButtonElement).blur();
      });
      return button;
    };
    photoTools.push(tool('Photo', 'P', 'A photo-real picture of this view. It takes a few seconds.', () => void shootPhoto()));
    if (opts.mode === 'free') tool('Outside', 'O', 'See the whole building from outside', toggleOutside);
    tool('Stairs / lift', 'G', 'Climb the stairs, or call the lift, where you stand', () => changeLevel(1));
    tool('Add object', 'K', 'Make an object from a description or a photo, and put it here', openObjectPanel);
    tool('Dimensions', 'T', 'Show room sizes', toggleDims);
    tool('Materials', 'M', 'Change floors and walls', toggleSheet);
  }

  let photoBusy = false;
  /**
   * Inside, only the viewer's storey and the one above, whose slab and balconies shade it, are
   * traced: the rest cannot be seen, and a tall building would take far longer.
   */
  const nearViewer = (): PhotoOptions['keep'] => {
    if (outside || !data) return undefined;
    const [low, high] = [level.elevation - 0.5, level.elevation + level.height * 2 + 0.5];
    const box = new THREE.Box3();
    return (object) => {
      box.setFromObject(object);
      return box.isEmpty() || (box.max.y >= low && box.min.y <= high);
    };
  };
  async function photo(options: PhotoOptions = {}): Promise<Blob> {
    if (!data) throw new Error('The tour has not loaded yet.');
    if (photoBusy) throw new Error('A photo is already being taken.');
    photoBusy = true;
    try {
      const keep = nearViewer();
      return await takePhoto(renderer, scene, camera, { ...(keep ? { keep } : {}), ...options });
    } finally {
      photoBusy = false;
    }
  }
  let photoUrl = '';
  async function shootPhoto(): Promise<void> {
    if (photoBusy || !data) return;
    const label = outside ? 'Outside' : (roomAt(level, position)?.label ?? level.name);
    const status = document.createElement('p');
    status.textContent = 'Taking a photo…';
    photoPanel.replaceChildren(status);
    photoPanel.style.display = 'block';
    for (const button of photoTools) button.disabled = true;
    try {
      const blob = await photo({
        type: 'image/jpeg',
        onProgress: (done, phase) => {
          status.textContent = phase === 'preparing' ? 'Getting the photo renderer ready. The first photo can take up to a minute…' : `Taking a photo… ${Math.round(done * 100)}%`;
        },
      });
      if (photoUrl) URL.revokeObjectURL(photoUrl);
      photoUrl = URL.createObjectURL(blob);
      const image = document.createElement('img');
      image.src = photoUrl;
      image.alt = `Photo of ${label}`;
      status.textContent = label;
      const download = document.createElement('a');
      download.href = photoUrl;
      download.download = `${label.replace(/[^\w -]+/g, '').trim() || 'photo'}.jpg`;
      download.textContent = 'Download';
      const close = document.createElement('button');
      close.textContent = 'Close';
      close.addEventListener('click', () => (photoPanel.style.display = 'none'));
      photoPanel.replaceChildren(image, status, download, close);
      emit('photo', { blob, label });
    } catch (error) {
      status.textContent = `The photo could not be taken: ${(error as Error).message}`;
      const close = document.createElement('button');
      close.textContent = 'Close';
      close.addEventListener('click', () => (photoPanel.style.display = 'none'));
      photoPanel.append(close);
    } finally {
      for (const button of photoTools) button.disabled = false;
    }
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.repeat) return;
    keys.add(event.code);
    if (event.code === 'KeyE') activeDoor();
    if (event.code === 'KeyG') changeLevel(event.shiftKey ? -1 : 1);
    if (event.code === 'KeyM') toggleSheet();
    if (event.code === 'KeyT') toggleDims();
    if (event.code === 'KeyO' && opts.mode === 'free') toggleOutside();
    if (event.code === 'KeyP') void shootPhoto();
    if (event.code === 'KeyK' && opts.mode === 'free' && objectPanel.style.display !== 'flex') {
      event.preventDefault();
      openObjectPanel();
    }
    if (event.code === 'Space' || event.code.startsWith('Arrow')) event.preventDefault();
  };
  const onKeyUp = (event: KeyboardEvent) => keys.delete(event.code);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  const onCanvasClick = () => {
    // A browser can refuse this, and then dragging still looks around.
    if (!isTouch) void Promise.resolve(canvas.requestPointerLock?.()).catch(() => undefined);
  };
  const onMouseMove = (event: MouseEvent) => {
    if (document.pointerLockElement === canvas || (event.buttons & 1) === 1) {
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
    realism?.refreshSurface(mesh, materialId);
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
      const fraction = doors.fraction(id);
      // A door that moved throws a different shadow.
      if (fraction !== doorShadows.get(id)) {
        doorShadows.set(id, fraction);
        realism?.touchShadows();
      }
      node.object.quaternion.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, node.base + node.openAngle * fraction);
    }
  }

  /** A ceiling fan in the main rooms, off to one side of the room's central light. */
  /** A ceiling light in the middle of each room, just under the ceiling. */
  function lampSpots(d: TourData): { at: THREE.Vector3; fitting: boolean }[] {
    return d.levels.flatMap((lvl) =>
      lvl.rooms.map((room) => ({ at: toWorld(room.center[0], room.center[1], lvl.elevation + lvl.height - LAMP_DROP), fitting: !PENDANT_ROOMS.has(room.type) })),
    );
  }

  function fanSpots(d: TourData): THREE.Vector3[] {
    return d.levels.flatMap((lvl) =>
      lvl.rooms
        .filter((room) => FAN_ROOMS.has(room.type) && lvl.height >= MIN_FAN_CEILING)
        .map((room) => {
          const xs = room.polygon.map((point) => point[0]);
          const ys = room.polygon.map((point) => point[1]);
          const [spanX, spanY] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
          const [x, y] = spanX >= spanY ? [room.center[0] + spanX * 0.26, room.center[1]] : [room.center[0], room.center[1] + spanY * 0.26];
          return toWorld(x, y, lvl.elevation + lvl.height - 0.34);
        }),
    );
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
      const area = walkArea(d, level, doors);
      const next = movePlayer(position, delta, area.boxes, area.bounds);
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

  /**
   * A view across a room from its clearest corner. `push` (0 to 1) moves toward the middle of the room
   * and `pan` (-0.5 to 0.5) turns the view a little, for a moving shot. Both 0 is the still picture.
   */
  function roomView(roomId: string, push: number, pan: number, dt = 0): void {
    const lvl = data?.levels.find((candidate) => candidate.rooms.some((room) => room.roomId === roomId));
    const room = lvl?.rooms.find((candidate) => candidate.roomId === roomId);
    if (!data || !lvl || !room) throw new Error(`No room "${roomId}".`);
    const spot = viewpoint(room, lvl, data);
    level = lvl;
    // Closed doors, because an open leaf near the camera can fill the whole picture.
    for (const door of doors.doors) doors.set(door.openingId, false);
    applyDoors();
    const across = Math.hypot(room.center[0] - spot[0], room.center[1] - spot[1]) || 1;
    // Never further than a third of the way, so the far wall stays in view.
    const step = Math.min(ROOM_PUSH, across / 3) * push;
    const at: Point = [spot[0] + ((room.center[0] - spot[0]) / across) * step, spot[1] + ((room.center[1] - spot[1]) / across) * step];
    const heading = Math.atan2(room.center[1] - at[1], room.center[0] - at[0]) + pan * ROOM_PAN;
    const reach = Math.hypot(room.center[0] - at[0], room.center[1] - at[1]);
    camera.position.copy(toWorld(at[0], at[1], lvl.elevation + 1.35));
    camera.lookAt(toWorld(at[0] + Math.cos(heading) * reach, at[1] + Math.sin(heading) * reach, lvl.elevation + 0.75));
    realism!.touchShadows();
    realism!.update(dt, camera);
    realism!.render(camera);
  }

  /** The level from above with its ceiling off, turned `turn` radians around it and raised by `rise`. */
  function aerialView(levelId: string, turn: number, rise: number, dt: number): void {
    const lvl = data?.levels.find((candidate) => candidate.levelId === levelId);
    if (!data || !lvl || !root) throw new Error(`No level "${levelId}".`);
    const points = lvl.rooms.flatMap((room) => room.polygon);
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const [cx, cy] = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const hidden: THREE.Object3D[] = [];
    // Anything starting in the top few centimetres belongs to the level above, such as its floor slab.
    const top = lvl.elevation + lvl.height - 0.1;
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
    const angle = AERIAL_ANGLE + turn;
    // A tall frame is narrow, so the camera stands further back to keep the whole level in it.
    const back = span * Math.max(1, 0.85 / camera.aspect);
    camera.position.copy(toWorld(cx + Math.cos(angle) * back * AERIAL_REACH, cy + Math.sin(angle) * back * AERIAL_REACH, lvl.elevation + back * 0.95 * rise));
    camera.lookAt(toWorld(cx, cy, lvl.elevation));
    // From above, a tree near the camera would cover the home.
    realism!.clearView(camera, toWorld(cx, cy, lvl.elevation));
    realism!.hideAbove(top);
    realism!.touchShadows();
    realism!.update(dt, camera);
    realism!.render(camera);
    for (const object of hidden) object.visible = true;
    realism!.clearView();
    realism!.hideAbove();
    realism!.touchShadows();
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
    for (const link of opts.capture ? [] : level.links) {
      const near = Math.hypot(link.at[0] - position[0], link.at[1] - position[1]) < DOOR_AUTO_OPEN_RANGE;
      if (near !== doors.isOpen(link.doorId) && (near || playing)) doors.toggle(link.doorId);
    }
  }

  let last = 0;
  let accumulated = 0;
  function frame(now: number): void {
    if (disposed) return;
    raf = requestAnimationFrame(frame);
    // While a photo is taken, the canvas is the photo's.
    if (photoBusy) {
      last = 0;
      return;
    }
    const raw = last === 0 ? 0 : Math.min(0.1, (now - last) / 1000);
    last = now;
    accumulated += raw;
    // The mobile preset holds a steady 30 fps rather than draining the battery on 60.
    if (quality === 'mobile' && accumulated < MOBILE_FRAME_SECONDS - 0.002) return;
    const dt = accumulated;
    accumulated = 0;
    if (data) advance(dt, data);
  }

  function viewOutside(dt: number, d: TourData, view: NonNullable<typeof outside>): void {
    view.angle += (lookX * MOUSE_SENSITIVITY + ((keys.has('ArrowLeft') || keys.has('KeyA') ? 1 : 0) - (keys.has('ArrowRight') || keys.has('KeyD') ? 1 : 0)) * OUTSIDE_TURN * dt);
    view.pitch = Math.max(0, Math.min(1.2, view.pitch - lookY * MOUSE_SENSITIVITY + ((keys.has('ArrowUp') ? 1 : 0) - (keys.has('ArrowDown') ? 1 : 0)) * OUTSIDE_TURN * dt));
    const zoom = (keys.has('KeyS') ? 1 : 0) - (keys.has('KeyW') ? 1 : 0);
    view.distance = Math.max(view.size * 0.5, Math.min(view.size * 3, view.distance * (1 + zoom * OUTSIDE_ZOOM * dt)));
    lookX = lookY = 0;
    const eye = new THREE.Vector3(
      view.center.x + Math.cos(view.angle) * Math.cos(view.pitch) * view.distance,
      view.center.y + OUTSIDE_EYE + Math.sin(view.pitch) * view.distance,
      view.center.z + Math.sin(view.angle) * Math.cos(view.pitch) * view.distance,
    );
    camera.position.copy(eye);
    // From the street the eye lifts to the building; from above it looks down on it.
    const target = view.center.clone();
    target.y += view.size * 0.35 * (1 - view.pitch / 1.2);
    camera.lookAt(target);
    for (const lvl of d.levels) {
      dimGroups.get(lvl.levelId)!.visible = false;
      for (const room of lvl.rooms) labels.get(room.roomId)!.visible = false;
    }
    prompt.textContent = isTouch ? 'Tap Outside to go back in' : 'O: back inside. Drag or A, D to walk round, W, S nearer or further';
    prompt.style.display = 'block';
    roomTag.textContent = 'Outside';
    realism!.clearView(camera, target);
    realism!.update(dt, camera);
    realism!.render(camera);
    frames++;
  }

  function advance(dt: number, d: TourData): void {
    for (const mixer of mixers) mixer.update(dt);
    if (outside) {
      doors.update(dt);
      applyDoors();
      viewOutside(dt, d, outside);
      return;
    }
    const moving = advanceMove(dt);
    if (opts.mode === 'guided') updateGuided(dt);
    else if (moving === null) updatePlayer(dt, d);
    doors.update(dt);
    tracker.update(dt);

    applyDoors();
    const crouching = keys.has('Space');
    const bob = opts.headBob || move?.kind === 'stair' ? Math.sin(bobPhase) * 0.015 : 0;
    camera.position.copy(toWorld(position[0], position[1], (moving ?? level.elevation) + (crouching ? CROUCH_EYE_HEIGHT : EYE_HEIGHT) + bob));
    camera.rotation.set(pitch, yaw, 0);

    const wallBoxes = d.colliders.walls.flatMap((wall) => wall.boxes).filter((box) => box.zMin === level.elevation);
    focus = opts.mode === 'free' ? doorInFocus(position, yaw, doors, wallBoxes, level) : null;
    const core = canChangeLevel() ? coreHere() : null;
    if (core !== 'lift' && liftPanel.style.display === 'flex') liftPanel.style.display = 'none';
    const doorWord = focus && doors.isOpen(focus) ? 'close' : 'open';
    const doorPrompt = isTouch ? `Tap Door to ${doorWord}` : `E: ${doorWord} door`;
    const stairPrompt = isTouch ? 'Tap Stairs to climb' : data && data.levels.length > 2 ? 'G: climb the stairs, Shift+G: go down' : 'G: take the stairs';
    const liftPrompt = isTouch ? 'Tap Stairs to call the lift' : 'G: call the lift';
    const moveText = move ? (move.kind === 'lift' ? `Lift to ${move.target.name}…` : `Climbing to ${move.target.name}…`) : '';
    prompt.textContent = moveText || (focus ? doorPrompt : core === 'lift' ? liftPrompt : core === 'stair' ? stairPrompt : '');
    prompt.style.display = prompt.textContent ? 'block' : 'none';
    const here = move ? undefined : roomAt(level, position);
    const street = !here && d.site && level === groundLevel(d) ? (placeAt(d.site, position) ?? d.site.name) : undefined;
    const riding = move ? (move.kind === 'lift' ? 'In the lift' : 'On the stairs') : undefined;
    roomTag.textContent = riding ?? (here ? `${level.name}: ${here.unit ? `${here.unit} · ` : ''}${here.label}` : (street ?? level.name));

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

    realism!.update(dt, camera);
    realism!.render(camera);
    frames++;
  }

  const mixers: THREE.AnimationMixer[] = [];
  let objectsShown = 0;
  const fail = (error: unknown) => emit('error', error);

  /** Stand each placed object in the home. One that fails to load must not stop the walkthrough. */
  const addObjects = async (loader: GLTFLoader, d: TourData) => {
    const files = new Map<string, Promise<GLTF | null>>();
    for (const object of d.objects ?? []) {
      const url = opts.objectUrls?.[object.src];
      if (!url) continue;
      if (!files.has(object.src)) files.set(object.src, loader.loadAsync(url).catch(() => null));
      const gltf = await files.get(object.src)!;
      const home = d.levels.find((candidate) => candidate.levelId === object.levelId);
      if (!gltf || !home || disposed) continue;
      const holder = new THREE.Group();
      holder.position.set(object.position[0], object.position[1] + home.elevation, object.position[2]);
      holder.rotation.set(...object.rotation);
      holder.scale.set(...object.scale);
      const model = cloneSkinned(gltf.scene);
      model.position.set(...object.model.offset);
      model.rotation.set(...object.model.rotation);
      model.scale.set(...object.model.scale);
      holder.add(model);
      scene.add(holder);
      objectsShown++;
      // A model made with a motion, such as someone walking, keeps moving.
      if (gltf.animations[0]) {
        const mixer = new THREE.AnimationMixer(model);
        mixer.clipAction(gltf.animations[0]).play();
        mixers.push(mixer);
      }
    }
  };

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
    // Walking starts from the corner with the best view, looking across the room rather than into a corner.
    const startRoom = opts.mode === 'free' && !opts.capture ? roomAt(level, position) : undefined;
    if (startRoom) {
      const spot = viewpoint(startRoom, level, d);
      position[0] = spot[0];
      position[1] = spot[1];
      yaw = Math.atan2(-(startRoom.center[0] - spot[0]), startRoom.center[1] - spot[1]);
    }
    doors = new DoorSet(d.colliders.doors);
    // A recording keeps every door open, because one swinging past the camera fills the picture.
    if (opts.capture && opts.mode === 'guided') for (const door of d.colliders.doors) doors.set(door.openingId, true);
    tracker = new ReachabilityTracker(() => reachableRooms(level, roomAt(level, position)?.roomId, doors));
    scene.add(gltf.scene);
    indexScene(gltf.scene, d);
    if (d.site && opts.siteGlbUrl) {
      // The district is drawn in its own plan; the building's [0, 0] is at its origin there.
      const site = await loader.loadAsync(opts.siteGlbUrl);
      if (disposed) return;
      site.scene.position.copy(toWorld(-d.site.origin[0], -d.site.origin[1], 0));
      site.scene.traverse((object) => {
        if ((object as THREE.Mesh).isMesh) {
          object.castShadow = true;
          object.receiveShadow = true;
        }
      });
      scene.add(site.scene);
      siteRoot = site.scene;
      camera.far = 2000;
      camera.updateProjectionMatrix();
    }
    await addObjects(loader, d);
    if (disposed) return;
    realism = addRealism(renderer, scene, gltf.scene, {
      quality,
      stills: Boolean(opts.capture) && opts.mode === 'free',
      fans: fanSpots(d),
      dust: true,
      lamps: lampSpots(d),
      ...(opts.scans ? { scans: opts.scans } : {}),
      ...(opts.skyUrl ? { skyUrl: opts.skyUrl } : {}),
    });
    if (siteRoot) realism.dress(siteRoot);
    resize();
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
        objects: objectsShown,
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
    moveTo(x, y, nextYaw, nextPitch) {
      position[0] = x;
      position[1] = y;
      if (nextYaw !== undefined) yaw = nextYaw;
      if (nextPitch !== undefined) pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, nextPitch));
    },
    applySwatch,
    photo,
    shootPhoto,
    capture: {
      canvas,
      async photo(options) {
        const blob = await photo({ type: 'image/jpeg', ...options });
        return await new Promise<string>((done, fail) => {
          const reader = new FileReader();
          reader.onload = () => done(String(reader.result));
          reader.onerror = () => fail(new Error('The photo could not be read.'));
          reader.readAsDataURL(blob);
        });
      },
      step(dt) {
        if (!data) throw new Error('The tour has not loaded yet.');
        advance(dt, data);
        return { roomLabel: roomAt(level, position)?.label ?? null, levelName: level.name, time: guidedTime, duration: guidedDuration };
      },
      rooms() {
        return (data?.levels ?? []).flatMap((lvl) => lvl.rooms.map((room) => ({ roomId: room.roomId, type: room.type, levelId: lvl.levelId, label: room.label })));
      },
      room(roomId) {
        roomView(roomId, 0, 0);
      },
      aerial(levelId) {
        aerialView(levelId, 0, 1, 0);
      },
      shot(shot, t, dt) {
        const x = Math.max(0, Math.min(1, t));
        // Ease in and out, so a cut lands on a camera that is already moving gently.
        const eased = x * x * (3 - 2 * x);
        for (const mixer of mixers) mixer.update(dt);
        if (shot.kind === 'room') roomView(shot.roomId, eased, eased - 0.5, dt);
        else aerialView(shot.levelId, (shot.turn ?? 0) + (eased - 0.5) * ORBIT_TURN, 1.08 - eased * 0.16, dt);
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
      realism?.dispose();
      if (root) scene.remove(root);
      if (siteRoot) scene.remove(siteRoot);
      renderer.dispose();
    },
  };
}
