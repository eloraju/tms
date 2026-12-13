import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { FakeWorld, type UiHarness } from "./helpers/ui-harness";

const STEP = ["   no context", " ▾ Atreides", "   ▾ Arrakis", " ▾ Harkonnen"];
const withCursor = (index: number) => STEP.map((row, i) => (i === index ? `▌${row.slice(1)}` : row));

describe("m on a session opens the destination step", () => {
  const world = new FakeWorld("tms-ui-move");
  const members = [
    ["impl-quotas", "Atreides / Arrakis"],
    ["harvest-ops", "Atreides / Arrakis"],
    ["caladan-docs", "Atreides"],
    ["feyd", "Harkonnen"],
  ] as const;

  const open = async (scope: string[], config: unknown = {}) => {
    world.rememberScope(scope);
    const p = await world.open({ session: "scratch", config, width: 200 });
    expect(p.ui().view).toBe("contexts");
    const first = scope.length ? "caladan-docs" : "▸ Atreides (3)";
    expect(p.labels()[0]).toBe(first);
    return p;
  };

  beforeAll(async () => {
    for (const name of [...members.map(([name]) => name), "scratch"]) world.addSession(name);
    for (const [name, path] of members) await world.adopt(path, name);
  });

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: The step lists contexts outside a narrowed scope", async () => {
    const p = await open(["Atreides"]);
    expect(p.title()).toBe("Atreides");
    expect(p.shown()).toEqual(["▌  caladan-docs", " ▸ Arrakis (2)"]);
    expect(p.footer()).toContain("m move");

    p.press("m");
    expect(p.title()).toBe("move caladan-docs to");
    expect(p.shown()).toEqual(withCursor(1));
    expect(p.footer()).toBe(" enter move · / filter · esc cancel");
  });

  test("the cursor starts on where the session is and moves over the rows; other keys do nothing", async () => {
    const p = await open([]);
    p.goTo("scratch (current)");
    p.press("m");
    expect(p.title()).toBe("move scratch to");
    expect(p.shown()).toEqual(withCursor(0));

    p.press("j", "j");
    expect(p.shown()[2]!.startsWith("▌")).toBe(true);
    p.press("G");
    expect(p.shown()[3]!.startsWith("▌")).toBe(true);
    p.press("j", "k");
    expect(p.shown()[2]!.startsWith("▌")).toBe(true);
    p.press("g", "g");
    expect(p.shown()[0]!.startsWith("▌")).toBe(true);

    // Keys with no meaning in the step leave it as it is.
    p.press("Down");
    expect(p.shown()[1]!.startsWith("▌")).toBe(true);
    const before = { rows: p.shown(), title: p.title(), footer: p.footer() };
    p.press("?", "m", "r", "x", "n", "l", "h", "L", "C-t", "p");
    expect({ rows: p.shown(), title: p.title(), footer: p.footer() }).toEqual(before);
    expect(await world.list()).not.toContain("scratch");
  });

  test("Scenario: m does nothing in the sessions view", async () => {
    const p = await open([]);
    p.press("C-t");
    expect(p.title().startsWith("all sessions")).toBe(true);
    const before = { rows: p.shown(), title: p.title(), footer: p.footer() };
    expect(before.footer).not.toContain("m move");
    p.press("m");
    expect({ rows: p.shown(), title: p.title(), footer: p.footer() }).toEqual(before);
  });

  test("the key of the step can be changed", async () => {
    const p = await open(["Atreides"], { keys: { move: ["M"] } });
    expect(p.footer()).toContain("M move");
    const before = { rows: p.shown(), title: p.title(), footer: p.footer() };
    p.press("m");
    expect({ rows: p.shown(), title: p.title(), footer: p.footer() }).toEqual(before);
    p.press("M");
    expect(p.title()).toBe("move caladan-docs to");
  });

  test("Scenario: I back out of a mistaken move", async () => {
    const listed = await world.list();
    expect(listed).toContain("Arrakis");

    const p = await open([]);
    p.goTo("▸ Atreides (3)");
    p.press("l");
    expect(p.labels()).toContain("▸ Arrakis (2)");
    p.goTo("▸ Arrakis (2)");
    p.press("l");
    expect(p.cursorLabel()).toBe("▾ Arrakis");
    p.press("h");
    expect(p.cursorLabel()).toBe("▸ Arrakis (2)");
    p.press("L");
    await p.settle();
    expect(p.title()).toBe("Atreides / Arrakis");
    p.press("H");
    await p.settle();
    expect(p.title()).toBe("Atreides");
    expect(p.shown()).toEqual(["   caladan-docs", "▌▸ Arrakis (2)"]);

    // A query left in place: it keeps the one session.
    p.press("/", "docs");
    expect(p.footer()).toContain("/docs");
    p.press("Escape");
    expect(p.footer()).toContain("/docs · esc clears");
    expect(p.cursorLabel()).toBe("caladan-docs");
    expect(p.shown()).toEqual(["▌  caladan-docs"]);
    const before = { rows: p.shown(), title: p.title(), footer: p.footer() };

    p.press("m");
    expect(p.title()).toBe("move caladan-docs to");
    expect(p.shown()).toEqual(withCursor(1));
    p.press("j");
    expect(p.shown()[2]!.startsWith("▌")).toBe(true);
    p.press("Escape");
    expect({ rows: p.shown(), title: p.title(), footer: p.footer() }).toEqual(before);
    expect(p.footer()).toContain("/docs · esc clears");

    p.press("Escape");
    expect(p.footer()).not.toContain("esc clears");
    expect(p.title()).toBe("Atreides");
    expect(p.labels()).toEqual(["caladan-docs", "▸ Arrakis (2)"]);
    expect(await world.list()).toBe(listed);
  });
});

