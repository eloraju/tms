import { Fzf } from "fzf";
import { parseContextKey } from "../contexts";
import { addTasks, moreUrgent, type Agent, type Session, type TaskCount } from "../tmux";
import { formatPath, pathEq, pathStartsWith } from "../utils";
import { cut } from "./heading";

export interface GroupedSession extends Session { group: string[] }
export interface GroupNode {
  kind: "group"; id: string; name: string; path: string[]; children: TreeNode[];
  count: number; agent: Agent | null; running: number; title?: string;
}
export interface SessionNode { kind: "session"; id: string; session: GroupedSession }
export type TreeNode = GroupNode | SessionNode;
export interface Row { node: TreeNode; depth: number; parent: string | null }
export interface TreeOptions { titles?: ReadonlyMap<string, string> }

export const groupId = (path: readonly string[]) => `group:${path.join("/")}`;
export const sessionId = (name: string) => `session:${name}`;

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

const newGroup = (path: string[], name: string): GroupNode => ({
  kind: "group", id: groupId(path), name, path, children: [], count: 0, agent: null, running: 0,
});

function finish(group: GroupNode): Session[] {
  const members = group.children.flatMap((c) => (c.kind === "session" ? [c.session] : finish(c)));
  group.count = members.length;
  const urgent = members.reduce<Agent | null>((a, s) => moreUrgent(a, s.agent), null);
  const tasks = members.reduce<TaskCount | null>((sum, s) => addTasks(sum, s.agent?.tasks ?? null), null);
  group.agent = urgent && { ...urgent, tasks };
  group.running = members.reduce((sum, s) => sum + (s.agent?.tasks ? s.agent.tasks.total - s.agent.tasks.ready : 0), 0);
  group.children.sort(compareNodes);
  return members;
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "accent" });
export const compareNames = (a: string, b: string): number => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);

function compareNodes(a: TreeNode, b: TreeNode): number {
  if (a.kind === "session" && b.kind === "session") return compareNames(a.session.name, b.session.name);
  if (a.kind === "group" && b.kind === "group") return compareNames(a.title || a.name, b.title || b.name) || compareNames(a.name, b.name);
  return a.kind === "session" ? -1 : 1;
}

export const resolveScope = (root: GroupNode, path: readonly string[]): string[] => scopeNode(root, path).path;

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

export function firstSession(group: GroupNode): GroupedSession | undefined {
  for (const child of group.children) {
    const found = child.kind === "session" ? child.session : firstSession(child);
    if (found) return found;
  }
  return undefined;
}

export const sessionAt = (row: Row | undefined): GroupedSession | undefined =>
  !row ? undefined : row.node.kind === "session" ? row.node.session : firstSession(row.node);

export const groupIds = (root: GroupNode): string[] =>
  root.children.flatMap((node) => (node.kind === "group" ? [node.id, ...groupIds(node)] : []));

export const ancestorsOf = (root: GroupNode, name: string): string[] => findAncestorIds(root, sessionId(name)) ?? [];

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

export const matchesText = (text: string, query: string): boolean => new Fzf([text], { casing: "smart-case" }).find(query).length > 0;

export function matchedNodes(root: GroupNode, query: string, { groupsOnly = false } = {}): ReadonlySet<TreeNode> {
  const entries: { node: TreeNode; text: string }[] = [];
  const collect = (group: GroupNode) => {
    for (const node of group.children) {
      if (node.kind === "session") { if (!groupsOnly) entries.push({ node, text: node.session.name }); continue; }
      entries.push({ node, text: node.name });
      if (node.title !== undefined) entries.push({ node, text: node.title });
      collect(node);
    }
  };
  collect(root);
  return new Set(new Fzf(entries, { selector: (e) => e.text, casing: "smart-case" }).find(query).map(({ item }) => item.node));
}

export function keepMatched(root: GroupNode, matched: ReadonlySet<TreeNode>, { groupsOnly = false } = {}): GroupNode {
  const prune = (group: GroupNode): GroupNode | null => {
    const children = group.children.flatMap((node): TreeNode[] => {
      if (groupsOnly && node.kind === "session") return [];
      if (matched.has(node)) return [node];
      if (node.kind === "session") return [];
      const kept = prune(node);
      return kept ? [kept] : [];
    });
    return children.length > 0 ? { ...group, children } : null;
  };
  return prune(root) ?? { ...root, children: [] };
}

export const filterTree = (root: GroupNode, query: string): GroupNode =>
  query === "" ? root : keepMatched(root, matchedNodes(root, query));

export function filterInScope(root: GroupNode, scope: readonly string[], query: string): { tree: GroupNode; outside: boolean } {
  const node = scopeNode(root, scope);
  const inside = filterTree(node, query);
  if (query === "" || inside.children.length > 0 || node === root) return { tree: inside, outside: false };
  const whole = filterTree(root, query);
  return whole.children.length > 0 ? { tree: whole, outside: true } : { tree: inside, outside: false };
}

export const leavesScope = (scope: readonly string[], context: readonly string[]): boolean => !pathStartsWith(context, scope);
export const renamedPath = (path: readonly string[], from: readonly string[], to: readonly string[]): readonly string[] =>
  pathStartsWith(path, from) ? [...to, ...path.slice(from.length)] : path;

