import { HOME } from "./config";
import { type Metadata, optionName, parseShowOptions, showOptionsBlocks } from "./meta";
import { indexByTmsId, newTmsId, ownIdArgs, parseOwnIdOption, parseOwnIds, parseSessionOptions, type SessionOptions, type SessionRow, sharedIdMessage, TMS_ID_OPTION } from "./session-id";
import { tally } from "./tasks";

/** Agent states, most urgent first. "idle": the agent is up and there is nothing to read. */
export const AGENT_STATES = ["waiting", "done", "running", "idle"] as const;
export type AgentState = (typeof AGENT_STATES)[number];

export interface Agent {
  state: AgentState;
  /** Unix seconds when the state was entered. */
  since: number;
  /** Child tasks (subagents) of the current round, while any run. */
  tasks: TaskCount | null;
}

export interface TaskCount {
  ready: number;
  total: number;
}

/**
 * A pane's `@agent_*` options by field, written through `tms agent status` and `tms agent task`.
 * An unset option is "". The contract is in issue #15.
 */
export interface PaneOptions {
  state: string;
  /** Unix seconds when the state was entered. */
  since: string;
  /** The task log (see tasks.ts). */
  tasks: string;
  /** One line saying why the pane is in its state. */
  why: string;
  /** The Claude session id. */
  session: string;
  configDir: string;
  /** The tms mod's version. Set means the mod reports for this pane. */
  mod: string;
  /** Pid of the Claude process whose mod reported. */
  pid: string;
  /** "1" once the user has seen the pane in this state. */
  seen: string;
  /** The agent session's directory, set by `tms agent start`. */
  cwd: string;
}

export const OPTION_NAMES: Record<keyof PaneOptions, string> = {
  state: "@agent_state",
  since: "@agent_since",
  tasks: "@agent_tasks",
  why: "@agent_why",
  session: "@agent_session",
  configDir: "@agent_config_dir",
  mod: "@agent_mod",
  pid: "@agent_pid",
  seen: "@agent_seen",
  cwd: "@agent_cwd",
};

export const OPTION_FIELDS = Object.keys(OPTION_NAMES) as (keyof PaneOptions)[];

export const NO_OPTIONS: PaneOptions = Object.fromEntries(OPTION_FIELDS.map((f) => [f, ""])) as unknown as PaneOptions;

/** Pane options to set (by option name) and to remove. */
export interface AgentChange {
  set: Record<string, string>;
  unset: string[];
}

const STATE_OPTION = OPTION_NAMES.state;
const SINCE_OPTION = OPTION_NAMES.since;
const TASKS_OPTION = OPTION_NAMES.tasks;

/** The `list-panes` columns after the seen flag (see panesBySession). The why line is last. */
const PANE_COLUMNS = ["#{pane_id}", ...(["mod", "session", "configDir", "why"] as const).map((f) => `#{${OPTION_NAMES[f]}}`)].join("\t");

const isAgentState = (s: string | undefined): s is AgentState => AGENT_STATES.includes(s as AgentState);

/** The more urgent of two agents; on a tie the one in that state longest. */
export function moreUrgent(a: Agent | null, b: Agent | null): Agent | null {
  if (!a || !b) return a ?? b;
  const rank = AGENT_STATES.indexOf(a.state) - AGENT_STATES.indexOf(b.state);
  if (rank !== 0) return rank < 0 ? a : b;
  return a.since <= b.since ? a : b;
}

/** Adds up task counts; null when neither has any. */
export function addTasks(a: TaskCount | null, b: TaskCount | null): TaskCount | null {
  if (!a || !b) return a ?? b;
  return { ready: a.ready + b.ready, total: a.total + b.total };
}

/**
 * The state to show for a pane, from the one recorded on it. A `done` whose child tasks still run
 * is running, and a `done` the user has seen is idle: there is nothing left to read. Seeing a
 * pane never rewrites its recorded state, so this is the one place that rule lives.
 */
export function shownState(recorded: AgentState, seen: boolean, tasksRunning: boolean): AgentState {
  if (recorded === "done" && tasksRunning) return "running";
  if (recorded === "done" && seen) return "idle";
  return recorded;
}

