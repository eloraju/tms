import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contextTree, type HistoryEntry, historyEntries, renderTree } from "../src/contexts";
import type { SessionRow } from "../src/session-id";
import { openStore } from "../src/store";
import { adopt, readContexts, release, renameContext, setTitle } from "../src/store/contexts";
import { type AgentSessionSeen, readHistory, recordActive } from "../src/store/history";
import { readRemembered, remember } from "../src/store/picker";
import { cli, type Cli, hasTmux, type Server, startServer } from "./helpers/e2e";

const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});
const freshStore = (): Database => {
  const dir = mkdtempSync(join(tmpdir(), "tms-rename-"));
  scratchDirs.push(dir);
  return openStore({ TMS_STATE_PATH: join(dir, "tms.db") });
};

const QUOTAS = "11111111-1111-4111-8111-111111111111";
const REVIEW = "22222222-2222-4222-8222-222222222222";
const SIETCH = "33333333-3333-4333-8333-333333333333";
const CALADAN = "44444444-4444-4444-8444-444444444444";
const GIEDI = "55555555-5555-4555-8555-555555555555";
const AGENT_A = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const AGENT_B = "8d0f7780-8536-41ef-a55c-f18ad2a01bf8";
const AGENT_C = "9e1a8891-9647-42f0-b66d-a29be3b12c09";

const seen = (tmsId: string, agentId: string): AgentSessionSeen => ({
  agentId,
  tmsId,
  sessionName: "impl-quotas",
  directory: "/home/paul/sietch",
  configDir: "/home/paul/.claude",
});

/** Every row of every table, to compare a store before and after. */
const dump = (db: Database) =>
  Object.fromEntries(
    ["contexts", "members", "agent_sessions", "context_history"].map((table) => [
      table,
      db.query(`SELECT * FROM ${table} ORDER BY 1, 2`).all(),
    ]),
  );
/** The tree as `tms context list` prints it, with members shown by their session id. */
const rendered = (db: Database) => {
  const rows = readContexts(db);
  const live = new Map<string, SessionRow>(
    rows.members.map((m) => [m.tmsId, { id: "$0", name: m.tmsId.slice(0, 8), tmsId: m.tmsId }]),
  );
  return renderTree(contextTree(rows.contexts, rows.members, live));
};
const contextRows = (db: Database) =>
  db
    .query<{ id: number; contextKey: string; title: string | null; recordedAt: number }, []>(
      "SELECT id, context_key AS contextKey, title, recorded_at AS recordedAt FROM contexts ORDER BY id",
    )
    .all();
const contextRow = (db: Database, contextKey: string) => contextRows(db).find((row) => row.contextKey === contextKey);
const history = (db: Database, path: string[]) => historyEntries(readContexts(db).contexts, readHistory(db), path);
/** The rows of the picker table as they are stored. */
const pickerRows = (db: Database) => db.query("SELECT key, value FROM picker ORDER BY key").all();

describe("Scenario: The store changes a context key and nothing else", () => {
  const db = freshStore();
  adopt(db, QUOTAS, ["Atreides", "Arrakis"], 100);
  adopt(db, REVIEW, ["Atreides", "Arrakis"], 100);
  adopt(db, SIETCH, ["Atreides", "Arrakis", "Sietch"], 100);
  setTitle(db, ["Atreides", "Arrakis"], "Spice quotas", 100);
  recordActive(db, seen(QUOTAS, AGENT_A), 150);
  recordActive(db, seen(SIETCH, AGENT_B), 150);
  const before = { arrakis: contextRow(db, "Arrakis")!, history: history(db, ["Atreides", "Arrakis"])!, rows: dump(db) };
  const refused = renameContext(db, ["Atreides", "Arrakis"], "Dune", 200);

  test("it returns null", () => {
    expect(refused).toBeNull();
  });

  test('the rows show "Atreides / Dune" with the same id, title and members, and "Sietch" inside it', () => {
    expect(contextRow(db, "Arrakis")).toBeUndefined();
    expect(contextRow(db, "Dune")).toEqual({ ...before.arrakis, contextKey: "Dune", recordedAt: 200 });
    expect(rendered(db)).toBe(
      [
        "Atreides",
        "  Dune — Spice quotas",
        "    - 11111111",
        "    - 22222222",
        "    Sietch",
        "      - 33333333",
        "",
      ].join("\n"),
    );
    const after = dump(db);
    expect(after.members).toEqual(before.rows.members);
    expect(after.context_history).toEqual(before.rows.context_history);
    expect(after.agent_sessions).toEqual(before.rows.agent_sessions);
  });

  test("the context history is found under the new path, and none under the old", () => {
    expect(before.history).toHaveLength(2);
    const moved = (entry: HistoryEntry): HistoryEntry => ({
      ...entry,
      context: ["Atreides", "Dune", ...entry.context.slice(2)],
    });
    expect(history(db, ["Atreides", "Dune"])).toEqual(before.history.map(moved));
    expect(history(db, ["Atreides", "Arrakis"])).toBeNull();
  });

  test("only the renamed context has recorded_at 200", () => {
    // "Sietch" was recorded at 150, when its agent session was seen.
    expect(contextRows(db).map((row) => [row.contextKey, row.recordedAt])).toEqual([
      ["Atreides", 100],
      ["Dune", 200],
      ["Sietch", 150],
    ]);
    expect(before.rows.contexts).toEqual(
      (dump(db).contexts as { id: number }[]).map((row) =>
        row.id === before.arrakis.id ? { ...row, context_key: "Arrakis", recorded_at: 150 } : row,
      ),
    );
  });
});