describe("enter in the destination step moves the session", () => {
  const world = new FakeWorld("tms-ui-enter");
  const members = [
    ["impl-quotas", "Atreides / Arrakis"],
    ["harvest-ops", "Atreides / Arrakis"],
    ["caladan-docs", "Atreides / Caladan"],
    ["feyd", "Harkonnen"],
  ] as const;
  const step = (index: number) =>
    ["   no context", " ▾ Atreides", "   ▾ Arrakis", "   ▾ Caladan", " ▾ Harkonnen"].map((row, i) =>
      i === index ? `▌${row.slice(1)}` : row,
    );
  const START = ["Atreides", "  Arrakis", "    - harvest-ops", "    - impl-quotas", "  Caladan", "    - caladan-docs", "Harkonnen", "  - feyd", ""].join("\n");
  const MOVED = ["Atreides", "  Arrakis", "    - harvest-ops", "  Caladan", "    - caladan-docs", "Harkonnen", "  - feyd", "  - impl-quotas", ""].join("\n");

  const reset = async () => {
    for (const name of [...members.map(([name]) => name), "scratch"]) {
      if (!world.hasSession(name)) world.addSession(name);
    }
    for (const [name, path] of members) await world.adopt(path, name);
    await world.release("scratch");
  };

  const open = async (scope: string[], first: string) => {
    world.rememberScope(scope);
    const p = await world.open({ session: "feyd", width: 200 });
    expect(p.ui().view).toBe("contexts");
    expect(p.labels()[0]).toBe(first);
    return p;
  };

  const unfold = (p: UiHarness, folded: string, unfolded: string) => {
    p.goTo(folded);
    p.press("l");
    expect(p.cursorLabel()).toBe(unfolded);
  };

  const stepFor = (p: UiHarness, label: string, name = label) => {
    p.goTo(label);
    p.press("m");
    expect(p.title()).toBe(`move ${name} to`);
  };

  beforeAll(reset);

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: I move the session under the cursor into another context", async () => {
    await reset();
    const p = await open([], "▸ Atreides (3)");
    unfold(p, "▸ Atreides (3)", "▾ Atreides");
    unfold(p, "▸ Arrakis (2)", "▾ Arrakis");
    stepFor(p, "impl-quotas");
    expect(p.shown()).toEqual(step(2));
    expect(p.footer()).toBe(" enter move · / filter · esc cancel");

    p.press("G");
    expect(p.shown()[4]!.startsWith("▌")).toBe(true);
    p.press("Enter");
    await p.settle();

    expect(p.cursorLabel()).toBe("impl-quotas");
    expect(p.title()).toBe("");
    expect(p.labels()).toEqual([
      "▾ Atreides",
      "▾ Arrakis",
      "harvest-ops",
      "▸ Caladan (1)",
      "▾ Harkonnen",
      "feyd (current)",
      "impl-quotas",
      "scratch",
    ]);
    expect(p.footer()).toContain("enter switch");
    expect(await world.list()).toBe(MOVED);
  });

  test("Scenario: I release the session under the cursor", async () => {
    await reset();
    await world.adopt("Atreides", "scratch");
    expect(await world.list()).toContain("scratch");
    const p = await open([], "▸ Atreides (4)");
    unfold(p, "▸ Atreides (4)", "▾ Atreides");
    stepFor(p, "scratch");
    expect(p.shown()).toEqual(step(1));

    p.press("k");
    expect(p.shown()[0]!.startsWith("▌")).toBe(true);
    p.press("Enter");
    await p.settle();

    expect(p.title()).toBe("");
    expect(p.labels().at(-1)).toBe("scratch");
    expect(p.cursorLabel()).toBe("scratch");
    expect(p.labels()).toEqual(["▾ Atreides", "▸ Arrakis (2)", "▸ Caladan (1)", "▾ Harkonnen", "feyd (current)", "scratch"]);
    expect(await world.list()).toBe(START);
  });

  test("Scenario: A move out of the scope resets it and is remembered", async () => {
    await reset();
    const p = await open(["Atreides"], "▸ Arrakis (2)");
    expect(p.title()).toBe("Atreides");
    unfold(p, "▸ Arrakis (2)", "▾ Arrakis");
    stepFor(p, "impl-quotas");
    expect(p.shown()).toEqual(step(2));

    p.press("j", "j");
    expect(p.shown()[4]!.startsWith("▌")).toBe(true);
    p.press("Enter");
    await p.settle();

    expect(p.cursorLabel()).toBe("impl-quotas");
    expect(p.title()).toBe("");
    expect(p.labels()).toEqual(["▸ Atreides (2)", "▾ Harkonnen", "feyd (current)", "impl-quotas", "scratch"]);
    expect(world.rememberedScope()).toEqual([]);
    expect(await world.list()).toBe(MOVED);
  });

  test("Scenario: A move inside the scope keeps it", async () => {
    await reset();
    const p = await open(["Atreides"], "▸ Arrakis (2)");
    unfold(p, "▸ Arrakis (2)", "▾ Arrakis");
    stepFor(p, "harvest-ops");

    p.press("j");
    expect(p.shown()[3]!.startsWith("▌")).toBe(true);
    p.press("Enter");
    await p.settle();

    expect(p.cursorLabel()).toBe("harvest-ops");
    expect(p.title()).toBe("Atreides");
    expect(p.labels()).toEqual(["▾ Arrakis", "impl-quotas", "▾ Caladan", "caladan-docs", "harvest-ops"]);
    expect(world.rememberedScope()).toEqual(["Atreides"]);
  });

  test("a move that archives the context of the scope leaves the view at its fallback and what is remembered untouched", async () => {
    await reset();
    await world.adopt("Harkonnen", "harvest-ops");
    const p = await open(["Atreides", "Arrakis"], "impl-quotas");
    expect(p.title()).toBe("Atreides / Arrakis");
    stepFor(p, "impl-quotas");

    p.press("j");
    expect(p.shown()[3]!.startsWith("▌")).toBe(true);
    p.press("Enter");
    await p.settle();

    expect(p.title()).toBe("Atreides");
    expect(p.cursorLabel()).toBe("impl-quotas");
    expect(p.labels()).toEqual(["▾ Caladan", "caladan-docs", "impl-quotas"]);
    expect(world.rememberedScope()).toEqual(["Atreides", "Arrakis"]);
  });

  test("Scenario: A query left in the contexts view is cleared by a completed move", async () => {
    await reset();
    const p = await open([], "▸ Atreides (3)");
    p.press("/", "quotas");
    expect(p.footer()).toContain("/quotas");
    p.press("Escape");
    expect(p.footer()).toContain("/quotas · esc clears");
    expect(p.cursorLabel()).toBe("impl-quotas");

    p.press("m");
    expect(p.title()).toBe("move impl-quotas to");
    p.press("G");
    expect(p.shown()[4]!.startsWith("▌")).toBe(true);
    p.press("Enter");
    await p.settle();

    expect(p.title()).toBe("");
    expect(p.footer()).not.toContain("quotas");
    expect(p.cursorLabel()).toBe("impl-quotas");
    expect(p.footer()).not.toContain("esc clears");
    expect(p.labels()).toEqual(["▸ Atreides (2)", "▾ Harkonnen", "feyd (current)", "impl-quotas", "scratch"]);
  });

  test("Scenario: A move that fails changes nothing and says why", async () => {
    await reset();
    const before = await world.list();
    const p = await open([], "▸ Atreides (3)");
    const view = p.labels();
    stepFor(p, "scratch");
    expect(p.shown()).toEqual(step(0));

    world.killSession("scratch");
    p.press("Enter");
    await p.settle();

    expect(p.footer()).toContain('no session "scratch"');
    expect(p.title()).toBe("");
    expect(p.labels()).toEqual(view.filter((label) => label !== "scratch"));
    expect(await world.list()).toBe(before);
  });

  test("Scenario: The destination is outside the scope on screen", async () => {
    await reset();
    const p = await open(["Atreides"], "▸ Arrakis (2)");
    expect(p.title()).toBe("Atreides");
    unfold(p, "▸ Arrakis (2)", "▾ Arrakis");
    stepFor(p, "impl-quotas");

    p.press("/", "Harkonnen");
    expect(p.footer().startsWith(" /Harkonnen")).toBe(true);
    expect(p.shown()).toEqual(["▌▾ Harkonnen"]);
    p.press("Enter");
    await p.settle();

    expect(p.cursorLabel()).toBe("impl-quotas");
    expect(p.title()).toBe("");
    expect(p.labels()).toEqual(["▸ Atreides (2)", "▾ Harkonnen", "feyd (current)", "impl-quotas", "scratch"]);
    expect(p.footer()).not.toContain("Harkonnen");
    expect(world.rememberedScope()).toEqual([]);
    expect(await world.list()).toBe(MOVED);
  });

  test("Scenario: Esc leaves the step one layer at a time", async () => {
    await reset();
    const p = await open([], "▸ Atreides (3)");
    p.press("/", "quotas");
    expect(p.footer()).toContain("/quotas");
    p.press("Escape");
    expect(p.footer()).toContain("/quotas · esc clears");
    expect(p.cursorLabel()).toBe("impl-quotas");
    const view = { rows: p.shown(), title: p.title(), footer: p.footer() };

    p.press("m");
    expect(p.title()).toBe("move impl-quotas to");
    expect(p.shown()).toEqual(step(2));
    expect(p.footer()).toBe(" enter move · / filter · esc cancel");
    p.press("/", "hark");
    expect(p.footer().startsWith(" /hark")).toBe(true);
    expect(p.footer()).toContain("esc done");
    expect(p.shown()).toEqual(["▌▾ Harkonnen"]);

    // First the input closes, with the filter kept.
    p.press("Escape");
    expect(p.footer().startsWith(" /hark · esc clears")).toBe(true);
    expect(p.shown()).toEqual(["▌▾ Harkonnen"]);
    expect(p.title()).toBe("move impl-quotas to");

    // Then all rows are back, with the cursor on the row it started on.
    p.press("Escape");
    expect(p.shown()).toEqual(step(2));
    expect(p.footer()).toBe(" enter move · / filter · esc cancel");

    // Then the contexts view, with its own query as it was.
    p.press("Escape");
    expect({ rows: p.shown(), title: p.title(), footer: p.footer() }).toEqual(view);
    expect(p.footer()).toContain("/quotas · esc clears");
    expect(await world.list()).toBe(START);
  });

  test("in the input the cursor is on the first row that matches, and a filter that keeps nothing leaves enter nothing to do", async () => {
    await reset();
    const p = await open([], "▸ Atreides (3)");
    stepFor(p, "scratch");
    expect(p.shown()).toEqual(step(0));

    p.press("/", "cal");
    expect(p.shown()).toEqual([" ▾ Atreides", "▌  ▾ Caladan"]);
    p.press("C-p");
    expect(p.shown()[0]!.startsWith("▌")).toBe(true);
    p.press("C-t", "C-n");
    expect(p.shown()[1]!.startsWith("▌")).toBe(true);
    expect(p.title()).toBe("move scratch to");
    expect(p.footer().startsWith(" /cal")).toBe(true);

    p.press("C-u", "zzz");
    expect(p.footer().startsWith(" /zzz")).toBe(true);
    expect(p.shown()).toEqual(["  no match"]);
    p.press("Enter");
    await p.settle();
    p.press("C-u", "no");
    expect(p.shown()).toEqual(["▌  no context"]);
    expect(p.title()).toBe("move scratch to");
    expect(await world.list()).toBe(START);

    p.press("C-u", "a");
    expect(p.shown()).toEqual(["▌▾ Atreides", "   ▾ Arrakis", "   ▾ Caladan", " ▾ Harkonnen"]);
    p.press("Escape");
    expect(p.footer().startsWith(" /a · esc clears")).toBe(true);
    p.press("G");
    expect(p.shown()[3]!.startsWith("▌")).toBe(true);
    p.press("Enter");
    await p.settle();
    expect(p.cursorLabel()).toBe("scratch");
    expect(p.title()).toBe("");
    expect(await world.list()).toContain("Harkonnen\n  - feyd\n  - scratch\n");
  });
});

