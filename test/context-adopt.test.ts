import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "../src/store";
import { adopt } from "../src/store/contexts";
import { cli, hasTmux, type Server, startServer } from "./helpers/e2e";

const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});

/** A fresh store in a directory of its own. */
function freshStore(): Database {
  const dir = mkdtempSync(join(tmpdir(), "tms-adopt-"));
  scratchDirs.push(dir);
  return openStore({ TMS_STATE_PATH: join(dir, "tms.db") });
}

const QUOTAS = "11111111-1111-4111-8111-111111111111";
const MELANGE = "22222222-2222-4222-8222-222222222222";

interface Row {
  id: number;
  parentId: number | null;
  name: string;
  recordedAt: number;
}
const contexts = (db: Database) =>
  db
    .query<Row, []>("SELECT id, parent_id AS parentId, context_key AS name, recorded_at AS recordedAt FROM contexts ORDER BY id")
    .all();
/** Each context as its path, e.g. "Atreides/Arrakis". */
const paths = (db: Database) => {
  const rows = contexts(db);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const pathOf = (row: Row): string => {
    const parent = row.parentId === null ? undefined : byId.get(row.parentId);
    return parent ? `${pathOf(parent)}/${row.name}` : row.name;
  };
  return rows.map(pathOf).sort();
};
/** The path of every context the id is a member of. */
const membershipOf = (db: Database, tmsId: string) => {
  const rows = db
    .query<{ contextId: number }, [string]>("SELECT context_id AS contextId FROM members WHERE tms_id = ?")
    .all(tmsId);
  const all = contexts(db);
  const byId = new Map(all.map((row) => [row.id, row]));
  const pathOf = (id: number): string => {
    const row = byId.get(id)!;
    return row.parentId === null ? row.name : `${pathOf(row.parentId)}/${row.name}`;
  };
  return rows.map((row) => pathOf(row.contextId));
};
const recordedAt = (db: Database, name: string) => contexts(db).find((row) => row.name === name)?.recordedAt;

describe("Scenario: Missing levels are created", () => {
  const db = freshStore();
  adopt(db, QUOTAS, ["Atreides", "Arrakis", "Spice quotas"], 1000);

  test('the store holds "Atreides", "Arrakis" inside it and "Spice quotas" inside that', () => {
    expect(paths(db)).toEqual(["Atreides", "Atreides/Arrakis", "Atreides/Arrakis/Spice quotas"]);
  });

  test('the id is a member of "Spice quotas"', () => {
    expect(membershipOf(db, QUOTAS)).toEqual(["Atreides/Arrakis/Spice quotas"]);
  });

  test("each new level is recorded at the time of the adoption", () => {
    expect(contexts(db).map((row) => row.recordedAt)).toEqual([1000, 1000, 1000]);
  });
});

describe("Scenario: Existing levels are reused", () => {
  const db = freshStore();
  adopt(db, QUOTAS, ["Atreides", "Arrakis", "Spice quotas"], 1000);
  adopt(db, MELANGE, ["Atreides", "Arrakis", "Melange"], 2000);

  test('there is still one "Atreides" and one "Arrakis", and "Arrakis" holds "Spice quotas" and "Melange"', () => {
    expect(paths(db)).toEqual([
      "Atreides",
      "Atreides/Arrakis",
      "Atreides/Arrakis/Melange",
      "Atreides/Arrakis/Spice quotas",
    ]);
  });

  test("both ids keep their own membership", () => {
    expect(membershipOf(db, QUOTAS)).toEqual(["Atreides/Arrakis/Spice quotas"]);
    expect(membershipOf(db, MELANGE)).toEqual(["Atreides/Arrakis/Melange"]);
  });

  test("context keys are matched exactly: a level that differs in case is a new context", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Atreides"], 1000);
    adopt(db, MELANGE, ["atreides"], 2000);
    expect(paths(db)).toEqual(["Atreides", "atreides"]);
  });

  test("a top-level context key and the same one lower down are different contexts", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Arrakis"], 1000);
    adopt(db, MELANGE, ["Atreides", "Arrakis"], 2000);
    expect(paths(db)).toEqual(["Arrakis", "Atreides", "Atreides/Arrakis"]);
  });
});

