/**
 * F-110: the command line. Every command exits 0 on success, 1 on lint errors and 2 on anything else,
 * and with --json prints one object that matches `CliResultSchema`.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { loadSoundPack } from '@openarch3d/assets/sounds';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { defaultFurnishing, localItem } from '@openarch3d/assets';
import { areaSchedule, compilePlan, renderLevelSVG, toDXF, type Layout2D } from '@openarch3d/compiler-2d';
import { addFurniture, buildBuilding, exportGLB, extractColliders, placeFurniture } from '@openarch3d/compiler-3d';
import { buildClientDeck, buildDrawingSet, buildSpecBook, drawingSetPaper, PRICING_TABLES } from '@openarch3d/compiler-pdf';
import { solveLayout } from '@openarch3d/solver';
import { canonicalJson, ENV_PREFIX, PACKAGE_NAME, SpecError, validateAnyBuilding, type BuildingSpec } from '@openarch3d/spec';
import { buildTourData } from '@openarch3d/tour/data';
import { standaloneHtml } from '@openarch3d/tour/standalone';
import { lintPlan, PROFILES, type LintResult } from '@openarch3d/validate';
import { build as bundle } from 'esbuild';
import { z } from 'zod';

export const EXIT_OK = 0;
export const EXIT_LINT = 1;
export const EXIT_INTERNAL = 2;

export const CliResultSchema = z.strictObject({
  ok: z.boolean(),
  command: z.string(),
  files: z.array(z.string()),
  lint: z.strictObject({ passed: z.boolean(), errors: z.number().int().min(0), warnings: z.number().int().min(0), issues: z.array(z.looseObject({ code: z.string(), message: z.string() })) }).optional(),
  error: z.strictObject({ code: z.string(), message: z.string(), hint: z.string().optional() }).optional(),
});
export type CliResult = z.infer<typeof CliResultSchema>;

export interface CliIo {
  out: (text: string) => void;
  err: (text: string) => void;
  /** Starts the web app. Replaced in tests, because it does not return. */
  serve: (port: number) => Promise<void>;
}

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const defaultIo: CliIo = {
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  serve: async (port) => {
    process.env[`${ENV_PREFIX}STUDIO_PORT`] = String(port);
    await import('../../../scripts/studio.js');
    await new Promise(() => undefined); // The server keeps running until the process is stopped.
  },
};

const USAGE = `Usage: ${PACKAGE_NAME} <command>

  init [dir]                        scaffold an example spec
  build spec.json [--out dist]      compile the plan, 3D model and PDFs
  export spec.json --type drawing   export one file: drawing, deck or spec
  tour spec.json [--out tour.html]  write a walkthrough as one HTML file
  serve [--port 3000]               run the web app
  lint spec.json [--profile IRC2021]

Add --json for a machine-readable result.
Exit codes: 0 success, 1 lint errors, 2 anything else.`;

/** A problem the user can act on, as opposed to a bug. */
class Usage extends Error {}

function loadSpec(path: string | undefined): BuildingSpec {
  if (!path) throw new Usage('Name a spec file.');
  if (!existsSync(path)) throw new Usage(`There is no file "${path}".`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Usage(`"${path}" is not valid JSON: ${(error as Error).message}`);
  }
  const checked = validateAnyBuilding(raw);
  if (!checked.spec) {
    const first = checked.issues[0]!;
    throw new SpecError('SPEC_INVALID', `${first.path}: ${first.message}`, first.hint ? { hint: first.hint } : {});
  }
  if (checked.spec.levels.every((level) => level.walls.length > 0)) return checked.spec;
  const solved = solveLayout(checked.spec);
  if (solved.score === Infinity) {
    const first = solved.issues[0]!;
    throw new SpecError('LINT_FAIL', first.message, first.hint ? { hint: first.hint } : {});
  }
  return solved.spec;
}

