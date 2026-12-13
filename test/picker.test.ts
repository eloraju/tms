import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cli, hasTmux, picker, showsContextsView, startServer, unfoldAll, until, type Cli, type Picker } from "./helpers/e2e";

const server = startServer("tms-picker-e2e");
const opened: Picker[] = [];

afterEach(() => {
  for (const p of opened.splice(0)) p.close();
});

afterAll(() => {
  for (const p of opened.splice(0)) p.close();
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
    expect(await showsContextsView(p)).toBe(true);
    expect(await p.shows("giedi (current)")).toBe(true);
    // The current session is in no context, so the contexts view opens folded; unfolded by key, the
    // cursor is back on the current session, after the heading.
    await unfoldAll(p);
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
    expect(await showsContextsView(p, 5000)).toBe(true);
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
    expect(titles).toEqual(["", "all sessions · last attached"]);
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
    expect(await showsContextsView(p, 5000)).toBe(true);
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
    expect(await showsContextsView(p, 5000)).toBe(true);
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
    expect(await showsContextsView(p, 5000)).toBe(true);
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

  afterEach(() => {
    for (const p of pickers.splice(0)) p.close();
  });

  afterAll(() => {
    for (const p of pickers.splice(0)) p.close();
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
  const open = (runner: Cli = tms, session = "giedi") => {
    const p = picker(runner, fleet, { session, width: 200 });
    pickers.push(p);
    return p;
  };
  /** The last line of the screen: the footer. */
  const footer = (p: Picker) => p.screen().trimEnd().split("\n").at(-1) ?? "";

  afterEach(() => {
    for (const p of pickers.splice(0)) p.close();
  });

  afterAll(() => {
    for (const p of pickers.splice(0)) p.close();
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
    // Opened from a session in "Dune", so that its heading is unfolded.
    const p = open(tms, "arrakis");
    expect(await p.shows("▾ Dune", 5000)).toBe(true);
    expect(title(p.screen())).toBe("");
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
    expect(title(p.screen())).toBe("");
  });

  test("Scenario: Searching the sessions view still counts the matches", async () => {
    // Opened from a session in "Dune", so that its heading is unfolded.
    const p = open(tms, "arrakis");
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
    // The contexts view has an empty title: no name and no sort order.
    expect(await showsContextsView(p)).toBe(true);
    p.press("M-1");
    expect(await p.shows("┌─ all sessions · name ─")).toBe(true);
  });

  test("Scenario: The sessions view still sorts", async () => {
    const sorted = cli(fleet);
    await Bun.write(sorted.configPath, JSON.stringify({ views: ["sessions", "contexts"], sessions: { sortOrder: ["lastAttached", "name"] } }));
    const p = open(sorted);
    expect(await p.shows("┌─ all sessions · last attached ─", 5000)).toBe(true);
    expect(footer(p)).toContain("s sort ·");
    p.press("s");
    expect(await p.shows("┌─ all sessions · name ─")).toBe(true);
    // The rows follow it: the names in the left pane, top down, by name.
    const names = p.screen().split("\n").slice(1).flatMap((row) => /^│[▌ ](\S+)/.exec(row)?.[1] ?? []);
    expect(names).toEqual(["arrakis", "caladan", "impl-quotas", "review-quotas"]);
    expect(footer(p)).toContain("s sort ·");
  });

  test("Scenario: The old word is unknown", async () => {
    const opens = async (config: unknown) => {
      const runner = cli(fleet);
      await Bun.write(runner.configPath, JSON.stringify(config));
      const p = picker(runner, fleet, { session: "giedi", width: 320 });
      pickers.push(p);
      // The defaults: the contexts view, whose title is empty.
      expect(await showsContextsView(p, 5000)).toBe(true);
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

/** The preview, hidden until its key shows it: a server of its own, so its sessions leave the tests above alone. */
describe.skipIf(!hasTmux)("the preview is hidden until its key shows it", () => {
  const hidden = startServer("tms-picker-preview");
  // Longer than the 60 columns the session pane had beside the preview, shorter than the 160 of the picker.
  const LONG = "flagship-dauntless-geary-brings-the-alliance-fleet-home-through-syndic-space";
  // What giedi's pane holds, and so what its preview shows.
  const TEXT = "melange-harvest-report";
  const pickers: Picker[] = [];

  afterEach(() => {
    for (const p of pickers.splice(0)) p.close();
  });

  afterAll(() => {
    for (const p of pickers.splice(0)) p.close();
    hidden.kill();
  });

  beforeAll(() => {
    hidden.tmux("new-session", "-d", "-s", "giedi", `printf '%s\\n' ${TEXT}; cat`);
    for (const name of [LONG, "caladan"]) hidden.tmux("new-session", "-d", "-s", name, "cat");
  });

  /** A picker opened from giedi with a fresh state directory and `config`. */
  const open = async (config: unknown = {}, env: Record<string, string> = {}) => {
    const runner = cli(hidden);
    await Bun.write(runner.configPath, JSON.stringify(config));
    const p = picker(runner, hidden, { session: "giedi", width: 160, env });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows(LONG.slice(-6))).toBe(true);
    return p;
  };
  /** How many panes are side by side: the corners on the top line. */
  const panes = (p: Picker) => (p.screen().split("\n")[0]!.match(/┌/g) ?? []).length;
  const footer = (p: Picker) => p.screen().trimEnd().split("\n").at(-1) ?? "";

  test("Scenario: The preview is hidden and rows use the full width", async () => {
    const p = await open();
    expect(panes(p)).toBe(1);
    expect(p.screen()).not.toContain("┌─ giedi ");
    expect(p.screen()).not.toContain("─ preview ");
    // The whole name, which the old pane of 60 columns cut.
    expect(p.screen()).toContain(LONG);
    expect(footer(p)).toContain("p preview");
  });

  test("Scenario: One key shows and hides the preview", async () => {
    const p = await open();
    // The cursor is on giedi, the session the picker was opened from.
    p.press("p");
    expect(await p.shows("┌─ giedi ")).toBe(true);
    expect(await p.shows(TEXT)).toBe(true);
    expect(panes(p)).toBe(2);
    expect(p.screen()).not.toContain(LONG);
    expect(footer(p)).toContain("p hide · J/K scroll");

    p.press("p");
    expect(await until(() => panes(p) === 1)).toBe(true);
    expect(p.screen()).not.toContain(TEXT);
    expect(p.screen()).toContain(LONG);
    expect(footer(p)).toContain("p preview");
  });

  test("showing the preview again shows what the pane holds now", async () => {
    const p = await open();
    p.press("p");
    expect(await p.shows(TEXT)).toBe(true);
    p.press("p");
    expect(await until(() => panes(p) === 1)).toBe(true);
    // giedi runs cat, which prints back what is typed into it.
    hidden.tmux("send-keys", "-t", "=giedi:", "spice-flow-resumed", "Enter");
    p.press("p");
    expect(await p.shows("spice-flow-resumed")).toBe(true);
  });

  test("Scenario: The preview is the same in both views", async () => {
    const p = await open();
    p.press("p");
    expect(await until(() => panes(p) === 2)).toBe(true);
    p.press("C-t");
    expect(await p.shows("┌─ all sessions ·")).toBe(true);
    expect(panes(p)).toBe(2);

    p.press("p");
    expect(await until(() => panes(p) === 1)).toBe(true);
    p.press("C-t");
    expect(await until(() => !p.screen().includes("┌─ all sessions ·"))).toBe(true);
    expect(await showsContextsView(p, 0)).toBe(true);
    expect(panes(p)).toBe(1);
  });

  test("Scenario: The scroll keys do nothing without a preview", async () => {
    const p = await open();
    const before = p.screen();
    p.press("J", "K", "J");
    await Bun.sleep(300);
    expect(p.screen()).toBe(before);
  });

  test("Scenario: The preview key can be rebound or unbound", async () => {
    const rebound = await open({ keys: { togglePreview: ["v"] } });
    expect(footer(rebound)).toContain("v preview");
    rebound.press("p");
    await Bun.sleep(300);
    expect(panes(rebound)).toBe(1);
    rebound.press("v");
    expect(await rebound.shows(TEXT)).toBe(true);
    expect(panes(rebound)).toBe(2);
    expect(footer(rebound)).toContain("v hide · J/K scroll");
    rebound.press("v");
    expect(await until(() => panes(rebound) === 1)).toBe(true);

    const unbound = await open({ keys: { togglePreview: [] } });
    expect(await until(() => footer(unbound).includes("rename"))).toBe(true);
    expect(footer(unbound)).not.toContain("preview");
    expect(footer(unbound)).not.toContain("scroll");
    unbound.press("p");
    await Bun.sleep(300);
    expect(panes(unbound)).toBe(1);
  });

  test("Scenario: Nothing is captured while the preview is hidden", async () => {
    // A tmux in front of the real one, logging every call the picker makes.
    const bin = join(hidden.dir, "shim");
    const log = join(hidden.dir, "tmux.log");
    mkdirSync(bin, { recursive: true });
    await Bun.write(log, "");
    await Bun.write(join(bin, "tmux"), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${Bun.which("tmux")}' "$@"\n`);
    chmodSync(join(bin, "tmux"), 0o755);
    const p = await open({}, { PATH: `${bin}:${process.env.PATH}` });
    let logged = "";
    const read = async () => (logged = await Bun.file(log).text());
    const captures = () => logged.split("\n").filter((line) => line.startsWith("capture-pane"));

    // From session to session, each time longer than the preview's pause before it loads.
    for (const key of ["j", "j", "k", "k"]) {
      p.press(key);
      await Bun.sleep(200);
    }
    expect(await read()).not.toBe("");
    expect(captures()).toEqual([]);

    // Shown, the same picker does capture: the log would see one.
    p.press("p");
    expect(await until(() => panes(p) === 2)).toBe(true);
    for (const end = Date.now() + 3000; Date.now() < end && captures().length === 0; await Bun.sleep(50)) await read();
    expect(captures().length).toBeGreaterThan(0);
  });
});

/** What the picker remembers outlives the picker and the tmux server it ran on. */
describe.skipIf(!hasTmux)("the picker remembers whether the preview was shown", () => {
  // The state and config live outside every server's directory, so that killing a server leaves them.
  const kept = mkdtempSync(join(tmpdir(), "tms-picker-remember-"));
  const env = { XDG_STATE_HOME: join(kept, "state"), TMS_CONFIG_PATH: join(kept, "config.json") };
  const servers: ReturnType<typeof startServer>[] = [];
  const pickers: Picker[] = [];

  afterEach(() => {
    for (const p of pickers.splice(0)) p.close();
  });

  afterAll(() => {
    for (const p of pickers.splice(0)) p.close();
    for (const s of servers) s.kill();
    rmSync(kept, { recursive: true, force: true });
  });

  /** A tmux server of its own, with giedi in it, as after a restart of tmux. */
  const restart = () => {
    const s = startServer("tms-picker-remember");
    servers.push(s);
    s.tmux("new-session", "-d", "-s", "giedi", "printf '%s\\n' melange-harvest-report; cat");
    s.tmux("new-session", "-d", "-s", "caladan", "cat");
    return s;
  };
  /** The picker, opened from giedi on `s`, with the kept state and config. */
  const open = async (s: ReturnType<typeof startServer>) => {
    const p = picker(cli(s, { env }), s, { session: "giedi", width: 160 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("caladan")).toBe(true);
    return p;
  };
  const panes = (p: Picker) => (p.screen().split("\n")[0]!.match(/┌/g) ?? []).length;

  test("Scenario: The picker remembers whether the preview was shown", async () => {
    await Bun.write(env.TMS_CONFIG_PATH, "{}\n");
    const first = restart();
    const shown = await open(first);
    expect(panes(shown)).toBe(1);
    shown.press("p");
    expect(await shown.shows("melange-harvest-report")).toBe(true);
    // Closed from outside, without a key: the value was written when it changed.
    shown.close();
    first.kill();

    const second = restart();
    const again = await open(second);
    expect(await again.shows("┌─ giedi ")).toBe(true);
    expect(panes(again)).toBe(2);
    again.press("p");
    expect(await until(() => panes(again) === 1)).toBe(true);
    again.close();

    const hidden = await open(second);
    // The preview loads after a short pause; it would have shown by now.
    await Bun.sleep(500);
    expect(panes(hidden)).toBe(1);
    expect(hidden.screen()).not.toContain("┌─ giedi ");
  });
});
