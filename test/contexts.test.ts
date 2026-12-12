import { describe, expect, test } from "bun:test";
import {
  type ContextRow,
  contextPaths,
  contextTree,
  historyEntries,
  type HistoryEntry,
  type HistoryRow,
  type MemberRow,
  parseTitle,
  parseContextKey,
  parsePath,
  renderHistory,
  renderTree,
  withContexts,
} from "../src/contexts";
import { usage } from "../src/commands/context";
import type { SessionRow } from "../src/session-id";
import { oldWords } from "./helpers/old-words";

const context = (id: number, parentId: number | null, contextKey: string, title: string | null = null): ContextRow => ({
  id,
  parentId,
  contextKey,
  title,
});
const live = (...rows: [string, string][]) =>
  new Map<string, SessionRow>(rows.map(([tmsId, name], i) => [tmsId, { id: `$${i + 1}`, name, tmsId }]));

// Inserted out of order, so the ordering comes from the tree, not the rows.
const CONTEXTS = [
  context(1, null, "Atreides"),
  context(2, 1, "Caladan"),
  context(3, 1, "Arrakis"),
  context(4, 3, "Spice quotas", "Quota rules for the harvesters"),
];
const MEMBERS: MemberRow[] = [{ tmsId: "aaa", contextId: 4 }];

describe("Scenario: Nested contexts are listed as a tree", () => {
  const tree = contextTree(CONTEXTS, MEMBERS, live(["aaa", "impl-quotas"]));

  test("Arrakis comes before Caladan, each one level under Atreides, and the member sits one level under Spice quotas", () => {
    expect(renderTree(tree)).toBe(
      [
        "Atreides",
        "  Arrakis",
        "    Spice quotas — Quota rules for the harvesters",
        "      - impl-quotas",
        "  Caladan (archived)",
        "",
      ].join("\n"),
    );
  });

  test("Caladan is archived, and Atreides, Arrakis and Spice quotas are not", () => {
    const [atreides] = tree;
    const [arrakis, caladan] = atreides!.contexts;
    const [quotas] = arrakis!.contexts;
    expect(atreides!.archived).toBe(false);
    expect(arrakis!.archived).toBe(false);
    expect(quotas!.archived).toBe(false);
    expect(caladan!.archived).toBe(true);
  });

  test("each node carries its context key, path, title and members", () => {
    const quotas = tree[0]!.contexts[0]!.contexts[0]!;
    expect(quotas).toEqual({
      contextKey: "Spice quotas",
      path: ["Atreides", "Arrakis", "Spice quotas"],
      title: "Quota rules for the harvesters",
      archived: false,
      members: [{ id: "aaa", name: "impl-quotas" }],
      contexts: [],
    });
  });
});

describe("Scenario: The context tree names the two values", () => {
  // Given the rows of a context "Spice quotas" with the title "Quota rules for the harvesters" inside "Atreides"
  const rows = [context(1, null, "Atreides"), context(2, 1, "Spice quotas", "Quota rules for the harvesters")];
  // When the tree is built and printed as JSON
  const printed = JSON.parse(JSON.stringify(contextTree(rows, [], live()))) as Record<string, unknown>[];
  const all = (nodes: Record<string, unknown>[]): Record<string, unknown>[] =>
    nodes.flatMap((node) => [node, ...all(node.contexts as Record<string, unknown>[])]);

  test("each context has the fields contextKey, path, title, archived, members and contexts, in that order", () => {
    expect(all(printed)).toHaveLength(2);
    for (const node of all(printed)) {
      expect(Object.keys(node)).toEqual(["contextKey", "path", "title", "archived", "members", "contexts"]);
    }
    expect(all(printed).map((node) => [node.contextKey, node.title])).toEqual([
      ["Atreides", null],
      ["Spice quotas", "Quota rules for the harvesters"],
    ]);
  });

  test("no context has a field called name or description", () => {
    for (const node of all(printed)) {
      expect(node).not.toHaveProperty("name");
      expect(node).not.toHaveProperty("description");
    }
  });

  test("a context without a title has the title null", () => {
    expect(printed[0]).toHaveProperty("title", null);
  });
});

