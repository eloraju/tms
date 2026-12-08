import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { pathOf, run, type Tms } from "./adopt.ts";
import type { Gh, Issue } from "./chain.ts";

const ref = (number: number, title: string) => ({ number, state: "OPEN", title });
const issue = (number: number, title: string, label: string, parent: Issue["parent"]): Issue => ({
  number,
  title,
  body: "",
  state: "OPEN",
  labels: [{ name: label }],
  parent,
  blockedBy: { nodes: [] },
  blocking: { nodes: [] },
  subIssues: { nodes: [] },
});

const SAGA = issue(5, "Hold the desert", "saga", null);
const ARC = issue(12, "Spice quotas for Arrakis", "arc", ref(5, SAGA.title));
const CHAPTER = issue(31, "Count the harvesters", "chapter", ref(12, ARC.title));
const SCENE = issue(34, "Weigh the spice", "scene", ref(31, CHAPTER.title));
const LONE_CHAPTER = issue(40, "Ration the water", "chapter", null);
const ADR = issue(7, "Spice is weighed in tonnes", "adr", null);
const ISSUES: Record<number, Issue> = { 5: SAGA, 7: ADR, 12: ARC, 31: CHAPTER, 34: SCENE, 40: LONE_CHAPTER };

const ok = (stdout = "") => ({ exitCode: 0, stdout, stderr: "" });

function fakeGh(options: { fail?: boolean } = {}) {
  const calls: string[][] = [];
  const gh: Gh = async (args) => {
    calls.push(args);
    if (options.fail) return { exitCode: 1, stdout: "", stderr: "gh: not logged in" };
    if (args[0] === "repo") return ok(JSON.stringify({ name: "arrakis" }));
    const found = ISSUES[Number(args[2])];
    return found ? ok(JSON.stringify(found)) : { exitCode: 1, stdout: "", stderr: "no such issue" };
  };
  return { gh, calls };
}

type Context = { contextKey: string; path: string[]; title: string | null; archived: boolean; members: { id: string; name: string }[]; contexts: Context[] };

/** A context as `tms context list --json` gives it, with `inner` inside it. */
const context = (path: string[], title: string | null, inner: Context[] = []): Context => ({
  contextKey: path.at(-1)!,
  path,
  title,
  archived: false,
  members: [],
  contexts: inner,
});

/**
 * A tms that answers `answer` to every call but `context list --json`, which it answers from
 * `contexts`: the tree after the adopt.
 */
function fakeTms(answer: Awaited<ReturnType<Tms>> = ok(), contexts: Context[] = []) {
  const calls: string[][] = [];
  const tms: Tms = async (args) => {
    calls.push(args);
    if (args[0] === "context" && args[1] === "list" && answer.exitCode === 0) return ok(JSON.stringify({ contexts }));
    return answer;
  };
  return { tms, calls };
}

/** arrakis / #12 / #31, with the given titles, and #30 and #32 beside #31. */
function arrakis(arc: string | null, chapter: string | null): Context[] {
  return [
    context(["arrakis"], null, [
      context(["arrakis", "#12"], arc, [
        context(["arrakis", "#12", "#30"], "Survey the dunes"),
        context(["arrakis", "#12", "#31"], chapter),
        context(["arrakis", "#12", "#32"], null),
      ]),
      context(["arrakis", "#9"], "Water discipline"),
    ]),
  ];
}

const IN_TMUX = { TMUX: "/tmp/tmux-501/default,1234,0", TMUX_PANE: "%3" };

// Anything the script writes goes through one of these.
let spies: ReturnType<typeof spyOn>[] = [];
beforeEach(() => {
  spies = [
    spyOn(console, "log"),
    spyOn(console, "error"),
    spyOn(console, "warn"),
    spyOn(process.stdout, "write"),
    spyOn(process.stderr, "write"),
  ];
});
afterEach(() => {
  for (const spy of spies) spy.mockRestore();
});
const printed = () => spies.flatMap((spy) => spy.mock.calls);

describe("Scenario: The path is built from the chain", () => {
  test("a saga, an arc, a chapter and a scene give the repository, the arc and the chapter", () => {
    expect(pathOf("arrakis", [SAGA, ARC, CHAPTER, SCENE])).toBe("arrakis / #12 / #31");
  });

  test("an arc alone gives the repository and the arc", () => {
    expect(pathOf("arrakis", [SAGA, ARC])).toBe("arrakis / #12");
  });
});

