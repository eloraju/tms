import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { openStore } from "../src/store";
import { remember } from "../src/store/picker";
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
/** Whether the cursor is on the row `label`, given without the mark: a selected row is found with or without one. */
const cursorOn = (p: Picker, label: string, ms?: number) =>
  until(() => shown(p).some((row) => row.startsWith("▌") && unmarked(row.slice(1).trim()) === label), ms);
/** The title of the session pane, from its top border; empty when it has none. */
const title = (p: Picker) => p.screen().split("\n")[0]!.match(/^┌─ (.*?) ─+┐$/)?.[1] ?? "";
/** The picker's last line. */
const footer = (p: Picker) => p.screen().trimEnd().split("\n").at(-1) ?? "";

describe.skipIf(!hasTmux)("space selects a session in the contexts view", () => {
  const server = startServer("tms-picker-select");
  const tms = cli(server);
  const pickers: Picker[] = [];
  const members = [
    ["impl-quotas", "Atreides / Arrakis"],
    ["harvest-ops", "Atreides / Arrakis"],
    ["caladan-docs", "Atreides"],
    ["feyd", "Harkonnen"],
  ] as const;
  /** Every row at everything, with every heading unfolded and nothing selected. */
  const ALL = ["▾ Atreides", "caladan-docs", "▾ Arrakis", "harvest-ops", "impl-quotas", "▾ Harkonnen", "feyd", "scratch (current)"];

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
    expect(await until(() => labels(p)[0] === "▸ Atreides (3)", 5000)).toBe(true);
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

  test("Scenario: Space marks a session and the title counts", async () => {
    const p = await open();
    try {
      expect(title(p)).toBe("");
      expect(footer(p)).toContain("space select · m move");

      await space(p, "impl-quotas", "1 selected");
      // The mark stands in the two columns before the name: names stay in one column.
      expect(shown(p)).toContain("▌    ● impl-quotas");
      expect(shown(p)).toContain("       harvest-ops");
      await space(p, "scratch (current)", "2 selected");
      expect(marked(p)).toEqual(["impl-quotas", "scratch (current)"]);
      expect(shown(p)).toContain("▌● scratch (current)");

      // Space again takes a session out of the selection.
      await space(p, "scratch (current)", "1 selected");
      expect(marked(p)).toEqual(["impl-quotas"]);

      // A session that ends drops out of the selection and the count.
      await goTo(p, "impl-quotas");
      p.press("x");
      expect(await p.shows("kill session impl-quotas?")).toBe(true);
      p.press("y");
      expect(await until(() => !labels(p).some((label) => unmarked(label) === "impl-quotas"))).toBe(true);
      expect(await until(() => title(p) === "")).toBe(true);
      expect(marked(p)).toEqual([]);
      expect(p.screen()).not.toContain("selected");
    } finally {
      // The other tests find "impl-quotas" where it was.
      if (server.run("has-session", "-t", "=impl-quotas").exitCode !== 0) {
        server.tmux("new-session", "-d", "-s", "impl-quotas", "cat");
        expect((await tms("context", "adopt", "Atreides / Arrakis", "--session", "impl-quotas")).exitCode).toBe(0);
      }
    }
  }, 30_000);

  test("Scenario: Space selects nowhere else", async () => {
    const p = await open();
    // On a heading.
    await goTo(p, "▾ Harkonnen");
    const onHeading = p.screen();
    p.press("Space");
    await settle(p);
    expect(p.screen()).toBe(onHeading);

    // In the sessions view, on a session. The contexts view's cursor is on a session too, so that only
    // the view, and not a heading under that cursor, can be what stops the key.
    await goTo(p, "feyd");
    p.press("C-t");
    expect(await until(() => title(p).startsWith("all sessions"))).toBe(true);
    const inSessions = p.screen();
    expect(inSessions).not.toContain("select ·");
    p.press("Space");
    await settle(p);
    expect(p.screen()).toBe(inSessions);
    // Back in the contexts view nothing was selected there.
    p.press("C-t");
    expect(await showsContextsView(p)).toBe(true);
    expect(title(p)).toBe("");
    expect(marked(p)).toEqual([]);

    // In the search input a space is typed into the query.
    p.press("/", "i", "m", "p", "l", "Space", "q");
    expect(await p.shows(" /impl q")).toBe(true);
    expect(title(p)).toBe("");
    expect(marked(p)).toEqual([]);
    p.press("Escape");
    expect(await p.shows("/impl q · esc clears")).toBe(true);
    expect(title(p)).toBe("");
  }, 30_000);

  test("with a query left in place, space selects", async () => {
    const p = await open();
    p.press("/", "q", "u", "o", "t", "Escape");
    expect(await p.shows("/quot · esc clears")).toBe(true);
    expect(await cursorOn(p, "impl-quotas")).toBe(true);
    p.press("Space");
    expect(await until(() => title(p) === "1 selected")).toBe(true);
    expect(marked(p)).toEqual(["impl-quotas"]);
  }, 30_000);

  test("Scenario: The selection survives while I look for the next session", async () => {
    const p = await open();
    await space(p, "impl-quotas", "1 selected");

    // A query that does not keep it, left in place.
    p.press("/", "f", "e", "y", "d", "Escape");
    expect(await p.shows("/feyd · esc clears")).toBe(true);
    expect(labels(p)).toEqual(["▾ Harkonnen", "feyd"]);
    expect(title(p)).toBe("1 selected");

    // The query emptied from inside the input: every row is back, the mark too.
    p.press("/", "C-u", "Escape");
    expect(await until(() => labels(p).length === ALL.length)).toBe(true);
    expect(footer(p)).not.toContain("esc clears");
    expect(marked(p)).toEqual(["impl-quotas"]);
    expect(title(p)).toBe("1 selected");

    // Its heading folded: the session is out of sight and still counted.
    await goTo(p, "▾ Arrakis");
    p.press("h");
    expect(await cursorOn(p, "▸ Arrakis (2)")).toBe(true);
    expect(marked(p)).toEqual([]);
    expect(title(p)).toBe("1 selected");

    // The scope narrowed to another context: the count stands after the path.
    await goTo(p, "▾ Harkonnen");
    p.press("L");
    expect(await until(() => title(p) === "Harkonnen · 1 selected")).toBe(true);
    expect(labels(p)).toEqual(["feyd"]);

    // Back at everything and unfolded, the row still has its mark.
    p.press("0");
    expect(await until(() => title(p) === "1 selected")).toBe(true);
    await goTo(p, "▸ Arrakis (2)");
    p.press("l");
    expect(await until(() => marked(p).length === 1)).toBe(true);
    expect(marked(p)).toEqual(["impl-quotas"]);
  }, 30_000);

  test("a selected session that is renamed stays selected", async () => {
    const p = await open();
    try {
      await space(p, "harvest-ops", "1 selected");
      p.press("r");
      expect(await p.shows("rename harvest-ops → harvest-ops")).toBe(true);
      p.press("2", "Enter");
      expect(await until(() => marked(p).includes("harvest-ops2"))).toBe(true);
      expect(marked(p)).toEqual(["harvest-ops2"]);
      expect(title(p)).toBe("1 selected");
    } finally {
      server.run("rename-session", "-t", "=harvest-ops2", "harvest-ops");
    }
  }, 30_000);

  /** The picker has exited: `remain-on-exit` leaves its dead pane on screen. */
  const closed = (p: Picker) => p.shows("Pane is dead", 5000);

  test("Scenario: Esc clears the selection before it does anything else", async () => {
    const p = await open();
    await space(p, "impl-quotas", "1 selected");
    await space(p, "feyd", "2 selected");

    p.press("Escape");
    expect(await until(() => title(p) === "")).toBe(true);
    expect(marked(p)).toEqual([]);
    expect(p.screen()).not.toContain("selected");
    // Still open: the key overview opens and closes.
    await settle(p);
    expect(p.screen()).not.toContain("Pane is dead");

    // The next esc does what esc did before: with no query, it closes the picker.
    p.press("Escape");
    expect(await closed(p)).toBe(true);
  }, 30_000);

  test("Scenario: Esc in the search input keeps the selection", async () => {
    const p = await open();
    await space(p, "impl-quotas", "1 selected");
    p.press("/", "q", "u", "o", "t");
    expect(await p.shows(" /quot")).toBe(true);
    p.press("Escape");
    expect(await p.shows("/quot · esc clears")).toBe(true);
    expect(title(p)).toBe("1 selected");
    expect(marked(p)).toEqual(["impl-quotas"]);
  }, 30_000);

  test("Scenario: The selection goes before a query left in place", async () => {
    const p = await open();
    await space(p, "impl-quotas", "1 selected");
    p.press("/", "q", "u", "o", "t", "Escape");
    expect(await p.shows("/quot · esc clears")).toBe(true);

    p.press("Escape");
    expect(await until(() => title(p) === "")).toBe(true);
    expect(marked(p)).toEqual([]);
    expect(footer(p)).toContain("/quot · esc clears");

    p.press("Escape");
    expect(await until(() => !footer(p).includes("esc clears"))).toBe(true);
    expect(await until(() => labels(p).length === ALL.length)).toBe(true);
    await settle(p);
    expect(p.screen()).not.toContain("Pane is dead");

    // A third esc closes the picker.
    p.press("Escape");
    expect(await closed(p)).toBe(true);
  }, 30_000);

  test("a selection of sessions that have all ended does not take an esc", async () => {
    const p = await open();
    try {
      await space(p, "impl-quotas", "1 selected");
      p.press("x");
      expect(await p.shows("kill session impl-quotas?")).toBe(true);
      p.press("y");
      expect(await until(() => !labels(p).some((label) => unmarked(label) === "impl-quotas"))).toBe(true);
      expect(await until(() => title(p) === "")).toBe(true);
      p.press("Escape");
      expect(await closed(p)).toBe(true);
    } finally {
      if (server.run("has-session", "-t", "=impl-quotas").exitCode !== 0) {
        server.tmux("new-session", "-d", "-s", "impl-quotas", "cat");
        expect((await tms("context", "adopt", "Atreides / Arrakis", "--session", "impl-quotas")).exitCode).toBe(0);
      }
    }
  }, 30_000);

  test("Scenario: A switch to the sessions view ends the selection", async () => {
    const p = await open();
    await space(p, "impl-quotas", "1 selected");
    await space(p, "feyd", "2 selected");
    p.press("C-t");
    expect(await until(() => title(p).startsWith("all sessions"))).toBe(true);
    p.press("C-t");
    expect(await showsContextsView(p)).toBe(true);
    expect(await until(() => labels(p).length > 0)).toBe(true);
    expect(marked(p)).toEqual([]);
    expect(title(p)).toBe("");
    expect(p.screen()).not.toContain("selected");
  }, 30_000);

  test("a switch to the sessions view from the search input ends the selection", async () => {
    const p = await open();
    await space(p, "impl-quotas", "1 selected");
    p.press("/", "C-t");
    expect(await until(() => title(p).startsWith("all sessions"))).toBe(true);
    p.press("C-t");
    expect(await showsContextsView(p)).toBe(true);
    expect(await until(() => labels(p).length > 0)).toBe(true);
    expect(marked(p)).toEqual([]);
    expect(title(p)).toBe("");
  }, 30_000);

  test("Scenario: Closing the key overview keeps the selection", async () => {
    const p = await open();
    await space(p, "impl-quotas", "1 selected");
    await space(p, "feyd", "2 selected");
    p.press("?");
    expect(await p.shows("┌─ keys ")).toBe(true);
    p.press("Escape");
    expect(await until(() => !p.screen().includes("┌─ keys "))).toBe(true);
    expect(await until(() => title(p) === "2 selected")).toBe(true);
    expect(marked(p)).toEqual(["impl-quotas", "feyd"]);
  }, 30_000);

  test("the key for selecting can be changed", async () => {
    await Bun.write(tms.configPath, JSON.stringify({ keys: { toggleSelection: ["v"] } }));
    try {
      const p = await open();
      expect(footer(p)).toContain("v select");
      await goTo(p, "feyd");
      const before = p.screen();
      p.press("Space");
      await settle(p);
      expect(p.screen()).toBe(before);
      p.press("v");
      expect(await until(() => title(p) === "1 selected")).toBe(true);
      expect(marked(p)).toEqual(["feyd"]);
    } finally {
      await Bun.write(tms.configPath, "{}\n");
    }
  }, 30_000);
});

