import { N8AOPass } from 'n8ao';
import * as THREE from 'three';
import { lookAt } from './day.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { leafy } from './foliage.js';

/**
 * Makes a compiled model look lived in: sunlight with shadows through the windows, soft contact
 * shading, surface textures, a sky and garden, and things that move. It only dresses the picture.
 * Walls, rooms and colliders still come from the compiler, and nothing here is saved to the spec.
 *
 * All motion is driven by `update(dt)`, so a recorded video stays smooth and repeatable.
 */
export interface RealismOptions {
  quality: 'desktop' | 'mobile';
  /** Pictures keep every effect, because a few slow frames cost nothing. */
  stills?: boolean;
  /** Draw everything a graphics card would, even in software: for screenshots and checks of the look. */
  full?: boolean;
  /** Where ceiling fans hang, in world coordinates. A cutaway view has none. */
  fans?: THREE.Vector3[];
  /** Specks of dust drifting around the camera, for walking views. */
  dust?: boolean;
  /**
   * Where ceiling lights are, in world coordinates, one per room. The nearest few shine. A room
   * with a pendant already has its fitting, so `fitting` is false there and only the light is added.
   */
  lamps?: { at: THREE.Vector3; fitting: boolean }[];
  /** Photo-scanned surfaces: texture sets by name, and which material id uses which. */
  scans?: ScanTextures;
  /** A captured daylight sky (a JPEG panorama), to light the scene and be seen in glass. */
  skyUrl?: string;
  /** F-257: a photographed garden all round a home on its own, seen through its windows; the sky in it is marked by its alpha. */
  viewUrl?: string;
  /** F-280: the home stands in an area with its own ground, roads and planting, so no garden is put round it. */
  inArea?: boolean;
  /** F-257: the rooms, in world x and z, so the windows of the one the viewer is in light it. */
  rooms?: { polygon: [number, number][]; from: number; to: number }[];
}

/** Texture files by set, as URLs, and each set's size on the ground in metres. */
export interface ScanTextures {
  sets: Record<string, { size: number; /** The photo gives the surface, and the material keeps its colour. */ tint?: boolean; color: string; normal: string; roughness: string }>;
  materials: Record<string, string>;
}

/** F-176: the weather and time of day the picture shows. It changes the look only, never the design. */
export { clock, DAY, DAY_TIMES, hourOf, isDark, partOfDay } from './day.js';
export type Mood = 'sunny' | 'summer' | 'cloudy' | 'rainy' | 'winter' | 'evening' | 'night';
export const MOODS: readonly { id: Mood; label: string }[] = [
  { id: 'sunny', label: 'Sunny' },
  { id: 'summer', label: 'Summer' },
  { id: 'cloudy', label: 'Cloudy' },
  { id: 'rainy', label: 'Rainy' },
  { id: 'winter', label: 'Winter' },
  { id: 'evening', label: 'Evening' },
  { id: 'night', label: 'Night' },
];

type Rgb = [number, number, number];
export interface MoodLook {
  zenith: Rgb;
  horizon: Rgb;
  /** Share of the sky under cloud, 0 to 1, and the clouds' colour. */
  cloud: number;
  cloudColor: Rgb;
  stars: number;
  sun: number;
  sunPower: number;
  /** Height of the sun, radians above the horizon. */
  elevation: number;
  sky: number;
  ground: number;
  fill: number;
  fog: number;
  /** How much thicker the haze is than on a clear day. */
  haze: number;
  /** Light from the captured surroundings, as a share of a clear day's. */
  bounce: number;
  /** Windows lit from inside, 0 to 1. */
  glow: number;
  fall: 'rain' | 'snow' | null;
  exposure: number;
}

export const LOOKS: Record<Mood, MoodLook> = {
  sunny: { zenith: [0.32, 0.56, 0.86], horizon: [0.86, 0.91, 0.95], cloud: 0, cloudColor: [1, 0.99, 0.97], stars: 0, sun: 0xfff0d8, sunPower: 5.2, elevation: 0.62, sky: 0xf4f8ff, ground: 0xf1e8da, fill: 0.22, fog: 0xdfe8ee, haze: 1, bounce: 1.15, glow: 0, fall: null, exposure: 1.12 },
  summer: { zenith: [0.2, 0.48, 0.9], horizon: [0.9, 0.93, 0.95], cloud: 0, cloudColor: [1, 1, 1], stars: 0, sun: 0xfff6e6, sunPower: 4.3, elevation: 1.0, sky: 0xf6faff, ground: 0xf3ead8, fill: 0.6, fog: 0xe6eef3, haze: 0.7, bounce: 1.05, glow: 0, fall: null, exposure: 1.04 },
  cloudy: { zenith: [0.55, 0.6, 0.66], horizon: [0.78, 0.8, 0.82], cloud: 0.9, cloudColor: [0.83, 0.84, 0.86], stars: 0, sun: 0xe8ecf0, sunPower: 0.9, elevation: 0.72, sky: 0xe4e8ee, ground: 0xc9c6c0, fill: 1.15, fog: 0xc9ced3, haze: 1.6, bounce: 0.85, glow: 0, fall: null, exposure: 1 },
  rainy: { zenith: [0.33, 0.37, 0.43], horizon: [0.55, 0.59, 0.63], cloud: 1, cloudColor: [0.48, 0.51, 0.55], stars: 0, sun: 0xd8e0e8, sunPower: 0.4, elevation: 0.72, sky: 0xc8d2dc, ground: 0x8a8a86, fill: 1.05, fog: 0x8d959c, haze: 2.6, bounce: 0.6, glow: 0.15, fall: 'rain', exposure: 0.92 },
  winter: { zenith: [0.55, 0.68, 0.82], horizon: [0.9, 0.93, 0.96], cloud: 0.55, cloudColor: [0.95, 0.96, 0.98], stars: 0, sun: 0xf2f6ff, sunPower: 2.0, elevation: 0.35, sky: 0xeef4ff, ground: 0xffffff, fill: 0.95, fog: 0xe8eef4, haze: 2, bounce: 1, glow: 0, fall: 'snow', exposure: 1.05 },
  evening: { zenith: [0.24, 0.29, 0.55], horizon: [0.98, 0.62, 0.38], cloud: 0.3, cloudColor: [0.98, 0.7, 0.55], stars: 0, sun: 0xffa060, sunPower: 2.3, elevation: 0.13, sky: 0xffd2b0, ground: 0x6a5a50, fill: 0.45, fog: 0xe8b090, haze: 1.2, bounce: 0.7, glow: 0.45, fall: null, exposure: 0.96 },
  night: { zenith: [0.015, 0.025, 0.07], horizon: [0.085, 0.09, 0.13], cloud: 0.2, cloudColor: [0.12, 0.13, 0.18], stars: 1, sun: 0xbcc4dc, sunPower: 0.32, elevation: 0.6, sky: 0x6b6c80, ground: 0x101010, fill: 0.2, fog: 0x0b0f1a, haze: 1.2, bounce: 0.25, glow: 1, fall: null, exposure: 1 },
};

export interface Realism {
  /** F-176: show the weather and time of day. */
  setMood(mood: Mood): void;
  mood(): Mood;
  /** F-253: show an hour of the day, 0 to 24, in the weather set. Setting the weather goes back to its own light. */
  setHour(hour: number): void;
  /** F-288: the next picture is lit afresh, with nothing left of the light before it. */
  relight(): void;
  /** F-288: how far the lens closes for where the viewer stands: 1 in a room or after dark, less in the sun outside. */
  stop(camera: THREE.Camera): number;
  /** Set the haze for a clear day; the weather thickens or thins it from there. */
  haze(clearDay: number): void;
  update(dt: number, camera: THREE.Camera): void;
  render(camera: THREE.Camera): void;
  resize(width: number, height: number): void;
  /** Give a surface the texture of a material the user just picked. */
  refreshSurface(mesh: THREE.Mesh, materialId: string): void;
  /** Dress more of the scene the same way, such as the district round the building. */
  dress(root: THREE.Object3D): void;
  /** Redraw shadows on the next frame, because something that casts one has moved. */
  touchShadows(): void;
  /** Whether contact shading is on. It turns off by itself on a machine too slow for it. */
  shading(): boolean;
  /** Leave out any tree in view and nearer than what the camera looks at, until the next call. With no arguments, show every tree. */
  clearView(camera?: THREE.PerspectiveCamera, target?: THREE.Vector3): void;
  /** Leave out curtains and fans above this height, for a level seen from above. With no argument, show them all. */
  hideAbove(y?: number): void;
  dispose(): void;
}

type Family = 'plank' | 'tile' | 'grain' | 'weave' | 'plaster' | 'speck';

const SIZE: Record<Family, number> = { plank: 1.6, tile: 1.2, grain: 0.9, weave: 0.18, plaster: 1.5, speck: 0.5 };
const BUMP: Record<Family, number> = { plank: 0.6, tile: 0.9, grain: 0.15, weave: 0.5, plaster: 0.25, speck: 0.1 };
const SLOW_FRAME_SECONDS = 1 / 22;
const SLOW_FRAME_WINDOW = 20;
const SHADOW_REFRESH_SECONDS = 0.5;
const SUN_ELEVATION = 0.72;
/** A building wider or taller than this gets sharp shadows near the viewer instead of blurred ones over all of it. */
const TIGHT_SHADOW_RADIUS = 18;
/**
 * A model this big is a district seen from the air, not a building walked through: its sun stays
 * still and its shadows stay framed over all of it, since one shadow map over a kilometre is coarse,
 * and redrawing it as the sun creeps or the camera moves makes every shadow edge jump.
 */
const SITE_RADIUS = 150;
const TIGHT_SHADOW_EXTENT = 14;
/**
 * In a district walked at street level, sharp shadows cover this far round the viewer (half a block
 * each way) and follow them; from higher than SITE_SHADOW_HIGH the whole district is framed instead.
 */
