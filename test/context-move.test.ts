import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contextTree, historyEntries, renderTree } from "../src/contexts";
import type { SessionRow } from "../src/session-id";
import { openStore } from "../src/store";
import { adopt, moveContext, readContexts, release, setTitle } from "../src/store/contexts";
import { type AgentSessionSeen, readHistory, recordActive } from "../src/store/history";
import { cli, type Cli, hasTmux, type Server, startServer } from "./helpers/e2e";

const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});
const freshStore = (): Database => {
  const dir = mkdtempSync(join(tmpdir(), "tms-move-"));
  scratchDirs.push(dir);
  return openStore({ TMS_STATE_PATH: join(dir, "tms.db") });
};

const QUOTAS = "11111111-1111-4111-8111-111111111111";
const REVIEW = "22222222-2222-4222-8222-222222222222";
const HARVEST = "33333333-3333-4333-8333-333333333333";
const CALADAN = "44444444-4444-4444-8444-444444444444";

/** The tree as `tms context list` prints it, with members shown by their session id. */
const rendered = (db: Database) => {
  const rows = readContexts(db);
  const live = new Map<string, SessionRow>(
    rows.members.map((m) => [m.tmsId, { id: "$0", name: m.tmsId.slice(0, 8), tmsId: m.tmsId }]),
  );
  return renderTree(contextTree(rows.contexts, rows.members, live));
};
const contextRow = (db: Database, name: string) =>
  db
    .query<{ id: number; parentId: number | null; title: string | null; recordedAt: number }, [string]>(
      "SELECT id, parent_id AS parentId, title, recorded_at AS recordedAt FROM contexts WHERE context_key = ?",
    )
    .all(name);
const contextCount = (db: Database) => db.query<{ n: number }, []>("SELECT count(*) AS n FROM contexts").get()!.n;

/** A top-level "Spice quotas" with a description and two members, and "Harvesters" inside it with one. */
function spiceQuotas(db: Database) {
  adopt(db, QUOTAS, ["Spice quotas"], 100);
  adopt(db, REVIEW, ["Spice quotas"], 100);
  adopt(db, HARVEST, ["Spice quotas", "Harvesters"], 100);
  setTitle(db, ["Spice quotas"], "Quota rules for the harvesters", 100);
}

describe("Scenario: Everything under a context moves with it", () => {
  const db = freshStore();
  spiceQuotas(db);
  const before = contextRow(db, "Spice quotas")[0]!;
  const refused = moveContext(db, ["Spice quotas"], ["Atreides", "Arrakis"], 200);

  test("the move is not refused", () => {
    expect(refused).toBeNull();
  });

  test('"Atreides" and "Arrakis" exist, and "Spice quotas" is inside "Arrakis" with the same id, description and members', () => {
    const arrakis = contextRow(db, "Arrakis")[0]!;
    expect(contextRow(db, "Atreides")[0]!.parentId).toBeNull();
    expect(arrakis.parentId).toBe(contextRow(db, "Atreides")[0]!.id);
    const after = contextRow(db, "Spice quotas");
    expect(after).toHaveLength(1);
    expect(after[0]!.id).toBe(before.id);
    expect(after[0]!.parentId).toBe(arrakis.id);
    expect(after[0]!.title).toBe("Quota rules for the harvesters");
  });

  test('"Harvesters" is still inside "Spice quotas" with its member', () => {
    expect(rendered(db)).toBe(
      [
        "Atreides",
        "  Arrakis",
        "    Spice quotas — Quota rules for the harvesters",
        "      - 11111111",
        "      - 22222222",
        "      Harvesters",
        "        - 33333333",
        "",
      ].join("\n"),
    );
  });

  test("the moved context and the levels created are recorded at the time of the move, and nothing else", () => {
    expect(contextRow(db, "Spice quotas")[0]!.recordedAt).toBe(200);
    expect(contextRow(db, "Atreides")[0]!.recordedAt).toBe(200);
    expect(contextRow(db, "Arrakis")[0]!.recordedAt).toBe(200);
    expect(contextRow(db, "Harvesters")[0]!.recordedAt).toBe(100);
  });
});

describe("Scenario: Moving to the top level", () => {
  test('"Spice quotas" is a top-level context and "Arrakis" holds no "Spice quotas"', () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Atreides", "Arrakis", "Spice quotas"], 100);
    expect(moveContext(db, ["Atreides", "Arrakis", "Spice quotas"], null, 200)).toBeNull();
    expect(rendered(db)).toBe(["Atreides (archived)", "  Arrakis (archived)", "Spice quotas", "  - 11111111", ""].join("\n"));
  });
});