describe("Scenario: Adopting again moves the session", () => {
  const db = freshStore();
  adopt(db, QUOTAS, ["Atreides", "Caladan"], 1000);
  adopt(db, QUOTAS, ["Atreides", "Arrakis"], 2000);

  test('it is a member of "Arrakis" and of no other context', () => {
    expect(membershipOf(db, QUOTAS)).toEqual(["Atreides/Arrakis"]);
  });

  test('"Caladan" still exists', () => {
    expect(paths(db)).toContain("Atreides/Caladan");
  });

  test("the context joined and the context left are both recorded at the time of the move", () => {
    expect(recordedAt(db, "Arrakis")).toBe(2000);
    expect(recordedAt(db, "Caladan")).toBe(2000);
    // Only the ends of the move: the parent they share is not touched.
    expect(recordedAt(db, "Atreides")).toBe(1000);
  });

  test("adopting into the context it is already in keeps one membership, and the time it joined", () => {
    adopt(db, QUOTAS, ["Atreides", "Arrakis"], 3000);
    expect(membershipOf(db, QUOTAS)).toEqual(["Atreides/Arrakis"]);
    expect(recordedAt(db, "Arrakis")).toBe(3000);
    const adoptedAt = db.query("SELECT adopted_at AS at FROM members WHERE tms_id = ?").get(QUOTAS) as { at: number };
    expect(adoptedAt.at).toBe(2000);
  });
});

describe("adopt", () => {
  test("a failure part-way leaves the store as it was", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Atreides"], 1000);
    db.run(
      "CREATE TRIGGER no_melange BEFORE INSERT ON contexts WHEN NEW.context_key = 'Melange' BEGIN SELECT RAISE(ABORT, 'no'); END",
    );
    expect(() => adopt(db, QUOTAS, ["Atreides", "Arrakis", "Melange"], 2000)).toThrow("no");
    expect(paths(db)).toEqual(["Atreides"]);
    expect(membershipOf(db, QUOTAS)).toEqual(["Atreides"]);
  });
});