describe("Scenario: A chapter and its scene give the same path", () => {
  test("the chapter's chain and the scene's chain both give the repository, the arc and the chapter", () => {
    const forChapter = pathOf("arrakis", [SAGA, ARC, CHAPTER]);
    const forScene = pathOf("arrakis", [SAGA, ARC, CHAPTER, SCENE]);
    expect(forChapter).toBe("arrakis / #12 / #31");
    expect(forScene).toBe(forChapter);
  });
});

describe("Scenario: An arc's session sits at the arc", () => {
  test("a saga and an arc, in arrakis, give arrakis / #12", () => {
    expect(pathOf("arrakis", [SAGA, ARC])).toBe("arrakis / #12");
  });

  test("run with the arc's number adopts at the arc, and asks only for the arc's title", async () => {
    const { gh } = fakeGh();
    const { tms, calls } = fakeTms(ok(), arrakis(null, null));
    await expect(run(gh, tms, IN_TMUX, ["12"])).resolves.toBe(0);
    expect(calls).toEqual([
      ["context", "adopt", "arrakis / #12"],
      ["context", "list", "--json"],
    ]);
    const out = printed().map((call) => String(call[0])).join("\n");
    expect(out).toContain("#12 Spice quotas for Arrakis");
    expect(out).toContain("    #9 — Water discipline");
    expect(out).toContain(`adopt.ts title 12 "<text>"`);
    expect(out).not.toContain("#31");
  });

  test("an arc that has a title prints nothing", async () => {
    const { gh } = fakeGh();
    const { tms } = fakeTms(ok(), arrakis("Spice quotas", null));
    await run(gh, tms, IN_TMUX, ["12"]);
    expect(printed()).toEqual([]);
  });
});

describe("Scenario: A lone chapter sits under the repository", () => {
  test("a chapter with no parent gives arrakis / #40", () => {
    expect(pathOf("arrakis", [LONE_CHAPTER])).toBe("arrakis / #40");
  });

  test("run with the chapter's number adopts under the repository", async () => {
    const { gh } = fakeGh();
    const { tms, calls } = fakeTms();
    await expect(run(gh, tms, IN_TMUX, ["40"])).resolves.toBe(0);
    expect(calls[0]).toEqual(["context", "adopt", "arrakis / #40"]);
  });
});

describe("Scenario: A saga's session sits at the repository", () => {
  test("a saga gives arrakis", () => {
    expect(pathOf("arrakis", [SAGA])).toBe("arrakis");
  });

  test("run with the saga's number adopts at the repository, and has nothing to give a title", async () => {
    const { gh } = fakeGh();
    const { tms, calls } = fakeTms(ok(), arrakis("Spice quotas", "Harvester count"));
    await expect(run(gh, tms, IN_TMUX, ["5"])).resolves.toBe(0);
    expect(calls).toEqual([["context", "adopt", "arrakis"]]);
    expect(printed()).toEqual([]);
  });
});

describe("Scenario: The caller's session is adopted", () => {
  test("tms is called with context adopt and the path, without --session", async () => {
    const { gh } = fakeGh();
    const { tms, calls } = fakeTms(ok(), arrakis("Spice quotas", "Harvester count"));
    await run(gh, tms, IN_TMUX, ["34"]);
    expect(calls).toEqual([
      ["context", "adopt", "arrakis / #12 / #31"],
      ["context", "list", "--json"],
    ]);
    expect(calls[0]).not.toContain("--session");
    expect(printed()).toEqual([]);
  });

  test("run resolves to 0, so the main part exits 0", async () => {
    const { gh } = fakeGh();
    const { tms } = fakeTms();
    await expect(run(gh, tms, IN_TMUX, ["34"])).resolves.toBe(0);
  });
});

/** Everything written to stdout, as one text. */
const stdout = () =>
  [...spies[0]!.mock.calls.map((call) => `${call.join(" ")}\n`), ...spies[3]!.mock.calls.map((call) => String(call[0]))].join("");

