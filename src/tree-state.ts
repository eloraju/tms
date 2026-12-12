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
  return { expanded: unfoldedTo(state.expanded, destination), cursorId: sessionId(name) };
}

/**
 * The folds with every heading above `path` unfolded, and the cursor on the heading at `path`. Headings
 * that were unfolded stay unfolded; the heading itself is neither unfolded nor folded.
 */
export function afterContextEdit(state: TreeState, path: readonly string[]): TreeState {
  return { expanded: unfoldedTo(state.expanded, path.slice(0, -1)), cursorId: groupId([...path]) };
}

/** `expanded` with the heading at `path` and every heading above it added. */
function unfoldedTo(expanded: ReadonlySet<string>, path: readonly string[]): Set<string> {
  const unfolded = new Set(expanded);
  for (let i = 1; i <= path.length; i++) unfolded.add(groupId(path.slice(0, i)));
  return unfolded;
}

/**
 * The folds and the cursor after the context at `from` became `to`: every heading id at or inside `from`
 * is rewritten. A heading's id is made from its path and a context key cannot contain "/", so an id at or
 * inside `from` is `groupId(from)` or starts with it and a "/". Session ids are left alone.
 */
export function renameContextInTree(state: TreeState, from: readonly string[], to: readonly string[]): TreeState {
  const old = groupId([...from]);
  const now = groupId([...to]);
  const rewrite = (id: string) => (id === old || id.startsWith(`${old}/`) ? now + id.slice(old.length) : id);
  return { expanded: new Set([...state.expanded].map(rewrite)), cursorId: rewrite(state.cursorId) };
}

/**
 * The folds and cursor after the context at `from` became the one at `to`: the fold of `from` and of every
 * heading inside it is kept under its new path, every heading above `to` is unfolded, and the cursor is on `to`.
 */
export function afterContextMove(state: TreeState, from: readonly string[], to: readonly string[]): TreeState {
  return afterContextEdit(renameContextInTree(state, from, to), to);
}
