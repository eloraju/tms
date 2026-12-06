import { describe, expect, test } from "bun:test";
import { chainOf, kind, main, type Gh, type Issue } from "./chain.ts";

const ref = (number: number, state: string, title: string) => ({ number, state, title });
const nodes = <T>(list: T[]) => ({ nodes: list });
const issue = (over: Partial<Issue> & Pick<Issue, "number" | "title">): Issue => ({
  body: "",
  state: "OPEN",
  labels: [],
  parent: null,
  blockedBy: nodes([]),
  blocking: nodes([]),
  subIssues: nodes([]),
  comments: [],
  ...over,
});
const labelled = (...names: string[]) => names.map((name) => ({ name }));

const ISSUES: Record<number, Issue> = {
  30: issue({
    number: 30,
    title: "Spice quotas for Arrakis",
    body: "## Why\n\nThe Guild wants its spice.\n",
    labels: labelled("arc"),
    subIssues: nodes([ref(31, "OPEN", "Count the harvesters")]),
  }),
  31: issue({
    number: 31,
    title: "Count the harvesters",
    body: "  ## Goal\n\nKnow how many harvesters run.  \n",
    labels: labelled("enhancement", "chapter"),
    parent: ref(30, "OPEN", "Spice quotas for Arrakis"),
    blockedBy: nodes([
      ref(29, "CLOSED", "Map the deep desert"),
      ref(40, "CLOSED", "Change request: count carryalls too"),
    ]),
    blocking: nodes([ref(35, "OPEN", "Report to the Landsraad")]),
    subIssues: nodes([
      ref(32, "OPEN", "Read the harvester log"),
      ref(33, "CLOSED", "Sum the harvesters"),
    ]),
    comments: [
      { author: { login: "stilgar" }, createdAt: "2026-11-01T10:00:00Z", body: "Watch for worm sign.\n" },
      {
        author: { login: "chani" },
        createdAt: "2026-11-02T11:30:00Z",
        body: "  Two harvesters lost near the Shield Wall.  ",
      },
    ],
  }),
  32: issue({
    number: 32,
    title: "Read the harvester log",
    labels: labelled("scene"),
    parent: ref(31, "OPEN", "Count the harvesters"),
  }),
  34: issue({
    number: 34,
    title: "Weigh the spice",
    body: "Weigh.",
    labels: labelled("scene"),
    parent: ref(31, "OPEN", "Count the harvesters"),
    blockedBy: nodes([
      ref(29, "CLOSED", "Map the deep desert"),
      ref(41, "OPEN", "Change request: split the count"),
      ref(42, "CLOSED", "Change request: name the harvesters"),
      ref(40, "CLOSED", "Change request: count carryalls too"),
    ]),
  }),
  29: issue({
    number: 29,
    title: "Map the deep desert",
    body: "Maps.",
    state: "CLOSED",
    stateReason: "COMPLETED",
    labels: labelled("chapter"),
  }),
  40: issue({
    number: 40,
    title: "Change request: count carryalls too",
    body: "## New information\n\nCarryalls lift harvesters.\n",
    state: "CLOSED",
    stateReason: "NOT_PLANNED",
    labels: labelled("change-request"),
    comments: [{ author: { login: "jessica" }, createdAt: "2026-11-03T09:00:00Z", body: "No new fact.\n" }],
  }),
  41: issue({
    number: 41,
    title: "Change request: split the count",
    body: "Split it.",
    labels: labelled("change-request"),
  }),
  42: issue({
    number: 42,
    title: "Change request: name the harvesters",
    body: "Names.",
    state: "CLOSED",
    stateReason: "COMPLETED",
    labels: labelled("change-request"),
  }),
};

const ADRS = [
  ref(74, "OPEN", "Every sietch carries a stable id"),
  ref(73, "CLOSED", "Keep the water count in one store"),
];

