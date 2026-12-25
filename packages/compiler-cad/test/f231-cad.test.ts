import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildBuilding, drawView, standardViews } from '@openarch3d/compiler-3d';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { readDWG, readDXF, toSVG } from 'tsdraft';
import { describe, expect, it } from 'vitest';
import { buildCadFiles } from '../src/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const filesOf = (name: string) => {
  const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(join(ROOT, 'examples', name, 'spec.json'), 'utf8'))));
  const layouts = compilePlan(spec);
  const scene = buildBuilding(spec, layouts);
  const views = standardViews(scene).map((v) => drawView(scene, v));
  return { layouts, files: buildCadFiles(layouts, { title: 'Duplex', projectId: spec.specId, date: '2026-12-21', views }) };
};

describe('F-231: the drawing set as a DWG and a DXF, written with tsdraft', () => {
  const { layouts, files } = filesOf('04-duplex-180m2');

  it('draws every plan, elevation and section, with real dimension objects', () => {
    expect(files.counts).toMatchObject({ plans: layouts.length, elevations: 4, sections: 2 });
    expect(files.counts.dimensions).toBeGreaterThan(4);
    expect(files.dxf).toContain('AC1032');
    expect(files.dxf).toContain('A-WALL-EXTR');
    expect(files.dxf).toContain('A-SECT-CUT');
    expect(files.dxf).toContain('DIMENSION');
    expect(files.dxf).toContain('HATCH');
  });

  it('reads back as the same drawing, DXF and DWG alike', async () => {
    const dxf = await readDXF(files.dxf);
    const dwg = await readDWG(files.dwg);
    expect(dwg.fileFormat).toBe('dwg');
    const names = (read: typeof dxf) => read.layers.map((l) => l.name).sort();
    expect(names(dwg)).toEqual(names(dxf));
    expect(names(dxf)).toEqual(expect.arrayContaining(['A-WALL-EXTR', 'A-DOOR', 'A-GLAZ', 'A-ANNO-DIMS', 'A-ELEV', 'A-SECT-CUT', 'A-SECT-MARK']));
    expect(dwg.blocks.map((b) => b.name)).toEqual(expect.arrayContaining(['DOOR', 'WINDOW']));
    if (process.env.OPENARCH3D_CAD_OUT) {
      const out = process.env.OPENARCH3D_CAD_OUT;
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, 'duplex.dxf'), files.dxf);
      writeFileSync(join(out, 'duplex.dwg'), files.dwg);
      writeFileSync(join(out, 'duplex-dwg.svg'), toSVG(await readDWG(files.dwg, { geometry: true })));
      writeFileSync(join(out, 'warnings.json'), JSON.stringify(files.warnings, null, 1));
    }
  });

  it('is the same every time', () => {
    expect(filesOf('04-duplex-180m2').files.dxf).toBe(files.dxf);
  });

  it('writes a 20-storey tower', async () => {
    const started = performance.now();
    const tower = filesOf('06-tower-20-storeys');
    expect(tower.files.counts.plans).toBe(tower.layouts.length);
    expect(tower.files.counts.sections).toBe(2);
    expect(performance.now() - started).toBeLessThan(20000);
    expect((await readDWG(tower.files.dwg)).layers.length).toBeGreaterThan(10);
  }, 30000);
});
