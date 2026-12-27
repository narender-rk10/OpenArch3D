import { readFileSync } from 'node:fs';
import { compilePlan, pointInPolygon } from '@openarch3d/compiler-2d';
import { analyse, checkedLayout, parseOptions, type Mark } from '@openarch3d/engineering';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { chooseLayout } from '../src/report-layout.js';

const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(new URL('../../../examples/03-2br-90m2/spec.json', import.meta.url), 'utf8'))));
const layouts = compilePlan(spec);
const rooms = layouts.flatMap((l) => l.rooms);
const of = (type: string) => rooms.find((r) => r.type === type)!;
const inRoom = (marks: Mark[], kind: string, type: string) => marks.filter((m) => m.kind === kind && pointInPolygon(m.at, of(type).polygon));
const run = (kind: 'fire' | 'lighting' | 'solar' | 'lowvoltage', layout?: unknown, more = {}) => analyse(kind, spec, layouts, parseOptions(kind, { ...more, ...(layout ? { layout } : {}) }), 'in');
const llm = (answer: unknown) => {
  const asked: { system: string; user: string }[] = [];
  return { asked, complete: async (r: { system: string; user: string }) => (asked.push(r), JSON.stringify(answer)), chat: async () => ({ content: '', toolCalls: [] }) };
};

describe('F-271: the AI chooses the layout of a report', () => {
  it('fire: adds what the AI asks for and never takes away what the rules need', () => {
    const plain = run('fire');
    expect(plain.chosen).toBeUndefined();
    const made = run('fire', { reason: 'Safe sleep', rooms: [{ roomId: of('bedroom').roomId, detector: 'none' }, { roomId: of('kitchen').roomId, detector: 'both', extinguisher: true, why: 'Cooking' }] });
    expect(made.chosen).toBe('Safe sleep');
    expect(inRoom(made.marks, 'smoke', 'bedroom')).toHaveLength(inRoom(plain.marks, 'smoke', 'bedroom').length);
    expect(inRoom(made.marks, 'heat', 'kitchen').length).toBeGreaterThan(0);
    expect(inRoom(made.marks, 'smoke', 'kitchen').length).toBeGreaterThan(0);
    expect(inRoom(made.marks, 'extinguisher', 'kitchen').length).toBeGreaterThan(0);
    expect(made.sections[0]!.rows).toContainEqual([of('kitchen').label, 'smoke detector, heat detector, extinguisher', 'Cooking']);
  });

  it('lighting: brighter if asked, never dimmer than the standard, and every light in its room', () => {
    const plain = run('lighting');
    const living = of('living');
    const made = run('lighting', { reason: 'r', rooms: [{ roomId: living.roomId, lux: 300, pattern: 'edges' }, { roomId: of('kitchen').roomId, lux: 20, pattern: 'line' }] });
    expect(inRoom(made.marks, 'downlight', 'living').length).toBeGreaterThan(inRoom(plain.marks, 'downlight', 'living').length);
    expect(inRoom(made.marks, 'downlight', 'kitchen')).toHaveLength(inRoom(plain.marks, 'downlight', 'kitchen').length);
    for (const m of made.marks) expect(rooms.some((r) => pointInPolygon(m.at, r.polygon))).toBe(true);
    expect(made.sections[0]!.rows.map((r) => r[1])).toEqual(expect.arrayContaining(['300 lux, round the edges', '300 lux, in a line']));
  });

  it('solar: keeps the chosen side free, and a share the person set wins', () => {
    const y = (r: { marks: Mark[] }) => r.marks.reduce((s, m) => s + m.at[1], 0) / r.marks.length;
    const layout = { reason: 'r', clearSide: 'bottom', keepClear: 0.6 };
    expect(y(run('solar', layout))).toBeGreaterThan(y(run('solar', { ...layout, clearSide: 'top' })));
    expect(run('solar', layout).marks.length).toBeLessThan(run('solar').marks.length);
    expect(run('solar', layout, { roofKeepClear: 0.1 }).marks.length).toBeGreaterThan(run('solar').marks.length);
  });

  it('low voltage: follows the rooms chosen, with no camera where people sleep or wash', () => {
    const door = inRoom(run('lowvoltage').marks, 'cctv', 'living').length;
    const made = run('lowvoltage', { reason: 'r', rooms: [
      { roomId: of('living').roomId, data: 4, wifi: true, camera: true, alarm: false },
      { roomId: of('bedroom').roomId, camera: true }, { roomId: of('bathroom').roomId, camera: true, alarm: true },
    ] });
    expect(inRoom(made.marks, 'data', 'living')).toHaveLength(4);
    expect(inRoom(made.marks, 'ap', 'living')).toHaveLength(1);
    expect(inRoom(made.marks, 'cctv', 'living')).toHaveLength(door + 1);
    expect(inRoom(made.marks, 'alarm', 'living')).toHaveLength(0);
    expect(inRoom(made.marks, 'cctv', 'bedroom')).toHaveLength(0);
    expect(inRoom(made.marks, 'cctv', 'bathroom')).toHaveLength(0);
    expect(inRoom(made.marks, 'alarm', 'bathroom')).toHaveLength(0);
  });

  it('asks with the brief and the rooms, and drops rooms that are not in the plan', async () => {
    const model = llm({ reason: 'r', rooms: [{ roomId: 'ballroom', camera: true }, { roomId: of('living').roomId, camera: true }] });
    const layout = await chooseLayout(model as never, 'lowvoltage', spec, { brief: 'a camera in the lounge', before: { reason: 'old' }, regionId: 'in' });
    expect(layout['rooms']).toEqual([{ roomId: of('living').roomId, camera: true }]);
    expect(model.asked[0]!.user).toContain('a camera in the lounge');
    expect(model.asked[0]!.user).toContain('"old"');
    for (const room of rooms) expect(model.asked[0]!.user).toContain(room.roomId);
    expect(checkedLayout({ reason: 'r', rack: 'nowhere', rooms: [] }, layouts)).toEqual({ reason: 'r', rooms: [] });
  });
});
