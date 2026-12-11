import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "../src/store";
import { readRemembered, remember } from "../src/store/picker";
import { cli, hasTmux, picker, showsContextsView, startServer, unfoldAll, until, type Cli, type Picker, type Server } from "./helpers/e2e";

const server = startServer("tms-picker-contexts");
const opened: Picker[] = [];

afterAll(() => {
  for (const p of opened) p.close();
  server.kill();
});

/** The rows of the session pane: its text between the borders, after the cursor marker. */
function rows(screen: string): string[] {
  return screen
    .split("\n")
    .slice(1)
    .map((line) => line.split("│")[1] ?? "")
    .filter((line) => line.trim() !== "" && !line.includes("─"))
    .map((line) => line.slice(1).trimEnd());
}

/**
 * The foreground colour in force at `index` of a row captured with its escape sequences: `r;g;b` for
 * a colour set as RGB, the SGR code for any other, and null for the terminal's own.
 */
function foregroundAt(row: string, index: number): string | null {
  let fg: string | null = null;
  for (const m of row.slice(0, index).matchAll(/\x1b\[([\d;]*)m/g)) {
    const codes = m[1]!.split(";");
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i]!;
      if (code === "" || code === "0" || code === "39") fg = null;
      else if (code === "38" && codes[i + 1] === "2") {
        fg = codes.slice(i + 2, i + 5).join(";");
        i += 4;
      } else if (code === "38" && codes[i + 1] === "5") {
        fg = `5;${codes[i + 2]}`;
        i += 2;
      } else if (code === "48") i += codes[i + 1] === "2" ? 4 : 2;
      else if (/^(3[0-7]|9[0-7])$/.test(code)) fg = code;
    }
  }
  return fg;
}

describe.skipIf(!hasTmux)("the contexts view", () => {
  const tms = cli(server);
  const SPICE = "Atreides / Arrakis / Spice quotas";

  beforeAll(async () => {
    // Agent panes run something other than a shell, or their markers count as left over.
    for (const name of ["impl-quotas", "review-quotas", "caladan-docs", "scratch", "giedi"]) {
      server.tmux("new-session", "-d", "-s", name, "cat");
    }
    const pane = (name: string) => server.tmux("display-message", "-p", "-t", `=${name}:`, "#{pane_id}");
    for (const [name, path] of [
      ["impl-quotas", SPICE],
      ["review-quotas", SPICE],
      ["caladan-docs", "Atreides / Caladan"],
    ] as const) {
      expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
    }
    expect((await tms("context", "title", SPICE, "Spice harvest quotas")).exitCode).toBe(0);
    // A context whose only member left: archived, so never shown.
    expect((await tms("context", "adopt", "Harkonnen / Giedi Prime", "--session", "scratch")).exitCode).toBe(0);
    expect((await tms("context", "release", "--session", "scratch")).exitCode).toBe(0);
    for (const [name, state] of [
      ["review-quotas", "waiting"],
      ["impl-quotas", "idle"],
      ["caladan-docs", "idle"],
    ] as const) {
      expect((await tms("agent", "status", "--pane", pane(name), state)).exitCode).toBe(0);
    }
    // An empty config, so that every test here also proves the contexts view is the default.
    await Bun.write(tms.configPath, "{}\n");
  });

  test("Scenario: Sessions sit under their context headings", async () => {
    const p = picker(tms, server, { session: "giedi", width: 200 });
    opened.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("scratch")).toBe(true);
    await unfoldAll(p);

    const shown = rows(p.screen()).map((row) => row.replace(/\s{2,}[!·].*$/, ""));
    const at = (row: string) => shown.indexOf(row);
    // Each heading indented under the one before, with its title.
    expect(at("▾ Atreides")).toBe(0);
    expect(at("  ▾ Arrakis")).toBe(1);
    expect(at("    ▾ Spice harvest quotas · Spice quotas")).toBe(2);
    expect(shown.slice(3, 5).sort()).toEqual(["        impl-quotas", "        review-quotas"]);
    // Sessions in no context come after every heading, with none of their own.
    const lastHeading = Math.max(...shown.map((row, i) => (row.trimStart().startsWith("▾") ? i : -1)));
    expect(at("  scratch")).toBeGreaterThan(lastHeading);
    // The archived context is not shown.
    expect(p.screen()).not.toContain("Harkonnen");
    expect(p.screen()).not.toContain("Giedi Prime");
  });

  test("Scenario: The other views are still there", async () => {
    const p = picker(tms, server, { session: "giedi", width: 200 });
    opened.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    p.press("C-t");
    expect(await p.shows("┌─ all sessions ·")).toBe(true);
    // The sessions view: one row per session, no headings.
    const list = p.screen();
    for (const name of ["impl-quotas", "review-quotas", "caladan-docs", "scratch"]) expect(list).toContain(name);
    expect(list).not.toContain("Atreides");
    expect(list).not.toContain("▾");

    // A runner of its own whose config opens in the sessions view; the store is shared.
    const sessionsFirst = cli(server, { env: { XDG_STATE_HOME: tms.stateHome } });
    await Bun.write(sessionsFirst.configPath, JSON.stringify({ views: ["sessions", "contexts"] }));
    const q = picker(sessionsFirst, server, { session: "giedi", width: 200 });
    opened.push(q);
    expect(await q.shows("┌─ all sessions ·", 5000)).toBe(true);
    expect(q.screen()).not.toContain("Atreides");
  });

  test("a session that needs me keeps its place by name in its context", async () => {
    const p = picker(tms, server, { session: "giedi", width: 200 });
    opened.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("scratch")).toBe(true);
    await unfoldAll(p);

    // Every heading is unfolded, each indented under the one before; the cursor's marker is cut off.
    expect(rows(p.screen()).map((row) => row.replace(/\s{2,}[!·].*$/, ""))).toEqual([
      "▾ Atreides",
      "  ▾ Arrakis",
      "    ▾ Spice harvest quotas · Spice quotas",
      "        impl-quotas",
      "        review-quotas",
      "  ▾ Caladan",
      "      caladan-docs",
      "  giedi (current)",
      "  scratch",
    ]);
  });

  test("Scenario: Filtering across headings and sessions", async () => {
    const p = picker(tms, server, { session: "giedi", width: 200 });
    opened.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("scratch")).toBe(true);
    const shown = () => rows(p.screen()).map((row) => row.replace(/\s{2,}[!·].*$/, "").replace(/^▌/, ""));

    // A match on a heading keeps the headings above it and everything under it.
    p.press("/", "Arrakis");
    expect(await p.shows("/Arrakis")).toBe(true);
    expect(await p.shows("impl-quotas")).toBe(true);
    expect(shown().map((row) => row.trim()).sort()).toEqual(
      ["▾ Atreides", "▾ Arrakis", "▾ Spice harvest quotas · Spice quotas", "impl-quotas", "review-quotas"].sort(),
    );

    // A match on a session keeps it and the headings above it, nothing else.
    p.press("C-u", "impl");
    expect(await p.shows("/impl")).toBe(true);
    expect(await p.shows("review-quotas", 300)).toBe(false);
    expect(shown().map((row) => row.trim())).toEqual(["▾ Atreides", "▾ Arrakis", "▾ Spice harvest quotas · Spice quotas", "impl-quotas"]);
    // The cursor is on the first session row.
    expect(p.screen()).toMatch(/▌.*impl-quotas/);
  });

  test("Scenario: A query shows through folded headings", async () => {
    const p = picker(tms, server, { session: "giedi", width: 200 });
    opened.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("scratch")).toBe(true);
    await unfoldAll(p);
    p.press("Home");
    expect(await p.shows("▌▾ Atreides")).toBe(true);
    p.press("h");
    expect(await p.shows("▸ Atreides (3)")).toBe(true);

    // A query matching a session under the folded heading shows it under its headings.
    p.press("/", "impl");
    expect(await p.shows("impl-quotas")).toBe(true);
    const screen = p.screen();
    expect(screen).toContain("▾ Atreides");
    expect(screen).toContain("▾ Spice harvest quotas · Spice quotas");
    expect(screen).not.toContain("▸ Atreides");

    // Leaving the input keeps the filter; clearing the query folds "Atreides" again.
    p.press("Escape");
    expect(await p.shows("/impl · esc clears")).toBe(true);
    p.press("Escape");
    expect(await p.shows("▸ Atreides (3)")).toBe(true);
    expect(p.screen()).not.toContain("impl-quotas");
    // The cursor stays on the heading that hides its row.
    expect(p.screen()).toContain("▌▸ Atreides");
  });

  test("in the search input, enter on a heading does nothing and the query carries over to the sessions view", async () => {
    const p = picker(tms, server, { session: "giedi", width: 200 });
    opened.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    p.press("/", "Caladan");
    expect(await p.shows("caladan-docs")).toBe(true);
    p.press("C-p", "C-p");
    expect(await p.shows("▌▾ Atreides")).toBe(true);
    p.press("Enter");
    // Still open, still searching.
    expect(await showsContextsView(p)).toBe(true);
    expect(p.screen()).toContain("/Caladan");

    p.press("C-t");
    expect(await p.shows("┌─ all sessions ·")).toBe(true);
    expect(await p.shows("/Caladan · esc clears")).toBe(true);
  });

  test("a row the filter hides after a rename leaves the cursor on the first session row", async () => {
    const p = picker(tms, server, { session: "giedi", width: 200 });
    opened.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    p.press("/", "-", "quotas");
    expect(await p.shows("impl-quotas")).toBe(true);
    p.press("Escape");
    // Waited for, so the next key is not read with the escape as alt+key.
    expect(await p.shows("/-quotas · esc clears")).toBe(true);
    expect(p.screen()).toMatch(/▌.*impl-quotas/);
    try {
      p.press("r", "C-u", "renamed");
      expect(await p.shows("rename impl-quotas → renamed")).toBe(true);
      p.press("Enter");
      expect(await until(() => !p.screen().includes("impl-quotas"), 3000)).toBe(true);
      // The renamed row no longer matches; the cursor is on the session left, not on a heading.
      expect(p.screen()).toMatch(/▌.*review-quotas/);
    } finally {
      server.tmux("rename-session", "-t", "=renamed", "impl-quotas");
    }
  });

  test("in the sessions view's search input, an edit that leaves the query empty puts the cursor on the first row", async () => {
    const sessionsFirst = cli(server, { env: { XDG_STATE_HOME: tms.stateHome } });
    writeFileSync(sessionsFirst.configPath, JSON.stringify({ views: ["sessions", "contexts"] }));
    const p = picker(sessionsFirst, server, { session: "giedi", width: 200 });
    opened.push(p);
    expect(await p.shows("┌─ all sessions ·", 5000)).toBe(true);
    // The first row of the session pane, under the top border.
    const firstRow = () => p.screen().split("\n")[1] ?? "";
    p.press("/");
    expect(await p.shows("esc done")).toBe(true);
    expect(firstRow()).toContain("▌");
    p.press("C-n");
    expect(await until(() => !firstRow().includes("▌"))).toBe(true);
    p.press("BSpace");
    expect(await until(() => firstRow().includes("▌"))).toBe(true);
  });

  test("a key bound to contextsView goes straight to the view", async () => {
    // A runner of its own, so the view the others open in is left as it is; the store is shared.
    const keyed = cli(server, { env: { XDG_STATE_HOME: tms.stateHome } });
    writeFileSync(keyed.configPath, JSON.stringify({ views: ["sessions", "contexts"], keys: { contextsView: ["4"] } }));
    // Opened from a session inside "Atreides", so that its heading is unfolded.
    const p = picker(keyed, server, { session: "caladan-docs", width: 200 });
    opened.push(p);
    expect(await p.shows("all sessions ·", 5000)).toBe(true);
    p.press("4");
    expect(await showsContextsView(p)).toBe(true);
    expect(p.screen()).toContain("▾ Atreides");
  });

  test("Scenario: The contexts view's title is empty", async () => {
    const p = picker(tms, server, { session: "giedi", width: 200 });
    opened.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("scratch")).toBe(true);
    // The preview is hidden, so the top border is the session pane's alone: corner, dashes, corner.
    const border = p.screen().split("\n")[0]!;
    expect(border).toMatch(/^┌─+┐$/);
  });

  test("Scenario: The sort key does nothing in the contexts view", async () => {
    const p = picker(tms, server, { session: "giedi", width: 200 });
    opened.push(p);
    const footer = () => p.screen().trimEnd().split("\n").at(-1) ?? "";
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("scratch")).toBe(true);
    // Unfolded, so that sessions under a heading are among the rows that must not move.
    await unfoldAll(p);
    // The pane's lines, the cursor's marker with them; the footer is left out.
    const pane = () => p.screen().trimEnd().split("\n").slice(0, -1).join("\n");
    const before = pane();

    p.press("s");
    // A key that does nothing shows nothing to wait for; the cursor's moves after it are read after it.
    p.press("j");
    expect(await until(() => pane() !== before)).toBe(true);
    p.press("k");
    expect(await until(() => pane() === before)).toBe(true);
    expect(rows(p.screen())).toEqual(rows(before));
    // No row moved, the key hints do not offer sorting, and the title names no sort order.
    expect(footer()).not.toContain("sort");
    expect(footer()).toContain("^t sessions ·");
    expect(p.screen().split("\n")[0]).toMatch(/^┌─+┐$/);

    // The sessions view is in the sort order it had: the first one.
    p.press("C-t");
    expect(await p.shows("┌─ all sessions · last attached ─")).toBe(true);
    expect(footer()).toContain("s sort ·");
    p.press("s");
    expect(await p.shows("┌─ all sessions · last activity ─")).toBe(true);
    expect(footer()).toContain("s sort ·");
  });
});