describe("Scenario: A move into itself is refused", () => {
  const db = freshStore();
  adopt(db, QUOTAS, ["Atreides", "Arrakis"], 100);

  test('moving "Atreides" under "Atreides / Arrakis / Dunes" is refused, and no "Dunes" was created', () => {
    expect(moveContext(db, ["Atreides"], ["Atreides", "Arrakis", "Dunes"], 200)).toEqual({
      refused: "into-itself",
      message: 'cannot move "Atreides" under "Atreides / Arrakis / Dunes": that is inside it',
    });
    expect(contextRow(db, "Dunes")).toEqual([]);
    expect(rendered(db)).toBe("Atreides\n  Arrakis\n    - 11111111\n");
  });

  test("a move under the context itself is refused too", () => {
    expect(moveContext(db, ["Atreides", "Arrakis"], ["Atreides", "Arrakis"], 200)).toEqual({
      refused: "into-itself",
      message: 'cannot move "Atreides / Arrakis" under "Atreides / Arrakis": that is the context itself',
    });
    expect(contextCount(db)).toBe(2);
  });

  test("a sibling whose name starts the same is not inside it", () => {
    adopt(db, CALADAN, ["Atreides", "Caladan"], 100);
    expect(moveContext(db, ["Atreides", "Arrakis"], ["Atreides", "Caladan"], 200)).toBeNull();
    expect(rendered(db)).toBe("Atreides\n  Caladan\n    - 44444444\n    Arrakis\n      - 11111111\n");
  });
});

describe("Scenario: A name already taken at the destination is refused", () => {
  test("an archived context in the way is refused as archived, and both contexts are where they were", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Spice quotas"], 100);
    adopt(db, REVIEW, ["Atreides", "Spice quotas"], 100);
    release(db, REVIEW, 100);
    const before = rendered(db);
    expect(moveContext(db, ["Spice quotas"], ["Atreides"], 200)).toEqual({
      refused: "taken-archived",
      message: '"Atreides / Spice quotas" already exists, archived; --replace-archived clears it',
    });
    expect(rendered(db)).toBe(before);
    expect(before).toBe(["Atreides (archived)", "  Spice quotas (archived)", "Spice quotas", "  - 11111111", ""].join("\n"));
    expect(contextRow(db, "Spice quotas").map((row) => row.recordedAt)).toEqual([100, 100]);
  });

  test("a context in the way that has a member is refused with the message naming the path that exists", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Spice quotas"], 100);
    adopt(db, REVIEW, ["Atreides", "Spice quotas"], 100);
    const before = rendered(db);
    expect(moveContext(db, ["Spice quotas"], ["Atreides"], 200)).toEqual({
      refused: "taken",
      message: '"Atreides / Spice quotas" already exists',
    });
    expect(rendered(db)).toBe(before);
    expect(contextRow(db, "Spice quotas").map((row) => row.recordedAt)).toEqual([100, 100]);
  });
});

const SIETCH = "66666666-6666-4666-8666-666666666666";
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
    ["contexts", "members", "agent_sessions", "context_history", "picker"].map((table) => [
      table,
      db.query(`SELECT * FROM ${table} ORDER BY 1, 2`).all(),
    ]),
  );
const idAt = (db: Database, path: string[]) => {
  const { contexts } = readContexts(db);
  let parentId: number | null = null;
  for (const contextKey of path) {
    const found = contexts.find((row) => row.parentId === parentId && row.contextKey === contextKey);
    if (!found) return undefined;
    parentId = found.id;
  }
  return parentId ?? undefined;
};
const historyAt = (db: Database, path: string[]) => historyEntries(readContexts(db).contexts, readHistory(db), path);
const agentIds = (db: Database) =>
  db
    .query<{ agentId: string }, []>("SELECT agent_id AS agentId FROM agent_sessions ORDER BY agent_id")
    .all()
    .map((row) => row.agentId);

/**
 * "Atreides / Arrakis" has a member, a title and the history of `AGENT_A`. "Fremen / Arrakis" has no
 * member row, a title, "Sietch" inside it, and the history of `AGENT_B` in it and of `AGENT_C` in
 * "Sietch".
 */
