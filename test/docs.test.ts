import { describe, expect, test } from "bun:test";
import schema from "../schema/config.schema.json";

const readme = () => Bun.file(new URL("../README.md", import.meta.url)).text();

/** Every `description` in the schema, at any depth. */
function descriptions(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(descriptions);
  if (typeof node !== "object" || node === null) return [];
  return Object.entries(node).flatMap(([key, value]) =>
    key === "description" && typeof value === "string" ? [value] : descriptions(value),
  );
}

/** The README's section under `heading`, up to the next heading of the same or a higher level. */
async function section(heading: string): Promise<string> {
  const lines = (await readme()).split("\n");
  const start = lines.indexOf(heading);
  if (start < 0) throw new Error(`the README has no "${heading}"`);
  const level = heading.indexOf(" ");
  let fenced = false;
  const end = lines.findIndex((line, i) => {
    if (i <= start) return false;
    if (line.startsWith("```")) fenced = !fenced;
    return !fenced && /^#+ /.test(line) && line.indexOf(" ") <= level;
  });
  return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

const GONE = ["tree view", "treeView", "reposRoot", "skipDirs", "foldWorktrees", "inlineSingleSessionGroups"];

describe("Scenario: The README and the schema do not speak of the tree view", () => {
  test("none of the tree view's words are in the README or the schema's descriptions", async () => {
    const texts = { README: (await readme()).replace(/\s+/g, " "), schema: descriptions(schema).join("\n") };
    for (const [where, text] of Object.entries(texts)) {
      for (const word of GONE) expect({ where, word, found: text.includes(word) }).toEqual({ where, word, found: false });
    }
  });

  test("`tree` is not given as a name for `views`", async () => {
    const { views } = schema.properties;
    expect(schema.$defs.viewName.enum).not.toContain("tree");
    expect(views.default).not.toContain("tree");
    expect(views.description).not.toContain("`tree`");
    const viewsSection = await section("### Views");
    expect(viewsSection).not.toContain("`tree`");
    expect(viewsSection).not.toContain('"tree"');
    expect(await readme()).not.toMatch(/→ tree\b/);
  });
});

describe("Scenario: The documentation explains the contexts view on its own", () => {
  test("its section says how headings fold, with which keys, and how rows follow the sort", async () => {
    const text = (await section("### Contexts view")).replace(/\s+/g, " ");
    expect(text).not.toContain("tree");
    for (const key of ["`h`", "`l`", "`enter`", "`s`"]) expect({ key, said: text.includes(key) }).toEqual({ key, said: true });
    expect(text).toContain("Folding a heading hides the rows under it");
    expect(text).toContain("Rows follow the sort order");
  });
});

const AUTO_GROUPS_GONE = ["auto-groups", "autoGroups", "groupsView", "groups view"];

describe("Scenario: The README and the schema do not speak of auto-groups", () => {
  test("none of the auto-groups words are in the README or the schema's descriptions", async () => {
    const texts = { README: (await readme()).replace(/\s+/g, " "), schema: descriptions(schema).join("\n") };
    for (const [where, text] of Object.entries(texts)) {
      for (const word of AUTO_GROUPS_GONE) {
        const found = text.toLowerCase().includes(word.toLowerCase());
        expect({ where, word, found }).toEqual({ where, word, found: false });
      }
    }
  });

  test("`groups` is not given as a name for `views`", async () => {
    const { views } = schema.properties;
    expect(schema.$defs.viewName.enum).not.toContain("groups");
    expect(views.default).not.toContain("groups");
    expect(views.description).not.toContain("`groups`");
    const viewsSection = await section("### Views");
    expect(viewsSection).not.toContain("`groups`");
    expect(viewsSection).not.toContain('"groups"');
    expect(await readme()).not.toMatch(/→ groups\b/);
  });

  test("no description speaks of a view other than the list and the contexts view", () => {
    expect(schema.properties.keys.properties.back.description).toBe("Clears the search, or quits when there is none.");
    expect(descriptions(schema).join("\n")).not.toMatch(/any other view/i);
  });
});

describe("Scenario: The README and the schema do not speak of jump keys", () => {
  test('"jump key", "hotkey" and "(key)" are not in the README or the schema\'s descriptions', async () => {
    const texts = { README: (await readme()).replace(/\s+/g, " "), schema: descriptions(schema).join("\n") };
    for (const [where, text] of Object.entries(texts)) {
      for (const word of ["jump key", "hotkey", "(key)"]) {
        const found = text.toLowerCase().includes(word);
        expect({ where, word, found }).toEqual({ where, word, found: false });
      }
    }
  });

  test("the schema has no settings for jump keys", () => {
    expect(Object.keys(schema.properties)).not.toContain("hotkeys");
  });
});
