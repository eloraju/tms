import { describe, expect, test } from "bun:test";
import { ancestorsOf, buildTree, compareNames, filterInScope, filterTree, firstSession, groupId, groupIds, leavesScope, renamedPath, resolveScope, scopeNode, sessionAt, visibleRows, type GroupedSession, type GroupNode, type Row } from "../src/ui/tree";
import { session } from "./fixtures";

const DEV = ["atreides", "atreides-development-environment"];
const NEXT = [...DEV, "atreides-next"];

/** The heading each session sits under; `dotfiles` sits at the top level. */
const GROUPS: Record<string, string[]> = {
  "atreides-development-environment": DEV,
  main: NEXT,
  "chore-0412-stillsuit-recycler-cleanup": NEXT,
  "review-0388-crawl-floor-three-loot": NEXT,
  "review-design-system-8-house-mars-sigils": DEV,
  dotfiles: [],
  "sun-eater-main": ["sun-eater"],
};

function grouped(name: string, lastAttached: number, waiting = false): GroupedSession {
  const s = session(name, lastAttached, { agent: waiting ? { state: "waiting", since: 0, tasks: null } : null });
  return { ...s, group: GROUPS[name]! };
}

const sessions = [
  grouped("atreides-development-environment", 900),
  grouped("main", 1000),
  grouped("chore-0412-stillsuit-recycler-cleanup", 100),
  grouped("review-0388-crawl-floor-three-loot", 700, true),
  grouped("review-design-system-8-house-mars-sigils", 300),
  grouped("dotfiles", 800),
  grouped("sun-eater-main", 500),
];

/** Renders rows like the picker does, minus colours. */
function render(rows: Row[], expanded: Set<string>): string[] {
  return rows.map(({ node, depth }) => {
    const indent = "  ".repeat(depth);
    if (node.kind === "session") return `${indent}  ${node.session.name}${node.session.agent?.state === "waiting" ? " !" : ""}`;
    const open = expanded.has(node.id);
    const count = open ? "" : ` (${node.count})`;
    const waiting = !open && node.agent?.state === "waiting" ? " !" : "";
    return `${indent}${open ? "▾" : "▸"} ${node.name}${count}${waiting}`;
  });
}

