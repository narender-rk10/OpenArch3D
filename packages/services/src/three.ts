/**
 * F-199: the services in 3D. Every run is a thin tube in its colour, with bright beads moving along it
 * the way its flow goes: power out from the board, water to the taps, waste down to the stack. It takes
 * three.js as an argument, so the tour and the studio share it without bundling three.js twice.
 */
import type { ExtraSystem } from '@openarch3d/spec';
import { isElectric, type Mark, type P3, type Run } from './calc.js';
import { addAlong, flowing as showFlow, flowLook, type FlowClock } from './flow.js';
import { deviceSolid, runSolid, type Place, type Tee, type Tones } from './solid.js';
import { flowLines, throughWalls, type LineKit } from './threads.js';

export { flowLook, type FlowLook } from './flow.js';
export { servicesInRoom } from './in-room.js';
export type { LineKit } from './threads.js';

type Three = typeof import('three');

export interface ServicesView {
  runs: Pick<Run, 'id' | 'system' | 'color' | 'size' | 'path3' | 'levelId' | 'circuitId' | 'group'>[];
  marks: (Partial<Pick<Mark, 'id'>> & Pick<Mark, 'system' | 'kind' | 'at' | 'z' | 'color' | 'levelId' | 'label' | 'group'> & { /** Where it stands, when worked out beforehand: see `wallPlacer`. */ place?: Place })[];
  /** The board's circuits, for the key: each circuit's cables are drawn in its colour. */
  circuitNames?: { id: string; name: string }[];
}

/** What to show: the wiring, the plumbing, one extra system (AC, solar, gas…), every one, or none. */
export type ServicesShow = 'electrical' | 'plumbing' | 'both' | 'extras' | 'none' | ExtraSystem;

/** F-218: the extra systems by name, as the walkthrough's picker lists them. */
export const EXTRA_NAMES: Record<ExtraSystem, string> = {
  hvac: 'AC & ventilation',
  tanks: 'Tanks & pumps',
  lowvoltage: 'Data & CCTV',
  solar: 'Solar',
  earthing: 'Earthing',
  fire: 'Fire safety',
  gas: 'Gas',
};
const RUN_WORDS: Record<Run['system'], string> = {
  cable: 'Cable',
  cold: 'Water pipe',
  hot: 'Hot water pipe',
  drain: 'Drain',
  vent: 'Vent or duct',
  refrigerant: 'Refrigerant pipe',
  condensate: 'Condensate drain',
  data: 'Data cable',
  gas: 'Gas pipe',
  earth: 'Earth conductor',
  dc: 'Solar DC cable',
};
const PLUMBING_WORDS: Partial<Record<Run['system'], string>> = { cold: 'Cold water', hot: 'Hot water', drain: 'Waste and drains', vent: 'Vent pipe' };
const partOf = (x: { system: string; group?: string | undefined }, electric: boolean): 'electrical' | 'plumbing' | 'extras' => (x.group ? 'extras' : electric ? 'electrical' : 'plumbing');

/** F-218: the services this home has, one per choice, in the order the picker lists them. */
export function servicesChoices(view: ServicesView): { id: ServicesShow; label: string }[] {
  const has = new Set<string>();
  for (const run of view.runs) has.add(run.group ?? partOf(run, isElectric(run.system)));
  for (const mark of view.marks) has.add(mark.group ?? mark.system);
  const out: { id: ServicesShow; label: string }[] = [];
  if (has.has('electrical')) out.push({ id: 'electrical', label: 'Electrical' });
  if (has.has('plumbing')) out.push({ id: 'plumbing', label: 'Plumbing' });
  for (const id of Object.keys(EXTRA_NAMES) as ExtraSystem[]) if (has.has(id)) out.push({ id, label: EXTRA_NAMES[id] });
  return out;
}

/** F-243: one colour for all wiring, when it is shown among the pipes: circuits have blues, reds and browns too. */
export const WIRING_COLOR = '#d18b00';
export function plainWiring<R extends Pick<Run, 'system' | 'color' | 'group'>, M extends Pick<Mark, 'system' | 'kind' | 'color' | 'group'>>(runs: readonly R[], marks: readonly M[]): { runs: R[]; marks: M[] } {
  return {
    runs: runs.map((r) => (r.system === 'cable' && !r.group ? { ...r, color: WIRING_COLOR } : r)),
    marks: marks.map((m) => (m.system === 'electrical' && !m.group && m.kind !== 'board' && m.color !== '#8a8f98' ? { ...m, color: WIRING_COLOR } : m)),
  };
}