export const NO_CONTEXT_ID = "destination:none";
export type EmptyPathLabel = "no context" | "top level";
export type Meeting = "free" | "shown" | "archived";
export interface DestinationRow {
  id: string; depth: number; label: EmptyPathLabel | null; group: GroupNode | null; path: readonly string[]; meets?: Meeting;
}

export function destinationRows(whole: GroupNode, label: EmptyPathLabel): DestinationRow[] {
  const rows: DestinationRow[] = [{ id: NO_CONTEXT_ID, depth: 0, label, group: null, path: [] }];
  const walk = (group: GroupNode, depth: number) => {
    for (const node of group.children) {
      if (node.kind !== "group") continue;
      rows.push({ id: node.id, depth, label: null, group: node, path: node.path });
      walk(node, depth + 1);
    }
  };
  walk(whole, 0);
  return rows;
}

export function withoutContext(whole: GroupNode, path: readonly string[]): GroupNode {
  const prune = (group: GroupNode): GroupNode => ({
    ...group,
    children: group.children.flatMap((node): TreeNode[] => {
      if (node.kind !== "group") return [node];
      if (pathEq(node.path, path)) return [];
      return [pathStartsWith(path, node.path) ? prune(node) : node];
    }),
  });
  return prune(whole);
}

export function filterDestinations(whole: GroupNode, query: string, label: EmptyPathLabel): { rows: DestinationRow[]; first: string | undefined } {
  const all = destinationRows(whole, label);
  if (query === "") return { rows: all, first: undefined };
  const nodes = matchedNodes(whole, query, { groupsOnly: true });
  const matched = new Set([...nodes].map((node) => node.id));
  if (matchesText(label, query)) matched.add(NO_CONTEXT_ID);
  const kept = new Set([...matched, ...groupIds(keepMatched(whole, nodes, { groupsOnly: true }))]);
  const rows = all.filter((row) => kept.has(row.id));
  return { rows, first: rows.find((row) => matched.has(row.id))?.id };
}

export const startRow = (rows: readonly DestinationRow[], context: readonly string[]): string =>
  rows.find((row) => row.group !== null && pathEq(row.path, context))?.id ?? NO_CONTEXT_ID;

export function cursorIndex(rows: readonly DestinationRow[], cursorId: string, context: readonly string[]): number {
  const at = rows.findIndex((row) => row.id === cursorId);
  if (at >= 0) return at;
  const start = startRow(rows, context);
  return Math.max(rows.findIndex((row) => row.id === start), 0);
}

export function meetingLine(row: DestinationRow | undefined, moved: readonly string[]): string {
  if (!row?.meets || row.meets === "free") return "";
  const there = formatPath([...row.path, moved[moved.length - 1]!]);
  return row.meets === "shown" ? `"${there}" already exists` : `replaces the archived context "${there}"`;
}

export function destinationTitle(shown: string, count: number, columns: number): string {
  const what = count > 1 ? `${count} sessions` : cut(shown, columns - 8);
  return ` move ${what} to `;
}

export function meets(whole: GroupNode, contexts: ReadonlySet<string>, moved: readonly string[], destination: readonly string[]): Meeting {
  const key = moved[moved.length - 1];
  if (key === undefined) return "free";
  const target = [...destination, key];
  if (pathEq(target, moved)) return "free";
  if (scopeNode(whole, target).id === groupId(target)) return "shown";
  return contexts.has(target.join("/")) ? "archived" : "free";
}

export function contextsInside(whole: GroupNode, contexts: ReadonlySet<string>, place: readonly string[]): { contextKey: string; archived: boolean }[] {
  const node = scopeNode(whole, place);
  const shown = pathEq(node.path, place) ? node.children.flatMap((c) => (c.kind === "group" ? [c.name] : [])) : [];
  const inside = shown.map((contextKey) => ({ contextKey, archived: false }));
  for (const joined of contexts) {
    const path = joined.split("/");
    if (path.length === place.length + 1 && pathStartsWith(path, place) && !shown.includes(path.at(-1)!)) {
      inside.push({ contextKey: path.at(-1)!, archived: true });
    }
  }
  return inside;
}

export const placeLabel = (place: readonly string[]): string =>
  place.length ? `new context in ${formatPath(place)}` : "new context at the top level";

export type KeyLine = { kind: "none" } | { kind: "invalid" | "taken" | "replaces"; text: string };

export function keyLine(value: string, parent: readonly string[], own: string | null, beside: readonly { contextKey: string; archived: boolean }[]): KeyLine {
  if (value.trim() === "") return { kind: "none" };
  const parsed = parseContextKey(value);
  if ("problem" in parsed) return { kind: "invalid", text: parsed.problem };
  const { contextKey } = parsed;
  if (contextKey === own) return { kind: "none" };
  const other = beside.find((b) => b.contextKey === contextKey);
  if (!other) return { kind: "none" };
  return other.archived ? { kind: "replaces", text: "replaces an archived context" } : { kind: "taken", text: `"${formatPath([...parent, contextKey])}" already exists` };
}
