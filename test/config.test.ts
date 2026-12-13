import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { takeConfigFlag } from "../src/commands/config";
import {
  configLocation,
  configPath,
  HOME,
  loadConfig,
  parseConfig,
  stateDir,
  viewForAction,
} from "../src/config";
import { helpSections, keyLabel } from "../src/ui/help";
import { generateValidator, OUTPUT_PATH } from "../scripts/generate-validator";

const parse = (config: unknown) => parseConfig(JSON.stringify(config), "/cfg.json");

describe("parseConfig", () => {
  test("no file: all defaults, ~ expanded", () => {
    const { config, warning } = parseConfig(null, "/cfg.json");
    expect(warning).toBeNull();
    expect(config.newSession.directory).toBe(HOME);
    expect(config.keys.down).toEqual(["j", "down", "ctrl+n"]);
    expect(config.sessions.sortOrder[0]).toBe("lastAttached");
    expect(config.views).toEqual(["contexts", "sessions"]);
    expect(config.agent.resolvers).toEqual({});
    expect(config.agent.states.waiting).toEqual({
      icon: "!",
      color: "#f7768e",
      bold: true,
      showAge: true,
      colorName: true,
      showTasks: false,
    });
  });

  test("idle has a dim default style, also when the file sets other states", () => {
    const idle = { icon: "·", color: "#737aa2", bold: false, showAge: false, colorName: false, showTasks: false };
    expect(parseConfig(null, "/cfg.json").config.agent.states.idle).toEqual(idle);
    expect(parse({ agent: { states: { waiting: { icon: "?" } } } }).config.agent.states.idle).toEqual(idle);
    expect(parse({ agent: { states: { idle: { icon: "z" } } } }).config.agent.states.idle).toEqual({ ...idle, icon: "z" });
  });

  test("Scenario: The heading colour is a colour of the theme", () => {
    expect(parseConfig(null, "/cfg.json").config.theme.heading).toBe("#9aa5ce");
    expect(parse({}).config.theme.heading).toBe("#9aa5ce");
    const { config, warning } = parse({ theme: { heading: "#123456" } });
    expect(warning).toBeNull();
    expect(config.theme.heading).toBe("#123456");
    expect(config.theme.dim).toBe("#737aa2");
  });

  test('a binding written "space" becomes the space keyName gives, beside the other keys of its action', () => {
    const { config, warning } = parse({ keys: { kill: ["x", "space"], rename: ["space", " "], top: ["gg"] } });
    expect(warning).toBeNull();
    expect(config.keys.kill).toEqual(["x", " "]);
    expect(config.keys.rename).toEqual([" ", " "]);
    expect(config.keys.top).toEqual(["gg"]);
  });

  test("keys merge per action: the rest keep their defaults", () => {
    const { config } = parse({ keys: { kill: ["d"] } });
    expect(config.keys.kill).toEqual(["d"]);
    expect(config.keys.rename).toEqual(["r"]);
  });

  test("a partly given state style keeps the other defaults", () => {
    const { config } = parse({ agent: { states: { waiting: { icon: "?" } } } });
    expect(config.agent.states.waiting).toMatchObject({ icon: "?", color: "#f7768e", bold: true });
    expect(config.agent.states.done.icon).toBe("✓");
  });

  test("resolvers come through as given", () => {
    const resolvers = { done: [{ source: "claude-code", command: "~/q.sh", timeoutMs: 500 }, { command: "x" }] };
    expect(parse({ agent: { resolvers } }).config.agent.resolvers).toEqual(resolvers);
  });

  test("invalid JSON: defaults and a warning", () => {
    const { config, warning } = parseConfig("{ nope", "/cfg.json");
    expect(warning).toContain("/cfg.json not valid JSON");
    expect(config.keys.kill).toEqual(["x"]);
  });

  test("schema errors: defaults and a warning naming the problems", () => {
    const { config, warning } = parse({
      keys: { jump: ["z"], kill: ["d"] },
      theme: { accent: "red" },
      sessions: { sortOrder: ["recent"] },
      agent: { resolvers: { done: [{ source: "x" }] } },
    });
    expect(config.keys.kill).toEqual(["x"]);
    expect(warning).toContain('/keys: unknown key "jump"');
    expect(warning).toContain('/sessions/sortOrder/0: must be one of "lastAttached"');
    expect(warning).toContain('/agent/resolvers/done/0: missing "command"');
    // Three shown, the colour left out.
    expect(warning).toContain("(and 1 more)");
    expect(warning).toEndWith("; using defaults");
  });

  test("sessions: pinned sessions on by default, sorts without attention", () => {
    const { config } = parseConfig(null, "/cfg.json");
    expect(config.sessions.pinNeedsMe).toBe(true);
    expect(config.sessions.sortOrder).toEqual(["lastAttached", "activity", "name"]);
    expect(parse({ sessions: { pinNeedsMe: false } }).config.sessions.pinNeedsMe).toBe(false);
  });

  test("sessions: the attention sort is gone, so listing it gives the defaults and a warning", () => {
    const { config, warning } = parse({ sessions: { sortOrder: ["attention", "name"], pinNeedsMe: false } });
    expect(warning).toContain('/sessions/sortOrder/0: must be one of "lastAttached", "activity", "name"');
    expect(config.sessions.pinNeedsMe).toBe(true);
  });

  test("statusBar: off by default, with the waiting and done counts", () => {
    expect(parseConfig(null, "/cfg.json").config.statusBar).toEqual({ enabled: false, format: "{waiting} {done}" });
    expect(parse({ statusBar: { enabled: true } }).config.statusBar).toEqual({ enabled: true, format: "{waiting} {done}" });
    expect(parse({ statusBar: { format: "{next}" } }).config.statusBar.format).toBe("{next}");
  });

  test("views: unknown names, duplicates and an empty list are errors", () => {
    expect(parse({ views: ["sessions", "folders"] }).warning).toContain('/views/1: must be one of "sessions", "contexts"');
    expect(parse({ views: ["sessions", "sessions"] }).warning).toContain("/views: must NOT have duplicate items");
    expect(parse({ views: [] }).warning).toContain("/views: must NOT have fewer than 1 items");
  });

  test("views: a config that names the tree view gets the defaults, and the warning lists the views that exist", () => {
    const { config, warning } = parse({ views: ["tree", "sessions"] });
    expect(config).toEqual(parseConfig(null, "/cfg.json").config);
    expect(warning).toBe('config /cfg.json has errors: /views/0: must be one of "sessions", "contexts"; using defaults');
    expect(warning).not.toContain('"tree"');
  });

  test("the tree view's settings and binding are unknown keys, quoted from the file", () => {
    const defaults = parseConfig(null, "/cfg.json").config;
    const tree = parse({ tree: { reposRoot: "~/src", foldWorktrees: false } });
    expect(tree.config).toEqual(defaults);
    expect(tree.warning).toBe('config /cfg.json has errors: /: unknown key "tree"; using defaults');
    const key = parse({ keys: { treeView: ["2"] } });
    expect(key.config).toEqual(defaults);
    expect(key.warning).toBe('config /cfg.json has errors: /keys: unknown key "treeView"; using defaults');
    // The same form as any other unknown key.
    expect(parse({ fleet: {} }).warning).toBe('config /cfg.json has errors: /: unknown key "fleet"; using defaults');
    expect(parse({ keys: { warp: ["w"] } }).warning).toBe('config /cfg.json has errors: /keys: unknown key "warp"; using defaults');
  });

  test("views: a config that names the groups view gets the defaults, and the warning lists the views that exist", () => {
    const { config, warning } = parse({ views: ["groups", "sessions"] });
    expect(config).toEqual(parseConfig(null, "/cfg.json").config);
    expect(warning).toBe('config /cfg.json has errors: /views/0: must be one of "sessions", "contexts"; using defaults');
    expect(warning).not.toContain("prefixes");
  });

  test("the auto-groups settings and binding are unknown keys, quoted from the file", () => {
    const defaults = parseConfig(null, "/cfg.json").config;
    const prefixes = parse({ autoGroups: { prefixes: ["feat-"] } });
    expect(prefixes.config).toEqual(defaults);
    expect(prefixes.warning).toBe('config /cfg.json has errors: /: unknown key "autoGroups"; using defaults');
    const key = parse({ keys: { groupsView: ["3"] } });
    expect(key.config).toEqual(defaults);
    expect(key.warning).toBe('config /cfg.json has errors: /keys: unknown key "groupsView"; using defaults');
  });

  test("newSession: key and options default", () => {
    const { config } = parseConfig(null, "/cfg.json");
    expect(config.keys.newSession).toEqual(["n"]);
    expect(config.newSession).toEqual({ directory: HOME, startIn: "default", switch: true });
  });

  test("newSession: options come through as given", () => {
    const { config, warning } = parse({ newSession: { startIn: "highlighted", switch: false } });
    expect(warning).toBeNull();
    expect(config.newSession).toEqual({ directory: HOME, startIn: "highlighted", switch: false });
  });

  test("newSession: an invalid startIn or switch gives a warning and the defaults", () => {
    const badStart = parse({ newSession: { startIn: "elsewhere" } });
    expect(badStart.warning).toContain('/newSession/startIn: must be one of "default", "highlighted"');
    expect(badStart.config.newSession.startIn).toBe("default");
    const badSwitch = parse({ newSession: { switch: "yes" } });
    expect(badSwitch.warning).toContain("/newSession/switch: must be boolean");
    expect(badSwitch.config.newSession.switch).toBe(true);
  });

  test("doesn't change the parsed input", () => {
    const text = JSON.stringify({ keys: { kill: ["d"] } });
    parseConfig(text, "/cfg.json");
    expect(JSON.parse(text)).toEqual({ keys: { kill: ["d"] } });
  });
});

