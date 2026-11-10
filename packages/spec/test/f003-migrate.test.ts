import { describe, expect, it } from 'vitest';
import { MIGRATIONS, migrate, SpecError, type MigrationTable } from '../src/index.js';

// The real table is empty until the schema first evolves, so the chain runs on a table with
// the same shape. Each real migration added later gets its own golden test here.
const table: MigrationTable = {
  '1.0->1.1': (s) => ({ ...s, version: '1.1', a: 1 }),
  '1.1->1.2': (s) => ({ ...s, version: '1.2', b: s.a + 1 }),
  '1.2->1.3': ({ a, ...s }) => ({ ...s, version: '1.3', c: a + s.b }),
};
const opts = { migrations: table, latest: '1.3' };

describe('F-003 migrate', () => {
  it('runs each step against a golden input', () => {
    expect(migrate({ version: '1.0' }, '1.1', opts)).toEqual({ version: '1.1', a: 1 });
    expect(migrate({ version: '1.1', a: 1 }, '1.2', opts)).toEqual({ version: '1.2', a: 1, b: 2 });
    expect(migrate({ version: '1.2', a: 1, b: 2 }, '1.3', opts)).toEqual({ version: '1.3', b: 2, c: 3 });
  });

  it('chains 1.0 → 1.3', () => {
    expect(migrate({ version: '1.0', keep: 'me' }, '1.3', opts)).toEqual({
      version: '1.3',
      keep: 'me',
      b: 2,
      c: 3,
    });
  });

  it('does not mutate its input', () => {
    const input = Object.freeze({ version: '1.0' });
    expect(() => migrate(input, '1.3', opts)).not.toThrow();
  });

  it('is a no-op at the target version', () => {
    const spec = { version: '1.3', x: 1 };
    expect(migrate(spec, '1.3', opts)).toBe(spec);
  });

  it('fails a downgrade cleanly', () => {
    expect(() => migrate({ version: '1.2' }, '1.0', opts)).toThrow(/Cannot downgrade/);
    try {
      migrate({ version: '1.2' }, '1.0', opts);
    } catch (error) {
      expect(error).toBeInstanceOf(SpecError);
      expect((error as SpecError).code).toBe('SPEC_INVALID');
    }
  });

  it('hard-fails a spec newer than the code', () => {
    try {
      migrate({ version: '2.0' }, '1.3', opts);
      expect.unreachable();
    } catch (error) {
      expect((error as SpecError).code).toBe('SPEC_INVALID');
      expect((error as SpecError).hint).toBe('upgrade library');
    }
  });

  it('fails on a gap in the table and on a malformed version', () => {
    expect(() => migrate({ version: '1.0' }, '1.3', { migrations: {}, latest: '1.3' })).toThrow(/No migration path/);
    expect(() => migrate({ version: 'one' }, '1.3', opts)).toThrow(/Invalid spec version/);
  });

  it('compares versions numerically, so 1.10 is newer than 1.9', () => {
    const numeric: MigrationTable = { '1.9->1.10': (s) => ({ ...s, version: '1.10' }) };
    expect(migrate({ version: '1.9' }, '1.10', { migrations: numeric, latest: '1.10' }).version).toBe('1.10');
  });

  it('ships one real step, from 1.0 to 2.0 (F-154)', () => {
    expect(Object.keys(MIGRATIONS)).toEqual(['1.0->2.0']);
  });
});