const SITE_SHADOW_EXTENT = 55;
const SITE_SHADOW_MOVE = 8;
const SITE_SHADOW_HIGH = 60;
const SHADOW_MOVE = 3;
const LAMP_LIGHTS_DESKTOP = 4;
/** F-288: the lens is set for rooms; in full sun outside, a pale wall and the sky would burn out. */
const SUN_STOP = 0.3;
const LAMP_LIGHTS_MOBILE = 2;
/** How far the viewer walks before the light around them is captured again. */
const PROBE_MOVE = 1.2;
/** A second capture a moment later adds light that bounced twice. */
const PROBE_SETTLE_SECONDS = 0.35;
/** Light that has bounced once more counts for less, as paint and floors absorb some of it. */
const BOUNCE = 0.5;
const WINDOW_LIGHTS = 2;
const WINDOW_POWER = 3.2;
/** How bright the garden outside is beside the room it is seen from. */
const LAND_LIGHT = 5;
/** How bright lamps are by day, as a share of their full light. */
const DAY_LAMPS = 0.18;
/** A lamp's light starts this far under its fitting, or it burns a white spot on the ceiling. */
const LAMP_BELOW = 0.5;
const CAPTURED_LIGHT = 0.8;
/** The most a floor of this kind may scatter, so it shows a soft reflection of the windows. */
/** How far paving runs out from the walls, in metres. */
const PAVING = 4;
/** Seen from outside in daylight, glass mostly mirrors the sky, and the rooms behind it look dark. */
const GLASS_INSIDE = { opacity: 0.14, color: 0xbfd9e6 };
const GLASS_OUTSIDE = { opacity: 0.72, color: 0x1e2a33 };
const FLOOR_GLOSS: Partial<Record<Family, number>> = { plank: 0.4, tile: 0.18 };

/** The kind of surface a material id describes, or null for one that should stay plain. */
export function surfaceFamily(id: string): Family | null {
  // Painted walls and boards are smooth: a pattern on them reads as dirt.
  if (/^(paint|skirting)/.test(id)) return null;
  if (id === 'glass' || /^furn-(mirror|metal|black|shade|ceramic|white|book)/.test(id)) return null;
  if (/^furn-stone|worktop/.test(id)) return 'speck';
  if (/rug|carpet|fabric|linen|cushion|throw|textile/.test(id)) return 'weave';
  if (/^furn-|^door/.test(id)) return /oak|walnut|wood|timber|veneer|door/.test(id) ? 'grain' : null;
  if (/oak|walnut|wood|timber|teak|bamboo|laminate|parquet/.test(id)) return 'plank';
  if (/tile|porcelain|marble|granite|vitrified|kota|stone|terrazzo/.test(id)) return 'tile';
  if (/paint|plaster|concrete|cement|screed/.test(id)) return 'plaster';
  return null;
}

/** Graphics drawn by the processor, as on a server with no graphics card. */
function isSoftwareRenderer(renderer: THREE.WebGLRenderer): boolean {
  const gl = renderer.getContext();
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return /swiftshader|llvmpipe|software|microsoft basic/i.test(String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)));
}

/** A small repeatable random source, so every run draws the same textures and garden. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function paint(family: Family, size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const random = seeded(family.length * 97 + family.charCodeAt(0));
  const shade = (level: number, alpha = 1) => `rgba(${level},${level},${level},${alpha})`;
  ctx.fillStyle = shade(246);
  ctx.fillRect(0, 0, size, size);

  if (family === 'plank' || family === 'grain') {
    const rows = family === 'plank' ? 8 : 1;
    const height = size / rows;
    for (let row = 0; row < rows; row++) {
      const base = 234 + Math.floor(random() * 18);
      ctx.fillStyle = shade(base);
      ctx.fillRect(0, row * height, size, height);
      for (let streak = 0; streak < (family === 'plank' ? 26 : 150); streak++) {
        ctx.strokeStyle = shade(base - 12 - Math.floor(random() * 22), 0.12 + random() * 0.2);
        ctx.lineWidth = 0.6 + random() * 1.6;
        const y = row * height + random() * height;
        const wave = 1.5 + random() * 3;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.bezierCurveTo(size / 3, y + wave, (2 * size) / 3, y - wave, size, y);
        ctx.stroke();
      }
      if (family === 'plank') {
        ctx.fillStyle = shade(120, 0.9);
        ctx.fillRect(0, row * height, size, Math.max(1, size / 512));
        const joint = (random() * size) | 0;
        ctx.fillRect(joint, row * height, Math.max(1, size / 512), height);
      }
    }
  } else if (family === 'tile') {
    const count = 2;
    const step = size / count;
    for (let x = 0; x < count; x++) {
      for (let y = 0; y < count; y++) {
        ctx.fillStyle = shade(236 + Math.floor(random() * 16));
        ctx.fillRect(x * step, y * step, step, step);
        for (let vein = 0; vein < 14; vein++) {
          ctx.strokeStyle = shade(205, 0.1 + random() * 0.14);
          ctx.lineWidth = 0.5 + random() * 1.5;
          ctx.beginPath();
          const [startX, startY] = [x * step + random() * step, y * step + random() * step];
          ctx.moveTo(startX, startY);
          ctx.lineTo(startX + (random() - 0.5) * step * 0.7, startY + (random() - 0.5) * step * 0.7);
          ctx.stroke();
        }
      }
    }
    ctx.fillStyle = shade(150);
    const grout = Math.max(2, size / 256);
    for (let line = 0; line < count; line++) {
      ctx.fillRect(line * step, 0, grout, size);
      ctx.fillRect(0, line * step, size, grout);
    }
  } else if (family === 'weave') {
    const step = Math.max(2, size / 64);
    for (let x = 0; x < size; x += step) {
      for (let y = 0; y < size; y += step) {
        const over = ((x + y) / step) % 2 === 0;
        ctx.fillStyle = shade((over ? 240 : 212) + Math.floor(random() * 14));
        ctx.fillRect(x, y, step, step);
      }
    }
  } else {
    // Plaster and stone: soft blotches with fine grain, so a large wall is not one flat colour.
    for (let blotch = 0; blotch < 90; blotch++) {
      const [x, y, radius] = [random() * size, random() * size, size * (0.03 + random() * 0.12)];
      const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
      const level = random() > 0.5 ? 255 : 226;
      gradient.addColorStop(0, shade(level, 0.1));
      gradient.addColorStop(1, shade(level, 0));
      ctx.fillStyle = gradient;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }
    const specks = family === 'speck' ? 5000 : 2500;
    for (let speck = 0; speck < specks; speck++) {
      ctx.fillStyle = shade(random() > 0.5 ? 255 : 196, family === 'speck' ? 0.5 : 0.1);
      ctx.fillRect(random() * size, random() * size, 1.2, 1.2);
    }
  }
  return canvas;
}

function grassTexture(size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const random = seeded(4242);
  ctx.fillStyle = '#4f6f38';
  ctx.fillRect(0, 0, size, size);
  for (let blade = 0; blade < 7000; blade++) {
    const green = 78 + Math.floor(random() * 62);
    ctx.strokeStyle = `rgba(${Math.floor(green * 0.62)},${green},${Math.floor(green * 0.38)},0.65)`;
    ctx.lineWidth = 1;
    const [x, y] = [random() * size, random() * size];
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (random() - 0.5) * 5, y + (random() - 0.5) * 9);
    ctx.stroke();
  }
  return canvas;
}

/** Texture coordinates in metres, projected along each face's main axis, so patterns stay to scale. */
function worldUvs(mesh: THREE.Mesh, upright = false): void {
  const source = mesh.geometry;
  const geometry = source.index ? source.toNonIndexed() : source.clone();
  mesh.updateWorldMatrix(true, false);
  const positions = geometry.getAttribute('position');
  const uv = new Float32Array(positions.count * 2);
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const normal = new THREE.Vector3();
  for (let i = 0; i + 2 < positions.count; i += 3) {
    a.fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld);
    b.fromBufferAttribute(positions, i + 1).applyMatrix4(mesh.matrixWorld);
    c.fromBufferAttribute(positions, i + 2).applyMatrix4(mesh.matrixWorld);
    normal.copy(b).sub(a).cross(c.clone().sub(a));
    const [nx, ny, nz] = [Math.abs(normal.x), Math.abs(normal.y), Math.abs(normal.z)];
    [a, b, c].forEach((point, corner) => {
      const at = (i + corner) * 2;
      if (ny >= nx && ny >= nz) {
        uv[at] = point.x;
        uv[at + 1] = point.z;
      } else if (upright) {
        // F-274: a wall's bricks, tiles and boards lie as they were laid.
        uv[at] = nx >= nz ? point.z : point.x;
        uv[at + 1] = point.y;
      } else if (nx >= nz) {
        uv[at] = point.y;
        uv[at + 1] = point.z;
      } else {
        uv[at] = point.y;
        uv[at + 1] = point.x;
      }
    });
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
  mesh.geometry = geometry;
}

