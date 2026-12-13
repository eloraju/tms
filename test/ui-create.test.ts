import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { storePath } from "../src/store";
import { FakeWorld, type UiHarness } from "./helpers/ui-harness";

describe("c opens the prompts for a new context", () => {
  const world = new FakeWorld("tms-ui-create");
  const members = [
    ["impl-quotas", "Atreides / Arrakis"],
    ["caladan-notes", "Atreides / Caladan"],
    ["feyd", "Harkonnen"],
  ] as const;
  const ALL = ["▾ Atreides", "▾ Arrakis", "impl-quotas", "▾ Caladan", "caladan-notes", "▾ Harkonnen", "feyd", "scratch (current)"];

  const open = async (config: unknown = {}) => {
    world.rememberScope([]);
    const p = await world.open({ session: "scratch", config, width: 200 });
    expect(p.ui().view).toBe("contexts");
    expect(p.labels()[0]).toBe("▸ Atreides (2)");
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

  test("Scenario: The prompt names the place of the last selected session", async () => {
    const p = await open();
    expect(p.footer()).toContain("m move · c context · ");
    space(p, "impl-quotas", "1 selected");
    space(p, "scratch (current)", "2 selected");
    // The selection wins over the cursor, also on a heading: the place is that of "scratch", in no context.
    p.goTo("▾ Harkonnen");
    p.press("c");
    expect(p.footer().startsWith(" new context at the top level → ")).toBe(true);
    expect(p.footer()).toContain("enter next · esc cancel");

    p.press("Escape");
    expect(p.footer()).toContain("c context");
    expect(p.title()).toBe("2 selected");
    // Taken out of the selection: the last selected is "impl-quotas" again.
    space(p, "scratch (current)", "1 selected");
    p.press("c");
    expect(p.footer().startsWith(" new context in Atreides / Arrakis → ")).toBe(true);
    p.press("Escape");
    expect(p.footer()).toContain("c context");
  });

  test("with nothing selected, the prompt names the place of the session under the cursor", async () => {
    const p = await open();
    p.goTo("caladan-notes");
    p.press("c");
    expect(p.footer().startsWith(" new context in Atreides / Caladan → ")).toBe(true);
    p.press("Escape");
    expect(p.footer()).toContain("c context");
  });

  test("Scenario: c does nothing where it has no meaning", async () => {
    const p = await open();
    // On a heading, with nothing selected.
    p.goTo("▾ Arrakis");
    const onHeading = { rows: p.shown(), footer: p.footer() };
    p.press("c");
    expect(p.shown()).toEqual(onHeading.rows);
    expect(p.footer()).toBe(onHeading.footer);

    // In the sessions view, on a session.
    p.press("C-t");
    expect(p.title().startsWith("all sessions")).toBe(true);
    const inSessions = { rows: p.shown(), footer: p.footer() };
    expect(inSessions.footer).not.toContain("c context");
    p.press("c");
    expect(p.shown()).toEqual(inSessions.rows);
    expect(p.footer()).toBe(inSessions.footer);
  });

  test("Scenario: A text that is not a context key keeps the prompt open", async () => {
    const p = await open();
    p.goTo("impl-quotas");
    p.press("c");
    expect(p.footer().startsWith(" new context in Atreides / Arrakis → ")).toBe(true);

    // An empty text: the prompt stays, with no line.
    p.press("Enter");
    expect(p.footer()).toBe(" new context in Atreides / Arrakis →     enter next · esc cancel");

    // A path is not one context key: a line says why.
    p.press("A / B");
    expect(p.footer()).toContain("→ A / B");
    p.press("Enter");
    expect(p.footer()).toContain('invalid context key "A / B": it ');
    expect(p.footer().startsWith(" new context in Atreides / Arrakis → A / B")).toBe(true);

    // Typing takes the line away; a context key goes on to the title.
    p.press("C-u", "Sietch");
    expect(p.footer()).toBe(" new context in Atreides / Arrakis → Sietch    enter next · esc cancel");
    p.press("Enter");
    expect(p.footer()).toBe(" title for Atreides / Arrakis / Sietch →     enter create · esc cancel");

    p.press("Escape");
    expect(p.footer()).toContain("c context");
  });

  test("Scenario: I cancel a create", async () => {
    const listed = await world.list();
    const p = await open();
    space(p, "impl-quotas", "1 selected");
    space(p, "caladan-notes", "2 selected");
    const before = { rows: p.shown(), title: p.title(), footer: p.footer() };

    // esc at the context key.
    p.press("c");
    expect(p.footer().startsWith(" new context in Atreides / Caladan → ")).toBe(true);
    p.press("Escape");
    expect({ rows: p.shown(), title: p.title(), footer: p.footer() }).toEqual(before);

    // esc at the title cancels the whole create.
    p.press("c");
    expect(p.footer().startsWith(" new context in Atreides / Caladan → ")).toBe(true);
    p.press("Sietch");
    expect(p.footer()).toContain("→ Sietch");
    p.press("Enter");
    expect(p.footer().startsWith(" title for Atreides / Caladan / Sietch → ")).toBe(true);
    p.press("Escape");
    expect({ rows: p.shown(), title: p.title(), footer: p.footer() }).toEqual(before);
    expect(p.marked()).toEqual(["impl-quotas", "caladan-notes"]);
    expect(p.title()).toBe("2 selected");
    expect(await world.list()).toBe(listed);
  });

  test("c works with a query left in place, and is typed in the search input", async () => {
    const p = await open();
    p.press("/", "quota");
    expect(p.footer()).toContain("/quota");
    // In the input, c is typed into the query.
    p.press("c");
    expect(p.footer()).toContain("/quotac");
    p.press("BSpace", "Escape");
    expect(p.footer()).toContain("/quota · esc clears");
    expect(p.cursorLabel()).toBe("impl-quotas");
    p.press("c");
    expect(p.footer().startsWith(" new context in Atreides / Arrakis → ")).toBe(true);
    // A paste goes into the prompt.
    p.paste("Sietch");
    expect(p.footer()).toContain("→ Sietch");
    p.press("Escape");
    expect(p.footer()).toContain("/quota · esc clears");
  });

  test("the key can be changed", async () => {
    const p = await open({ keys: { newContext: ["C"] } });
    expect(p.footer()).toContain("C context");
    p.goTo("feyd");
    const before = { rows: p.shown(), footer: p.footer() };
    p.press("c");
    expect({ rows: p.shown(), footer: p.footer() }).toEqual(before);
    p.press("C");
    expect(p.footer().startsWith(" new context in Harkonnen → ")).toBe(true);
  });
});

describe("enter at the title creates the context", () => {
  const world = new FakeWorld("tms-ui-create-enter");
  const members = [
    ["impl-quotas", "Atreides / Arrakis"],
    ["caladan-notes", "Atreides / Arrakis"],
    ["feyd", "Harkonnen"],
  ] as const;
  const ALL = ["▾ Atreides", "▾ Arrakis", "caladan-notes", "impl-quotas", "▾ Harkonnen", "feyd", "scratch (current)"];
  const START = ["Atreides", "  Arrakis", "    - caladan-notes", "    - impl-quotas", "Harkonnen", "  - feyd", ""].join("\n");

  const reset = async () => {
    world.resetStore();
    for (const name of [...members.map(([name]) => name), "scratch"]) {
      if (!world.hasSession(name)) world.addSession(name);
    }
    for (const [name, path] of members) await world.adopt(path, name);
    expect(await world.list()).toBe(START);
  };

  const open = async () => {
    await reset();
    world.rememberScope([]);
    const p = await world.open({ session: "scratch", width: 200 });
    expect(p.ui().view).toBe("contexts");
    expect(p.labels()[0]).toBe("▸ Atreides (2)");
    p.unfoldAll();
    expect(p.labels()).toEqual(ALL);
    return p;
  };

  const space = (p: UiHarness, label: string, count: string) => {
    p.goTo(label);
    p.press("Space");
    expect(p.title()).toBe(count);
  };

  const toTitle = (p: UiHarness, place: string, contextKey: string, path: string) => {
    p.press("c");
    expect(p.footer().startsWith(` ${place} → `)).toBe(true);
    p.press(contextKey);
    expect(p.footer()).toContain(`→ ${contextKey}`);
    p.press("Enter");
    expect(p.footer().startsWith(` title for ${path} → `)).toBe(true);
  };

  afterAll(() => {
    world.dispose();
  });

  test("Scenario: I create a context for the sessions I selected", async () => {
    const p = await open();
    space(p, "impl-quotas", "1 selected");
    space(p, "caladan-notes", "2 selected");
    p.press("c");
    expect(p.footer().startsWith(" new context in Atreides / Arrakis → ")).toBe(true);
    p.press("Sietch");
    expect(p.footer()).toContain("→ Sietch");
    p.press("Enter");
    expect(p.footer().startsWith(" title for Atreides / Arrakis / Sietch → ")).toBe(true);
    p.press("Sietch planning");
    expect(p.footer()).toContain("→ Sietch planning");
    p.press("Enter");
    await p.settle();

    expect(p.labels()).toEqual(["▾ Atreides", "▾ Arrakis", "▾ Sietch planning · Sietch", "caladan-notes", "impl-quotas", "▾ Harkonnen", "feyd", "scratch (current)"]);
    expect(p.shown()).toContain("▌        caladan-notes");
    expect(p.cursorLabel()).toBe("caladan-notes");
    expect(p.marked()).toEqual([]);
    expect(p.title()).toBe("");
    expect(await world.list()).toBe(
      ["Atreides", "  Arrakis", "    Sietch — Sietch planning", "      - caladan-notes", "      - impl-quotas", "Harkonnen", "  - feyd", ""].join("\n"),
    );
  });

  test("Scenario: I create a context for the session under the cursor, with no title", async () => {
    const p = await open();
    p.goTo("scratch (current)");
    toTitle(p, "new context at the top level", "Caladan", "Caladan");
    p.press("Enter");
    await p.settle();

    expect(p.labels()).toEqual(["▾ Atreides", "▾ Arrakis", "caladan-notes", "impl-quotas", "▾ Caladan", "scratch (current)", "▾ Harkonnen", "feyd"]);
    expect(p.cursorLabel()).toBe("scratch (current)");
    expect(await world.list()).toBe(
      ["Atreides", "  Arrakis", "    - caladan-notes", "    - impl-quotas", "Caladan", "  - scratch", "Harkonnen", "  - feyd", ""].join("\n"),
    );
  });

  test("Scenario: A create outside the scope resets it and is remembered", async () => {
    const p = await open();
    space(p, "feyd", "1 selected");
    p.goTo("▾ Atreides");
    p.press("L");
    await p.settle();
    expect(p.title()).toBe("Atreides · 1 selected");
    expect(world.rememberedScope()).toEqual(["Atreides"]);

    toTitle(p, "new context in Harkonnen", "Giedi", "Harkonnen / Giedi");
    p.press("Enter");
    await p.settle();

    expect(p.title()).toBe("");
    expect(p.labels()).toEqual(["▾ Atreides", "▾ Arrakis", "caladan-notes", "impl-quotas", "▾ Harkonnen", "▾ Giedi", "feyd", "scratch (current)"]);
    expect(p.cursorLabel()).toBe("feyd");
    expect(world.rememberedScope()).toEqual([]);
    expect(await world.list()).toBe(
      ["Atreides", "  Arrakis", "    - caladan-notes", "    - impl-quotas", "Harkonnen", "  Giedi", "    - feyd", ""].join("\n"),
    );
  });

  test("Scenario: A create inside the scope keeps it, and clears a query left in place", async () => {
    const p = await open();
    p.goTo("▾ Atreides");
    p.press("L");
    await p.settle();
    expect(p.title()).toBe("Atreides");
    p.press("/", "quota");
    expect(p.footer()).toContain("/quota");
    p.press("Escape");
    expect(p.footer()).toContain("/quota · esc clears");
    expect(p.cursorLabel()).toBe("impl-quotas");

    toTitle(p, "new context in Atreides / Arrakis", "Sietch", "Atreides / Arrakis / Sietch");
    p.press("Enter");
    await p.settle();

    expect(p.title()).toBe("Atreides");
    expect(p.footer()).not.toContain("/quota");
    expect(p.labels()).toEqual(["▾ Arrakis", "caladan-notes", "▾ Sietch", "impl-quotas"]);
    expect(p.cursorLabel()).toBe("impl-quotas");
    expect(world.rememberedScope()).toEqual(["Atreides"]);
  });

  test("Scenario: A selected session that has ended is left out", async () => {
    const p = await open();
    space(p, "scratch (current)", "1 selected");
    space(p, "caladan-notes", "2 selected");
    toTitle(p, "new context in Atreides / Arrakis", "Sietch", "Atreides / Arrakis / Sietch");

    world.killSession("caladan-notes");
    p.press("Enter");
    await p.settle();

    expect(p.labels()).toEqual(["▾ Atreides", "▾ Arrakis", "impl-quotas", "▾ Sietch", "scratch (current)", "▾ Harkonnen", "feyd"]);
    expect(p.cursorLabel()).toBe("scratch (current)");
    expect(p.footer()).toContain("c context");
    expect(p.footer()).not.toContain("no session");
    expect(await world.list()).toBe(
      ["Atreides", "  Arrakis", "    - impl-quotas", "    Sietch", "      - scratch", "Harkonnen", "  - feyd", ""].join("\n"),
    );
  });

  test("Scenario: A create that fails changes nothing and says why", async () => {
    const p = await open();
    space(p, "impl-quotas", "1 selected");
    space(p, "feyd", "2 selected");
    toTitle(p, "new context in Harkonnen", "Giedi", "Harkonnen / Giedi");

    const version = world.inStore((db) => (db.query("PRAGMA user_version").get() as { user_version: number }).user_version);
    world.inStore((db) => db.run(`PRAGMA user_version = ${version + 1}`));
    try {
      p.press("Enter");
      await p.settle();
      expect(p.footer()).toContain("tms is older than its store");
      expect(p.footer().startsWith(" new context in Harkonnen → Giedi")).toBe(true);
      expect(p.title()).toBe("2 selected");
      expect(p.marked().sort()).toEqual(["feyd", "impl-quotas"]);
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

  test("Scenario: A title that is not valid keeps the prompt open", async () => {
    const p = await open();
    p.goTo("feyd");
    toTitle(p, "new context in Harkonnen", "Giedi", "Harkonnen / Giedi");
    p.paste("\t");
    p.press("Enter");
    await p.settle();
    expect(p.footer()).toContain("invalid title: it must be one line");
    expect(p.footer().startsWith(" title for Harkonnen / Giedi → ")).toBe(true);
    expect(await world.list()).toBe(START);
  });
});

describe("the create prompt says when the context key is taken", () => {
  const AGENT = "7c1e5d0a-3b9f-4e62-a8d4-5f0c2b6e91a7";
  const members = [
    ["impl-quotas", "Atreides / Arrakis"],
    ["leto", "Atreides"],
  ] as const;
  const START = ["Atreides", "  - leto", "  Arrakis", "    - impl-quotas", "  Giedi — Giedi ops (archived)", ""].join("\n");
  const worlds: FakeWorld[] = [];

  const fresh = async () => {
    const world = new FakeWorld("tms-ui-create-taken");
    worlds.push(world);
    for (const name of [...members.map(([name]) => name), "giedi-ops", "scratch"]) world.addSession(name);
    for (const [name, path] of members) await world.adopt(path, name);
    world.setRunningAgents("giedi-ops", [{ agentId: AGENT, directory: "/home/paul/giedi", configDir: "/home/paul/.claude" }]);
    await world.adopt("Atreides / Giedi", "giedi-ops");
    await world.setTitle("Atreides / Giedi", "Giedi ops");
    world.setRunningAgents("giedi-ops", []);
    await world.release("giedi-ops");
    expect(await world.list()).toBe(START);
    expect(await world.history("Atreides / Giedi")).toContain(AGENT);
    return world;
  };

  const prompt = async (world: FakeWorld) => {
    world.rememberScope([]);
    const p = await world.open({ session: "scratch", width: 200 });
    p.unfoldAll();
    p.goTo("leto");
    p.press("c");
    expect(p.footer()).toBe(" new context in Atreides →     enter next · esc cancel");
    return p;
  };

  afterAll(() => {
    for (const w of worlds) w.dispose();
  });

  test("Scenario: The context key is taken", async () => {
    const world = await fresh();
    const p = await prompt(world);

    // A context that is shown: the line says so as it is typed, and enter leaves the prompt open.
    p.press("Arrakis");
    expect(p.footer()).toBe(' new context in Atreides → Arrakis    "Atreides / Arrakis" already exists');
    p.press("Enter");
    await p.settle();
    expect(p.footer()).toBe(' new context in Atreides → Arrakis    "Atreides / Arrakis" already exists');

    // An archived one: the line is on screen before enter, and stays at the title.
    p.press("C-u", "Giedi");
    expect(p.footer()).toBe(" new context in Atreides → Giedi    replaces an archived context");
    p.press("Enter");
    expect(p.footer()).toBe(" title for Atreides / Giedi →     replaces an archived context");
    expect(await world.list()).toBe(START);

    p.press("Enter");
    await p.settle();
    expect(p.labels()).toEqual(["▾ Atreides", "▾ Arrakis", "impl-quotas", "▾ Giedi", "leto", "giedi-ops", "scratch (current)"]);
    expect(p.cursorLabel()).toBe("leto");
    expect(await world.list()).toBe(["Atreides", "  Arrakis", "    - impl-quotas", "  Giedi", "    - leto", ""].join("\n"));
    expect(await world.history("Atreides / Giedi")).not.toContain(AGENT);
  });

  test("Scenario: An archived context that got a member meanwhile is not replaced", async () => {
    const world = await fresh();
    const p = await prompt(world);
    p.press("Giedi");
    expect(p.footer()).toBe(" new context in Atreides → Giedi    replaces an archived context");
    p.press("Enter");
    expect(p.footer()).toBe(" title for Atreides / Giedi →     replaces an archived context");

    await world.adopt("Atreides / Giedi", "giedi-ops");
    const before = await world.list();
    expect(before).toBe(["Atreides", "  - leto", "  Arrakis", "    - impl-quotas", "  Giedi — Giedi ops", "    - giedi-ops", ""].join("\n"));
    p.press("Enter");
    await p.settle();

    expect(p.footer()).toBe(' new context in Atreides → Giedi    "Atreides / Giedi" already exists');
    expect(await world.list()).toBe(before);
    expect(await world.history("Atreides / Giedi")).toContain(AGENT);
  });

  test("a context archived since the last read gets its line, and only a second enter clears it", async () => {
    const world = await fresh();
    const p = await prompt(world);
    p.press("Ix");
    expect(p.footer()).toBe(" new context in Atreides → Ix    enter next · esc cancel");
    p.press("Enter");
    expect(p.footer()).toBe(" title for Atreides / Ix →     enter create · esc cancel");

    await world.adopt("Atreides / Ix", "giedi-ops");
    await world.release("giedi-ops");
    const before = await world.list();
    expect(before).toContain("  Ix (archived)\n");
    p.press("Enter");
    await p.settle();

    expect(p.footer()).toBe(" new context in Atreides → Ix    replaces an archived context");
    expect(p.footer()).not.toContain("--replace-archived");
    expect(await world.list()).toBe(before);

    p.press("Enter");
    expect(p.footer()).toBe(" title for Atreides / Ix →     replaces an archived context");
    p.press("Enter");
    await p.settle();
    expect(p.labels()).toContain("▾ Ix");
    expect(p.cursorLabel()).toBe("leto");
    expect(await world.list()).toContain("  Ix\n    - leto\n");
  });
});
