/**
 * The pure part of taking an agent report: what a report changes on a pane. Reports come from two
 * kinds of source. The tms mod runs inside a Claude Code session and sends a JSON payload with
 * each state (the contract is in issue #15); everything else (the hooks of any harness) sends a
 * bare state. A pane the mod reports for is marked, and other sources' reports for it are dropped,
 * because the mod sees what hooks miss and the two would otherwise flip the state back and forth.
 */
import type { AgentStateName } from "../../config";
import { syncLog } from "../../tasks";
import { OPTION_FIELDS, OPTION_NAMES, type AgentChange, type PaneOptions } from "../../tmux";

/** The `--source` of the tms mod's reports. */
export const MOD_SOURCE = "claude-mod";

/** What the mod said besides the state. A field that is absent leaves its option as it was. */
export interface ModPayload {
  mod?: string;
  sessionId?: string;
  configDir?: string;
  /** The agent session's working directory. Only `tms agent start` and `end` read it. */
  cwd?: string;
  /** "" removes the line. */
  why?: string;
  /** Ids of the subagents running now. */
  tasks?: string[];
}

const WHY_MAX = 120;

/**
 * Reads the mod's payload (version 1, plus `cwd`). Unknown fields and fields of the wrong type are ignored, so
 * a newer mod still works with an older tms. `message` is only for resolvers and is not read here.
 */
export function parsePayload(bytes: Uint8Array): { payload: ModPayload; problem: string | null } {
  if (bytes.length === 0) return { payload: {}, problem: "no payload" };
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return { payload: {}, problem: "payload isn't JSON" };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { payload: {}, problem: "payload isn't a JSON object" };
  }
  const fields = raw as Record<string, unknown>;
  const payload: ModPayload = {};
  if (typeof fields.mod === "string") payload.mod = fields.mod;
  if (typeof fields.session_id === "string") payload.sessionId = fields.session_id;
  if (typeof fields.config_dir === "string") payload.configDir = fields.config_dir;
  if (typeof fields.cwd === "string") payload.cwd = fields.cwd;
  if (typeof fields.why === "string") payload.why = fields.why;
  if (Array.isArray(fields.tasks)) {
    payload.tasks = fields.tasks.filter((id): id is string => typeof id === "string" && id !== "");
  }
  return { payload, problem: null };
}

/** One line: runs of whitespace and control characters become a space, cut to 120 characters. */
function oneLine(text: string): string {
  return [...text.replace(/[\s\x00-\x1f\x7f]+/g, " ").trim()].slice(0, WHY_MAX).join("").trim();
}

export interface ReportInput {
  current: PaneOptions;
  /** The state to record, after resolvers. */
  state: AgentStateName | "clear";
  fromMod: boolean;
  payload: ModPayload;
  /** The process that started tms: for a mod report, the Claude process. */
  callerPid: number;
  /** Whether the process in the pane's `@agent_pid` still runs. */
  isMarkAlive: boolean;
  /** The user can see the pane as the report arrives. */
  isOnScreen: boolean;
  /** Unix seconds. */
  now: number;
}

/**
 * What a report changes on its pane, or null when it is dropped: the pane is marked by a mod whose
 * process is alive and the report comes from another source. A mark whose process is gone is
 * stale (a `kill -9`, then an agent without the mod in the same pane), so the report replaces it.
 */
export function planReport(input: ReportInput): AgentChange | null {
  const { current, state, fromMod, payload } = input;
  const change: AgentChange = { set: {}, unset: [] };
  const put = (field: keyof PaneOptions, value: string) => {
    if (value === "") {
      if (current[field] !== "") change.unset.push(OPTION_NAMES[field]);
    } else {
      change.set[OPTION_NAMES[field]] = value;
    }
  };

  if (!fromMod && current.mod !== "" && input.isMarkAlive) return null;
  if (state === "clear") return { set: {}, unset: OPTION_FIELDS.map((f) => OPTION_NAMES[f]) };

  if (current.state !== state) {
    put("since", String(input.now));
    put("state", state);
    // Seen belongs to the state it was seen in. A done that arrives in front of the user needs
    // no later look.
    put("seen", state === "done" && input.isOnScreen ? "1" : "");
  }
  if (!fromMod) {
    // What a dead mod left behind describes another session.
    if (current.mod !== "") for (const field of ["mod", "pid", "session", "configDir", "why"] as const) put(field, "");
    return change;
  }

  put("mod", payload.mod || "unknown");
  put("pid", String(input.callerPid));
  if (payload.sessionId) put("session", payload.sessionId);
  if (payload.configDir) put("configDir", payload.configDir);
  if (payload.why !== undefined) put("why", oneLine(payload.why));
  if (payload.tasks !== undefined) put("tasks", syncLog(current.tasks, payload.tasks));
  return change;
}

/**
 * Whether a planned change sets or removes a pane's state, so the status-bar summary needs
 * rebuilding. A repeated state, a dropped report and a change of other options don't.
 */
export function changesState(change: AgentChange | null): boolean {
  const state = OPTION_NAMES.state;
  return change !== null && (state in change.set || change.unset.includes(state));
}
