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
// took gh as an argument, run against a gh that gave the same answers. The
// headings have since gained every label of the issue.
describe("the printed chain does not change", () => {
  test("a chapter with --comments", async () => {
    const { gh } = fakeGh();
    expect(await runMain(gh, ["31", "--comments"])).toEqual({
      code: 0,
      stderr: "",
      stdout: `# #30 [arc; open] Spice quotas for Arrakis

## Why

The Guild wants its spice.

# #31 [chapter, enhancement; open] Count the harvesters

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
      stdout: `# #30 [arc; open] Spice quotas for Arrakis

## Why

The Guild wants its spice.

# #31 [chapter, enhancement; open] Count the harvesters

## Goal

Know how many harvesters run.

# #32 [scene; open] Read the harvester log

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
      stderr: "chain: usage: chain.ts <issue> [--comments] [--brief] | adrs | requests <issue>\n",
    });
    expect((await runMain(gh, ["spice"])).stderr).toBe('chain: "spice" is not an issue number\n');
    expect((await runMain(gh, ["requests", "x"])).stderr).toBe("chain: requests needs an issue number\n");
    expect(calls).toEqual([]);
  });
});

// A saga, an arc, a chapter with its questions as comments, and scenes
// resting on some of them. The marked comments are a plan session's; the
// unmarked ones the developer's.
const MARKED = "\n<!-- tms-harness -->";
const RED_RISING: Record<number, Issue> = {
  60: issue({
    number: 60,
    title: "Break the chains of Mars",
    body: "## Goal\n\nThe Reds rise.\n",
    labels: labelled("saga"),
  }),
  61: issue({
    number: 61,
    title: "Carve the Institute",
    body: "## Why\n\nThe Golds test their young.\n",
    labels: labelled("arc"),
    parent: ref(60, "OPEN", "Break the chains of Mars"),
  }),
  62: issue({
    number: 62,
    title: "Take the House of Mars",
    body: "## Goal\n\nHold the castle.\n",
    labels: labelled("chapter", "ready-for-development"),
    parent: ref(61, "OPEN", "Carve the Institute"),
    comments: [
      { author: { login: "darrow" }, createdAt: "2026-11-01T10:00:00Z", body: "### Q1: Who leads the howlers?\n\nSevro." + MARKED },
      { author: { login: "darrow" }, createdAt: "2026-11-01T10:05:00Z", body: "### Q2: Where is the castle gate?\n\nNorth wall.\n" + MARKED + "\n" },
      { author: { login: "darrow" }, createdAt: "2026-11-01T10:06:00Z", body: "Q2: the developer thinks the south wall." },
      { author: { login: "darrow" }, createdAt: "2026-11-01T10:07:00Z", body: "### Q2: an unmarked copy" },
      { author: { login: "darrow" }, createdAt: "2026-11-01T10:10:00Z", body: "### Q5: How long is the siege?\n\nA winter." + MARKED },
    ],
  }),
  63: issue({
    number: 63,
    title: "Storm the gate",
    body: "## Goal\n\nOpen the gate. See Q9 of the arc.\n\n## Approach\n\nRests on Q2 and Q5.\n\n- Climb the north wall.\n\n## Out of scope\n\nQ1 is for another scene.\n",
    labels: labelled("scene"),
    parent: ref(62, "OPEN", "Take the House of Mars"),
    blockedBy: nodes([ref(64, "CLOSED", "Steal the standard")]),
  }),
  65: issue({
    number: 65,
    title: "Hold the castle",
    body: "## Approach\n\nRests on Q5, Q7 and Q5 again.\n",
    labels: labelled("scene"),
    parent: ref(62, "OPEN", "Take the House of Mars"),
  }),
  66: issue({
    number: 66,
    title: "Count the slaves",
    body: "## Approach\n\nCount them.\n",
    labels: labelled("scene"),
    parent: ref(62, "OPEN", "Take the House of Mars"),
  }),
};

