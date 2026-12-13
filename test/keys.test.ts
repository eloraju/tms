import { describe, expect, test } from "bun:test";
import { parseConfig } from "../src/config";
import { createKeymap, editLine, keyName } from "../src/ui/keys";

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
});

describe("the space key", () => {
  const SPACE = keyName({ name: "space", sequence: " ", ctrl: false, meta: false, shift: false });
  const parse = (config: unknown) => parseConfig(JSON.stringify(config), "/cfg.json");

  test('Scenario: A key written "space" is matched', () => {
    const { config, warning } = parse({ keys: { kill: ["space"] } });
    expect(warning).toBeNull();
    expect(createKeymap(config.keys)(SPACE)).toBe("kill");
  });

  test("Scenario: A literal space keeps working", () => {
    const { config, warning } = parse({ keys: { kill: [" "] } });
    expect(warning).toBeNull();
    expect(createKeymap(config.keys)(SPACE)).toBe("kill");
  });

  test("Scenario: A space is still typed into an input", () => {
    expect(editLine("impl", SPACE)).toBe("impl ");
  });
});
