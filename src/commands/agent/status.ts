import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getConfig, stateDir } from "../../config";
import { idsFromField, syncLog } from "../../tasks";
import * as tmux from "../../tmux";
import { parseJsonPayload } from "../../utils";
import { parseArgs } from "../shared";
import { rebuildStatus } from ".";
import { changesState, MOD_SOURCE, parsePayload, planReport } from "./report";
import { isReportedState, log, logFailures, readPayload, REPORTED_STATES, resolve, resolversFor, type Attempt } from "./resolve";

export async function status(args: string[]): Promise<void> {
  const { pane = process.env.TMUX_PANE, state, source, tasksField, tasksType, check, background } = parse(args);
  if (state === undefined) {
    if (!pane) return void console.log("not in tmux (pass --pane <id>)");
    if (!(await tmux.paneExists(pane))) return void console.log(`no pane ${pane}`);
    return void console.log((await tmux.agentStateOf(pane)) || "none");
  }
  if (!isReportedState(state)) return void console.error(`tms: unknown agent state "${state}" (${REPORTED_STATES.join(", ")})`);

  const { config, warning } = getConfig();
  if (check) return checkResolvers(state, pane, source);
  if (!pane) return;
  if (warning) logOnce(warning);
  const { options: current, isOnScreen } = await tmux.agentPaneOf(pane).catch(() => tmux.NO_PANE);
  const fromMod = source === MOD_SOURCE;
  const isMarkAlive = isAlive(Number(current.pid));
  if ((!fromMod && current.mod !== "" && isMarkAlive) || (background && !appliesInBackground(current.state))) return;

  const hasResolvers = resolversFor(config, state, source).length > 0;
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
    current: tasksField ? { ...current, tasks: await tmux.taskLogOf(pane).catch(() => current.tasks) } : current,
    state: recorded, fromMod, payload: parsed.payload, callerPid: process.ppid, isMarkAlive, isOnScreen, now: Math.floor(Date.now() / 1000),
  });
  if (change) await tmux.applyAgentChange(pane, change).catch(() => {});
  if (config.statusBar.enabled && changesState(change)) await rebuildStatus(config).catch(() => {});
}

export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

export async function mayWriteFromHooks(pane: string): Promise<boolean> {
  const current = (await tmux.agentPaneOf(pane).catch(() => tmux.NO_PANE)).options;
  if (current.mod === "") return true;
  const change = planReport({
    current, state: current.state as tmux.AgentState, fromMod: false, payload: {},
    callerPid: process.ppid, isMarkAlive: isAlive(Number(current.pid)), isOnScreen: false, now: 0,
  });
  if (!change) return false;
  await tmux.applyAgentChange(pane, change).catch(() => {});
  return true;
}

async function syncTasks(pane: string, payload: Uint8Array, field: string, type?: string): Promise<void> {
  const parsed = parseJsonPayload(payload);
  if (!parsed.ok) return log(`pane=${pane} --tasks-field ${field}: payload isn't JSON`);
  const running = idsFromField(parsed.value, field, type);
  if (running === null) return log(`pane=${pane} --tasks-field ${field}: no such array in the payload`);
  await tmux.setTaskLog(pane, syncLog(await tmux.taskLogOf(pane), running));
}

async function checkResolvers(state: tmux.AgentState | "clear", pane: string | undefined, source: string | undefined) {
  const { config, warning, path } = getConfig();
  if (warning) console.log(`warning: ${warning}`);
  const list = config.agent.resolvers[state] ?? [];
  console.log(`config: ${path}\nreported: ${state}${source ? ` (source ${source})` : " (no source)"}`);
  if (list.length === 0) return void console.log(`no resolvers for "${state}"; it would be recorded as is`);
  const previous = pane && (await tmux.paneExists(pane)) ? await tmux.agentStateOf(pane).catch(() => "") : "";
  const { state: resolved, attempts } = await resolve(config, { reported: state, previous, pane: pane ?? "", source, payload: await readPayload() });
  for (const [index, resolver] of list.entries()) {
    const a = attempts.find((x) => x.index === index);
    console.log(`  #${index + 1} ${resolver.source ? `[${resolver.source}] ` : ""}${resolver.command}\n      ${describe(a)}`);
  }
  console.log(`would record: ${resolved} (nothing recorded)`);
}

const describe = (a: Attempt | undefined): string =>
  !a ? "not run: an earlier resolver decided" : a.outcome === "decided" ? `→ ${a.state}` : a.outcome === "deferred" ? "no answer, next" : `${a.outcome}: ${a.detail}`;

export const appliesInBackground = (current: string): boolean => current === "" || current === "done";

function logOnce(warning: string): void {
  const marker = join(stateDir(), "last-config-warning");
  try {
    if (existsSync(marker) && readFileSync(marker, "utf8") === warning) return;
    log(warning);
    writeFileSync(marker, warning);
  } catch {}
}

export function parse(args: string[]): {
  pane?: string; source?: string; tasksField?: string; tasksType?: string; check: boolean; background: boolean; state?: string;
} {
  const { values, flags, positional } = parseArgs(args, ["pane", "source", "tasks-field", "tasks-type"], ["check", "background"], { unknown: "ignore" });
  return { pane: values.pane, source: values.source, tasksField: values["tasks-field"], tasksType: values["tasks-type"], check: flags.check, background: flags.background, state: positional[0] };
}