/** F-218: what each colour means for what is shown: the circuits of the wiring, the water and waste of the plumbing. */
export function servicesLegend(view: ServicesView, show: ServicesShow): { color: string; label: string }[] {
  if (show === 'none') return [];
  const shown = (x: { system: string; group?: string | undefined }, electric: boolean) =>
    show === 'both' || (x.group ? show === 'extras' || show === x.group : show === (electric ? 'electrical' : 'plumbing'));
  const out = new Map<string, string>();
  const add = (color: string, label: string) => {
    if (!out.has(color)) out.set(color, label);
  };
  // Circuits of the same name (three "Power: Kitchen") are told apart by number, as the board's schedule does.
  const count = new Map<string, number>();
  for (const c of view.circuitNames ?? []) count.set(c.name, (count.get(c.name) ?? 0) + 1);
  const seen = new Map<string, number>();
  const names = new Map(
    (view.circuitNames ?? []).map((c) => {
      const n = (seen.get(c.name) ?? 0) + 1;
      seen.set(c.name, n);
      return [c.id, count.get(c.name)! > 1 ? `${c.name} ${n}` : c.name];
    }),
  );
  for (const run of view.runs) {
    if (!shown(run, isElectric(run.system))) continue;
    if (run.group) add(run.color, `${EXTRA_NAMES[run.group]}: ${RUN_WORDS[run.system].toLowerCase()}`);
    else if (run.system === 'cable') add(run.color, run.circuitId && names.has(run.circuitId) ? `Circuit: ${names.get(run.circuitId)}` : 'Cable');
    else add(run.color, PLUMBING_WORDS[run.system] ?? RUN_WORDS[run.system]);
  }
  for (const mark of view.marks) {
    if (!shown(mark, mark.system === 'electrical')) continue;
    if (mark.kind === 'board') add(mark.color, 'Distribution board');
    else if (mark.system === 'electrical' && !mark.group && mark.color === '#8a8f98') add(mark.color, 'Point not on a circuit yet');
  }
  return [...out].map(([color, label]) => ({ color, label }));
}

/** F-237: a pipe, duct, cable or device in the scene, by the name the plan knows it by. */
export interface ServicePart {
  kind: 'run' | 'mark';
  id: string;
  levelId: string;
  object: import('three').Object3D;
}

export interface ServicesObject {
  /** What can be picked, when drawn as solids. Hidden ones have `object.visible` off. */
  parts: ServicePart[];
  /** Only the runs in this colour, or every one. */
  only(color: string | null): void;
  /** Show the moving flow, or not. */
  flow(on: boolean): void;
  group: import('three').Group;
  /** Move the flows on. */
  update(dt: number): void;
  /** Seconds the flow has run. */
  time(): number;
  /** Show the electrical, the plumbing, both, or none. */
  show(system: ServicesShow): void;
  /** Only this level's services, or every level's. */
  level(levelId: string | null): void;
  dispose(): void;
}

const RADIUS: Record<Run['system'], number> = { cable: 0.012, cold: 0.016, hot: 0.016, drain: 0.032, vent: 0.025, refrigerant: 0.014, condensate: 0.012, data: 0.008, gas: 0.012, earth: 0.01, dc: 0.01 };
/** F-207: a run's real radius from its size, where the size names one (uPVC 110, CPVC 32, 150 mm duct). */
const radiusOf = (run: Pick<Run, 'system' | 'size'>) => {
  if (isElectric(run.system)) return RADIUS[run.system];
  const mm = Number(/(\d+(?:\.\d+)?)\s*mm|(?:uPVC|CPVC|PVC|PE|HDPE|GI)\s*(\d+)/.exec(run.size)?.slice(1).find(Boolean) ?? 0);
  return mm >= 10 && mm <= 600 ? mm / 2000 : RADIUS[run.system];
};