function arrakisAndArchivedArrakis(db: Database) {
  adopt(db, QUOTAS, ["Atreides", "Arrakis"], 100);
  setTitle(db, ["Atreides", "Arrakis"], "Spice quotas", 100);
  recordActive(db, seen(QUOTAS, AGENT_A), 150);
  adopt(db, REVIEW, ["Fremen", "Arrakis"], 100);
  adopt(db, SIETCH, ["Fremen", "Arrakis", "Sietch"], 100);
  setTitle(db, ["Fremen", "Arrakis"], "The deep desert", 100);
  recordActive(db, seen(REVIEW, AGENT_B), 150);
  recordActive(db, seen(SIETCH, AGENT_C), 150);
  release(db, REVIEW, 160);
  release(db, SIETCH, 160);
}

describe("Scenario: An archived context in the way is cleared by the move", () => {
  const db = freshStore();
  arrakisAndArchivedArrakis(db);
  const before = {
    moved: idAt(db, ["Atreides", "Arrakis"])!,
    inTheWay: idAt(db, ["Fremen", "Arrakis"])!,
    inside: idAt(db, ["Fremen", "Arrakis", "Sietch"])!,
    rows: dump(db),
    list: rendered(db),
  };
  const refused = moveContext(db, ["Atreides", "Arrakis"], ["Fremen"], 200, { replaceArchived: true });

  test("the store was seeded as the scenario says", () => {
    expect(before.list).toBe(
      [
        "Atreides",
        "  Arrakis — Spice quotas",
        "    - 11111111",
        "Fremen (archived)",
        "  Arrakis — The deep desert (archived)",
        "    Sietch (archived)",
        "",
      ].join("\n"),
    );
    expect((before.rows.agent_sessions as { agent_id: string }[]).map((row) => row.agent_id)).toEqual([
      AGENT_A,
      AGENT_B,
      AGENT_C,
    ]);
  });

  test("it is not refused", () => {
    expect(refused).toBeNull();
  });

  test('"Fremen / Arrakis" is the moved context, with the same id, its member and its title', () => {
    expect(idAt(db, ["Fremen", "Arrakis"])).toBe(before.moved);
    expect(idAt(db, ["Atreides", "Arrakis"])).toBeUndefined();
    expect(rendered(db)).toBe(
      ["Atreides (archived)", "Fremen", "  Arrakis — Spice quotas", "    - 11111111", ""].join("\n"),
    );
    expect(dump(db).members).toEqual(before.rows.members);
  });

  test("the context that was in the way, the context inside it and their context history are gone", () => {
    const ids = readContexts(db).contexts.map((row) => row.id);
    expect(ids).not.toContain(before.inTheWay);
    expect(ids).not.toContain(before.inside);
    expect(contextCount(db)).toBe(3);
    expect(dump(db).context_history).toEqual(
      (before.rows.context_history as { context_id: number }[]).filter((row) => row.context_id === before.moved),
    );
    expect(historyAt(db, ["Fremen", "Arrakis"])!.map((entry) => entry.agentId)).toEqual([AGENT_A]);
    // The agent sessions recorded nowhere else go with the context history, as in a clear.
    expect(agentIds(db)).toEqual([AGENT_A]);
  });
});

describe("Scenario: Without the option, an archived context in the way is refused and said to be archived", () => {
  const db = freshStore();
  arrakisAndArchivedArrakis(db);
  const before = dump(db);
  const refusal = {
    refused: "taken-archived",
    message: '"Fremen / Arrakis" already exists, archived; --replace-archived clears it',
  } as const;

  test('it is refused as "taken-archived", with a message that names --replace-archived', () => {
    expect(moveContext(db, ["Atreides", "Arrakis"], ["Fremen"], 200)).toEqual(refusal);
    expect(moveContext(db, ["Atreides", "Arrakis"], ["Fremen"], 200, {})).toEqual(refusal);
    expect(moveContext(db, ["Atreides", "Arrakis"], ["Fremen"], 200, { replaceArchived: false })).toEqual(refusal);
  });

  test("the store is as it was", () => {
    expect(dump(db)).toEqual(before);
  });
});