describe.skipIf(!hasTmux)("tms context adopt", () => {
  let server: Server;

  beforeAll(() => {
    server = startServer("context-adopt");
    for (const name of ["impl-quotas", "scratch", "plan-quotas"]) server.tmux("new-session", "-d", "-s", name);
  });
  afterAll(() => server.kill());

  const storeOf = (stateHome: string) => join(stateHome, "tms", "tms.db");

  describe("Scenario: Bad input is refused and changes nothing", () => {
    test("an empty context key in the path: exits 1 with a message about the empty context key, and creates no store", async () => {
      const tms = cli(server, { session: "scratch" });
      const ran = await tms("context", "adopt", "Atreides / / Spice quotas");
      expect(ran).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: 'tms: invalid path "Atreides / / Spice quotas": context key 2 is empty\n',
      });
      expect(existsSync(storeOf(tms.stateHome))).toBe(false);
    });

    test("--session naming a session that does not exist: exits 1 naming it, and creates no store", async () => {
      const tms = cli(server, { session: "scratch" });
      const ran = await tms("context", "adopt", "Atreides / Arrakis", "--session", "sardaukar");
      expect(ran).toEqual({ exitCode: 1, stdout: "", stderr: 'tms: no session "sardaukar"\n' });
      expect(existsSync(storeOf(tms.stateHome))).toBe(false);
    });

    test("an existing store gets no context either", async () => {
      const tms = cli(server, { session: "scratch" });
      expect((await tms("context", "adopt", "Caladan")).exitCode).toBe(0);
      expect((await tms("context", "adopt", "Atreides //", "--session", "impl-quotas")).exitCode).toBe(1);
      expect((await tms("context", "adopt", "Atreides", "--session", "sardaukar")).exitCode).toBe(1);
      expect((await tms("context", "list")).stdout).toBe("Caladan\n  - scratch\n");
    });

    test("--session with an empty value, or another flag as its value, is a usage error, not a session name", async () => {
      const tms = cli(server, { session: "scratch" });
      for (const args of [["--session"], ["--session="], ["--session", ""], ["--session", "--json"], ["--session=--json"]]) {
        const ran = await tms("context", "adopt", "Atreides", ...args);
        expect({ args, exitCode: ran.exitCode }).toEqual({ args, exitCode: 2 });
        expect((await tms("context", "list", ...args)).exitCode).toBe(2);
      }
      expect(existsSync(storeOf(tms.stateHome))).toBe(false);
    });

    test("a session whose id another session also carries: exits 1 naming both, and creates no store", async () => {
      const shared = startServer("context-adopt-shared");
      try {
        shared.tmux("new-session", "-d", "-s", "impl-quotas");
        shared.tmux("new-session", "-d", "-s", "impl-copy");
        for (const name of ["impl-quotas", "impl-copy"]) {
          shared.tmux("set-option", "-t", `=${name}:`, "@tms_id", QUOTAS);
        }
        const tms = cli(shared);
        const ran = await tms("context", "adopt", "Atreides", "--session", "impl-quotas");
        expect(ran.exitCode).toBe(1);
        expect(ran.stderr).toContain(`"impl-copy", "impl-quotas" share @tms_id ${QUOTAS}`);
        expect(existsSync(storeOf(tms.stateHome))).toBe(false);
      } finally {
        shared.kill();
      }
    });

    test("outside tmux and without --session: exits 1 and says to pass --session", async () => {
      const tms = cli(server, { env: { TMUX: "" } });
      const ran = await tms("context", "adopt", "Atreides");
      expect(ran.exitCode).toBe(1);
      expect(ran.stderr).toContain("--session");
      expect(existsSync(storeOf(tms.stateHome))).toBe(false);
    });
  });

  describe("Scenario: Adopting creates the path", () => {
    test('"impl-quotas" is listed under "Atreides / Arrakis / Spice quotas", and "scratch" in no context', async () => {
      const tms = cli(server, { session: "plan-quotas" });
      const adopted = await tms("context", "adopt", "Atreides / Arrakis / Spice quotas", "--session", "impl-quotas");
      expect(adopted).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect((await tms("context", "list")).stdout).toBe(
        ["Atreides", "  Arrakis", "    Spice quotas", "      - impl-quotas", ""].join("\n"),
      );
      const listed = JSON.stringify(JSON.parse((await tms("context", "list", "--json")).stdout));
      expect(listed).not.toContain("scratch");
    });

    test("without --session, the caller's own session is adopted", async () => {
      const tms = cli(server, { session: "plan-quotas" });
      expect((await tms("context", "adopt", "Atreides/Arrakis")).exitCode).toBe(0);
      expect((await tms("context", "list")).stdout).toBe(
        ["Atreides", "  Arrakis", "    - plan-quotas", ""].join("\n"),
      );
    });
  });

  describe("Scenario: A renamed session stays a member", () => {
    test('after renaming "impl-quotas" to "impl-quotas-v2", the new name is listed under "Spice quotas"', async () => {
      server.tmux("new-session", "-d", "-s", "impl-rename");
      const tms = cli(server);
      const adopted = await tms("context", "adopt", "Atreides / Arrakis / Spice quotas", "--session", "impl-rename");
      expect(adopted.exitCode).toBe(0);
      server.tmux("rename-session", "-t", "=impl-rename:", "impl-rename-v2");
      expect((await tms("context", "list")).stdout).toBe(
        ["Atreides", "  Arrakis", "    Spice quotas", "      - impl-rename-v2", ""].join("\n"),
      );
    });
  });

  describe("usage", () => {
    test("adopt with no path, two paths, or an unknown flag prints the usage and exits 2", async () => {
      const tms = cli(server, { session: "scratch" });
      const cases = [[], ["A", "B"], ["A", "--jsno"], ["A", "--json"]].map((rest) => ["context", "adopt", ...rest]);
      for (const args of cases) {
        const ran = await tms(...args);
        expect({ args, exitCode: ran.exitCode }).toEqual({ args, exitCode: 2 });
        expect(ran.stderr).toContain('tms context adopt "<path>" [--session <name>]');
      }
      expect(existsSync(storeOf(tms.stateHome))).toBe(false);
    });

    test("list does not take --session", async () => {
      const ran = await cli(server)("context", "list", "--session", "scratch");
      expect(ran.exitCode).toBe(2);
    });
  });
});
