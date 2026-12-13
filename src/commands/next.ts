import { getConfig } from "../config";
import { needsMe, nextPane, type NeedyPane } from "../needs";
import * as tmux from "../tmux";
import { rebuildStatus } from "./agent";
import { NEXT_BINDING } from "./agent/setup";

export const usage = `  tms next                    switch to the pane that needs you most; again for the next one
                              bind it in tmux: ${NEXT_BINDING}`;

export function nextStep(needy: readonly NeedyPane[], onScreen: string | null): { go: NeedyPane } | { message: string } {
  const go = nextPane(needy, onScreen);
  return go ? { go } : { message: needy.length > 0 ? "tms: nothing else needs you" : "tms: nothing needs you" };
}

export async function next(): Promise<void> {
  try {
    const { config } = getConfig();
    const [sessions, here] = await Promise.all([
      tmux.agentPanes(config.agent.ignoreWhenPaneRuns).catch(() => []),
      tmux.clientHere(),
    ]);
    const step = nextStep(needsMe(sessions), here?.pane ?? null);
    const rebuild = async () => { if (config.statusBar.enabled) await rebuildStatus(config); };
    if (process.env.TMUX) {
      if (!here) return;
      if ("go" in step) {
        await tmux.switchClientTo(here.client, step.go.session, step.go.pane);
        await rebuild();
      } else await tmux.showMessage(here.client, step.message);
    } else if ("go" in step) {
      await tmux.switchTo(step.go.session, step.go.pane, () => rebuild().catch(() => {}));
    } else {
      console.log(step.message);
    }
  } catch {}
}
