import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type HistoryEntry, historyEntries } from "../src/contexts";
import { openStore } from "../src/store";
import { adopt, clearArchived, clearContexts, inTheWay, readContexts, release, setTitle } from "../src/store/contexts";
import { type AgentSessionSeen, readHistory, recordActive } from "../src/store/history";
import { cli, type Cli, ENTRY, hasTmux, isolatedEnv, type Server, startServer } from "./helpers/e2e";

const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});
const freshStore = (): Database => {
  const dir = mkdtempSync(join(tmpdir(), "tms-clear-"));
  scratchDirs.push(dir);
  return openStore({ TMS_STATE_PATH: join(dir, "tms.db") });
};

const QUOTAS = "11111111-1111-4111-8111-111111111111";
const ARRAKIS = "22222222-2222-4222-8222-222222222222";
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
const contextKeysOf = (db: Database) =>
  db
    .query<{ contextKey: string }, []>("SELECT context_key AS contextKey FROM contexts ORDER BY context_key")
    .all()
    .map((row) => row.contextKey);
const agentIds = (db: Database) =>
  db
    .query<{ agentId: string }, []>("SELECT agent_id AS agentId FROM agent_sessions ORDER BY agent_id")
    .all()
    .map((row) => row.agentId);
const historyCount = (db: Database) =>
  db.query<{ n: number }, []>("SELECT count(*) AS n FROM context_history").get()!.n;

/**
 * "Atreides / Arrakis / Spice quotas" with no member rows: `AGENT_A` ran in "Arrakis" and `AGENT_B`
 * in "Spice quotas", each in a session that was then released. "Atreides" has a description.
 */
function spiceQuotasReleased(db: Database) {
  adopt(db, ARRAKIS, ["Atreides", "Arrakis"], 100);
  adopt(db, QUOTAS, ["Atreides", "Arrakis", "Spice quotas"], 100);
  setTitle(db, ["Atreides"], "House business", 100);
  setTitle(db, ["Atreides", "Arrakis"], "The desert planet", 100);
  recordActive(db, seen(ARRAKIS, AGENT_A), 200);
  recordActive(db, seen(QUOTAS, AGENT_B), 200);
  release(db, ARRAKIS, 300);
  release(db, QUOTAS, 300);
}