const SKY_VERTEX = `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const SKY_FRAGMENT = `
uniform float uTime; uniform sampler2D uSky; uniform float uUseSky; uniform float uSkyTurn; uniform float uSkyScale; varying vec3 vDir;
uniform vec3 uZenith; uniform vec3 uHorizon; uniform float uCloud; uniform vec3 uCloudColor; uniform float uStars; uniform vec3 uFog;
uniform sampler2D uView; uniform float uUseView; uniform vec3 uLand;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }
// F-284: a picture wrapped round the viewer. Where it meets itself, u jumps from 1 to 0, and a graphics card took the
// smallest copy of the picture for that one column: a dashed line up the sky. The steps are measured the short way round.
vec4 around(sampler2D map, vec2 uv){ vec2 x = dFdx(uv), y = dFdy(uv); x.x -= floor(x.x + 0.5); y.x -= floor(y.x + 0.5); return textureGrad(map, uv, x, y); }
float clouds(vec2 p){ float v = 0.0, a = 0.5; for(int i = 0; i < 4; i++){ v += a*noise(p); p *= 2.03; a *= 0.5; } return v; }
void main(){
  vec3 dir = normalize(vDir);
  float up = clamp(dir.y, 0.0, 1.0);
  vec3 color = mix(uHorizon, uZenith, pow(up, 0.55));
  vec3 drawn = color;
  if (uUseSky < 1.0 && dir.y > 0.01) {
    vec2 uv = dir.xz / (dir.y + 0.18) * 1.6 + vec2(uTime*0.012, uTime*0.004);
    float c = smoothstep(0.5 - 0.48 * uCloud, 0.78 - 0.3 * uCloud, clouds(uv));
    color = mix(color, uCloudColor, c * smoothstep(0.01, 0.22, dir.y) * 0.92);
    if (uStars > 0.0) {
      float star = step(0.9965, hash(floor(dir.xz / (dir.y + 0.35) * 380.0)));
      color += vec3(star * uStars * (1.0 - c) * smoothstep(0.05, 0.3, dir.y));
    }
    drawn = color;
  }
  if (uUseSky > 0.0 && dir.y > -0.02) {
    // The captured sky, turned so its sun sits where the scene's sun is. Its sun is clipped, or
    // one pixel would outshine everything in the light captured round the viewer.
    float c = cos(uSkyTurn), s = sin(uSkyTurn);
    vec3 d = vec3(c*dir.x - s*dir.z, max(dir.y, 0.0), s*dir.x + c*dir.z);
    vec2 uv = vec2(atan(d.z, d.x) * 0.15915494 + 0.5, 0.5 - asin(clamp(d.y, -1.0, 1.0)) * 0.31830989);
    // Part way in the morning and evening, when the time of day is on the slider.
    color = mix(drawn, min(around(uSky, uv).rgb * uSkyScale, vec3(24.0)), uUseSky);
  }
  // At the horizon the sky melts into the haze the ground fades into, so there is no seam between
  // the far ground and the sky, from the street or from the air.
  color = mix(uFog, color, smoothstep(-0.015, 0.09, dir.y));
  if (uUseView > 0.0) {
    float c = cos(uSkyTurn), s = sin(uSkyTurn);
    vec3 d = vec3(c*dir.x - s*dir.z, dir.y, s*dir.x + c*dir.z);
    vec4 view = around(uView, vec2(atan(d.z, d.x) * 0.15915494 + 0.5, 0.5 + asin(clamp(d.y, -1.0, 1.0)) * 0.31830989));
    // Trees and grass are there in every weather, lit as brightly as the hour; the sky behind them changes.
    color = mix(mix(color, view.rgb * 2.6, uUseSky * smoothstep(0.0, 0.1, dir.y)), view.rgb * uLand, smoothstep(0.45, 0.95, view.a));
  }
  gl_FragColor = vec4(color, 1.0);
  #include <colorspace_fragment>
}`;

/** Bend vertices over time from inside the material, so moving things cost almost nothing. */
/**
 * Large soft patches over a surface, in world space: lawn that is lusher here and drier there, so a
 * field of grass does not read as one texture repeated. `warm` tints the light patches towards straw.
 */
function withPatches(material: THREE.MeshStandardMaterial, strength: number, warm: number): void {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = `varying vec3 vPatchWorld;
${shader.vertexShader}`.replace(
      '#include <worldpos_vertex>',
      `#include <worldpos_vertex>
vPatchWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
    );
    shader.fragmentShader = `varying vec3 vPatchWorld;
float patchHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float patchNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(patchHash(i), patchHash(i + vec2(1, 0)), f.x), mix(patchHash(i + vec2(0, 1)), patchHash(i + vec2(1, 1)), f.x), f.y); }
${shader.fragmentShader}`.replace(
      '#include <map_fragment>',
      `#include <map_fragment>
{
  vec2 q = vPatchWorld.xz;
  float n = patchNoise(q * 0.045) * 0.55 + patchNoise(q * 0.17) * 0.3 + patchNoise(q * 0.9) * 0.15;
  float v = (n - 0.5) * ${strength.toFixed(3)};
  diffuseColor.rgb *= 1.0 + v;
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.18, 1.08, 0.72), clamp(v * ${warm.toFixed(3)}, 0.0, 1.0));
}`,
    );
  };
  material.customProgramCacheKey = () => `patches-${strength}-${warm}`;
}

/**
 * After dark, rooms behind a facade's glass are lit, some and not others, as in a real street: the
 * glass is split into windows a storey high and a bay wide, and each is on or off, warm or cool, by
 * a hash of where it is. `lit` is how bright, 0 by day.
 */
function withLitWindows(material: THREE.MeshStandardMaterial, lit: { value: number }): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uLit = lit;
    shader.vertexShader = `varying vec3 vLitWorld; varying vec3 vLitNormal;
${shader.vertexShader}`.replace(
      '#include <project_vertex>',
      `#include <project_vertex>
vLitWorld = (modelMatrix * vec4(transformed, 1.0)).xyz; vLitNormal = normalize(mat3(modelMatrix) * objectNormal);`,
    );
    shader.fragmentShader = `uniform float uLit; varying vec3 vLitWorld; varying vec3 vLitNormal;
float litHash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
${shader.fragmentShader}`.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
if (uLit > 0.0) {
  vec3 an = abs(vLitNormal);
  float across = (an.x > an.z ? vLitWorld.z : vLitWorld.x) / 1.8;
  float storey = vLitWorld.y / 3.2;
  vec2 cell = floor(vec2(across, storey));
  vec2 f = fract(vec2(across, storey));
  float on = step(0.5, litHash(cell)) * step(an.y, 0.7);
  float pane = smoothstep(0.02, 0.09, f.x) * smoothstep(0.98, 0.91, f.x) * smoothstep(0.06, 0.16, f.y) * smoothstep(0.96, 0.86, f.y);
  vec3 warm = mix(vec3(1.0, 0.66, 0.36), vec3(1.0, 0.92, 0.78), litHash(cell + 7.3));
  totalEmissiveRadiance += warm * on * pane * (0.72 + 0.28 * f.y) * (0.45 + 0.8 * litHash(cell + 3.1)) * uLit;
}`,
    );
  };
  material.customProgramCacheKey = () => 'lit-windows';
}

/** Leaves stir a few centimetres in the breeze, each cluster on its own beat. `unit` is metres per unit of the leaves' geometry. */
const leafRustle = (unit: number) => {
  const f = (v: number) => v.toFixed(5);
  return `transformed += vec3(sin(uTime * 1.9 + position.x * ${f(3.1 * unit)} + position.z * ${f(2.3 * unit)}), 0.5 * sin(uTime * 2.3 + position.y * ${f(2.9 * unit)}), cos(uTime * 1.6 + position.z * ${f(3.3 * unit)})) * ${f(0.035 / unit)};`;
};

function withMotion(material: THREE.Material, time: { value: number }, code: string): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = time;
    shader.vertexShader = `uniform float uTime;\n${shader.vertexShader}`.replace('#include <begin_vertex>', `#include <begin_vertex>\n${code}`);
  };
}

/** Where the captured sky's sun is, as `atan2(z, x)` in the scene, and how bright to show it. */
const SKY_SUN_AZIMUTH = 0.597;
const SKY_SCALE = 2;

function buildSky(time: { value: number }): THREE.Mesh {
  // With the depth test on and drawn last, it only fills what nothing else covers.
  const uniforms = {
    uTime: time,
    uSky: { value: null as THREE.Texture | null },
    uUseSky: { value: 0 },
    uView: { value: null }, uUseView: { value: 0 }, uLand: { value: new THREE.Color(...LOOKS.sunny.horizon).multiplyScalar(LAND_LIGHT) }, uSkyTurn: { value: 0 },
    uSkyScale: { value: SKY_SCALE },
    uZenith: { value: new THREE.Vector3(...LOOKS.sunny.zenith) },
    uHorizon: { value: new THREE.Vector3(...LOOKS.sunny.horizon) },
    uCloud: { value: 0 },
    uCloudColor: { value: new THREE.Vector3(...LOOKS.sunny.cloudColor) },
    uStars: { value: 0 },
    uFog: { value: new THREE.Color(0xdfe8ee) },
  };
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(180, 32, 16),
    new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, fog: false, uniforms, vertexShader: SKY_VERTEX, fragmentShader: SKY_FRAGMENT }),
  );
  sky.name = 'realism-sky';
  sky.frustumCulled = false;
  return sky;
}

function buildGarden(box: THREE.Box3, time: { value: number }, textureSize: number, owned: { dispose(): void }[], viewed: boolean): THREE.Group {
  const garden = new THREE.Group();
  garden.name = 'realism-garden';
  const texture = new THREE.CanvasTexture(grassTexture(textureSize));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(120, 120);
  texture.anisotropy = 4;
  // With a photographed garden all round, the ground near the house fades into the photo.
  const span = box.getSize(new THREE.Vector3());
  const near = Math.max(span.x, span.z) / 2 + 6;
  const ground = viewed ? new THREE.RingGeometry(0.01, near + 12, 48, 12) : new THREE.CircleGeometry(190, 48);
  const grass = new THREE.Mesh(ground, new THREE.MeshStandardMaterial({ map: texture, roughness: 1, ...(viewed ? { transparent: true, vertexColors: true } : {}) }));
  grass.name = 'garden-grass';
  if (viewed) {
    const at = ground.getAttribute('position');
    const colors = new Float32Array(at.count * 4).fill(1);
    for (let i = 0; i < at.count; i++) colors[i * 4 + 3] = 1 - THREE.MathUtils.smoothstep(Math.hypot(at.getX(i), at.getY(i)), near, near + 12);
    ground.setAttribute('color', new THREE.BufferAttribute(colors, 4));
    const middle = box.getCenter(new THREE.Vector3());
    grass.position.set(middle.x, 0, middle.z);
  }
  grass.rotation.x = -Math.PI / 2;
  grass.position.y = box.min.y - 0.09;
  grass.receiveShadow = true;
  garden.add(grass);

  // Paving round the building, so grass does not run up to the walls.
  const size0 = box.getSize(new THREE.Vector3());
  const paving = new THREE.Mesh(
    new THREE.PlaneGeometry(size0.x + 2 * PAVING, size0.z + 2 * PAVING),
    new THREE.MeshStandardMaterial({ color: 0x9a968e, roughness: 0.85 }),
  );
  paving.name = 'garden-paving';
  paving.rotation.x = -Math.PI / 2;
  const middle = box.getCenter(new THREE.Vector3());
  paving.position.set(middle.x, box.min.y - 0.08, middle.z);
  paving.receiveShadow = true;
  garden.add(paving);
  owned.push(paving.geometry, paving.material as THREE.Material);

  const random = seeded(77);
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const reach = Math.max(size.x, size.z) / 2;
  const trunk = new THREE.CylinderGeometry(0.1, 0.17, 2.4, 7).translate(0, 1.2, 0);
  const crown = new THREE.IcosahedronGeometry(1.6, 12).translate(0, 3.6, 0);
  const positions = crown.getAttribute('position');
  for (let i = 0; i < positions.count; i++) {
    const [x, y, z] = [positions.getX(i), positions.getY(i), positions.getZ(i)];
    const wobble = 0.82 + 0.13 * Math.sin(x * 2.3 + y * 1.1) + 0.11 * Math.sin(z * 2.9 - y * 1.7) + 0.06 * Math.sin(x * 7.1 + z * 6.3 + y * 5.3);
    positions.setXYZ(i, x * wobble, 3.6 + (y - 3.6) * wobble * 0.92, z * wobble);
  }
  // Merge the seams an icosahedron is built with, so that lighting runs smoothly over the crown.
  const merged = mergeVertices(crown.clone().deleteAttribute('normal').deleteAttribute('uv'), 1e-3);
  merged.computeVertexNormals();
  const trunkMaterial = new THREE.MeshStandardMaterial({ color: 0x5a4332, roughness: 1 });
  const crownMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 });
  const sway = 'transformed.x += sin(uTime*1.1 + instanceMatrix[3][0]) * 0.022 * position.y * position.y * 0.3; transformed.z += cos(uTime*0.8 + instanceMatrix[3][2]) * 0.016 * position.y * position.y * 0.3;';
  withMotion(crownMaterial, time, sway);
  withMotion(trunkMaterial, time, sway);
  const COUNT = 20;
  const trunks = new THREE.InstancedMesh(trunk, trunkMaterial, COUNT);
  const crowns = new THREE.InstancedMesh(merged, crownMaterial, COUNT);
  const matrix = new THREE.Matrix4();
  const color = new THREE.Color();
  for (let i = 0; i < COUNT; i++) {
    const angle = (i / COUNT) * Math.PI * 2 + random() * 0.25;
    const distance = reach + 5 + random() * 15;
    const scale = 0.9 + random() * 1.1;
    matrix.makeScale(scale, scale * (0.9 + random() * 0.4), scale);
    matrix.setPosition(center.x + Math.cos(angle) * distance, box.min.y - 0.09, center.z + Math.sin(angle) * distance);
    trunks.setMatrixAt(i, matrix);
    crowns.setMatrixAt(i, matrix);
    crowns.setColorAt(i, color.setHSL(0.26 + random() * 0.06, 0.42, 0.13 + random() * 0.06));
  }
  garden.add(trunks, crowns);
  // The photo has trees of its own.
  if (viewed) trunks.visible = crowns.visible = false;
  const leaves = leafy(crowns, 9);
  if (leaves) {
    crownMaterial.color.setScalar(0.5);
    withMotion(leaves.material as THREE.Material, time, sway);
    (leaves.material as THREE.Material).customProgramCacheKey = () => 'garden-sway';
    owned.push(leaves.geometry, leaves.material as THREE.Material);
  }
  garden.userData.trees = { trunks, crowns, matrices: Array.from({ length: COUNT }, (_, i) => { const m = new THREE.Matrix4(); trunks.getMatrixAt(i, m); return m; }) };
  crown.dispose();
  owned.push(texture, trunk, merged, trunkMaterial, crownMaterial);
  return garden;
}