describe("paths", () => {
  test("config: $TMS_CONFIG_PATH, then -C, then $XDG_CONFIG_HOME, then ~/.config", () => {
    const env = { TMS_CONFIG_PATH: "~/caladan.json", XDG_CONFIG_HOME: "/x" };
    expect(configLocation(env, "/giedi-prime.json")).toEqual({ path: join(HOME, "caladan.json"), given: true });
    expect(configLocation({ XDG_CONFIG_HOME: "/x" }, "/giedi-prime.json")).toEqual({ path: "/giedi-prime.json", given: true });
    expect(configLocation({ XDG_CONFIG_HOME: "/x" }, undefined)).toEqual({ path: "/x/tms/config.json", given: false });
    expect(configPath({}, undefined)).toBe(join(HOME, ".config/tms/config.json"));
  });

  test("config: a given relative path is resolved against the working directory", () => {
    expect(configPath({}, "arrakis.json")).toBe(join(process.cwd(), "arrakis.json"));
  });

  test("logs: $XDG_STATE_HOME, then ~/.local/state", () => {
    expect(stateDir({ XDG_STATE_HOME: "/s" })).toBe("/s/tms");
    expect(stateDir({})).toBe(join(HOME, ".local/state/tms"));
  });
});

describe("loadConfig", () => {
  const missing = join(tmpdir(), "tms-no-such-config.json");

  test("a missing default file means defaults, without a warning", () => {
    expect(loadConfig({ path: missing, given: false }).warning).toBeNull();
  });

  test("a missing given file warns", () => {
    expect(loadConfig({ path: missing, given: true }).warning).toBe(`config ${missing} doesn't exist; using defaults`);
  });
});

