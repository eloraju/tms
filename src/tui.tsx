import type { Database } from "bun:sqlite";
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { existsSync } from "node:fs";
import { App, type Data, type Result } from "./app";
import { rebuildStatus, statusToWrite } from "./commands/agent/summary";
import { getConfig, type Config } from "./config";
import { contextPaths, withContexts, type ContextPaths } from "./contexts";
import type { CreateRefusal, RenameRefusal } from "./store/contexts";
import { storePath } from "./store/path";
import { NOTHING_REMEMBERED, type Remembered } from "./store/picker";
import * as tmux from "./tmux";

const NO_CONTEXTS: ContextPaths = { pathOf: new Map(), titles: new Map(), contexts: new Set() };

/** What the picker reads from the store: what is asked for, the defaults for what is not. */
export interface FromStore {
  paths: ContextPaths;
  remembered: Remembered;
  /** Why contexts are not shown, when they were asked for and the store could not be read. */
  problem: string | null;
}

/** What `readStore` is asked for: the context paths, what the picker remembers, or both. */
export interface Wanted {
  contexts: boolean;
  remembered: boolean;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The context paths and what the picker remembers, as `wanted`, read from the store with one
 * connection. A store that does not exist is left missing: nothing is created to find that no
 * session is in a context and nothing is remembered. A remembered value that cannot be read is the
 * default, so that it never stops the picker from opening.
 */
export async function readStore(wanted: Wanted, env: NodeJS.ProcessEnv = process.env): Promise<FromStore> {
  const nothing: FromStore = { paths: NO_CONTEXTS, remembered: NOTHING_REMEMBERED, problem: null };
  if ((!wanted.contexts && !wanted.remembered) || !existsSync(storePath(env))) return nothing;
  let db: Database;
  let readRemembered: typeof import("./store/picker").readRemembered;
  let readContexts: typeof import("./store/contexts").readContexts;
  try {
    // Loaded only once the file is known to exist, so that a picker with no store never loads
    // `bun:sqlite` (ADR #73).
    const { openStore } = await import("./store");
    ({ readRemembered } = await import("./store/picker"));
    ({ readContexts } = await import("./store/contexts"));
    db = openStore(env);
  } catch (e) {
    return { ...nothing, problem: wanted.contexts ? `contexts not shown: ${message(e)}` : null };
  }
  try {
    let remembered = NOTHING_REMEMBERED;
    if (wanted.remembered) {
      try {
        remembered = readRemembered(db);
      } catch {
        // The defaults, as for a value that does not parse.
      }
    }
    if (!wanted.contexts) return { ...nothing, remembered };
    try {
      const { contexts, members } = readContexts(db);
      return { paths: contextPaths(contexts, members), remembered, problem: null };
    } catch (e) {
      return { paths: NO_CONTEXTS, remembered, problem: `contexts not shown: ${message(e)}` };
    }
  } finally {
    db.close();
  }
}

/** Writes what the picker remembers, creating the store when there is none (ADR #43). */
async function rememberInStore(patch: Partial<Remembered>): Promise<void> {
  const { openStore } = await import("./store");
  const { remember } = await import("./store/picker");
  const db = openStore();
  try {
    remember(db, patch);
  } finally {
    db.close();
  }
}

/**
 * `write`, with each call run after the one before has settled, so that the store ends with the
 * last value given whatever failed on the way. `settled` waits for every call made so far.
 */
export function inOrder<T>(write: (value: T) => Promise<void>) {
  let last: Promise<void> = Promise.resolve();
  return {
    write: (value: T): Promise<void> => (last = last.catch(() => {}).then(() => write(value))),
    settled: (): Promise<void> => last.catch(() => {}),
  };
}

/**
 * Moves a session as the commands do: `tms context adopt` for a path, `tms context release` for the
 * empty one. Loaded when first called, so a picker that moves nothing never loads the store for it.
 */
async function moveInStore(config: Config, session: tmux.SessionRef, destination: readonly string[]): Promise<void> {
  const { adoptSession, releaseSession } = await import("./context-session");
  if (destination.length) await adoptSession(session, destination, config.agent.ignoreWhenPaneRuns);
  else await releaseSession(session);
}

/**
 * Creates a context with these sessions as its members, as the store's create does for the picker.
 * Loaded when first called, so a picker that creates nothing never loads the store for it.
 */
async function createInStore(
  config: Config,
  sessions: readonly tmux.SessionRef[],
  path: readonly string[],
  title: string | null,
  options: { replaceArchived: boolean },
): Promise<CreateRefusal | null> {
  const { createContextFor } = await import("./context-session");
  return createContextFor(sessions, path, title, config.agent.ignoreWhenPaneRuns, options);
}

/**
 * Sets or removes a context's title as `tms context title` does. Loaded when first called, so a picker
 * that edits nothing never loads the store for it.
 */
async function retitleInStore(path: readonly string[], title: string | null): Promise<void> {
  const { retitleContext } = await import("./context-edit");
  await retitleContext(path, title);
}

/**
 * Changes a context's context key as `tms context rename` does, and gives back the store's refusal.
 * Loaded when first called, as `retitleInStore` is.
 */
async function renameInStore(
  path: readonly string[],
  contextKey: string,
  options?: { replaceArchived?: boolean },
): Promise<RenameRefusal | null> {
  const { renameContextKey } = await import("./context-edit");
  return renameContextKey(path, contextKey, options);
}

/**
 * Moves a context as `tms context move` does, the empty destination being the top level. Loaded when
 * first called, so a picker that moves nothing never loads the store for it. A refusal says the
 * store's message, but one for an archived context in the way names `--replace-archived`, which the
 * picker has no use for: it says that the context exists, as for one that is shown.
 */
async function moveContextInStore(
  path: readonly string[],
  destination: readonly string[],
  options: { replaceArchived: boolean },
): Promise<void> {
  const { moveContextTo, MoveRefused } = await import("./context-move");
  try {
    await moveContextTo(path, destination.length ? destination : null, options);
  } catch (e) {
    if (!(e instanceof MoveRefused) || e.refused !== "taken-archived") throw e;
    throw new Error(`"${[...destination, path[path.length - 1]].join(" / ")}" already exists`);
  }
}

/** Where the picker's data comes from; a test gives its own. */
export interface Sources {
  snapshot: typeof tmux.snapshot;
  store: (wanted: Wanted) => Promise<FromStore>;
}

const SOURCES: Sources = { snapshot: tmux.snapshot, store: (wanted) => readStore(wanted) };

/**
 * The picker's data, the status-bar summary read with it, what the picker remembers, and why
 * contexts are not shown, if so. The store is read whenever it exists, for what the picker
 * remembers; contexts are read from it only when the contexts view is among the views, and
 * otherwise every session has an empty context path. `remembered: false`, as for a reload, leaves
 * what the picker remembers unread: the picker's own state is the truth while it is open.
 */
export async function read(
  config: Config,
  sources: Sources = SOURCES,
  { remembered = true }: { remembered?: boolean } = {},
): Promise<{ data: Data; status: string; remembered: Remembered; problem: string | null }> {
  const [{ sessions, current, status }, fromStore] = await Promise.all([
    sources.snapshot(config.agent.ignoreWhenPaneRuns),
    sources.store({ contexts: config.views.includes("contexts"), remembered }),
  ]);
  const { paths, problem } = fromStore;
  return {
    data: { sessions: withContexts(sessions, paths.pathOf), current, titles: paths.titles, contexts: paths.contexts },
    status,
    remembered: fromStore.remembered,
    problem,
  };
}

// A reload reads the store again, but a problem with it was shown on opening and is not shown again.
const load = async (config: Config) => (await read(config, SOURCES, { remembered: false })).data;

export async function runTui() {
  const { config, warning } = getConfig();
  const { data: initial, status, remembered, problem } = await read(config);
  // A switch made while the status bar was off, or a summary call that failed, leaves it stale.
  const stale = statusToWrite(initial.sessions, status, config);
  if (stale !== null) void tmux.writeStatus(stale).catch(() => {});
  const renderer = await createCliRenderer({ exitOnCtrlC: false });
  const opening = [warning, problem].filter((text) => text !== null).join(" · ") || null;

  const writes = inOrder(rememberInStore);
  const result = await new Promise<Result>((resolve) => {
    createRoot(renderer).render(
      <App
        config={config}
        warning={opening}
        initial={initial}
        remembered={remembered}
        reload={() => load(config)}
        remember={writes.write}
        move={(session, destination) => moveInStore(config, session, destination)}
        moveContext={(path, destination, options) => moveContextInStore(path, destination, options)}
        createContext={(sessions, path, title, options) => createInStore(config, sessions, path, title, options)}
        edit={{ title: retitleInStore, rename: renameInStore }}
        onExit={resolve}
      />,
    );
  });

  // Tear the TUI down before touching the client, so the switch happens on a clean terminal.
  renderer.destroy();
  await renderer.closed;
  // A switch out of the scope remembers everything, after any value changed before it and before the
  // switch, which may fail. A failure to write does not stop the switch.
  if (result?.type === "switch" && result.resetScope) void writes.write({ scope: [] }).catch(() => {});
  // A value changed just before the picker closed is still written: tms exits once the switch is done.
  await writes.settled();

  if (result?.type === "create") {
    await tmux.create(result.name, config.newSession.directory);
    await tmux.switchTo(result.name);
  } else if (result?.type === "switch") {
    // The switch marks a pane seen, which may take it off the needs-me list.
    const rebuild = config.statusBar.enabled ? () => rebuildStatus(config).catch(() => {}) : undefined;
    await tmux.switchTo(result.name, result.pane, rebuild);
  }
}