describe("m on a heading opens the destination step for a context", () => {
  const world = new FakeWorld("tms-ui-move-context");
  const members = [
    ["impl-quotas", "Atreides / Arrakis / Spice quotas"],
    ["caladan-docs", "Atreides / Caladan"],
    ["stilgar", "Fremen"],
  ] as const;
  const step = (index: number) =>
    ["   top level", " ▾ Atreides", "   ▾ Caladan", " ▾ Fremen"].map((row, i) => (i === index ? `▌${row.slice(1)}` : row));

  const open = async (scope: string[], first: string) => {
    world.rememberScope(scope);
    const p = await world.open({ session: "scratch", width: 200 });
    expect(p.ui().view).toBe("contexts");
    expect(p.labels()[0]).toBe(first);
    return p;
  };

  beforeAll(async () => {
    for (const name of [...members.map(([name]) => name), "scratch"]) world.addSession(name);
    for (const [name, path] of members) await world.adopt(path, name);
  });

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: m on a heading opens the step whatever the scope", async () => {
    const p = await open(["Atreides"], "▸ Arrakis (1)");
    expect(p.title()).toBe("Atreides");
    expect(p.cursorLabel()).toBe("▸ Arrakis (1)");

    p.press("m");
    expect(p.title()).toBe("move Arrakis to");
    expect(p.shown()).toEqual(step(1));
    expect(p.footer()).toBe(" enter move · / filter · esc cancel");

    p.press("/", "top");
    expect(p.shown()).toEqual(["▌  top level"]);
    p.press("C-u", "quotas");
    expect(p.shown()).toEqual(["  no match"]);
  });

  test("for a context with a title, the pane's title names the title", async () => {
    await world.setTitle("Fremen", "Sietch folk");
    try {
      const p = await open([], "▸ Atreides (2)");
      p.goTo("▸ Sietch folk · Fremen (1)");
      p.press("m");
      expect(p.title()).toBe("move Sietch folk to");
      expect(p.shown()).toEqual(["▌  top level", " ▾ Atreides", "   ▾ Arrakis", "     ▾ Spice quotas", "   ▾ Caladan"]);
    } finally {
      await world.setTitle("Fremen", null);
    }
  });

  test("Scenario: Esc and enter change nothing", async () => {
    const listed = await world.list();
    const p = await open([], "▸ Atreides (2)");
    p.goTo("▸ Atreides (2)");
    p.press("l");
    expect(p.cursorLabel()).toBe("▾ Atreides");
    expect(p.labels()).toContain("▸ Caladan (1)");
    p.press("/", "arrakis");
    expect(p.footer()).toContain("/arrakis");
    p.press("Escape");
    expect(p.footer()).toContain("/arrakis · esc clears");
    p.goTo("▾ Arrakis");
    const before = { rows: p.shown(), title: p.title(), footer: p.footer() };

    p.press("m");
    expect(p.title()).toBe("move Arrakis to");
    expect(p.shown()).toEqual(step(1));
    p.press("/", "fre");
    expect(p.shown()).toEqual(["▌▾ Fremen"]);

    p.press("Escape");
    expect(p.footer().startsWith(" /fre · esc clears")).toBe(true);
    expect(p.title()).toBe("move Arrakis to");
    expect(p.shown()).toEqual(["▌▾ Fremen"]);
    p.press("Escape");
    expect(p.shown()).toEqual(step(1));
    p.press("Escape");
    expect({ rows: p.shown(), title: p.title(), footer: p.footer() }).toEqual(before);
    expect(p.footer()).toContain("/arrakis · esc clears");

    // Enter on the row the cursor starts on, where "Arrakis" is now, gives the view back the same way.
    p.press("m");
    expect(p.title()).toBe("move Arrakis to");
    expect(p.shown()).toEqual(step(1));
    p.press("Enter");
    await p.settle();
    expect({ rows: p.shown(), title: p.title(), footer: p.footer() }).toEqual(before);

    p.press("Escape");
    expect(p.footer()).not.toContain("esc clears");
    expect(p.labels()).toEqual(["▾ Atreides", "▸ Arrakis (1)", "▸ Caladan (1)", "▸ Fremen (1)", "scratch (current)"]);
    expect(await world.list()).toBe(listed);
  });
});

