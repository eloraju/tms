import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { openStore } from "../src/store";
import { remember } from "../src/store/picker";
import { cli, foregroundAt, goToRow, hasTmux, picker, showsContextsView, startServer, until, type Picker } from "./helpers/e2e";

const shown = (p: Picker) =>
  p
    .screen()
    .split("\n")
    .slice(1)
    .map((line) => line.split("│")[1] ?? "")
    .filter((line) => line.trim() !== "" && !line.includes("─"))
    .map((row) => row.replace(/\s{2,}[!·✓⋯].*$/, "").trimEnd());
const labels = (p: Picker) => shown(p).map((row) => row.slice(1).trim());
const cursorOn = (p: Picker, label: string, ms?: number) =>
  until(() => shown(p).some((row) => row.startsWith("▌") && row.slice(1).trim() === label), ms);
const goTo = (p: Picker, label: string) => goToRow(p, (row) => row === label);
const title = (p: Picker) => p.screen().split("\n")[0]!.match(/^┌─ (.*?) ─+┐$/)?.[1] ?? "";

describe.skipIf(!hasTmux)("move sessions and contexts (E2E smoke + terminal rendering)", () => {
  const server = startServer("tms-picker-move-e2e");
  const tms = cli(server);
  const pickers: Picker[] = [];
  const members = [
    ["impl-quotas", "Atreides / Arrakis"],
    ["harvest-ops", "Atreides / Arrakis"],
    ["caladan-docs", "Atreides / Caladan"],
    ["feyd", "Harkonnen"],
  ] as const;

  const inStore = <T>(use: (db: ReturnType<typeof openStore>) => T): T => {
    const db = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      return use(db);
    } finally {
      db.close();
    }
  };

  const reset = async () => {
    for (const name of [...members.map(([name]) => name), "scratch"]) {
      if (server.run("has-session", "-t", `=${name}`).exitCode !== 0) server.tmux("new-session", "-d", "-s", name, "cat");
    }
    for (const [name, path] of members) expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
    expect((await tms("context", "release", "--session", "scratch")).exitCode).toBe(0);
  };

  beforeAll(reset);

  afterEach(() => {
    for (const p of pickers.splice(0)) p.close();
  });

  afterAll(() => {
    for (const p of pickers.splice(0)) p.close();
    server.kill();
  });

  test("moving a session and a context works end to end through tmux and SQLite", async () => {
    await reset();
    inStore((db) => remember(db, { scope: [] }));
    const p = picker(tms, server, { session: "feyd", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await until(() => labels(p)[0] === "▸ Atreides (3)", 5000)).toBe(true);

    // Move session impl-quotas into Harkonnen.
    await goTo(p, "▸ Atreides (3)");
    p.press("l");
    expect(await cursorOn(p, "▾ Atreides")).toBe(true);
    await goTo(p, "▸ Arrakis (2)");
    p.press("l");
    expect(await cursorOn(p, "▾ Arrakis")).toBe(true);
    await goTo(p, "impl-quotas");
    p.press("m");
    expect(await until(() => title(p) === "move impl-quotas to")).toBe(true);
    p.press("G");
    expect(await until(() => shown(p)[4]!.startsWith("▌"))).toBe(true);
    p.press("Enter");
    expect(await cursorOn(p, "impl-quotas")).toBe(true);
    expect((await tms("context", "list")).stdout).toContain("Harkonnen\n  - feyd\n  - impl-quotas\n");

    // Move context Arrakis under Harkonnen.
    await goTo(p, "▾ Arrakis");
    p.press("m");
    expect(await until(() => title(p) === "move Arrakis to")).toBe(true);
    await goToRow(p, (row) => row === "▾ Harkonnen", { up: "k", down: "j" });
    p.press("Enter");
    expect(await cursorOn(p, "▾ Arrakis")).toBe(true);
    expect((await tms("context", "list")).stdout).toContain("Harkonnen\n  - feyd\n  - impl-quotas\n  Arrakis\n    - harvest-ops\n");
  }, 30_000);

  test("a filter starts the window of the rows anew, so the headings above a match are on screen", async () => {
    await reset();
    inStore((db) => remember(db, { scope: ["Harkonnen"] }));
    const step = (index: number) =>
      ["   no context", " ▾ Atreides", "   ▾ Arrakis", "   ▾ Caladan", " ▾ Harkonnen"].map((row, i) =>
        i === index ? `▌${row.slice(1)}` : row,
      );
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

  test("a destination that already shows a context with the same context key is drawn dimmed", async () => {
    await reset();
    expect((await tms("context", "adopt", "Harkonnen / Arrakis", "--session", "scratch")).exitCode).toBe(0);
    inStore((db) => remember(db, { scope: [] }));
    const p = picker(tms, server, { session: "feyd", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await until(() => labels(p)[0] === "▸ Atreides (3)", 5000)).toBe(true);

    p.press("g", "g", "l");
    expect(await cursorOn(p, "▾ Atreides")).toBe(true);
    await goTo(p, "▸ Arrakis (2)");
    p.press("m");
    expect(await until(() => title(p) === "move Arrakis to")).toBe(true);

    const lines = () =>
      p
        .screen()
        .split("\n")
        .slice(1)
        .map((line) => line.split("│")[1] ?? "")
        .filter((line) => !line.includes("─"))
        .map((line) => line.replace(/\s{2,}[!·✓⋯].*$/, "").trimEnd());
    const kept = () => lines()[0]!.trim();
    const colourOf = (text: string) => {
      const row = p.styled().split("\n").find((line) => line.includes(text)) ?? "";
      return foregroundAt(row, row.indexOf(text));
    };
    const rowColour = (label: string) => {
      const at = p.screen().split("\n").findIndex((line) => (line.split("│")[1] ?? "").slice(1).trim().startsWith(label));
      expect(at).toBeGreaterThan(1);
      const row = p.styled().split("\n")[at] ?? "";
      const name = label.replace(/^[▾▸] /, "");
      return foregroundAt(row, row.indexOf(name));
    };

    const before = rowColour("▾ Harkonnen");
    expect(before).not.toBe(rowColour("▾ Atreides"));
    await goToRow(p, (row) => row === "▾ Harkonnen", { up: "k", down: "j" });
    const why = '"Harkonnen / Arrakis" already exists';
    expect(await until(() => kept() === why)).toBe(true);
    const dim = colourOf(why);
    expect(before).toBe(dim);
    expect(rowColour("▾ Harkonnen")).toBe(dim);
  }, 30_000);
});
