import type { Database } from "bun:sqlite";
import { byPath, type ContextRow, type MemberRow } from "../contexts";
import { formatPath, pathStartsWith } from "../utils";
import { type AgentSessionRunning, recordAdoption } from "./history";
import { readRemembered, remember } from "./picker";

export type StoreRefusal = { refused: "missing" | "taken" | "taken-archived" | "into-itself" | "has-members"; message: string; archived?: boolean };
export type SubtreeRow = { id: number; parentId: number | null; contextKey: string; depth: number; recordedAt: number };
export type InTheWay = { is: "nothing" } | { is: "shown" | "archived"; id: number; rows: SubtreeRow[] };
export type UnusedFor = { days: number; now: number };

const DAY_MS = 24 * 60 * 60 * 1000;
const ENDED = "tms_id NOT IN (SELECT value FROM json_each(?)) AND adopted_at < ?";

export const readContexts = (db: Database): { contexts: ContextRow[]; members: MemberRow[] } => ({
  contexts: db.query<ContextRow, []>("SELECT id, parent_id AS parentId, context_key AS contextKey, title FROM contexts").all(),
  members: db.query<MemberRow, []>("SELECT tms_id AS tmsId, context_id AS contextId FROM members").all(),
});

export const endedMembers = (db: Database, liveIds: Iterable<string>, seenAt: number): number =>
  db.query<{ n: number }, [string, number]>(`SELECT count(*) AS n FROM members WHERE ${ENDED}`).get(JSON.stringify([...liveIds]), seenAt)!.n;

export const dropEndedMembers = (db: Database, liveIds: Iterable<string>, seenAt: number): number =>
  db.query<null, [string, number]>(`DELETE FROM members WHERE ${ENDED}`).run(JSON.stringify([...liveIds]), seenAt).changes;

const findChild = (db: Database) =>
  db.query<{ id: number }, [number | null, string]>("SELECT id FROM contexts WHERE ifnull(parent_id, 0) = ifnull(?, 0) AND context_key = ?");

function ensureContext(db: Database, path: readonly string[], now: number): number | null {
  const find = findChild(db);
  const insert = db.query<{ id: number }, [number | null, string, number]>("INSERT INTO contexts (parent_id, context_key, recorded_at) VALUES (?, ?, ?) RETURNING id");
  let id: number | null = null;
  for (const key of path) id = (find.get(id, key) ?? insert.get(id, key, now)!).id;
  return id;
}

function findContext(db: Database, path: readonly string[]): number | undefined {
  const find = findChild(db);
  let id: number | null = null;
  for (const key of path) { const row = find.get(id, key); if (!row) return undefined; id = row.id; }
  return id ?? undefined;
}

const subtreeOf = (db: Database) =>
  db.query<SubtreeRow, [number]>(
    `WITH RECURSIVE subtree (id, parent_id, context_key, depth, recorded_at) AS (
       SELECT id, parent_id, context_key, 0, recorded_at FROM contexts WHERE id = ?
       UNION ALL SELECT c.id, c.parent_id, c.context_key, s.depth + 1, c.recorded_at FROM contexts c JOIN subtree s ON c.parent_id = s.id
     ) SELECT id, parent_id AS parentId, context_key AS contextKey, depth, recorded_at AS recordedAt FROM subtree`,
  );

const hasMembers = (db: Database, rows: readonly { id: number }[]): boolean =>
  db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM members WHERE context_id IN (SELECT value FROM json_each(?))")
    .get(JSON.stringify(rows.map((r) => r.id)))!.n > 0;

export function inTheWay(db: Database, parent: readonly string[], contextKey: string): InTheWay {
  const parentId = parent.length === 0 ? null : findContext(db, parent);
  if (parentId === undefined) return { is: "nothing" };
  const id = findChild(db).get(parentId, contextKey)?.id;
  if (id === undefined) return { is: "nothing" };
  const rows = subtreeOf(db).all(id);
  return { is: hasMembers(db, rows) ? "shown" : "archived", id, rows };
}

function resolveCollision(
  db: Database, parent: readonly string[], contextKey: string, opts: { selfId?: number; replaceArchived: boolean; flagHint?: boolean },
): { ok: true; noop?: true } | { ok: false; refusal: StoreRefusal } {
  const there = inTheWay(db, parent, contextKey);
  if (there.is === "nothing") return { ok: true };
  if (opts.selfId !== undefined && there.id === opts.selfId) return { ok: true, noop: true };
  const exists = `"${formatPath([...parent, contextKey])}" already exists`;
  const blocked = there.is === "shown" || (opts.selfId !== undefined && there.rows.some((r) => r.id === opts.selfId));
  if (blocked) return { ok: false, refusal: opts.flagHint ? { refused: "taken", message: exists } : { refused: "taken", archived: false, message: exists } };
  if (!opts.replaceArchived) {
    return { ok: false, refusal: opts.flagHint ? { refused: "taken-archived", message: `${exists}, archived; --replace-archived clears it` } : { refused: "taken", archived: true, message: exists } };
  }
  removeContexts(db, there.rows);
  return { ok: true };
}