/** The rolled-up state on headings: a server of its own, so the states here leave the tests above alone. */
describe.skipIf(!hasTmux)("the rolled-up state on context headings", () => {
  const rollup = startServer("tms-picker-rollup");
  const tms = cli(rollup);
  const SPICE = "Atreides / Arrakis / Spice quotas";
  // Closed here, before the server they run against is killed.
  const pickers: Picker[] = [];
  const open = (runner: Cli = tms) => {
    const p = picker(runner, rollup, { session: "giedi", width: 200 });
    pickers.push(p);
    return p;
  };
  /** The status column of the heading `name`: what its row shows after the title, context key and count. */
  const status = (screen: string, name: string) => {
    // The heading whose context key is `name`, after its title and the mark when it has a title.
    const heading = new RegExp(`[▾▸] (.* · )?${name}( \\(\\d+\\))?(\\s{2,}|$)`);
    const line = rows(screen).find((r) => heading.test(r)) ?? "";
    return line
      .slice(line.indexOf(name) + name.length)
      .replace(/^ \(\d+\)/, "")
      .trim();
  };

  afterAll(() => {
    for (const p of pickers) p.close();
    rollup.kill();
  });

  beforeAll(async () => {
    for (const name of ["impl-quotas", "review-quotas", "caladan-docs", "giedi"]) {
      rollup.tmux("new-session", "-d", "-s", name, "cat");
    }
    const pane = (name: string) => rollup.tmux("display-message", "-p", "-t", `=${name}:`, "#{pane_id}");
    for (const [name, path] of [
      ["impl-quotas", SPICE],
      ["review-quotas", SPICE],
      ["caladan-docs", "Atreides / Caladan"],
    ] as const) {
      expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
    }
    for (const [name, state] of [
      ["impl-quotas", "running"],
      ["review-quotas", "waiting"],
      ["caladan-docs", "idle"],
    ] as const) {
      expect((await tms("agent", "status", "--pane", pane(name), state)).exitCode).toBe(0);
    }
    // Two members under "Atreides" with 2 and 3 running subagents.
    for (const [name, ids] of [
      ["impl-quotas", ["a", "b"]],
      ["review-quotas", ["c", "d", "e"]],
    ] as const) {
      for (const id of ids) expect((await tms("agent", "task", "start", "--pane", pane(name), "--id", id)).exitCode).toBe(0);
    }
    await Bun.write(tms.configPath, JSON.stringify({ views: ["contexts", "sessions"] }));
  });

  test("Scenario: A heading shows the most urgent state under it", async () => {
    const p = open();
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("giedi")).toBe(true);
    await unfoldAll(p);
    expect(await p.shows("Caladan")).toBe(true);
    const screen = p.screen();
    // Unfolded, every heading still shows its rolled-up state: the waiting icon with its age.
    for (const name of ["Spice quotas", "Arrakis", "Atreides"]) expect(status(screen, name)).toMatch(/^! \d+[smhd]\b/);
    expect(status(screen, "Caladan")).toMatch(/^·/);
  });

  test("Scenario: A heading counts running subagents", async () => {
    const p = open();
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("giedi")).toBe(true);
    await unfoldAll(p);
    expect(await p.shows("Caladan")).toBe(true);
    const screen = p.screen();
    expect(status(screen, "Atreides")).toMatch(/^! \d+[smhd] 5$/);
    expect(status(screen, "Arrakis")).toMatch(/^! \d+[smhd] 5$/);
    // A heading with nothing running shows no number.
    expect(status(screen, "Caladan")).toBe("·");
  });

  test("Scenario: Folding a heading", async () => {
    const p = open();
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("giedi")).toBe(true);
    await unfoldAll(p);
    expect(await p.shows("Caladan")).toBe(true);
    p.press("Home");
    expect(await p.shows("▌▾ Atreides")).toBe(true);
    p.press("h");
    expect(await p.shows("▸ Atreides (3)")).toBe(true);
    const screen = p.screen();
    // The folded row keeps its rolled-up state, and nothing under it is shown.
    expect(status(screen, "Atreides")).toMatch(/^! \d+[smhd] 5$/);
    for (const name of ["Arrakis", "Spice quotas", "Caladan", "impl-quotas", "review-quotas", "caladan-docs"]) {
      expect(screen).not.toContain(name);
    }
  });

  test("Scenario: A heading has its own colour unless a state colours it", async () => {
    // A heading colour no other part of the theme uses, so its escape sequence names it alone.
    const runner = cli(rollup, { env: { XDG_STATE_HOME: tms.stateHome } });
    await Bun.write(runner.configPath, JSON.stringify({ views: ["contexts", "sessions"], theme: { heading: "#123456" } }));
    const HEADING = "18;52;86";
    const WAITING = "247;118;142"; // #f7768e, the waiting state's default colour, which colours names.
    const NORMAL = "255;255;255";
    const p = open(runner);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("giedi")).toBe(true);
    await unfoldAll(p);
    expect(await p.shows("caladan-docs")).toBe(true);
    // The contexts here have no title, so a heading's bold text is its context key.
    /** The foreground in force where `text` starts, on the styled row that holds it unbroken by a style. */
    const colourOf = (text: string) => {
      const row = p.styled().split("\n").find((line) => line.includes(text)) ?? "";
      return foregroundAt(row, row.indexOf(text));
    };
    // Only idle sessions under "Caladan": the heading colour; its session has no colour of its own.
    expect(colourOf("Caladan")).toBe(HEADING);
    // Text with no colour of its own is drawn in the renderer's default foreground, white.
    expect(colourOf("caladan-docs")).toBe(NORMAL);
    expect(colourOf("impl-quotas")).toBe(NORMAL);
    // A waiting session under "Spice quotas": the waiting colour, unfolded and folded.
    expect(colourOf("Spice quotas")).toBe(WAITING);
    // The cursor is back on "giedi"; walk it up to the heading, past the indent between it and its marker.
    const onSpice = () => /▌\s*▾ Spice quotas/.test(p.screen());
    for (let i = 0; i < 10 && !onSpice(); i++) {
      p.press("Up");
      await until(onSpice, 300);
    }
    expect(onSpice()).toBe(true);
    p.press("h");
    expect(await p.shows("▸ Spice quotas (2)")).toBe(true);
    expect(colourOf("Spice quotas")).toBe(WAITING);
    expect(colourOf("Caladan")).toBe(HEADING);
  });

});

