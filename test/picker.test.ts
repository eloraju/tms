import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { cli, hasTmux, picker, startServer, until, type Cli, type Picker } from "./helpers/e2e";

const server = startServer("tms-picker-e2e");
const opened: Picker[] = [];

afterAll(() => {
  for (const p of opened) p.close();
  server.kill();
});

describe.skipIf(!hasTmux)("the picker, driven through the helper", () => {
  const tms = cli(server);
  // The list leaves out the current session, so the picker is opened from a third one.
  // null opens it from no session, so tmux picks the current one itself.
  const open = (session: string | null = "giedi", runner: Cli = tms) => {
    const p = picker(runner, server, session === null ? {} : { session });
    opened.push(p);
    return p;
  };

  beforeAll(async () => {
    // The tree groups by folder under reposRoot: a real path, since the temp dir is a symlink on macOS.
    const repos = join(realpathSync(server.dir), "repos");
    for (const [name, repo] of [["arrakis", "dune"], ["caladan", "dune"], ["giedi", "harkonnen"]] as const) {
      mkdirSync(join(repos, repo), { recursive: true });
      server.tmux("new-session", "-d", "-s", name, "-c", join(repos, repo), "cat");
    }
    // These tests drive the list and the tree, so the config opens in the list.
    await Bun.write(tms.configPath, JSON.stringify({ views: ["list", "tree"], tree: { reposRoot: repos } }));
  });

  test("the picker's screen shows both sessions in the list view", async () => {
    const p = open();
    expect(await p.shows("sessions ·", 5000)).toBe(true);
    expect(await p.shows("caladan")).toBe(true);
    expect(p.screen()).toContain("arrakis");
    // The current session is the one given to the helper, so the list leaves it out.
    expect(p.screen()).not.toContain("giedi");
  });

  test("keys reach the picker: one cycles to the tree view and one folds a group", async () => {
    const p = open();
    expect(await p.shows("sessions ·", 5000)).toBe(true);
    p.press("C-t");
    expect(await p.shows("tree ·")).toBe(true);
    expect(await p.shows("giedi (current)")).toBe(true);
    // A group without the current session opens folded: unfold it first.
    p.press("j");
    expect(await p.shows("▌    ▸ dune")).toBe(true);
    p.press("l");
    expect(await p.shows("▾ dune")).toBe(true);
    expect(await p.shows("arrakis")).toBe(true);
    expect(p.screen()).toContain("caladan");

    p.press("h");
    expect(await p.shows("▸ dune")).toBe(true);
    const folded = p.screen();
    expect(folded).not.toContain("arrakis");
    expect(folded).not.toContain("caladan");
    expect(folded).toContain("giedi");
  });

  test("closing stops the picker's server and the picker, and leaves the test's own server", async () => {
    const before = server.socket();
    const pickers = () => readdirSync(dirname(before)).filter((f) => f.startsWith(`tms-picker-${process.pid}-`));
    const others = pickers();
    const p = open(null);
    expect(await p.shows("sessions ·", 5000)).toBe(true);

    const [socket] = pickers().filter((f) => !others.includes(f));
    expect(socket).toBeDefined();
    const ask = (format: string) =>
      Number(Bun.spawnSync(["tmux", "-S", join(dirname(before), socket!), "display-message", "-p", format]).stdout.toString());
    const pids = [ask("#{pid}"), ask("#{pane_pid}")];
    for (const pid of pids) expect(alive(pid)).toBe(true);

    p.close();
    expect(await until(() => !pids.some(alive))).toBe(true);
    expect(pickers()).not.toContain(socket);
    expect(server.run("has-session", "-t", "=arrakis").exitCode).toBe(0);
    expect(server.socket()).toBe(before);
  });

  test("Scenario: With nothing adopted the contexts view lists the sessions", async () => {
    // A runner of its own, with an empty config and no store.
    const fresh = cli(server);
    expect(existsSync(join(fresh.stateHome, "tms", "tms.db"))).toBe(false);
    const p = open("giedi", fresh);
    expect(await p.shows("┌─ contexts ·", 5000)).toBe(true);
    expect(await p.shows("arrakis")).toBe(true);
    const screen = p.screen();
    expect(screen).toContain("caladan");
    // No heading: nothing to fold.
    expect(screen).not.toContain("▾");
    expect(screen).not.toContain("▸");
    expect(screen).not.toContain("contexts not shown");
  });

  test("Scenario: A missing store stays missing", async () => {
    // A runner of its own, so that no other test's store is in the way. Its empty config opens
    // in the contexts view, the one view that reads the store.
    const fresh = cli(server);
    const store = join(fresh.stateHome, "tms", "tms.db");
    expect(existsSync(store)).toBe(false);
    const p = open("giedi", fresh);
    expect(await p.shows("contexts ·", 5000)).toBe(true);
    expect(await p.shows("arrakis")).toBe(true);
    expect(p.screen()).toContain("caladan");
    expect(existsSync(store)).toBe(false);
    expect(existsSync(dirname(store))).toBe(false);
  });

  test("Scenario: A store the picker cannot read does not stop it", async () => {
    const fresh = cli(server);
    const store = join(fresh.stateHome, "tms", "tms.db");
    mkdirSync(dirname(store), { recursive: true });
    // A schema version beyond any this tms knows, as a later tms would leave it.
    const db = new Database(store, { create: true });
    db.run("PRAGMA user_version = 999");
    db.close();
    // The store is read only for the contexts view.
    await Bun.write(fresh.configPath, JSON.stringify({ views: ["list", "contexts"] }));

    const p = open("giedi", fresh);
    expect(await p.shows("sessions ·", 5000)).toBe(true);
    expect(await p.shows("arrakis")).toBe(true);
    expect(p.screen()).toContain("caladan");
    expect(p.screen()).toContain("contexts not shown: tms is older than its store");
  });
});

/** Whether a process runs, by signal 0, which checks without sending anything. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
