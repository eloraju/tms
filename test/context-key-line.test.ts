import { describe, expect, test } from "bun:test";
import { keyLine } from "../src/context-key-line";
import { parseContextKey } from "../src/contexts";

const parent = ["Atreides"];
const beside = [
  { contextKey: "Arrakis", archived: false },
  { contextKey: "Caladan", archived: false },
  { contextKey: "Giedi", archived: true },
];
const line = (value: string, own: string | null = "Arrakis") => keyLine(value, parent, own, beside);

describe("Scenario: The line for a typed context key", () => {
  test('"", " Arrakis " and "Dune" are each "none"', () => {
    expect(["", " Arrakis ", "Dune"].map((value) => line(value))).toEqual([{ kind: "none" }, { kind: "none" }, { kind: "none" }]);
  });

  test('"A / B" is "invalid", with the problem parseContextKey gives', () => {
    const parsed = parseContextKey("A / B");
    expect("problem" in parsed).toBe(true);
    expect(line("A / B")).toEqual({ kind: "invalid", text: (parsed as { problem: string }).problem });
  });

  test('"Caladan", "Giedi" and "caladan" are "taken", "replaces" and "none"', () => {
    expect(line("Caladan")).toEqual({ kind: "taken", text: '"Atreides / Caladan" already exists' });
    expect(line("Giedi")).toEqual({ kind: "replaces", text: "replaces an archived context" });
    expect(line("caladan")).toEqual({ kind: "none" });
  });
});

describe("keyLine", () => {
  test("only blanks are none, not invalid", () => {
    expect(line("   ")).toEqual({ kind: "none" });
  });

  test("a context key typed with spaces around it is matched trimmed", () => {
    expect(line("  Caladan ")).toEqual({ kind: "taken", text: '"Atreides / Caladan" already exists' });
  });

  test("for a context that is new, its own context key is not left out", () => {
    expect(keyLine("Arrakis", parent, null, beside)).toEqual({ kind: "taken", text: '"Atreides / Arrakis" already exists' });
  });

  test("at the top level the path is the context key alone", () => {
    expect(keyLine("Harkonnen", [], "Atreides", [{ contextKey: "Harkonnen", archived: false }])).toEqual({
      kind: "taken",
      text: '"Harkonnen" already exists',
    });
  });
});