describe("tree", () => {
  const tree = buildTree(sessions);

  test("all collapsed: groups by name, then the sessions in no group, with counts", () => {
    const expanded = new Set<string>();
    expect(render(visibleRows(tree, expanded), expanded)).toEqual([
      "▸ atreides (5) !",
      "▸ sun-eater (1)",
      "  dotfiles",
    ]);
  });

  test("initial expansion opens only the current session's branch", () => {
    const expanded = new Set(ancestorsOf(tree, "main"));
    expect([...expanded]).toEqual([groupId(["atreides"]), groupId(DEV), groupId(NEXT)]);
    expect(render(visibleRows(tree, expanded), expanded)).toEqual([
      "▾ atreides",
      "  ▾ atreides-development-environment",
      "      atreides-development-environment",
      "      review-design-system-8-house-mars-sigils",
      "    ▾ atreides-next",
      "        chore-0412-stillsuit-recycler-cleanup",
      "        main",
      "        review-0388-crawl-floor-three-loot !",
      "▸ sun-eater (1)",
      "  dotfiles",
    ]);
  });

  test("collapsed group rolls up a waiting agent; expanded one leaves it to its sessions", () => {
    const expanded = new Set([groupId(["atreides"])]);
    expect(render(visibleRows(tree, expanded), expanded)).toEqual([
      "▾ atreides",
      "  ▸ atreides-development-environment (5) !",
      "▸ sun-eater (1)",
      "  dotfiles",
    ]);
  });

  test("rows know their parent group", () => {
    const rows = visibleRows(tree, new Set(ancestorsOf(tree, "sun-eater-main")));
    const sunEater = rows.find((r) => r.node.id === "session:sun-eater-main")!;
    expect(sunEater.parent).toBe(groupId(["sun-eater"]));
    expect(sunEater.depth).toBe(1);
    expect(rows.at(-1)!.parent).toBeNull();
  });

  test("expanded state of hidden groups is kept", () => {
    const expanded = new Set([groupId(DEV)]);
    expect(render(visibleRows(tree, expanded), expanded)).toEqual(["▸ atreides (5) !", "▸ sun-eater (1)", "  dotfiles"]);
  });

  test("groups carry their most urgent agent", () => {
    const withAgents = buildTree(
      [
        { ...grouped("main", 1000), agent: { state: "running", since: 1, tasks: null } },
        { ...grouped("chore-0412-stillsuit-recycler-cleanup", 100), agent: { state: "waiting", since: 5, tasks: null } },
        { ...grouped("dotfiles", 800), agent: { state: "done", since: 1, tasks: null } },
      ],
    );
    const atreides = withAgents.children.find((n) => n.id === groupId(["atreides"]));
    expect(atreides?.kind === "group" && atreides.agent?.state).toBe("waiting");
  });

  test("groups add up their sessions' task counts", () => {
    const withTasks = buildTree(
      [
        { ...grouped("main", 1000), agent: { state: "running", since: 1, tasks: { ready: 1, total: 3 } } },
        { ...grouped("chore-0412-stillsuit-recycler-cleanup", 100), agent: { state: "running", since: 2, tasks: { ready: 0, total: 2 } } },
        { ...grouped("dotfiles", 800), agent: { state: "done", since: 1, tasks: null } },
      ],
    );
    const atreides = withTasks.children.find((n) => n.id === groupId(["atreides"]));
    expect(atreides?.kind === "group" && atreides.agent?.tasks).toEqual({ ready: 1, total: 5 });
  });

  test("firstSession follows display order, through nested groups", () => {
    const group = (path: string[], root = tree) => {
      const found = (function find(g: typeof root): typeof root | undefined {
        for (const n of g.children) {
          if (n.kind !== "group") continue;
          if (n.id === groupId(path)) return n;
          const deeper = find(n);
          if (deeper) return deeper;
        }
      })(root);
      if (!found) throw new Error(`no group ${path.join("/")}`);
      return found;
    };
    // atreides holds only a group, so its first session is that group's first (sessions come first).
    expect(firstSession(group(["atreides"]))?.name).toBe("atreides-development-environment");
    expect(firstSession(group(NEXT))?.name).toBe("chore-0412-stillsuit-recycler-cleanup");
    expect(firstSession(group(["sun-eater"]))?.name).toBe("sun-eater-main");
  });

  test("firstSession of an empty group is undefined", () => {
    expect(firstSession(buildTree([]))).toBeUndefined();
  });

  test("sessionAt a session row is its session; at a group row, the group's first session", () => {
    const rows = visibleRows(tree, new Set());
    const sessionRow = rows.find((r) => r.node.kind === "session" && r.node.session.name === "dotfiles");
    const groupRow = rows.find((r) => r.node.id === groupId(["atreides"]));
    expect(sessionAt(sessionRow)?.name).toBe("dotfiles");
    expect(sessionAt(groupRow)?.name).toBe("atreides-development-environment");
    expect(sessionAt(undefined)).toBeUndefined();
  });

  test("ancestorsOf an unknown session is empty", () => {
    expect(ancestorsOf(tree, "nope")).toEqual([]);
  });
});

