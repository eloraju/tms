/** The store's queries about contexts and their members. */
import type { Database } from "bun:sqlite";
import { byPath, type ContextRow, type MemberRow } from "../contexts";
import { type AgentSessionRunning, recordAdoption } from "./history";
import { readRemembered, remember } from "./picker";

/** Every context and every member row, in no particular order. */
export function readContexts(db: Database): { contexts: ContextRow[]; members: MemberRow[] } {
  const contexts = db
    .query<ContextRow, []>("SELECT id, parent_id AS parentId, context_key AS contextKey, title FROM contexts")
    .all();
  const members = db.query<MemberRow, []>("SELECT tms_id AS tmsId, context_id AS contextId FROM members").all();
  return { contexts, members };
}

/**
 * Makes the session with this id a member of the context at `path` (context keys from the top down),
 * creating the levels that are missing. A session that was a member elsewhere moves. The context
 * joined, and the one left, are recorded at `now`. The context history is written too, with the
 * agent sessions `running` in the session now (see `recordAdoption`). All of it or nothing, in one
 * transaction.
 */
export function adopt(
  db: Database,
  tmsId: string,
  path: readonly string[],
  now: number,
  running: readonly AgentSessionRunning[] = [],
): void {
  if (path.length === 0) throw new Error("adopt: the path has no context keys");
  const left = db.query<{ contextId: number }, [string]>("SELECT context_id AS contextId FROM members WHERE tms_id = ?");
  const join = db.query<null, [string, number, number]>(
    // Adopting into the context it is already in keeps the time it joined.
    `INSERT INTO members (tms_id, context_id, adopted_at) VALUES (?, ?, ?)
     ON CONFLICT (tms_id) DO UPDATE SET context_id = excluded.context_id, adopted_at = excluded.adopted_at
     WHERE context_id != excluded.context_id`,
  );
  const touch = db.query<null, [number, number]>("UPDATE contexts SET recorded_at = ? WHERE id = ?");

  // IMMEDIATE, so that two processes adopting into the same new path don't both insert a level.
  db.transaction(() => {
    const contextId = ensureContext(db, path, now)!;
    const previous = left.get(tmsId)?.contextId;
    join.run(tmsId, contextId, now);
    touch.run(now, contextId);
    if (previous !== undefined && previous !== contextId) touch.run(now, previous);
    recordAdoption(db, { tmsId, left: previous ?? null, joined: contextId, running, now });
  }).immediate();
}

// A member row has ended when its id is on no live session and it was adopted before the live
// sessions were read. One adopted at or after that moment, even in the same millisecond, may be for
// an id the read missed, so it is kept.
const ENDED = "tms_id NOT IN (SELECT value FROM json_each(?)) AND adopted_at < ?";

/** How many member rows have ended (see `dropEndedMembers`). Only reads. */
export function endedMembers(db: Database, liveIds: Iterable<string>, seenAt: number): number {
  return db
    .query<{ n: number }, [string, number]>(`SELECT count(*) AS n FROM members WHERE ${ENDED}`)
    .get(JSON.stringify([...liveIds]), seenAt)!.n;
}

/**
 * Forgets the membership of every session whose id is not in `liveIds`, and returns how many were
 * dropped. Nothing in tms runs when a session ends, so a context command does this first. Only
 * rows adopted before `seenAt`, when the live sessions were read, count: a session adopted at or
 * after it may have been given its id after that read. The contexts themselves, and their recorded
 * times, are left alone: the session ended at some unknown earlier time, so noticing it now is not
 * activity in the context.
 */
export function dropEndedMembers(db: Database, liveIds: Iterable<string>, seenAt: number): number {
  return db
    .query<null, [string, number]>(`DELETE FROM members WHERE ${ENDED}`)
    .run(JSON.stringify([...liveIds]), seenAt).changes;
}

/** The context with this parent (`null` for the top level) and context key. */
const findChild = (db: Database) =>
  db.query<{ id: number }, [number | null, string]>(
    // Matches the index on (ifnull(parent_id, 0), context_key).
    "SELECT id FROM contexts WHERE ifnull(parent_id, 0) = ifnull(?, 0) AND context_key = ?",
  );

