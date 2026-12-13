import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { helpSections } from "../src/ui/help";
import { parseConfig } from "../src/config";
import { FakeWorld, type UiHarness } from "./helpers/ui-harness";

const now = () => Math.floor(Date.now() / 1000);

describe("the contexts view", () => {
  const world = new FakeWorld("tms-ui-contexts");
  const SPICE = "Atreides / Arrakis / Spice quotas";

  beforeAll(async () => {
    for (const name of ["impl-quotas", "review-quotas", "caladan-docs", "scratch", "giedi"]) {
      world.addSession(name);
    }
    for (const [name, path] of [
      ["impl-quotas", SPICE],
      ["review-quotas", SPICE],
      ["caladan-docs", "Atreides / Caladan"],
    ] as const) {
      await world.adopt(path, name);
    }
    await world.setTitle(SPICE, "Spice harvest quotas");
    // A context whose only member left: archived, so never shown.
    await world.adopt("Harkonnen / Giedi Prime", "scratch");
    await world.release("scratch");
    world.setAgent("review-quotas", { state: "waiting", since: now(), tasks: null });
    world.setAgent("impl-quotas", { state: "idle", since: now(), tasks: null });
    world.setAgent("caladan-docs", { state: "idle", since: now(), tasks: null });
  });

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: Sessions sit under their context headings", async () => {
    const p = await world.open({ session: "giedi", width: 200 });
    expect(p.ui().view).toBe("contexts");
    p.unfoldAll();

    const rows = p.shown().map((r) => r.slice(1));
    const at = (row: string) => rows.indexOf(row);
    expect(at("▾ Atreides")).toBe(0);
    expect(at("  ▾ Arrakis")).toBe(1);
    expect(at("    ▾ Spice harvest quotas · Spice quotas")).toBe(2);
    expect(rows.slice(3, 5).sort()).toEqual(["        impl-quotas", "        review-quotas"]);
    const lastHeading = Math.max(...rows.map((row, i) => (row.trimStart().startsWith("▾") ? i : -1)));
    expect(at("  scratch")).toBeGreaterThan(lastHeading);
    const all = rows.join("\n");
    expect(all).not.toContain("Harkonnen");
    expect(all).not.toContain("Giedi Prime");
  });

  test("Scenario: The other views are still there", async () => {
    const p = await world.open({ session: "giedi", width: 200 });
    expect(p.ui().view).toBe("contexts");
    p.press("C-t");
    expect(p.title().startsWith("all sessions ·")).toBe(true);
    const list = p.labels();
    for (const name of ["impl-quotas", "review-quotas", "caladan-docs", "scratch"]) expect(list).toContain(name);
    expect(list.join("\n")).not.toContain("Atreides");
    expect(list.join("\n")).not.toContain("▾");

    const q = await world.open({ session: "giedi", config: { views: ["sessions", "contexts"] }, width: 200 });
    expect(q.title().startsWith("all sessions ·")).toBe(true);
    expect(q.labels().join("\n")).not.toContain("Atreides");
  });

  test("a session that needs me keeps its place by name in its context", async () => {
    const p = await world.open({ session: "giedi", width: 200 });
    p.unfoldAll();
    expect(p.shown().map((r) => r.slice(1))).toEqual([
      "▾ Atreides",
      "  ▾ Arrakis",
      "    ▾ Spice harvest quotas · Spice quotas",
      "        impl-quotas",
      "        review-quotas",
      "  ▾ Caladan",
      "      caladan-docs",
      "  giedi (current)",
      "  scratch",
    ]);
  });

  test("Scenario: Filtering across headings and sessions", async () => {
    const p = await world.open({ session: "giedi", width: 200 });
    p.press("/", "Arrakis");
    expect(p.footer()).toContain("/Arrakis");
    expect(p.labels().sort()).toEqual(
      ["▾ Atreides", "▾ Arrakis", "▾ Spice harvest quotas · Spice quotas", "impl-quotas", "review-quotas"].sort(),
    );

    p.press("C-u", "impl");
    expect(p.footer()).toContain("/impl");
    expect(p.labels()).toEqual(["▾ Atreides", "▾ Arrakis", "▾ Spice harvest quotas · Spice quotas", "impl-quotas"]);
    expect(p.cursorLabel()).toBe("impl-quotas");
  });

  test("Scenario: A query shows through folded headings", async () => {
    const p = await world.open({ session: "giedi", width: 200 });
    p.unfoldAll();
    p.press("Home");
    expect(p.cursorLabel()).toBe("▾ Atreides");
    p.press("h");
    expect(p.cursorLabel()).toBe("▸ Atreides (3)");

    p.press("/", "impl");
    expect(p.labels()).toContain("impl-quotas");
    expect(p.labels()).toContain("▾ Atreides");
    expect(p.labels()).toContain("▾ Spice harvest quotas · Spice quotas");
    expect(p.labels()).not.toContain("▸ Atreides (3)");

    p.press("Escape");
    expect(p.footer()).toContain("/impl · esc clears");
    p.press("Escape");
    expect(p.labels()).toContain("▸ Atreides (3)");
    expect(p.labels()).not.toContain("impl-quotas");
    expect(p.cursorLabel()).toBe("▸ Atreides (3)");
  });

  test("in the search input, enter on a heading does nothing and the query carries over to the sessions view", async () => {
    const p = await world.open({ session: "giedi", width: 200 });
    p.press("/", "Caladan");
    expect(p.labels()).toContain("caladan-docs");
    p.press("C-p", "C-p");
    expect(p.cursorLabel()).toBe("▾ Atreides");
    p.press("Enter");
    expect(p.isClosed()).toBe(false);
    expect(p.ui().mode.kind).toBe("search");
    expect(p.footer()).toContain("/Caladan");

    p.press("C-t");
    expect(p.title().startsWith("all sessions ·")).toBe(true);
    expect(p.footer()).toContain("/Caladan · esc clears");
  });

  test("a row the filter hides after a rename leaves the cursor on the first session row", async () => {
    const p = await world.open({ session: "giedi", width: 200 });
    p.press("/", "-", "quotas", "Escape");
    expect(p.footer()).toContain("/-quotas · esc clears");
    expect(p.cursorLabel()).toBe("impl-quotas");
    try {
      p.press("r", "C-u", "renamed");
      expect(p.footer()).toContain("rename impl-quotas → renamed");
      p.press("Enter");
      await p.settle();
      expect(p.labels()).not.toContain("impl-quotas");
      expect(p.cursorLabel()).toBe("review-quotas");
    } finally {
      if (world.hasSession("renamed")) world.renameSession("renamed", "impl-quotas");
    }
  });

  test("in the sessions view's search input, an edit that leaves the query empty puts the cursor on the first row", async () => {
    const p = await world.open({ session: "giedi", config: { views: ["sessions", "contexts"] }, width: 200 });
    expect(p.title().startsWith("all sessions ·")).toBe(true);
    p.press("/");
    expect(p.footer()).toContain("esc done");
    expect(p.shown()[0]!.startsWith("▌")).toBe(true);
    p.press("C-n");
    expect(p.shown()[0]!.startsWith("▌")).toBe(false);
    p.press("BSpace");
    expect(p.shown()[0]!.startsWith("▌")).toBe(true);
  });

  test("a key bound to contextsView goes straight to the view", async () => {
    const p = await world.open({
      session: "caladan-docs",
      config: { views: ["sessions", "contexts"], keys: { contextsView: ["4"] } },
      width: 200,
    });
    expect(p.title().startsWith("all sessions ·")).toBe(true);
    p.press("4");
    expect(p.ui().view).toBe("contexts");
    expect(p.labels()).toContain("▾ Atreides");
  });

  test("Scenario: The contexts view's title is empty", async () => {
    const p = await world.open({ session: "giedi", width: 200 });
    expect(p.ui().view).toBe("contexts");
    expect(p.title()).toBe("");
  });

  test("Scenario: The sort key does nothing in the contexts view", async () => {
    const p = await world.open({ session: "giedi", width: 200 });
    p.unfoldAll();
    const before = p.shown();

    p.press("s");
    expect(p.shown()).toEqual(before);
    expect(p.footer()).not.toContain("sort");
    expect(p.footer()).toContain("^t sessions ·");
    expect(p.title()).toBe("");

    p.press("C-t");
    expect(p.title()).toBe("all sessions · last attached");
    expect(p.footer()).toContain("s sort ·");
    p.press("s");
    expect(p.title()).toBe("all sessions · last activity");
    expect(p.footer()).toContain("s sort ·");
  });
});