describe("contexts tree options", () => {
  const ctx = (name: string, group: string[], lastAttached: number): GroupedSession => ({
    ...session(name, lastAttached),
    group,
  });
  const contextSessions = [ctx("scratch", [], 900), ctx("impl-quotas", ["Atreides", "Arrakis"], 100)];

  test("sessions in no context come after the groups at the root", () => {
    const tree = buildTree(contextSessions);
    expect(tree.children.map((c) => c.id)).toEqual([groupId(["Atreides"]), "session:scratch"]);
    const atreides = tree.children[0] as GroupNode;
    expect(atreides.children.map((c) => c.id)).toEqual([groupId(["Atreides", "Arrakis"])]);
    const arrakis = atreides.children[0] as GroupNode;
    expect(arrakis.children.map((c) => c.id)).toEqual(["session:impl-quotas"]);
  });

  test("inside a group, sessions still come before inner groups", () => {
    const tree = buildTree(
      [ctx("inner", ["Atreides", "Arrakis"], 900), ctx("outer", ["Atreides"], 100)],
    );
    const atreides = tree.children[0] as GroupNode;
    expect(atreides.children.map((c) => c.id)).toEqual(["session:outer", groupId(["Atreides", "Arrakis"])]);
  });

  test("a group carries the title held under its path", () => {
    const tree = buildTree(contextSessions, {
      titles: new Map([["Atreides/Arrakis", "Spice harvesting quotas"]]),
    });
    const atreides = tree.children[0] as GroupNode;
    const arrakis = atreides.children[0] as GroupNode;
    expect(arrakis.title).toBe("Spice harvesting quotas");
    expect(atreides.title).toBeUndefined();
  });
});

describe("scope", () => {
  const ctx = (name: string, group: string[]): GroupedSession => ({ ...session(name, 100), group });
  const tree = buildTree([
    ctx("stillsuit", ["Atreides"]),
    ctx("quotas", ["Atreides", "Arrakis"]),
    ctx("harvesters", ["Atreides", "Arrakis"]),
    ctx("quota-rules", ["Atreides", "Arrakis", "Spice quotas"]),
    ctx("sardaukar", ["Atreides", "Caladan"]),
    ctx("baron", ["Harkonnen"]),
    ctx("scratch", []),
  ]);
  const ARRAKIS = ["Atreides", "Arrakis"];
  const QUOTAS = groupId([...ARRAKIS, "Spice quotas"]);
  const names = (rows: Row[]) => rows.map(({ node, depth }) => `${depth} ${node.kind === "session" ? node.session.name : node.name}`);

  test("Scenario: The rows of a scope", () => {
    const node = scopeNode(tree, ARRAKIS);
    expect(names(visibleRows(node, new Set()))).toEqual(["0 harvesters", "0 quotas", "0 Spice quotas"]);
    expect(names(visibleRows(node, new Set([QUOTAS])))).toEqual([
      "0 harvesters",
      "0 quotas",
      "0 Spice quotas",
      "1 quota-rules",
    ]);
    // Unfolding headings outside the scope adds nothing.
    expect(names(visibleRows(node, new Set([groupId(["Atreides"]), groupId(["Harkonnen"]), QUOTAS])))).toEqual([
      "0 harvesters",
      "0 quotas",
      "0 Spice quotas",
      "1 quota-rules",
    ]);
  });

  test("the rows of a scope have no parent at depth 0, and ids of the whole tree", () => {
    const rows = visibleRows(scopeNode(tree, ARRAKIS), new Set([QUOTAS]));
    expect(rows.map((r) => r.parent)).toEqual([null, null, null, QUOTAS]);
    expect(rows.map((r) => r.node.id)).toEqual(["session:harvesters", "session:quotas", QUOTAS, "session:quota-rules"]);
  });

  test("the empty scope is the root", () => {
    expect(scopeNode(tree, [])).toBe(tree);
    expect(resolveScope(tree, [])).toEqual([]);
  });

  test("a group knows its path", () => {
    expect(scopeNode(tree, [...ARRAKIS, "Spice quotas"]).path).toEqual([...ARRAKIS, "Spice quotas"]);
    expect(tree.path).toEqual([]);
  });

  test("Scenario: A scope that is not in the tree resolves upwards", () => {
    const noArrakis = buildTree([ctx("stillsuit", ["Atreides"]), ctx("baron", ["Harkonnen"])]);
    expect(resolveScope(noArrakis, ["Atreides", "Arrakis", "Spice quotas"])).toEqual(["Atreides"]);
    expect(scopeNode(noArrakis, ["Atreides", "Arrakis", "Spice quotas"]).id).toBe(groupId(["Atreides"]));
    expect(resolveScope(noArrakis, ["Corrino", "Kaitain"])).toEqual([]);
    expect(scopeNode(noArrakis, ["Corrino", "Kaitain"])).toBe(noArrakis);
  });

  test("a scope stops at its first missing part, though a later part is in the tree elsewhere", () => {
    expect(resolveScope(tree, ["Atreides", "Giedi Prime", "Arrakis"])).toEqual(["Atreides"]);
  });
});