describe("contextTree", () => {
  test("a member whose session is gone is left out, and its context is archived", () => {
    const tree = contextTree(CONTEXTS, MEMBERS, live());
    expect(renderTree(tree)).toBe(
      [
        "Atreides (archived)",
        "  Arrakis (archived)",
        "    Spice quotas — Quota rules for the harvesters (archived)",
        "  Caladan (archived)",
        "",
      ].join("\n"),
    );
    expect(tree[0]!.contexts[0]!.contexts[0]!.members).toEqual([]);
  });

  test("members are ordered by their current name and come before the inner contexts", () => {
    const tree = contextTree(
      [context(1, null, "Arrakis"), context(2, 1, "Harvesters")],
      [
        { tmsId: "ccc", contextId: 1 },
        { tmsId: "aaa", contextId: 1 },
      ],
      live(["aaa", "review-quotas"], ["ccc", "impl-quotas"]),
    );
    expect(renderTree(tree)).toBe(
      ["Arrakis", "  - impl-quotas", "  - review-quotas", "  Harvesters (archived)", ""].join("\n"),
    );
  });

  test("context keys and members are ordered alphabetically, not with every capital first", () => {
    const tree = contextTree(
      [context(1, null, "Zeta"), context(2, null, "arrakis"), context(3, null, "Caladan")],
      [
        { tmsId: "bbb", contextId: 3 },
        { tmsId: "aaa", contextId: 3 },
      ],
      live(["aaa", "Review-quotas"], ["bbb", "impl-quotas"]),
    );
    expect(tree.map((node) => node.contextKey)).toEqual(["arrakis", "Caladan", "Zeta"]);
    expect(tree[1]!.members.map((member) => member.name)).toEqual(["impl-quotas", "Review-quotas"]);
  });

  test("context keys are compared exactly: two top-level contexts that differ in case are both kept", () => {
    const tree = contextTree([context(1, null, "arrakis"), context(2, null, "Arrakis")], [], live());
    expect(tree.map((node) => node.contextKey).sort()).toEqual(["Arrakis", "arrakis"]);
  });

  test("an empty store renders nothing", () => {
    expect(contextTree([], [], live())).toEqual([]);
    expect(renderTree([])).toBe("");
  });
});

describe("Scenario: A bad path is refused in terms of context keys", () => {
  test('"Atreides / / Arrakis" has an empty context key 2', () => {
    expect(parsePath("Atreides / / Arrakis")).toEqual({
      problem: 'invalid path "Atreides / / Arrakis": context key 2 is empty',
    });
  });

  test('"--top", an empty text and a control character in the first level each name the context key', () => {
    expect(parsePath("--top")).toEqual({ problem: 'invalid path "--top": context key 1 starts with "--"' });
    expect(parsePath("")).toEqual({ problem: 'invalid path "": no context keys' });
    expect(parsePath("Atre\u0007ides / Arrakis")).toEqual({
      problem: 'invalid path "Atre\\u{7}ides / Arrakis": context key 1 contains a control or invisible character',
    });
  });

  test("no refusal speaks of a name", () => {
    for (const text of ["Atreides / / Arrakis", "--top", "", "/", "Atre\u0007ides", "Atreides / Arra\u200bkis"]) {
      const parsed = parsePath(text);
      expect("problem" in parsed && parsed.problem).toMatch(/context key/);
      expect("problem" in parsed && parsed.problem).not.toMatch(/\bnames?\b/);
    }
  });
});

