/**
 * The store: one SQLite file for everything tms remembers beyond the life of a tmux
 * session (ADR #73). Import this module dynamically, from the commands that need it,
 * so that paths that don't never load `bun:sqlite`.
 */
import { Database, SQLiteError } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { storePath } from "./path";

/**
 * The schema, one SQL string per migration. A migration's number is its position.
 * Each runs inside the transaction that applies it, so a migration must not contain
 * BEGIN, COMMIT, VACUUM, or a PRAGMA that has no effect in a transaction
 * (such as `foreign_keys` or `journal_mode`).
 */
export const MIGRATIONS: readonly string[] = [
  // 1: contexts and their members. A member's session id is the key, so a session is in one context at most.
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
  // 2: context history. One row per agent session, keyed by its tool's own id (ADR #74), and one
  // row per agent session and context it has been part of. last_active is NULL for an agent session
  // that was brought into the context and never ran there.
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
  // 3: a context's handle is its context key, and its one line its title. The unique index
  // contexts_path follows the renamed column.
  `ALTER TABLE contexts RENAME COLUMN name TO context_key;
   ALTER TABLE contexts RENAME COLUMN description TO title;`,
  // 4: what the picker remembers (ADR #43), one JSON value per key for the picker as a whole.
  `CREATE TABLE picker (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;`,
];

export const BUSY_TIMEOUT_MS = 5000;

/**
 * How long to keep starting new attempts at the switch to WAL. It can fail when several processes
 * create the file at once. One attempt can itself wait out the busy timeout, so a switch that
 * never succeeds gives up after at most about twice this.
 */
const WAL_DEADLINE_MS = BUSY_TIMEOUT_MS;
const WAL_RETRY_MS = 10;

export { storePath } from "./path";

/** The store's schema is newer than this tms knows: it was written by a later version. */
export class StoreTooNewError extends Error {
  constructor(path: string, version: number, known: number) {
    super(
      `tms is older than its store: ${path} is at schema version ${version}, but this tms knows only ${known}. Update tms.`,
    );
    this.name = "StoreTooNewError";
  }
}

/**
 * Opens the store, creating it and its directory when missing, and applies the
 * migrations it hasn't had yet. Safe to call from several processes at once.
 * A store from a newer tms is refused before anything in it is changed.
 */
export function openStore(env: NodeJS.ProcessEnv = process.env, migrations: readonly string[] = MIGRATIONS): Database {
  const path = storePath(env);
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  try {
    db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    // Off by default in SQLite, and set per connection.
    db.run("PRAGMA foreign_keys = ON");
    // Checked before the switch to WAL, which would rewrite the file header.
    refuseNewer(db, path, migrations.length);
    switchToWal(db);
    migrate(db, path, migrations);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

const userVersion = (db: Database) => (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;

function refuseNewer(db: Database, path: string, known: number) {
  const version = userVersion(db);
  if (version > known) throw new StoreTooNewError(path, version, known);
}

/** Lock contention, which clears once the other process is done. Any other error is final. */
const isContention = (error: unknown) =>
  // bun:sqlite reports extended codes, such as SQLITE_BUSY_RECOVERY while another connection recovers the WAL.
  error instanceof SQLiteError &&
  (error.code?.startsWith("SQLITE_BUSY") === true || error.code?.startsWith("SQLITE_LOCKED") === true);

function switchToWal(db: Database) {
  const deadline = Date.now() + WAL_DEADLINE_MS;
  for (;;) {
    let mode: string;
    try {
      mode = (db.query("PRAGMA journal_mode = WAL").get() as { journal_mode: string }).journal_mode;
    } catch (error) {
      if (!isContention(error) || Date.now() >= deadline) throw error;
      Bun.sleepSync(WAL_RETRY_MS);
      continue;
    }
    if (mode.toLowerCase() !== "wal") throw new Error(`could not switch the store to WAL: journal mode is ${mode}`);
    return;
  }
}

/**
 * Runs the missing migrations in one IMMEDIATE transaction. The version is read again
 * inside it, so of two processes that open a new store together, the second finds the
 * work done.
 */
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
    // SQLite may already have rolled back (a full disk, an I/O error); a second ROLLBACK would hide the cause.
    if (db.inTransaction) db.run("ROLLBACK");
    throw error;
  }
}