describe("the rolled-up state on context headings", () => {
  const world = new FakeWorld("tms-ui-rollup");
  const SPICE = "Atreides / Arrakis / Spice quotas";

  beforeAll(async () => {
    for (const name of ["impl-quotas", "review-quotas", "caladan-docs", "giedi"]) world.addSession(name);
    for (const [name, path] of [
      ["impl-quotas", SPICE],
      ["review-quotas", SPICE],
      ["caladan-docs", "Atreides / Caladan"],
    ] as const) {
      await world.adopt(path, name);
    }
    world.setAgent("impl-quotas", { state: "running", since: now(), tasks: { ready: 0, total: 2 } });
    world.setAgent("review-quotas", { state: "waiting", since: now(), tasks: { ready: 0, total: 3 } });
    world.setAgent("caladan-docs", { state: "idle", since: now(), tasks: null });
  });

  afterAll(() => {
    world.dispose();
  });

  const groupNamed = (p: UiHarness, name: string) =>
    p.derived().rows.find((r) => r.node.kind === "group" && r.node.name === name)?.node;

  test("Scenario: A heading shows the most urgent state under it", async () => {
    const p = await world.open({ session: "giedi", width: 200 });
    p.unfoldAll();
    for (const name of ["Spice quotas", "Arrakis", "Atreides"]) {
      const node = groupNamed(p, name);
      expect(node?.kind).toBe("group");
      if (node?.kind === "group") expect(node.agent?.state).toBe("waiting");
    }
    const caladan = groupNamed(p, "Caladan");
    expect(caladan?.kind === "group" && caladan.agent?.state).toBe("idle");
  });

  test("Scenario: A heading counts running subagents", async () => {
    const p = await world.open({ session: "giedi", width: 200 });
    p.unfoldAll();
    const atreides = groupNamed(p, "Atreides");
    const arrakis = groupNamed(p, "Arrakis");
    const caladan = groupNamed(p, "Caladan");
    expect(atreides?.kind === "group" && atreides.running).toBe(5);
    expect(arrakis?.kind === "group" && arrakis.running).toBe(5);
    expect(caladan?.kind === "group" && caladan.running).toBe(0);
  });

  test("Scenario: Folding a heading", async () => {
    const p = await world.open({ session: "giedi", width: 200 });
    p.unfoldAll();
    p.press("Home");
    expect(p.cursorLabel()).toBe("▾ Atreides");
    p.press("h");
    expect(p.cursorLabel()).toBe("▸ Atreides (3)");
    const atreides = groupNamed(p, "Atreides");
    expect(atreides?.kind === "group" && atreides.agent?.state).toBe("waiting");
    expect(atreides?.kind === "group" && atreides.running).toBe(5);
    const all = p.labels().join("\n");
    for (const name of ["Arrakis", "Spice quotas", "Caladan", "impl-quotas", "review-quotas", "caladan-docs"]) {
      expect(all).not.toContain(name);
    }
  });
});

