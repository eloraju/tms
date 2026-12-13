import { existsSync } from "node:fs";
import { getConfig, type Config } from "../../config";
import { storePath, withDb } from "../../config/paths";
import { summary } from "../../needs";
import { stringField, taskEvent } from "../../tasks";
import * as tmux from "../../tmux";
import { errorMessage, parseJsonPayload } from "../../utils";
import { parseArgs } from "../shared";
import { explain } from "./explain";
import { mod } from "./mod";
import { parsePayload } from "./report";
import { log, readPayload } from "./resolve";
import { setup } from "./setup";
import { mayWriteFromHooks, status } from "./status";

export const usage = `  tms agent status <state>    report an agent state for this pane: ${tmux.AGENT_STATES.join(", ")}, clear
      --source <name>         the harness, for resolvers that apply to one
      --background            from background work: only moves the pane on from "done"
      --tasks-field <path>    payload array of the child tasks still running; corrects the count
      --tasks-type <type>     count only entries of that "type" in the --tasks-field array
      --check                 run the resolvers on stdin and print the result, recording nothing
  tms agent status            print this pane's agent state
  tms agent task start|end    a child task (subagent) started or ended, for the ⋯ 2/5 count
      --id <id>               its id, or
      --id-field <path>       where the id is in the JSON payload on stdin
  tms agent start|end         an agent session started or ended in this pane; the tms mod's
                              JSON payload on stdin. Recorded in the context history when the
                              pane's session is in a context
  tms agent summary           rebuild the status-bar summary in @tms_status and print it
  tms agent explain [<pane>]  print what tms knows about a pane's agent state, and who reported it
  tms agent setup             print instructions for an agent to wire its harness into tms
  tms agent mod path          unpack the tms mod for Claude Code and print its folder
  (status, task, start and end take --pane <id> for a pane other than $TMUX_PANE)`;

export async function agent(args: string[]): Promise<boolean> {
  const [command, ...rest] = args;
  switch (command) {
    case "status": await status(rest); return true;
    case "task": return task(rest);
    case "start":
    case "end": await lifecycle(command, rest); return true;
    case "summary": await summaryCommand(); return true;
    case "setup": setup(); return true;
    case "explain": if (!(await explain(rest))) process.exit(1); return true;
    case "mod": return mod(rest);
    default: return false;
  }
}

async function task(args: string[]): Promise<boolean> {
  const { values, positional } = parseArgs(args, ["pane", "id", "id-field"], [], { unknown: "ignore" });
  const kind = positional[0];
  if (kind !== "start" && kind !== "end") return false;
  const pane = values.pane ?? process.env.TMUX_PANE;
  if (!pane || !(await mayWriteFromHooks(pane))) return true;
  let id = values.id ?? null;
  if (!id && values["id-field"]) {
    const parsed = parseJsonPayload(await readPayload());
    id = parsed.ok ? stringField(parsed.value, values["id-field"]) : null;
    if (!id) log(`pane=${pane} task ${kind}: no "${values["id-field"]}" string in the payload`);
  }
  if (id) await tmux.appendTaskEvent(pane, taskEvent(kind, id)).catch(() => {});
  return true;
}

async function lifecycle(event: "start" | "end", args: string[]): Promise<void> {
  const { values } = parseArgs(args, ["pane"], [], { unknown: "ignore" });
  const pane = values.pane ?? process.env.TMUX_PANE;
  if (!pane) return;
  try {
    const { payload, problem } = parsePayload(await readPayload());
    if (problem) return log(`pane=${pane} agent ${event}: ${problem}`);
    if (event === "start" && payload.cwd) {
      await tmux.applyAgentChange(pane, { set: { [tmux.OPTION_NAMES.cwd]: payload.cwd }, unset: [] });
    }
    if (!payload.sessionId) return log(`pane=${pane} agent ${event}: payload has no session_id`);
    if (!existsSync(storePath())) return;
    const session = await tmux.paneSessionOf(pane);
    if (!session.tmsId) return;
    await withDb({ create: false }, async (db) => {
      (await import("../../store/history")).recordActive(db, {
        agentId: payload.sessionId!, tmsId: session.tmsId, sessionName: session.name,
        directory: payload.cwd ?? "", configDir: payload.configDir ?? "",
      }, Date.now());
    });
  } catch (error) {
    log(`pane=${pane} agent ${event}: ${errorMessage(error)}`);
  }
}

export async function rebuildStatus(config: Config): Promise<string> {
  const value = summary(await tmux.agentPanes(config.agent.ignoreWhenPaneRuns), config.statusBar.format, config.agent.states);
  await tmux.writeStatus(value);
  return value;
}

export function statusToWrite(sessions: readonly Pick<tmux.Session, "name" | "agents">[], current: string | null, config: Config): string | null {
  if (!config.statusBar.enabled) return null;
  const value = summary(sessions, config.statusBar.format, config.agent.states);
  return value === current ? null : value;
}

async function summaryCommand(): Promise<void> {
  const { config } = getConfig();
  if (!config.statusBar.enabled) {
    await tmux.removeStatus().catch(() => {});
    return void console.log(`status bar is off (statusBar.enabled); removed ${tmux.STATUS_OPTION}`);
  }
  console.log(await rebuildStatus(config));
}
