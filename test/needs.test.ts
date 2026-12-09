import { describe, expect, test } from "bun:test";
import { parseConfig } from "../src/config";
import { landingPane, needsMe, needyOutside, nextPane, pinOrder, summary } from "../src/needs";
import type { AgentState, PaneAgent } from "../src/tmux";
import { session } from "./fixtures";

function pane(id: string, state: AgentState, since: number): PaneAgent {
  return { pane: id, state, since, tasks: null, why: "", sessionId: "", configDir: "", mod: "" };
}

const withPanes = (name: string, ...agents: PaneAgent[]) => session(name, 100, { agents });

describe("needsMe", () => {
  test("waiting first, the longest waiting first, then done, the oldest first", () => {
    const sessions = [
      withPanes("caladan", pane("%5", "done", 300)),
      withPanes("giedi", pane("%3", "waiting", 900)),
      withPanes("arrakis", pane("%1", "waiting", 200)),
      withPanes("kaitain", pane("%7", "done", 100)),
    ];
    expect(needsMe(sessions)).toEqual([
      { session: "arrakis", pane: "%1", state: "waiting", since: 200 },
      { session: "giedi", pane: "%3", state: "waiting", since: 900 },
      { session: "kaitain", pane: "%7", state: "done", since: 100 },
      { session: "caladan", pane: "%5", state: "done", since: 300 },
    ]);
  });

  test("ties go by session name, then pane id", () => {
    const sessions = [
      withPanes("giedi", pane("%9", "waiting", 100), pane("%4", "waiting", 100)),
      withPanes("arrakis", pane("%8", "waiting", 100)),
    ];
    expect(needsMe(sessions).map((p) => `${p.session} ${p.pane}`)).toEqual(["arrakis %8", "giedi %4", "giedi %9"]);
  });

  test("pane ids compare as numbers", () => {
    const sessions = [withPanes("arrakis", pane("%10", "done", 100), pane("%9", "done", 100))];
    expect(needsMe(sessions).map((p) => p.pane)).toEqual(["%9", "%10"]);
  });

  test("running and idle panes are left out, so are seen and still-busy dones the snapshot shows as such", () => {
    // The snapshot already shows a seen done as idle and a done with running tasks as running,
    // and leaves out panes with a left-over marker.
    const sessions = [
      withPanes("arrakis", pane("%1", "running", 100), pane("%2", "idle", 100)),
      withPanes("giedi", pane("%3", "done", 100)),
      session("kaitain", 100),
    ];
    expect(needsMe(sessions).map((p) => p.pane)).toEqual(["%3"]);
  });

  test("every needy pane of a session is listed", () => {
    const sessions = [withPanes("arrakis", pane("%1", "done", 100), pane("%2", "waiting", 500))];
    expect(needsMe(sessions).map((p) => p.pane)).toEqual(["%2", "%1"]);
  });

  test("nothing needs you: an empty list", () => {
    expect(needsMe([])).toEqual([]);
    expect(needsMe([withPanes("arrakis", pane("%1", "idle", 1))])).toEqual([]);
  });
});

describe("pinOrder", () => {
  test("each session with a needy pane, at the position of its most urgent pane", () => {
    const needy = needsMe([
      withPanes("caladan", pane("%5", "done", 300)),
      withPanes("arrakis", pane("%1", "waiting", 200), pane("%2", "done", 50)),
      withPanes("giedi", pane("%3", "waiting", 900)),
    ]);
    // arrakis's done pane is third on the list; only its waiting pane counts for the pin.
    expect([...pinOrder(needy)]).toEqual([
      ["arrakis", 0],
      ["giedi", 1],
      ["caladan", 3],
    ]);
  });

  test("nothing needy: no pins", () => {
    expect(pinOrder([]).size).toBe(0);
  });
});

describe("landingPane", () => {
  const needy = needsMe([
    withPanes("caladan", pane("%5", "idle", 10), pane("%6", "done", 300)),
    withPanes("arrakis", pane("%1", "done", 50), pane("%2", "waiting", 200)),
    withPanes("kaitain", pane("%7", "running", 10)),
  ]);

  test("a pinned session lands on its most urgent pane, wherever it is", () => {
    expect(landingPane(needy, "caladan")).toBe("%6");
    expect(landingPane(needy, "arrakis")).toBe("%2");
  });

  test("a session that isn't pinned has none, so it opens on its active pane", () => {
    expect(landingPane(needy, "kaitain")).toBeUndefined();
    expect(landingPane(needy, "giedi")).toBeUndefined();
  });

  test("pinning off: no needs-me list, so no landing pane", () => {
    expect(landingPane(null, "caladan")).toBeUndefined();
  });
});

