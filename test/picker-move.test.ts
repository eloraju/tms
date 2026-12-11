import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { openStore } from "../src/store";
import { remember } from "../src/store/picker";
import { cli, hasTmux, picker, showsContextsView, startServer, until, type Picker } from "./helpers/e2e";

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
    expect(footer(p)).toBe(" esc cancel");
  }, 30_000);

  test("the cursor starts on where the session is and moves over the rows; enter does nothing yet", async () => {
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

    // Keys with no meaning in the step, enter among them, leave it as it is.
    p.press("Down");
    expect(await until(() => shown(p)[1]!.startsWith("▌"))).toBe(true);
    const before = p.screen();
    p.press("Enter", "/", "?", "m", "r", "x", "n", "l", "h", "L", "C-t", "p");
    p.press("Down");
    expect(await until(() => shown(p)[2]!.startsWith("▌"))).toBe(true);
    p.press("Up");
    expect(await until(() => shown(p)[1]!.startsWith("▌"))).toBe(true);
    expect(p.screen()).toBe(before);
    expect((await tms("context", "list")).stdout).not.toContain("scratch");
  }, 30_000);

  test("Scenario: m does nothing where it has no meaning", async () => {
    const p = await open([]);
    // On a heading.
    await goTo(p, "▸ Atreides (3)");
    const onHeading = p.screen();
    p.press("m");
    await settle(p);
    expect(p.screen()).toBe(onHeading);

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
