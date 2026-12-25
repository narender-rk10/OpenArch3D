/**
 * F-200: a city's utilities in 3D. Each main is a run of instanced cylinders at its depth under the road,
 * thicker for a bigger bore, with beads moving the way it flows; streetlights, hydrants, transformers and
 * towers stand on the ground, and the plants are blocks in their colour. Thousands of pieces draw in a few
 * calls. It takes three.js as an argument, so the tour and the studio share it.
 */
import type { CityMark, CityRun } from './calc.js';
import type { UtilityNetwork } from '@openarch3d/spec';
import { NETWORK_LABELS } from './rates.js';

type Three = typeof import('three');
type V3 = import('three').Vector3;

export interface UtilitiesView {
  runs: Pick<CityRun, 'network' | 'role' | 'color' | 'dia' | 'path3'>[];
  marks: Pick<CityMark, 'network' | 'kind' | 'at' | 'color' | 'height' | 'label' | 'facilityId'>[];
}

export interface UtilitiesObject {
  group: import('three').Group;
  update(dt: number): void;
  /** Show these networks, or none. */
  show(networks: readonly UtilityNetwork[] | 'none'): void;
  dispose(): void;
}

/** F-218: the networks this area has, in the order the walkthrough's picker lists them. */
export function utilitiesChoices(view: UtilitiesView): { id: UtilityNetwork; label: string }[] {
  const has = new Set<string>([...view.runs.map((r) => r.network), ...view.marks.map((m) => m.network)]);
  return (Object.keys(NETWORK_LABELS) as UtilityNetwork[]).filter((n) => has.has(n)).map((id) => ({ id, label: NETWORK_LABELS[id] }));
}

const ROLE_WORDS: Record<CityRun['role'], string> = { trunk: 'trunk main', main: 'main', service: 'service pipe', raw: 'raw water', ht: 'high-voltage line', lt: 'low-voltage line', route: 'route' };

/** F-218: what each colour means for the networks shown. */
export function utilitiesLegend(view: UtilitiesView, networks: readonly UtilityNetwork[]): { color: string; label: string }[] {
  const out = new Map<string, string>();
  const many = networks.length > 1;
  for (const run of view.runs) {
    if (!networks.includes(run.network as UtilityNetwork) || out.has(run.color)) continue;
    const name = NETWORK_LABELS[run.network as UtilityNetwork] ?? run.network;
    // One network: each colour is one kind of its pipe or line. Several: each colour is a network.
    out.set(run.color, many ? name : `${name}: ${ROLE_WORDS[run.role]}`);
  }
  for (const mark of view.marks) {
    if (!networks.includes(mark.network as UtilityNetwork) || out.has(mark.color)) continue;
    out.set(mark.color, `${NETWORK_LABELS[mark.network as UtilityNetwork] ?? mark.network}: ${mark.label ?? mark.kind}`);
  }
  return [...out].map(([color, label]) => ({ color, label }));
}

const SPEED: Record<UtilityNetwork, number> = { water: 5, sewer: 3, storm: 4, power: 12, streetlight: 0, gas: 5, telecom: 15, waste: 8 };
const GAP = 14;
const MOST_BEADS = 24_000;

