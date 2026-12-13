import { tally } from "../tasks";

export const AGENT_STATES = ["waiting", "done", "running", "idle"] as const;
export type AgentState = (typeof AGENT_STATES)[number];
export interface TaskCount { ready: number; total: number }
export interface Agent { state: AgentState; since: number; tasks: TaskCount | null }
export interface AgentChange { set: Record<string, string>; unset: string[] }
export interface RunningAgentSession { agentId: string; directory: string; configDir: string }
export interface PaneAgent {
  pane: string; state: AgentState; since: number; tasks: TaskCount | null;
  why: string; sessionId: string; configDir: string; mod: string;
}
export interface PaneOptions {
  state: string; since: string; tasks: string; why: string; session: string;
  configDir: string; mod: string; pid: string; seen: string; cwd: string;
}

export const OPTION_NAMES: Record<keyof PaneOptions, string> = {
  state: "@agent_state", since: "@agent_since", tasks: "@agent_tasks", why: "@agent_why", session: "@agent_session",
  configDir: "@agent_config_dir", mod: "@agent_mod", pid: "@agent_pid", seen: "@agent_seen", cwd: "@agent_cwd",
};
export const OPTION_FIELDS = Object.keys(OPTION_NAMES) as (keyof PaneOptions)[];
export const NO_OPTIONS: PaneOptions = Object.fromEntries(OPTION_FIELDS.map((f) => [f, ""])) as unknown as PaneOptions;

const isAgentState = (s: string | undefined): s is AgentState => AGENT_STATES.includes(s as AgentState);

export function moreUrgent(a: Agent | null, b: Agent | null): Agent | null {
  if (!a || !b) return a ?? b;
  const rank = AGENT_STATES.indexOf(a.state) - AGENT_STATES.indexOf(b.state);
  return rank !== 0 ? (rank < 0 ? a : b) : a.since <= b.since ? a : b;
}

export const addTasks = (a: TaskCount | null, b: TaskCount | null): TaskCount | null =>
  !a || !b ? (a ?? b) : { ready: a.ready + b.ready, total: a.total + b.total };

export function shownState(recorded: AgentState, seen: boolean, tasksRunning: boolean): AgentState {
  if (recorded === "done" && tasksRunning) return "running";
  return recorded === "done" && seen ? "idle" : recorded;
}

export function panesBySession(rows: string[][], shells: readonly string[]): Map<string, PaneAgent[]> {
  const atPrompt = new Set(shells);
  const panes = new Map<string, PaneAgent[]>();
  for (const row of rows) {
    const [name = "", reported, since, command = "", log = "", seen = "", pane = "", mod = "", sessionId = "", configDir = ""] = row;
    if (atPrompt.has(command.replace(/^-/, ""))) continue;
    const count = tally(log);
    const state = isAgentState(reported) ? shownState(reported, seen === "1", count !== null) : count ? "running" : null;
    if (!state) continue;
    const agent: PaneAgent = {
      pane, state, since: Number(since) || 0,
      tasks: count && { ready: count.ready, total: count.total },
      why: row.slice(10).join(" "), sessionId, configDir, mod,
    };
    panes.set(name, [...(panes.get(name) ?? []), agent]);
  }
  return panes;
}

export function mostUrgent(panes: readonly PaneAgent[]): Agent | null {
  let urgent: Agent | null = null;
  let tasks: TaskCount | null = null;
  for (const { state, since, tasks: paneTasks } of panes) {
    urgent = moreUrgent(urgent, { state, since, tasks: paneTasks });
    tasks = addTasks(tasks, paneTasks);
  }
  return urgent && { ...urgent, tasks };
}

export function agentsBySession(rows: string[][], shells: readonly string[]): Map<string, Agent> {
  const agents = new Map<string, Agent>();
  for (const [name, panes] of panesBySession(rows, shells)) {
    const agent = mostUrgent(panes);
    if (agent) agents.set(name, agent);
  }
  return agents;
}

export function runningAgentSessions(rows: string[][], shells: readonly string[]): RunningAgentSession[] {
  const atPrompt = new Set(shells);
  const found = new Map<string, RunningAgentSession>();
  for (const [command = "", agentId = "", configDir = "", cwd = "", path = ""] of rows) {
    if (agentId === "" || atPrompt.has(command.replace(/^-/, "")) || found.has(agentId)) continue;
    found.set(agentId, { agentId, directory: cwd || path, configDir });
  }
  return [...found.values()];
}