describe("clearContexts", () => {
  describe("Scenario: A context is cleared with everything inside it", () => {
    test('"Arrakis" and "Spice quotas" are cleared with their history and agent sessions, and "Atreides" stays', () => {
      const db = freshStore();
      spiceQuotasReleased(db);
      expect(clearContexts(db, ["Atreides", "Arrakis"])).toEqual({
        cleared: [
          ["Atreides", "Arrakis"],
          ["Atreides", "Arrakis", "Spice quotas"],
        ],
      });
      expect(contextKeysOf(db)).toEqual(["Atreides"]);
      expect(historyCount(db)).toBe(0);
      expect(agentIds(db)).toEqual([]);
      expect(readContexts(db).contexts).toEqual([
        { id: expect.any(Number), parentId: null, contextKey: "Atreides", title: "House business" },
      ]);
    });

    test("a parent the clear leaves with nothing inside stays", () => {
      const db = freshStore();
      adopt(db, QUOTAS, ["Atreides", "Caladan"], 100);
      release(db, QUOTAS, 200);
      expect(clearContexts(db, ["Atreides", "Caladan"])).toEqual({ cleared: [["Atreides", "Caladan"]] });
      expect(contextKeysOf(db)).toEqual(["Atreides"]);
    });

    test("contexts beside the cleared one, with the same context keys as those inside it, stay", () => {
      const db = freshStore();
      adopt(db, QUOTAS, ["Atreides", "Arrakis", "Spice quotas"], 100);
      adopt(db, ARRAKIS, ["Harkonnen", "Arrakis", "Spice quotas"], 100);
      recordActive(db, seen(ARRAKIS, AGENT_A), 200);
      release(db, QUOTAS, 300);
      expect(clearContexts(db, ["Atreides", "Arrakis"])).toEqual({
        cleared: [
          ["Atreides", "Arrakis"],
          ["Atreides", "Arrakis", "Spice quotas"],
        ],
      });
      expect(contextKeysOf(db)).toEqual(["Arrakis", "Atreides", "Harkonnen", "Spice quotas"]);
      expect(agentIds(db)).toEqual([AGENT_A]);
      expect(historyCount(db)).toBe(1);
    });

    test("the cleared paths are ordered by path, as the tree lists them", () => {
      const db = freshStore();
      for (const name of ["Spice quotas", "Harvesters", "dunes"]) {
        adopt(db, QUOTAS, ["Arrakis", name], 100);
        adopt(db, QUOTAS, ["Arrakis", name, "Review"], 100);
      }
      release(db, QUOTAS, 200);
      expect(clearContexts(db, ["Arrakis"])).toEqual({
        cleared: [
          ["Arrakis"],
          ["Arrakis", "dunes"],
          ["Arrakis", "dunes", "Review"],
          ["Arrakis", "Harvesters"],
          ["Arrakis", "Harvesters", "Review"],
          ["Arrakis", "Spice quotas"],
          ["Arrakis", "Spice quotas", "Review"],
        ],
      });
      expect(contextKeysOf(db)).toEqual([]);
    });
  });

  describe("Scenario: An agent session that is also in another context's history keeps its row", () => {
    test('the agent session stays in the history of "Arrakis", with "Caladan" gone from its past contexts', () => {
      const db = freshStore();
      adopt(db, QUOTAS, ["Atreides", "Caladan"], 100);
      recordActive(db, seen(QUOTAS, AGENT_A), 200);
      adopt(db, QUOTAS, ["Atreides", "Arrakis"], 300);
      recordActive(db, seen(QUOTAS, AGENT_A), 400);
      const before = historyEntries(readContexts(db).contexts, readHistory(db), ["Atreides", "Arrakis"]);
      expect(before?.map((entry) => entry.pastContexts)).toEqual([[["Atreides", "Caladan"]]]);
      release(db, QUOTAS, 500);
      // A second agent session only in "Caladan" goes with it.
      adopt(db, ARRAKIS, ["Atreides", "Caladan"], 600);
      recordActive(db, seen(ARRAKIS, AGENT_C), 700);
      release(db, ARRAKIS, 800);

      expect(clearContexts(db, ["Atreides", "Caladan"])).toEqual({ cleared: [["Atreides", "Caladan"]] });
      const after = historyEntries(readContexts(db).contexts, readHistory(db), ["Atreides", "Arrakis"]);
      expect(after?.map(({ agentId, pastContexts }) => ({ agentId, pastContexts }))).toEqual([
        { agentId: AGENT_A, pastContexts: [] },
      ]);
      expect(agentIds(db)).toEqual([AGENT_A]);
    });
  });

  describe("Scenario: A member row anywhere under the path refuses the clear", () => {
    test('a member in "Spice quotas" refuses "Atreides / Arrakis", and no row changes', () => {
      const db = freshStore();
      spiceQuotasReleased(db);
      adopt(db, QUOTAS, ["Atreides", "Arrakis", "Spice quotas"], 400);
      const before = dump(db);
      expect(clearContexts(db, ["Atreides", "Arrakis"])).toEqual({
        refused: "has-members",
        message: '"Atreides / Arrakis" still has members',
      });
      expect(dump(db)).toEqual(before);
    });

    test("a member row of a session that may have ended refuses too: the rows are what count", () => {
      const db = freshStore();
      adopt(db, QUOTAS, ["Atreides", "Caladan"], 100);
      expect(clearContexts(db, ["Atreides", "Caladan"])).toEqual({
        refused: "has-members",
        message: '"Atreides / Caladan" still has members',
      });
    });
  });

  describe("Scenario: A path that does not exist refuses the clear", () => {
    test('"Atreides / Kaitain" is refused as missing, and nothing changes', () => {
      const db = freshStore();
      spiceQuotasReleased(db);
      const before = dump(db);
      expect(clearContexts(db, ["Atreides", "Kaitain"])).toEqual({
        refused: "missing",
        message: 'no context "Atreides / Kaitain"',
      });
      expect(dump(db)).toEqual(before);
    });
  });
});

