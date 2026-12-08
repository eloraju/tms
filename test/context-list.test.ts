import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "../src/store";
import { cli, ENTRY, hasTmux, type Server, startServer } from "./helpers/e2e";

const QUOTAS_ID = "11111111-1111-4111-8111-111111111111";

describe.skipIf(!hasTmux)("tms context list", () => {
  let server: Server;

  beforeAll(() => {
    server = startServer("context-list");
    server.tmux("new-session", "-d", "-s", "impl-quotas");
    server.tmux("new-session", "-d", "-s", "scratch");
    server.tmux("set-option", "-t", "=impl-quotas:", "@tms_id", QUOTAS_ID);
  });
  afterAll(() => server.kill());

  const storeOf = (stateHome: string) => join(stateHome, "tms", "tms.db");

  describe("Scenario: An empty store lists nothing", () => {
    test("with no store, it prints nothing and exits 0", async () => {
      const tms = cli(server);
      expect(existsSync(storeOf(tms.stateHome))).toBe(false);
      expect(await tms("context", "list")).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(existsSync(storeOf(tms.stateHome))).toBe(false);
    });

    test('with --json, it prints an object whose "contexts" is an empty list', async () => {
      const ran = await cli(server)("context", "list", "--json");
      expect(ran.exitCode).toBe(0);
      expect(JSON.parse(ran.stdout)).toEqual({ contexts: [] });
    });

    test("with no tmux server, or no tmux, there are no live sessions, and that is not an error", () => {
      const dir = mkdtempSync(join(tmpdir(), "tms-context-"));
      try {
        const env = { ...process.env, TMS_STATE_PATH: join(dir, "tms.db"), TMUX: `${join(dir, "no-socket")},0,0`, TMUX_PANE: "" };
        // No server on the socket, and no tmux on the PATH at all.
        for (const extra of [{}, { PATH: join(dir, "no-bin") }]) {
          const ran = Bun.spawnSync([process.execPath, ENTRY, "context", "list", "--json"], { env: { ...env, ...extra } });
          expect(ran.stderr.toString()).toBe("");
          expect(ran.exitCode).toBe(0);
          expect(JSON.parse(ran.stdout.toString())).toEqual({ contexts: [] });
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("Scenario: The JSON form carries the same tree", () => {
    let tms: ReturnType<typeof cli>;

    beforeAll(() => {
      tms = cli(server);
      const db = openStore({ XDG_STATE_HOME: tms.stateHome });
      try {
        db.run(`INSERT INTO contexts (id, parent_id, context_key, title, recorded_at) VALUES
          (1, NULL, 'Atreides', NULL, 0),
          (2, 1, 'Caladan', NULL, 0),
          (3, 1, 'Arrakis', NULL, 0),
          (4, 3, 'Spice quotas', 'Quota rules for the harvesters', 0)`);
        db.run(`INSERT INTO members (tms_id, context_id, adopted_at) VALUES ('${QUOTAS_ID}', 4, 0)`);
      } finally {
        db.close();
      }
    });

    test("each context has its context key, path, title, archived flag, members and inner contexts", async () => {
      const ran = await tms("context", "list", "--json");
      expect(ran.exitCode).toBe(0);
      expect(JSON.parse(ran.stdout)).toEqual({
        contexts: [
          {
            contextKey: "Atreides",
            path: ["Atreides"],
            title: null,
            archived: false,
            members: [],
            contexts: [
              {
                contextKey: "Arrakis",
                path: ["Atreides", "Arrakis"],
                title: null,
                archived: false,
                members: [],
                contexts: [
                  {
                    contextKey: "Spice quotas",
                    path: ["Atreides", "Arrakis", "Spice quotas"],
                    title: "Quota rules for the harvesters",
                    archived: false,
                    members: [{ id: QUOTAS_ID, name: "impl-quotas" }],
                    contexts: [],
                  },
                ],
              },
              {
                contextKey: "Caladan",
                path: ["Atreides", "Caladan"],
                title: null,
                archived: true,
                members: [],
                contexts: [],
              },
            ],
          },
        ],
      });
    });

    test("the text form shows the same tree", async () => {
      expect((await tms("context", "list")).stdout).toBe(
        [
          "Atreides",
          "  Arrakis",
          "    Spice quotas — Quota rules for the harvesters",
          "      - impl-quotas",
          "  Caladan (archived)",
          "",
        ].join("\n"),
      );
    });
  });

  describe("Scenario: Commands outside the group leave the store alone", () => {
    test('"tms agent status", "tms meta list" and "tms next" create no store file', async () => {
      const tms = cli(server, { session: "scratch" });
      for (const args of [["agent", "status", "working"], ["agent", "status"], ["meta", "list"], ["next"]]) {
        const ran = await tms(...args);
        expect({ args, exitCode: ran.exitCode }).toEqual({ args, exitCode: 0 });
      }
      expect(existsSync(storeOf(tms.stateHome))).toBe(false);
      expect(existsSync(join(tms.stateHome, "tms"))).toBe(false);
    });
  });

  describe("usage", () => {
    test("list with an argument it does not take, or an unknown flag, prints the usage and exits 2", async () => {
      const tms = cli(server);
      for (const args of [["context", "list", "Atreides"], ["context", "list", "--jsno"], ["context"], ["context", "lst"]]) {
        const ran = await tms(...args);
        expect({ args, exitCode: ran.exitCode }).toEqual({ args, exitCode: 2 });
        expect(ran.stderr).toContain("tms context list [--json]");
      }
      expect(existsSync(storeOf(tms.stateHome))).toBe(false);
    });
  });
});

/** `tms context list` on a store at `path`, with no tmux server; `pipe` is a shell command stdout goes through. */
function listAt(path: string, pipe = "cat") {
  const ran = Bun.spawnSync(["sh", "-c", `"$BUN" "$ENTRY" context list | ${pipe}`], {
    env: { ...process.env, BUN: process.execPath, ENTRY, TMS_STATE_PATH: path, TMUX: `${path}.no-socket,0,0`, TMUX_PANE: "" },
  });
  return { exitCode: ran.exitCode, stdout: ran.stdout.toString(), stderr: ran.stderr.toString() };
}

describe("reading the store", () => {
  let dir: string;
  let path: string;
  const CONTEXTS = 20_000;
  const lineOf = (i: number) => `Context ${String(i).padStart(5, "0")} (archived)\n`;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "tms-context-"));
    path = join(dir, "tms.db");
    const db = openStore({ TMS_STATE_PATH: path });
    try {
      const insert = db.prepare("INSERT INTO contexts (parent_id, context_key, recorded_at) VALUES (NULL, ?, 0)");
      db.transaction(() => {
        for (let i = 0; i < CONTEXTS; i++) insert.run(`Context ${String(i).padStart(5, "0")}`);
      })();
    } finally {
      db.close();
    }
  });
  afterAll(() => {
    chmodSync(dir, 0o755);
    chmodSync(path, 0o644);
    rmSync(dir, { recursive: true, force: true });
  });

  test("a long list reaches a slow reader whole", () => {
    const expected = Array.from({ length: CONTEXTS }, (_, i) => lineOf(i)).join("");
    const ran = listAt(path, "{ sleep 1; cat; }");
    expect(ran.stderr).toBe("");
    expect(ran.stdout.length).toBe(expected.length);
    expect(ran.stdout).toBe(expected);
  });

  test("a store another process is writing to is listed without waiting for it", () => {
    const writer = openStore({ TMS_STATE_PATH: path });
    try {
      writer.run("BEGIN IMMEDIATE");
      writer.run("INSERT INTO contexts (parent_id, context_key, recorded_at) VALUES (NULL, 'Uncommitted', 0)");
      const started = Date.now();
      const ran = listAt(path, "head -1");
      expect(Date.now() - started).toBeLessThan(2000);
      expect(ran.stderr).toBe("");
      expect(ran.stdout).toBe(lineOf(0));
    } finally {
      writer.run("ROLLBACK");
      writer.close();
    }
  });

  test("a store the user can only read, in a directory they can only read, is listed and left as it was", () => {
    const before = readdirSync(dir).sort();
    chmodSync(path, 0o444);
    chmodSync(dir, 0o555);
    try {
      const ran = listAt(path, "head -1");
      expect(ran.stderr).toBe("");
      expect(ran.stdout).toBe(lineOf(0));
    } finally {
      chmodSync(dir, 0o755);
      chmodSync(path, 0o644);
    }
    expect(readdirSync(dir).sort()).toEqual(before);
  });
});
