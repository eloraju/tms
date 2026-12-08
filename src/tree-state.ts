import { ancestorsOf, groupIds, sessionId, type GroupNode } from "./tree";

/** The picker's tree-like views. A view added here gets its own fold state and cursor, which the list borrows from `contexts`. */
export const TREE_VIEWS = ["autoGroups", "contexts"] as const;
export type TreeView = (typeof TREE_VIEWS)[number];

/** Tree views that open with every group unfolded; the others unfold only the current session's branch. */
const OPENS_UNFOLDED: ReadonlySet<TreeView> = new Set(["contexts"]);

/** Fold state and cursor of one tree view. */
export interface TreeState {
  expanded: ReadonlySet<string>;
  cursorId: string;
}

export type Trees = Record<TreeView, TreeState>;

/** The tree a tree view draws, from whatever data and config the caller holds. */
export type BuildTree = (view: TreeView) => GroupNode;

/** One value per tree view. */
export function perTreeView<T>(fn: (view: TreeView) => T): Record<TreeView, T> {
  return Object.fromEntries(TREE_VIEWS.map((view) => [view, fn(view)])) as Record<TreeView, T>;
}

/**
 * The cursor starts on the current session. Only its branch starts unfolded, except in a view that
 * opens with every group unfolded.
 */
export function initialTrees(build: BuildTree, current: string | null): Trees {
  return perTreeView((view) => {
    const tree = build(view);
    const unfolded = OPENS_UNFOLDED.has(view) ? groupIds(tree) : current ? ancestorsOf(tree, current) : [];
    return {
      expanded: new Set(unfolded),
      cursorId: current ? sessionId(current) : (tree.children[0]?.id ?? ""),
    };
  });
}

/** Every tree view's cursor on a session, with its branch unfolded and the folds it had kept. */
export function focusTrees(trees: Trees, build: BuildTree, name: string): Trees {
  return perTreeView((view) => ({
    expanded: new Set([...trees[view].expanded, ...ancestorsOf(build(view), name)]),
    cursorId: sessionId(name),
  }));
}

/** A cursor on the renamed session follows it; the others stay. */
export function renameInTrees(trees: Trees, from: string, to: string): Trees {
  return perTreeView((view) => {
    const t = trees[view];
    return t.cursorId === sessionId(from) ? { ...t, cursorId: sessionId(to) } : t;
  });
}
