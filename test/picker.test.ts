import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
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
  // The sessions view leaves out the current session, so the picker is opened from a third one.
  // null opens it from no session, so tmux picks the current one itself.
  const open = (session: string | null = "giedi", runner: Cli = tms) => {
    const p = picker(runner, server, session === null ? {} : { session });
    opened.push(p);
    return p;
  };

  beforeAll(async () => {
    for (const name of ["arrakis", "caladan", "giedi"]) server.tmux("new-session", "-d", "-s", name, "cat");
    // One adopted session, so the contexts view has a heading to fold.
    expect((await tms("context", "adopt", "Dune", "--session", "arrakis")).exitCode).toBe(0);
    // These tests drive the sessions view and the contexts view, so the config opens in the sessions view.
    await Bun.write(tms.configPath, JSON.stringify({ views: ["sessions", "contexts"] }));
  });

  test("the picker's screen shows both sessions in the sessions view", async () => {
    const p = open();
    expect(await p.shows("all sessions ·", 5000)).toBe(true);
    expect(await p.shows("caladan")).toBe(true);
    expect(p.screen()).toContain("arrakis");
    // The current session is the one given to the helper, so the sessions view leaves it out.
    expect(p.screen()).not.toContain("giedi");
  });

  test("keys reach the picker: one flips to the contexts view and one folds a heading", async () => {
    const p = open();
    expect(await p.shows("all sessions ·", 5000)).toBe(true);
    p.press("C-t");
    expect(await p.shows("┌─ last attached")).toBe(true);
    expect(await p.shows("giedi (current)")).toBe(true);
    // The contexts view opens unfolded; the cursor starts on the current session, after the heading.
    expect(await p.shows("▾ Dune")).toBe(true);
    expect(p.screen()).toContain("arrakis");
    p.press("Home");
    expect(await p.shows("▌▾ Dune")).toBe(true);

    p.press("h");
    expect(await p.shows("▸ Dune (1)")).toBe(true);
    const folded = p.screen();
    expect(folded).not.toContain("arrakis");
    expect(folded).toContain("caladan");
    expect(folded).toContain("giedi");
  });

  test("Scenario: The view key never reaches a tree view", async () => {
    // A runner of its own, with no configuration file.
    const fresh = cli(server);
    rmSync(fresh.configPath);
    const p = open("giedi", fresh);
    expect(await p.shows("┌─ last attached", 5000)).toBe(true);
    const first = title(p.screen());
    const titles = [first];
    for (let i = 0; i < 5; i++) {
      const before = title(p.screen());
      p.press("C-t");
      expect(await until(() => title(p.screen()) !== before)).toBe(true);
      const now = title(p.screen());
      if (now === first) break;
      titles.push(now);
    }
    expect(titles).toEqual(["last attached", "all sessions · last attached"]);
    for (const t of titles) expect(t).not.toContain("tree");
  });

  test("Scenario: A configuration that still names the tree view", async () => {
    const fresh = cli(server);
    await Bun.write(
      fresh.configPath,
      JSON.stringify({ views: ["tree", "sessions"], keys: { treeView: ["2"] }, tree: { reposRoot: "~/src" } }),
    );
    const p = picker(fresh, server, { session: "giedi", width: 320 });
    opened.push(p);
    // The defaults: the picker opens in the contexts view.
    expect(await p.shows("┌─ last attached", 5000)).toBe(true);
    expect(await p.shows("using defaults")).toBe(true);
    const footer = p.screen().split("\n").find((line) => line.includes("using defaults"))!;
    expect(footer).toContain(`config ${fresh.configPath} has errors:`);
    // Each name is quoted as the schema quotes any other unknown name, and nothing more is said of a tree view.
    expect(footer).toContain('/: unknown key "tree"');
    expect(footer).toContain('/keys: unknown key "treeView"');
    expect(footer).toContain('/views/0: must be one of "sessions", "contexts"');
    expect(footer).not.toMatch(/tree view/i);
  });

  test("closing stops the picker's server and the picker, and leaves the test's own server", async () => {
    const before = server.socket();
    const pickers = () => readdirSync(dirname(before)).filter((f) => f.startsWith(`tms-picker-${process.pid}-`));
    const others = pickers();
    const p = open(null);
    expect(await p.shows("all sessions ·", 5000)).toBe(true);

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
    expect(await p.shows("┌─ last attached", 5000)).toBe(true);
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
    expect(await p.shows("┌─ last attached", 5000)).toBe(true);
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
    await Bun.write(fresh.configPath, JSON.stringify({ views: ["sessions", "contexts"] }));

    const p = open("giedi", fresh);
    expect(await p.shows("all sessions ·", 5000)).toBe(true);
    expect(await p.shows("arrakis")).toBe(true);
    expect(p.screen()).toContain("caladan");
    expect(p.screen()).toContain("contexts not shown: tms is older than its store");
  });
});

