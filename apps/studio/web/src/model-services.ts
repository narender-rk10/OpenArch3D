/**
 * F-237: the services on the 3D model, to edit. Pipes, ducts, cables and devices are picked where they are; a picked
 * straight piece is dragged sideways or by its arrows, a device is dragged about its floor, and the add tool puts new
 * ones in. The page saves each change; this draws them and says what was asked for.
 */
import * as THREE from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { runSize, tryMove, wallPlacer, type P3, type Run } from '@openarch3d/services';
import { buildServices, type ServicesObject, type ServicesShow, type ServicesView } from '@openarch3d/services/three';
import type { Layout2D } from '@openarch3d/compiler-2d';
import { toScene, type Point } from './model-geometry.js';

export type ServicePick = { kind: 'run'; id: string; leg: number } | { kind: 'mark'; id: string } | null;
export interface ServicesEditing {
  view: ServicesView;
  runs: readonly Run[];
  layouts: readonly Layout2D[];
  show: ServicesShow;
  /** The floor shown alone, or null for every floor. */
  levelId: string | null;
  selection: ServicePick;
  tool: 'select' | 'delete' | 'add';
  flow: boolean;
  /** F-243: a colour of the key, to see only the pipes and cables in it. */
  only: string | null;
  /** Raise `n` to bring what is picked, or all that is shown, into view. */
  zoom: { to: 'pick' | 'shown'; n: number };
  /** Whether a device can be moved by hand: those placed by the layout rules cannot. */
  canMove: (markId: string) => boolean;
  onPick: (pick: ServicePick) => void;
  onAdd: (at: Point) => void;
  onRemove: (pick: NonNullable<ServicePick>) => void;
  /** Resolve once the change is saved or refused; the model then shows the services as they are. */
  onMove: (markId: string, at: Point) => Promise<unknown>;
  onMoveRun: (run: string, leg: number, by: P3) => Promise<unknown>;
}

interface Context {
  parent: () => THREE.Object3D;
  canvas: HTMLCanvasElement;
  camera: () => THREE.Camera;
  /** The pointer's ray into the scene. */
  ray: (e: PointerEvent) => THREE.Ray;
  /** Where the pointer meets the floor or a wall of the floor in hand, on the plan. */
  floorPoint: (e: PointerEvent) => Point | null;
  orbit: (on: boolean) => void;
  redraw: () => void;
  tag: (moving?: { text: string; at: THREE.Vector3 }) => void;
  colour: (name: string, fallback: string) => THREE.Color;
  live: () => ServicesEditing | undefined;
}