describe("the picker has no auto-groups view", () => {
  const world = new FakeWorld("tms-ui-no-groups");
  const LOOSE = "feat-dauntless-jump-plot";

  const cycle = (p: UiHarness) => {
    const titles = [p.title()];
    for (let i = 0; i < 5; i++) {
      p.press("C-t");
      const next = p.title();
      if (next === titles[0]) return titles;
      titles.push(next);
    }
    throw new Error(`the view key never came back to "${titles[0]}": ${titles.join(", ")}`);
  };

  beforeAll(async () => {
    for (const name of ["impl-quotas", LOOSE, "giedi"]) world.addSession(name);
    await world.adopt("Atreides / Arrakis", "impl-quotas");
  });

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: There is no groups view, with or without prefixes", async () => {
    const p = await world.open({
      session: "giedi",
      config: { autoGroups: { prefixes: ["feat-", "review-"] } },
      configPath: "/tmp/test-config.json",
      width: 240,
    });
    expect(p.ui().view).toBe("contexts");
    expect(p.footer()).toContain('config /tmp/test-config.json has errors: /: unknown key "autoGroups"; using defaults');
    for (const t of cycle(p)) expect(t).not.toMatch(/groups/i);

    const plain = await world.open({ session: "giedi", config: {}, width: 240 });
    expect(plain.ui().view).toBe("contexts");
    for (const t of cycle(plain)) expect(t).not.toMatch(/groups/i);
  });

  test("Scenario: A session nobody adopted is still found", async () => {
    const p = await world.open({ session: "giedi", width: 240 });
    const rows = p.labels();
    const lastHeading = Math.max(...rows.map((row, i) => (/^[▾▸] /.test(row) ? i : -1)));
    expect(lastHeading).toBeGreaterThanOrEqual(0);
    expect(rows.indexOf(LOOSE)).toBeGreaterThan(lastHeading);

    p.press("C-t");
    expect(p.title().startsWith("all sessions ·")).toBe(true);
    expect(p.labels()).toContain(LOOSE);
  });

  test("Scenario: A configuration that still names the groups view", async () => {
    const listed = await world.open({
      session: "giedi",
      config: { views: ["groups", "sessions"] },
      configPath: "/tmp/listed.json",
      width: 240,
    });
    expect(listed.ui().view).toBe("contexts");
    expect(listed.footer()).toContain(
      'config /tmp/listed.json has errors: /views/0: must be one of "sessions", "contexts"; using defaults',
    );

    const bound = await world.open({
      session: "giedi",
      config: { keys: { groupsView: ["3"] } },
      configPath: "/tmp/bound.json",
      width: 240,
    });
    expect(bound.ui().view).toBe("contexts");
    expect(bound.footer()).toContain(
      'config /tmp/bound.json has errors: /keys: unknown key "groupsView"; using defaults',
    );

    for (const line of [listed.footer(), bound.footer()]) {
      expect(line).not.toMatch(/groups view|prefixes/i);
    }
  });
});

describe("the picker has no jump keys", () => {
  const world = new FakeWorld("tms-ui-no-jump-keys");
  const OTHERS = ["caladan", "arrakis", "kaitain", "salusa"];

  beforeAll(() => {
    for (const name of [...OTHERS, "giedi"]) world.addSession(name);
  });

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: A digit or letter no longer switches session", async () => {
    const p = await world.open({ session: "giedi", width: 240 });
    expect(p.cursorLabel()).toBe("giedi (current)");
    const before = { rows: p.shown(), footer: p.footer() };

    p.press("3", "w");
    expect(p.isClosed()).toBe(false);
    expect(p.ui().view).toBe("contexts");
    expect(p.shown()).toEqual(before.rows);
    expect(p.footer()).toBe(before.footer);
  });

  test("Scenario: The key overview does not mention jump keys", () => {
    const { config } = parseConfig("{}", "config.json");
    const text = helpSections(config).flatMap((s) => s.entries.map((e) => `${e.keys.join(" ")} ${e.label}`)).join("\n");
    expect(text).not.toContain("jump to the session");
    expect(text).not.toContain("(key)");
  });

  test("Scenario: A configuration that still sets jump keys", async () => {
    const p = await world.open({
      session: "giedi",
      config: { hotkeys: { enabled: false, pool: "zxcv" } },
      configPath: "/tmp/hotkeys.json",
      width: 240,
    });
    expect(p.ui().view).toBe("contexts");
    expect(p.footer()).toContain('config /tmp/hotkeys.json has errors: /: unknown key "hotkeys"; using defaults');
  });
});

