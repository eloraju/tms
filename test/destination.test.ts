import { describe, expect, test } from "bun:test";
import {
  cursorIndex,
  destinationRows,
  destinationTitle,
  filterDestinations,
  meetingLine,
  meets,
  NO_CONTEXT_ID,
  startRow,
  withoutContext,
  type DestinationRow,
} from "../src/destination";
import { buildTree, groupId, scopeNode, type GroupedSession } from "../src/tree";
import { session } from "./fixtures";

const member = (name: string, group: string[]): GroupedSession => ({ ...session(name, 1), group });

/** "impl-quotas" under "Atreides / Arrakis", "feyd" under "Harkonnen" and "scratch" in no context. */
const whole = buildTree(
  [member("impl-quotas", ["Atreides", "Arrakis"]), member("feyd", ["Harkonnen"]), member("scratch", [])],
  { titles: new Map([["Atreides/Arrakis", "Spice operations"]]) },
);

describe('Scenario: The rows are every heading of the whole tree, with "no context" first', () => {
  const rows = destinationRows(whole, "no context");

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
    expect(destinationRows(buildTree([member("scratch", [])]), "no context").map((r) => r.id)).toEqual([NO_CONTEXT_ID]);
  });
});

describe("Scenario: The cursor starts on where the session is", () => {
  const rows = destinationRows(whole, "no context");

  test('the path "Atreides / Arrakis" gives the row of "Arrakis"', () => {
    expect(startRow(rows, ["Atreides", "Arrakis"])).toBe(groupId(["Atreides", "Arrakis"]));
    expect(startRow(rows, ["Harkonnen"])).toBe(groupId(["Harkonnen"]));
  });

  test('the empty path gives the row "no context"', () => {
    expect(startRow(rows, [])).toBe(NO_CONTEXT_ID);
  });
});

describe("cursorIndex", () => {
  const rows = destinationRows(whole, "no context");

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
  const { rows, first } = filterDestinations(deep, "arrakis", "no context");

  test('the rows are "Atreides", "Arrakis" and "Spice quotas"', () => {
    expect(rows.map((r) => [r.group!.name, r.depth])).toEqual([["Atreides", 0], ["Arrakis", 1], ["Spice quotas", 2]]);
  });

  test('first is the row of "Arrakis", not the heading kept above it', () => {
    expect(first).toBe(groupId(["Atreides", "Arrakis"]));
  });

  test("a kept row is the row the step has without a filter", () => {
    const all = destinationRows(deep, "no context");
    for (const row of rows) expect(row).toEqual(all.find((r) => r.id === row.id)!);
    expect(rows[1]!.group).toBe(scopeNode(deep, ["Atreides", "Arrakis"]));
  });

  test("an empty query gives every row and no first", () => {
    expect(filterDestinations(deep, "", "no context")).toEqual({ rows: destinationRows(deep, "no context"), first: undefined });
  });

  test("the query is matched with smart case, as in the contexts view", () => {
    expect(names(filterDestinations(deep, "Arrakis", "no context").rows)).toEqual(["Atreides", "Arrakis", "Spice quotas"]);
    expect(filterDestinations(deep, "ARRAKIS", "no context")).toEqual({ rows: [], first: undefined });
  });
});

describe("Scenario: A session's name keeps no context", () => {
  test('"impl" gives no rows and no first', () => {
    expect(filterDestinations(whole, "impl", "no context")).toEqual({ rows: [], first: undefined });
    expect(filterDestinations(whole, "feyd", "no context")).toEqual({ rows: [], first: undefined });
  });
});

describe('Scenario: A title matches, and so does "no context"', () => {
  test('"spice op" matches the title of "Arrakis"', () => {
    const { rows, first } = filterDestinations(whole, "spice op", "no context");
    expect(names(rows)).toEqual(["Atreides", "Arrakis"]);
    expect(first).toBe(groupId(["Atreides", "Arrakis"]));
  });

  test('"no con" keeps only "no context"', () => {
    const { rows, first } = filterDestinations(whole, "no con", "no context");
    expect(rows).toEqual([destinationRows(whole, "no context")[0]!]);
    expect(first).toBe(NO_CONTEXT_ID);
  });

  test('when "no context" and a heading both match, first is "no context", the first in display order', () => {
    const { rows, first } = filterDestinations(whole, "o", "no context");
    // "Arrakis" on its title, "Spice operations".
    expect(names(rows)).toEqual(["no context", "Atreides", "Arrakis", "Harkonnen"]);
    expect(first).toBe(NO_CONTEXT_ID);
  });
});

/** "Atreides / Arrakis / Spice quotas", "Atreides / Caladan" and "Fremen", each with one member. */
const dune = buildTree([
  member("impl-quotas", ["Atreides", "Arrakis", "Spice quotas"]),
  member("caladan-docs", ["Atreides", "Caladan"]),
  member("stilgar", ["Fremen"]),
]);

