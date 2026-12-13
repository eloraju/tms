import { indexByTmsId, type SessionRow } from "./session-id";
import { formatPath, pathEq, pathStartsWith } from "./utils";

export interface ContextRow { id: number; parentId: number | null; contextKey: string; title: string | null }
export interface MemberRow { tmsId: string; contextId: number }
/** JSON shape of `tms context list --json`; field order is user-facing. */
export interface ContextNode {
  contextKey: string; path: string[]; title: string | null; archived: boolean;
  members: { id: string; name: string }[]; contexts: ContextNode[];
}
export interface ContextPaths { pathOf: ReadonlyMap<string, readonly string[]>; titles: ReadonlyMap<string, string>; contexts: ReadonlySet<string> }
export interface HistoryRow {
  contextId: number; agentId: string; sessionName: string; directory: string; configDir: string; recordedAt: number; lastActive: number | null;
}
export interface HistoryEntry {
  agentId: string; directory: string; configDir: string; session: string; context: string[]; pastContexts: string[][]; lastActive: string | null;
}

const compareText = (a: string, b: string) => a.localeCompare(b) || (a < b ? -1 : a > b ? 1 : 0);
const byName = <T extends { name: string }>(a: T, b: T) => compareText(a.name, b.name);
const byContextKey = (a: ContextRow, b: ContextRow) => compareText(a.contextKey, b.contextKey);
const pushMap = <K, V>(map: Map<K, V[]>, key: K, value: V) => { const list = map.get(key); if (list) list.push(value); else map.set(key, [value]); };

export function contextTree(contexts: readonly ContextRow[], members: readonly MemberRow[], liveSessions: ReadonlyMap<string, SessionRow>): ContextNode[] {
  const children = new Map<number | null, ContextRow[]>();
  for (const row of contexts) pushMap(children, row.parentId, row);
  const membersOf = new Map<number, { id: string; name: string }[]>();
  for (const { tmsId, contextId } of members) {
    const session = liveSessions.get(tmsId);
    if (session) pushMap(membersOf, contextId, { id: tmsId, name: session.name });
  }
  const build = (row: ContextRow, parentPath: string[]): ContextNode => {
    const path = [...parentPath, row.contextKey];
    const inner = (children.get(row.id) ?? []).toSorted(byContextKey).map((child) => build(child, path));
    const own = (membersOf.get(row.id) ?? []).toSorted(byName);
    return { contextKey: row.contextKey, path, title: row.title, archived: own.length === 0 && inner.every((n) => n.archived), members: own, contexts: inner };
  };
  return (children.get(null) ?? []).toSorted(byContextKey).map((row) => build(row, []));
}

function pathFinder(contexts: readonly ContextRow[]): (id: number) => readonly string[] | undefined {
  const byId = new Map(contexts.map((row) => [row.id, row]));
  const paths = new Map<number, readonly string[]>();
  const visiting = new Set<number>();
  const pathOfContext = (id: number): readonly string[] | undefined => {
    const known = paths.get(id);
    if (known) return known;
    const row = byId.get(id);
    if (!row || visiting.has(id)) return undefined;
    visiting.add(id);
    const parent = row.parentId === null ? [] : pathOfContext(row.parentId);
    visiting.delete(id);
    if (!parent) return undefined;
    const path = [...parent, row.contextKey];
    paths.set(id, path);
    return path;
  };
  return pathOfContext;
}

export function contextPaths(contexts: readonly ContextRow[], members: readonly MemberRow[]): ContextPaths {
  const pathOfContext = pathFinder(contexts);
  const titles = new Map<string, string>();
  const all = new Set<string>();
  for (const row of contexts) {
    const path = pathOfContext(row.id);
    if (!path) continue;
    const key = path.join("/");
    all.add(key);
    if (row.title !== null) titles.set(key, row.title);
  }
  const pathOf = new Map<string, readonly string[]>();
  for (const { tmsId, contextId } of members) { const path = pathOfContext(contextId); if (path) pathOf.set(tmsId, path); }
  return { pathOf, titles, contexts: all };
}

export const byPath = (a: readonly string[], b: readonly string[]): number => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) { const order = compareText(a[i]!, b[i]!); if (order !== 0) return order; }
  return a.length - b.length;
};

