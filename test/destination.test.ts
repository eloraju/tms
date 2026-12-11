import { describe, expect, test } from "bun:test";
import { cursorIndex, destinationRows, destinationTitle, NO_CONTEXT_ID, startRow } from "../src/destination";
import { buildTree, groupId, scopeNode, type GroupedSession } from "../src/tree";
import { session } from "./fixtures";

const member = (name: string, group: string[]): GroupedSession => ({ ...session(name, 1), group });

/** "impl-quotas" under "Atreides / Arrakis", "feyd" under "Harkonnen" and "scratch" in no context. */
const whole = buildTree(
  [member("impl-quotas", ["Atreides", "Arrakis"]), member("feyd", ["Harkonnen"]), member("scratch", [])],
  { titles: new Map([["Atreides/Arrakis", "Spice operations"]]) },
);

describe('Scenario: The rows are every heading of the whole tree, with "no context" first', () => {
  const rows = destinationRows(whole);

  test('the rows are "no context", "Atreides", "Arrakis" one level in, and "Harkonnen"', () => {
    expect(rows.map((r) => [r.label ?? r.group!.name, r.depth])).toEqual([
      ["no context", 0],
      ["Atreides", 0],
      ["Arrakis", 1],
      ["Harkonnen", 0],
    ]);
    expect(rows.map((r) => r.path)).toEqual([[], ["Atreides"], ["Atreides", "Arrakis"], ["Harkonnen"]]);
  });

  test("no row is a session", () => {
    expect(rows[0]).toEqual({ id: NO_CONTEXT_ID, depth: 0, label: "no context", group: null, path: [] });
    for (const row of rows.slice(1)) {
      expect(row.label).toBeNull();
      expect(row.group!.kind).toBe("group");
      expect(row.id).toBe(groupId(row.group!.path));
    }
    expect(rows.map((r) => r.id)).not.toContain("session:scratch");
  });

  test("a heading keeps the title, count and state its node has", () => {
    const arrakis = rows.find((r) => r.id === groupId(["Atreides", "Arrakis"]))!;
    expect(arrakis.group).toBe(scopeNode(whole, ["Atreides", "Arrakis"]));
    expect(arrakis.group!.title).toBe("Spice operations");
    expect(arrakis.group!.count).toBe(1);
  });

  test('a tree with no context has the one row "no context"', () => {
    expect(destinationRows(buildTree([member("scratch", [])])).map((r) => r.id)).toEqual([NO_CONTEXT_ID]);
  });
});

describe("Scenario: The cursor starts on where the session is", () => {
  const rows = destinationRows(whole);

  test('the path "Atreides / Arrakis" gives the row of "Arrakis"', () => {
    expect(startRow(rows, ["Atreides", "Arrakis"])).toBe(groupId(["Atreides", "Arrakis"]));
    expect(startRow(rows, ["Harkonnen"])).toBe(groupId(["Harkonnen"]));
  });

  test('the empty path gives the row "no context"', () => {
    expect(startRow(rows, [])).toBe(NO_CONTEXT_ID);
  });
});

describe("cursorIndex", () => {
  const rows = destinationRows(whole);

  test("the row of the cursor, when it is among the rows", () => {
    expect(cursorIndex(rows, groupId(["Harkonnen"]), ["Atreides", "Arrakis"])).toBe(3);
    expect(cursorIndex(rows, NO_CONTEXT_ID, ["Atreides", "Arrakis"])).toBe(0);
  });

  test("a row that has gone puts the cursor back on where the session is, not on \"no context\"", () => {
    expect(cursorIndex(rows, groupId(["Corrino"]), ["Atreides", "Arrakis"])).toBe(2);
    expect(cursorIndex(rows, groupId(["Corrino"]), [])).toBe(0);
  });
});

describe("destinationTitle", () => {
  test("names the session between a space on each side", () => {
    expect(destinationTitle("impl-quotas", 40)).toBe(" move impl-quotas to ");
  });

  test("short of columns, the name is cut and the words around it are kept", () => {
    expect(destinationTitle("impl-quotas", 17)).toBe(" move impl-quo… to ");
    expect(destinationTitle("impl-quotas", 19)).toBe(" move impl-quotas to ");
  });
});