const SPEED: Record<Run['system'], number> = { cable: 1.6, cold: 0.9, hot: 0.9, drain: 0.6, vent: 0.3, refrigerant: 0.7, condensate: 0.4, data: 2.4, gas: 0.6, earth: 0.2, dc: 1.6 };
const GAP: Record<Run['system'], number> = { cable: 0.35, cold: 0.4, hot: 0.4, drain: 0.5, vent: 0.8, refrigerant: 0.4, condensate: 0.5, data: 0.3, gas: 0.5, earth: 0.8, dc: 0.35 };

/**
 * Build the services. `to` turns plan metres (east, north, up) into the scene's coordinates; by default
 * y is up and north is -z. `xray` draws them over walls, for a walkthrough. `solid` (F-237) draws them as they
 * are built: real sizes, fittings and devices, lit by the scene; it says where a mark's floor is and which way it faces.
 * With `lines` each run also has a line that is seen from far off, with its flow moving along it (F-252).
 */
export function buildServices(THREE: Three, view: ServicesView, opts: { to?: (x: number, y: number, z: number) => import('three').Vector3; xray?: boolean; solid?: { place: (mark: ServicesView['marks'][number]) => Place }; lines?: LineKit } = {}): ServicesObject {
  const to = opts.to ?? ((x: number, y: number, z: number) => new THREE.Vector3(x, z, -y));
  const group = new THREE.Group();
  group.name = 'services';
  const disposables: { dispose(): void }[] = [];
  const material = (color: string, opacity = 1) => {
    const m = new THREE.MeshBasicMaterial({ color, transparent: opacity < 1 || !!opts.xray, opacity, depthTest: !opts.xray, depthWrite: !opts.xray });
    disposables.push(m);
    return m;
  };
  const materials = new Map<string, import('three').MeshBasicMaterial>();
  const shared = (color: string, opacity = 1) => {
    const key = `${color}|${opacity}`;
    let m = materials.get(key);
    if (!m) materials.set(key, (m = material(color, opacity)));
    return m;
  };
  interface Flow {
    points: import('three').Vector3[];
    lengths: number[];
    total: number;
    beads: number;
    offset: number;
    speed: number;
    system: Run['system'];
    radius: number;
    levelId: string;
    mesh: import('three').InstancedMesh;
    start: number;
  }
  const flows: Flow[] = [];
  const parts: { object: import('three').Object3D; system: 'electrical' | 'plumbing' | 'extras'; group?: ExtraSystem | undefined; levelId: string; run?: ServicesView['runs'][number] }[] = [];
  const lines = opts.lines ? flowLines(THREE, opts.lines, { to, through: !!opts.xray }) : null;
  if (lines) group.add(lines.group);

  // Beads: one instanced mesh per colour, so a home of a thousand beads is a handful of draw calls.
  const byColor = new Map<string, { count: number; system: Run['system']; levelIds: Set<string>; extra: boolean; group?: ExtraSystem | undefined }>();
  const prepared = view.runs
    .map((run) => {
      const points = run.path3.map((p: P3) => to(p[0], p[1], p[2]));
      const lengths = points.slice(1).map((p, i) => p.distanceTo(points[i]!));
      const total = lengths.reduce((s, l) => s + l, 0);
      return { run, points, lengths, total };
    })
    .filter((x) => x.total > 0.02);
  // F-243: a solid pipe shows its own flow, so it needs no beads.
  for (const { run, total } of opts.solid ? [] : prepared) {
    const key = `${run.color}|${run.system}`;
    const entry = byColor.get(key) ?? { count: 0, system: run.system, levelIds: new Set<string>(), extra: !!run.group, group: run.group };
    entry.count += Math.max(1, Math.floor(total / GAP[run.system]));
    entry.levelIds.add(run.levelId);
    byColor.set(key, entry);
  }
  const beadGeometry = new THREE.SphereGeometry(1, 8, 6);
  disposables.push(beadGeometry);
  const beadMeshes = new Map<string, { mesh: import('three').InstancedMesh; used: number }>();
  for (const [key, { count, system, extra, group: extraGroup }] of byColor) {
    const color = new THREE.Color(key.split('|')[0]!).lerp(new THREE.Color('#ffffff'), system === 'drain' ? 0.25 : 0.55);
    const mesh = new THREE.InstancedMesh(beadGeometry, shared(`#${color.getHexString()}`), count);
    mesh.frustumCulled = false;
    mesh.renderOrder = 11;
    group.add(mesh);
    beadMeshes.set(key, { mesh, used: 0 });
    parts.push({ object: mesh, system: extra ? 'extras' : isElectric(system) ? 'electrical' : 'plumbing', group: extraGroup, levelId: '*' });
  }

  // F-207: fittings. Every turn is a bend of a few diameters' radius; a pipe's bends and tees wear collars,
  // the sockets of real fittings, a little fatter than the pipe.
  const collars = new Map<string, { matrices: import('three').Matrix4[]; system: Run['system']; extra: boolean; group?: ExtraSystem | undefined; color: string; levelId: string }>();
  const collar = (run: (typeof prepared)[number]['run'], at: import('three').Vector3, along: import('three').Vector3, radius: number) => {
    if (isElectric(run.system)) return;
    // By system and level too, so hiding either takes its fittings with it.
    const key = `${run.color}|${run.group ?? run.system}|${run.levelId}`;
    const entry = collars.get(key) ?? { matrices: [], system: run.system, extra: !!run.group, group: run.group, color: run.color, levelId: run.levelId };
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), along.clone().normalize());
    entry.matrices.push(new THREE.Matrix4().compose(at, q, new THREE.Vector3(radius * 1.3, radius * 2.2, radius * 1.3)));
    collars.set(key, entry);
  };
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  disposables.push(unitBox);
  const picks: ServicePart[] = [];
  const lit = new Map<string, import('three').MeshStandardMaterial>();
  const matter = (color: string, roughness: number, metalness: number, more: import('three').MeshStandardMaterialParameters = {}) => {
    const key = `${color}|${roughness}|${metalness}`;
    let m = lit.get(key);
    if (!m) {
      lit.set(key, (m = new THREE.MeshStandardMaterial({ color, roughness, metalness, ...more })));
      disposables.push(m);
    }
    return m;
  };
  const clock: FlowClock = { time: { value: 0 }, on: { value: 1 } };
  /** The matter of a run: its own for each system, as what moves in them differs. */
  const pipes = new Map<string, import('three').MeshStandardMaterial>();
  const pipe = (run: (typeof prepared)[number]['run'], color: string, roughness: number, metalness: number) => {
    const look = flowLook(run.system);
    if (!look) return matter(color, roughness, metalness);
    const key = `${run.system}|${color}|${roughness}|${metalness}`;
    let m = pipes.get(key);
    if (!m) {
      pipes.set(key, (m = new THREE.MeshStandardMaterial({ color, roughness, metalness })));
      showFlow(m, look, clock);
      disposables.push(m);
    }
    return m;
  };
  /** Where a run leaves another of its network part-way along: the tee its first piece starts from. */
  const teeOf = (own: (typeof prepared)[number], start: import('three').Vector3): Tee | undefined => {
    for (const other of prepared) {
      if (other === own || other.run.system !== own.run.system || other.run.levelId !== own.run.levelId || other.run.color !== own.run.color) continue;
      for (let i = 1; i < other.points.length; i++) {
        const [a, b] = [other.points[i - 1]!, other.points[i]!];
        const along = b.clone().sub(a);
        const length = along.length();
        if (length < 0.02) continue;
        along.divideScalar(length);
        const at = start.clone().sub(a).dot(along);
        if (at < 0.02 || at > length - 0.02 || a.clone().addScaledVector(along, at).distanceTo(start) > 0.05) continue;
        return { along, parent: other.run };
      }
    }
    return undefined;
  };
  for (const { run, points, lengths, total } of prepared) {
    if (opts.solid) {
      const own = prepared.find((p) => p.run === run)!;
      // A drain joins its network at its last point: built from there, so its tee is at the start like the others'.
      const from = run.system === 'drain' ? [...points].reverse() : points;
      const geometry = runSolid(THREE, run, from, teeOf(own, from[0]!));
      addAlong(THREE, geometry, points);
      disposables.push(geometry);
      const duct = /duct/.test(run.size);
      const mesh = new THREE.Mesh(geometry, duct ? pipe(run, `#${new THREE.Color(run.color).lerp(new THREE.Color('#d5dade'), 0.45).getHexString()}`, 0.42, 0.35) : run.system === 'refrigerant' ? pipe(run, run.color, 0.35, 0.5) : pipe(run, run.color, 0.5, 0));
      group.add(mesh);
      parts.push({ object: mesh, system: run.group ? 'extras' : isElectric(run.system) ? 'electrical' : 'plumbing', group: run.group, levelId: run.levelId, run });
      if (run.id) picks.push({ kind: 'run', id: run.id, levelId: run.levelId, object: mesh });
      continue;
    }
    // F-207: a rectangular duct (950 × 250 mm) as straight sheet-metal boxes square to its run, a block at
    // each turn, and a flange at every joint of its 1.2 m sections.
    const rect = /(\d+) × (\d+) mm/.exec(run.size);
    if (rect) {
      const w = Number(rect[1]) / 1000;
      const h = Number(rect[2]) / 1000;
      const duct = new THREE.Group();
      duct.name = 'duct';
      const body = shared(run.color, opts.xray ? 0.6 : 1);
      const flange = shared(`#${new THREE.Color(run.color).lerp(new THREE.Color('#ffffff'), 0.35).getHexString()}`, opts.xray ? 0.6 : 1);
      const piece = (at: import('three').Vector3, size: [number, number, number], yaw: number, material: import('three').Material) => {
        const m = new THREE.Mesh(unitBox, material);
        m.position.copy(at);
        m.scale.set(...size);
        m.rotation.y = yaw;
        m.renderOrder = 10;
        duct.add(m);
      };
      let yaw = 0;
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1]!;
        const d = points[i]!.clone().sub(a);
        const len = d.length();
        if (len < 1e-3) continue;
        const vertical = Math.abs(d.y) > 0.9 * len;
        if (!vertical) yaw = Math.atan2(-d.z, d.x);
        const mid = a.clone().addScaledVector(d, 0.5);
        // Along the run: its length one way, the width across and the depth up.
        piece(mid, vertical ? [w, len, h] : [len, h, w], yaw, body);
        const joints = Math.floor(len / 1.2);
        for (let j = 1; j <= joints; j++) {
          const at = a.clone().addScaledVector(d, (j * 1.2) / len);
          piece(at, vertical ? [w + 0.03, 0.02, h + 0.03] : [0.02, h + 0.03, w + 0.03], yaw, flange);
        }
        // The elbow: a block as wide as the duct where the next leg turns off.
        if (i < points.length - 1) piece(points[i]!, vertical ? [w, h, h] : [w, h, w], yaw, body);
      }
      group.add(duct);
      parts.push({ object: duct, system: run.group ? 'extras' : 'plumbing', group: run.group, levelId: run.levelId });
      // The air's beads run inside: seen only when the building is see-through.
      const slot = beadMeshes.get(`${run.color}|${run.system}`)!;
      const beads = Math.max(1, Math.floor(total / GAP[run.system]));
      flows.push({ points, lengths, total, beads, offset: 0, speed: SPEED[run.system], system: run.system, radius: Math.min(w, h) / 4, levelId: run.levelId, mesh: slot.mesh, start: slot.used });
      slot.used += beads;
      continue;
    }
    const radius = radiusOf(run);
    const path = new THREE.CurvePath<import('three').Vector3>();
    let from = points[0]!.clone();
    for (let i = 1; i < points.length; i++) {
      const corner = points[i]!;
      const next = points[i + 1];
      const into = corner.clone().sub(points[i - 1]!);
      const out = next ? next.clone().sub(corner) : null;
      const turn = out && into.length() > 1e-4 && out.length() > 1e-4 ? into.clone().normalize().dot(out.clone().normalize()) : 1;
      if (!out || turn > 0.985) {
        if (!next) path.add(new THREE.LineCurve3(from, corner));
        continue;
      }
      // Bend radius: four diameters for pipes, less for cable in conduit, never more than 40% of either leg.
      const bend = Math.min(radius * (isElectric(run.system) ? 6 : 4), into.length() * 0.4, out.length() * 0.4);
      const a = corner.clone().addScaledVector(into.clone().normalize(), -bend);
      const b = corner.clone().addScaledVector(out.clone().normalize(), bend);
      if (from.distanceTo(a) > 1e-4) path.add(new THREE.LineCurve3(from, a));
      path.add(new THREE.QuadraticBezierCurve3(a, corner, b));
      collar(run, a, into, radius);
      collar(run, b, out, radius);
      from = b;
    }
    // A tee where a run leaves another of its colour part-way along it.
    const start = points[0]!;
    if (prepared.some((o) => o.run !== run && o.run.color === run.color && o.points.some((q, k) => k > 0 && k < o.points.length - 1 && q.distanceTo(start) < 0.05))) collar(run, start, points[1]!.clone().sub(start), radius);
    const segments = Math.max(2, Math.min(240, points.length * 8));
    const tube = new THREE.TubeGeometry(path, segments, radius, isElectric(run.system) ? 6 : 10, false);
    disposables.push(tube);
    const mesh = new THREE.Mesh(tube, shared(run.color, opts.xray ? 0.85 : 1));
    mesh.renderOrder = 10;
    group.add(mesh);
    parts.push({ object: mesh, system: run.group ? 'extras' : isElectric(run.system) ? 'electrical' : 'plumbing', group: run.group, levelId: run.levelId });
    const slot = beadMeshes.get(`${run.color}|${run.system}`)!;
    const beads = Math.max(1, Math.floor(total / GAP[run.system]));
    flows.push({ points, lengths, total, beads, offset: 0, speed: SPEED[run.system], system: run.system, radius, levelId: run.levelId, mesh: slot.mesh, start: slot.used });
    slot.used += beads;
  }

  const collarGeometry = new THREE.CylinderGeometry(1, 1, 1, 12);
  disposables.push(collarGeometry);
  for (const { matrices, system, extra, group: extraGroup, color, levelId } of collars.values()) {
    const mesh = new THREE.InstancedMesh(collarGeometry, shared(`#${new THREE.Color(color).lerp(new THREE.Color('#ffffff'), 0.25).getHexString()}`), matrices.length);
    matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.renderOrder = 10;
    mesh.name = 'fittings';
    group.add(mesh);
    parts.push({ object: mesh, system: extra ? 'extras' : isElectric(system) ? 'electrical' : 'plumbing', group: extraGroup, levelId });
  }

  // The points themselves: boxes on walls, discs in ceilings, and the board, stack and tank bigger.
  const box = new THREE.BoxGeometry(1, 1, 1);
  disposables.push(box);
  const shapes = opts.solid && { box: new THREE.BoxGeometry(1, 1, 1), drum: new THREE.CylinderGeometry(0.5, 0.5, 1, 24), ball: new THREE.SphereGeometry(0.5, 20, 14) };
  if (shapes) disposables.push(...Object.values(shapes));
  const tones: Tones | null = opts.solid
    ? {
        body: matter('#f6f5f1', 0.4, 0),
        dark: matter('#3b4147', 0.6, 0.1),
        metal: matter('#b4bac0', 0.35, 0.55),
        lamp: matter('#fff3cf', 0.6, 0, { emissive: '#ffd88a', emissiveIntensity: 0.7 }),
        water: matter('#a9cfe6', 0.15, 0.05),
        accent: (color) => matter(color, 0.5, 0),
      }
    : null;
  for (const m of view.marks) {
    if (shapes && tones && opts.solid) {
      const object = deviceSolid(THREE, m, tones, opts.solid.place(m), to, shapes);
      object.name = m.label;
      group.add(object);
      parts.push({ object, system: m.group ? 'extras' : m.system, group: m.group, levelId: m.levelId });
      if (m.id) picks.push({ kind: 'mark', id: m.id, levelId: m.levelId, object });
      continue;
    }
    const big = m.kind === 'board' || m.kind === 'tank' || m.kind === 'stack' || m.kind === 'outlet';
    const size = m.kind === 'board' ? [0.45, 0.6, 0.12] : m.kind === 'tank' ? [1.1, 0.9, 1.1] : big ? [0.3, 0.3, 0.3] : m.system === 'plumbing' ? [0.16, 0.16, 0.16] : [0.1, 0.1, 0.05];
    const mesh = new THREE.Mesh(box, shared(m.color, m.kind === 'tank' ? 0.9 : 1));
    mesh.scale.set(size[0]!, size[1]!, size[2]!);
    mesh.position.copy(to(m.at[0], m.at[1], m.z));
    mesh.renderOrder = 12;
    mesh.name = m.label;
    group.add(mesh);
    parts.push({ object: mesh, system: m.group ? 'extras' : m.system, group: m.group, levelId: m.levelId });
  }

  if (opts.solid && opts.xray) for (const m of [...lit.values(), ...pipes.values()]) throughWalls(m);

  const matrix = new THREE.Matrix4();
  const at = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const place = (f: Flow) => {
    // Beads stand just proud of the pipe, so the flow shows even in a wide drain.
    const r = isElectric(f.system) ? f.radius * 2.6 : Math.max(f.radius * 1.15, RADIUS[f.system] * 1.7);
    scale.set(r, r, r);
    for (let b = 0; b < f.beads; b++) {
      let d = (f.offset + (b * f.total) / f.beads) % f.total;
      let i = 0;
      while (i < f.lengths.length - 1 && d > f.lengths[i]!) d -= f.lengths[i++]!;
      const l = f.lengths[i] || 1;
      at.copy(f.points[i]!).lerp(f.points[i + 1] ?? f.points[i]!, Math.min(1, d / l));
      matrix.compose(at, quat, scale);
      f.mesh.setMatrixAt(f.start + b, matrix);
    }
  };
  let shownSystem: ServicesShow = 'both';
  let shownLevel: string | null = null;
  let shownColor: string | null = null;
  let flowing = true;
  const beadObjects = new Set<import('three').Object3D>([...beadMeshes.values()].map((b) => b.mesh));
  const apply = () => {
    for (const p of parts) {
      // Both shows everything; extras shows only the extra systems; an extra's name shows only that one.
      const systemOk = shownSystem === 'both' || shownSystem === p.system || (p.group !== undefined && shownSystem === p.group);
      const levelOk = p.levelId === '*' || shownLevel === null || p.levelId === shownLevel;
      p.object.visible = systemOk && levelOk && (flowing || !beadObjects.has(p.object)) && (!p.run || !shownColor || p.run.color === shownColor);
    }
    if (lines) {
      lines.set(parts.flatMap((p) => (p.run && p.object.visible ? [p.run] : [])), `${shownSystem}|${shownLevel}|${shownColor}`);
      lines.flow(flowing);
      lines.sweep(clock.time.value);
    }
    // Beads of a hidden level are shrunk away rather than given their own meshes.
    // Those of a level shown again are put back here, for a flow that is paused.
    for (const f of flows) {
      if (shownLevel === null || f.levelId === shownLevel) place(f);
      else {
        matrix.makeScale(0, 0, 0);
        for (let b = 0; b < f.beads; b++) f.mesh.setMatrixAt(f.start + b, matrix);
      }
      f.mesh.instanceMatrix.needsUpdate = true;
    }
  };
  for (const f of flows) place(f);
  for (const { mesh } of beadMeshes.values()) mesh.instanceMatrix.needsUpdate = true;
  apply();
  return {
    group,
    parts: picks,
    time: () => clock.time.value,
    only(color) {
      shownColor = color;
      apply();
    },
    flow(on) {
      flowing = on;
      clock.on.value = on ? 1 : 0;
      apply();
    },
    update(dt: number) {
      if (shownSystem === 'none' || !flowing) return;
      // Long before the numbers get too large for the shader to be smooth.
      clock.time.value = (clock.time.value + dt) % 3600;
      lines?.sweep(clock.time.value);
      for (const f of flows) {
        if (shownLevel !== null && f.levelId !== shownLevel) continue;
        f.offset = (f.offset + dt * f.speed) % f.total;
        place(f);
      }
      for (const { mesh } of beadMeshes.values()) mesh.instanceMatrix.needsUpdate = true;
    },
    show(system) {
      shownSystem = system;
      group.visible = system !== 'none';
      apply();
    },
    level(levelId) {
      shownLevel = levelId;
      apply();
    },
    dispose() {
      for (const d of disposables) d.dispose();
      lines?.dispose();
      group.clear();
    },
  };
}