/**
 * The id of the context at `path` (context keys from the top down), creating the levels that are missing
 * and recording each new one at `now`. An empty path is the top level, `null`. Run it inside a
 * transaction.
 */
function ensureContext(db: Database, path: readonly string[], now: number): number | null {
  const find = findChild(db);
  const insert = db.query<{ id: number }, [number | null, string, number]>(
    "INSERT INTO contexts (parent_id, context_key, recorded_at) VALUES (?, ?, ?) RETURNING id",
  );
  let id: number | null = null;
  for (const contextKey of path) id = (find.get(id, contextKey) ?? insert.get(id, contextKey, now)!).id;
  return id;
}

/**
 * The id of the context at `path` (context keys from the top down), or undefined when any level of it
 * does not exist. Never creates one.
 */
function findContext(db: Database, path: readonly string[]): number | undefined {
  const find = findChild(db);
  let id: number | null = null;
  for (const contextKey of path) {
    const row = find.get(id, contextKey);
    if (!row) return undefined;
    id = row.id;
  }
  return id ?? undefined;
}

/** A context among a context and every context inside it, with its depth below that context. */
export type SubtreeRow = { id: number; parentId: number | null; contextKey: string; depth: number; recordedAt: number };

/** The context with this id and every context inside it. */
const subtreeOf = (db: Database) =>
  db.query<SubtreeRow, [number]>(
    `WITH RECURSIVE subtree (id, parent_id, context_key, depth, recorded_at) AS (
       SELECT id, parent_id, context_key, 0, recorded_at FROM contexts WHERE id = ?
       UNION ALL
       SELECT c.id, c.parent_id, c.context_key, s.depth + 1, c.recorded_at FROM contexts c JOIN subtree s ON c.parent_id = s.id
     )
     SELECT id, parent_id AS parentId, context_key AS contextKey, depth, recorded_at AS recordedAt FROM subtree`,
  );

/** Whether a member row points at any of these contexts. The rows count, not which sessions are live. */
function hasMembers(db: Database, rows: readonly { id: number }[]): boolean {
  const count = db.query<{ n: number }, [string]>(
    "SELECT count(*) AS n FROM members WHERE context_id IN (SELECT value FROM json_each(?))",
  );
  return count.get(JSON.stringify(rows.map((row) => row.id)))!.n > 0;
}

/**
 * What sits at a parent and a context key:
 * - `nothing`: no context is there, or the parent does not exist;
 * - `shown`: a context is there, and a member row points at it or at a context inside it;
 * - `archived`: a context is there, and no member row does.
 *
 * With a context there, `id` is its id and `rows` are it and every context inside it.
 */
export type InTheWay = { is: "nothing" } | { is: "shown" | "archived"; id: number; rows: SubtreeRow[] };

/**
 * What sits under the context at `parent` (context keys from the top down, empty for the top level)
 * with the context key `contextKey`: what a context that is given that place would meet. Archived
 * means what `clearContexts` means by it: the member rows count, not which sessions are live, so a
 * context whose sessions have ended without tms seeing it is still shown here. Changes nothing.
 * Inside a transaction, the answer holds until the transaction ends.
 */
export function inTheWay(db: Database, parent: readonly string[], contextKey: string): InTheWay {
  const parentId = parent.length === 0 ? null : findContext(db, parent);
  if (parentId === undefined) return { is: "nothing" };
  const id = findChild(db).get(parentId, contextKey)?.id;
  if (id === undefined) return { is: "nothing" };
  const rows = subtreeOf(db).all(id);
  return { is: hasMembers(db, rows) ? "shown" : "archived", id, rows };
}

/**
 * Sets the title of the context at `path`, or clears it for `null`, and records the context
 * at `now`. Returns false, changing nothing, when the path does not exist: unlike adopting,
 * setting a title creates no levels.
 */
export function setTitle(db: Database, path: readonly string[], title: string | null, now: number): boolean {
  const id = findContext(db, path);
  if (id === undefined) return false;
  db.query<null, [string | null, number, number]>("UPDATE contexts SET title = ?, recorded_at = ? WHERE id = ?").run(
    title,
    now,
    id,
  );
  return true;
}

