/**
 * Data, CCTV and security (F-211): data outlets by room, wireless access points, a rack, cameras at the
 * entrances and along corridors, access readers on the entrance doors, door phones and intruder alarm
 * sensors, with cable lengths for pricing. Counts follow common cabling practice (TIA-568, EN 50173).
 */
import { area, centroid } from '@openarch3d/compiler-2d';
import { z } from 'zod';
import { bounds, dist, num, round, spread, type Finding, type Mark, type Point, type Report } from './common.js';
import { drawPlan } from './draw.js';
import { doorLinks } from './graph.js';
import type { Model } from './model.js';

export const LowVoltageOptions = z.object({
  /** Floor area one wireless access point serves, m². */
  apCoverage: z.number().min(60).max(400).default(150),
  /** Cameras at every outside door and along corridors. */
  cctv: z.boolean().default(true),
  /** Card readers on outside doors. */
  access: z.boolean().default(true),
  /** A door phone at the main entrance. */
  doorphone: z.boolean().default(true),
  /** Intruder alarm sensors in ground-floor rooms. */
  alarm: z.boolean().default(true),
  /** Days of camera footage to keep. */
  retentionDays: z.number().min(1).max(180).default(30),
  /** Mbit/s one camera records. */
  cameraMbps: z.number().min(0.5).max(16).default(4),
});
export type LowVoltageOptions = z.infer<typeof LowVoltageOptions>;

const OUTLETS: Record<string, number> = { living: 2, dining: 0, kitchen: 0, bedroom: 1, study: 2, office: 2, meeting: 2, reception: 2, entry: 0, utility: 0 };

