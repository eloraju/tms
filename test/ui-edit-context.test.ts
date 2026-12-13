import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { FakeWorld, type UiHarness } from "./helpers/ui-harness";

const ARRAKIS = "Atreides / Arrakis";
const CHOICE = " rename Arrakis: (k)ey/(t)itle · esc cancel";

const heading = (p: UiHarness, starts: string) =>
  p.labels().find((row) => row.startsWith(`▾ ${starts}`) || row.startsWith(`▸ ${starts}`)) ?? "";

describe("r on a heading edits its context", () => {
  const world = new FakeWorld("tms-ui-edit-context");
  const members = [
    ["impl-quotas", ARRAKIS],
    ["caladan-docs", "Atreides / Caladan"],
    ["feyd", "Harkonnen"],
  ] as const;

  const open = async () => {
    const p = await world.open({ session: "scratch", width: 200 });
    expect(p.ui().view).toBe("contexts");
    p.unfoldAll();
    return p;
  };

  const recordedAt = () =>
    world.inStore((db) => db.query<{ at: number }, []>("SELECT recorded_at AS at FROM contexts WHERE context_key = 'Arrakis'").get()!.at);

  beforeAll(async () => {
    for (const name of [...members.map(([name]) => name), "scratch"]) world.addSession(name);
    for (const [name, path] of members) await world.adopt(path, name);
  });

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: r on a heading asks, and r on a session does not", async () => {
    await world.setTitle(ARRAKIS, null);
    const p = await open();
    p.goTo("▾ Arrakis");
    const rows = p.shown();

    p.press("r");
    expect(p.footer()).toBe(CHOICE);
    // No other key answers the choice, and none of them moves the cursor.
    p.press("x", "j");
    expect(p.footer()).toBe(CHOICE);
    expect(p.shown()).toEqual(rows);
    p.press("Escape");
    expect(p.footer()).toContain("r rename");
    expect(p.shown()).toEqual(rows);

    // On a session, the prompt for the session's name.
    p.goTo("impl-quotas");
    p.press("r");
    expect(p.footer().startsWith(" rename impl-quotas → impl-quotas")).toBe(true);
    expect(p.footer()).toContain("enter save · esc cancel");
  });

  test("Scenario: The title prompt is filled in, and a text that is not a title keeps it open", async () => {
    await world.setTitle(ARRAKIS, "Spice quotas");
    const p = await open();
    p.goTo("▾ Spice quotas · Arrakis");

    p.press("r", "t");
    expect(p.footer().startsWith(" title of Atreides / Arrakis → Spice quotas")).toBe(true);
    expect(p.footer()).toContain("enter save · esc cancel");

    p.paste("\t");
    p.press("Enter");
    await p.settle();
    expect(p.footer()).toContain("   invalid title");
    expect(p.footer().startsWith(" title of Atreides / Arrakis → Spice quotas")).toBe(true);
    expect(p.footer()).toContain("invalid title: it must be one line");
    expect(p.footer()).not.toContain("enter save");
    expect(await world.list()).toContain("Arrakis — Spice quotas\n");

    p.press("BSpace");
    expect(p.footer()).toContain("enter save · esc cancel");
  });

  test("Scenario: esc in the title prompt, and an unchanged title, change nothing", async () => {
    await world.setTitle(ARRAKIS, "Spice quotas");
    const at = recordedAt();
    const p = await open();
    p.goTo("▾ Spice quotas · Arrakis");
    const rows = p.shown();
    const navigation = p.footer();

    p.press("r", "t", "x", "y");
    expect(p.footer().startsWith(" title of Atreides / Arrakis → Spice quotasxy")).toBe(true);
    p.press("Escape");
    expect(p.footer()).toBe(navigation);
    expect(p.shown()).toEqual(rows);
    expect(await world.list()).toContain("Arrakis — Spice quotas\n");

    // The title it has, confirmed: nothing is recorded as use of the context.
    p.press("r", "t");
    expect(p.footer().startsWith(" title of Atreides / Arrakis → Spice quotas ")).toBe(true);
    p.press("Enter");
    await p.settle();
    expect(p.footer()).toBe(navigation);
    expect(p.shown()).toEqual(rows);
    expect(recordedAt()).toBe(at);
  });

  test("Scenario: I give a context a title, and take it away", async () => {
    await world.setTitle(ARRAKIS, null);
    const p = await open();
    expect(p.labels().filter((row) => row.startsWith("▾ "))).toEqual([
      "▾ Atreides",
      "▾ Arrakis",
      "▾ Caladan",
      "▾ Harkonnen",
    ]);
    p.goTo("▾ Arrakis");

    p.press("r", "t");
    expect(p.footer().startsWith(" title of Atreides / Arrakis → ")).toBe(true);
    p.press("Spice quotas");
    expect(p.footer().startsWith(" title of Atreides / Arrakis → Spice quotas ")).toBe(true);
    p.press("Enter");
    await p.settle();

    expect(p.cursorLabel()).toBe("▾ Spice quotas · Arrakis");
    expect(p.labels().filter((row) => row.startsWith("▾ "))).toEqual([
      "▾ Atreides",
      "▾ Caladan",
      "▾ Spice quotas · Arrakis",
      "▾ Harkonnen",
    ]);
    expect(p.footer()).toContain("r rename");
    expect(await world.list()).toContain("Arrakis — Spice quotas\n");

    // Emptied and confirmed: the title is removed.
    p.press("r", "t");
    expect(p.footer().startsWith(" title of Atreides / Arrakis → Spice quotas ")).toBe(true);
    p.press("C-u", "Enter");
    await p.settle();
    expect(p.cursorLabel()).toBe("▾ Arrakis");
    expect(heading(p, "Spice quotas")).toBe("");
    expect(p.labels().filter((row) => row.startsWith("▾ "))).toEqual([
      "▾ Atreides",
      "▾ Arrakis",
      "▾ Caladan",
      "▾ Harkonnen",
    ]);
    expect(await world.list()).not.toContain("Spice quotas");
  });

  test("Scenario: I cancel a rename", async () => {
    await world.setTitle(ARRAKIS, "Spice quotas");
    const p = await open();
    p.goTo("▾ Spice quotas · Arrakis");
    const snapshot = { rows: p.shown(), title: p.title(), footer: p.footer() };
    const before = await world.list();

    p.press("r");
    expect(p.footer()).toBe(CHOICE);
    p.press("Escape");
    expect({ rows: p.shown(), title: p.title(), footer: p.footer() }).toEqual(snapshot);
    expect(await world.list()).toBe(before);
  });

  test("a context that is gone when enter is pressed closes the prompt with the reason, and the view is read again", async () => {
    await world.setTitle(ARRAKIS, null);
    const p = await open();
    p.goTo("▾ Arrakis");
    p.press("r", "t", "x");
    expect(p.footer().startsWith(" title of Atreides / Arrakis → x ")).toBe(true);

    expect(await world.renameContext(ARRAKIS, "Dune")).toBeNull();
    try {
      p.press("Enter");
      await p.settle();
      expect(p.footer()).toBe(' no context "Atreides / Arrakis"');
      expect(heading(p, "Dune")).toBe("▸ Dune (1)");
      expect(heading(p, "Arrakis")).toBe("");
      expect(await world.list()).not.toContain("— x");
    } finally {
      expect(await world.renameContext("Atreides / Dune", "Arrakis")).toBeNull();
    }
  });
});

