import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS, openStore, storePath } from "../src/store";

const scratchDirs: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "tms-store-"));
  scratchDirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});

const pragma = (db: Database, name: string) => Object.values(db.query(`PRAGMA ${name}`).get() as object)[0];

describe("the store is created where the environment says", () => {
  test("TMS_STATE_PATH in a missing directory: created there, in WAL mode, with a 5000 ms busy timeout", () => {
    const path = join(scratch(), "not", "yet", "state.db");
    const db = openStore({ TMS_STATE_PATH: path });
    try {
      expect(existsSync(path)).toBe(true);
      expect(pragma(db, "journal_mode")).toBe("wal");
      expect(pragma(db, "busy_timeout")).toBe(5000);
    } finally {
      db.close();
    }
  });

  test("TMS_STATE_PATH unset: tms.db in the tms state directory", () => {
    const state = scratch();
    expect(storePath({ XDG_STATE_HOME: state })).toBe(join(state, "tms", "tms.db"));
    openStore({ XDG_STATE_HOME: state }).close();
    expect(existsSync(join(state, "tms", "tms.db"))).toBe(true);
  });
});

const TWO_MIGRATIONS = [
  "CREATE TABLE applied (migration INTEGER); INSERT INTO applied VALUES (1);",
  "INSERT INTO applied VALUES (2);",
];
const applied = (db: Database) =>
  (db.query("SELECT migration FROM applied ORDER BY migration").all() as { migration: number }[]).map((r) => r.migration);

describe("several processes open a new store at once", () => {
  const STORE = join(import.meta.dir, "..", "src", "store", "index.ts");
  // Each child says it is ready, waits until the test closes its stdin, then opens the store
  // with the two migrations. The test closes them all at once, when all eight are ready.
  const child = `
    import { openStore } from ${JSON.stringify(STORE)};
    console.log("ready");
    await Bun.stdin.text();
    openStore(process.env, ${JSON.stringify(TWO_MIGRATIONS)}).close();
  `;
  const firstLine = async (stream: ReadableStream<Uint8Array>) => {
    const { value } = await stream.getReader().read();
    return new TextDecoder().decode(value).trim();
  };

  for (const round of [1, 2, 3]) {
    test(`eight processes, round ${round}: all succeed and each migration is applied once`, async () => {
      const path = join(scratch(), "state.db");
      const children = Array.from({ length: 8 }, () =>
        Bun.spawn([process.execPath, "-e", child], {
          env: { ...process.env, TMS_STATE_PATH: path },
          stdin: "pipe",
          stdout: "pipe",
          stderr: "pipe",
        }),
      );
      expect(await Promise.all(children.map((p) => firstLine(p.stdout)))).toEqual(Array(8).fill("ready"));
      for (const p of children) p.stdin.end();
      const results = await Promise.all(
        children.map(async (p) => ({ code: await p.exited, stderr: await new Response(p.stderr).text() })),
      );
      expect(results.filter((r) => r.code !== 0)).toEqual([]);

      const db = new Database(path, { readonly: true });
      try {
        expect(applied(db)).toEqual([1, 2]);
        expect(pragma(db, "user_version")).toBe(2);
      } finally {
        db.close();
      }
    });
  }
});

describe("only missing migrations run", () => {
  test("a store opened with one migration and holding data gets only the second", () => {
    const env = { TMS_STATE_PATH: join(scratch(), "state.db") };
    const first = openStore(env, TWO_MIGRATIONS.slice(0, 1));
    first.run("CREATE TABLE notes (text TEXT); INSERT INTO notes VALUES ('Arrakis');");
    first.close();

    const db = openStore(env, TWO_MIGRATIONS);
    try {
      expect(applied(db)).toEqual([1, 2]);
      expect(db.query("SELECT text FROM notes").all()).toEqual([{ text: "Arrakis" }]);
      expect(pragma(db, "user_version")).toBe(2);
    } finally {
      db.close();
    }
  });
});

