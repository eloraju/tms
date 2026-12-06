import { describe, expect, test } from "bun:test";
import { claimedKeys, createKeymap, editLine } from "../src/keys";

describe("createKeymap", () => {
  const resolve = createKeymap({ top: ["gg"], bottom: ["G"], down: ["j"], tree: ["ctrl+t"] });

  test("single keys", () => {
    expect(resolve("j")).toBe("down");
    expect(resolve("G")).toBe("bottom");
    expect(resolve("ctrl+t")).toBe("tree");
    expect(resolve("z")).toBeNull();
  });

  test("sequences wait for the next key", () => {
    expect(resolve("g")).toBeNull();
    expect(resolve("g")).toBe("top");
  });

  test("a broken sequence falls back to the last key", () => {
    expect(resolve("g")).toBeNull();
    expect(resolve("j")).toBe("down");
    expect(resolve("j")).toBe("down");
  });
});

test("editLine", () => {
  expect(editLine("ab", "c")).toBe("abc");
  expect(editLine("abc", "backspace")).toBe("ab");
  expect(editLine("foo bar", "ctrl+w")).toBe("foo ");
  expect(editLine("foo", "ctrl+u")).toBe("");
  expect(editLine("foo", "return")).toBeNull();
});

describe("named keys aren't sequences", () => {
  const resolve = createKeymap({ top: ["gg"], down: ["down"], back: ["escape"] });

  test("a letter that starts a named key isn't held as a pending sequence", () => {
    expect(resolve("d")).toBeNull();
    expect(resolve("g")).toBeNull();
    expect(resolve("g")).toBe("top");
  });

  test("claimedKeys has printed keys and sequence starts only", () => {
    expect([...claimedKeys({ a: ["gg", "j", "up", "ctrl+t", "escape"] })].sort()).toEqual(["g", "j"]);
  });
});
