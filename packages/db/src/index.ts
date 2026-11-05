import { mkdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import type { SpecRecord, SpecStore } from '@project/mcp-router';
import { newId } from '@project/spec';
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
];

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

/** Specs and their furniture, kept per organization. */
export class PgSpecStore implements SpecStore {
  constructor(private readonly db: Database) {}

  async get(orgId: string, specId: string): Promise<SpecRecord | undefined> {
    const rows = await this.db.asOrg(orgId, (query) => query<{ spec: SpecRecord['spec']; furniture: SpecRecord['furniture'] }>('SELECT spec, furniture FROM specs WHERE spec_id = $1', [specId]));
    return rows[0];
  }

  async put(orgId: string, record: SpecRecord): Promise<void> {
    await this.db.asOrg(orgId, (query) =>
      query(
        `INSERT INTO specs (org_id, spec_id, spec, furniture) VALUES ($1, $2, $3::jsonb, $4::jsonb)
         ON CONFLICT (org_id, spec_id) DO UPDATE SET spec = EXCLUDED.spec, furniture = EXCLUDED.furniture, updated_at = now()`,
        [orgId, record.spec.specId, JSON.stringify(record.spec), JSON.stringify(record.furniture)],
      ),
    );
  }
}

export interface Project {
  id: string;
  title: string;
  region: string;
  specId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredMessage {
  id: string;
  role: 'user' | 'assistant';
  content: { text: string; tools?: { name: string; ok: boolean; note?: string }[] };
  createdAt: string;
}

const toProject = (row: Record<string, any>): Project => ({
  id: row.id,
  title: row.title,
  region: row.region,
  specId: row.spec_id ?? null,
  createdAt: new Date(row.created_at).toISOString(),
  updatedAt: new Date(row.updated_at).toISOString(),
});

export class Projects {
  constructor(private readonly db: Database) {}

  list(orgId: string): Promise<Project[]> {
    return this.db.asOrg(orgId, async (query) => (await query('SELECT * FROM projects ORDER BY updated_at DESC, id DESC')).map(toProject));
  }

  get(orgId: string, id: string): Promise<Project | undefined> {
    return this.db.asOrg(orgId, async (query) => (await query('SELECT * FROM projects WHERE id = $1', [id])).map(toProject)[0]);
  }

  create(orgId: string, title: string, region: string): Promise<Project> {
    return this.db.asOrg(orgId, async (query) =>
      toProject((await query('INSERT INTO projects (id, org_id, title, region) VALUES ($1, $2, $3, $4) RETURNING *', [newId(), orgId, title, region]))[0]!),
    );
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

  messages(orgId: string, projectId: string): Promise<StoredMessage[]> {
    return this.db.asOrg(orgId, async (query) =>
      (await query('SELECT * FROM messages WHERE project_id = $1 ORDER BY id', [projectId])).map((row) => ({
        id: row.id,
        role: row.role,
        content: row.content,
        createdAt: new Date(row.created_at).toISOString(),
      })),
    );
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

  async deleteSession(tokenHash: string): Promise<void> {
    await this.db.system((query) => query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]));
  }
}