describe("running subagents", () => {
  const at = (name: string, group: string[], tasks: { ready: number; total: number } | null): GroupedSession => ({
    ...session(name, 100, { agent: { state: "running", since: 1, tasks } }),
    group,
  });
  const find = (group: GroupNode, ...path: string[]) => {
    let node: GroupNode = group;
    for (let i = 1; i <= path.length; i++) node = node.children.find((c) => c.id === groupId(path.slice(0, i))) as GroupNode;
    return node;
  };

  test("Scenario: A group counts the subagents running below it", () => {
    const tree = buildTree(
      [
        at("impl-quotas", ["Atreides", "Arrakis"], { ready: 2, total: 4 }),
        at("caladan-docs", ["Atreides", "Caladan"], { ready: 0, total: 3 }),
        at("review-quotas", ["Atreides"], null),
      ],
    );
    expect(find(tree, "Atreides").running).toBe(5);
    expect(find(tree, "Atreides", "Arrakis").running).toBe(2);
    expect(find(tree, "Atreides", "Caladan").running).toBe(3);
  });

  test("Scenario: A group with nothing running counts zero", () => {
    const idle: GroupedSession = { ...session("caladan-docs", 100, { agent: { state: "idle", since: 1, tasks: null } }), group: ["Caladan"] };
    const tree = buildTree([idle, { ...session("scratch", 50), group: ["Caladan"] }]);
    expect(find(tree, "Caladan").running).toBe(0);
  });
});