describe("k at the choice edits the context key of the heading", () => {
  const world = new FakeWorld("tms-ui-edit-context-key");
  const members = [
    ["impl-quotas", ARRAKIS],
    ["sietch-ops", `${ARRAKIS} / Sietch`],
    ["caladan-docs", "Atreides / Caladan"],
    ["feyd", "Harkonnen"],
  ] as const;

  const reset = async () => {
    if ((await world.list()).includes("  Dune\n")) {
      expect(await world.renameContext("Atreides / Dune", "Arrakis")).toBeNull();
    }
  };

  const open = async (scope: string[]) => {
    world.rememberScope(scope);
    const p = await world.open({ session: "scratch", width: 200 });
    expect(p.title()).toBe(scope.join(" / "));
    return p;
  };

  beforeAll(async () => {
    for (const name of [...members.map(([name]) => name), "scratch"]) world.addSession(name);
    for (const [name, path] of members) await world.adopt(path, name);
  });

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: I change a context key from its heading", async () => {
    await reset();
    const p = await open([]);
    p.unfoldAll();
    p.goTo("▾ Arrakis");
    const before = p.labels();

    p.press("r");
    expect(p.footer()).toBe(CHOICE);
    p.press("k");
    expect(p.footer().startsWith(" context key of Atreides / Arrakis → Arrakis ")).toBe(true);
    expect(p.footer()).toContain("enter save · esc cancel");
    p.press("C-u", "Dune");
    expect(p.footer().startsWith(" context key of Atreides / Arrakis → Dune ")).toBe(true);
    p.press("Enter");
    await p.settle();

    expect(p.cursorLabel()).toBe("▾ Dune");
    const after = p.labels();
    const at = after.indexOf("▾ Dune");
    expect(after.slice(at, at + 4)).toEqual(
      before.slice(before.indexOf("▾ Arrakis")).slice(0, 4).map((label) => (label === "▾ Arrakis" ? "▾ Dune" : label)),
    );
    expect(after.slice(at + 1, at + 4).sort()).toEqual(["impl-quotas", "sietch-ops", "▾ Sietch"]);
    expect(after.indexOf("▾ Caladan")).toBeLessThan(at);
    expect(heading(p, "Arrakis")).toBe("");
    expect(await world.list()).toContain("Atreides\n  Caladan\n    - caladan-docs\n  Dune\n");
    expect(await world.list()).not.toContain("Arrakis");
  });

  test("Scenario: A text that cannot be the context key keeps the prompt open", async () => {
    await reset();
    const before = await world.list();
    const p = await open([]);
    p.unfoldAll();
    p.goTo("▾ Arrakis");
    p.press("r", "k");
    expect(p.footer().startsWith(" context key of Atreides / Arrakis → Arrakis ")).toBe(true);

    p.press("C-u", "Enter");
    await p.settle();
    expect(p.footer()).toBe(" context key of Atreides / Arrakis →     enter save · esc cancel");

    p.press("A / B");
    expect(p.footer().startsWith(' context key of Atreides / Arrakis → A / B    invalid context key "A / B"')).toBe(true);
    expect(p.footer()).not.toContain("enter save");
    p.press("Enter");
    await p.settle();
    expect(p.footer().startsWith(' context key of Atreides / Arrakis → A / B    invalid context key "A / B"')).toBe(true);

    p.press("C-u", "Caladan");
    expect(p.footer()).toBe(' context key of Atreides / Arrakis → Caladan    "Atreides / Caladan" already exists');
    p.press("Enter");
    await p.settle();
    expect(p.footer()).toBe(' context key of Atreides / Arrakis → Caladan    "Atreides / Caladan" already exists');

    p.press("Escape");
    expect(p.footer()).toContain("r rename");
    expect(p.cursorLabel()).toBe("▾ Arrakis");
    expect(await world.list()).toBe(before);
  });

  test("Scenario: A scope at the renamed context follows it, on screen and in the store", async () => {
    await reset();
    const p = await open(["Atreides", "Arrakis"]);
    p.press("/", "Arrakis", "Escape");
    expect(p.footer()).toContain("/Arrakis · esc clears");
    p.goTo("▾ Arrakis");

    p.press("r", "k", "C-u", "Dune");
    expect(p.footer().startsWith(" context key of Atreides / Arrakis → Dune ")).toBe(true);
    p.press("Enter");
    await p.settle();

    expect(p.footer().startsWith(" context key")).toBe(false);
    expect(p.title()).toBe("Atreides / Dune");
    expect(p.labels()).toContain("impl-quotas");
    expect(world.rememberedScope()).toEqual(["Atreides", "Dune"]);
  });

  test("Scenario: The scope on screen follows a rename", async () => {
    await reset();
    const p = await open(["Atreides", "Arrakis"]);
    p.press("H");
    await p.settle();
    expect(p.title()).toBe("Atreides");
    expect(p.cursorLabel()).toBe(heading(p, "Arrakis"));

    p.press("r", "k", "C-u", "Dune");
    expect(p.footer().startsWith(" context key of Atreides / Arrakis → Dune ")).toBe(true);
    p.press("Enter");
    await p.settle();

    expect(p.cursorLabel().startsWith("▸ Dune") || p.cursorLabel().startsWith("▾ Dune")).toBe(true);
    expect(world.rememberedScope()).toEqual(["Atreides"]);

    p.press("L");
    await p.settle();
    expect(p.title()).toBe("Atreides / Dune");
    expect(world.rememberedScope()).toEqual(["Atreides", "Dune"]);
  });
});

