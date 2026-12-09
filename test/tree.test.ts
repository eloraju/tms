import { describe, expect, test } from "bun:test";
import { ancestorsOf, buildTree, filterTree, firstSession, groupId, groupIds, sessionAt, visibleRows, type GroupedSession, type GroupNode, type Row } from "../src/tree";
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
  const tree = buildTree(sessions, "lastAttached");

  test("all collapsed: sessions first, then groups most recent first, with counts", () => {
    const expanded = new Set<string>();
    expect(render(visibleRows(tree, expanded), expanded)).toEqual([
      "  dotfiles",
      "▸ atreides (5) !",
      "▸ sun-eater (1)",
    ]);
  });

  test("initial expansion opens only the current session's branch", () => {
    const expanded = new Set(ancestorsOf(tree, "main"));
    expect([...expanded]).toEqual([groupId(["atreides"]), groupId(DEV), groupId(NEXT)]);
    expect(render(visibleRows(tree, expanded), expanded)).toEqual([
      "  dotfiles",
      "▾ atreides",
      "  ▾ atreides-development-environment",
      "      atreides-development-environment",
      "      review-design-system-8-house-mars-sigils",
      "    ▾ atreides-next",
      "        main",
      "        review-0388-crawl-floor-three-loot !",
      "        chore-0412-stillsuit-recycler-cleanup",
      "▸ sun-eater (1)",
    ]);
  });

  test("collapsed group rolls up a waiting agent; expanded one leaves it to its sessions", () => {
    const expanded = new Set([groupId(["atreides"])]);
    expect(render(visibleRows(tree, expanded), expanded)).toEqual([
      "  dotfiles",
      "▾ atreides",
      "  ▸ atreides-development-environment (5) !",
      "▸ sun-eater (1)",
    ]);
  });

  test("rows know their parent group", () => {
    const rows = visibleRows(tree, new Set(ancestorsOf(tree, "sun-eater-main")));
    const sunEater = rows.find((r) => r.node.id === "session:sun-eater-main")!;
    expect(sunEater.parent).toBe(groupId(["sun-eater"]));
    expect(sunEater.depth).toBe(1);
    expect(rows[0]!.parent).toBeNull();
  });

  test("expanded state of hidden groups is kept", () => {
    const expanded = new Set([groupId(DEV)]);
    expect(render(visibleRows(tree, expanded), expanded)).toEqual(["  dotfiles", "▸ atreides (5) !", "▸ sun-eater (1)"]);
  });

  test("sort by name orders sessions and groups alphabetically", () => {
    const byName = buildTree(sessions, "name");
    const expanded = new Set(ancestorsOf(byName, "main"));
    expect(render(visibleRows(byName, expanded), expanded).slice(3, 9)).toEqual([
      "      atreides-development-environment",
      "      review-design-system-8-house-mars-sigils",
      "    ▾ atreides-next",
      "        chore-0412-stillsuit-recycler-cleanup",
      "        main",
      "        review-0388-crawl-floor-three-loot !",
    ]);
  });

  test("groups carry their most urgent agent", () => {
    const withAgents = buildTree(
      [
        { ...grouped("main", 1000), agent: { state: "running", since: 1, tasks: null } },
        { ...grouped("chore-0412-stillsuit-recycler-cleanup", 100), agent: { state: "waiting", since: 5, tasks: null } },
        { ...grouped("dotfiles", 800), agent: { state: "done", since: 1, tasks: null } },
      ],
      "lastAttached",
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
      "lastAttached",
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
    expect(firstSession(group(NEXT))?.name).toBe("main");
    expect(firstSession(group(NEXT, buildTree(sessions, "name")))?.name).toBe("chore-0412-stillsuit-recycler-cleanup");
    expect(firstSession(group(["sun-eater"]))?.name).toBe("sun-eater-main");
  });

  test("firstSession of an empty group is undefined", () => {
    expect(firstSession(buildTree([], "lastAttached"))).toBeUndefined();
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

describe("pinned tree", () => {
  const pins = new Map([
    ["sun-eater-main", 0],
    ["chore-0412-stillsuit-recycler-cleanup", 1],
  ]);
  const all = (root: ReturnType<typeof buildTree>) => {
    const ids = new Set<string>();
    const walk = (g: typeof root) => {
      for (const n of g.children) if (n.kind === "group") (ids.add(n.id), walk(n));
    };
    walk(root);
    return ids;
  };

  test("pinned sessions first inside their group, groups by their best session, pinned first", () => {
    const tree = buildTree(sessions, "lastAttached", { pins });
    const expanded = all(tree);
    expect(render(visibleRows(tree, expanded), expanded)).toEqual([
      "  dotfiles",
      "▾ sun-eater",
      "    sun-eater-main",
      "▾ atreides",
      "  ▾ atreides-development-environment",
      "      atreides-development-environment",
      "      review-design-system-8-house-mars-sigils",
      "    ▾ atreides-next",
      "        chore-0412-stillsuit-recycler-cleanup",
      "        main",
      "        review-0388-crawl-floor-three-loot !",
    ]);
  });

  test("under name, a group with a pinned session goes before groups without one", () => {
    const tree = buildTree(sessions, "name", { pins: new Map([["sun-eater-main", 0]]) });
    const expanded = new Set<string>();
    expect(render(visibleRows(tree, expanded), expanded)).toEqual([
      "  dotfiles",
      "▸ sun-eater (1)",
      "▸ atreides (5) !",
    ]);
  });

  test("under name, groups without a pinned session stay alphabetical", () => {
    const tree = buildTree(sessions, "name", { pins: new Map([["dotfiles", 0]]) });
    const expanded = new Set<string>();
    expect(render(visibleRows(tree, expanded), expanded)).toEqual([
      "  dotfiles",
      "▸ atreides (5) !",
      "▸ sun-eater (1)",
    ]);
  });

  test("pinned sessions come first among sessions of a group", () => {
    const tree = buildTree(sessions, "name", { pins: new Map([["review-0388-crawl-floor-three-loot", 0]]) });
    const expanded = new Set(ancestorsOf(tree, "main"));
    expect(render(visibleRows(tree, expanded), expanded).slice(0, 3)).toEqual([
      "  dotfiles",
      "▾ atreides",
      "  ▾ atreides-development-environment",
    ]);
    expect(render(visibleRows(tree, expanded), expanded).slice(6, 9)).toEqual([
      "        review-0388-crawl-floor-three-loot !",
      "        chore-0412-stillsuit-recycler-cleanup",
      "        main",
    ]);
  });
});


describe("contexts tree options", () => {
  const ctx = (name: string, group: string[], lastAttached: number): GroupedSession => ({
    ...session(name, lastAttached),
    group,
  });
  const contextSessions = [ctx("scratch", [], 900), ctx("impl-quotas", ["Atreides", "Arrakis"], 100)];
  const contextOpts = { looseSessionsLast: true } as const;

  test("sessions in no context come after the groups at the root", () => {
    const tree = buildTree(contextSessions, "lastAttached", contextOpts);
    expect(tree.children.map((c) => c.id)).toEqual([groupId(["Atreides"]), "session:scratch"]);
    const atreides = tree.children[0] as GroupNode;
    expect(atreides.children.map((c) => c.id)).toEqual([groupId(["Atreides", "Arrakis"])]);
    const arrakis = atreides.children[0] as GroupNode;
    expect(arrakis.children.map((c) => c.id)).toEqual(["session:impl-quotas"]);
  });

  test("a pinned session in no context still comes after the groups", () => {
    const tree = buildTree(contextSessions, "lastAttached", { ...contextOpts, pins: new Map([["scratch", 0]]) });
    expect(tree.children.map((c) => c.id)).toEqual([groupId(["Atreides"]), "session:scratch"]);
  });

  test("inside a group, sessions still come before inner groups", () => {
    const tree = buildTree(
      [ctx("inner", ["Atreides", "Arrakis"], 900), ctx("outer", ["Atreides"], 100)],
      "lastAttached",
      contextOpts,
    );
    const atreides = tree.children[0] as GroupNode;
    expect(atreides.children.map((c) => c.id)).toEqual(["session:outer", groupId(["Atreides", "Arrakis"])]);
  });

  test("a group carries the title held under its path", () => {
    const tree = buildTree(contextSessions, "lastAttached", {
      ...contextOpts,
      titles: new Map([["Atreides/Arrakis", "Spice harvesting quotas"]]),
    });
    const atreides = tree.children[0] as GroupNode;
    const arrakis = atreides.children[0] as GroupNode;
    expect(arrakis.title).toBe("Spice harvesting quotas");
    expect(atreides.title).toBeUndefined();
  });
});

describe("running subagents", () => {
  const at = (name: string, group: string[], tasks: { ready: number; total: number } | null): GroupedSession => ({
    ...session(name, 100, { agent: { state: "running", since: 1, tasks } }),
    group,
  });
  const contextOpts = { looseSessionsLast: true } as const;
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
      "lastAttached",
      contextOpts,
    );
    expect(find(tree, "Atreides").running).toBe(5);
    expect(find(tree, "Atreides", "Arrakis").running).toBe(2);
    expect(find(tree, "Atreides", "Caladan").running).toBe(3);
  });

  test("Scenario: A group with nothing running counts zero", () => {
    const idle: GroupedSession = { ...session("caladan-docs", 100, { agent: { state: "idle", since: 1, tasks: null } }), group: ["Caladan"] };
    const tree = buildTree([idle, { ...session("scratch", 50), group: ["Caladan"] }], "lastAttached", contextOpts);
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
    "lastAttached",
    { looseSessionsLast: true },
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
    // "quotas" matches both sessions exactly as well; the tree puts impl-quotas first by last attach.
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
      "lastAttached",
      { looseSessionsLast: true, titles: new Map([["Atreides/Arrakis/Spice quotas", "Quota rules for the harvesters"]]) },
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
