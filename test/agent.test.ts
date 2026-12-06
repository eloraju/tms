import { describe, expect, test } from "bun:test";
import { appliesInBackground, parse } from "../src/commands/agent/status";
import { agentsBySession, panesBySession, parseAgentPane, runningAgentSessions, seenArgs, shownState, switchArgs } from "../src/tmux";

const SHELLS = ["sh", "bash", "zsh", "fish"];

describe("agentsBySession", () => {
  test("takes the most urgent pane per session", () => {
    const agents = agentsBySession([
      ["a", "running", "10", "claude"],
      ["a", "waiting", "20", "node"],
      ["b", "done", "5", "codex"],
      ["c", "", "", "zsh"],
    ], SHELLS);
    expect(agents.get("a")).toEqual({ state: "waiting", since: 20, tasks: null });
    expect(agents.get("b")).toEqual({ state: "done", since: 5, tasks: null });
    expect(agents.has("c")).toBe(false);
  });

  test("ignores markers on panes back at a shell prompt", () => {
    const agents = agentsBySession([
      ["crashed", "running", "10", "zsh"],
      ["login", "waiting", "10", "-bash"],
      ["mixed", "waiting", "10", "fish"],
      ["mixed", "running", "20", "claude"],
    ], SHELLS);
    expect(agents.has("crashed")).toBe(false);
    expect(agents.has("login")).toBe(false);
    expect(agents.get("mixed")).toEqual({ state: "running", since: 20, tasks: null });
  });

  test("running child tasks keep a finished pane running, with a summed count", () => {
    const agents = agentsBySession(
      [
        ["a", "done", "10", "claude", "+t1 +t2 -t1"],
        ["a", "", "", "node", "+t3"],
        ["b", "waiting", "10", "claude", "+t1"],
        ["c", "done", "10", "claude", "+t1 -t1"],
        ["d", "", "", "zsh", "+t1"],
      ],
      SHELLS,
    );
    expect(agents.get("a")).toEqual({ state: "running", since: 0, tasks: { ready: 1, total: 3 } });
    expect(agents.get("b")).toEqual({ state: "waiting", since: 10, tasks: { ready: 0, total: 1 } });
    expect(agents.get("c")).toEqual({ state: "done", since: 10, tasks: null });
    expect(agents.has("d")).toBe(false);
  });

  test("idle is a state, and the least urgent one", () => {
    const agents = agentsBySession([
      ["caladan", "idle", "10", "claude"],
      ["arrakis", "idle", "10", "claude"],
      ["arrakis", "running", "20", "claude"],
    ], SHELLS);
    expect(agents.get("caladan")).toEqual({ state: "idle", since: 10, tasks: null });
    expect(agents.get("arrakis")).toEqual({ state: "running", since: 20, tasks: null });
  });

  test("ignores unknown states", () => {
    expect(agentsBySession([["a", "thinking", "1", "claude"]], SHELLS).size).toBe(0);
  });
});

describe("status arguments", () => {
  test("--pane and --source anywhere, in either form", () => {
    expect(parse(["--pane", "%86", "running", "--source", "claude-code"])).toEqual({
      pane: "%86",
      source: "claude-code",
      check: false,
      background: false,
      state: "running",
    });
    expect(parse(["running", "--pane=%3", "--source=codex"])).toEqual({
      pane: "%3",
      source: "codex",
      check: false,
      background: false,
      state: "running",
    });
  });

  test("--check and --background", () => {
    expect(parse(["done", "--check"])).toMatchObject({ check: true, background: false, state: "done" });
    expect(parse(["--background", "running"])).toMatchObject({ background: true, state: "running" });
  });

  test("first positional is the state, the rest is ignored", () => {
    expect(parse(["done", "extra", "args"])).toEqual({ pane: undefined, source: undefined, check: false, background: false, state: "done" });
    expect(parse([])).toEqual({ pane: undefined, source: undefined, check: false, background: false, state: undefined });
  });

  test("--tasks-field", () => {
    expect(parse(["done", "--tasks-field", "background_tasks", "--tasks-type", "subagent"])).toMatchObject({
      state: "done",
      tasksField: "background_tasks",
      tasksType: "subagent",
    });
  });

  test("unknown flags are ignored", () => {
    expect(parse(["--future-flag", "done"]).state).toBe("done");
    expect(parse(["done", "--future=1", "--check"])).toMatchObject({ state: "done", check: true });
  });

  test("an empty flag value falls back to the default", () => {
    expect(parse(["--pane=", "--source=", "running"])).toMatchObject({ pane: undefined, source: undefined });
  });
});

