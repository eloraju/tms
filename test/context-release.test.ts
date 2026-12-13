import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contextTree, renderTree } from "../src/contexts";
import { openStore } from "../src/store";
import { adopt, readContexts, release } from "../src/store/contexts";
import { cli, ENTRY, hasTmux, type Server, startServer } from "./helpers/e2e";

const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});
const freshStore = (): Database => {
  const dir = mkdtempSync(join(tmpdir(), "tms-release-"));
  scratchDirs.push(dir);
  return openStore({ TMS_STATE_PATH: join(dir, "tms.db") });
};

const SCRATCH = "11111111-1111-4111-8111-111111111111";
const QUOTAS = "22222222-2222-4222-8222-222222222222";

const memberRows = (db: Database, tmsId: string) =>
  db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM members WHERE tms_id = ?").get(tmsId)!.n;
const recordedAt = (db: Database, name: string) =>
  db.query<{ at: number }, [string]>("SELECT recorded_at AS at FROM contexts WHERE context_key = ?").get(name)!.at;
const rendered = (db: Database) => {
  const rows = readContexts(db);
  return renderTree(contextTree(rows.contexts, rows.members, new Map()));
};

describe("Scenario: A member is released", () => {
  const db = freshStore();
  adopt(db, SCRATCH, ["Atreides", "Caladan"], 100);
  release(db, SCRATCH, 200);

  test("the store holds no member row for it", () => {
    expect(memberRows(db, SCRATCH)).toBe(0);
  });

  test('"Caladan" and "Atreides" still exist and are archived', () => {
    expect(rendered(db)).toBe("Atreides (archived)\n  Caladan (archived)\n");
  });

  test("the context left is recorded at the time of the release, and only that one", () => {
    expect(recordedAt(db, "Caladan")).toBe(200);
    expect(recordedAt(db, "Atreides")).toBe(100);
  });
});

describe("release", () => {
  test("an id that is in no context changes nothing", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Atreides", "Arrakis"], 100);
    release(db, SCRATCH, 200);
    expect(memberRows(db, QUOTAS)).toBe(1);
    expect(recordedAt(db, "Arrakis")).toBe(100);
  });

  test("other members of the context left stay", () => {
    const db = freshStore();
    adopt(db, SCRATCH, ["Atreides", "Caladan"], 100);
    adopt(db, QUOTAS, ["Atreides", "Caladan"], 100);
    release(db, SCRATCH, 200);
    expect(memberRows(db, QUOTAS)).toBe(1);
  });
});

describe.skipIf(!hasTmux)("tms context release", () => {
  let server: Server;

  beforeAll(() => {
    server = startServer("context-release");
    for (const name of ["scratch", "impl-quotas", "loose"]) server.tmux("new-session", "-d", "-s", name);
  });
  afterAll(() => server.kill());

  const tmsIdOf = (name: string) => server.tmux("show-options", "-qv", "-t", `=${name}:`, "@tms_id");

  describe("Scenario: Taking a session out", () => {
    test('"scratch" is in no context after it is taken out', async () => {
      const tms = cli(server);
      expect((await tms("context", "adopt", "Atreides / Caladan", "--session", "scratch")).exitCode).toBe(0);
      expect((await tms("context", "adopt", "Atreides / Arrakis", "--session", "impl-quotas")).exitCode).toBe(0);
      expect(await tms("context", "release", "--session", "scratch")).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect((await tms("context", "list")).stdout).toBe(
        ["Atreides", "  Arrakis", "    - impl-quotas", "  Caladan (archived)", ""].join("\n"),
      );
      const json = JSON.parse((await tms("context", "list", "--json")).stdout);
      const members = JSON.stringify(json).match(/"scratch"/g);
      expect(members).toBeNull();
    });

    test("the caller's own session is released when no session is named", async () => {
      const tms = cli(server, { session: "impl-quotas" });
      expect((await tms("context", "adopt", "Atreides / Arrakis")).exitCode).toBe(0);
      expect(await tms("context", "release")).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect((await tms("context", "list")).stdout).toBe("Atreides (archived)\n  Arrakis (archived)\n");
    });
  });

  describe("Scenario: Releasing a session that is in no context", () => {
    test('it prints nothing, exits 0, and the session still has no "@tms_id"', async () => {
      const tms = cli(server, { session: "loose" });
      expect(tmsIdOf("loose")).toBe("");
      expect(await tms("context", "release")).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(tmsIdOf("loose")).toBe("");
      expect(existsSync(join(tms.stateHome, "tms", "tms.db"))).toBe(false);
    });

    test("a session with an id but no context, in an existing store, prints nothing and exits 0", async () => {
      const tms = cli(server);
      expect((await tms("context", "adopt", "Atreides", "--session", "scratch")).exitCode).toBe(0);
      expect((await tms("context", "release", "--session", "scratch")).exitCode).toBe(0);
      expect(await tms("context", "release", "--session", "scratch")).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    });
  });

  describe("Scenario: An unknown session is refused", () => {
    test("it exits 1 with a message naming that session", async () => {
      const tms = cli(server);
      expect(await tms("context", "release", "--session", "giedi-prime")).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: 'tms: no session "giedi-prime"\n',
      });
    });
  });

  describe("usage", () => {
    test("release with an argument or a flag it does not take prints the usage and exits 2", async () => {
      const tms = cli(server);
      for (const args of [["Atreides"], ["--json", "--session", "scratch"], ["--session"], ["--sesion", "scratch"]]) {
        const ran = await tms("context", "release", ...args);
        expect({ args, exitCode: ran.exitCode }).toEqual({ args, exitCode: 2 });
        expect(ran.stderr).toContain("tms context release [--session <name>]");
      }
    });
  });
});

