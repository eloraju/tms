import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { openStore } from "../src/store";
import { readRemembered, remember } from "../src/store/picker";
import { cli, foregroundAt, hasTmux, picker, showsContextsView, startServer, until, type Cli, type Picker } from "./helpers/e2e";

/** The rows on screen, the cursor marker kept: no status column, no trailing space. */
const shown = (p: Picker) =>
  p
    .screen()
    .split("\n")
    .slice(1)
    .map((line) => line.split("│")[1] ?? "")
    .filter((line) => line.trim() !== "" && !line.includes("─"))
    .map((row) => row.replace(/\s{2,}[!·✓⋯].*$/, "").trimEnd());
/** The rows on screen, trimmed, with no cursor marker. */
const labels = (p: Picker) => shown(p).map((row) => row.slice(1).trim());
const cursorOn = (p: Picker, label: string, ms?: number) =>
  until(() => shown(p).some((row) => row.startsWith("▌") && row.slice(1).trim() === label), ms);
/** The title of the session pane, from its top border; empty when it has none. */
const title = (p: Picker) => p.screen().split("\n")[0]!.match(/^┌─ (.*?) ─+┐$/)?.[1] ?? "";
/** The picker's last line. */
const footer = (p: Picker) => p.screen().trimEnd().split("\n").at(-1) ?? "";

/** The rows of the destination step on the server below, as `shown` gives them, without the cursor. */
const STEP = ["   no context", " ▾ Atreides", "   ▾ Arrakis", " ▾ Harkonnen"];
const withCursor = (index: number) => STEP.map((row, i) => (i === index ? `▌${row.slice(1)}` : row));