/** The title of the session pane, from its top border: `all sessions · last attached`. */
function title(screen: string): string {
  return /┌─ (.*?) ─/.exec(screen.split("\n")[0] ?? "")?.[1] ?? "";
}

/** Whether a process runs, by signal 0, which checks without sending anything. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The sessions view's cursor after a rename, a kill and a create: a server of its own, since these change its sessions. */
describe.skipIf(!hasTmux)("Scenario: The list keeps its cursor without the tree view", () => {
  const fleet = startServer("tms-picker-list-cursor");
  const tms = cli(fleet);
  const pickers: Picker[] = [];

  afterAll(() => {
    for (const p of pickers) p.close();
    fleet.kill();
  });

  beforeAll(async () => {
    for (const name of ["geary", "dauntless", "invincible", "warspite", "black-jack"]) {
      fleet.tmux("new-session", "-d", "-s", name, "cat");
    }
    // The sessions view is the only view, sorted by name so that the rows keep their order.
    await Bun.write(
      tms.configPath,
      JSON.stringify({ views: ["sessions"], sessions: { sortOrder: ["name"] }, newSession: { switch: false } }),
    );
  });

  const open = () => {
    const p = picker(tms, fleet, { session: "black-jack" });
    pickers.push(p);
    return p;
  };
  /** The session on the cursor's row. */
  const cursor = (p: Picker) => /▌\s*(?:\(\w\)\s*)?(\S+)/.exec(p.screen().split("\n").find((l) => l.includes("▌")) ?? "")?.[1];

  test("a renamed session keeps the cursor", async () => {
    const p = open();
    expect(await p.shows("all sessions ·", 5000)).toBe(true);
    expect(await p.shows("warspite")).toBe(true);
    p.press("j");
    expect(await until(() => cursor(p) === "geary")).toBe(true);
    p.press("r", "C-u", "geary-flagship", "Enter");
    expect(await p.shows("geary-flagship")).toBe(true);
    expect(await until(() => cursor(p) === "geary-flagship")).toBe(true);
  });

  test("a kill leaves the cursor on the row that took the killed one's place", async () => {
    const p = open();
    expect(await p.shows("all sessions ·", 5000)).toBe(true);
    expect(await p.shows("warspite")).toBe(true);
    p.press("j", "j");
    expect(await until(() => cursor(p) === "invincible")).toBe(true);
    p.press("x");
    expect(await p.shows("invincible?")).toBe(true);
    p.press("y");
    expect(await until(() => !p.screen().includes("invincible"))).toBe(true);
    expect(await until(() => cursor(p) === "warspite")).toBe(true);
  });

  test("a created session gets the cursor", async () => {
    const p = open();
    expect(await p.shows("all sessions ·", 5000)).toBe(true);
    expect(await p.shows("warspite")).toBe(true);
    p.press("n", "courageous", "Enter");
    expect(await p.shows("courageous")).toBe(true);
    expect(await until(() => cursor(p) === "courageous")).toBe(true);
  });
});