describe("filterTree", () => {
  const at = (name: string, group: string[], lastAttached: number): GroupedSession => ({ ...session(name, lastAttached), group });
  const tree = buildTree(
    [
      at("impl-quotas", ["Atreides", "Arrakis", "Spice quotas"], 900),
      at("review-quotas", ["Atreides", "Arrakis", "Spice quotas"], 800),
      at("sietch-survey", ["Atreides", "Arrakis"], 700),
      at("caladan-docs", ["Atreides", "Caladan", "Shipyard"], 600),
      at("caladan-ops", ["Atreides", "Caladan"], 500),
      at("scratch", [], 400),
    ],
  );
  /** Every row, as an indented name, with every heading unfolded. */
  const names = (root: GroupNode) => {
    const all = new Set(groupIds(root));
    return visibleRows(root, all).map(({ node, depth }) =>
      "  ".repeat(depth) + (node.kind === "group" ? node.name : node.session.name),
    );
  };

  test("Scenario: A match on a heading keeps everything under it", () => {
    expect(names(filterTree(tree, "Arrakis"))).toEqual([
      "Atreides",
      "  Arrakis",
      "    sietch-survey",
      "    Spice quotas",
      "      impl-quotas",
      "      review-quotas",
    ]);
  });

  test("Scenario: A match on a session keeps the headings above it", () => {
    expect(names(filterTree(tree, "impl-quotas"))).toEqual(["Atreides", "  Arrakis", "    Spice quotas", "      impl-quotas"]);
  });

  test("Scenario: Nothing matches", () => {
    const before = structuredClone(tree);
    expect(filterTree(tree, "harkonnen").children).toEqual([]);
    expect(tree).toEqual(before);
  });

  test("an empty query gives the tree as it is", () => {
    expect(filterTree(tree, "")).toEqual(tree);
  });

  test("a heading matches on its own name, not its path", () => {
    // "Atreides" and "Shipyard" are both on the path to the Shipyard heading; only a name match keeps it whole.
    expect(names(filterTree(tree, "AtreidesShipyard"))).toEqual([]);
  });

  test("a session in no context is kept when it matches", () => {
    expect(names(filterTree(tree, "scratch"))).toEqual(["scratch"]);
  });

  test("a kept heading keeps the rolled-up counts it had", () => {
    const filtered = filterTree(tree, "impl-quotas");
    const atreides = filtered.children[0] as GroupNode;
    expect(atreides.name).toBe("Atreides");
    expect(atreides.count).toBe(5);
    expect(atreides.children).toHaveLength(1);
  });

  test("smart case: a lower-case query ignores case, one with capitals does not", () => {
    expect(names(filterTree(tree, "arrakis"))).toContain("  Arrakis");
    expect(names(filterTree(tree, "ARRAKIS"))).toEqual([]);
  });

  test("rows keep the tree's order, not the match score", () => {
    // "quotas" matches both sessions exactly as well; the tree puts impl-quotas first by name.
    expect(names(filterTree(tree, "quotas")).slice(-2)).toEqual(["      impl-quotas", "      review-quotas"]);
    expect(names(filterTree(tree, "s"))).toEqual(names(tree));
  });

  describe("a heading with a title", () => {
    const titled = buildTree(
      [
        at("impl-quotas", ["Atreides", "Arrakis", "Spice quotas"], 900),
        at("review-quotas", ["Atreides", "Arrakis", "Spice quotas"], 800),
        at("sietch-survey", ["Atreides", "Arrakis"], 700),
        at("caladan-ops", ["Atreides", "Caladan"], 500),
      ],
      { titles: new Map([["Atreides/Arrakis/Spice quotas", "Quota rules for the harvesters"]]) },
    );
    const kept = ["Atreides", "  Arrakis", "    Spice quotas", "      impl-quotas", "      review-quotas"];

    test("Scenario: A heading is kept by its title", () => {
      expect(names(filterTree(titled, "harvesters"))).toEqual(kept);
    });

    test("Scenario: A heading is kept by its context key", () => {
      expect(names(filterTree(titled, "spice"))).toEqual(kept);
    });

    test("Scenario: A query does not match across title and context key", () => {
      // Each is found in neither text alone: "harvestersSpice" only in the title read before the context
      // key, "Quota rules for the harvesters Spice quotas", and "Spice quotasQuota" only in the context
      // key read before the title, "Spice quotas Quota rules for the harvesters".
      expect(names(filterTree(titled, "harvestersSpice"))).toEqual([]);
      expect(names(filterTree(titled, "Spice quotasQuota"))).toEqual([]);
    });

    test("a matched heading is kept once, as the node it is", () => {
      // "quota" is in the title and in the context key; the heading is one row, not two.
      const filtered = filterTree(titled, "quota");
      expect(names(filtered)).toEqual(kept);
      const spice = ((filtered.children[0] as GroupNode).children[0] as GroupNode).children.find(
        (node) => node.kind === "group",
      ) as GroupNode;
      expect(spice.title).toBe("Quota rules for the harvesters");
    });
  });
});