describe("nextPane", () => {
  // arrakis waiting 12 min, giedi 3 min, caladan finished 20 min ago.
  const needy = needsMe([
    withPanes("caladan", pane("%5", "done", 1000 - 1200)),
    withPanes("giedi", pane("%3", "waiting", 1000 - 180)),
    withPanes("arrakis", pane("%1", "waiting", 1000 - 720)),
  ]);
  const at = (onScreen: string | null) => nextPane(needy, onScreen)?.session ?? null;

  test("from a pane not on the list: the first", () => {
    expect(at("%9")).toBe("arrakis");
    expect(at(null)).toBe("arrakis");
  });

  test("from a pane on the list: the one after it", () => {
    expect(at("%1")).toBe("giedi");
    expect(at("%3")).toBe("caladan");
  });

  test("from the last: wraps around to the first", () => {
    expect(at("%5")).toBe("arrakis");
  });

  test("alone on the list and on screen: nowhere to go", () => {
    const alone = needy.slice(0, 1);
    expect(nextPane(alone, "%1")).toBeNull();
    expect(nextPane(alone, "%9")?.pane).toBe("%1");
  });

  test("an empty list: nowhere to go", () => {
    expect(nextPane([], null)).toBeNull();
    expect(nextPane([], "%1")).toBeNull();
  });
});

describe("summary", () => {
  const { states } = parseConfig(null, "/cfg.json").config.agent;
  const WAITING = "#[fg=#f7768e,bold]";
  const DONE = "#[fg=#9ece6a]";
  const RESET = "#[default]";
  const sessions = [
    withPanes("arrakis", pane("%1", "waiting", 200), pane("%2", "running", 10)),
    withPanes("giedi", pane("%3", "waiting", 900)),
    withPanes("caladan", pane("%5", "done", 300), pane("%6", "idle", 10), pane("%7", "idle", 20)),
    session("kaitain", 100),
  ];
  /** The summary as the status line shows it, without the markup. */
  const plain = (s: string) => s.replace(/#\[[^\]]*\]/g, "").replaceAll("##", "#");

  test("the default format: each state's icon and pane count, in its colour and weight", () => {
    const out = summary(sessions, "{waiting} {done}", states);
    expect(out).toBe(`${WAITING}!2${RESET} ${DONE}✓1${RESET}`);
    expect(plain(out)).toBe("!2 ✓1");
  });

  test("running and idle count panes too", () => {
    expect(summary(sessions, "{running} {idle}", states)).toBe("#[fg=#7aa2f7]⋯1#[default] #[fg=#737aa2]·2#[default]");
  });

  test("a zero count leaves nothing, and no gap", () => {
    const doneOnly = [withPanes("caladan", pane("%5", "done", 300))];
    expect(summary(doneOnly, "{waiting} {done}", states)).toBe(`${DONE}✓1${RESET}`);
    expect(plain(summary(doneOnly, "agents:  {waiting}   {done} |", states))).toBe("agents: ✓1 |");
  });

  test("nothing needs you: an empty string", () => {
    expect(summary([session("kaitain", 100)], "{waiting} {done}", states)).toBe("");
    expect(summary([], "{waiting} {done}", states)).toBe("");
  });

  test("{next} is the session tms next goes to from elsewhere, or nothing", () => {
    expect(summary(sessions, "→ {next}", states)).toBe("→ arrakis");
    expect(summary([session("kaitain", 100)], "{next}", states)).toBe("");
  });

  test("a # in a session name or an icon can't start tmux markup", () => {
    const hashed = [withPanes("giedi#[fg=red]prime", pane("%3", "waiting", 900))];
    const icons = { ...states, waiting: { ...states.waiting, icon: "#" } };
    expect(summary(hashed, "{next}", states)).toBe("giedi##[fg=red]prime");
    expect(summary(hashed, "{waiting}", icons)).toBe(`${WAITING}##1${RESET}`);
  });

  test("other text and unknown placeholders are kept, and the ends are trimmed", () => {
    expect(plain(summary(sessions, "  [{waiting}] {house}  ", states))).toBe("[!2] {house}");
  });
});


describe("needyOutside", () => {
  const needy = (...names: string[]) => needsMe(names.map((n) => withPanes(n, pane(`%${n.length}`, "waiting", 100))));
  const sessions = [
    { name: "giedi", context: ["Harkonnen"] },
    { name: "salusa", context: [] },
    { name: "arrakeen", context: ["Atreides", "Arrakis"] },
    { name: "caladan", context: ["Atreides"] },
  ];

  test("Scenario: Sessions outside the scope are counted", () => {
    const list = needsMe([
      withPanes("giedi", pane("%1", "waiting", 100)),
      withPanes("salusa", pane("%2", "done", 100)),
      withPanes("arrakeen", pane("%3", "waiting", 100)),
    ]);
    expect(needyOutside(sessions, list, ["Atreides"])).toBe(2);
  });

  test("Scenario: Sessions are counted, not panes", () => {
    const list = needsMe([withPanes("giedi", pane("%1", "waiting", 100), pane("%2", "done", 200))]);
    expect(needyOutside(sessions, list, ["Atreides"])).toBe(1);
  });

  test("Scenario: Nothing to count: the empty scope", () => {
    expect(needyOutside(sessions, needy("giedi", "salusa"), [])).toBe(0);
  });

  test("Scenario: Nothing to count: no needy session outside the scope", () => {
    expect(needyOutside(sessions, needy("caladan", "arrakeen"), ["Atreides"])).toBe(0);
  });

  test("a context whose key only begins like the scope's is outside it", () => {
    const list = needy("ix");
    expect(needyOutside([{ name: "ix", context: ["Atreides Minor"] }], list, ["Atreides"])).toBe(1);
    expect(needyOutside([{ name: "ix", context: ["Atreides"] }], list, ["Atreides", "Arrakis"])).toBe(1);
  });
});