describe("Scenario: The store refuses a context key that is taken, and a context that is missing", () => {
  const db = freshStore();
  adopt(db, QUOTAS, ["Atreides", "Arrakis"], 100);
  adopt(db, CALADAN, ["Atreides", "Caladan"], 100);
  adopt(db, GIEDI, ["Atreides", "Giedi"], 100);
  release(db, GIEDI, 100);
  const before = dump(db);

  test('a context key that a context with a member row has is refused as "taken", naming the path that exists', () => {
    expect(renameContext(db, ["Atreides", "Arrakis"], "Caladan", 200)).toEqual({
      refused: "taken",
      message: '"Atreides / Caladan" already exists',
    });
    expect(dump(db)).toEqual(before);
  });

  test('one that a context with no member row has is refused as "taken-archived", naming the flag', () => {
    expect(renameContext(db, ["Atreides", "Arrakis"], "Giedi", 200)).toEqual({
      refused: "taken-archived",
      message: '"Atreides / Giedi" already exists, archived; --replace-archived clears it',
    });
    expect(dump(db)).toEqual(before);
  });

  test('a path that does not exist is refused as "missing"', () => {
    expect(renameContext(db, ["Atreides", "Kaitain"], "Dune", 200)).toEqual({
      refused: "missing",
      message: 'no context "Atreides / Kaitain"',
    });
    expect(renameContext(db, ["Corrino", "Kaitain"], "Dune", 200)).toEqual({
      refused: "missing",
      message: 'no context "Corrino / Kaitain"',
    });
    expect(dump(db)).toEqual(before);
  });

  test("a context key that is taken only on another level is free", () => {
    expect(renameContext(db, ["Atreides", "Arrakis"], "Atreides", 200)).toBeNull();
    expect(rendered(db)).toBe(
      ["Atreides", "  Atreides", "    - 11111111", "  Caladan", "    - 44444444", "  Giedi (archived)", ""].join("\n"),
    );
  });

  test("a top-level context is renamed among the top-level contexts", () => {
    const top = freshStore();
    adopt(top, QUOTAS, ["Atreides", "Arrakis"], 100);
    adopt(top, CALADAN, ["Harkonnen"], 100);
    expect(renameContext(top, ["Atreides"], "Harkonnen", 200)).toEqual({
      refused: "taken",
      message: '"Harkonnen" already exists',
    });
    expect(renameContext(top, ["Atreides"], "Arrakis", 200)).toBeNull();
    expect(rendered(top)).toBe(["Arrakis", "  Arrakis", "    - 11111111", "Harkonnen", "  - 44444444", ""].join("\n"));
  });
});

const BARONY = "66666666-6666-4666-8666-666666666666";
const CASTLE = "77777777-7777-4777-8777-777777777777";

/**
 * "Atreides" holds "Arrakis", with a member row, a title and the history of `AGENT_A`, and "Giedi",
 * with no member row, a title, "Barony" inside it, and the history of `AGENT_B` in "Giedi" and of
 * `AGENT_C` in "Barony". `AGENT_A` also ran in "Giedi", so it is recorded in two contexts.
 */
function arrakisBesideArchivedGiedi(db: Database) {
  adopt(db, GIEDI, ["Atreides", "Giedi"], 100);
  adopt(db, BARONY, ["Atreides", "Giedi", "Barony"], 100);
  setTitle(db, ["Atreides", "Giedi"], "Harkonnen homeworld", 100);
  recordActive(db, seen(GIEDI, AGENT_B), 150);
  recordActive(db, seen(BARONY, AGENT_C), 150);
  // The session of AGENT_A ran in "Giedi" before it was adopted into "Arrakis", and brought its past along.
  adopt(db, QUOTAS, ["Atreides", "Giedi"], 100);
  recordActive(db, seen(QUOTAS, AGENT_A), 120);
  adopt(db, QUOTAS, ["Atreides", "Arrakis"], 130);
  recordActive(db, seen(QUOTAS, AGENT_A), 150);
  setTitle(db, ["Atreides", "Arrakis"], "Spice quotas", 150);
  release(db, GIEDI, 160);
  release(db, BARONY, 160);
}
const agentIds = (db: Database) =>
  db
    .query<{ agentId: string }, []>("SELECT agent_id AS agentId FROM agent_sessions ORDER BY agent_id")
    .all()
    .map((row) => row.agentId);