/**
 * Takes the session with this id out of its context, back to no context, and records the context
 * left at `now`. The context stays, archived if no member is left in it or in any context inside
 * it. An id that is in no context changes nothing. Both or neither, in one transaction.
 */
export function release(db: Database, tmsId: string, now: number): void {
  const leave = db.query<{ contextId: number }, [string]>(
    "DELETE FROM members WHERE tms_id = ? RETURNING context_id AS contextId",
  );
  const touch = db.query<null, [number, number]>("UPDATE contexts SET recorded_at = ? WHERE id = ?");
  db.transaction(() => {
    const left = leave.get(tmsId);
    if (left) touch.run(now, left.contextId);
  }).immediate();
}

/**
 * Why `moveContext` refused, as a message naming the paths involved:
 * - `missing`: the context to move does not exist;
 * - `into-itself`: the destination is the context itself or lies inside it;
 * - `taken`: the destination already holds a context with the same context key, one that is shown
 *   or that holds the context to move;
 * - `taken-archived`: an archived context is in the way, and clearing it was not asked for. The
 *   message names `--replace-archived`.
 */
export type MoveRefusal = { refused: "missing" | "into-itself" | "taken" | "taken-archived"; message: string };

/**
 * Moves the context at `path` (context keys from the top down) under the context at `destination`, or to
 * the top level for `null`. Only the moved context's parent changes, so its members, its inner
 * contexts and its title go with it. Missing levels of the destination are created, as in
 * adopting, and the moved context is recorded at `now`: only it, and the levels created, since
 * its members did not come or go. A refusal is checked before anything is
 * created, and changes nothing. A move to where the context already is changes nothing either.
 *
 * Another context at the destination that has the same context key is in the way (see `inTheWay`).
 * One that holds the context to move is refused whatever is asked: clearing it would clear what is
 * moved. So is one that is shown. Any other is archived, and is refused too, unless
 * `replaceArchived` is given: then it is cleared first, as `clearContexts` clears it, with every
 * context inside it, their context history and the agent sessions left with none, and the move is
 * made. With `replaceArchived` and nothing in the way, the move is a plain move.
 *
 * Returns the refusal, or null. All of it or nothing, in one transaction: a failure after the clear
 * leaves the archived context in place.
 */
export function moveContext(
  db: Database,
  path: readonly string[],
  destination: readonly string[] | null,
  now: number,
  { replaceArchived = false }: { replaceArchived?: boolean } = {},
): MoveRefusal | null {
  if (path.length === 0) throw new Error("moveContext: the path has no context keys");
  const shown = (contextKeys: readonly string[]) => `"${contextKeys.join(" / ")}"`;
  const under = destination ?? [];
  const contextKey = path.at(-1)!;
  return db
    .transaction((): MoveRefusal | null => {
      const id = findContext(db, path);
      if (id === undefined) return { refused: "missing", message: `no context ${shown(path)}` };
      // Paths name contexts uniquely, so the destination lies inside the context exactly when the
      // context's path is a prefix of it.
      if (path.every((level, i) => under[i] === level)) {
        const why = under.length === path.length ? "that is the context itself" : "that is inside it";
        return { refused: "into-itself", message: `cannot move ${shown(path)} under ${shown(under)}: ${why}` };
      }
      const there = inTheWay(db, under, contextKey);
      if (there.is !== "nothing") {
        if (there.id === id) return null;
        const exists = `${shown([...under, contextKey])} already exists`;
        if (there.is === "shown" || there.rows.some((row) => row.id === id)) return { refused: "taken", message: exists };
        if (!replaceArchived) {
          return { refused: "taken-archived", message: `${exists}, archived; --replace-archived clears it` };
        }
        // Before the update: the unique index on parent and context key does not allow both rows at once.
        removeContexts(db, there.rows);
      }
      const parentId = ensureContext(db, under, now);
      db.query<null, [number | null, number, number]>("UPDATE contexts SET parent_id = ?, recorded_at = ? WHERE id = ?").run(
        parentId,
        now,
        id,
      );
      return null;
    })
    .immediate();
}

