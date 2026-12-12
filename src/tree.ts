import { Fzf } from "fzf";
import { addTasks, moreUrgent, type Agent, type Session, type TaskCount } from "./tmux";

export interface GroupedSession extends Session {
  /** Tree path: the headings the session sits under, outermost first. */
  group: string[];
}

export interface GroupNode {
  kind: "group";
  id: string;
  name: string;
  /** Context keys from the top-level heading down to this one; empty for the root. */
  path: string[];
  children: TreeNode[];
  /** Sessions anywhere below. */
  count: number;
  /** Most urgent agent below, with the task counts of all of them added up. */
  agent: Agent | null;
  /** Subagents still running anywhere below: each session's tasks that are not ready yet. */
  running: number;
  /** From `titles`. The heading shows it first, with the name after it (see heading.ts). */
  title?: string;
}

export interface SessionNode {
  kind: "session";
  id: string;
  session: GroupedSession;
}

export type TreeNode = GroupNode | SessionNode;

export interface Row {
  node: TreeNode;
  depth: number;
  /** Id of the enclosing group, `null` at the top level. */
  parent: string | null;
}

export const groupId = (path: string[]) => `group:${path.join("/")}`;
export const sessionId = (name: string) => `session:${name}`;

export interface TreeOptions {
  /** A group's title, by its path joined with "/". */
  titles?: ReadonlyMap<string, string>;
}

/**
 * The root group (id `group:`) holds the top-level groups. The tree has one order, by name at every
 * level, whatever state a session is in: at the root the groups come first and the sessions in no
 * group after them; inside a group its sessions come first and the groups inside it after.
 */
export function buildTree(sessions: readonly GroupedSession[], { titles }: TreeOptions = {}): GroupNode {
  const root = newGroup([], "");
  const groups = new Map<string, GroupNode>([[root.id, root]]);

  for (const session of sessions) {
    let parent = root;
    for (let i = 1; i <= session.group.length; i++) {
      const path = session.group.slice(0, i);
      const id = groupId(path);
      let group = groups.get(id);
      if (!group) {
        group = newGroup(path, path[i - 1]!);
        const title = titles?.get(path.join("/"));
        if (title !== undefined) group.title = title;
        groups.set(id, group);
        parent.children.push(group);
      }
      parent = group;
    }
    parent.children.push({ kind: "session", id: sessionId(session.name), session });
  }

  finish(root);
  root.children = [...root.children.filter((c) => c.kind === "group"), ...root.children.filter((c) => c.kind === "session")];
  return root;
}

function newGroup(path: string[], name: string): GroupNode {
  return { kind: "group", id: groupId(path), name, path, children: [], count: 0, agent: null, running: 0 };
}

/** Fills in counts and agent state, and sorts: sessions first, then groups, each by name (see compareNodes). */
function finish(group: GroupNode): Session[] {
  const members: Session[] = [];
  for (const child of group.children) {
    if (child.kind === "session") members.push(child.session);
    else members.push(...finish(child));
  }
  group.count = members.length;
  const urgent = members.reduce<Agent | null>((agent, s) => moreUrgent(agent, s.agent), null);
  const tasks = members.reduce<TaskCount | null>((sum, s) => addTasks(sum, s.agent?.tasks ?? null), null);
  group.agent = urgent && { ...urgent, tasks };
  group.running = members.reduce((sum, s) => sum + running(s.agent?.tasks ?? null), 0);

  group.children.sort(compareNodes);
  return members;
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "accent" });