describe("enter in the destination step moves the context", () => {
  const worlds: FakeWorld[] = [];
  const members = [
    ["impl-quotas", "Atreides / Arrakis / Spice quotas"],
    ["harvest-ops", "Atreides / Arrakis"],
    ["caladan-docs", "Atreides / Caladan"],
    ["stilgar", "Fremen"],
  ] as const;
  const START = [
    "Atreides",
    "  Arrakis",
    "    - harvest-ops",
    "    Spice quotas",
    "      - impl-quotas",
    "  Caladan",
    "    - caladan-docs",
    "Fremen",
    "  - stilgar",
    "",
  ].join("\n");

  const fresh = async () => {
    const world = new FakeWorld("tms-ui-enter-context");
    worlds.push(world);
    for (const name of [...members.map(([name]) => name), "scratch"]) world.addSession(name);
    for (const [name, path] of members) await world.adopt(path, name);
    expect(await world.list()).toBe(START);
    return world;
  };

  const open = async (world: FakeWorld, scope: string[], first: string) => {
    world.rememberScope(scope);
    const p = await world.open({ session: "scratch", width: 200 });
    expect(p.ui().view).toBe("contexts");
    expect(p.labels()[0]).toBe(first);
    return p;
  };

  afterAll(() => {
    for (const w of worlds) w.dispose();
  });

  test("Scenario: I move a context under another", async () => {
    const world = await fresh();
    await world.setTitle("Atreides / Arrakis", "Desert planet");
    const p = await open(world, [], "▸ Atreides (3)");
    p.goTo("▸ Atreides (3)");
    p.press("l");
    expect(p.cursorLabel()).toBe("▾ Atreides");
    p.goTo("▸ Desert planet · Arrakis (2)");
    p.press("l");
    expect(p.cursorLabel()).toBe("▾ Desert planet · Arrakis");
    expect(p.labels()).toContain("▸ Spice quotas (1)");

    p.press("m");
    expect(p.title()).toBe("move Desert planet to");
    expect(p.shown()).toEqual(["   top level", "▌▾ Atreides", "   ▾ Caladan", " ▾ Fremen"]);
    p.goTo("▾ Fremen");
    p.press("Enter");
    await p.settle();

    expect(p.cursorLabel()).toBe("▾ Desert planet · Arrakis");
    expect(p.title()).toBe("");
    expect(p.labels()).toEqual([
      "▾ Atreides",
      "▸ Caladan (1)",
      "▾ Fremen",
      "stilgar",
      "▾ Desert planet · Arrakis",
      "harvest-ops",
      "▸ Spice quotas (1)",
      "scratch (current)",
    ]);
    expect(p.footer()).toContain("enter switch");
    expect(await world.list()).toBe(
      [
        "Atreides",
        "  Caladan",
        "    - caladan-docs",
        "Fremen",
        "  - stilgar",
        "  Arrakis — Desert planet",
        "    - harvest-ops",
        "    Spice quotas",
        "      - impl-quotas",
        "",
      ].join("\n"),
    );
  });

  test("Scenario: A move out of the scope resets it and is remembered", async () => {
    const world = await fresh();
    const p = await open(world, ["Atreides"], "▸ Arrakis (2)");
    expect(p.title()).toBe("Atreides");
    p.goTo("▸ Arrakis (2)");
    p.press("m");
    expect(p.title()).toBe("move Arrakis to");
    p.goTo("top level");
    p.press("Enter");
    await p.settle();

    expect(p.cursorLabel()).toBe("▸ Arrakis (2)");
    expect(p.title()).toBe("");
    expect(p.labels()).toEqual(["▸ Arrakis (2)", "▸ Atreides (1)", "▸ Fremen (1)", "scratch (current)"]);
    expect(world.rememberedScope()).toEqual([]);
  });

  test("Scenario: A move inside the scope keeps it", async () => {
    const world = await fresh();
    const p = await open(world, ["Atreides"], "▸ Arrakis (2)");
    p.goTo("▸ Arrakis (2)");
    p.press("m");
    expect(p.title()).toBe("move Arrakis to");
    p.goTo("▾ Caladan");
    p.press("Enter");
    await p.settle();

    expect(p.cursorLabel()).toBe("▸ Arrakis (2)");
    expect(p.title()).toBe("Atreides");
    expect(p.labels()).toEqual(["▾ Caladan", "caladan-docs", "▸ Arrakis (2)"]);
    expect(world.rememberedScope()).toEqual(["Atreides"]);
    expect(await world.list()).toContain("  Caladan\n    - caladan-docs\n    Arrakis\n");
  });

  test("Scenario: A query left in the contexts view is cleared by a completed move", async () => {
    const world = await fresh();
    const p = await open(world, [], "▸ Atreides (3)");
    p.press("/", "arrakis");
    expect(p.footer()).toContain("/arrakis");
    p.press("Escape");
    expect(p.footer()).toContain("/arrakis · esc clears");
    p.goTo("▾ Arrakis");

    p.press("m");
    expect(p.title()).toBe("move Arrakis to");
    p.goTo("▾ Fremen");
    p.press("Enter");
    await p.settle();

    expect(p.title()).toBe("");
    expect(p.footer()).not.toContain("arrakis");
    expect(p.footer()).not.toContain("esc clears");
    expect(p.cursorLabel()).toBe("▸ Arrakis (2)");
    expect(p.labels()).toEqual(["▸ Atreides (1)", "▾ Fremen", "stilgar", "▸ Arrakis (2)", "scratch (current)"]);
  });

  test("Scenario: A scope that was the moved context resets", async () => {
    const world = await fresh();
    const p = await open(world, ["Atreides", "Arrakis"], "harvest-ops");
    expect(p.title()).toBe("Atreides / Arrakis");
    p.press("/", "atreides");
    expect(p.footer()).toContain("/atreides");
    p.press("Escape");
    expect(p.footer()).toContain("/atreides · esc clears");
    expect(p.labels()[0]).toContain("no match in Arrakis");
    p.goTo("▾ Atreides");

    p.press("m");
    expect(p.title()).toBe("move Atreides to");
    p.goTo("▾ Fremen");
    p.press("Enter");
    await p.settle();

    expect(p.title()).toBe("");
    expect(p.footer()).not.toContain("atreides");
    expect(p.cursorLabel()).toBe("▸ Atreides (3)");
    expect(p.labels()).toEqual(["▾ Fremen", "stilgar", "▸ Atreides (3)", "scratch (current)"]);
    expect(world.rememberedScope()).toEqual([]);
    expect((await world.list()).startsWith("Fremen\n  - stilgar\n  Atreides\n    Arrakis\n")).toBe(true);
  });

  test("Scenario: Enter on the place the context is in now changes nothing", async () => {
    const world = await fresh();
    const listed = await world.list();
    const p = await open(world, [], "▸ Atreides (3)");
    p.press("/", "arrakis");
    expect(p.footer()).toContain("/arrakis");
    p.press("Escape");
    expect(p.footer()).toContain("/arrakis · esc clears");
    p.goTo("▾ Arrakis");
    const before = { rows: p.shown(), title: p.title(), footer: p.footer() };

    p.press("m");
    expect(p.title()).toBe("move Arrakis to");
    expect(p.shown()).toContain("▌▾ Atreides");
    p.press("Enter");
    await p.settle();

    expect({ rows: p.shown(), title: p.title(), footer: p.footer() }).toEqual(before);
    expect(p.footer()).toContain("/arrakis · esc clears");
    expect(await world.list()).toBe(listed);
  });

  test("from the filter's input, enter on the place the context is in now changes nothing either", async () => {
    const world = await fresh();
    const listed = await world.list();
    const p = await open(world, [], "▸ Atreides (3)");
    p.goTo("▸ Atreides (3)");
    p.press("l");
    expect(p.cursorLabel()).toBe("▾ Atreides");
    p.goTo("▸ Arrakis (2)");
    const before = { rows: p.shown(), title: p.title(), footer: p.footer() };

    p.press("m");
    expect(p.title()).toBe("move Arrakis to");
    p.press("/", "atre");
    expect(p.shown()).toEqual(["▌▾ Atreides", "   ▾ Caladan"]);
    p.press("Enter");
    await p.settle();

    expect({ rows: p.shown(), title: p.title(), footer: p.footer() }).toEqual(before);
    expect(await world.list()).toBe(listed);
  });

  test("Scenario: A move the store refuses changes nothing and says why", async () => {
    const world = await fresh();
    const p = await open(world, [], "▸ Atreides (3)");
    p.goTo("▸ Atreides (3)");
    p.press("l");
    expect(p.cursorLabel()).toBe("▾ Atreides");
    p.goTo("▸ Arrakis (2)");
    const view = p.labels();

    p.press("m");
    expect(p.title()).toBe("move Arrakis to");
    p.goTo("▾ Fremen");
    await world.adopt("Fremen / Arrakis", "stilgar");
    const listed = await world.list();
    p.press("Enter");
    await p.settle();

    expect(p.footer()).toContain('"Fremen / Arrakis" already exists');
    expect(p.title()).toBe("");
    expect(p.cursorLabel()).toBe("▸ Arrakis (2)");
    expect(p.labels()).toEqual(view);
    expect(await world.list()).toBe(listed);
  });
});

