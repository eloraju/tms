import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { openStore, storePath } from "../src/store";
import { readRemembered, remember } from "../src/store/picker";
import { cli, hasTmux, picker, showsContextsView, startServer, unfoldAll, until, type Picker } from "./helpers/e2e";

/** The mark a selected session's row has before its name. */
const MARK = "● ";

/** The rows on screen, the cursor marker kept: no status column, no trailing space. */
const shown = (p: Picker) =>
  p
    .screen()
    .split("\n")
    .slice(1)
    .map((line) => line.split("│")[1] ?? "")
    .filter((line) => line.trim() !== "" && !line.includes("─"))
    .map((row) => row.replace(/\s{2,}[!·✓⋯].*$/, "").trimEnd());
/** The rows on screen, trimmed, with no cursor marker. The mark of a selected row is kept: "● impl-quotas". */
const labels = (p: Picker) => shown(p).map((row) => row.slice(1).trim());
/** A row as `labels` gives it, without the mark of a selected row. */
const unmarked = (label: string) => (label.startsWith(MARK) ? label.slice(MARK.length) : label);
/** The rows that have the mark, without it. */
const marked = (p: Picker) => labels(p).filter((label) => label.startsWith(MARK)).map(unmarked);
/** Whether the cursor is on the row `label`, given without the mark. */
const cursorOn = (p: Picker, label: string, ms?: number) =>
  until(() => shown(p).some((row) => row.startsWith("▌") && unmarked(row.slice(1).trim()) === label), ms);
/** The title of the session pane, from its top border; empty when it has none. */
const title = (p: Picker) => p.screen().split("\n")[0]!.match(/^┌─ (.*?) ─+┐$/)?.[1] ?? "";
/** The picker's last line. */
const footer = (p: Picker) => p.screen().trimEnd().split("\n").at(-1) ?? "";