describe("the context key prompt says when the context key is taken", () => {
  const worlds: FakeWorld[] = [];
  const AGENT = "0f2b99a2-a758-4301-877e-b3acf4c23d1a";
  const members = [
    ["impl-quotas", ARRAKIS],
    ["caladan-docs", "Atreides / Caladan"],
  ] as const;

  const fresh = async () => {
    const world = new FakeWorld("tms-ui-key-taken");
    worlds.push(world);
    for (const name of [...members.map(([name]) => name), "giedi-ops", "scratch"]) world.addSession(name);
    for (const [name, path] of members) await world.adopt(path, name);
    world.setRunningAgents("giedi-ops", [{ agentId: AGENT, directory: "/home/paul/giedi", configDir: "/home/paul/.claude" }]);
    await world.adopt("Atreides / Giedi", "giedi-ops");
    world.setRunningAgents("giedi-ops", []);
    await world.release("giedi-ops");
    return world;
  };

  const prompt = async (world: FakeWorld) => {
    const p = await world.open({ session: "scratch", width: 200 });
    p.unfoldAll();
    p.goTo("▾ Arrakis");
    p.press("r", "k");
    expect(p.footer().startsWith(" context key of Atreides / Arrakis → Arrakis ")).toBe(true);
    return p;
  };

  afterAll(() => {
    for (const w of worlds) w.dispose();
  });

  test("Scenario: The context key I type is taken", async () => {
    const world = await fresh();
    expect(await world.list()).toContain("  Giedi (archived)\n");
    expect(await world.history("Atreides / Giedi")).toContain(AGENT);
    const p = await prompt(world);

    p.press("C-u", "Caladan");
    expect(p.footer()).toBe(' context key of Atreides / Arrakis → Caladan    "Atreides / Caladan" already exists');
    p.press("Enter");
    await p.settle();
    expect(p.footer()).toBe(' context key of Atreides / Arrakis → Caladan    "Atreides / Caladan" already exists');

    p.press("C-u", "Giedi");
    expect(p.footer()).toBe(" context key of Atreides / Arrakis → Giedi    replaces an archived context");
    expect(await world.list()).toContain("  Giedi (archived)\n");

    p.press("Enter");
    await p.settle();
    expect(p.cursorLabel()).toBe("▾ Giedi");
    expect(heading(p, "Arrakis")).toBe("");
    expect(await world.list()).toBe(["Atreides", "  Caladan", "    - caladan-docs", "  Giedi", "    - impl-quotas", ""].join("\n"));
    expect(await world.history("Atreides / Giedi")).not.toContain(AGENT);
  });

  test("Scenario: Data that is out of date is read again, and nothing is cleared unannounced", async () => {
    const world = await fresh();
    const p = await prompt(world);
    p.press("C-u", "Giedi");
    expect(p.footer()).toBe(" context key of Atreides / Arrakis → Giedi    replaces an archived context");

    await world.adopt("Atreides / Giedi", "giedi-ops");
    const before = await world.list();
    expect(before).toBe(
      ["Atreides", "  Arrakis", "    - impl-quotas", "  Caladan", "    - caladan-docs", "  Giedi", "    - giedi-ops", ""].join("\n"),
    );
    p.press("Enter");
    await p.settle();

    expect(p.footer()).toBe(' context key of Atreides / Arrakis → Giedi    "Atreides / Giedi" already exists');
    expect(heading(p, "Giedi")).not.toBe("");
    expect(await world.list()).toBe(before);
    expect(await world.history("Atreides / Giedi")).toContain(AGENT);
  });

  test("a context archived since the last read gets its line, and only a second enter clears it", async () => {
    const world = await fresh();
    const p = await prompt(world);
    p.press("C-u", "Ix");
    expect(p.footer()).toBe(" context key of Atreides / Arrakis → Ix    enter save · esc cancel");

    await world.adopt("Atreides / Ix", "giedi-ops");
    await world.release("giedi-ops");
    const before = await world.list();
    expect(before).toContain("  Ix (archived)\n");
    p.press("Enter");
    await p.settle();

    expect(p.footer()).toBe(" context key of Atreides / Arrakis → Ix    replaces an archived context");
    expect(p.footer()).not.toContain("--replace-archived");
    expect(await world.list()).toBe(before);

    p.press("Enter");
    await p.settle();
    expect(p.cursorLabel()).toBe("▾ Ix");
    expect(await world.list()).not.toContain("Arrakis");
  });
});

