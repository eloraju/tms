import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { storePath } from "../src/store";
import { FakeWorld, type UiHarness } from "./helpers/ui-harness";

describe("space selects a session in the contexts view", () => {
  const world = new FakeWorld("tms-ui-select");
  const members = [
    ["impl-quotas", "Atreides / Arrakis"],
    ["harvest-ops", "Atreides / Arrakis"],
    ["caladan-docs", "Atreides"],
    ["feyd", "Harkonnen"],
  ] as const;
  const ALL = ["▾ Atreides", "caladan-docs", "▾ Arrakis", "harvest-ops", "impl-quotas", "▾ Harkonnen", "feyd", "scratch (current)"];

  const open = async (config: unknown = {}) => {
    world.rememberScope([]);
    const p = await world.open({ session: "scratch", config, width: 200 });
    expect(p.ui().view).toBe("contexts");
    expect(p.labels()[0]).toBe("▸ Atreides (3)");
    p.unfoldAll();
    expect(p.labels()).toEqual(ALL);
    return p;
  };

  const space = (p: UiHarness, label: string, count: string) => {
    p.goTo(label);
    p.press("Space");
    expect(p.title()).toBe(count);
  };

  beforeAll(async () => {
    for (const name of [...members.map(([name]) => name), "scratch"]) world.addSession(name);
    for (const [name, path] of members) await world.adopt(path, name);
  });

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: Space marks a session and the title counts", async () => {
    const p = await open();
    try {
      expect(p.title()).toBe("");
      expect(p.footer()).toContain("space select · m move");

      space(p, "impl-quotas", "1 selected");
      expect(p.shown()).toContain("▌    ● impl-quotas");
      expect(p.shown()).toContain("       harvest-ops");
      space(p, "scratch (current)", "2 selected");
      expect(p.marked()).toEqual(["impl-quotas", "scratch (current)"]);
      expect(p.shown()).toContain("▌● scratch (current)");

      // Space again takes a session out of the selection.
      space(p, "scratch (current)", "1 selected");
      expect(p.marked()).toEqual(["impl-quotas"]);

      // A session that ends drops out of the selection and the count.
      p.goTo("impl-quotas");
      p.press("x");
      expect(p.footer()).toContain("kill session impl-quotas?");
      p.press("y");
      await p.settle();
      expect(p.labels()).not.toContain("impl-quotas");
      expect(p.title()).toBe("");
      expect(p.marked()).toEqual([]);
      expect(p.title()).not.toContain("selected");
    } finally {
      if (!world.hasSession("impl-quotas")) {
        world.addSession("impl-quotas");
        await world.adopt("Atreides / Arrakis", "impl-quotas");
      }
    }
  });

  test("Scenario: Space selects nowhere else", async () => {
    const p = await open();
    // On a heading.
    p.goTo("▾ Harkonnen");
    const onHeadingRows = p.shown();
    const onHeadingTitle = p.title();
    p.press("Space");
    expect(p.shown()).toEqual(onHeadingRows);
    expect(p.title()).toBe(onHeadingTitle);

    // In the sessions view, on a session.
    p.goTo("feyd");
    p.press("C-t");
    expect(p.title().startsWith("all sessions")).toBe(true);
    const inSessionsRows = p.shown();
    const inSessionsFooter = p.footer();
    expect(inSessionsFooter).not.toContain("select ·");
    p.press("Space");
    expect(p.shown()).toEqual(inSessionsRows);
    expect(p.footer()).toBe(inSessionsFooter);

    // Back in the contexts view nothing was selected there.
    p.press("C-t");
    expect(p.ui().view).toBe("contexts");
    expect(p.title()).toBe("");
    expect(p.marked()).toEqual([]);

    // In the search input a space is typed into the query.
    p.press("/", "i", "m", "p", "l", "Space", "q");
    expect(p.footer()).toContain(" /impl q");
    expect(p.title()).toBe("");
    expect(p.marked()).toEqual([]);
    p.press("Escape");
    expect(p.footer()).toContain("/impl q · esc clears");
    expect(p.title()).toBe("");
  });

  test("with a query left in place, space selects", async () => {
    const p = await open();
    p.press("/", "q", "u", "o", "t", "Escape");
    expect(p.footer()).toContain("/quot · esc clears");
    expect(p.cursorLabel()).toBe("impl-quotas");
    p.press("Space");
    expect(p.title()).toBe("1 selected");
    expect(p.marked()).toEqual(["impl-quotas"]);
  });

  test("Scenario: The selection survives while I look for the next session", async () => {
    const p = await open();
    space(p, "impl-quotas", "1 selected");

    // A query that does not keep it, left in place.
    p.press("/", "f", "e", "y", "d", "Escape");
    expect(p.footer()).toContain("/feyd · esc clears");
    expect(p.labels()).toEqual(["▾ Harkonnen", "feyd"]);
    expect(p.title()).toBe("1 selected");

    // The query emptied from inside the input: every row is back, the mark too.
    p.press("/", "C-u", "Escape");
    expect(p.labels().length).toBe(ALL.length);
    expect(p.footer()).not.toContain("esc clears");
    expect(p.marked()).toEqual(["impl-quotas"]);
    expect(p.title()).toBe("1 selected");

    // Its heading folded: the session is out of sight and still counted.
    p.goTo("▾ Arrakis");
    p.press("h");
    expect(p.cursorLabel()).toBe("▸ Arrakis (2)");
    expect(p.marked()).toEqual([]);
    expect(p.title()).toBe("1 selected");

    // The scope narrowed to another context: the count stands after the path.
    p.goTo("▾ Harkonnen");
    p.press("L");
    await p.settle();
    expect(p.title()).toBe("Harkonnen · 1 selected");
    expect(p.labels()).toEqual(["feyd"]);

    // Back at everything and unfolded, the row still has its mark.
    p.press("0");
    await p.settle();
    expect(p.title()).toBe("1 selected");
    p.goTo("▸ Arrakis (2)");
    p.press("l");
    expect(p.marked()).toEqual(["impl-quotas"]);
  });

  test("a selected session that is renamed stays selected", async () => {
    const p = await open();
    try {
      space(p, "harvest-ops", "1 selected");
      p.press("r");
      expect(p.footer()).toContain("rename harvest-ops → harvest-ops");
      p.press("2", "Enter");
      await p.settle();
      expect(p.marked()).toEqual(["harvest-ops2"]);
      expect(p.title()).toBe("1 selected");
    } finally {
      if (world.hasSession("harvest-ops2")) world.renameSession("harvest-ops2", "harvest-ops");
    }
  });

  test("Scenario: Esc clears the selection before it does anything else", async () => {
    const p = await open();
    space(p, "impl-quotas", "1 selected");
    space(p, "feyd", "2 selected");

    p.press("Escape");
    expect(p.title()).toBe("");
    expect(p.marked()).toEqual([]);
    expect(p.isClosed()).toBe(false);

    // The next esc does what esc did before: with no query, it closes the picker.
    p.press("Escape");
    expect(p.exitedWith()).toBeNull();
  });

  test("Scenario: Esc in the search input keeps the selection", async () => {
    const p = await open();
    space(p, "impl-quotas", "1 selected");
    p.press("/", "q", "u", "o", "t");
    expect(p.footer()).toContain(" /quot");
    p.press("Escape");
    expect(p.footer()).toContain("/quot · esc clears");
    expect(p.title()).toBe("1 selected");
    expect(p.marked()).toEqual(["impl-quotas"]);
  });

  test("Scenario: The selection goes before a query left in place", async () => {
    const p = await open();
    space(p, "impl-quotas", "1 selected");
    p.press("/", "q", "u", "o", "t", "Escape");
    expect(p.footer()).toContain("/quot · esc clears");

    p.press("Escape");
    expect(p.title()).toBe("");
    expect(p.marked()).toEqual([]);
    expect(p.footer()).toContain("/quot · esc clears");

    p.press("Escape");
    expect(p.footer()).not.toContain("esc clears");
    expect(p.labels().length).toBe(ALL.length);
    expect(p.isClosed()).toBe(false);

    // A third esc closes the picker.
    p.press("Escape");
    expect(p.exitedWith()).toBeNull();
  });

  test("a selection of sessions that have all ended does not take an esc", async () => {
    const p = await open();
    try {
      space(p, "impl-quotas", "1 selected");
      p.press("x");
      expect(p.footer()).toContain("kill session impl-quotas?");
      p.press("y");
      await p.settle();
      expect(p.labels()).not.toContain("impl-quotas");
      expect(p.title()).toBe("");
      p.press("Escape");
      expect(p.exitedWith()).toBeNull();
    } finally {
      if (!world.hasSession("impl-quotas")) {
        world.addSession("impl-quotas");
        await world.adopt("Atreides / Arrakis", "impl-quotas");
      }
    }
  });

  test("Scenario: A switch to the sessions view ends the selection", async () => {
    const p = await open();
    space(p, "impl-quotas", "1 selected");
    space(p, "feyd", "2 selected");
    p.press("C-t");
    expect(p.title().startsWith("all sessions")).toBe(true);
    p.press("C-t");
    expect(p.ui().view).toBe("contexts");
    expect(p.marked()).toEqual([]);
    expect(p.title()).toBe("");
  });

  test("a switch to the sessions view from the search input ends the selection", async () => {
    const p = await open();
    space(p, "impl-quotas", "1 selected");
    p.press("/", "C-t");
    expect(p.title().startsWith("all sessions")).toBe(true);
    p.press("C-t");
    expect(p.ui().view).toBe("contexts");
    expect(p.marked()).toEqual([]);
    expect(p.title()).toBe("");
  });

  test("Scenario: Closing the key overview keeps the selection", async () => {
    const p = await open();
    space(p, "impl-quotas", "1 selected");
    space(p, "feyd", "2 selected");
    p.press("?");
    expect(p.ui().mode.kind).toBe("help");
    p.press("Escape");
    expect(p.ui().mode.kind).toBe("nav");
    expect(p.title()).toBe("2 selected");
    expect(p.marked()).toEqual(["impl-quotas", "feyd"]);
  });

  test("the key for selecting can be changed", async () => {
    const p = await open({ keys: { toggleSelection: ["v"] } });
    expect(p.footer()).toContain("v select");
    p.goTo("feyd");
    const before = p.shown();
    p.press("Space");
    expect(p.shown()).toEqual(before);
    expect(p.title()).toBe("");
    p.press("v");
    expect(p.title()).toBe("1 selected");
    expect(p.marked()).toEqual(["feyd"]);
  });
});