describe.skipIf(!hasTmux)("c opens the prompts for a new context", () => {
  const server = startServer("tms-picker-create");
  const tms = cli(server);
  const pickers: Picker[] = [];
  const members = [
    ["impl-quotas", "Atreides / Arrakis"],
    ["caladan-notes", "Atreides / Caladan"],
    ["feyd", "Harkonnen"],
  ] as const;
  /** Every row at everything, with every heading unfolded and nothing selected. */
  const ALL = ["▾ Atreides", "▾ Arrakis", "impl-quotas", "▾ Caladan", "caladan-notes", "▾ Harkonnen", "feyd", "scratch (current)"];

  /** The picker, from "scratch" in no context, with the contexts view at everything and every heading unfolded. */
  const open = async () => {
    const db = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      remember(db, { scope: [] });
    } finally {
      db.close();
    }
    const p = picker(tms, server, { session: "scratch", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await until(() => labels(p)[0] === "▸ Atreides (2)", 5000)).toBe(true);
    await unfoldAll(p);
    expect(labels(p)).toEqual(ALL);
    return p;
  };
  /** Opens and closes the key overview: once it has closed, every key pressed before it has been read. */
  const settle = async (p: Picker) => {
    p.press("?");
    expect(await p.shows("┌─ keys ")).toBe(true);
    p.press("?");
    expect(await until(() => !p.screen().includes("┌─ keys "))).toBe(true);
  };
  /**
   * In a prompt, where "?" is typed: types a character and takes it out again. Once it is gone, every key
   * pressed before it has been read. `value` is the text the prompt holds.
   */
  const settlePrompt = async (p: Picker, value: string) => {
    p.press("x");
    expect(await until(() => footer(p).includes(`→ ${value}x`))).toBe(true);
    p.press("BSpace");
    expect(await until(() => !footer(p).includes(`→ ${value}x`))).toBe(true);
  };
  /** Moves the cursor down to the row `label`, given without the mark, from the first row. */
  const goTo = async (p: Picker, label: string) => {
    p.press("Home");
    for (let i = 0; i < 12 && !(await cursorOn(p, label, 300)); i++) p.press("Down");
    expect(await cursorOn(p, label)).toBe(true);
  };
  /** Presses space on the row `label`, and waits for the title to say `count`. */
  const space = async (p: Picker, label: string, count: string) => {
    await goTo(p, label);
    p.press("Space");
    expect(await until(() => title(p) === count)).toBe(true);
  };

  beforeAll(async () => {
    for (const name of [...members.map(([name]) => name), "scratch"]) server.tmux("new-session", "-d", "-s", name, "cat");
    for (const [name, path] of members) expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
  });

  afterAll(() => {
    for (const p of pickers) p.close();
    server.kill();
  });

  test("Scenario: The prompt names the place of the last selected session", async () => {
    const p = await open();
    expect(footer(p)).toContain("m move · c context · ");
    await space(p, "impl-quotas", "1 selected");
    await space(p, "scratch (current)", "2 selected");
    // The selection wins over the cursor, also on a heading: the place is that of "scratch", in no context.
    await goTo(p, "▾ Harkonnen");
    p.press("c");
    expect(await until(() => footer(p).startsWith(" new context at the top level → "))).toBe(true);
    expect(footer(p)).toContain("enter next · esc cancel");

    p.press("Escape");
    expect(await until(() => footer(p).includes("c context"))).toBe(true);
    expect(title(p)).toBe("2 selected");
    // Taken out of the selection: the last selected is "impl-quotas" again.
    await space(p, "scratch (current)", "1 selected");
    p.press("c");
    expect(await until(() => footer(p).startsWith(" new context in Atreides / Arrakis → "))).toBe(true);
    p.press("Escape");
    expect(await until(() => footer(p).includes("c context"))).toBe(true);
  }, 30_000);

  test("with nothing selected, the prompt names the place of the session under the cursor", async () => {
    const p = await open();
    await goTo(p, "caladan-notes");
    p.press("c");
    expect(await until(() => footer(p).startsWith(" new context in Atreides / Caladan → "))).toBe(true);
    p.press("Escape");
    expect(await until(() => footer(p).includes("c context"))).toBe(true);
  }, 30_000);

  test("Scenario: c does nothing where it has no meaning", async () => {
    const p = await open();
    // On a heading, with nothing selected.
    await goTo(p, "▾ Arrakis");
    const onHeading = p.screen();
    p.press("c");
    await settle(p);
    expect(p.screen()).toBe(onHeading);

    // In the sessions view, on a session.
    p.press("C-t");
    expect(await until(() => title(p).startsWith("all sessions"))).toBe(true);
    const inSessions = p.screen();
    expect(inSessions).not.toContain("c context");
    p.press("c");
    await settle(p);
    expect(p.screen()).toBe(inSessions);
  }, 30_000);

  test("Scenario: A text that is not a context key keeps the prompt open", async () => {
    const p = await open();
    await goTo(p, "impl-quotas");
    p.press("c");
    expect(await until(() => footer(p).startsWith(" new context in Atreides / Arrakis → "))).toBe(true);

    // An empty text: the prompt stays, with no line.
    p.press("Enter");
    await settlePrompt(p, "");
    expect(footer(p)).toBe(" new context in Atreides / Arrakis →     enter next · esc cancel");

    // A path is not one context key: a line says why.
    p.press("A / B");
    expect(await until(() => footer(p).includes("→ A / B"))).toBe(true);
    p.press("Enter");
    expect(await until(() => footer(p).includes('invalid context key "A / B": it '))).toBe(true);
    expect(footer(p)).toStartWith(" new context in Atreides / Arrakis → A / B");

    // Typing takes the line away; a context key goes on to the title.
    p.press("C-u", "Sietch");
    expect(await until(() => footer(p) === " new context in Atreides / Arrakis → Sietch    enter next · esc cancel")).toBe(true);
    p.press("Enter");
    expect(await until(() => footer(p) === " title for Atreides / Arrakis / Sietch →     enter create · esc cancel")).toBe(true);

    p.press("Escape");
    expect(await until(() => footer(p).includes("c context"))).toBe(true);
  }, 30_000);

  test("Scenario: I cancel a create", async () => {
    const listed = (await tms("context", "list")).stdout;
    const p = await open();
    await space(p, "impl-quotas", "1 selected");
    await space(p, "caladan-notes", "2 selected");
    const before = p.screen();

    // esc at the context key.
    p.press("c");
    expect(await until(() => footer(p).startsWith(" new context in Atreides / Caladan → "))).toBe(true);
    p.press("Escape");
    expect(await until(() => p.screen() === before)).toBe(true);

    // esc at the title cancels the whole create.
    p.press("c");
    expect(await until(() => footer(p).startsWith(" new context in Atreides / Caladan → "))).toBe(true);
    p.press("Sietch");
    expect(await until(() => footer(p).includes("→ Sietch"))).toBe(true);
    p.press("Enter");
    expect(await until(() => footer(p).startsWith(" title for Atreides / Caladan / Sietch → "))).toBe(true);
    p.press("Escape");
    expect(await until(() => p.screen() === before)).toBe(true);
    expect(marked(p)).toEqual(["impl-quotas", "caladan-notes"]);
    expect(title(p)).toBe("2 selected");
    expect((await tms("context", "list")).stdout).toBe(listed);
  }, 30_000);

  test("c works with a query left in place, and is typed in the search input", async () => {
    const p = await open();
    p.press("/", "quota");
    expect(await p.shows("/quota")).toBe(true);
    // In the input, c is typed into the query.
    p.press("c");
    expect(await until(() => footer(p).includes("/quotac"))).toBe(true);
    p.press("BSpace", "Escape");
    expect(await p.shows("/quota · esc clears")).toBe(true);
    expect(await cursorOn(p, "impl-quotas")).toBe(true);
    p.press("c");
    expect(await until(() => footer(p).startsWith(" new context in Atreides / Arrakis → "))).toBe(true);
    // A paste goes into the prompt.
    p.paste("Sietch");
    expect(await until(() => footer(p).includes("→ Sietch"))).toBe(true);
    p.press("Escape");
    expect(await p.shows("/quota · esc clears")).toBe(true);
  }, 30_000);

  test("the key can be changed", async () => {
    await Bun.write(tms.configPath, JSON.stringify({ keys: { newContext: ["C"] } }));
    try {
      const p = await open();
      expect(footer(p)).toContain("C context");
      await goTo(p, "feyd");
      const before = p.screen();
      p.press("c");
      await settle(p);
      expect(p.screen()).toBe(before);
      p.press("C");
      expect(await until(() => footer(p).startsWith(" new context in Harkonnen → "))).toBe(true);
    } finally {
      await Bun.write(tms.configPath, "{}\n");
    }
  }, 30_000);
});