describe("a heading leads with its title", () => {
  const world = new FakeWorld("tms-ui-headings");
  const SPICE = "Atreides / Arrakis / Spice quotas";
  const TITLE = "Quota rules for the harvesters";

  const open = async (width: number) => {
    const p = await world.open({ session: "giedi", width });
    p.unfoldAll();
    return p;
  };

  const heading = (p: UiHarness, starts: string, width?: number) =>
    p.labels(width).find((row) => row.startsWith(`▾ ${starts}`) || row.startsWith(`▸ ${starts}`)) ?? "";

  beforeAll(async () => {
    for (const name of ["impl-quotas", "giedi"]) world.addSession(name);
    await world.adopt(SPICE, "impl-quotas");
    await world.setTitle(SPICE, TITLE);
    world.setAgent("impl-quotas", { state: "idle", since: now(), tasks: null });
  });

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: A heading leads with the title", async () => {
    const p = await open(200);
    expect(heading(p, TITLE)).toBe(`▾ ${TITLE} · Spice quotas`);
  });

  test("Scenario: A context with no title is headed by its context key", async () => {
    const p = await open(200);
    expect(heading(p, "Atreides")).toBe("▾ Atreides");
    expect(heading(p, "Arrakis")).toBe("▾ Arrakis");
  });

  const headingStatusWidth = () => {
    const { states } = parseConfig("{}", "config.json").config.agent;
    return Math.max(...Object.values(states).map((s) => 1 + [...s.icon].length + (s.showAge ? 4 : 0) + Math.max(s.showTasks ? 6 : 0, 3)));
  };

  test("Scenario: A heading that does not fit loses its context key first", async () => {
    const status = headingStatusWidth();
    const fits = 2 + 1 + 4 + 2 + Bun.stringWidth(`${TITLE} · Spice quotas`) + status;

    const exact = await open(fits);
    expect(heading(exact, TITLE, fits)).toBe(`▾ ${TITLE} · Spice quotas`);

    const short = await open(fits - 1);
    expect(heading(short, TITLE, fits - 1)).toBe(`▾ ${TITLE}`);
    expect(short.labels(fits - 1).join("\n")).not.toContain("Spice quotas");

    // With the preview shown, the heading is fitted to the narrower session pane beside it.
    const wide = await open(200);
    wide.press("p");
    await wide.settle();
    expect(heading(wide, TITLE, 200)).toBe(`▾ ${TITLE}`);
    wide.press("p");
    await wide.settle();
    expect(heading(wide, TITLE, 200)).toBe(`▾ ${TITLE} · Spice quotas`);

    // Narrower still, and folded: the title keeps its first word and ends in "…", and the count is whole.
    const narrow = await open(fits - 20);
    narrow.press("Home", "Down", "Down");
    expect(narrow.cursorLabel(fits - 20).startsWith("▾ Quota")).toBe(true);
    narrow.press("h");
    const folded = heading(narrow, "Quota", fits - 20);
    expect(folded).toMatch(/^▸ Quota rules for .*… \(1\)$/);
    expect(folded).not.toContain("Spice quotas");
  });

  test("Scenario: Search finds a heading by its title or by its context key", async () => {
    const status = headingStatusWidth();
    const width = 2 + 1 + 4 + 2 + Bun.stringWidth(`${TITLE} · Spice quotas`) + status - 1;
    const short = await open(width);
    expect(heading(short, TITLE, width)).toBe(`▾ ${TITLE}`);
    const kept = ["▾ Atreides", "▾ Arrakis", `▾ ${TITLE}`, "impl-quotas"];

    short.press("/", "harvesters");
    expect(short.footer()).toContain("/harvesters");
    expect(short.labels(width)).toEqual(kept);

    short.press("C-u", "spice");
    expect(short.footer()).toContain("/spice");
    expect(short.labels(width)).toEqual(kept);
    expect(short.labels(width).join("\n")).not.toContain("Spice quotas");
  });
});

describe("the contexts view goes by name", () => {
  const world = new FakeWorld("tms-ui-by-name");

  const open = async () => {
    const p = await world.open({ session: "giedi", width: 200 });
    p.unfoldAll();
    return p;
  };

  const between = (rowsShown: string[], start: string, end: string) =>
    rowsShown.slice(rowsShown.indexOf(start), rowsShown.indexOf(end));

  beforeAll(async () => {
    const members = [
      ["b-work", "Atreides"],
      ["a-work", "Atreides"],
      ["sietch-survey", "Atreides / Fremen"],
      ["water-count", "Atreides / Fremen"],
      ["arrakeen-docs", "Atreides / Palace"],
      ["plan-ten", "Planning 10"],
      ["plan-nine", "planning 9"],
      ["plan-hundred", "Planning 100"],
      ["wanderers", "Aaa"],
      ["zzz-notes", "Zzz"],
    ] as const;
    for (const name of [...members.map(([name]) => name), "giedi"]) world.addSession(name);
    for (const [name, path] of members) await world.adopt(path, name);
    for (const [path, title] of [
      ["Atreides / Fremen", "Zensunni"],
      ["Atreides / Palace", "Arrakeen"],
      ["Aaa", "Zensunni wanderers"],
    ] as const) {
      await world.setTitle(path, title);
    }
    for (const [name] of members) world.setAgent(name, { state: "idle", since: now(), tasks: null });
  });

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: Everything is ordered by name", async () => {
    const p = await open();
    const rows = p.shown().map((r) => r.slice(1));
    expect(between(rows, "▾ Atreides", "▾ planning 9")).toEqual([
      "▾ Atreides",
      "    a-work",
      "    b-work",
      "  ▾ Arrakeen · Palace",
      "      arrakeen-docs",
      "  ▾ Zensunni · Fremen",
      "      sietch-survey",
      "      water-count",
    ]);
  });

  test("Scenario: Case is ignored and numbers are ordered as numbers", async () => {
    const p = await open();
    const headings = p.shown().map((r) => r.slice(1)).filter((row) => /^▾ planning/i.test(row));
    expect(headings).toEqual(["▾ planning 9", "▾ Planning 10", "▾ Planning 100"]);
  });

  test("Scenario: A heading is ordered by the text it shows", async () => {
    const p = await open();
    const top = p.shown().map((r) => r.slice(1)).filter((row) => row.startsWith("▾ ") || /^ {2}[^\s▾▸]/.test(row));
    expect(top).toEqual([
      "▾ Atreides",
      "▾ planning 9",
      "▾ Planning 10",
      "▾ Planning 100",
      "▾ Zensunni wanderers · Aaa",
      "▾ Zzz",
      "  giedi (current)",
    ]);
  });

  test("Scenario: A session that needs attention does not move", async () => {
    const before = await open();
    const order = before.shown().map((r) => r.slice(1));
    expect(order.indexOf("  ▾ Zensunni · Fremen")).toBeGreaterThan(order.indexOf("  ▾ Arrakeen · Palace"));

    world.setAgent("water-count", { state: "waiting", since: now(), tasks: null });
    try {
      const after = await open();
      expect(after.shown().map((r) => r.slice(1))).toEqual(order);
      const fremen = after.derived().rows.find((r) => r.node.kind === "group" && r.node.name === "Fremen")?.node;
      expect(fremen?.kind === "group" && fremen.agent?.state).toBe("waiting");
    } finally {
      world.setAgent("water-count", { state: "idle", since: now(), tasks: null });
    }
  });
});

