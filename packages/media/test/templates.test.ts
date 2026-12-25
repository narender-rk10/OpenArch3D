import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { buildVideoManifest, isAdTemplate, planAd, SAFE_MARGINS, VIDEO_TEMPLATES, type AdLevel } from '../src/templates.js';

const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(join('examples', '03-2br-90m2', 'spec.json'), 'utf8'))));

describe('F-062 video templates', () => {
  it('has a template of about 15 seconds', () => {
    expect(VIDEO_TEMPLATES.highlights.durationS).toBe(15);
  });

  it('keeps text clear of the most in a vertical video, where platforms cover the most', () => {
    expect(SAFE_MARGINS['9:16'].bottom).toBeGreaterThan(SAFE_MARGINS['16:9'].bottom);
    expect(SAFE_MARGINS['9:16'].top).toBeGreaterThan(SAFE_MARGINS['1:1'].top);
    for (const margin of Object.values(SAFE_MARGINS)) for (const share of Object.values(margin)) expect(share).toBeLessThan(0.25);
  });

  it('maps every stretch of the video to a field of the spec', () => {
    const room = spec.program.rooms[1]!;
    const manifest = buildVideoManifest(
      [
        { from: 0, to: 3, kind: 'title' },
        { from: 3, to: 7, kind: 'room', label: room.label },
        { from: 7, to: 11, kind: 'room', label: 'A label not in the program' },
        { from: 11, to: 14.5, kind: 'closing' },
      ],
      spec,
      'highlights',
      '16:9',
    );
    expect(manifest).toMatchObject({ specId: spec.specId, templateId: 'highlights', aspect: '16:9', seconds: 14.5 });
    expect(manifest.segments.map((segment) => segment.specField)).toEqual(['metadata.brief', `program.rooms[${spec.program.rooms.findIndex((r) => r.label === room.label)}]`, 'levels', 'metadata']);
  });
});

describe('F-153 video adverts', () => {
  const home: AdLevel[] = [
    {
      levelId: 'ground',
      rooms: [
        { roomId: 'hall', type: 'corridor', label: 'Hall' },
        { roomId: 'bath', type: 'bathroom', label: 'Bathroom' },
        { roomId: 'bed2', type: 'bedroom', label: 'Bedroom 2', areaM2: 10 },
        { roomId: 'kit', type: 'kitchen', label: 'Kitchen' },
        { roomId: 'bed1', type: 'bedroom', label: 'Bedroom 1', areaM2: 14 },
        { roomId: 'liv', type: 'living', label: 'Living Room' },
        { roomId: 'din', type: 'dining', label: 'Dining' },
      ],
    },
  ];

  it('opens from above, shows the best rooms first, and ends on the facts', () => {
    const plan = planAd(home, 15);
    expect(plan.shots[0]).toEqual({ shot: { kind: 'orbit', levelId: 'ground' }, seconds: 3, kind: 'title' });
    expect(plan.shots.filter((shot) => shot.kind === 'room').map((shot) => shot.label)).toEqual(['Living Room', 'Kitchen', 'Bedroom 1']);
    expect(plan.shots.at(-1)!.kind).toBe('facts');
    expect(plan.seconds).toBeCloseTo(15, 1);
    expect(isAdTemplate('ad-15') && isAdTemplate('ad-30') && !isAdTemplate('walkthrough')).toBe(true);
  });

  it('never films a hall, and shows no room twice', () => {
    for (const seconds of [15, 30, 60]) {
      const plan = planAd(home, seconds);
      const rooms = plan.shots.flatMap((shot) => (shot.shot.kind === 'room' ? [shot.shot.roomId] : []));
      expect(rooms).not.toContain('hall');
      expect(new Set(rooms).size).toBe(rooms.length);
      for (const shot of plan.shots) expect(shot.seconds).toBeGreaterThan(1.5);
    }
  });

  it('gives a small home a shorter advert rather than lingering on one room', () => {
    const plan = planAd([{ levelId: 'g', rooms: [{ roomId: 'r', type: 'living', label: 'Studio' }] }], 30);
    expect(plan.shots.map((shot) => shot.kind)).toEqual(['title', 'room', 'facts']);
    expect(plan.shots[1]!.seconds).toBeLessThanOrEqual(4);
    expect(plan.seconds).toBeLessThan(30);
  });

  it('shows the facts from above: the upper floor, or the one floor from another side', () => {
    expect(planAd(home, 15).shots.at(-1)!.shot).toMatchObject({ kind: 'orbit', levelId: 'ground', turn: expect.any(Number) });
    const plan = planAd([...home, { levelId: 'first', rooms: [{ roomId: 'b3', type: 'bedroom', label: 'Bedroom 3' }] }], 15);
    expect(plan.shots.at(-1)!.shot).toEqual({ kind: 'orbit', levelId: 'first' });
  });
});