describe("parsePath", () => {
  test("splits on / and trims each context key, so spacing around / does not matter", () => {
    expect(parsePath("Atreides / Arrakis / Spice quotas")).toEqual({ contextKeys: ["Atreides", "Arrakis", "Spice quotas"] });
    expect(parsePath("Atreides/Arrakis/Spice quotas")).toEqual({ contextKeys: ["Atreides", "Arrakis", "Spice quotas"] });
    expect(parsePath("  Caladan  ")).toEqual({ contextKeys: ["Caladan"] });
  });

  test("spaces inside a context key are kept", () => {
    expect(parsePath("House  Atreides")).toEqual({ contextKeys: ["House  Atreides"] });
  });

  test('a context key that starts with "--" is a problem, so no context looks like a flag', () => {
    expect(parsePath("--top")).toEqual({ problem: 'invalid path "--top": context key 1 starts with "--"' });
    expect(parsePath("Atreides / --json")).toEqual({ problem: 'invalid path "Atreides / --json": context key 2 starts with "--"' });
    expect(parsePath("Atreides / -x / a--b")).toEqual({ contextKeys: ["Atreides", "-x", "a--b"] });
  });

  test("a path with an empty context key is a problem that says which one is empty", () => {
    for (const text of ["Atreides / / Spice quotas", "Atreides//Spice quotas", "/Atreides", "Atreides /", "Atreides / \t "]) {
      const parsed = parsePath(text);
      expect({ text, problem: "problem" in parsed && parsed.problem }).toEqual({
        text,
        problem: expect.stringMatching(/context key \d is empty$/),
      });
    }
    expect(parsePath("Atreides / / Spice quotas")).toEqual({
      problem: 'invalid path "Atreides / / Spice quotas": context key 2 is empty',
    });
  });

  test("a path with no context keys is a problem", () => {
    for (const text of ["", "   ", "/"]) expect("problem" in parsePath(text)).toBe(true);
    expect(parsePath("")).toEqual({ problem: 'invalid path "": no context keys' });
  });

  test("a context key with a control character is a problem", () => {
    const parsed = parsePath("Atreides / Spice\nquotas");
    expect(parsed).toEqual({
      problem: 'invalid path "Atreides / Spice\\u{a}quotas": context key 2 contains a control or invisible character',
    });
  });

  test("so is a C1 control, a separator, a direction mark or override, or a zero-width character", () => {
    const invisible = ["\u0085", "\u2028", "\u2029", "\u202e", "\u2067", "\u200b", "\u200e", "\u200f", "\u061c", "\ufeff"];
    for (const bad of invisible) {
      expect({ bad, refused: "problem" in parsePath(`Atreides / Spice${bad}quotas`) }).toEqual({ bad, refused: true });
    }
  });

  test("the message escapes what it refused, so it prints as one plain line", () => {
    const parsed = parsePath("Arra\u202ekis / \u200b");
    const problem = "problem" in parsed ? parsed.problem : "";
    expect(problem).toBe('invalid path "Arra\\u{202e}kis / \\u{200b}": context key 1 contains a control or invisible character');
    expect(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(problem)).toBe(false);
  });
});

describe("Scenario: One context key is parsed with the rules of a path's levels", () => {
  test("the text is trimmed, and spaces inside it are kept", () => {
    expect(parseContextKey(" Dune ")).toEqual({ contextKey: "Dune" });
    expect(parseContextKey("Spice  quotas")).toEqual({ contextKey: "Spice  quotas" });
    expect(parseContextKey("-x")).toEqual({ contextKey: "-x" });
    expect(parseContextKey("a--b")).toEqual({ contextKey: "a--b" });
  });

  test('an empty text, one with "/", one that starts with "--" and one with a control character are problems', () => {
    expect(parseContextKey("")).toEqual({ problem: 'invalid context key "": it is empty' });
    expect(parseContextKey(" \t ")).toEqual({ problem: 'invalid context key " \\u{9} ": it is empty' });
    expect(parseContextKey("A / B")).toEqual({ problem: 'invalid context key "A / B": it contains "/"' });
    expect(parseContextKey("/")).toEqual({ problem: 'invalid context key "/": it contains "/"' });
    expect(parseContextKey("--top")).toEqual({ problem: 'invalid context key "--top": it starts with "--"' });
    expect(parseContextKey(" --json")).toEqual({ problem: 'invalid context key " --json": it starts with "--"' });
    expect(parseContextKey("Du\nne")).toEqual({
      problem: 'invalid context key "Du\\u{a}ne": it contains a control or invisible character',
    });
  });

  test("so is a C1 control, a separator, a direction mark or override, or a zero-width character, and the message escapes it", () => {
    const invisible = ["\u0085", "\u2028", "\u2029", "\u202e", "\u2067", "\u200b", "\u200e", "\u200f", "\u061c", "\ufeff"];
    for (const bad of invisible) {
      const parsed = parseContextKey(`Du${bad}ne`);
      const problem = "problem" in parsed ? parsed.problem : "";
      expect({ bad, problem }).toEqual({ bad, problem: expect.stringMatching(/^invalid context key "Du\\u\{[0-9a-f]+\}ne": /) });
      expect(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(problem)).toBe(false);
    }
  });

  test("it refuses what parsePath refuses in a level, and accepts what it accepts", () => {
    for (const text of ["Dune", " Dune ", "", "  ", "--top", "-x", "Du\u200bne", "Spice quotas"]) {
      expect({ text, ok: "contextKey" in parseContextKey(text) }).toEqual({ text, ok: "contextKeys" in parsePath(text) });
    }
  });
});

