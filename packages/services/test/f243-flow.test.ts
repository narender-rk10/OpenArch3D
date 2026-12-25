import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { alongRun, flowLook } from '../src/flow.js';
import { buildServices, plainWiring, WIRING_COLOR, type ServicesView } from '../src/three.js';

const pipe = (system: 'cold' | 'drain' | 'cable', path3: [number, number, number][], color = '#2f6fd6') => ({ id: `${system}:1`, system, color, size: system === 'cable' ? '2x1.5' : 'uPVC 50', levelId: 'g', path3 });

describe('F-243: the flow in a run', () => {
  it('measures along the run from where its flow starts', () => {
    const points = [new THREE.Vector3(0, 0, 0), new THREE.Vector3(2, 0, 0), new THREE.Vector3(2, 3, 0)];
    const along = alongRun([0, 0.1, 0, 1, 0, 0.1, 2.1, 1, 0, 2, 3, 0], points);
    expect([...along].map((v) => Math.round(v * 100) / 100)).toEqual([0, 1, 3, 5]);
  });

  it('runs a drain towards its stack, though its solid is built from there', () => {
    const view = { runs: [pipe('drain', [[0, 0, 0], [4, 0, 0]])], marks: [] } as unknown as ServicesView;
    const drawn = buildServices(THREE, view, { solid: { place: () => ({ floor: 0, facing: 0, back: 0 }) } });
    const geometry = (drawn.parts[0]!.object as THREE.Mesh).geometry;
    const [at, along] = [geometry.getAttribute('position'), geometry.getAttribute('along')];
    for (let i = 0; i < at.count; i++) expect(along.getX(i)).toBeCloseTo(Math.max(0, Math.min(4, at.getX(i))), 3);
    drawn.update(0.5);
    expect(drawn.time()).toBe(0.5);
    drawn.flow(false);
    drawn.update(0.5);
    expect(drawn.time()).toBe(0.5);
    drawn.dispose();
  });

  it('shows no flow in an earth conductor', () => {
    expect(flowLook('earth')).toBeNull();
    expect(flowLook('cable')!.speed).toBeGreaterThan(flowLook('cold')!.speed);
  });

  it('gives all wiring one colour among the pipes, and leaves the pipes and the board alone', () => {
    const { runs, marks } = plainWiring([pipe('cable', [[0, 0, 0], [1, 0, 0]], '#2a7de1'), pipe('cold', [[0, 0, 0], [1, 0, 0]])] as never[], [{ system: 'electrical', kind: 'board', color: '#1f2933' }] as never[]) as unknown as { runs: { color: string }[]; marks: { color: string }[] };
    expect(runs.map((r) => r.color)).toEqual([WIRING_COLOR, '#2f6fd6']);
    expect(marks[0]!.color).toBe('#1f2933');
  });
});
