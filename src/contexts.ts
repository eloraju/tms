// Contexts as a tree: the pure part of `tms context`. The rows come from the store, the live
// sessions from tmux; nothing here reads either.
import { indexByTmsId, type SessionRow } from "./session-id";

/** A context as the store holds it. */
export interface ContextRow {
  id: number;
  parentId: number | null;
  contextKey: string;
  title: string | null;
}

/** A session's membership as the store holds it, by its session id (`@tms_id`). */
export interface MemberRow {
  tmsId: string;
  contextId: number;
}

/**
 * A context as `tms context list --json` prints it, so its field names, in this order, are the
 * machine-readable output.
 */
export interface ContextNode {
  contextKey: string;
  /** The context keys from the top-level context down to this one. */
  path: string[];
  title: string | null;
  /** No member here or in any inner context. */
  archived: boolean;
  /** Live sessions, by their session id and current name. */
  members: { id: string; name: string }[];
  contexts: ContextNode[];
}

/** Alphabetical, so case doesn't put every capital first; texts that collate alike keep a fixed order. */
const compareText = (a: string, b: string) => a.localeCompare(b) || (a < b ? -1 : a > b ? 1 : 0);
const byName = <T extends { name: string }>(a: T, b: T) => compareText(a.name, b.name);
const byContextKey = (a: ContextRow, b: ContextRow) => compareText(a.contextKey, b.contextKey);

/**
 * The top-level contexts, each with its members and inner contexts, ordered by context key and by member's name. A member
 * row whose session id is on no live session is left out.
 */
export function contextTree(
  contexts: readonly ContextRow[],
  members: readonly MemberRow[],
  liveSessions: ReadonlyMap<string, SessionRow>,
): ContextNode[] {
  const children = new Map<number | null, ContextRow[]>();
  for (const row of contexts) {
    const list = children.get(row.parentId);
    if (list) list.push(row);
    else children.set(row.parentId, [row]);
  }
  const membersOf = new Map<number, { id: string; name: string }[]>();
  for (const { tmsId, contextId } of members) {
    const session = liveSessions.get(tmsId);
    if (!session) continue;
    const list = membersOf.get(contextId);
    const member = { id: tmsId, name: session.name };
    if (list) list.push(member);
    else membersOf.set(contextId, [member]);
  }

  const build = (row: ContextRow, parentPath: string[]): ContextNode => {
    const path = [...parentPath, row.contextKey];
    const inner = (children.get(row.id) ?? []).toSorted(byContextKey).map((child) => build(child, path));
    const own = (membersOf.get(row.id) ?? []).toSorted(byName);
    return {
      contextKey: row.contextKey,
      path,
      title: row.title,
      archived: own.length === 0 && inner.every((node) => node.archived),
      members: own,
      contexts: inner,
    };
  };
  return (children.get(null) ?? []).toSorted(byContextKey).map((row) => build(row, []));
}

/** Where each session sits among the contexts, for the picker. */
export interface ContextPaths {
  /** Session id → the context keys from the top-level context down to the one it is a member of. */
  pathOf: ReadonlyMap<string, readonly string[]>;
  /** Context path, its context keys joined with "/" → its title. Only contexts that have one. */
  titles: ReadonlyMap<string, string>;
  /** Every context in the store, archived ones too, by its path joined with "/". Empty with no store. */
  contexts: ReadonlySet<string>;
}

/**
 * A function from a context's id to its path, the context keys from the top-level context down, worked
 * out once per context. Undefined for an id that is not among `contexts`, and for a context whose
 * parents loop.
 */
