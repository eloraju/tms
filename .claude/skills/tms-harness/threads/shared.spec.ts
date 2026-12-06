import { describe, expect, test } from "bun:test";
import { firstWord } from "./shared.ts";

describe("firstWord", () => {
  test("finds the words of more than one word", () => {
    expect(firstWord("Still disagree: no")).toBe("Still disagree:");
    expect(firstWord("For the developer: please rule")).toBe("For the developer:");
    expect(firstWord("  Fix forward: see the fixes scene")).toBe("Fix forward:");
  });

  test("is null without the colon or in another case", () => {
    expect(firstWord("Fix it later")).toBeNull();
    expect(firstWord("accepted: ok")).toBeNull();
    expect(firstWord("")).toBeNull();
  });
});