describe("parseTitle", () => {
  test("trims the text", () => {
    expect(parseTitle("  Quota rules for the harvesters ")).toEqual({ title: "Quota rules for the harvesters" });
  });

  test("an empty or blank text is no title", () => {
    for (const text of ["", "   "]) expect(parseTitle(text)).toEqual({ title: null });
  });

  test("a text with a line break, another control character or an invisible one is a problem", () => {
    for (const bad of ["\n", "\r", "\t", "\u0085", "\u2028", "\u2029", "\u202e", "\u200f", "\u061c", "\u200b"]) {
      expect({ bad, parsed: parseTitle(`Quota rules${bad}for the harvesters`) }).toEqual({
        bad,
        parsed: { problem: "invalid title: it must be one line, with no control or invisible characters" },
      });
    }
  });
});

describe("Scenario: A member's path runs from the top-level context down", () => {
  const paths = contextPaths(CONTEXTS, MEMBERS);

  test("that session id has the path Atreides, Arrakis, Spice quotas", () => {
    expect(paths.pathOf.get("aaa")).toEqual(["Atreides", "Arrakis", "Spice quotas"]);
  });

  test("the title is held under Atreides/Arrakis/Spice quotas, and only contexts with one are held", () => {
    expect([...paths.titles]).toEqual([["Atreides/Arrakis/Spice quotas", "Quota rules for the harvesters"]]);
  });
});

describe("contextPaths", () => {
  test("a member of a top-level context has a path of one context key", () => {
    expect(contextPaths(CONTEXTS, [{ tmsId: "bbb", contextId: 1 }]).pathOf.get("bbb")).toEqual(["Atreides"]);
  });

  test("an id with no member row has no path, and a member row of a context that is not there is left out", () => {
    const paths = contextPaths(CONTEXTS, [{ tmsId: "ccc", contextId: 99 }]);
    expect(paths.pathOf.get("aaa")).toBeUndefined();
    expect(paths.pathOf.has("ccc")).toBe(false);
  });

  test("every context is held by its path, with members or not, and one whose parents loop is left out", () => {
    const rows = [context(1, null, "Atreides"), context(2, 1, "Arrakis"), context(3, 1, "Giedi"), context(4, 5, "Ix"), context(5, 4, "Richese")];
    expect(contextPaths(rows, [{ tmsId: "aaa", contextId: 2 }]).contexts).toEqual(new Set(["Atreides", "Atreides/Arrakis", "Atreides/Giedi"]));
  });

  test("titles are held for contexts with no members too", () => {
    const paths = contextPaths([context(1, null, "Atreides", "The great house"), context(2, 1, "Caladan", "Home")], []);
    expect(paths.titles).toEqual(
      new Map([
        ["Atreides", "The great house"],
        ["Atreides/Caladan", "Home"],
      ]),
    );
  });

  test("every context is held by its path, also one with no members", () => {
    const paths = contextPaths([context(1, null, "Atreides"), context(2, 1, "Caladan"), context(3, null, "Fremen")], [
      { tmsId: "aaa", contextId: 2 },
    ]);
    expect([...paths.contexts].toSorted()).toEqual(["Atreides", "Atreides/Caladan", "Fremen"]);
  });
});

describe("Scenario: Sessions that share an id are in no context", () => {
  const row = (id: string, name: string, tmsId: string): SessionRow => ({ id, name, tmsId });
  const sessions = [row("$1", "impl-quotas", "aaa"), row("$2", "impl-quotas-copy", "aaa"), row("$3", "scratch", "")];
  const paths = contextPaths(CONTEXTS, [{ tmsId: "aaa", contextId: 1 }]);

  test("all three sessions have an empty context path", () => {
    expect(withContexts(sessions, paths.pathOf).map((s) => s.context)).toEqual([[], [], []]);
  });
});

describe("withContexts", () => {
  test("a session whose id is a member gets its path, and one whose id is in no context gets none", () => {
    const sessions: SessionRow[] = [
      { id: "$1", name: "impl-quotas", tmsId: "aaa" },
      { id: "$2", name: "scratch", tmsId: "bbb" },
    ];
    expect(withContexts(sessions, contextPaths(CONTEXTS, MEMBERS).pathOf)).toEqual([
      { ...sessions[0]!, context: ["Atreides", "Arrakis", "Spice quotas"] },
      { ...sessions[1]!, context: [] },
    ]);
  });
});

