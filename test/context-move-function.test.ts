import type { Database } from "bun:sqlite";
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MoveRefused, moveContextTo } from "../src/context-move";
import { type Deps, Refused } from "../src/context-session";
import { contextTree, renderTree } from "../src/contexts";
import type { SessionRow } from "../src/session-id";
import { openStore } from "../src/store";
import { adopt, readContexts, release, setTitle } from "../src/store/contexts";

const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});
/** A path for a store of the test's own. Nothing is there until something creates it. */
const storeFile = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "tms-context-move-"));
  scratchDirs.push(dir);
  return join(dir, "tms.db");
};

const QUOTAS: SessionRow = { id: "$1", name: "impl-quotas", tmsId: "11111111-1111-4111-8111-111111111111" };
const LEDGER: SessionRow = { id: "$2", name: "impl-ledger", tmsId: "22222222-2222-4222-8222-222222222222" };
const DUKE: SessionRow = { id: "$3", name: "plan-duke", tmsId: "44444444-4444-4444-8444-444444444444" };
/** The session id of a session that is no longer live. */
const ENDED = "33333333-3333-4333-8333-333333333333";
const LIVE = [QUOTAS, LEDGER, DUKE];
/** A move that clears nothing. */
const PLAIN = { replaceArchived: false };

/**
 * tmux functions of the test's own, inside tmux: `live` are the live sessions, and a session that
 * is not among them has ended. Moving a context reads the live sessions and nothing else.
 */
function fake(path: string, live: readonly SessionRow[] = LIVE): Deps {
  const unused = async (): Promise<never> => {
    throw new Error("moving a context does not ask tmux for this");
  };
  return {
    env: { TMUX: "/tmp/tmux-test/default,1,0", TMS_STATE_PATH: path },
    tmux: {
      ensureTmsId: unused,
      tmsIdOf: unused,
      runningAgentSessionsIn: unused,
      liveSessionsByTmsId: async () => new Map(live.map((row) => [row.tmsId, row])),
    },
  };
}

const inStore = <T>(path: string, read: (db: Database) => T): T => {
  const db = openStore({ TMS_STATE_PATH: path });
  try {
    return read(db);
  } finally {
    db.close();
  }
};
const rendered = (path: string, live: readonly SessionRow[] = LIVE) =>
  inStore(path, (db) => {
    const rows = readContexts(db);
    return renderTree(contextTree(rows.contexts, rows.members, new Map(live.map((row) => [row.tmsId, row]))));
  });
const isMember = (path: string, tmsId: string) =>
  inStore(path, (db) => db.query("SELECT 1 FROM members WHERE tms_id = ?").get(tmsId) !== null);
/** Every row of every table of the store, for comparing the store before and after. */
const everything = (path: string) =>
  inStore(path, (db) => {
    const tables = db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all();
    // Sorted as text, since a table without a rowid has no order of its own to ask for.
    const rows = (name: string) => db.query(`SELECT * FROM "${name}"`).all().map((row) => JSON.stringify(row)).sort();
    return JSON.stringify(tables.map(({ name }) => [name, rows(name)]));
  });

/** "Spice quotas" at the top level, with a title, a member and a context inside it, and an ended member elsewhere. */
function spiceQuotas(path: string) {
  inStore(path, (db) => {
    adopt(db, QUOTAS.tmsId, ["Spice quotas"], 100);
    adopt(db, LEDGER.tmsId, ["Spice quotas", "Ledger"], 100);
    setTitle(db, ["Spice quotas"], "Quotas of the Guild", 100);
    adopt(db, ENDED, ["Harkonnen"], 100);
  });
}

/** Everything a command would use to print or to end the process, watched for one test. */
function watchTerminal() {
  const spies = [
    spyOn(process, "exit").mockImplementation((() => undefined) as never),
    spyOn(console, "log").mockImplementation(() => undefined),
    spyOn(console, "error").mockImplementation(() => undefined),
    spyOn(process.stdout, "write").mockImplementation(() => true),
    spyOn(process.stderr, "write").mockImplementation(() => true),
  ];
  return {
    used: () => spies.reduce((n, spy) => n + spy.mock.calls.length, 0),
    restore: () => spies.forEach((spy) => spy.mockRestore()),
  };
}