describe("Scenario: The harness script asks for a title where there is none", () => {
  test("one entry, for the chapter, with the issue's title and the contexts beside it", async () => {
    // Given the adopt succeeded and tms lists the arc with a title and the chapter without one
    const { gh } = fakeGh();
    const { tms } = fakeTms(ok(), arrakis("Spice quotas", null));
    // When the script is run for a scene of that chapter
    await expect(run(gh, tms, IN_TMUX, ["34"])).resolves.toBe(0);
    // Then it prints one entry, for the chapter, with the title of the chapter's issue and the contexts beside it
    const out = stdout();
    expect(out).toContain("#31 Count the harvesters");
    expect(out).toContain("#30 — Survey the dunes");
    expect(out).toContain("#32 — (none)");
    expect(out).toStartWith("Give each heading below a title of at most 30 characters, in the style of the titles beside it.\n");
    expect(out).toContain(`adopt.ts title 31 "<text>"`);
    // And it prints no entry for the arc or the repository
    expect(out).not.toContain("#12 Spice quotas for Arrakis");
    expect(out).not.toContain("title 12");
    expect(out).not.toContain("Water discipline");
    expect(out.trimEnd().endsWith(`adopt.ts title 31 "<text>"`)).toBe(true);
    expect(spies[1]!.mock.calls).toEqual([]);
  });

  test("an arc and a chapter without a title give two entries, the arc's first", async () => {
    const { gh } = fakeGh();
    const { tms } = fakeTms(ok(), arrakis(null, null));
    await run(gh, tms, IN_TMUX, ["34"]);
    const out = stdout();
    expect(out.indexOf("#12 Spice quotas for Arrakis")).toBeGreaterThan(-1);
    expect(out.indexOf("#12 Spice quotas for Arrakis")).toBeLessThan(out.indexOf("#31 Count the harvesters"));
    // The arc's neighbours are the other contexts in the repository.
    expect(out).toContain("#9 — Water discipline");
    expect(out).toContain(`adopt.ts title 12 "<text>"`);
    expect(out).toContain(`adopt.ts title 31 "<text>"`);
  });

  test("nothing to give a title prints nothing", async () => {
    const { gh } = fakeGh();
    const { tms } = fakeTms(ok(), arrakis("Spice quotas", "Harvester count"));
    await run(gh, tms, IN_TMUX, ["34"]);
    expect(printed()).toEqual([]);
  });

  test("a failed adopt lists nothing and prints nothing", async () => {
    const { gh } = fakeGh();
    const { tms, calls } = fakeTms({ exitCode: 1, stdout: "", stderr: "no session" }, arrakis(null, null));
    await run(gh, tms, IN_TMUX, ["34"]);
    expect(calls).toEqual([["context", "adopt", "arrakis / #12 / #31"]]);
    expect(printed()).toEqual([]);
  });

  test("a list whose contexts have no title field prints nothing", async () => {
    const { gh } = fakeGh();
    const bare = arrakis(null, null);
    const strip = (c: Context): Context => ({ ...c, title: undefined as never, contexts: c.contexts.map(strip) });
    const { tms } = fakeTms(ok(), bare.map(strip));
    await run(gh, tms, IN_TMUX, ["34"]);
    expect(printed()).toEqual([]);
  });

  test("a list that is not JSON prints nothing", async () => {
    const { gh } = fakeGh();
    const tms: Tms = async (args) => (args[1] === "list" ? ok("usage: tms") : ok());
    await expect(run(gh, tms, IN_TMUX, ["34"])).resolves.toBe(0);
    expect(printed()).toEqual([]);
  });
});

describe("Scenario: The harness script stays silent with an older tms", () => {
  /** The same context as a tms from before the rename lists it: `name` and `description`. */
  const older = (c: Context): unknown => {
    const { contextKey, title, contexts, ...rest } = c;
    return { name: contextKey, description: title, ...rest, contexts: contexts.map(older) };
  };
  /** A tms whose list gives name and description, with no title anywhere. */
  const olderTms = () => fakeTms(ok(), arrakis(null, null).map(older) as Context[]);

  test("the adopt prints nothing and exits 0", async () => {
    const { gh } = fakeGh();
    const { tms, calls } = olderTms();
    await expect(run(gh, tms, IN_TMUX, ["34"])).resolves.toBe(0);
    expect(calls).toEqual([
      ["context", "adopt", "arrakis / #12 / #31"],
      ["context", "list", "--json"],
    ]);
    expect(printed()).toEqual([]);
  });

  test("title finds no level, so it sets nothing, prints nothing and exits 0", async () => {
    const { gh } = fakeGh();
    const { tms, calls } = olderTms();
    await expect(run(gh, tms, IN_TMUX, ["title", "31", "Harvester count"])).resolves.toBe(0);
    expect(calls).toEqual([["context", "list", "--json"]]);
    expect(printed()).toEqual([]);
  });
});