describe("the brief chain", () => {
  test("the saga and the arc show only their heading lines; the chapter and the scene print in full", async () => {
    const { gh } = fakeGh({ issues: RED_RISING });
    const { code, stdout } = await runMain(gh, ["66", "--brief"]);
    expect(code).toBe(0);
    expect(stdout).toBe(`# #60 [saga; open] Break the chains of Mars

# #61 [arc; open] Carve the Institute

# #62 [chapter, ready-for-development; open] Take the House of Mars

## Goal

Hold the castle.

# #66 [scene; open] Count the slaves

## Approach

Count them.

`);
  });

  test("the target prints in full even when it is the arc", async () => {
    const { gh } = fakeGh({ issues: RED_RISING });
    const { stdout } = await runMain(gh, ["--brief", "61"]);
    expect(stdout).toBe(`# #60 [saga; open] Break the chains of Mars

# #61 [arc; open] Carve the Institute

## Why

The Golds test their young.

`);
  });

  test("without --brief the saga and the arc bodies are printed", async () => {
    const { gh } = fakeGh({ issues: RED_RISING });
    const { stdout } = await runMain(gh, ["66"]);
    expect(stdout).toContain("The Reds rise.");
    expect(stdout).toContain("The Golds test their young.");
  });

  test("relations and comments of the target are still printed", async () => {
    const { gh } = fakeGh({ issues: { ...ISSUES, ...RED_RISING } });
    const { stdout } = await runMain(gh, ["31", "--brief", "--comments"]);
    expect(stdout).toContain("# #30 [arc; open] Spice quotas for Arrakis\n\n# #31");
    expect(stdout).not.toContain("The Guild wants its spice.");
    expect(stdout).toContain("## Blocked by\n\n- #29 [closed] Map the deep desert");
    expect(stdout).toContain("## Blocking\n\n- #35");
    expect(stdout).toContain("## Sub-issues\n\n- #32");
    expect(stdout).toContain("## Comments on #31\n");
  });
});

describe("every heading shows the issue's labels", () => {
  test("a chapter labelled chapter and ready-for-development, with or without --brief", async () => {
    for (const args of [["62"], ["62", "--brief"]]) {
      const { gh } = fakeGh({ issues: RED_RISING });
      expect((await runMain(gh, args)).stdout).toContain("# #62 [chapter, ready-for-development; open] Take the House of Mars\n");
    }
  });

  test("the kind comes first, whatever the order of the labels", async () => {
    const { gh } = fakeGh();
    expect((await runMain(gh, ["31"])).stdout).toContain("# #31 [chapter, enhancement; open] Count the harvesters\n");
  });

  test("an issue with no level label shows its labels, or unlabelled", async () => {
    const loose = {
      70: issue({ number: 70, title: "Loose end", labels: labelled("enhancement", "bug"), state: "CLOSED" }),
      71: issue({ number: 71, title: "Bare", labels: [] }),
    };
    const { gh } = fakeGh({ issues: loose });
    expect((await runMain(gh, ["70"])).stdout).toStartWith("# #70 [enhancement, bug; closed] Loose end\n");
    expect((await runMain(gh, ["71"])).stdout).toStartWith("# #71 [unlabelled; open] Bare\n");
  });
});