describe("the contexts schema", () => {
  test("foreign keys are enforced: a member of a context that doesn't exist is refused", () => {
    const db = openStore({ TMS_STATE_PATH: join(scratch(), "state.db") });
    try {
      expect(pragma(db, "foreign_keys")).toBe(1);
      expect(() => db.run("INSERT INTO members (tms_id, context_id, adopted_at) VALUES ('aaa', 42, 0)")).toThrow(
        /FOREIGN KEY/,
      );
      expect(() => db.run("INSERT INTO contexts (parent_id, name, recorded_at) VALUES (42, 'Arrakis', 0)")).toThrow(
        /FOREIGN KEY/,
      );
    } finally {
      db.close();
    }
  });

  test("a name is unique among its siblings, compared exactly", () => {
    const db = openStore({ TMS_STATE_PATH: join(scratch(), "state.db") });
    try {
      db.run("INSERT INTO contexts (id, parent_id, name, recorded_at) VALUES (1, NULL, 'Atreides', 0)");
      expect(() => db.run("INSERT INTO contexts (parent_id, name, recorded_at) VALUES (NULL, 'Atreides', 0)")).toThrow(
        /UNIQUE/,
      );
      db.run("INSERT INTO contexts (parent_id, name, recorded_at) VALUES (NULL, 'atreides', 0)");
      db.run("INSERT INTO contexts (parent_id, name, recorded_at) VALUES (1, 'Atreides', 0)");
    } finally {
      db.close();
    }
  });
});

describe("a store from a newer tms is refused", () => {
  test("version above the known migrations: fails, saying tms is older, and leaves the file as it was", async () => {
    const path = join(scratch(), "state.db");
    const newer = new Database(path, { create: true });
    newer.run("CREATE TABLE future (x INTEGER); PRAGMA user_version = 3;");
    newer.close();
    const before = await Bun.file(path).bytes();

    expect(() => openStore({ TMS_STATE_PATH: path }, TWO_MIGRATIONS)).toThrow(/tms is older than its store/);
    expect(await Bun.file(path).bytes()).toEqual(before);
  });
});

describe("Scenario: An older store gains the tables", () => {
  test("a store at version 1 with contexts and members opens at version 2, its contexts and members as they were", () => {
    const path = join(scratch(), "state.db");
    const old = openStore({ TMS_STATE_PATH: path }, MIGRATIONS.slice(0, 1));
    old.run("INSERT INTO contexts (id, parent_id, name, description, recorded_at) VALUES (1, NULL, 'Atreides', 'House', 100)");
    old.run("INSERT INTO contexts (id, parent_id, name, description, recorded_at) VALUES (2, 1, 'Arrakis', NULL, 200)");
    old.run("INSERT INTO members (tms_id, context_id, adopted_at) VALUES ('aaa', 2, 300)");
    const before = {
      contexts: old.query("SELECT * FROM contexts ORDER BY id").all(),
      members: old.query("SELECT * FROM members ORDER BY tms_id").all(),
    };
    expect(pragma(old, "user_version")).toBe(1);
    old.close();

    const db = openStore({ TMS_STATE_PATH: path });
    try {
      expect(pragma(db, "user_version")).toBe(2);
      expect(db.query("SELECT * FROM contexts ORDER BY id").all()).toEqual(before.contexts);
      expect(db.query("SELECT * FROM members ORDER BY tms_id").all()).toEqual(before.members);
      const tables = db
        .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((row) => row.name);
      expect(tables).toEqual(["agent_sessions", "context_history", "contexts", "members"]);
    } finally {
      db.close();
    }
  });

  test("a context history row needs its context and its agent session", () => {
    const db = openStore({ TMS_STATE_PATH: join(scratch(), "state.db") });
    try {
      expect(() =>
        db.run("INSERT INTO context_history (context_id, agent_id, recorded_at, last_active) VALUES (42, 'x', 0, 0)"),
      ).toThrow(/FOREIGN KEY/);
    } finally {
      db.close();
    }
  });
});
