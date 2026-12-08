import { describe, expect, test } from "bun:test";
import { buildTree, groupId, sessionId, type GroupedSession } from "../src/tree";
import { focusTree, initialTree, renameInTree } from "../src/tree-state";
import { session } from "./fixtures";

const grouped = (name: string, group: string[], lastAttached: number): GroupedSession => ({
  ...session(name, lastAttached),
  group,
});

const tree = buildTree(
  [
    grouped("impl-quotas", ["Atreides", "Arrakis", "Spice quotas"], 500),
    grouped("review-quotas", ["Atreides", "Arrakis", "Spice quotas"], 400),
    grouped("caladan-docs", ["Atreides", "Caladan"], 300),
    grouped("sun-eater-main", [], 200),
    grouped("scratch", ["Scratchpad"], 100),
  ],
  "lastAttached",
  { looseSessionsLast: true },
);

const HEADINGS = [
  groupId(["Atreides"]),
  groupId(["Atreides", "Arrakis"]),
  groupId(["Atreides", "Arrakis", "Spice quotas"]),
  groupId(["Atreides", "Caladan"]),
  groupId(["Scratchpad"]),
];

describe("tree state", () => {
  test("the tree opens with every heading unfolded and the cursor on the current session", () => {
    const state = initialTree(tree, "scratch");
    expect([...state.expanded].sort()).toEqual([...HEADINGS].sort());
    expect(state.cursorId).toBe(sessionId("scratch"));
  });

  test("with no current session, the tree opens with every heading unfolded and the cursor on the first row", () => {
    const state = initialTree(tree, null);
    expect([...state.expanded].sort()).toEqual([...HEADINGS].sort());
    expect(state.cursorId).toBe(groupId(["Atreides"]));
  });

  test("focusing a session unfolds its branch and keeps the folds the tree had", () => {
    const unrelated = groupId(["Atreides", "Caladan"]);
    const before = { ...initialTree(tree, null), expanded: new Set([unrelated]) };

    const after = focusTree(before, tree, "impl-quotas");
    expect(after.cursorId).toBe(sessionId("impl-quotas"));
    expect([...after.expanded].sort()).toEqual(
      [
        unrelated,
        groupId(["Atreides"]),
        groupId(["Atreides", "Arrakis"]),
        groupId(["Atreides", "Arrakis", "Spice quotas"]),
      ].sort(),
    );
  });

  test("a cursor follows a renamed session, and a cursor elsewhere stays", () => {
    const state = initialTree(tree, "impl-quotas");
    const after = renameInTree(state, "impl-quotas", "impl-quotas-v2");
    expect(after.cursorId).toBe(sessionId("impl-quotas-v2"));
    expect(after.expanded).toBe(state.expanded);

    expect(renameInTree(state, "scratch", "scratch-v2")).toBe(state);
  });
});
