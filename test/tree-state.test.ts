import { describe, expect, test } from "bun:test";
import { buildTree, groupId, scopeNode, sessionId, type GroupedSession } from "../src/ui/tree";
import { afterContextEdit, afterContextMove, afterMove, initialTree, renameContextInTree, renameInTree } from "../src/ui/tree-state";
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
    grouped("atreides-main", ["Atreides"], 250),
    grouped("feyd-plans", ["Harkonnen", "Giedi Prime"], 150),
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

  test("Scenario: Folds on opening inside the scope", () => {
    const state = initialTree(scopeNode(tree, ["Atreides"]), "impl-quotas");
    expect([...state.expanded]).toEqual([
      groupId(["Atreides", "Arrakis"]),
      groupId(["Atreides", "Arrakis", "Spice quotas"]),
    ]);
    expect(state.cursorId).toBe(sessionId("impl-quotas"));
  });

  test("a current session that is the scope's own: nothing unfolded, the cursor on it", () => {
    const state = initialTree(scopeNode(tree, ["Atreides"]), "atreides-main");
    expect([...state.expanded]).toEqual([]);
    expect(state.cursorId).toBe(sessionId("atreides-main"));
  });

  test("Scenario: Folds on opening outside the scope", () => {
    const state = initialTree(scopeNode(tree, ["Atreides"]), "feyd-plans");
    expect([...state.expanded]).toEqual([]);
    // The first row of "Atreides": its own session, before the contexts inside it.
    expect(state.cursorId).toBe(sessionId("atreides-main"));
  });

  test("narrowed, a current session in no context or none at all: nothing unfolded, the cursor on the scope's first row", () => {
    const arrakis = scopeNode(tree, ["Atreides", "Arrakis"]);
    for (const current of ["sun-eater-main", null]) {
      const state = initialTree(arrakis, current);
      expect([...state.expanded]).toEqual([]);
      expect(state.cursorId).toBe(groupId(["Atreides", "Arrakis", "Spice quotas"]));
    }
  });

  test("a cursor follows a renamed session, and a cursor elsewhere stays", () => {
    const state = initialTree(tree, "impl-quotas");
    const after = renameInTree(state, "impl-quotas", "impl-quotas-v2");
    expect(after.cursorId).toBe(sessionId("impl-quotas-v2"));
    expect(after.expanded).toBe(state.expanded);

    expect(renameInTree(state, "scratch", "scratch-v2")).toBe(state);
  });

  test("Scenario: The way to the destination is unfolded and the cursor is on the session", () => {
    const state = { expanded: new Set([groupId(["Atreides"])]), cursorId: sessionId("impl-quotas") };
    const after = afterMove(state, ["Harkonnen", "Giedi"], "impl-quotas");
    expect([...after.expanded]).toEqual([groupId(["Atreides"]), groupId(["Harkonnen"]), groupId(["Harkonnen", "Giedi"])]);
    expect(after.cursorId).toBe(sessionId("impl-quotas"));
    // The state given is left as it was.
    expect([...state.expanded]).toEqual([groupId(["Atreides"])]);
  });

  test("a move to no context unfolds nothing, and the cursor goes to the session from wherever it was", () => {
    const state = { expanded: new Set([groupId(["Atreides"])]), cursorId: groupId(["Atreides"]) };
    const after = afterMove(state, [], "scratch");
    expect([...after.expanded]).toEqual([groupId(["Atreides"])]);
    expect(after.cursorId).toBe(sessionId("scratch"));
  });

  test("Scenario: The way to the heading is unfolded and the cursor is on it", () => {
    const state = { expanded: new Set([groupId(["Harkonnen"])]), cursorId: sessionId("impl-quotas") };
    const after = afterContextEdit(state, ["Atreides", "Dune", "Sietch"]);
    expect(new Set(after.expanded)).toEqual(
      new Set([groupId(["Harkonnen"]), groupId(["Atreides"]), groupId(["Atreides", "Dune"])]),
    );
    expect(after.expanded.has(groupId(["Atreides", "Dune", "Sietch"]))).toBe(false);
    expect(after.cursorId).toBe(groupId(["Atreides", "Dune", "Sietch"]));
    // The state given is left as it was.
    expect([...state.expanded]).toEqual([groupId(["Harkonnen"])]);
  });

  test("an edited heading that was unfolded stays unfolded", () => {
    const state = { expanded: new Set([groupId(["Atreides"]), groupId(["Atreides", "Dune"])]), cursorId: sessionId("impl-quotas") };
    const after = afterContextEdit(state, ["Atreides", "Dune"]);
    expect(new Set(after.expanded)).toEqual(new Set([groupId(["Atreides"]), groupId(["Atreides", "Dune"])]));
    expect(after.cursorId).toBe(groupId(["Atreides", "Dune"]));
  });

  test("Scenario: Folds and cursor follow a renamed context", () => {
    const from = ["Atreides", "Arrakis"];
    const to = ["Atreides", "Dune"];
    const unfolded = [["Atreides"], ["Atreides", "Arrakis"], ["Atreides", "Arrakis", "Sietch"], ["Harkonnen"]];
    const state = { expanded: new Set(unfolded.map(groupId)), cursorId: groupId(from) };
    const after = renameContextInTree(state, from, to);
    expect(new Set(after.expanded)).toEqual(
      new Set([groupId(["Atreides"]), groupId(to), groupId([...to, "Sietch"]), groupId(["Harkonnen"])]),
    );
    expect(after.cursorId).toBe(groupId(to));

    const onSession = { ...state, cursorId: sessionId("impl-quotas") };
    expect(renameContextInTree(onSession, from, to).cursorId).toBe(sessionId("impl-quotas"));
  });

  test("a heading whose context key only begins like the renamed one is left alone", () => {
    const state = { expanded: new Set([groupId(["Atreides", "Arrakis Prime"])]), cursorId: groupId(["Atreides", "Arrakis Prime"]) };
    const after = renameContextInTree(state, ["Atreides", "Arrakis"], ["Atreides", "Dune"]);
    expect([...after.expanded]).toEqual([groupId(["Atreides", "Arrakis Prime"])]);
    expect(after.cursorId).toBe(groupId(["Atreides", "Arrakis Prime"]));
  });

  test("Scenario: The folds follow the moved context", () => {
    const state = {
      expanded: new Set([groupId(["Atreides"]), groupId(["Atreides", "Arrakis"])]),
      cursorId: groupId(["Atreides", "Arrakis"]),
    };
    // "Spice quotas" inside "Arrakis" and "Fremen" are folded: they are not in the set.
    const after = afterContextMove(state, ["Atreides", "Arrakis"], ["Fremen", "Arrakis"]);
    expect(after.expanded.has(groupId(["Fremen"]))).toBe(true);
    expect(after.expanded.has(groupId(["Fremen", "Arrakis"]))).toBe(true);
    expect(after.expanded.has(groupId(["Fremen", "Arrakis", "Spice quotas"]))).toBe(false);
    expect(after.expanded.has(groupId(["Atreides"]))).toBe(true);
    expect(after.cursorId).toBe(groupId(["Fremen", "Arrakis"]));
    // The paths the move left behind are no longer unfolded, and the state given is left as it was.
    expect(after.expanded.has(groupId(["Atreides", "Arrakis"]))).toBe(false);
    expect([...state.expanded]).toEqual([groupId(["Atreides"]), groupId(["Atreides", "Arrakis"])]);
  });

  test("an unfolded context inside the moved one stays unfolded, a folded moved context stays folded", () => {
    const state = {
      expanded: new Set([groupId(["Atreides"]), groupId(["Atreides", "Arrakis", "Spice quotas"])]),
      cursorId: sessionId("scratch"),
    };
    const after = afterContextMove(state, ["Atreides", "Arrakis"], ["Arrakis"]);
    expect([...after.expanded].sort()).toEqual([groupId(["Arrakis", "Spice quotas"]), groupId(["Atreides"])].sort());
    expect(after.cursorId).toBe(groupId(["Arrakis"]));
  });

  test("a context whose key starts like the moved one's keeps its fold", () => {
    const state = { expanded: new Set([groupId(["Arrakis"]), groupId(["Arrakis Prime"])]), cursorId: "" };
    const after = afterContextMove(state, ["Arrakis"], ["Fremen", "Arrakis"]);
    expect([...after.expanded].sort()).toEqual([groupId(["Arrakis Prime"]), groupId(["Fremen"]), groupId(["Fremen", "Arrakis"])].sort());
  });
});