describe("takeConfigFlag", () => {
  test("takes -C and --configuration-path off the front", () => {
    expect(takeConfigFlag(["-C", "a.json", "config", "show"])).toEqual({ path: "a.json", rest: ["config", "show"] });
    expect(takeConfigFlag(["--configuration-path", "a.json"])).toEqual({ path: "a.json", rest: [] });
    expect(takeConfigFlag(["--configuration-path=a.json", "config"])).toEqual({ path: "a.json", rest: ["config"] });
  });

  test("leaves other arguments alone", () => {
    expect(takeConfigFlag(["meta", "set", "house", "-C"])).toEqual({ rest: ["meta", "set", "house", "-C"] });
    expect(takeConfigFlag([])).toEqual({ rest: [] });
  });

  test("a flag without a path is an error", () => {
    expect(() => takeConfigFlag(["-C"])).toThrow("-C needs a path");
    expect(() => takeConfigFlag(["--configuration-path="])).toThrow("needs a path");
  });
});

describe("tms -C", () => {
  const dir = mkdtempSync(join(tmpdir(), "tms-flag-"));
  const env = { ...process.env, XDG_CONFIG_HOME: join(dir, "config"), TMS_CONFIG_PATH: "" };
  const tms = (args: string[], extra: Record<string, string> = {}) => {
    const p = Bun.spawnSync(["bun", "src/index.ts", ...args], { env: { ...env, ...extra } });
    return { code: p.exitCode, out: p.stdout.toString().trim(), err: p.stderr.toString().trim() };
  };
  const red = join(dir, "red-rising.json");
  const gold = join(dir, "gold.json");
  writeFileSync(red, JSON.stringify({ views: ["sessions", "contexts"] }));
  writeFileSync(gold, JSON.stringify({ views: ["sessions"] }));

  test("reads the config from the flag", () => {
    expect(tms(["-C", red, "config", "path"]).out).toBe(red);
    expect(JSON.parse(tms(["--configuration-path", red, "config", "show"]).out).views).toEqual(["sessions", "contexts"]);
  });

  test("$TMS_CONFIG_PATH wins over the flag", () => {
    expect(tms(["-C", red, "config", "path"], { TMS_CONFIG_PATH: gold }).out).toBe(gold);
  });

  test("without either, the default path", () => {
    expect(tms(["config", "path"]).out).toBe(join(dir, "config/tms/config.json"));
    expect(tms(["config", "check"]).code).toBe(0);
  });

  test("a missing given file fails the check", () => {
    expect(tms(["-C", join(dir, "nope.json"), "config", "check"])).toMatchObject({ code: 1 });
  });
});

