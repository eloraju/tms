import type { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renameContextKey, retitleContext } from "../src/context-edit";
import { type Deps, Refused } from "../src/context-session";
import { contextTree, renderTree } from "../src/contexts";
import type { SessionRow } from "../src/session-id";
import { openStore } from "../src/store";
import { adopt, readContexts, release } from "../src/store/contexts";

const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});
/** A path for a store of the test's own. Nothing is there until something creates it. */
const storeFile = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "tms-context-edit-"));
  scratchDirs.push(dir);
  return join(dir, "tms.db");
};

const QUOTAS: SessionRow = { id: "$1", name: "impl-quotas", tmsId: "11111111-1111-4111-8111-111111111111" };
const HOMEWORLD: SessionRow = { id: "$2", name: "plan-homeworld", tmsId: "22222222-2222-4222-8222-222222222222" };
/** The session id of a session that is no longer live. */
const ENDED = "33333333-3333-4333-8333-333333333333";

/**
 * tmux functions of the test's own: `live` are the live sessions, and a session that is not among
 * them has ended. Inside tmux, so that an empty list of live sessions is known to be empty. The
 * functions that only adopt and release use throw: an edit of a context reads the live sessions only.
 */
function fake(path: string, live: readonly SessionRow[]): Deps {
  const unused = (name: string) => async () => {
    throw new Error(`${name} is not for an edit of a context`);
  };
  return {
    env: { TMUX: "/tmp/tmux-test/default,1,0", TMS_STATE_PATH: path },
    tmux: {
      ensureTmsId: unused("ensureTmsId"),
      tmsIdOf: unused("tmsIdOf"),
      runningAgentSessionsIn: unused("runningAgentSessionsIn"),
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
const rendered = (path: string, live: readonly SessionRow[]) =>
  inStore(path, (db) => {
    const rows = readContexts(db);
    return renderTree(contextTree(rows.contexts, rows.members, new Map(live.map((row) => [row.tmsId, row]))));
  });
const titleOf = (path: string, contextKey: string) =>
  inStore(path, (db) => readContexts(db).contexts.find((row) => row.contextKey === contextKey))?.title;
const memberOf = (path: string, tmsId: string) =>
  inStore(path, (db) =>
    db
      .query<{ contextKey: string }, [string]>(
        "SELECT c.context_key AS contextKey FROM members m JOIN contexts c ON c.id = m.context_id WHERE m.tms_id = ?",
      )
      .get(tmsId),
  )?.contextKey;
/** Every row of the contexts and of the members, whole, to compare before and after. */
const rows = (path: string) =>
  inStore(path, (db) => ({
    contexts: db.query("SELECT * FROM contexts ORDER BY id").all(),
    members: db.query("SELECT * FROM members ORDER BY tms_id").all(),
  }));

/** "Atreides" holds "Arrakis" and "Caladan", each with a live member. */
const atreides = (path: string) =>
  inStore(path, (db) => {
    adopt(db, QUOTAS.tmsId, ["Atreides", "Arrakis"], 100);
    adopt(db, HOMEWORLD.tmsId, ["Atreides", "Caladan"], 100);
  });
const LIVE = [QUOTAS, HOMEWORLD];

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

describe("Scenario: A title is changed through the function", () => {
  test("the store holds the title, and then none, and the ended member row is gone", async () => {
    const path = storeFile();
    inStore(path, (db) => {
      adopt(db, QUOTAS.tmsId, ["Atreides", "Arrakis"], 100);
      adopt(db, ENDED, ["Atreides", "Arrakis"], 100);
    });
    const deps = fake(path, [QUOTAS]);

    await retitleContext(["Atreides", "Arrakis"], "Spice quotas", deps);
    expect(titleOf(path, "Arrakis")).toBe("Spice quotas");
    expect(memberOf(path, ENDED)).toBeUndefined();
    expect(memberOf(path, QUOTAS.tmsId)).toBe("Arrakis");

    await retitleContext(["Atreides", "Arrakis"], null, deps);
    expect(titleOf(path, "Arrakis")).toBeNull();
  });

  test("a context that is not there throws Refused, and the ended member row is still there", async () => {
    const path = storeFile();
    inStore(path, (db) => {
      adopt(db, QUOTAS.tmsId, ["Atreides", "Arrakis"], 100);
      adopt(db, ENDED, ["Atreides", "Arrakis"], 100);
    });
    const before = rows(path);
    const error = await retitleContext(["Atreides", "Giedi"], "Spice quotas", fake(path, [QUOTAS])).catch((e) => e);
    expect(error).toBeInstanceOf(Refused);
    expect(error.message).toBe('no context "Atreides / Giedi"');
    expect(rows(path)).toEqual(before);
  });
});

describe("Scenario: A context key is changed through the function, and a refusal is returned", () => {
  test('it returns null and the store holds "Atreides / Dune", then the refusal "taken" and no row has changed', async () => {
    const path = storeFile();
    atreides(path);
    const deps = fake(path, LIVE);

    expect(await renameContextKey(["Atreides", "Arrakis"], "Dune", undefined, deps)).toBeNull();
    expect(rendered(path, LIVE)).toBe("Atreides\n  Caladan\n    - plan-homeworld\n  Dune\n    - impl-quotas\n");

    const before = rows(path);
    expect(await renameContextKey(["Atreides", "Dune"], "Caladan", undefined, deps)).toEqual({
      refused: "taken",
      message: '"Atreides / Caladan" already exists',
    });
    expect(rows(path)).toEqual(before);
  });

  test("a rename that goes through drops the member row of a session that has ended", async () => {
    const path = storeFile();
    atreides(path);
    inStore(path, (db) => adopt(db, ENDED, ["Atreides", "Arrakis"], 100));
    expect(await renameContextKey(["Atreides", "Arrakis"], "Dune", {}, fake(path, LIVE))).toBeNull();
    expect(memberOf(path, ENDED)).toBeUndefined();
    expect(memberOf(path, QUOTAS.tmsId)).toBe("Dune");
  });

  test('an archived context in the way is the refusal "taken-archived", and is cleared with replaceArchived', async () => {
    const path = storeFile();
    atreides(path);
    // A context with no member is archived.
    inStore(path, (db) => {
      adopt(db, ENDED, ["Atreides", "Giedi"], 100);
      release(db, ENDED, 100);
    });
    const deps = fake(path, LIVE);
    const before = rows(path);
    expect(await renameContextKey(["Atreides", "Arrakis"], "Giedi", undefined, deps)).toEqual({
      refused: "taken-archived",
      message: '"Atreides / Giedi" already exists, archived; --replace-archived clears it',
    });
    expect(rows(path)).toEqual(before);

    expect(await renameContextKey(["Atreides", "Arrakis"], "Giedi", { replaceArchived: true }, deps)).toBeNull();
    expect(rendered(path, LIVE)).toBe("Atreides\n  Caladan\n    - plan-homeworld\n  Giedi\n    - impl-quotas\n");
  });

  test('a context that is not there is the refusal "missing"', async () => {
    const path = storeFile();
    atreides(path);
    expect(await renameContextKey(["Atreides", "Giedi"], "Dune", undefined, fake(path, LIVE))).toEqual({
      refused: "missing",
      message: 'no context "Atreides / Giedi"',
    });
  });
});

describe("Scenario: A refusal keeps the membership of a session that has ended", () => {
  test('it returns the refusal "taken" and the ended member row is still there', async () => {
    const path = storeFile();
    atreides(path);
    inStore(path, (db) => adopt(db, ENDED, ["Atreides", "Arrakis"], 100));
    const before = rows(path);
    const refusal = await renameContextKey(["Atreides", "Arrakis"], "Caladan", undefined, fake(path, LIVE));
    expect(refusal?.refused).toBe("taken");
    expect(memberOf(path, ENDED)).toBe("Arrakis");
    expect(rows(path)).toEqual(before);
  });
});

describe("Scenario: A problem is thrown or returned, never printed", () => {
  let terminal: ReturnType<typeof watchTerminal>;
  beforeEach(() => {
    terminal = watchTerminal();
  });
  afterEach(() => terminal.restore());

  test("with no store, retitleContext throws Refused and renameContextKey returns the refusal \"missing\"", async () => {
    const path = storeFile();
    const deps = fake(path, LIVE);
    const error = await retitleContext(["Atreides", "Arrakis"], "Spice quotas", deps).catch((e) => e);
    const refusal = await renameContextKey(["Atreides", "Arrakis"], "Dune", undefined, deps);
    const used = terminal.used();
    terminal.restore();
    expect(error).toBeInstanceOf(Refused);
    expect(error.message).toBe('no context "Atreides / Arrakis"');
    expect(refusal).toEqual({ refused: "missing", message: 'no context "Atreides / Arrakis"' });
    expect(existsSync(path)).toBe(false);
    // The process is still running, since this line runs, and nothing asked it to end or to print.
    expect(used).toBe(0);
  });

  test("a refusal of the store is thrown or returned without a word to the terminal", async () => {
    const path = storeFile();
    atreides(path);
    const deps = fake(path, LIVE);
    const error = await retitleContext(["Harkonnen"], "Spice quotas", deps).catch((e) => e);
    const refusal = await renameContextKey(["Atreides", "Arrakis"], "Caladan", undefined, deps);
    const used = terminal.used();
    terminal.restore();
    expect(error).toBeInstanceOf(Refused);
    expect(refusal?.refused).toBe("taken");
    expect(used).toBe(0);
  });

  test("live sessions that cannot be read throw Refused from both, and the store is as it was", async () => {
    const path = storeFile();
    atreides(path);
    const deps = fake(path, LIVE);
    deps.tmux.liveSessionsByTmsId = async () => {
      throw new Error('two sessions share the session id "x": "a" and "b"');
    };
    const before = rows(path);
    const retitled = await retitleContext(["Atreides", "Arrakis"], "Spice quotas", deps).catch((e) => e);
    const renamed = await renameContextKey(["Atreides", "Arrakis"], "Dune", undefined, deps).catch((e) => e);
    const used = terminal.used();
    terminal.restore();
    for (const error of [retitled, renamed]) {
      expect(error).toBeInstanceOf(Refused);
      expect(error.message).toBe('two sessions share the session id "x": "a" and "b"');
    }
    expect(rows(path)).toEqual(before);
    expect(used).toBe(0);
  });
});
