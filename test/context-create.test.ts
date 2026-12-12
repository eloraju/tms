import type { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contextTree, renderTree } from "../src/contexts";
import type { SessionRow } from "../src/session-id";
import { openStore } from "../src/store";
import { adopt, createContext, readContexts, release, setTitle } from "../src/store/contexts";
import { type AgentSessionRunning, type AgentSessionSeen, readHistory, recordActive } from "../src/store/history";

const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});
const freshStore = (): Database => {
  const dir = mkdtempSync(join(tmpdir(), "tms-create-"));
  scratchDirs.push(dir);
  return openStore({ TMS_STATE_PATH: join(dir, "tms.db") });
};

const QUOTAS = "11111111-1111-4111-8111-111111111111";
const CALADAN = "22222222-2222-4222-8222-222222222222";
const HARKONNEN = "33333333-3333-4333-8333-333333333333";
const AGENT_A = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const AGENT_B = "8d0f7780-8536-41ef-a55c-f18ad2a01bf8";
const AGENT_C = "9e1a8891-9647-42f0-b66d-a29be3b12c09";

const running = (agentId: string, sessionName: string): AgentSessionRunning => ({
  agentId,
  sessionName,
  directory: "/home/paul/sietch",
  configDir: "/home/paul/.claude",
});
const seen = (tmsId: string, agentId: string): AgentSessionSeen => ({ ...running(agentId, "giedi-notes"), tmsId });

/** Every row of every table, to compare a store before and after. */
const dump = (db: Database) =>
  Object.fromEntries(
    ["contexts", "members", "agent_sessions", "context_history", "picker"].map((table) => [
      table,
      db.query(`SELECT * FROM ${table} ORDER BY 1, 2`).all(),
    ]),
  );
/** The tree as `tms context list` prints it, with members shown by the start of their session id. */
const rendered = (db: Database) => {
  const rows = readContexts(db);
  const live = new Map<string, SessionRow>(
    rows.members.map((m) => [m.tmsId, { id: "$0", name: m.tmsId.slice(0, 8), tmsId: m.tmsId }]),
  );
  return renderTree(contextTree(rows.contexts, rows.members, live));
};
const contextKeysOf = (db: Database) =>
  db
    .query<{ contextKey: string }, []>("SELECT context_key AS contextKey FROM contexts ORDER BY context_key")
    .all()
    .map((row) => row.contextKey);
/** The context history, by context key and agent id, without the times. */
const historyOf = (db: Database) => {
  const keys = new Map(readContexts(db).contexts.map((c) => [c.id, c.contextKey]));
  return readHistory(db).map((row) => `${keys.get(row.contextId)} ${row.agentId} ${row.sessionName}`);
};

/**
 * "Atreides / Giedi" with no member row, a title, context history (`AGENT_A`) and "Prime" inside it
 * with context history of its own (`AGENT_B`). "Atreides" itself has `QUOTAS` as a member.
 */
function archivedGiedi(db: Database) {
  adopt(db, QUOTAS, ["Atreides"], 100);
  adopt(db, HARKONNEN, ["Atreides", "Giedi"], 100);
  adopt(db, CALADAN, ["Atreides", "Giedi", "Prime"], 100);
  setTitle(db, ["Atreides", "Giedi"], "The Harkonnen homeworld", 100);
  recordActive(db, seen(HARKONNEN, AGENT_A), 200);
  recordActive(db, seen(CALADAN, AGENT_B), 200);
  release(db, HARKONNEN, 300);
  release(db, CALADAN, 300);
}

describe("Scenario: A context is created with its members and its title", () => {
  const db = freshStore();
  adopt(db, QUOTAS, ["Atreides", "Arrakis"], 100);
  const refused = createContext(
    db,
    ["Atreides", "Arrakis", "Sietch"],
    [
      { tmsId: QUOTAS, running: [running(AGENT_A, "impl-quotas")] },
      { tmsId: CALADAN, running: [running(AGENT_B, "caladan-notes")] },
    ],
    "Sietch planning",
    200,
  );

  test("the create is not refused", () => {
    expect(refused).toBeNull();
  });

  test('both are members of "Atreides / Arrakis / Sietch", which has that title', () => {
    expect(rendered(db)).toBe(
      ["Atreides", "  Arrakis", "    Sietch — Sietch planning", "      - 11111111", "      - 22222222", ""].join("\n"),
    );
  });

  test("the context history holds for each what an adopt writes", () => {
    const byAdopt = freshStore();
    adopt(byAdopt, QUOTAS, ["Atreides", "Arrakis"], 100);
    adopt(byAdopt, QUOTAS, ["Atreides", "Arrakis", "Sietch"], 200, [running(AGENT_A, "impl-quotas")]);
    adopt(byAdopt, CALADAN, ["Atreides", "Arrakis", "Sietch"], 200, [running(AGENT_B, "caladan-notes")]);
    expect(readHistory(db)).toEqual(readHistory(byAdopt));
    expect(historyOf(db)).toEqual([
      `Arrakis ${AGENT_A} impl-quotas`,
      `Sietch ${AGENT_A} impl-quotas`,
      `Sietch ${AGENT_B} caladan-notes`,
    ]);
  });

  test("the members are adopted in their order", () => {
    // Three sessions with no member row yet, given in neither their id order nor its reverse: each
    // adopt inserts a row, so the rows' order is the order of the adopts.
    const ordered = freshStore();
    const members = [CALADAN, QUOTAS, HARKONNEN].map((tmsId) => ({ tmsId, running: [] }));
    expect(createContext(ordered, ["Sietch"], members, null, 100)).toBeNull();
    const order = ordered
      .query<{ tmsId: string }, []>("SELECT tms_id AS tmsId FROM members ORDER BY rowid")
      .all()
      .map((row) => row.tmsId);
    expect(order).toEqual([CALADAN, QUOTAS, HARKONNEN]);
  });

  test("a top-level path is created at the top level", () => {
    const top = freshStore();
    expect(createContext(top, ["Caladan"], [{ tmsId: CALADAN, running: [] }], null, 100)).toBeNull();
    expect(rendered(top)).toBe("Caladan\n  - 22222222\n");
  });
});