/**
 * Why `createContext` refused: a context is already at the path. `archived`: no member row points at
 * the context in the way or at a context inside it. The message names the path.
 */
export type CreateRefusal = { refused: "taken"; archived: boolean; message: string };

/**
 * Creates the context at `path` (context keys from the top down) with `members` as its first members,
 * in their order, and gives it `title`. Each member is adopted as `adopt` adopts it, with the agent
 * sessions `running` in it, so a member that was elsewhere moves and the context history is written;
 * the levels above the last one are created when missing. A null `title` sets none.
 *
 * Refuses when a context is already at `path` (see `inTheWay`). One that is shown is refused whatever
 * is asked. An archived one is refused too, unless `replaceArchived` is given: then it is removed
 * first, with every context inside it and their context history, as `clearContexts` removes it.
 *
 * Returns the refusal, or null. All of it or nothing, in one transaction: a refusal changes nothing,
 * and a failure part-way leaves the archived context in place and no member moved.
 */
export function createContext(
  db: Database,
  path: readonly string[],
  members: readonly { tmsId: string; running: readonly AgentSessionRunning[] }[],
  title: string | null,
  now: number,
  { replaceArchived = false }: { replaceArchived?: boolean } = {},
): CreateRefusal | null {
  if (path.length === 0) throw new Error("createContext: the path has no context keys");
  // A context with no members would be archived the moment it was created.
  if (members.length === 0) throw new Error("createContext: there are no members");
  return db
    .transaction((): CreateRefusal | null => {
      const parent = path.slice(0, -1);
      const there = inTheWay(db, parent, path.at(-1)!);
      if (there.is !== "nothing") {
        const archived = there.is === "archived";
        if (!archived || !replaceArchived) {
          return { refused: "taken", archived, message: `"${path.join(" / ")}" already exists` };
        }
        removeContexts(db, there.rows);
      }
      // Each is its own transaction, so a savepoint inside this one: saved or undone with it.
      for (const { tmsId, running } of members) adopt(db, tmsId, path, now, running);
      if (title !== null) setTitle(db, path, title, now);
      return null;
    })
    .immediate();
}

/**
 * Why `renameContext` refused, as a message naming the path involved:
 * - `missing`: the context to rename does not exist;
 * - `taken`: another context beside it, one that is shown, already has the new context key;
 * - `taken-archived`: an archived context beside it has the new context key, and clearing it was
 *   not asked for. The message names `--replace-archived`.
 */
export type RenameRefusal = { refused: "missing" | "taken" | "taken-archived"; message: string };

/**
 * Gives the context at `path` (context keys from the top down) the context key `contextKey`, and
 * records the context at `now`: only it, since its members did not come or go. This is the one
 * place a context key changes. Members, inner contexts and context history refer to the context by
 * its id, so they stay as they are and are found under the new path. A refusal changes nothing. A
 * rename to the context key the context has changes nothing either, and records nothing. Context
 * keys are compared as the store compares them, byte for byte, so one that differs only in upper
 * and lower case is another context key.
 *
 * The scope the picker remembers is a path of context keys (ADR #43), so it is carried along: one
 * that is the old path, or starts with it, level for level and compared exactly, is rewritten to
 * start with the new path. Only the paths are compared, not whether the remembered context is
 * shown. Any other scope, and a rename that is refused or changes nothing, leaves what the picker
 * remembers untouched. A picker that is open holds its scope in memory and is not told.
 *
 * Another context beside it that has the new context key is in the way (see `inTheWay`). One that
 * is shown is refused whatever is asked. An archived one is refused too, unless `replaceArchived` is
 * given: then it is cleared first, as `clearContexts` clears it, with every context inside it, their
 * context history and the agent sessions left with none, and the rename is carried out. With
 * `replaceArchived` and nothing in the way, the rename is a plain rename. A remembered scope that
 * named the cleared context is not touched, and so names the renamed one.
 *
 * Returns the refusal, or null. All of it or nothing, in one transaction: a failure after the clear
 * leaves the archived context in place.
 */
