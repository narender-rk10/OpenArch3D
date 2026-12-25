import { applyOps, validateBuilding, type BuildingSpec, type JsonPatchOp } from '@openarch3d/spec';
import { PNG } from 'pngjs';

export interface VerdictHint {
  code: string;
  message: string;
  specPatch?: JsonPatchOp[];
}

/** F-063: why a preview looks wrong, and what to change. */
export interface Verdict {
  passed: boolean;
  scores: { lighting: number; composition: number; exposure: number };
  hints: VerdictHint[];
}

const PASS = 0.5;
const TOO_DARK = 0.2;
const TOO_BRIGHT = 0.75;
const IDEAL_LIGHT = 0.45;
const CLIP_LOW = 0.02;
const CLIP_HIGH = 0.98;
const GRID = 8;
const DETAIL = 0.02;
const DEFAULT_SUN = 1;
const MAX_SUN = 20;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** Measure a frame: how bright it is, how much is blown out or black, and how much holds any detail. */
export function measure(png: Uint8Array): { meanLuminance: number; clippedShare: number; detailShare: number } {
  const { width, height, data } = PNG.sync.read(Buffer.from(png));
  const cells = Array.from({ length: GRID * GRID }, () => ({ sum: 0, squares: 0, count: 0 }));
  let sum = 0;
  let clipped = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      const luminance = (0.2126 * data[at]! + 0.7152 * data[at + 1]! + 0.0722 * data[at + 2]!) / 255;
      sum += luminance;
      if (luminance < CLIP_LOW || luminance > CLIP_HIGH) clipped++;
      const cell = cells[Math.floor((y * GRID) / height) * GRID + Math.floor((x * GRID) / width)]!;
      cell.sum += luminance;
      cell.squares += luminance * luminance;
      cell.count++;
    }
  }
  const total = width * height;
  const detailed = cells.filter((cell) => cell.count > 0 && Math.sqrt(Math.max(0, cell.squares / cell.count - (cell.sum / cell.count) ** 2)) > DETAIL).length;
  return { meanLuminance: sum / total, clippedShare: clipped / total, detailShare: detailed / cells.length };
}

function sunPatch(spec: BuildingSpec, factor: number): JsonPatchOp[] | undefined {
  const current = spec.render?.sunIntensity ?? DEFAULT_SUN;
  const next = Math.min(MAX_SUN, Math.round(current * factor * 100) / 100);
  if (next === current) return undefined;
  const patch: JsonPatchOp[] = spec.render ? [{ op: spec.render.sunIntensity === undefined ? 'add' : 'replace', path: '/render/sunIntensity', value: next }] : [{ op: 'add', path: '/render', value: { sunIntensity: next } }];
  // A hint only carries a patch that really produces a valid spec.
  return validateBuilding(applyOps(spec, patch)).spec ? patch : undefined;
}

/** Judge a preview image against its spec. */
export function judgePreview(png: Uint8Array, spec: BuildingSpec): Verdict {
  const { meanLuminance, clippedShare, detailShare } = measure(png);
  const scores = {
    lighting: clamp01(1 - Math.abs(meanLuminance - IDEAL_LIGHT) / IDEAL_LIGHT),
    composition: clamp01(detailShare * 2),
    exposure: clamp01(1 - clippedShare * 2),
  };
  const hints: VerdictHint[] = [];
  if (meanLuminance < TOO_DARK) {
    const specPatch = sunPatch(spec, Math.min(4, IDEAL_LIGHT / Math.max(meanLuminance, 0.05)));
    hints.push({ code: 'lighting.too-dark', message: 'The rooms are too dark, because too little sunlight reaches them. Raise the sun, or add windows.', ...(specPatch ? { specPatch } : {}) });
  } else if (meanLuminance > TOO_BRIGHT) {
    const specPatch = sunPatch(spec, IDEAL_LIGHT / meanLuminance);
    hints.push({ code: 'lighting.too-bright', message: 'The picture is too bright and detail is washing out. Lower the sun.', ...(specPatch ? { specPatch } : {}) });
  }
  if (scores.exposure < PASS) hints.push({ code: 'exposure.clipped', message: 'Large parts of the picture are pure black or pure white.' });
  if (scores.composition < PASS) hints.push({ code: 'composition.empty', message: 'Most of the frame shows nothing. The camera may be facing a wall.' });
  return { passed: scores.lighting >= PASS && scores.composition >= PASS && scores.exposure >= PASS, scores, hints };
}

/** A preview that failed still answers, so the conversation can carry on. */
export function failedVerdict(message: string): Verdict {
  return { passed: false, scores: { lighting: 0, composition: 0, exposure: 0 }, hints: [{ code: 'render.failed', message }] };
}
