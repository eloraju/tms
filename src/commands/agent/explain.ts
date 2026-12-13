import { getConfig } from "../../config";
import { tally } from "../../tasks";
import * as tmux from "../../tmux";
import { formatAge } from "../../utils";
import { isAlive } from "./status";

export interface PaneFacts {
  pane: string;
  where: string;
  command: string;
  options: tmux.PaneOptions;
  isPidAlive: boolean;
  isAtShell: boolean;
  seenHooks: tmux.SeenHooks;
  statusBar: boolean;
  now: number;
}

const row = (label: string, value: string) => `${label.padEnd(12)}${value}`;

function seenHooksLine(hooks: tmux.SeenHooks, statusBar: boolean): string {
  if (!hooks) return "not installed";
  const reload = ": load the lines from tms agent setup again";
  if (hooks === "summary") return `installed, with the status-bar summary${statusBar ? "" : `, which is off${reload}`}`;
  return statusBar ? `installed, without the status-bar summary, which is on${reload}` : "installed";
}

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
    row("recorded", recorded ? `${recorded}${since > 0 ? `, ${formatAge(facts.now - since, "spaced")} ago` : ""}` : "none"),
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

export async function explain(args: string[]): Promise<boolean> {
  const pane = args[0] ?? process.env.TMUX_PANE;
  if (!pane) return console.error("tms: not in tmux (pass a pane id, e.g. %86)"), false;
  const read = await tmux.explainPaneOf(pane).catch(() => null);
  if (!read) return console.error(`tms: no pane ${pane}`), false;
  const { config } = getConfig();
  const lines = explainLines({
    ...read,
    isPidAlive: isAlive(Number(read.options.pid)),
    isAtShell: config.agent.ignoreWhenPaneRuns.includes(read.command.replace(/^-/, "")),
    seenHooks: await tmux.seenHooks().catch(() => null),
    statusBar: config.statusBar.enabled,
    now: Math.floor(Date.now() / 1000),
  });
  console.log(lines.join("\n"));
  return true;
}
