import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CliResultSchema, EXIT_INTERNAL, EXIT_LINT, EXIT_OK, runCli, type CliIo } from '../src/index.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cli-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const FIXTURE = join('examples', '02-1br-55m2', 'spec.json');

function harness() {
  const out: string[] = [];
  const err: string[] = [];
  const ports: number[] = [];
  const io: CliIo = { out: (text) => out.push(text), err: (text) => err.push(text), serve: async (port) => void ports.push(port) };
  return { io, out, err, ports, json: () => CliResultSchema.parse(JSON.parse(out.at(-1)!)) };
}

/** A fixture with one door made far too narrow, which is a lint error. */
function brokenSpec(): string {
  const spec = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  const door = spec.buildings[0].levels[0].openings.find((opening: { kind: string }) => opening.kind === 'door');
  door.width = 0.4;
  const path = join(dir, 'broken.json');
  writeFileSync(path, JSON.stringify(spec));
  return path;
}

describe('F-110 command line', () => {
  it('init scaffolds a spec that then builds, and will not overwrite it', async () => {
    const { io } = harness();
    expect(await runCli(['init', dir], io)).toBe(EXIT_OK);
    const path = join(dir, 'spec.json');
    expect(existsSync(path)).toBe(true);
    const before = readFileSync(path, 'utf8');
    expect(await runCli(['lint', path], io)).toBe(EXIT_OK);
    expect(await runCli(['init', dir], io)).toBe(EXIT_INTERNAL);
    expect(readFileSync(path, 'utf8')).toBe(before);
  });

  it('build writes the plan, the 3D model and all three PDFs', async () => {
    const { io, json } = harness();
    const out = join(dir, 'dist');
    expect(await runCli(['build', FIXTURE, '--out', out, '--json'], io)).toBe(EXIT_OK);
    const names = json().files.map((file) => file.slice(out.length + 1));
    expect(names).toEqual(expect.arrayContaining(['plan-ground.svg', 'plan-ground.dxf', 'areas.json', 'scene.glb', 'colliders.json', 'drawing.pdf', 'deck.pdf', 'spec.pdf']));
    for (const file of json().files) expect(existsSync(file), file).toBe(true);
  }, 60000);

  it.each(['drawing', 'deck', 'spec'])('export --type %s writes one real PDF', async (type) => {
    const { io } = harness();
    const out = join(dir, `${type}.pdf`);
    expect(await runCli(['export', FIXTURE, '--type', type, '--out', out], io)).toBe(EXIT_OK);
    expect(readFileSync(out).subarray(0, 5).toString()).toBe('%PDF-');
  }, 30000);

  it('export refuses an unknown type', async () => {
    const { io, json } = harness();
    expect(await runCli(['export', FIXTURE, '--type', 'poster', '--json'], io)).toBe(EXIT_INTERNAL);
    expect(json().error?.code).toBe('USAGE');
  });

  it('tour writes one HTML file with its model inside', async () => {
    const { io } = harness();
    const out = join(dir, 'tour.html');
    expect(await runCli(['tour', FIXTURE, '--out', out], io)).toBe(EXIT_OK);
    const html = readFileSync(out, 'utf8');
    expect(html).toContain('tour-glb');
    expect(html).toContain('tour-payload');
  }, 90000);

  it('serve starts the app on the port asked for, and 3000 by default', async () => {
    const { io, ports } = harness();
    expect(await runCli(['serve', '--port', '4321'], io)).toBe(EXIT_OK);
    expect(await runCli(['serve'], io)).toBe(EXIT_OK);
    expect(ports).toEqual([4321, 3000]);
    expect(await runCli(['serve', '--port', 'nope'], io)).toBe(EXIT_INTERNAL);
  });

  it('lint exits 0 on a clean plan and reports it', async () => {
    const { io, json } = harness();
    expect(await runCli(['lint', FIXTURE, '--profile', 'IRC2021', '--json'], io)).toBe(EXIT_OK);
    expect(json()).toMatchObject({ ok: true, command: 'lint', lint: { passed: true, errors: 0 } });
  });

  it('lint exits 1 on lint errors', async () => {
    const { io, json } = harness();
    expect(await runCli(['lint', brokenSpec(), '--json'], io)).toBe(EXIT_LINT);
    expect(json().ok).toBe(false);
    expect(json().lint!.errors).toBeGreaterThan(0);
  });

  it.each(['build', 'tour'])('%s exits 1 on lint errors and writes nothing', async (command) => {
    const { io, json } = harness();
    const out = join(dir, 'never');
    expect(await runCli([command, brokenSpec(), '--out', out, '--json'], io)).toBe(EXIT_LINT);
    expect(json().files).toEqual([]);
    expect(existsSync(out)).toBe(false);
  });

  it('solves a spec that has rooms but no walls yet', async () => {
    const spec = JSON.parse(readFileSync(FIXTURE, 'utf8'));
    for (const level of spec.buildings[0].levels) Object.assign(level, { walls: [], rooms: [], openings: [] });
    const path = join(dir, 'draft.json');
    writeFileSync(path, JSON.stringify(spec));
    const { io } = harness();
    expect(await runCli(['lint', path], io)).toBe(EXIT_OK);
  });

  it.each([
    ['a missing file', ['lint', 'no-such.json']],
    ['an unknown command', ['paint']],
    ['no command', []],
    ['an unknown profile', ['lint', FIXTURE, '--profile', 'MOON1']],
    ['an unknown flag', ['lint', FIXTURE, '--wat']],
  ])('exits 2 on %s', async (_, argv) => {
    const { io, err } = harness();
    expect(await runCli(argv, io)).toBe(EXIT_INTERNAL);
    expect(err.join(' ')).not.toBe('');
  });

  it('exits 2 on a file that is not a valid spec, with valid JSON output', async () => {
    const path = join(dir, 'bad.json');
    writeFileSync(path, '{"version":"1.0"}');
    const { io, json } = harness();
    expect(await runCli(['lint', path, '--json'], io)).toBe(EXIT_INTERNAL);
    expect(json().error?.code).toBe('SPEC_INVALID');
    writeFileSync(path, 'not json');
    expect(await runCli(['lint', path, '--json'], io)).toBe(EXIT_INTERNAL);
    expect(json().error?.code).toBe('USAGE');
  });
});
