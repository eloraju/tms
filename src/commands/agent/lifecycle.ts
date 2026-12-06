import { existsSync } from "node:fs";
import { storePath } from "../../store/path";
import * as tmux from "../../tmux";
import { parseArgs } from "../shared";
import { parsePayload } from "./report";
import { log, readPayload } from "./resolve";

/**
 * `tms agent start|end [--pane <id>]`: an agent session started or ended in a pane, with the tms
 * mod's JSON payload on stdin. A start keeps the payload's directory on the pane as `@agent_cwd`,
 * for every pane, so that adopting the session later knows it. When the pane's session is a member
 * of a context, the agent session is recorded in that context's history (see `recordActive`). A
 * start and an end write the same there.
 *
 * Runs from an agent harness, so it never fails it: whatever goes wrong, it exits 0, and problems
 * go to the log. It never creates the store, and opens it only when the store exists, so that
 * `bun:sqlite` is loaded only here and not on the state reporting path (ADR #73).
 */
export async function lifecycle(event: "start" | "end", args: string[]): Promise<void> {
  const { values } = parseArgs(args, ["pane"], [], { unknown: "ignore" });
  const pane = values.pane ?? process.env.TMUX_PANE;
  if (!pane) return;
  try {
    await record(event, pane);
  } catch (error) {
    log(`pane=${pane} agent ${event}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function record(event: "start" | "end", pane: string): Promise<void> {
  const { payload, problem } = parsePayload(await readPayload());
  if (problem) return log(`pane=${pane} agent ${event}: ${problem}`);
  // Before the store is looked at: a session in no context may be adopted later.
  if (event === "start" && payload.cwd) {
    await tmux.applyAgentChange(pane, { set: { [tmux.OPTION_NAMES.cwd]: payload.cwd }, unset: [] });
  }
  if (!payload.sessionId) return log(`pane=${pane} agent ${event}: payload has no session_id`);

  if (!existsSync(storePath())) return;

  const session = await tmux.paneSessionOf(pane);
  if (!session.tmsId) return;

  const [{ openStore }, { recordActive }] = await Promise.all([import("../../store"), import("../../store/history")]);
  const db = openStore();
  try {
    recordActive(
      db,
      {
        agentId: payload.sessionId,
        tmsId: session.tmsId,
        sessionName: session.name,
        directory: payload.cwd ?? "",
        configDir: payload.configDir ?? "",
      },
      Date.now(),
    );
  } finally {
    db.close();
  }
}
