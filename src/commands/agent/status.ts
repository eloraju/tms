import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getConfig, stateDir } from "../../config";
import { idsFromField, syncLog } from "../../tasks";
import * as tmux from "../../tmux";
import { parseArgs } from "../shared";
import { changesState, MOD_SOURCE, parsePayload, planReport } from "./report";
import { rebuildStatus } from "./summary";
import {
  isReportedState,
  log,
  logFailures,
  readPayload,
  REPORTED_STATES,
  resolve,
  resolversFor,
  type Attempt,
} from "./resolve";

/**
 * `tms agent status [--pane <id>] [--source <name>] [--tasks-field <path> [--tasks-type <type>]] [--background] [--check]
 * [state]`: records an agent state on a pane, or prints the current one. The pane defaults to the caller's
 * ($TMUX_PANE). Resolvers configured for the state may replace it; they get the hook's payload
 * from stdin. A report from the tms mod (`--source claude-mod`) carries a JSON payload on stdin and
 * marks the pane; other sources' reports for a marked pane are dropped (see report.ts). Runs from
 * agent hooks, so it never fails them: bad input, resolver problems and tmux errors still exit 0.
 */
export async function status(args: string[]): Promise<void> {
  const { pane = process.env.TMUX_PANE, state, source, tasksField, tasksType, check, background } = parse(args);
  if (state === undefined) {
    if (!pane) return void console.log("not in tmux (pass --pane <id>)");
    if (!(await tmux.paneExists(pane))) return void console.log(`no pane ${pane}`);
    return void console.log((await tmux.agentStateOf(pane)) || "none");
  }
  if (!isReportedState(state)) {
    console.error(`tms: unknown agent state "${state}" (${REPORTED_STATES.join(", ")})`);
    return;
  }

  const { config, warning } = getConfig();
  if (check) return checkResolvers(state, pane, source);
  if (!pane) return;
  if (warning) logOnce(warning);
  const { options: current, isOnScreen } = await tmux.agentPaneOf(pane).catch(() => tmux.NO_PANE);
  const fromMod = source === MOD_SOURCE;
  const isMarkAlive = isAlive(Number(current.pid));
  // Dropped in the end anyway (see planReport), so don't run resolvers for it.
  if (!fromMod && current.mod !== "" && isMarkAlive) return;
  if (background && !appliesInBackground(current.state)) return;

  const hasResolvers = resolversFor(config, state, source).length > 0;
  // Only read the payload when something uses it.
  const payload = fromMod || hasResolvers || tasksField ? await readPayload() : new Uint8Array();

  if (tasksField) await syncTasks(pane, payload, tasksField, tasksType).catch(() => {});

  let recorded = state;
  if (hasResolvers) {
    const input = { reported: state, previous: current.state, pane, source, payload };
    const { state: resolved, attempts } = await resolve(config, input);
    logFailures(input, attempts);
    recorded = resolved;
  }

  const parsed = fromMod ? parsePayload(payload) : { payload: {}, problem: null };
  if (parsed.problem) log(`pane=${pane} source=${source}: ${parsed.problem}`);
  const change = planReport({
    // --tasks-field may just have rewritten the log.
    current: tasksField ? { ...current, tasks: await tmux.taskLogOf(pane).catch(() => current.tasks) } : current,
    state: recorded,
    fromMod,
    payload: parsed.payload,
    callerPid: process.ppid,
    isMarkAlive,
    isOnScreen,
    now: Math.floor(Date.now() / 1000),
  });
  if (change) await tmux.applyAgentChange(pane, change).catch(() => {});
  // Only with the status bar on, so with it off a report makes no extra tmux call.
  if (config.statusBar.enabled && changesState(change)) await rebuildStatus(config).catch(() => {});
}

/** Whether a process with this pid runs. One owned by another user (EPERM) counts. */
export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * For writes that don't go through `status` (the task log): false when the tms mod reports for
 * the pane, so the caller leaves it alone. A stale mark is removed first.
 */