/** Curtains stirring at each large window, on the side facing into the building. */
function buildCurtains(windows: THREE.Mesh[], center: THREE.Vector3, time: { value: number }, owned: { dispose(): void }[]): THREE.Group {
  const group = new THREE.Group();
  group.name = 'realism-curtains';
  const fabric = new THREE.MeshStandardMaterial({ color: 0xeee6d6, roughness: 0.95, side: THREE.DoubleSide });
  const rod = new THREE.MeshStandardMaterial({ color: 0x4a3b2e, roughness: 0.5, metalness: 0.4 });
  withMotion(fabric, time, 'transformed.z += sin(uTime*0.9 + position.x*4.0 + position.y*1.3) * 0.028 * (1.0 - uv.y) + sin(uTime*1.7 + position.x*9.0) * 0.008 * (1.0 - uv.y);');
  owned.push(fabric, rod);
  for (const glass of windows) {
    const bounds = (glass.geometry.boundingBox ??= (glass.geometry.computeBoundingBox(), glass.geometry.boundingBox!));
    const width = bounds.max.x - bounds.min.x;
    const height = bounds.max.y - bounds.min.y;
    if (width < 0.9) continue;
    const frame = new THREE.Group();
    glass.updateWorldMatrix(true, false);
    frame.applyMatrix4(glass.matrixWorld);
    const facing = new THREE.Vector3(0, 0, 1).transformDirection(glass.matrixWorld);
    const toCenter = center.clone().sub(new THREE.Vector3().setFromMatrixPosition(glass.matrixWorld));
    toCenter.y = 0;
    const inward = facing.dot(toCenter) >= 0 ? 1 : -1;
    const depth = inward * 0.2;
    const drop = height + 0.3;
    const panel = Math.max(0.28, width * 0.22);
    for (const [left, right] of [[-0.1, panel - 0.1], [width - panel + 0.1, width + 0.1]] as const) {
      const geometry = new THREE.PlaneGeometry(right - left, drop, 56, 6);
      const positions = geometry.getAttribute('position');
      for (let i = 0; i < positions.count; i++) {
        positions.setZ(i, Math.sin((positions.getX(i) / (right - left)) * Math.PI * 7) * 0.03);
      }
      geometry.computeVertexNormals();
      const curtain = new THREE.Mesh(geometry, fabric);
      curtain.position.set((left + right) / 2, height + 0.15 - drop / 2, depth);
      frame.add(curtain);
      owned.push(geometry);
    }
    const bar = new THREE.CylinderGeometry(0.012, 0.012, width + 0.3, 8).rotateZ(Math.PI / 2);
    const rail = new THREE.Mesh(bar, rod);
    rail.position.set(width / 2, height + 0.15, depth);
    frame.add(rail);
    owned.push(bar);
    group.add(frame);
  }
  return group;
}

function buildFan(owned: { dispose(): void }[]): { node: THREE.Group; blades: THREE.Group } {
  const node = new THREE.Group();
  const body = new THREE.MeshStandardMaterial({ color: 0xe9e6df, roughness: 0.45, metalness: 0.1 });
  const stem = new THREE.CylinderGeometry(0.012, 0.012, 0.28, 8).translate(0, 0.14, 0);
  const hub = new THREE.CylinderGeometry(0.085, 0.1, 0.09, 16);
  const blade = new THREE.BoxGeometry(0.56, 0.008, 0.11).translate(0.36, 0, 0);
  node.add(new THREE.Mesh(stem, body));
  const blades = new THREE.Group();
  blades.add(new THREE.Mesh(hub, body));
  for (let i = 0; i < 3; i++) {
    const wing = new THREE.Mesh(blade, body);
    wing.rotation.set(0.1, (i * Math.PI * 2) / 3, 0);
    blades.add(wing);
  }
  node.add(blades);
  owned.push(body, stem, hub, blade);
  return { node, blades };
}