describe("Scenario: A context in the way that has a member is refused with the option too", () => {
  const db = freshStore();
  adopt(db, QUOTAS, ["Atreides", "Arrakis"], 100);
  // "Fremen / Arrakis" has no member row of its own: the one inside it is what makes it shown.
  adopt(db, REVIEW, ["Fremen", "Arrakis"], 100);
  adopt(db, SIETCH, ["Fremen", "Arrakis", "Sietch"], 100);
  release(db, REVIEW, 100);
  const before = dump(db);
  const refusal = { refused: "taken", message: '"Fremen / Arrakis" already exists' } as const;

  test('it is refused as "taken", with replaceArchived and without', () => {
    expect(moveContext(db, ["Atreides", "Arrakis"], ["Fremen"], 200, { replaceArchived: true })).toEqual(refusal);
    expect(moveContext(db, ["Atreides", "Arrakis"], ["Fremen"], 200)).toEqual(refusal);
  });

  test("the store is as it was", () => {
    expect(dump(db)).toEqual(before);
  });
});

describe("Scenario: A context in the way that holds the moved context is never cleared", () => {
  const db = freshStore();
  adopt(db, QUOTAS, ["Fremen", "Arrakis", "Arrakis"], 100);
  recordActive(db, seen(QUOTAS, AGENT_A), 150);
  release(db, QUOTAS, 160);
  const before = { rows: dump(db), list: rendered(db) };
  const refusal = { refused: "taken", message: '"Fremen / Arrakis" already exists' } as const;

  test('it is refused as "taken", with replaceArchived and without', () => {
    expect(moveContext(db, ["Fremen", "Arrakis", "Arrakis"], ["Fremen"], 200, { replaceArchived: true })).toEqual(
      refusal,
    );
    expect(moveContext(db, ["Fremen", "Arrakis", "Arrakis"], ["Fremen"], 200)).toEqual(refusal);
  });

  test("both contexts are where they were", () => {
    expect(before.list).toBe(["Fremen (archived)", "  Arrakis (archived)", "    Arrakis (archived)", ""].join("\n"));
    expect(dump(db)).toEqual(before.rows);
  });
});

describe("replaceArchived with nothing to clear", () => {
  test("with nothing in the way, the move is a plain move", () => {
    const db = freshStore();
    arrakisAndArchivedArrakis(db);
    const before = dump(db);
    expect(moveContext(db, ["Atreides", "Arrakis"], null, 200, { replaceArchived: true })).toBeNull();
    expect(rendered(db)).toBe(
      [
        "Arrakis — Spice quotas",
        "  - 11111111",
        "Atreides (archived)",
        "Fremen (archived)",
        "  Arrakis — The deep desert (archived)",
        "    Sietch (archived)",
        "",
      ].join("\n"),
    );
    expect(dump(db).context_history).toEqual(before.context_history);
  });

  test("a move to where the context already is clears nothing, also for an archived context", () => {
    const db = freshStore();
    arrakisAndArchivedArrakis(db);
    const before = dump(db);
    expect(moveContext(db, ["Fremen", "Arrakis"], ["Fremen"], 200, { replaceArchived: true })).toBeNull();
    expect(dump(db)).toEqual(before);
  });

  test("a missing context and a move into itself are refused as without the option", () => {
    const db = freshStore();
    arrakisAndArchivedArrakis(db);
    const before = dump(db);
    expect(moveContext(db, ["Atreides", "Kaitain"], ["Fremen"], 200, { replaceArchived: true })).toEqual({
      refused: "missing",
      message: 'no context "Atreides / Kaitain"',
    });
    expect(
      moveContext(db, ["Fremen", "Arrakis"], ["Fremen", "Arrakis", "Sietch"], 200, { replaceArchived: true }),
    ).toMatchObject({ refused: "into-itself" });
    expect(dump(db)).toEqual(before);
  });
});

describe("the clear and the move are saved together", () => {
  test("a failure inside the move, after the removal, leaves the archived context in place", () => {
    const db = freshStore();
    arrakisAndArchivedArrakis(db);
    const before = dump(db);
    // The update of the parent fails, and it runs only once the archived context is removed.
    db.run(
      `CREATE TEMP TRIGGER spice_blow BEFORE UPDATE OF parent_id ON contexts
       WHEN (SELECT count(*) FROM contexts WHERE context_key = 'Sietch') = 0
       BEGIN SELECT RAISE(ABORT, 'spice blow'); END`,
    );
    expect(() => moveContext(db, ["Atreides", "Arrakis"], ["Fremen"], 200, { replaceArchived: true })).toThrow(
      "spice blow",
    );
    db.run("DROP TRIGGER spice_blow");
    expect(dump(db)).toEqual(before);
  });

  test("a transaction around the move that fails undoes the clear and the move", () => {
    const db = freshStore();
    arrakisAndArchivedArrakis(db);
    const before = dump(db);
    expect(() =>
      db.transaction(() => {
        expect(moveContext(db, ["Atreides", "Arrakis"], ["Fremen"], 200, { replaceArchived: true })).toBeNull();
        throw new Error("spice blow");
      })(),
    ).toThrow("spice blow");
    expect(dump(db)).toEqual(before);
  });
});