/** One pane an agent runs in, as the snapshot lists it. */
export interface PaneAgent {
  /** The pane's id, e.g. `%86`. */
  pane: string;
  /** The state to show (see shownState). */
  state: AgentState;
  /** Unix seconds when the recorded state was entered. */
  since: number;
  /** Child tasks (subagents) of the current round, while any run. */
  tasks: TaskCount | null;
  /** One line saying why the pane is in its state; "" when unknown. */
  why: string;
  /** The Claude session id, from the tms mod; "" for a pane only hooks report for. */
  sessionId: string;
  /** The Claude config dir of that session; "" without the mod. */
  configDir: string;
  /** The tms mod's version; "" when hooks report for the pane. */
  mod: string;
}

/**
 * The agent panes of each session, from `list-panes` rows of session, state, since, foreground
 * command, task log, seen flag, pane id, mod version, Claude session id, config dir and why line.
 * Each pane has its shown state (see shownState). A pane with nothing recorded but child tasks
 * running counts as running.
 * A marker on a pane whose foreground command is a shell (in `shells`) is left over from an agent
 * that died without clearing it, and is ignored.
 */
export function panesBySession(rows: string[][], shells: readonly string[]): Map<string, PaneAgent[]> {
  const atPrompt = new Set(shells);
  const panes = new Map<string, PaneAgent[]>();
  for (const row of rows) {
    const [name = "", reported, since, command = "", log = "", seen = "", pane = "", mod = "", sessionId = "", configDir = ""] = row;
    if (atPrompt.has(command.replace(/^-/, ""))) continue;
    const count = tally(log);
    let state: AgentState;
    if (isAgentState(reported)) state = shownState(reported, seen === "1", count !== null);
    else if (count) state = "running";
    else continue;
    const agent: PaneAgent = {
      pane,
      state,
      since: Number(since) || 0,
      tasks: count && { ready: count.ready, total: count.total },
      // The last column, so a tab in it can't shift the others.
      why: row.slice(10).join(" "),
      sessionId,
      configDir,
      mod,
    };
    panes.set(name, [...(panes.get(name) ?? []), agent]);
  }
  return panes;
}

/** The most urgent of a session's agent panes; its task count adds up all of them. */
export function mostUrgent(panes: readonly PaneAgent[]): Agent | null {
  let urgent: Agent | null = null;
  let tasks: TaskCount | null = null;
  for (const { state, since, tasks: paneTasks } of panes) {
    urgent = moreUrgent(urgent, { state, since, tasks: paneTasks });
    tasks = addTasks(tasks, paneTasks);
  }
  return urgent && { ...urgent, tasks };
}

/** Most urgent agent per session, from the same rows as panesBySession. */
export function agentsBySession(rows: string[][], shells: readonly string[]): Map<string, Agent> {
  const agents = new Map<string, Agent>();
  for (const [name, panes] of panesBySession(rows, shells)) {
    const agent = mostUrgent(panes);
    if (agent) agents.set(name, agent);
  }
  return agents;
}

export interface Session {
  /** tmux's `$N` id: a stable target while the session is renamed. */
  id: string;
  name: string;
  /** Unix seconds. */
  lastAttached: number;
  /** Unix seconds. */
  activity: number;
  /** Active pane's current path. */
  path: string;
  attached: boolean;
  /** Most urgent agent state across the session's panes. */
  agent: Agent | null;
  /** Every agent pane of the session, in tmux's pane order. */
  agents: PaneAgent[];
  /** User metadata from the session's `@tms_meta_*` options (see meta.ts). */
  meta: Metadata;
  /** The session's own `@tms_id` (see session-id.ts); "" for a session without one. */
  tmsId: string;
}

export interface Snapshot {
  sessions: Session[];
  /** Session of the client running the picker, if any. */
  current: string | null;
  /** The status-bar summary in `@tms_status` as read: "" when it isn't set. */
  status: string;
}

async function tmux(...args: string[]): Promise<string> {
  const proc = Bun.spawn(["tmux", ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`tmux ${args[0]}: ${err.trim() || `exit ${code}`}`);
  return out;
}

function lines(out: string): string[][] {
  return out
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.split("\t"));
}

