import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { cli, hasTmux, picker, startServer } from "./helpers/e2e";

const server = startServer("tms-e2e");
// Stands in for a second test file: test files share one process.
const other = startServer("tms-e2e");

afterAll(() => {
  server.kill();
  other.kill();
});

describe.skipIf(!hasTmux)("the end-to-end helpers", () => {
  beforeAll(() => {
    server.tmux("new-session", "-d", "-s", "plan-quotas", "cat");
    server.tmux("new-session", "-d", "-s", "review-quotas", "cat");
    other.tmux("new-session", "-d", "-s", "plan-quotas", "cat");
  });

  test("a call can come from inside a chosen session", async () => {
    const tms = cli(server);
    expect((await tms("meta", "set", "role", "plan", "--session", "plan-quotas")).exitCode).toBe(0);
    expect((await tms("meta", "set", "role", "review", "--session", "review-quotas")).exitCode).toBe(0);

    expect(await cli(server, { session: "plan-quotas" })("meta", "get", "role")).toEqual({
      exitCode: 0,
      stdout: "plan\n",
      stderr: "",
    });
    expect((await cli(server, { session: "review-quotas" })("meta", "get", "role")).stdout).toBe("review\n");
  });

  test("a session that does not exist is the test's mistake, not a call from outside tmux", async () => {
    await expect(cli(server, { session: "giedi" })("meta", "list")).rejects.toThrow('no session "giedi"');
  });

  test("each server, state directory and config path is its own", async () => {
    expect(server.socket()).not.toBe(other.socket());
    for (const socket of [server.socket(), other.socket()]) expect(socket).not.toMatch(/\/default$/);
    expect((await cli(other)("meta", "set", "role", "other", "--session", "plan-quotas")).exitCode).toBe(0);
    expect((await cli(other, { session: "plan-quotas" })("meta", "get", "role")).stdout).toBe("other\n");
    expect((await cli(server, { session: "plan-quotas" })("meta", "get", "role")).stdout).toBe("plan\n");

    const a = cli(server);
    const b = cli(other);
    expect(a.stateHome).not.toBe(b.stateHome);
    expect(a.configPath).not.toBe(b.configPath);
    expect((await a("config", "path")).stdout).toBe(`${a.configPath}\n`);
    expect((await b("config", "path")).stdout).toBe(`${b.configPath}\n`);
  });

  test("nothing is written under the developer's own state, config or data directories", async () => {
    const tms = cli(server);
    for (const path of [tms.stateHome, tms.configPath]) expect(path.startsWith(server.dir)).toBe(true);
    expect(server.dir.startsWith(tmpdir())).toBe(true);
    expect((await tms("config", "path")).stdout).not.toBe(`${join(homedir(), ".config/tms/config.json")}\n`);
    // A config tms cannot use is logged under the state directory.
    await Bun.write(tms.configPath, JSON.stringify({ sardaukar: true }));
    const pane = server.tmux("display-message", "-p", "-t", "=plan-quotas:", "#{pane_id}");
    expect((await tms("agent", "status", "--pane", pane, "waiting")).exitCode).toBe(0);
    expect(existsSync(join(tms.stateHome, "tms"))).toBe(true);
    expect(readdirSync(join(tms.stateHome, "tms")).length).toBeGreaterThan(0);
    // `mod path` unpacks the mod under the data directory.
    const mod = (await tms("agent", "mod", "path")).stdout.trim();
    expect(mod.startsWith(server.dir)).toBe(true);
    expect(existsSync(mod)).toBe(true);
  });

  test("a picker opened from a session that does not exist is the test's mistake", () => {
    expect(() => picker(cli(server), server, { session: "giedi" })).toThrow('no session "giedi"');
  });

  test("a state directory or config path given in env is the one the runner reports", async () => {
    const dir = join(server.dir, "given");
    const tms = cli(server, { env: { XDG_STATE_HOME: join(dir, "state"), TMS_CONFIG_PATH: join(dir, "on.json") } });
    expect(tms.stateHome).toBe(join(dir, "state"));
    expect(tms.configPath).toBe(join(dir, "on.json"));
    expect(existsSync(tms.configPath)).toBe(false);
    expect((await tms("config", "path")).stdout).toBe(`${tms.configPath}\n`);
  });

  test("kill stops the server and leaves no socket behind", () => {
    const gone = startServer("tms-e2e");
    gone.tmux("new-session", "-d", "-s", "scratch", "cat");
    const socket = gone.socket();
    gone.kill();
    expect(gone.run("list-sessions").exitCode).not.toBe(0);
    expect(existsSync(socket)).toBe(false);
    expect(existsSync(gone.dir)).toBe(false);
  });

  test("what the server runs gets its state and config directories, not the developer's", () => {
    const saved = process.env.TMS_STATE_PATH;
    process.env.TMS_STATE_PATH = join(homedir(), ".local/state/tms/tms.db");
    const hooked = startServer("tms-e2e");
    if (saved === undefined) delete process.env.TMS_STATE_PATH;
    else process.env.TMS_STATE_PATH = saved;

    hooked.tmux("new-session", "-d", "-s", "scratch", "cat");
    const seen = hooked.tmux("run-shell", 'echo "$XDG_STATE_HOME|$XDG_CONFIG_HOME|${TMS_STATE_PATH-unset}"');
    hooked.kill();
    expect(seen).toBe(`${hooked.dir}/state|${hooked.dir}/config|unset`);
  });
});
