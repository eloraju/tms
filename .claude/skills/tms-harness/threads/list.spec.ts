import { describe, expect, test } from "bun:test";
import { comment, failingGh, fakeGh, LINK, onePage, threadNode, threadsPage } from "./fake-gh.ts";
import { MARK } from "../comments/mark.ts";
import { list } from "./list.ts";

describe("list", () => {
  // Two pages; T2 and T4 are resolved.
  function twoPages() {
    return fakeGh((call) => {
      expect(call.query).toContain("reviewThreads");
      expect(call.vars.pr).toBe("42");
      if (call.vars.after === undefined) {
        return threadsPage(
          [
            threadNode("T1", {
              comments: onePage([
                comment("stilgar", "Finding: the count is off by one", `${LINK}11`),
                comment("chani", "Fix: abc1234", `${LINK}12`),
              ]),
            }),
            threadNode("T2", { isResolved: true }),
          ],
          "CURSOR1",
        );
      }
      expect(call.vars.after).toBe("CURSOR1");
      return threadsPage([
        threadNode("T3", {
          path: "README.md",
          // What GitHub returns for a thread on the file.
          subjectType: "FILE",
          line: 1,
          originalLine: 1,
          comments: onePage([
            comment("stilgar", "Finding: says nothing about worms", `${LINK}31`),
            comment("chani", "Disagree: it does, in the second section"),
            comment("stilgar", "Still disagree: that section is about spice"),
          ]),
        } as never),
        threadNode("T4", {
          isResolved: true,
          comments: onePage([
            comment("stilgar", "Finding: typo"),
            comment("chani", "Fix: def5678"),
            comment("stilgar", "Accepted: thanks"),
          ]),
        }),
      ]);
    });
  }

  test("returns every unresolved thread from both pages, with file, line and replies", async () => {
    const { gh, calls } = twoPages();
    const threads = await list(gh, 42);
    expect(calls).toHaveLength(2);
    expect(threads).toEqual([
      {
        id: "T1",
        url: `${LINK}11`,
        file: "src/spice.ts",
        line: 7,
        resolved: false,
        replies: [
          { author: "stilgar", ours: false, body: "Finding: the count is off by one" },
          { author: "chani", ours: false, body: "Fix: abc1234" },
        ],
        lastWord: "Fix:",
      },
      {
        id: "T3",
        url: `${LINK}31`,
        file: "README.md",
        line: null,
        resolved: false,
        replies: [
          { author: "stilgar", ours: false, body: "Finding: says nothing about worms" },
          { author: "chani", ours: false, body: "Disagree: it does, in the second section" },
          { author: "stilgar", ours: false, body: "Still disagree: that section is about spice" },
        ],
        lastWord: "Still disagree:",
      },
    ]);
  });

  test("says which replies are ours by the mark, and shows none of their bodies with it", async () => {
    const { gh } = fakeGh(() =>
      threadsPage([
        threadNode("T1", {
          comments: onePage([
            comment("stilgar", `Finding: the count is off by one\n${MARK}`),
            comment("stilgar", "Can you say more?"),
            comment("stilgar", `Fix: abc1234\n\n${MARK}\n`),
          ]),
        }),
      ]),
    );
    const [thread] = await list(gh, 42);
    expect(thread!.replies).toEqual([
      { author: "stilgar", ours: true, body: "Finding: the count is off by one" },
      { author: "stilgar", ours: false, body: "Can you say more?" },
      { author: "stilgar", ours: true, body: "Fix: abc1234" },
    ]);
    expect(thread!.lastWord).toBe("Fix:");
  });

  test("gives each thread the link to its first comment", async () => {
    const { gh, calls } = fakeGh(() =>
      threadsPage([
        threadNode("T1", {
          comments: onePage([
            comment("stilgar", "Finding: the count is off by one", `${LINK}1`),
            comment("chani", "Fix: abc1234", `${LINK}2`),
          ]),
        }),
      ]),
    );
    const [thread] = await list(gh, 42);
    expect(thread!.url).toBe(`${LINK}1`);
    expect(calls[0]!.query).toMatch(/comments\(first:100\)\{.*nodes\{[^}]*\}[^{}]*\burl\b[^{}]*\}/);
  });

  test("keeps the first comment's link when the replies span pages", async () => {
    const { gh } = fakeGh((call) => {
      if (call.query.includes("reviewThreads")) {
        return threadsPage([
          threadNode("T1", {
            comments: {
              pageInfo: { hasNextPage: true, endCursor: "C1" },
              nodes: [comment("stilgar", "Finding: long story", `${LINK}1`)],
            },
          }),
        ]);
      }
      return { node: { comments: onePage([comment("chani", "Fix: abc1234", `${LINK}2`)]) } };
    });
    expect((await list(gh, 42))[0]!.url).toBe(`${LINK}1`);
  });

  test("lists a thread that has no comment, with no link", async () => {
    const { gh } = fakeGh(() => threadsPage([threadNode("T1", { comments: onePage([]) })]));
    expect(await list(gh, 42)).toMatchObject([{ id: "T1", url: null, replies: [], lastWord: null }]);
  });

  test("asks gh to fill in the repository", async () => {
    const { gh, calls } = twoPages();
    await list(gh, 42);
    expect(calls[0]!.vars).toMatchObject({ owner: "{owner}", repo: "{repo}" });
  });

  test("returns the resolved threads too when all are asked for", async () => {
    const { gh } = twoPages();
    const threads = await list(gh, 42, { all: true });
    expect(threads.map((t) => [t.id, t.resolved, t.lastWord])).toEqual([
      ["T1", false, "Fix:"],
      ["T2", true, "Finding:"],
      ["T3", false, "Still disagree:"],
      ["T4", true, "Accepted:"],
    ]);
  });

  test("gives Sent back as the last word of a ruled thread that was sent back", async () => {
    const { gh } = fakeGh(() =>
      threadsPage([
        threadNode("T1", {
          comments: onePage([
            comment("stilgar", "Finding: the count is off by one"),
            comment("chani", "Disagree: the count starts at one"),
            comment("stilgar", "Still disagree: the first sandworm is counted twice"),
            comment("jessica", "Ruling: the implementing session is right"),
            comment("leto", "Sent back: the first sandworm is counted twice, fix it"),
          ]),
        }),
      ]),
    );
    expect((await list(gh, 42))[0]!.lastWord).toBe("Sent back:");
  });

  test("has no first word for a last reply that is not on the list", async () => {
    const { gh } = fakeGh(() =>
      threadsPage([
        threadNode("T1", {
          comments: onePage([
            comment("stilgar", "Finding: unclear name"),
            comment("chani", "Fixed it, see the last commit"),
          ]),
        }),
      ]),
    );
    expect((await list(gh, 42))[0]!.lastWord).toBeNull();
  });

  test("reads every page of a long thread's replies", async () => {
    const { gh, calls } = fakeGh((call) => {
      if (call.query.includes("reviewThreads")) {
        return threadsPage([
          threadNode("T1", {
            comments: {
              pageInfo: { hasNextPage: true, endCursor: "C1" },
              nodes: [comment("stilgar", "Finding: long story")],
            },
          }),
        ]);
      }
      expect(call.vars).toEqual({ thread: "T1", after: "C1" });
      return { node: { comments: onePage([comment("chani", "Fix: abc1234")]) } };
    });
    const [thread] = await list(gh, 42);
    expect(calls).toHaveLength(2);
    expect(thread!.replies.map((r) => r.body)).toEqual(["Finding: long story", "Fix: abc1234"]);
    expect(thread!.lastWord).toBe("Fix:");
  });

  test("gives the original line of an outdated thread", async () => {
    const { gh } = fakeGh(() =>
      threadsPage([threadNode("T1", { line: null, originalLine: 12 } as never)]),
    );
    expect((await list(gh, 42))[0]!.line).toBe(12);
  });

  test("fails for a PR that does not exist", async () => {
    const { gh } = fakeGh(() => ({ repository: { pullRequest: null } }));
    await expect(list(gh, 42)).rejects.toThrow("there is no PR #42");
  });
});

describe("list with a failing gh call", () => {
  test("fails with gh's message", async () => {
    const message = "GraphQL: Could not resolve to a node with the global id of 'T1'";
    await expect(list(failingGh(message).gh, 42)).rejects.toThrow(message);
  });
});
