import { mkdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { KEEP_VERSIONS, ProjectSpecStore, projectHash, storedProject, versionLabel, versionName, type JobStore, type StoredProject, type VersionInfo } from '@openarch3d/mcp-router';
import { newId, type Job } from '@openarch3d/spec';
import pg from 'pg';

/** One statement inside a transaction. Both Postgres drivers fit this. */
export type Query = <R = Record<string, any>>(sql: string, params?: unknown[]) => Promise<R[]>;

/** The role customer data is read through. It is not a superuser, so row-level security binds it. */
const APP_ROLE = 'app_user';

const MIGRATIONS: string[] = [
  `
  DO $$ BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
      CREATE ROLE ${APP_ROLE} NOLOGIN;
    END IF;
  END $$;

  CREATE TABLE orgs (
    id text PRIMARY KEY,
    name text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE users (
    id text PRIMARY KEY,
    email text NOT NULL UNIQUE,
    password_hash text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE memberships (
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    org_id text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, org_id)
  );

  CREATE TABLE sessions (
    token_hash text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    org_id text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
  );

  CREATE TABLE specs (
    org_id text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    spec_id text NOT NULL,
    spec jsonb NOT NULL,
    furniture jsonb NOT NULL DEFAULT '{}',
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, spec_id)
  );

  CREATE TABLE projects (
    id text PRIMARY KEY,
    org_id text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    title text NOT NULL,
    region text NOT NULL,
    spec_id text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX projects_by_org ON projects (org_id, updated_at DESC);

  CREATE TABLE messages (
    id text PRIMARY KEY,
    org_id text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    role text NOT NULL,
    content jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX messages_by_project ON messages (project_id, id);

  ALTER TABLE specs ENABLE ROW LEVEL SECURITY;
  ALTER TABLE specs FORCE ROW LEVEL SECURITY;
  CREATE POLICY org_isolation ON specs USING (org_id = current_setting('app.org_id', true)) WITH CHECK (org_id = current_setting('app.org_id', true));

  ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
  ALTER TABLE projects FORCE ROW LEVEL SECURITY;
  CREATE POLICY org_isolation ON projects USING (org_id = current_setting('app.org_id', true)) WITH CHECK (org_id = current_setting('app.org_id', true));

  ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
  ALTER TABLE messages FORCE ROW LEVEL SECURITY;
  CREATE POLICY org_isolation ON messages USING (org_id = current_setting('app.org_id', true)) WITH CHECK (org_id = current_setting('app.org_id', true));

  GRANT SELECT, INSERT, UPDATE, DELETE ON specs, projects, messages TO ${APP_ROLE};
  `,
  `
  ALTER TABLE projects ADD COLUMN marketing jsonb NOT NULL DEFAULT '{}';

  CREATE TABLE outputs (
    id text PRIMARY KEY,
    org_id text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    spec_id text NOT NULL,
    kind text NOT NULL,
    format text NOT NULL,
    relative_path text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX outputs_by_spec ON outputs (org_id, spec_id, id DESC);
  ALTER TABLE outputs ENABLE ROW LEVEL SECURITY;
  ALTER TABLE outputs FORCE ROW LEVEL SECURITY;
  CREATE POLICY org_isolation ON outputs USING (org_id = current_setting('app.org_id', true)) WITH CHECK (org_id = current_setting('app.org_id', true));
  GRANT SELECT, INSERT, UPDATE, DELETE ON outputs TO ${APP_ROLE};

  -- Read before anyone is signed in, like sessions, so customer queries get no access to it.
  CREATE TABLE shares (
    token_hash text PRIMARY KEY,
    org_id text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX shares_by_project ON shares (project_id);
  `,
  `
  CREATE TABLE jobs (
    org_id text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    job_id text NOT NULL,
    job jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, job_id)
  );
  ALTER TABLE jobs ENABLE ROW LEVEL SECURITY;
  ALTER TABLE jobs FORCE ROW LEVEL SECURITY;
  CREATE POLICY org_isolation ON jobs USING (org_id = current_setting('app.org_id', true)) WITH CHECK (org_id = current_setting('app.org_id', true));
  GRANT SELECT, INSERT, UPDATE, DELETE ON jobs TO ${APP_ROLE};
  `,
  `
  -- F-178: earlier saves of each project, so any of the last few can be gone back to.
  CREATE TABLE spec_versions (
    org_id text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    spec_id text NOT NULL,
    version int NOT NULL,
    label text NOT NULL,
    hash text NOT NULL,
    spec jsonb NOT NULL,
    furniture jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, spec_id, version)
  );
  ALTER TABLE spec_versions ENABLE ROW LEVEL SECURITY;
  ALTER TABLE spec_versions FORCE ROW LEVEL SECURITY;
  CREATE POLICY org_isolation ON spec_versions USING (org_id = current_setting('app.org_id', true)) WITH CHECK (org_id = current_setting('app.org_id', true));
  GRANT SELECT, INSERT, UPDATE, DELETE ON spec_versions TO ${APP_ROLE};
  `,
  `
  -- F-187: a version can be named, and a named one is kept for good.
  ALTER TABLE spec_versions ADD COLUMN name text;
  `,
  `
  -- F-191: a project has a link for a professional to review it, and another for buyers to walk it.
  ALTER TABLE shares ADD COLUMN kind text NOT NULL DEFAULT 'review';
  `,
  `
  -- F-192: what an account has chosen, such as which AI models answer it.
  ALTER TABLE orgs ADD COLUMN settings jsonb NOT NULL DEFAULT '{}';
  `,
  `
  -- F-209: what a project is made of, chosen by the person at the start: [{ type, name?, count? }].
  ALTER TABLE projects ADD COLUMN types jsonb NOT NULL DEFAULT '[]';
  `,
  `
  -- F-211: the settings of each engineering report of a project, by kind: { cost: {...}, solar: {...} }.
  ALTER TABLE projects ADD COLUMN engineering jsonb NOT NULL DEFAULT '{}';
  `,
  `
  -- F-226: the project's own wording of the AI's prompts, by prompt id: { interior: "...", chat: "..." }.
  ALTER TABLE projects ADD COLUMN prompts jsonb NOT NULL DEFAULT '{}';
  `,
];

/** F-192: an account's choices. Every field is optional: unset means the server's default. */
export interface OrgSettings {
  /** The model that chats and picks tools. */
  chatModel?: string;
  /** The model that makes pictures. */
  imageModel?: string;
}

/** F-191: who a share link is for: a professional reviewing the design, or buyers walking the home. */
export type ShareKind = 'review' | 'buyers';

interface Driver {
  transaction<T>(work: (query: Query) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

function pgliteDriver(dataDir: string | undefined): Driver {
  if (dataDir) mkdirSync(dataDir, { recursive: true });
  const client = new PGlite(dataDir);
  return {
    transaction: async (work) =>
      (await client.transaction(async (tx) => work((async (sql: string, params?: unknown[]) => (await tx.query(sql, params as any[])).rows) as Query))) as any,
    exec: async (sql) => {
      await client.exec(sql);
    },
    close: () => client.close(),
  };
}

function postgresDriver(connectionString: string): Driver {
  const pool = new pg.Pool({ connectionString });
  return {
    async transaction(work) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work((async (sql: string, params?: unknown[]) => (await client.query(sql, params as any[])).rows) as Query);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
    exec: async (sql) => {
      await pool.query(sql);
    },
    close: () => pool.end(),
  };
}

export class Database {
  private constructor(private readonly driver: Driver) {}

  /**
   * A `postgres://` URL uses that server. Anything else is PGlite, real Postgres compiled to
   * WebAssembly, in the given folder, or in memory if none is given. Neither needs a code change.
   */
  static async open(location?: string): Promise<Database> {
    const db = new Database(/^postgres(ql)?:\/\//.test(location ?? '') ? postgresDriver(location!) : pgliteDriver(location));
    await db.migrate();
    return db;
  }

  private async migrate(): Promise<void> {
    await this.driver.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version int PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied = await this.driver.transaction((query) => query<{ version: number }>('SELECT version FROM schema_migrations'));
    const done = new Set(applied.map((row) => row.version));
    for (const [index, sql] of MIGRATIONS.entries()) {
      if (done.has(index)) continue;
      await this.driver.exec(sql);
      await this.driver.transaction((query) => query('INSERT INTO schema_migrations (version) VALUES ($1)', [index]));
    }
  }

  /**
   * Run work as one organization. Row-level security filters every statement in it, so a query
   * that forgets its WHERE clause still cannot see another organization's rows.
   */
  asOrg<T>(orgId: string, work: (query: Query) => Promise<T>): Promise<T> {
    return this.driver.transaction(async (query) => {
      await query(`SET LOCAL ROLE ${APP_ROLE}`);
      await query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
      return work(query);
    });
  }

  /** Accounts and sessions, which are read before anyone is known to belong to an organization. */
  system<T>(work: (query: Query) => Promise<T>): Promise<T> {
    return this.driver.transaction(work);
  }

  close(): Promise<void> {
    return this.driver.close();
  }
}

/** Specs and their furniture, kept per organization. A row holds a whole project (F-154). */
export class PgSpecStore extends ProjectSpecStore {
  constructor(private readonly db: Database) {
    super();
  }

  async getProject(orgId: string, specId: string): Promise<StoredProject | undefined> {
    const rows = await this.db.asOrg(orgId, (query) => query<{ spec: unknown; furniture: StoredProject['furniture'] }>('SELECT spec, furniture FROM specs WHERE spec_id = $1', [specId]));
    return rows[0] ? storedProject(rows[0]) : undefined;
  }

  async putProject(orgId: string, record: StoredProject, note?: string): Promise<void> {
    const specId = record.spec.specId;
    const hash = projectHash(record);
    await this.db.asOrg(orgId, async (query) => {
      const previous = await query<{ spec: unknown; furniture: StoredProject['furniture'] }>('SELECT spec, furniture FROM specs WHERE spec_id = $1', [specId]);
      await query(
        `INSERT INTO specs (org_id, spec_id, spec, furniture) VALUES ($1, $2, $3::jsonb, $4::jsonb)
         ON CONFLICT (org_id, spec_id) DO UPDATE SET spec = EXCLUDED.spec, furniture = EXCLUDED.furniture, updated_at = now()`,
        [orgId, specId, JSON.stringify(record.spec), JSON.stringify(record.furniture)],
      );
      // F-178: keep each save that changes something.
      const latest = await query<{ version: number; hash: string }>('SELECT version, hash FROM spec_versions WHERE spec_id = $1 ORDER BY version DESC LIMIT 1', [specId]);
      if (latest[0]?.hash === hash) return;
      const version = (latest[0]?.version ?? 0) + 1;
      const label = note ?? versionLabel(previous[0] ? storedProject(previous[0]) : undefined, record);
      await query('INSERT INTO spec_versions (org_id, spec_id, version, label, hash, spec, furniture) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)', [
        orgId,
        specId,
        version,
        label,
        hash,
        JSON.stringify(record.spec),
        JSON.stringify(record.furniture),
      ]);
      // F-187: the newest unnamed versions are kept, and every named one.
      await query(
        `DELETE FROM spec_versions WHERE spec_id = $1 AND name IS NULL AND version NOT IN (
           SELECT version FROM spec_versions WHERE spec_id = $1 AND name IS NULL ORDER BY version DESC LIMIT $2)`,
        [specId, KEEP_VERSIONS],
      );
    });
  }

  async versions(orgId: string, specId: string): Promise<VersionInfo[]> {
    const rows = await this.db.asOrg(orgId, (query) =>
      query<{ version: number; label: string; name: string | null; created_at: Date | string }>('SELECT version, label, name, created_at FROM spec_versions WHERE spec_id = $1 ORDER BY version DESC', [specId]),
    );
    return rows.map((row) => ({ version: row.version, label: row.label, at: new Date(row.created_at).toISOString(), ...(row.name ? { name: row.name } : {}) }));
  }

  async nameVersion(orgId: string, specId: string, version: number, name: string | null): Promise<boolean> {
    if (!Number.isInteger(version) || version < 1) return false;
    const rows = await this.db.asOrg(orgId, (query) => query<{ version: number }>('UPDATE spec_versions SET name = $3 WHERE spec_id = $1 AND version = $2 RETURNING version', [specId, version, versionName(name)]));
    return rows.length > 0;
  }

  async readVersion(orgId: string, specId: string, version: number): Promise<StoredProject | undefined> {
    if (!Number.isInteger(version) || version < 1) return undefined;
    const rows = await this.db.asOrg(orgId, (query) =>
      query<{ spec: unknown; furniture: StoredProject['furniture'] }>('SELECT spec, furniture FROM spec_versions WHERE spec_id = $1 AND version = $2', [specId, version]),
    );
    return rows[0] ? storedProject(rows[0]) : undefined;
  }
}

/** Job records, so a job's result can still be read after a restart (F-060). */
export class PgJobStore implements JobStore {
  constructor(private readonly db: Database) {}

  async save(orgId: string, job: Job<unknown>): Promise<void> {
    await this.db.asOrg(orgId, (query) =>
      query(
        `INSERT INTO jobs (org_id, job_id, job) VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (org_id, job_id) DO UPDATE SET job = EXCLUDED.job, updated_at = now()`,
        [orgId, job.jobId, JSON.stringify(job)],
      ),
    );
  }

  async load(orgId: string, jobId: string): Promise<Job<unknown> | undefined> {
    const rows = await this.db.asOrg(orgId, (query) => query<{ job: Job<unknown> }>('SELECT job FROM jobs WHERE job_id = $1', [jobId]));
    return rows[0]?.job;
  }
}

/** F-209: one part of a project, by catalogue type. A township can hold ten buildings and a power network. */
export interface ProjectPart {
  type: string;
  name?: string;
  count: number;
}

export interface Project {
  id: string;
  title: string;
  region: string;
  types: ProjectPart[];
  /** F-211: settings of each engineering report, by kind. */
  engineering: Record<string, Record<string, unknown>>;
  specId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredMessage {
  id: string;
  role: 'user' | 'assistant';
  /** `attachments` counts the pictures sent with a message; the pictures themselves are not kept. */
  content: { text: string; tools?: { name: string; ok: boolean; note?: string }[]; attachments?: number };
  createdAt: string;
}

export interface StoredOutput {
  id: string;
  specId: string;
  kind: 'video' | 'marketing' | 'picture' | 'file';
  format: string;
  relative: string;
  createdAt: string;
}

const toProject = (row: Record<string, any>): Project => ({
  id: row.id,
  title: row.title,
  region: row.region,
  types: Array.isArray(row.types) ? row.types : [],
  engineering: row.engineering && typeof row.engineering === 'object' && !Array.isArray(row.engineering) ? row.engineering : {},
  specId: row.spec_id ?? null,
  createdAt: new Date(row.created_at).toISOString(),
  updatedAt: new Date(row.updated_at).toISOString(),
});

export class Projects {
  constructor(private readonly db: Database) {}

  /** The project a plan belongs to. */
  async bySpec(orgId: string, specId: string): Promise<Project | undefined> {
    const rows = await this.db.asOrg(orgId, (query) => query('SELECT * FROM projects WHERE spec_id = $1 ORDER BY updated_at DESC LIMIT 1', [specId]));
    return rows[0] ? toProject(rows[0]) : undefined;
  }

  list(orgId: string): Promise<Project[]> {
    return this.db.asOrg(orgId, async (query) => (await query('SELECT * FROM projects ORDER BY updated_at DESC, id DESC')).map(toProject));
  }

  get(orgId: string, id: string): Promise<Project | undefined> {
    return this.db.asOrg(orgId, async (query) => (await query('SELECT * FROM projects WHERE id = $1', [id])).map(toProject)[0]);
  }

  create(orgId: string, title: string, region: string, types: ProjectPart[] = []): Promise<Project> {
    return this.db.asOrg(orgId, async (query) =>
      toProject((await query('INSERT INTO projects (id, org_id, title, region, types) VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING *', [newId(), orgId, title, region, JSON.stringify(types)]))[0]!),
    );
  }

  setTypes(orgId: string, id: string, types: ProjectPart[]): Promise<void> {
    return this.db.asOrg(orgId, async (query) => {
      await query('UPDATE projects SET types = $1::jsonb, updated_at = now() WHERE id = $2', [JSON.stringify(types), id]);
    });
  }

  /** F-211: keep the settings of one engineering report. An empty object clears them. */
  setEngineering(orgId: string, id: string, kind: string, options: Record<string, unknown>): Promise<void> {
    return this.db.asOrg(orgId, async (query) => {
      await query('UPDATE projects SET engineering = jsonb_set(engineering, ARRAY[$1::text], $2::jsonb, true), updated_at = now() WHERE id = $3', [kind, JSON.stringify(options), id]);
    });
  }

  setSpec(orgId: string, id: string, specId: string): Promise<void> {
    return this.db.asOrg(orgId, async (query) => {
      await query('UPDATE projects SET spec_id = $1, updated_at = now() WHERE id = $2', [specId, id]);
    });
  }

  delete(orgId: string, id: string): Promise<void> {
    return this.db.asOrg(orgId, async (query) => {
      await query('DELETE FROM projects WHERE id = $1', [id]);
    });
  }

  addMessage(orgId: string, projectId: string, role: StoredMessage['role'], content: StoredMessage['content']): Promise<StoredMessage> {
    return this.db.asOrg(orgId, async (query) => {
      await query('UPDATE projects SET updated_at = now() WHERE id = $1', [projectId]);
      const [row] = await query('INSERT INTO messages (id, org_id, project_id, role, content) VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING *', [
        newId(),
        orgId,
        projectId,
        role,
        JSON.stringify(content),
      ]);
      return { id: row!.id, role: row!.role, content: row!.content, createdAt: new Date(row!.created_at).toISOString() };
    });
  }

  /** A project's messages, oldest first. With `latest`, only that many of the newest. */
  messages(orgId: string, projectId: string, latest?: number): Promise<StoredMessage[]> {
    const sql = latest === undefined
      ? ['SELECT * FROM messages WHERE project_id = $1 ORDER BY id', [projectId]] as const
      : ['SELECT * FROM (SELECT * FROM messages WHERE project_id = $1 ORDER BY id DESC LIMIT $2) newest ORDER BY id', [projectId, Math.max(0, Math.floor(latest))]] as const;
    return this.db.asOrg(orgId, async (query) =>
      (await query(sql[0], [...sql[1]])).map((row) => ({
        id: row.id,
        role: row.role,
        content: row.content,
        createdAt: new Date(row.created_at).toISOString(),
      })),
    );
  }

  async marketing(orgId: string, id: string): Promise<Record<string, unknown>> {
    const rows = await this.db.asOrg(orgId, (query) => query<{ marketing: Record<string, unknown> }>('SELECT marketing FROM projects WHERE id = $1', [id]));
    return rows[0]?.marketing ?? {};
  }

  setMarketing(orgId: string, id: string, marketing: Record<string, unknown>): Promise<void> {
    return this.db.asOrg(orgId, async (query) => {
      await query('UPDATE projects SET marketing = $1::jsonb, updated_at = now() WHERE id = $2', [JSON.stringify(marketing), id]);
    });
  }

  addOutput(orgId: string, output: Omit<StoredOutput, 'id' | 'createdAt'>): Promise<void> {
    return this.db.asOrg(orgId, async (query) => {
      // Files are named by content, so remaking the same thing moves it to the top instead of repeating it.
      await query('DELETE FROM outputs WHERE spec_id = $1 AND relative_path = $2', [output.specId, output.relative]);
      await query('INSERT INTO outputs (id, org_id, spec_id, kind, format, relative_path) VALUES ($1, $2, $3, $4, $5, $6)', [newId(), orgId, output.specId, output.kind, output.format, output.relative]);
    });
  }

  outputs(orgId: string, specId: string): Promise<StoredOutput[]> {
    return this.db.asOrg(orgId, async (query) =>
      // A limit for each kind, so a run of new drawings never hides an earlier film.
      (await query('SELECT * FROM (SELECT *, row_number() OVER (PARTITION BY kind ORDER BY id DESC) AS place FROM outputs WHERE spec_id = $1) AS kept WHERE place <= 100 ORDER BY id DESC', [specId])).map((row) => ({
        id: row.id,
        specId: row.spec_id,
        kind: row.kind,
        format: row.format,
        relative: row.relative_path,
        createdAt: new Date(row.created_at).toISOString(),
      })),
    );
  }

  /** Remove one item from a plan's list. Its file stays, because an earlier file may have been made from it. */
  deleteOutput(orgId: string, specId: string, id: string): Promise<void> {
    return this.db.asOrg(orgId, async (query) => {
      await query('DELETE FROM outputs WHERE spec_id = $1 AND id = $2', [specId, id]);
    });
  }

  /** Replaces any earlier link for this project, so the old one stops working. */
  createShare(orgId: string, projectId: string, tokenHash: string, ttlSeconds: number, kind: ShareKind = 'review'): Promise<string> {
    return this.db.system(async (query) => {
      await query('DELETE FROM shares WHERE project_id = $1 AND org_id = $2 AND kind = $3', [projectId, orgId, kind]);
      const [row] = await query<{ expires_at: string }>(
        'INSERT INTO shares (token_hash, org_id, project_id, expires_at, kind) VALUES ($1, $2, $3, now() + make_interval(secs => $4::int), $5) RETURNING expires_at',
        [tokenHash, orgId, projectId, ttlSeconds, kind],
      );
      return new Date(row!.expires_at).toISOString();
    });
  }

  async shareOf(orgId: string, projectId: string, kind: ShareKind = 'review'): Promise<{ expiresAt: string } | undefined> {
    const rows = await this.db.system((query) => query<{ expires_at: string }>('SELECT expires_at FROM shares WHERE project_id = $1 AND org_id = $2 AND kind = $3 AND expires_at > now()', [projectId, orgId, kind]));
    return rows[0] ? { expiresAt: new Date(rows[0].expires_at).toISOString() } : undefined;
  }

  revokeShare(orgId: string, projectId: string, kind: ShareKind = 'review'): Promise<void> {
    return this.db.system(async (query) => {
      await query('DELETE FROM shares WHERE project_id = $1 AND org_id = $2 AND kind = $3', [projectId, orgId, kind]);
    });
  }

  /** What a share link opens, or nothing if it is unknown, revoked or expired. */
  async findShare(tokenHash: string, kind: ShareKind = 'review'): Promise<{ orgId: string; projectId: string; expiresAt: string } | undefined> {
    const rows = await this.db.system((query) => query<{ org_id: string; project_id: string; expires_at: string }>('SELECT org_id, project_id, expires_at FROM shares WHERE token_hash = $1 AND kind = $2 AND expires_at > now()', [tokenHash, kind]));
    const row = rows[0];
    return row ? { orgId: row.org_id, projectId: row.project_id, expiresAt: new Date(row.expires_at).toISOString() } : undefined;
  }

  /** How many messages this organization sent lately, for its rate limit. */
  async recentUserMessages(orgId: string, withinSeconds: number): Promise<number> {
    const rows = await this.db.asOrg(orgId, (query) =>
      query<{ count: string | number }>(`SELECT count(*) AS count FROM messages WHERE role = 'user' AND created_at > now() - make_interval(secs => $1::int)`, [withinSeconds]),
    );
    return Number(rows[0]?.count ?? 0);
  }
}

export interface Account {
  userId: string;
  orgId: string;
  email: string;
}

/** Accounts and login sessions. Each new user gets their own organization. */
export class Accounts {
  constructor(private readonly db: Database) {}

  /** @returns null when the email is already taken */
  create(email: string, passwordHash: string): Promise<Account | null> {
    return this.db.system(async (query) => {
      const existing = await query('SELECT 1 FROM users WHERE email = $1', [email]);
      if (existing.length > 0) return null;
      const [userId, orgId] = [newId(), newId()];
      await query('INSERT INTO orgs (id, name) VALUES ($1, $2)', [orgId, email]);
      await query('INSERT INTO users (id, email, password_hash) VALUES ($1, $2, $3)', [userId, email, passwordHash]);
      await query('INSERT INTO memberships (user_id, org_id) VALUES ($1, $2)', [userId, orgId]);
      return { userId, orgId, email };
    });
  }

  async findByEmail(email: string): Promise<(Account & { passwordHash: string }) | undefined> {
    const rows = await this.db.system((query) =>
      query<{ id: string; email: string; password_hash: string; org_id: string }>(
        'SELECT u.id, u.email, u.password_hash, m.org_id FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.email = $1 ORDER BY m.org_id LIMIT 1',
        [email],
      ),
    );
    const row = rows[0];
    return row ? { userId: row.id, orgId: row.org_id, email: row.email, passwordHash: row.password_hash } : undefined;
  }

  async createSession(tokenHash: string, account: Account, ttlSeconds: number): Promise<void> {
    await this.db.system((query) =>
      query(`INSERT INTO sessions (token_hash, user_id, org_id, expires_at) VALUES ($1, $2, $3, now() + make_interval(secs => $4::int))`, [tokenHash, account.userId, account.orgId, ttlSeconds]),
    );
  }

  async findSession(tokenHash: string): Promise<Account | undefined> {
    const rows = await this.db.system((query) =>
      query<{ user_id: string; org_id: string; email: string }>(
        'SELECT s.user_id, s.org_id, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()',
        [tokenHash],
      ),
    );
    const row = rows[0];
    return row ? { userId: row.user_id, orgId: row.org_id, email: row.email } : undefined;
  }

  async settings(orgId: string): Promise<OrgSettings> {
    const rows = await this.db.system((query) => query<{ settings: OrgSettings | string }>('SELECT settings FROM orgs WHERE id = $1', [orgId]));
    const value = rows[0]?.settings;
    return (typeof value === 'string' ? (JSON.parse(value) as OrgSettings) : value) ?? {};
  }

  /** Merge choices into the account's; a field set to null goes back to the default. */
  async updateSettings(orgId: string, patch: { [K in keyof OrgSettings]?: OrgSettings[K] | null }): Promise<OrgSettings> {
    const next: Record<string, unknown> = { ...(await this.settings(orgId)) };
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete next[key];
      else if (value !== undefined) next[key] = value;
    }
    await this.db.system((query) => query('UPDATE orgs SET settings = $2::jsonb WHERE id = $1', [orgId, JSON.stringify(next)]));
    return next as OrgSettings;
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.db.system((query) => query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]));
  }
}
