import { describe, expect, test } from "bun:test";
import { changesState, parsePayload, planReport, type ReportInput } from "../src/commands/agent/report";
import { changeArgs, NO_OPTIONS, type PaneOptions } from "../src/tmux";

const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

const PAYLOAD = {
  v: 1,
  mod: "0.1.0",
  session_id: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  config_dir: "/home/paul/.claude",
  why: "Which house should hold the spice contract?",
};

const pane = (options: Partial<PaneOptions> = {}): PaneOptions => ({ ...NO_OPTIONS, ...options });

const MARKED = pane({
  state: "running",
  since: "100",
  mod: "0.1.0",
  pid: "4242",
  session: "old-session",
  configDir: "/home/paul/.claude",
});

function report(input: Partial<ReportInput> = {}): ReportInput {
  return {
    current: pane(),
    state: "waiting",
    fromMod: true,
    payload: parsePayload(json(PAYLOAD)).payload,
    callerPid: 4242,
    isMarkAlive: true,
    isOnScreen: false,
    now: 1_700_000_000,
    ...input,
  };
}

describe("parsePayload", () => {
  test("reads the version 1 fields", () => {
    expect(parsePayload(json({ ...PAYLOAD, tasks: ["agent-atreides", "agent-harkonnen"], message: "…" }))).toEqual({
      payload: {
        mod: "0.1.0",
        sessionId: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
        configDir: "/home/paul/.claude",
        why: "Which house should hold the spice contract?",
        tasks: ["agent-atreides", "agent-harkonnen"],
      },
      problem: null,
    });
  });

  test("ignores unknown fields and fields of the wrong type", () => {
    const { payload, problem } = parsePayload(json({ v: 1, mod: 3, why: ["x"], tasks: "agent-atreides", cwd: null, sietch: "Tabr" }));
    expect(payload).toEqual({});
    expect(problem).toBeNull();
  });

  test("reads cwd, which the start and end reports carry", () => {
    expect(parsePayload(json({ ...PAYLOAD, cwd: "/home/paul/sietch" })).payload.cwd).toBe("/home/paul/sietch");
    expect(parsePayload(json({ ...PAYLOAD, cwd: 7 })).payload.cwd).toBeUndefined();
  });

  test("planReport leaves cwd unused", () => {
    const withCwd = parsePayload(json({ ...PAYLOAD, cwd: "/home/paul/sietch" })).payload;
    expect(planReport(report({ payload: withCwd }))).toEqual(planReport(report()));
  });

  test("keeps only the string ids in tasks", () => {
    expect(parsePayload(json({ tasks: ["agent-atreides", 7, ""] })).payload.tasks).toEqual(["agent-atreides"]);
  });

  test("a payload that isn't a JSON object is a problem, with no fields", () => {
    expect(parsePayload(new TextEncoder().encode("spice")).problem).toBe("payload isn't JSON");
    expect(parsePayload(json(["melange"]))).toEqual({ payload: {}, problem: "payload isn't a JSON object" });
    expect(parsePayload(new Uint8Array())).toEqual({ payload: {}, problem: "no payload" });
  });
});

describe("planReport: a mod report", () => {
  test("writes the state, the identity and the mark", () => {
    expect(planReport(report())).toEqual({
      set: {
        "@agent_since": "1700000000",
        "@agent_state": "waiting",
        "@agent_mod": "0.1.0",
        "@agent_pid": "4242",
        "@agent_session": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
        "@agent_config_dir": "/home/paul/.claude",
        "@agent_why": "Which house should hold the spice contract?",
      },
      unset: [],
    });
  });

  test("repeating the state keeps its start time", () => {
    const change = planReport(report({ current: pane({ state: "waiting", since: "100" }) }))!;
    expect(change.set["@agent_since"]).toBeUndefined();
    expect(change.set["@agent_state"]).toBeUndefined();
    expect(change.set["@agent_mod"]).toBe("0.1.0");
  });

  test("a missing field leaves its option alone; an empty why removes it", () => {
    const current = pane({ state: "waiting", since: "100", why: "Old question?", session: "old-session" });
    const kept = planReport(report({ current, state: "running", payload: { mod: "0.1.0" } }))!;
    expect(kept.set["@agent_why"]).toBeUndefined();
    expect(kept.set["@agent_session"]).toBeUndefined();
    expect(kept.unset).toEqual([]);
    const cleared = planReport(report({ current, state: "running", payload: { mod: "0.1.0", why: "" } }))!;
    expect(cleared.unset).toEqual(["@agent_why"]);
  });

  test("why is stored as one line of at most 120 characters", () => {
    const why = (text: string) => planReport(report({ payload: { why: text } }))!.set["@agent_why"];
    expect(why("  Shai-Hulud\tapproaches.\nWalk without rhythm.  ")).toBe("Shai-Hulud approaches. Walk without rhythm.");
    expect(why("s".repeat(300))).toHaveLength(120);
    expect(planReport(report({ current: pane({ why: "Old?" }), payload: { why: " \n " } }))!.unset).toEqual(["@agent_why"]);
  });

  test("tasks syncs the task log, and an empty list ends the round", () => {
    const current = pane({ tasks: "+agent-atreides +agent-harkonnen" });
    const one = planReport(report({ current, payload: { tasks: ["agent-harkonnen"] } }))!;
    expect(one.set["@agent_tasks"]).toBe("+agent-atreides +agent-harkonnen -agent-atreides");
    const none = planReport(report({ current, payload: { tasks: [] } }))!;
    expect(none.unset).toEqual(["@agent_tasks"]);
    expect(planReport(report({ current, payload: {} }))!.set["@agent_tasks"]).toBeUndefined();
  });

  test("without a readable payload the mark says unknown", () => {
    const change = planReport(report({ payload: {} }))!;
    expect(change.set["@agent_mod"]).toBe("unknown");
    expect(change.set["@agent_state"]).toBe("waiting");
  });

  test("clear removes every agent option", () => {
    expect(planReport(report({ current: MARKED, state: "clear" }))).toEqual({
      set: {},
      unset: [
        "@agent_state",
        "@agent_since",
        "@agent_tasks",
        "@agent_why",
        "@agent_session",
        "@agent_config_dir",
        "@agent_mod",
        "@agent_pid",
        "@agent_seen",
        "@agent_cwd",
      ],
    });
  });
});