// A fake gh that answers `issue view` and the ADR `issue list` from the
// fixtures above, giving only the fields asked for, as gh does. It records
// the calls and asserts nothing itself: main() would catch a failed expect.
function fakeGh(over: { adrs?: typeof ADRS; failAdrs?: string; issues?: Record<number, Issue> } = {}) {
  const issues = over.issues ?? ISSUES;
  const calls: string[][] = [];
  const gh: Gh = async (args) => {
    calls.push(args);
    if (args[0] === "issue" && args[1] === "view") {
      const found = issues[Number(args[2])];
      if (!found) {
        return { exitCode: 1, stdout: "", stderr: `could not resolve to an Issue with the number of ${args[2]}.\n` };
      }
      const picked: Record<string, unknown> = {};
      for (const field of args[4]!.split(",")) picked[field] = found[field as keyof Issue] ?? null;
      return { exitCode: 0, stdout: JSON.stringify(picked), stderr: "" };
    }
    if (args[0] === "issue" && args[1] === "list") {
      if (over.failAdrs) return { exitCode: 1, stdout: "", stderr: `${over.failAdrs}\n` };
      return { exitCode: 0, stdout: JSON.stringify(over.adrs ?? ADRS), stderr: "" };
    }
    throw new Error(`unexpected gh call: ${args.join(" ")}`);
  };
  return { gh, calls };
}

// Runs the main part and collects what it prints, the way the terminal shows
// console.log and console.error: each line followed by a newline.
async function runMain(gh: Gh, args: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await main(gh, args, {
    out: (line) => (stdout += line + "\n"),
    err: (line) => (stderr += line + "\n"),
  });
  return { code, stdout, stderr };
}

describe("chainOf", () => {
  test("the chain comes back as data, top down", async () => {
    const { gh } = fakeGh();
    const chain = await chainOf(gh, 32);
    expect(chain.map((i) => ({ number: i.number, title: i.title, kind: kind(i) }))).toEqual([
      { number: 30, title: "Spice quotas for Arrakis", kind: "arc" },
      { number: 31, title: "Count the harvesters", kind: "chapter" },
      { number: 32, title: "Read the harvester log", kind: "scene" },
    ]);
  });

  test("comments are read for the issue asked for only", async () => {
    const { gh, calls } = fakeGh();
    const chain = await chainOf(gh, 31, { comments: true });
    expect(chain.at(-1)!.comments).toHaveLength(2);
    expect(chain[0]!.comments).toBeUndefined();
    expect(calls.map((c) => c.slice(0, 4))).toEqual([
      ["issue", "view", "31", "--json"],
      ["issue", "view", "30", "--json"],
    ]);
    expect(calls.map((c) => c[4]!.endsWith(",comments"))).toEqual([true, false]);
  });

  test("a failing gh throws with gh's message", async () => {
    const { gh } = fakeGh();
    await expect(chainOf(gh, 99)).rejects.toThrow(
      "cannot read #99: could not resolve to an Issue with the number of 99.",
    );
  });

  test("a chain deeper than a saga stops", async () => {
    const deep: Record<number, Issue> = {};
    for (let n = 1; n <= 8; n++) {
      deep[n] = issue({ number: n, title: `Level ${n}`, parent: n > 1 ? ref(n - 1, "OPEN", "") : null });
    }
    const { gh } = fakeGh({ issues: deep });
    await expect(chainOf(gh, 8)).rejects.toThrow("parent chain is deeper than expected; stopping");
  });
});

describe("kind", () => {
  test("the first level label wins, and no label is unlabelled", () => {
    expect(kind(issue({ number: 1, title: "", labels: labelled("enhancement", "scene") }))).toBe("scene");
    expect(kind(issue({ number: 1, title: "", labels: labelled("adr") }))).toBe("adr");
    expect(kind(issue({ number: 1, title: "", labels: labelled("enhancement") }))).toBe("unlabelled");
  });
});