describe("the contexts view opens folded except on the way to the current session", () => {
  const world = new FakeWorld("tms-ui-open-folded");

  const headings = (p: UiHarness) => p.labels().filter((row) => /^[▾▸] /.test(row));

  beforeAll(async () => {
    const members = [
      ["impl-quotas", "Atreides / Arrakis"],
      ["caladan-docs", "Atreides / Caladan"],
      ["feyd", "Harkonnen"],
      ["rabban", "Harkonnen"],
    ] as const;
    for (const name of [...members.map(([name]) => name), "giedi"]) world.addSession(name);
    for (const [name, path] of members) await world.adopt(path, name);
    for (const [name] of members) {
      world.setAgent(name, { state: name === "rabban" ? "waiting" : "idle", since: now(), tasks: null });
    }
  });

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: Only the way to my session is unfolded", async () => {
    const p = await world.open({ session: "impl-quotas", width: 200 });
    expect(p.shown().map((r) => r.slice(1)).slice(0, 3)).toEqual(["▾ Atreides", "  ▾ Arrakis", "      impl-quotas (current)"]);
    expect(p.cursorLabel()).toBe("impl-quotas (current)");
    expect(headings(p)).toEqual(["▾ Atreides", "▾ Arrakis", "▸ Caladan (1)", "▸ Harkonnen (2)"]);
    const all = p.labels().join("\n");
    for (const name of ["caladan-docs", "feyd", "rabban"]) expect(all).not.toContain(name);
  });

  test("Scenario: Folds are not remembered", async () => {
    const first = await world.open({ session: "impl-quotas", width: 200 });
    first.goTo((row) => row.startsWith("▸ Harkonnen"));
    first.press("l");
    expect(first.labels()).toContain("rabban");
    expect(headings(first)).toContain("▾ Harkonnen");

    const again = await world.open({ session: "impl-quotas", width: 200 });
    expect(headings(again)).toContain("▸ Harkonnen (2)");
    for (const name of ["feyd", "rabban"]) expect(again.labels()).not.toContain(name);
  });

  test("Scenario: From a session in no context, everything is folded", async () => {
    const p = await world.open({ session: "giedi", width: 200 });
    expect(headings(p)).toEqual(["▸ Atreides (2)", "▸ Harkonnen (2)"]);
    for (const name of ["impl-quotas", "caladan-docs", "feyd", "rabban"]) expect(p.labels()).not.toContain(name);
    expect(p.cursorLabel()).toBe("giedi (current)");
  });

  test("Scenario: A folded heading still shows that something under it needs me", async () => {
    const p = await world.open({ session: "impl-quotas", width: 200 });
    const harkonnen = p.derived().rows.find((r) => r.node.kind === "group" && r.node.name === "Harkonnen")?.node;
    expect(p.labels()).toContain("▸ Harkonnen (2)");
    expect(harkonnen?.kind === "group" && harkonnen.agent?.state).toBe("waiting");
  });

  test("Scenario: Creating a session unfolds nothing", async () => {
    const p = await world.open({ session: "giedi", config: { newSession: { switch: false } }, width: 200 });
    p.press("Home");
    expect(p.cursorLabel()).toBe("▸ Atreides (2)");
    p.press("l");
    expect(p.labels()).toContain("▸ Arrakis (1)");
    const before = headings(p);
    expect(before).toEqual(["▾ Atreides", "▸ Arrakis (1)", "▸ Caladan (1)", "▸ Harkonnen (2)"]);

    try {
      p.press("n", "courageous", "Enter");
      await p.settle();
      expect(p.labels()).toContain("courageous");
      expect(p.cursorLabel()).toBe("courageous");
      expect(headings(p)).toEqual(before);
    } finally {
      if (world.hasSession("courageous")) world.killSession("courageous");
    }
  });
});

