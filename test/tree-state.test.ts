import { describe, expect, test } from "bun:test";
import { buildTree, groupId, sessionId, type GroupedSession } from "../src/tree";
import { initialTree, renameInTree } from "../src/tree-state";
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
);

describe("tree state", () => {
  test("the tree opens with only the headings above the current session unfolded, and the cursor on it", () => {
    const state = initialTree(tree, "impl-quotas");
    expect([...state.expanded]).toEqual([
      groupId(["Atreides"]),
      groupId(["Atreides", "Arrakis"]),
      groupId(["Atreides", "Arrakis", "Spice quotas"]),
    ]);
    expect(state.cursorId).toBe(sessionId("impl-quotas"));
  });

  test("from a current session in no context, the tree opens with every heading folded and the cursor on it", () => {
    const state = initialTree(tree, "sun-eater-main");
    expect([...state.expanded]).toEqual([]);
    expect(state.cursorId).toBe(sessionId("sun-eater-main"));
  });

  test("with no current session, the tree opens with every heading folded and the cursor on the first row", () => {
    const state = initialTree(tree, null);
    expect([...state.expanded]).toEqual([]);
    expect(state.cursorId).toBe(groupId(["Atreides"]));
  });

  test("a cursor follows a renamed session, and a cursor elsewhere stays", () => {
    const state = initialTree(tree, "impl-quotas");
    const after = renameInTree(state, "impl-quotas", "impl-quotas-v2");
    expect(after.cursorId).toBe(sessionId("impl-quotas-v2"));
    expect(after.expanded).toBe(state.expanded);

    expect(renameInTree(state, "scratch", "scratch-v2")).toBe(state);
  });
});