export function historyEntries(contexts: readonly ContextRow[], rows: readonly HistoryRow[], path: readonly string[]): HistoryEntry[] | null {
  const pathOfContext = pathFinder(contexts);
  if (!contexts.some((row) => { const c = pathOfContext(row.id); return c && pathEq(c, path); })) return null;
  const placed = rows.flatMap((row) => { const context = pathOfContext(row.contextId); return context ? [{ row, context }] : []; });
  const byAgent = new Map<string, typeof placed>();
  for (const item of placed) pushMap(byAgent, item.row.agentId, item);

  return placed
    .filter(({ context }) => pathStartsWith(context, path))
    .map(({ row, context }) => ({
      agentId: row.agentId, directory: row.directory, configDir: row.configDir, session: row.sessionName, context: [...context],
      pastContexts: byAgent.get(row.agentId)!.filter((o) => o.row.recordedAt < row.recordedAt)
        .toSorted((a, b) => a.row.recordedAt - b.row.recordedAt || byPath(a.context, b.context)).map((o) => [...o.context]),
      lastActive: row.lastActive === null ? null : new Date(row.lastActive).toISOString(),
      sortActive: row.lastActive,
    }))
    .toSorted((a, b) => byPath(a.context, b.context) || (b.sortActive ?? -Infinity) - (a.sortActive ?? -Infinity) || (a.agentId < b.agentId ? -1 : a.agentId > b.agentId ? 1 : 0))
    .map(({ sortActive: _, ...entry }) => entry);
}

export function withContexts<T extends SessionRow>(sessions: readonly T[], pathOf: ReadonlyMap<string, readonly string[]>): (T & { context: readonly string[] })[] {
  const { sessions: unique } = indexByTmsId(sessions);
  return sessions.map((session) => ({ ...session, context: (unique.has(session.tmsId) && pathOf.get(session.tmsId)) || [] }));
}

export function renderTree(nodes: readonly ContextNode[]): string {
  const lines: string[] = [];
  const walk = (node: ContextNode, depth: number) => {
    const indent = "  ".repeat(depth);
    lines.push(`${indent}${node.contextKey}${node.title === null ? "" : ` — ${node.title}`}${node.archived ? " (archived)" : ""}`);
    for (const member of node.members) lines.push(`${indent}  - ${member.name}`);
    for (const inner of node.contexts) walk(inner, depth + 1);
  };
  for (const node of nodes) walk(node, 0);
  return lines.map((line) => `${line}\n`).join("");
}

const localTime = (iso: string): string => {
  const at = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
};

export function renderHistory(entries: readonly HistoryEntry[], show: (path: string) => string): string {
  const lines: string[] = [];
  let heading = "";
  for (const entry of entries) {
    const path = formatPath(entry.context);
    if (path !== heading) lines.push((heading = path));
    const field = (text: string) => (text === "" ? "-" : escapeUnprintable(text));
    const fields = [entry.agentId, entry.session, show(entry.directory), show(entry.configDir)].map(field);
    lines.push(`  ${fields.join("  ")}  ${entry.lastActive === null ? "never" : localTime(entry.lastActive)}`);
    if (entry.pastContexts.length > 0) lines.push(`    earlier in: ${entry.pastContexts.map(formatPath).join("; ")}`);
  }
  return lines.map((line) => `${line}\n`).join("");
}

const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const escapeUnprintable = (text: string) => text.replace(new RegExp(UNPRINTABLE.source, "gu"), (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

export function parseTitle(text: string): { title: string | null } | { problem: string } {
  if (UNPRINTABLE.test(text)) return { problem: "invalid title: it must be one line, with no control or invisible characters" };
  const title = text.trim();
  return { title: title === "" ? null : title };
}

function contextKeyProblem(contextKey: string): string | null {
  if (contextKey === "") return "is empty";
  if (contextKey.includes("/")) return 'contains "/"';
  if (contextKey.startsWith("--")) return 'starts with "--"';
  if (UNPRINTABLE.test(contextKey)) return "contains a control or invisible character";
  return null;
}

export function parseContextKey(text: string): { contextKey: string } | { problem: string } {
  const contextKey = text.trim();
  const why = contextKeyProblem(contextKey);
  return why ? { problem: `invalid context key "${escapeUnprintable(text)}": it ${why}` } : { contextKey };
}

export function parsePath(text: string): { contextKeys: string[] } | { problem: string } {
  const invalid = (why: string) => ({ problem: `invalid path "${escapeUnprintable(text)}": ${why}` });
  if (text.trim() === "") return invalid("no context keys");
  const contextKeys = text.split("/").map((k) => k.trim());
  for (const [i, key] of contextKeys.entries()) {
    const why = contextKeyProblem(key);
    if (why) return invalid(`context key ${i + 1} ${why}`);
  }
  return { contextKeys };
}
