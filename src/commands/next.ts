import { getConfig } from "../config";
import { needsMe, nextPane, type NeedyPane } from "../needs";
import * as tmux from "../tmux";
import { rebuildStatus } from "./agent/summary";
import { NEXT_BINDING } from "./agent/setup";

export const usage = `  tms next                    switch to the pane that needs you most; again for the next one
                              bind it in tmux: ${NEXT_BINDING}`;

/**
 * Where `tms next` goes from the pane on screen, or what it says when there is nowhere to go.
 * "else" when the only pane that needs you is the one already on screen.
 */
export function nextStep(needy: readonly NeedyPane[], onScreen: string | null): { go: NeedyPane } | { message: string } {
  const go = nextPane(needy, onScreen);
  if (go) return { go };
  return { message: needy.length > 0 ? "tms: nothing else needs you" : "tms: nothing needs you" };
}

/**
 * `tms next`: switches to a pane on the needs-me list and marks it seen. It draws nothing and,
 * inside tmux, prints nothing, since `run-shell` would show it in the pane. It runs from a key
 * binding, so it exits 0 whatever happens.
 */
export async function next(): Promise<void> {
  try {
    await run();
  } catch {
    // Nothing to show: a failing tmux call has no message line to show it in either.
  }
}

async function run(): Promise<void> {
  const { config } = getConfig();
  const [sessions, here] = await Promise.all([
    // No tmux server: nothing needs you.
    tmux.agentPanes(config.agent.ignoreWhenPaneRuns).catch(() => []),
    tmux.clientHere(),
  ]);
  const step = nextStep(needsMe(sessions), here?.pane ?? null);
  // The switch marks the pane seen, which takes a done pane off the list.
  const rebuild = async () => {
    if (config.statusBar.enabled) await rebuildStatus(config);
  };
  if (process.env.TMUX) {
    // Without a client (a detached session's pane) there is nothing to switch or to tell.
    if (!here) return;
    if ("go" in step) {
      await tmux.switchClientTo(here.client, step.go.session, step.go.pane);
      await rebuild();
    } else await tmux.showMessage(here.client, step.message);
  } else if ("go" in step) {
    // Outside tmux, attach in this terminal, like the picker.
    await tmux.switchTo(step.go.session, step.go.pane, () => rebuild().catch(() => {}));
  } else {
    console.log(step.message);
  }
}
