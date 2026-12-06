/**
 * `tms agent explain [<pane>]`: everything tms knows about one pane's agent state, so a marker
 * that looks wrong can be traced to what reported it. It only reads.
 */
import { getConfig } from "../../config";
import { tally } from "../../tasks";
import * as tmux from "../../tmux";
import { isAlive } from "./status";

export interface PaneFacts {
  /** The pane's id, e.g. `%86`. */
  pane: string;
  /** `session:window.pane`. */
  where: string;
  /** The pane's foreground command. */
  command: string;
  options: tmux.PaneOptions;
  /** The process in `@agent_pid` runs. */
  isPidAlive: boolean;
  /** The foreground command is a shell: the agent is gone and its marker is left over. */
  isAtShell: boolean;
  /** Which tmux hooks that mark switches as seen are loaded. */
  seenHooks: tmux.SeenHooks;
  /** `statusBar.enabled`: which variant of the seen hooks fits. */
  statusBar: boolean;
  /** Unix seconds. */
  now: number;
}

const row = (label: string, value: string) => `${label.padEnd(12)}${value}`;

function age(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h`;
  return `${Math.floor(seconds / 86400)} d`;
}

/** Which seen hooks are loaded, and whether they fit the status-bar setting. */
function seenHooksLine(hooks: tmux.SeenHooks, statusBar: boolean): string {
  if (!hooks) return "not installed";
  const reload = ": load the lines from tms agent setup again";
  if (hooks === "summary") return `installed, with the status-bar summary${statusBar ? "" : `, which is off${reload}`}`;
  return statusBar ? `installed, without the status-bar summary, which is on${reload}` : "installed";
}

/** What `tms agent explain` prints for a pane. */
export function explainLines(facts: PaneFacts): string[] {
  const { options } = facts;
  const count = tally(options.tasks);
  const recorded = tmux.AGENT_STATES.find((state) => state === options.state);
  if (!recorded && !count) return [`${facts.pane}  ${facts.where}: no agent state`];

  const shown = recorded ? tmux.shownState(recorded, options.seen === "1", count !== null) : "running";
  const since = Number(options.since);
  const reporter =
    options.mod === ""
      ? "hooks"
      : `tms mod ${options.mod} (pid ${options.pid || "unknown"}, ${facts.isPidAlive ? "alive" : "gone"})` +
        (facts.isPidAlive ? "" : ": the mark is stale, and the next hook report replaces it");
  return [
    row("pane", `${facts.pane}  ${facts.where}`),
    row("shows", facts.isAtShell ? "nothing (the marker is left over, see stale)" : shown),
    row("recorded", recorded ? `${recorded}${since > 0 ? `, ${age(Math.max(0, facts.now - since))} ago` : ""}` : "none"),
    row("seen", options.seen === "1" ? "yes" : "no"),
    row("reporter", reporter),
    row("why", options.why || "none"),
    row("session", options.session || "none"),
    row("directory", options.cwd || "none"),
    row("tasks", count ? `${count.ready}/${count.total} ready` : "none"),
    row(
      "stale",
      facts.isAtShell
        ? `yes (foreground: ${facts.command}): the agent is gone, so the picker ignores the marker`
        : `no (foreground: ${facts.command})`,
    ),
    row("seen hooks", seenHooksLine(facts.seenHooks, facts.statusBar)),
  ];
}

/** Prints the explanation for a pane (default: the caller's). False when there is no such pane. */
export async function explain(args: string[]): Promise<boolean> {
  const pane = args[0] ?? process.env.TMUX_PANE;
  if (!pane) {
    console.error("tms: not in tmux (pass a pane id, e.g. %86)");
    return false;
  }
  const read = await tmux.explainPaneOf(pane).catch(() => null);
  if (!read) {
    console.error(`tms: no pane ${pane}`);
    return false;
  }
  const { config } = getConfig();
  const shells = config.agent.ignoreWhenPaneRuns;
  const lines = explainLines({
    ...read,
    isPidAlive: isAlive(Number(read.options.pid)),
    isAtShell: shells.includes(read.command.replace(/^-/, "")),
    seenHooks: await tmux.seenHooks().catch(() => null),
    statusBar: config.statusBar.enabled,
    now: Math.floor(Date.now() / 1000),
  });
  console.log(lines.join("\n"));
  return true;
}