describe("inTheWay", () => {
  const db = freshStore();
  spiceQuotasReleased(db);
  // "Caladan" has no member row of its own: the one in "Castle" inside it is what makes it shown.
  adopt(db, ARRAKIS, ["Atreides", "Caladan", "Castle"], 400);
  adopt(db, QUOTAS, ["Harkonnen"], 400);
  const before = dump(db);
  const keys = (way: ReturnType<typeof inTheWay>) =>
    "rows" in way ? way.rows.toSorted((a, b) => a.depth - b.depth).map((row) => [row.depth, row.contextKey]) : null;

  test("no context at the parent with the context key is nothing in the way", () => {
    expect(inTheWay(db, ["Atreides"], "Giedi")).toEqual({ is: "nothing" });
    expect(inTheWay(db, [], "Arrakis")).toEqual({ is: "nothing" });
    // A context key is compared exactly.
    expect(inTheWay(db, ["Atreides"], "arrakis")).toEqual({ is: "nothing" });
  });

  test("a parent that does not exist has nothing in the way", () => {
    expect(inTheWay(db, ["Corrino"], "Arrakis")).toEqual({ is: "nothing" });
    expect(inTheWay(db, ["Atreides", "Giedi"], "Arrakis")).toEqual({ is: "nothing" });
  });

  test("a context with no member row in it or inside it is archived, with its rows and those inside it", () => {
    const way = inTheWay(db, ["Atreides"], "Arrakis");
    expect(way).toMatchObject({ is: "archived", id: expect.any(Number) });
    expect(keys(way)).toEqual([
      [0, "Arrakis"],
      [1, "Spice quotas"],
    ]);
    expect(inTheWay(db, ["Atreides", "Arrakis"], "Spice quotas")).toMatchObject({ is: "archived" });
  });

  test("a context with a member row only in a context inside it is shown", () => {
    const way = inTheWay(db, ["Atreides"], "Caladan");
    expect(way.is).toBe("shown");
    expect(keys(way)).toEqual([
      [0, "Caladan"],
      [1, "Castle"],
    ]);
  });

  test("the top level is the empty parent, and a context with a member row of its own is shown", () => {
    expect(inTheWay(db, [], "Harkonnen")).toMatchObject({ is: "shown" });
    expect(inTheWay(db, [], "Atreides").is).toBe("shown");
  });

  test("its id is the context's, and asking changes nothing", () => {
    const way = inTheWay(db, ["Atreides"], "Arrakis");
    const row = readContexts(db).contexts.find((context) => context.contextKey === "Arrakis")!;
    expect("id" in way && way.id).toBe(row.id);
    expect(dump(db)).toEqual(before);
  });
});

describe("clearArchived", () => {
  const CALADAN = "33333333-3333-4333-8333-333333333333";
  const GIEDI = "44444444-4444-4444-8444-444444444444";

  describe("Scenario: Every context without members is cleared", () => {
    test('"Caladan", "Harkonnen" and "Giedi Prime" are cleared, and "Atreides" and "Arrakis" stay with their member row and history', () => {
      const db = freshStore();
      adopt(db, CALADAN, ["Atreides", "Caladan"], 100);
      recordActive(db, seen(CALADAN, AGENT_A), 200);
      release(db, CALADAN, 300);
      adopt(db, GIEDI, ["Harkonnen", "Giedi Prime"], 100);
      recordActive(db, seen(GIEDI, AGENT_B), 200);
      release(db, GIEDI, 300);
      adopt(db, ARRAKIS, ["Atreides", "Arrakis"], 100);
      recordActive(db, seen(ARRAKIS, AGENT_C), 200);
      setTitle(db, ["Atreides"], "House business", 100);
      const held = readHistory(db).filter((row) => row.agentId === AGENT_C);

      expect(clearArchived(db)).toEqual([["Atreides", "Caladan"], ["Harkonnen"], ["Harkonnen", "Giedi Prime"]]);
      expect(contextKeysOf(db)).toEqual(["Arrakis", "Atreides"]);
      expect(readContexts(db).members).toEqual([{ tmsId: ARRAKIS, contextId: expect.any(Number) }]);
      expect(readHistory(db)).toEqual(held);
      expect(agentIds(db)).toEqual([AGENT_C]);
      expect(readContexts(db).contexts.find((row) => row.contextKey === "Atreides")?.title).toBe("House business");
    });

    test("an agent session also recorded in a context that stays keeps its row", () => {
      const db = freshStore();
      adopt(db, QUOTAS, ["Atreides", "Caladan"], 100);
      recordActive(db, seen(QUOTAS, AGENT_A), 200);
      adopt(db, QUOTAS, ["Atreides", "Arrakis"], 300);
      expect(clearArchived(db)).toEqual([["Atreides", "Caladan"]]);
      expect(agentIds(db)).toEqual([AGENT_A]);
      expect(historyEntries(readContexts(db).contexts, readHistory(db), ["Atreides", "Arrakis"])).toHaveLength(1);
    });

    test("with nothing archived it clears nothing and changes no row", () => {
      const db = freshStore();
      adopt(db, ARRAKIS, ["Atreides", "Arrakis"], 100);
      const before = dump(db);
      expect(clearArchived(db)).toEqual([]);
      expect(dump(db)).toEqual(before);
      expect(clearArchived(freshStore())).toEqual([]);
    });
  });

  describe("Scenario: Member rows of sessions that may still be live keep their contexts", () => {
    test('a member row in "Caladan" for an id on no live session keeps "Caladan"', () => {
      const db = freshStore();
      // No session has this id: only the row says it is a member.
      adopt(db, CALADAN, ["Atreides", "Caladan"], 100);
      expect(clearArchived(db)).toEqual([]);
      expect(contextKeysOf(db)).toEqual(["Atreides", "Caladan"]);
    });
  });
});