export function adopt(db: Database, tmsId: string, path: readonly string[], now: number, running: readonly AgentSessionRunning[] = []): void {
  if (path.length === 0) throw new Error("adopt: the path has no context keys");
  const left = db.query<{ contextId: number }, [string]>("SELECT context_id AS contextId FROM members WHERE tms_id = ?");
  const join = db.query<null, [string, number, number]>(
    "INSERT INTO members (tms_id, context_id, adopted_at) VALUES (?, ?, ?) ON CONFLICT (tms_id) DO UPDATE SET context_id = excluded.context_id, adopted_at = excluded.adopted_at WHERE context_id != excluded.context_id",
  );
  const touch = db.query<null, [number, number]>("UPDATE contexts SET recorded_at = ? WHERE id = ?");
  db.transaction(() => {
    const contextId = ensureContext(db, path, now)!;
    const previous = left.get(tmsId)?.contextId;
    join.run(tmsId, contextId, now);
    touch.run(now, contextId);
    if (previous !== undefined && previous !== contextId) touch.run(now, previous);
    recordAdoption(db, { tmsId, left: previous ?? null, joined: contextId, running, now });
  }).immediate();
}

export function setTitle(db: Database, path: readonly string[], title: string | null, now: number): boolean {
  const id = findContext(db, path);
  if (id === undefined) return false;
  db.query<null, [string | null, number, number]>("UPDATE contexts SET title = ?, recorded_at = ? WHERE id = ?").run(title, now, id);
  return true;
}

export function release(db: Database, tmsId: string, now: number): void {
  const leave = db.query<{ contextId: number }, [string]>("DELETE FROM members WHERE tms_id = ? RETURNING context_id AS contextId");
  const touch = db.query<null, [number, number]>("UPDATE contexts SET recorded_at = ? WHERE id = ?");
  db.transaction(() => { const left = leave.get(tmsId); if (left) touch.run(now, left.contextId); }).immediate();
}

export function moveContext(db: Database, path: readonly string[], destination: readonly string[] | null, now: number, { replaceArchived = false } = {}): StoreRefusal | null {
  if (path.length === 0) throw new Error("moveContext: the path has no context keys");
  const under = destination ?? [];
  return db.transaction((): StoreRefusal | null => {
    const id = findContext(db, path);
    if (id === undefined) return { refused: "missing", message: `no context "${formatPath(path)}"` };
    if (pathStartsWith(under, path)) {
      return { refused: "into-itself", message: `cannot move "${formatPath(path)}" under "${formatPath(under)}": ${under.length === path.length ? "that is the context itself" : "that is inside it"}` };
    }
    const collision = resolveCollision(db, under, path.at(-1)!, { selfId: id, replaceArchived, flagHint: true });
    if (!collision.ok) return collision.refusal;
    if (!collision.noop) db.query<null, [number | null, number, number]>("UPDATE contexts SET parent_id = ?, recorded_at = ? WHERE id = ?").run(ensureContext(db, under, now), now, id);
    return null;
  }).immediate();
}

export function createContext(
  db: Database, path: readonly string[], members: readonly { tmsId: string; running: readonly AgentSessionRunning[] }[],
  title: string | null, now: number, { replaceArchived = false } = {},
): StoreRefusal | null {
  if (path.length === 0) throw new Error("createContext: the path has no context keys");
  if (members.length === 0) throw new Error("createContext: there are no members");
  return db.transaction((): StoreRefusal | null => {
    const collision = resolveCollision(db, path.slice(0, -1), path.at(-1)!, { replaceArchived });
    if (!collision.ok) return collision.refusal;
    for (const { tmsId, running } of members) adopt(db, tmsId, path, now, running);
    if (title !== null) setTitle(db, path, title, now);
    return null;
  }).immediate();
}