export function renameContext(
  db: Database,
  path: readonly string[],
  contextKey: string,
  now: number,
  { replaceArchived = false }: { replaceArchived?: boolean } = {},
): RenameRefusal | null {
  if (path.length === 0) throw new Error("renameContext: the path has no context keys");
  const shown = (contextKeys: readonly string[]) => `"${contextKeys.join(" / ")}"`;
  return db
    .transaction((): RenameRefusal | null => {
      const id = findContext(db, path);
      if (id === undefined) return { refused: "missing", message: `no context ${shown(path)}` };
      const parent = path.slice(0, -1);
      const beside = inTheWay(db, parent, contextKey);
      if (beside.is !== "nothing") {
        if (beside.id === id) return null;
        const exists = `${shown([...parent, contextKey])} already exists`;
        if (beside.is === "shown") return { refused: "taken", message: exists };
        if (!replaceArchived) {
          return { refused: "taken-archived", message: `${exists}, archived; --replace-archived clears it` };
        }
        // Before the update: the unique index on parent and context key does not allow both rows at once.
        removeContexts(db, beside.rows);
      }
      db.query<null, [string, number, number]>("UPDATE contexts SET context_key = ?, recorded_at = ? WHERE id = ?").run(
        contextKey,
        now,
        id,
      );
      const { scope } = readRemembered(db);
      if (path.every((key, level) => scope[level] === key)) {
        // Its own transaction is a savepoint inside this one: saved or undone with the rename.
        remember(db, { scope: [...parent, contextKey, ...scope.slice(path.length)] });
      }
      return null;
    })
    .immediate();
}

/**
 * Why `clearContexts` refused, as a message naming the path:
 * - `missing`: no context is at the path;
 * - `has-members`: a member row points at the context or at a context inside it.
 */
export type ClearRefusal = { refused: "missing" | "has-members"; message: string };

/**
 * Limits a clear to the contexts in which nothing has been recorded for more than `days` days
 * before `now`. Each context is judged on its own `recorded_at`, not on the contexts inside it, and
 * it is cleared only when every context inside it is cleared by the same run.
 */
export type UnusedFor = { days: number; now: number };

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Of these contexts, the ones `unused` lets a clear remove: every one when it is not given. A context
 * that `unused` keeps, or that is `held`, keeps the contexts above it among `rows`.
 */
function clearable<R extends { id: number; parentId: number | null; depth: number; recordedAt: number; held?: number }>(
  rows: readonly R[],
  unused: UnusedFor | undefined,
): R[] {
  const before = unused === undefined ? Infinity : unused.now - unused.days * DAY_MS;
  const ids = new Set(rows.map((row) => row.id));
  const kept = new Set<number>();
  // From the inside out, so a context is judged after every one inside it.
  for (const row of rows.toSorted((a, b) => b.depth - a.depth)) {
    if (row.held || row.recordedAt >= before) kept.add(row.id);
    if (kept.has(row.id) && row.parentId !== null && ids.has(row.parentId)) kept.add(row.parentId);
  }
  return rows.filter((row) => !kept.has(row.id));
}

/**
 * Removes the context at `path` (context keys from the top down) and every context inside it from the
 * store, with their titles and context history. An agent session whose last context history
 * row this removes is removed too, so that a session adopted later does not bring it along; one
 * also recorded in another context keeps its row. Parents are left alone, also when the clear
 * leaves them with nothing inside.
 *
 * Refuses when any of the contexts has a member row. The rows count, not which sessions are live:
 * a member row that is still in the store may be for a session that is running. With `unused`, it
 * then clears only those of them that `unused` lets go (see `UnusedFor`), which may be none. Returns
 * the refusal, or the paths cleared, ordered by path. All of it or nothing, in one transaction.
 */
