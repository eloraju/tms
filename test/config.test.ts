import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { takeConfigFlag } from "../src/commands/config";
import {
  configLocation,
  configPath,
  HOME,
  hotkeysFor,
  loadConfig,
  parseConfig,
  stateDir,
  viewCycle,
  viewForAction,
} from "../src/config";
import { helpSections, keyLabel } from "../src/help";
import { generateValidator, OUTPUT_PATH } from "../scripts/generate-validator";

const parse = (config: unknown) => parseConfig(JSON.stringify(config), "/cfg.json");

describe("parseConfig", () => {
  test("no file: all defaults, ~ expanded", () => {
    const { config, warning } = parseConfig(null, "/cfg.json");
    expect(warning).toBeNull();
    expect(config.newSession.directory).toBe(HOME);
    expect(config.keys.down).toEqual(["j", "down", "ctrl+n"]);
    expect(config.list.sortOrder[0]).toBe("lastAttached");
    expect(config.views).toEqual(["contexts", "list", "groups"]);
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
      list: { sortOrder: ["recent"] },
      agent: { resolvers: { done: [{ source: "x" }] } },
    });
    expect(config.keys.kill).toEqual(["x"]);
    expect(warning).toContain('/keys: unknown key "jump"');
    expect(warning).toContain('/list/sortOrder/0: must be one of "lastAttached"');
    expect(warning).toContain('/agent/resolvers/done/0: missing "command"');
    // Three shown, the colour left out.
    expect(warning).toContain("(and 1 more)");
    expect(warning).toEndWith("; using defaults");
  });

  test("list: pinned sessions on by default, sorts without attention", () => {
    const { config } = parseConfig(null, "/cfg.json");
    expect(config.list.pinNeedsMe).toBe(true);
    expect(config.list.sortOrder).toEqual(["lastAttached", "activity", "name"]);
    expect(parse({ list: { pinNeedsMe: false } }).config.list.pinNeedsMe).toBe(false);
  });

  test("list: the attention sort is gone, so listing it gives the defaults and a warning", () => {
    const { config, warning } = parse({ list: { sortOrder: ["attention", "name"], pinNeedsMe: false } });
    expect(warning).toContain('/list/sortOrder/0: must be one of "lastAttached", "activity", "name"');
    expect(config.list.pinNeedsMe).toBe(true);
  });

  test("statusBar: off by default, with the waiting and done counts", () => {
    expect(parseConfig(null, "/cfg.json").config.statusBar).toEqual({ enabled: false, format: "{waiting} {done}" });
    expect(parse({ statusBar: { enabled: true } }).config.statusBar).toEqual({ enabled: true, format: "{waiting} {done}" });
    expect(parse({ statusBar: { format: "{next}" } }).config.statusBar.format).toBe("{next}");
  });

  test("views: unknown names, duplicates and an empty list are errors", () => {
    expect(parse({ views: ["list", "folders"] }).warning).toContain('/views/1: must be one of "list", "groups", "contexts"');
    expect(parse({ views: ["list", "list"] }).warning).toContain("/views: must NOT have duplicate items");
    expect(parse({ views: [] }).warning).toContain("/views: must NOT have fewer than 1 items");
  });

  test("views: a config that names the tree view gets the defaults, and the warning lists the views that exist", () => {
    const { config, warning } = parse({ views: ["tree", "list"] });
    expect(config).toEqual(parseConfig(null, "/cfg.json").config);
    expect(warning).toBe('config /cfg.json has errors: /views/0: must be one of "list", "groups", "contexts"; using defaults');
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

  test("views: groups listed without prefixes is an error, but the default isn't", () => {
    const { config, warning } = parse({ views: ["groups", "list"] });
    expect(warning).toContain('/views: "groups" needs autoGroups.prefixes');
    expect(config.views).toEqual(["contexts", "list", "groups"]);
    expect(parse({}).warning).toBeNull();
    expect(parse({ views: ["groups"], autoGroups: { prefixes: ["feat-"] } }).warning).toBeNull();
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
  writeFileSync(red, JSON.stringify({ views: ["list", "contexts"] }));
  writeFileSync(gold, JSON.stringify({ views: ["list"] }));

  test("reads the config from the flag", () => {
    expect(tms(["-C", red, "config", "path"]).out).toBe(red);
    expect(JSON.parse(tms(["--configuration-path", red, "config", "show"]).out).views).toEqual(["list", "contexts"]);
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

describe("viewCycle", () => {
  test("by default contexts and list, with groups once prefixes are listed", () => {
    expect(viewCycle(parse({}).config)).toEqual(["contexts", "list"]);
    expect(viewCycle(parse({ autoGroups: { prefixes: ["feat-", "review-"] } }).config)).toEqual([
      "contexts",
      "list",
      "groups",
    ]);
  });

  test("with no config file the cycle starts in the contexts view, then the list", () => {
    expect(viewCycle(parseConfig(null, "/cfg.json").config)).toEqual(["contexts", "list"]);
  });

  test("a config that puts the list first opens in the list", () => {
    expect(viewCycle(parse({ views: ["list", "contexts"] }).config)).toEqual(["list", "contexts"]);
  });

  test("an explicit list comes through in its order", () => {
    expect(viewCycle(parse({ views: ["list", "contexts"] }).config)).toEqual(["list", "contexts"]);
    expect(viewCycle(parse({ views: ["list"] }).config)).toEqual(["list"]);
    expect(viewCycle(parse({ views: ["groups", "contexts"], autoGroups: { prefixes: ["feat-"] } }).config)).toEqual([
      "groups",
      "contexts",
    ]);
  });
});

describe("the contexts view", () => {
  test("a config naming it, with a key for it, is accepted", () => {
    const { config, warning } = parse({ views: ["contexts", "list"], keys: { contextsView: ["4"] } });
    expect(warning).toBeNull();
    expect(viewCycle(config)).toEqual(["contexts", "list"]);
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
    const { config } = parse({ autoGroups: { prefixes: ["feat-"] } });
    expect(viewForAction(config, "listView")).toBe("list");
    expect(viewForAction(config, "contextsView")).toBe("contexts");
    expect(viewForAction(config, "groupsView")).toBe("groups");
  });

  test("nowhere for views out of the cycle, or other actions", () => {
    expect(viewForAction(parse({}).config, "groupsView")).toBeNull();
    expect(viewForAction(parse({ views: ["contexts"] }).config, "listView")).toBeNull();
    expect(viewForAction(parse({ views: ["list"] }).config, "contextsView")).toBeNull();
    expect(viewForAction(parse({}).config, "toggleView")).toBeNull();
  });
});

describe("hotkeysFor", () => {
  test("skips keys the navigation key map uses, but not confirm", () => {
    expect(hotkeysFor(parseConfig(null, "").config).join("")).toBe("0123456789wetyuiopadf");
  });

  test("never hands out the help key", () => {
    expect(hotkeysFor(parse({ hotkeys: { pool: "?z" } }).config)).toEqual(["z"]);
  });

  test("follows remapped keys", () => {
    const { config } = parse({ keys: { kill: ["d"], rename: ["R"] } });
    expect(hotkeysFor(config).join("")).toBe("0123456789wertyuiopaf");
  });

  test("skips keys bound to view actions", () => {
    const { config } = parse({ keys: { listView: ["1"], groupsView: ["meta+3"] } });
    expect(hotkeysFor(config).join("")).toBe("023456789wetyuiopadf");
  });

  test("a newSession key from the pool stops being a jump key", () => {
    const { config } = parse({ keys: { newSession: ["w"] } });
    expect(hotkeysFor(config).join("")).toBe("0123456789etyuiopadf");
  });

  test("off when disabled", () => {
    expect(hotkeysFor(parse({ hotkeys: { enabled: false } }).config)).toEqual([]);
  });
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
    expect(session.entries.map((e) => e.label)).not.toContain("rename session");
    expect(session.entries.find((e) => e.label === "kill session")!.keys).toEqual(["d", "delete"]);
  });

  test("lists new session under session", () => {
    expect(find({}, "session")!.entries.find((e) => e.label === "new session")!.keys).toEqual(["n"]);
  });

  test("lists the jump keys handed out, or nothing when hotkeys are off", () => {
    const jump = (config: unknown) => find(config, "session")!.entries.find((e) => e.label.startsWith("jump"));
    expect(jump({ hotkeys: { pool: "ab?" } })!.keys).toEqual(["ab"]);
    expect(jump({ hotkeys: { enabled: false } })).toBeUndefined();
  });

  test("view actions are unbound by default and shown once bound to a view in the cycle", () => {
    const labels = (config: unknown) => find(config, "views")!.entries.map((e) => e.label);
    expect(labels({})).not.toContain("list view");
    const keys = { listView: ["1"], contextsView: ["meta+2"], groupsView: ["meta+3"] };
    expect(labels({ keys })).toEqual(expect.arrayContaining(["list view", "contexts view"]));
    expect(labels({ keys })).not.toContain("groups view");
    expect(labels({ keys, autoGroups: { prefixes: ["feat-"] } })).toContain("groups view");
  });

  test("while searching, only view keys that don't type a character are listed", () => {
    const search = find({ keys: { listView: ["1"], contextsView: ["meta+2", "2"] } }, "while searching")!;
    expect(search.entries).toContainEqual({ keys: ["alt+2"], label: "leave the input for the contexts view" });
    expect(search.entries.map((e) => e.label)).not.toContain("leave the input for the list view");
  });

  test("search is offered in the list and the contexts view", () => {
    const search = find({}, "views")!.entries.find((e) => e.keys.includes("/"))!;
    expect(search.label).toBe("search (list and contexts views)");
    expect(search.label).not.toContain("list only");
    const enter = find({}, "while searching")!.entries.find((e) => e.keys.includes("enter"))!;
    expect(enter.label).toContain("in the list, create");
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
