import { readPayload, log } from "./resolve";
import { parseArgs } from "../shared";
import { stringField, taskEvent } from "../../tasks";
import { mayWriteFromHooks } from "./status";
import * as tmux from "../../tmux";

/**
 * `tms agent task <start|end> [--pane <id>] (--id <id> | --id-field <path>)`: records that a child
 * task (a subagent) started or ended, for the `⋯ 2/5` count. With --id-field the id is read from
 * the hook's JSON payload on stdin. Does nothing on a pane the tms mod reports for. Runs from
 * hooks, so it never fails them: it always exits 0.
 * Returns false for an unknown subcommand.
 */
export async function task(args: string[]): Promise<boolean> {
  const { values, positional } = parseArgs(args, ["pane", "id", "id-field"], [], { unknown: "ignore" });
  const kind = positional[0];
  if (kind !== "start" && kind !== "end") return false;
  const pane = values.pane ?? process.env.TMUX_PANE;
  if (!pane) return true;
  // The tms mod reports this pane's subagents itself.
  if (!(await mayWriteFromHooks(pane))) return true;

  let id = values.id ?? null;
  if (!id && values["id-field"]) {
    const field = values["id-field"];
    try {
      id = stringField(JSON.parse(new TextDecoder().decode(await readPayload())), field);
    } catch {
      id = null;
    }
    if (!id) log(`pane=${pane} task ${kind}: no "${field}" string in the payload`);
  }
  if (id) await tmux.appendTaskEvent(pane, taskEvent(kind, id)).catch(() => {});
  return true;
}
