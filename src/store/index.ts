import { Database, SQLiteError } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { storePath } from "../config/paths";

export { storePath } from "../config/paths";

/** Migrations run inside a transaction; do not include BEGIN, COMMIT, VACUUM, or non-transactional PRAGMAs. */
export const MIGRATIONS: readonly string[] = [
  `CREATE TABLE contexts (
     id          INTEGER PRIMARY KEY,
     parent_id   INTEGER REFERENCES contexts(id),
     name        TEXT NOT NULL,
     description TEXT,
     recorded_at INTEGER NOT NULL
   );
   CREATE UNIQUE INDEX contexts_path ON contexts (ifnull(parent_id, 0), name);
   CREATE TABLE members (
     tms_id     TEXT PRIMARY KEY,
     context_id INTEGER NOT NULL REFERENCES contexts(id),
     adopted_at INTEGER NOT NULL
   );`,
  `CREATE TABLE agent_sessions (
     agent_id     TEXT PRIMARY KEY,
     tms_id       TEXT NOT NULL,
     session_name TEXT NOT NULL,
     directory    TEXT NOT NULL,
     config_dir   TEXT NOT NULL
   );
   CREATE INDEX agent_sessions_session ON agent_sessions (tms_id);
   CREATE TABLE context_history (
     context_id  INTEGER NOT NULL REFERENCES contexts(id),
     agent_id    TEXT NOT NULL REFERENCES agent_sessions(agent_id),
     recorded_at INTEGER NOT NULL,
     last_active INTEGER,
     PRIMARY KEY (context_id, agent_id)
   );`,
  `ALTER TABLE contexts RENAME COLUMN name TO context_key;
   ALTER TABLE contexts RENAME COLUMN description TO title;`,
  `CREATE TABLE picker (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;`,
];

export const BUSY_TIMEOUT_MS = 5000;
const WAL_RETRY_MS = 10;

export class StoreTooNewError extends Error {
  constructor(path: string, version: number, known: number) {
    super(`tms is older than its store: ${path} is at schema version ${version}, but this tms knows only ${known}. Update tms.`);
    this.name = "StoreTooNewError";
  }
}

export function openStore(env: NodeJS.ProcessEnv = process.env, migrations: readonly string[] = MIGRATIONS): Database {
  const path = storePath(env);
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  try {
    db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    db.run("PRAGMA foreign_keys = ON");
    // Check version before WAL switch, which rewrites the file header.
    const version = userVersion(db);
    if (version > migrations.length) throw new StoreTooNewError(path, version, migrations.length);
    switchToWal(db);
    migrate(db, path, migrations);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

const userVersion = (db: Database) => (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;

const isContention = (error: unknown) =>
  error instanceof SQLiteError && (error.code?.startsWith("SQLITE_BUSY") === true || error.code?.startsWith("SQLITE_LOCKED") === true);

function switchToWal(db: Database) {
  const deadline = Date.now() + BUSY_TIMEOUT_MS;
  for (;;) {
    try {
      const mode = (db.query("PRAGMA journal_mode = WAL").get() as { journal_mode: string }).journal_mode;
      if (mode.toLowerCase() !== "wal") throw new Error(`could not switch the store to WAL: journal mode is ${mode}`);
      return;
    } catch (error) {
      if (!isContention(error) || Date.now() >= deadline) throw error;
      Bun.sleepSync(WAL_RETRY_MS);
    }
  }
}

function migrate(db: Database, path: string, migrations: readonly string[]) {
  if (userVersion(db) === migrations.length) return;
  db.run("BEGIN IMMEDIATE");
  try {
    const version = userVersion(db);
    if (version > migrations.length) throw new StoreTooNewError(path, version, migrations.length);
    for (const sql of migrations.slice(version)) db.run(sql);
    db.run(`PRAGMA user_version = ${migrations.length}`);
    db.run("COMMIT");
  } catch (error) {
    if (db.inTransaction) db.run("ROLLBACK");
    throw error;
  }
}
