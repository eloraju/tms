import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { existsSync } from "node:fs";
import { App, type Data, type Result } from "./app";
import { rebuildStatus, statusToWrite } from "./commands/agent/summary";
import { getConfig, viewCycle, type Config } from "./config";
import { contextPaths, withContexts, type ContextPaths } from "./contexts";
import { resolveGroupPath } from "./group";
import { storePath } from "./store/path";
import * as tmux from "./tmux";

const NO_CONTEXTS: ContextPaths = { pathOf: new Map(), descriptions: new Map() };

/**
 * The context paths in the store, and why there are none when the store could not be read. A store
 * that does not exist is left missing: nothing is created to find that no session is in a context.
 */
async function readContextPaths(): Promise<{ paths: ContextPaths; problem: string | null }> {
  try {
    if (!existsSync(storePath())) return { paths: NO_CONTEXTS, problem: null };
    // Loaded only once the file is known to exist, so that a picker with no store never loads
    // `bun:sqlite` (ADR #73).
    const { openStore } = await import("./store");
    const { readContexts } = await import("./store/contexts");
    const db = openStore();
    try {
      const { contexts, members } = readContexts(db);
      return { paths: contextPaths(contexts, members), problem: null };
    } finally {
      db.close();
    }
  } catch (e) {
    return { paths: NO_CONTEXTS, problem: `contexts not shown: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Where the picker's data comes from; a test gives its own. */
export interface Sources {
  snapshot: typeof tmux.snapshot;
  contextPaths: typeof readContextPaths;
}

const SOURCES: Sources = { snapshot: tmux.snapshot, contextPaths: readContextPaths };

/**
 * The picker's data, the status-bar summary read with it, and why contexts are not shown, if so.
 * The store is read only when the contexts view is among the views; otherwise every session has an
 * empty context path (ADR #73: the store is opened only where it is needed).
 */
export async function read(
  config: Config,
  sources: Sources = SOURCES,
): Promise<{ data: Data; status: string; problem: string | null }> {
  const wanted = viewCycle(config).includes("contexts");
  const [{ sessions, current, status }, { paths, problem }] = await Promise.all([
    sources.snapshot(config.agent.ignoreWhenPaneRuns),
    wanted ? sources.contextPaths() : { paths: NO_CONTEXTS, problem: null },
  ]);
  const grouped = await Promise.all(
    withContexts(sessions, paths.pathOf).map(async (s) => ({ ...s, group: await resolveGroupPath(s.path, config.tree) })),
  );
  return { data: { sessions: grouped, current, descriptions: paths.descriptions }, status, problem };
}

// A reload reads the store again, but a problem with it was shown on opening and is not shown again.
const load = async (config: Config) => (await read(config)).data;

export async function runTui() {
  const { config, warning } = getConfig();
  const { data: initial, status, problem } = await read(config);
  // A switch made while the status bar was off, or a summary call that failed, leaves it stale.
  const stale = statusToWrite(initial.sessions, status, config);
  if (stale !== null) void tmux.writeStatus(stale).catch(() => {});
  const renderer = await createCliRenderer({ exitOnCtrlC: false });
  const opening = [warning, problem].filter((text) => text !== null).join(" · ") || null;

  const result = await new Promise<Result>((resolve) => {
    createRoot(renderer).render(
      <App config={config} warning={opening} initial={initial} reload={() => load(config)} onExit={resolve} />,
    );
  });

  // Tear the TUI down before touching the client, so the switch happens on a clean terminal.
  renderer.destroy();
  await renderer.closed;

  if (result?.type === "create") {
    await tmux.create(result.name, config.newSession.directory);
    await tmux.switchTo(result.name);
  } else if (result?.type === "switch") {
    // The switch marks a pane seen, which may take it off the needs-me list.
    const rebuild = config.statusBar.enabled ? () => rebuildStatus(config).catch(() => {}) : undefined;
    await tmux.switchTo(result.name, result.pane, rebuild);
  }
}
