import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ContextNode, contextTree, renderTree } from "../src/contexts";
import { openStore } from "../src/store";
import { adopt, readContexts, setTitle } from "../src/store/contexts";
import { cli, hasTmux, type Server, startServer } from "./helpers/e2e";

const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});
const freshStore = (): Database => {
  const dir = mkdtempSync(join(tmpdir(), "tms-title-"));
  scratchDirs.push(dir);
  return openStore({ TMS_STATE_PATH: join(dir, "tms.db") });
};

const QUOTAS = "11111111-1111-4111-8111-111111111111";
const CALADAN = "22222222-2222-4222-8222-222222222222";

/** Every context in the store by its path, e.g. "Atreides/Arrakis", and its title. */
function titles(db: Database): Record<string, string | null> {
  const rows = readContexts(db);
  const out: Record<string, string | null> = {};
  const walk = (node: ContextNode) => {
    out[node.path.join("/")] = node.description;
    node.contexts.forEach(walk);
  };
  contextTree(rows.contexts, rows.members, new Map()).forEach(walk);
  return out;
}
const recordedAt = (db: Database, name: string) =>
  db.query<{ at: number }, [string]>("SELECT recorded_at AS at FROM contexts WHERE context_key = ?").get(name)!.at;

describe("Scenario: A title is set and shown", () => {
  const db = freshStore();
  adopt(db, QUOTAS, ["Atreides", "Arrakis", "Spice quotas"], 100);
  const found = setTitle(db, ["Atreides", "Arrakis", "Spice quotas"], "Quota rules for the harvesters", 200);

  test("the context at the path is found", () => {
    expect(found).toBe(true);
  });

  test('the rendered row for "Spice quotas" shows that text after the name', () => {
    const rows = readContexts(db);
    expect(renderTree(contextTree(rows.contexts, rows.members, new Map()))).toBe(
      [
        "Atreides (archived)",
        "  Arrakis (archived)",
        "    Spice quotas — Quota rules for the harvesters (archived)",
        "",
      ].join("\n"),
    );
  });

  test('"Atreides" and "Arrakis" have no title', () => {
    expect(titles(db)).toEqual({
      Atreides: null,
      "Atreides/Arrakis": null,
      "Atreides/Arrakis/Spice quotas": "Quota rules for the harvesters",
    });
  });

  test("setting it records the context, and only that one", () => {
    expect(recordedAt(db, "Spice quotas")).toBe(200);
    expect(recordedAt(db, "Arrakis")).toBe(100);
  });

  test("a title can be set on any level", () => {
    expect(setTitle(db, ["Atreides"], "The great house", 300)).toBe(true);
    expect(titles(db).Atreides).toBe("The great house");
  });
});

describe("Scenario: An empty text clears it", () => {
  test("the context has no title", () => {
    const db = freshStore();
    adopt(db, CALADAN, ["Atreides", "Caladan"], 100);
    setTitle(db, ["Atreides", "Caladan"], "The ancestral world", 200);
    expect(setTitle(db, ["Atreides", "Caladan"], null, 300)).toBe(true);
    expect(titles(db)["Atreides/Caladan"]).toBeNull();
  });
});

describe("setTitle", () => {
  test("a path that does not exist is not found, and no context is created", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Atreides", "Arrakis"], 100);
    for (const path of [["Atreides", "Giedi Prime"], ["Harkonnen"], ["Atreides", "Arrakis", "Spice quotas"]]) {
      expect({ path, found: setTitle(db, path, "Anything", 200) }).toEqual({ path, found: false });
    }
    expect(titles(db)).toEqual({ Atreides: null, "Atreides/Arrakis": null });
  });
});