describe("narrow, widen and reset the contexts view", () => {
  const world = new FakeWorld("tms-ui-scope");

  const open = async () => {
    world.rememberScope([]);
    return world.open({ session: "giedi", width: 200 });
  };

  beforeAll(async () => {
    const members = [
      ["impl-quotas", "Atreides / Arrakis"],
      ["harvest-ops", "Atreides / Arrakis"],
      ["quota-rules", "Atreides / Arrakis / Spice quotas"],
      ["caladan-docs", "Atreides / Caladan"],
      ["feyd", "Harkonnen"],
    ] as const;
    for (const name of [...members.map(([name]) => name), "giedi"]) world.addSession(name);
    for (const [name, path] of members) await world.adopt(path, name);
    await world.setTitle("Atreides / Arrakis", "Spice operations");
  });

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: The scope keys do nothing where they would change nothing", async () => {
    const p = await open();
    const before = p.shown();
    expect(before).toEqual([" ▸ Atreides (4)", " ▸ Harkonnen (1)", "▌  giedi (current)"]);

    for (const key of ["L", "H", "0"]) {
      p.press(key);
      expect(p.shown()).toEqual(before);
    }

    p.press("/", "L", "H", "0");
    expect(p.footer()).toContain("/LH0");
    p.press("C-u", "e", "Escape");
    expect(p.footer()).toContain("/e · esc clears");
    p.goTo("▾ Atreides");
    const filtered = p.shown();
    expect(filtered).toContain("▌▾ Atreides");
    for (const key of ["L", "H", "0"]) {
      p.press(key);
      expect(p.shown()).toEqual(filtered);
    }

    p.press("Escape");
    expect(p.footer()).not.toContain("esc clears");
    expect(p.cursorLabel()).toBe("▸ Atreides (4)");
    p.press("L");
    await p.settle();
    expect(p.labels()).toEqual(["▸ Caladan (1)", "▸ Spice operations · Arrakis (3)"]);
  });

  test("Scenario: Narrow, widen and reset", async () => {
    const p = await open();
    expect(p.title()).toBe("");
    p.goTo("▸ Atreides (4)");
    p.press("l");
    p.goTo("▸ Spice operations · Arrakis (3)");

    p.press("L");
    await p.settle();
    expect(p.labels()).toEqual(["harvest-ops", "impl-quotas", "▸ Spice quotas (1)"]);
    expect(p.title()).toBe("Atreides / Arrakis · Spice operations");

    p.press("H");
    await p.settle();
    expect(p.labels()).toEqual(["▸ Caladan (1)", "▸ Spice operations · Arrakis (3)"]);
    expect(p.cursorLabel()).toBe("▸ Spice operations · Arrakis (3)");
    expect(p.title()).toBe("Atreides");

    p.press("l");
    p.goTo("impl-quotas");
    p.press("L");
    await p.settle();
    expect(p.labels()[0]).toBe("harvest-ops");
    expect(p.title()).toBe("Atreides / Arrakis · Spice operations");
    p.press("0");
    await p.settle();
    expect(p.labels()).toEqual([
      "▾ Atreides",
      "▸ Caladan (1)",
      "▾ Spice operations · Arrakis",
      "harvest-ops",
      "impl-quotas",
      "▸ Spice quotas (1)",
      "▸ Harkonnen (1)",
      "giedi (current)",
    ]);
    expect(p.title()).toBe("");
  });

  test("narrow, widen and reset move the scope, the cursor with it, and leave the folds", async () => {
    const p = await open();
    p.goTo("▸ Atreides (4)");
    p.press("l");
    p.goTo("▸ Spice operations · Arrakis (3)");

    p.press("L");
    await p.settle();
    expect(p.shown()).toEqual(["▌  harvest-ops", "   impl-quotas", " ▸ Spice quotas (1)"]);

    p.press("H");
    await p.settle();
    expect(p.shown()).toEqual([" ▸ Caladan (1)", "▌▸ Spice operations · Arrakis (3)"]);

    p.press("l");
    p.goTo("impl-quotas");
    p.press("L");
    await p.settle();
    expect(p.labels()).toEqual(["harvest-ops", "impl-quotas", "▸ Spice quotas (1)"]);
    p.goTo("impl-quotas");
    p.press("L");
    expect(p.labels()).toEqual(["harvest-ops", "impl-quotas", "▸ Spice quotas (1)"]);

    p.press("0");
    await p.settle();
    expect(p.labels()).toEqual([
      "▾ Atreides",
      "▸ Caladan (1)",
      "▾ Spice operations · Arrakis",
      "harvest-ops",
      "impl-quotas",
      "▸ Spice quotas (1)",
      "▸ Harkonnen (1)",
      "giedi (current)",
    ]);
    expect(p.cursorLabel()).toBe("▾ Atreides");
  });
});

describe("the title of a narrowed contexts view", () => {
  const world = new FakeWorld("tms-ui-scope-title");
  const PATH = "Atreides / Arrakis / Spice quotas";
  const TITLE = "Quota rules for the harvesters of the deep desert";

  beforeAll(async () => {
    for (const name of ["quota-rules", "giedi"]) world.addSession(name);
    await world.adopt(PATH, "quota-rules");
    await world.setTitle(PATH, TITLE);
  });

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: A title too long for the view", async () => {
    world.rememberScope([]);
    const p = await world.open({ session: "quota-rules", width: 60 });
    p.press("L");
    await p.settle();

    const wideTitle = p.title(60);
    expect(wideTitle.startsWith(`${PATH} · Quota rules`)).toBe(true);
    expect(wideTitle.endsWith("…")).toBe(true);
    expect(TITLE.startsWith(wideTitle.slice(`${PATH} · `.length, -1))).toBe(true);

    const narrowTitle = p.title(30);
    expect(narrowTitle.startsWith("…")).toBe(true);
    expect(narrowTitle.endsWith("Spice quotas")).toBe(true);
    expect(narrowTitle).not.toContain("·");
    expect(PATH.endsWith(narrowTitle.slice(1))).toBe(true);
  });
});

