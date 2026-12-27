import { gltfNameOf } from './names.js';
import * as THREE from 'three';
import type { P3 } from './film.js';
import { boardingAt, findRides, nearestRide, rideNamed, seatToTake, sitIn, type Ride } from './rides.js';
import { addRealism, clock, DAY, DAY_TIMES, hourOf, isDark, MOODS, partOfDay, type Mood, type ScanTextures, type Realism } from './realism.js';
import { takePhoto, type PhotoOptions } from './photo.js';
import { createServicesLook, type ServicesLook } from './services-look.js';
import { createSoundscape, floorSound, type Hum, type Soundscape } from './sound.js';
import { createCityLife, type CityLife } from './city.js';
import { parseVoice, type VoiceCommand, type VoiceRoom } from './voice.js';
import { homeFacts, mailOf, PASSAGE_TYPES, sellingPoint, showingPlan, sizeLine, telOf, areaOf } from './listing.js';
import { createMusic } from './music.js';
import { createStyler, STYLES, type InteriorStyle } from './styles.js';
export type { InteriorStyle } from './styles.js';
import { pointInPolygon } from '@openarch3d/compiler-2d';
import { buildServices, plainWiring, servicesChoices, servicesInRoom, servicesLegend, type ServicesObject, type ServicesShow } from '@openarch3d/services/three';
import { buildUtilities, utilitiesChoices, utilitiesLegend, type UtilitiesObject } from '@openarch3d/services/city-three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { runSceneCode, type SceneBuild, type SceneRun } from './scene-code/run.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { JsonPatchOp, Point, UtilityNetwork } from '@openarch3d/spec';
import {
  CROUCH_EYE_HEIGHT,
  defaultStops,
  DoorSet,
  clearSpot,
  doorAgainst,
  doorInFocus,
  furnitureInTheWay,
  EYE_HEIGHT,
  guidedPath,
  groundLevel,
  movePlayer,
  placeAt,
  ReachabilityTracker,
  reachableRooms,
  roomAt,
  stairLanding,
  walkStairs,
  sampleSpline,
  NORMAL_SPEED,
  SPEEDS,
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
export type TourEvent = 'ready' | 'progress' | 'error' | 'photo' | 'make-object' | 'pick' | 'voice-wanted';

/**
 * F-184: what a click in the walkthrough found, for the page round it: where, in district metres, how
 * high, what it is in the spec, and which designed building it is, if any.
 */
export interface TourPick {
  at: [number, number];
  height: number;
  specRef?: string;
  buildingId?: string;
  name?: string;
}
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
  /**
   * F-174: squares of detail, such as sleepers, road markings and trees, loaded only near the walker.
   * Each is in the frame of the main model, or of the site model when `site` is set.
   */
  detail?: { center: [number, number]; half: number; site?: boolean; url: () => string }[];
  /** Photo-scanned surfaces, and a captured sky to light the scene. */
  scans?: ScanTextures;
  skyUrl?: string;
  /** F-257: the photographed garden a home on its own looks out on. */
  viewUrl?: string;
  headBob?: boolean;
  onSpecPatch?: (op: JsonPatchOp) => void;
  /** For making videos and pictures: no HUD and no labels, and frames advance only when asked. */
  capture?: boolean;
  /** F-279: with `capture`, for a film: traffic, people and rides move. */
  film?: boolean;
  /**
   * F-182: the recorded sounds, by name, each with one or more takes, or a promise of them that the
   * walkthrough need not wait for. With none, or a promise of null, the walkthrough is silent.
   */
  sounds?: Record<string, string[]> | Promise<Record<string, string[]> | null>;
  /**
   * F-186: who hears the walker speak. `self` uses this browser's speech recognition; `host` asks the
   * page round the walkthrough (with `voice-wanted`), which answers through `say`. Off when left out.
   */
  voice?: 'self' | 'host';
  /** F-188: a written scene's build, run here in place of the model when `TourData.scene` is set. */
  sceneBuild?: SceneBuild;
  /** The whole look, shadows and shading, even where there is no graphics card: for screenshots. */
  fullLook?: boolean;
  /** F-190: open on the welcome screen when `TourData.listing` is set, as a link sent to a buyer does. */
  welcome?: boolean;
  /** F-262: open on the home's services, as the Services page's model shows them. */
  services?: 'electrical' | 'plumbing' | 'both' | 'first';
  /** The page round the walkthrough is dark: the services' plain background follows it. */
  dark?: boolean;
  /** F-191: a buyer's view: everything to look round with, nothing that changes the design. */
  viewOnly?: boolean;
}

/** F-190: how the walkthrough is seen: on foot, flying freely, or from above with the roof off. */
export type TourView = 'walk' | 'fly' | 'top';

/** `turn` starts an orbit from another side of the level, in radians. */
export type TourShot = { kind: 'room'; roomId: string } | { kind: 'orbit'; levelId: string; turn?: number };

/** Drives a tour one frame at a time, so a recording is smooth however slowly the machine renders. */
export interface TourCapture {
  /** Advance by exactly this many seconds and draw. */
  step(dt: number): { roomLabel: string | null; levelName: string; time: number; duration: number };
  /** A wide view across one room, from whichever corner is clear of furniture. */
  room(roomId: string): void;
  /** F-287: the same room from the other side, looking back at where `room` stands. */
  back(roomId: string): void;
  /** F-288: the pictures after this are taken at this hour, 0 to 24, with the lamps that burn then. */
  hour(at: number): void;
  /** The level from above with its ceiling off, like a doll's house. */
  aerial(levelId: string): void;
  /** F-260: from one point to another, each metres east, north and up in the plan: a street, or a neighbourhood from its rooftops. */
  from(eye: [number, number, number], target: [number, number, number]): void;
  /**
   * One frame of a moving shot for an advert: a slow push across a room, or a slow turn around a level
   * seen from above. `t` runs from 0 to 1 across the shot, and `dt` moves fans and dust.
   */
  shot(shot: TourShot, t: number, dt: number): void;
  rooms(): { roomId: string; type: string; levelId: string; label: string }[];
  /** F-279: the clearest place to stand in a room for a picture, and what to look at from there. */
  stand(roomId: string): { eye: P3; target: P3 };
  /** F-279: one frame of a film from any place, with everything that moves moved on by `dt` seconds. */
  film(eye: P3, target: P3, dt: number, outside: boolean): void;
  /** F-279: the view's height in degrees. */
  lens(fov: number): void;
  /** F-279: wait until the detail near the camera has loaded. */
  settle(): Promise<void>;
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
  /** F-182: `playing` once the browser lets sound start after a click or key; `none` with no sounds. */
  sound: 'playing' | 'waiting' | 'off' | 'none';
  /** F-280: what can be ridden here, and what the visitor sits on now. */
  rides: string[];
  riding: string | null;
  /** F-185: the life on the streets round the building, and whether the walker is driving. */
  city: { cars: number; people: number; trains: number; moving: number; signals: number; driving: boolean; nearestCar: Point | null } | null;
  /** Looking at a building from outside (O, or a click on one). */
  outside: boolean;
  /** F-186: walking on by itself, as asked by voice. */
  autoWalk: boolean;
  /** What the last frame cost to draw, over every pass: the budget the tests hold it to. */
  drawn: { calls: number; triangles: number };
  /** The weather and time of day it is drawn in. */
  mood: string;
  /** F-253: the hour chosen on the slider, if one was. */
  hour: number | null;
  /** F-255: the height the walker stands at, m: between two floors while on a stair. */
  feet: number;
  /** F-190: on foot, flying or from above; everything plain white, like an architect's model; a showing under way. */
  view: TourView;
  clay: boolean;
  /** F-190: the interior style shown, `designed` when as planned. */
  style: InteriorStyle;
  showing: { phase: 'approach' | 'rooms' | 'rise'; roomId: string | null } | null;
  welcome: boolean;
}

