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
  test("its section says how headings fold, with which keys, and that rows have one order", async () => {
    const text = (await section("### Contexts view")).replace(/\s+/g, " ");
    expect(text).not.toContain("tree");
    for (const key of ["`h`", "`l`", "`enter`"]) expect({ key, said: text.includes(key) }).toEqual({ key, said: true });
    expect(text).toContain("Folding a heading hides the rows under it");
    expect(text).toContain("The view has one order, alphabetical at every level");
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
    expect(schema.properties.keys.properties.back.description).toBe(
      "In the destination step it clears the step's filter, or goes back to the contexts view when there is none. Elsewhere it clears the selection first when there is one, then the search, or quits when there is neither.",
    );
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

const glossary = () => Bun.file(new URL("../GLOSSARY.md", import.meta.url)).text();

/** A text's sentences: each table row and paragraph on its own, cut after `.`, `;`, `!` or `?`. */
function sentences(text: string): string[] {
  return text
    .split(/\n(?=\|)|\n\s*\n/)
    .flatMap((block) => block.replace(/\s+/g, " ").split(/(?<=[.;!?])\s+/))
    .filter((sentence) => sentence.trim() !== "");
}

/** The README, the glossary and the schema's descriptions, by name. */
async function documentation(): Promise<Record<string, string>> {
  return { README: await readme(), GLOSSARY: await glossary(), schema: descriptions(schema).join("\n") };
}

describe("Scenario: The README and the schema do not use the old words", () => {
  test('"listView", "the list view", "list" as a JSON value and `list` as a name are not found', async () => {
    for (const [where, text] of Object.entries(await documentation())) {
      for (const word of ["listView", "the list view", '"list"', "`list`"]) {
        const found = text.replace(/\s+/g, " ").toLowerCase().includes(word.toLowerCase());
        expect({ where, word, found }).toEqual({ where, word, found: false });
      }
    }
  });

  test('"list view" is found only on the glossary\'s Avoid line of the sessions view', async () => {
    for (const [where, text] of Object.entries(await documentation())) {
      const found = sentences(text).filter((sentence) => /list\s+view/i.test(sentence));
      const allowed = where === "GLOSSARY" ? ["_Avoid_: list view, list, flat list"] : [];
      expect({ where, found }).toEqual({ where, found: allowed });
    }
  });

  test("no sentence says that the view key cycles views", async () => {
    for (const [where, text] of Object.entries(await documentation())) {
      const cycling = sentences(text).filter((s) => /cycl/i.test(s) && /view/i.test(s));
      expect({ where, cycling }).toEqual({ where, cycling: [] });
    }
  });

  test("the README speaks of the sessions view and its binding", async () => {
    const text = (await readme()).replace(/\s+/g, " ");
    expect(text).toContain("sessionsView");
    expect(text).toContain("sessions view");
  });

  test("the Views section says there are two views and the view key flips between them", async () => {
    const text = (await section("### Views")).replace(/\s+/g, " ");
    expect(text).toContain("The picker has two views");
    expect(text).toContain("The default is `contexts`, then `sessions`");
    expect(text).toContain("`ctrl+t` flips between the two");
  });
});

describe("Scenario: The glossary has the term and the word to avoid", () => {
  test('it has an entry "Sessions view" that lists "list view" as a word to avoid', async () => {
    const lines = (await glossary()).split("\n");
    const start = lines.indexOf("**Sessions view**:");
    expect(start).toBeGreaterThan(-1);
    const end = lines.findIndex((line, i) => i > start && line.trim() === "");
    const avoid = lines.slice(start, end).find((line) => line.startsWith("_Avoid_:"));
    expect(avoid?.split(/,\s*/).map((word) => word.replace("_Avoid_: ", ""))).toContain("list view");
  });
});

describe("Scenario: The examples in the README are valid configurations", () => {
  test('each JSON example that sets "views", "keys" or "sessions" parses with no warning', async () => {
    const blocks = [...(await readme()).matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]!);
    const examples = blocks.filter((block) => {
      const raw = JSON.parse(block) as Record<string, unknown>;
      return ["views", "keys", "sessions"].some((key) => key in raw);
    });
    const { parseConfig } = await import("../src/config");
    const settings = new Set(examples.flatMap((example) => Object.keys(JSON.parse(example))));
    expect([...settings].sort()).toEqual(expect.arrayContaining(["keys", "sessions", "views"]));
    for (const example of examples) {
      expect({ example, warning: parseConfig(example, "README.md").warning }).toEqual({ example, warning: null });
    }
  });
});