function pathFinder(contexts: readonly ContextRow[]): (id: number) => readonly string[] | undefined {
  const byId = new Map(contexts.map((row) => [row.id, row]));
  const paths = new Map<number, readonly string[]>();
  // Contexts whose path is being worked out: meeting one again means its parents loop, and a
  // context in a loop has no path.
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

/**
 * The path of every member's context, by session id, the title of every context that has one, by
 * its path, and the path of every context. A context key cannot contain "/" (`parsePath`), so the joined path is a key. A member
 * row of a context that is not among `contexts`, or whose parents loop, is left out.
 */
export function contextPaths(contexts: readonly ContextRow[], members: readonly MemberRow[]): ContextPaths {
  const pathOfContext = pathFinder(contexts);
  const titles = new Map<string, string>();
  const all = new Set<string>();
  for (const row of contexts) {
    const path = pathOfContext(row.id);
    if (!path) continue;
    all.add(path.join("/"));
    if (row.title !== null) titles.set(path.join("/"), row.title);
  }
  const pathOf = new Map<string, readonly string[]>();
  for (const { tmsId, contextId } of members) {
    const path = pathOfContext(contextId);
    if (path) pathOf.set(tmsId, path);
  }
  return { pathOf, titles, contexts: all };
}

/** A context history row as the store holds it, with the agent session it names. */
export interface HistoryRow {
  contextId: number;
  agentId: string;
  /** The agent session's session name, directory and config directory when it was last recorded. */
  sessionName: string;
  directory: string;
  configDir: string;
  /** When it was first recorded in the context, in milliseconds. */
  recordedAt: number;
  /** When it was last active in the context, in milliseconds; null when it never was. */
  lastActive: number | null;
}

/** One agent session in one context whose history it is part of, as `tms context history` lists it. */
export interface HistoryEntry {
  agentId: string;
  directory: string;
  configDir: string;
  /** The session's name when the agent session was last recorded. */
  session: string;
  /** The path of the context this entry is in, context keys from the top down. */
  context: string[];
  /** The paths of the other contexts the agent session was recorded in earlier than in this one, oldest first. */
  pastContexts: string[][];
  /** When it was last active in this context, ISO 8601; null when it never was. */
  lastActive: string | null;
}

/** Paths context key by context key, alphabetically as `compareText` orders them; a path comes before the paths inside it. */
export const byPath = (a: readonly string[], b: readonly string[]): number => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = compareText(a[i]!, b[i]!);
    if (order !== 0) return order;
  }
  return a.length - b.length;
};

/**
 * The context history of the context at `path` (context keys from the top down, matched exactly) and of
 * every context inside it: one entry per row, so an agent session in two of those contexts is
 * listed once for each. Its past contexts are those of its other rows recorded earlier, anywhere
 * in the tree. Ordered by context path, then latest active first with never last, then by agent
 * id. Null when no context is at `path`. Rows of a context that is not among `contexts`, or whose
 * parents loop, are left out, also as past contexts.
 */
export function historyEntries(
  contexts: readonly ContextRow[],
  rows: readonly HistoryRow[],
  path: readonly string[],
): HistoryEntry[] | null {
  const pathOfContext = pathFinder(contexts);
  const inPath = (candidate: readonly string[]) =>
    candidate.length >= path.length && path.every((contextKey, i) => candidate[i] === contextKey);
  const exists = contexts.some((row) => {
    const candidate = pathOfContext(row.id);
    return candidate?.length === path.length && inPath(candidate);
  });
  if (!exists) return null;

  const placed = rows.flatMap((row) => {
    const context = pathOfContext(row.contextId);
    return context ? [{ row, context }] : [];
  });
  const byAgent = new Map<string, typeof placed>();
  for (const item of placed) {
    const list = byAgent.get(item.row.agentId);
    if (list) list.push(item);
    else byAgent.set(item.row.agentId, [item]);
  }

  return placed
    .filter(({ context }) => inPath(context))
    .map(({ row, context }) => ({
      agentId: row.agentId,
      directory: row.directory,
      configDir: row.configDir,
      session: row.sessionName,
      context: [...context],
      pastContexts: byAgent
        .get(row.agentId)!
        .filter((other) => other.row.recordedAt < row.recordedAt)
        .toSorted((a, b) => a.row.recordedAt - b.row.recordedAt || byPath(a.context, b.context))
        .map((other) => [...other.context]),
      lastActive: row.lastActive === null ? null : new Date(row.lastActive).toISOString(),
      sortActive: row.lastActive,
    }))
    .toSorted(
      (a, b) =>
        byPath(a.context, b.context) ||
        (b.sortActive ?? -Infinity) - (a.sortActive ?? -Infinity) ||
        (a.agentId < b.agentId ? -1 : a.agentId > b.agentId ? 1 : 0),
    )
    .map(({ sortActive: _, ...entry }) => entry);
}

/**
 * Each session with `context`, the path of the context it is a member of, by its session id. The path
 * is empty for a session in no context, one with no id, and every session of an id that more than
 * one carries: tms never picks one of them.
 */
export function withContexts<T extends SessionRow>(
  sessions: readonly T[],
  pathOf: ReadonlyMap<string, readonly string[]>,
): (T & { context: readonly string[] })[] {
  const { sessions: unique } = indexByTmsId(sessions);
  return sessions.map((session) => ({
    ...session,
    context: (unique.has(session.tmsId) && pathOf.get(session.tmsId)) || [],
  }));
}

/**
 * One line per context, indented two spaces per level, with its title after ` — ` when it
 * has one, and marked ` (archived)` when it is; its members follow one level in, as `- <name>`,
 * before its inner contexts. Nothing for no contexts.
 */