const STEP = 0.05;
const snap = (v: number) => Math.round(v / STEP) * STEP;
const metres = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)} m`;
/** The straight piece of a run that `leg` names, and the ways it can go: sideways on the plan, and up. */
export function waysOf(run: Run, leg: number): { side: P3 | null; up: P3 | null; along: P3; length: number } | null {
  const a = run.path3[leg];
  const b = run.path3[leg + 1];
  if (!a || !b) return null;
  const d: P3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const length = Math.hypot(...d);
  const flat = Math.hypot(d[0], d[1]);
  const ends = leg === 0 || leg === run.path3.length - 2;
  if (run.fixed || length < 0.02) return { side: null, up: null, along: d, length };
  // An upright piece between two level ones goes sideways square to the one before it; at an end it is held.
  if (flat < 0.45 * length) {
    if (ends) return { side: null, up: null, along: d, length };
    const p = run.path3[leg - 1]!;
    const l = Math.hypot(a[0] - p[0], a[1] - p[1]);
    return { side: l > 0.01 ? [-(a[1] - p[1]) / l, (a[0] - p[0]) / l, 0] : [1, 0, 0], up: null, along: d, length };
  }
  return { side: [-d[1] / flat, d[0] / flat, 0], up: run.system === 'drain' ? null : [0, 0, 1], along: d, length };
}

export function servicesLayer(ctx: Context) {
  let drawn: ServicesObject | null = null;
  let hovered: ServicePick = null;
  const overlay = new THREE.Group();
  const picked = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.85, depthTest: false });
  const soft = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.4, depthTest: false, depthWrite: false });
  const ghost = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.75, depthTest: false });
  const line = new THREE.LineBasicMaterial({ depthTest: false });
  const ball = new THREE.SphereGeometry(1, 16, 12);
  const cylinder = new THREE.CylinderGeometry(1, 1, 1, 14);
  const cone = new THREE.ConeGeometry(0.5, 1, 18);
  const handles: { object: THREE.Mesh; way: 'side' | 'up' }[] = [];
  let since = 0;
  /** Seconds the picture after a step of the flow takes, smoothed: a slow computer is given fewer of them. */
  let cost = 0.016;
  let stepped = false;
  let inView = true;
  const watch = new IntersectionObserver((seen) => (inView = seen.at(-1)?.isIntersecting ?? true));
  watch.observe(ctx.canvas);
  const raycaster = new THREE.Raycaster();
  let drag:
    | { kind: 'run'; run: Run; leg: number; way: P3; from: THREE.Vector3; by: number }
    | { kind: 'mark'; id: string; object: THREE.Object3D; home: THREE.Vector3; plane: THREE.Plane; from: THREE.Vector3; moved: boolean }
    | null = null;

  const clear = (group: THREE.Group) => {
    for (const child of [...group.children]) {
      child.traverse((o) => {
        const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
        if (g && g !== ball && g !== cylinder && g !== cone) g.dispose();
      });
      group.remove(child);
    }
  };
  const tube = (a: THREE.Vector3, b: THREE.Vector3, radius: number, material: THREE.Material) => {
    const d = b.clone().sub(a);
    const mesh = new THREE.Mesh(cylinder, material);
    mesh.position.copy(a).addScaledVector(d, 0.5);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize());
    mesh.scale.set(radius, d.length(), radius);
    mesh.renderOrder = 25;
    return mesh;
  };
  const radiusOf = (run: Run) => Math.max(runSize(run).w, runSize(run).h) / 2;
  const runOf = (id: string) => ctx.live()?.runs.find((r) => r.id === id);
  const markOf = (id: string) => ctx.live()?.view.marks.find((m) => m.id === id);
  const shown = (id: string) => drawn?.parts.find((p) => p.id === id)?.object.visible ?? false;

  const highlight = (pick: NonNullable<ServicePick>, strong: boolean) => {
    if (!shown(pick.id)) return;
    if (pick.kind === 'mark') {
      const object = drawn?.parts.find((p) => p.id === pick.id)?.object;
      if (!object) return;
      const helper = new THREE.Box3Helper(new THREE.Box3().setFromObject(object).expandByScalar(0.03));
      (helper.material as THREE.Material).dispose();
      helper.material = line;
      helper.renderOrder = 26;
      overlay.add(helper);
      return;
    }
    const run = runOf(pick.id);
    if (!run) return;
    run.path3.slice(1).forEach((p, i) => {
      const a = toScene(...run.path3[i]!);
      const b = toScene(...p);
      if (a.distanceTo(b) > 0.005) overlay.add(tube(a, b, radiusOf(run) + 0.012, strong && i === pick.leg ? picked : soft));
    });
    if (!strong) return;
    const ways = waysOf(run, pick.leg);
    if (!ways) return;
    const mid = toScene(...run.path3[pick.leg]!).lerp(toScene(...run.path3[pick.leg + 1]!), 0.5);
    for (const way of ['side', 'up'] as const) {
      const v = ways[way];
      if (!v) continue;
      for (const sign of [1, -1]) {
        const dir = toScene(...v).multiplyScalar(sign);
        const mesh = new THREE.Mesh(cone, picked);
        mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
        mesh.renderOrder = 27;
        mesh.userData.home = mid;
        mesh.userData.dir = dir;
        mesh.userData.off = radiusOf(run);
        overlay.add(mesh);
        handles.push({ object: mesh, way });
      }
    }
  };
  /** The arrows keep one size on the screen, however far the camera is. */
  const size = () => {
    const camera = ctx.camera();
    for (const { object } of handles) {
      const home = object.userData.home as THREE.Vector3;
      const view = camera instanceof THREE.PerspectiveCamera ? camera.position.distanceTo(home) * Math.tan((camera.fov * Math.PI) / 360) : (camera as THREE.OrthographicCamera).top / (camera as THREE.OrthographicCamera).zoom;
      const s = (view * 2 * 20) / Math.max(1, ctx.canvas.clientHeight);
      // An arrow that points at the eye cannot be dragged with any sense, so it is not offered.
      const eye = camera instanceof THREE.PerspectiveCamera ? camera.position.clone().sub(home).normalize() : camera.getWorldDirection(new THREE.Vector3());
      object.visible = Math.abs(eye.dot(object.userData.dir as THREE.Vector3)) < 0.92;
      object.scale.set(s, s, s);
      object.position.copy(home).addScaledVector(object.userData.dir as THREE.Vector3, (object.userData.off as number) + s * 1.1);
    }
  };

  const mark = () => {
    clear(overlay);
    handles.length = 0;
    const p = ctx.live();
    if (!p || !drawn) return;
    if (p.selection) highlight(p.selection, true);
    if (hovered && hovered.id !== p.selection?.id) highlight(hovered, false);
    size();
    ctx.redraw();
  };

  /** What the pointer is on. A pipe a few pixels wide is still easy to hit: it is found by its distance on the screen. */
  const under = (e: PointerEvent): NonNullable<ServicePick> | null => {
    const p = ctx.live();
    if (!p || !drawn) return null;
    raycaster.ray.copy(ctx.ray(e));
    const marks = drawn.parts.filter((part) => part.kind === 'mark' && part.object.visible);
    const hit = raycaster.intersectObjects(marks.map((m) => m.object), true)[0];
    let owner = hit?.object ?? null;
    while (owner && !marks.some((m) => m.object === owner)) owner = owner.parent;
    const device = owner && marks.find((m) => m.object === owner);

    const rect = ctx.canvas.getBoundingClientRect();
    const [x, y] = [e.clientX - rect.left, e.clientY - rect.top];
    const camera = ctx.camera();
    const project = (q: P3) => {
      const v = toScene(...q).project(camera);
      return { x: ((v.x + 1) / 2) * rect.width, y: ((1 - v.y) / 2) * rect.height, z: v.z };
    };
    const reach = e.pointerType === 'touch' ? 16 : 8;
    let best: { id: string; leg: number; off: number; depth: number } | null = null;
    const visible = new Set(drawn.parts.filter((part) => part.kind === 'run' && part.object.visible).map((part) => part.id));
    for (const run of p.runs) {
      if (!run.id || !visible.has(run.id)) continue;
      let a = project(run.path3[0]!);
      for (let i = 1; i < run.path3.length; i++) {
        const b = project(run.path3[i]!);
        const [dx, dy] = [b.x - a.x, b.y - a.y];
        const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
        const off = Math.hypot(x - a.x - dx * t, y - a.y - dy * t);
        const depth = a.z + (b.z - a.z) * t;
        if (a.z < 1 && b.z < 1 && off <= reach && (!best || off < best.off - 2 || (off < best.off + 2 && depth < best.depth))) best = { id: run.id, leg: i - 1, off, depth };
        a = b;
      }
    }
    if (device && hit) {
      const depth = hit.point.clone().project(camera).z;
      if (!best || best.off > 4 || best.depth > depth) return { kind: 'mark', id: device.id };
    }
    return best ? { kind: 'run', id: best.id, leg: best.leg } : null;
  };
  const preview = (run: Run, leg: number, by: P3, at: THREE.Vector3, text: string) => {
    clear(overlay);
    handles.length = 0;
    const p = ctx.live()!;
    let words = text;
    try {
      for (const [r, path] of tryMove(p.runs, p.layouts, run.id!, leg, by)) for (let i = 1; i < path.length; i++) overlay.add(tube(toScene(...path[i - 1]!), toScene(...path[i]!), radiusOf(r) + 0.006, ghost));
    } catch (error) {
      words = (error as Error).message;
      const [a, b] = [run.path3[leg]!, run.path3[leg + 1]!];
      const go = (q: P3) => toScene(q[0] + by[0], q[1] + by[1], q[2] + by[2]);
      overlay.add(tube(go(a), go(b), radiusOf(run) + 0.004, soft));
    }
    ctx.tag({ text: words, at });
    ctx.redraw();
  };
  /** How far along a line through `from` the pointer is. */
  const slide = (e: PointerEvent, from: THREE.Vector3, dir: THREE.Vector3) => {
    const r = ctx.ray(e);
    const w = from.clone().sub(r.origin);
    const b = dir.dot(r.direction);
    const den = 1 - b * b;
    return den < 1e-4 ? 0 : (b * r.direction.dot(w) - dir.dot(w)) / den;
  };

  const api = {
    overlay,
    /** Draw the services again, after a change to them or to the plan. */
    build() {
      drawn?.dispose();
      drawn?.group.removeFromParent();
      drawn = null;
      hovered = null;
      const p = ctx.live();
      if (!p) return;
      drawn = buildServices(THREE, p.view, { to: toScene, solid: { place: wallPlacer(p.layouts) }, lines: { LineMaterial, LineSegments2, LineSegmentsGeometry } });
      ctx.parent().add(drawn.group);
    },
    style() {
      const p = ctx.live();
      if (!p || !drawn) return;
      const pick = ctx.colour('--me-pick', '#c2571a');
      for (const m of [picked, soft, ghost]) m.color = pick;
      line.color = pick;
      drawn.show(p.show);
      drawn.level(p.levelId);
      drawn.only(p.only);
      drawn.flow(p.flow);
      mark();
      const s = p.selection;
      if (s && shown(s.id)) {
        if (s.kind === 'run') {
          const run = runOf(s.id);
          const [a, b] = [run?.path3[s.leg], run?.path3[s.leg + 1]];
          if (run && a && b) ctx.tag({ text: run.size, at: toScene(...a).lerp(toScene(...b), 0.5).add(new THREE.Vector3(0, 0.3, 0)) });
        } else {
          const m = markOf(s.id);
          const top = drawn.parts.find((part) => part.id === s.id)?.object;
          if (m && top) ctx.tag({ text: m.label, at: toScene(m.at[0], m.at[1], new THREE.Box3().setFromObject(top).max.y + 0.2) });
        }
      }
    },
    /** The box round what is picked, or round all that is shown. */
    box(): THREE.Box3 | null {
      const p = ctx.live();
      if (!p || !drawn) return null;
      const s = p.zoom.to === 'pick' ? p.selection : null;
      if (s?.kind === 'run') {
        const run = runOf(s.id);
        if (!run) return null;
        return new THREE.Box3().setFromPoints([run.path3[s.leg]!, run.path3[s.leg + 1] ?? run.path3[s.leg]!].map((q) => toScene(...q)));
      }
      const all = new THREE.Box3();
      for (const part of drawn.parts) if (s ? part.id === s.id : part.object.visible) all.expandByObject(part.object);
      return all;
    },
    /** True when a drag of a pipe or device began, so the camera stays still. */
    down(e: PointerEvent): boolean {
      const p = ctx.live();
      if (!p || p.tool !== 'select' || !p.selection) return false;
      const s = p.selection;
      raycaster.ray.copy(ctx.ray(e));
      const arrow = raycaster.intersectObjects(handles.map((h) => h.object).filter((o) => o.visible), false)[0];
      const hit = arrow ? null : under(e);
      // Only what is already picked is dragged, so turning the model never moves a pipe by accident.
      if (!arrow && (!hit || hit.id !== s.id || (hit.kind === 'run' && s.kind === 'run' && hit.leg !== s.leg))) return false;
      if (s.kind === 'run') {
        const run = runOf(s.id);
        const ways = run && waysOf(run, s.leg);
        const way = ways && ways[arrow ? handles.find((h) => h.object === arrow.object)!.way : 'side'];
        if (!run || !way) return false;
        const mid = toScene(...run.path3[s.leg]!).lerp(toScene(...run.path3[s.leg + 1]!), 0.5);
        const dir = toScene(...way);
        const from = mid.addScaledVector(dir, slide(e, mid, dir));
        drag = { kind: 'run', run, leg: s.leg, way, from, by: 0 };
      } else {
        const object = drawn?.parts.find((part) => part.id === s.id)?.object;
        if (!object || !p.canMove(s.id)) return false;
        const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -object.position.y);
        const from = ctx.ray(e).intersectPlane(plane, new THREE.Vector3());
        if (!from) return false;
        drag = { kind: 'mark', id: s.id, object, home: object.position.clone(), plane, from, moved: false };
      }
      ctx.orbit(false);
      ctx.canvas.setPointerCapture(e.pointerId);
      return true;
    },
    move(e: PointerEvent) {
      const p = ctx.live();
      if (!p) return;
      if (drag?.kind === 'run') {
        const by = snap(slide(e, drag.from, toScene(...drag.way)));
        if (by === drag.by) return;
        drag.by = by;
        const { way } = drag;
        preview(drag.run, drag.leg, [way[0] * by, way[1] * by, way[2] * by], drag.from.clone().addScaledVector(toScene(...way), by).add(new THREE.Vector3(0, 0.3, 0)), metres(by));
        return;
      }
      if (drag) {
        const at = ctx.ray(e).intersectPlane(drag.plane, new THREE.Vector3());
        if (!at) return;
        drag.object.position.copy(drag.home).add(at.sub(drag.from));
        drag.moved = drag.object.position.distanceTo(drag.home) > 0.03;
        mark();
        ctx.tag({ text: 'It goes to the nearest place that fits', at: drag.object.position.clone().add(new THREE.Vector3(0, 0.4, 0)) });
        return;
      }
      if (e.buttons) return;
      if (p.tool === 'add') {
        const at = ctx.floorPoint(e);
        clear(overlay);
        if (at) {
          const level = p.layouts.find((l) => l.level.levelId === p.levelId) ?? p.layouts[0];
          const foot = toScene(at[0], at[1], level?.level.elevation ?? 0);
          overlay.add(tube(foot, foot.clone().add(new THREE.Vector3(0, 1.1, 0)), 0.02, ghost));
          const head = new THREE.Mesh(ball, ghost);
          head.scale.setScalar(0.07);
          head.position.copy(foot).add(new THREE.Vector3(0, 1.1, 0));
          overlay.add(head);
        }
        ctx.redraw();
        return;
      }
      raycaster.ray.copy(ctx.ray(e));
      const arrow = p.tool === 'select' && handles.length > 0 && raycaster.intersectObjects(handles.map((h) => h.object).filter((o) => o.visible), false).length > 0;
      const hit = arrow ? null : under(e);
      ctx.canvas.style.cursor = arrow || (hit && hit.id === p.selection?.id) ? 'grab' : hit ? 'pointer' : '';
      if (hit?.id !== hovered?.id) {
        hovered = hit;
        mark();
      }
    },
    /** True when it dealt with the pointer. `click`: it was pressed and let go in one place. */
    up(e: PointerEvent, click: boolean): void {
      const p = ctx.live();
      const moved = drag;
      drag = null;
      ctx.orbit(true);
      if (!p) return;
      if (moved?.kind === 'run' && Math.abs(moved.by) > STEP / 2) {
        const { way, by } = moved;
        const settle = () => api.style();
        void p.onMoveRun(moved.run.id!, moved.leg, [way[0] * by, way[1] * by, way[2] * by]).then(settle, settle);
        return;
      }
      if (moved?.kind === 'mark' && moved.moved) {
        const { object, home } = moved;
        // Refused: it goes back. Saved: the services are drawn again where it now stands.
        const settle = () => {
          object.position.copy(home);
          api.style();
        };
        void p.onMove(moved.id, [object.position.x, -object.position.z]).then(settle, settle);
        return;
      }
      if (moved) ctx.tag();
      if (!click) return void mark();
      if (p.tool === 'add') {
        const at = ctx.floorPoint(e);
        if (at) p.onAdd(at);
        return;
      }
      const hit = under(e);
      if (p.tool === 'delete') {
        if (hit) p.onRemove(hit);
        return;
      }
      p.onPick(hit);
    },
    leave() {
      if (drag) return;
      hovered = null;
      mark();
    },
    /** Move the flow on. True when the picture changed. */
    tick(dt: number): boolean {
      if (handles.length) size();
      const p = ctx.live();
      if (!p?.flow || !drawn) return false;
      if (stepped) cost += (dt - cost) * 0.2;
      stepped = false;
      // Still while something is dragged: the hand comes first.
      if (drag || !inView) return false;
      since += dt;
      // Thirty pictures a second is smooth enough; where each is slow, most of the time is left for the page.
      if (since < (cost < 0.03 ? 0.03 : Math.min(0.4, cost * 4))) return false;
      drawn.update(since);
      since = 0;
      stepped = true;
      return true;
    },
    dispose() {
      drawn?.dispose();
      clear(overlay);
      watch.disconnect();
      for (const m of [picked, soft, ghost, line]) m.dispose();
      for (const g of [ball, cylinder, cone]) g.dispose();
    },
  };
  return api;
}