describe("a scene's questions are printed from the chapter", () => {
  test("the marked comments of the questions named in the Approach, and nothing else", async () => {
    const { gh, calls } = fakeGh({ issues: RED_RISING });
    const { code, stdout } = await runMain(gh, ["63"]);
    expect(code).toBe(0);
    expect(stdout).toContain(`## Questions this scene rests on

### Q2: Where is the castle gate?

North wall.

### Q5: How long is the siege?

A winter.

`);
    const questions = stdout.slice(stdout.indexOf("## Questions this scene rests on"));
    expect(questions).not.toContain("Who leads the howlers?");
    expect(questions).not.toContain("south wall");
    expect(questions).not.toContain("an unmarked copy");
    expect(questions).not.toContain("<!-- tms-harness -->");
    expect(questions).not.toContain("Q9");
    expect(questions).not.toContain("Q1");
    expect(questions).not.toContain("not found");
    // The chapter's comments are one more read, of the chapter, with comments.
    const views = calls.filter((c) => c[1] === "view");
    expect(views.at(-1)!.slice(0, 3)).toEqual(["issue", "view", "62"]);
    expect(views.at(-1)![4]!.endsWith(",comments")).toBe(true);
  });

  test("the questions follow the scene and come before its relations", async () => {
    const { gh } = fakeGh({ issues: RED_RISING });
    const { stdout } = await runMain(gh, ["63", "--brief"]);
    const order = ["# #63", "## Questions this scene rests on", "### Q2", "### Q5", "## Blocked by"].map((s) =>
      stdout.indexOf(s),
    );
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  test("a number with no comment is named as not found, and each number is printed once", async () => {
    const { gh } = fakeGh({ issues: RED_RISING });
    const { stdout } = await runMain(gh, ["65"]);
    expect(stdout).toEndWith(`## Questions this scene rests on

### Q5: How long is the siege?

A winter.

Q7: not found on #62

`);
  });

  test("a fenced block inside the Approach neither ends it nor names questions", async () => {
    const fenced = {
      ...RED_RISING,
      67: issue({
        number: 67,
        title: "Signal the howlers",
        body: "## Approach\n\n```sh\n# light the beacon; see Q1\n## not a heading\n```\n\nRests on Q5.\n\n## Out of scope\n\nQ2.\n",
        labels: labelled("scene"),
        parent: ref(62, "OPEN", "Take the House of Mars"),
      }),
    };
    const { gh } = fakeGh({ issues: fenced });
    const { stdout } = await runMain(gh, ["67"]);
    expect(stdout).toEndWith("## Questions this scene rests on\n\n### Q5: How long is the siege?\n\nA winter.\n\n");
  });

  test("a scene that names no question prints nothing extra and reads no comments", async () => {
    const { gh, calls } = fakeGh({ issues: RED_RISING });
    const { stdout } = await runMain(gh, ["66"]);
    expect(stdout).not.toContain("## Questions");
    expect(calls.some((c) => c[4]?.endsWith(",comments"))).toBe(false);
  });

  test("a chapter is not given questions", async () => {
    const { gh } = fakeGh({ issues: RED_RISING });
    const { stdout } = await runMain(gh, ["62"]);
    expect(stdout).not.toContain("## Questions");
  });
});

describe("the chapter scenario: a scene's chain fits in one result", () => {
  test("a brief chain of a scene resting on two questions", async () => {
    const { gh } = fakeGh({ issues: RED_RISING });
    const { code, stdout, stderr } = await runMain(gh, ["63", "--brief"]);
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    // the chapter and the scene
    expect(stdout).toContain("Hold the castle.");
    expect(stdout).toContain("Rests on Q2 and Q5.\n\n- Climb the north wall.");
    // the two questions
    expect(stdout).toContain("### Q2: Where is the castle gate?\n\nNorth wall.");
    expect(stdout).toContain("### Q5: How long is the siege?\n\nA winter.");
    // each issue's labels
    expect(stdout).toContain("# #60 [saga; open] Break the chains of Mars\n");
    expect(stdout).toContain("# #61 [arc; open] Carve the Institute\n");
    expect(stdout).toContain("# #62 [chapter, ready-for-development; open] Take the House of Mars\n");
    expect(stdout).toContain("# #63 [scene; open] Storm the gate\n");
    // no saga or arc body
    expect(stdout).not.toContain("The Reds rise.");
    expect(stdout).not.toContain("The Golds test their young.");
    // no text of the conventions
    const conventions = await Bun.file(new URL("../conventions.md", import.meta.url)).text();
    expect(stdout).not.toContain("# Harness conventions");
    for (const line of conventions.split("\n").filter((l) => l.trim().length > 20)) {
      expect(stdout).not.toContain(line);
    }
  });
});
