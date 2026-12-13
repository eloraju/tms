import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { openStore } from "../src/store";
import { readRemembered, remember } from "../src/store/picker";
import { cli, foregroundAt, goToRow, hasTmux, picker, showsContextsView, startServer, unfoldAll, until, type Picker } from "./helpers/e2e";

const paneRows = (screen: string) =>
  screen
    .split("\n")
    .slice(1)
    .map((line) => line.split("│")[1] ?? "")
    .filter((line) => line.trim() !== "" && !line.includes("─"));

const rows = (screen: string) => paneRows(screen).map((line) => line.slice(1).trimEnd());

describe.skipIf(!hasTmux)("contexts view terminal rendering and E2E smoke", () => {
  const server = startServer("tms-picker-contexts-e2e");
  const tms = cli(server);
  const pickers: Picker[] = [];
  const SPICE = "Atreides / Arrakis / Spice quotas";
  const TITLE = "Quota rules for the harvesters";
  const LONG = "flagship-dauntless-geary-brings-the-alliance-fleet-home-through-syndic-space";

  beforeAll(async () => {
    for (const name of ["impl-quotas", "review-quotas", "caladan-docs", "feyd", "giedi", LONG]) {
      server.tmux("new-session", "-d", "-s", name, "cat");
    }
    const pane = (name: string) => server.tmux("display-message", "-p", "-t", `=${name}:`, "#{pane_id}");
    for (const [name, path] of [
      ["impl-quotas", SPICE],
      ["review-quotas", SPICE],
      ["caladan-docs", "Atreides / Caladan"],
      ["feyd", "Harkonnen"],
    ] as const) {
      expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
    }
    expect((await tms("context", "title", SPICE, TITLE)).exitCode).toBe(0);
    for (const [name, state] of [
      ["impl-quotas", "running"],
      ["review-quotas", "waiting"],
      ["caladan-docs", "idle"],
    ] as const) {
      expect((await tms("agent", "status", "--pane", pane(name), state)).exitCode).toBe(0);
    }
    await Bun.write(tms.configPath, "{}\n");
  });

  afterEach(() => {
    for (const p of pickers.splice(0)) p.close();
  });

  afterAll(() => {
    for (const p of pickers.splice(0)) p.close();
    server.kill();
  });

  test("Scenario: A heading has its own colour unless a state colours it", async () => {
    const runner = cli(server, { env: { XDG_STATE_HOME: tms.stateHome } });
    await Bun.write(runner.configPath, JSON.stringify({ views: ["contexts", "sessions"], theme: { heading: "#123456" } }));
    const HEADING = "18;52;86";
    const WAITING = "247;118;142";
    const NORMAL = "255;255;255";
    const p = picker(runner, server, { session: "giedi", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("giedi")).toBe(true);
    await unfoldAll(p);
    expect(await p.shows("caladan-docs")).toBe(true);

    const colourOf = (text: string) => {
      const row = p.styled().split("\n").find((line) => line.includes(text)) ?? "";
      return foregroundAt(row, row.indexOf(text));
    };
    expect(colourOf("Caladan")).toBe(HEADING);
    expect(colourOf("caladan-docs")).toBe(NORMAL);
    expect(colourOf("impl-quotas")).toBe(NORMAL);
    expect(colourOf(TITLE)).toBe(WAITING);

    await goToRow(p, (row) => row.startsWith(`▾ ${TITLE}`));
    p.press("h");
    expect(await p.shows(`▸ ${TITLE} · Spice quotas (2)`)).toBe(true);
    expect(colourOf(TITLE)).toBe(WAITING);
    expect(colourOf("Caladan")).toBe(HEADING);
  });

  test("Scenario: A heading leads with the title: the mark and the context key are dimmed, the title is not", async () => {
    const runner = cli(server, { env: { XDG_STATE_HOME: tms.stateHome } });
    await Bun.write(runner.configPath, JSON.stringify({ theme: { dim: "#123456" } }));
    const p = picker(runner, server, { session: "giedi", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    await unfoldAll(p);
    expect(await p.shows(`${TITLE} · Spice quotas`)).toBe(true);

    const DIM = "\x1b[38;2;18;52;86m";
    const row = p.styled().split("\n").find((line) => line.includes("Spice quotas")) ?? "";
    const colourAt = (index: number) => {
      const before = row.slice(0, index);
      const sets = [...before.matchAll(/\x1b\[([\d;]*)m/g)].map((m) => m[1]!);
      const fg = sets.filter((codes) => codes === "" || codes === "0" || codes.includes("38;") || codes === "39");
      return fg.at(-1) ?? "";
    };
    const dimmed = (index: number) => colourAt(index) === DIM.slice(2, -1);
    expect(row).toContain(DIM);
    expect(dimmed(row.indexOf(" · Spice quotas") + 1)).toBe(true);
    expect(dimmed(row.indexOf("Spice quotas"))).toBe(true);
    expect(dimmed(row.indexOf(TITLE))).toBe(false);
  });

  test("Scenario: Rows carry no jump key and names get the width", async () => {
    const shownOfLong = (screen: string) => {
      const row = rows(screen).find((r) => r.includes(LONG.slice(-6))) ?? "";
      const cut = row.indexOf("...");
      if (cut < 0) return row.includes(LONG) ? LONG.length : 0;
      const before = row.slice(0, cut);
      const after = row.slice(cut + 3).replace(/\s{2,}.*$/, "");
      const longest = (fits: (k: number) => boolean) => {
        for (let k = LONG.length; k > 0; k--) if (fits(k)) return k;
        return 0;
      };
      return longest((k) => before.endsWith(LONG.slice(0, k))) + longest((k) => after.startsWith(LONG.slice(-k)));
    };
    const marked = (screen: string) => paneRows(screen).filter((row) => /^.\(\S\) /.test(row));

    const p = picker(tms, server, { session: "giedi", width: 40 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows(LONG.slice(-6))).toBe(true);
    expect(marked(p.screen())).toEqual([]);
    expect(shownOfLong(p.screen())).toBe(23);

    p.press("C-t");
    expect(await p.shows("┌─ all sessions ·")).toBe(true);
    expect(await p.shows(LONG.slice(-6))).toBe(true);
    expect(marked(p.screen())).toEqual([]);
    expect(shownOfLong(p.screen())).toBe(20);
  });

  test("narrowed query outside-match line is dimmed and switching out of scope resets remembered scope", async () => {
    const runner = cli(server, { env: { XDG_STATE_HOME: tms.stateHome } });
    await Bun.write(runner.configPath, JSON.stringify({ theme: { dim: "#123456" } }));
    const db = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      remember(db, { scope: ["Atreides"] });
    } finally {
      db.close();
    }
    const LINE = "no match in Atreides · all contexts shown";
    const p = picker(runner, server, { session: "giedi", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("▸ Caladan (1)", 5000)).toBe(true);

    p.press("/", "feyd", "Escape");
    expect(await p.shows("/feyd · esc clears")).toBe(true);
    expect(await p.shows(LINE)).toBe(true);
    const line = p.styled().split("\n").find((row) => row.includes(LINE)) ?? "";
    expect(foregroundAt(line, line.indexOf(LINE))).toBe("18;52;86");

    p.press("Enter");
    expect(await p.shows("Pane is dead", 5000)).toBe(true);
    const check = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      expect(readRemembered(check).scope).toEqual([]);
    } finally {
      check.close();
    }
  });
});