export function renderTree(nodes: readonly ContextNode[]): string {
  const lines: string[] = [];
  const walk = (node: ContextNode, depth: number) => {
    const indent = "  ".repeat(depth);
    const title = node.title === null ? "" : ` — ${node.title}`;
    lines.push(`${indent}${node.contextKey}${title}${node.archived ? " (archived)" : ""}`);
    for (const member of node.members) lines.push(`${indent}  - ${member.name}`);
    for (const inner of node.contexts) walk(inner, depth + 1);
  };
  for (const node of nodes) walk(node, 0);
  return lines.map((line) => `${line}\n`).join("");
}

/** A time as local `YYYY-MM-DD HH:MM`. */
const localTime = (iso: string): string => {
  const at = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
};

/**
 * The entries grouped under their context's path, in the order given. One line per entry: the agent
 * id, the session name, the directory and the config directory (both through `show`), each `-`
 * when empty, and the last active time in local time, or `never`. An entry with past contexts has
 * one more line under it naming them, oldest first. Nothing for no entries. The fields come from
 * tmux and the agent's report, so their unprintable characters are escaped, as in `parsePath`.
 */
export function renderHistory(entries: readonly HistoryEntry[], show: (path: string) => string): string {
  const lines: string[] = [];
  let heading = "";
  for (const entry of entries) {
    const path = entry.context.join(" / ");
    if (path !== heading) lines.push((heading = path));
    const field = (text: string) => (text === "" ? "-" : escapeUnprintable(text));
    const active = entry.lastActive === null ? "never" : localTime(entry.lastActive);
    const fields = [entry.agentId, entry.session, show(entry.directory), show(entry.configDir)].map(field);
    lines.push(`  ${fields.join("  ")}  ${active}`);
    if (entry.pastContexts.length > 0) {
      lines.push(`    earlier in: ${entry.pastContexts.map((past) => past.join(" / ")).join("; ")}`);
    }
  }
  return lines.map((line) => `${line}\n`).join("");
}

// Control characters, line and paragraph separators, and invisible format characters (zero-width
// spaces, direction marks and overrides): any of them would break the tree `tms context list`
// prints, or make two context keys that print the same.
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** `text` with each unprintable character written as `\u{...}`. */
const escapeUnprintable = (text: string) =>
  text.replace(new RegExp(UNPRINTABLE.source, "gu"), (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

/**
 * A title as typed, trimmed. An empty text is no title (`null`). A text that is not
 * one line, or holds a control or invisible character, is a problem.
 */
export function parseTitle(text: string): { title: string | null } | { problem: string } {
  if (UNPRINTABLE.test(text)) return { problem: "invalid title: it must be one line, with no control or invisible characters" };
  const title = text.trim();
  return { title: title === "" ? null : title };
}

/**
 * Why `text`, trimmed, cannot be a context key, or null when it can: it is empty, contains `/`,
 * starts with `--`, or holds an unprintable character. The one place these rules are written.
 */
function contextKeyProblem(contextKey: string): string | null {
  if (contextKey === "") return "is empty";
  if (contextKey.includes("/")) return 'contains "/"';
  // A context key such as "--top" would read as a flag, and no command could address it.
  if (contextKey.startsWith("--")) return 'starts with "--"';
  if (UNPRINTABLE.test(contextKey)) return "contains a control or invisible character";
  return null;
}

/**
 * One context key as typed, trimmed. It follows the rules of each level of a path (see
 * `parsePath`), and is never read as a path: a text with `/` in it is a problem, not two levels.
 * The text in the message has its unprintable characters escaped, so the message itself prints as
 * one plain line.
 */
export function parseContextKey(text: string): { contextKey: string } | { problem: string } {
  const contextKey = text.trim();
  const why = contextKeyProblem(contextKey);
  if (why) return { problem: `invalid context key "${escapeUnprintable(text)}": it ${why}` };
  return { contextKey };
}

/**
 * A context path as typed: context keys separated by `/`, each trimmed, so `Atreides / Arrakis` and
 * `Atreides/Arrakis` are the same path. A context key cannot contain `/` or start with `--`. An empty
 * context key, a path with none, or an unprintable character in one is a problem. The path in the message has its
 * unprintable characters escaped, so the message itself prints as one plain line.
 */
export function parsePath(text: string): { contextKeys: string[] } | { problem: string } {
  const invalid = (why: string) => ({ problem: `invalid path "${escapeUnprintable(text)}": ${why}` });
  if (text.trim() === "") return invalid("no context keys");
  const contextKeys = text.split("/").map((contextKey) => contextKey.trim());
  for (const [i, contextKey] of contextKeys.entries()) {
    const why = contextKeyProblem(contextKey);
    if (why) return invalid(`context key ${i + 1} ${why}`);
  }
  return { contextKeys };
}
