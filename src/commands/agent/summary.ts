import { getConfig, type Config } from "../../config";
import { summary } from "../../needs";
import * as tmux from "../../tmux";
import type { Session } from "../../tmux";

/**
 * Rebuilds `@tms_status` from the agent panes: one `list-panes` call and one `set-option`. The
 * caller checks `statusBar.enabled` first, so with the status bar off nothing runs.
 */
export async function rebuildStatus(config: Config): Promise<string> {
  const sessions = await tmux.agentPanes(config.agent.ignoreWhenPaneRuns);
  const value = summary(sessions, config.statusBar.format, config.agent.states);
  await tmux.writeStatus(value);
  return value;
}

/**
 * What the picker writes to `@tms_status` when it opens: the summary its snapshot gives, when that
 * differs from the value read with it. Null when there is nothing to write, and with the status
 * bar off.
 */
export function statusToWrite(
  sessions: readonly Pick<Session, "name" | "agents">[],
  current: string | null,
  config: Config,
): string | null {
  if (!config.statusBar.enabled) return null;
  const value = summary(sessions, config.statusBar.format, config.agent.states);
  return value === current ? null : value;
}

/**
 * `tms agent summary`: rebuilds `@tms_status` and prints it. With the status bar off it removes a
 * left-over value instead, so the status line shows nothing stale.
 */
export async function summaryCommand(): Promise<void> {
  const { config } = getConfig();
  if (!config.statusBar.enabled) {
    await tmux.removeStatus().catch(() => {});
    console.log(`status bar is off (statusBar.enabled); removed ${tmux.STATUS_OPTION}`);
    return;
  }
  console.log(await rebuildStatus(config));
}
