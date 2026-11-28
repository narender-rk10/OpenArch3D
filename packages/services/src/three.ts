/**
 * F-199: the services in 3D. Every run is a thin tube in its colour, with bright beads moving along it
 * the way its flow goes: power out from the board, water to the taps, waste down to the stack. It takes
 * three.js as an argument, so the tour and the studio share it without bundling three.js twice.
 */
import type { Mark, P3, Run } from './calc.js';

type Three = typeof import('three');

export interface ServicesView {
  runs: Pick<Run, 'system' | 'color' | 'size' | 'path3' | 'levelId' | 'circuitId'>[];
  marks: Pick<Mark, 'system' | 'kind' | 'at' | 'z' | 'color' | 'levelId' | 'label'>[];
}

export interface ServicesObject {
  group: import('three').Group;
  /** Move the flows on. */
  update(dt: number): void;
  /** Show the electrical, the plumbing, both, or none. */
  show(system: 'electrical' | 'plumbing' | 'both' | 'none'): void;
  /** Only this level's services, or every level's. */
  level(levelId: string | null): void;
  dispose(): void;
}

const RADIUS: Record<Run['system'], number> = { cable: 0.012, cold: 0.016, hot: 0.016, drain: 0.032, vent: 0.025 };
const SPEED: Record<Run['system'], number> = { cable: 1.6, cold: 0.9, hot: 0.9, drain: 0.6, vent: 0.3 };
const GAP: Record<Run['system'], number> = { cable: 0.35, cold: 0.4, hot: 0.4, drain: 0.5, vent: 0.8 };

/**
 * Build the services. `to` turns plan metres (east, north, up) into the scene's coordinates; by default
 * y is up and north is -z. `xray` draws them over walls, for a walkthrough.
 */
export function buildServices(THREE: Three, view: ServicesView, opts: { to?: (x: number, y: number, z: number) => import('three').Vector3; xray?: boolean } = {}): ServicesObject {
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
    levelId: string;
    mesh: import('three').InstancedMesh;
    start: number;
  }
  const flows: Flow[] = [];
  const parts: { object: import('three').Object3D; system: 'electrical' | 'plumbing'; levelId: string }[] = [];

  // Beads: one instanced mesh per colour, so a home of a thousand beads is a handful of draw calls.
  const byColor = new Map<string, { count: number; system: Run['system']; levelIds: Set<string> }>();
  const prepared = view.runs
    .map((run) => {
      const points = run.path3.map((p: P3) => to(p[0], p[1], p[2]));
      const lengths = points.slice(1).map((p, i) => p.distanceTo(points[i]!));
      const total = lengths.reduce((s, l) => s + l, 0);
      return { run, points, lengths, total };
    })
    .filter((x) => x.total > 0.02);
  for (const { run, total } of prepared) {
    const key = `${run.color}|${run.system}`;
    const entry = byColor.get(key) ?? { count: 0, system: run.system, levelIds: new Set<string>() };
    entry.count += Math.max(1, Math.floor(total / GAP[run.system]));
    entry.levelIds.add(run.levelId);
    byColor.set(key, entry);
  }
  const beadGeometry = new THREE.SphereGeometry(1, 8, 6);
  disposables.push(beadGeometry);
  const beadMeshes = new Map<string, { mesh: import('three').InstancedMesh; used: number }>();
  for (const [key, { count, system }] of byColor) {
    const color = new THREE.Color(key.split('|')[0]!).lerp(new THREE.Color('#ffffff'), system === 'drain' ? 0.25 : 0.55);
    const mesh = new THREE.InstancedMesh(beadGeometry, shared(`#${color.getHexString()}`), count);
    mesh.frustumCulled = false;
    mesh.renderOrder = 11;
    group.add(mesh);
    beadMeshes.set(key, { mesh, used: 0 });
    parts.push({ object: mesh, system: system === 'cable' ? 'electrical' : 'plumbing', levelId: '*' });
  }

  for (const { run, points, lengths, total } of prepared) {
    const path = new THREE.CurvePath<import('three').Vector3>();
    for (let i = 1; i < points.length; i++) path.add(new THREE.LineCurve3(points[i - 1]!, points[i]!));
    const segments = Math.max(2, Math.min(200, points.length * 4));
    const tube = new THREE.TubeGeometry(path, segments, RADIUS[run.system], 6, false);
    disposables.push(tube);
    const mesh = new THREE.Mesh(tube, shared(run.color, opts.xray ? 0.85 : 1));
    mesh.renderOrder = 10;
    group.add(mesh);
    parts.push({ object: mesh, system: run.system === 'cable' ? 'electrical' : 'plumbing', levelId: run.levelId });
    const slot = beadMeshes.get(`${run.color}|${run.system}`)!;
    const beads = Math.max(1, Math.floor(total / GAP[run.system]));
    flows.push({ points, lengths, total, beads, offset: 0, speed: SPEED[run.system], system: run.system, levelId: run.levelId, mesh: slot.mesh, start: slot.used });
    slot.used += beads;
  }

  // The points themselves: boxes on walls, discs in ceilings, and the board, stack and tank bigger.
  const box = new THREE.BoxGeometry(1, 1, 1);
  disposables.push(box);
  for (const m of view.marks) {
    const big = m.kind === 'board' || m.kind === 'tank' || m.kind === 'stack' || m.kind === 'outlet';
    const size = m.kind === 'board' ? [0.45, 0.6, 0.12] : m.kind === 'tank' ? [1.1, 0.9, 1.1] : big ? [0.3, 0.3, 0.3] : m.system === 'plumbing' ? [0.16, 0.16, 0.16] : [0.1, 0.1, 0.05];
    const mesh = new THREE.Mesh(box, shared(m.color, m.kind === 'tank' ? 0.9 : 1));
    mesh.scale.set(size[0]!, size[1]!, size[2]!);
    mesh.position.copy(to(m.at[0], m.at[1], m.z));
    mesh.renderOrder = 12;
    mesh.name = m.label;
    group.add(mesh);
    parts.push({ object: mesh, system: m.system, levelId: m.levelId });
  }

  const matrix = new THREE.Matrix4();
  const at = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const place = (f: Flow) => {
    const r = RADIUS[f.system] * (f.system === 'cable' ? 2.6 : 1.7);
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
  let shownSystem: 'electrical' | 'plumbing' | 'both' | 'none' = 'both';
  let shownLevel: string | null = null;
  const apply = () => {
    for (const p of parts) {
      const systemOk = shownSystem === 'both' || shownSystem === p.system;
      const levelOk = p.levelId === '*' || shownLevel === null || p.levelId === shownLevel;
      p.object.visible = systemOk && levelOk;
    }
    // Beads of a hidden level are shrunk away rather than given their own meshes.
    for (const f of flows) if (shownLevel !== null && f.levelId !== shownLevel) {
      matrix.makeScale(0, 0, 0);
      for (let b = 0; b < f.beads; b++) f.mesh.setMatrixAt(f.start + b, matrix);
      f.mesh.instanceMatrix.needsUpdate = true;
    }
  };
  for (const f of flows) place(f);
  for (const { mesh } of beadMeshes.values()) mesh.instanceMatrix.needsUpdate = true;
  return {
    group,
    update(dt: number) {
      if (shownSystem === 'none') return;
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
      group.clear();
    },
  };
}