/** Exact-match target for a session name. */
const target = (name: string) => `=${name}`;

/** The `list-panes` call the agent panes are read from (see panesBySession). */
const LIST_PANES = [
  "list-panes",
  "-a",
  "-F",
  `#{session_name}\t#{${STATE_OPTION}}\t#{${SINCE_OPTION}}\t#{pane_current_command}\t#{${TASKS_OPTION}}\t#{${OPTION_NAMES.seen}}\t${PANE_COLUMNS}`,
];

/**
 * Every session's agent panes, without the rest of the snapshot: one tmux call, for commands that
 * only need the needs-me list. Sessions without an agent pane are left out.
 */
export async function agentPanes(shells: readonly string[]): Promise<{ name: string; agents: PaneAgent[] }[]> {
  const panes = panesBySession(lines(await tmux(...LIST_PANES)), shells);
  return [...panes].map(([name, agents]) => ({ name, agents }));
}

/** An agent session running in a pane, as the tms mod reported it. */
export interface RunningAgentSession {
  /** The agent tool's own id for it, from `@agent_session`. */
  agentId: string;
  /** Its `@agent_cwd`, else the pane's current path. */
  directory: string;
  configDir: string;
}

/**
 * The agent sessions running in one session, from `list-panes` rows of foreground command, agent
 * session id, config dir, `@agent_cwd` and current path. Only panes with an agent session id count:
 * a pane only hooks report for has none. A marker on a pane whose foreground command is a shell (in
 * `shells`) is left over, as in `panesBySession`. An agent session in two panes is listed once.
 */
export function runningAgentSessions(rows: string[][], shells: readonly string[]): RunningAgentSession[] {
  const atPrompt = new Set(shells);
  const found = new Map<string, RunningAgentSession>();
  for (const [command = "", agentId = "", configDir = "", cwd = "", path = ""] of rows) {
    if (agentId === "" || atPrompt.has(command.replace(/^-/, "")) || found.has(agentId)) continue;
    found.set(agentId, { agentId, directory: cwd || path, configDir });
  }
  return [...found.values()];
}

/** The agent sessions running in the session with this `$N` id (see `runningAgentSessions`). */
export async function runningAgentSessionsIn(sessionId: string, shells: readonly string[]): Promise<RunningAgentSession[]> {
  const format = ["#{pane_current_command}", ...(["session", "configDir", "cwd"] as const).map((f) => `#{${OPTION_NAMES[f]}}`), "#{pane_current_path}"];
  return runningAgentSessions(lines(await tmux("list-panes", "-s", "-t", `${sessionId}:`, "-F", format.join("\t"))), shells);
}

/**
 * The client running this command and the pane it shows. Under `run-shell` from a key binding,
 * tmux resolves the client whose key was pressed; `$TMUX_PANE` isn't set for such a job and may be
 * inherited from elsewhere, so it isn't read. Null outside tmux or with no client.
 */
export async function clientHere(): Promise<{ client: string; pane: string } | null> {
  if (!process.env.TMUX) return null;
  const out = await tmux("display-message", "-p", "#{client_name}\t#{pane_id}").catch(() => "");
  const [client = "", pane = ""] = out.trim().split("\t");
  return client && pane ? { client, pane } : null;
}

/** Shows a line in a client's message line. A `#` in the text is shown as is. */
export async function showMessage(client: string, text: string): Promise<void> {
  await tmux("display-message", "-c", client, text.replaceAll("#", "##"));
}

/** Switches a client to a pane and marks it seen, in one call (see switchArgs). */
export async function switchClientTo(client: string, name: string, pane: string): Promise<void> {
  await tmux(...switchArgs(name, pane, client));
}

/** The global option the status line reads the summary from, with `#{@tms_status}`. */
export const STATUS_OPTION = "@tms_status";

/** Writes the status-bar summary. tmux would take a trailing `;` as a command separator. */
export async function writeStatus(value: string): Promise<void> {
  await tmux("set-option", "-g", STATUS_OPTION, value.replace(/;$/, "\\;"));
}