describe("views", () => {
  test("by default the contexts view, then the sessions view", () => {
    expect(parseConfig(null, "/cfg.json").config.views).toEqual(["contexts", "sessions"]);
  });

  test("every view listed is in the cycle, in its order", () => {
    expect(parse({ views: ["sessions", "contexts"] }).config.views).toEqual(["sessions", "contexts"]);
    expect(parse({ views: ["sessions"] }).config.views).toEqual(["sessions"]);
  });
});

describe("the contexts view", () => {
  test("a config naming it, with a key for it, is accepted", () => {
    const { config, warning } = parse({ views: ["contexts", "sessions"], keys: { contextsView: ["4"] } });
    expect(warning).toBeNull();
    expect(config.views).toEqual(["contexts", "sessions"]);
    expect(viewForAction(config, "contextsView")).toBe("contexts");
  });

  test("its key is unbound by default, and the default views start with it", () => {
    const { config } = parse({});
    expect(config.keys.contextsView).toEqual([]);
    expect(config.views[0]).toBe("contexts");
    expect(viewForAction(config, "contextsView")).toBe("contexts");
  });
});

describe("viewForAction", () => {
  test("each view action leads to its view", () => {
    const { config } = parse({});
    expect(viewForAction(config, "sessionsView")).toBe("sessions");
    expect(viewForAction(config, "contextsView")).toBe("contexts");
  });

  test("nowhere for views out of the cycle, or other actions", () => {
    expect(viewForAction(parse({ views: ["contexts"] }).config, "sessionsView")).toBeNull();
    expect(viewForAction(parse({ views: ["sessions"] }).config, "contextsView")).toBeNull();
    expect(viewForAction(parse({}).config, "toggleView")).toBeNull();
  });
});