/** Case ignored, numbers as numbers ("Planning 9" before "Planning 10"); texts that compare equal keep a fixed order. */
export function compareNames(a: string, b: string): number {
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

/**
 * Sessions before groups. A session goes by its name; a group by the text its heading shows (see
 * heading.ts): its title, or its name when the title is missing or empty, in full. Two groups that
 * show the same text go by their name.
 */
function compareNodes(a: TreeNode, b: TreeNode): number {
  if (a.kind === "session" && b.kind === "session") return compareNames(a.session.name, b.session.name);
  if (a.kind === "group" && b.kind === "group") {
    return compareNames(a.title || a.name, b.title || b.name) || compareNames(a.name, b.name);
  }
  return a.kind === "session" ? -1 : 1;
}

/** A session's subagents still running: a TaskCount is of the current round, and `ready` have finished. */
function running(tasks: TaskCount | null): number {
  return tasks ? tasks.total - tasks.ready : 0;
}

/** The longest leading part of `path` that is a heading in the tree; empty when none is. */
export function resolveScope(root: GroupNode, path: readonly string[]): string[] {
  return scopeNode(root, path).path;
}

/** The node whose children are the rows of the scope: the root for the empty path. */
export function scopeNode(root: GroupNode, path: readonly string[]): GroupNode {
  let node = root;
  for (let i = 1; i <= path.length; i++) {
    const id = groupId(path.slice(0, i));
    const next = node.children.find((c): c is GroupNode => c.kind === "group" && c.id === id);
    if (!next) break;
    node = next;
  }
  return node;
}

/**
 * Rows to draw: children of expanded groups only. The group given, the root or a scope's node (see
 * `scopeNode`), isn't a row: its children are at depth 0.
 */
export function visibleRows(root: GroupNode, expanded: ReadonlySet<string>): Row[] {
  const rows: Row[] = [];
  const walk = (group: GroupNode, depth: number, parent: string | null) => {
    for (const node of group.children) {
      rows.push({ node, depth, parent });
      if (node.kind === "group" && expanded.has(node.id)) walk(node, depth + 1, node.id);
    }
  };
  walk(root, 0, null);
  return rows;
}

/** The first session under a group in display order. Children are sorted, so it's the first reached. */
export function firstSession(group: GroupNode): GroupedSession | undefined {
  for (const child of group.children) {
    const found = child.kind === "session" ? child.session : firstSession(child);
    if (found) return found;
  }
  return undefined;
}

/** The session a row stands for: its own, or a group's first. Undefined with no row. */
export function sessionAt(row: Row | undefined): GroupedSession | undefined {
  if (!row) return undefined;
  return row.node.kind === "session" ? row.node.session : firstSession(row.node);
}

/** Ids of every group under the root, at any depth. */
export function groupIds(root: GroupNode): string[] {
  return root.children.flatMap((node) => (node.kind === "group" ? [node.id, ...groupIds(node)] : []));
}

/** Ids of the groups enclosing a session, outermost first. Empty if the session isn't in the tree. */
export function ancestorsOf(root: GroupNode, sessionName: string): string[] {
  return ancestorIds(root, sessionId(sessionName));
}

/** Ids of the groups enclosing the node `target`, outermost first. Empty if it isn't in the tree. */
export function ancestorIds(root: GroupNode, target: string): string[] {
  return findAncestorIds(root, target) ?? [];
}

/** Ids of the groups enclosing the node `target`, outermost first; null if it isn't in the tree. */
export function findAncestorIds(root: GroupNode, target: string): string[] | null {
  const search = (group: GroupNode, trail: string[]): string[] | null => {
    for (const node of group.children) {
      if (node.id === target) return trail;
      if (node.kind === "group") {
        const found = search(node, [...trail, node.id]);
        if (found) return found;
      }
    }
    return null;
  };
  return search(root, []);
}

/**
 * The tree with only what `query` keeps. An empty query gives the tree as it is.
 *
 * The query is matched, as the list matches it (fzf, smart case), against each heading's own name, its
 * title on its own, and each session's name. It is matched against the node, not the row as drawn, so a
 * name the row dropped for lack of width still matches. A matching heading keeps everything under it,
 * a matching session keeps itself, and either keeps the headings above it. Kept headings keep the
 * counts and state they had, rows keep the tree's order, and the given tree is not changed.
 */
export function filterTree(root: GroupNode, query: string): GroupNode {
  if (query === "") return root;
  return keepMatched(root, matchedNodes(root, query));
}

/** Whether `query` matches `text`, as the list matches it (fzf, smart case). */
export function matchesText(text: string, query: string): boolean {
  return new Fzf([text], { casing: "smart-case" }).find(query).length > 0;
}

/**
 * The nodes of the tree that `query` matches themselves (see `filterTree`): a heading on its own name
 * or on its title, a session on its name. Not what is kept for a match above or below it.
 */
export function matchedNodes(root: GroupNode, query: string): ReadonlySet<TreeNode> {
  // One entry per text: a heading with a title has two, so a query matches the one or the other, never
  // the two read as one.
  const entries: { node: TreeNode; text: string }[] = [];
  const collect = (group: GroupNode) => {
    for (const node of group.children) {
      if (node.kind === "session") {
        entries.push({ node, text: node.session.name });
        continue;
      }
      entries.push({ node, text: node.name });
      if (node.title !== undefined) entries.push({ node, text: node.title });
      collect(node);
    }
  };
  collect(root);
  const fzf = new Fzf(entries, { selector: (entry) => entry.text, casing: "smart-case" });
  return new Set(fzf.find(query).map(({ item }) => item.node));
}

/** The tree with the nodes in `matched` as they are, and the headings above them; the root alone when none is. */
export function keepMatched(root: GroupNode, matched: ReadonlySet<TreeNode>): GroupNode {
  const prune = (group: GroupNode): GroupNode | null => {
    const children = group.children.flatMap((node): TreeNode[] => {
      if (matched.has(node)) return [node];
      if (node.kind === "session") return [];
      const kept = prune(node);
      return kept ? [kept] : [];
    });
    return children.length > 0 ? { ...group, children } : null;
  };
  return prune(root) ?? { ...root, children: [] };
}

/**
 * The filtered tree to draw, and whether it came from outside the scope. A query filters the scope's node
 * (see `scopeNode`): the scope's own heading is not a row, so it and the headings above it take no part.
 * When that keeps nothing and the scope is not everything, the whole tree filtered is drawn instead, and
 * `outside` is true when it keeps something. A query that matches nothing anywhere gives the scope's node
 * with nothing kept, not marked as from outside.
 */
export function filterInScope(root: GroupNode, scope: readonly string[], query: string): { tree: GroupNode; outside: boolean } {
  const node = scopeNode(root, scope);
  const inside = filterTree(node, query);
  if (query === "" || inside.children.length > 0 || node === root) return { tree: inside, outside: false };
  const whole = filterTree(root, query);
  return whole.children.length > 0 ? { tree: whole, outside: true } : { tree: inside, outside: false };
}

/**
 * Whether a switch from the contexts view to a session in `context` leaves the scope: the session's
 * context is neither the scope nor inside it. False for the empty scope, which holds every session.
 */
export function leavesScope(scope: readonly string[], context: readonly string[]): boolean {
  return scope.length > context.length || scope.some((key, i) => key !== context[i]);
}

/**
 * `path` with its leading `from` replaced by `to`; `path` itself when it does not start with `from`.
 * Levels are compared exactly, so "Atreides / Arrakis Prime" does not start with "Atreides / Arrakis".
 */
export function renamedPath(path: readonly string[], from: readonly string[], to: readonly string[]): readonly string[] {
  if (path.length < from.length || from.some((key, i) => key !== path[i])) return path;
  return [...to, ...path.slice(from.length)];
}