describe("the destination step says when a context is in the way", () => {
  const worlds: FakeWorld[] = [];
  const sessions = ["impl-quotas", "stilgar", "feyd", "ghola", "scratch"];

  const fresh = async (archived: string[] = []) => {
    const world = new FakeWorld("tms-ui-in-the-way");
    worlds.push(world);
    for (const name of sessions) world.addSession(name);
    for (const [name, path] of [
      ["impl-quotas", "Atreides / Arrakis"],
      ["stilgar", "Fremen"],
      ["feyd", "Harkonnen"],
    ] as const) {
      await world.adopt(path, name);
    }
    for (const path of archived) await world.adopt(path, "ghola");
    await world.release("ghola");
    return world;
  };

  const open = async (world: FakeWorld) => {
    world.rememberScope([]);
    const p = await world.open({ session: "scratch", width: 200 });
    expect(p.labels()[0]).toBe("▸ Atreides (1)");
    return p;
  };

  const stepForArrakis = (p: UiHarness) => {
    p.press("g", "g");
    expect(p.cursorLabel()).toBe("▸ Atreides (1)");
    p.press("l");
    expect(p.cursorLabel()).toBe("▾ Atreides");
    p.press("j");
    expect(p.cursorLabel()).toBe("▸ Arrakis (1)");
    p.press("m");
    expect(p.title()).toBe("move Arrakis to");
    expect(p.cursorLabel()).toBe("▾ Atreides");
  };

  afterAll(() => {
    for (const w of worlds) w.dispose();
  });

  test("Scenario: The line follows the cursor and its place is kept", async () => {
    const world = await fresh(["Fremen / Arrakis"]);
    await world.adopt("Harkonnen / Arrakis", "ghola");
    const p = await open(world);
    stepForArrakis(p);
    expect(p.meetingLine()).toBe("");
    const labelsBefore = p.labels();
    expect(labelsBefore).toEqual(["top level", "▾ Atreides", "▾ Fremen", "▾ Harkonnen", "▾ Arrakis"]);

    p.goTo("▾ Fremen");
    expect(p.meetingLine()).toBe('replaces the archived context "Fremen / Arrakis"');
    expect(p.labels()).toEqual(labelsBefore);

    p.press("j");
    expect(p.cursorLabel()).toBe("▾ Harkonnen");
    expect(p.meetingLine()).toBe('"Harkonnen / Arrakis" already exists');
    expect(p.labels()).toEqual(labelsBefore);

    p.goTo("top level");
    expect(p.meetingLine()).toBe("");
    expect(p.labels()).toEqual(labelsBefore);
  });

  test("the line stays in sight while the filter's input is open, above its no-match line", async () => {
    const world = await fresh(["Fremen / Arrakis"]);
    const p = await open(world);
    stepForArrakis(p);
    p.press("/", "frem");
    expect(p.cursorLabel()).toBe("▾ Fremen");
    expect(p.meetingLine()).toBe('replaces the archived context "Fremen / Arrakis"');
    p.press("zzz");
    expect(p.shown()).toEqual(["  no match"]);
    expect(p.meetingLine()).toBe("");
  });

  test("Scenario: The destination already shows a context with the same context key", async () => {
    const world = await fresh();
    await world.adopt("Fremen / Arrakis", "ghola");
    const listed = await world.list();
    const p = await open(world);
    stepForArrakis(p);

    const fremenRow = p.derived().destinations.find((r) => r.group?.name === "Fremen");
    const harkonnenRow = p.derived().destinations.find((r) => r.group?.name === "Harkonnen");
    expect(fremenRow?.meets).toBe("shown");
    expect(harkonnenRow?.meets).toBe("free");

    p.goTo("▾ Fremen");
    const why = '"Fremen / Arrakis" already exists';
    expect(p.meetingLine()).toBe(why);

    // Enter leaves the step open and moves nothing, from the filter's input too.
    p.press("Enter", "k");
    await p.settle();
    expect(p.cursorLabel()).toBe("▾ Atreides");
    expect(p.title()).toBe("move Arrakis to");
    p.press("j");
    expect(p.cursorLabel()).toBe("▾ Fremen");
    p.press("/", "fremen");
    expect(p.footer()).toContain("/fremen ");
    expect(p.footer()).toContain("esc done");
    p.press("Enter");
    await p.settle();
    p.press("Escape");
    expect(p.footer()).toContain("/fremen · esc clears");
    expect(p.title()).toBe("move Arrakis to");
    expect(p.cursorLabel()).toBe("▾ Fremen");
    expect(p.meetingLine()).toBe(why);
    expect(await world.list()).toBe(listed);
  });

  test("Scenario: The destination holds an archived context with the same context key", async () => {
    const world = await fresh(["Fremen / Arrakis"]);
    world.inStore((db) => {
      db.run(
        "INSERT INTO agent_sessions (agent_id, tms_id, session_name, directory, config_dir) VALUES ('7c9e6679-7425-40de-944b-e07fc1f90ae7', 'id-ghola', 'sietch-notes', '/tmp', '/tmp')",
      );
      db.run(
        `INSERT INTO context_history (context_id, agent_id, recorded_at, last_active)
         SELECT c.id, '7c9e6679-7425-40de-944b-e07fc1f90ae7', 0, 0 FROM contexts c JOIN contexts p ON c.parent_id = p.id
         WHERE c.context_key = 'Arrakis' AND p.context_key = 'Fremen'`,
      );
    });
    expect(await world.history("Fremen / Arrakis")).toContain("sietch-notes");
    const p = await open(world);
    stepForArrakis(p);
    p.goTo("▾ Fremen");
    expect(p.meetingLine()).toBe('replaces the archived context "Fremen / Arrakis"');
    p.press("Enter");
    await p.settle();

    expect(p.cursorLabel()).toBe("▸ Arrakis (1)");
    expect(p.title()).toBe("");
    expect(p.labels()).toEqual(["▾ Fremen", "stilgar", "▸ Arrakis (1)", "▸ Harkonnen (1)", "ghola", "scratch (current)"]);
    expect(await world.list()).toContain("Fremen\n  - stilgar\n  Arrakis\n    - impl-quotas\n");
    expect(await world.history("Fremen / Arrakis")).not.toContain("sietch-notes");
  });

  test("Scenario: An archived context that got a member meanwhile is not replaced", async () => {
    const world = await fresh(["Fremen / Arrakis"]);
    const p = await open(world);
    stepForArrakis(p);
    p.goTo("▾ Fremen");
    expect(p.meetingLine()).toBe('replaces the archived context "Fremen / Arrakis"');

    await world.adopt("Fremen / Arrakis", "ghola");
    const listed = await world.list();
    p.press("Enter");
    await p.settle();

    expect(p.footer()).toContain('"Fremen / Arrakis" already exists');
    expect(p.title()).toBe("");
    expect(await world.list()).toBe(listed);
    expect(listed).toContain("Atreides\n  Arrakis\n    - impl-quotas\n");
    expect(listed).toContain("Fremen\n  - stilgar\n  Arrakis\n    - ghola\n");
  });
});