export async function mayWriteFromHooks(pane: string): Promise<boolean> {
  const current = await tmux.agentOptionsOf(pane).catch(() => tmux.NO_OPTIONS);
  if (current.mod === "") return true;
  const change = planReport({
    current,
    state: current.state as tmux.AgentState,
    fromMod: false,
    payload: {},
    callerPid: process.ppid,
    isMarkAlive: isAlive(Number(current.pid)),
    isOnScreen: false,
    now: 0,
  });
  if (!change) return false;
  await tmux.applyAgentChange(pane, change).catch(() => {});
  return true;
}

/**
 * `--tasks-field`: the payload lists the tasks still running, which corrects the pane's task log
 * for ends that were never reported (a cancelled subagent fires no end event, for one).
 * `--tasks-type` keeps only the entries of one type, for lists that mix in other work.
 */
async function syncTasks(pane: string, payload: Uint8Array, field: string, type?: string): Promise<void> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(payload));
  } catch {
    return log(`pane=${pane} --tasks-field ${field}: payload isn't JSON`);
  }
  const running = idsFromField(parsed, field, type);
  if (running === null) return log(`pane=${pane} --tasks-field ${field}: no such array in the payload`);
  await tmux.setTaskLog(pane, syncLog(await tmux.taskLogOf(pane), running));
}

/** `--check`: runs the resolvers on stdin and prints what each did, without recording anything. */
async function checkResolvers(state: tmux.AgentState | "clear", pane: string | undefined, source: string | undefined) {
  const { config, warning, path } = getConfig();
  if (warning) console.log(`warning: ${warning}`);
  const list = config.agent.resolvers[state] ?? [];
  console.log(`config: ${path}`);
  console.log(`reported: ${state}${source ? ` (source ${source})` : " (no source)"}`);
  if (list.length === 0) {
    console.log(`no resolvers for "${state}"; it would be recorded as is`);
    return;
  }
  const previous = pane && (await tmux.paneExists(pane)) ? await tmux.agentStateOf(pane).catch(() => "") : "";
  const { state: resolved, attempts } = await resolve(config, {
    reported: state,
    previous,
    pane: pane ?? "",
    source,
    payload: await readPayload(),
  });
  for (const [index, resolver] of list.entries()) {
    const attempt = attempts.find((a) => a.index === index);
    console.log(`  #${index + 1} ${resolver.source ? `[${resolver.source}] ` : ""}${resolver.command}`);
    console.log(`      ${describe(attempt)}`);
  }
  console.log(`would record: ${resolved} (nothing recorded)`);
}

function describe(attempt: Attempt | undefined): string {
  if (!attempt) return "not run: an earlier resolver decided";
  switch (attempt.outcome) {
    case "decided":
      return `→ ${attempt.state}`;
    case "deferred":
      return "no answer, next";
    case "skipped":
      return `skipped: ${attempt.detail}`;
    case "failed":
      return `failed: ${attempt.detail}`;
  }
}

/**
 * Background work (a subagent, a delegated task) reporting in only moves a pane on from "done" or
 * no state: it never replaces "waiting", which needs the user, or a "running" main agent.
 */
export function appliesInBackground(current: string): boolean {
  return current === "" || current === "done";
}

/** Logs a config warning once, not on every hook call while the file stays broken. */
function logOnce(warning: string): void {
  const marker = join(stateDir(), "last-config-warning");
  try {
    if (existsSync(marker) && readFileSync(marker, "utf8") === warning) return;
    log(warning);
    writeFileSync(marker, warning);
  } catch {}
}

interface StatusArgs {
  pane?: string;
  source?: string;
  tasksField?: string;
  tasksType?: string;
  check: boolean;
  background: boolean;
  state?: string;
}

/** The first positional argument is the state; the rest are ignored. */
export function parse(args: string[]): StatusArgs {
  const { values, flags, positional } = parseArgs(args, ["pane", "source", "tasks-field", "tasks-type"], ["check", "background"], { unknown: "ignore" });
  return {
    pane: values.pane,
    source: values.source,
    tasksField: values["tasks-field"],
    tasksType: values["tasks-type"],
    check: flags.check,
    background: flags.background,
    state: positional[0],
  };
}