describe("Scenario: Moving through the function does what the command does", () => {
  test('"Spice quotas" is inside "Atreides / Arrakis" with its member, its title and the context inside it', async () => {
    const path = storeFile();
    spiceQuotas(path);
    await moveContextTo(["Spice quotas"], ["Atreides", "Arrakis"], PLAIN, fake(path));
    expect(rendered(path)).toBe(
      [
        "Atreides",
        "  Arrakis",
        "    Spice quotas — Quotas of the Guild",
        "      - impl-quotas",
        "      Ledger",
        "        - impl-ledger",
        // Its only member had ended, and that membership was dropped with the move.
        "Harkonnen (archived)",
        "",
      ].join("\n"),
    );
  });

  test("the membership of a session that is no longer live is gone from the store", async () => {
    const path = storeFile();
    spiceQuotas(path);
    expect(isMember(path, ENDED)).toBe(true);
    await moveContextTo(["Spice quotas"], ["Atreides", "Arrakis"], PLAIN, fake(path));
    expect(isMember(path, ENDED)).toBe(false);
  });

  test("null as the destination moves the context to the top level", async () => {
    const path = storeFile();
    inStore(path, (db) => {
      adopt(db, DUKE.tmsId, ["Atreides"], 100);
      adopt(db, QUOTAS.tmsId, ["Atreides", "Spice quotas"], 100);
    });
    await moveContextTo(["Atreides", "Spice quotas"], null, PLAIN, fake(path));
    expect(rendered(path)).toBe("Atreides\n  - plan-duke\nSpice quotas\n  - impl-quotas\n");
  });
});

describe("Scenario: A refusal is thrown, not printed", () => {
  test('a context key that is taken throws Refused with the store\'s message, and the store is as it was', async () => {
    const path = storeFile();
    spiceQuotas(path);
    inStore(path, (db) => adopt(db, DUKE.tmsId, ["Atreides", "Spice quotas"], 100));
    const before = everything(path);
    const terminal = watchTerminal();
    const error = await moveContextTo(["Spice quotas"], ["Atreides"], PLAIN, fake(path)).catch((e) => e);
    const used = terminal.used();
    terminal.restore();
    expect(error).toBeInstanceOf(Refused);
    expect(error.message).toBe('"Atreides / Spice quotas" already exists');
    expect(error).toBeInstanceOf(MoveRefused);
    expect(error.refused).toBe("taken");
    // The drop of the ended membership is rolled back with the move.
    expect(everything(path)).toBe(before);
    expect(isMember(path, ENDED)).toBe(true);
    // The process is still running, since this line runs, and nothing asked it to end or to print.
    expect(used).toBe(0);
  });

  test("a context that is not in the store throws Refused with the store's message", async () => {
    const path = storeFile();
    spiceQuotas(path);
    const before = everything(path);
    const error = await moveContextTo(["Caladan"], null, PLAIN, fake(path)).catch((e) => e);
    expect(error).toBeInstanceOf(Refused);
    expect(error.message).toBe('no context "Caladan"');
    expect(error.refused).toBe("missing");
    expect(everything(path)).toBe(before);
  });
});

describe("An archived context in the way", () => {
  /** "Spice quotas" as above, and an "Atreides / Spice quotas" whose only member was released. */
  function archivedInTheWay(path: string) {
    spiceQuotas(path);
    inStore(path, (db) => {
      adopt(db, DUKE.tmsId, ["Atreides", "Spice quotas"], 100);
      release(db, DUKE.tmsId, 100);
    });
  }

  test("without replaceArchived it throws MoveRefused that says which refusal it was, and the store is as it was", async () => {
    const path = storeFile();
    archivedInTheWay(path);
    const before = everything(path);
    const error = await moveContextTo(["Spice quotas"], ["Atreides"], PLAIN, fake(path)).catch((e) => e);
    expect(error).toBeInstanceOf(MoveRefused);
    expect(error).toBeInstanceOf(Refused);
    expect(error.refused).toBe("taken-archived");
    expect(error.message).toBe('"Atreides / Spice quotas" already exists, archived; --replace-archived clears it');
    expect(everything(path)).toBe(before);
  });

  test("with replaceArchived the archived context is cleared and the move is made", async () => {
    const path = storeFile();
    archivedInTheWay(path);
    const terminal = watchTerminal();
    await moveContextTo(["Spice quotas"], ["Atreides"], { replaceArchived: true }, fake(path));
    const used = terminal.used();
    terminal.restore();
    expect(used).toBe(0);
    expect(rendered(path)).toBe(
      [
        "Atreides",
        "  Spice quotas — Quotas of the Guild",
        "    - impl-quotas",
        "    Ledger",
        "      - impl-ledger",
        "Harkonnen (archived)",
        "",
      ].join("\n"),
    );
  });
});

describe("Scenario: A missing store stays missing", () => {
  test("it throws Refused with the message of a missing context, and there is still no store", async () => {
    const path = storeFile();
    const terminal = watchTerminal();
    const error = await moveContextTo(["Spice quotas"], null, PLAIN, fake(path)).catch((e) => e);
    const used = terminal.used();
    terminal.restore();
    expect(error).toBeInstanceOf(Refused);
    expect(error.message).toBe('no context "Spice quotas"');
    expect(existsSync(path)).toBe(false);
    expect(used).toBe(0);
  });

  test("the path in the message is joined as the command joins it", async () => {
    const error = await moveContextTo(["Atreides", "Spice quotas"], null, PLAIN, fake(storeFile())).catch((e) => e);
    expect(error.message).toBe('no context "Atreides / Spice quotas"');
  });
});