describe("Scenario: The rows leave out the moved context and what is inside it", () => {
  const moved = ["Atreides", "Arrakis"];
  const rows = destinationRows(withoutContext(dune, moved), "top level");

  test('the rows are "top level", "Atreides", "Caladan" one level in, and "Fremen"', () => {
    expect(rows.map((r) => [r.label ?? r.group!.name, r.depth])).toEqual([
      ["top level", 0],
      ["Atreides", 0],
      ["Caladan", 1],
      ["Fremen", 0],
    ]);
    expect(rows[0]).toEqual({ id: NO_CONTEXT_ID, depth: 0, label: "top level", group: null, path: [] });
  });

  test('the cursor starts on the row of "Atreides"', () => {
    expect(startRow(rows, moved.slice(0, -1))).toBe(groupId(["Atreides"]));
  });

  test("the filter works on the pruned tree too: nothing inside the moved context is found", () => {
    expect(filterDestinations(withoutContext(dune, moved), "quotas", "top level")).toEqual({ rows: [], first: undefined });
    expect(names(filterDestinations(withoutContext(dune, moved), "cal", "top level").rows)).toEqual(["Atreides", "Caladan"]);
  });

  test("the whole tree is left as it was", () => {
    expect(names(destinationRows(dune, "no context"))).toEqual(["no context", "Atreides", "Arrakis", "Spice quotas", "Caladan", "Fremen"]);
  });
});

describe('Scenario: A top-level context starts on "top level", and the filter finds that row', () => {
  const moved = ["Fremen"];
  const pruned = withoutContext(dune, moved);
  const rows = destinationRows(pruned, "top level");

  test('"Fremen" is not among the rows, and the cursor starts on "top level"', () => {
    expect(names(rows)).toEqual(["top level", "Atreides", "Arrakis", "Spice quotas", "Caladan"]);
    expect(startRow(rows, moved.slice(0, -1))).toBe(NO_CONTEXT_ID);
  });

  test('filtered with "top", the rows are only "top level"', () => {
    const { rows, first } = filterDestinations(pruned, "top", "top level");
    expect(names(rows)).toEqual(["top level"]);
    expect(first).toBe(NO_CONTEXT_ID);
  });

  test('"no con" finds nothing for a context', () => {
    expect(filterDestinations(pruned, "no con", "top level")).toEqual({ rows: [], first: undefined });
  });
});

describe("withoutContext", () => {
  test("a path that is no heading leaves the tree as it is", () => {
    expect(names(destinationRows(withoutContext(dune, ["Corrino"]), "top level"))).toEqual(
      names(destinationRows(dune, "top level")),
    );
  });
});

describe("Scenario: What is in the way is told apart", () => {
  // Sessions in "Atreides / Arrakis", "Fremen / Arrakis" and "Harkonnen"; the store also holds an
  // archived "Harkonnen / Arrakis" and an archived top-level "Arrakis".
  const tree = buildTree([
    member("impl-quotas", ["Atreides", "Arrakis"]),
    member("stilgar", ["Fremen", "Arrakis"]),
    member("feyd", ["Harkonnen"]),
  ]);
  const contexts = new Set([
    "Atreides",
    "Atreides/Arrakis",
    "Fremen",
    "Fremen/Arrakis",
    "Harkonnen",
    "Harkonnen/Arrakis",
    "Arrakis",
  ]);
  const moved = ["Atreides", "Arrakis"];

  test('it is "shown" for "Fremen"', () => {
    expect(meets(tree, contexts, moved, ["Fremen"])).toBe("shown");
  });

  test('it is "archived" for "Harkonnen" and for the top level', () => {
    expect(meets(tree, contexts, moved, ["Harkonnen"])).toBe("archived");
    expect(meets(tree, contexts, moved, [])).toBe("archived");
  });

  test('it is "free" for "Atreides", where the context is now', () => {
    expect(meets(tree, contexts, moved, ["Atreides"])).toBe("free");
  });

  test('it is "free" where no context has its context key, shown or archived', () => {
    expect(meets(tree, contexts, moved, ["Fremen", "Arrakis"])).toBe("free");
    expect(meets(tree, new Set(), moved, ["Harkonnen"])).toBe("free");
  });
});

describe("meetingLine", () => {
  const row = (path: string[], meets?: "free" | "shown" | "archived"): DestinationRow => ({
    id: groupId(path),
    depth: 0,
    label: null,
    group: null,
    path,
    meets,
  });
  const moved = ["Atreides", "Arrakis"];

  test("it names the context in the way, and why the move is refused or what it replaces", () => {
    expect(meetingLine(row(["Harkonnen"], "shown"), moved)).toBe('"Harkonnen / Arrakis" already exists');
    expect(meetingLine(row(["Fremen"], "archived"), moved)).toBe('replaces the archived context "Fremen / Arrakis"');
    expect(meetingLine(row([], "archived"), moved)).toBe('replaces the archived context "Arrakis"');
  });

  test("it is empty where nothing is in the way, for sessions, and with no row", () => {
    expect(meetingLine(row(["Atreides"], "free"), moved)).toBe("");
    expect(meetingLine(row(["Atreides"]), moved)).toBe("");
    expect(meetingLine(undefined, moved)).toBe("");
  });
});