test("background reports only move a pane on from done or no state", () => {
  expect(appliesInBackground("")).toBe(true);
  expect(appliesInBackground("done")).toBe(true);
  expect(appliesInBackground("waiting")).toBe(false);
  expect(appliesInBackground("running")).toBe(false);
  expect(appliesInBackground("idle")).toBe(false);
});

describe("shownState", () => {
  test("a done the user has seen shows as idle", () => {
    expect(shownState("done", true, false)).toBe("idle");
    expect(shownState("done", false, false)).toBe("done");
  });

  test("a done with child tasks running shows as running, seen or not", () => {
    expect(shownState("done", false, true)).toBe("running");
    expect(shownState("done", true, true)).toBe("running");
  });

  test("seeing a pane changes no other state", () => {
    expect(shownState("waiting", true, false)).toBe("waiting");
    expect(shownState("waiting", true, true)).toBe("waiting");
    expect(shownState("running", true, false)).toBe("running");
    expect(shownState("idle", true, false)).toBe("idle");
  });
});

describe("agentsBySession with seen panes", () => {
  test("a seen done is idle, an unseen one stays done", () => {
    const agents = agentsBySession([
      ["caladan", "done", "10", "claude", "", "1"],
      ["giedi", "done", "10", "claude", "", ""],
      ["arrakis", "waiting", "10", "claude", "", "1"],
    ], SHELLS);
    expect(agents.get("caladan")).toEqual({ state: "idle", since: 10, tasks: null });
    expect(agents.get("giedi")).toEqual({ state: "done", since: 10, tasks: null });
    expect(agents.get("arrakis")?.state).toBe("waiting");
  });

  test("an unseen done in one pane outranks a seen one in another", () => {
    const agents = agentsBySession([
      ["caladan", "done", "10", "claude", "", "1"],
      ["caladan", "done", "20", "claude", "", ""],
    ], SHELLS);
    expect(agents.get("caladan")).toEqual({ state: "done", since: 20, tasks: null });
  });
});

describe("seenArgs", () => {
  test("marks the pane a switch to the session shows: the active pane of its active window", () => {
    expect(seenArgs("giedi")).toEqual(["set-option", "-p", "-t", "=giedi:", "@agent_seen", "1"]);
  });

  test("with a pane, marks that pane", () => {
    expect(seenArgs("caladan", "%4")).toEqual(["set-option", "-p", "-t", "%4", "@agent_seen", "1"]);
  });
});

describe("switchArgs", () => {
  test("to a pane: switches to it, which selects its window, and marks it in the same call", () => {
    expect(switchArgs("caladan", "%4")).toEqual([
      "switch-client", "-t", "%4", ";", "set-option", "-p", "-t", "%4", "@agent_seen", "1",
    ]);
  });

  test("for a given client: switches that client", () => {
    expect(switchArgs("caladan", "%4", "/dev/ttys004")).toEqual([
      "switch-client", "-c", "/dev/ttys004", "-t", "%4", ";", "set-option", "-p", "-t", "%4", "@agent_seen", "1",
    ]);
  });

  test("to a session, and the fallback when the pane has gone: its active pane", () => {
    expect(switchArgs("caladan")).toEqual([
      "switch-client", "-t", "=caladan", ";", "set-option", "-p", "-t", "=caladan:", "@agent_seen", "1",
    ]);
  });
});

describe("parseAgentPane", () => {
  test("reads the on-screen flag and the options, empty ones included", () => {
    const pane = parseAgentPane("1\tdone\t100\t\t\t\t\t\t\t1\n");
    expect(pane.isOnScreen).toBe(true);
    expect(pane.options).toMatchObject({ state: "done", since: "100", tasks: "", mod: "", seen: "1" });
  });

  test("a pane that is not on screen, or does not exist, is not seen", () => {
    expect(parseAgentPane("0\tdone\t100\t\t\t\t\t\t\t\n").isOnScreen).toBe(false);
    expect(parseAgentPane("\n").isOnScreen).toBe(false);
  });
});