describe("the configuration calls the flat view the sessions view", () => {
  const defaults = () => parseConfig(null, "/cfg.json").config;

  test("Scenario: The configuration knows the sessions view", () => {
    const { config, warning } = parse({
      views: ["sessions", "contexts"],
      keys: { sessionsView: ["meta+1"] },
      sessions: { sortOrder: ["name"] },
    });
    expect(warning).toBeNull();
    expect(config.views).toEqual(["sessions", "contexts"]);
    expect(config.keys.sessionsView).toEqual(["meta+1"]);
    expect(config.sessions.sortOrder).toEqual(["name"]);
  });

  test("Scenario: With no configuration file the views are the contexts view, then the sessions view", () => {
    expect(defaults().views).toEqual(["contexts", "sessions"]);
  });

  test('Scenario: "list" is not a view', () => {
    const { config, warning } = parse({ views: ["list", "contexts"] });
    expect(config).toEqual(defaults());
    expect(warning).toBe('config /cfg.json has errors: /views/0: must be one of "sessions", "contexts"; using defaults');
  });

  test("Scenario: The old binding and the old section are unknown keys", () => {
    const key = parse({ keys: { listView: ["1"] } });
    expect(key.config).toEqual(defaults());
    expect(key.warning).toBe('config /cfg.json has errors: /keys: unknown key "listView"; using defaults');
    const section = parse({ list: { sortOrder: ["name"] } });
    expect(section.config).toEqual(defaults());
    expect(section.warning).toBe('config /cfg.json has errors: /: unknown key "list"; using defaults');
  });

  test("Scenario: The direct binding leads nowhere while the view is not listed", () => {
    const { config, warning } = parse({ views: ["contexts"], keys: { sessionsView: ["1"] } });
    expect(warning).toBeNull();
    expect(viewForAction(config, "sessionsView")).toBeNull();
    const entries = helpSections(config).flatMap((s) => s.entries);
    expect(entries.map((e) => e.label)).not.toContain("sessions view");
    expect(entries.filter((e) => e.keys.includes("1"))).toEqual([]);
  });
});

describe("Scenario: The jump-key settings are unknown keys", () => {
  for (const hotkeys of [{ enabled: false }, { pool: "zxcv" }]) {
    test(`hotkeys ${JSON.stringify(hotkeys)}: the defaults, and the warning for any unknown key`, () => {
      const { config, warning } = parse({ hotkeys, keys: { kill: ["d"] } });
      expect(config).toEqual(parseConfig(null, "/cfg.json").config);
      expect(warning).toBe('config /cfg.json has errors: /: unknown key "hotkeys"; using defaults');
    });
  }
});

test("the generated validator matches the schema (run `bun run generate`)", async () => {
  expect(await Bun.file(OUTPUT_PATH).text()).toBe(await generateValidator());
});

