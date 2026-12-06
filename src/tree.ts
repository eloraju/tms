import { Fzf } from "fzf";
import type { SortKey } from "./config";
import { comparePins, compareSessions } from "./list";
import type { Pins } from "./needs";
import { addTasks, moreUrgent, type Agent, type Session, type TaskCount } from "./tmux";

export interface GroupedSession extends Session {
  /** Tree path, from `groupPath`. */
  group: string[];
  /** Name shown in the tree, when it isn't the session name. */
  label?: string;
}

export interface GroupNode {
  kind: "group";
  id: string;
  name: string;
  children: TreeNode[];
  /** Sessions anywhere below. */
  count: number;
  /** Most urgent agent below, with the task counts of all of them added up. */
  agent: Agent | null;
  /** Subagents still running anywhere below: each session's tasks that are not ready yet. */
  running: number;
  /** Shown after the name, from `descriptions`. */
  description?: string;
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
  inlineSingleSessionGroups?: boolean;
  pins?: Pins;
  /** At the root only, sessions come after the groups, pinned or not. */
  looseSessionsLast?: boolean;
  /** A group's description, by its path joined with "/". */
  descriptions?: ReadonlyMap<string, string>;
}

/**
 * The root group (id `group:`) holds the top-level groups. `pins` puts the sessions that need you
 * first in each group, and their groups first among the groups (see sortSessions).
 */
export function buildTree(
  sessions: readonly GroupedSession[],
  sortKey: SortKey,
  { inlineSingleSessionGroups = true, pins, looseSessionsLast = false, descriptions }: TreeOptions = {},
): GroupNode {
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
        const description = descriptions?.get(path.join("/"));
        if (description !== undefined) group.description = description;
        groups.set(id, group);
        parent.children.push(group);
      }
      parent = group;
    }
    parent.children.push({ kind: "session", id: sessionId(session.name), session });
  }

  if (inlineSingleSessionGroups) inline(root);
  finish(root, sortKey, pins);
  if (looseSessionsLast) {
    root.children = [...root.children.filter((c) => c.kind === "group"), ...root.children.filter((c) => c.kind === "session")];
  }
  return root;
}

/**
 * Replaces groups holding just one session with the session, so `own/tms/tms` reads `own/tms`.
 * Top-down and once: a parent left with a single session after this keeps its group.
 */
function inline(group: GroupNode) {
  group.children = group.children.map((child) => {
    if (child.kind === "session") return child;
    const [only, ...rest] = child.children;
    if (only?.kind === "session" && rest.length === 0) return only;
    inline(child);
    return child;
  });
}

function newGroup(path: string[], name: string): GroupNode {
  return { kind: "group", id: groupId(path), name, children: [], count: 0, agent: null, running: 0 };
}

/**
 * Fills in counts and agent state, and sorts: sessions first, then groups by their best session.
 * Under the name sort, groups go by name, except that a group with a pinned session goes first.
 */
function finish(group: GroupNode, sortKey: SortKey, pins: Pins | undefined): Session[] {
  const members: Session[] = [];
  for (const child of group.children) {
    if (child.kind === "session") members.push(child.session);
    else members.push(...finish(child, sortKey, pins));
  }
  group.count = members.length;
  const urgent = members.reduce<Agent | null>((agent, s) => moreUrgent(agent, s.agent), null);
  const tasks = members.reduce<TaskCount | null>((sum, s) => addTasks(sum, s.agent?.tasks ?? null), null);
  group.agent = urgent && { ...urgent, tasks };
  group.running = members.reduce((sum, s) => sum + running(s.agent?.tasks ?? null), 0);

  const best = new Map<TreeNode, Session>();
  for (const child of group.children) {
    best.set(child, child.kind === "session" ? child.session : bestOf(child, sortKey, pins));
  }
  group.children.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "session" ? -1 : 1;
    if (a.kind === "group" && b.kind === "group" && sortKey === "name") {
      return comparePins(best.get(a)!, best.get(b)!, pins) ?? a.name.localeCompare(b.name);
    }
    return compareSessions(best.get(a)!, best.get(b)!, sortKey, pins);
  });
  return members;
}

/** A session's subagents still running: a TaskCount is of the current round, and `ready` have finished. */
function running(tasks: TaskCount | null): number {
  return tasks ? tasks.total - tasks.ready : 0;
}

/** Group children are already sorted, so the best session is the first one reached. */
function bestOf(group: GroupNode, sortKey: SortKey, pins: Pins | undefined): Session {
  let result: Session | undefined;
  for (const child of group.children) {
    const candidate = child.kind === "session" ? child.session : bestOf(child, sortKey, pins);
    if (!result || compareSessions(candidate, result, sortKey, pins) < 0) result = candidate;
  }
  return result!;
}

/** Rows to draw: children of expanded groups only. The root itself isn't a row. */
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
  return search(root, []) ?? [];
}

/**
 * The tree with only what `query` keeps. An empty query gives the tree as it is.
 *
 * The query is matched, as the list matches it (fzf, smart case), against each heading's own name and
 * each session's name. A matching heading keeps everything under it, a matching session keeps itself,
 * and either keeps the headings above it. Kept headings keep the counts and state they had, rows keep
 * the tree's order, and the given tree is not changed.
 */
export function filterTree(root: GroupNode, query: string): GroupNode {
  if (query === "") return root;
  const nodes: TreeNode[] = [];
  const collect = (group: GroupNode) => {
    for (const node of group.children) {
      nodes.push(node);
      if (node.kind === "group") collect(node);
    }
  };
  collect(root);
  const fzf = new Fzf(nodes, {
    selector: (node: TreeNode) => (node.kind === "group" ? node.name : node.session.name),
    casing: "smart-case",
  });
  const matched = new Set(fzf.find(query).map((entry) => entry.item));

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