/** Removes the status-bar summary. Removing it when it isn't set is not an error. */
export async function removeStatus(): Promise<void> {
  await tmux("set-option", "-gu", "-q", STATUS_OPTION);
}

/** `shells`: foreground commands that mean a pane is back at a prompt (see agentsBySession). */
export async function snapshot(shells: readonly string[]): Promise<Snapshot> {
  const [sessionsOut, panesOut, current] = await Promise.all([
    tmux(
      "list-sessions",
      "-F",
      // The global @tms_status rides along last, so the picker can tell a stale summary without
      // another call. It is the same on every row.
      `#{session_id}\t#{session_name}\t#{session_last_attached}\t#{session_activity}\t#{pane_current_path}\t#{session_attached}\t#{${STATUS_OPTION}}`,
    ).then((out) => lines(out)),
    tmux(...LIST_PANES),
    process.env.TMUX
      ? tmux("display-message", "-p", "#S").then((s) => s.trim(), () => null)
      : Promise.resolve(null),
  ]);

  const panes = panesBySession(lines(panesOut), shells);
  const ids = sessionsOut.map(([id = ""]) => id);
  const options = await sessionOptionsOf(ids);

  const sessions = sessionsOut.map(
    ([id = "", name = "", lastAttached, activity, path = "", attached = ""], i): Session => ({
      id,
      name,
      lastAttached: Number(lastAttached) || 0,
      activity: Number(activity) || 0,
      path,
      attached: attached !== "0",
      agent: mostUrgent(panes.get(name) ?? []),
      agents: panes.get(name) ?? [],
      meta: options[i]?.meta ?? {},
      tmsId: options[i]?.tmsId ?? "",
    }),
  );

  // The summary may itself hold a tab, so it is everything after the sixth column.
  const [first] = sessionsOut;
  const status = first ? first.slice(6).join("\t") : "";
  return { sessions, current: current || null, status };
}

/** tmux treats `.` and `:` as target separators, so they can't appear in session names. */
export function sanitizeName(name: string): string {
  return name.trim().replace(/[.:]/g, "_");
}

/**
 * Marks the pane a switch puts on screen as seen: the pane given, else the active pane of the
 * session's active window, which is what `=name:` resolves to.
 */
export function seenArgs(name: string, pane?: string): string[] {
  return ["set-option", "-p", "-t", pane ?? `${target(name)}:`, OPTION_NAMES.seen, "1"];
}

/**
 * Switches the client to a pane, or to a session's active pane, and marks it seen in the same
 * call. A pane id as the target selects its session, window and pane at once (and unzooms a window
 * zoomed on another pane). A pane that has gone fails the switch before the mark runs.
 */
export function switchArgs(name: string, pane?: string, client?: string): string[] {
  const which = client ? ["-c", client] : [];
  return ["switch-client", ...which, "-t", pane ?? target(name), ";", ...seenArgs(name, pane)];
}

/**
 * Switches to a session, landing on `pane` when given, and marks the pane that shows as seen. A
 * pane that has gone since the snapshot falls back to the session. Must run after the TUI is torn
 * down: outside tmux it attaches in this terminal. `seen` runs once the pane is marked: after the
 * switch, or outside tmux before attaching, which lasts until the client detaches.
 */
export async function switchTo(name: string, pane?: string, seen?: () => Promise<unknown>): Promise<void> {
  if (process.env.TMUX) {
    const landed = pane ? await tmux(...switchArgs(name, pane)).then(() => true, () => false) : false;
    if (!landed) await tmux(...switchArgs(name));
    await seen?.();
  } else {
    // attach-session stays in the foreground until the client detaches, so mark first. A pane
    // that can't be marked has gone, so attach to the session instead.
    const landing = pane && (await tmux(...seenArgs(name, pane)).then(() => pane, () => undefined));
    if (!landing) await tmux(...seenArgs(name)).catch(() => {});
    await seen?.();
    const proc = Bun.spawn(["tmux", "attach-session", "-t", landing || target(name)], {
      stdio: ["inherit", "inherit", "inherit"],
    });
    await proc.exited;
  }
}