/** The picker without auto-groups: a server of its own, so the rows here leave the tests above alone. */
describe.skipIf(!hasTmux)("the picker has no auto-groups view", () => {
  const groupless = startServer("tms-picker-no-groups");
  const tms = cli(groupless);
  const LOOSE = "feat-dauntless-jump-plot";
  // Closed here, before the server they run against is killed.
  const pickers: Picker[] = [];
  /** A picker with `config` as its config file; the store is shared. */
  const open = async (config: unknown) => {
    const runner = cli(groupless, { env: { XDG_STATE_HOME: tms.stateHome } });
    await Bun.write(runner.configPath, JSON.stringify(config));
    const p = picker(runner, groupless, { session: "giedi", width: 240 });
    pickers.push(p);
    return { p, configPath: runner.configPath };
  };
  /** The picker's title: the text set in its top border. */
  const title = (screen: string) => /┌─ (.*?) ─/.exec(screen.split("\n")[0] ?? "")?.[1] ?? "";
  /** Presses the view key until the first title comes back, and answers the titles seen, the first one first. */
  const cycle = async (p: Picker) => {
    const titles = [title(p.screen())];
    for (let i = 0; i < 5; i++) {
      p.press("C-t");
      expect(await until(() => title(p.screen()) !== titles.at(-1))).toBe(true);
      const next = title(p.screen());
      if (next === titles[0]) return titles;
      titles.push(next);
    }
    throw new Error(`the view key never came back to "${titles[0]}": ${titles.join(", ")}`);
  };
  /** The footer line with the config warning. */
  const footer = (p: Picker) => p.screen().split("\n").find((line) => line.includes("using defaults")) ?? "";

  afterAll(() => {
    for (const p of pickers) p.close();
    groupless.kill();
  });

  beforeAll(async () => {
    for (const name of ["impl-quotas", LOOSE, "giedi"]) groupless.tmux("new-session", "-d", "-s", name, "cat");
    expect((await tms("context", "adopt", "Atreides / Arrakis", "--session", "impl-quotas")).exitCode).toBe(0);
  });

  test("Scenario: There is no groups view, with or without prefixes", async () => {
    const { p, configPath } = await open({ autoGroups: { prefixes: ["feat-", "review-"] } });
    expect(await showsContextsView(p, 5000)).toBe(true);
    // The prefixes are an unknown key like any other, quoted from the file.
    expect(await p.shows("using defaults")).toBe(true);
    expect(footer(p)).toContain(`config ${configPath} has errors: /: unknown key "autoGroups"; using defaults`);

    for (const t of await cycle(p)) expect(t).not.toMatch(/groups/i);

    // Without prefixes, the same two views.
    const plain = await open({});
    expect(await showsContextsView(plain.p, 5000)).toBe(true);
    for (const t of await cycle(plain.p)) expect(t).not.toMatch(/groups/i);
  });

  test("Scenario: A session nobody adopted is still found", async () => {
    const { p } = await open({});
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows(LOOSE)).toBe(true);
    const shown = rows(p.screen()).map((row) => row.replace(/\s{2,}[!·].*$/, ""));
    const lastHeading = Math.max(...shown.map((row, i) => (/^\s*[▾▸] /.test(row) ? i : -1)));
    expect(lastHeading).toBeGreaterThanOrEqual(0);
    // After the last heading, under its full name.
    expect(shown.findIndex((row) => row.trim() === LOOSE)).toBeGreaterThan(lastHeading);

    p.press("C-t");
    expect(await p.shows("┌─ all sessions ·")).toBe(true);
    expect(rows(p.screen()).some((row) => row.includes(LOOSE))).toBe(true);
  });

  test("Scenario: A configuration that still names the groups view", async () => {
    const listed = await open({ views: ["groups", "sessions"] });
    expect(await showsContextsView(listed.p, 5000)).toBe(true);
    expect(await listed.p.shows("using defaults")).toBe(true);
    // The warning for any unknown name in `views`: it lists the views that exist.
    expect(footer(listed.p)).toContain(
      `config ${listed.configPath} has errors: /views/0: must be one of "sessions", "contexts"; using defaults`,
    );

    const bound = await open({ keys: { groupsView: ["3"] } });
    expect(await showsContextsView(bound.p, 5000)).toBe(true);
    expect(await bound.p.shows("using defaults")).toBe(true);
    expect(footer(bound.p)).toContain(
      `config ${bound.configPath} has errors: /keys: unknown key "groupsView"; using defaults`,
    );

    // Nothing of tms's own about a groups view, or the prefixes it once needed.
    for (const line of [footer(listed.p), footer(bound.p)]) {
      expect(line).not.toMatch(/groups view|prefixes/i);
    }
  });
});

/** The picker without jump keys: a server of its own, so the rows here leave the tests above alone. */
describe.skipIf(!hasTmux)("the picker has no jump keys", () => {
  const keyless = startServer("tms-picker-no-jump-keys");
  const tms = cli(keyless);
  const LONG = "flagship-dauntless-geary-brings-the-alliance-fleet-home-through-syndic-space";
  const OTHERS = ["caladan", "arrakis", "kaitain", "salusa"];
  // Closed here, before the server they run against is killed.
  const pickers: Picker[] = [];
  /** A picker opened from `giedi`, so every other session is one the picker could switch to. */
  const open = async (config: unknown, width = 240) => {
    const runner = cli(keyless, { env: { XDG_STATE_HOME: tms.stateHome } });
    await Bun.write(runner.configPath, JSON.stringify(config));
    const p = picker(runner, keyless, { session: "giedi", width });
    pickers.push(p);
    return { p, configPath: runner.configPath };
  };
  /** How many characters of LONG its row shows: the picker cuts a long name in the middle, at "...". */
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
  /** The footer line with the config warning. */
  const footer = (p: Picker) => p.screen().split("\n").find((line) => line.includes("using defaults")) ?? "";
  /** The session pane's rows whole, the cursor marker first. */
  const paneRows = (screen: string) =>
    screen
      .split("\n")
      .slice(1)
      .map((line) => line.split("│")[1] ?? "")
      .filter((line) => line.trim() !== "" && !line.includes("─"));
  /** Rows that start with a mark such as "(3)" after the cursor marker. */
  const marked = (screen: string) => paneRows(screen).filter((row) => /^.\(\S\) /.test(row));

  afterAll(() => {
    for (const p of pickers) p.close();
    keyless.kill();
  });

  beforeAll(() => {
    for (const name of [LONG, ...OTHERS, "giedi"]) keyless.tmux("new-session", "-d", "-s", name, "cat");
  });

  test("Scenario: Rows carry no jump key and names get the width", async () => {
    // With the preview hidden the session pane takes the whole width: 40 columns, too few for LONG.
    const { p } = await open({}, 40);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows(LONG.slice(-6))).toBe(true);
    expect(marked(p.screen())).toEqual([]);
    // Four more than the 19 shown with jump keys.
    expect(shownOfLong(p.screen())).toBe(23);

    p.press("C-t");
    expect(await p.shows("┌─ all sessions ·")).toBe(true);
    expect(await p.shows(LONG.slice(-6))).toBe(true);
    expect(marked(p.screen())).toEqual([]);
    // Four more than the 16 shown with jump keys.
    expect(shownOfLong(p.screen())).toBe(20);
  });

  test("Scenario: A digit or letter no longer switches session", async () => {
    const { p } = await open({});
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("salusa")).toBe(true);
    const before = p.screen();
    const cursor = (screen: string) => paneRows(screen).find((row) => row.startsWith("▌"));
    expect(cursor(before)).toContain("giedi (current)");

    // "3" was a jump key, "w" too; neither is bound to an action. The key overview, opened after them,
    // shows they were read, and closing it again shows the picker as it was.
    p.press("3", "w", "?");
    expect(await p.shows("┌─ keys ")).toBe(true);
    p.press("?");
    expect(await until(() => !p.screen().includes("┌─ keys "))).toBe(true);
    // The view, the rows with the cursor on them, and the footer are as they were; the preview may have loaded since.
    const footerLine = (screen: string) => screen.trimEnd().split("\n").at(-1);
    expect(await showsContextsView(p, 0)).toBe(true);
    expect(cursor(p.screen())).toBe(cursor(before));
    expect(paneRows(p.screen())).toEqual(paneRows(before));
    expect(footerLine(p.screen())).toBe(footerLine(before));
  });

  test("Scenario: The key overview and the documentation do not mention jump keys", async () => {
    const { p } = await open({});
    expect(await showsContextsView(p, 5000)).toBe(true);
    p.press("?");
    expect(await p.shows("┌─ keys ")).toBe(true);
    expect(p.screen()).not.toContain("jump to the session");
    expect(p.screen()).not.toContain("(key)");
  });

  test("Scenario: A configuration that still sets jump keys", async () => {
    const { p, configPath } = await open({ hotkeys: { enabled: false, pool: "zxcv" } });
    // The defaults: the contexts view, with no jump keys either way.
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("using defaults")).toBe(true);
    expect(footer(p)).toContain(`config ${configPath} has errors: /: unknown key "hotkeys"; using defaults`);
    expect(marked(p.screen())).toEqual([]);
  });
});