describe("Scenario: Outside tmux nothing is called", () => {
  for (const env of [{}, { TMUX: "" }, { TMUX: "" , TMUX_PANE: "%3" }]) {
    test(`with TMUX ${JSON.stringify(env.TMUX)}`, async () => {
      const { gh, calls: ghCalls } = fakeGh();
      const { tms, calls: tmsCalls } = fakeTms();
      await run(gh, tms, env as Record<string, string>, ["34"]);
      expect(ghCalls).toEqual([]);
      expect(tmsCalls).toEqual([]);
      expect(printed()).toEqual([]);
    });
  }
});

describe("a TMUX with no pane", () => {
  test("adopts nothing, since tms would pick a session that may not be the caller's", async () => {
    const { gh, calls: ghCalls } = fakeGh();
    const { tms, calls } = fakeTms();
    await run(gh, tms, { TMUX: IN_TMUX.TMUX, TMUX_PANE: "" }, ["34"]);
    expect(ghCalls).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe("Scenario: A tms that cannot adopt is passed over", () => {
  test("a tms that exits 2 with a usage text", async () => {
    const { gh } = fakeGh();
    const { tms, calls } = fakeTms({ exitCode: 2, stdout: "", stderr: "usage: tms [list|tree]\n" });
    await expect(run(gh, tms, IN_TMUX, ["34"])).resolves.toBe(0);
    expect(calls).toHaveLength(1);
    expect(printed()).toEqual([]);
  });

  test("no tms on PATH: gh is not called either", async () => {
    const { gh, calls } = fakeGh();
    await expect(run(gh, null, IN_TMUX, ["34"])).resolves.toBe(0);
    expect(calls).toEqual([]);
    expect(printed()).toEqual([]);
  });

  test("a gh that fails: tms is not called", async () => {
    const { gh } = fakeGh({ fail: true });
    const { tms, calls } = fakeTms();
    await expect(run(gh, tms, IN_TMUX, ["34"])).resolves.toBe(0);
    expect(calls).toEqual([]);
    expect(printed()).toEqual([]);
  });

  test("a gh that fails on an issue of the chain: tms is not called", async () => {
    const { gh } = fakeGh();
    const { tms, calls } = fakeTms();
    await expect(run(gh, tms, IN_TMUX, ["99"])).resolves.toBe(0);
    expect(calls).toEqual([]);
    expect(printed()).toEqual([]);
  });

  test("a tms runner that throws", async () => {
    const { gh } = fakeGh();
    const tms: Tms = async () => {
      throw new Error("spawn failed");
    };
    await expect(run(gh, tms, IN_TMUX, ["34"])).resolves.toBe(0);
    expect(printed()).toEqual([]);
  });

  for (const args of [[], ["1e1"], ["0x22"], [" 34 "], ["0"]]) {
    test(`an argument that is not an issue number: ${JSON.stringify(args)}`, async () => {
      const { gh, calls } = fakeGh();
      const { tms } = fakeTms();
      await expect(run(gh, tms, IN_TMUX, args)).resolves.toBe(0);
      expect(calls).toEqual([]);
    });
  }

  test("an issue that is no level and no saga, such as an ADR: tms is not called", async () => {
    const { gh } = fakeGh();
    const { tms, calls } = fakeTms();
    await run(gh, tms, IN_TMUX, ["7"]);
    expect(calls).toEqual([]);
  });
});

describe("Scenario: A title is set", () => {
  test("tms is called with context title, the chapter's path and the text", async () => {
    // Given the chapter's context has no title
    const { gh } = fakeGh();
    const { tms, calls } = fakeTms(ok(), arrakis("Spice quotas", null));
    // When "title <chapter> 'Harvester count'" is run
    await expect(run(gh, tms, IN_TMUX, ["title", "31", "Harvester count"])).resolves.toBe(0);
    // Then tms is called with "context title", the chapter's path and that text
    expect(calls).toEqual([
      ["context", "list", "--json"],
      ["context", "title", "arrakis / #12 / #31", "Harvester count"],
    ]);
    expect(printed()).toEqual([]);
  });

  test("an arc's level is given its title at the arc's path, and the text is trimmed", async () => {
    const { gh } = fakeGh();
    const { tms, calls } = fakeTms(ok(), arrakis(null, null));
    await run(gh, tms, IN_TMUX, ["title", "12", "  Spice quotas  "]);
    expect(calls.at(-1)).toEqual(["context", "title", "arrakis / #12", "Spice quotas"]);
  });

  test("an unquoted text is taken whole", async () => {
    const { gh } = fakeGh();
    const { tms, calls } = fakeTms(ok(), arrakis("Spice quotas", null));
    await run(gh, tms, IN_TMUX, ["title", "31", "Harvester", "count"]);
    expect(calls.at(-1)).toEqual(["context", "title", "arrakis / #12 / #31", "Harvester count"]);
  });

  test("a text of exactly 30 characters is taken", async () => {
    const { gh } = fakeGh();
    const { tms, calls } = fakeTms(ok(), arrakis("Spice quotas", null));
    await expect(run(gh, tms, IN_TMUX, ["title", "31", "x".repeat(30)])).resolves.toBe(0);
    expect(calls.at(-1)).toEqual(["context", "title", "arrakis / #12 / #31", "x".repeat(30)]);
  });

  test("a scene is not a level: nothing is given a title", async () => {
    const { gh } = fakeGh();
    const { tms, calls } = fakeTms(ok(), arrakis("Spice quotas", null));
    await expect(run(gh, tms, IN_TMUX, ["title", "34", "Weigh it"])).resolves.toBe(0);
    expect(calls).toEqual([]);
  });

  test("a level tms does not list: nothing is given a title, and nothing is said", async () => {
    const { gh } = fakeGh();
    const { tms, calls } = fakeTms(ok(), []);
    await expect(run(gh, tms, IN_TMUX, ["title", "31", "Harvester count"])).resolves.toBe(0);
    expect(calls).toEqual([["context", "list", "--json"]]);
    expect(printed()).toEqual([]);
  });

  test("outside tmux, without tms, or when gh fails: silent, exit 0", async () => {
    const { tms, calls } = fakeTms(ok(), arrakis(null, null));
    await expect(run(fakeGh().gh, tms, {}, ["title", "31", "Harvester count"])).resolves.toBe(0);
    await expect(run(fakeGh().gh, null, IN_TMUX, ["title", "31", "Harvester count"])).resolves.toBe(0);
    await expect(run(fakeGh({ fail: true }).gh, tms, IN_TMUX, ["title", "31", "Harvester count"])).resolves.toBe(0);
    expect(calls).toEqual([]);
    expect(printed()).toEqual([]);
  });
});

describe("the subcommand that used to set a description", () => {
  test("is no subcommand: nothing is called or said, exit 0", async () => {
    const { gh, calls: ghCalls } = fakeGh();
    const { tms, calls } = fakeTms(ok(), arrakis(null, null));
    await expect(run(gh, tms, IN_TMUX, ["describe", "31", "Harvester count"])).resolves.toBe(0);
    expect(calls).toEqual([]);
    expect(ghCalls).toEqual([]);
    expect(printed()).toEqual([]);
  });
});

describe("Scenario: A long title is refused", () => {
  test("31 characters: tms is not called, stderr names 30 and 31, exit 1", async () => {
    const { gh, calls: ghCalls } = fakeGh();
    const { tms, calls } = fakeTms(ok(), arrakis(null, null));
    await expect(run(gh, tms, IN_TMUX, ["title", "31", "x".repeat(31)])).resolves.toBe(1);
    expect(calls).toEqual([]);
    expect(ghCalls).toEqual([]);
    const errors = spies[1]!.mock.calls.map((call) => call.join(" "));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBe("adopt.ts title: a title is 1 to 30 characters; this one is 31.");
    expect(spies[0]!.mock.calls).toEqual([]);
  });

  for (const text of ["", "   "]) {
    test(`an empty text ${JSON.stringify(text)} is refused the same way`, async () => {
      const { tms, calls } = fakeTms(ok(), arrakis(null, null));
      await expect(run(fakeGh().gh, tms, IN_TMUX, ["title", "31", text])).resolves.toBe(1);
      expect(calls).toEqual([]);
      expect(spies[1]!.mock.calls).toHaveLength(1);
    });
  }
});

describe("Scenario: An existing title is kept", () => {
  test("context title is not called, the kept title is printed, exit 0", async () => {
    // Given the chapter's context has a title
    const { gh } = fakeGh();
    const { tms, calls } = fakeTms(ok(), arrakis("Spice quotas", "Harvester count"));
    // When "title" is run for it with another text
    await expect(run(gh, tms, IN_TMUX, ["title", "31", "Count the crawlers"])).resolves.toBe(0);
    // Then "context title" is not called, the kept title is printed
    expect(calls).toEqual([["context", "list", "--json"]]);
    expect(stdout()).toBe("#31 keeps its title: Harvester count\n");
  });
});