describe("one order, by name", () => {
  const at = (name: string, group: string[], lastAttached = 100, waiting = false): GroupedSession => ({
    ...session(name, lastAttached, { agent: waiting ? { state: "waiting", since: 1, tasks: null } : null }),
    group,
  });
  /** What each child of a group shows: a session's name, a heading's title or else its context key. */
  const shown = (group: GroupNode) =>
    group.children.map((node) => (node.kind === "session" ? node.session.name : (node.title ?? node.name)));

  test("Scenario: Sessions first, then headings, each by name", () => {
    const tree = buildTree(
      [
        at("b-work", ["Atreides"], 900),
        at("a-work", ["Atreides"], 100),
        at("zensunni-survey", ["Atreides", "Fremen"], 800),
        at("arrakeen-docs", ["Atreides", "Palace"], 200),
        at("scratch", [], 1000),
      ],
      { titles: new Map([["Atreides/Fremen", "Zensunni"], ["Atreides/Palace", "Arrakeen"]]) },
    );
    expect(shown(tree.children[0] as GroupNode)).toEqual(["a-work", "b-work", "Arrakeen", "Zensunni"]);
    expect(shown(tree)).toEqual(["Atreides", "scratch"]);
  });

  test("Scenario: Case is ignored and numbers are numbers", () => {
    expect(["Planning 10", "planning 9", "Planning 100"].sort(compareNames)).toEqual(["planning 9", "Planning 10", "Planning 100"]);
    // Two names that differ only in case come in the same order, whichever is given first.
    expect(["planning", "Planning"].sort(compareNames)).toEqual(["Planning", "planning"]);
    expect(["Planning", "planning"].sort(compareNames)).toEqual(["Planning", "planning"]);
    expect(Math.sign(compareNames("planning", "Planning"))).toBe(-Math.sign(compareNames("Planning", "planning")));
    expect(compareNames("Planning", "Planning")).toBe(0);
  });

  test("the headings of the tree go by case ignored and numbers as numbers", () => {
    const tree = buildTree([at("x", ["Planning 10"]), at("y", ["planning 9"]), at("z", ["Planning 100"])]);
    expect(shown(tree)).toEqual(["planning 9", "Planning 10", "Planning 100"]);
  });

  test("Scenario: A heading goes by the text it shows", () => {
    const tree = buildTree([at("x", ["Zzz"]), at("y", ["Aaa"])], { titles: new Map([["Aaa", "Zensunni wanderers"]]) });
    expect(shown(tree)).toEqual(["Zensunni wanderers", "Zzz"]);
  });

  test("two headings with the same title go by context key", () => {
    const titles = new Map([["Caladan", "Ducal archives"], ["Arrakis", "Ducal archives"]]);
    const tree = buildTree([at("x", ["Caladan"]), at("y", ["Arrakis"])], { titles });
    expect(tree.children.map((node) => node.kind === "group" && node.name)).toEqual(["Arrakis", "Caladan"]);
  });

  test("a heading with an empty title goes by its context key, as it shows it", () => {
    const tree = buildTree([at("x", ["Zzz"]), at("y", ["Mmm"])], { titles: new Map([["Zzz", ""]]) });
    expect(tree.children.map((node) => node.kind === "group" && node.name)).toEqual(["Mmm", "Zzz"]);
  });

  test("a heading is ordered by its full text, not by its first words", () => {
    const titles = new Map([["One", "Spice quotas 10"], ["Two", "Spice quotas 9"]]);
    const tree = buildTree([at("x", ["One"]), at("y", ["Two"])], { titles });
    expect(shown(tree)).toEqual(["Spice quotas 9", "Spice quotas 10"]);
  });

  test("Scenario: A needy session moves nothing", () => {
    const calm = [
      at("arrakeen-docs", ["Atreides", "Arrakeen"], 900),
      at("b-work", ["Atreides", "Zensunni"], 100),
      at("a-work", ["Atreides", "Zensunni"], 50),
      at("scratch", [], 1000),
    ];
    const needy = calm.map((s) => (s.name === "b-work" ? at(s.name, s.group, 2000, true) : s));
    const ids = (root: GroupNode) => visibleRows(root, new Set(groupIds(root))).map((row) => row.node.id);
    const before = buildTree(calm);
    const after = buildTree(needy);
    expect(ids(after)).toEqual(ids(before));
    const zensunni = (after.children[0] as GroupNode).children[1] as GroupNode;
    expect(zensunni.name).toBe("Zensunni");
    expect(zensunni.agent?.state).toBe("waiting");
  });
});