describe("Scenario: An archived context in the way is cleared when that is asked for", () => {
  const db = freshStore();
  arrakisBesideArchivedGiedi(db);
  const before = {
    arrakis: contextRow(db, "Arrakis")!,
    giedi: contextRow(db, "Giedi")!,
    barony: contextRow(db, "Barony")!,
    history: history(db, ["Atreides", "Arrakis"])!,
    rows: dump(db),
  };
  const refused = renameContext(db, ["Atreides", "Arrakis"], "Giedi", 200, { replaceArchived: true });

  test("the store was seeded as the scenario says", () => {
    expect((before.rows.agent_sessions as { agent_id: string }[]).map((row) => row.agent_id)).toEqual([
      AGENT_A,
      AGENT_B,
      AGENT_C,
    ]);
    expect(before.history.map((entry) => entry.agentId)).toEqual([AGENT_A]);
  });

  test("it returns null", () => {
    expect(refused).toBeNull();
  });

  test('"Atreides / Giedi" is the context that was "Arrakis", with its id, title and member', () => {
    expect(contextRows(db)).toEqual([
      contextRow(db, "Atreides")!,
      { ...before.arrakis, contextKey: "Giedi", recordedAt: 200 },
    ]);
    expect(rendered(db)).toBe(["Atreides", "  Giedi — Spice quotas", "    - 11111111", ""].join("\n"));
    expect(dump(db).members).toEqual(before.rows.members);
  });

  test('the old "Giedi", "Barony" and their context history are gone, and the history of the renamed context stays', () => {
    const ids = contextRows(db).map((row) => row.id);
    expect(ids).not.toContain(before.giedi.id);
    expect(ids).not.toContain(before.barony.id);
    expect(dump(db).context_history).toEqual(
      (before.rows.context_history as { context_id: number }[]).filter((row) => row.context_id === before.arrakis.id),
    );
    // The cleared "Giedi" was a past context of the agent session, and is none now.
    expect(before.history.map((entry) => entry.pastContexts)).toEqual([[["Atreides", "Giedi"]]]);
    expect(history(db, ["Atreides", "Giedi"])).toEqual(
      before.history.map((entry) => ({ ...entry, context: ["Atreides", "Giedi"], pastContexts: [] })),
    );
  });

  test("the agent sessions recorded nowhere else are gone, and the one also recorded in the renamed context stays", () => {
    expect(agentIds(db)).toEqual([AGENT_A]);
  });
});

describe("Scenario: An archived context in the way is refused when it is not asked for", () => {
  const db = freshStore();
  arrakisBesideArchivedGiedi(db);
  remember(db, { scope: ["Atreides", "Arrakis"] });
  const before = { rows: dump(db), picker: pickerRows(db) };
  const refusal = {
    refused: "taken-archived",
    message: '"Atreides / Giedi" already exists, archived; --replace-archived clears it',
  } as const;

  test('it returns the refusal "taken-archived" with a message that names --replace-archived', () => {
    expect(renameContext(db, ["Atreides", "Arrakis"], "Giedi", 200)).toEqual(refusal);
    expect(renameContext(db, ["Atreides", "Arrakis"], "Giedi", 200, {})).toEqual(refusal);
    expect(renameContext(db, ["Atreides", "Arrakis"], "Giedi", 200, { replaceArchived: false })).toEqual(refusal);
  });

  test("no row has changed", () => {
    expect(dump(db)).toEqual(before.rows);
    expect(pickerRows(db)).toEqual(before.picker);
  });
});

describe("Scenario: A context in the way that is shown is refused whatever is asked", () => {
  const db = freshStore();
  adopt(db, QUOTAS, ["Atreides", "Arrakis"], 100);
  // "Caladan" has no member row of its own: the one inside it is what makes it shown.
  adopt(db, CALADAN, ["Atreides", "Caladan"], 100);
  adopt(db, CASTLE, ["Atreides", "Caladan", "Castle"], 100);
  release(db, CALADAN, 100);
  const before = dump(db);
  const refusal = { refused: "taken", message: '"Atreides / Caladan" already exists' } as const;

  test('it returns the refusal "taken", with replaceArchived and without', () => {
    expect(renameContext(db, ["Atreides", "Arrakis"], "Caladan", 200, { replaceArchived: true })).toEqual(refusal);
    expect(renameContext(db, ["Atreides", "Arrakis"], "Caladan", 200)).toEqual(refusal);
  });

  test("no row has changed", () => {
    expect(dump(db)).toEqual(before);
  });
});

describe("replaceArchived with nothing to clear", () => {
  test("with nothing in the way, the rename is a plain rename", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Atreides", "Arrakis"], 100);
    adopt(db, CALADAN, ["Atreides", "Caladan"], 100);
    const before = dump(db);
    expect(renameContext(db, ["Atreides", "Arrakis"], "Dune", 200, { replaceArchived: true })).toBeNull();
    expect(rendered(db)).toBe(
      ["Atreides", "  Caladan", "    - 44444444", "  Dune", "    - 11111111", ""].join("\n"),
    );
    expect(dump(db).members).toEqual(before.members);
  });

  test("a rename to the context key the context has clears nothing, also for an archived context", () => {
    const db = freshStore();
    arrakisBesideArchivedGiedi(db);
    const before = dump(db);
    expect(renameContext(db, ["Atreides", "Giedi"], "Giedi", 200, { replaceArchived: true })).toBeNull();
    expect(dump(db)).toEqual(before);
  });

  test("a missing context is still missing", () => {
    const db = freshStore();
    arrakisBesideArchivedGiedi(db);
    const before = dump(db);
    expect(renameContext(db, ["Atreides", "Kaitain"], "Giedi", 200, { replaceArchived: true })).toEqual({
      refused: "missing",
      message: 'no context "Atreides / Kaitain"',
    });
    expect(dump(db)).toEqual(before);
  });
});

