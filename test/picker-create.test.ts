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

    // Enter at the title does nothing yet.
    p.press("Enter");
    await settlePrompt(p, "");
    expect(footer(p)).toBe(" title for Atreides / Arrakis / Sietch →     enter create · esc cancel");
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