describe("clearing by age", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = 1_000 * DAY;
  const CALADAN = "33333333-3333-4333-8333-333333333333";
  const GIEDI = "44444444-4444-4444-8444-444444444444";
  const unused30 = { days: 30, now: NOW };

  /** Sets when something was last recorded in the context at `path`. */
  const recordedAt = (db: Database, path: readonly string[], at: number) => {
    const contexts = readContexts(db).contexts;
    let id: number | null = null;
    for (const name of path) id = contexts.find((c) => c.parentId === id && c.contextKey === name)!.id;
    db.query("UPDATE contexts SET recorded_at = ? WHERE id = ?").run(at, id);
  };
  /** Adopts a session into `path`, records `agentId` in it, and releases it. */
  const ranAndReleased = (db: Database, tmsId: string, path: string[], agentId: string) => {
    adopt(db, tmsId, path, NOW - 100 * DAY);
    recordActive(db, seen(tmsId, agentId), NOW - 100 * DAY);
    release(db, tmsId, NOW - 100 * DAY);
  };

  describe("Scenario: Only contexts unused for longer than the limit are cleared", () => {
    const setUp = () => {
      const db = freshStore();
      ranAndReleased(db, GIEDI, ["Harkonnen", "Giedi Prime"], AGENT_A);
      ranAndReleased(db, CALADAN, ["Atreides", "Caladan"], AGENT_B);
      setTitle(db, ["Atreides", "Caladan"], "Ancestral home of the house", NOW - 100 * DAY);
      recordedAt(db, ["Harkonnen", "Giedi Prime"], NOW - 90 * DAY);
      recordedAt(db, ["Atreides", "Caladan"], NOW - DAY);
      recordedAt(db, ["Harkonnen"], NOW - DAY);
      recordedAt(db, ["Atreides"], NOW - DAY);
      return db;
    };

    test('only "Harkonnen / Giedi Prime" is cleared, and "Atreides / Caladan" keeps its title and history', () => {
      const db = setUp();
      const caladan = historyEntries(readContexts(db).contexts, readHistory(db), ["Atreides", "Caladan"]);
      expect(caladan).toHaveLength(1);

      expect(clearArchived(db, unused30)).toEqual([["Harkonnen", "Giedi Prime"]]);
      expect(contextKeysOf(db)).toEqual(["Atreides", "Caladan", "Harkonnen"]);
      const contexts = readContexts(db).contexts;
      expect(contexts.find((row) => row.contextKey === "Caladan")?.title).toBe("Ancestral home of the house");
      expect(historyEntries(contexts, readHistory(db), ["Atreides", "Caladan"])).toEqual(caladan);
      expect(agentIds(db)).toEqual([AGENT_B]);
    });

    test("a context recorded exactly at the limit stays, and with 0 days everything recorded before now goes", () => {
      const db = setUp();
      recordedAt(db, ["Harkonnen", "Giedi Prime"], NOW - 30 * DAY);
      expect(clearArchived(db, unused30)).toEqual([]);
      expect(clearArchived(db, { days: 0, now: NOW })).toEqual([
        ["Atreides"],
        ["Atreides", "Caladan"],
        ["Harkonnen"],
        ["Harkonnen", "Giedi Prime"],
      ]);
    });

    test("without an age every archived context is cleared, as before", () => {
      const db = setUp();
      expect(clearArchived(db)).toHaveLength(4);
    });
  });

  describe("Scenario: An old context that holds a newer one stays", () => {
    test("nothing is cleared, with or without the path", () => {
      const db = freshStore();
      spiceQuotasReleased(db);
      recordedAt(db, ["Atreides"], NOW - DAY);
      recordedAt(db, ["Atreides", "Arrakis"], NOW - 90 * DAY);
      recordedAt(db, ["Atreides", "Arrakis", "Spice quotas"], NOW - DAY);
      const before = dump(db);
      expect(clearArchived(db, unused30)).toEqual([]);
      expect(clearContexts(db, ["Atreides", "Arrakis"], unused30)).toEqual({ cleared: [] });
      expect(dump(db)).toEqual(before);
    });

    test("an old parent of a newer context is not cleared, while its old inner context is", () => {
      const db = freshStore();
      spiceQuotasReleased(db);
      recordedAt(db, ["Atreides"], NOW - 90 * DAY);
      recordedAt(db, ["Atreides", "Arrakis"], NOW - DAY);
      recordedAt(db, ["Atreides", "Arrakis", "Spice quotas"], NOW - 90 * DAY);
      expect(clearArchived(db, unused30)).toEqual([["Atreides", "Arrakis", "Spice quotas"]]);
      expect(contextKeysOf(db)).toEqual(["Arrakis", "Atreides"]);
    });
  });

  describe("Scenario: An old context with a member row under it stays", () => {
    test("nothing is cleared, and the path is refused", () => {
      const db = freshStore();
      adopt(db, QUOTAS, ["Atreides", "Arrakis", "Spice quotas"], NOW - 90 * DAY);
      for (const path of [["Atreides"], ["Atreides", "Arrakis"], ["Atreides", "Arrakis", "Spice quotas"]]) {
        recordedAt(db, path, NOW - 90 * DAY);
      }
      const before = dump(db);
      expect(clearArchived(db, unused30)).toEqual([]);
      expect(clearContexts(db, ["Atreides", "Arrakis"], unused30)).toEqual({
        refused: "has-members",
        message: '"Atreides / Arrakis" still has members',
      });
      expect(dump(db)).toEqual(before);
    });
  });

  describe("Scenario: A path limits the clear by age", () => {
    test('only "Atreides / Caladan" is cleared', () => {
      const db = freshStore();
      ranAndReleased(db, CALADAN, ["Atreides", "Caladan"], AGENT_A);
      ranAndReleased(db, GIEDI, ["Harkonnen", "Giedi Prime"], AGENT_B);
      recordedAt(db, ["Atreides"], NOW - DAY);
      recordedAt(db, ["Atreides", "Caladan"], NOW - 90 * DAY);
      recordedAt(db, ["Harkonnen", "Giedi Prime"], NOW - 90 * DAY);
      expect(clearContexts(db, ["Atreides"], unused30)).toEqual({ cleared: [["Atreides", "Caladan"]] });
      expect(contextKeysOf(db)).toEqual(["Atreides", "Giedi Prime", "Harkonnen"]);
      expect(agentIds(db)).toEqual([AGENT_B]);
    });

    test("the context at the path is cleared too when it is old itself", () => {
      const db = freshStore();
      ranAndReleased(db, CALADAN, ["Atreides", "Caladan"], AGENT_A);
      expect(clearContexts(db, ["Atreides"], unused30)).toEqual({
        cleared: [["Atreides"], ["Atreides", "Caladan"]],
      });
    });

    test("a missing path is refused", () => {
      const db = freshStore();
      expect(clearContexts(db, ["Atreides"], unused30)).toEqual({ refused: "missing", message: 'no context "Atreides"' });
    });
  });
});

