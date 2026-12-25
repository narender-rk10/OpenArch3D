/**
 * F-252: a line down the middle of every run, with bright dashes that move the way it flows (F-243). A 20 mm pipe seen
 * from outside the house would fade to nothing; close up the pipe itself hides its line. Shared by the Services page,
 * the 3D model and the walkthrough, so the wiring and pipes look the same in all three.
 */
import { isElectric, type P3, type Run } from './calc.js';
import { flowLook } from './flow.js';

type Three = typeof import('three');
type V3 = import('three').Vector3;
type LineMaterial = import('three/examples/jsm/lines/LineMaterial.js').LineMaterial;

/** three.js's wide lines, given by the page so it is not bundled twice. */
export interface LineKit {
  LineMaterial: typeof import('three/examples/jsm/lines/LineMaterial.js').LineMaterial;
  LineSegments2: typeof import('three/examples/jsm/lines/LineSegments2.js').LineSegments2;
  LineSegmentsGeometry: typeof import('three/examples/jsm/lines/LineSegmentsGeometry.js').LineSegmentsGeometry;
}

/**
 * Drawn in front of the building, yet still in order among themselves: the nearer half of the depth range is theirs.
 * Without it a pipe in a wall is hidden; with no depth test at all, a far pipe is drawn over a near one.
 */
export function throughWalls(material: import('three').Material): void {
  const before = material.onBeforeCompile;
  const key = material.customProgramCacheKey.bind(material);
  const nearer = 'gl_Position.z = gl_Position.z * 0.5 - gl_Position.w * 0.5;';
  material.onBeforeCompile = (shader, renderer) => {
    before.call(material, shader, renderer);
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>\n${nearer}`).replace('gl_Position = clip;', `gl_Position = clip;\n${nearer}`);
  };
  material.customProgramCacheKey = () => `through|${key()}`;
}

export function flowLines(THREE: Three, kit: LineKit, opts: { to: (x: number, y: number, z: number) => V3; through: boolean }) {
  const group = new THREE.Group();
  const still = new THREE.Group();
  const moving = new THREE.Group();
  group.add(still, moving);
  const lines = new Map<string, LineMaterial>();
  const dashes = new Map<string, { material: LineMaterial; speed: number }>();
  let drawn = '';
  const clear = () => {
    for (const part of [still, moving]) {
      for (const child of part.children) (child as import('three').Mesh).geometry.dispose();
      part.clear();
    }
  };
  const segments = (at: number[], material: LineMaterial) => {
    const geometry = new kit.LineSegmentsGeometry().setPositions(at);
    const line = new kit.LineSegments2(geometry, material);
    const count = geometry.instanceCount;
    // A pass that draws the scene in a material of its own, such as contact shadows, cannot draw these.
    const own = line.onBeforeRender as (...args: unknown[]) => void;
    (line as { onBeforeRender: (...args: unknown[]) => void }).onBeforeRender = (...args) => {
      geometry.instanceCount = args[4] === material ? count : 0;
      own.apply(line, args);
    };
    return line;
  };
  const make = (color: number, linewidth: number, more: object = {}) => {
    const material = new kit.LineMaterial({ color, linewidth, ...more });
    if (opts.through) throughWalls(material);
    return material;
  };
  const api = {
    group,
    /** Draw these runs. `key` names them, so the same ones are not drawn twice. */
    set(runs: readonly Pick<Run, 'system' | 'color' | 'path3'>[], key: string) {
      if (key === drawn) return;
      drawn = key;
      clear();
      const byFlow = new Map<string, { system: Run['system']; color: string; at: number[]; along: number[] }>();
      for (const run of runs) {
        const name = `${run.color}|${run.system}`;
        const flow = byFlow.get(name) ?? { system: run.system, color: run.color, at: [], along: [] };
        byFlow.set(name, flow);
        let far = 0;
        for (let i = 1; i < run.path3.length; i++) {
          const [a, b] = [opts.to(...(run.path3[i - 1] as P3)), opts.to(...(run.path3[i] as P3))];
          flow.at.push(...a.toArray(), ...b.toArray());
          flow.along.push(far, (far += a.distanceTo(b)));
        }
      }
      for (const [name, { system, color, at, along }] of byFlow) {
        const wide = isElectric(system) ? 3 : 4.6;
        let m = lines.get(name);
        if (!m) lines.set(name, (m = make(new THREE.Color(color).getHex(), wide)));
        still.add(segments(at, m));
        const look = flowLook(system);
        if (!look) continue;
        let d = dashes.get(name);
        if (!d) {
          const bright = new THREE.Color(color).lerp(new THREE.Color(look.kind === 'power' ? '#fff3b8' : '#ffffff'), look.kind === 'air' ? 0.6 : 0.82);
          const material = make(bright.getHex(), wide - (look.kind === 'power' ? 0.8 : 2.4), { dashed: true, dashSize: look.every * look.bright, gapSize: look.every * (1 - look.bright) });
          // The coloured line is under it at the same depth, so the light is drawn a hair nearer.
          material.polygonOffset = true;
          material.polygonOffsetFactor = -1;
          material.polygonOffsetUnits = -2;
          dashes.set(name, (d = { material, speed: look.speed }));
        }
        const gleam = segments(at, d.material);
        // Metres along each run, as its solid has them, so a gleam is in one place on both.
        const distance = new THREE.InstancedInterleavedBuffer(new Float32Array(along), 2, 1);
        gleam.geometry.setAttribute('instanceDistanceStart', new THREE.InterleavedBufferAttribute(distance, 1, 0));
        gleam.geometry.setAttribute('instanceDistanceEnd', new THREE.InterleavedBufferAttribute(distance, 1, 1));
        gleam.renderOrder = 2;
        moving.add(gleam);
      }
    },
    flow(on: boolean) {
      moving.visible = on;
    },
    /** Put every dash where the flow has got to. */
    sweep(time: number) {
      for (const { material, speed } of dashes.values()) material.dashOffset = material.dashSize - ((time * speed) % (material.dashSize + material.gapSize));
    },
    dispose() {
      clear();
      for (const { material } of dashes.values()) material.dispose();
      for (const m of lines.values()) m.dispose();
    },
  };
  return api;
}