export function renameContext(db: Database, path: readonly string[], contextKey: string, now: number, { replaceArchived = false } = {}): StoreRefusal | null {
  if (path.length === 0) throw new Error("renameContext: the path has no context keys");
  return db.transaction((): StoreRefusal | null => {
    const id = findContext(db, path);
    if (id === undefined) return { refused: "missing", message: `no context "${formatPath(path)}"` };
    const parent = path.slice(0, -1);
    const collision = resolveCollision(db, parent, contextKey, { selfId: id, replaceArchived, flagHint: true });
    if (!collision.ok) return collision.refusal;
    if (collision.noop) return null;
    db.query<null, [string, number, number]>("UPDATE contexts SET context_key = ?, recorded_at = ? WHERE id = ?").run(contextKey, now, id);
    const { scope } = readRemembered(db);
    if (pathStartsWith(scope, path)) remember(db, { scope: [...parent, contextKey, ...scope.slice(path.length)] });
    return null;
  }).immediate();
}

function clearable<R extends { id: number; parentId: number | null; depth: number; recordedAt: number; held?: number }>(rows: readonly R[], unused?: UnusedFor): R[] {
  const before = unused === undefined ? Infinity : unused.now - unused.days * DAY_MS;
  const ids = new Set(rows.map((r) => r.id));
  const kept = new Set<number>();
  for (const row of rows.toSorted((a, b) => b.depth - a.depth)) {
    if (row.held || row.recordedAt >= before) kept.add(row.id);
    if (kept.has(row.id) && row.parentId !== null && ids.has(row.parentId)) kept.add(row.parentId);
  }
  return rows.filter((row) => !kept.has(row.id));
}

function buildPathMap(rows: readonly { id: number; parentId: number | null; contextKey: string; depth: number }[], root?: { id: number; path: readonly string[] }): Map<number, string[]> {
  const pathOf = new Map<number, string[]>(root ? [[root.id, [...root.path]]] : []);
  for (const row of rows.toSorted((a, b) => a.depth - b.depth)) {
    if (root && row.id === root.id) continue;
    pathOf.set(row.id, row.parentId === null ? [row.contextKey] : [...pathOf.get(row.parentId)!, row.contextKey]);
  }
  return pathOf;
}

export function clearContexts(db: Database, path: readonly string[], unused?: UnusedFor): StoreRefusal | { cleared: string[][] } {
  if (path.length === 0) throw new Error("clearContexts: the path has no context keys");
  const shown = `"${formatPath(path)}"`;
  return db.transaction((): StoreRefusal | { cleared: string[][] } => {
    const id = findContext(db, path);
    if (id === undefined) return { refused: "missing", message: `no context ${shown}` };
    const rows = subtreeOf(db).all(id);
    if (hasMembers(db, rows)) return { refused: "has-members", message: `${shown} still has members` };
    const cleared = clearable(rows, unused);
    removeContexts(db, cleared);
    const pathOf = buildPathMap(rows, { id, path });
    return { cleared: cleared.map((r) => pathOf.get(r.id)!).toSorted(byPath) };
  }).immediate();
}

export function clearArchived(db: Database, unused?: UnusedFor): string[][] {
  const tree = db.query<SubtreeRow & { held: number }, []>(
    `WITH RECURSIVE tree (id, parent_id, context_key, depth, recorded_at) AS (
       SELECT id, parent_id, context_key, 0, recorded_at FROM contexts WHERE parent_id IS NULL
       UNION ALL SELECT c.id, c.parent_id, c.context_key, t.depth + 1, c.recorded_at FROM contexts c JOIN tree t ON c.parent_id = t.id
     ), held (id) AS (
       SELECT context_id FROM members UNION SELECT c.parent_id FROM contexts c JOIN held h ON c.id = h.id WHERE c.parent_id IS NOT NULL
     ) SELECT id, parent_id AS parentId, context_key AS contextKey, depth, recorded_at AS recordedAt, id IN (SELECT id FROM held) AS held FROM tree`,
  );
  return db.transaction((): string[][] => {
    const rows = tree.all();
    const pathOf = buildPathMap(rows);
    const cleared = clearable(rows, unused);
    removeContexts(db, cleared);
    return cleared.map((r) => pathOf.get(r.id)!).toSorted(byPath);
  }).immediate();
}

function removeContexts(db: Database, rows: readonly { id: number; depth: number }[]): void {
  const agents = new Set(
    db.query<{ agentId: string }, [string]>("DELETE FROM context_history WHERE context_id IN (SELECT value FROM json_each(?)) RETURNING agent_id AS agentId")
      .all(JSON.stringify(rows.map((r) => r.id))).map((r) => r.agentId),
  );
  const del = db.query<null, [number]>("DELETE FROM contexts WHERE id = ?");
  for (const row of rows.toSorted((a, b) => b.depth - a.depth)) del.run(row.id);
  db.query<null, [string]>("DELETE FROM agent_sessions WHERE agent_id IN (SELECT value FROM json_each(?)) AND agent_id NOT IN (SELECT agent_id FROM context_history)").run(JSON.stringify([...agents]));
}