function lintSummary(lint: LintResult): NonNullable<CliResult['lint']> {
  return {
    passed: lint.passed,
    errors: lint.issues.filter((issue) => issue.severity === 'error').length,
    warnings: lint.issues.filter((issue) => issue.severity === 'warning').length,
    issues: lint.issues.map((issue) => ({ ...issue })),
  };
}

const titleOf = (spec: BuildingSpec) => (spec.metadata.brief.length > 70 ? `${spec.metadata.brief.slice(0, 67)}...` : spec.metadata.brief) || spec.specId;
const today = () => new Date().toISOString().slice(0, 10);

function write(path: string, data: string | Uint8Array): string {
  mkdirSync(dirname(resolve(path)), { recursive: true });
  writeFileSync(path, data);
  return path;
}

const PDF_TYPES = ['drawing', 'deck', 'spec'] as const;
type PdfType = (typeof PDF_TYPES)[number];

async function pdf(type: PdfType, spec: BuildingSpec, layouts: Layout2D[]): Promise<Uint8Array> {
  const title = titleOf(spec);
  const date = today();
  if (type === 'drawing') {
    return buildDrawingSet(layouts, { paperSize: drawingSetPaper(layouts), scale: 100, titleBlock: { projectId: spec.specId, title, date, revision: 'A', orientation: spec.site.orientation } });
  }
  if (type === 'deck') return buildClientDeck(spec, layouts, { title, date, pricing: PRICING_TABLES['eu-sample']! });
  return buildSpecBook(spec, layouts, { title, date });
}

async function tourPage(spec: BuildingSpec, layouts: Layout2D[]): Promise<string> {
  let scene = buildBuilding(spec, layouts);
  for (const layout of layouts) {
    for (const room of layout.rooms) {
      const items = defaultFurnishing(room.type).map(localItem);
      const { placed } = placeFurniture(room, items, { layout });
      scene = addFurniture(scene, room.roomId, layout.level.levelId, placed, items);
    }
  }
  const glb = await exportGLB(scene, { draco: false, embedTextures: 'auto' });
  const script = await bundle({
    entryPoints: [join(REPO, 'packages', 'tour', 'src', 'entry.ts')],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'es2020',
    conditions: ['workspace-source'],
    define: { 'import.meta.url': 'location.href' },
    write: false,
    logLevel: 'error',
  });
  return standaloneHtml({ title: titleOf(spec), bundleJs: script.outputFiles[0]!.text, glb: glb.bytes, data: buildTourData(spec, scene), sounds: loadSoundPack() });
}

async function buildAll(spec: BuildingSpec, layouts: Layout2D[], out: string): Promise<string[]> {
  const files: string[] = [];
  const put = (name: string, data: string | Uint8Array) => files.push(write(join(out, name), data));
  for (const layout of layouts) {
    put(`plan-${layout.level.levelId}.svg`, renderLevelSVG(layout, { paperSize: 'A3', scale: 100, theme: 'presentation' }));
    put(`plan-${layout.level.levelId}.dxf`, toDXF(layout));
  }
  put('areas.json', canonicalJson(layouts.map(areaSchedule)));
  const scene = buildBuilding(spec, layouts);
  put('scene.glb', (await exportGLB(scene, { draco: true, embedTextures: 'auto' })).bytes);
  put('colliders.json', canonicalJson(extractColliders(scene)));
  for (const type of PDF_TYPES) put(`${type}.pdf`, await pdf(type, spec, layouts));
  return files;
}

interface Outcome {
  files: string[];
  lint?: LintResult;
  /** Set when lint blocked the work, so nothing was written. */
  blocked?: boolean;
}