describe("panesBySession", () => {
  const rows = [
    // session, state, since, command, task log, seen, pane, mod, session id, config dir, why
    ["caladan", "waiting", "10", "claude", "", "", "%1", "0.1.0", "7c9e6679-7425-40de-944b-e07fc1f90ae7", "/home/paul/.claude", "Which house holds the spice contract?"],
    ["caladan", "done", "20", "claude", "", "1", "%2", "", "", "", ""],
    ["giedi", "done", "30", "zsh", "", "", "%3", "0.1.0", "old-session", "/home/feyd/.claude", "left over"],
    ["giedi", "", "", "zsh", "", "", "%4"],
    ["arrakis", "done", "40", "claude", "+stilgar", "", "%5", "0.1.0", "b6f1c1d2-0000-4000-8000-000000000001", "/home/paul/.claude", ""],
  ];

  test("a mod pane has its session id, config dir, mod version and why line", () => {
    expect(panesBySession(rows, SHELLS).get("caladan")?.[0]).toEqual({
      pane: "%1",
      state: "waiting",
      since: 10,
      tasks: null,
      why: "Which house holds the spice contract?",
      sessionId: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
      configDir: "/home/paul/.claude",
      mod: "0.1.0",
    });
  });

  test("a hook-only pane is listed with no session id and no mod version, in its shown state", () => {
    expect(panesBySession(rows, SHELLS).get("caladan")?.[1]).toEqual({
      pane: "%2",
      state: "idle",
      since: 20,
      tasks: null,
      why: "",
      sessionId: "",
      configDir: "",
      mod: "",
    });
  });

  test("a pane whose marker is left over, and one with no state, are not listed", () => {
    expect(panesBySession(rows, SHELLS).has("giedi")).toBe(false);
  });

  test("a pane with child tasks running is listed as running, with its count", () => {
    expect(panesBySession(rows, SHELLS).get("arrakis")).toMatchObject([
      { pane: "%5", state: "running", tasks: { ready: 0, total: 1 } },
    ]);
  });

  test("the most urgent agent per session is unchanged by the extra columns", () => {
    const agents = agentsBySession(rows, SHELLS);
    expect(agents.get("caladan")).toEqual({ state: "waiting", since: 10, tasks: null });
    expect(agents.get("arrakis")).toEqual({ state: "running", since: 40, tasks: { ready: 0, total: 1 } });
    expect(agents.has("giedi")).toBe(false);
  });
});

describe("runningAgentSessions", () => {
  const SHELLS = ["zsh", "bash", "sh"];
  const A = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
  const B = "8d0f7780-8536-41ef-a55c-f18ad2a01bf8";

  test("panes the mod reports for, with @agent_cwd as the directory", () => {
    expect(runningAgentSessions([["claude", A, "/home/paul/.claude", "/home/paul/sietch", "/home/paul"]], SHELLS)).toEqual([
      { agentId: A, directory: "/home/paul/sietch", configDir: "/home/paul/.claude" },
    ]);
  });

  test("without @agent_cwd, the pane's current path", () => {
    expect(runningAgentSessions([["claude", A, "", "", "/home/paul/caladan"]], SHELLS)).toEqual([
      { agentId: A, directory: "/home/paul/caladan", configDir: "" },
    ]);
  });

  test("a pane with no agent session id, and a marker left at a shell, are skipped", () => {
    expect(
      runningAgentSessions(
        [
          ["claude", "", "", "", "/home/paul"],
          ["-zsh", A, "", "", "/home/paul"],
          ["claude", B, "", "", "/home/paul"],
        ],
        SHELLS,
      ).map((agent) => agent.agentId),
    ).toEqual([B]);
  });

  test("an agent session in two panes is listed once", () => {
    expect(runningAgentSessions([["claude", A, "", "", "/a"], ["claude", A, "", "", "/b"]], SHELLS)).toHaveLength(1);
  });
});