describe("contextPaths with parents that loop", () => {
  test("a context whose parents loop has no path, and the others keep theirs", () => {
    const rows = [context(1, 2, "Ix"), context(2, 1, "Richese"), context(3, null, "Atreides")];
    const paths = contextPaths(rows, [
      { tmsId: "aaa", contextId: 1 },
      { tmsId: "bbb", contextId: 3 },
    ]);
    expect(paths.pathOf.has("aaa")).toBe(false);
    expect(paths.pathOf.get("bbb")).toEqual(["Atreides"]);
    expect([...paths.contexts]).toEqual(["Atreides"]);
  });
});

const AGENT_A = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const AGENT_B = "8d0f7780-8536-41ef-a55c-f18ad2a01bf8";
const AGENT_C = "9e1a8891-9647-42f0-b66d-a29be3b12c09";
const AGENT_D = "0f2b99a2-a758-4301-877e-b3acf4c23d1a";

const historyRow = (contextId: number, agentId: string, recordedAt: number, lastActive: number | null, fields: Partial<HistoryRow> = {}): HistoryRow => ({
  contextId,
  agentId,
  sessionName: "impl-quotas",
  directory: "/home/paul/sietch",
  configDir: "/home/paul/.claude",
  recordedAt,
  lastActive,
  ...fields,
});

// 1 Atreides, 2 Caladan, 3 Arrakis, 4 Spice quotas (CONTEXTS), plus Harkonnen and Scratch.
const HISTORY_CONTEXTS = [...CONTEXTS, context(5, null, "Harkonnen"), context(6, null, "Scratch")];

describe("Scenario: Entries are built for a path and the contexts inside it", () => {
  const rows = [
    historyRow(4, AGENT_A, 1000, 2000),
    historyRow(4, AGENT_B, 1100, 1500, { sessionName: "review-quotas" }),
    historyRow(2, AGENT_C, 1200, 1300, { sessionName: "impl-caladan", directory: "/home/paul/caladan" }),
    historyRow(5, AGENT_D, 1000, 1000, { sessionName: "feyd" }),
  ];
  const entries = historyEntries(HISTORY_CONTEXTS, rows, ["Atreides"]);

  test("they hold the agent sessions of the first two contexts, each with the full path of its context", () => {
    expect(entries).toEqual([
      {
        agentId: AGENT_A,
        directory: "/home/paul/sietch",
        configDir: "/home/paul/.claude",
        session: "impl-quotas",
        context: ["Atreides", "Arrakis", "Spice quotas"],
        pastContexts: [],
        lastActive: new Date(2000).toISOString(),
      },
      {
        agentId: AGENT_B,
        directory: "/home/paul/sietch",
        configDir: "/home/paul/.claude",
        session: "review-quotas",
        context: ["Atreides", "Arrakis", "Spice quotas"],
        pastContexts: [],
        lastActive: new Date(1500).toISOString(),
      },
      {
        agentId: AGENT_C,
        directory: "/home/paul/caladan",
        configDir: "/home/paul/.claude",
        session: "impl-caladan",
        context: ["Atreides", "Caladan"],
        pastContexts: [],
        lastActive: new Date(1300).toISOString(),
      },
    ]);
  });

  test('and none from "Harkonnen"', () => {
    expect(entries?.map((entry) => entry.agentId)).not.toContain(AGENT_D);
  });

  test("a path to an inner context gives only its own entries", () => {
    expect(historyEntries(HISTORY_CONTEXTS, rows, ["Atreides", "Caladan"])?.map((entry) => entry.agentId)).toEqual([AGENT_C]);
  });
});

describe('Scenario: Past contexts and "never" come from the rows', () => {
  // First recorded in Scratch, then brought along into Caladan and never active there.
  const rows = [historyRow(6, AGENT_A, 1000, 1500), historyRow(2, AGENT_A, 2000, null)];

  test('in "Atreides / Caladan" its entry names "Scratch" as a past context and has no last active time', () => {
    const [entry, ...rest] = historyEntries(HISTORY_CONTEXTS, rows, ["Atreides", "Caladan"]) ?? [];
    expect(rest).toEqual([]);
    expect(entry?.pastContexts).toEqual([["Scratch"]]);
    expect(entry?.lastActive).toBeNull();
  });

  test('in "Scratch" its entry names no past context', () => {
    const [entry, ...rest] = historyEntries(HISTORY_CONTEXTS, rows, ["Scratch"]) ?? [];
    expect(rest).toEqual([]);
    expect(entry?.pastContexts).toEqual([]);
    expect(entry?.lastActive).toBe(new Date(1500).toISOString());
  });
});

