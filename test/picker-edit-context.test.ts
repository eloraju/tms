import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { cli, goToRow, hasTmux, picker, showsContextsView, startServer, unfoldAll, until, type Picker } from "./helpers/e2e";

const shown = (p: Picker) =>
  p
    .screen()
    .split("\n")
    .slice(1)
    .map((line) => line.split("│")[1] ?? "")
    .filter((line) => line.trim() !== "" && !line.includes("─"))
    .map((row) => row.replace(/\s{2,}[!·✓⋯].*$/, "").trimEnd());
const cursorRow = (p: Picker) => shown(p).find((row) => row.startsWith("▌"))?.slice(1).trim() ?? "";
const cursorOn = (p: Picker, label: string, ms?: number) => until(() => cursorRow(p) === label, ms);
const goTo = (p: Picker, label: string) => goToRow(p, (row) => row === label);
const footer = (p: Picker) => p.screen().trimEnd().split("\n").at(-1) ?? "";

describe.skipIf(!hasTmux)("edit context (E2E smoke)", () => {
  const server = startServer("tms-picker-edit-context-e2e");
  const tms = cli(server);
  const pickers: Picker[] = [];
  const members = [
    ["impl-quotas", "Atreides / Arrakis"],
    ["caladan-docs", "Atreides / Caladan"],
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

  test("editing a context's title and key from its heading works end to end through tmux and SQLite", async () => {
    const p = picker(tms, server, { session: "scratch", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("scratch (current)", 5000)).toBe(true);
    await unfoldAll(p);
    await goTo(p, "▾ Arrakis");

    // Set title.
    p.press("r");
    expect(await until(() => footer(p) === " rename Arrakis: (k)ey/(t)itle · esc cancel")).toBe(true);
    p.press("t");
    expect(await until(() => footer(p).startsWith(" title of Atreides / Arrakis → "))).toBe(true);
    for (const key of "Spice quotas") p.press(key === " " ? "Space" : key);
    p.press("Enter");
    expect(await cursorOn(p, "▾ Spice quotas · Arrakis")).toBe(true);
    expect((await tms("context", "list")).stdout).toContain("Arrakis — Spice quotas\n");

    // Rename context key.
    p.press("r", "k", "C-u");
    for (const key of "Dune") p.press(key);
    expect(await until(() => footer(p).startsWith(" context key of Atreides / Arrakis → Dune "))).toBe(true);
    p.press("Enter");
    expect(await cursorOn(p, "▾ Spice quotas · Dune")).toBe(true);
    expect((await tms("context", "list")).stdout).toContain("Dune — Spice quotas\n");
    expect((await tms("context", "list")).stdout).not.toContain("Arrakis");
  }, 30_000);
});