describe("helpSections", () => {
  const sections = (config: unknown = {}) => helpSections(parse(config).config);
  const find = (config: unknown, title: string) => sections(config).find((s) => s.title === title);

  test("groups the defaults, with keys formatted for display", () => {
    const titles = sections().map((s) => s.title);
    expect(titles).toEqual(["navigation", "views", "preview", "session", "general", "while searching"]);
    expect(find({}, "navigation")!.entries[0]).toEqual({ keys: ["j", "down", "^n"], label: "move down" });
    expect(find({}, "general")!.entries.map((e) => e.keys)).toEqual([["?"], ["esc"], ["q", "^c"]]);
  });

  test("shows the keys actually bound and leaves unbound actions out", () => {
    const session = find({ keys: { kill: ["d", "delete"], rename: [] } }, "session")!;
    expect(session.entries.map((e) => e.label)).not.toContain("rename a session, or a context from its heading");
    expect(session.entries.find((e) => e.label === "kill session")!.keys).toEqual(["d", "delete"]);
  });

  test('Scenario: The key overview shows the key as "space"', () => {
    const session = find({ keys: { kill: ["space"] } }, "session")!;
    expect(session.entries.find((e) => e.label === "kill session")!.keys).toEqual(["space"]);
  });

  test("Scenario: The key overview says where sorting applies", () => {
    for (const config of [{}, { views: ["sessions", "contexts"] }, { keys: { sort: ["o"] }, sessions: { sortOrder: ["name"] } }]) {
      const sort = find(config, "views")!.entries.find((e) => /sort/.test(e.label))!;
      expect(sort.label).toBe("cycle the sort order of the sessions view");
    }
    // Without the sessions view the key does nothing, so it is not listed.
    expect(sections({ views: ["contexts"] }).flatMap((s) => s.entries).filter((e) => /sort/.test(e.label))).toEqual([]);
  });

  test("lists new session under session", () => {
    expect(find({}, "session")!.entries.find((e) => e.label === "new session")!.keys).toEqual(["n"]);
  });

  test("Scenario: The key overview hands out no jump keys", () => {
    for (const config of [{}, { keys: { kill: ["d"], sessionsView: ["1"] } }, { views: ["sessions", "contexts"] }]) {
      const entries = sections(config).flatMap((s) => s.entries);
      expect(entries.filter((e) => /jump|\(key\)/i.test(e.label))).toEqual([]);
      // Every entry's keys are bindings of an action or of the search input, none a pool of keys.
      expect(entries.filter((e) => e.keys.some((k) => /^\w{3,}$/.test(k) && /\d/.test(k)))).toEqual([]);
    }
  });

  test("view actions are unbound by default and shown once bound to a view in `views`", () => {
    const labels = (config: unknown) => find(config, "views")!.entries.map((e) => e.label);
    expect(labels({})).not.toContain("sessions view");
    const keys = { sessionsView: ["1"], contextsView: ["meta+2"] };
    expect(labels({ keys })).toEqual(expect.arrayContaining(["sessions view", "contexts view"]));
    expect(labels({ keys, views: ["sessions"] })).not.toContain("contexts view");
  });

  test("Scenario: The key overview names the views in the new words", () => {
    const keys = { sessionsView: ["1"], contextsView: ["meta+2"] };
    const labels = sections({ keys }).flatMap((s) => s.entries.map((e) => e.label));
    expect(labels).toEqual(expect.arrayContaining(["sessions view", "contexts view", "flip to the other view"]));
    expect(labels).toContain("leave the input and flip to the other view");
    expect(labels).toContain("leave the input for the contexts view");
    expect(labels.filter((l) => /list|cycle views/.test(l))).toEqual([]);
  });

  test("while searching, only view keys that don't type a character are listed", () => {
    const search = find({ keys: { sessionsView: ["1"], contextsView: ["meta+2", "2"] } }, "while searching")!;
    expect(search.entries).toContainEqual({ keys: ["alt+2"], label: "leave the input for the contexts view" });
    expect(search.entries.map((e) => e.label)).not.toContain("leave the input for the sessions view");
  });

  test("while searching, a view key that types no character leads to the sessions view", () => {
    const search = find({ keys: { sessionsView: ["meta+1"] } }, "while searching")!;
    expect(search.entries).toContainEqual({ keys: ["alt+1"], label: "leave the input for the sessions view" });
  });

  test("with one view, the key overview offers no view key to flip with", () => {
    const labels = sections({ views: ["sessions"] }).flatMap((s) => s.entries.map((e) => e.label));
    expect(labels.filter((l) => l.includes("flip"))).toEqual([]);
  });

  test("Scenario: The key overview offers search without naming a view", () => {
    for (const config of [{}, { views: ["sessions"] }, { views: ["contexts", "sessions"], keys: { search: ["ctrl+f"] } }]) {
      const search = sections(config).flatMap((s) => s.entries).find((e) => e.label.startsWith("search"))!;
      expect(search.label).toBe("search");
    }
    const enter = find({}, "while searching")!.entries.find((e) => e.keys.includes("enter"))!;
    expect(enter.label).toBe("switch to the match; in the sessions view, create a session named after a query with none");
  });

  test("Scenario: The key overview calls a row that folds a heading", () => {
    for (const config of [{}, { views: ["sessions"] }, { keys: { sessionsView: ["1"], contextsView: ["2"] } }]) {
      const labels = sections(config).flatMap((s) => s.entries.map((e) => e.label));
      expect(labels.filter((l) => /group/.test(l))).toEqual([]);
      expect(labels).toEqual(
        expect.arrayContaining([
          "switch to session, fold a heading, or move to the row of the destination step",
          "fold a heading, or go to its parent",
          "unfold a heading",
        ]),
      );
    }
  });

  test("the search section follows the view key", () => {
    const search = find({ keys: { toggleView: ["ctrl+v"] } }, "while searching")!;
    expect(search.entries.map((e) => e.keys)).toContainEqual(["^v"]);
    expect(search.entries.map((e) => e.keys)).toContainEqual(["^n", "down"]);
  });
});

