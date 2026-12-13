import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { rebuildStatus, statusToWrite } from "./commands/agent";
import { getConfig, type Config } from "./config";
import { withDb } from "./config/paths";
import { contextPaths, withContexts, type ContextPaths } from "./contexts";
import { NOTHING_REMEMBERED, type Remembered } from "./store/picker";
import * as tmux from "./tmux";
import { App, type Data, type Result } from "./ui/App";
import { errorMessage, formatPath } from "./utils";

const NO_CONTEXTS: ContextPaths = { pathOf: new Map(), titles: new Map(), contexts: new Set() };
export interface FromStore { paths: ContextPaths; remembered: Remembered; problem: string | null }
export interface Wanted { contexts: boolean; remembered: boolean }
export interface Sources { snapshot: typeof tmux.snapshot; store: (wanted: Wanted) => Promise<FromStore> }

export async function readStore(wanted: Wanted, env: NodeJS.ProcessEnv = process.env): Promise<FromStore> {
  const nothing: FromStore = { paths: NO_CONTEXTS, remembered: NOTHING_REMEMBERED, problem: null };
  if (!wanted.contexts && !wanted.remembered) return nothing;
  try {
    const res = await withDb({ create: false, env }, async (db) => {
      let remembered = NOTHING_REMEMBERED;
      if (wanted.remembered) {
        try { remembered = (await import("./store/picker")).readRemembered(db); } catch {}
      }
      if (!wanted.contexts) return { ...nothing, remembered };
      try {
        const { contexts, members } = (await import("./store/contexts")).readContexts(db);
        return { paths: contextPaths(contexts, members), remembered, problem: null };
      } catch (e) {
        return { paths: NO_CONTEXTS, remembered, problem: `contexts not shown: ${errorMessage(e)}` };
      }
    });
    return res ?? nothing;
  } catch (e) {
    return { ...nothing, problem: wanted.contexts ? `contexts not shown: ${errorMessage(e)}` : null };
  }
}

export function inOrder<T>(write: (value: T) => Promise<void>) {
  let last: Promise<void> = Promise.resolve();
  return {
    write: (value: T): Promise<void> => (last = last.catch(() => {}).then(() => write(value))),
    settled: (): Promise<void> => last.catch(() => {}),
  };
}

const contextOps = () => import("./domain/context-ops");
const SOURCES: Sources = { snapshot: tmux.snapshot, store: (wanted) => readStore(wanted) };

export async function read(config: Config, sources: Sources = SOURCES, { remembered = true } = {}): Promise<{ data: Data; status: string; remembered: Remembered; problem: string | null }> {
  const [{ sessions, current, status }, fromStore] = await Promise.all([
    sources.snapshot(config.agent.ignoreWhenPaneRuns),
    sources.store({ contexts: config.views.includes("contexts"), remembered }),
  ]);
  const { paths, problem } = fromStore;
  return { data: { sessions: withContexts(sessions, paths.pathOf), current, titles: paths.titles, contexts: paths.contexts }, status, remembered: fromStore.remembered, problem };
}

export async function runTui() {
  const { config, warning } = getConfig();
  const { data: initial, status, remembered, problem } = await read(config);
  const stale = statusToWrite(initial.sessions, status, config);
  if (stale !== null) void tmux.writeStatus(stale).catch(() => {});
  const renderer = await createCliRenderer({ exitOnCtrlC: false });
  const opening = [warning, problem].filter((t) => t !== null).join(" · ") || null;

  const writes = inOrder((patch: Partial<Remembered>) =>
    withDb({ create: true }, async (db) => (await import("./store/picker")).remember(db, patch)).then(() => {}),
  );
  const result = await new Promise<Result>((resolve) => {
    createRoot(renderer).render(
      <App
        config={config}
        warning={opening}
        initial={initial}
        remembered={remembered}
        reload={async () => (await read(config, SOURCES, { remembered: false })).data}
        remember={writes.write}
        move={async (session, destination) => {
          const ops = await contextOps();
          if (destination.length) await ops.adoptSession(session, destination, config.agent.ignoreWhenPaneRuns);
          else await ops.releaseSession(session);
        }}
        moveContext={async (path, destination, options) => {
          const ops = await contextOps();
          try { await ops.moveContextTo(path, destination.length ? destination : null, options); }
          catch (e) {
            if (!(e instanceof ops.MoveRefused) || e.refused !== "taken-archived") throw e;
            throw new Error(`"${formatPath([...destination, path[path.length - 1]!])}" already exists`);
          }
        }}
        createContext={async (sessions, path, title, options) => (await contextOps()).createContextFor(sessions, path, title, config.agent.ignoreWhenPaneRuns, options)}
        edit={{
          title: async (path, title) => (await contextOps()).retitleContext(path, title),
          rename: async (path, contextKey, options) => (await contextOps()).renameContextKey(path, contextKey, options),
        }}
        onExit={resolve}
      />,
    );
  });

  renderer.destroy();
  await renderer.closed;
  if (result?.type === "switch" && result.resetScope) void writes.write({ scope: [] }).catch(() => {});
  await writes.settled();

  if (result?.type === "create") {
    await tmux.create(result.name, config.newSession.directory);
    await tmux.switchTo(result.name);
  } else if (result?.type === "switch") {
    const rebuild = config.statusBar.enabled ? () => rebuildStatus(config).catch(() => {}) : undefined;
    await tmux.switchTo(result.name, result.pane, rebuild);
  }
}
