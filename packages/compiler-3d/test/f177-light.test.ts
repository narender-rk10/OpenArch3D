import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileDistrict } from '@openarch3d/compiler-2d';
import type { ProjectSpec } from '@openarch3d/spec';
import { buildDistrictScene, drawsLight } from '../src/index.js';

const township = (): ProjectSpec => JSON.parse(readFileSync(join(__dirname, '../../../examples/07-township/spec.json'), 'utf8'));

/** A township stretched to `across` metres, with one existing building and a road across it. */
function stretched(across: number): ProjectSpec {
  const t = township();
  return {
    ...t,
    district: {
      ...t.district!,
      boundary: [[0, 0], [across, 0], [across, across], [0, across]],
      parcels: [],
      rails: [],
      roads: [{ roadId: 'long', kind: 'avenue', centerline: [[10, across / 2], [across - 10, across / 2 + 300]], width: 20 }],
      context: { source: 'test', buildings: [{ outline: [[100, 100], [130, 100], [130, 120], [100, 120]], height: 15 }], areas: [], labels: [] },
    },
  };
}

/** Each triangle's normal, in glTF axes. */
function normals(positions: number[], indices: number[]): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t]! * 3, indices[t + 1]! * 3, indices[t + 2]! * 3];
    const u = [positions[b]! - positions[a]!, positions[b + 1]! - positions[a + 1]!, positions[b + 2]! - positions[a + 2]!];
    const v = [positions[c]! - positions[a]!, positions[c + 1]! - positions[a + 1]!, positions[c + 2]! - positions[a + 2]!];
    out.push([u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!]);
  }
  return out;
}

describe('F-177 the light drawing of a big area', () => {
  it('is used past 2 km across, or when an area is dense, and not for a small one', () => {
    expect(drawsLight(compileDistrict(township())!)).toBe(false);
    expect(drawsLight(compileDistrict(stretched(4500))!)).toBe(true);
    const dense = township();
    dense.district!.context = { source: 'test', buildings: Array.from({ length: 3001 }, (_, i) => ({ outline: [[i % 50, 0], [(i % 50) + 1, 0], [(i % 50) + 1, 1], [i % 50, 1]] as [number, number][], height: 3 })), areas: [], labels: [] };
    expect(drawsLight(compileDistrict(dense)!)).toBe(true);
  });

  it('draws roads as flat strips facing up and buildings as blocks facing out, quickly', () => {
    const started = performance.now();
    const scene = buildDistrictScene(compileDistrict(stretched(4500))!, 'x');
    expect(performance.now() - started).toBeLessThan(5000);
    const road = scene.nodes.find((n) => n.id === 'roads:carriageway')!;
    expect(normals(road.mesh.positions, road.mesh.indices).every((n) => n[1] > 0)).toBe(true);
    const blocks = scene.nodes.find((n) => n.id === 'context:blocks')!;
    const faces = normals(blocks.mesh.positions, blocks.mesh.indices);
    // A box 30 by 20 m and 15 m tall: four walls and a roof, all looking away from its middle.
    const mid = [115, 7.5, -110];
    for (let t = 0; t < faces.length; t++) {
      const a = blocks.mesh.indices[t * 3]! * 3;
      const centre = [0, 1, 2].map((k) => (blocks.mesh.positions[blocks.mesh.indices[t * 3]! * 3 + k]! + blocks.mesh.positions[blocks.mesh.indices[t * 3 + 1]! * 3 + k]! + blocks.mesh.positions[blocks.mesh.indices[t * 3 + 2]! * 3 + k]!) / 3);
      const outward = faces[t]![0] * (centre[0]! - mid[0]!) + faces[t]![1] * (centre[1]! - mid[1]!) + faces[t]![2] * (centre[2]! - mid[2]!);
      expect(outward, `face ${t} at ${a}`).toBeGreaterThan(0);
    }
    // No sleepers, markings or street trees.
    expect(scene.nodes.some((n) => /sleeper|marking|foliage/.test(n.material))).toBe(false);
  });
});
