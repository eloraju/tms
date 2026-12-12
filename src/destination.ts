/**
 * The rows of the destination step: where what is moved can go. Pure: no React and no tmux.
 */
import { cut } from "./heading";
import { groupIds, keepMatched, matchedNodes, matchesText, type GroupNode } from "./tree";

/** The row that stands for no context. Its path is empty. */
export const NO_CONTEXT_ID = "destination:none";

export interface DestinationRow {
  /** The heading's id in the tree, or `NO_CONTEXT_ID`. */
  id: string;
  depth: number;
  /** The text of the row that is not a heading; null on a heading, which shows its node. */
  label: "no context" | null;
  /** The heading's node, with the title, count and state it has in the tree; null on "no context". */
  group: GroupNode | null;
  /** Context keys from the top-level context down; empty for "no context". */
  path: readonly string[];
}

/**
 * "no context" first, then every heading of `whole`, all unfolded, in the tree's order. No sessions.
 * `whole` is the tree before any scope or filter, so every context that is shown is a row, with the
 * top-level contexts at depth 0.
 */
export function destinationRows(whole: GroupNode): DestinationRow[] {
  const rows: DestinationRow[] = [{ id: NO_CONTEXT_ID, depth: 0, label: "no context", group: null, path: [] }];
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
 * so a context is not kept for a member whose name matches. "no context" is kept when the query matches
 * that text. `first` is never a heading kept only for what is inside or above it.
 */
export function filterDestinations(whole: GroupNode, query: string): { rows: DestinationRow[]; first: string | undefined } {
  const all = destinationRows(whole);
  if (query === "") return { rows: all, first: undefined };
  const headings = headingsOnly(whole);
  const nodes = matchedNodes(headings, query);
  const matched = new Set([...nodes].map((node) => node.id));
  if (matchesText("no context", query)) matched.add(NO_CONTEXT_ID);
  const kept = new Set([...matched, ...groupIds(keepMatched(headings, nodes))]);
  const rows = all.filter((row) => kept.has(row.id));
  return { rows, first: rows.find((row) => matched.has(row.id))?.id };
}

/**
 * The row the cursor starts on: the heading at `context`, or "no context" for the empty path. A path
 * that is no heading among `rows` gives "no context" too.
 */
export function startRow(rows: readonly DestinationRow[], context: readonly string[]): string {
  const at = rows.find(
    (row) => row.group !== null && row.path.length === context.length && row.path.every((key, i) => key === context[i]),
  );
  return at?.id ?? NO_CONTEXT_ID;
}

/**
 * Where the cursor is among `rows`: on the row `cursorId`, or, when a reload took that row away, back
 * on the start row for `context`. Never on "no context" for a heading that has gone: that row means
 * something else.
 */
export function cursorIndex(rows: readonly DestinationRow[], cursorId: string, context: readonly string[]): number {
  const at = rows.findIndex((row) => row.id === cursorId);
  if (at >= 0) return at;
  const start = startRow(rows, context);
  return Math.max(rows.findIndex((row) => row.id === start), 0);
}

/**
 * The title of the pane during the step: it says what is moved, since no row does. For one session it
 * names it, " move impl-quotas to ", and for more it counts them, " move 3 sessions to ". Short of
 * `columns` for its text, the name is cut at its end and the words around it are kept.
 */
export function destinationTitle(shown: string, count: number, columns: number): string {
  const [before, after] = ["move ", " to"];
  const what = count > 1 ? `${count} sessions` : cut(shown, columns - before.length - after.length);
  return ` ${before}${what}${after} `;
}
