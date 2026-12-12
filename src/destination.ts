/**
 * The rows of the destination step: where what is moved can go. Pure: no React and no tmux.
 */
import { cut } from "./heading";
import { groupId, groupIds, keepMatched, matchedNodes, matchesText, scopeNode, type GroupNode, type TreeNode } from "./tree";

/** The first row, which stands for the empty path: "no context" for sessions, "top level" for a context. */
export const NO_CONTEXT_ID = "destination:none";

/** The text of the first row: "no context" when sessions are moved, "top level" when a context is. */
export type EmptyPathLabel = "no context" | "top level";

export interface DestinationRow {
  /** The heading's id in the tree, or `NO_CONTEXT_ID`. */
  id: string;
  depth: number;
  /** The text of the row that is not a heading; null on a heading, which shows its node. */
  label: EmptyPathLabel | null;
  /** The heading's node, with the title, count and state it has in the tree; null on the first row. */
  group: GroupNode | null;
  /** Context keys from the top-level context down; empty for the first row. */
  path: readonly string[];
  /** For a moved context only: what it would meet here (see `meets`). Absent when sessions are moved. */
  meets?: Meeting;
}

/**
 * The row `label` first, then every heading of `whole`, all unfolded, in the tree's order. No sessions.
 * `whole` is the tree before any scope or filter, so every context that is shown is a row, with the
 * top-level contexts at depth 0; for a context, it is the tree `withoutContext` leaves.
 */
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

/**
 * `whole` with the heading at `path` taken out, and so everything inside it: the tree the rows for
 * moving that context are made from. The counts of the headings above it are left as they were, since
 * the step draws none. A path that is no heading leaves the tree as it is.
 */
export function withoutContext(whole: GroupNode, path: readonly string[]): GroupNode {
  const prune = (group: GroupNode): GroupNode => {
    const children = group.children.flatMap((node): TreeNode[] => {
      if (node.kind !== "group") return [node];
      const same = node.path.length === path.length && node.path.every((key, i) => key === path[i]);
      if (same) return [];
      const above = node.path.length < path.length && node.path.every((key, i) => key === path[i]);
      return [above ? prune(node) : node];
    });
    return { ...group, children };
  };
  return prune(whole);
}

/** The tree with its headings only: every session taken out, at every level. */
function headingsOnly(group: GroupNode): GroupNode {
  const children = group.children.flatMap((node) => (node.kind === "group" ? [headingsOnly(node)] : []));
  return { ...group, children };
}

/**
 * The rows `query` keeps, and the first of them that itself matches; all rows and no `first` for an
 * empty query.
 *
 * A heading matches as in the contexts view (see `filterTree`): on its context key or on its title. One
 * that matches keeps the headings inside it, and the headings above it are kept. No session takes part,
 * so a context is not kept for a member whose name matches. The first row is kept when the query matches
 * its `label`. `first` is never a heading kept only for what is inside or above it.
 */
export function filterDestinations(
  whole: GroupNode,
  query: string,
  label: EmptyPathLabel,
): { rows: DestinationRow[]; first: string | undefined } {
  const all = destinationRows(whole, label);
  if (query === "") return { rows: all, first: undefined };
  const headings = headingsOnly(whole);
  const nodes = matchedNodes(headings, query);
  const matched = new Set([...nodes].map((node) => node.id));
  if (matchesText(label, query)) matched.add(NO_CONTEXT_ID);
  const kept = new Set([...matched, ...groupIds(keepMatched(headings, nodes))]);
  const rows = all.filter((row) => kept.has(row.id));
  return { rows, first: rows.find((row) => matched.has(row.id))?.id };
}

/**
 * The row the cursor starts on: the heading at `context`, or the first row for the empty path. A path
 * that is no heading among `rows` gives the first row too.
 */
export function startRow(rows: readonly DestinationRow[], context: readonly string[]): string {
  const at = rows.find(
    (row) => row.group !== null && row.path.length === context.length && row.path.every((key, i) => key === context[i]),
  );
  return at?.id ?? NO_CONTEXT_ID;
}

/**
 * Where the cursor is among `rows`: on the row `cursorId`, or, when a reload took that row away, back
 * on the start row for `context`. Never on the first row for a heading that has gone: that row means
 * something else.
 */
export function cursorIndex(rows: readonly DestinationRow[], cursorId: string, context: readonly string[]): number {
  const at = rows.findIndex((row) => row.id === cursorId);
  if (at >= 0) return at;
  const start = startRow(rows, context);
  return Math.max(rows.findIndex((row) => row.id === start), 0);
}

/**
 * The line above the rows of the step for a context, about the row under the cursor: empty when the
 * context can go there, why it cannot when a context with its context key is shown there, and that the
 * archived one is replaced when only an archived one is.
 */
export function meetingLine(row: DestinationRow | undefined, moved: readonly string[]): string {
  if (!row?.meets || row.meets === "free") return "";
  const there = [...row.path, moved[moved.length - 1]].join(" / ");
  return row.meets === "shown" ? `"${there}" already exists` : `replaces the archived context "${there}"`;
}

/**
 * The title of the pane during the step: it says what is moved, since no row does. For one session or
 * a context it names it, " move impl-quotas to " or " move Arrakis to ", and for more sessions it
 * counts them, " move 3 sessions to ". Short of `columns` for its text, the name is cut at its end and
 * the words around it are kept.
 */
export function destinationTitle(shown: string, count: number, columns: number): string {
  const [before, after] = ["move ", " to"];
  const what = count > 1 ? `${count} sessions` : cut(shown, columns - before.length - after.length);
  return ` ${before}${what}${after} `;
}

/** What a moved context would meet in a destination: see `meets`. */
export type Meeting = "free" | "shown" | "archived";

/**
 * What the context at `moved` would meet under `destination`:
 * "free" when no context with its context key is there, or only the moved context itself;
 * "shown" when one is there that has a heading in `whole`;
 * "archived" when one is there only in `contexts`.
 *
 * `whole` is the tree before the moved context is taken out; `contexts` holds every context of the
 * store, archived ones too, by its path joined with "/". The picker's answer is as old as its last
 * reload: the store decides again when the move is made.
 */
export function meets(
  whole: GroupNode,
  contexts: ReadonlySet<string>,
  moved: readonly string[],
  destination: readonly string[],
): Meeting {
  const key = moved[moved.length - 1];
  if (key === undefined) return "free";
  const target = [...destination, key];
  if (target.length === moved.length && target.every((k, i) => k === moved[i])) return "free";
  if (scopeNode(whole, target).id === groupId(target)) return "shown";
  return contexts.has(target.join("/")) ? "archived" : "free";
}
