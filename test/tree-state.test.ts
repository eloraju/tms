import { describe, expect, test } from "bun:test";
import { buildTree, groupId, sessionId, type GroupedSession, type GroupNode } from "../src/tree";
import { focusTrees, initialTrees, renameInTrees, TREE_VIEWS, type TreeView } from "../src/tree-state";
import { session } from "./fixtures";

const grouped = (name: string, group: string[], lastAttached: number): GroupedSession => ({
  ...session(name, lastAttached),
  group,
});

// Each tree view groups the same sessions its own way, as the folder tree and the groups view do.
const LAYOUTS: Record<TreeView, GroupedSession[]> = {
  tree: [
    grouped("impl-quotas", ["atreides", "arrakis", "spice-quotas"], 500),
    grouped("review-quotas", ["atreides", "arrakis", "spice-quotas"], 400),
    grouped("caladan-docs", ["atreides", "caladan"], 300),
    grouped("sun-eater-main", ["sun-eater"], 200),
    grouped("scratch", ["scratchpad", "misc"], 100),
  ],
  autoGroups: [
    grouped("impl-quotas", ["impl"], 500),
    grouped("review-quotas", ["review"], 400),
    grouped("caladan-docs", ["other"], 300),
    grouped("sun-eater-main", ["other"], 200),
    grouped("scratch", ["other"], 100),
  ],
  contexts: [
    grouped("impl-quotas", ["Atreides", "Arrakis", "Spice quotas"], 500),
    grouped("review-quotas", ["Atreides", "Arrakis", "Spice quotas"], 400),
    grouped("caladan-docs", ["Atreides", "Caladan"], 300),
    grouped("sun-eater-main", [], 200),
    grouped("scratch", ["Scratchpad"], 100),
  ],
};

const trees: Record<TreeView, GroupNode> = {
  tree: buildTree(LAYOUTS.tree, "lastAttached", { inlineSingleSessionGroups: false }),
  autoGroups: buildTree(LAYOUTS.autoGroups, "lastAttached", { inlineSingleSessionGroups: false }),
  contexts: buildTree(LAYOUTS.contexts, "lastAttached", { inlineSingleSessionGroups: false, looseSessionsLast: true }),
};
const build = (view: TreeView) => trees[view];

const ABOVE: Record<TreeView, Record<string, string[]>> = {
  tree: {
    "impl-quotas": [groupId(["atreides"]), groupId(["atreides", "arrakis"]), groupId(["atreides", "arrakis", "spice-quotas"])],
    scratch: [groupId(["scratchpad"]), groupId(["scratchpad", "misc"])],
  },
  autoGroups: {
    "impl-quotas": [groupId(["impl"])],
    scratch: [groupId(["other"])],
  },
  contexts: {
    "impl-quotas": [groupId(["Atreides"]), groupId(["Atreides", "Arrakis"]), groupId(["Atreides", "Arrakis", "Spice quotas"])],
    scratch: [groupId(["Scratchpad"])],
  },
};

const CONTEXT_GROUPS = [
  groupId(["Atreides"]),
  groupId(["Atreides", "Arrakis"]),
  groupId(["Atreides", "Arrakis", "Spice quotas"]),
  groupId(["Atreides", "Caladan"]),
  groupId(["Scratchpad"]),
];

/** The tree views that open with only the current session's branch unfolded. */
const FOLDED_VIEWS = TREE_VIEWS.filter((view) => view !== "contexts");

describe("tree state", () => {
  test("the tree views but contexts open with the current session's branch unfolded", () => {
    const state = initialTrees(build, "impl-quotas");
    for (const view of FOLDED_VIEWS) {
      expect([...state[view].expanded].sort()).toEqual([...ABOVE[view]["impl-quotas"]!].sort());
      expect(state[view].cursorId).toBe(sessionId("impl-quotas"));
    }
  });

  test("the contexts view opens with every group unfolded, and the tree view does not", () => {
    for (const current of ["impl-quotas", null]) {
      const state = initialTrees(build, current);
      expect([...state.contexts.expanded].sort()).toEqual([...CONTEXT_GROUPS].sort());
      expect(state.tree.expanded.size).toBe(current ? 3 : 0);
    }
    expect(initialTrees(build, "scratch").contexts.cursorId).toBe(sessionId("scratch"));
    expect(initialTrees(build, null).contexts.cursorId).toBe(groupId(["Atreides"]));
  });

  test("with no current session, the tree views but contexts open folded on their first row", () => {
    const state = initialTrees(build, null);
    for (const view of FOLDED_VIEWS) {
      expect(state[view].expanded.size).toBe(0);
      expect(state[view].cursorId).toBe(trees[view].children[0]!.id);
    }
  });

  test("focusing a session keeps the folds each tree view had", () => {
    const unrelated: Record<TreeView, string> = {
      tree: groupId(["sun-eater"]),
      autoGroups: groupId(["review"]),
      contexts: groupId(["Atreides", "Caladan"]),
    };
    const before = initialTrees(build, null);
    for (const view of TREE_VIEWS) before[view] = { ...before[view], expanded: new Set([unrelated[view]]) };

    const after = focusTrees(before, build, "scratch");
    for (const view of TREE_VIEWS) {
      expect(after[view].cursorId).toBe(sessionId("scratch"));
      for (const id of ABOVE[view].scratch!) expect(after[view].expanded.has(id)).toBe(true);
      expect(after[view].expanded.has(unrelated[view])).toBe(true);
      expect(after[view].expanded.size).toBe(ABOVE[view].scratch!.length + 1);
    }
  });

  test("a cursor follows a renamed session, and a cursor elsewhere stays", () => {
    const state = initialTrees(build, "impl-quotas");
    state.autoGroups = { ...state.autoGroups, cursorId: groupId(["review"]) };

    const after = renameInTrees(state, "impl-quotas", "impl-quotas-v2");
    expect(after.tree.cursorId).toBe(sessionId("impl-quotas-v2"));
    expect(after.tree.expanded).toBe(state.tree.expanded);
    expect(after.autoGroups).toBe(state.autoGroups);
  });
});