describe("the title counts what needs me outside the scope", () => {
  const world = new FakeWorld("tms-ui-scope-count");

  const open = async (width = 200, config: unknown = {}) => {
    world.rememberScope([]);
    const p = await world.open({ session: "giedi", config, width });
    p.press("Home", "L");
    await p.settle();
    return p;
  };

  beforeAll(async () => {
    const members = [
      ["impl-quotas", "Atreides / Arrakis"],
      ["caladan-docs", "Atreides / Caladan"],
      ["feyd", "Harkonnen"],
    ] as const;
    for (const name of [...members.map(([name]) => name), "giedi", "salusa"]) world.addSession(name);
    for (const [name, path] of members) await world.adopt(path, name);
  });

  afterEach(() => {
    for (const name of ["feyd", "salusa", "impl-quotas"]) world.setAgent(name, { state: "idle", since: now(), tasks: null });
  });

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: The title counts what needs me outside the scope", async () => {
    world.setAgent("feyd", { state: "waiting", since: now(), tasks: null });
    world.setAgent("salusa", { state: "waiting", since: now(), tasks: null });
    world.setAgent("impl-quotas", { state: "waiting", since: now(), tasks: null });

    const counted = await open();
    expect(counted.title()).toBe("Atreides · 2 outside need you");

    const unpinned = await open(200, { sessions: { pinNeedsMe: false } });
    expect(unpinned.title()).toBe("Atreides · 2 outside need you");

    expect(counted.title(30).endsWith(" · 2 outside need you")).toBe(true);
    expect(counted.title(24)).toBe("2 outside need you");

    world.setAgent("salusa", { state: "idle", since: now(), tasks: null });
    const one = await open();
    expect(one.title()).toBe("Atreides · 1 outside needs you");

    world.setAgent("feyd", { state: "idle", since: now(), tasks: null });
    const none = await open();
    expect(none.title()).toBe("Atreides");
  });

  test("Scenario: The sessions view has no scope", async () => {
    world.setAgent("feyd", { state: "waiting", since: now(), tasks: null });
    const p = await open();
    expect(p.title()).toBe("Atreides · 1 outside needs you");
    p.press("C-t");
    expect(p.title().startsWith("all sessions")).toBe(true);
    for (const name of ["caladan-docs", "feyd", "impl-quotas", "salusa"]) expect(p.labels()).toContain(name);
    expect(p.title()).toMatch(/^all sessions · [^·]+$/);
    expect(p.title()).not.toContain("Atreides");
    expect(p.title()).not.toContain("outside");
  });
});

describe("the picker remembers the scope", () => {
  const world = new FakeWorld("tms-ui-scope-kept");
  const members = [
    ["harvest-ops", "Atreides / Arrakis"],
    ["quota-rules", "Atreides / Arrakis / Spice quotas"],
    ["caladan-docs", "Atreides / Caladan"],
    ["feyd", "Harkonnen"],
  ] as const;

  beforeAll(async () => {
    for (const name of [...members.map(([name]) => name), "giedi"]) world.addSession(name);
    for (const [name, path] of members) await world.adopt(path, name);
  });

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: The scope is remembered, even when I am elsewhere", async () => {
    const first = await world.open({ session: "giedi", width: 200 });
    first.goTo("▸ Atreides (3)");
    first.press("L");
    await first.settle();
    expect(first.title()).toBe("Atreides");
    expect(world.rememberedScope()).toEqual(["Atreides"]);

    // Reopened from a session of "Harkonnen".
    const again = await world.open({ session: "feyd", width: 200 });
    expect(again.title()).toBe("Atreides");
    expect(again.labels()).toEqual(["▸ Arrakis (2)", "▸ Caladan (1)"]);
    expect(again.labels()).not.toContain("feyd");
    expect(again.cursorLabel()).toBe("▸ Arrakis (2)");
  });

  test("Scenario: Inside the scope, the way to my session is unfolded", async () => {
    expect(world.rememberedScope()).toEqual(["Atreides"]);
    const p = await world.open({ session: "quota-rules", width: 200 });
    expect(p.title()).toBe("Atreides");
    expect(p.cursorLabel()).toBe("quota-rules (current)");
    expect(p.labels()).toEqual(["▾ Arrakis", "harvest-ops", "▾ Spice quotas", "quota-rules (current)", "▸ Caladan (1)"]);
  });

  test("Scenario: A remembered scope that is gone falls back upwards", async () => {
    const first = await world.open({ session: "giedi", width: 200 });
    first.goTo("▸ Arrakis (2)");
    first.press("L");
    await first.settle();
    expect(first.title()).toBe("Atreides / Arrakis");
    expect(world.rememberedScope()).toEqual(["Atreides", "Arrakis"]);

    for (const name of ["harvest-ops", "quota-rules"]) await world.release(name);
    const fallen = await world.open({ session: "giedi", width: 200 });
    expect(fallen.title()).toBe("Atreides");
    expect(fallen.labels()).toEqual(["▸ Caladan (1)"]);
    expect(world.rememberedScope()).toEqual(["Atreides", "Arrakis"]);

    await world.adopt("Atreides / Arrakis", "harvest-ops");
    const back = await world.open({ session: "giedi", width: 200 });
    expect(back.title()).toBe("Atreides / Arrakis");
    expect(back.labels()).toEqual(["harvest-ops"]);
  });

  test("widen from a scope that fell back goes one level up from what is on screen, and is remembered", async () => {
    await world.release("harvest-ops");
    const p = await world.open({ session: "giedi", width: 200 });
    expect(p.title()).toBe("Atreides");
    p.press("H");
    await p.settle();
    expect(p.title()).toBe("");
    expect(p.labels()[0]).toBe("▸ Atreides (1)");
    expect(world.rememberedScope()).toEqual([]);
  });
});

describe("the remembered scope follows a renamed context", () => {
  const world = new FakeWorld("tms-ui-scope-renamed");
  const members = [
    ["harvest-ops", "Atreides / Arrakis"],
    ["stilgar", "Atreides / Arrakis / Sietch"],
    ["caladan-docs", "Atreides / Caladan"],
  ] as const;

  beforeAll(async () => {
    for (const name of [...members.map(([name]) => name), "giedi"]) world.addSession(name);
    for (const [name, path] of members) await world.adopt(path, name);
  });

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: The scope follows a renamed context", async () => {
    const first = await world.open({ session: "giedi", width: 200 });
    for (const h of ["▸ Atreides (3)", "▸ Arrakis (2)", "▸ Sietch (1)"]) {
      first.goTo(h);
      first.press("L");
      await first.settle();
      expect(first.labels()).not.toContain(h);
    }
    expect(first.title()).toBe("Atreides / Arrakis / Sietch");
    expect(world.rememberedScope()).toEqual(["Atreides", "Arrakis", "Sietch"]);

    expect(await world.renameContext("Atreides / Arrakis", "Dune")).toBeNull();
    expect(world.rememberedScope()).toEqual(["Atreides", "Dune", "Sietch"]);

    const again = await world.open({ session: "giedi", width: 200 });
    expect(again.title()).toBe("Atreides / Dune / Sietch");
    expect(again.labels()).toEqual(["stilgar"]);
    expect(world.rememberedScope()).toEqual(["Atreides", "Dune", "Sietch"]);
  });
});

