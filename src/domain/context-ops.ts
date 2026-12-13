import type { Database } from "bun:sqlite";
import { withDb } from "../config/paths";
import type { SessionRow } from "../session-id";
import type { StoreRefusal } from "../store/contexts";
import type { AgentSessionRunning } from "../store/history";
import * as realTmux from "../tmux";
import type { SessionRef } from "../tmux";
import { errorMessage, formatPath } from "../utils";

export class Refused extends Error {}
export class MoveRefused extends Refused {
  constructor(message: string, readonly refused: StoreRefusal["refused"]) { super(message); }
}
export function refuse(message: string): never { throw new Refused(message); }

export interface Deps {
  tmux: Pick<typeof realTmux, "ensureTmsId" | "tmsIdOf" | "runningAgentSessionsIn" | "liveSessionsByTmsId">;
  env: NodeJS.ProcessEnv;
}

const defaultDeps = (): Deps => ({ tmux: realTmux, env: process.env });

class RollbackRefusal extends Error {
  constructor(readonly refusal: StoreRefusal) { super(refusal.message); }
}

export async function usingStore<T>(
  { create }: { create: boolean },
  use: (db: Database) => T,
  deps: Deps = defaultDeps(),
): Promise<{ result: T | undefined; live: Map<string, SessionRow> }> {
  const seenAt = Date.now();
  const live = await liveSessions(deps).catch((error: unknown) => refuse(errorMessage(error)));
  const result = await withDb({ create, env: deps.env }, async (db) => {
    const { dropEndedMembers, endedMembers } = await import("../store/contexts");
    const ended = live.known && endedMembers(db, live.sessions.keys(), seenAt) > 0;
    return ended
      ? db.transaction(() => { dropEndedMembers(db, live.sessions.keys(), seenAt); return use(db); }).immediate()
      : use(db);
  });
  return { result, live: live.sessions };
}

async function runStoreOp(
  options: { create: boolean }, op: (db: Database) => StoreRefusal | null, missingPath: readonly string[], deps?: Deps,
): Promise<StoreRefusal | null> {
  try {
    const { result } = await usingStore(options, (db) => {
      const refusal = op(db);
      if (refusal) throw new RollbackRefusal(refusal);
      return true;
    }, deps);
    return result ? null : { refused: "missing", message: `no context "${formatPath(missingPath)}"` };
  } catch (error) {
    if (error instanceof RollbackRefusal) return error.refusal;
    throw error;
  }
}

async function toAdopt(session: SessionRef, shells: readonly string[], deps: Deps): Promise<{ tmsId: string; running: AgentSessionRunning[] }> {
  const tmsId = await deps.tmux.ensureTmsId(session.name);
  const running = (await deps.tmux.runningAgentSessionsIn(session.id, shells)).map((agent) => ({ ...agent, sessionName: session.name }));
  return { tmsId, running };
}

export async function adoptSession(session: SessionRef, contextKeys: readonly string[], shells: readonly string[], deps = defaultDeps()): Promise<void> {
  const { tmsId, running } = await toAdopt(session, shells, deps);
  const { adopt } = await import("../store/contexts");
  await usingStore({ create: true }, (db) => adopt(db, tmsId, contextKeys, Date.now(), running), deps);
}

export async function createContextFor(
  sessions: readonly SessionRef[], path: readonly string[], title: string | null,
  shells: readonly string[], options: { replaceArchived: boolean }, deps = defaultDeps(),
): Promise<StoreRefusal | null> {
  const members: { tmsId: string; running: AgentSessionRunning[] }[] = [];
  for (const session of sessions) members.push(await toAdopt(session, shells, deps));
  const { createContext } = await import("../store/contexts");
  return runStoreOp({ create: true }, (db) => createContext(db, path, members, title, Date.now(), options), path, deps);
}

export async function releaseSession(session: SessionRef, deps = defaultDeps()): Promise<void> {
  const tmsId = await deps.tmux.tmsIdOf(session);
  if (tmsId === null) refuse(`no session "${session.name}"`);
  if (!tmsId) return;
  const { release } = await import("../store/contexts");
  await usingStore({ create: false }, (db) => release(db, tmsId, Date.now()), deps);
}

export async function retitleContext(path: readonly string[], title: string | null, deps?: Deps): Promise<void> {
  const { setTitle } = await import("../store/contexts");
  const missing = `no context "${formatPath(path)}"`;
  const refusal = await runStoreOp({ create: false }, (db) => (setTitle(db, path, title, Date.now()) ? null : { refused: "missing", message: missing }), path, deps);
  if (refusal) refuse(refusal.message);
}

export async function renameContextKey(
  path: readonly string[], contextKey: string, options: { replaceArchived?: boolean } = {}, deps?: Deps,
): Promise<StoreRefusal | null> {
  const { renameContext } = await import("../store/contexts");
  return runStoreOp({ create: false }, (db) => renameContext(db, path, contextKey, Date.now(), options), path, deps);
}

export async function moveContextTo(
  path: readonly string[], destination: readonly string[] | null, options: { replaceArchived: boolean }, deps?: Deps,
): Promise<void> {
  const { moveContext } = await import("../store/contexts");
  const refusal = await runStoreOp({ create: false }, (db) => moveContext(db, path, destination, Date.now(), options), path, deps);
  if (refusal) throw new MoveRefused(refusal.message, refusal.refused);
}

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