describe("the clear and the rename are saved together", () => {
  test("a failure inside the rename, after the removal, leaves the archived context in place", () => {
    const db = freshStore();
    arrakisBesideArchivedGiedi(db);
    remember(db, { scope: ["Atreides", "Arrakis"] });
    const before = { rows: dump(db), picker: pickerRows(db) };
    // The update of the context key fails, and it runs only once the archived context is removed.
    db.run(
      `CREATE TEMP TRIGGER spice_blow BEFORE UPDATE OF context_key ON contexts
       WHEN (SELECT count(*) FROM contexts WHERE context_key = 'Barony') = 0
       BEGIN SELECT RAISE(ABORT, 'spice blow'); END`,
    );
    expect(() => renameContext(db, ["Atreides", "Arrakis"], "Giedi", 200, { replaceArchived: true })).toThrow(
      "spice blow",
    );
    db.run("DROP TRIGGER spice_blow");
    expect(dump(db)).toEqual(before.rows);
    expect(pickerRows(db)).toEqual(before.picker);
  });

  test("a transaction around the rename that fails undoes the clear and the rename", () => {
    const db = freshStore();
    arrakisBesideArchivedGiedi(db);
    remember(db, { scope: ["Atreides", "Giedi", "Barony"] });
    const before = { rows: dump(db), picker: pickerRows(db) };
    expect(() =>
      db.transaction(() => {
        expect(renameContext(db, ["Atreides", "Arrakis"], "Giedi", 200, { replaceArchived: true })).toBeNull();
        throw new Error("spice blow");
      })(),
    ).toThrow("spice blow");
    expect(dump(db)).toEqual(before.rows);
    expect(pickerRows(db)).toEqual(before.picker);
  });

  test("a remembered scope that named the cleared context is left as it is, and now names the renamed one", () => {
    const db = freshStore();
    arrakisBesideArchivedGiedi(db);
    remember(db, { scope: ["Atreides", "Giedi"] });
    expect(renameContext(db, ["Atreides", "Arrakis"], "Giedi", 200, { replaceArchived: true })).toBeNull();
    expect(readRemembered(db).scope).toEqual(["Atreides", "Giedi"]);
  });

  test("a remembered scope at the renamed context is rewritten as in a plain rename", () => {
    const db = freshStore();
    arrakisBesideArchivedGiedi(db);
    remember(db, { scope: ["Atreides", "Arrakis"] });
    expect(renameContext(db, ["Atreides", "Arrakis"], "Giedi", 200, { replaceArchived: true })).toBeNull();
    expect(readRemembered(db).scope).toEqual(["Atreides", "Giedi"]);
  });
});

describe("Scenario: A rename to the context key the context has writes nothing", () => {
  const db = freshStore();
  adopt(db, QUOTAS, ["Atreides", "Arrakis"], 100);

  test("it returns null and recorded_at is still 100", () => {
    const before = dump(db);
    expect(renameContext(db, ["Atreides", "Arrakis"], "Arrakis", 200)).toBeNull();
    expect(contextRow(db, "Arrakis")!.recordedAt).toBe(100);
    expect(dump(db)).toEqual(before);
  });

  test("one that differs only in upper and lower case is another context key, and is recorded", () => {
    expect(renameContext(db, ["Atreides", "Arrakis"], "arrakis", 300)).toBeNull();
    expect(contextRow(db, "Arrakis")).toBeUndefined();
    expect(contextRow(db, "arrakis")!.recordedAt).toBe(300);
  });
});

describe("Scenario: A remembered scope at or inside the renamed context is rewritten", () => {
  const store = () => {
    const db = freshStore();
    adopt(db, SIETCH, ["Atreides", "Arrakis", "Sietch"], 100);
    return db;
  };

  test('"Atreides / Arrakis / Sietch" becomes "Atreides / Dune / Sietch"', () => {
    const db = store();
    remember(db, { scope: ["Atreides", "Arrakis", "Sietch"] });
    expect(renameContext(db, ["Atreides", "Arrakis"], "Dune", 200)).toBeNull();
    expect(readRemembered(db).scope).toEqual(["Atreides", "Dune", "Sietch"]);
  });

  test('"Atreides / Arrakis" becomes "Atreides / Dune"', () => {
    const db = store();
    remember(db, { scope: ["Atreides", "Arrakis"] });
    expect(renameContext(db, ["Atreides", "Arrakis"], "Dune", 200)).toBeNull();
    expect(readRemembered(db).scope).toEqual(["Atreides", "Dune"]);
  });

  test("a scope inside the renamed context that names no context is rewritten too: only paths are compared", () => {
    const db = store();
    remember(db, { scope: ["Atreides", "Arrakis", "Tabr"] });
    expect(renameContext(db, ["Atreides", "Arrakis"], "Dune", 200)).toBeNull();
    expect(readRemembered(db).scope).toEqual(["Atreides", "Dune", "Tabr"]);
  });

  test("the scope of a renamed top-level context follows, and the remembered preview stays", () => {
    const db = store();
    remember(db, { preview: true, scope: ["Atreides", "Arrakis"] });
    expect(renameContext(db, ["Atreides"], "Corrino", 200)).toBeNull();
    expect(readRemembered(db)).toEqual({ preview: true, scope: ["Corrino", "Arrakis"] });
  });
});