describe("historyEntries", () => {
  test("null for a path that does not exist, and an empty list for a context with no entries", () => {
    expect(historyEntries(HISTORY_CONTEXTS, [], ["Atreides", "Giedi Prime"])).toBeNull();
    expect(historyEntries(HISTORY_CONTEXTS, [], ["Arrakis"])).toBeNull();
    expect(historyEntries(HISTORY_CONTEXTS, [], ["Atreides"])).toEqual([]);
  });

  test("context keys match exactly, as the store matches them", () => {
    expect(historyEntries(HISTORY_CONTEXTS, [], ["atreides"])).toBeNull();
  });

  test("ordered by context path, then latest active first with never last, then by agent id", () => {
    const rows = [
      historyRow(2, AGENT_D, 1000, null),
      historyRow(2, AGENT_C, 1000, null),
      historyRow(2, AGENT_B, 1000, 3000),
      historyRow(2, AGENT_A, 1000, 2000),
      historyRow(1, AGENT_A, 500, 600),
      historyRow(4, AGENT_A, 700, 800),
    ];
    const entries = historyEntries(HISTORY_CONTEXTS, rows, ["Atreides"]) ?? [];
    expect(entries.map((entry) => [entry.context.join(" / "), entry.agentId])).toEqual([
      ["Atreides", AGENT_A],
      ["Atreides / Arrakis / Spice quotas", AGENT_A],
      ["Atreides / Caladan", AGENT_B],
      ["Atreides / Caladan", AGENT_A],
      ["Atreides / Caladan", AGENT_D],
      ["Atreides / Caladan", AGENT_C],
    ]);
  });

  test("an agent session in two contexts inside the path is listed once for each, with the earlier one as past", () => {
    const rows = [historyRow(4, AGENT_A, 1000, 1500), historyRow(2, AGENT_A, 2000, 2500)];
    const entries = historyEntries(HISTORY_CONTEXTS, rows, ["Atreides"]) ?? [];
    expect(entries.map((entry) => [entry.context, entry.pastContexts])).toEqual([
      [["Atreides", "Arrakis", "Spice quotas"], []],
      [["Atreides", "Caladan"], [["Atreides", "Arrakis", "Spice quotas"]]],
    ]);
  });

  test("past contexts recorded at the same time are ordered by path", () => {
    const rows = [historyRow(4, AGENT_A, 3000, null), historyRow(6, AGENT_A, 1000, 1100), historyRow(5, AGENT_A, 1000, 1100)];
    const [entry] = historyEntries(HISTORY_CONTEXTS, rows, ["Atreides"]) ?? [];
    expect(entry?.pastContexts).toEqual([["Harkonnen"], ["Scratch"]]);
  });

  test("past contexts are oldest first, and name contexts outside the listed path", () => {
    const rows = [historyRow(4, AGENT_A, 3000, null), historyRow(5, AGENT_A, 2000, 2100), historyRow(6, AGENT_A, 1000, 1100)];
    const [entry] = historyEntries(HISTORY_CONTEXTS, rows, ["Atreides"]) ?? [];
    expect(entry?.pastContexts).toEqual([["Scratch"], ["Harkonnen"]]);
  });

  test("rows of contexts whose parents loop, or that are missing, are left out", () => {
    const looping = [...HISTORY_CONTEXTS, context(7, 8, "Ix"), context(8, 7, "Tleilax")];
    const rows = [historyRow(7, AGENT_A, 500, 600), historyRow(99, AGENT_A, 700, 800), historyRow(1, AGENT_A, 1000, 1100)];
    const entries = historyEntries(looping, rows, ["Atreides"]) ?? [];
    expect(entries.map((entry) => [entry.context, entry.pastContexts])).toEqual([[["Atreides"], []]]);
  });
});

