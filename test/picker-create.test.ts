import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { openStore } from "../src/store";
import { remember } from "../src/store/picker";
import { cli, goToRow, hasTmux, picker, showsContextsView, startServer, unfoldAll, until, type Picker } from "./helpers/e2e";

const MARK = "● ";

const shown = (p: Picker) =>
  p
    .screen()
    .split("\n")
    .slice(1)
    .map((line) => line.split("│")[1] ?? "")
    .filter((line) => line.trim() !== "" && !line.includes("─"))
    .map((row) => row.replace(/\s{2,}[!·✓⋯].*$/, "").trimEnd());
const labels = (p: Picker) => shown(p).map((row) => row.slice(1).trim());
const unmarked = (label: string) => (label.startsWith(MARK) ? label.slice(MARK.length) : label);
const marked = (p: Picker) => labels(p).filter((label) => label.startsWith(MARK)).map(unmarked);
const cursorOn = (p: Picker, label: string, ms?: number) =>
  until(() => shown(p).some((row) => row.startsWith("▌") && unmarked(row.slice(1).trim()) === label), ms);
const goTo = (p: Picker, label: string) => goToRow(p, (row) => unmarked(row) === label);
const title = (p: Picker) => p.screen().split("\n")[0]!.match(/^┌─ (.*?) ─+┐$/)?.[1] ?? "";
const footer = (p: Picker) => p.screen().trimEnd().split("\n").at(-1) ?? "";

describe.skipIf(!hasTmux)("create context (E2E smoke)", () => {
  const server = startServer("tms-picker-create-e2e");
  const tms = cli(server);
  const pickers: Picker[] = [];
  const members = [
    ["impl-quotas", "Atreides / Arrakis"],
    ["caladan-notes", "Atreides / Arrakis"],
    ["feyd", "Harkonnen"],
  ] as const;

  beforeAll(async () => {
    for (const name of [...members.map(([name]) => name), "scratch"]) server.tmux("new-session", "-d", "-s", name, "cat");
    for (const [name, path] of members) expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
  });

  afterEach(() => {
    for (const p of pickers.splice(0)) p.close();
  });

  afterAll(() => {
    for (const p of pickers.splice(0)) p.close();
    server.kill();
  });

  test("creating a context for selected sessions with a title works end to end through tmux and SQLite", async () => {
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

    await goTo(p, "impl-quotas");
    p.press("Space");
    expect(await until(() => title(p) === "1 selected")).toBe(true);
    await goTo(p, "caladan-notes");
    p.press("Space");
    expect(await until(() => title(p) === "2 selected")).toBe(true);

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
    expect(await cursorOn(p, "caladan-notes")).toBe(true);
    expect(marked(p)).toEqual([]);
    expect(title(p)).toBe("");
    expect((await tms("context", "list")).stdout).toBe(
      ["Atreides", "  Arrakis", "    Sietch — Sietch planning", "      - caladan-notes", "      - impl-quotas", "Harkonnen", "  - feyd", ""].join("\n"),
    );
  }, 30_000);
});
