import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contextTree, renderTree } from "../src/contexts";
import type { SessionRow } from "../src/session-id";
import { openStore } from "../src/store";
import { adopt, moveContext, readContexts, release, setTitle } from "../src/store/contexts";
import { cli, hasTmux, type Server, startServer } from "./helpers/e2e";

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
  const db = freshStore();
  adopt(db, QUOTAS, ["Spice quotas"], 100);
  adopt(db, REVIEW, ["Atreides", "Spice quotas"], 100);
  release(db, REVIEW, 100);
  const before = rendered(db);

  test("the move is refused with a message naming the path that exists", () => {
    expect(moveContext(db, ["Spice quotas"], ["Atreides"], 200)).toEqual({
      refused: "taken",
      message: '"Atreides / Spice quotas" already exists',
    });
  });

  test("both contexts are where they were", () => {
    expect(rendered(db)).toBe(before);
    expect(before).toBe(["Atreides (archived)", "  Spice quotas (archived)", "Spice quotas", "  - 11111111", ""].join("\n"));
    expect(contextRow(db, "Spice quotas").map((row) => row.recordedAt)).toEqual([100, 100]);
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
        stderr: 'tms: "Atreides / Spice quotas" already exists\n',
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
        ["Atreides", "--under", "--under"],
        ["Atreides", "--under", "Caladan", "--under", "Arrakis"],
        ["Atreides", "--under=Caladan", "--under", "Arrakis"],
      ]) {
        const ran = await tms("context", "move", ...args);
        expect({ args, exitCode: ran.exitCode }).toEqual({ args, exitCode: 2 });
        expect(ran.stderr).toContain('tms context move "<path>" (--under "<path>" | --top)');
      }
      expect(existsSync(storeOf(tms.stateHome))).toBe(false);
    });

    test('to the other context commands, "--under" and "--top" are arguments like any other', async () => {
      const tms = cli(server);
      expect((await tms("context", "adopt", "Atreides", "--session", "impl-quotas")).exitCode).toBe(0);
      expect(await tms("context", "title", "Atreides", "--top")).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect((await tms("context", "list")).stdout).toBe("Atreides — --top\n  - impl-quotas\n");
    });

    test("the other context commands take no extra --under or --top", async () => {
      const tms = cli(server);
      for (const args of [
        ["adopt", "Atreides", "--session", "impl-quotas", "--top"],
        ["adopt", "Atreides", "--session", "impl-quotas", "--under", "Caladan"],
        ["title", "Atreides", "Text", "--top"],
        ["release", "--session", "impl-quotas", "--top"],
        ["list", "--under", "Caladan"],
      ]) {
        const ran = await tms("context", ...args);
        expect({ args, exitCode: ran.exitCode }).toEqual({ args, exitCode: 2 });
      }
      expect(existsSync(storeOf(tms.stateHome))).toBe(false);
    });
  });
});