describe("moveContext", () => {
  test("a path that does not exist is refused, and no destination level is created", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Atreides"], 100);
    expect(moveContext(db, ["Harkonnen"], ["Giedi Prime"], 200)).toEqual({
      refused: "missing",
      message: 'no context "Harkonnen"',
    });
    expect(contextCount(db)).toBe(1);
  });

  test("a move to where the context already is changes nothing", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Atreides", "Arrakis"], 100);
    expect(moveContext(db, ["Atreides", "Arrakis"], ["Atreides"], 200)).toBeNull();
    expect(contextRow(db, "Arrakis")[0]!.recordedAt).toBe(100);
    expect(moveContext(db, ["Atreides"], null, 200)).toBeNull();
    expect(contextRow(db, "Atreides")[0]!.recordedAt).toBe(100);
  });
});

describe.skipIf(!hasTmux)("tms context move", () => {
  let server: Server;

  beforeAll(() => {
    server = startServer("context-move");
    for (const name of ["impl-quotas", "review-quotas", "impl-harvesters"]) server.tmux("new-session", "-d", "-s", name);
  });
  afterAll(() => server.kill());

  const storeOf = (stateHome: string) => join(stateHome, "tms", "tms.db");

  describe("Scenario: Moving a whole context", () => {
    test('"Spice quotas" sits inside "Arrakis" with its description, its two members and "Harvesters" with its member', async () => {
      const tms = cli(server);
      for (const [path, session] of [
        ["Spice quotas", "impl-quotas"],
        ["Spice quotas", "review-quotas"],
        ["Spice quotas / Harvesters", "impl-harvesters"],
      ]) {
        expect((await tms("context", "adopt", path!, "--session", session!)).exitCode).toBe(0);
      }
      expect((await tms("context", "title", "Spice quotas", "Quota rules for the harvesters")).exitCode).toBe(0);

      expect(await tms("context", "move", "Spice quotas", "--under", "Atreides / Arrakis")).toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "",
      });
      expect((await tms("context", "list")).stdout).toBe(
        [
          "Atreides",
          "  Arrakis",
          "    Spice quotas — Quota rules for the harvesters",
          "      - impl-quotas",
          "      - review-quotas",
          "      Harvesters",
          "        - impl-harvesters",
          "",
        ].join("\n"),
      );
      // No top-level "Spice quotas" remains.
      const json = JSON.parse((await tms("context", "list", "--json")).stdout);
      expect(json.contexts.map((c: { contextKey: string }) => c.contextKey)).toEqual(["Atreides"]);
    });
  });

  describe("Scenario: Moving to the top level", () => {
    test('"--top" makes "Spice quotas" a top-level context', async () => {
      const tms = cli(server);
      expect((await tms("context", "adopt", "Atreides / Arrakis / Spice quotas", "--session", "impl-quotas")).exitCode).toBe(0);
      expect(await tms("context", "move", "Atreides / Arrakis / Spice quotas", "--top")).toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "",
      });
      expect((await tms("context", "list")).stdout).toBe(
        ["Atreides (archived)", "  Arrakis (archived)", "Spice quotas", "  - impl-quotas", ""].join("\n"),
      );
    });
  });

  describe("refusals", () => {
    let tms: ReturnType<typeof cli>;
    const listed = async () => (await tms("context", "list")).stdout;

    beforeAll(async () => {
      tms = cli(server);
      expect((await tms("context", "adopt", "Atreides / Arrakis", "--session", "impl-quotas")).exitCode).toBe(0);
      expect((await tms("context", "adopt", "Spice quotas", "--session", "review-quotas")).exitCode).toBe(0);
      expect((await tms("context", "adopt", "Atreides / Spice quotas", "--session", "impl-harvesters")).exitCode).toBe(0);
      expect((await tms("context", "release", "--session", "impl-harvesters")).exitCode).toBe(0);
    });

    test("Scenario: A move into itself is refused: it exits 1, and no \"Dunes\" was created", async () => {
      const before = await listed();
      expect(await tms("context", "move", "Atreides", "--under", "Atreides / Arrakis / Dunes")).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: 'tms: cannot move "Atreides" under "Atreides / Arrakis / Dunes": that is inside it\n',
      });
      expect(await listed()).toBe(before);
    });

    test("Scenario: A name already taken at the destination is refused, naming the path that exists", async () => {
      const before = await listed();
      expect(before).toBe(
        ["Atreides", "  Arrakis", "    - impl-quotas", "  Spice quotas (archived)", "Spice quotas", "  - review-quotas", ""].join("\n"),
      );
      expect(await tms("context", "move", "Spice quotas", "--under", "Atreides")).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: 'tms: "Atreides / Spice quotas" already exists, archived; --replace-archived clears it\n',
      });
      expect(await listed()).toBe(before);
    });

    test("a refusal leaves the store as it was, the membership of a session that has ended included", async () => {
      const ENDED = "55555555-5555-4555-8555-555555555555";
      const db = openStore({ XDG_STATE_HOME: tms.stateHome });
      try {
        adopt(db, ENDED, ["Atreides", "Arrakis"], 100);
      } finally {
        db.close();
      }
      for (const args of [
        ["Harkonnen", "--top"],
        ["Atreides", "--under", "Atreides / Arrakis / Dunes"],
        ["Spice quotas", "--under", "Atreides"],
      ]) {
        expect({ args, exitCode: (await tms("context", "move", ...args)).exitCode }).toEqual({ args, exitCode: 1 });
        const after = openStore({ XDG_STATE_HOME: tms.stateHome });
        try {
          expect({ args, members: readContexts(after).members.map((row) => row.tmsId) }).toEqual({
            args,
            members: expect.arrayContaining([ENDED]),
          });
        } finally {
          after.close();
        }
      }
      // The next command that is not refused drops it.
      expect((await tms("context", "move", "Atreides / Arrakis", "--under", "Atreides")).exitCode).toBe(0);
      const after = openStore({ XDG_STATE_HOME: tms.stateHome });
      try {
        expect(readContexts(after).members.map((row) => row.tmsId)).not.toContain(ENDED);
      } finally {
        after.close();
      }
    });

    test('a flag-like name is refused by every command, so none is created that move cannot address', async () => {
      const before = await listed();
      expect(await tms("context", "adopt", "--top", "--session", "impl-quotas")).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: 'tms: invalid path "--top": context key 1 starts with "--"\n',
      });
      expect((await tms("context", "move", "Atreides", "--under=--dunes")).stderr).toBe(
        'tms: invalid path "--dunes": context key 1 starts with "--"\n',
      );
      expect(await listed()).toBe(before);
    });

    test("a path that does not exist exits 1 naming it, and creates nothing", async () => {
      const before = await listed();
      const ran = await tms("context", "move", "Harkonnen", "--under", "Giedi Prime");
      expect(ran).toEqual({ exitCode: 1, stdout: "", stderr: 'tms: no context "Harkonnen"\n' });
      expect(await listed()).toBe(before);
    });

    test("a move to where the context already is prints nothing and exits 0", async () => {
      const before = await listed();
      expect(await tms("context", "move", "Atreides / Arrakis", "--under", "Atreides")).toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "",
      });
      expect(await listed()).toBe(before);
    });

    test("with no store, it exits 1 naming the path, and creates no store", async () => {
      const fresh = cli(server);
      expect(await fresh("context", "move", "Atreides", "--top")).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: 'tms: no context "Atreides"\n',
      });
      expect(existsSync(storeOf(fresh.stateHome))).toBe(false);
    });

    test("a bad path or destination is refused before anything is read", async () => {
      expect((await tms("context", "move", "Atreides / / Arrakis", "--top")).stderr).toBe(
        'tms: invalid path "Atreides / / Arrakis": context key 2 is empty\n',
      );
      expect((await tms("context", "move", "Atreides", "--under", "Caladan //")).stderr).toBe(
        'tms: invalid path "Caladan //": context key 2 is empty\n',
      );
    });
  });

  describe("--replace-archived", () => {
    const ok = async (ran: Promise<{ exitCode: number; stderr: string }>) => {
      const { exitCode, stderr } = await ran;
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
    };
    const payload = (agentId: string) =>
      JSON.stringify({ v: 1, mod: "0.1.0", session_id: agentId, config_dir: "/home/paul/.claude", cwd: "/home/paul/sietch" });
    /** A `tms` from inside `name`, sharing the state and config of `admin`. */
    const from = (name: string, admin: Cli) =>
      cli(server, { session: name, env: { XDG_STATE_HOME: admin.stateHome, TMS_CONFIG_PATH: admin.configPath } });
    const FREMEN_REFUSED = {
      exitCode: 1,
      stdout: "",
      stderr: 'tms: "Fremen / Arrakis" already exists, archived; --replace-archived clears it\n',
    };

    let tms: Cli;
    let before: { list: string; history: string };
    /**
     * "Atreides / Arrakis" with a title, a member and context history. "Fremen" holds an archived
     * "Arrakis", with an archived "Sietch" inside it and context history in both. "Harkonnen" holds
     * an "Arrakis" with a live member.
     */
    beforeAll(async () => {
      server.tmux("new-session", "-d", "-s", "impl-sietch");
      tms = cli(server);
      await ok(tms("context", "adopt", "Atreides / Arrakis", "--session", "impl-quotas"));
      await ok(tms("context", "title", "Atreides / Arrakis", "Spice quotas"));
      await ok(from("impl-quotas", tms).withStdin(payload(AGENT_A), "agent", "start"));
      await ok(tms("context", "adopt", "Fremen / Arrakis", "--session", "review-quotas"));
      await ok(tms("context", "adopt", "Fremen / Arrakis / Sietch", "--session", "impl-sietch"));
      await ok(from("review-quotas", tms).withStdin(payload(AGENT_B), "agent", "start"));
      await ok(from("impl-sietch", tms).withStdin(payload(AGENT_C), "agent", "start"));
      await ok(tms("context", "release", "--session", "review-quotas"));
      await ok(tms("context", "release", "--session", "impl-sietch"));
      await ok(tms("context", "adopt", "Harkonnen / Arrakis", "--session", "impl-harvesters"));
      before = {
        list: (await tms("context", "list")).stdout,
        history: (await tms("context", "history", "Atreides / Arrakis")).stdout,
      };
    });
    afterAll(() => {
      server.tmux("kill-session", "-t", "=impl-sietch");
    });

    test('"Fremen" holds an archived "Arrakis" with context history, and "Harkonnen" an "Arrakis" with a live member', async () => {
      expect(before.list).toBe(
        [
          "Atreides",
          "  Arrakis — Spice quotas",
          "    - impl-quotas",
          "Fremen (archived)",
          "  Arrakis (archived)",
          "    Sietch (archived)",
          "Harkonnen",
          "  Arrakis",
          "    - impl-harvesters",
          "",
        ].join("\n"),
      );
      expect(before.history).toContain(AGENT_A);
      const archived = (await tms("context", "history", "Fremen / Arrakis")).stdout;
      expect(archived).toContain(AGENT_B);
      expect(archived).toContain(AGENT_C);
    });

    describe("Scenario: The command names the flag only for an archived context in the way", () => {
      test('under "Fremen" without the flag it exits 1 and names --replace-archived', async () => {
        expect(await tms("context", "move", "Atreides / Arrakis", "--under", "Fremen")).toEqual(FREMEN_REFUSED);
        expect((await tms("context", "list")).stdout).toBe(before.list);
      });

      test('under "Harkonnen" it exits 1 without naming the flag, with --replace-archived too', async () => {
        const taken = { exitCode: 1, stdout: "", stderr: 'tms: "Harkonnen / Arrakis" already exists\n' };
        expect(await tms("context", "move", "Atreides / Arrakis", "--under", "Harkonnen", "--replace-archived")).toEqual(taken);
        expect(await tms("context", "move", "Atreides / Arrakis", "--under", "Harkonnen")).toEqual(taken);
        expect((await tms("context", "list")).stdout).toBe(before.list);
      });
    });

    describe("Scenario: The command line replaces an archived context only when asked", () => {
      test("without the flag it is refused, and the archived context keeps its context history", async () => {
        expect(await tms("context", "move", "Atreides / Arrakis", "--under", "Fremen")).toEqual(FREMEN_REFUSED);
        expect((await tms("context", "list")).stdout).toBe(before.list);
        expect((await tms("context", "history", "Fremen / Arrakis")).stdout).toContain(AGENT_B);
      });

      test("with --replace-archived the context is moved and the archived one is cleared", async () => {
        expect(await tms("context", "move", "Atreides / Arrakis", "--under", "Fremen", "--replace-archived")).toEqual({
          exitCode: 0,
          stdout: "",
          stderr: "",
        });
        expect((await tms("context", "list")).stdout).toBe(
          [
            "Atreides (archived)",
            "Fremen",
            "  Arrakis — Spice quotas",
            "    - impl-quotas",
            "Harkonnen",
            "  Arrakis",
            "    - impl-harvesters",
            "",
          ].join("\n"),
        );
        // The history of the moved context under its new path, and nothing of the cleared one.
        const after = await tms("context", "history", "Fremen / Arrakis");
        expect(after.exitCode).toBe(0);
        expect(after.stdout).toBe(before.history.replaceAll("Atreides / Arrakis", "Fremen / Arrakis"));
        expect(after.stdout).not.toContain(AGENT_B);
        expect(after.stdout).not.toContain(AGENT_C);
        expect(await tms("context", "history", "Fremen / Arrakis / Sietch")).toEqual({
          exitCode: 1,
          stdout: "",
          stderr: 'tms: no context "Fremen / Arrakis / Sietch"\n',
        });
        expect(await tms("context", "history", "Atreides / Arrakis")).toEqual({
          exitCode: 1,
          stdout: "",
          stderr: 'tms: no context "Atreides / Arrakis"\n',
        });
      });
    });

    test("the flag may stand anywhere after move, and with nothing in the way the move is a plain move", async () => {
      const fresh = cli(server);
      await ok(fresh("context", "adopt", "Atreides / Arrakis", "--session", "impl-quotas"));
      expect(await fresh("context", "move", "--replace-archived", "Atreides / Arrakis", "--top", "--replace-archived")).toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "",
      });
      expect((await fresh("context", "list")).stdout).toBe(["Arrakis", "  - impl-quotas", "Atreides (archived)", ""].join("\n"));
    });
  });

  describe("usage", () => {
    test("move without exactly one of --under and --top, or with anything else, prints the usage and exits 2", async () => {
      const tms = cli(server);
      for (const args of [
        ["Atreides"],
        ["Atreides", "--top", "--under", "Caladan"],
        ["Atreides", "--under"],
        ["Atreides", "--under="],
        ["--top"],
        ["Atreides", "Caladan", "--top"],
        ["Atreides", "--top", "--json"],
        ["Atreides", "--top", "--session", "impl-quotas"],
        ["Atreides", "--undr", "Caladan"],
        ["Atreides", "--under", "--top"],
        ["Atreides", "--under", "--json"],
        ["Atreides", "--under", "--session"],
        ["Atreides", "--under", "--replace-archived"],
        ["Atreides", "--replace-archived"],
        ["Atreides", "--top", "--replace-archived=yes"],
        ["Atreides", "--under", "--under"],
        ["Atreides", "--under", "Caladan", "--under", "Arrakis"],
        ["Atreides", "--under=Caladan", "--under", "Arrakis"],
      ]) {
        const ran = await tms("context", "move", ...args);
        expect({ args, exitCode: ran.exitCode }).toEqual({ args, exitCode: 2 });
        expect(ran.stderr).toContain('tms context move "<path>" (--under "<path>" | --top) [--replace-archived]');
      }
      expect(existsSync(storeOf(tms.stateHome))).toBe(false);
    });

    test('to the other context commands, "--under" and "--top" are arguments like any other', async () => {
      const tms = cli(server);
      expect((await tms("context", "adopt", "Atreides", "--session", "impl-quotas")).exitCode).toBe(0);
      expect(await tms("context", "title", "Atreides", "--top")).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect((await tms("context", "list")).stdout).toBe("Atreides — --top\n  - impl-quotas\n");
    });

    test("the other context commands take no extra --under, --top or --replace-archived", async () => {
      const tms = cli(server);
      for (const args of [
        ["adopt", "Atreides", "--session", "impl-quotas", "--top"],
        ["adopt", "Atreides", "--session", "impl-quotas", "--under", "Caladan"],
        ["title", "Atreides", "Text", "--top"],
        ["release", "--session", "impl-quotas", "--top"],
        ["list", "--under", "Caladan"],
        ["adopt", "Atreides", "--session", "impl-quotas", "--replace-archived"],
        ["release", "--session", "impl-quotas", "--replace-archived"],
        ["list", "--replace-archived"],
      ]) {
        const ran = await tms("context", ...args);
        expect({ args, exitCode: ran.exitCode }).toEqual({ args, exitCode: 2 });
      }
      expect(existsSync(storeOf(tms.stateHome))).toBe(false);
    });
  });
});
