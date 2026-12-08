import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../src/commands/shared";
import { cli, ENTRY, hasTmux, isolatedEnv, startServer } from "./helpers/e2e";
import { oldWords } from "./helpers/old-words";

const server = startServer("tms-shared");

afterAll(() => {
  server.kill();
});

/** Runs tms with state, config and data directories of its own and no server to reach. */
function tms(args: string[], env: Record<string, string> = {}) {
  const run = Bun.spawnSync(["bun", ENTRY, ...args], {
    env: { ...isolatedEnv(join(server.dir, "outside")), TMUX: "", TMUX_PANE: "", ...env },
  });
  return { code: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString() };
}

describe("parseArgs", () => {
  test("value flags in either form and boolean flags, in any position", () => {
    expect(parseArgs(["--json", "list", "--all", "--session=loot"], ["session"], ["json", "all"], { unknown: "ignore" })).toEqual({
      values: { session: "loot" },
      flags: { json: true, all: true },
      positional: ["list"],
    });
    expect(parseArgs(["set", "--session", "loot", "ticket", "0388"], ["session"], ["json", "all"], { unknown: "ignore" })).toEqual({
      values: { session: "loot" },
      flags: { json: false, all: false },
      positional: ["set", "ticket", "0388"],
    });
  });

  test("an empty value counts as not given", () => {
    expect(parseArgs(["list", "--session="], ["session"], [], { unknown: "ignore" }).values).toEqual({});
  });

  test("unknown flags are dropped with ignore and stay positional with keep", () => {
    const args = ["set", "note", "--wip", "--base=dev", "--json=1"];
    expect(parseArgs(args, ["session"], ["json"], { unknown: "ignore" })).toEqual({
      values: {},
      flags: { json: false },
      positional: ["set", "note"],
    });
    expect(parseArgs(args, ["session"], ["json"], { unknown: "keep" })).toEqual({
      values: {},
      flags: { json: false },
      positional: ["set", "note", "--wip", "--base=dev", "--json=1"],
    });
  });
});

describe("Scenario: tms speaks in the new words", () => {
  test("the help calls a context's handle its context key and its one line its title, and uses neither old word", () => {
    const ran = tms(["help"]);
    expect({ code: ran.code, stderr: ran.stderr }).toEqual({ code: 0, stderr: "" });
    // The context commands' part: from the first of them to the next group, which is config.
    const from = ran.stdout.indexOf("  tms context ");
    const to = ran.stdout.indexOf("  tms config");
    expect(from).toBeGreaterThan(-1);
    expect(to).toBeGreaterThan(from);
    const help = ran.stdout.slice(from, to);
    expect(help).toContain("tms context adopt");
    expect(help).toContain("tms context title");
    expect(help).toContain("context key");
    expect(help).toContain("title");
    expect(help).toContain("--session <name>");
    expect(oldWords(help)).toEqual([]);
  });

  test("adopting with a path that has an empty level is refused in terms of a context key, and creates no store", () => {
    const stateHome = join(server.dir, "new-words-state");
    const ran = tms(["context", "adopt", "Atreides / / Arrakis"], { XDG_STATE_HOME: stateHome });
    expect(ran).toEqual({
      code: 1,
      stdout: "",
      stderr: 'tms: invalid path "Atreides / / Arrakis": context key 2 is empty\n',
    });
    expect(existsSync(join(stateHome, "tms", "tms.db"))).toBe(false);
  });
});

describe("failures", () => {
  const INVALID =
    'tms: invalid key "Spice-Quota": lowercase letters, digits and underscores, starting with a letter, at most 64 characters\n';

  test("an invalid key prints one tms: line to stderr and exits 1", () => {
    for (const args of [
      ["meta", "get", "Spice-Quota"],
      ["meta", "unset", "Spice-Quota"],
      ["meta", "set", "Spice-Quota", "1"],
    ]) {
      expect(tms(args)).toEqual({ code: 1, stdout: "", stderr: INVALID });
    }
  });

  test("no --session outside tmux is an error that names the flag", () => {
    expect(tms(["meta", "list"], { TMUX: "" })).toEqual({
      code: 1,
      stdout: "",
      stderr: "tms: not in tmux (pass --session <name>)\n",
    });
  });
});

describe.skipIf(!hasTmux)("tms meta on a live session", () => {
  const run = cli(server);
  const live = async (args: string[]) => {
    const { exitCode, stdout, stderr } = await run(...args);
    return { code: exitCode, stdout, stderr };
  };

  beforeAll(() => {
    server.tmux("new-session", "-d", "-s", "arrakis", "cat");
    server.tmux("new-session", "-d", "-s", "caladan", "cat");
  });

  test("a value that looks like a flag is stored as it was typed", async () => {
    for (const value of ["--wip", "--base=dev", "--json=1"]) {
      expect((await live(["meta", "set", "note", value, "--session", "arrakis"])).code).toBe(0);
      expect((await live(["meta", "get", "note", "--session", "arrakis"])).stdout).toBe(`${value}\n`);
    }
  });

  test("--session, --json and --all are accepted in any position", async () => {
    await live(["meta", "set", "house", "atreides", "--session=caladan"]);
    expect((await live(["meta", "--json", "--session=caladan", "list"])).stdout).toBe((await live(["meta", "list", "--json", "--session", "caladan"])).stdout);
    expect(JSON.parse((await live(["meta", "list", "--session", "caladan", "--json"])).stdout)).toEqual({ house: "atreides" });
    expect(JSON.parse((await live(["meta", "--all", "list", "--json"])).stdout).caladan).toEqual({ house: "atreides" });
  });

  test("a session that does not exist is an error", async () => {
    expect(await live(["meta", "list", "--session", "giedi"])).toEqual({
      code: 1,
      stdout: "",
      stderr: 'tms: no session "giedi"\n',
    });
  });
});