describe("renderHistory", () => {
  const entry = (fields: Partial<HistoryEntry>): HistoryEntry => ({
    agentId: AGENT_A,
    directory: "/home/paul/sietch",
    configDir: "/home/paul/.claude",
    session: "impl-quotas",
    context: ["Atreides", "Caladan"],
    pastContexts: [],
    lastActive: null,
    ...fields,
  });
  const show = (path: string) => path.replace("/home/paul", "~");

  test("entries under their context's path, every field on the line, past contexts under it", () => {
    const active = new Date(2026, 10, 30, 9, 5).toISOString();
    const text = renderHistory(
      [
        entry({ context: ["Atreides"], lastActive: active }),
        entry({ agentId: AGENT_B, pastContexts: [["Scratch"], ["Atreides", "Arrakis"]] }),
        entry({ agentId: AGENT_C, directory: "", configDir: "" }),
      ],
      show,
    );
    expect(text).toBe(
      [
        "Atreides",
        `  ${AGENT_A}  impl-quotas  ~/sietch  ~/.claude  2026-11-30 09:05`,
        "Atreides / Caladan",
        `  ${AGENT_B}  impl-quotas  ~/sietch  ~/.claude  never`,
        "    earlier in: Scratch; Atreides / Arrakis",
        `  ${AGENT_C}  impl-quotas  -  -  never`,
        "",
      ].join("\n"),
    );
  });

  test("nothing for no entries", () => {
    expect(renderHistory([], show)).toBe("");
  });

  test("an empty session name is shown as -, and unprintable characters are escaped", () => {
    const text = renderHistory([entry({ session: "", directory: "/tmp/x\n  fake", configDir: "/tmp/\u001b[2J" })], show);
    expect(text).toBe(["Atreides / Caladan", `  ${AGENT_A}  -  /tmp/x\\u{a}  fake  /tmp/\\u{1b}[2J  never`, ""].join("\n"));
  });
});

/** The README's section under `heading`, up to the next heading of the same or a higher level. */
async function readmeSection(heading: string): Promise<string> {
  const lines = (await Bun.file(new URL("../README.md", import.meta.url)).text()).split("\n");
  const start = lines.indexOf(heading);
  if (start < 0) throw new Error(`the README has no "${heading}"`);
  const level = heading.indexOf(" ");
  // A line such as "# adopt the session" inside a code block is a comment, not a heading.
  let fenced = false;
  const end = lines.findIndex((line, i) => {
    if (i <= start) return false;
    if (line.startsWith("```")) fenced = !fenced;
    return !fenced && /^#+ /.test(line) && line.indexOf(" ") <= level;
  });
  return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

describe("the guard on the old words", () => {
  test("it finds a name and a description, in any form and across a line break", () => {
    expect(oldWords("A context is a named heading.")).toHaveLength(1);
    expect(oldWords("A path is names separated by `/`.")).toHaveLength(1);
    expect(oldWords("with its\ndescription after the\nname")).toHaveLength(1);
    expect(oldWords("tms context describe")).toHaveLength(1);
    expect(oldWords("the session's context name")).toHaveLength(1);
  });

  test("it lets a session keep its name, and a renamed session pass", () => {
    expect(
      oldWords(
        "adopt [--session <name>]\n\nas `- <session name>`\n\nthe session's\nname, a session name, the session's current name, the session's id and name\n\na renamed session\n\nSession names are trimmed.",
      ),
    ).toEqual([]);
  });
});

describe("Scenario: The help of the context commands uses the new words", () => {
  test('it says "context key" and "title"', () => {
    expect(usage).toContain("context key");
    expect(usage).toContain("title");
  });

  test('it does not say "description", and says "name" only for a session', () => {
    expect(usage).toContain("--session <name>");
    expect(oldWords(usage)).toEqual([]);
  });
});

describe("readmeSection", () => {
  test("the Contexts section runs past its code blocks to the next section, and holds its own subsections", async () => {
    const section = await readmeSection("## Contexts");
    expect(section).toContain("### Context history");
    expect(section).toContain("### Clearing");
    expect(section).toContain("--unused-days <n>`, with or without a path");
    expect(section).not.toContain("## Agent state");
  });
});

describe("Scenario: The README uses the new words for a context", () => {
  test("a context's handle is its context key and its one line its title", async () => {
    for (const heading of ["## Contexts", "### Contexts view"]) {
      const section = (await readmeSection(heading)).replace(/\s+/g, " ");
      expect({ heading, says: section.includes("context key") }).toEqual({ heading, says: true });
      expect({ heading, says: section.includes("title") }).toEqual({ heading, says: true });
    }
  });

  test('"name" and "description" are not used for a context', async () => {
    expect(oldWords(await readmeSection("## Contexts"))).toEqual([]);
    expect(oldWords(await readmeSection("### Contexts view"))).toEqual([]);
  });
});
