import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { BuildingSpec } from '@openarch3d/spec';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Accounts, Database, PgJobStore, PgSpecStore, Projects, type Account } from '../src/index.js';
import { buildingSpec, parseSpec } from '@openarch3d/spec';

const fixture = (name: string): BuildingSpec =>
  buildingSpec(parseSpec(JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples', name, 'spec.json'), 'utf8'))));

let db: Database;
let accounts: Accounts;
let projects: Projects;
let specs: PgSpecStore;
let a: Account;
let b: Account;

beforeAll(async () => {
  // Set TEST_DATABASE_URL to run this against a Postgres server, on an empty database.
  db = await Database.open(process.env.TEST_DATABASE_URL);
  accounts = new Accounts(db);
  projects = new Projects(db);
  specs = new PgSpecStore(db);
  a = (await accounts.create('a@example.com', 'hash-a'))!;
  b = (await accounts.create('b@example.com', 'hash-b'))!;
});
afterAll(() => db.close());

describe('accounts', () => {
  it('gives each new user their own organization', () => {
    expect(a.orgId).not.toBe(b.orgId);
  });

  it('refuses a second account on one email', async () => {
    expect(await accounts.create('a@example.com', 'x')).toBeNull();
  });

  it('finds a user by email, with their password hash', async () => {
    expect(await accounts.findByEmail('a@example.com')).toMatchObject({ orgId: a.orgId, passwordHash: 'hash-a' });
    expect(await accounts.findByEmail('nobody@example.com')).toBeUndefined();
  });

  it('a session works until it expires or is deleted', async () => {
    await accounts.createSession('live', a, 3600);
    expect(await accounts.findSession('live')).toMatchObject({ userId: a.userId, orgId: a.orgId });
    await accounts.deleteSession('live');
    expect(await accounts.findSession('live')).toBeUndefined();
    await accounts.createSession('old', a, -10);
    expect(await accounts.findSession('old')).toBeUndefined();
  });
});

describe('saved state', () => {
  it('stores a spec and its furniture exactly', async () => {
    const spec = fixture('03-2br-90m2');
    const furniture = { living: { levelId: 'ground', placed: [{ itemId: 'sofa.modern-3seat', position: [1, 2, 0] as [number, number, number], rotation: 90 }] } };
    await specs.put(a.orgId, { spec, furniture });
    const loaded = await specs.get(a.orgId, spec.specId);
    expect(loaded?.spec).toEqual(spec);
    expect(loaded?.furniture).toEqual(furniture);
  });

  it('a second save updates in place', async () => {
    const spec = fixture('01-studio-40m2');
    await specs.put(a.orgId, { spec, furniture: {} });
    await specs.put(a.orgId, { spec: { ...spec, units: 'imperial' }, furniture: {} });
    expect((await specs.get(a.orgId, spec.specId))?.spec.units).toBe('imperial');
  });

  it('F-178: keeps each change as a version, goes back to one as a new version, and shows none to another organization', async () => {
    const spec = { ...fixture('02-1br-55m2'), specId: '01M78VERSIONS0000000000000' };
    await specs.put(a.orgId, { spec, furniture: {} });
    await specs.put(a.orgId, { spec, furniture: {} });
    await specs.put(a.orgId, { spec: { ...spec, units: 'imperial' }, furniture: {} });
    const versions = await specs.versions(a.orgId, spec.specId);
    expect(versions.map((v) => v.version)).toEqual([2, 1]);
    expect(versions[1]!.label).toBe('First saved');
    const first = await specs.readVersion(a.orgId, spec.specId, 1);
    await specs.putProject(a.orgId, first!, 'Went back to version 1');
    expect((await specs.get(a.orgId, spec.specId))?.spec.units).toBe(spec.units);
    expect((await specs.versions(a.orgId, spec.specId))[0]).toMatchObject({ version: 3, label: 'Went back to version 1' });
    expect(await specs.versions(b.orgId, spec.specId)).toEqual([]);
    expect(await specs.readVersion(b.orgId, spec.specId, 1)).toBeUndefined();
    // F-187: a name is kept with its version, and another organization cannot name it.
    expect(await specs.nameVersion(a.orgId, spec.specId, 1, 'Client review')).toBe(true);
    expect((await specs.versions(a.orgId, spec.specId)).at(-1)).toMatchObject({ version: 1, name: 'Client review' });
    expect(await specs.nameVersion(b.orgId, spec.specId, 1, 'Theirs')).toBe(false);
  });

  it('keeps projects and their chat in order', async () => {
    const project = await projects.create(a.orgId, 'Home', 'in');
    expect(project).toMatchObject({ title: 'Home', region: 'in', specId: null });
    await projects.addMessage(a.orgId, project.id, 'user', { text: 'first' });
    await projects.addMessage(a.orgId, project.id, 'assistant', { text: 'second', tools: [{ name: 'compile_plan', ok: true }] });
    const history = await projects.messages(a.orgId, project.id);
    expect(history.map((m) => m.content.text)).toEqual(['first', 'second']);
    expect(history[1]!.content.tools![0]!.name).toBe('compile_plan');
    await projects.setSpec(a.orgId, project.id, 'SPEC1');
    expect((await projects.get(a.orgId, project.id))?.specId).toBe('SPEC1');
    expect(await projects.recentUserMessages(a.orgId, 60)).toBeGreaterThanOrEqual(1);
  });

  it('deleting a project deletes its chat', async () => {
    const project = await projects.create(a.orgId, 'Temp', 'eu');
    await projects.addMessage(a.orgId, project.id, 'user', { text: 'x' });
    await projects.delete(a.orgId, project.id);
    expect(await projects.get(a.orgId, project.id)).toBeUndefined();
    expect(await projects.messages(a.orgId, project.id)).toEqual([]);
  });

  it('survives a restart when stored in a folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'db-'));
    let first = await Database.open(dir);
    const created = await new Accounts(first).create('c@example.com', 'hash');
    const project = await new Projects(first).create(created!.orgId, 'Saved', 'us');
    await first.close();
    first = await Database.open(dir);
    expect((await new Projects(first).get(created!.orgId, project.id))?.title).toBe('Saved');
    await first.close();
    rmSync(dir, { recursive: true, force: true });
    // Opening a stored database twice takes a while when every test file runs at once.
  }, 60000);
});

// F-141: every query here deliberately has no org filter, so only the database can be protecting the data.
describe('F-141 organization isolation', () => {
  let secretSpecId: string;
  let secretProjectId: string;

  beforeAll(async () => {
    const spec = fixture('02-1br-55m2');
    secretSpecId = spec.specId;
    await specs.put(a.orgId, { spec, furniture: {} });
    const project = await projects.create(a.orgId, 'Secret', 'eu');
    secretProjectId = project.id;
    await projects.addMessage(a.orgId, project.id, 'user', { text: 'private brief' });
    await new PgJobStore(db).save(a.orgId, { jobId: 'job-a', type: 'export', status: 'succeeded', progress: 1, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', meta: {} });
  });

  it('a job is read back by its own organization only, and saving again updates it', async () => {
    const store = new PgJobStore(db);
    expect(await store.load(a.orgId, 'job-a')).toMatchObject({ status: 'succeeded' });
    expect(await store.load(b.orgId, 'job-a')).toBeUndefined();
    const job = (await store.load(a.orgId, 'job-a'))!;
    await store.save(a.orgId, { ...job, progress: 0.5 });
    expect(await store.load(a.orgId, 'job-a')).toMatchObject({ progress: 0.5 });
    await store.save(a.orgId, job);
  });

  it.each(['specs', 'projects', 'messages', 'jobs'])('a query on %s with no filter sees only its own rows', async (table) => {
    const theirs = await db.asOrg(b.orgId, (query) => query(`SELECT org_id FROM ${table}`));
    expect(theirs.every((row) => row.org_id === b.orgId)).toBe(true);
    const ours = await db.asOrg(a.orgId, (query) => query(`SELECT org_id FROM ${table}`));
    expect(ours.length).toBeGreaterThan(0);
    expect(ours.every((row) => row.org_id === a.orgId)).toBe(true);
  });

  it('the store and project calls see nothing across organizations', async () => {
    expect(await specs.get(b.orgId, secretSpecId)).toBeUndefined();
    expect(await projects.get(b.orgId, secretProjectId)).toBeUndefined();
    expect(await projects.messages(b.orgId, secretProjectId)).toEqual([]);
  });

  it('cannot write a row into another organization', async () => {
    await expect(db.asOrg(b.orgId, (query) => query('INSERT INTO projects (id, org_id, title, region) VALUES ($1, $2, $3, $4)', ['X1', a.orgId, 'Injected', 'eu']))).rejects.toThrow(/row-level security/);
  });

  it('an unfiltered update or delete cannot touch other organizations', async () => {
    await db.asOrg(b.orgId, (query) => query(`UPDATE projects SET title = 'Hacked'`));
    await db.asOrg(b.orgId, (query) => query('DELETE FROM projects'));
    expect((await projects.get(a.orgId, secretProjectId))?.title).toBe('Secret');
  });

  it('cannot move a row into another organization', async () => {
    const own = await projects.create(b.orgId, 'Mine', 'eu');
    await expect(db.asOrg(b.orgId, (query) => query('UPDATE projects SET org_id = $1 WHERE id = $2', [a.orgId, own.id]))).rejects.toThrow(/row-level security/);
  });

  it('with no organization set, nothing is visible', async () => {
    const rows = await db.asOrg('', (query) => query('SELECT * FROM projects'));
    expect(rows).toEqual([]);
  });

  it('customer queries cannot read accounts or sessions', async () => {
    await expect(db.asOrg(a.orgId, (query) => query('SELECT * FROM users'))).rejects.toThrow(/permission denied/);
    await expect(db.asOrg(a.orgId, (query) => query('SELECT * FROM sessions'))).rejects.toThrow(/permission denied/);
  });

  it('a failed transaction leaves nothing behind, and the role does not leak to the next one', async () => {
    await expect(
      db.asOrg(a.orgId, async (query) => {
        await query('INSERT INTO projects (id, org_id, title, region) VALUES ($1, $2, $3, $4)', ['ROLLBACK1', a.orgId, 'Gone', 'eu']);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await projects.get(a.orgId, 'ROLLBACK1')).toBeUndefined();
    expect((await db.system((query) => query('SELECT current_user AS who')))[0]!.who).not.toBe('app_user');
  });
});