describe("Scenario: Any other remembered scope is left as it is", () => {
  const scopes: [string, string[] | undefined][] = [
    ["the context above", ["Atreides"]],
    ["the context beside", ["Atreides", "Caladan"]],
    ["a context key that only starts with the old one", ["Atreides", "Arrakis Prime"]],
    ["the old context key in upper case", ["Atreides", "ARRAKIS"]],
    ["the old context key on another level", ["Arrakis"]],
    ["empty", []],
    ["not written at all", undefined],
  ];
  for (const preview of [true, false]) {
    for (const [what, scope] of scopes) {
      test(`${what}, with the preview ${preview ? "shown" : "hidden"}`, () => {
        const db = freshStore();
        adopt(db, QUOTAS, ["Atreides", "Arrakis"], 100);
        adopt(db, CALADAN, ["Atreides", "Caladan"], 100);
        remember(db, scope === undefined ? { preview } : { preview, scope });
        const before = { remembered: readRemembered(db), rows: pickerRows(db) };
        expect(renameContext(db, ["Atreides", "Arrakis"], "Dune", 200)).toBeNull();
        expect(readRemembered(db)).toEqual(before.remembered);
        expect(readRemembered(db).preview).toBe(preview);
        expect(pickerRows(db)).toEqual(before.rows);
      });
    }
  }

  test("a store in which the picker has remembered nothing gets no row", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Atreides", "Arrakis"], 100);
    expect(renameContext(db, ["Atreides", "Arrakis"], "Dune", 200)).toBeNull();
    expect(pickerRows(db)).toEqual([]);
  });
});

describe("Scenario: A rename that changes nothing leaves the remembered scope alone", () => {
  const db = freshStore();
  adopt(db, QUOTAS, ["Atreides", "Arrakis"], 100);
  adopt(db, CALADAN, ["Atreides", "Caladan"], 100);
  remember(db, { scope: ["Atreides", "Arrakis"] });
  const before = pickerRows(db);

  test("a refused rename, to a context key that is taken", () => {
    expect(renameContext(db, ["Atreides", "Arrakis"], "Caladan", 200)?.refused).toBe("taken");
    expect(pickerRows(db)).toEqual(before);
  });

  test("a refused rename, of a context that is missing", () => {
    expect(renameContext(db, ["Atreides", "Giedi"], "Dune", 200)?.refused).toBe("missing");
    expect(pickerRows(db)).toEqual(before);
  });

  test("a rename to the context key the context has", () => {
    expect(renameContext(db, ["Atreides", "Arrakis"], "Arrakis", 200)).toBeNull();
    expect(pickerRows(db)).toEqual(before);
    expect(before).toEqual([{ key: "scope", value: '["Atreides","Arrakis"]' }]);
  });
});

describe("the rename and the rewrite of the remembered scope are saved together", () => {
  test("a transaction around the rename that fails undoes both", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Atreides", "Arrakis"], 100);
    remember(db, { scope: ["Atreides", "Arrakis"] });
    const before = { rows: dump(db), picker: pickerRows(db) };
    expect(() =>
      db.transaction(() => {
        renameContext(db, ["Atreides", "Arrakis"], "Dune", 200);
        expect(readRemembered(db).scope).toEqual(["Atreides", "Dune"]);
        throw new Error("spice blow");
      })(),
    ).toThrow("spice blow");
    expect(dump(db)).toEqual(before.rows);
    expect(pickerRows(db)).toEqual(before.picker);
  });
});