/** Creates a session that carries its `@tms_id` from the start: both happen in one tmux call. */
export async function create(name: string, cwd = HOME): Promise<void> {
  await tmux("new-session", "-d", "-s", name, "-c", cwd, ";", "set-option", "-t", `${target(name)}:`, TMS_ID_OPTION, newTmsId());
}

/**
 * The session's `@tms_id`, given one first if it has none. `set-option -o` never overwrites a set
 * option, and the value is read back in the same call, so two callers racing on one session agree.
 * Throws, naming the sessions, when another live session carries the same id: tms never picks one.
 */
export async function ensureTmsId(name: string): Promise<string> {
  // `set-option` and `show-options` resolve `=name` only with the trailing `:`.
  const session = `${target(name)}:`;
  const out = await tmux(
    "set-option", "-o", "-q", "-t", session, TMS_ID_OPTION, newTmsId(),
    ";", "show-options", "-v", "-t", session, TMS_ID_OPTION,
  );
  const id = out.trim();
  if (!id) throw new Error(`tmux: no ${TMS_ID_OPTION} on session "${name}"`);
  const carriers = indexByTmsId(await sessionRows()).shared.get(id);
  if (carriers) throw new Error(sharedIdMessage(new Map([[id, carriers]])));
  return id;
}

/**
 * The session's own `@tms_id`, or "" when it has none. Never gives it one. Targets tmux's `$N` id,
 * so a session renamed since it was looked up is still the one read; null when it has ended.
 */
