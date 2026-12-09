import { ancestorsOf, sessionId, type GroupNode } from "./tree";

/** Fold state and cursor of the contexts view. */
export interface TreeState {
  expanded: ReadonlySet<string>;
  cursorId: string;
}

/**
 * Only the headings above the current session unfolded, and the cursor on it; with no current
 * session, every heading folded and the cursor on the first row.
 */
export function initialTree(tree: GroupNode, current: string | null): TreeState {
  return {
    expanded: new Set(current ? ancestorsOf(tree, current) : []),
    cursorId: current ? sessionId(current) : (tree.children[0]?.id ?? ""),
  };
}

/** A cursor on the renamed session follows it; a cursor elsewhere stays. */
export function renameInTree(state: TreeState, from: string, to: string): TreeState {
  return state.cursorId === sessionId(from) ? { ...state, cursorId: sessionId(to) } : state;
}