describe.skipIf(!hasTmux)("tmsIdOf", () => {
  let server: Server;

  beforeAll(() => {
    server = startServer("context-release-id");
    server.tmux("new-session", "-d", "-s", "scratch");
    server.tmux("new-session", "-d", "-s", "impl-quotas");
    server.tmux("set-option", "-t", "=scratch:", "@tms_id", SCRATCH);
    server.tmux("set-option", "-t", "=impl-quotas:", "@tms_id", QUOTAS);
  });
  afterAll(() => server.kill());

  /** tmsIdOf for a session found by name, after `between` ran: in a process of its own, on the test's server. */
  async function idAfter(name: string, between: string[][]): Promise<unknown> {
    const tmuxModule = join(ENTRY, "..", "tmux", "index.ts");
    const code = `
      const { sessionByName, tmsIdOf } = await import(${JSON.stringify(tmuxModule)});
      const ref = await sessionByName(${JSON.stringify(name)});
      if (!ref) throw new Error("no session");
      console.log("ready");
      for await (const line of console) if (line === "go") break;
      console.log(JSON.stringify(await tmsIdOf(ref)));
      process.exit(0);`;
    const proc = Bun.spawn(["bun", "-e", code], {
      env: { ...process.env, TMUX: `${server.socket()},0,0`, TMUX_PANE: "" },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let out = "";
    // The session is looked up first; the changes happen after that and before its id is read.
    while (!out.includes("ready\n")) {
      const { value, done } = await stdout.read();
      if (done) throw new Error(await new Response(proc.stderr).text());
      out += decoder.decode(value, { stream: true });
    }
    for (const args of between) server.tmux(...args);
    proc.stdin.write("go\n");
    await proc.stdin.end();
    for (let chunk = await stdout.read(); !chunk.done; chunk = await stdout.read()) out += decoder.decode(chunk.value, { stream: true });
    if ((await proc.exited) !== 0) throw new Error(await new Response(proc.stderr).text());
    return JSON.parse(out.slice(out.indexOf("ready\n") + "ready\n".length));
  }

  test("reads the session it was given even after a rename, and not one that took its old name", async () => {
    const id = await idAfter("scratch", [
      ["rename-session", "-t", "=scratch:", "scratch-v2"],
      ["rename-session", "-t", "=impl-quotas:", "scratch"],
    ]);
    expect(id).toBe(SCRATCH);
  });

  test('is "" for a session with no id of its own, even when one is set globally', async () => {
    server.tmux("new-session", "-d", "-s", "loose");
    server.tmux("set-option", "-g", "@tms_id", "33333333-3333-4333-8333-333333333333");
    try {
      expect(await idAfter("loose", [])).toBe("");
    } finally {
      server.tmux("set-option", "-gu", "@tms_id");
    }
  });

  test("is null for a session that has ended", async () => {
    server.tmux("new-session", "-d", "-s", "gone");
    expect(await idAfter("gone", [["kill-session", "-t", "=gone:"]])).toBeNull();
  });
});