/** The views' titles, the view key's hint and the key overview: a server of its own, so its counts are the fixture's. */
describe.skipIf(!hasTmux)("the two views in the new words", () => {
  const fleet = startServer("tms-picker-view-words");
  const tms = cli(fleet);
  const pickers: Picker[] = [];
  const open = (runner: Cli = tms) => {
    const p = picker(runner, fleet, { session: "giedi", width: 200 });
    pickers.push(p);
    return p;
  };
  /** The last line of the screen: the footer. */
  const footer = (p: Picker) => p.screen().trimEnd().split("\n").at(-1) ?? "";

  afterAll(() => {
    for (const p of pickers) p.close();
    fleet.kill();
  });

  beforeAll(async () => {
    for (const name of ["arrakis", "caladan", "impl-quotas", "review-quotas", "giedi"]) {
      fleet.tmux("new-session", "-d", "-s", name, "cat");
    }
    expect((await tms("context", "adopt", "Dune", "--session", "arrakis")).exitCode).toBe(0);
    // No configuration file: the defaults.
    rmSync(tms.configPath, { force: true });
  });

  test("Scenario: The picker opens in the contexts view and one key flips", async () => {
    const p = open();
    expect(await p.shows("▾ Dune", 5000)).toBe(true);
    expect(title(p.screen())).toBe("last attached");
    expect(p.screen()).not.toContain("contexts ·");
    // The footer says the config file is missing until the first key press.
    p.press("j");
    expect(await until(() => footer(p).includes("^t sessions ·"))).toBe(true);

    p.press("C-t");
    expect(await p.shows("┌─ all sessions · last attached ─")).toBe(true);
    expect(footer(p)).toContain("^t contexts ·");
    expect(p.screen()).not.toContain("▾ Dune");

    p.press("?");
    expect(await p.shows("flip to the other view")).toBe(true);
    const overview = p.screen();
    expect(overview).toMatch(/\bsearch\b/);
    expect(overview).not.toContain("list");
    expect(overview).not.toContain("(list and contexts views)");

    p.press("?");
    expect(await until(() => !p.screen().includes("flip to the other view"))).toBe(true);
    p.press("C-t");
    expect(await p.shows("▾ Dune")).toBe(true);
    expect(title(p.screen())).toBe("last attached");
  });

  test("Scenario: Searching the sessions view still counts the matches", async () => {
    const p = open();
    expect(await p.shows("▾ Dune", 5000)).toBe(true);
    p.press("C-t");
    expect(await p.shows("┌─ all sessions · last attached ─")).toBe(true);
    p.press("/", "quotas");
    // Four sessions besides the current one, two of them with "quotas" in their name.
    expect(await p.shows("┌─ all sessions · last attached · 2/4 ─")).toBe(true);
  });

  test("Scenario: The configuration calls the flat view the sessions view", async () => {
    const configured = cli(fleet);
    await Bun.write(
      configured.configPath,
      JSON.stringify({ views: ["sessions", "contexts"], keys: { sessionsView: ["meta+1"] }, sessions: { sortOrder: ["name"] } }),
    );
    const p = open(configured);
    expect(await p.shows("┌─ all sessions · name ─", 5000)).toBe(true);
    // The names in the left pane, top down.
    const names = p.screen().split("\n").slice(1).flatMap((row) => /^│[▌ ](\S+)/.exec(row)?.[1] ?? []);
    expect(names).toEqual(["arrakis", "caladan", "impl-quotas", "review-quotas"]);

    p.press("C-t");
    // The contexts view prints no name in its title, only the sort order.
    expect(await until(() => title(p.screen()) === "name")).toBe(true);
    p.press("M-1");
    expect(await p.shows("┌─ all sessions · name ─")).toBe(true);
  });

  test("Scenario: The old word is unknown", async () => {
    const opens = async (config: unknown) => {
      const runner = cli(fleet);
      await Bun.write(runner.configPath, JSON.stringify(config));
      const p = picker(runner, fleet, { session: "giedi", width: 320 });
      pickers.push(p);
      // The defaults: the contexts view, whose title is only the first sort order.
      expect(await until(() => title(p.screen()) === "last attached", 5000)).toBe(true);
      expect(await p.shows("using defaults")).toBe(true);
      return { runner, footer: footer(p) };
    };
    // The form of the warning for any unknown name.
    const nonsense = await opens({ nonsense: 1 });
    expect(nonsense.footer).toContain(`config ${nonsense.runner.configPath} has errors: /: unknown key "nonsense"; using defaults`);

    const cases: [unknown, string][] = [
      [{ views: ["list", "contexts"] }, '/views/0: must be one of "sessions", "contexts"'],
      [{ keys: { listView: ["meta+1"] } }, '/keys: unknown key "listView"'],
      [{ list: { pinNeedsMe: false } }, '/: unknown key "list"'],
    ];
    for (const [config, error] of cases) {
      const { runner, footer } = await opens(config);
      expect(footer).toContain(`config ${runner.configPath} has errors: ${error}; using defaults`);
    }
  }, 30_000);

  test("Scenario: The hint is left out with one view", async () => {
    const sessionsOnly = cli(fleet);
    await Bun.write(sessionsOnly.configPath, JSON.stringify({ views: ["sessions"] }));
    const p = open(sessionsOnly);
    expect(await p.shows("┌─ all sessions · last attached ─", 5000)).toBe(true);
    expect(await until(() => footer(p).includes("sort"))).toBe(true);
    expect(footer(p)).not.toContain("^t");
    expect(footer(p)).not.toMatch(/\b(sessions|contexts) ·/);
  });
});
