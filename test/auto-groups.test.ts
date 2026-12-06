import { describe, expect, test } from "bun:test";
import { autoGrouped, groupName, OTHER_GROUP, prefixOf } from "../src/auto-groups";
import { buildTree, visibleRows, type Row } from "../src/tree";
import { session } from "./fixtures";

const prefixes = ["feat-", "review-", "plan-", "feat-ui-"];

describe("prefixOf", () => {
  test("matches a listed prefix at the start of the name", () => {
    expect(prefixOf("feat-dauntless-jump-plot", prefixes)).toBe("feat-");
    expect(prefixOf("review-eisenhorn-xenos-casefile", prefixes)).toBe("review-");
  });

  test("needs the whole prefix, at the start, and something after it", () => {
    expect(prefixOf("feature-gom-jabbar", prefixes)).toBeNull();
    expect(prefixOf("feat", prefixes)).toBeNull();
    expect(prefixOf("feat-", prefixes)).toBeNull();
    expect(prefixOf("lost-feat-geary", prefixes)).toBeNull();
  });

  test("the longest matching prefix wins", () => {
    expect(prefixOf("feat-ui-mordecai-shop", prefixes)).toBe("feat-ui-");
    expect(prefixOf("feat-uiprax-sling", prefixes)).toBe("feat-");
  });

  test("a prefix can end in anything", () => {
    expect(prefixOf("feat/sun-eater", ["feat/"])).toBe("feat/");
    expect(prefixOf("feat-sun-eater", ["feat/"])).toBeNull();
  });

  test("no prefixes, no matches", () => {
    expect(prefixOf("feat-dauntless-jump-plot", [])).toBeNull();
  });
});

describe("groupName", () => {
  test("drops trailing punctuation", () => {
    expect(groupName("feat-")).toBe("feat");
    expect(groupName("feat/")).toBe("feat");
    expect(groupName("feat-ui-")).toBe("feat-ui");
    expect(groupName("feat")).toBe("feat");
  });

  test("keeps a prefix that is all punctuation", () => {
    expect(groupName("--")).toBe("--");
  });
});

describe("autoGrouped", () => {
  test("puts a session under its prefix and leaves the prefix off the label", () => {
    const s = autoGrouped(session("feat-dauntless-jump-plot", 1), prefixes);
    expect(s.group).toEqual(["feat"]);
    expect(s.label).toBe("dauntless-jump-plot");
    expect(s.name).toBe("feat-dauntless-jump-plot");
  });

  test("a session without a listed prefix goes under other, with its name as is", () => {
    const s = autoGrouped(session("dotfiles", 1), prefixes);
    expect(s.group).toEqual([OTHER_GROUP]);
    expect(s.label).toBeUndefined();
  });
});

describe("auto-groups tree", () => {
  const sessions = [
    session("feat-spice-harvester-routing", 900),
    session("feat-princess-donut-loot-box", 300),
    session("review-institute-passage-rites", 700),
    session("plan-cielcin-treaty", 100),
    session("dotfiles", 800),
  ].map((s) => autoGrouped(s, prefixes));

  const render = (rows: Row[], expanded: Set<string>) =>
    rows.map(({ node, depth }) => {
      const indent = "  ".repeat(depth);
      if (node.kind === "session") return `${indent}  ${node.session.label ?? node.session.name}`;
      return `${indent}${expanded.has(node.id) ? "▾" : "▸"} ${node.name}${expanded.has(node.id) ? "" : ` (${node.count})`}`;
    });

  test("one level of prefix groups, other among them, single-session groups kept", () => {
    const tree = buildTree(sessions, "lastAttached", { inlineSingleSessionGroups: false });
    const expanded = new Set(tree.children.map((c) => c.id));
    expect(render(visibleRows(tree, expanded), expanded)).toEqual([
      "▾ feat",
      "    spice-harvester-routing",
      "    princess-donut-loot-box",
      "▾ other",
      "    dotfiles",
      "▾ review",
      "    institute-passage-rites",
      "▾ plan",
      "    cielcin-treaty",
    ]);
  });
});