/** Choose the sun's side from the windows, so that sunlight actually falls into the rooms. */
function insidePolygon(x: number, y: number, polygon: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [ax, ay] = polygon[i]!;
    const [bx, by] = polygon[j]!;
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

function pickSunAzimuth(windows: THREE.Mesh[], center: THREE.Vector3): number {
  let best = 0.8;
  let bestScore = -1;
  for (let step = 0; step < 16; step++) {
    const azimuth = (step / 16) * Math.PI * 2 + 0.2;
    const toSun = new THREE.Vector3(Math.cos(azimuth), 0, Math.sin(azimuth));
    let score = 0;
    for (const glass of windows) {
      const outward = new THREE.Vector3().setFromMatrixPosition(glass.matrixWorld).sub(center).setY(0).normalize();
      const normal = new THREE.Vector3(0, 0, 1).transformDirection(glass.matrixWorld).setY(0).normalize();
      const facing = normal.dot(outward) >= 0 ? normal : normal.negate();
      // Sun at a slant reaches further into a room than sun from straight ahead.
      const angle = facing.dot(toSun);
      if (angle > 0.3) score += angle * (1.15 - angle);
    }
    if (score > bestScore + 1e-6) {
      bestScore = score;
      best = azimuth;
    }
  }
  return best;
}

/** F-281: what a written scene lights up after dark, such as a floodlit wall or a pool: its own glow by day, and how much more at night. */
export function nightLights() {
  const lit = new Map<THREE.MeshStandardMaterial, { day: number; night: number }>();
  let now = 0;
  return {
    add(material: THREE.MeshStandardMaterial): void {
      const night = material.userData.night as unknown;
      if (typeof night !== 'number' || !(night > 0) || !material.emissive || lit.has(material)) return;
      const unlit = material.emissive.getHex() === 0;
      // A wall under lamps shows its own colour and texture, warmed.
      if (unlit) {
        material.emissive.copy(material.color).multiply(new THREE.Color(1, 0.86, 0.68));
        if (material.map && !material.emissiveMap) {
          material.emissiveMap = material.map;
          material.needsUpdate = true;
        }
      }
      const its = { day: unlit ? 0 : material.emissiveIntensity, night: Math.min(4, night) };
      lit.set(material, its);
      // F-286: as the hour is now; left at three.js's own 1, a wall glowed at noon until the hour changed.
      material.emissiveIntensity = its.day + its.night * now;
    },
    /** `dark` is 0 by day and 1 at night. */
    shine(dark: number): void {
      now = dark;
      for (const [material, { day, night }] of lit) material.emissiveIntensity = day + night * dark;
    },
  };
}

export function addRealism(renderer: THREE.WebGLRenderer, scene: THREE.Scene, root: THREE.Object3D, opts: RealismOptions): Realism {
  const owned: { dispose(): void }[] = [];
  const time = { value: 0 };
  const software = isSoftwareRenderer(renderer) && !opts.full;
  // With no graphics card, moving pictures would crawl at about 2 frames a second with sun and shadows.
  const lite = software && !opts.stills;
  const desktop = opts.quality === 'desktop' && !software;
  const textureSize = opts.quality === 'desktop' ? 1024 : 512;

  // This curve keeps a white wall white, where a film curve would turn it grey.
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = !lite;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;

  root.updateWorldMatrix(true, true);
  const box = new THREE.Box3().setFromObject(root);
  const center = box.getCenter(new THREE.Vector3());
  const radius = box.getSize(new THREE.Vector3()).length() / 2;
  const site = radius > SITE_RADIUS;

  const textures = new Map<Family, THREE.CanvasTexture>();
  const textureOf = (family: Family) => {
    let texture = textures.get(family);
    if (!texture) {
      texture = new THREE.CanvasTexture(paint(family, textureSize));
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      texture.repeat.setScalar(1 / SIZE[family]);
      texture.anisotropy = software ? 1 : desktop ? 8 : 2;
      textures.set(family, texture);
      owned.push(texture);
    }
    return texture;
  };
  const loader = new THREE.TextureLoader();
  const scans = new Map<string, { map: THREE.Texture; normalMap: THREE.Texture | null; roughnessMap: THREE.Texture }>();
  const scanned = (id: string) => Boolean(opts.scans?.materials[id] && opts.scans.sets[opts.scans.materials[id]!]);
  /** A photo-scanned set, loaded once and repeated at its size on the ground. */
  const scanOf = (id: string) => {
    const name = opts.scans?.materials[id];
    const set = name ? opts.scans!.sets[name] : undefined;
    if (!name || !set) return null;
    let found = scans.get(name);
    if (!found) {
      const load = (url: string, color: boolean) => {
        const texture = loader.load(url);
        texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
        texture.repeat.setScalar(1 / set.size);
        texture.anisotropy = software ? 1 : desktop ? 8 : 2;
        if (color) texture.colorSpace = THREE.SRGBColorSpace;
        owned.push(texture);
        return texture;
      };
      // With no graphics card, the bumps cost more than they show.
      found = { map: load(set.color, true), normalMap: software ? null : load(set.normal, false), roughnessMap: load(set.roughness, false) };
      scans.set(name, found);
    }
    return found;
  };
  const dress = (material: THREE.MeshStandardMaterial, id: string) => {
    const scan = scanOf(id);
    const name = opts.scans?.materials[id];
    if (scan) {
      // The photo carries the colour; the material's own colour would darken it twice.
      if (!opts.scans!.sets[name!]!.tint) material.color.set(0xffffff);
      material.map = scan.map;
      material.normalMap = scan.normalMap;
      material.roughnessMap = scan.roughnessMap;
      material.roughness = 1;
      material.bumpMap = null;
      if (name === 'grass') {
        // Grass scatters light every way: no glints from its bumps, and little of the sky reflected.
        material.normalScale.setScalar(0.35);
        material.envMapIntensity = 0.45;
        withPatches(material, 0.55, 2.2);
      } else if (name === 'asphalt' || name === 'paving' || name === 'gravel') withPatches(material, 0.22, 0);
      material.needsUpdate = true;
      return;
    }
    const family = surfaceFamily(id);
    const gloss = family ? FLOOR_GLOSS[family] : undefined;
    if (gloss !== undefined && !lite) material.roughness = Math.min(material.roughness, gloss);
    material.map = family ? textureOf(family) : null;
    material.bumpMap = family && !software ? material.map : null;
    material.bumpScale = family ? BUMP[family] : 1;
    material.needsUpdate = true;
  };

  const windows: THREE.Mesh[] = [];
  const glasses = new Set<THREE.MeshStandardMaterial>();
  const dressed = new Set<THREE.Material>();
  const darkened = new Set<THREE.Material>();
  const poolSpots: THREE.Vector3[] = [];
  let pools: THREE.InstancedMesh | null = null;
  let poolsOn = false;
  const poolMaterial = (() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const g = canvas.getContext('2d')!;
    const fill = g.createRadialGradient(32, 32, 1, 32, 32, 32);
    fill.addColorStop(0, 'rgba(255,224,180,0.32)');
    fill.addColorStop(0.4, 'rgba(255,218,170,0.12)');
    fill.addColorStop(1, 'rgba(255,200,130,0)');
    g.fillStyle = fill;
    g.fillRect(0, 0, 64, 64);
    const texture = new THREE.CanvasTexture(canvas);
    owned.push(texture);
    const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    owned.push(material);
    return material;
  })();
  /** One pool of light under each street lamp, shown after dark. */
  const placePools = () => {
    if (pools) {
      scene.remove(pools);
      pools.geometry.dispose();
      pools.dispose();
    }
    pools = null;
    if (poolSpots.length === 0) return;
    pools = new THREE.InstancedMesh(new THREE.PlaneGeometry(11, 11).rotateX(-Math.PI / 2), poolMaterial, poolSpots.length);
    pools.name = 'realism-lamp-pools';
    pools.frustumCulled = false;
    pools.renderOrder = 2;
    const m = new THREE.Matrix4();
    poolSpots.forEach((spot, i) => pools!.setMatrixAt(i, m.makeTranslation(spot.x, spot.y, spot.z)));
    pools.visible = poolsOn;
    scene.add(pools);
  };
  const nights = nightLights();
  const litWindows = { value: 0 };
  let leafSeed = 0;
  /** F-258: the lamps of rooms written in code, and how strong each was made: dim by day like the home's own. */
  const writtenLamps = new Map<THREE.Light, number>();
  const dressTree = (tree: THREE.Object3D) => tree.traverse((object) => {
    if ((object as THREE.PointLight).isPointLight || (object as THREE.SpotLight).isSpotLight) writtenLamps.set(object as THREE.Light, (object as THREE.Light).intensity);
    const mesh = object as THREE.Mesh;
    // A street lamp of a written scene: where its light falls, after dark.
    const head = object.userData.lampHead as [number, number, number] | undefined;
    if (head && !object.userData.pooled) {
      object.userData.pooled = true;
      object.updateWorldMatrix(true, false);
      const base = new THREE.Vector3().setFromMatrixPosition(object.matrixWorld);
      poolSpots.push(new THREE.Vector3(...head).applyMatrix4(object.matrixWorld).setY(base.y + 0.04));
    }
    if (!mesh.isMesh) return;
    const material = mesh.material as THREE.MeshStandardMaterial;
    const id = material.name;
    // Leaves are drawn as they are made.
    if (id === 'foliage-leaves') return;
    if (id === 'foliage' && !mesh.userData.leafy) {
      mesh.updateWorldMatrix(true, false);
      if (leafy(mesh, 11 + leafSeed++)) {
        const leaves = mesh.children.at(-1) as THREE.Mesh;
        const unit = leaves.userData.scale as number;
        withMotion(leaves.material as THREE.Material, time, leafRustle(unit));
        (leaves.material as THREE.Material).customProgramCacheKey = () => `rustle-${unit.toFixed(4)}`;
        // The ball stays, as the shade deep inside the crown.
        if (!darkened.has(material)) {
          darkened.add(material);
          material.color.multiplyScalar(0.5);
          material.roughness = 1;
        }
      }
    }
    if (id === 'glass') {
      windows.push(mesh);
      glasses.add(material);
      if (!material.userData.litWindows) {
        material.userData.litWindows = true;
        withLitWindows(material, litWindows);
      }
      material.transparent = true;
      material.opacity = GLASS_INSIDE.opacity;
      material.color.set(GLASS_INSIDE.color);
      material.roughness = 0.04;
      material.depthWrite = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      return;
    }
    if (id === 'glass-balustrade') {
      material.transparent = true;
      material.opacity = 0.28;
      material.roughness = 0.04;
      material.depthWrite = false;
      mesh.castShadow = false;
      return;
    }
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (id === 'glass-curtain' && !material.userData.litWindows) {
      material.userData.litWindows = true;
      withLitWindows(material, litWindows);
    }
    if (!material.userData.drawn && (surfaceFamily(id) || scanned(id))) worldUvs(mesh, !/^(furn-|door)/.test(id));
    if (dressed.has(material)) return;
    dressed.add(material);
    // In a town the outside walls and the streets are lit by the lamps along them.
    if (opts.inArea && /facade|asphalt|paving/.test(id)) material.userData.night ??= /facade/.test(id) ? 0.2 : /asphalt/.test(id) ? 0.45 : 0.25;
    nights.add(material);
    // F-258: a material a room's own code made, with pictures of its own, is already dressed.
    if (material.userData.finish || material.userData.drawn || (!id && (material.map || material.roughnessMap))) return;
    if (id === 'furn-shade') {
      material.emissive = new THREE.Color(0xffd9a0);
      material.emissiveIntensity = 0.7;
    }
    if (id === 'furn-mirror') {
      material.metalness = 1;
      material.roughness = 0.06;
    }
    dress(material, id);
  });
  dressTree(root);
  placePools();

  // Daylight. On a graphics card, the light round the viewer is captured from the model itself:
  // the bright window, the sunlit floor and the walls each light the room, so a corner far from
  // the window is darker than one beside it, and floors and glass reflect what is really there.
  // Until the first capture, a plain room stands in for it.
  const environmentSource = new RoomEnvironment();
  const pmrem = lite ? null : new THREE.PMREMGenerator(renderer);
  if (pmrem) {
    const environment = pmrem.fromScene(environmentSource, 0.04);
    scene.environment = environment.texture;
    scene.environmentIntensity = 0.3;
    owned.push(environment, pmrem);
  }
  scene.fog = new THREE.FogExp2(0xdfe8ee, 0.0045);

  // Daylight bounces off pale floors, so light from below is nearly white. That is what lights a ceiling.
  // With captured light, little of this is needed: too much of it is what makes a room look flat.
  const hemisphere = new THREE.HemisphereLight(0xf4f8ff, 0xf1e8da, lite ? 2.5 : 0.55);
  const sun = new THREE.DirectionalLight(0xfff0d8, lite ? 0.9 : 3.4);
  const sunAzimuth = pickSunAzimuth(windows, center);
  // In a tall building, one shadow map over all of it is too coarse to see. Shadows then cover
  // the floor around the viewer, and follow them, unless the viewer stands outside.
  const tight = radius > TIGHT_SHADOW_RADIUS;
  const shadowFocus = center.clone();
  let shadowExtent = radius * 1.15;
  let azimuthNow = sunAzimuth;
  /** Where the sun stands for the hour shown; it creeps a little round this. */
  let sunBase = sunAzimuth;
  let sunElevation = SUN_ELEVATION;
  const placeSun = (azimuth: number) => {
    azimuthNow = azimuth;
    const reach = Math.max(shadowExtent, 10) * 3;
    sun.position.set(shadowFocus.x + Math.cos(azimuth) * Math.cos(sunElevation) * reach, shadowFocus.y + Math.sin(sunElevation) * reach, shadowFocus.z + Math.sin(azimuth) * Math.cos(sunElevation) * reach);
    sun.target.position.copy(shadowFocus);
  };
  const frameShadows = (focus: THREE.Vector3, extent: number) => {
    shadowFocus.copy(focus);
    shadowExtent = extent;
    sun.shadow.camera.left = sun.shadow.camera.bottom = -extent;
    sun.shadow.camera.right = sun.shadow.camera.top = extent;
    sun.shadow.camera.far = Math.max(extent, 10) * 6;
    sun.shadow.camera.updateProjectionMatrix();
    placeSun(azimuthNow);
  };
  placeSun(sunAzimuth);
  sun.castShadow = !lite;
  sun.shadow.mapSize.setScalar((desktop ? 2048 : 1024) * (site ? 2 : 1));
  sun.shadow.camera.left = sun.shadow.camera.bottom = -radius * 1.15;
  sun.shadow.camera.right = sun.shadow.camera.top = radius * 1.15;
  sun.shadow.camera.near = 0.5;
  sun.shadow.camera.far = radius * 6;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  sun.shadow.radius = 3;
  const lights = new THREE.Group();
  lights.name = 'realism-lights';
  lights.add(hemisphere, sun, sun.target);
  scene.add(lights);

  // Ceiling lights: a glowing fitting in every room, and warm light from the few nearest the viewer.
  // A fixed number of lights keeps the shaders from being rebuilt as the viewer walks.
  const lampSpots = (opts.lamps ?? []).map((lamp) => lamp.at);
  const fitted = (opts.lamps ?? []).filter((lamp) => lamp.fitting).map((lamp) => lamp.at);
  const lampLights: THREE.PointLight[] = [];
  let lampFittings: THREE.InstancedMesh | null = null;
  if (fitted.length > 0) {
    const geometry = new THREE.CylinderGeometry(0.16, 0.16, 0.025, 24);
    const material = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: new THREE.Color(0xfff1d8), emissiveIntensity: 1.2, roughness: 0.4 });
    lampFittings = new THREE.InstancedMesh(geometry, material, fitted.length);
    lampFittings.name = 'realism-lamps';
    const matrix = new THREE.Matrix4();
    fitted.forEach((spot, i) => lampFittings!.setMatrixAt(i, matrix.makeTranslation(spot.x, spot.y, spot.z)));
    lampFittings.castShadow = false;
    scene.add(lampFittings);
    owned.push(geometry, material);
  }
  if (lampSpots.length > 0) {
    // Drawn by the processor, each light costs every pixel, so there the fittings glow but cast no light.
    const count = lite ? 0 : Math.min(lampSpots.length, desktop ? LAMP_LIGHTS_DESKTOP : LAMP_LIGHTS_MOBILE);
    for (let i = 0; i < count; i++) {
      const light = new THREE.PointLight(0xffe9cc, lite ? 3 : 2.2, 6, 2);
      light.castShadow = false;
      lampLights.push(light);
      lights.add(light);
    }
  }
  const roomOf = (x: number, y: number, z: number) => (opts.rooms ?? []).findIndex((r) => y > r.from - 0.1 && y < r.to && insidePolygon(x, z, r.polygon));
  const lampRooms = lampSpots.map((spot) => roomOf(spot.x, spot.y - 0.2, spot.z));
  const lastLampCamera = new THREE.Vector3(Infinity, Infinity, Infinity);
  const placeLamps = (camera: THREE.Camera) => {
    if (lampLights.length === 0 || camera.position.distanceToSquared(lastLampCamera) < 0.25) return;
    lastLampCamera.copy(camera.position);
    // F-288: the viewer's own room first: from the corner of a large one, a lamp behind the wall can be nearer than its own.
    const here = roomOf(camera.position.x, camera.position.y, camera.position.z);
    // Only lights on the viewer's storey count: a lamp through a floor would light nothing seen.
    const nearest = lampSpots
      .map((spot, i) => ({ i, d: spot.distanceToSquared(camera.position) - (here >= 0 && lampRooms[i] === here ? 1e4 : 0) + (spot.y < camera.position.y || spot.y - camera.position.y > 2.5 ? 1e4 : 0) }))
      .sort((a, b) => a.d - b.d || a.i - b.i);
    lampLights.forEach((light, k) => {
      const spot = lampSpots[nearest[k]!.i]!;
      light.position.set(spot.x, spot.y - LAMP_BELOW, spot.z);
    });
  };
  // F-257: daylight comes in at the windows and fades across the room. Captured light is the same everywhere in a
  // room, so each large window of the viewer's room is a soft light of its own. The number is fixed, as for lamps.
  const skylights: THREE.RectAreaLight[] = [];
  const windowSpots: { at: THREE.Vector3; inward: THREE.Vector3; width: number; height: number; room: number }[] = [];
  if (desktop && !site && opts.rooms) {
    RectAreaLightUniformsLib.init();
    for (const glass of windows) {
      const bounds = (glass.geometry.boundingBox ??= (glass.geometry.computeBoundingBox(), glass.geometry.boundingBox!));
      const at = bounds.getCenter(new THREE.Vector3()).applyMatrix4(glass.matrixWorld);
      const normal = new THREE.Vector3(0, 0, 1).transformDirection(glass.matrixWorld);
      for (const inward of [normal, normal.clone().negate()]) {
        const inside = at.clone().addScaledVector(inward, 0.45);
        const room = roomOf(inside.x, inside.y, inside.z);
        if (room >= 0) windowSpots.push({ at: at.clone().addScaledVector(inward, 0.14), inward, width: bounds.max.x - bounds.min.x, height: bounds.max.y - bounds.min.y, room });
      }
    }
    for (let i = 0; i < Math.min(WINDOW_LIGHTS, windowSpots.length); i++) {
      const light = new THREE.RectAreaLight(0xffffff, 0, 1, 1);
      skylights.push(light);
      lights.add(light);
    }
  }
  const placeSkylights = (camera: THREE.Camera) => {
    if (skylights.length === 0) return;
    const room = roomOf(camera.position.x, camera.position.y, camera.position.z);
    // In a doorway the viewer is in no room: the light stays as it was.
    if (room < 0) return;
    const mine = windowSpots.filter((spot) => spot.room === room).sort((a, b) => b.width * b.height - a.width * a.height);
    skylights.forEach((light, i) => {
      const spot = mine[i];
      light.intensity = spot ? WINDOW_POWER * look.bounce * look.bounce * (1 - 0.9 * Math.min(1, look.glow)) : 0;
      if (!spot) return;
      light.color.setRGB(...look.horizon);
      light.width = spot.width;
      light.height = spot.height;
      light.position.copy(spot.at);
      light.lookAt(spot.at.clone().add(spot.inward));
    });
  };
  const lastShadowCamera = new THREE.Vector3(Infinity, Infinity, Infinity);
  let shadowsOutside: boolean | null = null;
  const ahead = new THREE.Vector3();
  const lightRight = new THREE.Vector3();
  const lightUp = new THREE.Vector3();
  /**
   * Out in a district the shadow frame is set a little ahead of the viewer, and snapped to whole texels
   * of the shadow map as seen from the sun, so a shadow's edge stays put as the frame moves with them.
   */
  const followSite = (camera: THREE.Camera) => {
    const high = camera.position.y - box.min.y > SITE_SHADOW_HIGH;
    if (high) {
      if (shadowsOutside !== true) {
        // A written scene's ground runs to the horizon: frame what is built, not the kilometres round it.
        frameShadows(center, Math.min(radius * 1.15, 600));
        renderer.shadowMap.needsUpdate = true;
      }
      shadowsOutside = true;
      return;
    }
    if (shadowsOutside === false && camera.position.distanceTo(lastShadowCamera) <= SITE_SHADOW_MOVE) return;
    lastShadowCamera.copy(camera.position);
    camera.getWorldDirection(ahead).setY(0);
    if (ahead.lengthSq() > 1e-6) ahead.normalize().multiplyScalar(SITE_SHADOW_EXTENT * 0.35);
    ahead.add(camera.position);
    ahead.y = Math.max(box.min.y, 0);
    const toSun = new THREE.Vector3(Math.cos(azimuthNow) * Math.cos(sunElevation), Math.sin(sunElevation), Math.sin(azimuthNow) * Math.cos(sunElevation));
    lightRight.crossVectors(THREE.Object3D.DEFAULT_UP, toSun).normalize();
    lightUp.crossVectors(toSun, lightRight).normalize();
    const texel = (2 * SITE_SHADOW_EXTENT) / sun.shadow.mapSize.x;
    const r = ahead.dot(lightRight);
    const u = ahead.dot(lightUp);
    ahead.addScaledVector(lightRight, Math.round(r / texel) * texel - r).addScaledVector(lightUp, Math.round(u / texel) * texel - u);
    frameShadows(ahead, SITE_SHADOW_EXTENT);
    renderer.shadowMap.needsUpdate = true;
    shadowsOutside = false;
  };
  const followShadows = (camera: THREE.Camera) => {
    if (lite) return;
    if (site) return followSite(camera);
    if (!tight) return;
    const outside = camera.position.distanceTo(center) > radius * 0.9;
    if (outside) {
      if (shadowsOutside !== true) {
        frameShadows(center, radius * 1.15);
        renderer.shadowMap.needsUpdate = true;
      }
    } else if (shadowsOutside !== false || camera.position.distanceTo(lastShadowCamera) > SHADOW_MOVE) {
      lastShadowCamera.copy(camera.position);
      frameShadows(camera.position, TIGHT_SHADOW_EXTENT);
      renderer.shadowMap.needsUpdate = true;
    }
    shadowsOutside = outside;
  };

  // Things that move.
  const sky = buildSky(time);
  if (opts.skyUrl) {
    void new THREE.TextureLoader().loadAsync(opts.skyUrl).then((texture) => {
      texture.colorSpace = THREE.SRGBColorSpace;
      const uniforms = (sky.material as THREE.ShaderMaterial).uniforms;
      texture.wrapS = THREE.RepeatWrapping; // its two ends blend where they meet
      uniforms.uSky!.value = texture;
      // The panorama is stored as it is shown, so it is not brightened again.
      uniforms.uSkyScale!.value = 1;
      skyWasCaptured = true;
      uniforms.uUseSky!.value = photoSky();
      // The scene's sun is placed to light the windows; turn the sky to match it.
      uniforms.uSkyTurn!.value = azimuthNow - SKY_SUN_AZIMUTH;
      owned.push(texture);
      lastProbe.set(Infinity, Infinity, Infinity);
    }).catch(() => undefined);
  }

  const probeTarget = pmrem ? new THREE.WebGLCubeRenderTarget(desktop ? 128 : 64, { type: THREE.HalfFloatType, generateMipmaps: false }) : null;
  const probeCamera = probeTarget ? new THREE.CubeCamera(0.05, 400, probeTarget) : null;
  if (probeTarget) owned.push(probeTarget);
  // Before light captured round the viewer lights anything, it is cleaned: a lamp seen from a few
  // centimetres can be brighter than half-float holds, and one such pixel, blurred into the light
  // of every surface, turns the whole view white and then black. Light is held to a sane ceiling.
  const cleanTarget = probeTarget ? new THREE.WebGLCubeRenderTarget(probeTarget.width, { type: THREE.HalfFloatType, generateMipmaps: false }) : null;
  const cleanCamera = cleanTarget ? new THREE.CubeCamera(0.1, 10, cleanTarget) : null;
  const cleanScene = new THREE.Scene();
  const cleanMaterial = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthTest: false,
    depthWrite: false,
    uniforms: { source: { value: probeTarget?.texture ?? null } },
    vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform samplerCube source; varying vec3 vDir;
      void main() {
        vec3 c = textureCube(source, vDir).rgb;
        if (any(isnan(c)) || any(isinf(c))) c = vec3(0.0);
        gl_FragColor = vec4(clamp(c, 0.0, 64.0), 1.0);
      }`,
  });
  cleanScene.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), cleanMaterial));
  if (cleanTarget) owned.push(cleanTarget, cleanMaterial);
  let probeEnvironment: THREE.WebGLCubeRenderTarget | null = null;
  const lastProbe = new THREE.Vector3(Infinity, Infinity, Infinity);
  let probeSettle = -1;
  let relight = false;
  const captureLight = (at: THREE.Vector3) => {
    if (!pmrem || !probeTarget || !probeCamera) return;
    // Labels and dust belong to the viewer, not the room.
    const hidden: THREE.Object3D[] = [];
    scene.traverse((object) => {
      if (object.visible && ((object as THREE.Sprite).isSprite || object === dust)) {
        object.visible = false;
        hidden.push(object);
      }
    });
    sky.position.copy(at);
    // The sky is grown to stand past a far view; the probe sees only 400 m, so it takes the sky at its
    // own size, or it would see no sky at all and light everything as if at night.
    const grown = sky.scale.x;
    sky.scale.setScalar(1);
    probeCamera.position.copy(at);
    if (probeEnvironment) scene.environmentIntensity = BOUNCE * look.bounce;
    probeCamera.update(renderer, scene);
    sky.scale.setScalar(grown);
    if (cleanCamera && cleanTarget) {
      cleanCamera.update(renderer, cleanScene);
      probeEnvironment = pmrem.fromCubemap(cleanTarget.texture, probeEnvironment);
    } else probeEnvironment = pmrem.fromCubemap(probeTarget.texture, probeEnvironment);
    scene.environment = probeEnvironment.texture;
    scene.environmentIntensity = CAPTURED_LIGHT * look.bounce;
    for (const object of hidden) object.visible = true;
  };
  const followLight = (camera: THREE.Camera, dt: number) => {
    if (!pmrem) return;
    if (camera.position.distanceTo(lastProbe) > PROBE_MOVE) {
      const first = !Number.isFinite(lastProbe.x);
      lastProbe.copy(camera.position);
      captureLight(lastProbe);
      // At the start there is no light from earlier captures to bounce, so build it up at once.
      if (first) {
        captureLight(lastProbe);
        captureLight(lastProbe);
      }
      probeSettle = PROBE_SETTLE_SECONDS;
    } else if (probeSettle > 0) {
      probeSettle -= dt;
      if (probeSettle <= 0) {
        captureLight(lastProbe);
        // Once more, so what bounces is the new light and not the old.
        if (relight) probeSettle = PROBE_SETTLE_SECONDS;
        relight = false;
      }
    }
  };
  const viewed = Boolean(opts.viewUrl) && !site;
  if (viewed) {
    void new THREE.TextureLoader().loadAsync(opts.viewUrl!).then((texture) => {
      texture.colorSpace = THREE.SRGBColorSpace;
      // No smaller copies: they would show as a line where the picture's two ends meet.
      texture.generateMipmaps = false;
      texture.minFilter = THREE.LinearFilter;
      const uniforms = (sky.material as THREE.ShaderMaterial).uniforms;
      uniforms.uView!.value = texture;
      uniforms.uUseView!.value = 1;
      owned.push(texture);
      lastProbe.set(Infinity, Infinity, Infinity);
    }).catch(() => undefined);
  }
  const garden = buildGarden(box, time, textureSize, owned, viewed);
  if (viewed) {
    for (const [name, id] of [['garden-grass', 'lawn'], ['garden-paving', 'footpath-paving']] as const) {
      const mesh = garden.getObjectByName(name) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      if (!scanned(id)) continue;
      worldUvs(mesh);
      dress(mesh.material, id);
    }
  }
  // An area has its own ground, roads and trees. A garden sized to it would be a paved sheet a few
  // centimetres under all of it, which from afar a graphics card draws over everything else.
  if (site || opts.inArea) garden.visible = false;
  // Curtains hang inside a home walked through; a street or district has its windows seen from outside.
  const curtains = buildCurtains(site ? [] : windows, center, time, owned);
  scene.add(sky, garden, curtains);
  owned.push(sky.geometry, sky.material as THREE.Material);

  const fans = (opts.fans ?? []).map((at) => {
    const fan = buildFan(owned);
    fan.node.position.copy(at);
    scene.add(fan.node);
    return fan;
  });

  let dust: THREE.Points | null = null;
  const DUST = desktop ? 160 : 60;
  const dustSeeds = new Float32Array(DUST * 3);
  if (opts.dust) {
    const random = seeded(99);
    for (let i = 0; i < DUST * 3; i++) dustSeeds[i] = random();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(DUST * 3), 3));
    const material = new THREE.PointsMaterial({ color: 0xfff1d6, size: 0.008, transparent: true, opacity: 0.22, depthWrite: false, sizeAttenuation: true });
    dust = new THREE.Points(geometry, material);
    dust.frustumCulled = false;
    scene.add(dust);
    owned.push(geometry, material);
  }

  // F-176: weather and time of day.
  let moodNow: Mood = 'sunny';
  let hourNow: number | null = null;
  const photoSky = () => (hourNow !== null ? lookAt(LOOKS, moodNow, hourNow).photoSky : moodNow === 'sunny' || moodNow === 'summer' ? 1 : 0);
  let look = LOOKS.sunny;
  let clearHaze = (scene.fog as THREE.FogExp2).density;
  let skyWasCaptured = false;
  const lampPower = lampLights.map((light) => light.intensity);
  const FALL = desktop ? 2600 : 900;
  const fallSeeds = new Float32Array(FALL * 3);
  {
    const random = seeded(7);
    for (let i = 0; i < FALL * 3; i++) fallSeeds[i] = random();
  }
  let fall: THREE.LineSegments | THREE.Points | null = null;
  const makeFall = (kind: 'rain' | 'snow' | null) => {
    if (fall) {
      scene.remove(fall);
      fall.geometry.dispose();
      (fall.material as THREE.Material).dispose();
      fall = null;
    }
    if (!kind) return;
    const geometry = new THREE.BufferGeometry();
    if (kind === 'rain') {
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(FALL * 6), 3));
      fall = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: 0xc8d4e0, transparent: true, opacity: 0.45, depthWrite: false }));
    } else {
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(FALL * 3), 3));
      fall = new THREE.Points(geometry, new THREE.PointsMaterial({ color: 0xffffff, size: 0.09, transparent: true, opacity: 0.9, depthWrite: false, sizeAttenuation: true }));
    }
    fall.frustumCulled = false;
    fall.name = 'realism-weather';
    scene.add(fall);
  };
  /** Rain or snow in a box round the camera, as big as the view is far, so it shows from a street or the air. */
  const moveFall = (camera: THREE.Camera) => {
    if (!fall) return;
    const span = Math.min(Math.max(camera.position.y * 0.8, 24), 400);
    const height = span * 0.6;
    const positions = fall.geometry.getAttribute('position') as THREE.BufferAttribute;
    const [cx, cy, cz] = [camera.position.x, camera.position.y, camera.position.z];
    const wrap = (value: number, around: number, size: number) => around - size / 2 + ((((value - around + size / 2) % size) + size) % size);
    const rain = look.fall === 'rain';
    const speed = rain ? 14 : 1.2;
    const streak = rain ? Math.max(0.35, span * 0.012) : 0;
    for (let i = 0; i < FALL; i++) {
      const [a, b, c] = [fallSeeds[i * 3]!, fallSeeds[i * 3 + 1]!, fallSeeds[i * 3 + 2]!];
      const sway = rain ? 0 : Math.sin(time.value * 0.8 + a * 40) * 0.6;
      const x = wrap(a * 997 + sway, cx, span);
      const z = wrap(c * 991, cz, span);
      const y = wrap(b * 983 - time.value * speed, cy, height);
      if (rain) {
        positions.setXYZ(i * 2, x, y, z);
        positions.setXYZ(i * 2 + 1, x + 0.05, y - streak, z);
      } else positions.setXYZ(i, x, y, z);
    }
    positions.needsUpdate = true;
    if (!rain) (fall.material as THREE.PointsMaterial).size = Math.max(0.09, span * 0.0025);
  };
  let falling: MoodLook['fall'] = null;
  /** F-257: by day the windows light a room and its lamps only warm it; after dark the lamps carry it. */
  const lampShare = () => {
    const dark = hourNow !== null ? look.glow : moodNow === 'night' ? 1 : moodNow === 'evening' ? 0.7 : look.fall ? 0.4 : 0;
    return lite ? 1 + 0.6 * dark : DAY_LAMPS + (1.6 - DAY_LAMPS) * Math.min(1, dark);
  };
  const light = (next: MoodLook, swing: number) => {
    const uniforms = (sky.material as THREE.ShaderMaterial).uniforms;
    look = next;
    sunBase = sunAzimuth + swing;
    // How brightly the garden outside is lit, in the colour of the light.
    uniforms.uLand!.value.setRGB(...look.horizon).multiplyScalar(LAND_LIGHT * look.bounce * look.bounce * (1 - 0.85 * Math.min(1, look.glow)));
    uniforms.uZenith!.value.set(...look.zenith);
    uniforms.uHorizon!.value.set(...look.horizon);
    uniforms.uCloud!.value = look.cloud;
    uniforms.uCloudColor!.value.set(...look.cloudColor);
    uniforms.uStars!.value = look.stars;
    // The captured daylight sky is a clear day: other weather and hours draw their own.
    uniforms.uUseSky!.value = skyWasCaptured ? photoSky() : 0;
    sun.color.set(look.sun);
    sun.intensity = lite ? look.sunPower * 0.26 : look.sunPower;
    sunElevation = look.elevation;
    placeSun(sunBase);
    if (skyWasCaptured) uniforms.uSkyTurn!.value = sunBase - SKY_SUN_AZIMUTH;
    hemisphere.color.set(look.sky);
    hemisphere.groundColor.set(look.ground);
    hemisphere.intensity = lite ? look.fill * 4.5 : look.fill;
    if (scene.fog instanceof THREE.FogExp2) {
      scene.fog.color.set(look.fog);
      scene.fog.density = clearHaze * look.haze;
    }
    renderer.toneMappingExposure = look.exposure;
    // Windows light one by one, in `update`, seen from outside; a room's own window stays clear.
    for (const glass of glasses) glass.emissiveIntensity = 0;
    lampLights.forEach((light, i) => (light.intensity = lampPower[i]! * lampShare()));
    if (opts.rooms?.length) for (const [lamp, power] of writtenLamps) lamp.intensity = power * lampShare();
    if (lampFittings) lampFittings.visible = lampFittings.visible || look.glow > 0.5;
    poolsOn = look.glow > 0.4;
    nights.shine(look.glow);
    if (pools) pools.visible = poolsOn;
    if (look.fall !== falling) makeFall((falling = look.fall));
    renderer.shadowMap.needsUpdate = true;
  };
  const setMood = (mood: Mood) => {
    moodNow = mood;
    hourNow = null;
    light(LOOKS[mood], 0);
    // Light the scene again from the new sky.
    lastProbe.set(Infinity, Infinity, Infinity);
  };

  // Contact shading, which is what makes corners and furniture sit in a room. It is the first thing to go on a slow machine.
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  let composer: EffectComposer | null = null;
  let aoPass: N8AOPass | null = null;
  let aoCamera: THREE.Camera | null = null;
  const buildComposer = (camera: THREE.Camera) => {
    const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType });
    composer = new EffectComposer(renderer, target);
    // N8AO draws the scene itself and works its shading out from depth, so cut-out leaves and glass come out right.
    aoPass = new N8AOPass(scene, camera, size.x, size.y);
    aoPass.beautyRenderTarget.samples = 4;
    Object.assign(aoPass.configuration, { aoRadius: 1, distanceFalloff: 0.7, intensity: 3.2, aoSamples: 16, denoiseSamples: 8, denoiseRadius: 10, denoiseIterations: 2, gammaCorrection: false });
    // Light that reaches a corner has bounced off warm walls and floors, so its shade is warm too.
    aoPass.configuration.color.set(0x1a120c);
    composer.addPass(aoPass);
    // A camera sees bright windows and lamps bleed a little into what is round them.
    composer.addPass(new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), 0.12, 0.5, 1.6));
    composer.addPass(new OutputPass());
    aoCamera = camera;
  };
  const dropComposer = () => {
    composer?.dispose();
    aoPass?.dispose();
    composer = null;
    aoPass = null;
  };
  let aoAllowed = desktop;

  let shadowClock = 0;
  let glassOutside = false;
  let slowFrames = 0;
  let countedFrames = 0;
  const setHour = (hour: number) => {
    hourNow = Math.max(0, Math.min(24, hour));
    const { look: next, swing } = lookAt(LOOKS, moodNow, hourNow);
    light(next, swing);
    // The light that bounces follows at once in strength, and is captured afresh when the slider rests: three
    // captures at every step would make it stutter.
    if (probeEnvironment) scene.environmentIntensity = CAPTURED_LIGHT * look.bounce;
    if (Number.isFinite(lastProbe.x)) {
      probeSettle = PROBE_SETTLE_SECONDS;
      relight = true;
    }
  };
  renderer.shadowMap.needsUpdate = true;

  return {
    setMood,
    mood: () => moodNow,
    setHour,
    stop(camera) {
      if (!viewed || roomOf(camera.position.x, camera.position.y, camera.position.z) >= 0) return 1;
      return 1 - SUN_STOP * (1 - Math.min(1, look.glow)) * Math.min(1, look.sunPower / 4);
    },
    relight() {
      lastProbe.set(Infinity, Infinity, Infinity);
    },
    haze(clearDay) {
      clearHaze = clearDay;
      if (scene.fog instanceof THREE.FogExp2) scene.fog.density = clearDay * look.haze;
    },
    update(dt, camera) {
      time.value += dt;
      moveFall(camera);
      placeLamps(camera);
      placeSkylights(camera);
      followLight(camera, dt);
      // The sky is drawn round the viewer, so it never ends however far out they stand.
      sky.position.copy(camera.position);
      if (scene.fog) ((sky.material as THREE.ShaderMaterial).uniforms.uFog!.value as THREE.Color).copy(scene.fog.color);
      // The sky fills only what lies beyond it, so it must stand past everything in view: a district
      // seen from the air reaches kilometres, and a sky 180 m away would hide all of it but the nearest.
      if (camera instanceof THREE.PerspectiveCamera) sky.scale.setScalar(Math.max(1, (camera.far * 0.9) / 180));
      followShadows(camera);
      const outside = site || camera.position.distanceTo(center) > radius * 0.9;
      if (outside !== glassOutside) {
        glassOutside = outside;
        const look = outside ? GLASS_OUTSIDE : GLASS_INSIDE;
        for (const glass of glasses) {
          glass.opacity = look.opacity;
          glass.color.set(look.color);
        }
        if (lampFittings) lampFittings.visible = !outside;
      }
      litWindows.value = glassOutside ? look.glow * 2.2 : 0;
      for (const fan of fans) fan.blades.rotation.y += dt * 5.5;
      // The sun creeps, so light patches on the floor drift as they do in a real room.
      shadowClock += dt;
      if (!lite && !site && shadowClock >= SHADOW_REFRESH_SECONDS) {
        shadowClock = 0;
        placeSun(sunBase + Math.sin(time.value * 0.05) * 0.1);
        renderer.shadowMap.needsUpdate = true;
      }
      if (dust) {
        const positions = dust.geometry.getAttribute('position') as THREE.BufferAttribute;
        const [cx, cy, cz] = [camera.position.x, camera.position.y, camera.position.z];
        const wrap = (value: number, around: number, span: number) => around - span / 2 + ((((value - around + span / 2) % span) + span) % span);
        for (let i = 0; i < DUST; i++) {
          const [a, b, c] = [dustSeeds[i * 3]!, dustSeeds[i * 3 + 1]!, dustSeeds[i * 3 + 2]!];
          positions.setXYZ(
            i,
            wrap(a * 40 + Math.sin(time.value * 0.11 + a * 20) * 0.6 + time.value * 0.02, cx, 6),
            wrap(b * 40 + Math.sin(time.value * 0.07 + b * 20) * 0.4, cy, 3),
            wrap(c * 40 + Math.cos(time.value * 0.09 + c * 20) * 0.6, cz, 6),
          );
        }
        positions.needsUpdate = true;
      }
      if (aoAllowed && dt > 0 && !opts.full) {
        countedFrames++;
        if (dt > SLOW_FRAME_SECONDS) slowFrames++;
        if (countedFrames >= SLOW_FRAME_WINDOW) {
          if (slowFrames > SLOW_FRAME_WINDOW / 2) {
            aoAllowed = false;
            dropComposer();
          }
          countedFrames = slowFrames = 0;
        }
      }
    },
    render(camera) {
      if (aoAllowed && (!composer || aoCamera !== camera)) {
        dropComposer();
        buildComposer(camera);
      }
      if (composer) composer.render();
      else renderer.render(scene, camera);
    },
    resize(width, height) {
      renderer.getDrawingBufferSize(size);
      if (width > 0 && height > 0) composer?.setSize(width, height);
    },
    refreshSurface(mesh, materialId) {
      const material = mesh.material as THREE.MeshStandardMaterial;
      material.name = materialId;
      if ((surfaceFamily(materialId) || scanned(materialId)) && !mesh.geometry.getAttribute('uv')) worldUvs(mesh, true);
      dress(material, materialId);
    },
    dress(tree) {
      const had = poolSpots.length;
      dressTree(tree);
      if (opts.rooms?.length) for (const [lamp, power] of writtenLamps) lamp.intensity = power * lampShare();
      if (poolSpots.length !== had) placePools();
      nights.shine(look.glow);
      renderer.shadowMap.needsUpdate = true;
      lastProbe.set(Infinity, Infinity, Infinity);
    },
    touchShadows() {
      renderer.shadowMap.needsUpdate = true;
    },
    shading() {
      return composer !== null;
    },
    hideAbove(y) {
      const at = new THREE.Vector3();
      for (const item of [...curtains.children, ...fans.map((fan) => fan.node)]) item.visible = y === undefined || new THREE.Box3().setFromObject(item).getCenter(at).y < y;
      if (lampFittings) lampFittings.visible = y === undefined;
    },
    clearView(camera, target) {
      const { trunks, crowns, matrices } = garden.userData.trees as { trunks: THREE.InstancedMesh; crowns: THREE.InstancedMesh; matrices: THREE.Matrix4[] };
      const leaves = crowns.children.find((child) => (child as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh | undefined;
      let view: THREE.Frustum | undefined;
      if (camera) {
        camera.updateMatrixWorld();
        view = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      }
      const far = camera && target ? camera.position.distanceTo(target) : 0;
      const crown = new THREE.Sphere();
      const at = new THREE.Vector3();
      const scale = new THREE.Vector3();
      const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
      matrices.forEach((matrix, i) => {
        matrix.decompose(at, new THREE.Quaternion(), scale);
        // The crown sits about 3.6 m up, 1.6 m across, scaled with the tree.
        at.y += 3.6 * scale.y;
        const shown = !view || camera!.position.distanceTo(at) > far || !view.intersectsSphere(crown.set(at, 2 * scale.x));
        trunks.setMatrixAt(i, shown ? matrix : hidden);
        crowns.setMatrixAt(i, shown ? matrix : hidden);
        leaves?.setMatrixAt(i, shown ? matrix : hidden);
      });
      trunks.instanceMatrix.needsUpdate = true;
      crowns.instanceMatrix.needsUpdate = true;
      if (leaves) leaves.instanceMatrix.needsUpdate = true;
    },
    dispose() {
      dropComposer();
      environmentSource.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (mesh.isMesh) {
          mesh.geometry.dispose();
          (mesh.material as THREE.Material).dispose();
        }
      });
      for (const item of owned) item.dispose();
      scene.remove(sky, garden, curtains, lights);
      if (lampFittings) scene.remove(lampFittings);
      if (pools) {
        scene.remove(pools);
        pools.geometry.dispose();
      }
      for (const fan of fans) scene.remove(fan.node);
      if (dust) scene.remove(dust);
      makeFall(null);
      probeEnvironment?.dispose();
      scene.environment = null;
      scene.fog = null;
    },
  };
}