describe.skipIf(!hasTmux)("m on a session opens the destination step", () => {
  const server = startServer("tms-picker-move");
  const tms = cli(server);
  const pickers: Picker[] = [];
  const members = [
    ["impl-quotas", "Atreides / Arrakis"],
    ["harvest-ops", "Atreides / Arrakis"],
    ["caladan-docs", "Atreides"],
    ["feyd", "Harkonnen"],
  ] as const;

  /** The picker, from "scratch" in no context, with the contexts view in `scope` and every heading folded. */
  const open = async (scope: string[]) => {
    const db = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      remember(db, { scope });
    } finally {
      db.close();
    }
    const p = picker(tms, server, { session: "scratch", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    const first = scope.length ? "caladan-docs" : "▸ Atreides (3)";
    expect(await until(() => labels(p)[0] === first, 5000)).toBe(true);
    return p;
  };
  /** Opens and closes the key overview: once it has closed, every key pressed before it has been read. */
  const settle = async (p: Picker) => {
    p.press("?");
    expect(await p.shows("┌─ keys ")).toBe(true);
    p.press("?");
    expect(await until(() => !p.screen().includes("┌─ keys "))).toBe(true);
  };
  /** Moves the cursor down to the row `label`, from the first row. */
  const goTo = async (p: Picker, label: string) => {
    p.press("Home");
    for (let i = 0; i < 12 && !(await cursorOn(p, label, 300)); i++) p.press("Down");
    expect(await cursorOn(p, label)).toBe(true);
  };

  beforeAll(async () => {
    for (const name of [...members.map(([name]) => name), "scratch"]) server.tmux("new-session", "-d", "-s", name, "cat");
    for (const [name, path] of members) expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
  });

  afterAll(() => {
    for (const p of pickers) p.close();
    server.kill();
  });

  test("Scenario: The step lists contexts outside a narrowed scope", async () => {
    // Narrowed to "Atreides", with the heading "Arrakis" folded.
    const p = await open(["Atreides"]);
    expect(title(p)).toBe("Atreides");
    expect(shown(p)).toEqual(["▌  caladan-docs", " ▸ Arrakis (2)"]);
    expect(footer(p)).toContain("m move");

    p.press("m");
    // The title names the session, and the rows are every context, whatever the scope and the folds:
    // "Arrakis" one level in under "Atreides", no counts, and no session among them.
    expect(await until(() => title(p) === "move caladan-docs to")).toBe(true);
    expect(shown(p)).toEqual(withCursor(1));
    expect(footer(p)).toBe(" enter move · / filter · esc cancel");
  }, 30_000);

  test("the cursor starts on where the session is and moves over the rows; other keys do nothing", async () => {
    const p = await open([]);
    // "scratch" is in no context: the cursor starts on "no context".
    await goTo(p, "scratch (current)");
    p.press("m");
    expect(await until(() => title(p) === "move scratch to")).toBe(true);
    expect(shown(p)).toEqual(withCursor(0));

    p.press("j", "j");
    expect(await until(() => shown(p)[2]!.startsWith("▌"))).toBe(true);
    p.press("G");
    expect(await until(() => shown(p)[3]!.startsWith("▌"))).toBe(true);
    // Past the last row, the cursor stays on it.
    p.press("j", "k");
    expect(await until(() => shown(p)[2]!.startsWith("▌"))).toBe(true);
    p.press("g", "g");
    expect(await until(() => shown(p)[0]!.startsWith("▌"))).toBe(true);

    // Keys with no meaning in the step leave it as it is.
    p.press("Down");
    expect(await until(() => shown(p)[1]!.startsWith("▌"))).toBe(true);
    const before = p.screen();
    p.press("?", "m", "r", "x", "n", "l", "h", "L", "C-t", "p");
    p.press("Down");
    expect(await until(() => shown(p)[2]!.startsWith("▌"))).toBe(true);
    p.press("Up");
    expect(await until(() => shown(p)[1]!.startsWith("▌"))).toBe(true);
    expect(p.screen()).toBe(before);
    expect((await tms("context", "list")).stdout).not.toContain("scratch");
  }, 30_000);

  test("Scenario: m does nothing in the sessions view", async () => {
    const p = await open([]);
    // In the sessions view, on a session.
    p.press("C-t");
    expect(await until(() => title(p).startsWith("all sessions"))).toBe(true);
    const inSessions = p.screen();
    expect(inSessions).not.toContain("m move");
    p.press("m");
    await settle(p);
    expect(p.screen()).toBe(inSessions);
  }, 30_000);

  test("the key of the step can be changed", async () => {
    await Bun.write(tms.configPath, JSON.stringify({ keys: { move: ["M"] } }));
    try {
      const p = await open(["Atreides"]);
      expect(footer(p)).toContain("M move");
      const before = p.screen();
      p.press("m");
      await settle(p);
      expect(p.screen()).toBe(before);
      p.press("M");
      expect(await until(() => title(p) === "move caladan-docs to")).toBe(true);
    } finally {
      await Bun.write(tms.configPath, "{}\n");
    }
  }, 30_000);

  test("Scenario: I back out of a mistaken move", async () => {
    const listed = (await tms("context", "list")).stdout;
    expect(listed).toContain("Arrakis");

    // Unfold down to "Arrakis", fold it again, and narrow the scope to "Atreides".
    const p = await open([]);
    await goTo(p, "▸ Atreides (3)");
    p.press("l");
    expect(await until(() => labels(p).includes("▸ Arrakis (2)"))).toBe(true);
    await goTo(p, "▸ Arrakis (2)");
    p.press("l");
    expect(await cursorOn(p, "▾ Arrakis")).toBe(true);
    p.press("h");
    expect(await cursorOn(p, "▸ Arrakis (2)")).toBe(true);
    p.press("L");
    expect(await until(() => title(p) === "Atreides / Arrakis")).toBe(true);
    p.press("H");
    expect(await until(() => title(p) === "Atreides")).toBe(true);
    const narrowed = ["   caladan-docs", "▌▸ Arrakis (2)"];
    expect(shown(p)).toEqual(narrowed);

    // A query left in place: it keeps the one session.
    p.press("/", "docs");
    expect(await p.shows("/docs")).toBe(true);
    p.press("Escape");
    expect(await p.shows("/docs · esc clears")).toBe(true);
    expect(await cursorOn(p, "caladan-docs")).toBe(true);
    expect(shown(p)).toEqual(["▌  caladan-docs"]);
    const before = p.screen();

    // m: the step, with every context and a filter of its own. esc: the contexts view as it was.
    p.press("m");
    expect(await until(() => title(p) === "move caladan-docs to")).toBe(true);
    expect(shown(p)).toEqual(withCursor(1));
    p.press("j");
    expect(await until(() => shown(p)[2]!.startsWith("▌"))).toBe(true);
    p.press("Escape");
    expect(await until(() => title(p) === "Atreides")).toBe(true);
    expect(p.screen()).toBe(before);
    expect(footer(p)).toContain("/docs · esc clears");

    // The query cleared: the scope and the folds are what they were.
    p.press("Escape");
    expect(await until(() => !p.screen().includes("esc clears"))).toBe(true);
    expect(title(p)).toBe("Atreides");
    expect(labels(p)).toEqual(["caladan-docs", "▸ Arrakis (2)"]);

    // Nothing has moved.
    expect((await tms("context", "list")).stdout).toBe(listed);
  }, 30_000);
});

describe.skipIf(!hasTmux)("enter in the destination step moves the session", () => {
  const server = startServer("tms-picker-enter");
  const tms = cli(server);
  const pickers: Picker[] = [];
  const members = [
    ["impl-quotas", "Atreides / Arrakis"],
    ["harvest-ops", "Atreides / Arrakis"],
    ["caladan-docs", "Atreides / Caladan"],
    ["feyd", "Harkonnen"],
  ] as const;
  /** The rows of the destination step on this server, as `shown` gives them, with the cursor on `index`. */
  const step = (index: number) =>
    ["   no context", " ▾ Atreides", "   ▾ Arrakis", "   ▾ Caladan", " ▾ Harkonnen"].map((row, i) =>
      i === index ? `▌${row.slice(1)}` : row,
    );

  const inStore = <T>(use: (db: ReturnType<typeof openStore>) => T): T => {
    const db = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      return use(db);
    } finally {
      db.close();
    }
  };
  /** The scope the store remembers. */
  const rememberedScope = () => inStore((db) => readRemembered(db).scope);
  const listed = async () => (await tms("context", "list")).stdout;
  /** What `tms context list` prints after `reset`, and with "impl-quotas" moved to "Harkonnen". */
  const START = ["Atreides", "  Arrakis", "    - harvest-ops", "    - impl-quotas", "  Caladan", "    - caladan-docs", "Harkonnen", "  - feyd", ""].join("\n");
  const MOVED = ["Atreides", "  Arrakis", "    - harvest-ops", "  Caladan", "    - caladan-docs", "Harkonnen", "  - feyd", "  - impl-quotas", ""].join("\n");

  /** Every session alive and where `members` says, with "scratch" in no context. */
  const reset = async () => {
    for (const name of [...members.map(([name]) => name), "scratch"]) {
      if (server.run("has-session", "-t", `=${name}`).exitCode !== 0) server.tmux("new-session", "-d", "-s", name, "cat");
    }
    for (const [name, path] of members) expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
    expect((await tms("context", "release", "--session", "scratch")).exitCode).toBe(0);
  };
  /** The picker, from "feyd" under "Harkonnen", with the contexts view in `scope` and `first` as its first row. */
  const open = async (scope: string[], first: string) => {
    inStore((db) => remember(db, { scope }));
    const p = picker(tms, server, { session: "feyd", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await until(() => labels(p)[0] === first, 5000)).toBe(true);
    return p;
  };
  /** Moves the cursor down to the row `label`, from the first row. */
  const goTo = async (p: Picker, label: string) => {
    p.press("Home");
    for (let i = 0; i < 12 && !(await cursorOn(p, label, 300)); i++) p.press("Down");
    expect(await cursorOn(p, label)).toBe(true);
  };
  /** Unfolds the heading `folded`, which then reads `unfolded`. */
  const unfold = async (p: Picker, folded: string, unfolded: string) => {
    await goTo(p, folded);
    p.press("l");
    expect(await cursorOn(p, unfolded)).toBe(true);
  };
  /** Opens the destination step for the session on the row `label`. */
  const stepFor = async (p: Picker, label: string, name = label) => {
    await goTo(p, label);
    p.press("m");
    expect(await until(() => title(p) === `move ${name} to`)).toBe(true);
  };

  beforeAll(reset);

  afterAll(() => {
    for (const p of pickers) p.close();
    server.kill();
  });

  test("Scenario: I move the session under the cursor into another context", async () => {
    await reset();
    const p = await open([], "▸ Atreides (3)");
    await unfold(p, "▸ Atreides (3)", "▾ Atreides");
    await unfold(p, "▸ Arrakis (2)", "▾ Arrakis");
    await stepFor(p, "impl-quotas");
    // Only contexts, all unfolded, and a row "no context"; the cursor on where the session is.
    expect(shown(p)).toEqual(step(2));
    expect(footer(p)).toBe(" enter move · / filter · esc cancel");

    p.press("G");
    expect(await until(() => shown(p)[4]!.startsWith("▌"))).toBe(true);
    p.press("Enter");
    // Back in the contexts view, with the session under "Harkonnen" and the cursor on it.
    expect(await cursorOn(p, "impl-quotas")).toBe(true);
    expect(title(p)).toBe("");
    expect(labels(p)).toEqual([
      "▾ Atreides",
      "▾ Arrakis",
      "harvest-ops",
      "▸ Caladan (1)",
      "▾ Harkonnen",
      "feyd (current)",
      "impl-quotas",
      "scratch",
    ]);
    expect(footer(p)).toContain("enter switch");

    expect(await listed()).toBe(MOVED);
  }, 30_000);

  test("Scenario: I release the session under the cursor", async () => {
    await reset();
    expect((await tms("context", "adopt", "Atreides", "--session", "scratch")).exitCode).toBe(0);
    expect(await listed()).toContain("scratch");
    const p = await open([], "▸ Atreides (4)");
    await unfold(p, "▸ Atreides (4)", "▾ Atreides");
    await stepFor(p, "scratch");
    expect(shown(p)).toEqual(step(1));

    p.press("k");
    expect(await until(() => shown(p)[0]!.startsWith("▌"))).toBe(true);
    p.press("Enter");
    // Among the sessions in no context, after every heading, with the cursor on it.
    expect(await until(() => title(p) === "" && labels(p).at(-1) === "scratch")).toBe(true);
    expect(await cursorOn(p, "scratch")).toBe(true);
    expect(labels(p)).toEqual(["▾ Atreides", "▸ Arrakis (2)", "▸ Caladan (1)", "▾ Harkonnen", "feyd (current)", "scratch"]);
    expect(await listed()).toBe(START);
  }, 30_000);

  test("Scenario: A move out of the scope resets it and is remembered", async () => {
    await reset();
    const p = await open(["Atreides"], "▸ Arrakis (2)");
    expect(title(p)).toBe("Atreides");
    await unfold(p, "▸ Arrakis (2)", "▾ Arrakis");
    await stepFor(p, "impl-quotas");
    expect(shown(p)).toEqual(step(2));

    p.press("j", "j");
    expect(await until(() => shown(p)[4]!.startsWith("▌"))).toBe(true);
    p.press("Enter");
    expect(await cursorOn(p, "impl-quotas")).toBe(true);
    // The title names no scope. "Harkonnen" is unfolded; "Atreides", which was the scope, was never unfolded.
    expect(title(p)).toBe("");
    expect(labels(p)).toEqual(["▸ Atreides (2)", "▾ Harkonnen", "feyd (current)", "impl-quotas", "scratch"]);
    expect(await until(() => rememberedScope().length === 0)).toBe(true);
    expect(await listed()).toBe(MOVED);
  }, 30_000);

  test("Scenario: A move inside the scope keeps it", async () => {
    await reset();
    const p = await open(["Atreides"], "▸ Arrakis (2)");
    await unfold(p, "▸ Arrakis (2)", "▾ Arrakis");
    await stepFor(p, "harvest-ops");

    p.press("j");
    expect(await until(() => shown(p)[3]!.startsWith("▌"))).toBe(true);
    p.press("Enter");
    expect(await cursorOn(p, "harvest-ops")).toBe(true);
    expect(title(p)).toBe("Atreides");
    // "Arrakis" stays unfolded, and "Caladan" is unfolded for the session.
    expect(labels(p)).toEqual(["▾ Arrakis", "impl-quotas", "▾ Caladan", "caladan-docs", "harvest-ops"]);
    expect(rememberedScope()).toEqual(["Atreides"]);
  }, 30_000);

  test("a move that archives the context of the scope leaves the view at its fallback and what is remembered untouched", async () => {
    await reset();
    // "impl-quotas" is the last member of "Arrakis".
    expect((await tms("context", "adopt", "Harkonnen", "--session", "harvest-ops")).exitCode).toBe(0);
    const p = await open(["Atreides", "Arrakis"], "impl-quotas");
    expect(title(p)).toBe("Atreides / Arrakis");
    await stepFor(p, "impl-quotas");

    p.press("j");
    expect(await until(() => shown(p)[3]!.startsWith("▌"))).toBe(true);
    p.press("Enter");
    // "Arrakis" is archived, so the scope falls back to "Atreides", which holds the destination.
    expect(await until(() => title(p) === "Atreides")).toBe(true);
    expect(await cursorOn(p, "impl-quotas")).toBe(true);
    expect(labels(p)).toEqual(["▾ Caladan", "caladan-docs", "impl-quotas"]);
    expect(rememberedScope()).toEqual(["Atreides", "Arrakis"]);
  }, 30_000);

  test("Scenario: A query left in the contexts view is cleared by a completed move", async () => {
    await reset();
    const p = await open([], "▸ Atreides (3)");
    p.press("/", "quotas");
    expect(await p.shows("/quotas")).toBe(true);
    p.press("Escape");
    expect(await p.shows("/quotas · esc clears")).toBe(true);
    expect(await cursorOn(p, "impl-quotas")).toBe(true);

    p.press("m");
    expect(await until(() => title(p) === "move impl-quotas to")).toBe(true);
    p.press("G");
    expect(await until(() => shown(p)[4]!.startsWith("▌"))).toBe(true);
    p.press("Enter");
    expect(await until(() => title(p) === "" && !footer(p).includes("quotas"))).toBe(true);
    expect(await cursorOn(p, "impl-quotas")).toBe(true);
    expect(footer(p)).not.toContain("esc clears");
    // The folds are what they were before the query, with the way to the destination unfolded.
    expect(labels(p)).toEqual(["▸ Atreides (2)", "▾ Harkonnen", "feyd (current)", "impl-quotas", "scratch"]);
  }, 30_000);

  test("Scenario: A move that fails changes nothing and says why", async () => {
    await reset();
    const before = await listed();
    const p = await open([], "▸ Atreides (3)");
    const view = labels(p);
    await stepFor(p, "scratch");
    expect(shown(p)).toEqual(step(0));

    server.tmux("kill-session", "-t", "=scratch");
    p.press("Enter");
    expect(await until(() => footer(p).includes('no session "scratch"'))).toBe(true);
    // The contexts view, as it was but for the session that ended.
    expect(title(p)).toBe("");
    expect(await until(() => !labels(p).includes("scratch"))).toBe(true);
    expect(labels(p)).toEqual(view.filter((label) => label !== "scratch"));
    expect(await listed()).toBe(before);
  }, 30_000);

  test("Scenario: The destination is outside the scope on screen", async () => {
    await reset();
    const p = await open(["Atreides"], "▸ Arrakis (2)");
    expect(title(p)).toBe("Atreides");
    await unfold(p, "▸ Arrakis (2)", "▾ Arrakis");
    await stepFor(p, "impl-quotas");

    // The headings filtered to the one that matches, with the cursor on it.
    p.press("/", "Harkonnen");
    expect(await until(() => footer(p).startsWith(" /Harkonnen"))).toBe(true);
    expect(await until(() => shown(p).length === 1)).toBe(true);
    expect(shown(p)).toEqual(["▌▾ Harkonnen"]);
    p.press("Enter");
    expect(await cursorOn(p, "impl-quotas")).toBe(true);
    // The title names no scope, and the way to the session is unfolded.
    expect(title(p)).toBe("");
    expect(labels(p)).toEqual(["▸ Atreides (2)", "▾ Harkonnen", "feyd (current)", "impl-quotas", "scratch"]);
    expect(footer(p)).not.toContain("Harkonnen");
    expect(await until(() => rememberedScope().length === 0)).toBe(true);
    expect(await listed()).toBe(MOVED);
  }, 30_000);

  test("Scenario: Esc leaves the step one layer at a time", async () => {
    await reset();
    const p = await open([], "▸ Atreides (3)");
    // A query left in the contexts view.
    p.press("/", "quotas");
    expect(await p.shows("/quotas")).toBe(true);
    p.press("Escape");
    expect(await p.shows("/quotas · esc clears")).toBe(true);
    expect(await cursorOn(p, "impl-quotas")).toBe(true);
    const view = p.screen();

    // The step's filter starts empty, whatever the view's query.
    p.press("m");
    expect(await until(() => title(p) === "move impl-quotas to")).toBe(true);
    expect(shown(p)).toEqual(step(2));
    expect(footer(p)).toBe(" enter move · / filter · esc cancel");
    p.press("/", "hark");
    expect(await until(() => footer(p).startsWith(" /hark"))).toBe(true);
    expect(footer(p)).toContain("esc done");
    expect(await until(() => shown(p).length === 1)).toBe(true);
    expect(shown(p)).toEqual(["▌▾ Harkonnen"]);

    // First the input closes, with the filter kept.
    p.press("Escape");
    expect(await until(() => footer(p).startsWith(" /hark · esc clears"))).toBe(true);
    expect(shown(p)).toEqual(["▌▾ Harkonnen"]);
    expect(title(p)).toBe("move impl-quotas to");

    // Then all rows are back, with the cursor on the row it started on.
    p.press("Escape");
    expect(await until(() => shown(p).length === 5)).toBe(true);
    expect(shown(p)).toEqual(step(2));
    expect(footer(p)).toBe(" enter move · / filter · esc cancel");

    // Then the contexts view, with its own query as it was.
    p.press("Escape");
    expect(await until(() => title(p) === "")).toBe(true);
    expect(p.screen()).toBe(view);
    expect(footer(p)).toContain("/quotas · esc clears");

    // Nothing has moved.
    expect(await listed()).toBe(START);
  }, 30_000);

  test("in the input the cursor is on the first row that matches, and a filter that keeps nothing leaves enter nothing to do", async () => {
    await reset();
    const p = await open([], "▸ Atreides (3)");
    await stepFor(p, "scratch");
    expect(shown(p)).toEqual(step(0));

    // "cal" keeps "Caladan" and "Atreides" above it; the cursor is on the one that matches.
    p.press("/", "cal");
    expect(await until(() => shown(p).length === 2)).toBe(true);
    expect(shown(p)).toEqual([" ▾ Atreides", "▌  ▾ Caladan"]);
    // ^p and ^n move over the rows that are kept. The view key does nothing in the input.
    p.press("C-p");
    expect(await until(() => shown(p)[0]!.startsWith("▌"))).toBe(true);
    p.press("C-t", "C-n");
    expect(await until(() => shown(p)[1]!.startsWith("▌"))).toBe(true);
    expect(title(p)).toBe("move scratch to");
    expect(footer(p)).toStartWith(" /cal");

    p.press("C-u", "zzz");
    expect(await until(() => footer(p).startsWith(" /zzz"))).toBe(true);
    expect(await until(() => shown(p).join() === "  no match")).toBe(true);
    p.press("Enter");
    // The step is still open once the keys after enter have been read.
    p.press("C-u", "no");
    expect(await until(() => shown(p).join() === "▌  no context")).toBe(true);
    expect(title(p)).toBe("move scratch to");
    expect(await listed()).toBe(START);

    // A filter left in place: the movement keys and enter work on the rows it keeps.
    p.press("C-u", "a");
    expect(await until(() => shown(p).length === 4)).toBe(true);
    expect(shown(p)).toEqual(["▌▾ Atreides", "   ▾ Arrakis", "   ▾ Caladan", " ▾ Harkonnen"]);
    p.press("Escape");
    expect(await until(() => footer(p).startsWith(" /a · esc clears"))).toBe(true);
    p.press("G");
    expect(await until(() => shown(p)[3]!.startsWith("▌"))).toBe(true);
    p.press("Enter");
    expect(await cursorOn(p, "scratch")).toBe(true);
    expect(title(p)).toBe("");
    expect(await listed()).toContain("Harkonnen\n  - feyd\n  - scratch\n");
  }, 30_000);

  test("a filter starts the window of the rows anew, so the headings above a match are on screen", async () => {
    await reset();
    inStore((db) => remember(db, { scope: ["Harkonnen"] }));
    // Four rows fit: the step opens scrolled down to "Harkonnen", the last of its five.
    const p = picker(tms, server, { session: "feyd", width: 200, height: 7 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await cursorOn(p, "feyd (current)", 5000)).toBe(true);
    p.press("m");
    expect(await until(() => title(p) === "move feyd to")).toBe(true);
    expect(shown(p)).toEqual(step(4).slice(2));

    p.press("/", "cal");
    expect(await until(() => shown(p).some((row) => row.includes("Caladan")) && !shown(p).some((row) => row.includes("Harkonnen")))).toBe(true);
    expect(shown(p)).toEqual([" ▾ Atreides", "▌  ▾ Caladan"]);
    p.close();

    // A match three headings in, with its row the last that fits: every heading above it is drawn.
    expect((await tms("context", "adopt", "Atreides / Arrakis / Sietch / Tabr", "--session", "scratch")).exitCode).toBe(0);
    const deep = picker(tms, server, { session: "feyd", width: 200, height: 7 });
    pickers.push(deep);
    expect(await showsContextsView(deep, 5000)).toBe(true);
    expect(await cursorOn(deep, "feyd (current)", 5000)).toBe(true);
    deep.press("m");
    expect(await until(() => title(deep) === "move feyd to")).toBe(true);
    deep.press("/", "tabr");
    expect(await until(() => shown(deep).some((row) => row.startsWith("▌") && row.includes("Tabr")))).toBe(true);
    expect(shown(deep)).toEqual([" ▾ Atreides", "   ▾ Arrakis", "     ▾ Sietch", "▌      ▾ Tabr"]);
  }, 30_000);
});

describe.skipIf(!hasTmux)("m on a heading opens the destination step for a context", () => {
  const server = startServer("tms-picker-move-context");
  const tms = cli(server);
  const pickers: Picker[] = [];
  const members = [
    ["impl-quotas", "Atreides / Arrakis / Spice quotas"],
    ["caladan-docs", "Atreides / Caladan"],
    ["stilgar", "Fremen"],
  ] as const;
  /** The rows of the step for moving "Atreides / Arrakis", as `shown` gives them, with the cursor on `index`. */
  const step = (index: number) =>
    ["   top level", " ▾ Atreides", "   ▾ Caladan", " ▾ Fremen"].map((row, i) => (i === index ? `▌${row.slice(1)}` : row));

  /** The picker, from "scratch" in no context, with the contexts view in `scope` and `first` as its first row. */
  const open = async (scope: string[], first: string) => {
    const db = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      remember(db, { scope });
    } finally {
      db.close();
    }
    const p = picker(tms, server, { session: "scratch", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await until(() => labels(p)[0] === first, 5000)).toBe(true);
    return p;
  };
  /** Moves the cursor down to the row `label`, from the first row. */
  const goTo = async (p: Picker, label: string) => {
    p.press("Home");
    for (let i = 0; i < 12 && !(await cursorOn(p, label, 300)); i++) p.press("Down");
    expect(await cursorOn(p, label)).toBe(true);
  };

  beforeAll(async () => {
    for (const name of [...members.map(([name]) => name), "scratch"]) server.tmux("new-session", "-d", "-s", name, "cat");
    for (const [name, path] of members) expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
  });

  afterAll(() => {
    for (const p of pickers) p.close();
    server.kill();
  });

  test("Scenario: m on a heading opens the step whatever the scope", async () => {
    const p = await open(["Atreides"], "▸ Arrakis (1)");
    expect(title(p)).toBe("Atreides");
    expect(await cursorOn(p, "▸ Arrakis (1)")).toBe(true);

    p.press("m");
    // Every context whatever the scope, without "Arrakis" and "Spice quotas" inside it, and the cursor
    // on where "Arrakis" is now.
    expect(await until(() => title(p) === "move Arrakis to")).toBe(true);
    expect(shown(p)).toEqual(step(1));
    expect(footer(p)).toBe(" enter move · / filter · esc cancel");

    // The step's filter finds "top level" and leaves the contexts inside "Arrakis" out.
    p.press("/", "top");
    expect(await until(() => shown(p).length === 1)).toBe(true);
    expect(shown(p)).toEqual(["▌  top level"]);
    p.press("C-u", "quotas");
    expect(await until(() => shown(p).join() === "  no match")).toBe(true);
  }, 30_000);

  test("for a context with a title, the pane's title names the title", async () => {
    expect((await tms("context", "title", "Fremen", "Sietch folk")).exitCode).toBe(0);
    try {
      const p = await open([], "▸ Atreides (2)");
      await goTo(p, "▸ Sietch folk · Fremen (1)");
      p.press("m");
      expect(await until(() => title(p) === "move Sietch folk to")).toBe(true);
      // A top-level context starts on "top level", and is no row of its own.
      expect(shown(p)).toEqual(["▌  top level", " ▾ Atreides", "   ▾ Arrakis", "     ▾ Spice quotas", "   ▾ Caladan"]);
    } finally {
      expect((await tms("context", "title", "Fremen", "")).exitCode).toBe(0);
    }
  }, 30_000);

  test("Scenario: Esc and enter change nothing", async () => {
    const listed = (await tms("context", "list")).stdout;
    const p = await open([], "▸ Atreides (2)");
    // "Atreides" unfolded, with "Arrakis" and "Caladan" folded inside it.
    await goTo(p, "▸ Atreides (2)");
    p.press("l");
    expect(await cursorOn(p, "▾ Atreides")).toBe(true);
    expect(labels(p)).toContain("▸ Caladan (1)");
    // A query left in place, and the cursor on the heading "Arrakis" among its matches.
    p.press("/", "arrakis");
    expect(await p.shows("/arrakis")).toBe(true);
    p.press("Escape");
    expect(await p.shows("/arrakis · esc clears")).toBe(true);
    await goTo(p, "▾ Arrakis");
    const before = p.screen();

    p.press("m");
    expect(await until(() => title(p) === "move Arrakis to")).toBe(true);
    expect(shown(p)).toEqual(step(1));
    p.press("/", "fre");
    expect(await until(() => shown(p).join() === "▌▾ Fremen")).toBe(true);

    // Esc closes the input and keeps the filter, then clears the filter, and then gives back the
    // contexts view as it was.
    p.press("Escape");
    expect(await until(() => footer(p).startsWith(" /fre · esc clears"))).toBe(true);
    expect(title(p)).toBe("move Arrakis to");
    expect(shown(p)).toEqual(["▌▾ Fremen"]);
    p.press("Escape");
    expect(await until(() => shown(p).length === 4)).toBe(true);
    expect(shown(p)).toEqual(step(1));
    p.press("Escape");
    expect(await until(() => title(p) === "")).toBe(true);
    expect(await until(() => p.screen() === before)).toBe(true);
    expect(footer(p)).toContain("/arrakis · esc clears");

    // Enter on the row the cursor starts on, where "Arrakis" is now, gives the view back the same way.
    p.press("m");
    expect(await until(() => title(p) === "move Arrakis to")).toBe(true);
    expect(shown(p)).toEqual(step(1));
    p.press("Enter");
    expect(await until(() => title(p) === "")).toBe(true);
    expect(await until(() => p.screen() === before)).toBe(true);

    // With the query cleared, the folds are what they were.
    p.press("Escape");
    expect(await until(() => !p.screen().includes("esc clears"))).toBe(true);
    expect(labels(p)).toEqual(["▾ Atreides", "▸ Arrakis (1)", "▸ Caladan (1)", "▸ Fremen (1)", "scratch (current)"]);

    // Nothing has moved.
    expect((await tms("context", "list")).stdout).toBe(listed);
  }, 30_000);
});

describe.skipIf(!hasTmux)("enter in the destination step moves the context", () => {
  const server = startServer("tms-picker-enter-context");
  const pickers: Picker[] = [];
  const members = [
    ["impl-quotas", "Atreides / Arrakis / Spice quotas"],
    ["harvest-ops", "Atreides / Arrakis"],
    ["caladan-docs", "Atreides / Caladan"],
    ["stilgar", "Fremen"],
  ] as const;
  /** What `tms context list` prints for `members`. */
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

  /** `tms` with a store of its own, holding `members`, with "scratch" in no context. */
  const fresh = async () => {
    const tms = cli(server);
    for (const [name, path] of members) expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
    expect((await tms("context", "list")).stdout).toBe(START);
    return tms;
  };
  const inStore = <T>(tms: Cli, use: (db: ReturnType<typeof openStore>) => T): T => {
    const db = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      return use(db);
    } finally {
      db.close();
    }
  };
  /** The picker, from "scratch", with the contexts view in `scope` and `first` as its first row. */
  const open = async (tms: Cli, scope: string[], first: string) => {
    inStore(tms, (db) => remember(db, { scope }));
    const p = picker(tms, server, { session: "scratch", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await until(() => labels(p)[0] === first, 5000)).toBe(true);
    return p;
  };
  /** Moves the cursor down to the row `label`, from the first row. */
  const goTo = async (p: Picker, label: string) => {
    p.press("Home");
    for (let i = 0; i < 12 && !(await cursorOn(p, label, 300)); i++) p.press("Down");
    expect(await cursorOn(p, label)).toBe(true);
  };
  /** Moves the cursor of the destination step to the row `row`, as `shown` gives it without the cursor. */
  const stepTo = async (p: Picker, row: string) => {
    const at = () => shown(p).findIndex((line) => line.startsWith("▌"));
    p.press("g", "g");
    expect(await until(() => at() === 0)).toBe(true);
    for (let i = 0; i < 12 && shown(p)[at()] !== `▌${row.slice(1)}`; i++) {
      const from = at();
      p.press("j");
      expect(await until(() => at() === from + 1)).toBe(true);
    }
    expect(shown(p)[at()]).toBe(`▌${row.slice(1)}`);
  };

  beforeAll(() => {
    for (const name of [...members.map(([name]) => name), "scratch"]) server.tmux("new-session", "-d", "-s", name, "cat");
  });

  afterAll(() => {
    for (const p of pickers) p.close();
    server.kill();
  });

  test("Scenario: I move a context under another", async () => {
    const tms = await fresh();
    expect((await tms("context", "title", "Atreides / Arrakis", "Desert planet")).exitCode).toBe(0);
    const p = await open(tms, [], "▸ Atreides (3)");
    await goTo(p, "▸ Atreides (3)");
    p.press("l");
    expect(await cursorOn(p, "▾ Atreides")).toBe(true);
    // "Arrakis" unfolded, with "Spice quotas" inside it folded.
    await goTo(p, "▸ Desert planet · Arrakis (2)");
    p.press("l");
    expect(await cursorOn(p, "▾ Desert planet · Arrakis")).toBe(true);
    expect(labels(p)).toContain("▸ Spice quotas (1)");

    p.press("m");
    expect(await until(() => title(p) === "move Desert planet to")).toBe(true);
    // The contexts and "top level", without "Arrakis" and "Spice quotas" inside it.
    expect(shown(p)).toEqual(["   top level", "▌▾ Atreides", "   ▾ Caladan", " ▾ Fremen"]);
    await stepTo(p, " ▾ Fremen");
    p.press("Enter");

    // "Arrakis" is under "Fremen", unfolded as it was, with its session and "Spice quotas" folded inside it.
    expect(await cursorOn(p, "▾ Desert planet · Arrakis")).toBe(true);
    expect(title(p)).toBe("");
    expect(labels(p)).toEqual([
      "▾ Atreides",
      "▸ Caladan (1)",
      "▾ Fremen",
      "stilgar",
      "▾ Desert planet · Arrakis",
      "harvest-ops",
      "▸ Spice quotas (1)",
      "scratch (current)",
    ]);
    expect(footer(p)).toContain("enter switch");
    expect((await tms("context", "list")).stdout).toBe(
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
  }, 30_000);

  test("Scenario: A move out of the scope resets it and is remembered", async () => {
    const tms = await fresh();
    const p = await open(tms, ["Atreides"], "▸ Arrakis (2)");
    expect(title(p)).toBe("Atreides");
    await goTo(p, "▸ Arrakis (2)");
    p.press("m");
    expect(await until(() => title(p) === "move Arrakis to")).toBe(true);
    await stepTo(p, "   top level");
    p.press("Enter");

    // The title names no scope, and the cursor is on the top-level heading "Arrakis".
    expect(await cursorOn(p, "▸ Arrakis (2)")).toBe(true);
    expect(title(p)).toBe("");
    expect(labels(p)).toEqual(["▸ Arrakis (2)", "▸ Atreides (1)", "▸ Fremen (1)", "scratch (current)"]);
    expect(await until(() => inStore(tms, (db) => readRemembered(db).scope).length === 0)).toBe(true);
  }, 30_000);

  test("Scenario: A move inside the scope keeps it", async () => {
    const tms = await fresh();
    const p = await open(tms, ["Atreides"], "▸ Arrakis (2)");
    await goTo(p, "▸ Arrakis (2)");
    p.press("m");
    expect(await until(() => title(p) === "move Arrakis to")).toBe(true);
    await stepTo(p, "   ▾ Caladan");
    p.press("Enter");

    // Still narrowed to "Atreides", with "Caladan" unfolded and the cursor on "Arrakis" under it.
    expect(await cursorOn(p, "▸ Arrakis (2)")).toBe(true);
    expect(title(p)).toBe("Atreides");
    expect(labels(p)).toEqual(["▾ Caladan", "caladan-docs", "▸ Arrakis (2)"]);
    expect(inStore(tms, (db) => readRemembered(db).scope)).toEqual(["Atreides"]);
    expect((await tms("context", "list")).stdout).toContain("  Caladan\n    - caladan-docs\n    Arrakis\n");
  }, 30_000);

  test("Scenario: A query left in the contexts view is cleared by a completed move", async () => {
    const tms = await fresh();
    const p = await open(tms, [], "▸ Atreides (3)");
    p.press("/", "arrakis");
    expect(await p.shows("/arrakis")).toBe(true);
    p.press("Escape");
    expect(await p.shows("/arrakis · esc clears")).toBe(true);
    await goTo(p, "▾ Arrakis");

    p.press("m");
    expect(await until(() => title(p) === "move Arrakis to")).toBe(true);
    await stepTo(p, " ▾ Fremen");
    p.press("Enter");
    expect(await until(() => title(p) === "" && !footer(p).includes("arrakis"))).toBe(true);
    expect(footer(p)).not.toContain("esc clears");
    expect(await cursorOn(p, "▸ Arrakis (2)")).toBe(true);
    // The folds are what they were before the query, with the way to the destination unfolded.
    expect(labels(p)).toEqual(["▸ Atreides (1)", "▾ Fremen", "stilgar", "▸ Arrakis (2)", "scratch (current)"]);
  }, 30_000);

  test("Scenario: A scope that was the moved context resets", async () => {
    const tms = await fresh();
    const p = await open(tms, ["Atreides", "Arrakis"], "harvest-ops");
    expect(title(p)).toBe("Atreides / Arrakis");
    // A query that finds nothing inside "Arrakis" shows its matches from all contexts.
    p.press("/", "atreides");
    expect(await p.shows("/atreides")).toBe(true);
    p.press("Escape");
    expect(await p.shows("/atreides · esc clears")).toBe(true);
    expect(await p.shows("no match in Arrakis")).toBe(true);
    await goTo(p, "▾ Atreides");

    p.press("m");
    expect(await until(() => title(p) === "move Atreides to")).toBe(true);
    await stepTo(p, " ▾ Fremen");
    p.press("Enter");

    expect(await until(() => title(p) === "" && !footer(p).includes("atreides"))).toBe(true);
    expect(await cursorOn(p, "▸ Atreides (3)")).toBe(true);
    expect(labels(p)).toEqual(["▾ Fremen", "stilgar", "▸ Atreides (3)", "scratch (current)"]);
    expect(await until(() => inStore(tms, (db) => readRemembered(db).scope).length === 0)).toBe(true);
    expect((await tms("context", "list")).stdout).toStartWith("Fremen\n  - stilgar\n  Atreides\n    Arrakis\n");
  }, 30_000);

  test("Scenario: Enter on the place the context is in now changes nothing", async () => {
    const tms = await fresh();
    const listed = (await tms("context", "list")).stdout;
    const p = await open(tms, [], "▸ Atreides (3)");
    p.press("/", "arrakis");
    expect(await p.shows("/arrakis")).toBe(true);
    p.press("Escape");
    expect(await p.shows("/arrakis · esc clears")).toBe(true);
    await goTo(p, "▾ Arrakis");
    const before = p.screen();

    p.press("m");
    expect(await until(() => title(p) === "move Arrakis to")).toBe(true);
    // The cursor starts on "Atreides", where "Arrakis" is now.
    expect(shown(p)).toContain("▌▾ Atreides");
    p.press("Enter");
    expect(await until(() => title(p) === "")).toBe(true);
    expect(await until(() => p.screen() === before)).toBe(true);
    expect(footer(p)).toContain("/arrakis · esc clears");
    expect((await tms("context", "list")).stdout).toBe(listed);
  }, 30_000);

  test("from the filter's input, enter on the place the context is in now changes nothing either", async () => {
    const tms = await fresh();
    const listed = (await tms("context", "list")).stdout;
    const p = await open(tms, [], "▸ Atreides (3)");
    await goTo(p, "▸ Atreides (3)");
    p.press("l");
    expect(await cursorOn(p, "▾ Atreides")).toBe(true);
    await goTo(p, "▸ Arrakis (2)");
    const before = p.screen();

    p.press("m");
    expect(await until(() => title(p) === "move Arrakis to")).toBe(true);
    p.press("/", "atre");
    expect(await until(() => shown(p).join() === "▌▾ Atreides,   ▾ Caladan")).toBe(true);
    p.press("Enter");
    expect(await until(() => p.screen() === before)).toBe(true);
    expect((await tms("context", "list")).stdout).toBe(listed);
  }, 30_000);

  test("Scenario: A move the store refuses changes nothing and says why", async () => {
    const tms = await fresh();
    const p = await open(tms, [], "▸ Atreides (3)");
    await goTo(p, "▸ Atreides (3)");
    p.press("l");
    expect(await cursorOn(p, "▾ Atreides")).toBe(true);
    await goTo(p, "▸ Arrakis (2)");
    const view = labels(p);

    p.press("m");
    expect(await until(() => title(p) === "move Arrakis to")).toBe(true);
    await stepTo(p, " ▾ Fremen");
    // A context "Arrakis" appears in "Fremen" after the picker read its data: the step does not know it.
    expect((await tms("context", "adopt", "Fremen / Arrakis", "--session", "stilgar")).exitCode).toBe(0);
    const listed = (await tms("context", "list")).stdout;
    p.press("Enter");
    expect(await until(() => footer(p).includes('"Fremen / Arrakis" already exists'))).toBe(true);
    // The contexts view as it was before "m".
    expect(title(p)).toBe("");
    expect(await cursorOn(p, "▸ Arrakis (2)")).toBe(true);
    expect(labels(p)).toEqual(view);
    expect((await tms("context", "list")).stdout).toBe(listed);
  }, 30_000);
});

describe.skipIf(!hasTmux)("the destination step says when a context is in the way", () => {
  const server = startServer("tms-picker-in-the-way");
  const pickers: Picker[] = [];
  const sessions = ["impl-quotas", "stilgar", "feyd", "ghola", "scratch"];

  /**
   * `tms` with a store of its own: "impl-quotas" in "Atreides / Arrakis", "stilgar" in "Fremen" and
   * "feyd" in "Harkonnen", with "scratch" and "ghola" in no context. Each of `archived` is made a
   * context with no member, by adopting "ghola" into it and releasing it again.
   */
  const fresh = async (archived: string[] = []) => {
    const tms = cli(server);
    const members = [
      ["impl-quotas", "Atreides / Arrakis"],
      ["stilgar", "Fremen"],
      ["feyd", "Harkonnen"],
    ];
    for (const [name, path] of members) expect((await tms("context", "adopt", path!, "--session", name!)).exitCode).toBe(0);
    for (const path of archived) expect((await tms("context", "adopt", path, "--session", "ghola")).exitCode).toBe(0);
    expect((await tms("context", "release", "--session", "ghola")).exitCode).toBe(0);
    return tms;
  };
  /** The picker, from "scratch", with the contexts view at everything and every heading folded. */
  const open = async (tms: Cli) => {
    const db = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      remember(db, { scope: [] });
    } finally {
      db.close();
    }
    const p = picker(tms, server, { session: "scratch", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await until(() => labels(p)[0] === "▸ Atreides (1)", 5000)).toBe(true);
    return p;
  };
  /** Every line inside the session pane's border, empty ones too: the first is the step's kept line. */
  const lines = (p: Picker) =>
    p
      .screen()
      .split("\n")
      .slice(1)
      .map((line) => line.split("│")[1] ?? "")
      .filter((line) => !line.includes("─"))
      .map((line) => line.replace(/\s{2,}[!·✓⋯].*$/, "").trimEnd());
  /** The line above the rows of the step, trimmed. */
  const kept = (p: Picker) => lines(p)[0]!.trim();
  /** The screen line of the row `label`, cursor or not. */
  const lineOf = (p: Picker, label: string) => lines(p).findIndex((line) => line.slice(1).trim() === label);
  /** The foreground colour where `text` starts on the screen's first line that holds it. */
  const colourOf = (p: Picker, text: string) => {
    const row = p.styled().split("\n").find((line) => line.includes(text)) ?? "";
    return foregroundAt(row, row.indexOf(text));
  };
  /** The foreground colour of the name on the row `label` of the step, cursor or not; never the kept line. */
  const rowColour = (p: Picker, label: string) => {
    const at = p.screen().split("\n").findIndex((line) => (line.split("│")[1] ?? "").slice(1).trim().startsWith(label));
    expect(at).toBeGreaterThan(1);
    const row = p.styled().split("\n")[at] ?? "";
    const name = label.replace(/^[▾▸] /, "");
    return foregroundAt(row, row.indexOf(name));
  };
  /** Opens the step on the heading "Arrakis" under "Atreides". */
  const stepForArrakis = async (p: Picker) => {
    p.press("g", "g");
    expect(await cursorOn(p, "▸ Atreides (1)")).toBe(true);
    p.press("l");
    expect(await cursorOn(p, "▾ Atreides")).toBe(true);
    p.press("j");
    expect(await cursorOn(p, "▸ Arrakis (1)")).toBe(true);
    p.press("m");
    expect(await until(() => title(p) === "move Arrakis to")).toBe(true);
    expect(await cursorOn(p, "▾ Atreides")).toBe(true);
  };
  /** Moves the step's cursor, one row at a time, until it is on `label`. */
  const stepTo = async (p: Picker, label: string) => {
    p.press("g", "g");
    expect(await cursorOn(p, "top level")).toBe(true);
    for (let i = 0; i < 12 && !(await cursorOn(p, label, 300)); i++) p.press("j");
    expect(await cursorOn(p, label)).toBe(true);
  };

  beforeAll(() => {
    for (const name of sessions) server.tmux("new-session", "-d", "-s", name, "cat");
  });

  afterAll(() => {
    for (const p of pickers) p.close();
    server.kill();
  });

  test("Scenario: The line follows the cursor and its place is kept", async () => {
    const tms = await fresh(["Fremen / Arrakis"]);
    expect((await tms("context", "adopt", "Harkonnen / Arrakis", "--session", "ghola")).exitCode).toBe(0);
    const p = await open(tms);
    await stepForArrakis(p);
    // "Atreides", where "Arrakis" is now: nothing is in the way, and the kept line is empty.
    expect(kept(p)).toBe("");
    const at = ["top level", "▾ Atreides", "▾ Fremen", "▾ Harkonnen", "▾ Arrakis"].map((label) => lineOf(p, label));
    expect(at).toEqual([1, 2, 3, 4, 5]);

    await stepTo(p, "▾ Fremen");
    expect(await until(() => kept(p) === 'replaces the archived context "Fremen / Arrakis"')).toBe(true);
    expect(["top level", "▾ Atreides", "▾ Fremen", "▾ Harkonnen", "▾ Arrakis"].map((label) => lineOf(p, label))).toEqual(at);

    p.press("j");
    expect(await cursorOn(p, "▾ Harkonnen")).toBe(true);
    expect(await until(() => kept(p) === '"Harkonnen / Arrakis" already exists')).toBe(true);
    expect(["top level", "▾ Atreides", "▾ Fremen", "▾ Harkonnen", "▾ Arrakis"].map((label) => lineOf(p, label))).toEqual(at);

    await stepTo(p, "top level");
    expect(await until(() => kept(p) === "")).toBe(true);
    expect(["top level", "▾ Atreides", "▾ Fremen", "▾ Harkonnen", "▾ Arrakis"].map((label) => lineOf(p, label))).toEqual(at);
  }, 30_000);

  test("the line stays in sight while the filter's input is open, above its no-match line", async () => {
    const tms = await fresh(["Fremen / Arrakis"]);
    const p = await open(tms);
    await stepForArrakis(p);
    p.press("/", "frem");
    expect(await cursorOn(p, "▾ Fremen")).toBe(true);
    expect(await until(() => kept(p) === 'replaces the archived context "Fremen / Arrakis"')).toBe(true);
    p.press("zzz");
    expect(await until(() => lines(p)[1]!.trim() === "no match")).toBe(true);
    expect(kept(p)).toBe("");
  }, 30_000);

  test("Scenario: The destination already shows a context with the same context key", async () => {
    const tms = await fresh();
    expect((await tms("context", "adopt", "Fremen / Arrakis", "--session", "ghola")).exitCode).toBe(0);
    const listed = (await tms("context", "list")).stdout;
    const p = await open(tms);
    await stepForArrakis(p);

    // The row of "Fremen" is dim before the cursor is on it, and stays dim under the cursor: the colour
    // of its own row, not of the kept line, which names "Fremen" too.
    const before = rowColour(p, "▾ Fremen");
    expect(before).not.toBe(rowColour(p, "▾ Harkonnen"));
    await stepTo(p, "▾ Fremen");
    const why = '"Fremen / Arrakis" already exists';
    expect(await until(() => kept(p) === why)).toBe(true);
    const dim = colourOf(p, why);
    expect(before).toBe(dim);
    expect(rowColour(p, "▾ Fremen")).toBe(dim);

    // Enter leaves the step open and moves nothing, from the filter's input too.
    // Keys are read in order: once "k" has moved the cursor, enter has been read.
    p.press("Enter", "k");
    expect(await cursorOn(p, "▾ Atreides")).toBe(true);
    expect(title(p)).toBe("move Arrakis to");
    p.press("j");
    expect(await cursorOn(p, "▾ Fremen")).toBe(true);
    p.press("/", "fremen");
    expect(await until(() => footer(p).includes("/fremen ") && footer(p).includes("esc done"))).toBe(true);
    p.press("Enter");
    p.press("Escape");
    expect(await until(() => footer(p).includes("/fremen · esc clears"))).toBe(true);
    expect(title(p)).toBe("move Arrakis to");
    expect(await cursorOn(p, "▾ Fremen")).toBe(true);
    expect(kept(p)).toBe(why);
    expect((await tms("context", "list")).stdout).toBe(listed);
  }, 30_000);

  test("Scenario: The destination holds an archived context with the same context key", async () => {
    const tms = await fresh(["Fremen / Arrakis"]);
    // The archived "Fremen / Arrakis" has the context history of an agent session that ran there.
    const db = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      db.run(
        "INSERT INTO agent_sessions (agent_id, tms_id, session_name, directory, config_dir) VALUES ('7c9e6679-7425-40de-944b-e07fc1f90ae7', 'id-ghola', 'sietch-notes', '/tmp', '/tmp')",
      );
      db.run(
        `INSERT INTO context_history (context_id, agent_id, recorded_at, last_active)
         SELECT c.id, '7c9e6679-7425-40de-944b-e07fc1f90ae7', 0, 0 FROM contexts c JOIN contexts p ON c.parent_id = p.id
         WHERE c.context_key = 'Arrakis' AND p.context_key = 'Fremen'`,
      );
    } finally {
      db.close();
    }
    expect((await tms("context", "history", "Fremen / Arrakis")).stdout).toContain("sietch-notes");
    const p = await open(tms);
    await stepForArrakis(p);
    await stepTo(p, "▾ Fremen");
    // The line is read before enter is pressed.
    expect(await until(() => kept(p) === 'replaces the archived context "Fremen / Arrakis"')).toBe(true);
    p.press("Enter");

    // "Arrakis" is under "Fremen" with its session, and the cursor is on it.
    expect(await cursorOn(p, "▸ Arrakis (1)")).toBe(true);
    expect(title(p)).toBe("");
    // "Atreides" lost its last member and is archived.
    expect(labels(p)).toEqual(["▾ Fremen", "stilgar", "▸ Arrakis (1)", "▸ Harkonnen (1)", "ghola", "scratch (current)"]);
    expect((await tms("context", "list")).stdout).toContain("Fremen\n  - stilgar\n  Arrakis\n    - impl-quotas\n");
    // The archived one is gone, and its context history with it.
    expect((await tms("context", "history", "Fremen / Arrakis")).stdout).not.toContain("sietch-notes");
  }, 30_000);

  test("Scenario: An archived context that got a member meanwhile is not replaced", async () => {
    const tms = await fresh(["Fremen / Arrakis"]);
    const p = await open(tms);
    await stepForArrakis(p);
    await stepTo(p, "▾ Fremen");
    expect(await until(() => kept(p) === 'replaces the archived context "Fremen / Arrakis"')).toBe(true);

    expect((await tms("context", "adopt", "Fremen / Arrakis", "--session", "ghola")).exitCode).toBe(0);
    const listed = (await tms("context", "list")).stdout;
    p.press("Enter");
    expect(await until(() => footer(p).includes('"Fremen / Arrakis" already exists'))).toBe(true);
    expect(title(p)).toBe("");
    expect((await tms("context", "list")).stdout).toBe(listed);
    expect(listed).toContain("Atreides\n  Arrakis\n    - impl-quotas\n");
    expect(listed).toContain("Fremen\n  - stilgar\n  Arrakis\n    - ghola\n");
  }, 30_000);
});