test("keyLabel", () => {
  expect(["return", "escape", "ctrl+t", "meta+x", " ", "gg", undefined].map(keyLabel)).toEqual([
    "enter", "esc", "^t", "alt+x", "space", "gg", "?",
  ]);
});

describe("Scenario: The preview key is bound and in the key overview", () => {
  test('no configuration file: "togglePreview" is bound to "p", first in the preview section', () => {
    const { config } = parseConfig(null, "/cfg.json");
    expect(config.keys.togglePreview).toEqual(["p"]);
    const preview = helpSections(config).find((s) => s.title === "preview")!;
    expect(preview.entries[0]).toEqual({ keys: ["p"], label: "show or hide the preview" });
  });
});

describe("Scenario: The scope keys are bound and in the key overview", () => {
  test('no configuration file: "narrow", "widen" and "resetScope" are bound to "L", "H" and "0", each with an entry', () => {
    const { config } = parseConfig(null, "/cfg.json");
    expect(config.keys.narrow).toEqual(["L"]);
    expect(config.keys.widen).toEqual(["H"]);
    expect(config.keys.resetScope).toEqual(["0"]);
    const views = helpSections(config).find((s) => s.title === "views")!;
    expect(views.entries).toContainEqual({ keys: ["L"], label: "narrow the contexts view to the context under the cursor" });
    expect(views.entries).toContainEqual({ keys: ["H"], label: "widen the contexts view by one level" });
    expect(views.entries).toContainEqual({ keys: ["0"], label: "show all contexts" });
  });
});

test("the scope keys are not in the key overview without the contexts view", () => {
  const { config } = parse({ views: ["sessions"] });
  const labels = helpSections(config).flatMap((s) => s.entries.map((e) => e.label));
  expect(labels).not.toContain("show all contexts");
  expect(labels).not.toContain("widen the contexts view by one level");
});

describe("Scenario: The binding can be changed and is listed", () => {
  const LABEL = "move the selected sessions, or the session or the context under the cursor";

  test('no configuration file: "move" is bound to "m", after "rename" in the session section', () => {
    const { config } = parseConfig(null, "/cfg.json");
    expect(config.keys.move).toEqual(["m"]);
    const labels = helpSections(config).find((s) => s.title === "session")!.entries.map((e) => e.label);
    // Only the key for selecting stands between them.
    expect(labels.slice(labels.indexOf("rename a session, or a context from its heading") + 1, labels.indexOf(LABEL))).toEqual([
      "select the session, or take it out of the selection",
    ]);
  });

  test('with keys.move set to ["M"], the session section lists "M" with the label for moving', () => {
    const { config, warning } = parse({ keys: { move: ["M"] } });
    expect(warning).toBeNull();
    const session = helpSections(config).find((s) => s.title === "session")!;
    expect(session.entries).toContainEqual({ keys: ["M"], label: LABEL });
  });

  test('with views set to ["sessions"], no entry for moving is listed', () => {
    const { config } = parse({ keys: { move: ["M"] }, views: ["sessions"] });
    const labels = helpSections(config).flatMap((s) => s.entries.map((e) => e.label));
    expect(labels).not.toContain(LABEL);
  });
});