describe("a query in a narrowed contexts view", () => {
  const world = new FakeWorld("tms-ui-scope-search");
  const members = [
    ["harvest", "Atreides / Arrakis"],
    ["caladan-docs", "Atreides"],
    ["harvest-plans", "Harkonnen"],
    ["giedi-prime", "Harkonnen"],
  ] as const;
  const SCOPE = ["▸ Arrakis (1)"];
  const LINE = "no match in Atreides · all contexts shown";

  const open = async () => {
    world.rememberScope(["Atreides"]);
    const p = await world.open({ session: "sietch", width: 200 });
    expect(p.labels()).toEqual(["caladan-docs", ...SCOPE]);
    expect(p.title()).toBe("Atreides");
    return p;
  };

  const search = (p: UiHarness, query: string) => {
    p.press("/", query, "Escape");
    expect(p.footer()).toContain(`/${query} · esc clears`);
  };

  beforeAll(async () => {
    for (const name of [...members.map(([name]) => name), "giedi-notes", "sietch"]) world.addSession(name);
    for (const [name, path] of members) await world.adopt(path, name);
  });

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: Matches inside the scope are all I see", async () => {
    const p = await open();
    search(p, "harvest");
    expect(p.labels()).toEqual(["▾ Arrakis", "harvest"]);
    expect(p.labels().join("\n")).not.toContain("Harkonnen");
    expect(p.labels().join("\n")).not.toContain("harvest-plans");
    expect(p.labels().join("\n")).not.toContain("all contexts shown");
    expect(p.title()).toBe("Atreides");
  });

  test("Scenario: Nothing inside the scope shows matches from all contexts, and clearing the query brings the scope back", async () => {
    const p = await open();
    search(p, "giedi");
    expect(p.labels()).toEqual([LINE, "▾ Harkonnen", "giedi-prime", "giedi-notes"]);
    expect(p.cursorLabel()).toBe("giedi-prime");
    expect(p.title()).toMatch(/^Atreides/);

    // Up from the first session row goes to the heading, not to the line.
    p.press("Up");
    expect(p.cursorLabel()).toBe("▾ Harkonnen");
    p.press("Up");
    expect(p.cursorLabel()).toBe("▾ Harkonnen");

    // Clearing the query: the rows of "Atreides" are back, folded as before, and the line is gone.
    p.press("Escape");
    expect(p.footer()).not.toContain("esc clears");
    expect(p.labels()).toEqual(["caladan-docs", ...SCOPE]);
    expect(p.title()).toBe("Atreides");
    expect(p.cursorLabel()).toBe("caladan-docs");
  });

  test("Scenario: Following a match out of the scope resets the scope", async () => {
    const p = await open();
    search(p, "giedi");
    expect(p.labels()[0]).toBe(LINE);
    expect(p.cursorLabel()).toBe("giedi-prime");
    p.press("Enter");
    await p.settle();
    expect(p.exitedWith()).toEqual({ type: "switch", name: "giedi-prime", pane: undefined, resetScope: true });
    expect(world.rememberedScope()).toEqual([]);

    const again = await world.open({ session: "sietch", width: 200 });
    expect(again.title()).toBe("");
    expect(again.labels()).toEqual(["▸ Atreides (2)", "▸ Harkonnen (2)", "giedi-notes", "sietch (current)"]);
  });

  test("Scenario: Following a match inside the scope keeps the scope", async () => {
    const p = await open();
    search(p, "harvest");
    expect(p.labels()).toEqual(["▾ Arrakis", "harvest"]);
    expect(p.cursorLabel()).toBe("harvest");
    p.press("Enter");
    await p.settle();
    expect(p.exitedWith()).toEqual({ type: "switch", name: "harvest", pane: undefined });
    expect(world.rememberedScope()).toEqual(["Atreides"]);

    const again = await world.open({ session: "sietch", width: 200 });
    expect(again.title()).toBe("Atreides");
    expect(again.labels()).toEqual(["caladan-docs", ...SCOPE]);
  });

  test("Scenario: Switching from the sessions view leaves the scope alone", async () => {
    const p = await open();
    p.press("C-t");
    expect(p.title().startsWith("all sessions ·")).toBe(true);
    p.press("/", "giedi-prime", "Enter");
    await p.settle();
    expect(p.exitedWith()).toEqual({ type: "switch", name: "giedi-prime", pane: undefined });
    expect(world.rememberedScope()).toEqual(["Atreides"]);

    const again = await world.open({ session: "sietch", width: 200 });
    expect(again.title()).toBe("Atreides");
    expect(again.labels()).toEqual(["caladan-docs", ...SCOPE]);
  });

  test("a match kept under a heading above the scope, but inside it, keeps the scope", async () => {
    world.rememberScope(["Atreides", "Arrakis"]);
    const p = await world.open({ session: "sietch", width: 200 });
    expect(p.title()).toBe("Atreides / Arrakis");
    search(p, "atreides");
    expect(p.labels()[0]).toBe("no match in Arrakis · all contexts shown");
    p.goTo("harvest");
    p.press("Enter");
    await p.settle();
    expect(p.exitedWith()).toEqual({ type: "switch", name: "harvest", pane: undefined });
    expect(world.rememberedScope()).toEqual(["Atreides", "Arrakis"]);
  });
});
