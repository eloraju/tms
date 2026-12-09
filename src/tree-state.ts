import { ancestorIds, sessionId, type GroupNode } from "./tree";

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
  const above = id === null ? [] : ancestorIds(scope, id);
  const inside = id !== null && (above.length > 0 || scope.children.some((node) => node.id === id));
  return inside
    ? { expanded: new Set(above), cursorId: id }
    : { expanded: new Set(), cursorId: scope.children[0]?.id ?? "" };
}

/** A cursor on the renamed session follows it; a cursor elsewhere stays. */
export function renameInTree(state: TreeState, from: string, to: string): TreeState {
  return state.cursorId === sessionId(from) ? { ...state, cursorId: sessionId(to) } : state;
}