describe.skipIf(!hasTmux)("m moves the selected sessions", () => {
  const server = startServer("tms-picker-select-move");
  const tms = cli(server);
  const pickers: Picker[] = [];
  const members = [
    ["impl-quotas", "Atreides / Arrakis"],
    ["harvest-ops", "Atreides / Arrakis"],
    ["caladan-docs", "Atreides"],
    ["feyd", "Harkonnen"],
  ] as const;
  /** Every row at everything after `reset`, with every heading unfolded and nothing selected. */
  const ALL = ["▾ Atreides", "caladan-docs", "▾ Arrakis", "harvest-ops", "impl-quotas", "▾ Harkonnen", "feyd", "scratch (current)"];
  /** The rows of the destination step on this server, as `shown` gives them, with the cursor on `index`. */
  const step = (index: number) =>
    ["   no context", " ▾ Atreides", "   ▾ Arrakis", " ▾ Harkonnen"].map((row, i) => (i === index ? `▌${row.slice(1)}` : row));
  /** What `tms context list` prints after `reset`. */
  const START = ["Atreides", "  - caladan-docs", "  Arrakis", "    - harvest-ops", "    - impl-quotas", "Harkonnen", "  - feyd", ""].join("\n");
  const listed = async () => (await tms("context", "list")).stdout;

  const inStore = <T>(use: (db: ReturnType<typeof openStore>) => T): T => {
    const db = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      return use(db);
    } finally {
      db.close();
    }
  };
  /** Every session alive and where `members` says, with "scratch" in no context. */
  const reset = async () => {
    for (const name of [...members.map(([name]) => name), "scratch"]) {
      if (server.run("has-session", "-t", `=${name}`).exitCode !== 0) server.tmux("new-session", "-d", "-s", name, "cat");
    }
    for (const [name, path] of members) expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
    expect((await tms("context", "release", "--session", "scratch")).exitCode).toBe(0);
    expect(await listed()).toBe(START);
  };
  /** The picker, from "scratch", with the contexts view at everything and every heading unfolded. */
  const open = async () => {
    inStore((db) => remember(db, { scope: [] }));
    const p = picker(tms, server, { session: "scratch", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await until(() => labels(p)[0] === "▸ Atreides (3)", 5000)).toBe(true);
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

  beforeAll(reset);

  afterAll(() => {
    for (const p of pickers) p.close();
    server.kill();
  });

  test("Scenario: I select three sessions and move them in one go", async () => {
    await reset();
    const p = await open();
    const idle = footer(p);
    // From three places: "Atreides", "Atreides / Arrakis" and no context.
    await space(p, "impl-quotas", "1 selected");
    await space(p, "caladan-docs", "2 selected");
    await space(p, "scratch (current)", "3 selected");
    expect(marked(p)).toEqual(["caladan-docs", "impl-quotas", "scratch (current)"]);

    p.press("m");
    expect(await until(() => title(p) === "move 3 sessions to")).toBe(true);
    // The cursor starts on where the last selected is: "scratch" is in no context.
    expect(shown(p)).toEqual(step(0));
    p.press("G");
    expect(await until(() => shown(p)[3]!.startsWith("▌"))).toBe(true);
    p.press("Enter");

    // All three under "Harkonnen", the cursor on the last one selected, and nothing selected.
    expect(await until(() => title(p) === "")).toBe(true);
    expect(await cursorOn(p, "scratch (current)")).toBe(true);
    expect(marked(p)).toEqual([]);
    expect(p.screen()).not.toContain("selected");
    expect(footer(p)).toBe(idle);
    expect(await listed()).toBe(
      ["Atreides", "  Arrakis", "    - harvest-ops", "Harkonnen", "  - caladan-docs", "  - feyd", "  - impl-quotas", "  - scratch", ""].join("\n"),
    );
    expect(labels(p)).toEqual(["▾ Atreides", "▾ Arrakis", "harvest-ops", "▾ Harkonnen", "caladan-docs", "feyd", "impl-quotas", "scratch (current)"]);
  }, 30_000);

  test("Scenario: The step is about the selection, not the row under the cursor", async () => {
    await reset();
    const p = await open();
    await space(p, "scratch (current)", "1 selected");
    await space(p, "impl-quotas", "2 selected");
    await goTo(p, "▾ Harkonnen");

    p.press("m");
    expect(await until(() => title(p) === "move 2 sessions to")).toBe(true);
    // On the context "impl-quotas" is a member of.
    expect(shown(p)).toEqual(step(2));
  }, 30_000);

  test("Scenario: A selection of one names the session", async () => {
    await reset();
    const p = await open();
    await space(p, "impl-quotas", "1 selected");
    await goTo(p, "feyd");

    p.press("m");
    expect(await until(() => title(p) === "move impl-quotas to")).toBe(true);
    expect(shown(p)).toEqual(step(2));
  }, 30_000);

  test("Scenario: The selection wins over the cursor", async () => {
    await reset();
    const p = await open();
    await space(p, "impl-quotas", "1 selected");
    await goTo(p, "▾ Harkonnen");

    p.press("m");
    expect(await until(() => title(p) === "move impl-quotas to")).toBe(true);
    p.press("g", "g");
    expect(await until(() => shown(p)[0]!.startsWith("▌"))).toBe(true);
    p.press("Enter");

    // "impl-quotas" is released, and "Harkonnen" is where it was, with its member.
    expect(await until(() => title(p) === "")).toBe(true);
    expect(await cursorOn(p, "impl-quotas")).toBe(true);
    expect(marked(p)).toEqual([]);
    expect(await listed()).toBe(["Atreides", "  - caladan-docs", "  Arrakis", "    - harvest-ops", "Harkonnen", "  - feyd", ""].join("\n"));
    expect(labels(p)).toEqual(["▾ Atreides", "caladan-docs", "▾ Arrakis", "harvest-ops", "▾ Harkonnen", "feyd", "impl-quotas", "scratch (current)"]);
  }, 30_000);

  test("Scenario: Esc in the destination step keeps the selection", async () => {
    await reset();
    const p = await open();
    await space(p, "impl-quotas", "1 selected");
    await space(p, "feyd", "2 selected");

    p.press("m");
    expect(await until(() => title(p) === "move 2 sessions to")).toBe(true);
    p.press("Escape");
    expect(await until(() => title(p) === "2 selected")).toBe(true);
    expect(labels(p)).toEqual(["▾ Atreides", "caladan-docs", "▾ Arrakis", "harvest-ops", "● impl-quotas", "▾ Harkonnen", "● feyd", "scratch (current)"]);
    expect(await listed()).toBe(START);
  }, 30_000);

  test("Scenario: A selected session that has ended is left out of the move", async () => {
    await reset();
    const p = await open();
    const idle = footer(p);
    await space(p, "scratch (current)", "1 selected");
    await space(p, "caladan-docs", "2 selected");

    server.tmux("kill-session", "-t", "=caladan-docs");
    p.press("m");
    // The picker reads the sessions only when something makes it: it does not know yet.
    expect(await until(() => title(p) === "move 2 sessions to")).toBe(true);
    p.press("G");
    expect(await until(() => shown(p).at(-1)!.startsWith("▌"))).toBe(true);
    p.press("Enter");

    expect(await until(() => title(p) === "")).toBe(true);
    expect(await cursorOn(p, "scratch (current)")).toBe(true);
    expect(footer(p)).toBe(idle);
    expect(p.screen()).not.toContain("selected");
    expect(await listed()).toBe(["Atreides", "  Arrakis", "    - harvest-ops", "    - impl-quotas", "Harkonnen", "  - feyd", "  - scratch", ""].join("\n"));
  }, 30_000);

  test("Scenario: A move that fails keeps the selection", async () => {
    await reset();
    const p = await open();
    await space(p, "impl-quotas", "1 selected");
    await space(p, "caladan-docs", "2 selected");
    p.press("m");
    expect(await until(() => title(p) === "move 2 sessions to")).toBe(true);
    p.press("G");
    expect(await until(() => shown(p)[3]!.startsWith("▌"))).toBe(true);

    // A store at a schema newer than tms knows: the move is refused, and the picker's reload shows the
    // sessions with no contexts.
    const version = inStore((db) => (db.query("PRAGMA user_version").get() as { user_version: number }).user_version);
    inStore((db) => db.run(`PRAGMA user_version = ${version + 1}`));
    try {
      p.press("Enter");
      expect(await until(() => footer(p).includes("tms is older than its store"))).toBe(true);
      // The contexts view, with both rows still marked.
      expect(title(p)).toBe("2 selected");
      expect(marked(p).sort()).toEqual(["caladan-docs", "impl-quotas"]);
    } finally {
      // `openStore` refuses a newer store, so the version is set back on a bare connection.
      const { Database } = await import("bun:sqlite");
      const { storePath } = await import("../src/store");
      const db = new Database(storePath({ XDG_STATE_HOME: tms.stateHome }));
      try {
        db.run(`PRAGMA user_version = ${version}`);
      } finally {
        db.close();
      }
    }
    expect(await listed()).toBe(START);
  }, 30_000);
});
