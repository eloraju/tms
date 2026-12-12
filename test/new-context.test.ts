import { describe, expect, test } from "bun:test";
import { contextsInside, placeLabel } from "../src/new-context";
import { buildTree, type GroupedSession } from "../src/tree";
import { session } from "./fixtures";

const member = (name: string, group: string[]): GroupedSession => ({ ...session(name, 1), group });

/** The headings "Atreides", "Atreides / Arrakis" and "Atreides / Caladan". */
const whole = buildTree([member("impl-quotas", ["Atreides", "Arrakis"]), member("leto", ["Atreides", "Caladan"]), member("scratch", [])]);
const contexts = new Set(["Atreides", "Atreides/Arrakis", "Atreides/Caladan", "Atreides/Giedi", "Atreides/Giedi/Barony"]);

describe("Scenario: What is beside a context, from the picker's own data", () => {
  test('for "Atreides": "Arrakis" and "Caladan" as not archived and "Giedi" as archived, and nothing else', () => {
    expect(contextsInside(whole, contexts, ["Atreides"]).toSorted((a, b) => a.contextKey.localeCompare(b.contextKey))).toEqual([
      { contextKey: "Arrakis", archived: false },
      { contextKey: "Caladan", archived: false },
      { contextKey: "Giedi", archived: true },
    ]);
  });
});

describe("contextsInside", () => {
  test("the top level holds the top-level contexts", () => {
    expect(contextsInside(whole, new Set([...contexts, "Harkonnen"]), [])).toEqual([
      { contextKey: "Atreides", archived: false },
      { contextKey: "Harkonnen", archived: true },
    ]);
  });

  test("inside an archived context, every context is archived", () => {
    expect(contextsInside(whole, contexts, ["Atreides", "Giedi"])).toEqual([{ contextKey: "Barony", archived: true }]);
  });

  test("a heading shown with no store behind it is still not archived", () => {
    expect(contextsInside(whole, new Set(), ["Atreides"])).toEqual([
      { contextKey: "Arrakis", archived: false },
      { contextKey: "Caladan", archived: false },
    ]);
  });
});

describe("placeLabel", () => {
  test("a place inside a context is named by its context keys", () => {
    expect(placeLabel(["Atreides", "Arrakis"])).toBe("new context in Atreides / Arrakis");
  });

  test("the empty path is the top level", () => {
    expect(placeLabel([])).toBe("new context at the top level");
  });
});
