import { ancestorsOf, groupIds, sessionId, type GroupNode } from "./tree";

/** Fold state and cursor of the contexts view. */
export interface TreeState {
  expanded: ReadonlySet<string>;
  cursorId: string;
}

/** Every heading unfolded, and the cursor on the current session, or on the first row when there is none. */
export function initialTree(tree: GroupNode, current: string | null): TreeState {
  return {
    expanded: new Set(groupIds(tree)),
    cursorId: current ? sessionId(current) : (tree.children[0]?.id ?? ""),
  };
}

/** The cursor on a session, with its branch unfolded and the folds it had kept. */
export function focusTree(state: TreeState, tree: GroupNode, name: string): TreeState {
  return {
    expanded: new Set([...state.expanded, ...ancestorsOf(tree, name)]),
    cursorId: sessionId(name),
  };
}

/** A cursor on the renamed session follows it; a cursor elsewhere stays. */
export function renameInTree(state: TreeState, from: string, to: string): TreeState {
  return state.cursorId === sessionId(from) ? { ...state, cursorId: sessionId(to) } : state;
}
