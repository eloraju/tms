/**
 * What `tms context adopt` and `tms context release` do to a session, and the create of a context
 * with its first members, for callers that must not end the process: nothing here prints or exits.
 * What the commands refuse with a message is thrown as `Refused`, and the caller says it in its own
 * way; the create gives back the store's refusal instead. Every other error, such as one of tmux
 * while the session is read, propagates as it is, as it does from the commands.
 */
import { existsSync } from "node:fs";
import type { Database } from "bun:sqlite";
import type { SessionRow } from "./session-id";
import type { CreateRefusal } from "./store/contexts";
import type { AgentSessionRunning } from "./store/history";
import * as realTmux from "./tmux";
import type { SessionRef } from "./tmux";

/** A problem the caller reports to the user: the message is the whole text. */
export class Refused extends Error {}

/** Refuses from inside `usingStore`: the store is left as it was, and the caller gets `message`. */
export function refuse(message: string): never {
  throw new Refused(message);
}

/** What the functions need from tmux and the environment; a test gives its own. */
export interface Deps {
  tmux: Pick<typeof realTmux, "ensureTmsId" | "tmsIdOf" | "runningAgentSessionsIn" | "liveSessionsByTmsId">;
  env: NodeJS.ProcessEnv;
}

const defaultDeps = (): Deps => ({ tmux: realTmux, env: process.env });

/**
 * How the functions here, and the context commands through `withStore`, reach the store. It
 * reads the live sessions first, and throws
 * `Refused` on a session id two sessions share, before the store is changed. Then it forgets the
 * memberships of sessions that have ended, and runs `use`. Without `create`, a missing store is
 * left missing and `use` does not run.
 *
 * When a membership has ended, the drop and `use` run in one transaction, and a `use` that throws,
 * or calls `refuse`, leaves the store as it was. When none has ended, `use` runs on its own, so a
 * caller that only reads takes no write lock, and works on a store it can only read.
 */
export async function usingStore<T>(
  { create }: { create: boolean },
  use: (db: Database) => T,
  deps: Deps = defaultDeps(),
): Promise<{ result: T | undefined; live: Map<string, SessionRow> }> {
  // Taken before the read: an adoption stamped at or after it may be for an id the read missed.
  const seenAt = Date.now();
  const live = await liveSessions(deps).catch((error: unknown) =>
    refuse(error instanceof Error ? error.message : String(error)),
  );
  // Loaded here, so a caller that never reaches the store never loads bun:sqlite.
  const { openStore, storePath } = await import("./store");
  if (!create && !existsSync(storePath(deps.env))) return { result: undefined, live: live.sessions };
  const { dropEndedMembers, endedMembers } = await import("./store/contexts");
  const db = openStore(deps.env);
  try {
    // With the live sessions unknown, nothing says which have ended, so no membership is dropped.
    const ended = live.known && endedMembers(db, live.sessions.keys(), seenAt) > 0;
    const result = ended
      ? db.transaction(() => {
          dropEndedMembers(db, live.sessions.keys(), seenAt);
          return use(db);
        }).immediate()
      : use(db);
    return { result, live: live.sessions };
  } finally {
    db.close();
  }
}

/**
 * Makes the session a member of the context at `contextKeys`, creating the missing levels and the
 * store. The session is given its session id first, and the agent sessions running in it now are
 * recorded too; `shells` are the foreground commands that mean a pane's agent session has ended.
 * `contextKeys` are taken as given: the caller checks them, as `parsePath` does for the command.
 */
export async function adoptSession(
  session: SessionRef,
  contextKeys: readonly string[],
  shells: readonly string[],
  deps: Deps = defaultDeps(),
): Promise<void> {
  const { tmsId, running } = await toAdopt(session, shells, deps);
  const { adopt } = await import("./store/contexts");
  await usingStore({ create: true }, (db) => adopt(db, tmsId, contextKeys, Date.now(), running), deps);
}

/**
 * Creates the context at `path` with these sessions as its first members, in their order, and gives
 * it `title` (none for null), creating the missing levels and the store. Each session is read as
 * `adoptSession` reads it, all of them before the store is opened. With `replaceArchived`, an archived
 * context at `path` is cleared first. Gives back the store's refusal when a context is in the way,
 * or null; a refusal leaves the store as it was, the membership of a session that has ended
 * included. `path` and `title` are taken as given: the caller checks them.
 */
export async function createContextFor(
  sessions: readonly SessionRef[],
  path: readonly string[],
  title: string | null,
  shells: readonly string[],
  options: { replaceArchived: boolean },
  deps: Deps = defaultDeps(),
): Promise<CreateRefusal | null> {
  const members: { tmsId: string; running: AgentSessionRunning[] }[] = [];
  for (const session of sessions) members.push(await toAdopt(session, shells, deps));
  const { createContext } = await import("./store/contexts");
  try {
    await usingStore(
      { create: true },
      (db) => {
        const refusal = createContext(db, path, members, title, Date.now(), options);
        // Thrown and not returned: leaving by a throw is what undoes the drop of the ended members.
        if (refusal) throw new StoreRefused(refusal);
      },
      deps,
    );
    return null;
  } catch (error) {
    if (error instanceof StoreRefused) return error.refusal;
    throw error;
  }
}

/** Carries the store's refusal out of `usingStore`. It never leaves this module. */
class StoreRefused extends Error {
  constructor(readonly refusal: CreateRefusal) {
    super(refusal.message);
  }
}

/**
 * What adopting the session needs, read before the store is opened: its session id, which it is
 * given when it has none, and the agent sessions running in it now, which are recorded too.
 */
async function toAdopt(
  session: SessionRef,
  shells: readonly string[],
  deps: Deps,
): Promise<{ tmsId: string; running: AgentSessionRunning[] }> {
  const tmsId = await deps.tmux.ensureTmsId(session.name);
  const running = (await deps.tmux.runningAgentSessionsIn(session.id, shells)).map((agent) => ({
    ...agent,
    sessionName: session.name,
  }));
  return { tmsId, running };
}

/**
 * Takes the session out of its context. One in no context is not an error, and the store is never
 * created. A session that has ended is refused.
 */
export async function releaseSession(session: SessionRef, deps: Deps = defaultDeps()): Promise<void> {
  // A session with no id was never adopted, so it is in no context, and it is not given an id.
  const tmsId = await deps.tmux.tmsIdOf(session);
  if (tmsId === null) refuse(`no session "${session.name}"`);
  if (!tmsId) return;
  const { release } = await import("./store/contexts");
  // A missing store holds no members, so releasing never creates it.
  await usingStore({ create: false }, (db) => release(db, tmsId, Date.now()), deps);
}

/**
 * The live sessions by session id. With no tmux server, there are none. That says every session
 * has ended only when `$TMUX` names the server, that is, when tms runs inside tmux: outside it, tms
 * asks the default socket, and the sessions may be on another one. No tmux on the PATH says nothing
 * either. In both of those cases `known` is false. Any other failure, such as a socket tms may not
 * open, is an error: it must not read as "every session ended".
 */
async function liveSessions({ tmux, env }: Deps): Promise<{ sessions: Map<string, SessionRow>; known: boolean }> {
  try {
    return { sessions: await tmux.liveSessionsByTmsId(), known: true };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    if (/no server running|error connecting to .*\((No such file or directory|Connection refused)\)/.test(error.message)) {
      return { sessions: new Map(), known: Boolean(env.TMUX) };
    }
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { sessions: new Map(), known: false };
    throw error;
  }
}
