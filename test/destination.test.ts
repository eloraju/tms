import { describe, expect, test } from "bun:test";
import { cursorIndex, destinationRows, destinationTitle, filterDestinations, NO_CONTEXT_ID, startRow, type DestinationRow } from "../src/destination";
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
    expect(destinationTitle("impl-quotas", 1, 40)).toBe(" move impl-quotas to ");
  });

  test("short of columns, the name is cut and the words around it are kept", () => {
    expect(destinationTitle("impl-quotas", 1, 17)).toBe(" move impl-quo… to ");
    expect(destinationTitle("impl-quotas", 1, 19)).toBe(" move impl-quotas to ");
  });

  test("for more than one session, counts them and names none", () => {
    expect(destinationTitle("impl-quotas", 2, 40)).toBe(" move 2 sessions to ");
    expect(destinationTitle("impl-quotas", 3, 40)).toBe(" move 3 sessions to ");
  });
});

/** "Atreides / Arrakis / Spice quotas", "Atreides / Caladan" and "Harkonnen", each with one member. */
const deep = buildTree([
  member("impl-quotas", ["Atreides", "Arrakis", "Spice quotas"]),
  member("caladan-docs", ["Atreides", "Caladan"]),
  member("feyd", ["Harkonnen"]),
]);
const names = (rows: readonly DestinationRow[]) => rows.map((r) => r.label ?? r.group!.name);

describe("Scenario: A heading that matches is kept with what is above and inside it", () => {
  const { rows, first } = filterDestinations(deep, "arrakis");

  test('the rows are "Atreides", "Arrakis" and "Spice quotas"', () => {
    expect(rows.map((r) => [r.group!.name, r.depth])).toEqual([["Atreides", 0], ["Arrakis", 1], ["Spice quotas", 2]]);
  });

  test('first is the row of "Arrakis", not the heading kept above it', () => {
    expect(first).toBe(groupId(["Atreides", "Arrakis"]));
  });

  test("a kept row is the row the step has without a filter", () => {
    const all = destinationRows(deep);
    for (const row of rows) expect(row).toEqual(all.find((r) => r.id === row.id)!);
    expect(rows[1]!.group).toBe(scopeNode(deep, ["Atreides", "Arrakis"]));
  });

  test("an empty query gives every row and no first", () => {
    expect(filterDestinations(deep, "")).toEqual({ rows: destinationRows(deep), first: undefined });
  });

  test("the query is matched with smart case, as in the contexts view", () => {
    expect(names(filterDestinations(deep, "Arrakis").rows)).toEqual(["Atreides", "Arrakis", "Spice quotas"]);
    expect(filterDestinations(deep, "ARRAKIS")).toEqual({ rows: [], first: undefined });
  });
});

describe("Scenario: A session's name keeps no context", () => {
  test('"impl" gives no rows and no first', () => {
    expect(filterDestinations(whole, "impl")).toEqual({ rows: [], first: undefined });
    expect(filterDestinations(whole, "feyd")).toEqual({ rows: [], first: undefined });
  });
});

describe('Scenario: A title matches, and so does "no context"', () => {
  test('"spice op" matches the title of "Arrakis"', () => {
    const { rows, first } = filterDestinations(whole, "spice op");
    expect(names(rows)).toEqual(["Atreides", "Arrakis"]);
    expect(first).toBe(groupId(["Atreides", "Arrakis"]));
  });

  test('"no con" keeps only "no context"', () => {
    const { rows, first } = filterDestinations(whole, "no con");
    expect(rows).toEqual([destinationRows(whole)[0]!]);
    expect(first).toBe(NO_CONTEXT_ID);
  });

  test('when "no context" and a heading both match, first is "no context", the first in display order', () => {
    const { rows, first } = filterDestinations(whole, "o");
    // "Arrakis" on its title, "Spice operations".
    expect(names(rows)).toEqual(["no context", "Atreides", "Arrakis", "Harkonnen"]);
    expect(first).toBe(NO_CONTEXT_ID);
  });
});
