/**
 * F-253: the time of day on a slider. The look of any hour is worked out between a few set hours, on top of the
 * project's weather: a rainy evening is still rainy. It changes the look only. The sun's path is an illustration, not
 * a sun study: it does not know the site's latitude or the date.
 */
import type { Mood, MoodLook } from './realism.js';

/** The slider runs from before sunrise to deep night, so it is darkest at both ends. */
export const DAY = { from: 4.5, to: 23, step: 0.25 } as const;
export const DAY_TIMES: readonly { label: string; hour: number }[] = [
  { label: 'Morning', hour: 6.75 },
  { label: 'Noon', hour: 12.5 },
  { label: 'Evening', hour: 18.5 },
  { label: 'Night', hour: 22 },
];

/** Where the slider starts for the weather and time the project is saved with. */
export const hourOf = (mood: string): number => (mood === 'night' ? 22 : mood === 'evening' ? 18.5 : 12.5);
/** Dark enough for lamps and headlights. */
export const isDark = (hour: number) => hour < 5.75 || hour >= 18.25;

export function clock(hour: number): string {
  const minutes = Math.round(hour * 60) % 1440;
  const h = Math.floor(minutes / 60);
  return `${h % 12 || 12}:${String(minutes % 60).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}
export function partOfDay(hour: number): string {
  if (hour < 5.5 || hour >= 20) return 'Night';
  if (hour < 11.5) return 'Morning';
  if (hour < 13.5) return 'Noon';
  if (hour < 17) return 'Afternoon';
  return 'Evening';
}

type Rgb = [number, number, number];
const between = (a: number, b: number, t: number) => a + (b - a) * t;
const rgb = (a: Rgb, b: Rgb, t: number): Rgb => [between(a[0], b[0], t), between(a[1], b[1], t), between(a[2], b[2], t)];
const hex = (a: number, b: number, t: number) => {
  let out = 0;
  for (const shift of [16, 8, 0]) out |= Math.round(between((a >> shift) & 255, (b >> shift) & 255, t)) << shift;
  return out;
};
function mix(a: MoodLook, b: MoodLook, t: number): MoodLook {
  const out = { ...a };
  for (const key of ['cloud', 'stars', 'sunPower', 'elevation', 'fill', 'haze', 'bounce', 'glow', 'exposure'] as const) out[key] = between(a[key], b[key], t);
  for (const key of ['zenith', 'horizon', 'cloudColor'] as const) out[key] = rgb(a[key], b[key], t);
  for (const key of ['sun', 'sky', 'ground', 'fog'] as const) out[key] = hex(a[key], b[key], t);
  return out;
}

const MORNING: MoodLook = { zenith: [0.4, 0.55, 0.8], horizon: [1, 0.83, 0.68], cloud: 0.2, cloudColor: [1, 0.87, 0.78], stars: 0, sun: 0xffd2a0, sunPower: 2.4, elevation: 0.16, sky: 0xffeadb, ground: 0x8a7c70, fill: 0.5, fog: 0xf0dac8, haze: 1.5, bounce: 0.75, glow: 0.15, fall: null, exposure: 1 };

/** The weather of the day laid over a low sun or the night. */
function under(weather: MoodLook, look: MoodLook, clear: MoodLook): MoodLook {
  const t = weather.cloud * 0.7;
  const light = Math.max(...look.horizon);
  const grey: Rgb = [light * 0.62, light * 0.64, light * 0.68];
  return {
    ...look,
    zenith: rgb(look.zenith, [grey[0] * 0.6, grey[1] * 0.6, grey[2] * 0.6], t),
    horizon: rgb(look.horizon, grey, t),
    cloudColor: rgb(look.cloudColor, grey, t),
    fog: hex(look.fog, (Math.round(grey[0] * 255) << 16) | (Math.round(grey[1] * 255) << 8) | Math.round(grey[2] * 255), t),
    cloud: Math.max(look.cloud, weather.cloud),
    stars: look.stars * (1 - weather.cloud),
    sunPower: look.sunPower * Math.min(1, weather.sunPower / clear.sunPower),
    haze: Math.max(look.haze, weather.haze),
    fall: weather.fall,
  };
}

/** How the picture is lit at an hour, and how much of the photographed clear sky shows. */
export function lookAt(looks: Record<Mood, MoodLook>, mood: Mood, hour: number): { look: MoodLook; photoSky: number; swing: number } {
  const clear = looks.sunny;
  const weather = mood === 'evening' || mood === 'night' ? clear : looks[mood];
  const [night, evening, morning] = [looks.night, looks.evening, MORNING].map((l) => under(weather, l, clear)) as [MoodLook, MoodLook, MoodLook];
  // The sun is down before the moon is up, so the light goes out between them rather than jump across the sky.
  const dusk = { ...mix(evening, night, 0.6), sunPower: 0 };
  const dawn = { ...mix(morning, night, 0.6), sunPower: 0 };
  const keys: [number, MoodLook][] = [[0, night], [4.5, night], [5.5, dawn], [6.75, morning], [9, weather], [16, weather], [18.5, evening], [19.5, dusk], [20.75, night], [24, night]];
  const at = Math.max(1, keys.findIndex(([h]) => h >= hour));
  const [[h0, a], [h1, b]] = [keys[at - 1]!, keys[at]!];
  const look = { ...mix(a, b, (hour - h0) / (h1 - h0)), fall: weather.fall };
  const up = hour > 5.5 && hour < 19.5;
  const low = 0.05;
  look.elevation = up ? low + (weather.elevation - low) * Math.sin((Math.PI * (hour - 5.5)) / 14) : night.elevation;
  const photo = mood !== 'cloudy' && mood !== 'rainy' && mood !== 'winter';
  return {
    look,
    photoSky: photo ? Math.max(0, Math.min(1, (hour - 7.5) / 1.5, (17 - hour) / 1.5)) : 0,
    // East in the morning, west in the evening, half a turn's third each way.
    swing: up ? ((hour - 12.5) / 7) * 0.9 : 0,
  };
}
