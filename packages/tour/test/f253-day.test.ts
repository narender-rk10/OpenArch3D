import { describe, expect, it } from 'vitest';
import { clock, DAY, DAY_TIMES, hourOf, isDark, lookAt, partOfDay } from '../src/day.js';
import { LOOKS, MOODS } from '../src/realism.js';

/** Light on the ground: the sun and the sky together. */
const light = (mood: (typeof MOODS)[number]['id'], hour: number) => {
  const { look } = lookAt(LOOKS, mood, hour);
  return look.sunPower * Math.sin(look.elevation) + look.fill;
};

describe('F-253 the time of day', () => {
  it('names the hours', () => {
    expect([clock(6.75), clock(12.5), clock(18.5), clock(0)]).toEqual(['6:45 am', '12:30 pm', '6:30 pm', '12:00 am']);
    for (const { label, hour } of DAY_TIMES) expect(partOfDay(hour)).toBe(label);
    expect([hourOf('night'), hourOf('evening'), hourOf('rainy')].map(partOfDay)).toEqual(['Night', 'Evening', 'Noon']);
    expect([5, 12, 19, 22].map(isDark)).toEqual([true, false, true, true]);
  });

  it('is brightest at noon and darkest at night, in every weather', () => {
    for (const { id } of MOODS) {
      const [dawn, morning, noon, evening, night] = [DAY.from, 6.75, 12.5, 18.5, 22].map((h) => light(id, h)) as [number, number, number, number, number];
      expect(noon, id).toBeGreaterThan(morning);
      expect(noon, id).toBeGreaterThan(evening);
      expect(evening, id).toBeGreaterThan(night);
      expect(morning, id).toBeGreaterThan(dawn);
    }
  });

  it('changes little by little, with no jump the eye would see', () => {
    for (const { id } of MOODS) {
      for (let h: number = DAY.from; h < DAY.to; h += 0.05) {
        const [a, b] = [lookAt(LOOKS, id, h), lookAt(LOOKS, id, h + 0.05)];
        for (const key of ['sunPower', 'fill', 'glow', 'bounce', 'exposure'] as const) expect(Math.abs(a.look[key] - b.look[key]), `${id} ${key} ${h}`).toBeLessThan(0.25);
        for (const i of [0, 1, 2] as const) expect(Math.abs(a.look.horizon[i] - b.look.horizon[i])).toBeLessThan(0.08);
        // The sun and the moon change places only while neither shines.
        if (Math.abs(a.look.elevation - b.look.elevation) > 0.1) expect(Math.min(a.look.sunPower, b.look.sunPower)).toBeLessThan(0.05);
      }
    }
  });

  it('keeps the weather', () => {
    expect(lookAt(LOOKS, 'rainy', 22).look.fall).toBe('rain');
    expect(lookAt(LOOKS, 'winter', 18.5).look.fall).toBe('snow');
    expect(lookAt(LOOKS, 'cloudy', 22).look.stars).toBeLessThan(0.2);
    expect(lookAt(LOOKS, 'sunny', 12.5).look.sunPower).toBe(LOOKS.sunny.sunPower);
  });
});