describe.skipIf(!hasTmux)("tms context title", () => {
  let server: Server;

  beforeAll(() => {
    server = startServer("context-title");
    for (const name of ["impl-quotas", "review-quotas"]) server.tmux("new-session", "-d", "-s", name);
  });
  afterAll(() => server.kill());

  const storeOf = (stateHome: string) => join(stateHome, "tms", "tms.db");
  const storedTitles = (stateHome: string) => {
    const db = openStore({ XDG_STATE_HOME: stateHome });
    try {
      return titles(db);
    } finally {
      db.close();
    }
  };

  describe("Scenario: A title is set and shown", () => {
    test("it prints nothing, and the list shows the text after the name", async () => {
      const tms = cli(server);
      expect((await tms("context", "adopt", "Atreides / Arrakis / Spice quotas", "--session", "impl-quotas")).exitCode).toBe(0);
      const ran = await tms("context", "title", "Atreides/Arrakis/Spice quotas", "  Quota rules for the harvesters ");
      expect(ran).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect((await tms("context", "list")).stdout).toBe(
        ["Atreides", "  Arrakis", "    Spice quotas — Quota rules for the harvesters", "      - impl-quotas", ""].join("\n"),
      );
      const json = JSON.parse((await tms("context", "list", "--json")).stdout);
      expect(json.contexts[0].description).toBeNull();
      expect(json.contexts[0].contexts[0].contexts[0].description).toBe("Quota rules for the harvesters");
    });
  });

  describe("Scenario: An empty text clears it", () => {
    test("the context has no title", async () => {
      const tms = cli(server);
      expect((await tms("context", "adopt", "Atreides / Caladan", "--session", "review-quotas")).exitCode).toBe(0);
      expect((await tms("context", "title", "Atreides / Caladan", "The ancestral world")).exitCode).toBe(0);
      expect(await tms("context", "title", "Atreides / Caladan", "")).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(storedTitles(tms.stateHome)["Atreides/Caladan"]).toBeNull();
      expect((await tms("context", "list")).stdout).toBe("Atreides\n  Caladan\n    - review-quotas\n");
    });
  });

  describe("Scenario: Bad input is refused", () => {
    let tms: ReturnType<typeof cli>;

    beforeAll(async () => {
      tms = cli(server);
      expect((await tms("context", "adopt", "Atreides / Arrakis", "--session", "impl-quotas")).exitCode).toBe(0);
      expect((await tms("context", "title", "Atreides / Arrakis", "The desert planet")).exitCode).toBe(0);
    });

    test("a path that does not exist exits 1 naming the path, and no context was created", async () => {
      const ran = await tms("context", "title", "Atreides / Giedi Prime", "Anything");
      expect(ran).toEqual({ exitCode: 1, stdout: "", stderr: 'tms: no context "Atreides / Giedi Prime"\n' });
      expect(storedTitles(tms.stateHome)).toEqual({ Atreides: null, "Atreides/Arrakis": "The desert planet" });
    });

    test("a refusal leaves the store as it was, the membership of a session that has ended included", async () => {
      const ENDED = "44444444-4444-4444-8444-444444444444";
      const db = openStore({ XDG_STATE_HOME: tms.stateHome });
      try {
        adopt(db, ENDED, ["Atreides", "Arrakis"], 100);
      } finally {
        db.close();
      }
      const ran = await tms("context", "title", "Atreides / Giedi Prime", "Anything");
      expect(ran.exitCode).toBe(1);
      expect(ran.stderr).toBe('tms: no context "Atreides / Giedi Prime"\n');
      const after = openStore({ XDG_STATE_HOME: tms.stateHome });
      try {
        expect(readContexts(after).members.map((row) => row.tmsId)).toContain(ENDED);
      } finally {
        after.close();
      }
    });

    test("a text that holds a line break exits 1, and the title is unchanged", async () => {
      for (const text of ["Line one\nline two", "Trailing break\n", "Carriage\rreturn"]) {
        const ran = await tms("context", "title", "Atreides / Arrakis", text);
        expect({ text, ran }).toEqual({
          text,
          ran: { exitCode: 1, stdout: "", stderr: "tms: invalid title: it must be one line, with no control or invisible characters\n" },
        });
      }
      expect(storedTitles(tms.stateHome)["Atreides/Arrakis"]).toBe("The desert planet");
    });

    test("with no store, it exits 1 naming the path, and creates no store", async () => {
      const fresh = cli(server);
      const ran = await fresh("context", "title", "Atreides", "Anything");
      expect(ran.exitCode).toBe(1);
      expect(ran.stderr).toBe('tms: no context "Atreides"\n');
      expect(existsSync(storeOf(fresh.stateHome))).toBe(false);
    });

    test("a bad path is refused before anything is read", async () => {
      const ran = await tms("context", "title", "Atreides / / Arrakis", "Anything");
      expect(ran.exitCode).toBe(1);
      expect(ran.stderr).toBe('tms: invalid path "Atreides / / Arrakis": name 2 is empty\n');
    });
  });

  describe("a text that looks like a flag", () => {
    test("is a title like any other", async () => {
      const tms = cli(server);
      expect((await tms("context", "adopt", "Atreides", "--session", "impl-quotas")).exitCode).toBe(0);
      for (const text of ["--json", "--session=impl-quotas", "--session", "--top"]) {
        const ran = await tms("context", "title", "Atreides", text);
        expect({ text, ran }).toEqual({ text, ran: { exitCode: 0, stdout: "", stderr: "" } });
        expect(storedTitles(tms.stateHome).Atreides).toBe(text);
      }
    });
  });

  describe("usage", () => {
    test("title with too few or too many arguments, or a flag it does not take, prints the usage and exits 2", async () => {
      const tms = cli(server);
      for (const args of [
        ["Atreides"],
        ["Atreides", "Text", "More"],
        ["Atreides", "Text", "--json"],
        ["Atreides", "Text", "--session", "impl-quotas"],
        ["Atreides", "Text", "--titl"],
      ]) {
        const ran = await tms("context", "title", ...args);
        expect({ args, exitCode: ran.exitCode }).toEqual({ args, exitCode: 2 });
        expect(ran.stderr).toContain('tms context title "<path>" "<text>"');
      }
      expect(existsSync(storeOf(tms.stateHome))).toBe(false);
    });
  });
});

describe.skipIf(!hasTmux)("Scenario: An archived context comes back as it was", () => {
  let server: Server;

  beforeAll(() => {
    server = startServer("context-title-archived");
    server.tmux("new-session", "-d", "-s", "impl-quotas");
  });
  afterAll(() => server.kill());

  test('"Spice quotas" is archived with its parents when its only member ends, and comes back with its title', async () => {
    const tms = cli(server);
    expect((await tms("context", "adopt", "Atreides / Arrakis / Spice quotas", "--session", "impl-quotas")).exitCode).toBe(0);
    expect((await tms("context", "title", "Atreides / Arrakis / Spice quotas", "Quota rules for the harvesters")).exitCode).toBe(0);

    // A second session first, so that the server stays up when the first one ends.
    server.tmux("new-session", "-d", "-s", "impl-quotas-v2");
    server.tmux("kill-session", "-t", "=impl-quotas:");
    expect((await tms("context", "list")).stdout).toBe(
      [
        "Atreides (archived)",
        "  Arrakis (archived)",
        "    Spice quotas — Quota rules for the harvesters (archived)",
        "",
      ].join("\n"),
    );

    expect((await tms("context", "adopt", "Atreides / Arrakis / Spice quotas", "--session", "impl-quotas-v2")).exitCode).toBe(0);
    expect((await tms("context", "list")).stdout).toBe(
      ["Atreides", "  Arrakis", "    Spice quotas — Quota rules for the harvesters", "      - impl-quotas-v2", ""].join("\n"),
    );
  });
});