export async function tmsIdOf(session: SessionRef): Promise<string | null> {
  try {
    // No -A: a value set globally is not the session's own. No -q: it would also hide an ended
    // session, which then read as one with no id.
    return (await tmux("show-options", "-v", "-t", `${session.id}:`, TMS_ID_OPTION)).trim();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    if (/invalid option/.test(error.message)) return "";
    if (/no such session|can't find session/.test(error.message)) return null;
    throw error;
  }
}

/** Every live session that has an id, by id. Throws, naming the sessions, when two share one. */
export async function liveSessionsByTmsId(): Promise<Map<string, SessionRow>> {
  const { sessions, shared } = indexByTmsId(await sessionRows());
  if (shared.size > 0) throw new Error(sharedIdMessage(shared));
  return sessions;
}

/** Every live session with its own `@tms_id` ("" for none), in two tmux calls. */
async function sessionRows(): Promise<SessionRow[]> {
  const listed = lines(await tmux("list-sessions", "-F", "#{session_id}\t#{session_name}"));
  if (listed.length === 0) return [];
  // Each session's own value, in one more call: see ownIdArgs. A session that ends in between has none.
  const own = parseOwnIds(await tmux(...ownIdArgs(listed.map(([id = ""]) => id))));
  return listed.map(([id = "", name = ""]) => ({ id, name, tmsId: own.get(id) ?? "" }));
}

export async function kill(name: string): Promise<void> {
  await tmux("kill-session", "-t", target(name));
}

export async function rename(from: string, to: string): Promise<void> {
  await tmux("rename-session", "-t", target(from), to);
}

export interface PreviewWindow {
  active: boolean;
  label: string;
  path: string;
}

export interface Preview {
  windows: PreviewWindow[];
  /** Active pane contents plus scrollback, with ANSI escapes. */
  content: string;
}

/** `historyLines`: scrollback captured above the visible screen. */
export async function preview(name: string, historyLines: number): Promise<Preview> {
  const [windowsOut, content] = await Promise.all([
    tmux(
      "list-windows",
      "-t",
      target(name),
      "-F",
      "#{window_active}\t#{window_index}:#{window_name}\t#{pane_current_path}",
    ),
    // `=name:` resolves to the active pane of the session's active window.
    tmux("capture-pane", "-ep", "-S", `-${historyLines}`, "-t", `${target(name)}:`),
  ]);
  const windows = lines(windowsOut).map(([active, label = "", path = ""]) => ({
    active: active === "1",
    label,
    path: tildify(path),
  }));
  return { windows, content: content.replace(/\s+$/, "") };
}

export function tildify(path: string): string {
  return path === HOME || path.startsWith(HOME + "/") ? "~" + path.slice(HOME.length) : path;
}

export interface AgentPane {
  options: PaneOptions;
  /** The user can see the pane now: the active pane of the active window of an attached session. */
  isOnScreen: boolean;
}

export const NO_PANE: AgentPane = { options: NO_OPTIONS, isOnScreen: false };

/** The tmux format `agentPaneOf` reads, and the reading of its output. */
const PANE_FORMAT = [
  "#{&&:#{pane_active},#{&&:#{window_active},#{session_attached}}}",
  ...OPTION_FIELDS.map((f) => `#{${OPTION_NAMES[f]}}`),
].join("\t");

export function parseAgentPane(out: string): AgentPane {
  const [onScreen, ...values] = out.replace(/\n$/, "").split("\t");
  const options = Object.fromEntries(OPTION_FIELDS.map((f, i) => [f, values[i]?.trim() ?? ""])) as unknown as PaneOptions;
  return { options, isOnScreen: onScreen === "1" };
}

/** A pane's `@agent_*` options and whether it is on screen, read in one call. */
export async function agentPaneOf(pane: string): Promise<AgentPane> {
  return parseAgentPane(await tmux("display-message", "-p", "-t", pane, PANE_FORMAT));
}

/** What `tms agent explain` reads about a pane, in one call. Null for a pane that doesn't exist. */
export async function explainPaneOf(
  pane: string,
): Promise<{ pane: string; where: string; command: string; options: PaneOptions } | null> {
  const format = `#{pane_id}\t#{session_name}:#{window_index}.#{pane_index}\t#{pane_current_command}\t${PANE_FORMAT}`;
  const [id = "", where = "", command = "", ...rest] = (await tmux("display-message", "-p", "-t", pane, format))
    .replace(/\n$/, "")
    .split("\t");
  if (id === "") return null;
  return { pane: id, where, command, options: parseAgentPane(rest.join("\t")).options };
}

/**
 * Which seen-hook lines `tms agent setup` printed are loaded: "plain" (slice 1's), "summary" (the
 * status-bar variant, which also rebuilds the summary), or null for none.
 */
export type SeenHooks = "plain" | "summary" | null;

/** Which seen hooks a `show-hooks` output holds. */
export function seenHooksIn(out: string): SeenHooks {
  if (!out.includes(OPTION_NAMES.seen)) return null;
  return out.includes("tms agent summary") ? "summary" : "plain";
}

/** Which seen hooks are loaded (see SeenHooks). */
export async function seenHooks(): Promise<SeenHooks> {
  const hooks = await Promise.all([tmux("show-hooks", "-g"), tmux("show-hooks", "-gw").catch(() => "")]);
  return seenHooksIn(hooks.join("\n"));
}

/** A pane's `@agent_*` options. All "" for a pane that doesn't exist. */
export async function agentOptionsOf(pane: string): Promise<PaneOptions> {
  return (await agentPaneOf(pane)).options;
}

/**
 * Applies a change to a pane's agent options in one tmux invocation, so a reader never sees half
 * of a report. tmux takes an argument ending in `;` as a command separator unless it is escaped.
 */
export async function applyAgentChange(pane: string, change: AgentChange): Promise<void> {
  const args = changeArgs(pane, change);
  if (args.length > 0) await tmux(...args);
}

/** The tmux arguments for a change: its `set-option` commands joined with `;`. None for no change. */
export function changeArgs(pane: string, change: AgentChange): string[] {
  const commands = [
    ...change.unset.map((name) => ["set-option", "-p", "-u", "-q", "-t", pane, name]),
    ...Object.entries(change.set).map(([name, value]) => [
      "set-option", "-p", "-t", pane, name, value.replace(/;$/, "\\;"),
    ]),
  ];
  return commands.flatMap((command, i) => (i > 0 ? [";", ...command] : command));
}

/** display-message exits 0 with empty output for a missing pane, so the output is what counts. */
export async function paneExists(pane: string): Promise<boolean> {
  return tmux("display-message", "-p", "-t", pane, "#{pane_id}").then(
    (id) => id.trim() !== "",
    () => false,
  );
}

export async function agentStateOf(pane: string): Promise<string> {
  return (await tmux("show-options", "-p", "-q", "-v", "-t", pane, STATE_OPTION)).trim();
}

/**
 * The name and own `@tms_id` ("" when it has none) of the session a pane is in, from one tmux
 * process. `show-options -t <pane>` lists that session's own options, so a server-wide `@tms_id`
 * is not mistaken for the session's. Throws for a pane that doesn't exist.
 */
export async function paneSessionOf(pane: string): Promise<{ name: string; tmsId: string }> {
  const out = await tmux("display-message", "-p", "-t", pane, "#{session_name}", ";", "show-options", "-t", pane);
  const newline = out.indexOf("\n");
  return { name: out.slice(0, newline), tmsId: parseOwnIdOption(out.slice(newline + 1)) };
}

/**
 * The options of several sessions (by `$N` id), in order, from one tmux process running
 * `show-options` per session with an empty line between them. That aborts when a session has
 * gone meanwhile, so it then falls back to one call per session, treating failures as no options.
 * Nothing here assigns an id.
 */
export async function sessionOptionsOf(ids: readonly string[]): Promise<SessionOptions[]> {
  if (ids.length === 0) return [];
  const chain = ids.flatMap((id, i) => [
    ...(i > 0 ? [";"] : []),
    "show-options", "-t", id, ";",
    "display-message", "-p", "",
  ]);
  try {
    return showOptionsBlocks(await tmux(...chain), ids.length).map(parseSessionOptions);
  } catch {
    return Promise.all(
      ids.map((id) =>
        tmux("show-options", "-t", id).then(parseSessionOptions, (): SessionOptions => ({ meta: {}, tmsId: "" })),
      ),
    );
  }
}

/** Metadata of one session (by name or id). */
export async function showMeta(session: string): Promise<Metadata> {
  return parseShowOptions(await tmux("show-options", "-t", session));
}

export async function setMeta(session: string, key: string, value: string): Promise<void> {
  await tmux("set-option", "-t", session, optionName(key), value);
}

/** Removing a key that isn't set is not an error. */
export async function unsetMeta(session: string, key: string): Promise<void> {
  await tmux("set-option", "-u", "-q", "-t", session, optionName(key));
}

export interface SessionRef {
  id: string;
  name: string;
}

/**
 * The caller's session: that of `$TMUX_PANE`, else of the client (`$TMUX`), else null outside
 * tmux. display-message prints nothing for a pane that no longer exists.
 */
export async function currentSession(env: NodeJS.ProcessEnv = process.env): Promise<SessionRef | null> {
  if (!env.TMUX) return null;
  const target = env.TMUX_PANE ? ["-t", env.TMUX_PANE] : [];
  const out = await tmux("display-message", "-p", ...target, "#{session_id}\t#{session_name}").catch(() => "");
  const [id, name] = out.trim().split("\t");
  return id && name ? { id, name } : null;
}

/** The session with exactly this name, or null. */
export async function sessionByName(name: string): Promise<SessionRef | null> {
  const rows = lines(await tmux("list-sessions", "-F", "#{session_id}\t#{session_name}"));
  const row = rows.find(([, n]) => n === name);
  return row ? { id: row[0]!, name } : null;
}

/** Appends a task event (`+id` / `-id`) to a pane's task log. tmux appends atomically. */
export async function appendTaskEvent(pane: string, event: string): Promise<void> {
  await tmux("set-option", "-p", "-a", "-t", pane, TASKS_OPTION, ` ${event}`);
}

export async function taskLogOf(pane: string): Promise<string> {
  return (await tmux("show-options", "-p", "-q", "-v", "-t", pane, TASKS_OPTION)).trim();
}

/** Replaces a pane's task log; an empty log removes it. */
export async function setTaskLog(pane: string, log: string): Promise<void> {
  if (log === "") await tmux("set-option", "-p", "-u", "-t", pane, TASKS_OPTION);
  else await tmux("set-option", "-p", "-t", pane, TASKS_OPTION, log);
}