const payload = (agentId: string) =>
  JSON.stringify({ v: 1, mod: "0.1.0", session_id: agentId, config_dir: "/home/paul/.claude", cwd: "/home/paul/sietch" });

describe.skipIf(!hasTmux)("tms context clear archived", () => {
  let server: Server;

  beforeAll(() => {
    server = startServer("context-clear");
  });
  afterAll(() => server.kill());

  /** A fresh session on the server, named `name` plus a counter, so tests don't share one. */
  let sessions = 0;
  const session = (name: string) => {
    const unique = `${name}-${++sessions}`;
    server.tmux("new-session", "-d", "-s", unique);
    return unique;
  };
  /** A `tms` from inside `name`, sharing the state and config of `admin`. */
  const from = (name: string, admin: Cli) =>
    cli(server, { session: name, env: { XDG_STATE_HOME: admin.stateHome, TMS_CONFIG_PATH: admin.configPath } });
  const ok = async (ran: Promise<{ exitCode: number; stderr: string }>) => {
    const { exitCode, stderr } = await ran;
    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
  };
  const listed = async (admin: Cli) => {
    const ran = await admin("context", "list");
    expect({ exitCode: ran.exitCode, stderr: ran.stderr }).toEqual({ exitCode: 0, stderr: "" });
    return ran.stdout;
  };
  const entriesOf = async (admin: Cli, path: string): Promise<HistoryEntry[]> => {
    const ran = await admin("context", "history", path, "--json");
    expect({ exitCode: ran.exitCode, stderr: ran.stderr }).toEqual({ exitCode: 0, stderr: "" });
    return (JSON.parse(ran.stdout) as { entries: HistoryEntry[] }).entries;
  };
  /** Adopts a new session into `path`, starts and ends `agentId` in it, and releases it. Returns the session. */
  const ranAndReleased = async (admin: Cli, path: string, agentId: string) => {
    const name = session("impl");
    await ok(admin("context", "adopt", path, "--session", name));
    await ok(from(name, admin).withStdin(payload(agentId), "agent", "start"));
    await ok(from(name, admin).withStdin(payload(agentId), "agent", "end"));
    await ok(admin("context", "release", "--session", name));
    return name;
  };

  test("Scenario: Clearing by path", async () => {
    const admin = cli(server);
    await ranAndReleased(admin, "Atreides / Caladan", AGENT_A);
    await ok(admin("context", "title", "Atreides / Caladan", "Ancestral home of the house"));
    expect(await entriesOf(admin, "Atreides / Caladan")).toHaveLength(1);

    expect(await admin("context", "clear", "archived", "Atreides / Caladan")).toEqual({
      exitCode: 0,
      stdout: "Atreides / Caladan\n",
      stderr: "",
    });
    expect(await listed(admin)).toBe("Atreides (archived)\n");
    expect(await admin("context", "history", "Atreides / Caladan")).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: 'tms: no context "Atreides / Caladan"\n',
    });
  });

  test("Scenario: Clearing a path includes the contexts inside it", async () => {
    const admin = cli(server);
    await ranAndReleased(admin, "Atreides / Arrakis", AGENT_A);
    await ranAndReleased(admin, "Atreides / Arrakis / Spice quotas", AGENT_B);
    expect(await listed(admin)).toBe(
      ["Atreides (archived)", "  Arrakis (archived)", "    Spice quotas (archived)", ""].join("\n"),
    );

    const ran = await admin("context", "clear", "archived", "Atreides / Arrakis", "--json");
    expect({ exitCode: ran.exitCode, stderr: ran.stderr }).toEqual({ exitCode: 0, stderr: "" });
    expect(JSON.parse(ran.stdout)).toEqual({
      cleared: [
        ["Atreides", "Arrakis"],
        ["Atreides", "Arrakis", "Spice quotas"],
      ],
    });
    expect(await listed(admin)).toBe("Atreides (archived)\n");
  });

  test("Scenario: Refusing a context that still has a member", async () => {
    const admin = cli(server);
    await ranAndReleased(admin, "Atreides / Arrakis", AGENT_A);
    await ok(admin("context", "adopt", "Atreides / Arrakis / Spice quotas", "--session", session("impl-quotas")));
    const before = await listed(admin);
    const history = await entriesOf(admin, "Atreides / Arrakis");

    expect(await admin("context", "clear", "archived", "Atreides / Arrakis")).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: 'tms: "Atreides / Arrakis" still has members\n',
    });
    expect(await listed(admin)).toBe(before);
    expect(await entriesOf(admin, "Atreides / Arrakis")).toEqual(history);
  });

  test("Scenario: Nothing is forgotten on its own", async () => {
    const admin = cli(server);
    await ranAndReleased(admin, "Atreides / Caladan", AGENT_A);
    const yearAgo = Date.now() - 365 * 24 * 60 * 60 * 1000;
    const db = openStore({ XDG_STATE_HOME: admin.stateHome });
    try {
      db.query("UPDATE contexts SET recorded_at = ?").run(yearAgo);
      db.query("UPDATE context_history SET recorded_at = ?, last_active = ?").run(yearAgo, yearAgo);
    } finally {
      db.close();
    }

    // Commands that write, and drop a membership that ended, run in the meantime.
    const other = session("impl-arrakis");
    await ok(admin("context", "adopt", "Atreides / Arrakis", "--session", other));
    server.tmux("kill-session", "-t", `=${other}`);
    await ranAndReleased(admin, "Atreides / Arrakis", AGENT_B);

    const entries = await entriesOf(admin, "Atreides / Caladan");
    expect(entries.map(({ agentId, lastActive }) => ({ agentId, lastActive }))).toEqual([
      { agentId: AGENT_A, lastActive: new Date(yearAgo).toISOString() },
    ]);
  });

  test("Scenario: A cleared agent session is not brought along later", async () => {
    const admin = cli(server);
    const name = await ranAndReleased(admin, "Atreides / Caladan", AGENT_A);
    await ok(admin("context", "clear", "archived", "Atreides / Caladan"));

    await ok(admin("context", "adopt", "Atreides / Arrakis", "--session", name));
    expect(await entriesOf(admin, "Atreides / Arrakis")).toEqual([]);
  });

  test("Scenario: Clearing every archived context", async () => {
    const admin = cli(server);
    await ranAndReleased(admin, "Atreides / Caladan", AGENT_A);
    const member = session("impl-arrakis");
    await ok(admin("context", "adopt", "Atreides / Arrakis", "--session", member));
    expect(await listed(admin)).toBe(["Atreides", "  Arrakis", `    - ${member}`, "  Caladan (archived)", ""].join("\n"));

    expect(await admin("context", "clear", "archived")).toEqual({
      exitCode: 0,
      stdout: "Atreides / Caladan\n",
      stderr: "",
    });
    expect(await listed(admin)).toBe(["Atreides", "  Arrakis", `    - ${member}`, ""].join("\n"));
  });

  describe("by age", () => {
    const DAY = 24 * 60 * 60 * 1000;
    /** Sets each context in `ages` back by that many days, by its context key, which is unique here. */
    const age = (admin: Cli, ages: Record<string, number>) => {
      const db = openStore({ XDG_STATE_HOME: admin.stateHome });
      try {
        for (const [name, days] of Object.entries(ages)) {
          const changed = db.query("UPDATE contexts SET recorded_at = ? WHERE context_key = ?").run(Date.now() - days * DAY, name);
          expect(changed.changes).toBe(1);
        }
      } finally {
        db.close();
      }
    };

    test("Scenario: Clearing by age", async () => {
      const admin = cli(server);
      await ranAndReleased(admin, "Harkonnen / Giedi Prime", AGENT_A);
      await ranAndReleased(admin, "Atreides / Caladan", AGENT_B);
      await ok(admin("context", "title", "Atreides / Caladan", "Ancestral home of the house"));
      age(admin, { "Giedi Prime": 90, Caladan: 1 });
      const history = await entriesOf(admin, "Atreides / Caladan");
      expect(history).toHaveLength(1);

      expect(await admin("context", "clear", "archived", "--unused-days", "30")).toEqual({
        exitCode: 0,
        stdout: "Harkonnen / Giedi Prime\n",
        stderr: "",
      });
      expect(await listed(admin)).toBe(
        ["Atreides (archived)", "  Caladan — Ancestral home of the house (archived)", "Harkonnen (archived)", ""].join("\n"),
      );
      expect(await entriesOf(admin, "Atreides / Caladan")).toEqual(history);
    });

    test("a path limits the clear, and --json prints the cleared paths", async () => {
      const admin = cli(server);
      await ranAndReleased(admin, "Atreides / Caladan", AGENT_A);
      await ranAndReleased(admin, "Harkonnen / Giedi Prime", AGENT_B);
      age(admin, { Caladan: 90, "Giedi Prime": 90 });
      const ran = await admin("context", "clear", "archived", "Atreides", "--unused-days=30", "--json");
      expect({ exitCode: ran.exitCode, stderr: ran.stderr }).toEqual({ exitCode: 0, stderr: "" });
      expect(JSON.parse(ran.stdout)).toEqual({ cleared: [["Atreides", "Caladan"]] });
      expect(await listed(admin)).toBe(
        ["Atreides (archived)", "Harkonnen (archived)", "  Giedi Prime (archived)", ""].join("\n"),
      );
    });

    test("a path with nothing old enough prints nothing and exits 0", async () => {
      const admin = cli(server);
      await ranAndReleased(admin, "Atreides / Caladan", AGENT_A);
      expect(await admin("context", "clear", "archived", "Atreides", "--unused-days", "30")).toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "",
      });
    });

    test("Scenario: A value that is not a whole number of days is a usage error", async () => {
      const admin = cli(server);
      await ranAndReleased(admin, "Atreides / Caladan", AGENT_A);
      age(admin, { Atreides: 90, Caladan: 90 });
      const before = await listed(admin);
      for (const args of [
        ["--unused-days", "soon"],
        ["--unused-days", "-3"],
        ["--unused-days", "1.5"],
        ["--unused-days", ""],
        ["--unused-days="],
        ["--unused-days"],
        ["--unused-days", "--json"],
        ["--unused-days", "30", "--unused-days", "60"],
        ["Atreides", "--unused-days=soon"],
      ]) {
        const ran = await admin("context", "clear", "archived", ...args);
        expect({ args, exitCode: ran.exitCode }).toEqual({ args, exitCode: 2 });
        expect(ran.stderr).toContain("[--unused-days <n>]");
      }
      expect(await listed(admin)).toBe(before);
    });
  });

  describe("the command line, without a path", () => {
    test("--json prints the cleared paths", async () => {
      const admin = cli(server);
      await ranAndReleased(admin, "Atreides / Caladan", AGENT_A);
      const ran = await admin("context", "clear", "archived", "--json");
      expect({ exitCode: ran.exitCode, stderr: ran.stderr }).toEqual({ exitCode: 0, stderr: "" });
      expect(JSON.parse(ran.stdout)).toEqual({ cleared: [["Atreides"], ["Atreides", "Caladan"]] });
    });

    test("nothing to clear prints nothing and exits 0", async () => {
      const admin = cli(server);
      await ok(admin("context", "adopt", "Atreides / Arrakis", "--session", session("impl-arrakis")));
      expect(await admin("context", "clear", "archived")).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    });

    test("Scenario: Nothing to clear is not an error", async () => {
      const admin = cli(server);
      expect(await admin("context", "clear", "archived")).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(await admin("context", "clear", "archived", "--json")).toEqual({
        exitCode: 0,
        stdout: '{\n  "cleared": []\n}\n',
        stderr: "",
      });
      expect(existsSync(join(admin.stateHome, "tms", "tms.db"))).toBe(false);
    });

    test("Scenario: Member rows of sessions that may still be live keep their contexts", () => {
      // Outside tmux, with no server on the default socket, tms cannot tell which sessions are live.
      const statePath = join(server.dir, "unknown-live.db");
      const db = openStore({ TMS_STATE_PATH: statePath });
      adopt(db, "55555555-5555-4555-8555-555555555555", ["Atreides", "Caladan"], 100);
      db.close();
      const ran = Bun.spawnSync([process.execPath, ENTRY, "context", "clear", "archived"], {
        env: { ...isolatedEnv(server.dir), TMS_STATE_PATH: statePath, TMUX_TMPDIR: server.dir, TMUX: "", TMUX_PANE: "" },
      });
      expect({ exitCode: ran.exitCode, stdout: ran.stdout.toString(), stderr: ran.stderr.toString() }).toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "",
      });
      const after = openStore({ TMS_STATE_PATH: statePath });
      try {
        expect(contextKeysOf(after)).toEqual(["Atreides", "Caladan"]);
        expect(readContexts(after).members).toHaveLength(1);
      } finally {
        after.close();
      }
    });
  });

  describe("the command line", () => {
    test("a context with the context key \"archived\" is cleared by giving it after the keyword", async () => {
      const admin = cli(server);
      const name = session("impl");
      await ok(admin("context", "adopt", "archived", "--session", name));
      await ok(admin("context", "release", "--session", name));
      expect(await admin("context", "clear", "archived", "archived")).toEqual({
        exitCode: 0,
        stdout: "archived\n",
        stderr: "",
      });
      expect(await listed(admin)).toBe("");
    });

    test("a path that does not exist exits 1 naming it", async () => {
      const admin = cli(server);
      await ranAndReleased(admin, "Atreides / Caladan", AGENT_A);
      expect(await admin("context", "clear", "archived", "Atreides / Kaitain")).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: 'tms: no context "Atreides / Kaitain"\n',
      });
    });

    test("with no store, it exits 1 naming the path, and creates no store", async () => {
      const admin = cli(server);
      expect(await admin("context", "clear", "archived", "Atreides")).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: 'tms: no context "Atreides"\n',
      });
      expect(existsSync(join(admin.stateHome, "tms", "tms.db"))).toBe(false);
    });

    test("a bad path is refused before the store is read", async () => {
      const admin = cli(server);
      expect(await admin("context", "clear", "archived", "Atreides / / Caladan")).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: 'tms: invalid path "Atreides / / Caladan": context key 2 is empty\n',
      });
    });

    test("anything but the keyword and one path prints the usage and exits 2", async () => {
      const admin = cli(server);
      for (const args of [
        ["Atreides / Caladan"],
        ["active", "Atreides / Caladan"],
        ["archived", "Atreides", "Harkonnen"],
        ["archived", "Atreides", "--session", "impl"],
        [],
      ]) {
        const ran = await admin("context", "clear", ...args);
        expect({ args, exitCode: ran.exitCode }).toEqual({ args, exitCode: 2 });
        expect(ran.stderr).toContain('tms context clear archived ["<path>"] [--unused-days <n>] [--json]');
      }
    });
  });
});