export function clearContexts(
  db: Database,
  path: readonly string[],
  unused?: UnusedFor,
): ClearRefusal | { cleared: string[][] } {
  if (path.length === 0) throw new Error("clearContexts: the path has no context keys");
  const shown = `"${path.join(" / ")}"`;
  return db
    .transaction((): ClearRefusal | { cleared: string[][] } => {
      const id = findContext(db, path);
      if (id === undefined) return { refused: "missing", message: `no context ${shown}` };
      const rows = subtreeOf(db).all(id);
      if (hasMembers(db, rows)) return { refused: "has-members", message: `${shown} still has members` };

      const cleared = clearable(rows, unused);
      removeContexts(db, cleared);

      const pathOf = new Map<number, string[]>([[id, [...path]]]);
      for (const row of rows.toSorted((a, b) => a.depth - b.depth)) {
        if (row.id !== id) pathOf.set(row.id, [...pathOf.get(row.parentId!)!, row.contextKey]);
      }
      return { cleared: cleared.map((row) => pathOf.get(row.id)!).toSorted(byPath) };
    })
    .immediate();
}

/**
 * Removes every context that no member row points at, in itself or in any context inside it, with
 * their titles and context history, as `clearContexts` removes one path. Never refuses: a
 * context that has a member row stays, with the contexts above it. The rows count, not which
 * sessions are live, as in `clearContexts`. With `unused`, only the contexts it lets go are
 * cleared (see `UnusedFor`). Returns the paths cleared, ordered by path. All of it or nothing, in one
 * transaction.
 */
export function clearArchived(db: Database, unused?: UnusedFor): string[][] {
  const tree = db.query<
    { id: number; parentId: number | null; contextKey: string; depth: number; recordedAt: number; held: number },
    []
  >(
    `WITH RECURSIVE
       tree (id, parent_id, context_key, depth, recorded_at) AS (
         SELECT id, parent_id, context_key, 0, recorded_at FROM contexts WHERE parent_id IS NULL
         UNION ALL
         SELECT c.id, c.parent_id, c.context_key, t.depth + 1, c.recorded_at FROM contexts c JOIN tree t ON c.parent_id = t.id
       ),
       -- The contexts with a member row, and every context above them.
       held (id) AS (
         SELECT context_id FROM members
         UNION
         SELECT c.parent_id FROM contexts c JOIN held h ON c.id = h.id WHERE c.parent_id IS NOT NULL
       )
     SELECT id, parent_id AS parentId, context_key AS contextKey, depth, recorded_at AS recordedAt, id IN (SELECT id FROM held) AS held
     FROM tree`,
  );

  return db
    .transaction((): string[][] => {
      const rows = tree.all();
      const pathOf = new Map<number, string[]>();
      for (const row of rows.toSorted((a, b) => a.depth - b.depth)) {
        pathOf.set(row.id, row.parentId === null ? [row.contextKey] : [...pathOf.get(row.parentId)!, row.contextKey]);
      }
      const cleared = clearable(rows, unused);
      removeContexts(db, cleared);
      return cleared.map((row) => pathOf.get(row.id)!).toSorted(byPath);
    })
    .immediate();
}

/**
 * Removes these contexts, with their context history, and then the agent sessions that no context
 * history row refers to any more. Every context inside one of them must be among them. Run it inside
 * a transaction.
 */
function removeContexts(db: Database, rows: readonly { id: number; depth: number }[]): void {
  const clearHistory = db.query<{ agentId: string }, [string]>(
    "DELETE FROM context_history WHERE context_id IN (SELECT value FROM json_each(?)) RETURNING agent_id AS agentId",
  );
  const clearContext = db.query<null, [number]>("DELETE FROM contexts WHERE id = ?");
  const clearAgents = db.query<null, [string]>(
    `DELETE FROM agent_sessions WHERE agent_id IN (SELECT value FROM json_each(?))
     AND agent_id NOT IN (SELECT agent_id FROM context_history)`,
  );
  const agents = new Set(clearHistory.all(JSON.stringify(rows.map((row) => row.id))).map((row) => row.agentId));
  // No foreign key cascades, so a context goes only once nothing inside it is left.
  for (const row of rows.toSorted((a, b) => b.depth - a.depth)) clearContext.run(row.id);
  clearAgents.run(JSON.stringify([...agents]));
}