describe("planReport: a report from another source", () => {
  const hook = (input: Partial<ReportInput> = {}) => report({ fromMod: false, payload: {}, callerPid: 777, ...input });

  test("is recorded as before on a pane without the mark", () => {
    expect(planReport(hook({ state: "done" }))).toEqual({
      set: { "@agent_since": "1700000000", "@agent_state": "done" },
      unset: [],
    });
    expect(planReport(hook({ state: "clear", current: pane({ state: "done" }) }))!.unset).toContain("@agent_state");
  });

  test("is dropped while the mod's process is alive", () => {
    expect(planReport(hook({ current: MARKED, state: "done" }))).toBeNull();
    expect(planReport(hook({ current: MARKED, state: "clear" }))).toBeNull();
  });

  test("replaces a stale mark: the mod's process is gone", () => {
    const current = { ...MARKED, why: "Which house should hold the spice contract?" };
    expect(planReport(hook({ current, state: "done", isMarkAlive: false }))).toEqual({
      set: { "@agent_since": "1700000000", "@agent_state": "done" },
      unset: ["@agent_mod", "@agent_pid", "@agent_session", "@agent_config_dir", "@agent_why"],
    });
  });
});

describe("changeArgs", () => {
  test("one tmux invocation: removals, then sets, joined with ;", () => {
    expect(changeArgs("%7", { set: { "@agent_state": "done", "@agent_since": "5" }, unset: ["@agent_why"] })).toEqual([
      "set-option", "-p", "-u", "-q", "-t", "%7", "@agent_why", ";",
      "set-option", "-p", "-t", "%7", "@agent_state", "done", ";",
      "set-option", "-p", "-t", "%7", "@agent_since", "5",
    ]);
    expect(changeArgs("%7", { set: {}, unset: [] })).toEqual([]);
  });

  test("escapes a value's final ;, which tmux would take as a command separator", () => {
    expect(changeArgs("%7", { set: { "@agent_why": "The spice; must flow;" }, unset: [] }).at(-1)).toBe(
      "The spice; must flow\\;",
    );
  });
});

describe("planReport and seen", () => {
  test("a state change forgets that the pane was seen", () => {
    const change = planReport(report({ current: pane({ state: "done", seen: "1" }), state: "running" }))!;
    expect(change.unset).toContain("@agent_seen");
  });

  test("repeating the state leaves seen as it is", () => {
    const change = planReport(report({ current: pane({ state: "done", seen: "1" }), state: "done" }))!;
    expect(change.unset).not.toContain("@agent_seen");
    expect(change.set["@agent_seen"]).toBeUndefined();
  });

  test("a done reported while the pane is on screen is seen at once", () => {
    const change = planReport(report({ current: pane({ state: "running" }), state: "done", isOnScreen: true }))!;
    expect(change.set["@agent_seen"]).toBe("1");
    expect(change.unset).not.toContain("@agent_seen");
  });

  test("a done reported for a pane that is not on screen is not seen", () => {
    const change = planReport(report({ current: pane({ state: "running" }), state: "done" }))!;
    expect(change.set["@agent_seen"]).toBeUndefined();
  });

  test("only done is seen at once: a waiting on screen is not", () => {
    const change = planReport(report({ current: pane({ state: "running" }), state: "waiting", isOnScreen: true }))!;
    expect(change.set["@agent_seen"]).toBeUndefined();
  });

  test("hook reports follow the same rules", () => {
    const change = planReport(report({ fromMod: false, payload: {}, current: pane({ state: "running", seen: "1" }), state: "done", isOnScreen: true }))!;
    expect(change.set["@agent_seen"]).toBe("1");
  });
});

describe("changesState", () => {
  test("a change that sets or removes the state rebuilds the summary", () => {
    expect(changesState({ set: { "@agent_state": "waiting", "@agent_since": "1" }, unset: [] })).toBe(true);
    expect(changesState({ set: {}, unset: ["@agent_state", "@agent_since"] })).toBe(true);
  });

  test("no change, or one that leaves the state alone, doesn't", () => {
    expect(changesState(null)).toBe(false);
    expect(changesState({ set: { "@agent_why": "Which house?" }, unset: ["@agent_seen"] })).toBe(false);
  });

  test("a repeated state plans no state change", () => {
    const change = planReport(report({ current: pane({ state: "waiting", since: "5", mod: "0.1.0", pid: "4242" }) }));
    expect(changesState(change)).toBe(false);
  });
});