describe("filterInScope", () => {
  const at = (name: string, group: string[]): GroupedSession => ({ ...session(name, 0), group });
  const tree = buildTree([
    at("harvest", ["Atreides", "Arrakis"]),
    at("harvest-plans", ["Harkonnen"]),
    at("giedi-prime", ["Harkonnen"]),
    at("caladan-docs", ["Atreides"]),
    at("giedi-notes", []),
  ]);
  const names = (root: GroupNode) =>
    visibleRows(root, new Set(groupIds(root))).map(({ node, depth }) =>
      "  ".repeat(depth) + (node.kind === "group" ? node.name : node.session.name),
    );

  test("a match inside the scope keeps the filter inside", () => {
    const { tree: kept, outside } = filterInScope(tree, ["Atreides"], "harvest");
    expect(names(kept)).toEqual(["Arrakis", "  harvest"]);
    expect(outside).toBe(false);
  });

  test("no match inside the scope filters the whole tree", () => {
    const { tree: kept, outside } = filterInScope(tree, ["Atreides"], "giedi");
    expect(names(kept)).toEqual(["Harkonnen", "  giedi-prime", "giedi-notes"]);
    expect(outside).toBe(true);
  });

  test("no match anywhere keeps nothing and is not from outside", () => {
    const { tree: kept, outside } = filterInScope(tree, ["Atreides"], "sardaukar");
    expect(kept.children).toEqual([]);
    expect(outside).toBe(false);
  });

  test("at everything there is no outside", () => {
    for (const query of ["harvest", "giedi", "sardaukar", ""]) {
      expect(filterInScope(tree, [], query).outside).toBe(false);
    }
    expect(names(filterInScope(tree, [], "giedi").tree)).toEqual(["Harkonnen", "  giedi-prime", "giedi-notes"]);
  });

  test("a scope that resolves to everything has no outside", () => {
    expect(filterInScope(tree, ["Ix"], "giedi").outside).toBe(false);
  });

  test("the scope's own heading and those above it take no part in the match", () => {
    const spied = buildTree([
      at("caladan-docs", ["Atreides"]),
      at("spice-ledger", ["Atreides"]),
      at("harvest", ["Atreides", "Arrakis"]),
      at("giedi-prime", ["Harkonnen"]),
      at("atreides-spies", ["Harkonnen"]),
    ]);
    // Matches inside the scope: only those, not the whole scope for a match on its key.
    expect(names(filterInScope(spied, ["Atreides"], "ar").tree)).toEqual(["Arrakis", "  harvest"]);
    // Nothing inside matches but the scope's own key: the matches from all contexts.
    for (const query of ["atreides", "ts"]) {
      const { tree: kept, outside } = filterInScope(spied, ["Atreides"], query);
      expect(outside).toBe(true);
      expect(names(kept)).toContain("  atreides-spies");
    }
    // A heading above the scope does not match for it either.
    expect(filterInScope(spied, ["Atreides", "Arrakis"], "atreides").outside).toBe(true);
  });

  test("an empty query gives the scope's node as it is", () => {
    expect(filterInScope(tree, ["Atreides"], "")).toEqual({ tree: scopeNode(tree, ["Atreides"]), outside: false });
  });
});

describe("leavesScope", () => {
  test("Scenario: A session outside the scope leaves it", () => {
    expect(leavesScope(["Atreides"], ["Harkonnen"])).toBe(true);
    expect(leavesScope(["Atreides"], [])).toBe(true);
    // A context above the scope, whose heading may match during the fallback, is outside it too.
    expect(leavesScope(["Atreides", "Arrakis"], ["Atreides"])).toBe(true);
    // A key that only starts like the scope's is another context.
    expect(leavesScope(["Atreides"], ["Atreides-old"])).toBe(true);
  });

  test("Scenario: A session inside the scope does not", () => {
    expect(leavesScope(["Atreides"], ["Atreides"])).toBe(false);
    expect(leavesScope(["Atreides"], ["Atreides", "Arrakis"])).toBe(false);
    // With the empty scope no session does.
    for (const context of [[], ["Harkonnen"], ["Atreides", "Arrakis"]]) expect(leavesScope([], context)).toBe(false);
  });
});

describe("renamedPath", () => {
  const from = ["Atreides", "Arrakis"];
  const to = ["Atreides", "Dune"];

  test("Scenario: A path follows a rename only when it starts with the old path", () => {
    expect(renamedPath(["Atreides", "Arrakis", "Sietch"], from, to)).toEqual(["Atreides", "Dune", "Sietch"]);
    expect(renamedPath(["Atreides", "Arrakis"], from, to)).toEqual(["Atreides", "Dune"]);
    for (const path of [["Atreides"], ["Atreides", "Arrakis Prime"], []]) {
      expect(renamedPath(path, from, to)).toBe(path);
    }
  });
});