describe.skipIf(!hasTmux)("a heading leads with its title", () => {
  const headed = startServer("tms-picker-headings");
  const tms = cli(headed);
  const SPICE = "Atreides / Arrakis / Spice quotas";
  const TITLE = "Quota rules for the harvesters";
  // Closed here, before the server they run against is killed.
  const pickers: Picker[] = [];
  const open = async (width: number) => {
    const p = picker(tms, headed, { session: "giedi", width });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("giedi")).toBe(true);
    await unfoldAll(p);
    return p;
  };
  /** The session pane's rows whole, the cursor marker first: each as wide as the pane's inside. */
  const paneRows = (screen: string) =>
    screen
      .split("\n")
      .slice(1)
      .map((line) => line.split("│")[1] ?? "")
      .filter((line) => line.trim() !== "" && !line.includes("─"));
  /**
   * A heading's text, without the cursor marker, its indent and the status column: the last `status`
   * columns of the row when given, else what follows a gap of two spaces or more.
   */
  const heading = (screen: string, starts: string, status?: number) =>
    paneRows(screen)
      .map((row) => (status === undefined ? row.replace(/\s{2,}[!·✓⋯].*$/, "") : row.slice(0, -status)).slice(1).trim())
      .find((row) => row.startsWith(`▾ ${starts}`) || row.startsWith(`▸ ${starts}`)) ?? "";

  afterAll(() => {
    for (const p of pickers) p.close();
    headed.kill();
  });

  beforeAll(async () => {
    for (const name of ["impl-quotas", "giedi"]) headed.tmux("new-session", "-d", "-s", name, "cat");
    expect((await tms("context", "adopt", SPICE, "--session", "impl-quotas")).exitCode).toBe(0);
    expect((await tms("context", "title", SPICE, TITLE)).exitCode).toBe(0);
    const pane = headed.tmux("display-message", "-p", "-t", "=impl-quotas:", "#{pane_id}");
    expect((await tms("agent", "status", "--pane", pane, "idle")).exitCode).toBe(0);
    await Bun.write(tms.configPath, "{}\n");
  });

  test("Scenario: A heading leads with the title", async () => {
    const p = await open(200);
    expect(await p.shows(`${TITLE} · Spice quotas`)).toBe(true);
    expect(heading(p.screen(), TITLE)).toBe(`▾ ${TITLE} · Spice quotas`);
  });

  test("Scenario: A heading leads with the title: the mark and the context key are dimmed, the title is not", async () => {
    // A dim colour no other part of the theme uses, so its escape sequence names it alone.
    const runner = cli(headed, { env: { XDG_STATE_HOME: tms.stateHome } });
    await Bun.write(runner.configPath, JSON.stringify({ theme: { dim: "#123456" } }));
    const p = picker(runner, headed, { session: "giedi", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    await unfoldAll(p);
    expect(await p.shows(`${TITLE} · Spice quotas`)).toBe(true);
    const DIM = "\x1b[38;2;18;52;86m";
    const row = p.styled().split("\n").find((line) => line.includes("Spice quotas")) ?? "";
    // The colour in force at each character: the last foreground set before it.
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

  test("Scenario: A context with no title is headed by its context key", async () => {
    const p = await open(200);
    expect(await p.shows("impl-quotas")).toBe(true);
    expect(heading(p.screen(), "Atreides")).toBe("▾ Atreides");
    expect(heading(p.screen(), "Arrakis")).toBe("▾ Arrakis");
  });

  test("Scenario: A heading that does not fit loses its context key first", async () => {
    // How wide the status column is, read off the idle session's badge: a gap, then the icon.
    const wide = await open(200);
    expect(await wide.shows("impl-quotas")).toBe(true);
    const sessionRow = paneRows(wide.screen()).find((row) => row.includes("impl-quotas")) ?? "";
    const status = sessionRow.length - sessionRow.lastIndexOf("·") + 1;
    // The heading sits two levels down: marker, indent of four, fold mark, its text, the status column,
    // and the border on each side.
    const fits = 2 + 1 + 4 + 2 + Bun.stringWidth(`${TITLE} · Spice quotas`) + status;

    // At exactly its width the heading shows its context key; one column narrower it loses it, whole.
    const exact = await open(fits);
    expect(heading(exact.screen(), TITLE, status)).toBe(`▾ ${TITLE} · Spice quotas`);
    const short = await open(fits - 1);
    expect(heading(short.screen(), TITLE, status)).toBe(`▾ ${TITLE}`);
    expect(paneRows(short.screen()).join("\n")).not.toContain("Spice quotas");

    // With the preview shown, the heading is fitted to the narrower session pane beside it.
    wide.press("p");
    expect(await wide.shows(`▾ ${TITLE} `)).toBe(true);
    expect(await until(() => heading(wide.screen(), TITLE, status) === `▾ ${TITLE}`)).toBe(true);
    wide.press("p");
    expect(await wide.shows(`${TITLE} · Spice quotas`)).toBe(true);

    // Narrower still, and folded: the title keeps its first word and ends in "…", and the count is whole.
    const narrow = await open(fits - 20);
    narrow.press("Home", "Down", "Down");
    expect(await narrow.shows(`▌    ▾ Quota`)).toBe(true);
    narrow.press("h");
    expect(await narrow.shows("▸ Quota")).toBe(true);
    const folded = heading(narrow.screen(), "Quota", status);
    expect(folded).toMatch(/^▸ Quota rules for .*… \(1\)$/);
    expect(folded).not.toContain("Spice quotas");
  });

  test("Scenario: Search finds a heading by its title or by its context key", async () => {
    const wide = await open(200);
    expect(await wide.shows("impl-quotas")).toBe(true);
    const sessionRow = paneRows(wide.screen()).find((row) => row.includes("impl-quotas")) ?? "";
    const status = sessionRow.length - sessionRow.lastIndexOf("·") + 1;
    // One column too narrow for the heading's context key: the row drops it (see the scenario above).
    const short = await open(2 + 1 + 4 + 2 + Bun.stringWidth(`${TITLE} · Spice quotas`) + status - 1);
    expect(heading(short.screen(), TITLE, status)).toBe(`▾ ${TITLE}`);
    /** The rows on screen, without the cursor marker and the status column. */
    const shown = () => paneRows(short.screen()).map((row) => row.slice(1, -status).trim());
    const kept = ["▾ Atreides", "▾ Arrakis", `▾ ${TITLE}`, "impl-quotas"];

    // By its title: the heading, the headings above it and its session; the session in no context is gone.
    short.press("/", "harvesters");
    expect(await short.shows("/harvesters")).toBe(true);
    expect(await until(() => !shown().includes("giedi"))).toBe(true);
    expect(shown()).toEqual(kept);

    // By its context key, which the row does not show.
    short.press("C-u", "spice");
    expect(await short.shows("/spice")).toBe(true);
    expect(await until(() => !shown().includes("giedi"))).toBe(true);
    expect(shown()).toEqual(kept);
    expect(paneRows(short.screen()).join("\n")).not.toContain("Spice quotas");
  });
});

/** One order, by name: a server of its own, so the contexts here leave the tests above alone. */
describe.skipIf(!hasTmux)("the contexts view goes by name", () => {
  const named = startServer("tms-picker-by-name");
  const tms = cli(named);
  // Closed here, before the server they run against is killed.
  const pickers: Picker[] = [];
  const open = async () => {
    const p = picker(tms, named, { session: "giedi", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("giedi")).toBe(true);
    await unfoldAll(p);
    return p;
  };
  /** The rows on screen: no cursor marker, no status column. */
  const shown = (p: Picker) => rows(p.screen()).map((row) => row.replace(/\s{2,}[!·✓⋯].*$/, "").replace(/^▌/, ""));
  const pane = (name: string) => named.tmux("display-message", "-p", "-t", `=${name}:`, "#{pane_id}");

  afterAll(() => {
    for (const p of pickers) p.close();
    named.kill();
  });

  beforeAll(async () => {
    const members = [
      ["b-work", "Atreides"],
      ["a-work", "Atreides"],
      ["sietch-survey", "Atreides / Fremen"],
      ["water-count", "Atreides / Fremen"],
      ["arrakeen-docs", "Atreides / Palace"],
      ["plan-ten", "Planning 10"],
      ["plan-nine", "planning 9"],
      ["plan-hundred", "Planning 100"],
      ["wanderers", "Aaa"],
      ["zzz-notes", "Zzz"],
    ] as const;
    for (const name of [...members.map(([name]) => name), "giedi"]) named.tmux("new-session", "-d", "-s", name, "cat");
    for (const [name, path] of members) expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
    for (const [path, title] of [
      ["Atreides / Fremen", "Zensunni"],
      ["Atreides / Palace", "Arrakeen"],
      ["Aaa", "Zensunni wanderers"],
    ] as const) {
      expect((await tms("context", "title", path, title)).exitCode).toBe(0);
    }
    for (const [name] of members) expect((await tms("agent", "status", "--pane", pane(name), "idle")).exitCode).toBe(0);
    await Bun.write(tms.configPath, "{}\n");
  });

  /** The rows from the heading `start` to the row before `end`. */
  const between = (rowsShown: string[], start: string, end: string) =>
    rowsShown.slice(rowsShown.indexOf(start), rowsShown.indexOf(end));

  test("Scenario: Everything is ordered by name", async () => {
    const p = await open();
    // Unfolded by `open`, which unfolds every heading.
    expect(between(shown(p), "▾ Atreides", "▾ planning 9")).toEqual([
      "▾ Atreides",
      "    a-work",
      "    b-work",
      "  ▾ Arrakeen · Palace",
      "      arrakeen-docs",
      "  ▾ Zensunni · Fremen",
      "      sietch-survey",
      "      water-count",
    ]);
  });

  test("Scenario: Case is ignored and numbers are ordered as numbers", async () => {
    const p = await open();
    const headings = shown(p).filter((row) => /^▾ planning/i.test(row));
    expect(headings).toEqual(["▾ planning 9", "▾ Planning 10", "▾ Planning 100"]);
  });

  test("Scenario: A heading is ordered by the text it shows", async () => {
    const p = await open();
    const top = shown(p).filter((row) => row.startsWith("▾ ") || /^ {2}[^\s▾▸]/.test(row));
    expect(top).toEqual([
      "▾ Atreides",
      "▾ planning 9",
      "▾ Planning 10",
      "▾ Planning 100",
      "▾ Zensunni wanderers · Aaa",
      "▾ Zzz",
      "  giedi (current)",
    ]);
  });

  test("Scenario: A session that needs attention does not move", async () => {
    const before = await open();
    const order = shown(before);
    expect(order.indexOf("  ▾ Zensunni · Fremen")).toBeGreaterThan(order.indexOf("  ▾ Arrakeen · Palace"));
    before.close();

    // The picker does not reload on its own: closed, the state set, and opened again.
    expect((await tms("agent", "status", "--pane", pane("water-count"), "waiting")).exitCode).toBe(0);
    try {
      const after = await open();
      expect(await after.shows("!")).toBe(true);
      // Every row is where it was: "Zensunni" still below "Arrakeen", "water-count" still after "sietch-survey".
      expect(shown(after)).toEqual(order);
      const WAITING = "247;118;142"; // #f7768e, the waiting state's default colour.
      const row = after.styled().split("\n").find((line) => line.includes("Fremen")) ?? "";
      expect(foregroundAt(row, row.indexOf("Zensunni"))).toBe(WAITING);
    } finally {
      expect((await tms("agent", "status", "--pane", pane("water-count"), "idle")).exitCode).toBe(0);
    }
  });
});

/** Folds on opening: a server of its own, so the contexts and states here leave the tests above alone. */
describe.skipIf(!hasTmux)("the contexts view opens folded except on the way to the current session", () => {
  const folded = startServer("tms-picker-open-folded");
  const tms = cli(folded);
  // Closed here, before the server they run against is killed.
  const pickers: Picker[] = [];
  const open = async (session: string, runner: Cli = tms) => {
    const p = picker(runner, folded, { session, width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows(session)).toBe(true);
    return p;
  };
  /** The rows on screen: no cursor marker, no status column. */
  const shown = (p: Picker) => rows(p.screen()).map((row) => row.replace(/\s{2,}[!·✓⋯].*$/, "").replace(/^▌/, ""));
  /** The heading rows on screen, trimmed: fold mark, text and count. */
  const headings = (p: Picker) => shown(p).map((row) => row.trim()).filter((row) => /^[▾▸] /.test(row));
  const pane = (name: string) => folded.tmux("display-message", "-p", "-t", `=${name}:`, "#{pane_id}");

  afterAll(() => {
    for (const p of pickers) p.close();
    folded.kill();
  });

  beforeAll(async () => {
    const members = [
      ["impl-quotas", "Atreides / Arrakis"],
      ["caladan-docs", "Atreides / Caladan"],
      ["feyd", "Harkonnen"],
      ["rabban", "Harkonnen"],
    ] as const;
    for (const name of [...members.map(([name]) => name), "giedi"]) folded.tmux("new-session", "-d", "-s", name, "cat");
    for (const [name, path] of members) expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
    for (const [name] of members) {
      const state = name === "rabban" ? "waiting" : "idle";
      expect((await tms("agent", "status", "--pane", pane(name), state)).exitCode).toBe(0);
    }
    await Bun.write(tms.configPath, "{}\n");
  });

  test("Scenario: Only the way to my session is unfolded", async () => {
    const p = await open("impl-quotas");
    // The way to the session is open and the session is on screen, with the cursor on it.
    expect(shown(p).slice(0, 3)).toEqual(["▾ Atreides", "  ▾ Arrakis", "      impl-quotas (current)"]);
    expect(p.screen()).toMatch(/▌\s*impl-quotas \(current\)/);
    // Every other context is folded, with its count, and none of its sessions is on screen.
    expect(headings(p)).toEqual(["▾ Atreides", "▾ Arrakis", "▸ Caladan (1)", "▸ Harkonnen (2)"]);
    for (const name of ["caladan-docs", "feyd", "rabban"]) expect(p.screen()).not.toContain(name);
  });

  test("Scenario: Folds are not remembered", async () => {
    const first = await open("impl-quotas");
    const onHarkonnen = () => /▌▸ Harkonnen/.test(first.screen());
    for (let i = 0; i < 10 && !onHarkonnen(); i++) {
      first.press("Down");
      await until(onHarkonnen, 300);
    }
    expect(onHarkonnen()).toBe(true);
    first.press("l");
    expect(await first.shows("rabban")).toBe(true);
    expect(headings(first)).toContain("▾ Harkonnen");
    first.close();

    const again = await open("impl-quotas");
    expect(headings(again)).toContain("▸ Harkonnen (2)");
    for (const name of ["feyd", "rabban"]) expect(again.screen()).not.toContain(name);
  });

  test("Scenario: From a session in no context, everything is folded", async () => {
    const p = await open("giedi");
    expect(headings(p)).toEqual(["▸ Atreides (2)", "▸ Harkonnen (2)"]);
    for (const name of ["impl-quotas", "caladan-docs", "feyd", "rabban"]) expect(p.screen()).not.toContain(name);
    // The cursor is on the current session.
    expect(p.screen()).toMatch(/▌\s*giedi \(current\)/);
  });

  test("Scenario: A folded heading still shows that something under it needs me", async () => {
    const p = await open("impl-quotas");
    const WAITING = "247;118;142"; // #f7768e, the waiting state's default colour.
    const row = rows(p.screen()).find((r) => r.includes("Harkonnen")) ?? "";
    // Folded, with the waiting state's mark and its age.
    expect(row).toMatch(/^\s*▸ Harkonnen \(2\)\s{2,}! \d+[smhd]\b/);
    const styled = p.styled().split("\n").find((line) => line.includes("Harkonnen")) ?? "";
    expect(foregroundAt(styled, styled.indexOf("Harkonnen"))).toBe(WAITING);
  });

  test("Scenario: Creating a session unfolds nothing", async () => {
    // Stays in the picker after creating a session.
    const runner = cli(folded, { env: { XDG_STATE_HOME: tms.stateHome } });
    await Bun.write(runner.configPath, JSON.stringify({ newSession: { switch: false } }));
    const p = await open("giedi", runner);
    // "Atreides" unfolded by key; "Arrakis", "Caladan" and "Harkonnen" stay folded.
    p.press("Home");
    expect(await p.shows("▌▸ Atreides")).toBe(true);
    p.press("l");
    expect(await p.shows("▸ Arrakis (1)")).toBe(true);
    const before = headings(p);
    expect(before).toEqual(["▾ Atreides", "▸ Arrakis (1)", "▸ Caladan (1)", "▸ Harkonnen (2)"]);

    try {
      p.press("n", "courageous", "Enter");
      expect(await p.shows("courageous")).toBe(true);
      // The cursor is on the new session, and the folds are as they were.
      expect(await until(() => /▌\s*courageous/.test(p.screen()))).toBe(true);
      expect(headings(p)).toEqual(before);
    } finally {
      folded.run("kill-session", "-t", "=courageous");
    }
  });
});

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
/** Moves the cursor down to the row `label`, from the first row. */
const goTo = async (p: Picker, label: string) => {
  p.press("Home");
  for (let i = 0; i < 12 && !(await cursorOn(p, label, 300)); i++) p.press("Down");
  expect(await cursorOn(p, label)).toBe(true);
};
/**
 * Forgets the remembered scope in the store of `tms`, so that the picker opens at everything. The tests
 * of one server share its store, and the picker remembers the scope it was left in.
 */
function forgetScope(tms: Cli) {
  const db = openStore({ XDG_STATE_HOME: tms.stateHome });
  try {
    remember(db, { scope: [] });
  } finally {
    db.close();
  }
}

/** The scope of the contexts view: a server of its own, so the contexts here leave the tests above alone. */
describe.skipIf(!hasTmux)("narrow, widen and reset the contexts view", () => {
  const scoped = startServer("tms-picker-scope");
  const tms = cli(scoped);
  const pickers: Picker[] = [];
  const open = async () => {
    forgetScope(tms);
    const p = picker(tms, scoped, { session: "giedi", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("giedi")).toBe(true);
    return p;
  };
  /** Opens and closes the key overview: once it has closed, every key pressed before it has been read. */
  const settle = async (p: Picker) => {
    p.press("?");
    expect(await p.shows("┌─ keys ")).toBe(true);
    p.press("?");
    expect(await until(() => !p.screen().includes("┌─ keys "))).toBe(true);
  };

  afterAll(() => {
    for (const p of pickers) p.close();
    scoped.kill();
  });

  beforeAll(async () => {
    const members = [
      ["impl-quotas", "Atreides / Arrakis"],
      ["harvest-ops", "Atreides / Arrakis"],
      ["quota-rules", "Atreides / Arrakis / Spice quotas"],
      ["caladan-docs", "Atreides / Caladan"],
      ["feyd", "Harkonnen"],
    ] as const;
    for (const name of [...members.map(([name]) => name), "giedi"]) scoped.tmux("new-session", "-d", "-s", name, "cat");
    for (const [name, path] of members) expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
    expect((await tms("context", "title", "Atreides / Arrakis", "Spice operations")).exitCode).toBe(0);
    await Bun.write(tms.configPath, "{}\n");
  });

  test("Scenario: The scope keys do nothing where they would change nothing", async () => {
    const p = await open();
    const before = shown(p);
    expect(before).toEqual([" ▸ Atreides (4)", " ▸ Harkonnen (1)", "▌  giedi (current)"]);

    // At everything: L on a session in no context, H and 0 each leave the screen as it was.
    for (const key of ["L", "H", "0"]) {
      p.press(key);
      await settle(p);
      expect(shown(p)).toEqual(before);
    }

    // In the search input, they are typed into the query.
    p.press("/", "L", "H", "0");
    expect(await p.shows("/LH0")).toBe(true);
    p.press("C-u", "e");
    expect(await p.shows("/e")).toBe(true);
    // Leaving the input keeps the query in place; with it, none of the three changes the rows.
    p.press("Escape");
    expect(await p.shows("/e · esc clears")).toBe(true);
    await goTo(p, "▾ Atreides");
    const filtered = shown(p);
    expect(filtered).toContain("▌▾ Atreides");
    for (const key of ["L", "H", "0"]) {
      p.press(key);
      await settle(p);
      expect(shown(p)).toEqual(filtered);
    }

    // Once the query is cleared, L on a heading narrows.
    p.press("Escape");
    expect(await until(() => !p.screen().includes("esc clears"))).toBe(true);
    expect(await cursorOn(p, "▸ Atreides (4)")).toBe(true);
    p.press("L");
    expect(await until(() => labels(p)[0] === "▸ Caladan (1)")).toBe(true);
    expect(labels(p)).toEqual(["▸ Caladan (1)", "▸ Spice operations · Arrakis (3)"]);
  }, 30_000);

  /** The session pane's top border, whose title is the contexts view's. */
  const top = (p: Picker) => p.screen().split("\n")[0] ?? "";

  test("Scenario: Narrow, widen and reset", async () => {
    const p = await open();
    // At everything, the title names no scope.
    expect(top(p)).toMatch(/^┌─+┐$/);
    // My cursor on "Arrakis" inside "Atreides", titled "Spice operations".
    await goTo(p, "▸ Atreides (4)");
    p.press("l");
    expect(await p.shows("▸ Spice operations · Arrakis (3)")).toBe(true);
    await goTo(p, "▸ Spice operations · Arrakis (3)");

    // L: only the sessions of "Arrakis" and the contexts inside it, with no heading for "Arrakis" itself,
    // and the title says the path, then the scope's title.
    p.press("L");
    expect(await until(() => labels(p)[0] === "harvest-ops")).toBe(true);
    expect(labels(p)).toEqual(["harvest-ops", "impl-quotas", "▸ Spice quotas (1)"]);
    expect(await until(() => /^┌─ Atreides \/ Arrakis · Spice operations ─+┐$/.test(top(p)))).toBe(true);

    // H: only the sessions of "Atreides" and the contexts inside it, the cursor on the heading of "Arrakis";
    // "Atreides" has no title, so the title is its path alone.
    p.press("H");
    expect(await until(() => labels(p)[0] === "▸ Caladan (1)")).toBe(true);
    expect(labels(p)).toEqual(["▸ Caladan (1)", "▸ Spice operations · Arrakis (3)"]);
    expect(await cursorOn(p, "▸ Spice operations · Arrakis (3)")).toBe(true);
    expect(await until(() => /^┌─ Atreides ─+┐$/.test(top(p)))).toBe(true);

    // L on a session of "Arrakis", then 0: all contexts, the sessions in no context after them, no scope named.
    p.press("l");
    expect(await p.shows("impl-quotas")).toBe(true);
    await goTo(p, "impl-quotas");
    p.press("L");
    expect(await until(() => labels(p)[0] === "harvest-ops")).toBe(true);
    expect(await until(() => top(p).includes("Atreides / Arrakis · Spice operations"))).toBe(true);
    p.press("0");
    expect(await until(() => labels(p)[0] === "▾ Atreides")).toBe(true);
    // The folds as they were left: "Atreides" and "Arrakis" unfolded by hand.
    expect(labels(p)).toEqual([
      "▾ Atreides",
      "▸ Caladan (1)",
      "▾ Spice operations · Arrakis",
      "harvest-ops",
      "impl-quotas",
      "▸ Spice quotas (1)",
      "▸ Harkonnen (1)",
      "giedi (current)",
    ]);
    expect(await until(() => /^┌─+┐$/.test(top(p)))).toBe(true);
  }, 30_000);

  test("narrow, widen and reset move the scope, the cursor with it, and leave the folds", async () => {
    const p = await open();
    // Atreides unfolded by hand, Arrakis left folded.
    await goTo(p, "▸ Atreides (4)");
    p.press("l");
    expect(await p.shows("▸ Spice operations · Arrakis (3)")).toBe(true);
    await goTo(p, "▸ Spice operations · Arrakis (3)");

    // Narrowed to Arrakis: its sessions and the contexts inside it, at the left edge, with no row for
    // Arrakis, and the cursor on the first row.
    p.press("L");
    expect(await until(() => labels(p)[0] === "harvest-ops")).toBe(true);
    expect(shown(p)).toEqual(["▌  harvest-ops", "   impl-quotas", " ▸ Spice quotas (1)"]);

    // Widened to Atreides: the cursor on the heading just left, still folded.
    p.press("H");
    expect(await until(() => labels(p)[0] === "▸ Caladan (1)")).toBe(true);
    expect(shown(p)).toEqual([" ▸ Caladan (1)", "▌▸ Spice operations · Arrakis (3)"]);

    // L on a session narrows to its context; L again there changes nothing.
    p.press("l");
    expect(await p.shows("impl-quotas")).toBe(true);
    await goTo(p, "impl-quotas");
    p.press("L");
    expect(await until(() => labels(p)[0] === "harvest-ops")).toBe(true);
    expect(labels(p)).toEqual(["harvest-ops", "impl-quotas", "▸ Spice quotas (1)"]);
    await goTo(p, "impl-quotas");
    p.press("L");
    await settle(p);
    expect(labels(p)).toEqual(["harvest-ops", "impl-quotas", "▸ Spice quotas (1)"]);

    // Reset: every top-level heading is back, the cursor on the one that held the scope, the folds as left.
    p.press("0");
    expect(await until(() => labels(p)[0] === "▾ Atreides")).toBe(true);
    expect(labels(p)).toEqual([
      "▾ Atreides",
      "▸ Caladan (1)",
      "▾ Spice operations · Arrakis",
      "harvest-ops",
      "impl-quotas",
      "▸ Spice quotas (1)",
      "▸ Harkonnen (1)",
      "giedi (current)",
    ]);
    expect(await cursorOn(p, "▾ Atreides")).toBe(true);
  }, 30_000);
});

/** The title of a narrowed view that does not fit: a server of its own, for a context with a long title. */
describe.skipIf(!hasTmux)("the title of a narrowed contexts view", () => {
  const long = startServer("tms-picker-scope-title");
  const tms = cli(long);
  const pickers: Picker[] = [];
  const PATH = "Atreides / Arrakis / Spice quotas";
  const TITLE = "Quota rules for the harvesters of the deep desert";

  afterAll(() => {
    for (const p of pickers) p.close();
    long.kill();
  });

  beforeAll(async () => {
    for (const name of ["quota-rules", "giedi"]) long.tmux("new-session", "-d", "-s", name, "cat");
    expect((await tms("context", "adopt", PATH, "--session", "quota-rules")).exitCode).toBe(0);
    expect((await tms("context", "title", PATH, TITLE)).exitCode).toBe(0);
    await Bun.write(tms.configPath, "{}\n");
  });

  /** Opens the picker at `width` from a session of "Spice quotas", and narrows to it with L on that session. */
  const narrowed = async (width: number) => {
    forgetScope(tms);
    const p = picker(tms, long, { session: "quota-rules", width });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    // The cursor opens on my session, with the way to it unfolded; at 30 columns its name is cut.
    expect(await until(() => /▌\s+[^\s▸▾]/.test(p.screen()))).toBe(true);
    p.press("L");
    expect(await until(() => !/^┌─+┐/.test(p.screen()))).toBe(true);
    // The title between the border's first dash and its last, without the spaces around it.
    const border = p.screen().split("\n")[0]!;
    const title = border.match(/^┌─ (.*) ─+┐$/)?.[1];
    expect(title).toBeDefined();
    return { p, title: title!, border };
  };

  test("Scenario: A title too long for the view", async () => {
    // 60 columns: the path fits, the scope's title does not, and is cut at its end.
    const wide = await narrowed(60);
    expect(wide.title.startsWith(`${PATH} · Quota rules`)).toBe(true);
    expect(wide.title.endsWith("…")).toBe(true);
    expect(TITLE.startsWith(wide.title.slice(`${PATH} · `.length, -1))).toBe(true);
    // Fitted to the border: one dash is left on each side of the title, so the border cuts nothing.
    expect(Bun.stringWidth(wide.border)).toBe(60);
    expect(wide.border).toMatch(/ ─┐$/);

    // 30 columns: not even the path fits. The scope's title is gone, and the path is cut from its start.
    const narrow = await narrowed(30);
    expect(narrow.title.startsWith("…")).toBe(true);
    expect(narrow.title.endsWith("Spice quotas")).toBe(true);
    expect(narrow.title).not.toContain("·");
    expect(PATH.endsWith(narrow.title.slice(1))).toBe(true);
    expect(Bun.stringWidth(narrow.border)).toBe(30);
  }, 30_000);
});

/** What needs me outside the scope: a server of its own, so the states here leave the tests above alone. */
describe.skipIf(!hasTmux)("the title counts what needs me outside the scope", () => {
  const outside = startServer("tms-picker-scope-count");
  const tms = cli(outside);
  const pickers: Picker[] = [];
  const pane = (session: string) => outside.tmux("display-message", "-p", "-t", `=${session}:`, "#{pane_id}");
  const status = async (session: string, state: string) =>
    expect((await tms("agent", "status", "--pane", pane(session), state)).exitCode).toBe(0);
  /** The session pane's top border, whose title is the view's. */
  const top = (p: Picker) => p.screen().split("\n")[0] ?? "";
  /** The title between the border's first dash and its last, without the spaces around it. */
  const title = (p: Picker) => top(p).match(/^┌─ (.*?) ─+┐$/)?.[1] ?? "";
  /** A picker opened from giedi, in no context, and narrowed to "Atreides" with L on its heading, the first row. */
  const open = async (width = 200) => {
    forgetScope(tms);
    const p = picker(tms, outside, { session: "giedi", width });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    // The rows are loaded once the last one is on screen; it is short enough to fit at every width here.
    expect(await p.shows("salusa")).toBe(true);
    p.press("Home");
    expect(await until(() => /▌▸ Atr/.test(p.screen()))).toBe(true);
    p.press("L");
    expect(await until(() => title(p) !== "")).toBe(true);
    return p;
  };

  afterAll(() => {
    for (const p of pickers) p.close();
    outside.kill();
  });

  beforeAll(async () => {
    const members = [
      ["impl-quotas", "Atreides / Arrakis"],
      ["caladan-docs", "Atreides / Caladan"],
      ["feyd", "Harkonnen"],
    ] as const;
    // Agent panes run something other than a shell, or their markers count as left over.
    for (const name of [...members.map(([name]) => name), "giedi", "salusa"]) outside.tmux("new-session", "-d", "-s", name, "cat");
    for (const [name, path] of members) expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
    await Bun.write(tms.configPath, "{}\n");
  });

  // States are put back after every test, so a failure in one leaves the next alone.
  afterEach(async () => {
    for (const name of ["feyd", "salusa", "impl-quotas"]) await status(name, "idle");
    await Bun.write(tms.configPath, "{}\n");
  });

  test("Scenario: The title counts what needs me outside the scope", async () => {
    // A waiting session inside "Harkonnen", one in no context, and one inside the scope, which is not counted.
    await status("feyd", "waiting");
    await status("salusa", "waiting");
    await status("impl-quotas", "waiting");
    const counted = await open();
    expect(await until(() => title(counted) === "Atreides · 2 outside need you")).toBe(true);
    counted.close();

    // The same with a configuration that turns pinning off in the sessions view.
    await Bun.write(tms.configPath, JSON.stringify({ sessions: { pinNeedsMe: false } }));
    try {
      const unpinned = await open();
      expect(await until(() => title(unpinned) === "Atreides · 2 outside need you")).toBe(true);
      unpinned.close();
    } finally {
      await Bun.write(tms.configPath, "{}\n");
    }

    // At a narrow width the count is still whole; the path gives way to it.
    const narrow = await open(30);
    expect(await until(() => title(narrow).endsWith(" · 2 outside need you"))).toBe(true);
    expect(Bun.stringWidth(top(narrow))).toBe(30);
    narrow.close();
    // Narrower still, with no room for the path: the count stands alone, with no mark before it.
    const narrowest = await open(24);
    expect(await until(() => title(narrowest) === "2 outside need you")).toBe(true);
    narrowest.close();

    // One alone is counted in the singular.
    await status("salusa", "idle");
    const one = await open();
    expect(await until(() => title(one) === "Atreides · 1 outside needs you")).toBe(true);
    one.close();

    // With neither needing attention, the title is the path and nothing after it.
    await status("feyd", "idle");
    const none = await open();
    expect(await until(() => title(none) === "Atreides")).toBe(true);
    none.close();
  }, 30_000);

  test("Scenario: The sessions view has no scope", async () => {
    await status("feyd", "waiting");
    const p = await open();
    expect(await until(() => title(p) === "Atreides · 1 outside needs you")).toBe(true);
    p.press("C-t");
    expect(await until(() => title(p).startsWith("all sessions"))).toBe(true);
    // Every session, also those outside "Atreides", and a title with neither the scope nor a count.
    for (const name of ["caladan-docs", "feyd", "impl-quotas", "salusa"]) expect(await p.shows(name)).toBe(true);
    expect(title(p)).toMatch(/^all sessions · [^·]+$/);
    expect(title(p)).not.toContain("Atreides");
    expect(title(p)).not.toContain("outside");
  }, 30_000);
});

/**
 * The scope outlives the picker and the tmux server it ran on. The store is kept outside every server's
 * directory, and a restart of tmux is a second server whose sessions carry the ids of the first's: a
 * session is a member of a context by its id (`@tms_id`), so they are the same members.
 */
describe.skipIf(!hasTmux)("the picker remembers the scope", () => {
  const kept = mkdtempSync(join(tmpdir(), "tms-picker-scope-kept-"));
  const env = { XDG_STATE_HOME: join(kept, "state"), TMS_CONFIG_PATH: join(kept, "config.json") };
  const servers: Server[] = [];
  const pickers: Picker[] = [];
  const members = [
    ["harvest-ops", "Atreides / Arrakis"],
    ["quota-rules", "Atreides / Arrakis / Spice quotas"],
    ["caladan-docs", "Atreides / Caladan"],
    ["feyd", "Harkonnen"],
  ] as const;
  const names = [...members.map(([name]) => name), "giedi"];
  /** Each session's id, from the first server, given to the sessions of the servers after it. */
  const ids = new Map<string, string>();
  let server: Server;
  let tms: Cli;

  /** A tmux server of its own with every session in it, as after a restart of tmux. */
  const restart = () => {
    server = startServer("tms-picker-scope-kept");
    servers.push(server);
    tms = cli(server, { env });
    for (const name of names) {
      server.tmux("new-session", "-d", "-s", name, "cat");
      const id = ids.get(name);
      if (id) server.tmux("set-option", "-t", `=${name}:`, "@tms_id", id);
    }
  };
  /** The picker, opened from `session` on the current server with the kept state and config, once `row` is on screen. */
  const open = async (session: string, row: string) => {
    const p = picker(tms, server, { session, width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows(row, 5000)).toBe(true);
    return p;
  };
  /** The session pane's top border, whose title is the view's. */
  const title = (p: Picker) => p.screen().split("\n")[0]!.match(/^┌─ (.*?) ─+┐$/)?.[1] ?? "";
  const rememberedScope = () => {
    const db = openStore({ XDG_STATE_HOME: env.XDG_STATE_HOME });
    try {
      return readRemembered(db).scope;
    } finally {
      db.close();
    }
  };

  beforeAll(async () => {
    await Bun.write(env.TMS_CONFIG_PATH, "{}\n");
    restart();
    for (const [name, path] of members) expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
    for (const name of names) {
      const id = server.tmux("show-options", "-qv", "-t", `=${name}:`, "@tms_id");
      if (id) ids.set(name, id);
    }
    // Every member has an id to carry over.
    expect(members.every(([name]) => ids.has(name))).toBe(true);
  });

  afterAll(() => {
    for (const p of pickers) p.close();
    for (const s of servers) s.kill();
    rmSync(kept, { recursive: true, force: true });
  });

  test("Scenario: The scope is remembered, even when I am elsewhere", async () => {
    // Narrowed to "Atreides" from giedi, in no context.
    const first = await open("giedi", "▸ Atreides (3)");
    await goTo(first, "▸ Atreides (3)");
    first.press("L");
    expect(await until(() => title(first) === "Atreides")).toBe(true);
    // The scope is written when it changes, not on closing; the write is not awaited by the key.
    expect(await until(() => rememberedScope().join("/") === "Atreides")).toBe(true);
    first.close();

    // tmux restarted, and the picker opened from a session of "Harkonnen", reached without the picker.
    server.kill();
    restart();
    const again = await open("feyd", "▸ Caladan (1)");
    expect(await until(() => title(again) === "Atreides")).toBe(true);
    // Only what is in "Atreides", all of it folded, and my session is not on screen.
    expect(labels(again)).toEqual(["▸ Arrakis (2)", "▸ Caladan (1)"]);
    expect(again.screen()).not.toContain("feyd");
    expect(await cursorOn(again, "▸ Arrakis (2)")).toBe(true);
    again.close();
  }, 30_000);

  test("Scenario: Inside the scope, the way to my session is unfolded", async () => {
    expect(rememberedScope()).toEqual(["Atreides"]);
    const p = await open("quota-rules", "▸ Caladan (1)");
    expect(await until(() => title(p) === "Atreides")).toBe(true);
    // "Arrakis" and "Spice quotas" are unfolded, the cursor is on my session, "Caladan" is folded.
    expect(await cursorOn(p, "quota-rules (current)")).toBe(true);
    expect(labels(p)).toEqual(["▾ Arrakis", "harvest-ops", "▾ Spice quotas", "quota-rules (current)", "▸ Caladan (1)"]);
    p.close();
  }, 30_000);

  test("Scenario: A remembered scope that is gone falls back upwards", async () => {
    // Narrowed to "Arrakis", inside "Atreides".
    const first = await open("giedi", "▸ Arrakis (2)");
    await goTo(first, "▸ Arrakis (2)");
    first.press("L");
    expect(await until(() => title(first) === "Atreides / Arrakis")).toBe(true);
    expect(await until(() => rememberedScope().join("/") === "Atreides/Arrakis")).toBe(true);
    first.close();

    // The last members of "Arrakis" are released, its own and the one in the context inside it, while
    // "Atreides" still has "caladan-docs".
    for (const name of ["harvest-ops", "quota-rules"]) {
      expect((await tms("context", "release", "--session", name)).exitCode).toBe(0);
    }
    const fallen = await open("giedi", "▸ Caladan (1)");
    expect(await until(() => title(fallen) === "Atreides")).toBe(true);
    expect(labels(fallen)).toEqual(["▸ Caladan (1)"]);
    // Closed without a scope key: the fallback is not written, the remembered path is what it was.
    fallen.close();
    expect(rememberedScope()).toEqual(["Atreides", "Arrakis"]);

    // So a context that comes back is the scope again.
    expect((await tms("context", "adopt", "Atreides / Arrakis", "--session", "harvest-ops")).exitCode).toBe(0);
    const back = await open("giedi", "harvest-ops");
    expect(await until(() => title(back) === "Atreides / Arrakis")).toBe(true);
    expect(labels(back)).toEqual(["harvest-ops"]);
    back.close();
  }, 30_000);

  test("widen from a scope that fell back goes one level up from what is on screen, and is remembered", async () => {
    expect((await tms("context", "release", "--session", "harvest-ops")).exitCode).toBe(0);
    const p = await open("giedi", "▸ Caladan (1)");
    expect(await until(() => title(p) === "Atreides")).toBe(true);
    p.press("H");
    expect(await until(() => title(p) === "" && labels(p)[0] === "▸ Atreides (1)")).toBe(true);
    expect(await until(() => rememberedScope().length === 0)).toBe(true);
    p.close();
  }, 30_000);
});

/** A change of context key from the command line, between two pickers that share a kept state home. */
describe.skipIf(!hasTmux)("the remembered scope follows a renamed context", () => {
  const kept = mkdtempSync(join(tmpdir(), "tms-picker-scope-renamed-"));
  const env = { XDG_STATE_HOME: join(kept, "state"), TMS_CONFIG_PATH: join(kept, "config.json") };
  const server = startServer("tms-picker-scope-renamed");
  const tms = cli(server, { env });
  const pickers: Picker[] = [];
  const members = [
    ["harvest-ops", "Atreides / Arrakis"],
    ["stilgar", "Atreides / Arrakis / Sietch"],
    ["caladan-docs", "Atreides / Caladan"],
  ] as const;
  const open = async (row: string) => {
    const p = picker(tms, server, { session: "giedi", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows(row, 5000)).toBe(true);
    return p;
  };
  /** The session pane's top border, whose title is the view's. */
  const title = (p: Picker) => p.screen().split("\n")[0]!.match(/^┌─ (.*?) ─+┐$/)?.[1] ?? "";
  const rememberedScope = () => {
    const db = openStore({ XDG_STATE_HOME: env.XDG_STATE_HOME });
    try {
      return readRemembered(db).scope;
    } finally {
      db.close();
    }
  };

  beforeAll(async () => {
    await Bun.write(env.TMS_CONFIG_PATH, "{}\n");
    for (const name of [...members.map(([name]) => name), "giedi"]) server.tmux("new-session", "-d", "-s", name, "cat");
    for (const [name, path] of members) expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
  });

  afterAll(() => {
    for (const p of pickers) p.close();
    server.kill();
    rmSync(kept, { recursive: true, force: true });
  });

  test("Scenario: The scope follows a renamed context", async () => {
    // Narrowed to "Atreides / Arrakis / Sietch", one level at a time, and the picker closed.
    const first = await open("▸ Atreides (3)");
    for (const heading of ["▸ Atreides (3)", "▸ Arrakis (2)", "▸ Sietch (1)"]) {
      await goTo(first, heading);
      first.press("L");
      expect(await until(() => !labels(first).includes(heading))).toBe(true);
    }
    expect(await until(() => title(first) === "Atreides / Arrakis / Sietch")).toBe(true);
    expect(await until(() => rememberedScope().join("/") === "Atreides/Arrakis/Sietch")).toBe(true);
    first.close();

    expect((await tms("context", "rename", "Atreides / Arrakis", "Dune")).exitCode).toBe(0);
    expect(rememberedScope()).toEqual(["Atreides", "Dune", "Sietch"]);

    // The next picker opens in the same context under its new path, not on the context above.
    const again = await open("stilgar");
    expect(await until(() => title(again) === "Atreides / Dune / Sietch")).toBe(true);
    expect(labels(again)).toEqual(["stilgar"]);
    again.close();
    expect(rememberedScope()).toEqual(["Atreides", "Dune", "Sietch"]);
  }, 30_000);
});

/** A query in a narrowed view: a server of its own, narrowed to "Atreides" through the store. */
describe.skipIf(!hasTmux)("a query in a narrowed contexts view", () => {
  const searched = startServer("tms-picker-scope-search");
  const tms = cli(searched);
  const pickers: Picker[] = [];
  const members = [
    ["harvest", "Atreides / Arrakis"],
    ["caladan-docs", "Atreides"],
    ["harvest-plans", "Harkonnen"],
    ["giedi-prime", "Harkonnen"],
  ] as const;
  const SCOPE = ["▸ Arrakis (1)"];
  /** The session pane's top border, whose title is the view's. */
  const title = (p: Picker) => p.screen().split("\n")[0]!.match(/^┌─ (.*?) ─+┐$/)?.[1] ?? "";
  const LINE = "no match in Atreides · all contexts shown";

  /** The picker, from "sietch" in no context, narrowed to "Atreides" with everything in it folded. */
  const open = async () => {
    const db = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      remember(db, { scope: ["Atreides"] });
    } finally {
      db.close();
    }
    const p = picker(tms, searched, { session: "sietch", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await until(() => labels(p).join("|") === ["caladan-docs", ...SCOPE].join("|"), 5000)).toBe(true);
    expect(title(p)).toBe("Atreides");
    return p;
  };
  /** Opens and closes the key overview: once it has closed, every key pressed before it has been read. */
  const settle = async (p: Picker) => {
    p.press("?");
    expect(await p.shows("┌─ keys ")).toBe(true);
    p.press("?");
    expect(await until(() => !p.screen().includes("┌─ keys "))).toBe(true);
  };
  const search = async (p: Picker, query: string) => {
    p.press("/", query);
    expect(await p.shows(`/${query}`)).toBe(true);
    // Out of the input, the query left in place, so that keys move the cursor.
    p.press("Escape");
    expect(await p.shows(`/${query} · esc clears`)).toBe(true);
  };

  beforeAll(async () => {
    for (const name of [...members.map(([name]) => name), "giedi-notes", "sietch"]) searched.tmux("new-session", "-d", "-s", name, "cat");
    for (const [name, path] of members) expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
    // A dim colour no other part of the theme uses, so the line's colour is told by it alone.
    await Bun.write(tms.configPath, JSON.stringify({ theme: { dim: "#123456" } }));
  });

  afterAll(() => {
    for (const p of pickers) p.close();
    searched.kill();
  });

  test("Scenario: Matches inside the scope are all I see", async () => {
    const p = await open();
    await search(p, "harvest");
    // The match inside "Atreides" under its heading, unfolded; nothing of "Harkonnen", and no line.
    expect(await until(() => labels(p)[0] === "▾ Arrakis")).toBe(true);
    expect(labels(p)).toEqual(["▾ Arrakis", "harvest"]);
    expect(p.screen()).not.toContain("Harkonnen");
    expect(p.screen()).not.toContain("harvest-plans");
    expect(p.screen()).not.toContain("all contexts shown");
    expect(title(p)).toBe("Atreides");
  }, 30_000);

  test("Scenario: Nothing inside the scope shows matches from all contexts, and clearing the query brings the scope back", async () => {
    const p = await open();
    await search(p, "giedi");
    // The line first, then the matches from all contexts: "giedi-prime" under "Harkonnen", "giedi-notes" after.
    expect(await until(() => labels(p)[0] === LINE)).toBe(true);
    expect(labels(p)).toEqual([LINE, "▾ Harkonnen", "giedi-prime", "giedi-notes"]);
    // The line is dimmed, and the cursor is on the first session row, never on the line.
    const line = p.styled().split("\n").find((row) => row.includes(LINE)) ?? "";
    expect(foregroundAt(line, line.indexOf(LINE))).toBe("18;52;86");
    expect(await cursorOn(p, "giedi-prime")).toBe(true);
    // The title of the view still shows the scope.
    expect(title(p)).toMatch(/^Atreides/);

    // Up from the first session row goes to the heading, not to the line.
    p.press("Up");
    expect(await cursorOn(p, "▾ Harkonnen")).toBe(true);
    p.press("Up");
    await settle(p);
    expect(await cursorOn(p, "▾ Harkonnen")).toBe(true);

    // Clearing the query: the rows of "Atreides" are back, folded as before, and the line is gone.
    p.press("Escape");
    expect(await until(() => !p.screen().includes("esc clears"))).toBe(true);
    expect(await until(() => labels(p).join("|") === ["caladan-docs", ...SCOPE].join("|"))).toBe(true);
    expect(p.screen()).not.toContain("all contexts shown");
    expect(title(p)).toBe("Atreides");
    // The cursor was on "Harkonnen", outside the scope: it is on the first row of the scope.
    expect(await cursorOn(p, "caladan-docs")).toBe(true);
  }, 30_000);

  /** The scope the store remembers. */
  const rememberedScope = () => {
    const db = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      return readRemembered(db).scope;
    } finally {
      db.close();
    }
  };
  /**
   * Waits for the picker to have closed on a switch. No client is attached, so the switch changes no
   * session; tms is done with it when the pane is dead, which `remain-on-exit` leaves on screen.
   */
  const closed = (p: Picker) => p.shows("Pane is dead", 5000);
  /** The picker opened again from "sietch", in whatever scope the store remembers. */
  const reopen = async (row: string) => {
    const p = picker(tms, searched, { session: "sietch", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows(row, 5000)).toBe(true);
    return p;
  };

  test("Scenario: Following a match out of the scope resets the scope", async () => {
    const p = await open();
    await search(p, "giedi");
    expect(await until(() => labels(p)[0] === LINE)).toBe(true);
    expect(await cursorOn(p, "giedi-prime")).toBe(true);
    p.press("Enter");
    expect(await closed(p)).toBe(true);
    // Written before the switch, which fails here with no client: the store remembers everything.
    expect(rememberedScope()).toEqual([]);
    // Opened again: all contexts are shown, and the title names no scope.
    const again = await reopen("▸ Harkonnen (2)");
    expect(await until(() => title(again) === "")).toBe(true);
    expect(labels(again)).toEqual(["▸ Atreides (2)", "▸ Harkonnen (2)", "giedi-notes", "sietch (current)"]);
  }, 30_000);

  test("Scenario: Following a match inside the scope keeps the scope", async () => {
    const p = await open();
    await search(p, "harvest");
    expect(await until(() => labels(p).join("|") === "▾ Arrakis|harvest")).toBe(true);
    expect(await cursorOn(p, "harvest")).toBe(true);
    p.press("Enter");
    expect(await closed(p)).toBe(true);
    expect(rememberedScope()).toEqual(["Atreides"]);
    const again = await reopen("▸ Arrakis (1)");
    expect(title(again)).toBe("Atreides");
    expect(labels(again)).toEqual(["caladan-docs", ...SCOPE]);
  }, 30_000);

  test("Scenario: Switching from the sessions view leaves the scope alone", async () => {
    const p = await open();
    p.press("C-t");
    expect(await p.shows("┌─ all sessions ·")).toBe(true);
    // A session inside "Harkonnen", outside the scope.
    p.press("/", "giedi-prime");
    expect(await p.shows("/giedi-prime")).toBe(true);
    p.press("Enter");
    expect(await closed(p)).toBe(true);
    expect(rememberedScope()).toEqual(["Atreides"]);
    const again = await reopen("▸ Arrakis (1)");
    expect(title(again)).toBe("Atreides");
    expect(labels(again)).toEqual(["caladan-docs", ...SCOPE]);
  }, 30_000);

  test("a match kept under a heading above the scope, but inside it, keeps the scope", async () => {
    // Narrowed to "Atreides / Arrakis": "caladan-docs" is outside it, "harvest" inside. A query for
    // "atreides" keeps nothing in the scope, and its fallback keeps "Atreides" with everything under it.
    const db = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      remember(db, { scope: ["Atreides", "Arrakis"] });
    } finally {
      db.close();
    }
    const p = await reopen("harvest");
    expect(await until(() => title(p) === "Atreides / Arrakis")).toBe(true);
    await search(p, "atreides");
    expect(await until(() => labels(p)[0] === "no match in Arrakis · all contexts shown")).toBe(true);
    await goTo(p, "harvest");
    p.press("Enter");
    expect(await closed(p)).toBe(true);
    expect(rememberedScope()).toEqual(["Atreides", "Arrakis"]);
  }, 30_000);
});
