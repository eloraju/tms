import { findAncestorIds, groupId, sessionId, type GroupNode } from "./tree";

/** Fold state and cursor of the contexts view. */
export interface TreeState {
  expanded: ReadonlySet<string>;
  cursorId: string;
}

/**
 * The fold state and cursor the contexts view opens with. `scope` is the node of the scope it opens in
 * (see `scopeNode`), the root of the tree at everything. With the current session inside the scope,
 * only the headings above it are unfolded and the cursor is on it. With the current session outside
 * the scope, or none, every heading is folded, inside the scope and outside it, and the cursor is on the
 * scope's first row.
 */
export function initialTree(scope: GroupNode, current: string | null): TreeState {
  const id = current === null ? null : sessionId(current);
  const above = id === null ? null : findAncestorIds(scope, id);
  return id !== null && above !== null
    ? { expanded: new Set(above), cursorId: id }
    : { expanded: new Set(), cursorId: scope.children[0]?.id ?? "" };
}

/** A cursor on the renamed session follows it; a cursor elsewhere stays. */
export function renameInTree(state: TreeState, from: string, to: string): TreeState {
  return state.cursorId === sessionId(from) ? { ...state, cursorId: sessionId(to) } : state;
}

/**
 * The folds with every heading on the way to `destination` unfolded, and the cursor on the session `name`.
 * Headings that were unfolded stay unfolded. `destination` is a path of context keys, empty for no context.
 */
export function afterMove(state: TreeState, destination: readonly string[], name: string): TreeState {
  const expanded = new Set(state.expanded);
  for (let i = 1; i <= destination.length; i++) expanded.add(groupId(destination.slice(0, i)));
  return { expanded, cursorId: sessionId(name) };
}

/**
 * The folds and cursor after the context at `from` became the one at `to`: the fold of `from` and of every
 * heading inside it is kept under its new path, every heading above `to` is unfolded, and the cursor is on `to`.
 */
export function afterContextMove(state: TreeState, from: readonly string[], to: readonly string[]): TreeState {
  const moved = groupId([...from]);
  const target = groupId([...to]);
  const expanded = new Set<string>();
  for (const id of state.expanded) {
    // The heading itself, or one inside it: its id goes on with a "/" after the moved one's.
    if (id === moved || id.startsWith(`${moved}/`)) expanded.add(target + id.slice(moved.length));
    else expanded.add(id);
  }
  for (let i = 1; i < to.length; i++) expanded.add(groupId(to.slice(0, i)));
  return { expanded, cursorId: target };
}
