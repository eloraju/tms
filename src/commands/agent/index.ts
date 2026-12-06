import { AGENT_STATES } from "../../tmux";
import { explain } from "./explain";
import { lifecycle } from "./lifecycle";
import { mod } from "./mod";
import { setup } from "./setup";
import { status } from "./status";
import { summaryCommand } from "./summary";
import { task } from "./task";

export const usage = `  tms agent status <state>    report an agent state for this pane: ${AGENT_STATES.join(", ")}, clear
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

/** `tms agent <command>`. Returns false for an unknown command. */
export async function agent(args: string[]): Promise<boolean> {
  const [command, ...rest] = args;
  switch (command) {
    case "status":
      await status(rest);
      return true;
    case "task":
      return task(rest);
    case "start":
    case "end":
      await lifecycle(command, rest);
      return true;
    case "summary":
      await summaryCommand();
      return true;
    case "setup":
      setup();
      return true;
    case "explain":
      if (!(await explain(rest))) process.exit(1);
      return true;
    case "mod":
      return mod(rest);
    default:
      return false;
  }
}