describe("Scenario: The binding for selecting can be changed and is listed", () => {
  const LABEL = "select the session, or take it out of the selection";

  test('no configuration file: "toggleSelection" is bound to space, before "move" in the session section', () => {
    const { config } = parseConfig(null, "/cfg.json");
    expect(config.keys.toggleSelection).toEqual([" "]);
    // The older action keeps its name and its key.
    expect(config.keys.select).toEqual(["return"]);
    const session = helpSections(config).find((s) => s.title === "session")!;
    expect(session.entries).toContainEqual({ keys: ["space"], label: LABEL });
    const labels = session.entries.map((e) => e.label);
    expect(labels[labels.indexOf(LABEL) + 1]).toBe("move the selected sessions, or the session or the context under the cursor");
  });

  test('with keys.toggleSelection set to ["v"], the session section lists "v" with the label for selecting', () => {
    const { config, warning } = parse({ keys: { toggleSelection: ["v"] } });
    expect(warning).toBeNull();
    const session = helpSections(config).find((s) => s.title === "session")!;
    expect(session.entries).toContainEqual({ keys: ["v"], label: LABEL });
  });

  test('with views set to ["sessions"], no entry for selecting is listed', () => {
    const { config } = parse({ keys: { toggleSelection: ["v"] }, views: ["sessions"] });
    const labels = helpSections(config).flatMap((s) => s.entries.map((e) => e.label));
    expect(labels).not.toContain(LABEL);
  });
});

describe("Scenario: The binding for creating a context can be changed and is listed", () => {
  const LABEL = "create a context for the session, or for the selected sessions";

  test('no configuration file: "newContext" is bound to "c", right after "move" in the session section', () => {
    const { config } = parseConfig(null, "/cfg.json");
    expect(config.keys.newContext).toEqual(["c"]);
    const session = helpSections(config).find((s) => s.title === "session")!;
    expect(session.entries).toContainEqual({ keys: ["c"], label: LABEL });
    const labels = session.entries.map((e) => e.label);
    expect(labels[labels.indexOf(LABEL) - 1]).toBe("move the selected sessions, or the session or the context under the cursor");
  });

  test('with keys.newContext set to ["C"], the session section lists "C" with the label for creating a context', () => {
    const { config, warning } = parse({ keys: { newContext: ["C"] } });
    expect(warning).toBeNull();
    const session = helpSections(config).find((s) => s.title === "session")!;
    expect(session.entries).toContainEqual({ keys: ["C"], label: LABEL });
  });

  test('with views set to ["sessions"], no entry for creating a context is listed', () => {
    const { config } = parse({ keys: { newContext: ["C"] }, views: ["sessions"] });
    const labels = helpSections(config).flatMap((s) => s.entries.map((e) => e.label));
    expect(labels).not.toContain(LABEL);
  });
});

test("the key overview and the schema say that back leaves the destination step", async () => {
  const { config } = parseConfig(null, "/cfg.json");
  const general = helpSections(config).find((s) => s.title === "general")!;
  expect(general.entries).toContainEqual({ keys: ["esc"], label: "clear the selection first, then the search, or quit; in the destination step, clear its filter or leave the step" });
  const schema = await Bun.file(new URL("../schema/config.schema.json", import.meta.url)).json();
  expect(schema.properties.keys.properties.back.description).toContain("destination step");
});