async function run(command: string, positionals: string[], values: Record<string, string | boolean | undefined>, io: CliIo): Promise<Outcome> {
  const specPath = positionals[0];
  const profile = values.profile as string | undefined;
  switch (command) {
    case 'init': {
      const dir = specPath ?? '.';
      const target = join(dir, 'spec.json');
      if (existsSync(target)) throw new Usage(`"${target}" already exists, and was left as it is.`);
      mkdirSync(dir, { recursive: true });
      copyFileSync(join(REPO, 'examples', '03-2br-90m2', 'spec.json'), target);
      return { files: [target] };
    }
    case 'lint': {
      if (profile && !Object.hasOwn(PROFILES, profile)) throw new Usage(`There is no profile "${profile}". Use one of: ${Object.keys(PROFILES).join(', ')}.`);
      const spec = loadSpec(specPath);
      return { files: [], lint: lintPlan(compilePlan(spec), spec, profile) };
    }
    case 'build':
    case 'export':
    case 'tour': {
      const type = values.type as string | undefined;
      if (command === 'export' && !PDF_TYPES.includes(type as PdfType)) throw new Usage(`Say which file with --type: ${PDF_TYPES.join(', ')}.`);
      const spec = loadSpec(specPath);
      const layouts = compilePlan(spec);
      const lint = lintPlan(layouts, spec);
      if (!lint.passed) return { files: [], lint, blocked: true };
      const out = values.out as string | undefined;
      if (command === 'build') return { files: await buildAll(spec, layouts, out ?? 'dist'), lint };
      if (command === 'export') return { files: [write(out ?? `${type}.pdf`, await pdf(type as PdfType, spec, layouts))], lint };
      return { files: [write(out ?? 'tour.html', await tourPage(spec, layouts))], lint };
    }
    case 'serve': {
      const port = Number(values.port ?? 3000);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Usage(`"${values.port}" is not a port number.`);
      await io.serve(port);
      return { files: [] };
    }
    default:
      throw new Usage(command ? `There is no command "${command}".` : 'Name a command.');
  }
}

/** Run one command and return its exit code. */
export async function runCli(argv: string[], io: CliIo = defaultIo): Promise<number> {
  const asJson = argv.includes('--json');
  const finish = (result: CliResult, code: number) => {
    if (asJson) io.out(JSON.stringify(CliResultSchema.parse(result)));
    else {
      for (const file of result.files) io.out(file);
      for (const issue of (result.lint?.issues ?? []) as unknown as { severity?: string; code: string; message: string }[]) io.out(`${issue.severity ?? 'error'}  ${issue.code}  ${issue.message}`);
      if (result.lint) io.out(result.lint.passed ? `Lint passed with ${result.lint.warnings} warning(s).` : `Lint failed with ${result.lint.errors} error(s).`);
      if (result.error) io.err(`${result.error.message}${result.error.hint ? ` ${result.error.hint}` : ''}`);
    }
    return code;
  };

  let command = '';
  try {
    const parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        out: { type: 'string' },
        type: { type: 'string' },
        port: { type: 'string' },
        profile: { type: 'string' },
        json: { type: 'boolean' },
        help: { type: 'boolean' },
      },
    });
    command = parsed.positionals[0] ?? '';
    if (parsed.values.help) {
      io.out(USAGE);
      return EXIT_OK;
    }
    const outcome = await run(command, parsed.positionals.slice(1), parsed.values, io);
    const lint = outcome.lint ? lintSummary(outcome.lint) : undefined;
    const failed = outcome.blocked === true || lint?.passed === false;
    return finish({ ok: !failed, command, files: outcome.files, ...(lint ? { lint } : {}) }, failed ? EXIT_LINT : EXIT_OK);
  } catch (error) {
    if (error instanceof SpecError && error.code === 'LINT_FAIL') {
      return finish({ ok: false, command, files: [], error: { code: error.code, message: error.message, ...(error.hint ? { hint: error.hint } : {}) } }, EXIT_LINT);
    }
    const code = error instanceof SpecError ? error.code : error instanceof Usage ? 'USAGE' : 'INTERNAL';
    const hint = error instanceof SpecError ? error.hint : error instanceof Usage ? `Run with --help for the commands.` : undefined;
    return finish({ ok: false, command, files: [], error: { code, message: (error as Error).message, ...(hint ? { hint } : {}) } }, EXIT_INTERNAL);
  }
}
