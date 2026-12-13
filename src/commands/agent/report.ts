import type { AgentStateName } from "../../config";
import { syncLog } from "../../tasks";
import { OPTION_FIELDS, OPTION_NAMES, type AgentChange, type PaneOptions } from "../../tmux";
import { parseJsonPayload } from "../../utils";

export const MOD_SOURCE = "claude-mod";
export interface ModPayload { mod?: string; sessionId?: string; configDir?: string; cwd?: string; why?: string; tasks?: string[] }
export interface ReportInput {
  current: PaneOptions; state: AgentStateName | "clear"; fromMod: boolean; payload: ModPayload;
  callerPid: number; isMarkAlive: boolean; isOnScreen: boolean; now: number;
}

const oneLine = (text: string) => [...text.replace(/[\s\x00-\x1f\x7f]+/g, " ").trim()].slice(0, 120).join("").trim();

export function parsePayload(bytes: Uint8Array): { payload: ModPayload; problem: string | null } {
  const parsed = parseJsonPayload(bytes);
  if (!parsed.ok) return { payload: {}, problem: parsed.reason === "empty" ? "no payload" : "payload isn't JSON" };
  const raw = parsed.value;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { payload: {}, problem: "payload isn't a JSON object" };
  const f = raw as Record<string, unknown>;
  const payload: ModPayload = {};
  if (typeof f.mod === "string") payload.mod = f.mod;
  if (typeof f.session_id === "string") payload.sessionId = f.session_id;
  if (typeof f.config_dir === "string") payload.configDir = f.config_dir;
  if (typeof f.cwd === "string") payload.cwd = f.cwd;
  if (typeof f.why === "string") payload.why = f.why;
  if (Array.isArray(f.tasks)) payload.tasks = f.tasks.filter((id): id is string => typeof id === "string" && id !== "");
  return { payload, problem: null };
}

export function planReport(input: ReportInput): AgentChange | null {
  const { current, state, fromMod, payload } = input;
  const change: AgentChange = { set: {}, unset: [] };
  const put = (field: keyof PaneOptions, value: string) => {
    if (value === "") { if (current[field] !== "") change.unset.push(OPTION_NAMES[field]); }
    else change.set[OPTION_NAMES[field]] = value;
  };
  if (!fromMod && current.mod !== "" && input.isMarkAlive) return null;
  if (state === "clear") return { set: {}, unset: OPTION_FIELDS.map((f) => OPTION_NAMES[f]) };
  if (current.state !== state) {
    put("since", String(input.now));
    put("state", state);
    put("seen", state === "done" && input.isOnScreen ? "1" : "");
  }
  if (!fromMod) {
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

export const changesState = (change: AgentChange | null): boolean =>
  change !== null && (OPTION_NAMES.state in change.set || change.unset.includes(OPTION_NAMES.state));
