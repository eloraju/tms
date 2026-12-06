import { describe, expect, test } from "bun:test";
import { explainLines, type PaneFacts } from "../src/commands/agent/explain";
import { NO_OPTIONS } from "../src/tmux";

const NOW = 1_700_000_840;

function facts(input: Partial<PaneFacts> = {}): PaneFacts {
  return {
    pane: "%86",
    where: "caladan:1.0",
    command: "claude",
    options: NO_OPTIONS,
    isPidAlive: false,
    isAtShell: false,
    seenHooks: null,
    statusBar: false,
    now: NOW,
    ...input,
  };
}

const MOD = {
  ...NO_OPTIONS,
  state: "done",
  since: String(NOW - 14 * 60),
  seen: "1",
  mod: "0.1.0",
  pid: "4242",
  why: "Spice contract drafted for House Atreides.",
  session: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  cwd: "/home/paul/sietch",
};

describe("explainLines", () => {
  test("a mod pane: everything tms knows, one fact a line", () => {
    expect(explainLines(facts({ options: MOD, isPidAlive: true, seenHooks: "plain" }))).toEqual([
      "pane        %86  caladan:1.0",
      "shows       idle",
      "recorded    done, 14 min ago",
      "seen        yes",
      "reporter    tms mod 0.1.0 (pid 4242, alive)",
      "why         Spice contract drafted for House Atreides.",
      "session     7c9e6679-7425-40de-944b-e07fc1f90ae7",
      "directory   /home/paul/sietch",
      "tasks       none",
      "stale       no (foreground: claude)",
      "seen hooks  installed",
    ]);
  });

  test("a hook pane has no mod, why or session", () => {
    const lines = explainLines(facts({ options: { ...NO_OPTIONS, state: "waiting", since: String(NOW - 30) } }));
    expect(lines).toContain("shows       waiting");
    expect(lines).toContain("recorded    waiting, 30 s ago");
    expect(lines).toContain("seen        no");
    expect(lines).toContain("reporter    hooks");
    expect(lines).toContain("why         none");
    expect(lines).toContain("session     none");
    expect(lines).toContain("directory   none");
    expect(lines).toContain("seen hooks  not installed");
  });

  test("a mod whose process is gone left a stale mark", () => {
    const lines = explainLines(facts({ options: MOD, isPidAlive: false }));
    expect(lines).toContain(
      "reporter    tms mod 0.1.0 (pid 4242, gone): the mark is stale, and the next hook report replaces it",
    );
  });

  test("running child tasks are counted, and keep a done pane running", () => {
    const lines = explainLines(facts({ options: { ...MOD, seen: "", tasks: "+atreides +harkonnen -atreides" }, isPidAlive: true }));
    expect(lines).toContain("shows       running");
    expect(lines).toContain("recorded    done, 14 min ago");
    expect(lines).toContain("tasks       1/2 ready");
  });

  test("a pane back at a shell: the marker is left over and the picker shows nothing", () => {
    const lines = explainLines(facts({ options: MOD, command: "zsh", isAtShell: true }));
    expect(lines).toContain("shows       nothing (the marker is left over, see stale)");
    expect(lines).toContain("stale       yes (foreground: zsh): the agent is gone, so the picker ignores the marker");
  });

  test("the seen-hooks line names the variant loaded, and says to reload one that doesn't fit", () => {
    const line = (seenHooks: PaneFacts["seenHooks"], statusBar: boolean) =>
      explainLines(facts({ options: MOD, seenHooks, statusBar })).at(-1);
    expect(line("plain", false)).toBe("seen hooks  installed");
    expect(line("summary", true)).toBe("seen hooks  installed, with the status-bar summary");
    expect(line(null, true)).toBe("seen hooks  not installed");
    expect(line("plain", true)).toBe(
      "seen hooks  installed, without the status-bar summary, which is on: load the lines from tms agent setup again",
    );
    expect(line("summary", false)).toBe(
      "seen hooks  installed, with the status-bar summary, which is off: load the lines from tms agent setup again",
    );
  });

  test("a pane with no agent state says so in one line", () => {
    expect(explainLines(facts())).toEqual(["%86  caladan:1.0: no agent state"]);
  });

  test("ages read in the largest unit that fits", () => {
    const at = (seconds: number) => explainLines(facts({ options: { ...MOD, since: String(NOW - seconds) } }))[2];
    expect(at(3 * 3600 + 5)).toBe("recorded    done, 3 h ago");
    expect(at(2 * 86400)).toBe("recorded    done, 2 d ago");
  });
});