describe.skipIf(!hasTmux)("enter at the title creates the context", () => {
  const server = startServer("tms-picker-create-enter");
  const tms = cli(server);
  const pickers: Picker[] = [];
  const members = [
    ["impl-quotas", "Atreides / Arrakis"],
    ["caladan-notes", "Atreides / Arrakis"],
    ["feyd", "Harkonnen"],
  ] as const;
  /** Every row at everything after `reset`, with every heading unfolded and nothing selected. */
  const ALL = ["▾ Atreides", "▾ Arrakis", "caladan-notes", "impl-quotas", "▾ Harkonnen", "feyd", "scratch (current)"];
  /** What `tms context list` prints after `reset`. */
  const START = ["Atreides", "  Arrakis", "    - caladan-notes", "    - impl-quotas", "Harkonnen", "  - feyd", ""].join("\n");
  const listed = async () => (await tms("context", "list")).stdout;
  const env = { XDG_STATE_HOME: tms.stateHome };

  const inStore = <T>(use: (db: ReturnType<typeof openStore>) => T): T => {
    const db = openStore(env);
    try {
      return use(db);
    } finally {
      db.close();
    }
  };
  /**
   * A store of its own for each test, with every session alive and where `members` says and "scratch" in
   * no context: a context created by a test before would be archived, not gone, and its context key taken.
   */
  const reset = async () => {
    for (const p of pickers.splice(0)) p.close();
    for (const suffix of ["", "-wal", "-shm"]) rmSync(storePath(env) + suffix, { force: true });
    for (const name of [...members.map(([name]) => name), "scratch"]) {
      if (server.run("has-session", "-t", `=${name}`).exitCode !== 0) server.tmux("new-session", "-d", "-s", name, "cat");
    }
    for (const [name, path] of members) expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
    expect(await listed()).toBe(START);
  };
  /** The picker, from "scratch", with the contexts view at everything and every heading unfolded. */
  const open = async () => {
    await reset();
    inStore((db) => remember(db, { scope: [] }));
    const p = picker(tms, server, { session: "scratch", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await until(() => labels(p)[0] === "▸ Atreides (2)", 5000)).toBe(true);
    await unfoldAll(p);
    expect(labels(p)).toEqual(ALL);
    return p;
  };
  /** Moves the cursor down to the row `label`, given without the mark, from the first row. */
  const goTo = async (p: Picker, label: string) => {
    p.press("Home");
    for (let i = 0; i < 12 && !(await cursorOn(p, label, 300)); i++) p.press("Down");
    expect(await cursorOn(p, label)).toBe(true);
  };
  /** Presses space on the row `label`, and waits for the title to say `count`. */
  const space = async (p: Picker, label: string, count: string) => {
    await goTo(p, label);
    p.press("Space");
    expect(await until(() => title(p) === count)).toBe(true);
  };
  /** Presses c, types `contextKey` and confirms it, and waits for the title prompt for `path`. */
  const toTitle = async (p: Picker, place: string, contextKey: string, path: string) => {
    p.press("c");
    expect(await until(() => footer(p).startsWith(` ${place} → `))).toBe(true);
    p.press(contextKey);
    expect(await until(() => footer(p).includes(`→ ${contextKey}`))).toBe(true);
    p.press("Enter");
    expect(await until(() => footer(p).startsWith(` title for ${path} → `))).toBe(true);
  };

  afterAll(() => {
    for (const p of pickers) p.close();
    server.kill();
  });

  test("Scenario: I create a context for the sessions I selected", async () => {
    const p = await open();
    await space(p, "impl-quotas", "1 selected");
    await space(p, "caladan-notes", "2 selected");
    p.press("c");
    expect(await until(() => footer(p).startsWith(" new context in Atreides / Arrakis → "))).toBe(true);
    p.press("Sietch");
    expect(await until(() => footer(p).includes("→ Sietch"))).toBe(true);
    p.press("Enter");
    expect(await until(() => footer(p).startsWith(" title for Atreides / Arrakis / Sietch → "))).toBe(true);
    p.press("Sietch planning");
    expect(await until(() => footer(p).includes("→ Sietch planning"))).toBe(true);
    p.press("Enter");

    expect(await until(() => labels(p).includes("▾ Sietch planning · Sietch"), 5000)).toBe(true);
    expect(labels(p)).toEqual(["▾ Atreides", "▾ Arrakis", "▾ Sietch planning · Sietch", "caladan-notes", "impl-quotas", "▾ Harkonnen", "feyd", "scratch (current)"]);
    // Under the heading of "Sietch", one level in from where the sessions were.
    expect(shown(p)).toContain("▌        caladan-notes");
    expect(await cursorOn(p, "caladan-notes")).toBe(true);
    expect(marked(p)).toEqual([]);
    expect(title(p)).toBe("");
    expect(await listed()).toBe(
      ["Atreides", "  Arrakis", "    Sietch — Sietch planning", "      - caladan-notes", "      - impl-quotas", "Harkonnen", "  - feyd", ""].join("\n"),
    );
  }, 30_000);

  test("Scenario: I create a context for the session under the cursor, with no title", async () => {
    const p = await open();
    await goTo(p, "scratch (current)");
    await toTitle(p, "new context at the top level", "Caladan", "Caladan");
    p.press("Enter");

    expect(await until(() => labels(p).includes("▾ Caladan"), 5000)).toBe(true);
    expect(labels(p)).toEqual(["▾ Atreides", "▾ Arrakis", "caladan-notes", "impl-quotas", "▾ Caladan", "scratch (current)", "▾ Harkonnen", "feyd"]);
    expect(await cursorOn(p, "scratch (current)")).toBe(true);
    expect(await listed()).toBe(
      ["Atreides", "  Arrakis", "    - caladan-notes", "    - impl-quotas", "Caladan", "  - scratch", "Harkonnen", "  - feyd", ""].join("\n"),
    );
  }, 30_000);

  test("Scenario: A create outside the scope resets it and is remembered", async () => {
    const p = await open();
    await space(p, "feyd", "1 selected");
    await goTo(p, "▾ Atreides");
    p.press("L");
    expect(await until(() => title(p) === "Atreides · 1 selected")).toBe(true);
    expect(inStore((db) => readRemembered(db).scope)).toEqual(["Atreides"]);

    await toTitle(p, "new context in Harkonnen", "Giedi", "Harkonnen / Giedi");
    p.press("Enter");

    expect(await until(() => labels(p).includes("▾ Giedi"), 5000)).toBe(true);
    expect(title(p)).toBe("");
    expect(labels(p)).toEqual(["▾ Atreides", "▾ Arrakis", "caladan-notes", "impl-quotas", "▾ Harkonnen", "▾ Giedi", "feyd", "scratch (current)"]);
    expect(await cursorOn(p, "feyd")).toBe(true);
    expect(await until(() => inStore((db) => readRemembered(db).scope).length === 0)).toBe(true);
    expect(await listed()).toBe(
      ["Atreides", "  Arrakis", "    - caladan-notes", "    - impl-quotas", "Harkonnen", "  Giedi", "    - feyd", ""].join("\n"),
    );
  }, 30_000);

  test("Scenario: A create inside the scope keeps it, and clears a query left in place", async () => {
    const p = await open();
    await goTo(p, "▾ Atreides");
    p.press("L");
    expect(await until(() => title(p) === "Atreides")).toBe(true);
    p.press("/", "quota");
    expect(await p.shows("/quota")).toBe(true);
    p.press("Escape");
    expect(await p.shows("/quota · esc clears")).toBe(true);
    expect(await cursorOn(p, "impl-quotas")).toBe(true);

    await toTitle(p, "new context in Atreides / Arrakis", "Sietch", "Atreides / Arrakis / Sietch");
    p.press("Enter");

    expect(await until(() => labels(p).includes("▾ Sietch"), 5000)).toBe(true);
    expect(title(p)).toBe("Atreides");
    expect(footer(p)).not.toContain("/quota");
    expect(labels(p)).toEqual(["▾ Arrakis", "caladan-notes", "▾ Sietch", "impl-quotas"]);
    expect(await cursorOn(p, "impl-quotas")).toBe(true);
    expect(inStore((db) => readRemembered(db).scope)).toEqual(["Atreides"]);
  }, 30_000);

  test("Scenario: A selected session that has ended is left out", async () => {
    const p = await open();
    await space(p, "scratch (current)", "1 selected");
    await space(p, "caladan-notes", "2 selected");
    await toTitle(p, "new context in Atreides / Arrakis", "Sietch", "Atreides / Arrakis / Sietch");

    server.tmux("kill-session", "-t", "=caladan-notes");
    p.press("Enter");

    expect(await until(() => labels(p).includes("▾ Sietch"), 5000)).toBe(true);
    expect(labels(p)).toEqual(["▾ Atreides", "▾ Arrakis", "impl-quotas", "▾ Sietch", "scratch (current)", "▾ Harkonnen", "feyd"]);
    expect(await cursorOn(p, "scratch (current)")).toBe(true);
    expect(footer(p)).toContain("c context");
    expect(footer(p)).not.toContain("no session");
    expect(await listed()).toBe(
      ["Atreides", "  Arrakis", "    - impl-quotas", "    Sietch", "      - scratch", "Harkonnen", "  - feyd", ""].join("\n"),
    );
  }, 30_000);

  test("Scenario: A create that fails changes nothing and says why", async () => {
    const p = await open();
    await space(p, "impl-quotas", "1 selected");
    await space(p, "feyd", "2 selected");
    await toTitle(p, "new context in Harkonnen", "Giedi", "Harkonnen / Giedi");

    // A store at a schema newer than tms knows: the create is refused, and the picker's reload shows the
    // sessions with no contexts.
    const version = inStore((db) => (db.query("PRAGMA user_version").get() as { user_version: number }).user_version);
    inStore((db) => db.run(`PRAGMA user_version = ${version + 1}`));
    try {
      p.press("Enter");
      expect(await until(() => footer(p).includes("tms is older than its store"), 5000)).toBe(true);
      expect(footer(p)).toStartWith(" new context in Harkonnen → Giedi");
      expect(title(p)).toBe("2 selected");
      expect(marked(p).sort()).toEqual(["feyd", "impl-quotas"]);
    } finally {
      // `openStore` refuses a newer store, so the version is set back on a bare connection.
      const { Database } = await import("bun:sqlite");
      const db = new Database(storePath(env));
      try {
        db.run(`PRAGMA user_version = ${version}`);
      } finally {
        db.close();
      }
    }
    expect(await listed()).toBe(START);
  }, 30_000);

  test("Scenario: A title that is not valid keeps the prompt open", async () => {
    const p = await open();
    await goTo(p, "feyd");
    await toTitle(p, "new context in Harkonnen", "Giedi", "Harkonnen / Giedi");
    p.paste("\t");
    p.press("Enter");
    expect(await until(() => footer(p).includes("invalid title: it must be one line"))).toBe(true);
    expect(footer(p)).toStartWith(" title for Harkonnen / Giedi → ");
    expect(await listed()).toBe(START);
  }, 30_000);
});