/** @deterministic */
export function lowvoltage(model: Model, raw: Partial<LowVoltageOptions> = {}): Report {
  const o = LowVoltageOptions.parse(raw);
  const marks: Mark[] = [];
  const findings: Finding[] = [];
  const totals = { data: 0, ap: 0, cctv: 0, reader: 0, doorphone: 0, alarm: 0 };
  let cableMetres = 0;
  const rows: (string | number)[][] = [];
  // The rack goes in a utility, storage or shaft room on the ground floor, else the one nearest the entrance.
  const g = model.ground.layout;
  const rackRoom = g.rooms.find((r) => ['utility', 'storage', 'shaft'].includes(r.type)) ?? g.rooms[0];
  // In a corner of its room, so it does not sit under the room's other devices.
  const rackBox = rackRoom ? bounds(rackRoom.polygon as Point[]) : undefined;
  const rack: Point = rackBox ? [rackBox.x0 + Math.min(0.5, rackBox.w / 3), rackBox.y0 + Math.min(0.5, rackBox.h / 3)] : [0, 0];
  if (rackRoom) marks.push({ levelId: model.ground.levelId, kind: 'rack', at: rack, label: 'Rack' });
  for (const level of model.levels) {
    const layout = level.layout;
    const here = { data: 0, ap: 0, cctv: 0, reader: 0, doorphone: 0, alarm: 0 };
    const isGround = level === model.ground;
    const links = doorLinks(layout);
    // Outlets.
    for (const room of layout.rooms) {
      const n = OUTLETS[room.type] ?? 0;
      const count = model.use === 'residential' || n === 0 ? n : Math.max(n, Math.ceil(area(room.polygon) / 10));
      for (const at of spread(room.polygon, count)) {
        marks.push({ levelId: level.levelId, kind: 'data', at });
        here.data++;
        // Each run goes to the rack, up the riser if on another level, with 3 m of slack and 2.5 m of drop.
        const rise = Math.abs(level.elevation - model.ground.elevation);
        cableMetres += (Math.abs(at[0] - rack[0]) + Math.abs(at[1] - rack[1]) + rise + 5.5) * level.count;
      }
    }
    // Access points: one per coverage area, in the corridor or the largest room.
    const apN = Math.max(1, Math.ceil(level.footprint / o.apCoverage));
    const hosts = [...layout.rooms].filter((r) => !['bathroom', 'shaft', 'lift', 'stair'].includes(r.type)).sort((a, b) => area(b.polygon) - area(a.polygon));
    const place = apN === 1 ? [centroid((layout.rooms.find((r) => r.type === 'corridor') ?? hosts[0])?.polygon ?? layout.footprint[0]!) as Point] : spread(layout.footprint[0]!, apN);
    for (const at of place) {
      marks.push({ levelId: level.levelId, kind: 'ap', at });
      here.ap++;
      const rise = Math.abs(level.elevation - model.ground.elevation);
      cableMetres += (Math.abs(at[0] - rack[0]) + Math.abs(at[1] - rack[1]) + rise + 5.5) * level.count;
    }
    // Entrances: the doors to the outside, on the ground floor.
    const entrances = isGround ? links.filter((d) => d.a === null || d.b === null) : [];
    entrances.forEach((d, i) => {
      if (o.cctv) {
        marks.push({ levelId: level.levelId, kind: 'cctv', at: [d.center[0] - 0.4, d.center[1] + 0.4] });
        here.cctv++;
      }
      if (o.access) {
        marks.push({ levelId: level.levelId, kind: 'reader', at: [d.center[0] + 0.5, d.center[1] - 0.3] });
        here.reader++;
      }
      if (o.doorphone && i === 0) {
        marks.push({ levelId: level.levelId, kind: 'doorphone', at: [d.center[0] + 0.8, d.center[1] - 0.3] });
        here.doorphone++;
      }
    });
    // Corridors longer than 12 m get a camera every 12 m.
    if (o.cctv) {
      for (const room of layout.rooms) {
        if (room.type !== 'corridor' && room.type !== 'lobby') continue;
        const b = bounds(room.polygon as Point[]);
        const len = Math.max(b.w, b.h);
        const n = Math.ceil(len / 12);
        // Along the long side, a quarter of the way in, so a camera looks down the whole corridor.
        const alongX = b.w >= b.h;
        for (let i = 0; i < n; i++) {
          const t = (i + 0.25) / n;
          const at: Point = alongX ? [b.x0 + b.w * t, b.y0 + b.h / 2] : [b.x0 + b.w / 2, b.y0 + b.h * t];
          marks.push({ levelId: level.levelId, kind: 'cctv', at });
          here.cctv++;
        }
      }
    }
    if (o.alarm && isGround) {
      for (const room of layout.rooms) {
        if (['bathroom', 'shaft', 'lift', 'stair'].includes(room.type)) continue;
        marks.push({ levelId: level.levelId, kind: 'alarm', at: centroid(room.polygon) as Point });
        here.alarm++;
      }
    }
    for (const k of Object.keys(here) as (keyof typeof here)[]) totals[k] += here[k] * level.count;
    rows.push([level.name, level.count, here.data, here.ap, here.cctv, here.reader, here.doorphone, here.alarm]);
  }
  const cameras = totals.cctv;
  const storageTb = (cameras * o.cameraMbps * 1e6 * 3600 * 24 * o.retentionDays) / 8 / 1e12;
  const bandwidth = cameras * o.cameraMbps;
  const outside = doorLinks(g).filter((d) => d.a === null || d.b === null).length;
  if (outside === 0) findings.push({ status: 'warn', rule: 'entrance', message: 'No door to the outside is drawn, so no entrance camera, reader or door phone was placed.', hint: 'Add an entrance door on the ground floor.' });
  if (!rackRoom) findings.push({ status: 'warn', rule: 'rack', message: 'There is no room for a rack.' });
  const longest = marks.filter((m) => m.kind === 'data' || m.kind === 'ap').reduce((m, p) => Math.max(m, dist(p.at, rack)), 0);
  if (longest > 60) findings.push({ status: 'warn', rule: 'channel', message: `A run is about ${num(longest + 10, 0)} m; copper data cable is limited to 90 m. Add a second cabinet on the far side.` });
  else findings.push({ status: 'pass', rule: 'channel', message: `The longest data run is within 90 m of copper cable.` });
  if (cameras > 0) findings.push({ status: 'info', rule: 'storage', message: `${cameras} camera${cameras === 1 ? '' : 's'} recording ${o.cameraMbps} Mbit/s for ${o.retentionDays} days need about ${num(storageTb, 1)} TB.` });
  findings.push({ status: 'info', rule: 'privacy', message: 'Cameras must not film neighbours or private rooms, and many places require a notice and a retention limit.' });
  const legend = [
    { kind: 'data', label: 'Data outlet' }, { kind: 'ap', label: 'Wi-Fi access point' }, { kind: 'cctv', label: 'Camera' }, { kind: 'reader', label: 'Card reader' },
    { kind: 'doorphone', label: 'Door phone' }, { kind: 'alarm', label: 'Alarm sensor' }, { kind: 'rack', label: 'Rack' },
  ].filter((l) => marks.some((m) => m.kind === l.kind));
  return {
    kind: 'lowvoltage',
    title: 'Data, CCTV and security',
    summary: [
      { label: 'Data outlets', value: String(totals.data) },
      { label: 'Access points', value: String(totals.ap) },
      { label: 'Cameras', value: String(cameras) },
      { label: 'Cable', value: `${num(cableMetres, 0)} m` },
    ],
    sections: [
      { title: 'By floor', columns: ['Level', 'Storeys', 'Data outlets', 'Access points', 'Cameras', 'Card readers', 'Door phones', 'Alarm sensors'], rows },
      {
        title: 'Whole building',
        columns: ['Item', 'Number'],
        rows: [['Data outlets', totals.data], ['Wi-Fi access points', totals.ap], ['Cameras', cameras], ['Card readers', totals.reader], ['Door phones', totals.doorphone], ['Alarm sensors', totals.alarm], ['Cat 6 cable, m', round(cableMetres, 0)], ['Rack, 9U to 42U', rackRoom ? (totals.data + totals.ap > 48 ? '42U' : totals.data + totals.ap > 24 ? '22U' : '9U wall rack') : 'none'], ['Recorder storage, TB', round(storageTb, 1)], ['Camera bandwidth, Mbit/s', round(bandwidth, 0)]],
      },
    ],
    findings,
    assumptions: [
      'Outlets: two in a living room or study, one in a bedroom; offices and shops one for every 10 m².',
      `One access point for every ${o.apCoverage} m² of floor, in the corridor or the middle of the floor.`,
      'Cat 6 cable to a rack on the ground floor, by a straight run along the walls, with 5.5 m for slack and the drop at both ends.',
      'A camera, a reader and a door phone at the entrance; a camera every 12 m of corridor; an alarm sensor in every ground-floor room.',
      `Recording ${o.cameraMbps} Mbit/s a camera for ${o.retentionDays} days.`,
    ],
    marks,
    legend,
    drawings: model.levels.map((l) => ({ levelId: l.levelId, name: l.name, svg: drawPlan(l.layout, marks.filter((m) => m.levelId === l.levelId), legend, `${l.name}: data, CCTV and security`) })),
    disclaimer: 'A first layout for pricing and coordination. A security consultant and the cabling contractor set camera views, cable routes and the final counts.',
  };
}