describe("an edited heading is on screen after the edit", () => {
  const world = new FakeWorld("tms-ui-heading-after-edit");
  const members = [
    ["impl-quotas", ARRAKIS],
    ["caladan-docs", "Atreides / Caladan"],
    ["feyd", "Harkonnen"],
  ] as const;

  const query = (p: UiHarness, text: string) => {
    p.press("/", text, "Escape");
    expect(p.footer()).toContain(`/${text} · esc clears`);
  };

  const reset = async () => {
    if (/^  Dune\b/m.test(await world.list())) expect(await world.renameContext("Atreides / Dune", "Arrakis")).toBeNull();
    for (const path of [ARRAKIS, "Harkonnen"]) await world.setTitle(path, null);
  };

  const open = async (scope: string[]) => {
    world.rememberScope(scope);
    const p = await world.open({ session: "scratch", width: 200 });
    expect(p.title()).toBe(scope.join(" / "));
    return p;
  };

  beforeAll(async () => {
    for (const name of [...members.map(([name]) => name), "scratch"]) world.addSession(name);
    for (const [name, path] of members) await world.adopt(path, name);
  });

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: A query that would hide the renamed heading is cleared", async () => {
    await reset();
    const p = await open([]);
    expect(heading(p, "Atreides").startsWith("▸ ")).toBe(true);
    query(p, "arr");
    p.goTo(heading(p, "Arrakis"));

    p.press("r", "k", "C-u", "Dune");
    expect(p.footer().startsWith(" context key of Atreides / Arrakis → Dune ")).toBe(true);
    p.press("Enter");
    await p.settle();

    expect(p.footer()).toContain("r rename");
    expect(p.footer()).not.toContain("esc clears");
    expect(p.cursorLabel().startsWith("▸ Dune") || p.cursorLabel().startsWith("▾ Dune")).toBe(true);
    expect(heading(p, "Atreides").startsWith("▾ ")).toBe(true);
    expect(await world.list()).toContain("  Dune\n");

    query(p, "dune");
    p.goTo(heading(p, "Dune"));
    p.press("r", "t");
    expect(p.footer().startsWith(" title of Atreides / Dune → ")).toBe(true);
    p.press("Spice quotas", "Enter");
    await p.settle();

    expect(p.footer()).toContain("r rename");
    expect(p.footer()).not.toContain("esc clears");
    expect(p.cursorLabel().startsWith("▸ Spice quotas · Dune") || p.cursorLabel().startsWith("▾ Spice quotas · Dune")).toBe(true);
    expect(await world.list()).toContain("  Dune — Spice quotas\n");
  });

  test("Scenario: An edit outside the scope resets it, and an edit of the scope's own context does not", async () => {
    await reset();
    const p = await open(["Atreides", "Arrakis"]);
    query(p, "Harkonnen");
    p.goTo(heading(p, "Harkonnen"));
    p.press("r", "t");
    expect(p.footer().startsWith(" title of Harkonnen → ")).toBe(true);
    p.press("Giedi plans", "Enter");
    await p.settle();

    expect(p.footer()).not.toContain("esc clears");
    expect(p.title()).toBe("");
    expect(p.cursorLabel().startsWith("▸ Giedi plans · Harkonnen") || p.cursorLabel().startsWith("▾ Giedi plans · Harkonnen")).toBe(true);
    expect(world.rememberedScope()).toEqual([]);

    const q = await open(["Atreides", "Arrakis"]);
    query(q, "Arrakis");
    q.goTo(heading(q, "Arrakis"));
    q.press("r", "k", "C-u", "Dune");
    expect(q.footer().startsWith(" context key of Atreides / Arrakis → Dune ")).toBe(true);
    q.press("Enter");
    await q.settle();

    expect(q.footer()).not.toContain("esc clears");
    expect(q.title()).toBe("Atreides / Dune");
    expect(q.shown()[0]?.startsWith("▌")).toBe(true);
    expect(q.cursorLabel()).toBe("impl-quotas");
    expect(world.rememberedScope()).toEqual(["Atreides", "Dune"]);
  });

  test("Scenario: A cancelled edit leaves the query", async () => {
    await reset();
    const p = await open([]);
    query(p, "arr");
    p.goTo(heading(p, "Arrakis"));
    const rows = p.shown();
    const navigation = p.footer();

    p.press("r");
    expect(p.footer()).toBe(CHOICE);
    p.press("Escape");
    expect(p.footer()).toBe(navigation);
    expect(p.footer()).toContain("/arr · esc clears");
    expect(p.shown()).toEqual(rows);
  });
});
