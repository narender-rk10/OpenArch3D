/**
 * F-243: how what is in a pipe, duct or cable is seen to move, the way it really goes. Water runs in long gleams with
 * a ripple, power in quick bright pulses, air in slow soft bands; an earth conductor carries nothing, so it is still.
 */
import type { Run } from './calc.js';

type Three = typeof import('three');
type V3 = import('three').Vector3;

export interface FlowLook {
  kind: 'liquid' | 'power' | 'air';
  /** Metres a second, on the drawing; slower or faster than the real thing so the eye can follow. */
  speed: number;
  /** Metres from one gleam or pulse to the next, and how much of that is bright. */
  every: number;
  bright: number;
}
const LOOK: Record<Run['system'], FlowLook | null> = {
  cold: { kind: 'liquid', speed: 0.9, every: 0.9, bright: 0.42 },
  hot: { kind: 'liquid', speed: 0.9, every: 0.9, bright: 0.42 },
  drain: { kind: 'liquid', speed: 0.55, every: 1.1, bright: 0.5 },
  condensate: { kind: 'liquid', speed: 0.4, every: 0.8, bright: 0.3 },
  refrigerant: { kind: 'liquid', speed: 0.8, every: 0.8, bright: 0.35 },
  gas: { kind: 'air', speed: 0.6, every: 0.9, bright: 0.5 },
  vent: { kind: 'air', speed: 0.45, every: 1.3, bright: 0.5 },
  cable: { kind: 'power', speed: 2.4, every: 1.4, bright: 0.14 },
  dc: { kind: 'power', speed: 2.4, every: 1.4, bright: 0.14 },
  data: { kind: 'power', speed: 3, every: 0.9, bright: 0.08 },
  earth: null,
};
export const flowLook = (system: Run['system']): FlowLook | null => LOOK[system];

/** How far along a run each point of its solid is, in metres, from where its flow starts. */
export function alongRun(positions: ArrayLike<number>, points: readonly V3[]): Float32Array {
  const legs: { a: V3; dx: number; dy: number; dz: number; l2: number; from: number; length: number }[] = [];
  let from = 0;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1]!, points[i]!];
    const [dx, dy, dz] = [b.x - a.x, b.y - a.y, b.z - a.z];
    const l2 = dx * dx + dy * dy + dz * dz;
    if (l2 < 1e-8) continue;
    const length = Math.sqrt(l2);
    legs.push({ a, dx, dy, dz, l2, from, length });
    from += length;
  }
  const out = new Float32Array(positions.length / 3);
  for (let v = 0; v < out.length; v++) {
    const [x, y, z] = [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!];
    let best = Infinity;
    for (const g of legs) {
      const t = Math.max(0, Math.min(1, ((x - g.a.x) * g.dx + (y - g.a.y) * g.dy + (z - g.a.z) * g.dz) / g.l2));
      const away = (g.a.x + g.dx * t - x) ** 2 + (g.a.y + g.dy * t - y) ** 2 + (g.a.z + g.dz * t - z) ** 2;
      if (away < best) {
        best = away;
        out[v] = g.from + g.length * t;
      }
    }
  }
  return out;
}

export interface FlowClock {
  time: { value: number };
  on: { value: number };
}

/** Make a pipe's own material show what moves in it. Its geometry needs the `along` attribute. */
export function flowing(material: import('three').MeshStandardMaterial, look: FlowLook, clock: FlowClock) {
  const n = (v: number) => v.toFixed(4);
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uFlowTime = clock.time;
    shader.uniforms.uFlowOn = clock.on;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute float along;\nvarying float vAlong;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvAlong = along;');
    // The bright part has its head towards where the flow goes, and a tail that fades behind it.
    const shape =
      look.kind === 'air'
        ? 'float gleam = 0.5 + 0.5 * sin(6.2832 * s); gleam *= 0.55;'
        : `float p = fract(s); float gleam = smoothstep(${n(1 - look.bright * 1.6)}, 0.93, p) * (1.0 - smoothstep(0.93, 1.0, p));`;
    const ripple = look.kind === 'liquid' ? `gleam += 0.10 * sin(vAlong * 46.0 - uFlowTime * 11.0) * sin(vAlong * 17.0 - uFlowTime * 5.0);` : '';
    const tint = look.kind === 'power' ? 'vec3(1.0, 0.96, 0.72)' : 'mix(diffuse, vec3(1.0), 0.72)';
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vAlong;\nuniform float uFlowTime;\nuniform float uFlowOn;')
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        {
          float s = (vAlong - uFlowTime * ${n(look.speed)}) / ${n(look.every)};
          ${shape}
          ${ripple}
          gleam *= uFlowOn;
          diffuseColor.rgb = mix(diffuseColor.rgb, ${tint}, clamp(gleam, 0.0, 1.0) * 0.8);
          totalEmissiveRadiance += ${tint} * max(gleam, 0.0) * ${look.kind === 'power' ? '0.9' : '0.3'};
        }`,
      );
  };
  // One program for each look, not one for each colour.
  material.customProgramCacheKey = () => `flow|${look.kind}|${look.speed}|${look.every}|${look.bright}`;
}

/** The `along` attribute for a run's solid. */
export function addAlong(THREE: Three, geometry: import('three').BufferGeometry, points: readonly V3[]) {
  const position = geometry.getAttribute('position');
  if (position) geometry.setAttribute('along', new THREE.Float32BufferAttribute(alongRun(position.array, points), 1));
}
