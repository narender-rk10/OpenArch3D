import { SPEC_VERSION } from './constants.js';
import { SpecError } from './contracts.js';
import { migrateV1 } from './project.js';

export type Migration = (spec: any) => any;
export type MigrationTable = Record<string, Migration>;

/** One entry per schema step, keyed `from->to`. */
export const MIGRATIONS: MigrationTable = { '1.0->2.0': migrateV1 };

function parseVersion(version: unknown): [number, number] {
  const match = typeof version === 'string' ? /^(\d+)\.(\d+)$/.exec(version) : null;
  if (!match) {
    throw new SpecError('SPEC_INVALID', `Invalid spec version: ${JSON.stringify(version)}`, {
      hint: `version must look like "${SPEC_VERSION}".`,
    });
  }
  return [Number(match[1]), Number(match[2])];
}

export function compareVersions(a: string, b: string): number {
  const [aMajor, aMinor] = parseVersion(a);
  const [bMajor, bMinor] = parseVersion(b);
  return aMajor - bMajor || aMinor - bMinor;
}

/**
 * Walk a spec forward through the migration table. Migrations are pure, so the input is untouched.
 * @deterministic
 */
export function migrate(
  spec: any,
  to: string,
  opts: { migrations?: MigrationTable; latest?: string } = {},
): any {
  const migrations = opts.migrations ?? MIGRATIONS;
  const latest = opts.latest ?? SPEC_VERSION;
  const from: unknown = spec?.version;
  parseVersion(from);

  if (compareVersions(from as string, latest) > 0) {
    throw new SpecError(
      'SPEC_INVALID',
      `Spec version ${from as string} is newer than this library (${latest}).`,
      { hint: 'upgrade library' },
    );
  }
  if (compareVersions(to, latest) > 0) {
    throw new SpecError('SPEC_INVALID', `Target version ${to} is newer than this library (${latest}).`, {
      hint: 'upgrade library',
    });
  }
  if (compareVersions(from as string, to) > 0) {
    throw new SpecError('SPEC_INVALID', `Cannot downgrade a spec from ${from as string} to ${to}.`, {
      hint: `Migrations only run forward; keep the spec at ${from as string} or later.`,
    });
  }

  let current = spec;
  let version = from as string;
  while (version !== to) {
    const key = Object.keys(migrations)
      .filter((k) => k.startsWith(`${version}->`))
      .sort()[0];
    if (key === undefined) {
      throw new SpecError('SPEC_INVALID', `No migration path from ${version} to ${to}.`, {
        hint: `Add a "${version}->..." entry to MIGRATIONS.`,
      });
    }
    current = migrations[key]!(current);
    version = key.split('->')[1]!;
    if (current?.version !== version) {
      throw new SpecError('INTERNAL', `Migration ${key} did not set version to ${version}.`);
    }
  }
  return current;
}
