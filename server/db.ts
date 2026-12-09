import type Database from 'better-sqlite3';
import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { hashSecret, getInitialTeamCodeFromEnvOrDefault, syncDatabaseSessionSecret } from './security.ts';

const require = createRequire(import.meta.url);

// Ensure Postgres BIGINT (COUNT/SUM) and NUMERIC return JS numbers instead of strings
pg.types.setTypeParser(20, (val: string) => parseInt(val, 10));
pg.types.setTypeParser(1700, (val: string) => parseFloat(val));

export interface RunResult {
  lastInsertRowid: number;
  changes: number;
}

export interface DbClient {
  get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined>;
  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]>;
  run(sql: string, ...params: unknown[]): Promise<RunResult>;
}

const PG_URL_PRIORITY_KEYS = [
  'STORAGE_URL',
  'POSTGRES_URL',
  'DATABASE_URL',
  'VERCEL_POSTGRES_URL',
  'NEON_DATABASE_URL',
  'SUPABASE_DB_URL',
  'POSTGRESQL_URL',
  'STORAGE_POSTGRES_URL',
  'STORAGE_DATABASE_URL',
  'STORAGE_PRISMA_URL',
  'STORAGE_POSTGRES_PRISMA_URL',
  'STORAGE_URL_NON_POOLING',
  'STORAGE_URL_UNPOOLED',
  'STORAGE_POSTGRES_URL_NON_POOLING',
  'POSTGRES_PRISMA_URL',
  'POSTGRES_URL_NON_POOLING',
  'POSTGRES_URL_UNPOOLED',
  'DATABASE_URL_UNPOOLED',
] as const;

function cleanEnvPostgresUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^['"]|['"]$/g, '').trim();
  if (!/^postgres(ql)?:\/\//i.test(cleaned)) return null;
  return cleaned;
}

function resolvePostgresConnectionInfo(): { key: string; url: string } | null {
  for (const key of PG_URL_PRIORITY_KEYS) {
    const cleaned = cleanEnvPostgresUrl(process.env[key]);
    if (cleaned) {
      return { key, url: cleaned };
    }
  }
  for (const [key, val] of Object.entries(process.env)) {
    if (
      /(STORAGE_URL|POSTGRES_URL|DATABASE_URL|POSTGRES_PRISMA_URL|POSTGRES_URL_UNPOOLED|POSTGRES_URL_NON_POOLING|_URL)$/i.test(
        key
      )
    ) {
      const cleaned = cleanEnvPostgresUrl(val);
      if (cleaned) {
        return { key, url: cleaned };
      }
    }
  }
  return null;
}

function getPostgresConnectionString(): string | null {
  return resolvePostgresConnectionInfo()?.url ?? null;
}

export function getActivePostgresEnvName(): string | null {
  return resolvePostgresConnectionInfo()?.key ?? null;
}

export function isPostgresMode(): boolean {
  return Boolean(resolvePostgresConnectionInfo());
}

export function isServerlessRuntime(): boolean {
  return Boolean(
    process.env.VERCEL ||
      process.env.VERCEL_ENV ||
      process.env.AWS_LAMBDA_FUNCTION_NAME ||
      process.env.NOW_REGION
  );
}

export function isPersistentStorageReady(): boolean {
  if (isPostgresMode()) return true;
  if (!isServerlessRuntime()) return true;
  return Boolean(process.env.SQLITE_DATA_DIR);
}

export function resolveWritableDataDir(): string {
  if (process.env.SQLITE_DATA_DIR) {
    const customDir = path.resolve(process.env.SQLITE_DATA_DIR);
    fs.mkdirSync(customDir, { recursive: true });
    return customDir;
  }
  if (!isServerlessRuntime()) {
    try {
      const localDir = path.resolve(process.cwd(), 'data');
      if (!fs.existsSync(localDir)) {
        fs.mkdirSync(localDir, { recursive: true });
      }
      fs.accessSync(localDir, fs.constants.W_OK);
      return localDir;
    } catch {
      // Fall through to tmp directory on read-only filesystems
    }
  }
  const tmpDir = path.join(os.tmpdir(), 'emara-quran-data');
  if (!fs.existsSync(tmpDir)) {
    fs.mkdirSync(tmpDir, { recursive: true });
  }
  return tmpDir;
}

function toPgSql(sql: string): string {
  let out = '';
  let idx = 1;
  let inSingle = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      out += ch;
      if (inSingle && sql[i + 1] === "'") {
        out += "'";
        i++;
      } else {
        inSingle = !inSingle;
      }
    } else if (ch === '?' && !inSingle) {
      out += `$${idx++}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function shouldReturnIdOnInsert(sql: string): boolean {
  const trimmed = sql.trimStart();
  if (!/^INSERT\s+INTO\s+/i.test(trimmed)) return false;
  if (/\bRETURNING\b/i.test(sql)) return false;
  if (
    /\bINSERT\s+INTO\s+(team_login_attempts|student_device_profiles|internal_auth_keys|tts_audio_cache|tour_script_cache)\b/i.test(
      sql
    )
  ) {
    return false;
  }
  return true;
}

declare global {
  var __emaraPgPool: pg.Pool | undefined;
  var __emaraPgConnStr: string | undefined;
}

let sqliteInstance: Database.Database | null = null;
let sqliteTxQueue: Promise<void> = Promise.resolve();

function normalizePgPoolConfig(connStr: string): pg.PoolConfig {
  const isLocal = /localhost|127\.0\.0\.1/i.test(connStr);
  const sslDisabled = /[?&]sslmode=disable\b/i.test(connStr);
  let normalizedUrl = connStr;

  if (!isLocal && !sslDisabled) {
    try {
      const parsed = new URL(connStr);
      // Avoid pg-connection-string strict sslmode=verify-full / channel_binding mismatch on managed Postgres poolers (Neon/Supabase/Vercel)
      if (parsed.searchParams.has('sslmode') && parsed.searchParams.get('sslmode') !== 'disable') {
        parsed.searchParams.delete('sslmode');
      }
      if (parsed.searchParams.has('channel_binding')) {
        parsed.searchParams.delete('channel_binding');
      }
      normalizedUrl = parsed.toString();
    } catch {
      normalizedUrl = connStr;
    }
  }

  return {
    connectionString: normalizedUrl,
    ssl: isLocal || sslDisabled ? false : { rejectUnauthorized: false },
    max: isServerlessRuntime() ? 5 : 8,
    idleTimeoutMillis: isServerlessRuntime() ? 10_000 : 15_000,
    connectionTimeoutMillis: 12_000,
    keepAlive: true,
    allowExitOnIdle: isServerlessRuntime(),
  };
}

function getPgPool(): pg.Pool {
  const connStr = getPostgresConnectionString();
  if (!connStr) {
    throw new Error('لم يتم العثور على رابط قاعدة بيانات PostgreSQL (STORAGE_URL أو POSTGRES_URL أو DATABASE_URL).');
  }
  if (!globalThis.__emaraPgPool || globalThis.__emaraPgConnStr !== connStr) {
    if (globalThis.__emaraPgPool) {
      globalThis.__emaraPgPool.end().catch(() => undefined);
    }
    const pool = new pg.Pool(normalizePgPoolConfig(connStr));
    pool.on('error', (err) => {
      console.error('PostgreSQL pool error:', err);
      if (globalThis.__emaraPgPool === pool) {
        globalThis.__emaraPgPool = undefined;
      }
    });
    globalThis.__emaraPgPool = pool;
    globalThis.__emaraPgConnStr = connStr;
  }
  return globalThis.__emaraPgPool;
}

function getSqlite(): Database.Database {
  if (!sqliteInstance) {
    try {
      const BetterSqlite = require('better-sqlite3') as typeof Database;
      const dataDir = resolveWritableDataDir();
      const dbPath = path.join(dataDir, 'platform.db');
      sqliteInstance = new BetterSqlite(dbPath);
      sqliteInstance.pragma('journal_mode = WAL');
      sqliteInstance.pragma('synchronous = NORMAL');
      sqliteInstance.pragma('busy_timeout = 5000');
      sqliteInstance.pragma('foreign_keys = ON');
    } catch (err) {
      throw new Error(
        'بيئة التشغيل الحالية تتطلب ربط قاعدة بيانات PostgreSQL عبر متغير البيئة STORAGE_URL أو POSTGRES_URL أو DATABASE_URL.',
        { cause: err }
      );
    }
  }
  return sqliteInstance;
}

export async function closeDatabase(): Promise<void> {
  if (globalThis.__emaraPgPool) {
    await globalThis.__emaraPgPool.end().catch(() => undefined);
    globalThis.__emaraPgPool = undefined;
  }
  if (sqliteInstance) {
    try {
      sqliteInstance.pragma('wal_checkpoint(TRUNCATE)');
      sqliteInstance.close();
    } catch {
      // Ignore close error on shutdown
    }
    sqliteInstance = null;
  }
}

function makePgClient(queryable: pg.Pool | pg.PoolClient): DbClient {
  return {
    async get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined> {
      const res = await queryable.query(toPgSql(sql), params);
      return (res.rows[0] as T | undefined) ?? undefined;
    },
    async all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> {
      const res = await queryable.query(toPgSql(sql), params);
      return res.rows as T[];
    },
    async run(sql: string, ...params: unknown[]): Promise<RunResult> {
      const pgSql = toPgSql(sql).replace(/;\s*$/, '');
      const finalSql = shouldReturnIdOnInsert(sql) ? `${pgSql} RETURNING id` : pgSql;
      const res = await queryable.query(finalSql, params);
      const insertedId = res.rows[0]?.id !== undefined ? Number(res.rows[0].id) : 0;
      return {
        lastInsertRowid: insertedId,
        changes: res.rowCount ?? 0,
      };
    },
  };
}

function makeSqliteClient(sqlite: Database.Database): DbClient {
  return {
    async get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined> {
      return sqlite.prepare(sql).get(...params) as T | undefined;
    },
    async all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> {
      return sqlite.prepare(sql).all(...params) as T[];
    },
    async run(sql: string, ...params: unknown[]): Promise<RunResult> {
      const info = sqlite.prepare(sql).run(...params);
      return {
        lastInsertRowid: Number(info.lastInsertRowid || 0),
        changes: info.changes,
      };
    },
  };
}

export const db: DbClient & {
  transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
} = {
  async get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined> {
    if (isPostgresMode()) return makePgClient(getPgPool()).get<T>(sql, ...params);
    return makeSqliteClient(getSqlite()).get<T>(sql, ...params);
  },

  async all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> {
    if (isPostgresMode()) return makePgClient(getPgPool()).all<T>(sql, ...params);
    return makeSqliteClient(getSqlite()).all<T>(sql, ...params);
  },

  async run(sql: string, ...params: unknown[]): Promise<RunResult> {
    if (isPostgresMode()) return makePgClient(getPgPool()).run(sql, ...params);
    return makeSqliteClient(getSqlite()).run(sql, ...params);
  },

  async exec(sql: string): Promise<void> {
    if (isPostgresMode()) {
      await getPgPool().query(sql);
    } else {
      getSqlite().exec(sql);
    }
  },

  async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    if (isPostgresMode()) {
      const client = await getPgPool().connect();
      try {
        await client.query('BEGIN');
        const result = await fn(makePgClient(client));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    }

    // Serialize async SQLite transactions safely
    const runQueued = sqliteTxQueue.then(async () => {
      const sqlite = getSqlite();
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(makeSqliteClient(sqlite));
        sqlite.exec('COMMIT');
        return result;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    });
    sqliteTxQueue = runQueued.then(
      () => undefined,
      () => undefined
    );
    return runQueued;
  },
};

export async function getDatabaseHealthStatus(): Promise<{
  integrityCheck: string;
  foreignKeysEnabled: boolean;
  engine: 'postgresql' | 'sqlite';
}> {
  if (isPostgresMode()) {
    await getPgPool().query('SELECT 1');
    return {
      integrityCheck: 'ok',
      foreignKeysEnabled: true,
      engine: 'postgresql',
    };
  }
  const sqlite = getSqlite();
  const integrity = sqlite.pragma('integrity_check') as Array<{ integrity_check: string }>;
  const foreignKeys = sqlite.pragma('foreign_keys') as Array<{ foreign_keys: number }>;
  return {
    integrityCheck: integrity[0]?.integrity_check || 'ok',
    foreignKeysEnabled: Boolean(foreignKeys[0]?.foreign_keys),
    engine: 'sqlite',
  };
}

const SQLITE_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    teacher_id INTEGER,
    schedule_days TEXT NOT NULL DEFAULT 'السبت,الإثنين,الأربعاء',
    description TEXT,
    daily_target_pages REAL NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_code TEXT UNIQUE,
    role TEXT NOT NULL CHECK (role IN ('sheikh', 'teacher', 'student')),
    full_name TEXT NOT NULL,
    phone TEXT,
    username TEXT UNIQUE,
    password_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'suspended')),
    specialization TEXT,
    experience_years INTEGER,
    age INTEGER,
    memorization_level TEXT,
    is_khatem INTEGER NOT NULL DEFAULT 0,
    group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,
    avatar_url TEXT,
    must_attend INTEGER NOT NULL DEFAULT 1,
    parent_whatsapp TEXT,
    parent_relation TEXT,
    parent_whatsapp_linked INTEGER NOT NULL DEFAULT 0,
    telegram_chat_id TEXT,
    telegram_username TEXT,
    telegram_linked_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_sheikh_owner
    ON users(role) WHERE role = 'sheikh';
  CREATE INDEX IF NOT EXISTS idx_users_role_status ON users(role, status);
  CREATE INDEX IF NOT EXISTS idx_users_group ON users(group_id);

  CREATE TABLE IF NOT EXISTS user_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_profile_id TEXT,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);

  CREATE TABLE IF NOT EXISTS team_access_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    access_code_hash TEXT NOT NULL,
    is_enabled INTEGER NOT NULL DEFAULT 1,
    rotated_by_sheikh_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    rotated_at TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS team_login_attempts (
    ip_address TEXT PRIMARY KEY,
    failed_count INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT,
    last_attempt_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS team_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash TEXT NOT NULL UNIQUE,
    session_label TEXT NOT NULL DEFAULT 'فريق التطوير والدعم الفني',
    ip_address TEXT,
    user_agent TEXT,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS account_impersonation_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    team_session_id INTEGER NOT NULL REFERENCES team_sessions(id) ON DELETE CASCADE,
    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_impersonation_team ON account_impersonation_sessions(team_session_id);

  CREATE TABLE IF NOT EXISTS team_audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_type TEXT NOT NULL CHECK (actor_type IN ('team', 'sheikh', 'teacher', 'student', 'system', 'ai')),
    actor_id INTEGER,
    actor_label TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT,
    target_id TEXT,
    details TEXT,
    impersonation_session_id INTEGER REFERENCES account_impersonation_sessions(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audit_created ON team_audit_logs(created_at DESC);

  CREATE TABLE IF NOT EXISTS student_device_profiles (
    id TEXT PRIMARY KEY,
    device_secret_hash TEXT NOT NULL,
    device_label TEXT NOT NULL,
    platform TEXT NOT NULL DEFAULT 'web',
    team_linked INTEGER NOT NULL DEFAULT 0,
    team_linked_at TEXT,
    team_last_switched_at TEXT,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS student_device_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_profile_id TEXT NOT NULL REFERENCES student_device_profiles(id) ON DELETE CASCADE,
    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    added_at TEXT NOT NULL,
    last_switched_at TEXT NOT NULL,
    UNIQUE(device_profile_id, student_id)
  );
  CREATE INDEX IF NOT EXISTS idx_device_accounts_profile ON student_device_accounts(device_profile_id);

  CREATE TABLE IF NOT EXISTS memorization_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,
    surah_name TEXT NOT NULL,
    ayah_from INTEGER NOT NULL,
    ayah_to INTEGER NOT NULL,
    pages_count REAL NOT NULL DEFAULT 1,
    grade TEXT NOT NULL,
    score INTEGER NOT NULL DEFAULT 100,
    repetition_count INTEGER NOT NULL DEFAULT 0,
    notes TEXT,
    recorded_date TEXT NOT NULL,
    recorded_by_role TEXT NOT NULL,
    recorded_by_id INTEGER,
    recorded_by_label TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_mem_student_date ON memorization_records(student_id, recorded_date DESC);

  CREATE TABLE IF NOT EXISTS student_wirds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    wird_type TEXT NOT NULL CHECK (wird_type IN ('madi', 'lawh')),
    content_title TEXT NOT NULL,
    notes TEXT,
    target_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'graded')),
    grade TEXT,
    numeric_score INTEGER,
    is_repeat_carryover INTEGER NOT NULL DEFAULT 0,
    parent_wird_id INTEGER,
    next_assigned INTEGER NOT NULL DEFAULT 0,
    assigned_by_role TEXT NOT NULL,
    assigned_by_id INTEGER,
    assigned_by_label TEXT NOT NULL,
    graded_by_role TEXT,
    graded_by_id INTEGER,
    graded_by_label TEXT,
    graded_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_student_wirds_student ON student_wirds(student_id, status, target_date DESC);

  CREATE TABLE IF NOT EXISTS assignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id INTEGER REFERENCES groups(id) ON DELETE CASCADE,
    student_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    surah_range TEXT NOT NULL,
    due_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'overdue')),
    created_by_label TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS attendance_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    attendance_date TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('present', 'absent', 'excused')),
    reason TEXT,
    recorded_by_role TEXT NOT NULL,
    recorded_by_label TEXT NOT NULL,
    is_auto INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(student_id, attendance_date)
  );
  CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance_records(attendance_date);

  CREATE TABLE IF NOT EXISTS points_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK (category IN (
      'memorization',
      'repetition_deduction',
      'absence_deduction',
      'reward',
      'admin_adjustment',
      'reversal'
    )),
    amount INTEGER NOT NULL,
    attendance_date TEXT,
    reference_id TEXT UNIQUE,
    reason TEXT NOT NULL,
    created_by_role TEXT NOT NULL,
    created_by_id INTEGER,
    created_by_label TEXT NOT NULL,
    reversed_transaction_id INTEGER REFERENCES points_transactions(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_points_student_created ON points_transactions(student_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS absence_deduction_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    attendance_date TEXT NOT NULL,
    transaction_id INTEGER NOT NULL UNIQUE REFERENCES points_transactions(id) ON DELETE RESTRICT,
    unique_deduction_key TEXT NOT NULL UNIQUE,
    amount INTEGER NOT NULL DEFAULT -20,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reversed')),
    recorded_by TEXT NOT NULL,
    reason TEXT,
    reversal_transaction_id INTEGER REFERENCES points_transactions(id) ON DELETE SET NULL,
    reversed_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_active_absence_deduction
    ON absence_deduction_transactions(student_id, attendance_date)
    WHERE status = 'active';

  CREATE TABLE IF NOT EXISTS rewards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    image_url TEXT,
    points_cost INTEGER NOT NULL CHECK (points_cost > 0),
    stock INTEGER NOT NULL DEFAULT 10,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS reward_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reward_id INTEGER NOT NULL REFERENCES rewards(id) ON DELETE CASCADE,
    points_cost INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    admin_note TEXT,
    reviewed_by_label TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    target_role TEXT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'info',
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read);

  CREATE TABLE IF NOT EXISTS student_support_conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    subject TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
    assigned_to TEXT,
    last_message_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_support_conv_student ON student_support_conversations(student_id, last_message_at DESC);
  CREATE INDEX IF NOT EXISTS idx_support_conv_status ON student_support_conversations(status, last_message_at DESC);

  CREATE TABLE IF NOT EXISTS student_support_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL REFERENCES student_support_conversations(id) ON DELETE CASCADE,
    sender_role TEXT NOT NULL CHECK (sender_role IN ('student', 'team', 'sheikh')),
    sender_user_id INTEGER,
    sender_label TEXT NOT NULL,
    body TEXT NOT NULL,
    is_read_by_student INTEGER NOT NULL DEFAULT 0,
    is_read_by_team INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_support_msg_conv ON student_support_messages(conversation_id, created_at ASC);

  CREATE TABLE IF NOT EXISTS student_support_attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id INTEGER NOT NULL REFERENCES student_support_messages(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    data_url TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS student_support_internal_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL REFERENCES student_support_conversations(id) ON DELETE CASCADE,
    author_label TEXT NOT NULL,
    note TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS platform_group_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_kind TEXT NOT NULL CHECK (sender_kind IN ('user', 'team')),
    sender_user_id INTEGER,
    sender_role TEXT NOT NULL CHECK (sender_role IN ('sheikh', 'teacher', 'student', 'team')),
    sender_name TEXT NOT NULL,
    message_text TEXT NOT NULL,
    attachment_data TEXT,
    attachment_name TEXT,
    created_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_community_msg_created ON platform_group_messages(created_at DESC);

  CREATE TABLE IF NOT EXISTS official_holidays (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    holiday_date TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS platform_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    academy_name TEXT NOT NULL,
    daily_memorization_points INTEGER NOT NULL DEFAULT 15,
    repetition_deduction_points INTEGER NOT NULL DEFAULT 5,
    absence_deduction_points INTEGER NOT NULL DEFAULT 20,
    auto_absence_enabled INTEGER NOT NULL DEFAULT 1,
    auto_absence_hour_cairo INTEGER NOT NULL DEFAULT 8,
    student_registration_open INTEGER NOT NULL DEFAULT 1,
    teacher_registration_open INTEGER NOT NULL DEFAULT 1,
    ai_enabled INTEGER NOT NULL DEFAULT 1,
    ai_allow_points_modification INTEGER NOT NULL DEFAULT 0,
    ai_allow_admin_operations INTEGER NOT NULL DEFAULT 0,
    ai_system_rules TEXT NOT NULL,
    maintenance_mode INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS technical_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    level TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error')),
    source TEXT NOT NULL,
    message TEXT NOT NULL,
    details TEXT,
    resolved INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS internal_auth_keys (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    session_secret TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tts_audio_cache (
    cache_key TEXT PRIMARY KEY,
    model_name TEXT NOT NULL,
    audio_base64 TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tour_script_cache (
    focus_role TEXT PRIMARY KEY,
    script_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS whatsapp_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    connection_mode TEXT NOT NULL DEFAULT 'baileys',
    sheikh_phone TEXT,
    target_group_jid TEXT,
    target_group_name TEXT,
    daily_absence_enabled INTEGER NOT NULL DEFAULT 1,
    daily_absence_hour INTEGER NOT NULL DEFAULT 8,
    daily_absence_minute INTEGER NOT NULL DEFAULT 30,
    last_daily_absence_sent_date TEXT,
    weekly_reports_enabled INTEGER NOT NULL DEFAULT 1,
    weekly_reports_day INTEGER NOT NULL DEFAULT 5,
    weekly_reports_hour INTEGER NOT NULL DEFAULT 18,
    last_weekly_report_week_key TEXT,
    webhook_url TEXT,
    webhook_token TEXT,
    green_api_url TEXT,
    green_api_instance_id TEXT,
    green_api_token TEXT,
    cached_groups_json TEXT,
    telegram_bot_token TEXT,
    telegram_bot_username TEXT,
    telegram_webhook_secret TEXT,
    telegram_enabled INTEGER NOT NULL DEFAULT 0,
    telegram_sheikh_chat_id TEXT,
    telegram_last_daily_absence_date TEXT,
    telegram_last_weekly_report_week_key TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS whatsapp_message_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_type TEXT NOT NULL,
    recipient TEXT NOT NULL,
    recipient_name TEXT,
    student_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    message_body TEXT NOT NULL,
    status TEXT NOT NULL,
    error_message TEXT,
    sent_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_wa_logs_sent ON whatsapp_message_logs(sent_at DESC);
`;

const POSTGRES_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS groups (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    teacher_id INTEGER,
    schedule_days TEXT NOT NULL DEFAULT 'السبت,الإثنين,الأربعاء',
    description TEXT,
    daily_target_pages DOUBLE PRECISION NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    student_code TEXT UNIQUE,
    role TEXT NOT NULL CHECK (role IN ('sheikh', 'teacher', 'student')),
    full_name TEXT NOT NULL,
    phone TEXT,
    username TEXT UNIQUE,
    password_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'suspended')),
    specialization TEXT,
    experience_years INTEGER,
    age INTEGER,
    memorization_level TEXT,
    is_khatem INTEGER NOT NULL DEFAULT 0,
    group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,
    avatar_url TEXT,
    must_attend INTEGER NOT NULL DEFAULT 1,
    parent_whatsapp TEXT,
    parent_relation TEXT,
    parent_whatsapp_linked INTEGER NOT NULL DEFAULT 0,
    telegram_chat_id TEXT,
    telegram_username TEXT,
    telegram_linked_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_sheikh_owner
    ON users(role) WHERE role = 'sheikh';
  CREATE INDEX IF NOT EXISTS idx_users_role_status ON users(role, status);
  CREATE INDEX IF NOT EXISTS idx_users_group ON users(group_id);

  CREATE TABLE IF NOT EXISTS user_sessions (
    id SERIAL PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_profile_id TEXT,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);

  CREATE TABLE IF NOT EXISTS team_access_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    access_code_hash TEXT NOT NULL,
    is_enabled INTEGER NOT NULL DEFAULT 1,
    rotated_by_sheikh_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    rotated_at TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS team_login_attempts (
    ip_address TEXT PRIMARY KEY,
    failed_count INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT,
    last_attempt_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS team_sessions (
    id SERIAL PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    session_label TEXT NOT NULL DEFAULT 'فريق التطوير والدعم الفني',
    ip_address TEXT,
    user_agent TEXT,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS account_impersonation_sessions (
    id SERIAL PRIMARY KEY,
    team_session_id INTEGER NOT NULL REFERENCES team_sessions(id) ON DELETE CASCADE,
    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_impersonation_team ON account_impersonation_sessions(team_session_id);

  CREATE TABLE IF NOT EXISTS team_audit_logs (
    id SERIAL PRIMARY KEY,
    actor_type TEXT NOT NULL CHECK (actor_type IN ('team', 'sheikh', 'teacher', 'student', 'system', 'ai')),
    actor_id INTEGER,
    actor_label TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT,
    target_id TEXT,
    details TEXT,
    impersonation_session_id INTEGER REFERENCES account_impersonation_sessions(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audit_created ON team_audit_logs(created_at DESC);

  CREATE TABLE IF NOT EXISTS student_device_profiles (
    id TEXT PRIMARY KEY,
    device_secret_hash TEXT NOT NULL,
    device_label TEXT NOT NULL,
    platform TEXT NOT NULL DEFAULT 'web',
    team_linked INTEGER NOT NULL DEFAULT 0,
    team_linked_at TEXT,
    team_last_switched_at TEXT,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS student_device_accounts (
    id SERIAL PRIMARY KEY,
    device_profile_id TEXT NOT NULL REFERENCES student_device_profiles(id) ON DELETE CASCADE,
    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    added_at TEXT NOT NULL,
    last_switched_at TEXT NOT NULL,
    UNIQUE(device_profile_id, student_id)
  );
  CREATE INDEX IF NOT EXISTS idx_device_accounts_profile ON student_device_accounts(device_profile_id);

  CREATE TABLE IF NOT EXISTS memorization_records (
    id SERIAL PRIMARY KEY,
    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,
    surah_name TEXT NOT NULL,
    ayah_from INTEGER NOT NULL,
    ayah_to INTEGER NOT NULL,
    pages_count DOUBLE PRECISION NOT NULL DEFAULT 1,
    grade TEXT NOT NULL,
    score INTEGER NOT NULL DEFAULT 100,
    repetition_count INTEGER NOT NULL DEFAULT 0,
    notes TEXT,
    recorded_date TEXT NOT NULL,
    recorded_by_role TEXT NOT NULL,
    recorded_by_id INTEGER,
    recorded_by_label TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_mem_student_date ON memorization_records(student_id, recorded_date DESC);

  CREATE TABLE IF NOT EXISTS student_wirds (
    id SERIAL PRIMARY KEY,
    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    wird_type TEXT NOT NULL CHECK (wird_type IN ('madi', 'lawh')),
    content_title TEXT NOT NULL,
    notes TEXT,
    target_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'graded')),
    grade TEXT,
    numeric_score INTEGER,
    is_repeat_carryover INTEGER NOT NULL DEFAULT 0,
    parent_wird_id INTEGER,
    next_assigned INTEGER NOT NULL DEFAULT 0,
    assigned_by_role TEXT NOT NULL,
    assigned_by_id INTEGER,
    assigned_by_label TEXT NOT NULL,
    graded_by_role TEXT,
    graded_by_id INTEGER,
    graded_by_label TEXT,
    graded_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_student_wirds_student ON student_wirds(student_id, status, target_date DESC);

  CREATE TABLE IF NOT EXISTS assignments (
    id SERIAL PRIMARY KEY,
    group_id INTEGER REFERENCES groups(id) ON DELETE CASCADE,
    student_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    surah_range TEXT NOT NULL,
    due_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'overdue')),
    created_by_label TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS attendance_records (
    id SERIAL PRIMARY KEY,
    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    attendance_date TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('present', 'absent', 'excused')),
    reason TEXT,
    recorded_by_role TEXT NOT NULL,
    recorded_by_label TEXT NOT NULL,
    is_auto INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(student_id, attendance_date)
  );
  CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance_records(attendance_date);

  CREATE TABLE IF NOT EXISTS points_transactions (
    id SERIAL PRIMARY KEY,
    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK (category IN (
      'memorization',
      'repetition_deduction',
      'absence_deduction',
      'reward',
      'admin_adjustment',
      'reversal'
    )),
    amount INTEGER NOT NULL,
    attendance_date TEXT,
    reference_id TEXT UNIQUE,
    reason TEXT NOT NULL,
    created_by_role TEXT NOT NULL,
    created_by_id INTEGER,
    created_by_label TEXT NOT NULL,
    reversed_transaction_id INTEGER REFERENCES points_transactions(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_points_student_created ON points_transactions(student_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS absence_deduction_transactions (
    id SERIAL PRIMARY KEY,
    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    attendance_date TEXT NOT NULL,
    transaction_id INTEGER NOT NULL UNIQUE REFERENCES points_transactions(id) ON DELETE RESTRICT,
    unique_deduction_key TEXT NOT NULL UNIQUE,
    amount INTEGER NOT NULL DEFAULT -20,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reversed')),
    recorded_by TEXT NOT NULL,
    reason TEXT,
    reversal_transaction_id INTEGER REFERENCES points_transactions(id) ON DELETE SET NULL,
    reversed_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_active_absence_deduction
    ON absence_deduction_transactions(student_id, attendance_date)
    WHERE status = 'active';

  CREATE TABLE IF NOT EXISTS rewards (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT,
    image_url TEXT,
    points_cost INTEGER NOT NULL CHECK (points_cost > 0),
    stock INTEGER NOT NULL DEFAULT 10,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS reward_requests (
    id SERIAL PRIMARY KEY,
    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reward_id INTEGER NOT NULL REFERENCES rewards(id) ON DELETE CASCADE,
    points_cost INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    admin_note TEXT,
    reviewed_by_label TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    target_role TEXT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'info',
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read);

  CREATE TABLE IF NOT EXISTS student_support_conversations (
    id SERIAL PRIMARY KEY,
    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    subject TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
    assigned_to TEXT,
    last_message_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_support_conv_student ON student_support_conversations(student_id, last_message_at DESC);
  CREATE INDEX IF NOT EXISTS idx_support_conv_status ON student_support_conversations(status, last_message_at DESC);

  CREATE TABLE IF NOT EXISTS student_support_messages (
    id SERIAL PRIMARY KEY,
    conversation_id INTEGER NOT NULL REFERENCES student_support_conversations(id) ON DELETE CASCADE,
    sender_role TEXT NOT NULL CHECK (sender_role IN ('student', 'team', 'sheikh')),
    sender_user_id INTEGER,
    sender_label TEXT NOT NULL,
    body TEXT NOT NULL,
    is_read_by_student INTEGER NOT NULL DEFAULT 0,
    is_read_by_team INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_support_msg_conv ON student_support_messages(conversation_id, created_at ASC);

  CREATE TABLE IF NOT EXISTS student_support_attachments (
    id SERIAL PRIMARY KEY,
    message_id INTEGER NOT NULL REFERENCES student_support_messages(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    data_url TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS student_support_internal_notes (
    id SERIAL PRIMARY KEY,
    conversation_id INTEGER NOT NULL REFERENCES student_support_conversations(id) ON DELETE CASCADE,
    author_label TEXT NOT NULL,
    note TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS platform_group_messages (
    id SERIAL PRIMARY KEY,
    sender_kind TEXT NOT NULL CHECK (sender_kind IN ('user', 'team')),
    sender_user_id INTEGER,
    sender_role TEXT NOT NULL CHECK (sender_role IN ('sheikh', 'teacher', 'student', 'team')),
    sender_name TEXT NOT NULL,
    message_text TEXT NOT NULL,
    attachment_data TEXT,
    attachment_name TEXT,
    created_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_community_msg_created ON platform_group_messages(created_at DESC);

  CREATE TABLE IF NOT EXISTS official_holidays (
    id SERIAL PRIMARY KEY,
    holiday_date TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS platform_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    academy_name TEXT NOT NULL,
    daily_memorization_points INTEGER NOT NULL DEFAULT 15,
    repetition_deduction_points INTEGER NOT NULL DEFAULT 5,
    absence_deduction_points INTEGER NOT NULL DEFAULT 20,
    auto_absence_enabled INTEGER NOT NULL DEFAULT 1,
    auto_absence_hour_cairo INTEGER NOT NULL DEFAULT 8,
    student_registration_open INTEGER NOT NULL DEFAULT 1,
    teacher_registration_open INTEGER NOT NULL DEFAULT 1,
    ai_enabled INTEGER NOT NULL DEFAULT 1,
    ai_allow_points_modification INTEGER NOT NULL DEFAULT 0,
    ai_allow_admin_operations INTEGER NOT NULL DEFAULT 0,
    ai_system_rules TEXT NOT NULL,
    maintenance_mode INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS technical_logs (
    id SERIAL PRIMARY KEY,
    level TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error')),
    source TEXT NOT NULL,
    message TEXT NOT NULL,
    details TEXT,
    resolved INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS internal_auth_keys (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    session_secret TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tts_audio_cache (
    cache_key TEXT PRIMARY KEY,
    model_name TEXT NOT NULL,
    audio_base64 TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tour_script_cache (
    focus_role TEXT PRIMARY KEY,
    script_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS whatsapp_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    connection_mode TEXT NOT NULL DEFAULT 'baileys',
    sheikh_phone TEXT,
    target_group_jid TEXT,
    target_group_name TEXT,
    daily_absence_enabled INTEGER NOT NULL DEFAULT 1,
    daily_absence_hour INTEGER NOT NULL DEFAULT 8,
    daily_absence_minute INTEGER NOT NULL DEFAULT 30,
    last_daily_absence_sent_date TEXT,
    weekly_reports_enabled INTEGER NOT NULL DEFAULT 1,
    weekly_reports_day INTEGER NOT NULL DEFAULT 5,
    weekly_reports_hour INTEGER NOT NULL DEFAULT 18,
    last_weekly_report_week_key TEXT,
    webhook_url TEXT,
    webhook_token TEXT,
    green_api_url TEXT,
    green_api_instance_id TEXT,
    green_api_token TEXT,
    cached_groups_json TEXT,
    telegram_bot_token TEXT,
    telegram_bot_username TEXT,
    telegram_webhook_secret TEXT,
    telegram_enabled INTEGER NOT NULL DEFAULT 0,
    telegram_sheikh_chat_id TEXT,
    telegram_last_daily_absence_date TEXT,
    telegram_last_weekly_report_week_key TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS whatsapp_message_logs (
    id SERIAL PRIMARY KEY,
    job_type TEXT NOT NULL,
    recipient TEXT NOT NULL,
    recipient_name TEXT,
    student_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    message_body TEXT NOT NULL,
    status TEXT NOT NULL,
    error_message TEXT,
    sent_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_wa_logs_sent ON whatsapp_message_logs(sent_at DESC);
`;

export async function initDatabase(): Promise<void> {
  const now = new Date().toISOString();

  if (isPostgresMode()) {
    const client = await getPgPool().connect();
    try {
      await client.query('SELECT pg_advisory_lock(928374651)').catch(() => undefined);
      const pgClient = makePgClient(client);

      await client.query(POSTGRES_SCHEMA_SQL);
      await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_khatem INTEGER NOT NULL DEFAULT 0;`);
      await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS parent_whatsapp TEXT;`);
      await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS parent_relation TEXT;`);
      await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS parent_whatsapp_linked INTEGER NOT NULL DEFAULT 0;`);
      await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS telegram_chat_id TEXT;`);
      await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS telegram_username TEXT;`);
      await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS telegram_linked_at TEXT;`);
      await client.query(`ALTER TABLE rewards ADD COLUMN IF NOT EXISTS image_url TEXT;`);
      await client.query(`ALTER TABLE student_device_profiles ADD COLUMN IF NOT EXISTS team_linked INTEGER NOT NULL DEFAULT 0;`);
      await client.query(`ALTER TABLE student_device_profiles ADD COLUMN IF NOT EXISTS team_linked_at TEXT;`);
      await client.query(`ALTER TABLE student_device_profiles ADD COLUMN IF NOT EXISTS team_last_switched_at TEXT;`);
      await client.query(`ALTER TABLE whatsapp_settings ADD COLUMN IF NOT EXISTS green_api_url TEXT;`);
      await client.query(`ALTER TABLE whatsapp_settings ADD COLUMN IF NOT EXISTS green_api_instance_id TEXT;`);
      await client.query(`ALTER TABLE whatsapp_settings ADD COLUMN IF NOT EXISTS green_api_token TEXT;`);
      await client.query(`ALTER TABLE whatsapp_settings ADD COLUMN IF NOT EXISTS cached_groups_json TEXT;`);
      await client.query(`ALTER TABLE whatsapp_settings ADD COLUMN IF NOT EXISTS telegram_bot_token TEXT;`);
      await client.query(`ALTER TABLE whatsapp_settings ADD COLUMN IF NOT EXISTS telegram_bot_username TEXT;`);
      await client.query(`ALTER TABLE whatsapp_settings ADD COLUMN IF NOT EXISTS telegram_webhook_secret TEXT;`);
      await client.query(`ALTER TABLE whatsapp_settings ADD COLUMN IF NOT EXISTS telegram_enabled INTEGER NOT NULL DEFAULT 0;`);
      await client.query(`ALTER TABLE whatsapp_settings ADD COLUMN IF NOT EXISTS telegram_sheikh_chat_id TEXT;`);
      await client.query(`ALTER TABLE whatsapp_settings ADD COLUMN IF NOT EXISTS telegram_last_daily_absence_date TEXT;`);
      await client.query(`ALTER TABLE whatsapp_settings ADD COLUMN IF NOT EXISTS telegram_last_weekly_report_week_key TEXT;`);
      await client.query(`DROP TRIGGER IF EXISTS enforce_max_three_student_accounts ON student_device_accounts;`);
      await client.query(`DROP FUNCTION IF EXISTS check_max_three_student_accounts();`);

      // Ensure legacy Postgres team_audit_logs check constraint allows 'ai'
      await client.query(`
        DO $$
        DECLARE
          constraint_rec RECORD;
        BEGIN
          FOR constraint_rec IN
            SELECT conname
            FROM pg_constraint
            WHERE conrelid = 'team_audit_logs'::regclass
              AND contype = 'c'
              AND pg_get_constraintdef(oid) LIKE '%actor_type%'
              AND pg_get_constraintdef(oid) NOT LIKE '%''ai''%'
          LOOP
            EXECUTE format('ALTER TABLE team_audit_logs DROP CONSTRAINT %I', constraint_rec.conname);
            ALTER TABLE team_audit_logs
              ADD CONSTRAINT team_audit_logs_actor_type_check
              CHECK (actor_type IN ('team', 'sheikh', 'teacher', 'student', 'system', 'ai'));
          END LOOP;
        END
        $$;
      `);

      if (!process.env.SESSION_SECRET?.trim()) {
        const generatedKey = crypto.randomBytes(32).toString('hex');
        await pgClient.run(
          `INSERT INTO internal_auth_keys (id, session_secret, created_at)
           VALUES (1, ?, ?)
           ON CONFLICT (id) DO NOTHING`,
          generatedKey,
          now
        );
        const keyRow = await pgClient.get<{ session_secret: string }>(
          'SELECT session_secret FROM internal_auth_keys WHERE id = 1'
        );
        if (keyRow?.session_secret) {
          syncDatabaseSessionSecret(keyRow.session_secret);
        }
      }

      const initialCode = getInitialTeamCodeFromEnvOrDefault();
      await pgClient.run(
        `INSERT INTO team_access_settings (id, access_code_hash, is_enabled, updated_at)
         VALUES (1, ?, 1, ?)
         ON CONFLICT (id) DO NOTHING`,
        hashSecret(initialCode),
        now
      );
      if (process.env.TEAM_ACCESS_CODE?.trim()) {
        await pgClient.run(
          `UPDATE team_access_settings SET access_code_hash = ?, updated_at = ? WHERE id = 1`,
          hashSecret(process.env.TEAM_ACCESS_CODE.trim()),
          now
        );
      }

      await pgClient.run(
        `INSERT INTO platform_settings (
          id, academy_name, daily_memorization_points, repetition_deduction_points,
          absence_deduction_points, auto_absence_enabled, auto_absence_hour_cairo,
          student_registration_open, teacher_registration_open, ai_enabled,
          ai_allow_points_modification, ai_allow_admin_operations, ai_system_rules,
          maintenance_mode, updated_at
        ) VALUES (
          1, 'إدارة مكتب الشيخ عماره السعدني رحمه الله', 15, 5, 20, 0, 8, 1, 1, 1, 0, 0,
          'أنت مساعد ذكي متخصص في تعليم القرآن الكريم وأحكام التجويد وتنظيم خطط الحفظ والمراجعة بأسلوب تربوي لطيف وباللغة العربية الفصحى.',
          0, ?
        )
        ON CONFLICT (id) DO NOTHING`,
        now
      );
      await pgClient.run(
        `UPDATE platform_settings
         SET academy_name = 'إدارة مكتب الشيخ عماره السعدني رحمه الله', updated_at = ?
         WHERE id = 1 AND academy_name = 'منصة مكتب الشيخ محمد عمارة السعدني لتحفيظ القرآن الكريم'`,
        now
      );
      await pgClient.run(
        'UPDATE platform_settings SET auto_absence_enabled = 0, updated_at = ? WHERE id = 1 AND auto_absence_enabled != 0',
        now
      );
      await pgClient.run(
        `INSERT INTO whatsapp_settings (
          id, connection_mode, daily_absence_enabled, daily_absence_hour, daily_absence_minute,
          weekly_reports_enabled, weekly_reports_day, weekly_reports_hour, updated_at
        ) VALUES (1, ?, 1, 8, 30, 1, 5, 18, ?)
        ON CONFLICT (id) DO NOTHING`,
        isServerlessRuntime() ? 'wa_me' : 'baileys',
        now
      );

      const groupRow = await pgClient.get<{ c: number }>('SELECT COUNT(*) as c FROM groups');
      if ((groupRow?.c ?? 0) === 0) {
        const insertSql = `INSERT INTO groups (name, schedule_days, description, daily_target_pages, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (name) DO NOTHING`;
        await pgClient.run(insertSql, 'حلقة الفجر المباركة', 'السبت,الإثنين,الأربعاء', 'حلقة لحفظ القرآن الكريم مع مراجعة يومية وتصحيح التلاوة', 2, now);
        await pgClient.run(insertSql, 'حلقة النور للإتقان', 'الأحد,الثلاثاء,الخميس', 'حلقة متقدمة لختم القرآن الكريم وإتقان أحكام التجويد', 3, now);
        await pgClient.run(insertSql, 'حلقة البراعم التأسيسية', 'السبت,الأحد,الثلاثاء,الخميس', 'حلقة تأسيسية للحفظ من جزء عمّ وتبارك', 1, now);
      }
    } finally {
      await client.query('SELECT pg_advisory_unlock(928374651)').catch(() => undefined);
      client.release();
    }
    return;
  }

  await db.exec(SQLITE_SCHEMA_SQL);
  await db.exec(`DROP TRIGGER IF EXISTS enforce_max_three_student_accounts;`);
  const userCols = await db.all<{ name: string }>(`PRAGMA table_info(users)`);
  if (!userCols.some((c) => c.name === 'is_khatem')) {
    await db.exec(`ALTER TABLE users ADD COLUMN is_khatem INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!userCols.some((c) => c.name === 'parent_whatsapp')) {
    await db.exec(`ALTER TABLE users ADD COLUMN parent_whatsapp TEXT;`);
  }
  if (!userCols.some((c) => c.name === 'parent_relation')) {
    await db.exec(`ALTER TABLE users ADD COLUMN parent_relation TEXT;`);
  }
  if (!userCols.some((c) => c.name === 'parent_whatsapp_linked')) {
    await db.exec(`ALTER TABLE users ADD COLUMN parent_whatsapp_linked INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!userCols.some((c) => c.name === 'telegram_chat_id')) {
    await db.exec(`ALTER TABLE users ADD COLUMN telegram_chat_id TEXT;`);
  }
  if (!userCols.some((c) => c.name === 'telegram_username')) {
    await db.exec(`ALTER TABLE users ADD COLUMN telegram_username TEXT;`);
  }
  if (!userCols.some((c) => c.name === 'telegram_linked_at')) {
    await db.exec(`ALTER TABLE users ADD COLUMN telegram_linked_at TEXT;`);
  }
  const rewardCols = await db.all<{ name: string }>(`PRAGMA table_info(rewards)`);
  if (!rewardCols.some((c) => c.name === 'image_url')) {
    await db.exec(`ALTER TABLE rewards ADD COLUMN image_url TEXT;`);
  }
  const deviceProfileCols = await db.all<{ name: string }>(`PRAGMA table_info(student_device_profiles)`);
  if (!deviceProfileCols.some((c) => c.name === 'team_linked')) {
    await db.exec(`ALTER TABLE student_device_profiles ADD COLUMN team_linked INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!deviceProfileCols.some((c) => c.name === 'team_linked_at')) {
    await db.exec(`ALTER TABLE student_device_profiles ADD COLUMN team_linked_at TEXT;`);
  }
  if (!deviceProfileCols.some((c) => c.name === 'team_last_switched_at')) {
    await db.exec(`ALTER TABLE student_device_profiles ADD COLUMN team_last_switched_at TEXT;`);
  }
  const waCols = await db.all<{ name: string }>(`PRAGMA table_info(whatsapp_settings)`);
  if (!waCols.some((c) => c.name === 'green_api_url')) {
    await db.exec(`ALTER TABLE whatsapp_settings ADD COLUMN green_api_url TEXT;`);
  }
  if (!waCols.some((c) => c.name === 'green_api_instance_id')) {
    await db.exec(`ALTER TABLE whatsapp_settings ADD COLUMN green_api_instance_id TEXT;`);
  }
  if (!waCols.some((c) => c.name === 'green_api_token')) {
    await db.exec(`ALTER TABLE whatsapp_settings ADD COLUMN green_api_token TEXT;`);
  }
  if (!waCols.some((c) => c.name === 'cached_groups_json')) {
    await db.exec(`ALTER TABLE whatsapp_settings ADD COLUMN cached_groups_json TEXT;`);
  }
  if (!waCols.some((c) => c.name === 'telegram_bot_token')) {
    await db.exec(`ALTER TABLE whatsapp_settings ADD COLUMN telegram_bot_token TEXT;`);
  }
  if (!waCols.some((c) => c.name === 'telegram_bot_username')) {
    await db.exec(`ALTER TABLE whatsapp_settings ADD COLUMN telegram_bot_username TEXT;`);
  }
  if (!waCols.some((c) => c.name === 'telegram_webhook_secret')) {
    await db.exec(`ALTER TABLE whatsapp_settings ADD COLUMN telegram_webhook_secret TEXT;`);
  }
  if (!waCols.some((c) => c.name === 'telegram_enabled')) {
    await db.exec(`ALTER TABLE whatsapp_settings ADD COLUMN telegram_enabled INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!waCols.some((c) => c.name === 'telegram_sheikh_chat_id')) {
    await db.exec(`ALTER TABLE whatsapp_settings ADD COLUMN telegram_sheikh_chat_id TEXT;`);
  }
  if (!waCols.some((c) => c.name === 'telegram_last_daily_absence_date')) {
    await db.exec(`ALTER TABLE whatsapp_settings ADD COLUMN telegram_last_daily_absence_date TEXT;`);
  }
  if (!waCols.some((c) => c.name === 'telegram_last_weekly_report_week_key')) {
    await db.exec(`ALTER TABLE whatsapp_settings ADD COLUMN telegram_last_weekly_report_week_key TEXT;`);
  }
  const wirdSchema = await db.get<{ sql: string }>(
    `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'student_wirds'`
  );
  if (wirdSchema?.sql && !/AUTOINCREMENT/i.test(wirdSchema.sql)) {
    await db.exec(`
      PRAGMA foreign_keys = OFF;
      BEGIN IMMEDIATE;
      ALTER TABLE student_wirds RENAME TO student_wirds_legacy;
      CREATE TABLE student_wirds (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        wird_type TEXT NOT NULL CHECK (wird_type IN ('madi', 'lawh')),
        content_title TEXT NOT NULL,
        notes TEXT,
        target_date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'graded')),
        grade TEXT,
        numeric_score INTEGER,
        is_repeat_carryover INTEGER NOT NULL DEFAULT 0,
        parent_wird_id INTEGER,
        next_assigned INTEGER NOT NULL DEFAULT 0,
        assigned_by_role TEXT NOT NULL,
        assigned_by_id INTEGER,
        assigned_by_label TEXT NOT NULL,
        graded_by_role TEXT,
        graded_by_id INTEGER,
        graded_by_label TEXT,
        graded_at TEXT,
        created_at TEXT NOT NULL
      );
      INSERT INTO student_wirds (
        id, student_id, wird_type, content_title, notes, target_date, status, grade, numeric_score,
        is_repeat_carryover, parent_wird_id, next_assigned, assigned_by_role, assigned_by_id, assigned_by_label,
        graded_by_role, graded_by_id, graded_by_label, graded_at, created_at
      )
      SELECT
        COALESCE(id, rowid), student_id, wird_type, content_title, notes, target_date, status, grade, numeric_score,
        is_repeat_carryover, parent_wird_id, next_assigned, assigned_by_role, assigned_by_id, assigned_by_label,
        graded_by_role, graded_by_id, graded_by_label, graded_at, created_at
      FROM student_wirds_legacy;
      DROP TABLE student_wirds_legacy;
      CREATE INDEX IF NOT EXISTS idx_student_wirds_student ON student_wirds(student_id, status, target_date DESC);
      COMMIT;
      PRAGMA foreign_keys = ON;
    `);
  }

  if (!process.env.SESSION_SECRET?.trim()) {
    const existingAuthKey = await db.get<{ session_secret: string }>(
      'SELECT session_secret FROM internal_auth_keys WHERE id = 1'
    );
    if (existingAuthKey?.session_secret) {
      syncDatabaseSessionSecret(existingAuthKey.session_secret);
    } else {
      const generatedKey = crypto.randomBytes(32).toString('hex');
      await db.run(
        `INSERT INTO internal_auth_keys (id, session_secret, created_at)
         VALUES (1, ?, ?)
         ON CONFLICT (id) DO NOTHING`,
        generatedKey,
        now
      );
      const reloaded = await db.get<{ session_secret: string }>(
        'SELECT session_secret FROM internal_auth_keys WHERE id = 1'
      );
      syncDatabaseSessionSecret(reloaded?.session_secret || generatedKey);
    }
  }

  // Initialize team access settings if missing (or update from env if explicitly set)
  const existingTeamAccess = await db.get('SELECT id FROM team_access_settings WHERE id = 1');
  if (!existingTeamAccess) {
    const initialCode = getInitialTeamCodeFromEnvOrDefault();
    await db.run(
      `INSERT INTO team_access_settings (id, access_code_hash, is_enabled, updated_at)
       VALUES (1, ?, 1, ?)`,
      hashSecret(initialCode),
      now
    );
  } else if (process.env.TEAM_ACCESS_CODE?.trim()) {
    await db.run(
      `UPDATE team_access_settings SET access_code_hash = ?, updated_at = ? WHERE id = 1`,
      hashSecret(process.env.TEAM_ACCESS_CODE.trim()),
      now
    );
  }

  // Initialize platform settings (auto_absence_enabled = 0: only deduct when Sheikh/Teacher explicitly marks absent)
  const existingSettings = await db.get<{ id: number; academy_name?: string; auto_absence_enabled: number }>(
    'SELECT id, academy_name, auto_absence_enabled FROM platform_settings WHERE id = 1'
  );
  if (!existingSettings) {
    await db.run(
      `INSERT INTO platform_settings (
        id, academy_name, daily_memorization_points, repetition_deduction_points,
        absence_deduction_points, auto_absence_enabled, auto_absence_hour_cairo,
        student_registration_open, teacher_registration_open, ai_enabled,
        ai_allow_points_modification, ai_allow_admin_operations, ai_system_rules,
        maintenance_mode, updated_at
      ) VALUES (
        1, 'إدارة مكتب الشيخ عماره السعدني رحمه الله', 15, 5, 20, 0, 8, 1, 1, 1, 0, 0,
        'أنت مساعد ذكي متخصص في تعليم القرآن الكريم وأحكام التجويد وتنظيم خطط الحفظ والمراجعة بأسلوب تربوي لطيف وباللغة العربية الفصحى.',
        0, ?
      )`,
      now
    );
  } else {
    if (existingSettings.academy_name === 'منصة مكتب الشيخ محمد عمارة السعدني لتحفيظ القرآن الكريم') {
      await db.run(
        `UPDATE platform_settings SET academy_name = 'إدارة مكتب الشيخ عماره السعدني رحمه الله', updated_at = ? WHERE id = 1`,
        now
      );
    }
    if (existingSettings.auto_absence_enabled) {
      await db.run('UPDATE platform_settings SET auto_absence_enabled = 0, updated_at = ? WHERE id = 1', now);
    }
  }

  const existingWa = await db.get('SELECT id FROM whatsapp_settings WHERE id = 1');
  if (!existingWa) {
    await db.run(
      `INSERT INTO whatsapp_settings (
        id, connection_mode, daily_absence_enabled, daily_absence_hour, daily_absence_minute,
        weekly_reports_enabled, weekly_reports_day, weekly_reports_hour, updated_at
      ) VALUES (1, ?, 1, 8, 30, 1, 5, 18, ?)`,
      isServerlessRuntime() ? 'wa_me' : 'baileys',
      now
    );
  }

  // Seed default groups if empty
  const groupRow = await db.get<{ c: number }>('SELECT COUNT(*) as c FROM groups');
  if ((groupRow?.c ?? 0) === 0) {
    const insertSql = `INSERT INTO groups (name, schedule_days, description, daily_target_pages, created_at) VALUES (?, ?, ?, ?, ?)`;
    await db.run(insertSql, 'حلقة الفجر المباركة', 'السبت,الإثنين,الأربعاء', 'حلقة لحفظ القرآن الكريم مع مراجعة يومية وتصحيح التلاوة', 2, now);
    await db.run(insertSql, 'حلقة النور للإتقان', 'الأحد,الثلاثاء,الخميس', 'حلقة متقدمة لختم القرآن الكريم وإتقان أحكام التجويد', 3, now);
    await db.run(insertSql, 'حلقة البراعم التأسيسية', 'السبت,الأحد,الثلاثاء,الخميس', 'حلقة تأسيسية للحفظ من جزء عمّ وتبارك', 1, now);
  }
}

export async function logAudit(params: {
  actorType: 'team' | 'sheikh' | 'teacher' | 'student' | 'system' | 'ai';
  actorId?: number | null;
  actorLabel: string;
  action: string;
  targetType?: string | null;
  targetId?: string | number | null;
  details?: string | null;
  impersonationSessionId?: number | null;
}): Promise<void> {
  await db.run(
    `INSERT INTO team_audit_logs (
      actor_type, actor_id, actor_label, action, target_type, target_id, details, impersonation_session_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params.actorType,
    params.actorId ?? null,
    params.actorLabel,
    params.action,
    params.targetType ?? null,
    params.targetId != null ? String(params.targetId) : null,
    params.details ?? null,
    params.impersonationSessionId ?? null,
    new Date().toISOString()
  );
}

export async function logTechnical(
  level: 'info' | 'warn' | 'error',
  source: string,
  message: string,
  details?: string
): Promise<void> {
  await db.run(
    `INSERT INTO technical_logs (level, source, message, details, resolved, created_at)
     VALUES (?, ?, ?, ?, 0, ?)`,
    level,
    source,
    message,
    details ?? null,
    new Date().toISOString()
  );
}