describe("m moves the selected sessions", () => {
  const world = new FakeWorld("tms-ui-select-move");
  const members = [
    ["impl-quotas", "Atreides / Arrakis"],
    ["harvest-ops", "Atreides / Arrakis"],
    ["caladan-docs", "Atreides"],
    ["feyd", "Harkonnen"],
  ] as const;
  const ALL = ["▾ Atreides", "caladan-docs", "▾ Arrakis", "harvest-ops", "impl-quotas", "▾ Harkonnen", "feyd", "scratch (current)"];
  const step = (index: number) =>
    ["   no context", " ▾ Atreides", "   ▾ Arrakis", " ▾ Harkonnen"].map((row, i) => (i === index ? `▌${row.slice(1)}` : row));
  const START = ["Atreides", "  - caladan-docs", "  Arrakis", "    - harvest-ops", "    - impl-quotas", "Harkonnen", "  - feyd", ""].join("\n");

  const reset = async () => {
    for (const name of [...members.map(([name]) => name), "scratch"]) {
      if (!world.hasSession(name)) world.addSession(name);
    }
    for (const [name, path] of members) await world.adopt(path, name);
    await world.release("scratch");
    expect(await world.list()).toBe(START);
  };

  const open = async () => {
    world.rememberScope([]);
    const p = await world.open({ session: "scratch", width: 200 });
    expect(p.ui().view).toBe("contexts");
    expect(p.labels()[0]).toBe("▸ Atreides (3)");
    p.unfoldAll();
    expect(p.labels()).toEqual(ALL);
    return p;
  };

  const space = (p: UiHarness, label: string, count: string) => {
    p.goTo(label);
    p.press("Space");
    expect(p.title()).toBe(count);
  };

  beforeAll(reset);

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: I select three sessions and move them in one go", async () => {
    await reset();
    const p = await open();
    const idle = p.footer();
    space(p, "impl-quotas", "1 selected");
    space(p, "caladan-docs", "2 selected");
    space(p, "scratch (current)", "3 selected");
    expect(p.marked()).toEqual(["caladan-docs", "impl-quotas", "scratch (current)"]);

    p.press("m");
    expect(p.title()).toBe("move 3 sessions to");
    expect(p.shown()).toEqual(step(0));
    p.press("G");
    expect(p.shown()[3]!.startsWith("▌")).toBe(true);
    p.press("Enter");
    await p.settle();

    expect(p.title()).toBe("");
    expect(p.cursorLabel()).toBe("scratch (current)");
    expect(p.marked()).toEqual([]);
    expect(p.footer()).toBe(idle);
    expect(await world.list()).toBe(
      ["Atreides", "  Arrakis", "    - harvest-ops", "Harkonnen", "  - caladan-docs", "  - feyd", "  - impl-quotas", "  - scratch", ""].join("\n"),
    );
    expect(p.labels()).toEqual(["▾ Atreides", "▾ Arrakis", "harvest-ops", "▾ Harkonnen", "caladan-docs", "feyd", "impl-quotas", "scratch (current)"]);
  });

  test("Scenario: The step is about the selection, not the row under the cursor", async () => {
    await reset();
    const p = await open();
    space(p, "scratch (current)", "1 selected");
    space(p, "impl-quotas", "2 selected");
    p.goTo("▾ Harkonnen");

    p.press("m");
    expect(p.title()).toBe("move 2 sessions to");
    expect(p.shown()).toEqual(step(2));
  });

  test("Scenario: A selection of one names the session", async () => {
    await reset();
    const p = await open();
    space(p, "impl-quotas", "1 selected");
    p.goTo("feyd");

    p.press("m");
    expect(p.title()).toBe("move impl-quotas to");
    expect(p.shown()).toEqual(step(2));
  });

  test("Scenario: The selection wins over the cursor", async () => {
    await reset();
    const p = await open();
    space(p, "impl-quotas", "1 selected");
    p.goTo("▾ Harkonnen");

    p.press("m");
    expect(p.title()).toBe("move impl-quotas to");
    p.press("g", "g");
    expect(p.shown()[0]!.startsWith("▌")).toBe(true);
    p.press("Enter");
    await p.settle();

    expect(p.title()).toBe("");
    expect(p.cursorLabel()).toBe("impl-quotas");
    expect(p.marked()).toEqual([]);
    expect(await world.list()).toBe(["Atreides", "  - caladan-docs", "  Arrakis", "    - harvest-ops", "Harkonnen", "  - feyd", ""].join("\n"));
    expect(p.labels()).toEqual(["▾ Atreides", "caladan-docs", "▾ Arrakis", "harvest-ops", "▾ Harkonnen", "feyd", "impl-quotas", "scratch (current)"]);
  });

  test("Scenario: Esc in the destination step keeps the selection", async () => {
    await reset();
    const p = await open();
    space(p, "impl-quotas", "1 selected");
    space(p, "feyd", "2 selected");

    p.press("m");
    expect(p.title()).toBe("move 2 sessions to");
    p.press("Escape");
    expect(p.title()).toBe("2 selected");
    expect(p.labels()).toEqual(["▾ Atreides", "caladan-docs", "▾ Arrakis", "harvest-ops", "● impl-quotas", "▾ Harkonnen", "● feyd", "scratch (current)"]);
    expect(await world.list()).toBe(START);
  });

  test("Scenario: A selected session that has ended is left out of the move", async () => {
    await reset();
    const p = await open();
    const idle = p.footer();
    space(p, "scratch (current)", "1 selected");
    space(p, "caladan-docs", "2 selected");

    world.killSession("caladan-docs");
    p.press("m");
    expect(p.title()).toBe("move 2 sessions to");
    p.press("G");
    expect(p.shown().at(-1)!.startsWith("▌")).toBe(true);
    p.press("Enter");
    await p.settle();

    expect(p.title()).toBe("");
    expect(p.cursorLabel()).toBe("scratch (current)");
    expect(p.footer()).toBe(idle);
    expect(p.marked()).toEqual([]);
    expect(await world.list()).toBe(["Atreides", "  Arrakis", "    - harvest-ops", "    - impl-quotas", "Harkonnen", "  - feyd", "  - scratch", ""].join("\n"));
  });

  test("Scenario: A move that fails keeps the selection", async () => {
    await reset();
    const p = await open();
    space(p, "impl-quotas", "1 selected");
    space(p, "caladan-docs", "2 selected");
    p.press("m");
    expect(p.title()).toBe("move 2 sessions to");
    p.press("G");
    expect(p.shown()[3]!.startsWith("▌")).toBe(true);

    const version = world.inStore((db) => (db.query("PRAGMA user_version").get() as { user_version: number }).user_version);
    world.inStore((db) => db.run(`PRAGMA user_version = ${version + 1}`));
    try {
      p.press("Enter");
      await p.settle();
      expect(p.footer()).toContain("tms is older than its store");
      expect(p.title()).toBe("2 selected");
      expect(p.marked().sort()).toEqual(["caladan-docs", "impl-quotas"]);
    } finally {
      const db = new Database(storePath(world.env));
      try {
        db.run(`PRAGMA user_version = ${version}`);
      } finally {
        db.close();
      }
    }
    expect(await world.list()).toBe(START);
  });
});