describe.skipIf(!hasTmux)("tms context rename", () => {
  let server: Server;

  beforeAll(() => {
    server = startServer("context-rename");
    for (const name of ["impl-quotas", "review-quotas", "impl-sietch", "impl-caladan", "impl-giedi"]) {
      server.tmux("new-session", "-d", "-s", name);
    }
  });
  afterAll(() => server.kill());

  const storeOf = (stateHome: string) => join(stateHome, "tms", "tms.db");
  const ok = async (ran: Promise<{ exitCode: number; stderr: string }>) => {
    const { exitCode, stderr } = await ran;
    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
  };
  const listed = async (tms: Cli) => (await tms("context", "list")).stdout;
  const payload = (agentId: string) =>
    JSON.stringify({ v: 1, mod: "0.1.0", session_id: agentId, config_dir: "/home/paul/.claude", cwd: "/home/paul/sietch" });
  /** A `tms` from inside `name`, sharing the state and config of `admin`. */
  const from = (name: string, admin: Cli) =>
    cli(server, { session: name, env: { XDG_STATE_HOME: admin.stateHome, TMS_CONFIG_PATH: admin.configPath } });

  /** "Atreides / Arrakis" with a title, two members, "Sietch" inside it with one, and context history. */
  async function arrakis(): Promise<Cli> {
    const tms = cli(server);
    await ok(tms("context", "adopt", "Atreides / Arrakis", "--session", "impl-quotas"));
    await ok(tms("context", "adopt", "Atreides / Arrakis", "--session", "review-quotas"));
    await ok(tms("context", "adopt", "Atreides / Arrakis / Sietch", "--session", "impl-sietch"));
    await ok(tms("context", "title", "Atreides / Arrakis", "Spice quotas"));
    await ok(from("impl-quotas", tms).withStdin(payload(AGENT_A), "agent", "start"));
    await ok(from("impl-sietch", tms).withStdin(payload(AGENT_B), "agent", "start"));
    return tms;
  }

  describe("Scenario: I change a context key and everything inside stays", () => {
    test('the list shows "Atreides / Dune" with the same title and members and "Sietch" inside it, and the history is under the new path', async () => {
      const tms = await arrakis();
      const before = {
        list: await listed(tms),
        history: (await tms("context", "history", "Atreides / Arrakis")).stdout,
        json: (await tms("context", "history", "Atreides / Arrakis", "--json")).stdout,
      };
      expect(before.list).toBe(
        [
          "Atreides",
          "  Arrakis — Spice quotas",
          "    - impl-quotas",
          "    - review-quotas",
          "    Sietch",
          "      - impl-sietch",
          "",
        ].join("\n"),
      );
      expect(before.history).toContain(AGENT_A);
      expect(before.history).toContain(AGENT_B);

      expect(await tms("context", "rename", "Atreides / Arrakis", "Dune")).toEqual({ exitCode: 0, stdout: "", stderr: "" });

      expect(await listed(tms)).toBe(before.list.replace("Arrakis", "Dune"));
      // What the history showed, with the context key in each path and nothing else changed.
      const after = await tms("context", "history", "Atreides / Dune");
      expect(after.exitCode).toBe(0);
      expect(after.stdout).toBe(before.history.replaceAll("Atreides / Arrakis", "Atreides / Dune"));
      const entries = (text: string) => (JSON.parse(text) as { entries: HistoryEntry[] }).entries;
      expect(entries((await tms("context", "history", "Atreides / Dune", "--json")).stdout)).toEqual(
        entries(before.json).map((entry) => ({ ...entry, context: ["Atreides", "Dune", ...entry.context.slice(2)] })),
      );
      expect(await tms("context", "history", "Atreides / Arrakis")).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: 'tms: no context "Atreides / Arrakis"\n',
      });
    });
  });

  /** "Atreides / Giedi", archived: `agentId` ran in a session that was a member and was then released. */
  async function archivedGiedi(tms: Cli, agentId: string) {
    await ok(tms("context", "adopt", "Atreides / Giedi", "--session", "impl-giedi"));
    await ok(from("impl-giedi", tms).withStdin(payload(agentId), "agent", "start"));
    await ok(tms("context", "release", "--session", "impl-giedi"));
  }
  const GIEDI_REFUSED = {
    exitCode: 1,
    stdout: "",
    stderr: 'tms: "Atreides / Giedi" already exists, archived; --replace-archived clears it\n',
  };

  describe("Scenario: The new context key is taken", () => {
    let tms: Cli;
    let before: { list: string; history: string };
    beforeAll(async () => {
      tms = await arrakis();
      await ok(tms("context", "adopt", "Atreides / Caladan", "--session", "impl-caladan"));
      await archivedGiedi(tms, AGENT_C);
      before = { list: await listed(tms), history: (await tms("context", "history", "Atreides / Arrakis")).stdout };
    });

    test('"Atreides" holds "Arrakis", a "Caladan" that is shown and an archived "Giedi" with context history', async () => {
      expect(before.list).toBe(
        [
          "Atreides",
          "  Arrakis — Spice quotas",
          "    - impl-quotas",
          "    - review-quotas",
          "    Sietch",
          "      - impl-sietch",
          "  Caladan",
          "    - impl-caladan",
          "  Giedi (archived)",
          "",
        ].join("\n"),
      );
      expect(before.history).toContain(AGENT_A);
      expect(before.history).toContain(AGENT_B);
      expect(before.history).not.toContain(AGENT_C);
      expect((await tms("context", "history", "Atreides / Giedi")).stdout).toContain(AGENT_C);
    });

    test('a rename to "Caladan" is refused, also with --replace-archived', async () => {
      const refused = { exitCode: 1, stdout: "", stderr: 'tms: "Atreides / Caladan" already exists\n' };
      expect(await tms("context", "rename", "Atreides / Arrakis", "Caladan")).toEqual(refused);
      expect(await tms("context", "rename", "Atreides / Arrakis", "Caladan", "--replace-archived")).toEqual(refused);
      expect(await listed(tms)).toBe(before.list);
    });

    test('a rename to "Giedi" is refused, and the archived "Giedi" keeps its context history', async () => {
      expect(await tms("context", "rename", "Atreides / Arrakis", "Giedi")).toEqual(GIEDI_REFUSED);
      expect(await listed(tms)).toBe(before.list);
      expect((await tms("context", "history", "Atreides / Giedi")).stdout).toContain(AGENT_C);
    });

    test('with --replace-archived it is renamed and the archived "Giedi" is cleared', async () => {
      expect(await tms("context", "rename", "Atreides / Arrakis", "Giedi", "--replace-archived")).toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "",
      });
      expect(await listed(tms)).toBe(
        [
          "Atreides",
          "  Caladan",
          "    - impl-caladan",
          "  Giedi — Spice quotas",
          "    - impl-quotas",
          "    - review-quotas",
          "    Sietch",
          "      - impl-sietch",
          "",
        ].join("\n"),
      );
      // The history of the renamed context under its new path, and none of the cleared one.
      const after = await tms("context", "history", "Atreides / Giedi");
      expect(after.exitCode).toBe(0);
      expect(after.stdout).toBe(before.history.replaceAll("Atreides / Arrakis", "Atreides / Giedi"));
      expect(after.stdout).not.toContain(AGENT_C);
      expect(await tms("context", "history", "Atreides / Arrakis")).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: 'tms: no context "Atreides / Arrakis"\n',
      });
    });
  });

  describe("Scenario: The command takes the flag and no other", () => {
    test("without the flag it exits 1 and stderr names --replace-archived", async () => {
      const tms = cli(server);
      await ok(tms("context", "adopt", "Atreides / Arrakis", "--session", "impl-quotas"));
      await archivedGiedi(tms, AGENT_C);
      const before = await listed(tms);
      expect(await tms("context", "rename", "Atreides / Arrakis", "Giedi")).toEqual(GIEDI_REFUSED);
      expect(await listed(tms)).toBe(before);
    });

    test("with the flag before the path and no store, it exits 1 naming the path, and creates no store", async () => {
      const fresh = cli(server);
      const missing = { exitCode: 1, stdout: "", stderr: 'tms: no context "Atreides / Arrakis"\n' };
      expect(await fresh("context", "rename", "--replace-archived", "Atreides / Arrakis", "Giedi")).toEqual(missing);
      expect(await fresh("context", "rename", "Atreides / Arrakis", "Giedi", "--replace-archived")).toEqual(missing);
      expect(existsSync(storeOf(fresh.stateHome))).toBe(false);
    });

    test("with the flag and --json it prints the usage, which names the flag, and exits 2", async () => {
      const tms = cli(server);
      await ok(tms("context", "adopt", "Atreides / Arrakis", "--session", "impl-quotas"));
      await archivedGiedi(tms, AGENT_C);
      const before = await listed(tms);
      const ran = await tms("context", "rename", "Atreides / Arrakis", "Giedi", "--replace-archived", "--json");
      expect({ exitCode: ran.exitCode, stdout: ran.stdout }).toEqual({ exitCode: 2, stdout: "" });
      expect(ran.stderr).toContain('tms context rename "<path>" "<new context key>" [--replace-archived]');
      expect(await listed(tms)).toBe(before);
    });

    test("the flag may stand anywhere after rename, and given twice it is still one flag", async () => {
      for (const args of [
        ["--replace-archived", "Atreides / Arrakis", "Giedi"],
        ["Atreides / Arrakis", "--replace-archived", "Giedi"],
        ["--replace-archived", "Atreides / Arrakis", "Giedi", "--replace-archived"],
      ]) {
        const tms = cli(server);
        await ok(tms("context", "adopt", "Atreides / Arrakis", "--session", "impl-quotas"));
        await archivedGiedi(tms, AGENT_C);
        expect({ args, ...(await tms("context", "rename", ...args)) }).toEqual({ args, exitCode: 0, stdout: "", stderr: "" });
        expect(await listed(tms)).toBe(["Atreides", "  Giedi", "    - impl-quotas", ""].join("\n"));
      }
    });

    test("with the flag and nothing in the way, it is a plain rename", async () => {
      const tms = cli(server);
      await ok(tms("context", "adopt", "Atreides / Arrakis", "--session", "impl-quotas"));
      await ok(tms("context", "rename", "Atreides / Arrakis", "Dune", "--replace-archived"));
      expect(await listed(tms)).toBe(["Atreides", "  Dune", "    - impl-quotas", ""].join("\n"));
    });
  });

  describe("Scenario: I rename a context to the context key it has", () => {
    test("it exits 0, prints nothing, and the list is as it was", async () => {
      const tms = await arrakis();
      const before = await listed(tms);
      expect(await tms("context", "rename", "Atreides / Arrakis", "Arrakis")).toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "",
      });
      expect(await tms("context", "rename", "Atreides/Arrakis", "  Arrakis ")).toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "",
      });
      expect(await listed(tms)).toBe(before);
    });
  });

  describe("Scenario: The command refuses before it changes anything", () => {
    let tms: Cli;
    beforeAll(async () => {
      tms = cli(server);
      await ok(tms("context", "adopt", "Atreides / Arrakis", "--session", "impl-quotas"));
      await ok(tms("context", "adopt", "Atreides / Caladan", "--session", "impl-caladan"));
    });

    test("with one argument, with three, with --json, --session or a flag it does not take, it prints the usage and exits 2", async () => {
      const fresh = cli(server);
      const before = await listed(tms);
      for (const args of [
        [],
        ["Atreides / Arrakis"],
        ["Atreides / Arrakis", "Dune", "Kaitain"],
        ["Atreides / Arrakis", "Dune", "--json"],
        ["Atreides / Arrakis", "--json"],
        ["Atreides / Arrakis", "Dune", "--session", "impl-quotas"],
        ["Atreides / Arrakis", "Dune", "--session"],
        ["Atreides / Arrakis", "Dune", "--top"],
        ["Atreides / Arrakis", "Dune", "--replace-archived", "--json"],
        ["--json", "--replace-archived", "Atreides / Arrakis", "Dune"],
        ["Atreides / Arrakis", "Dune", "--replace-archived", "--session", "impl-quotas"],
        ["Atreides / Arrakis", "Dune", "--replace-archived", "--top"],
        ["Atreides / Arrakis", "Dune", "--replace-archived=yes"],
        ["Atreides / Arrakis", "Dune", "--replace"],
        ["Atreides / Arrakis", "--replace-archived"],
        ["Atreides / Arrakis", "Dune", "Kaitain", "--replace-archived"],
      ]) {
        for (const run of [tms, fresh]) {
          const ran = await run("context", "rename", ...args);
          expect({ args, exitCode: ran.exitCode, stdout: ran.stdout }).toEqual({ args, exitCode: 2, stdout: "" });
          expect(ran.stderr).toContain('tms context rename "<path>" "<new context key>"');
        }
      }
      expect(await listed(tms)).toBe(before);
      expect(existsSync(storeOf(fresh.stateHome))).toBe(false);
    });

    test("a new context key that is not one context key exits 1 with one line, before anything is read", async () => {
      const fresh = cli(server);
      const before = await listed(tms);
      for (const [contextKey, stderr] of [
        ["A / B", 'tms: invalid context key "A / B": it contains "/"\n'],
        ["", 'tms: invalid context key "": it is empty\n'],
        ["  ", 'tms: invalid context key "  ": it is empty\n'],
        ["--top", 'tms: invalid context key "--top": it starts with "--"\n'],
        ["Du\nne", 'tms: invalid context key "Du\\u{a}ne": it contains a control or invisible character\n'],
      ] as const) {
        for (const run of [tms, fresh]) {
          expect({ contextKey, ...(await run("context", "rename", "Atreides / Arrakis", contextKey)) }).toEqual({
            contextKey,
            exitCode: 1,
            stdout: "",
            stderr,
          });
        }
      }
      expect(await tms("context", "rename", "Atreides / / Arrakis", "Dune")).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: 'tms: invalid path "Atreides / / Arrakis": context key 2 is empty\n',
      });
      expect(await listed(tms)).toBe(before);
      expect(existsSync(storeOf(fresh.stateHome))).toBe(false);
    });

    test("a path that does not exist exits 1 naming it, and creates nothing", async () => {
      const before = await listed(tms);
      expect(await tms("context", "rename", "Atreides / Kaitain", "Dune")).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: 'tms: no context "Atreides / Kaitain"\n',
      });
      expect(await listed(tms)).toBe(before);
    });

    test("with no store, it exits 1 naming the path, and creates no store", async () => {
      const fresh = cli(server);
      expect(await fresh("context", "rename", "Atreides / Arrakis", "Dune")).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: 'tms: no context "Atreides / Arrakis"\n',
      });
      expect(existsSync(storeOf(fresh.stateHome))).toBe(false);
    });

    test('a context key that is taken exits 1 with \'"Atreides / Caladan" already exists\', and the list is as it was', async () => {
      const before = await listed(tms);
      expect(before).toBe(["Atreides", "  Arrakis", "    - impl-quotas", "  Caladan", "    - impl-caladan", ""].join("\n"));
      expect(await tms("context", "rename", "Atreides / Arrakis", "Caladan")).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: 'tms: "Atreides / Caladan" already exists\n',
      });
      expect(await listed(tms)).toBe(before);
    });

    test("a refusal leaves the store as it was, the membership of a session that has ended included", async () => {
      const ENDED = "66666666-6666-4666-8666-666666666666";
      const members = () => {
        const db = openStore({ XDG_STATE_HOME: tms.stateHome });
        try {
          return readContexts(db).members.map((row) => row.tmsId);
        } finally {
          db.close();
        }
      };
      const db = openStore({ XDG_STATE_HOME: tms.stateHome });
      try {
        adopt(db, ENDED, ["Atreides", "Arrakis"], 100);
      } finally {
        db.close();
      }
      for (const args of [
        ["Atreides / Kaitain", "Dune"],
        ["Atreides / Arrakis", "Caladan"],
      ]) {
        expect({ args, exitCode: (await tms("context", "rename", ...args)).exitCode }).toEqual({ args, exitCode: 1 });
        expect({ args, members: members() }).toEqual({ args, members: expect.arrayContaining([ENDED]) });
      }
      // The next command that is not refused drops it.
      await ok(tms("context", "rename", "Atreides / Arrakis", "Arrakis"));
      expect(members()).not.toContain(ENDED);
    });
  });
});