export function buildUtilities(THREE: Three, view: UtilitiesView, opts: { to?: (x: number, y: number, z: number) => V3; xray?: boolean; exaggerate?: number } = {}): UtilitiesObject {
  const to = opts.to ?? ((x: number, y: number, z: number) => new THREE.Vector3(x, z, -y));
  const grow = opts.exaggerate ?? 2.5;
  const group = new THREE.Group();
  group.name = 'utilities';
  const disposables: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(x: T) => (disposables.push(x), x);
  const materials = new Map<string, import('three').MeshBasicMaterial>();
  const mat = (color: string, opacity = 0.9) => {
    const k = `${color}|${opacity}`;
    let m = materials.get(k);
    if (!m) materials.set(k, (m = keep(new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: !opts.xray, depthWrite: !opts.xray }))));
    return m;
  };
  const parts: { object: import('three').Object3D; network: UtilityNetwork | 'fire' | 'transit' }[] = [];
  const cylinder = keep(new THREE.CylinderGeometry(1, 1, 1, 8, 1, false));
  const sphere = keep(new THREE.SphereGeometry(1, 8, 6));
  const box = keep(new THREE.BoxGeometry(1, 1, 1));
  const up = new THREE.Vector3(0, 1, 0);
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const sc = new THREE.Vector3();
  const mid = new THREE.Vector3();
  const dir = new THREE.Vector3();

  // Pipes: one instanced mesh per network colour.
  interface Seg {
    a: V3;
    b: V3;
    r: number;
  }
  const byColor = new Map<string, { network: UtilityNetwork; segs: Seg[] }>();
  interface Flow {
    points: V3[];
    lengths: number[];
    total: number;
    beads: number;
    start: number;
    key: string;
    offset: number;
    speed: number;
    r: number;
  }
  const flows: Flow[] = [];
  const beadCount = new Map<string, number>();
  let beadsLeft = MOST_BEADS;
  for (const run of view.runs) {
    const key = `${run.color}|${run.network}`;
    const entry = byColor.get(key) ?? { network: run.network, segs: [] };
    byColor.set(key, entry);
    const r = Math.max(0.12, (run.dia / 2000) * grow) * (run.role === 'service' ? 0.6 : 1);
    const points = run.path3.map((p) => to(p[0], p[1], p[2]));
    for (let i = 1; i < points.length; i++) if (points[i]!.distanceTo(points[i - 1]!) > 0.01) entry.segs.push({ a: points[i - 1]!, b: points[i]!, r });
    if (run.role === 'service' || run.role === 'route' || SPEED[run.network] === 0) continue;
    const lengths = points.slice(1).map((p, i) => p.distanceTo(points[i]!));
    const total = lengths.reduce((s, l) => s + l, 0);
    const beads = Math.min(beadsLeft, Math.floor(total / GAP));
    if (beads < 1) continue;
    beadsLeft -= beads;
    flows.push({ points, lengths, total, beads, start: beadCount.get(key) ?? 0, key, offset: 0, speed: SPEED[run.network], r: r * 1.6 });
    beadCount.set(key, (beadCount.get(key) ?? 0) + beads);
  }
  for (const [key, { network, segs }] of byColor) {
    if (!segs.length) continue;
    const mesh = new THREE.InstancedMesh(cylinder, mat(key.split('|')[0]!), segs.length);
    segs.forEach((s, i) => {
      mid.copy(s.a).add(s.b).multiplyScalar(0.5);
      dir.copy(s.b).sub(s.a);
      const len = dir.length();
      q.setFromUnitVectors(up, dir.normalize());
      sc.set(s.r, len, s.r);
      m4.compose(mid, q, sc);
      mesh.setMatrixAt(i, m4);
    });
    mesh.renderOrder = 10;
    group.add(mesh);
    parts.push({ object: mesh, network });
  }
  const beadMeshes = new Map<string, import('three').InstancedMesh>();
  for (const [key, count] of beadCount) {
    const [color, network] = key.split('|') as [string, UtilityNetwork];
    const c = new THREE.Color(color).lerp(new THREE.Color('#ffffff'), 0.6);
    const mesh = new THREE.InstancedMesh(sphere, mat(`#${c.getHexString()}`, 1), count);
    mesh.frustumCulled = false;
    mesh.renderOrder = 11;
    group.add(mesh);
    beadMeshes.set(key, mesh);
    parts.push({ object: mesh, network });
  }

  // Things on the ground, instanced by kind.
  const SHAPES: Record<string, { geo: import('three').BufferGeometry; size: (h: number) => [number, number, number] }> = {
    light: { geo: cylinder, size: (h) => [0.12, h, 0.12] },
    hydrant: { geo: cylinder, size: () => [0.25, 0.9, 0.25] },
    transformer: { geo: box, size: () => [2.4, 2.2, 1.6] },
    tower: { geo: cylinder, size: (h) => [0.5, h, 0.5] },
    bin: { geo: box, size: () => [1.6, 1.4, 1.2] },
    lift: { geo: box, size: () => [5, 3, 5] },
  };
  const groups = new Map<string, CityMarkLike[]>();
  type CityMarkLike = UtilitiesView['marks'][number];
  for (const m of view.marks) {
    if (m.facilityId) continue;
    const k = `${m.kind}|${m.color}|${m.network}`;
    const list = groups.get(k) ?? [];
    list.push(m);
    groups.set(k, list);
  }
  for (const [k, list] of groups) {
    const [kind, color, network] = k.split('|') as [string, string, UtilityNetwork];
    const shape = SHAPES[kind];
    if (!shape) continue;
    const mesh = new THREE.InstancedMesh(shape.geo, mat(color, 1), list.length);
    list.forEach((m, i) => {
      const [sx, sy, sz] = shape.size(m.height ?? 1);
      const at = to(m.at[0], m.at[1], sy / 2);
      m4.compose(at, new THREE.Quaternion(), sc.set(sx, sy, sz));
      mesh.setMatrixAt(i, m4);
    });
    group.add(mesh);
    parts.push({ object: mesh, network });
    if (kind === 'light') {
      // The lamps themselves, warm, at the top of each pole.
      const lamps = new THREE.InstancedMesh(sphere, mat('#fff3c4', 1), list.length);
      list.forEach((m, i) => {
        m4.compose(to(m.at[0], m.at[1], m.height ?? 9), new THREE.Quaternion(), sc.set(0.45, 0.25, 0.45));
        lamps.setMatrixAt(i, m4);
      });
      group.add(lamps);
      parts.push({ object: lamps, network });
    }
  }
  for (const m of view.marks) {
    if (!m.facilityId) continue;
    const h = m.height ?? 4;
    const mesh = new THREE.Mesh(box, mat(m.color, opts.xray ? 0.45 : 0.95));
    const size = m.kind === 'reservoir' ? [10, 6, 10] : [14, h, 10];
    mesh.scale.set(size[0]!, size[1]!, size[2]!);
    mesh.position.copy(to(m.at[0], m.at[1], m.kind === 'reservoir' ? h + 3 : h / 2));
    mesh.name = m.label;
    group.add(mesh);
    parts.push({ object: mesh, network: m.network });
    if (m.kind === 'reservoir') {
      const stem = new THREE.Mesh(cylinder, mat('#90a4ae', 1));
      stem.scale.set(1.5, h, 1.5);
      stem.position.copy(to(m.at[0], m.at[1], h / 2));
      group.add(stem);
      parts.push({ object: stem, network: m.network });
    }
  }

  const at = new THREE.Vector3();
  const place = (f: Flow) => {
    const mesh = beadMeshes.get(f.key)!;
    sc.set(f.r, f.r, f.r);
    for (let b = 0; b < f.beads; b++) {
      let d = (f.offset + (b * f.total) / f.beads) % f.total;
      let i = 0;
      while (i < f.lengths.length - 1 && d > f.lengths[i]!) d -= f.lengths[i++]!;
      at.copy(f.points[i]!).lerp(f.points[i + 1] ?? f.points[i]!, Math.min(1, d / (f.lengths[i] || 1)));
      m4.compose(at, q.identity(), sc);
      mesh.setMatrixAt(f.start + b, m4);
    }
  };
  for (const f of flows) place(f);
  for (const mesh of beadMeshes.values()) mesh.instanceMatrix.needsUpdate = true;
  let shown: Set<string> | null = null;
  return {
    group,
    update(dt) {
      if (shown && shown.size === 0) return;
      for (const f of flows) {
        f.offset = (f.offset + dt * f.speed) % f.total;
        place(f);
      }
      for (const mesh of beadMeshes.values()) mesh.instanceMatrix.needsUpdate = true;
    },
    show(networks) {
      shown = new Set(networks === 'none' ? [] : networks);
      if (shown.has('water')) shown.add('fire');
      shown.add('transit');
      group.visible = networks !== 'none';
      for (const p of parts) p.object.visible = shown.has(p.network);
    },
    dispose() {
      for (const d of disposables) d.dispose();
      group.clear();
    },
  };
}
