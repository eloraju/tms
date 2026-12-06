import { describe, expect, test } from "bun:test";
import {
  keyOf,
  optionName,
  parseShowOptions,
  showOptionsBlocks,
  unquoteOptionValue,
  validateKey,
  validateValue,
} from "../src/meta";
import { formatLines, parse } from "../src/commands/meta";

describe("keys", () => {
  test("lowercase snake_case starting with a letter", () => {
    for (const key of ["ticket", "pr_number", "house2", "a", "x".repeat(64)]) expect(validateKey(key)).toBeNull();
    for (const key of ["", "Ticket", "2nd", "pr-number", "pr number", "_x", "ü", "x".repeat(65)]) {
      expect(validateKey(key)).toContain("invalid key");
    }
  });

  test("option names carry the prefix", () => {
    expect(optionName("ticket")).toBe("@tms_meta_ticket");
    expect(keyOf("@tms_meta_ticket")).toBe("ticket");
    expect(keyOf("@tms_meta_Bad-Key")).toBeNull();
    expect(keyOf("@tms_meta_")).toBeNull();
    expect(keyOf("@git_info")).toBeNull();
    expect(keyOf("status-left")).toBeNull();
  });
});

describe("values", () => {
  test("single line, non-empty", () => {
    expect(validateValue("0388")).toBeNull();
    expect(validateValue("harkonnen of giedi prime")).toBeNull();
    expect(validateValue("Ärger ∑")).toBeNull();
    expect(validateValue("")).toContain("empty");
    expect(validateValue("a\nb")).toContain("control");
    expect(validateValue("a\tb")).toContain("control");
  });
});

/** Every form observed from tmux 3.7b `show-options`. */
describe("unquoteOptionValue", () => {
  const cases: [string, string][] = [
    ["0388", "0388"],
    ["''", ""],
    ['"harkonnen of giedi prime"', "harkonnen of giedi prime"],
    ['"a#b"', "a#b"],
    ['"a\\$b"', "a$b"],
    ['"it\'s"', "it's"],
    ['"say \\"hi\\""', 'say "hi"'],
    ['"it\'s \\"x\\""', 'it\'s "x"'],
    ["a\\\\b", "a\\b"],
    ["\\#", "#"],
    ["\\~", "~"],
    ['"\\~/x y"', "~/x y"],
    ['"Ärger ünd ∑"', "Ärger ünd ∑"],
    ['"a;b"', "a;b"],
    ['"100%"', "100%"],
    ['"{x}"', "{x}"],
    ['" x"', " x"],
    ["'a\"b'", 'a"b'],
    ["'a\"b\\\\c'", 'a"b\\c'],
    ["a\\tb", "a\tb"],
    ["a\\nb", "a\nb"],
    ["a\\001b", "a\x01b"],
  ];
  for (const [quoted, value] of cases) {
    test(quoted, () => expect(unquoteOptionValue(quoted)).toBe(value));
  }
});

describe("parseShowOptions", () => {
  test("keeps metadata options, ignores the rest", () => {
    const out = [
      "@git_info \" main\"",
      "@tms_meta_ticket 0388",
      "@tms_meta_house \"harkonnen of giedi prime\"",
      "@tms_meta_Bad 1",
      "status-left \"#S\"",
      "",
    ].join("\n");
    expect(parseShowOptions(out)).toEqual({ ticket: "0388", house: "harkonnen of giedi prime" });
  });

  test("nothing set", () => {
    expect(parseShowOptions("")).toEqual({});
  });
});

describe("showOptionsBlocks", () => {
  test("one block per session, in order, empty blocks included", () => {
    const out = "@tms_meta_ticket 0388\n\n\n@tms_meta_pr 412\n@tms_meta_ticket 0412\n\n";
    expect(showOptionsBlocks(out, 3)).toEqual(["@tms_meta_ticket 0388", "", "@tms_meta_pr 412\n@tms_meta_ticket 0412"]);
  });

  test("missing blocks are empty", () => {
    expect(showOptionsBlocks("", 2)).toEqual(["", ""]);
  });
});

describe("meta arguments", () => {
  test("--session in either form, --json and --all anywhere", () => {
    expect(parse(["set", "ticket", "0388", "--session", "loot"])).toEqual({
      session: "loot",
      json: false,
      all: false,
      rest: ["set", "ticket", "0388"],
    });
    expect(parse(["--json", "list", "--all", "--session=loot"])).toEqual({
      session: "loot",
      json: true,
      all: true,
      rest: ["list"],
    });
  });

  test("an empty --session falls back to the caller's session", () => {
    expect(parse(["list", "--session="])).toEqual({ json: false, all: false, rest: ["list"] });
  });
});

test("formatLines sorts keys", () => {
  expect(formatLines({ ticket: "0388", house: "harkonnen of giedi prime" })).toEqual([
    "house=harkonnen of giedi prime",
    "ticket=0388",
  ]);
});