describe("Scenario: A context that has a member is in the way", () => {
  for (const replaceArchived of [false, true]) {
    test(`it is refused as taken, not archived, and the store is as it was (replaceArchived: ${replaceArchived})`, () => {
      const db = freshStore();
      adopt(db, QUOTAS, ["Atreides", "Arrakis"], 100);
      const before = dump(db);
      expect(
        createContext(db, ["Atreides", "Arrakis"], [{ tmsId: CALADAN, running: [] }], "Spice", 200, { replaceArchived }),
      ).toEqual({ refused: "taken", archived: false, message: '"Atreides / Arrakis" already exists' });
      expect(dump(db)).toEqual(before);
    });
  }

  test("a member row in a context inside it is enough", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Atreides", "Arrakis", "Sietch"], 100);
    const before = dump(db);
    expect(
      createContext(db, ["Atreides", "Arrakis"], [{ tmsId: CALADAN, running: [] }], null, 200, { replaceArchived: true }),
    ).toEqual({ refused: "taken", archived: false, message: '"Atreides / Arrakis" already exists' });
    expect(dump(db)).toEqual(before);
  });
});

describe("Scenario: An archived context is replaced only when asked", () => {
  test("without replaceArchived it is refused as taken, archived, and the store is as it was", () => {
    const db = freshStore();
    archivedGiedi(db);
    const before = dump(db);
    expect(createContext(db, ["Atreides", "Giedi"], [{ tmsId: CALADAN, running: [] }], null, 400)).toEqual({
      refused: "taken",
      archived: true,
      message: '"Atreides / Giedi" already exists',
    });
    expect(dump(db)).toEqual(before);
  });

  describe("with replaceArchived and no title", () => {
    const db = freshStore();
    archivedGiedi(db);
    const refused = createContext(
      db,
      ["Atreides", "Giedi"],
      [{ tmsId: CALADAN, running: [running(AGENT_C, "caladan-notes")] }],
      null,
      400,
      { replaceArchived: true },
    );

    test("the create is not refused", () => {
      expect(refused).toBeNull();
    });

    test('"Atreides / Giedi" has the new member, no title, and no context inside it', () => {
      expect(rendered(db)).toBe(["Atreides", "  - 11111111", "  Giedi", "    - 22222222", ""].join("\n"));
      expect(contextKeysOf(db)).toEqual(["Atreides", "Giedi"]);
      expect(readContexts(db).contexts.find((c) => c.contextKey === "Giedi")!.title).toBeNull();
    });

    test("no context history but the new member's", () => {
      expect(historyOf(db)).toEqual([`Giedi ${AGENT_C} caladan-notes`]);
      // The agent sessions that only the cleared contexts' history named are gone too.
      const agents = db.query<{ agentId: string }, []>("SELECT agent_id AS agentId FROM agent_sessions").all();
      expect(agents.map((row) => row.agentId)).toEqual([AGENT_C]);
    });
  });

  test("with replaceArchived and nothing in the way, it is a plain create", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Atreides"], 100);
    expect(
      createContext(db, ["Atreides", "Giedi"], [{ tmsId: CALADAN, running: [] }], "Fresh", 200, { replaceArchived: true }),
    ).toBeNull();
    expect(rendered(db)).toBe(["Atreides", "  - 11111111", "  Giedi — Fresh", "    - 22222222", ""].join("\n"));
  });
});

describe("Scenario: A failure part-way leaves nothing behind", () => {
  test("it throws, the archived context is still there with what it had, and no session has moved", () => {
    const db = freshStore();
    archivedGiedi(db);
    const before = dump(db);
    // An agent session with no directory breaks a NOT NULL column, so the second adopt throws.
    const broken = { ...running(AGENT_C, "caladan-notes"), directory: null as unknown as string };
    expect(() =>
      createContext(
        db,
        ["Atreides", "Giedi"],
        [
          { tmsId: QUOTAS, running: [] },
          { tmsId: CALADAN, running: [broken] },
        ],
        "Fresh",
        400,
        { replaceArchived: true },
      ),
    ).toThrow();
    expect(dump(db)).toEqual(before);
  });
});

describe("createContext", () => {
  test("an empty path throws, and nothing is written", () => {
    const db = freshStore();
    const before = dump(db);
    expect(() => createContext(db, [], [{ tmsId: QUOTAS, running: [] }], null, 100)).toThrow(/no context keys/);
    expect(dump(db)).toEqual(before);
  });

  test("no members throws, and nothing is written", () => {
    const db = freshStore();
    const before = dump(db);
    expect(() => createContext(db, ["Caladan"], [], null, 100)).toThrow(/no members/);
    expect(dump(db)).toEqual(before);
  });
});