export interface Tour {
  on(event: TourEvent, listener: (detail?: unknown) => void): void;
  state(): TourState;
  /** F-182: turn the walkthrough's sound on or off, as the toolbox's Sound does. */
  setSound(on: boolean): void;
  /** F-186: do what was said, as the toolbox's Voice does with what it hears. Returns the reply shown. */
  say(text: string): string;
  /** F-186: show why nothing was heard. */
  showVoice(message: string): void;
  /** F-185: get into the nearest car, or out of the one being driven. Returns whether driving now. */
  toggleDrive(): boolean;
  /** F-280: take a seat on the ride named, or the nearest; on one, get off. Returns whether riding now. */
  toggleRide(name?: string): boolean;
  /** F-184: what is at a point of the screen (-1 to 1 each way, the middle by default), as a click there. */
  pick(x?: number, y?: number): TourPick | null;
  /** F-184: walk round a building from outside: its middle in district metres, and its size. */
  lookRound(at: [number, number], size: number): void;
  /** F-188: what a written scene made: its cost, what stops a walker, where to start, and what is wrong. */
  sceneReport(): Omit<SceneRun, 'root' | 'update'> | null;
  /** F-188: pictures of a written scene from round it and from where a walk starts, as JPEG data URLs. */
  sceneShots(width?: number, height?: number): string[];
  /**
   * F-188: the scene as it stands, dressed by the realism layer (scanned surfaces and all), as a
   * binary glTF in base64: a written scene, or the building and the area round it. For outside renderers.
   */
  exportGlb(): Promise<string>;
  /** Where the camera is and what it looks at, in glTF metres, and its vertical field of view in degrees. */
  view(): { eye: [number, number, number]; target: [number, number, number]; fov: number };
  play(): void;
  pause(): void;
  seek(time: number): void;
  /** Place the player directly, such as when a host page links to a room. */
  moveTo(x: number, y: number, yaw?: number, pitch?: number): void;
  /** F-179: walking speed, as an index into `SPEEDS` (0 slowest). Returns the label now in use. */
  setSpeed(index: number): string;
  applySwatch(roomId: string, surface: Surface, materialId: string): void;
  /** A path-traced photo of the current view. The walkthrough pauses while it is taken. */
  photo(opts?: PhotoOptions): Promise<Blob>;
  /** Take a photo as the toolbox's Photo button does: with progress, a preview, and the `photo` event. */
  shootPhoto(): Promise<void>;
  /** F-190: walk, fly, or look down on a level with its roof off. Returns the reply shown. */
  setView(view: TourView): string;
  /** F-190: everything plain white like an architect's model, or back to its materials. */
  setClay(on: boolean): string;
  /** F-190: the same home in another interior style; `designed` gives it back as planned. */
  setStyle(style: InteriorStyle): string;
  /** F-262: the home's services inside its see-through walls, or the finished home again. Returns the reply shown. */
  showServices(show: 'none' | 'electrical' | 'plumbing' | 'both'): string;
  /** F-190: a showing for a buyer: up to the door, through every room with its size, and up above the home. */
  startShowing(): string;
  stopShowing(): void;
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
/** F-282: how far a designed roof may reach past the rooms and still belong to the home, m. */
const EAVES = 5;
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
.tour-help{position:absolute;left:16px;bottom:16px;padding:6px 12px;background:#000a;border-radius:6px;max-width:360px;transition:opacity .6s}.tour-help.tour-help-gone{opacity:0;pointer-events:none}
.tour-sheet{position:absolute;left:0;right:0;bottom:0;padding:12px 16px;background:#101418ee;display:none;pointer-events:auto;max-height:45%;overflow:auto}
.tour-sheet h2{font-size:14px;margin:6px 0}
.tour-swatches{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px}
.tour-swatch{min-width:44px;min-height:44px;padding:6px 10px;border:2px solid #fff4;border-radius:6px;color:#111;font:12px system-ui,sans-serif;cursor:pointer}
.tour-swatch[aria-pressed=true]{border-color:#fff;outline:2px solid #4af}
.tour-stick{position:absolute;left:24px;bottom:24px;width:110px;height:110px;border-radius:50%;background:#fff2;display:none;pointer-events:auto;touch-action:none}
.tour-stick-knob{position:absolute;left:35px;top:35px;width:40px;height:40px;border-radius:50%;background:#fff8}
.tour-menu{position:absolute;right:16px;top:12px;min-height:40px;padding:4px 16px;background:#000a;color:#fff;border:1px solid #fff6;border-radius:10px;font:14px system-ui,sans-serif;cursor:pointer;pointer-events:auto}
.tour-menu:hover,.tour-menu[aria-expanded=true]{background:#000d;border-color:#fff}
.tour-drive{position:absolute;right:16px;bottom:16px;pointer-events:auto}
.tour-ride{position:absolute;right:16px;bottom:68px;pointer-events:auto}
.tour-legend{position:absolute;left:16px;top:56px;width:max-content;max-width:min(260px,60vw);max-height:calc(100% - 210px);overflow-y:auto;padding:8px 10px;background:#101418e0;border-radius:10px;display:none;pointer-events:auto;color:#fff;font:12px/1.3 system-ui,sans-serif}
.tour-legend ul{list-style:none;margin:4px 0;padding:0;display:grid;gap:2px}
.tour-legend li{display:flex;align-items:center;gap:8px}
.tour-key-swatch{flex:none;display:inline-block;width:18px;height:5px;border-radius:3px;box-shadow:0 0 0 1px #fff5}
.tour-legend small{display:block;opacity:.75;font-size:11px}
.tour-legend button{margin-top:6px;min-height:28px;padding:2px 10px;border:1px solid #fff6;border-radius:8px;background:transparent;color:#fff;cursor:pointer;font:12px system-ui,sans-serif}
@media (max-width:700px){.tour-hud .tour-views{top:56px;left:12px;right:12px;transform:none;max-width:none;flex-wrap:nowrap;justify-content:flex-start;overflow-x:auto;scrollbar-width:none}.tour-hud .tour-views button{flex:none}.tour-hud .tour-tools{top:110px;max-height:calc(100% - 270px)}.tour-hud .tour-legend{top:auto;bottom:150px;left:12px;max-width:calc(100vw - 116px);max-height:34vh}}
.tour-time{position:absolute;left:16px;bottom:16px;width:min(300px,calc(100vw - 24px));box-sizing:border-box;padding:8px 12px 6px;background:#101418e0;border-radius:10px;pointer-events:auto}
.tour-time[hidden]{display:none}
.tour-time label{display:flex;justify-content:space-between;gap:12px}
.tour-time input{display:block;width:100%;height:32px;margin:0;accent-color:#e8b04a;cursor:pointer}
.tour-time div{display:flex;justify-content:space-between}
.tour-time button{min-height:36px;padding:4px 6px;border:0;border-radius:7px;background:transparent;color:#fff;font:13px system-ui,sans-serif;cursor:pointer}
.tour-time button:hover{background:#fff2}
.tour-time button[aria-pressed=true]{background:#fff;color:#101418}
.tour-time:not([hidden])~.tour-help{bottom:132px}
.tour-touch .tour-time{top:110px;bottom:auto;left:12px}
.tour-tools{position:absolute;right:16px;top:64px;max-height:calc(100% - 80px);display:flex;flex-direction:column;justify-content:flex-start;gap:6px;overflow-y:auto;scrollbar-width:thin;pointer-events:auto}
.tour-tool{flex:none;min-width:112px;min-height:34px;padding:4px 12px;background:#000a;color:#fff;border:1px solid #fff6;border-radius:8px;font:14px system-ui,sans-serif;text-align:left;cursor:pointer}
.tour-tool:hover{background:#000d;border-color:#fff}
.tour-tool kbd{float:right;margin-left:10px;opacity:.7;font:12px system-ui,sans-serif}
.tour-tool-note{margin-left:6px;opacity:.85;font:12px system-ui,sans-serif}
.tour-tool:disabled{opacity:.5;cursor:default}
.tour-lift{position:absolute;left:50%;bottom:90px;transform:translateX(-50%);display:none;flex-wrap:wrap;justify-content:center;gap:6px;max-width:min(560px,92vw);padding:10px;background:#101418e6;border-radius:10px;pointer-events:auto;font:14px system-ui,sans-serif;color:#fff}
.tour-lift button{min-width:44px;min-height:38px;border-radius:8px;border:1px solid #fff6;background:#000a;color:#fff;font:14px system-ui,sans-serif;cursor:pointer}
.tour-lift button[aria-current]{background:#e8b04a;color:#101418}
.tour-photo{position:absolute;inset:0;margin:auto;width:min(720px,92vw);height:fit-content;padding:14px;background:#101418f2;border-radius:10px;display:none;pointer-events:auto}
.tour-photo img{display:block;width:100%;border-radius:6px;margin-bottom:10px}
.tour-photo p{margin:0 0 10px}
.tour-photo a,.tour-photo button{display:inline-block;margin-right:8px;padding:8px 14px;border-radius:8px;border:1px solid #fff6;background:#fff1;color:#fff;font:14px system-ui,sans-serif;text-decoration:none;cursor:pointer}
.tour-voice{position:absolute;left:50%;top:64px;transform:translateX(-50%);max-width:min(560px,80vw);padding:8px 14px;background:#101418e6;border-radius:8px;display:none;text-align:center}
.tour-button{position:absolute;right:24px;min-width:64px;min-height:44px;background:#000a;color:#fff;border:1px solid #fff6;border-radius:8px;display:none;pointer-events:auto;font:14px system-ui,sans-serif}
@media (max-width:700px){.tour-help{left:16px;right:16px;top:110px;bottom:auto;max-width:none}}
.tour-views{position:absolute;left:50%;top:12px;transform:translateX(-50%);display:flex;flex-wrap:wrap;justify-content:center;gap:4px;padding:4px;background:#000a;border-radius:10px;pointer-events:auto;max-width:calc(100vw - 32px)}
.tour-views button{min-height:36px;padding:4px 12px;border:0;border-radius:7px;background:transparent;color:#fff;font:14px system-ui,sans-serif;cursor:pointer}
.tour-views button:hover{background:#fff2}
.tour-views button[aria-pressed=true]{background:#fff;color:#101418}
.tour-hud .tour-switch{top:66px;display:none;flex-wrap:nowrap;justify-content:flex-start;max-width:calc(100vw - 580px);overflow-x:auto;scrollbar-width:none}
.tour-switch button{flex:none;min-height:40px}
@media (max-width:1000px){.tour-hud .tour-switch{left:300px;right:12px;width:max-content;max-width:calc(100vw - 312px);transform:none}}
@media (max-width:700px){.tour-hud .tour-switch{top:108px;left:12px;max-width:calc(100vw - 24px)}}
.tour-plain .tour-finish,.tour-plain .tour-time{display:none!important}
.tour-views .tour-start{background:#e8b04a;color:#101418;font-weight:600}
.tour-floors{position:absolute;left:50%;bottom:24px;transform:translateX(-50%);display:none;gap:6px;padding:6px;background:#000a;border-radius:10px;pointer-events:auto;max-width:calc(100vw - 32px);overflow-x:auto}
.tour-floors button{flex:none;white-space:nowrap;min-width:40px;min-height:36px;padding:4px 12px;border:1px solid #fff6;border-radius:7px;background:transparent;color:#fff;font:14px system-ui,sans-serif;cursor:pointer}
.tour-floors button[aria-current]{background:#fff;color:#101418}
.tour-card{position:absolute;left:32px;bottom:96px;max-width:min(440px,80vw);padding:16px 20px;background:#101418d9;border-left:4px solid #e8b04a;border-radius:8px;opacity:0;transform:translateY(8px);transition:opacity .6s,transform .6s}
.tour-card.shown{opacity:1;transform:none}
.tour-card strong{display:block;font-size:24px;font-weight:600;letter-spacing:.01em}
.tour-card .tour-size{margin:4px 0 8px;font-size:14px;opacity:.85}
.tour-card p{margin:0;font-size:15px}
.tour-showbar{position:absolute;left:50%;bottom:24px;transform:translateX(-50%);display:none;gap:8px;pointer-events:auto}
.tour-showbar button{min-height:38px;padding:4px 14px;border:1px solid #fff6;border-radius:8px;background:#000a;color:#fff;font:14px system-ui,sans-serif;cursor:pointer}
.tour-fade{position:absolute;inset:0;background:#000;opacity:0;transition:opacity .9s ease-out}
.tour-showing .tour-tools,.tour-showing .tour-views,.tour-showing .tour-time,.tour-showing .tour-button,.tour-showing .tour-stick,.tour-showing .tour-help,.tour-showing .tour-cross,.tour-showing .tour-prompt,.tour-showing .tour-room,.tour-showing .tour-floors,.tour-showing .tour-contact{display:none!important}
.tour-showing .tour-showbar{display:flex}
.tour-welcoming>*:not(.tour-welcome):not(style):not(.tour-fade){display:none!important}
.tour-welcome{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:16px;background:linear-gradient(180deg,#0000 30%,#0009);pointer-events:auto}
.tour-welcome-card{width:min(520px,100%);padding:28px;background:#101418e6;border-radius:14px;box-shadow:0 20px 60px #0008}
.tour-welcome h1{margin:0 0 6px;font-size:30px;line-height:1.15;font-weight:650}
.tour-welcome .tour-tagline{margin:0 0 14px;font-size:16px;opacity:.85}
.tour-welcome .tour-address{margin:0 0 4px;font-size:15px;opacity:.9}
.tour-welcome .tour-price{margin:10px 0;font-size:24px;font-weight:600;color:#f0c063}
.tour-welcome .tour-facts{margin:0 0 18px;font-size:14px;opacity:.85}
.tour-welcome .tour-actions{display:flex;flex-wrap:wrap;gap:8px}
.tour-welcome button{min-height:44px;padding:6px 18px;border-radius:10px;border:1px solid #fff6;background:transparent;color:#fff;font:15px system-ui,sans-serif;cursor:pointer}
.tour-welcome button.tour-go{background:#e8b04a;border-color:#e8b04a;color:#101418;font-weight:600}
.tour-welcome .tour-contact-line{margin:16px 0 0;font-size:14px;opacity:.9}
.tour-contact{position:absolute;left:16px;top:56px;padding:6px 12px;background:#000a;border-radius:6px;pointer-events:auto;font-size:13px}
.tour-contact a,.tour-welcome a{color:#f0c063;margin-left:8px}
@media (max-width:700px){.tour-card{left:16px;right:16px;bottom:84px;max-width:none}.tour-card strong{font-size:20px}.tour-contact{top:auto;bottom:150px}}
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
  /** F-199: the wiring and plumbing seen through the walls, and which of them is shown. */
  let servicesView: ServicesObject | null = null;
  let servicesShown: ServicesShow = 'none';
  /** F-263: furniture a walker passes through, since it would shut a room off. */
  let passed: ReturnType<typeof furnitureInTheWay> = new Set();
  /** F-200: the area's mains under the roads, and which of them are shown. */
  let utilitiesView: UtilitiesObject | null = null;
  let utilitiesShown: 'none' | 'wet' | 'dry' | 'all' | 'one' = 'none';
  let frames = 0;
  let disposed = false;
  let raf = 0;
  let bobPhase = 0;
  // F-182: the walkthrough's sound, and what it last heard happen.
  let sound: Soundscape | null = null;
  const SOUND_KEY = 'openarch3d-tour-sound';
  const soundWanted = (() => {
    try {
      return localStorage.getItem(SOUND_KEY) !== 'off';
    } catch {
      return true;
    }
  })();
  const soundButtons: HTMLButtonElement[] = [];
  const heardDoors = new Map<string, boolean>();
  const lastHeard: Point = [Number.NaN, Number.NaN];
  // F-185: traffic, people and trains, and the car the walker drives.
  let life: CityLife | null = null;
  // F-188: a written scene, run here, and its clock.
  let sceneRun: SceneRun | null = null;
  /** F-196: the designed parts round the buildings, when the tour has them. */
  let dressRun: SceneRun | null = null;
  /** F-280: what in the designed parts can be ridden, the seat taken, and its button. */
  let rides: Ride[] = [];
  let riding: { ride: Ride; seat: THREE.Object3D } | null = null;
  let rideButton: HTMLButtonElement | null = null;
  let sceneTime = 0;
  const driveButtons: HTMLButtonElement[] = [];
  // F-186: walking on by voice until told to stop.
  let autoWalk = false;

  const doorNodes = new Map<string, { object: THREE.Object3D; base: number; openAngle: number }>();
  const doorShadows = new Map<string, number>();
  const labels = new Map<string, THREE.Sprite>();
  const dimGroups = new Map<string, THREE.Group>();
  const surfaces = new Map<string, THREE.Mesh>();
  let root: THREE.Object3D | null = null;
  // F-174: detail squares near the walker, loaded one or two at a time and dropped when far.
  const detailLoader = new GLTFLoader();
  const detailShown = new Map<number, { object: THREE.Object3D | null }>();
  let detailClock = 0;
  const DETAIL_NEAR = 300;
  const DETAIL_FAR = 500;
  const dropDetail = (object: THREE.Object3D) => {
    object.removeFromParent();
    object.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.dispose();
      // In clay, its own materials are put by; they go too.
      const kept = clayKept.get(mesh);
      if (kept) {
        clayKept.delete(mesh);
        for (const material of Array.isArray(kept.material) ? kept.material : [kept.material]) {
          clayMade.delete(material);
          material.dispose();
        }
        return;
      }
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) material.dispose();
    });
  };
  const streamDetail = (dt: number) => {
    detailClock += dt;
    if (!opts.detail?.length || !root || detailClock < 0.3) return;
    detailClock = 0;
    const at = (tile: NonNullable<TourOptions['detail']>[number]) => {
      const parent = tile.site ? siteRoot : root;
      const offset = parent?.position ?? new THREE.Vector3();
      const dx = Math.max(0, Math.abs(camera.position.x - (tile.center[0] + offset.x)) - tile.half);
      const dz = Math.max(0, Math.abs(camera.position.z - (tile.center[1] + offset.z)) - tile.half);
      return Math.hypot(dx, dz, Math.max(0, camera.position.y));
    };
    let loading = [...detailShown.values()].filter((entry) => !entry.object).length;
    const order = opts.detail.map((tile, i) => ({ tile, i, distance: at(tile) })).sort((a, b) => a.distance - b.distance);
    for (const { tile, i, distance } of order) {
      const entry = detailShown.get(i);
      const parent = tile.site ? siteRoot : root;
      if (!entry && parent && distance < Math.max(DETAIL_NEAR, tile.half * 2) && loading < 2) {
        loading++;
        const wanted = { object: null as THREE.Object3D | null };
        detailShown.set(i, wanted);
        detailLoader.load(
          tile.url(),
          (gltf) => {
            if (disposed || detailShown.get(i) !== wanted) return dropDetail(gltf.scene);
            gltf.scene.traverse((object) => {
              if ((object as THREE.Mesh).isMesh) object.castShadow = object.receiveShadow = true;
            });
            realism?.dress(gltf.scene);
            parent.add(gltf.scene);
            wanted.object = gltf.scene;
          },
          undefined,
          () => detailShown.delete(i),
        );
      } else if (entry?.object && distance > Math.max(DETAIL_FAR, tile.half * 3.5)) {
        dropDetail(entry.object);
        detailShown.delete(i);
      }
    }
  };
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
  const voiceBox = make('tour-voice');
  voiceBox.setAttribute('role', 'status');
  let voiceTimer: ReturnType<typeof setTimeout> | undefined;
  const showVoice = (message: string, seconds = 5) => {
    voiceBox.textContent = message;
    voiceBox.style.display = 'block';
    clearTimeout(voiceTimer);
    voiceTimer = setTimeout(() => (voiceBox.style.display = 'none'), seconds * 1000);
  };
  /** F-257, F-266: the scans' licence asks for their maker to be named: here, and not over the picture. */
  const showCredits = () => showVoice(data?.credit ?? 'Nothing here needs a credit.', 8);
  const help = make('tour-help');
  help.textContent = isTouch
    ? 'Left stick walks. Drag the right side to look.'
    : 'Click or drag to look with the mouse. Hold WASD to walk, arrows look, Shift sprint, - and + speed, Space crouch, E door, T dimensions, O outside. Click a building to tour it; F drives a car on the street. 1 walk, 2 fly, 3 top view, C clay, Y style, Enter starts a tour.';
  // The keys are explained once, then the help fades so the view is clear.
  setTimeout(() => help.classList.add('tour-help-gone'), 12000);
  const sheet = make('tour-sheet');
  const stickEl = make('tour-stick');
  const knob = make('tour-stick-knob', stickEl);
  // F-222: the touch buttons stand in one column from the bottom, in the order made; those hidden leave no gap.
  const stack: HTMLButtonElement[] = [];
  const restack = () => {
    let bottom = 50;
    for (const button of stack) {
      if (button.style.display === 'none') continue;
      button.style.bottom = `${bottom}px`;
      bottom += 60;
    }
  };
  const makeButton = (text: string, action: () => void) => {
    const button = make('tour-button', hud, 'button') as HTMLButtonElement;
    button.textContent = text;
    button.addEventListener('click', action);
    if (isTouch) button.style.display = 'block';
    stack.push(button);
    restack();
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
  /** F-255: the height stood at on a stair, and where, so being put somewhere else starts from that floor again. */
  let feet: { z: number; at: Point; level: TourLevel } | null = null;
  const feetNow = () => (feet && feet.level === level && Math.hypot(feet.at[0] - position[0], feet.at[1] - position[1]) < 1e-6 ? feet.z : level.elevation);
  /** The eye rises smoothly from step to step. */
  let eyeFloor = 0;
  const onStairs = () => Math.abs(feetNow() - level.elevation) > 0.25;
  /** The stair here is one that is walked, so nobody is told to press a key for it. */
  const walkedStair = () => (data?.climbs ?? []).filter((c) => c.lowerLevelId === level.levelId || c.upperLevelId === level.levelId).filter((c) => [c.lowerRoomId, c.upperRoomId].includes(roomAt(level, position)?.roomId ?? ''));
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
      fromZ: feetNow(),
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
  /** F-184: walk round something from outside: `center` on the ground in the world, `size` across. */
  const viewRound = (center: THREE.Vector3, size: number) => {
    camera.near = 0.3;
    camera.far = Math.max(900, size * 8);
    camera.updateProjectionMatrix();
    const from = toWorld(position[0], position[1], 0).sub(center);
    outside = { angle: Math.atan2(from.z, from.x), pitch: 0.12, distance: Math.max(12, size * 1.3), center: center.clone(), size: Math.max(8, size) };
  };
  const toggleOutside = () => {
    if (outside || !root) {
      outside = null;
      realism?.clearView();
      camera.near = 0.05;
      camera.far = data?.site ? 2000 : 200;
      camera.updateProjectionMatrix();
      return;
    }
    // Out from flying or from above lands on foot first, so coming back in is on foot.
    if (view !== 'walk') landOnFoot();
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
    // A phone held upright sees a narrow slice: stand further back so the building still fits.
    outside = { angle: Math.atan2(from.z, from.x), pitch: 0, distance: size * OUTSIDE_REACH * Math.max(1, 0.9 / camera.aspect), center: new THREE.Vector3(center.x, box.min.y, center.z), size };
  };
  const toggleDims = () => {
    dimsVisible = !dimsVisible;
  };
  const CITY_ORDER = ['none', 'wet', 'dry', 'all'] as const;
  const CITY_NETWORKS = { none: 'none', wet: ['water', 'sewer', 'storm'], dry: ['power', 'streetlight', 'gas', 'telecom', 'waste'], all: ['water', 'sewer', 'storm', 'power', 'streetlight', 'gas', 'telecom', 'waste'] } as const;
  /**
   * F-218: one service at a time, chosen from a list of what this place has: the home's wiring, plumbing,
   * AC, solar and the rest, and an area's water, sewers, power and the rest under its streets. What is
   * shown has a key that says what each colour is.
   */
  type ServicePick = { kind: 'home'; id: ServicesShow; label: string } | { kind: 'area'; ids: readonly UtilityNetwork[]; label: string };
  let servicePick: ServicePick | null = null;
  /** F-252: everything together, with the wiring in one colour, as the Services page opens. */
  const together = (d: TourData) => (d.services ? { ...d.services, ...plainWiring(d.services.runs, d.services.marks), circuitNames: [] } : null);
  const everything: ServicePick = { kind: 'home', id: 'both', label: 'All services' };
  const serviceOptions = (): ServicePick[] => [
    ...(servicesView && data?.services ? servicesChoices(data.services).map((c): ServicePick => ({ kind: 'home', id: c.id, label: c.label })) : []),
    ...(servicesView && data?.services && servicesChoices(data.services).length > 1 ? [everything] : []),
    ...(utilitiesView && data?.site?.utilities ? utilitiesChoices(data.site.utilities).map((c): ServicePick => ({ kind: 'area', ids: [c.id], label: c.label })) : []),
  ];
  let drawnAs = '';
  /** F-262: on foot, the room whose services are drawn; from above or in the air, none, and all are. */
  let servicesRoom: TourRoom | null = null;
  /** F-262: the see-through building the services stand in, while they are shown. */
  let servicesLook: ServicesLook | null = null;
  const seeingServices = () => (servicesShown === 'none' ? null : servicesLook);
  /** What is drawn: every circuit in its own colour, or all together with the wiring in one; of one room, or of all. */
  const servicesSeen = (d: TourData, all: boolean) => {
    const view = all ? together(d)! : d.services!;
    const home = servicesRoom && d.levels.find((l) => l.rooms.includes(servicesRoom!));
    return home ? servicesInRoom(view, { levelId: home.levelId, polygon: servicesRoom!.polygon }) : view;
  };
  function drawServices(all: boolean, d = data, fresh = false): void {
    const as = `${all}|${servicesRoom?.roomId ?? ''}`;
    if (!d?.services || (!fresh && servicesView && as === drawnAs)) return;
    servicesView?.dispose();
    servicesView?.group.removeFromParent();
    drawnAs = as;
    servicesView = buildServices(THREE, servicesSeen(d, all), { to: toWorld, solid: { place: (mark) => mark.place ?? { floor: 0, facing: 0 } }, lines: { LineMaterial, LineSegments2, LineSegmentsGeometry } });
    servicesView.show(servicesShown);
    servicesLook?.show(servicesView.group);
  }
  const samePick = (a: ServicePick | null, b: ServicePick | null) => (a === null || b === null ? a === b : a.label === b.label && a.kind === b.kind);
  const legend = make('tour-legend');
  legend.setAttribute('role', 'region');
  legend.setAttribute('aria-label', 'Key');
  const showLegend = () => {
    const rows = !servicePick ? [] : servicePick.kind === 'home' ? (data?.services ? servicesLegend(servicesSeen(data, servicePick.id === 'both'), servicePick.id) : []) : data?.site?.utilities ? utilitiesLegend(data.site.utilities, servicePick.ids) : [];
    if (!servicePick) {
      legend.style.display = 'none';
      return;
    }
    const title = document.createElement('strong');
    title.textContent = servicePick.label;
    const list = document.createElement('ul');
    for (const row of rows.slice(0, 14)) {
      const item = document.createElement('li');
      const swatch = document.createElement('span');
      swatch.className = 'tour-key-swatch';
      swatch.style.background = row.color;
      item.append(swatch, row.label === 'Cable' ? 'Electrical wiring' : row.label);
      list.append(item);
    }
    if (rows.length > 14) {
      const more = document.createElement('li');
      more.textContent = `and ${rows.length - 14} more`;
      list.append(more);
    }
    const note = document.createElement('small');
    note.textContent = servicePick.kind === 'home' ? servicesNote(rows.length === 0) : 'Seen through the walls. The moving light shows which way it flows.';
    legend.replaceChildren(title, list, note);
    legend.style.display = 'block';
  };
  // F-262: which service is shown, a click apart, without leaving the spot one stands on.
  const switchBar = make('tour-views tour-switch');
  switchBar.setAttribute('role', 'toolbar');
  switchBar.setAttribute('aria-label', 'Which service');
  const switchButtons = new Map<string, HTMLButtonElement>();
  const keyOf = (o: ServicePick) => `${o.kind} ${o.label}`;
  const showSwitch = () => {
    const options = serviceOptions();
    const on = Boolean(opts.services) && options.length > 1;
    switchBar.style.display = on ? 'flex' : 'none';
    if (!on) return;
    if ([...switchButtons.keys()].join('|') !== options.map(keyOf).join('|')) {
      switchButtons.clear();
      for (const option of options) {
        const button = document.createElement('button');
        button.textContent = samePick(option, everything) ? 'All' : option.label;
        if (option.kind === 'area') button.title = 'Under the streets';
        button.addEventListener('click', () => {
          pickService(option);
          button.blur();
        });
        switchButtons.set(keyOf(option), button);
      }
      switchBar.replaceChildren(...switchButtons.values());
    }
    for (const [key, button] of switchButtons) button.setAttribute('aria-pressed', String(servicePick !== null && key === keyOf(servicePick)));
  };
  /** Rooms on this floor that have the service shown, for someone standing in one that has none of it. */
  const roomsWithIt = () => {
    const view = data?.services;
    if (!view) return [];
    return level.rooms.filter((r) => servicesLegend(servicesInRoom(view, { levelId: level.levelId, polygon: r.polygon }), servicesShown).length > 0).map((r) => r.label);
  };
  const servicesNote = (empty: boolean) => {
    if (!servicesRoom) return 'The whole home, see-through. Walk to see one room at a time.';
    if (!empty) return `Only what is in ${servicesRoom.label}. Fly or Top view shows the whole home.`;
    const where = roomsWithIt().slice(0, 3);
    return `None in ${servicesRoom.label}.${where.length ? ` Walk to: ${where.join(', ')}.` : ' Fly or Top view shows the whole home.'}`;
  };
  /** Show one service, or none. Its key comes up with it. */
  const pickService = (pick: ServicePick | null): string => {
    const back = servicesShown !== 'none' && pick?.kind !== 'home';
    servicePick = pick;
    servicesShown = pick?.kind === 'home' ? pick.id : 'none';
    // F-262: the hour, the styles and the furniture's makers belong to the finished home.
    hud.classList.toggle('tour-plain', Boolean(opts.services));
    if (servicesShown !== 'none') {
      if (!servicesLook && root && data) servicesLook = createServicesLook(renderer, root, data.levels, opts.dark);
      drawServices(servicesShown === 'both');
      if (servicesView) servicesLook?.show(servicesView.group);
    }
    if (back && data && !outside && view === 'walk') {
      // The furniture is there again: step out of it.
      const room = roomAt(level, position);
      if (room) [position[0], position[1]] = clearSpot([position[0], position[1]], walkArea(data, level, doors, passed).boxes, room.polygon);
    }
    servicesView?.show(servicesShown);
    utilitiesShown = pick?.kind === 'area' ? 'one' : 'none';
    utilitiesView?.show(pick?.kind === 'area' ? pick.ids : 'none');
    showLegend();
    showSwitch();
    return pick ? `${pick.label}: see the key for its colours.` : 'Services hidden.';
  };
  /** F-267: pipes, wiring and the streets' networks belong to the services walk; the walkthrough is the finished home. */
  const ELSEWHERE = 'Pipes and wiring have a walk of their own: Services walk, under 3D Views.';
  const FINISHED = 'This walk is for the services. The finished home is under 3D Views, Walkthrough.';
  /** F-200: the area's utilities by group, as the chat and the voice ask for them. */
  const toggleUtilities = (want?: (typeof CITY_ORDER)[number]): string => {
    if (!opts.services) return ELSEWHERE;
    if (want === 'none') return FINISHED;
    if (!utilitiesView) return 'This area has no utilities yet: design them on the Utilities step, or ask for them in the chat.';
    const next = want ?? CITY_ORDER[(CITY_ORDER.indexOf(utilitiesShown === 'one' ? 'none' : utilitiesShown) + 1) % CITY_ORDER.length]!;
    if (next === 'none') return FINISHED;
    pickService({ kind: 'area', ids: CITY_NETWORKS[next], label: { wet: 'Water, sewers and drains', dry: 'Power, lights, gas, telecom and waste', all: 'Every network under the streets' }[next] });
    utilitiesShown = next;
    return { wet: 'Water out from the reservoir, sewage and rain back to the plant and the outfall, under the roads.', dry: 'Power from the substation through the transformers, streetlights, gas and fibre.', all: 'Every network under and along the roads.' }[next];
  };
  /** A service by name, as the chat and the voice ask; with none, the next one in the list (X). */
  const toggleServices = (want?: 'none' | 'electrical' | 'plumbing' | 'both'): string => {
    if (!opts.services) return ELSEWHERE;
    if (want === 'none') return FINISHED;
    const options = serviceOptions();
    if (!options.length) return 'This place has no services yet: design them on the Services step, or ask for them in the chat.';
    if (want) {
      if (!servicesView) return 'This home has no wiring or plumbing yet: design it on the Services step, or ask for it in the chat.';
      return pickService({ kind: 'home', id: want, label: want === 'both' ? 'All services' : want === 'electrical' ? 'Electrical' : 'Plumbing' });
    }
    const at = options.findIndex((o) => samePick(o, servicePick));
    return pickService(options[(at + 1) % options.length]!);
  };
  const toggleSheet = () => {
    const open = sheet.style.display === 'block';
    sheet.style.display = open ? 'none' : 'block';
    if (!open) renderSheet();
  };
  // F-179: walking speed, kept for the next visit on this device.
  let speedIndex: number = NORMAL_SPEED;
  // A recording walks at its own pace, whatever this device last chose.
  if (!opts.capture) try {
    const kept = Number(localStorage.getItem('openarch3d.tour.speed'));
    if (Number.isInteger(kept) && kept >= 0 && kept < SPEEDS.length && localStorage.getItem('openarch3d.tour.speed') !== null) speedIndex = kept;
  } catch {
    // No storage here, such as in a private window: start at a walk.
  }
  const speedLabels: HTMLElement[] = [];
  const setSpeed = (index: number) => {
    speedIndex = Math.max(0, Math.min(SPEEDS.length - 1, Math.round(index)));
    const { label, factor } = SPEEDS[speedIndex]!;
    for (const el of speedLabels) el.textContent = factor === 1 ? label : `${label} ×${factor}`;
    if (!opts.capture) try {
      localStorage.setItem('openarch3d.tour.speed', String(speedIndex));
    } catch {
      // Not kept; it still applies now.
    }
    return label;
  };
  const nextSpeed = () => setSpeed((speedIndex + 1) % SPEEDS.length);
  // The toolbox: what you can do here besides walking. On a touch screen its tools are big buttons.
  const photoPanel = make('tour-photo');
  const photoTools: HTMLButtonElement[] = [];
  // F-218: the tools stay out of the view until asked for: one Tools button opens them, and choosing one closes them.
  let setMenu: (open: boolean) => void = () => {};
  if (isTouch) {
    stickEl.style.display = 'block';
    const menuButton = makeButton('Tools', () => setMenu(!menuOpen));
    makeButton('Door', activeDoor);
    menuButton.setAttribute('aria-expanded', 'false');
    let menuOpen = false;
    const items: HTMLButtonElement[] = [];
    const item = (text: string, action: () => void, stayOpen = false) => {
      const button = makeButton(text, () => {
        action();
        if (!stayOpen) setMenu(false);
      });
      items.push(button);
      return button;
    };
    if (opts.mode === 'free') item('Outside', toggleOutside);
    item('Stairs', () => changeLevel(1));
    item('Dimensions', toggleDims);
    const speedButton = item('Speed', nextSpeed, true);
    const speedNote = document.createElement('small');
    speedNote.className = 'tour-tool-note';
    speedButton.append(' ', speedNote);
    speedLabels.push(speedNote);
    setMenu = (open) => {
      menuOpen = open;
      menuButton.setAttribute('aria-expanded', String(open));
      menuButton.textContent = open ? 'Close' : 'Tools';
      for (const button of items) button.style.display = open ? 'block' : 'none';
      restack();
    };
    setMenu(false);
    if (!opts.capture) {
      const drive = makeButton('Drive', () => toggleDrive());
      drive.style.display = 'none';
      restack();
      driveButtons.push(drive);
    }
  } else {
    const menuButton = make('tour-menu', hud, 'button') as HTMLButtonElement;
    menuButton.textContent = 'Tools';
    menuButton.title = 'Outside, stairs, dimensions and speed';
    menuButton.setAttribute('aria-expanded', 'false');
    const tools = make('tour-tools');
    tools.setAttribute('role', 'toolbar');
    tools.setAttribute('aria-label', 'Tools');
    menuButton.addEventListener('click', (event) => {
      setMenu(tools.style.display !== 'flex');
      (event.currentTarget as HTMLButtonElement).blur();
    });
    setMenu = (open) => {
      tools.style.display = open ? 'flex' : 'none';
      menuButton.setAttribute('aria-expanded', String(open));
      menuButton.textContent = open ? 'Close tools' : 'Tools';
    };
    setMenu(false);
    const tool = (text: string, key: string, title: string, action: () => void, stayOpen = false) => {
      const button = make('tour-tool', tools, 'button') as HTMLButtonElement;
      button.textContent = text;
      button.title = title;
      const hint = document.createElement('kbd');
      hint.textContent = key;
      button.append(hint);
      // The tool runs, the menu folds away, and the keyboard stays with the walk.
      button.addEventListener('click', (event) => {
        action();
        if (!stayOpen) setMenu(false);
        (event.currentTarget as HTMLButtonElement).blur();
      });
      return button;
    };
    if (opts.mode === 'free') tool('Outside', 'O', 'See the whole building from outside', toggleOutside);
    tool('Stairs / lift', 'G', 'Go straight up a storey from the stairs, or call the lift. The stairs can also be walked.', () => changeLevel(1));
    tool('Dimensions', 'T', 'Show room sizes', toggleDims);
    const speed = tool('Speed', '+', 'Walk slower or faster: - and + on the keyboard. Shift still sprints.', nextSpeed, true);
    const speedNote = document.createElement('small');
    speedNote.className = 'tour-tool-note';
    speed.insertBefore(speedNote, speed.lastChild);
    speedLabels.push(speedNote);
    tool('Credits', '', 'Who made the furniture models', showCredits);
    if (!opts.capture) {
      // Driving is offered beside the street, outside the menu, when a car is near.
      const drive = make('tour-tool tour-drive', hud, 'button') as HTMLButtonElement;
      drive.textContent = 'Drive';
      drive.title = 'Get into the car nearest you on the street, and drive it. F again gets out.';
      const hint = document.createElement('kbd');
      hint.textContent = 'F';
      drive.append(hint);
      drive.addEventListener('click', (event) => {
        toggleDrive();
        (event.currentTarget as HTMLButtonElement).blur();
      });
      drive.style.display = 'none';
      driveButtons.push(drive);
      // F-280: the ride nearest by, offered out of doors.
      rideButton = make('tour-tool tour-ride', hud, 'button') as HTMLButtonElement;
      rideButton.title = 'Take a seat on it and look round. R again gets off.';
      rideButton.addEventListener('click', (event) => {
        toggleRide();
        (event.currentTarget as HTMLButtonElement).blur();
      });
      rideButton.style.display = 'none';
    }
  }
  setSpeed(speedIndex);

  // F-190: how the walkthrough is seen, a plain white model, and a showing for a buyer.
  let view: TourView = 'walk';
  /** Where the walker looked before flying, so landing puts them back as they were. */
  const flyFrom = { yaw: 0, pitch: 0 };
  const flyAt = new THREE.Vector3();
  /** A level from above with its roof off: which, how far round and how high, and what it hid. */
  let top: { level: TourLevel; turn: number; rise: number; hidden: THREE.Object3D[]; doors: Map<string, boolean> } | null = null;
  const walkFar = () => (data?.site ? 2000 : 200);
  const showReply = (reply: string) => {
    if (reply) showVoice(reply, 3);
  };
  const viewsBar = make('tour-views');
  viewsBar.setAttribute('role', 'toolbar');
  viewsBar.setAttribute('aria-label', 'Views');
  const viewButton = (text: string, title: string, action: () => void, cls = '') => {
    const button = make(cls, viewsBar, 'button') as HTMLButtonElement;
    button.textContent = text;
    button.title = title;
    button.addEventListener('click', (event) => {
      action();
      (event.currentTarget as HTMLButtonElement).blur();
    });
    return button;
  };
  const viewButtons: Record<TourView, HTMLButtonElement> = {
    walk: viewButton('Walk', 'Walk through on foot, at eye height (1)', () => showReply(setView('walk'))),
    fly: viewButton('Fly', 'Fly freely, through walls and over the roof: WASD, E up, Q down (2)', () => showReply(setView('fly'))),
    top: viewButton('Top view', 'The whole level from above with the roof off, so every room shows (3)', () => showReply(setView('top'))),
  };
  // F-262: only the finished home has a style, a clay look and an hour.
  const finished = (button: HTMLButtonElement) => (button.classList.add('tour-finish'), button);
  const styleButton = viewButton('Style', 'The same home in another style: as designed, modern, Scandinavian, warm luxury (Y)', () => showReply(nextStyle()));
  const clayButton = viewButton('Clay', "Everything plain white, like an architect's model (C)", () => showReply(setClay(!clay)));
  viewButton('▶ Start tour', 'A showing: up to the door, through every room, and up above the home (Enter)', () => showReply(startShowing()), 'tour-start');

  // F-253: the time of day, on a slider that lights the home as it moves.
  let hour: number | null = null;
  const timePanel = make('tour-time');
  timePanel.setAttribute('role', 'group');
  timePanel.setAttribute('aria-label', 'Time of day');
  const timeLabel = document.createElement('label');
  const timeNow = document.createElement('strong');
  timeLabel.append('Time of day', timeNow);
  const timeSlider = document.createElement('input');
  Object.assign(timeSlider, { type: 'range', min: String(DAY.from), max: String(DAY.to), step: String(DAY.step) });
  timeLabel.htmlFor = timeSlider.id = 'tour-time-slider';
  const timeRow = document.createElement('div');
  const timeButtons = DAY_TIMES.map((time) => {
    const button = document.createElement('button');
    button.textContent = time.label;
    button.addEventListener('click', () => {
      setHour(time.hour);
      button.blur();
    });
    timeRow.append(button);
    return button;
  });
  timePanel.append(timeLabel, timeSlider, timeRow);
  // Its help text stands above it, so it comes first in the page.
  hud.insertBefore(timePanel, hud.firstChild);
  const showHour = (at: number) => {
    timeSlider.value = String(at);
    timeNow.textContent = `${clock(at)} · ${partOfDay(at)}`;
    timeSlider.setAttribute('aria-valuetext', timeNow.textContent);
    timeButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(DAY_TIMES[i]!.label === partOfDay(at))));
  };
  let darkNow: boolean | null = null;
  const setHour = (at: number) => {
    hour = at;
    showHour(at);
    if (!realism) return;
    realism.setHour(at);
    if (isDark(at) === darkNow) return;
    darkNow = isDark(at);
    life?.setNight(darkNow);
    const weather = realism.mood();
    // Crickets after dark, unless it rains or snows.
    sound?.setMood(weather === 'rainy' || weather === 'winter' ? weather : darkNow ? 'night' : weather === 'night' || weather === 'evening' ? 'sunny' : weather);
  };
  timeSlider.addEventListener('input', () => setHour(Number(timeSlider.value)));
  // The arrow keys move the slider, not the walker; once the mouse lets go, the keyboard is the walk's again.
  timeSlider.addEventListener('keydown', (event) => {
    if (/^(Arrow|Page|Home|End)/.test(event.code)) event.stopPropagation();
  });
  timeSlider.addEventListener('pointerup', () => timeSlider.blur());
  const showTime = (open: boolean) => {
    timePanel.hidden = !open;
    timeButton.setAttribute('aria-pressed', String(open));
  };
  const timeButton = viewButton('Time', 'Morning, noon, evening or night, on a slider', () => showTime(timePanel.hidden !== false));
  for (const button of [styleButton, clayButton, timeButton]) finished(button);
  const touch = quality === 'mobile';
  hud.classList.toggle('tour-touch', touch);
  showHour(hourOf(''));
  showTime(!touch && opts.mode === 'free' && !opts.capture);
  if (opts.mode !== 'free' || opts.capture) viewsBar.style.display = 'none';
  const showViews = () => {
    for (const [name, button] of Object.entries(viewButtons)) button.setAttribute('aria-pressed', String(view === name));
    clayButton.setAttribute('aria-pressed', String(clay));
    const style = styler.current();
    styleButton.textContent = style === 'designed' ? 'Style' : `Style: ${STYLES.find((entry) => entry.id === style)!.label}`;
    styleButton.setAttribute('aria-pressed', String(style !== 'designed'));
  };
  const floorsBar = make('tour-floors');
  floorsBar.setAttribute('aria-label', 'Floors');
  const showFloors = () => {
    if (!data || !top || data.levels.length < 2) {
      floorsBar.style.display = 'none';
      return;
    }
    const buttons = [...data.levels]
      .sort((a, b) => a.elevation - b.elevation)
      .map((lvl, i, all) => {
        const button = document.createElement('button');
        // A few floors go by name; a tower's many go by number, as a lift's buttons do.
        button.textContent = all.length <= 4 ? lvl.name : i === 0 ? 'G' : String(i);
        button.title = lvl.name;
        button.setAttribute('aria-label', lvl.name);
        if (lvl === top?.level) button.setAttribute('aria-current', 'true');
        button.addEventListener('click', (event) => {
          enterTop(lvl);
          (event.currentTarget as HTMLButtonElement).blur();
        });
        return button;
      });
    floorsBar.replaceChildren(...buttons);
    floorsBar.style.display = 'flex';
  };

  /** What belongs above a level, such as its ceilings and the storeys over it, so it can be hidden. */
  function aboveLevel(lvl: TourLevel): THREE.Object3D[] {
    const hidden: THREE.Object3D[] = [];
    if (!root) return hidden;
    // Anything starting in the top few centimetres belongs to the level above, such as its floor slab.
    const ceiling = lvl.elevation + lvl.height - 0.1;
    const box = new THREE.Box3();
    root.traverse((object) => {
      if (!(object as THREE.Mesh).isMesh || !object.visible) return;
      box.setFromObject(object);
      if (object.name.startsWith(gltfNameOf('ceiling:')) || box.min.y >= ceiling) hidden.push(object);
    });
    // F-282: so does what was designed for this home: its outer roof, and the furniture of the storeys above.
    const points = lvl.rooms.flatMap((room) => room.polygon);
    const over = new THREE.Box2().setFromPoints(points.map(([x, y]) => new THREE.Vector2(x, -y))).expandByScalar(EAVES);
    // Whole things only: the leaves of a garden's palms can be one mesh spread round the home.
    dressRun?.root.traverse((object) => {
      if (!(object as THREE.Mesh).isMesh || !object.visible) return;
      box.setFromObject(object);
      if (box.min.y >= ceiling - 0.2 && over.containsBox(new THREE.Box2(new THREE.Vector2(box.min.x, box.min.z), new THREE.Vector2(box.max.x, box.max.z)))) hidden.push(object);
    });
    return hidden;
  }

  /** The camera over a level, turned `turn` radians round it and `rise` times as far off. Returns where it looks. */
  function aerialPose(lvl: TourLevel, turn: number, rise: number): THREE.Vector3 {
    const points = lvl.rooms.flatMap((room) => room.polygon);
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const [cx, cy] = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    const span = Math.max(4, Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const angle = AERIAL_ANGLE + turn;
    // A tall frame is narrow, so the camera stands further back to keep the whole level in it.
    const back = span * Math.max(1, 0.85 / camera.aspect);
    camera.position.copy(toWorld(cx + Math.cos(angle) * back * AERIAL_REACH * rise, cy + Math.sin(angle) * back * AERIAL_REACH * rise, lvl.elevation + back * 0.95 * rise));
    const target = toWorld(cx, cy, lvl.elevation);
    camera.lookAt(target);
    return target;
  }

  function enterTop(lvl: TourLevel): void {
    if (!data || !root) return;
    const kept = top?.doors;
    const turn = top?.turn ?? 0;
    const rise = top?.rise ?? 1;
    if (top) for (const object of top.hidden) object.visible = true;
    const hidden = aboveLevel(lvl);
    for (const object of hidden) object.visible = false;
    // Every door open, so the rooms read as one plan; back as they were on the way down.
    const doorsBefore = kept ?? new Map(doors.doors.map((door) => [door.openingId, doors.isOpen(door.openingId)]));
    for (const door of doors.doors) doors.set(door.openingId, true);
    realism?.hideAbove(lvl.elevation + lvl.height - 0.1);
    realism?.touchShadows();
    top = { level: lvl, turn, rise, hidden, doors: doorsBefore };
    camera.near = 0.3;
    camera.far = Math.max(900, walkFar());
    camera.updateProjectionMatrix();
    showFloors();
  }

  function leaveTop(): void {
    if (!top) return;
    for (const object of top.hidden) object.visible = true;
    for (const [id, open] of top.doors) doors.set(id, open);
    top = null;
    realism?.hideAbove();
    realism?.clearView();
    realism?.touchShadows();
    floorsBar.style.display = 'none';
    camera.near = 0.05;
    camera.far = walkFar();
    camera.updateProjectionMatrix();
  }

  /** Back on foot where the walker was, from flying or from above. */
  function landOnFoot(): void {
    leaveTop();
    if (view === 'fly') {
      yaw = flyFrom.yaw;
      pitch = flyFrom.pitch;
      camera.near = 0.05;
      camera.far = walkFar();
      camera.updateProjectionMatrix();
    }
    view = 'walk';
    showViews();
  }

  function setView(next: TourView): string {
    if (!data) return 'The walkthrough is still loading.';
    if (opts.mode !== 'free') return 'Choose Walk first: the guided route keeps its own camera.';
    if (showing) stopShowing(false);
    closeWelcome();
    getOut();
    if (outside) toggleOutside();
    if (next === view && next !== 'top') return '';
    landOnFoot();
    if (next === 'walk') return 'On foot.';
    if (next === 'fly') {
      if (move) return 'Wait until you are off the stairs.';
      flyFrom.yaw = yaw;
      flyFrom.pitch = pitch;
      flyAt.copy(camera.position);
      camera.near = 0.1;
      camera.far = Math.max(900, walkFar());
      camera.updateProjectionMatrix();
      autoWalk = false;
      view = 'fly';
      showViews();
      return isTouch ? 'Flying. The stick flies where you look; drag to look.' : 'Flying: WASD where you look, E up, Q down, Shift faster. 1 lands you back where you were.';
    }
    if (!root || level.rooms.length === 0) return 'There is no building here to see from above.';
    enterTop(level);
    view = 'top';
    showViews();
    return `${level.name} from above, roof off.${data.levels.length > 1 ? ' Pick a floor below.' : ''} Click a room to walk into it.`;
  }

  // Clay: each surface swapped for plain white, and given back as it was.
  let clay = false;
  let claySweep = 0;
  const clayKept = new Map<THREE.Mesh, { material: THREE.Material | THREE.Material[]; colors: THREE.InstancedBufferAttribute | null }>();
  const clayMade = new Map<THREE.Material, THREE.Material>();
  const CLAY = { white: 0xe9e6e0, ground: 0xc7c3bb, glass: 0xcfdbe1, water: 0xb9c8cf };
  function clayOf(material: THREE.Material): THREE.Material | null {
    if ((material as THREE.ShaderMaterial).isShaderMaterial || material.blending === THREE.AdditiveBlending) return null;
    const made = clayMade.get(material);
    if (made) return made;
    const source = material as THREE.MeshStandardMaterial;
    const name = material.name.toLowerCase();
    const glass = /glass|glazing|pane/.test(name) || (material.transparent && material.opacity < 0.9 && !source.map);
    const water = /water|pool|sea|river/.test(name);
    const ground = /grass|lawn|asphalt|road|paving|ground|terrain|gravel|soil|kerb|pavement|footpath/.test(name);
    const lit = Boolean(source.emissive && source.emissiveIntensity > 0 && (source.emissive.r + source.emissive.g + source.emissive.b > 0 || source.emissiveMap));
    const clayMaterial = new THREE.MeshStandardMaterial({
      name: `clay:${material.name}`,
      color: glass ? CLAY.glass : water ? CLAY.water : ground ? CLAY.ground : CLAY.white,
      roughness: glass || water ? 0.08 : 0.88,
      metalness: 0,
      transparent: glass || material.transparent,
      opacity: glass ? 0.3 : material.opacity,
      depthWrite: glass ? false : material.depthWrite,
      side: material.side,
      alphaTest: material.alphaTest,
      // Leaves keep their outline: the leaf picture's green says where a leaf is.
      ...(material.alphaTest > 0 && source.map ? { alphaMap: source.map } : {}),
      ...(lit ? { emissive: source.emissive.clone(), emissiveIntensity: source.emissiveIntensity, emissiveMap: source.emissiveMap ?? null } : {}),
      polygonOffset: material.polygonOffset,
      polygonOffsetFactor: material.polygonOffsetFactor,
      polygonOffsetUnits: material.polygonOffsetUnits,
    });
    clayMade.set(material, clayMaterial);
    return clayMaterial;
  }
  function applyClay(): void {
    scene.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || clayKept.has(mesh)) return;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const swapped = materials.map(clayOf);
      if (swapped.every((material) => material === null)) return;
      const many = mesh as THREE.InstancedMesh;
      clayKept.set(mesh, { material: mesh.material, colors: many.isInstancedMesh ? many.instanceColor : null });
      mesh.material = Array.isArray(mesh.material) ? swapped.map((material, i) => material ?? materials[i]!) : swapped[0]!;
      // Cars and people have a colour each; a model has none.
      if (many.isInstancedMesh) many.instanceColor = null;
    });
  }
  function removeClay(): void {
    for (const [mesh, kept] of clayKept) {
      mesh.material = kept.material;
      if ((mesh as THREE.InstancedMesh).isInstancedMesh) (mesh as THREE.InstancedMesh).instanceColor = kept.colors;
    }
    clayKept.clear();
  }
  function setClay(on: boolean): string {
    if (!data) return 'The walkthrough is still loading.';
    clay = on;
    if (on) applyClay();
    else removeClay();
    realism?.touchShadows();
    showViews();
    return on ? "Clay: everything plain white, like an architect's model. C brings the materials back." : 'Materials back.';
  }

  // Interior styles: the same rooms in another palette, never saved.
  const styler = createStyler();
  function setStyle(style: InteriorStyle): string {
    if (!data) return 'The walkthrough is still loading.';
    const entry = STYLES.find((candidate) => candidate.id === style);
    if (!entry) return 'Not a style here.';
    styler.include([...clayKept.values()].flatMap((kept) => (Array.isArray(kept.material) ? kept.material : [kept.material])));
    styler.apply(style, scene);
    realism?.touchShadows();
    showViews();
    return style === 'designed' ? 'As designed.' : `${entry.label}: the same home, restyled. Nothing is saved; Y again for the next style.`;
  }
  const nextStyle = () => setStyle(STYLES[(STYLES.findIndex((entry) => entry.id === styler.current()) + 1) % STYLES.length]!.id);

  // The showing: a camera walk for a buyer, with soft music and a card for each room.
  const SHOW_DWELL = 6;
  /** Metres a second the showing walks at, at most, between rooms. */
  const SHOW_PACE = 1.3;
  const APPROACH_SECONDS = 5;
  const RISE_SECONDS = 4;
  const RISE_HOLD = 3.5;
  const MUSIC_KEY = 'openarch3d-tour-music';
  const music = createMusic(
    (() => {
      try {
        return localStorage.getItem(MUSIC_KEY) === 'off';
      } catch {
        return false;
      }
    })(),
  );
  let showing: {
    phase: 'approach' | 'rooms' | 'rise';
    t: number;
    largestId: string | undefined;
    roomId: string | null;
    segment: number;
    main: TourLevel;
    from?: { position: THREE.Vector3; quaternion: THREE.Quaternion };
  } | null = null;
  const card = make('tour-card');
  card.setAttribute('role', 'status');
  const fade = make('tour-fade');
  const showBar = make('tour-showbar');
  const stopShow = make('', showBar, 'button') as HTMLButtonElement;
  stopShow.textContent = 'Stop tour';
  stopShow.title = 'Stop here and walk on yourself (Esc)';
  stopShow.addEventListener('click', () => stopShowing());
  const musicButton = make('', showBar, 'button') as HTMLButtonElement;
  const showMusic = () => {
    musicButton.textContent = music.muted() ? 'Music off' : 'Music on';
    musicButton.setAttribute('aria-pressed', String(!music.muted()));
  };
  musicButton.addEventListener('click', () => {
    music.setMuted(!music.muted());
    try {
      localStorage.setItem(MUSIC_KEY, music.muted() ? 'off' : 'on');
    } catch {
      // Kept for this visit only.
    }
    showMusic();
  });
  showMusic();
  /** A cut, softened: black, then the new view coming up out of it. */
  const dip = () => {
    fade.style.transition = 'none';
    fade.style.opacity = '1';
    void fade.offsetWidth;
    fade.style.transition = '';
    fade.style.opacity = '0';
  };
  const showCard = (room: TourRoom | null, lvl: TourLevel) => {
    if (!room) {
      card.classList.remove('shown');
      return;
    }
    const name = document.createElement('strong');
    name.textContent = room.label;
    const size = document.createElement('div');
    size.className = 'tour-size';
    size.textContent = `${data && data.levels.length > 1 ? `${lvl.name} · ` : ''}${sizeLine(room)}`;
    const point = document.createElement('p');
    point.textContent = sellingPoint(room, lvl, showing?.largestId);
    card.replaceChildren(name, size, point);
    card.classList.add('shown');
  };

  function startShowing(): string {
    if (!data) return 'The walkthrough is still loading.';
    if (opts.mode !== 'free' || opts.capture) return 'Choose Walk to start a tour.';
    const plan = showingPlan(data);
    if (plan.length === 0) return 'There are no rooms here to show.';
    closeWelcome();
    if (showing) stopShowing(false);
    getOut();
    landOnFoot();
    move = null;
    autoWalk = false;
    const d = data;
    const startLevel = d.levels.find((lvl) => lvl.levelId === d.start.levelId) ?? d.levels[0]!;
    let start = 0;
    segments = plan.map(({ level: lvl, roomIds }, i) => {
      const stair = lvl.rooms.find((room) => room.type === 'stair');
      const entry: Point = lvl === startLevel ? [d.start.x, d.start.y] : (stair?.center ?? lvl.rooms[0]!.center);
      const stops = defaultStops(lvl, entry, opts.seed, SHOW_DWELL).filter((stop) => roomIds.has(stop.roomId));
      // Each level ends at its stair, so the cut to the next one follows a real route.
      if (stair && i < plan.length - 1) stops.push({ roomId: stair.roomId, dwell: 2.5 });
      // Unhurried between rooms: a long way from one to the next takes longer.
      const first = guidedPath(lvl, { entry, stops });
      const paced = stops.map((stop, k) => {
        const points = first.legs[k]?.points ?? [];
        const length = points.slice(1).reduce((sum, p, j) => sum + Math.hypot(p[0] - points[j]![0], p[1] - points[j]![1]), 0);
        return { ...stop, dwell: Math.max(stop.dwell, length / SHOW_PACE / 0.45) };
      });
      const spline = guidedPath(lvl, { entry, stops: paced });
      const segment = { level: lvl, spline, start };
      start += spline.duration;
      return segment;
    });
    guidedDuration = start;
    guidedTime = 0;
    playing = false;
    const rooms = plan.flatMap((entry) => entry.level.rooms.filter((room) => entry.roomIds.has(room.roomId)));
    const largestId = [...rooms].sort((a, b) => areaOf(b.polygon) - areaOf(a.polygon))[0]?.roomId;
    const main = [...plan].sort((a, b) => b.roomIds.size - a.roomIds.size)[0]!.level;
    showing = { phase: 'approach', t: 0, largestId, roomId: null, segment: -1, main };
    hud.classList.add('tour-showing');
    if (document.pointerLockElement === canvas) void document.exitPointerLock?.();
    // From outside, the way a visitor arrives, unless there is no outside to see.
    if (!outside && root && !sceneRun) {
      level = segments[0]!.level;
      position[0] = d.start.x;
      position[1] = d.start.y;
      toggleOutside();
      if (outside) (outside as { distance: number }).distance *= 1.25;
    }
    if (!outside) beginRooms();
    music.start();
    showMusic();
    return '';
  }

  function beginRooms(): void {
    if (!showing) return;
    if (outside) toggleOutside();
    showing.phase = 'rooms';
    showing.t = 0;
    guidedTime = 0;
    playing = true;
    dip();
  }

  /** End the showing: on foot where it stopped, or, when it ran to the end, still above the home. */
  function stopShowing(reply = true): void {
    if (!showing) return;
    const finished = showing.phase === 'rise';
    showing = null;
    playing = false;
    segments = [];
    guidedDuration = guidedTime = 0;
    music.stop();
    hud.classList.remove('tour-showing');
    card.classList.remove('shown');
    if (outside) toggleOutside();
    if (finished && top) {
      view = 'top';
      showViews();
      showFloors();
      if (reply) showVoice('That is the home. Click a room to walk into it, or press 1 to walk.', 6);
      return;
    }
    landOnFoot();
    pitch = 0;
    tracker.current = reachableRooms(level, roomAt(level, position)?.roomId, doors);
    const here = roomAt(level, position);
    if (reply) showVoice(`Tour stopped. Walk on from here${here ? `, in the ${here.label.toLowerCase()}` : ''}.`, 4);
  }

  // The welcome screen: what is offered, by whom, and two ways in.
  let welcomeOpen = false;
  const welcome = make('tour-welcome');
  welcome.style.display = 'none';
  /** Who to call or write to, as links. Returns whether there is anyone. */
  const contactLine = (parent: HTMLElement) => {
    const listing = data?.listing;
    const tel = telOf(listing?.phone);
    const mail = mailOf(listing?.email);
    if (!listing || (!listing.contactName && !tel && !mail)) return false;
    parent.append(document.createTextNode(listing.contactName ?? 'Contact'));
    if (tel) {
      const call = document.createElement('a');
      call.href = `tel:${tel}`;
      // Out of the walkthrough's frame, to the phone's dialler.
      call.target = '_blank';
      call.rel = 'noopener';
      call.textContent = listing.phone!.trim();
      parent.append(call);
    }
    if (mail) {
      const write = document.createElement('a');
      write.href = `mailto:${mail}`;
      write.target = '_blank';
      write.rel = 'noopener';
      write.textContent = mail;
      parent.append(write);
    }
    return true;
  };
  function openWelcome(): void {
    const listing = data?.listing;
    if (!listing || !data) return;
    const box = document.createElement('div');
    box.className = 'tour-welcome-card';
    welcome.replaceChildren(box);
    const add = (tag: string, cls: string, text: string | undefined) => {
      if (!text) return;
      const el = document.createElement(tag);
      el.className = cls;
      el.textContent = text;
      box.append(el);
    };
    add('h1', '', listing.title);
    add('p', 'tour-tagline', listing.tagline);
    add('p', 'tour-address', listing.address);
    add('p', 'tour-price', listing.price);
    add('p', 'tour-facts', homeFacts(data).join(' · '));
    const actions = make('tour-actions', box);
    // An area of streets and plots has no rooms to show: there the visitor explores it themselves.
    const rooms = showingPlan(data).length > 0;
    const go = make('tour-go', actions, 'button') as HTMLButtonElement;
    go.textContent = '▶ Start the tour';
    go.addEventListener('click', () => showReply(startShowing()));
    if (!rooms) go.style.display = 'none';
    const walk = make(rooms ? '' : 'tour-go', actions, 'button') as HTMLButtonElement;
    walk.textContent = rooms ? 'Walk around yourself' : 'Explore';
    walk.addEventListener('click', () => {
      closeWelcome();
      if (outside) toggleOutside();
    });
    const contact = document.createElement('p');
    contact.className = 'tour-contact-line';
    if (contactLine(contact)) box.append(contact);
    welcome.style.display = 'flex';
    hud.classList.add('tour-welcoming');
    welcomeOpen = true;
    // Behind it, the home from outside, turning slowly.
    if (!outside && root && !sceneRun) toggleOutside();
    (rooms ? go : walk).focus();
  }
  function closeWelcome(): void {
    if (!welcomeOpen) return;
    welcomeOpen = false;
    welcome.style.display = 'none';
    hud.classList.remove('tour-welcoming');
  }
  const contactChip = make('tour-contact');
  contactChip.style.display = 'none';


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
    // F-218: Esc folds the tools and the services list away.
    if (event.code === 'Escape') {
      setMenu(false);
    }
    // F-190: a showing stops at Esc, or as soon as the visitor walks themselves.
    if (showing) {
      if (['Escape', 'KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(event.code)) stopShowing();
      return;
    }
    if (welcomeOpen) {
      if (event.code === 'Escape') closeWelcome();
      return;
    }
    if (opts.mode === 'free' && !opts.capture) {
      if (event.code === 'Digit1') showReply(setView('walk'));
      if (event.code === 'Digit2') showReply(setView('fly'));
      if (event.code === 'Digit3') showReply(setView('top'));
      if (event.code === 'Enter' && !(event.target instanceof HTMLButtonElement)) showReply(startShowing());
    }
    if (event.code === 'KeyC' && !event.ctrlKey && !event.metaKey) showReply(setClay(!clay));
    // F-280: on a ride, only looking round and getting off.
    if (riding) {
      if (['KeyR', 'Escape', 'KeyO'].includes(event.code)) toggleRide();
      if (event.code === 'Space' || event.code.startsWith('Arrow')) event.preventDefault();
      return;
    }
    if (event.code === 'KeyY') showReply(nextStyle());
    if (view !== 'walk') {
      // Flying and looking from above keep only what makes sense there.
      if (event.code === 'Space' || event.code.startsWith('Arrow')) event.preventDefault();
      return;
    }
    if (event.code === 'KeyE') activeDoor();
    if (event.code === 'KeyG') changeLevel(event.shiftKey ? -1 : 1);
    if (event.code === 'KeyT') toggleDims();
    if (event.code === 'KeyX' && opts.services) showVoice(toggleServices(), 3);
    if (event.code === 'KeyO' && opts.mode === 'free') toggleOutside();
    if (event.code === 'KeyF' && life) toggleDrive();
    if (event.code === 'KeyR' && rides.length > 0) toggleRide();
    // Walking by hand ends a walk asked for by voice.
    if (['KeyW', 'KeyS', 'KeyA', 'KeyD'].includes(event.code)) autoWalk = false;
    if (event.code === 'Minus' || event.code === 'NumpadSubtract') setSpeed(speedIndex - 1);
    if (event.code === 'Equal' || event.code === 'NumpadAdd') setSpeed(speedIndex + 1);
    if (event.code === 'Space' || event.code.startsWith('Arrow')) event.preventDefault();
  };
  const onKeyUp = (event: KeyboardEvent) => keys.delete(event.code);
  // Browsers start sound only once the person has clicked, tapped or pressed a key.
  const unlockSound = () => sound?.unlock();
  window.addEventListener('pointerdown', unlockSound);
  window.addEventListener('keydown', unlockSound);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  let pressedAt: [number, number] | null = null;
  const onCanvasDown = (event: MouseEvent) => {
    pressedAt = [event.clientX, event.clientY];
  };
  const onCanvasClick = (event: MouseEvent) => {
    const dragged = pressedAt && Math.hypot(event.clientX - pressedAt[0], event.clientY - pressedAt[1]) > 5;
    pressedAt = null;
    if (showing || welcomeOpen) return;
    // F-190: from above, a click on a room walks into it.
    if (top) {
      if (!dragged) {
        const rect = canvas.getBoundingClientRect();
        walkInto(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
      }
      return;
    }
    // F-184: with the view held, a click picks what is under the cross; outside, what is under the mouse.
    if (document.pointerLockElement === canvas) {
      pick();
      return;
    }
    if (outside && !dragged) {
      const rect = canvas.getBoundingClientRect();
      pick(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
      return;
    }
    // A browser can refuse this, and then dragging still looks around.
    if (!isTouch && !outside) void Promise.resolve(canvas.requestPointerLock?.()).catch(() => undefined);
  };
  const onMouseMove = (event: MouseEvent) => {
    if (document.pointerLockElement === canvas || (event.buttons & 1) === 1) {
      lookX += event.movementX;
      lookY += event.movementY;
    }
  };
  canvas.addEventListener('mousedown', onCanvasDown);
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
      if (top) top.turn -= (touch.clientX - last.x) * TOUCH_SENSITIVITY;
      else {
        yaw -= (touch.clientX - last.x) * TOUCH_SENSITIVITY;
        pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch - (touch.clientY - last.y) * TOUCH_SENSITIVITY));
      }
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
    // In clay the surface wears white; its own material is what changes, and shows when clay is off.
    const material = (clayKept.get(mesh)?.material ?? mesh.material) as THREE.MeshStandardMaterial;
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
      // F-274: any other colour, painted as it is chosen.
      const any = document.createElement('input');
      any.type = 'color';
      any.className = 'tour-swatch';
      any.title = `Any colour for the ${surface}`;
      any.setAttribute('aria-label', any.title);
      const now = /^paint-(#[0-9a-f]{6})$/.exec(room[surface]);
      any.value = now ? now[1]! : '#d9c7a8';
      any.addEventListener('change', () => {
        const id = `paint-${any.value}`;
        data!.materials[id] = { name: `Paint ${any.value}`, color: [1, 3, 5].map((i) => parseInt(any.value.slice(i, i + 2), 16) / 255) as [number, number, number], roughness: 0.9, metalness: 0 };
        applySwatch(room.roomId, surface, id);
      });
      row.append(any);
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

  /** F-257: a slab of a door gets raised panels and a lever on both faces, and a hair's gap so it does not flicker in its frame. */
  function dressDoor(slab: THREE.Mesh): void {
    const material = slab.material as THREE.MeshStandardMaterial | undefined;
    if (!slab.isMesh || material?.name !== 'door-timber') return;
    slab.geometry = slab.geometry.clone();
    slab.geometry.computeBoundingBox();
    const { max, min } = slab.geometry.boundingBox!;
    const [w, h, t] = [max.x - min.x, max.y - min.y, max.z - min.z];
    slab.geometry.scale(1 - 0.012 / w, 1 - 0.008 / h, 1).translate(0.006, 0.002, 0);
    const steel = new THREE.MeshStandardMaterial({ color: 0x8d8a84, roughness: 0.32, metalness: 0.9 });
    const add = (geometry: THREE.BufferGeometry, look: THREE.Material, x: number, y: number, z: number) => {
      const part = new THREE.Mesh(geometry, look);
      part.position.set(x, y, z);
      part.castShadow = part.receiveShadow = true;
      slab.add(part);
    };
    const [stile, rail, thick] = [0.11, 0.035, 0.012];
    for (const side of [-1, 1]) {
      const z = side * (t / 2 + thick / 2);
      for (const [y0, y1] of [[0.2, h * 0.42], [h * 0.42 + 0.14, h - 0.13]] as const) {
        const [pw, ph] = [w - 2 * stile, y1 - y0];
        const middle = (y0 + y1) / 2;
        // The moulding round each panel, and a lower field inside it.
        for (const y of [y0 + rail / 2, y1 - rail / 2]) add(new THREE.BoxGeometry(pw, rail, thick), material, w / 2, y, z);
        for (const x of [stile + rail / 2, w - stile - rail / 2]) add(new THREE.BoxGeometry(rail, ph - 2 * rail, thick), material, x, middle, z);
        add(new THREE.BoxGeometry(pw - 0.13, ph - 0.13, thick * 0.6), material, w / 2, middle, side * (t / 2 + thick * 0.3));
      }
      const x = w - 0.065;
      add(new THREE.CylinderGeometry(0.026, 0.026, 0.008, 20).rotateX(Math.PI / 2), steel, x, 1.0, side * (t / 2 + 0.004));
      add(new THREE.CylinderGeometry(0.009, 0.009, 0.045, 12).rotateX(Math.PI / 2), steel, x, 1.0, side * (t / 2 + 0.025));
      add(new THREE.CylinderGeometry(0.009, 0.009, 0.12, 12).rotateZ(Math.PI / 2), steel, x - 0.055, 1.0, side * (t / 2 + 0.046));
    }
  }

  function indexScene(gltfRoot: THREE.Object3D, d: TourData): void {
    root = gltfRoot;
    servicesView?.dispose();
    utilitiesView?.dispose();
    utilitiesView = null;
    servicesView = null;
    servicesLook?.dispose();
    servicesLook = null;
    if (d.services && (d.services.runs.length || d.services.marks.length)) {
      drawServices(servicesShown === 'both', d, true);
    }
    for (const door of d.colliders.doors) {
      const object = gltfRoot.getObjectByName(gltfNameOf(`door:${door.openingId}`));
      if (object) {
        const quaternion = new THREE.Euler().setFromQuaternion(object.quaternion, 'YXZ');
        dressDoor(object as THREE.Mesh);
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
    // F-255: a stair that climbs on has no ceiling to hang a lamp from.
    const open = new Set((d.climbs ?? []).map((climb) => climb.lowerRoomId));
    return d.levels.flatMap((lvl) =>
      lvl.rooms.map((room) => ({ at: toWorld(room.center[0], room.center[1], lvl.elevation + lvl.height - LAMP_DROP), fitting: !PENDANT_ROOMS.has(room.type) && !open.has(room.roomId) })),
    );
  }

  function fanSpots(d: TourData): { at: THREE.Vector3; roomId: string }[] {
    return d.levels.flatMap((lvl) =>
      lvl.rooms
        .filter((room) => FAN_ROOMS.has(room.type) && lvl.height >= MIN_FAN_CEILING)
        .map((room) => {
          const xs = room.polygon.map((point) => point[0]);
          const ys = room.polygon.map((point) => point[1]);
          const [spanX, spanY] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
          const [x, y] = spanX >= spanY ? [room.center[0] + Math.max(spanX * 0.26, Math.min(1.15, spanX / 2 - 0.75)), room.center[1]] : [room.center[0], room.center[1] + Math.max(spanY * 0.26, Math.min(1.15, spanY / 2 - 0.75))];
          return { at: toWorld(x, y, lvl.elevation + lvl.height - 0.34), roomId: room.roomId };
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

    const forward = (keys.has('KeyW') || autoWalk ? 1 : 0) - (keys.has('KeyS') ? 1 : 0) - stick.y;
    const strafe = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0) + stick.x;
    const length = Math.hypot(forward, strafe);
    if (length > 0.01) {
      const pace = (keys.has('ShiftLeft') || keys.has('ShiftRight') ? SPRINT_SPEED : WALK_SPEED) * dt * Math.min(1, length);
      const speed = pace * SPEEDS[speedIndex]!.factor;
      const [fx, fy] = [forward / Math.max(1, length), strafe / Math.max(1, length)];
      const delta: Point = [(-Math.sin(yaw) * fx + Math.cos(yaw) * fy) * speed, (Math.cos(yaw) * fx + Math.sin(yaw) * fy) * speed];
      // F-263: a shut door opens as one walks into it. Among the services the furniture is not there to stop anyone.
      const against = doorAgainst([position[0], position[1]], delta, doors, level);
      if (against) {
        doors.toggle(against);
        tracker.notifyChange();
      }
      const area = walkArea(d, level, doors, servicesShown !== 'none' ? 'furniture' : passed);
      // F-185: cars on the street are solid, standing or moving.
      const cars = life && level === groundLevel(d) ? life.carBoxes(position, 15) : [];
      const next = movePlayer(position, delta, cars.length > 0 ? [...area.boxes, ...cars] : area.boxes, area.bounds);
      const step = walkStairs(d.climbs ?? [], level, feetNow(), [position[0], position[1]], next);
      position[0] = step.at[0];
      position[1] = step.at[1];
      if (step.levelId !== level.levelId) {
        level = d.levels.find((l) => l.levelId === step.levelId) ?? level;
        tracker.current = reachableRooms(level, roomAt(level, position)?.roomId, doors);
      }
      feet = { z: step.feet, at: step.at, level };
      // The head bobs with the steps, not the speed: past a run it would shake.
      if (opts.headBob) bobPhase += Math.min(speed, pace * 2) * 6;
    }
  }

  /** The corner with the longest clear view across a room, kept away from the furniture. */
  const clearSpots = new Map<string, Point>();
  /** Metres: a room picture never looks at a point nearer than this. */
  const LEAST_LOOK = 2.4;
  /** How much of the view from here to the middle of the room is filled by something close, such as a plant's leaves: 0 to 1. */
  function inTheWay(from: Point, to: Point, elevation: number): number {
    const eye = toWorld(from[0], from[1], elevation + 1.35);
    const ahead = toWorld(to[0], to[1], elevation + 1.35).sub(eye).setLength(1);
    ahead.y = -0.6 / Math.max(LEAST_LOOK, Math.hypot(to[0] - from[0], to[1] - from[1]));
    ahead.normalize();
    const side = new THREE.Vector3().crossVectors(ahead, new THREE.Vector3(0, 1, 0)).normalize();
    const up = new THREE.Vector3().crossVectors(side, ahead);
    const ray = new THREE.Raycaster(eye, ahead, 0, Math.min(1.1, Math.max(0.35, Math.hypot(to[0] - from[0], to[1] - from[1]) * 0.8)));
    ray.camera = camera;
    let blocked = 0;
    let cast = 0;
    for (const across of [-0.6, -0.3, 0, 0.3, 0.6]) {
      for (const high of [-0.3, 0, 0.3]) {
        ray.ray.direction.copy(ahead).addScaledVector(side, across).addScaledVector(up, high).normalize();
        cast++;
        if (ray.intersectObjects(scene.children, true).some((hit) => (hit.object as THREE.Mesh).isMesh && hit.object.visible)) blocked++;
      }
    }
    return blocked / cast;
  }

  /** `across`: only places that look back at that one, for the side of the room it cannot show. */
  function viewpoint(room: TourRoom, lvl: TourLevel, d: TourData, look = false, across?: Point): Point {
    const blocks = d.colliders.furniture?.filter((item) => item.levelId === lvl.levelId) ?? [];
    // For a picture, places along the walls too: a home full of plants can have one in every corner.
    const along = look ? room.polygon.flatMap((a, i) => [0.25, 0.5, 0.75].map((t): Point => {
      const b = room.polygon[(i + 1) % room.polygon.length]!;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    })) : [];
    const spots = [...room.polygon, ...along].map((corner) => {
      const reach = Math.hypot(room.center[0] - corner[0], room.center[1] - corner[1]) || 1;
      const inset = Math.min(0.55, reach / 2);
      const spot: Point = [corner[0] + ((room.center[0] - corner[0]) / reach) * inset, corner[1] + ((room.center[1] - corner[1]) / reach) * inset];
      const clearance = Math.min(9, ...blocks.map((item) => Math.hypot(item.x - spot[0], item.y - spot[1]) - Math.max(item.halfLength, item.halfThickness)));
      // Being close to something fills the picture with it, so clearance counts for more than reach.
      if (!look) return { spot, score: Math.min(clearance, 1.5) * 2 + reach * 0.3 };
      // A picture wants the furniture in it, from as far back as the room allows, with nothing across the lens.
      const heading = Math.atan2(room.center[1] - spot[1], room.center[0] - spot[0]);
      let inside = 0;
      let seen = 0;
      for (const item of blocks) {
        if (!pointInPolygon([item.x, item.y], room.polygon)) continue;
        // By size: a counter matters more than a pot plant.
        const size = Math.sqrt(item.halfLength * item.halfThickness);
        const off = Math.atan2(item.y - spot[1], item.x - spot[0]) - heading;
        inside += size;
        if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < 0.6) seen += size;
      }
      return { spot, score: (inside ? (seen / inside) * 4 : 0) + reach - inTheWay(spot, room.center, lvl.elevation) * 6 };
    });
    const facing = across ? spots.filter(({ spot }) => {
      const [a, b] = [spot, across].map((p) => Math.atan2(p[1] - room.center[1], p[0] - room.center[0])) as [number, number];
      return Math.cos(a - b) < -0.3;
    }) : spots;
    return (facing.length > 0 ? facing : spots).reduce((best, next) => (next.score > best.score + 1e-9 ? next : best)).spot;
  }

  /**
   * A view across a room from its clearest corner. `push` (0 to 1) moves toward the middle of the room
   * and `pan` (-0.5 to 0.5) turns the view a little, for a moving shot. Both 0 is the still picture.
   */
  function roomView(roomId: string, push: number, pan: number, dt = 0, back = false): void {
    const lvl = data?.levels.find((candidate) => candidate.rooms.some((room) => room.roomId === roomId));
    const room = lvl?.rooms.find((candidate) => candidate.roomId === roomId);
    if (!data || !lvl || !room) throw new Error(`No room "${roomId}".`);
    level = lvl;
    // Closed doors, because an open leaf near the camera can fill the whole picture.
    for (const door of doors.doors) doors.set(door.openingId, false);
    applyDoors();
    // Chosen once: a moving shot asks for every frame.
    let spot = clearSpots.get(roomId);
    if (!spot) clearSpots.set(roomId, (spot = viewpoint(room, lvl, data, true)));
    if (back) spot = viewpoint(room, lvl, data, true, spot);
    const across = Math.hypot(room.center[0] - spot[0], room.center[1] - spot[1]) || 1;
    // Never further than a third of the way, so the far wall stays in view.
    const step = Math.min(ROOM_PUSH, across / 3) * push;
    const at: Point = [spot[0] + ((room.center[0] - spot[0]) / across) * step, spot[1] + ((room.center[1] - spot[1]) / across) * step];
    const heading = Math.atan2(room.center[1] - at[1], room.center[0] - at[0]) + pan * ROOM_PAN;
    const reach = Math.hypot(room.center[0] - at[0], room.center[1] - at[1]);
    camera.position.copy(toWorld(at[0], at[1], lvl.elevation + 1.35));
    // In a small room the middle is at the walker's feet: look past it, not down at the floor.
    const ahead = Math.max(reach, LEAST_LOOK);
    camera.lookAt(toWorld(at[0] + Math.cos(heading) * ahead, at[1] + Math.sin(heading) * ahead, lvl.elevation + 0.75));
    realism!.touchShadows();
    streamDetail(dt);
    realism!.update(dt, camera);
    present();
  }

  /** The clearest corner of a room, chosen once, and the view across it. */
  function standIn(roomId: string): { lvl: TourLevel; eye: P3; target: P3 } {
    const lvl = data?.levels.find((candidate) => candidate.rooms.some((room) => room.roomId === roomId));
    const room = lvl?.rooms.find((candidate) => candidate.roomId === roomId);
    if (!data || !lvl || !room) throw new Error(`No room "${roomId}".`);
    let spot = clearSpots.get(roomId);
    if (!spot) clearSpots.set(roomId, (spot = viewpoint(room, lvl, data, true)));
    const heading = Math.atan2(room.center[1] - spot[1], room.center[0] - spot[0]);
    const ahead = Math.max(Math.hypot(room.center[0] - spot[0], room.center[1] - spot[1]), LEAST_LOOK);
    return { lvl, eye: [spot[0], spot[1], lvl.elevation + 1.35], target: [spot[0] + Math.cos(heading) * ahead, spot[1] + Math.sin(heading) * ahead, lvl.elevation + 0.95] };
  }

  /** F-279: one frame of a film. */
  function filmView(eye: P3, target: P3, dt: number, outside: boolean): void {
    for (const mixer of mixers) mixer.update(dt);
    moveScenes(dt);
    if (life) life.update(dt, undefined);
    // Closed doors, because an open leaf near the camera can fill the whole picture.
    for (const door of doors.doors) doors.set(door.openingId, false);
    applyDoors();
    camera.position.copy(toWorld(...eye));
    const at = toWorld(...target);
    camera.lookAt(at);
    // A tree between the camera and the home is left out while it is in the way.
    if (outside) realism!.clearView(camera, at);
    lens = outside ? 1 : INDOORS;
    realism!.touchShadows();
    streamDetail(dt);
    realism!.update(dt, camera);
    present();
    if (outside) realism!.clearView();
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
    const top = lvl.elevation + lvl.height - 0.1;
    const hidden = aboveLevel(lvl);
    for (const object of hidden) object.visible = false;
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
    streamDetail(dt);
    realism!.update(dt, camera);
    present();
    for (const object of hidden) object.visible = true;
    realism!.clearView();
    realism!.hideAbove();
    realism!.touchShadows();
  }

  function updateGuided(dt: number): ReturnType<typeof sampleSpline> {
    if (segments.length === 0) return null;
    if (playing) {
      guidedTime = Math.min(guidedDuration, guidedTime + dt);
      if (guidedTime >= guidedDuration) playing = false;
    }
    const segment = segments.findLast((candidate) => candidate.start <= guidedTime) ?? segments[0]!;
    const changedLevel = segment.level !== level;
    level = segment.level;
    const pose = sampleSpline(segment.spline, guidedTime - segment.start);
    if (!pose) return null;
    position[0] = pose.position[0];
    position[1] = pose.position[1];
    let lookAt = pose.lookAt;
    let sweep = (pose.dwell ?? 0) * GUIDED_SWEEP;
    // A recording steps back to the room's best corner and looks across it, as a photographer would.
    const dwellRoom = (opts.capture || showing) && pose.dwell !== undefined && data ? level.rooms.find((room) => room.roomId === pose.roomId) : undefined;
    if (dwellRoom && data) {
      const spot = viewpoint(dwellRoom, level, data);
      const x = Math.max(0, Math.min(1, pose.dwell! / 0.45));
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
    return pose;
  }

  // The quality budget: what the last frame cost, over all the realism layer's passes.
  renderer.info.autoReset = false;
  let drawn = { calls: 0, triangles: 0 };
  /** F-279: a film opens the lens indoors, as a photographer would. */
  const INDOORS = 1.35;
  let lens = 1;
  let stop = 1;
  /** `dt`: seconds since the last frame, for a lens that follows the viewer as an eye does; a still is set at once. */
  function present(dt = Infinity): void {
    renderer.info.reset();
    const wanted = realism?.stop(camera) ?? 1;
    stop += (wanted - stop) * Math.min(1, dt * 2.5);
    const plain = seeingServices();
    const exposure = renderer.toneMappingExposure;
    renderer.toneMappingExposure = exposure * lens * stop;
    if (plain) plain.render(camera);
    else realism!.render(camera);
    renderer.toneMappingExposure = exposure;
    drawn = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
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
    streamDetail(dt);
    realism!.update(dt, camera);
    present(dt);
    frames++;
  }

  /** What a written scene, or the written parts of a home or an area, move by themselves: rides, water, fans. */
  function moveScenes(dt: number): void {
    if (sceneRun?.update) {
      sceneTime += dt;
      try {
        sceneRun.update(dt, sceneTime);
      } catch (error) {
        // A scene that fails while moving stands still; the walk goes on.
        sceneRun.update = null;
        emit('error', new Error(`The scene stopped moving: ${(error as Error)?.message ?? String(error)}`));
      }
    }
    if (dressRun?.update) {
      try {
        dressRun.update(dt, (sceneTime += dt));
      } catch {
        dressRun.update = null;
      }
    }
  }

  function advance(dt: number, d: TourData): void {
    for (const mixer of mixers) mixer.update(dt);
    if (utilitiesView && utilitiesShown !== 'none') utilitiesView.update(dt);
    if (servicesView && servicesShown !== 'none') {
      // From above, the level shown; walking, the level the walker is on.
      // F-262: on foot, only the services of the room one is in; a doorway keeps the last room's.
      const walking = !top && view !== 'fly' && !outside;
      const here = walking ? (roomAt(level, position) ?? (servicesRoom && level.rooms.includes(servicesRoom) ? servicesRoom : level.rooms[0] ?? null)) : null;
      if (here !== servicesRoom) {
        servicesRoom = here;
        drawServices(servicesShown === 'both');
        showLegend();
      }
      servicesLook?.solid(walking);
      const one = top ? top.level : view === 'fly' || outside ? null : level;
      servicesView.level(one?.levelId ?? null);
      servicesLook?.level(one ? d.levels.findIndex((l) => l.levelId === one.levelId) : null);
      servicesView.update(dt);
    }
    moveScenes(dt);
    // F-185: the streets live on whether the walker is out on them, driving, or looking from outside.
    if (life) life.update(dt, !move && !outside && view === 'walk' && level === groundLevel(d) && !roomAt(level, position) ? position : undefined);
    // F-190: new things, such as detail loaded near the walker, turn to clay as they come.
    if (clay && (claySweep += dt) > 1) {
      claySweep = 0;
      applyClay();
    }
    if (showing) {
      showingFrame(dt, d);
      return;
    }
    if (top) {
      topFrame(dt, d);
      return;
    }
    if (view === 'fly') {
      flyFrame(dt, d);
      return;
    }
    if (life?.driving() && !outside) {
      driveFrame(dt, d);
      return;
    }
    if (riding) {
      rideFrame(dt, d);
      return;
    }
    if (outside) {
      doors.update(dt);
      applyDoors();
      // Behind the welcome screen, the home turns slowly.
      if (welcomeOpen) outside.angle += dt * 0.06;
      viewOutside(dt, d, outside);
      hear(dt, d, false);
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
    const floor = moving ?? feetNow();
    eyeFloor = moving !== null || Math.abs(floor - eyeFloor) > 1 ? floor : eyeFloor + (floor - eyeFloor) * Math.min(1, dt * 12);
    camera.position.copy(toWorld(position[0], position[1], eyeFloor + (crouching ? CROUCH_EYE_HEIGHT : EYE_HEIGHT) + bob));
    camera.rotation.set(pitch, yaw, 0);

    const wallBoxes = d.colliders.walls.flatMap((wall) => wall.boxes).filter((box) => box.zMin === level.elevation);
    focus = opts.mode === 'free' ? doorInFocus(position, yaw, doors, wallBoxes, level) : null;
    const core = canChangeLevel() ? coreHere() : null;
    if (core !== 'lift' && liftPanel.style.display === 'flex') liftPanel.style.display = 'none';
    const doorWord = focus && doors.isOpen(focus) ? 'close' : 'open';
    const doorPrompt = isTouch ? `Tap Door to ${doorWord}` : `E: ${doorWord} door`;
    const stairPrompt = isTouch ? 'Tap Stairs to climb' : data && data.levels.length > 2 ? 'G: climb the stairs, Shift+G: go down' : 'G: take the stairs';
    const walked = core === 'stair' && !move ? walkedStair() : [];
    const [up, down] = [walked.some((c) => c.lowerLevelId === level.levelId), walked.some((c) => c.upperLevelId === level.levelId)];
    const walkPrompt = onStairs() ? '' : up && down ? 'Walk up or down the steps' : up ? 'Walk up the steps' : 'Walk down the steps';
    const liftPrompt = isTouch ? 'Tap Stairs to call the lift' : 'G: call the lift';
    const moveText = move ? (move.kind === 'lift' ? `Lift to ${move.target.name}…` : `Climbing to ${move.target.name}…`) : '';
    prompt.textContent = moveText || (focus ? doorPrompt : core === 'lift' ? liftPrompt : core === 'stair' ? (walked.length ? walkPrompt : stairPrompt) : '');
    prompt.style.display = prompt.textContent ? 'block' : 'none';
    const here = move ? undefined : roomAt(level, position);
    const street = !here && d.site && level === groundLevel(d) ? (placeAt(d.site, position) ?? d.site.name) : undefined;
    const going = move ? (move.kind === 'lift' ? 'In the lift' : 'On the stairs') : onStairs() ? 'On the stairs' : undefined;
    offerRide(Boolean(street) && !move);
    roomTag.textContent = going ?? (here ? `${level.name}: ${here.unit ? `${here.unit} · ` : ''}${here.label}` : (street ?? level.name));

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

    hear(dt, d, true);
    streamDetail(dt);
    realism!.update(dt, camera);
    present(dt);
    frames++;
  }

  /** F-190: one frame flying: no walls and no floor, only where the camera looks. */
  function flyFrame(dt: number, d: TourData): void {
    yaw -= lookX * MOUSE_SENSITIVITY;
    pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch - lookY * MOUSE_SENSITIVITY));
    lookX = lookY = 0;
    if (keys.has('ArrowLeft')) yaw += LOOK_SPEED * dt;
    if (keys.has('ArrowRight')) yaw -= LOOK_SPEED * dt;
    if (keys.has('ArrowUp')) pitch = Math.min(MAX_PITCH, pitch + LOOK_SPEED * dt);
    if (keys.has('ArrowDown')) pitch = Math.max(-MAX_PITCH, pitch - LOOK_SPEED * dt);
    const forward = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0) - stick.y;
    const strafe = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0) + stick.x;
    const rise = (keys.has('KeyE') || keys.has('Space') ? 1 : 0) - (keys.has('KeyQ') ? 1 : 0);
    const speed = (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 16 : 5) * SPEEDS[speedIndex]!.factor * dt;
    const look = new THREE.Vector3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    const side = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    flyAt.addScaledVector(look, forward * speed).addScaledVector(side, strafe * speed);
    flyAt.y = Math.max(0.3, Math.min(600, flyAt.y + rise * speed));
    camera.position.copy(flyAt);
    camera.rotation.set(pitch, yaw, 0);
    doors.update(dt);
    applyDoors();
    for (const lvl of d.levels) {
      dimGroups.get(lvl.levelId)!.visible = false;
      for (const room of lvl.rooms) labels.get(room.roomId)!.visible = false;
    }
    prompt.textContent = isTouch ? 'Flying: the stick flies where you look' : 'Flying · WASD where you look · E up, Q down · Shift faster · 1 lands';
    prompt.style.display = 'block';
    roomTag.textContent = `Flying · ${Math.round(flyAt.y)} m up`;
    hear(dt, d, false);
    streamDetail(dt);
    realism!.update(dt, camera);
    present(dt);
    frames++;
  }

  /**
   * F-190: one frame of a level from above with the roof off. Drag or A, D turn round it, W, S come
   * nearer or go further. `blend` (0 to 1) moves there from where the camera was, for a showing.
   */
  function topFrame(dt: number, d: TourData, blend = 1): void {
    const above = top!;
    above.turn -= lookX * MOUSE_SENSITIVITY * 1.5 + ((keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0) - (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0)) * OUTSIDE_TURN * dt;
    const zoom = (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) - (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - stick.y;
    above.rise = Math.max(0.4, Math.min(2.4, above.rise * (1 + zoom * OUTSIDE_ZOOM * dt)));
    lookX = lookY = 0;
    doors.update(dt);
    applyDoors();
    const target = aerialPose(above.level, above.turn, above.rise);
    if (blend < 1 && showing?.from) {
      const position = camera.position.clone();
      const quaternion = camera.quaternion.clone();
      // Straight up out of the room first, where the ceiling is already off, then across: never through a wall.
      const up = 1 - (1 - blend) ** 3;
      const across = blend * blend;
      camera.position.set(
        showing.from.position.x + (position.x - showing.from.position.x) * across,
        showing.from.position.y + (position.y - showing.from.position.y) * up,
        showing.from.position.z + (position.z - showing.from.position.z) * across,
      );
      camera.quaternion.slerpQuaternions(showing.from.quaternion, quaternion, blend);
    }
    // Every room named from above, so the plan reads at a glance.
    for (const lvl of d.levels) {
      dimGroups.get(lvl.levelId)!.visible = lvl === above.level && dimsVisible;
      for (const room of lvl.rooms) {
        const sprite = labels.get(room.roomId)!;
        sprite.visible = lvl === above.level && !PASSAGE_TYPES.has(room.type) && blend >= 1;
        sprite.material.opacity = 1;
      }
    }
    prompt.textContent = isTouch ? 'Drag to turn · the stick comes nearer · tap a room to walk into it' : 'Drag or A, D to turn · W, S nearer or further · click a room to walk into it · 1 to walk';
    prompt.style.display = 'block';
    roomTag.textContent = `${above.level.name} from above`;
    realism!.clearView(camera, target);
    hear(dt, d, false);
    streamDetail(dt);
    realism!.update(dt, camera);
    present(dt);
    frames++;
  }

  /** F-190: from above, walk into the room under a point of the screen. */
  function walkInto(x: number, y: number): void {
    if (!top || !root) return;
    ray.setFromCamera(new THREE.Vector2(x, y), camera);
    ray.far = 2000;
    const hit = ray.intersectObject(root, true).find((h) => (h.object as THREE.Mesh).isMesh && h.object.visible);
    if (!hit) return;
    const at: Point = [hit.point.x, -hit.point.z];
    const room = top.level.rooms.find((candidate) => pointInPolygon(at, candidate.polygon));
    if (!room) {
      showVoice('Click inside a room to walk into it.', 3);
      return;
    }
    landOnFoot();
    showVoice(obey({ kind: 'go', roomId: room.roomId, label: room.label }), 3);
  }

  /** F-190: one frame of a showing: the approach from outside, the rooms, then up above the home. */
  function showingFrame(dt: number, d: TourData): void {
    const show = showing!;
    show.t += dt;
    if (show.phase === 'approach') {
      if (!outside) return beginRooms();
      // Slowly in toward the door, turning a little, as a visitor walks up.
      const k = Math.min(1, show.t / APPROACH_SECONDS);
      outside.angle += dt * 0.07;
      outside.distance *= 1 - dt * 0.06;
      outside.pitch = 0.1 * (1 - k);
      doors.update(dt);
      applyDoors();
      viewOutside(dt, d, outside);
      if (show.t >= APPROACH_SECONDS) beginRooms();
      return;
    }
    if (show.phase === 'rooms') {
      const index = segments.findLastIndex((segment) => segment.start <= guidedTime);
      if (index !== show.segment) {
        if (show.segment >= 0) dip();
        show.segment = index;
      }
      const pose = updateGuided(dt);
      doors.update(dt);
      tracker.update(dt);
      applyDoors();
      camera.position.copy(toWorld(position[0], position[1], level.elevation + EYE_HEIGHT));
      camera.rotation.set(pitch, yaw, 0);
      for (const lvl of d.levels) {
        dimGroups.get(lvl.levelId)!.visible = false;
        for (const room of lvl.rooms) labels.get(room.roomId)!.visible = false;
      }
      // The card comes up once the camera has stopped in a room, and goes as it moves on.
      const room = pose?.dwell !== undefined && pose.dwell > 0.08 && pose.dwell < 0.92 ? level.rooms.find((candidate) => candidate.roomId === pose.roomId) : undefined;
      const shown = room && !PASSAGE_TYPES.has(room.type) ? room : null;
      if ((shown?.roomId ?? null) !== show.roomId) {
        show.roomId = shown?.roomId ?? null;
        showCard(shown, level);
      }
      hear(dt, d, true);
      streamDetail(dt);
      realism!.update(dt, camera);
      present();
      frames++;
      if (!playing) {
        show.phase = 'rise';
        show.t = 0;
        show.roomId = null;
        showCard(null, level);
        show.from = { position: camera.position.clone(), quaternion: camera.quaternion.clone() };
        enterTop(show.main);
        view = 'top';
      }
      return;
    }
    // Up through the ceiling to the whole level from above, then a slow turn round it.
    if (!top) return stopShowing();
    const x = Math.min(1, show.t / RISE_SECONDS);
    top.turn += dt * 0.08;
    topFrame(dt, d, x * x * (3 - 2 * x));
    if (show.t >= RISE_SECONDS + RISE_HOLD) stopShowing();
  }

  /** F-185: one frame at the wheel: the car moves, and the camera follows behind it. */
  function driveFrame(dt: number, d: TourData): void {
    const car = life!.driving()!;
    const throttle = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) - stick.y;
    const steer = (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0) - (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - stick.x;
    const area = walkArea(d, groundLevel(d), doors);
    const others = life!.carBoxes(car.at, 20);
    const pedal = Math.max(-1, Math.min(1, throttle));
    const speed = life!.drive(dt, { throttle: Math.max(-1, Math.min(1, throttle)), steer: Math.max(-1, Math.min(1, steer)), boost: keys.has('ShiftLeft') || keys.has('ShiftRight'), handbrake: keys.has('Space') }, [...area.boxes, ...others], area.bounds);
    sound?.engine(speed, pedal);
    position[0] = car.at[0];
    position[1] = car.at[1];
    yaw = car.heading - Math.PI / 2;
    lookX = lookY = 0;
    const view = life!.chase(dt)!;
    camera.position.copy(view.eye);
    camera.lookAt(view.target);
    doors.update(dt);
    applyDoors();
    for (const lvl of d.levels) {
      dimGroups.get(lvl.levelId)!.visible = false;
      for (const room of lvl.rooms) labels.get(room.roomId)!.visible = false;
    }
    const where = d.site ? (placeAt(d.site, position) ?? d.site.name) : '';
    roomTag.textContent = `Driving${where ? ` · ${where}` : ''} · ${Math.round(Math.abs(speed) * 3.6)} km/h`;
    prompt.textContent = isTouch ? 'Stick drives. Tap Drive to get out' : 'W, S drive and brake · A, D steer · Shift faster · Space handbrake · F get out';
    prompt.style.display = 'block';
    hear(dt, d, true);
    streamDetail(dt);
    realism!.update(dt, camera);
    present(dt);
    frames++;
  }

  const nearestCarAt = (): Point | null => {
    const car = life?.city.nearestCar(position, Infinity);
    return car ? [car.at[0], car.at[1]] : null;
  };

  function toggleDrive(): boolean {
    if (!life || !data || opts.mode !== 'free') return false;
    if (life.driving()) {
      sound?.engine(null);
      const out = life.leave();
      if (out) {
        // Out on the side away from the traffic, or where the car stands if that is blocked.
        const area = walkArea(data, groundLevel(data), doors);
        const to = movePlayer([position[0], position[1]], [out[0] - position[0], out[1] - position[1]], area.boxes, area.bounds);
        position[0] = to[0];
        position[1] = to[1];
      }
      pitch = 0;
      showVoice('You got out. The car stays parked here.', 3);
      return false;
    }
    if (move || outside || level !== groundLevel(data) || roomAt(level, position)) {
      showVoice('Walk out onto the street, up to a car, to drive it.', 4);
      return false;
    }
    const car = life.enter(position);
    if (!car) {
      showVoice('No car near enough. Walk up to one on the road and press F.', 4);
      return false;
    }
    autoWalk = false;
    showVoice(car.kind === 'bus' ? 'You are driving a bus. F gets out.' : 'You are driving. F gets out.', 3);
    return true;
  }

  /** F-280: out of a car, or off a ride: whatever carries the visitor. */
  function getOut(): void {
    if (life?.driving()) toggleDrive();
    if (riding) toggleRide();
  }

  /** The button for the ride nearest by, shown out of doors. */
  function offerRide(outdoors: boolean): void {
    if (!rideButton) return;
    const near = outdoors ? nearestRide(rides, { x: position[0], z: -position[1] }) : null;
    const words = near ? `Ride ${near.ride.name}` : '';
    if (rideButton.dataset.words !== words) {
      rideButton.dataset.words = words;
      const hint = document.createElement('kbd');
      hint.textContent = 'R';
      rideButton.replaceChildren(words, hint);
    }
    rideButton.style.display = near ? '' : 'none';
    for (const button of driveButtons) button.hidden = false;
  }

  /** Takes a seat on the ride named, or the nearest one; on a ride, gets off where it was boarded. */
  function toggleRide(wanted?: Ride): boolean {
    if (!data || opts.mode !== 'free' || rides.length === 0) return false;
    if (riding) {
      const at = boardingAt(riding.ride);
      riding = null;
      level = groundLevel(data);
      position[0] = at.x;
      position[1] = -at.z;
      pitch = 0;
      eyeFloor = feetNow();
      showVoice('You got off.', 3);
      if (!wanted) return false;
    }
    const near = nearestRide(rides, { x: position[0], z: -position[1] });
    const ride = wanted ?? near?.ride;
    if (!ride) return false;
    if (life?.driving()) toggleDrive();
    if (outside) toggleOutside();
    if (view !== 'walk') landOnFoot();
    autoWalk = false;
    move = null;
    riding = { ride, seat: seatToTake(ride) };
    yaw = 0;
    pitch = 0;
    showVoice(`You are on ${ride.name}. ${isTouch ? 'Tap Get off to leave.' : 'Look round freely; R gets off.'}`, 4);
    return true;
  }

  /** One frame on a ride: the seat carries the visitor, who looks where they like. */
  function rideFrame(dt: number, d: TourData): void {
    yaw -= lookX * MOUSE_SENSITIVITY;
    pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch - lookY * MOUSE_SENSITIVITY));
    lookX = lookY = 0;
    if (keys.has('ArrowLeft') || keys.has('KeyA')) yaw += LOOK_SPEED * dt;
    if (keys.has('ArrowRight') || keys.has('KeyD')) yaw -= LOOK_SPEED * dt;
    if (keys.has('ArrowUp') || keys.has('KeyW')) pitch = Math.min(MAX_PITCH, pitch + LOOK_SPEED * dt);
    if (keys.has('ArrowDown') || keys.has('KeyS')) pitch = Math.max(-MAX_PITCH, pitch - LOOK_SPEED * dt);
    sitIn(riding!.seat, camera, { yaw, pitch });
    position[0] = camera.position.x;
    position[1] = -camera.position.z;
    doors.update(dt);
    applyDoors();
    for (const lvl of d.levels) {
      dimGroups.get(lvl.levelId)!.visible = false;
      for (const room of lvl.rooms) labels.get(room.roomId)!.visible = false;
    }
    if (rideButton && rideButton.dataset.words !== 'Get off') {
      rideButton.dataset.words = 'Get off';
      const hint = document.createElement('kbd');
      hint.textContent = 'R';
      rideButton.replaceChildren('Get off', hint);
      rideButton.style.display = '';
      for (const button of driveButtons) button.hidden = true;
    }
    roomTag.textContent = `On ${riding!.ride.name} · ${Math.max(0, Math.round(camera.position.y))} m up`;
    prompt.style.display = 'none';
    hear(dt, d, true);
    streamDetail(dt);
    realism!.update(dt, camera);
    present(dt);
    frames++;
  }

  /** F-184: what is at a point of the screen, and what a click there does. */
  const ray = new THREE.Raycaster();
  function pick(x = 0, y = 0): TourPick | null {
    if (!data) return null;
    ray.setFromCamera(new THREE.Vector2(x, y), camera);
    ray.far = 1500;
    const moving = life?.hit(ray) ?? null;
    const targets = [siteRoot, root].filter((o): o is THREE.Object3D => o !== null);
    const hit = ray.intersectObjects(targets, true).find((h) => (h.object as THREE.Mesh).isMesh && h.object.visible);
    if (moving && (!hit || moving.distance < hit.distance)) {
      if (moving.kind === 'car') showVoice(moving.distance < 6 ? 'A car: press F to drive it.' : 'A car on the road. Walk up to it and press F to drive.', 3);
      else showVoice(moving.kind === 'train' ? 'A train on its line. It waits at each end before going back.' : 'Someone out for a walk.', 3);
      return null;
    }
    if (!hit) return null;
    let mine = false;
    let specRef: string | undefined;
    for (let o: THREE.Object3D | null = hit.object; o; o = o.parent) {
      if (o === root) mine = true;
      specRef ??= o.userData?.specRef as string | undefined;
    }
    const site = data.site;
    const origin = site?.origin ?? [0, 0];
    const local: Point = [hit.point.x, -hit.point.z];
    const result: TourPick = { at: [local[0] + origin[0], local[1] + origin[1]], height: hit.point.y, ...(specRef ? { specRef } : {}) };
    if (mine) {
      // This building: from outside, going back in is O; inside, a click is only for looking round.
      if (outside) showVoice('This building. Press O to go back inside.', 3);
      return null;
    }
    const designed = site?.designed?.find((b) => pointInPolygon(local, b.outline));
    const box = new THREE.Box3().setFromObject(hit.object);
    const size = box.getSize(new THREE.Vector3());
    if (designed) {
      result.buildingId = designed.buildingId;
      result.name = designed.name;
      if (window.parent === window) {
        // On its own, a file holds one building's walkthrough: walk round this one from outside.
        const xs = designed.outline.map((p) => p[0]);
        const ys = designed.outline.map((p) => p[1]);
        viewRound(toWorld((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2, 0), Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), size.y));
        showVoice(`${designed.name}: its own walkthrough opens from the studio. Here you can walk round it. O comes back.`, 6);
      } else showVoice(`${designed.name}: opening its walkthrough…`, 4);
    } else if (hit.point.y > 0.4 && size.y > 3) {
      // A building still in massing, or one from the map: walk round it from outside.
      const center = box.getCenter(new THREE.Vector3());
      viewRound(new THREE.Vector3(center.x, Math.max(0, box.min.y), center.z), Math.max(size.x, size.y, size.z));
      showVoice('Not designed inside yet, so you walk round it from outside. O comes back.', 5);
    } else if (hit.point.y <= 0.4 && !outside) {
      // The ground under the walker's feet: nothing to open.
      return null;
    }
    emit('pick', result);
    return result;
  }


  const voiceRooms = (): VoiceRoom[] => (data?.levels ?? []).flatMap((lvl) => lvl.rooms.map((room) => ({ roomId: room.roomId, label: room.label, type: room.type, levelName: lvl.name })));

  function say(text: string): string {
    const reply = data ? obey(parseVoice(text, voiceRooms())) : 'The walkthrough is still loading.';
    showVoice(`“${text.trim()}”: ${reply}`, 5);
    return reply;
  }

  function obey(command: VoiceCommand): string {
    const d = data!;
    const free = opts.mode === 'free';
    if (!free && !['photo', 'sound', 'dimensions', 'materials', 'weather', 'clay', 'style', 'unknown'].includes(command.kind)) return 'Choose Walk to move round by voice.';
    // Anything asked by voice but the showing itself ends a showing, as taking a step would.
    if (showing && !['showing', 'sound', 'clay', 'style'].includes(command.kind)) stopShowing(false);
    if (view !== 'walk' && ['go', 'walk', 'door', 'level', 'drive'].includes(command.kind)) landOnFoot();
    switch (command.kind) {
      case 'view':
        return setView(command.view) || (command.view === 'walk' ? 'On foot.' : 'Already.');
      case 'clay':
        return setClay(command.on ?? !clay);
      case 'style':
        return setStyle(command.style);
      case 'showing':
        if (!command.on) {
          if (!showing) return 'No tour is playing.';
          stopShowing(false);
          return 'Tour stopped.';
        }
        return startShowing() || 'Starting the tour.';
      case 'go': {
        const lvl = d.levels.find((candidate) => candidate.rooms.some((room) => room.roomId === command.roomId))!;
        const room = lvl.rooms.find((candidate) => candidate.roomId === command.roomId)!;
        getOut();
        if (outside) toggleOutside();
        move = null;
        level = lvl;
        const spot = viewpoint(room, lvl, d);
        position[0] = spot[0];
        position[1] = spot[1];
        yaw = Math.atan2(-(room.center[0] - spot[0]), room.center[1] - spot[1]);
        pitch = 0;
        autoWalk = false;
        tracker.current = reachableRooms(level, room.roomId, doors);
        return `Taking you to the ${room.label.toLowerCase()}${d.levels.length > 1 ? `, ${lvl.name}` : ''}.`;
      }
      case 'walk':
        if (life?.driving()) return 'You are driving: W drives on.';
        if (outside) toggleOutside();
        autoWalk = true;
        return 'Walking on. Say "stop" to stop, or "turn left".';
      case 'stop':
        autoWalk = false;
        return 'Stopped.';
      case 'turn':
        yaw += command.angle;
        return command.angle > 3 ? 'Turned round.' : command.angle > 0 ? 'Turned left.' : 'Turned right.';
      case 'door': {
        const near = [...level.links].sort((a, b) => Math.hypot(a.at[0] - position[0], a.at[1] - position[1]) - Math.hypot(b.at[0] - position[0], b.at[1] - position[1]))[0];
        const id = focus ?? (near && Math.hypot(near.at[0] - position[0], near.at[1] - position[1]) < 4 ? near.doorId : null);
        if (!id) return 'No door near you.';
        const open = command.open ?? !doors.isOpen(id);
        if (doors.isOpen(id) !== open) doors.toggle(id);
        tracker.notifyChange();
        return open ? 'Opening the door.' : 'Closing the door.';
      }
      case 'outside':
        getOut();
        if (!outside) toggleOutside();
        return 'Outside. Say "go inside" to come back.';
      case 'inside':
        if (outside) toggleOutside();
        getOut();
        return 'Back inside.';
      case 'level': {
        const ordered = [...d.levels].sort((a, b) => a.elevation - b.elevation);
        const target = ordered[ordered.indexOf(level) + command.step];
        if (!target) return command.step > 0 ? 'This is the top floor.' : 'This is the lowest floor.';
        const kind = coreHere();
        if (kind) {
          travel(target, kind);
          return kind === 'lift' ? `Taking the lift to ${target.name}.` : `Climbing to ${target.name}.`;
        }
        const core = coreOn(target, 'stair') ?? coreOn(target, 'lift');
        const to = core ? (core.type === 'stair' ? stairLanding(target, core) : core.center) : target.rooms[0]?.center;
        if (!to) return 'There is nowhere to stand up there.';
        level = target;
        position[0] = to[0];
        position[1] = to[1];
        tracker.current = reachableRooms(level, roomAt(level, position)?.roomId, doors);
        return `Up to ${target.name}.`.replace('Up to', command.step > 0 ? 'Up to' : 'Down to');
      }
      case 'speed':
        return `${setSpeed(speedIndex + command.step)}.`;
      case 'drive':
        return toggleDrive() || life?.driving() ? 'Driving.' : life ? 'Walk up to a car on the street first.' : 'There are no cars here: this walkthrough has no streets round it.';
      case 'ride': {
        if (rides.length === 0) return 'There is nothing to ride here.';
        const asked = rideNamed(rides, command.text);
        if (riding && !asked) return `You are on ${riding.ride.name} already.`;
        toggleRide(asked ?? undefined);
        return riding ? `You are on ${(riding as { ride: Ride }).ride.name}. Say "get off" to leave.` : 'You are on your feet.';
      }
      case 'leave-car':
        if (riding) {
          toggleRide();
          return 'You got off.';
        }
        if (!life?.driving()) return 'You are not driving.';
        toggleDrive();
        return 'Out of the car.';
      case 'photo':
        void shootPhoto();
        return 'Taking a photo.';
      case 'sound':
        if (!sound) return 'This walkthrough has no sound.';
        setSound(command.on);
        return command.on ? 'Sound on.' : 'Sound off.';
      case 'services':
        return toggleServices(command.show);
      case 'utilities':
        return toggleUtilities(command.show);
      case 'dimensions':
        toggleDims();
        return dimsVisible ? 'Showing room sizes.' : 'Room sizes hidden.';
      case 'materials':
        toggleSheet();
        return 'Materials.';
      case 'weather':
        return 'Weather and time of day are set in the chat: ask there, for example "make it a rainy evening".';
      default:
        return 'Not understood. Try "go to the kitchen", "walk", "stop", "open the door", "go outside" or "drive".';
    }
  }

  /** What hums where: a fridge in each kitchen and each ceiling fan. */
  function humsOf(d: TourData): Hum[] {
    const kitchens = d.levels.flatMap((lvl) =>
      lvl.rooms
        .filter((room) => room.type === 'kitchen')
        .map((room): Hum => {
          const at = toWorld(room.center[0], room.center[1], lvl.elevation + 0.9);
          return { name: 'fridge', at: [at.x, at.y, at.z], roomId: room.roomId, gain: 0.28 };
        }),
    );
    const fans = fanSpots(d).map(({ at, roomId }): Hum => ({ name: 'ceiling-fan', at: [at.x, at.y, at.z], roomId, gain: 0.16 }));
    return [...kitchens, ...fans];
  }

  /** F-182: tell the sound where the walker is, which doors moved and how far they walked. */
  function hear(dt: number, d: TourData, walking: boolean): void {
    if (!sound) return;
    for (const door of doors.doors) {
      const open = doors.isOpen(door.openingId);
      const was = heardDoors.get(door.openingId);
      heardDoors.set(door.openingId, open);
      if (was === undefined || was === open) continue;
      const node = doorNodes.get(door.openingId);
      if (!node) continue;
      const at = node.object.getWorldPosition(new THREE.Vector3());
      sound.door(open, [at.x, at.y + 1, at.z]);
    }
    const here = walking && !move ? roomAt(level, position) : undefined;
    const street = !here && !move && Boolean(d.site) && level === groundLevel(d);
    const walked = walking && opts.mode === 'free' && !life?.driving() && Number.isFinite(lastHeard[0]) ? Math.hypot(position[0] - lastHeard[0], position[1] - lastHeard[1]) : 0;
    lastHeard[0] = position[0];
    lastHeard[1] = position[1];
    const forward = camera.getWorldDirection(new THREE.Vector3());
    // Inside means in one of the building's rooms, or on its stairs or in its lift.
    const inside = walking && (Boolean(here) || Boolean(move));
    sound.update(
      dt,
      { position: [camera.position.x, camera.position.y, camera.position.z], forward: [forward.x, forward.y, forward.z], roomId: here?.roomId, inside, street: street && walking },
      { walked, floor: floorSound(here?.floor, { stairs: here?.type === 'stair', street }), climbing: walking && (move?.kind === 'stair' || onStairs()) },
    );
  }

  function showSound(): void {
    const on = sound?.on() ?? false;
    for (const button of soundButtons) {
      button.setAttribute('aria-pressed', String(on));
      button.firstChild!.textContent = on ? 'Sound on' : 'Sound off';
    }
  }
  function setSound(on: boolean): void {
    if (!sound) return;
    sound.setOn(on);
    try {
      localStorage.setItem(SOUND_KEY, on ? 'on' : 'off');
    } catch {
      // A browser that keeps nothing still plays sound for this visit.
    }
    showSound();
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
      model.traverse((part) => {
        const mesh = part as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
      });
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

  /** F-257: put the scanned pieces a written room asked for in place of their stand-ins, as each one loads. */
  const showScans = async (loader: GLTFLoader, tree: THREE.Object3D) => {
    const places: THREE.Object3D[] = [];
    tree.traverse((object) => object.userData.real && places.push(object));
    const files = new Map<string, Promise<GLTF | null>>();
    await Promise.all(places.map(async (place) => {
      const src = `/real/${String(place.userData.real)}.glb`;
      const url = opts.objectUrls?.[src];
      if (!url) return;
      if (!files.has(src)) files.set(src, loader.loadAsync(url).catch(() => null));
      const gltf = await files.get(src)!;
      if (!gltf || disposed) return;
      const model = cloneSkinned(gltf.scene);
      // The kit's pieces face +z; the scans stand with their backs to it.
      model.rotation.y = Math.PI;
      model.traverse((part) => {
        if ((part as THREE.Mesh).isMesh) part.castShadow = part.receiveShadow = true;
      });
      for (const child of place.children) if (child.userData.standIn) child.visible = false;
      place.add(model);
    }));
    realism?.touchShadows();
  };

  const loadAll = async () => {
    const loader = new GLTFLoader();
    if (opts.dracoDecoderPath) {
      const draco = new DRACOLoader();
      draco.setDecoderPath(opts.dracoDecoderPath);
      loader.setDRACOLoader(draco);
    }
    const [gltf, response] = await Promise.all([
      opts.glbUrl
        ? loader.loadAsync(opts.glbUrl, (event) => {
            if (event.total > 0) emit('progress', event.loaded / event.total);
          })
        : Promise.resolve({ scene: new THREE.Group(), animations: [] } as unknown as GLTF),
      fetch(opts.collidersUrl),
    ]);
    if (disposed) return;
    if (!response.ok) throw new Error(`Could not load tour data: ${response.status}`);
    const d = (await response.json()) as TourData;
    // F-188: a written scene is built from its code, here, as the server built it to check it.
    if (d.scene) {
      if (!opts.sceneBuild) throw new Error('The scene has no code to build it from.');
      sceneRun = runSceneCode(opts.sceneBuild, d.scene.seed);
      gltf.scene = sceneRun.root as THREE.Group;
    }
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
    }
    // F-200: the area's mains under its roads, whether the area came as its own model or is the tour itself.
    if (d.site?.utilities && d.site.utilities.runs.length) {
      utilitiesView?.dispose();
      utilitiesView = buildUtilities(THREE, d.site.utilities, { to: toWorld, xray: true, exaggerate: 1 });
      // A service chosen before the area was rebuilt stays shown.
      utilitiesView.show(servicePick?.kind === 'area' ? servicePick.ids : 'none');
      scene.add(utilitiesView.group);
    }
    // F-196: the designed parts round the buildings: built from their code here, as the server checked them.
    if (d.dressing && !d.scene && opts.sceneBuild) {
      try {
        dressRun = runSceneCode(opts.sceneBuild, d.dressing.seed);
        // The buildings' own site has the ground; the parts' horizon would only cover it.
        const horizon = dressRun.root.getObjectByName('horizon');
        if (horizon) horizon.removeFromParent();
        dressRun.root.position.copy(toWorld(d.dressing.offset[0], d.dressing.offset[1], 0));
        dressRun.root.traverse((object) => {
          if ((object as THREE.Mesh).isMesh) {
            object.castShadow = true;
            object.receiveShadow = true;
          }
        });
        scene.add(dressRun.root);
        rides = findRides(dressRun.root);
        void showScans(loader, dressRun.root);
        // F-206: furnished rooms take the place of the catalogue furniture, and stop a walker where they stand.
        if (d.dressing.rich) {
          const rooms = d.dressing.rooms;
          if (!rooms) {
            gltf.scene.getObjectByName('furniture')?.removeFromParent();
            d.colliders.furniture = [];
          } else {
            // Only the rooms furnished in code give up their catalogue furniture; one whose code failed keeps it.
            const gone = (name: string) => rooms.some((r) => name.startsWith(`furniture_${r}_`) || name.startsWith(`fixtures_${r}_`) || name.startsWith(`furniture_${r}-`));
            const drop: THREE.Object3D[] = [];
            for (const group of ['furniture', 'fixtures']) gltf.scene.getObjectByName(group)?.traverse((o) => o !== gltf.scene && gone(o.name) && drop.push(o));
            for (const o of drop) o.removeFromParent();
            const inside = (x: number, y: number, poly: [number, number][]) => {
              let c = false;
              for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
                const a = poly[i]!;
                const b = poly[j]!;
                if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
              }
              return c;
            };
            const furnished = d.levels.flatMap((l) => l.rooms).filter((r) => rooms.includes(r.roomId));
            if (d.colliders.furniture) d.colliders.furniture = d.colliders.furniture.filter((b) => !furnished.some((r) => inside(b.x, b.y, r.polygon as [number, number][])));
          }
        }
        const offset = d.dressing.offset;
        const solid: NonNullable<typeof d.colliders.furniture> = [];
        for (const box of dressRun.colliders) {
          const lvl = [...d.levels].reverse().find((l) => box.zMin >= l.elevation - 0.05) ?? d.levels[0]!;
          // Rugs and floors are walked over; lights overhead are walked under.
          if (box.zMax < lvl.elevation + 0.25 || box.zMin > lvl.elevation + 2) continue;
          solid.push({ ...box, x: box.x + offset[0], y: box.y + offset[1], zMin: Math.max(box.zMin, lvl.elevation), levelId: lvl.levelId });
        }
        if (solid.length) d.colliders.furniture = [...(d.colliders.furniture ?? []), ...solid];
      } catch (error) {
        // A part that does not build is left out; the walk goes on.
        dressRun = null;
        emit('error', new Error(`The designed parts could not be shown: ${(error as Error)?.message ?? String(error)}`));
      }
    }
    passed = furnitureInTheWay(d);
    // F-185: cars, people and trains on the streets round the building. A recording keeps them out.
    if (d.site?.streets && (!opts.capture || opts.film) && opts.mode === 'free') {
      life = createCityLife(scene, d.site.streets, { mobile: quality === 'mobile', seed: opts.seed });
      if (life.city.cars.length > 0) {
        for (const button of driveButtons) button.style.display = isTouch ? 'block' : '';
        restack();
      }
    }
    // Outside, the streets reach far further than any room.
    if (d.site) {
      camera.far = 2000;
      camera.updateProjectionMatrix();
    }
    await addObjects(loader, d);
    if (disposed) return;
    realism = addRealism(renderer, scene, gltf.scene, {
      quality,
      stills: Boolean(opts.capture) && opts.mode === 'free',
      ...(opts.fullLook ? { full: true } : {}),
      fans: fanSpots(d).map((fan) => fan.at),
      dust: true,
      lamps: lampSpots(d),
      rooms: d.levels.flatMap((l) => l.rooms.map((r) => ({ polygon: r.polygon.map(([x, y]): [number, number] => [x, -y]), from: l.elevation, to: l.elevation + l.height }))),
      ...(opts.scans ? { scans: opts.scans } : {}),
      ...(opts.skyUrl ? { skyUrl: opts.skyUrl } : {}),
      ...(opts.viewUrl && !d.site ? { viewUrl: opts.viewUrl } : {}),
      ...(d.site ? { inArea: true } : {}),
    });
    if (siteRoot) realism.dress(siteRoot);
    // F-258: what was written for this home takes light and materials like the rest of it.
    if (dressRun) realism.dress(dressRun.root);
    // Out in an area, streets run hundreds of metres: a room's haze would fade them to the sky's colour.
    if (d.site) realism.haze(0.0012);
    // F-176: the weather the project is saved with.
    if (d.mood && MOODS.some((m) => m.id === d.mood)) realism.setMood(d.mood as Mood);
    showHour(hour ?? hourOf(realism.mood()));
    // F-185: after dark the cars' lights are on.
    life?.setNight(['night', 'evening'].includes(realism.mood()));
    if (opts.sounds && !opts.capture) {
      const shown = realism;
      void Promise.resolve(opts.sounds).then((urls) => {
        if (disposed) return;
        if (!urls) {
          for (const button of soundButtons) button.remove();
          return;
        }
        sound = createSoundscape(urls, humsOf(d), soundWanted);
        sound.setMood(shown.mood());
        // An hour already chosen is kept.
        if (hour !== null) {
          darkNow = null;
          setHour(hour);
        }
        showSound();
      });
    }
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
    // F-190: who to call stays in a corner; a link sent to a buyer opens on the welcome screen.
    if (d.listing && !opts.capture && contactLine(contactChip)) contactChip.style.display = 'block';
    if (d.listing && opts.welcome && opts.mode === 'free' && !opts.capture) openWelcome();
    showViews();
    if (!opts.capture) raf = requestAnimationFrame(frame);
    emit('progress', 1);
    // F-262: one service to begin with, the first this home has; the switch changes it.
    const first = opts.services === 'first' ? serviceOptions()[0] : undefined;
    if (first) pickService(first);
    else if (opts.services && opts.services !== 'first') toggleServices(opts.services);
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
        sound: !sound ? 'none' : !sound.on() ? 'off' : sound.running() ? 'playing' : 'waiting',
        city: life ? { ...life.counts(), driving: Boolean(life.driving()), nearestCar: nearestCarAt() } : null,
        rides: rides.map((ride) => ride.name),
        riding: riding?.ride.name ?? null,
        outside: Boolean(outside),
        autoWalk,
        drawn,
        mood: realism?.mood() ?? '',
        hour,
        feet: empty ? 0 : feetNow(),
        view,
        clay,
        style: styler.current(),
        showing: showing ? { phase: showing.phase, roomId: showing.roomId } : null,
        welcome: welcomeOpen,
      };
    },
    setSound,
    say,
    showVoice: (message) => showVoice(message, 4),
    toggleDrive,
    toggleRide: (name) => toggleRide(name === undefined ? undefined : (rideNamed(rides, name) ?? undefined)),
    pick,
    sceneReport() {
      if (!sceneRun) return null;
      const { stats, colliders, spawn, bounds, problems } = sceneRun;
      return { stats, colliders, spawn, bounds, problems };
    },
    sceneShots(width = 960, height = 600) {
      if (!sceneRun || !realism) return [];
      // Framed on what is built, not on the ground it stands on.
      const box = new THREE.Box3();
      const part = new THREE.Box3();
      sceneRun.root.traverse((object) => {
        if ((object as THREE.Mesh).isMesh && !object.userData.walkable) box.union(part.setFromObject(object));
      });
      if (box.isEmpty()) box.setFromObject(sceneRun.root);
      const centre = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const reach = Math.max(size.x, size.z, size.y * 1.5, 10) * 0.62;
      const before = { width: canvas.width, height: canvas.height, aspect: camera.aspect, near: camera.near, far: camera.far };
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.near = 0.3;
      camera.far = Math.max(2000, reach * 10);
      camera.updateProjectionMatrix();
      realism.resize(width, height);
      const shots: string[] = [];
      const views: [THREE.Vector3, THREE.Vector3][] = [
        // From the south-east, high, the whole scene; from the south-west, lower; and where a walk starts.
        [centre.clone().add(new THREE.Vector3(reach * 0.75, reach * 0.55, reach * 0.75)), centre],
        [centre.clone().add(new THREE.Vector3(-reach * 0.8, reach * 0.22, reach * 0.6)), centre.clone().setY(box.min.y + size.y * 0.3)],
        [toWorld(sceneRun.spawn.x, sceneRun.spawn.y, EYE_HEIGHT), toWorld(sceneRun.spawn.x - Math.sin(sceneRun.spawn.yaw) * 10, sceneRun.spawn.y + Math.cos(sceneRun.spawn.yaw) * 10, EYE_HEIGHT)],
      ];
      for (const [eye, target] of views) {
        camera.position.copy(eye);
        camera.lookAt(target);
        realism.clearView(camera, target);
        realism.touchShadows();
        realism.update(0, camera);
        present();
        shots.push(canvas.toDataURL('image/jpeg', 0.86));
      }
      realism.clearView();
      renderer.setSize(before.width, before.height, false);
      camera.aspect = before.aspect;
      camera.near = before.near;
      camera.far = before.far;
      camera.updateProjectionMatrix();
      resize();
      return shots;
    },
    async exportGlb() {
      const parts = sceneRun ? [sceneRun.root] : [root, siteRoot].filter((o): o is THREE.Object3D => o !== null);
      if (parts.length === 0) throw new Error('The walkthrough has not loaded yet.');
      const result = await new GLTFExporter().parseAsync(parts, { binary: true, onlyVisible: true, maxTextureSize: 2048 });
      const bytes = new Uint8Array(result as ArrayBuffer);
      let text = '';
      for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(text);
    },
    view() {
      const forward = camera.getWorldDirection(new THREE.Vector3());
      const target = camera.position.clone().addScaledVector(forward, 5);
      return { eye: camera.position.toArray() as [number, number, number], target: target.toArray() as [number, number, number], fov: camera.fov };
    },
    lookRound(at, size) {
      const origin = data?.site?.origin ?? [0, 0];
      getOut();
      viewRound(toWorld(at[0] - origin[0], at[1] - origin[1], 0), size);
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
    setSpeed,
    moveTo(x, y, nextYaw, nextPitch) {
      position[0] = x;
      position[1] = y;
      if (nextYaw !== undefined) yaw = nextYaw;
      if (nextPitch !== undefined) pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, nextPitch));
    },
    applySwatch,
    photo,
    showServices(show) {
      const reply = toggleServices(show);
      showVoice(reply, 2);
      return reply;
    },
    shootPhoto,
    setView,
    setClay,
    setStyle,
    startShowing,
    stopShowing: () => stopShowing(),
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
      hour(at) {
        if (hour === at) return;
        setHour(at);
        realism?.relight();
      },
      back(roomId) {
        roomView(roomId, 0, 0, 0, true);
      },
      aerial(levelId) {
        aerialView(levelId, 0, 1, 0);
      },
      stand(roomId) {
        const { eye, target } = standIn(roomId);
        return { eye, target };
      },
      film(eye, target, dt, outside) {
        filmView(eye, target, dt, outside);
      },
      lens(fov) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
      },
      async settle() {
        // Two rounds with nothing new to load, or ten seconds.
        for (let i = 0, quiet = 0; i < 100 && quiet < 2; i++) {
          const before = detailShown.size;
          streamDetail(1);
          quiet = detailShown.size === before && [...detailShown.values()].every((entry) => entry.object) ? quiet + 1 : 0;
          await new Promise((done) => setTimeout(done, 100));
        }
      },
      from(eye, target) {
        camera.position.copy(toWorld(...eye));
        camera.lookAt(toWorld(...target));
        realism!.touchShadows();
        streamDetail(0);
        realism!.update(0, camera);
        present();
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
      window.removeEventListener('pointerdown', unlockSound);
      window.removeEventListener('keydown', unlockSound);
      sound?.dispose();
      music.dispose();
      life?.dispose();
      for (const material of clayMade.values()) material.dispose();
      clearTimeout(voiceTimer);
      document.removeEventListener('mousemove', onMouseMove);
      canvas.removeEventListener('mousedown', onCanvasDown);
      canvas.removeEventListener('click', onCanvasClick);
      hud.remove();
      servicesView?.dispose();
      servicesLook?.dispose();
      realism?.dispose();
      if (root) scene.remove(root);
      if (siteRoot) scene.remove(siteRoot);
      renderer.dispose();
    },
  };
}