// The expected output below was recorded from chain.ts as it was before it
// took gh as an argument, run against a gh that gave the same answers.
describe("the printed chain does not change", () => {
  test("a chapter with --comments", async () => {
    const { gh } = fakeGh();
    expect(await runMain(gh, ["31", "--comments"])).toEqual({
      code: 0,
      stderr: "",
      stdout: `# #30 [arc, open] Spice quotas for Arrakis

## Why

The Guild wants its spice.

# #31 [chapter, open] Count the harvesters

## Goal

Know how many harvesters run.

## Blocked by

- #29 [closed] Map the deep desert
- #40 [closed] Change request: count carryalls too

## Blocking

- #35 [open] Report to the Landsraad

## Sub-issues

- #32 [open] Read the harvester log
- #33 [closed] Sum the harvesters

## Comments on #31

> stilgar, 2026-11-01T10:00:00Z:
Watch for worm sign.

> chani, 2026-11-02T11:30:00Z:
Two harvesters lost near the Shield Wall.

`,
    });
  });

  test("a scene with an empty body and no relations", async () => {
    const { gh } = fakeGh();
    expect(await runMain(gh, ["32"])).toEqual({
      code: 0,
      stderr: "",
      stdout: `# #30 [arc, open] Spice quotas for Arrakis

## Why

The Guild wants its spice.

# #31 [chapter, open] Count the harvesters

## Goal

Know how many harvesters run.

# #32 [scene, open] Read the harvester log

(empty body)

`,
    });
  });

  test("adrs", async () => {
    const { gh, calls } = fakeGh();
    expect(await runMain(gh, ["adrs"])).toEqual({
      code: 0,
      stderr: "",
      stdout: `#73 [accepted] Keep the water count in one store
#74 [proposed] Every sietch carries a stable id
`,
    });
    expect(calls).toEqual([
      ["issue", "list", "--label", "adr", "--state", "all", "--limit", "200", "--json", "number,title,state"],
    ]);
  });

  test("adrs when there are none", async () => {
    const { gh } = fakeGh({ adrs: [] });
    expect(await runMain(gh, ["adrs"])).toEqual({ code: 0, stderr: "", stdout: "No ADR issues.\n" });
  });

  test("requests", async () => {
    const { gh } = fakeGh();
    expect(await runMain(gh, ["requests", "34"])).toEqual({
      code: 0,
      stderr: "",
      stdout: `# #41 [change-request, open] Change request: split the count

Split it.

# #42 [change-request, accepted] Change request: name the harvesters

Names.

# #40 [change-request, rejected] Change request: count carryalls too

## New information

Carryalls lift harvesters.

> jessica, 2026-11-03T09:00:00Z:
No new fact.

`,
    });
  });

  test("requests when there are none", async () => {
    const { gh } = fakeGh();
    expect(await runMain(gh, ["requests", "32"])).toEqual({
      code: 0,
      stderr: "",
      stdout: "No change requests against #32.\n",
    });
  });
});

describe("failures are reported the same way", () => {
  test("a failing gh for one issue", async () => {
    const { gh } = fakeGh();
    expect(await runMain(gh, ["99"])).toEqual({
      code: 1,
      stdout: "",
      stderr: "chain: cannot read #99: could not resolve to an Issue with the number of 99.\n",
    });
  });

  test("a failing gh for a parent stops the chain with nothing printed", async () => {
    const orphan = { ...ISSUES, 50: issue({ number: 50, title: "Lost scene", parent: ref(99, "OPEN", "") }) };
    const { gh } = fakeGh({ issues: orphan });
    expect(await runMain(gh, ["50"])).toEqual({
      code: 1,
      stdout: "",
      stderr: "chain: cannot read #99: could not resolve to an Issue with the number of 99.\n",
    });
  });

  test("a failing gh for adrs", async () => {
    const { gh } = fakeGh({ failAdrs: "HTTP 502" });
    expect(await runMain(gh, ["adrs"])).toEqual({ code: 1, stdout: "", stderr: "chain: HTTP 502\n" });
  });

  test("bad arguments", async () => {
    const { gh, calls } = fakeGh();
    expect(await runMain(gh, [])).toEqual({
      code: 1,
      stdout: "",
      stderr: "chain: usage: chain.ts <issue> [--comments] | adrs | requests <issue>\n",
    });
    expect((await runMain(gh, ["spice"])).stderr).toBe('chain: "spice" is not an issue number\n');
    expect((await runMain(gh, ["requests", "x"])).stderr).toBe("chain: requests needs an issue number\n");
    expect(calls).toEqual([]);
  });
});
