import { describe, expect, test } from "bun:test";
import { MARK } from "../comments/mark.ts";
import type { Gh } from "../shared.ts";
import { failingGh, fakeGh } from "./fake-gh.ts";
import { open } from "./open.ts";

describe("open", () => {
  function opening(reviewState: string, inReview = 1) {
    return fakeGh((call) => {
      if (call.query.includes("addPullRequestReviewThread")) {
        return {
          addPullRequestReviewThread: {
            thread: {
              id: "T9",
              comments: {
                nodes: [
                  {
                    pullRequestReview: {
                      id: "R1",
                      state: reviewState,
                      comments: { totalCount: inReview },
                    },
                  },
                ],
              },
            },
          },
        };
      }
      if (call.query.includes("submitPullRequestReview")) {
        return { submitPullRequestReview: { pullRequestReview: { id: "R1" } } };
      }
      return { repository: { pullRequest: { id: "PR_42" } } };
    });
  }

  test("creates one thread on the file when no line is given", async () => {
    const { gh, calls } = opening("COMMENTED");
    const result = await open(gh, 42, { path: "README.md", body: "says nothing about worms" });
    expect(result).toEqual({ id: "T9" });
    const created = calls.filter((c) => c.query.includes("addPullRequestReviewThread"));
    expect(created).toHaveLength(1);
    expect(created[0]!.vars).toEqual({
      pr: "PR_42",
      path: "README.md",
      body: "Finding: says nothing about worms\n<!-- tms-harness -->",
      subject: "FILE",
    });
    expect(calls).toHaveLength(2);
  });

  test("creates the thread on the line when one is given", async () => {
    const { gh, calls } = opening("COMMENTED");
    await open(gh, 42, { path: "src/spice.ts", line: 7, body: "off by one" });
    expect(calls[1]!.vars).toEqual({
      pr: "PR_42",
      path: "src/spice.ts",
      body: "Finding: off by one\n<!-- tms-harness -->",
      line: "7",
      subject: "LINE",
    });
  });

  test("does not repeat the first word when the body already has it", async () => {
    const { gh, calls } = opening("COMMENTED");
    await open(gh, 42, { path: "README.md", body: "Finding: says nothing about worms" });
    expect(calls[1]!.vars.body).toBe("Finding: says nothing about worms\n<!-- tms-harness -->");
  });

  test("submits the review when GitHub left the thread pending", async () => {
    const { gh, calls } = opening("PENDING");
    await open(gh, 42, { path: "README.md", body: "says nothing about worms" });
    expect(calls).toHaveLength(3);
    expect(calls[2]!.query).toContain("submitPullRequestReview");
    expect(calls[2]!.query).toContain("event:COMMENT");
    expect(calls[2]!.vars).toEqual({ review: "R1" });
  });

  test("does not submit a pending review that held other comments", async () => {
    const { gh, calls } = opening("PENDING", 3);
    await expect(open(gh, 42, { path: "README.md", body: "x" })).rejects.toThrow(
      "thread T9 was added to a pending review that already held other comments",
    );
    const message = await open(gh, 42, { path: "README.md", body: "x" }).catch(
      (e: Error) => e.message,
    );
    expect(message).toContain("if you submit it, this is published with it, so do not call this tool again");
    expect(message).toContain("if you discard it, this is deleted with it, so call this tool again");
    expect(calls.some((c) => c.query.includes("submitPullRequestReview"))).toBe(false);
  });

  test("names the pending thread when submitting its review fails", async () => {
    const gh: Gh = async (args) => {
      const query = args.find((a) => a.startsWith("query="))!;
      if (query.includes("submitPullRequestReview")) {
        return { exitCode: 1, stdout: "", stderr: "gh: rate limited" };
      }
      return opening("PENDING").gh(args);
    };
    const message = await open(gh, 42, { path: "README.md", body: "x" }).catch(
      (e: Error) => e.message,
    );
    expect(message).toContain("thread T9 was created but is still pending, in review R1");
    expect(message).toContain("gh: rate limited");
  });

  test("gives a first word in another case the list's spelling", async () => {
    const { gh, calls } = opening("COMMENTED");
    await open(gh, 42, { path: "README.md", body: "finding: says nothing about worms" });
    expect(calls[1]!.vars.body).toBe("Finding: says nothing about worms\n<!-- tms-harness -->");
  });

  test("fails when GitHub opens no thread", async () => {
    const { gh } = fakeGh((call) =>
      call.query.includes("addPullRequestReviewThread")
        ? { addPullRequestReviewThread: { thread: null } }
        : { repository: { pullRequest: { id: "PR_42" } } },
    );
    await expect(open(gh, 42, { path: "src/spice.ts", line: 900, body: "x" })).rejects.toThrow(
      "src/spice.ts:900",
    );
  });

  test("refuses an empty body without calling gh", async () => {
    const { gh, calls } = opening("COMMENTED");
    await expect(open(gh, 42, { path: "README.md", body: "  " })).rejects.toThrow("empty");
    await expect(open(gh, 42, { path: "README.md", body: MARK })).rejects.toThrow("the body is empty");
    expect(calls).toHaveLength(0);
  });
});

describe("open with a failing gh call", () => {
  test("fails with gh's message", async () => {
    const message = "GraphQL: Could not resolve to a node with the global id of 'T1'";
    await expect(open(failingGh(message).gh, 42, { path: "README.md", body: "x" })).rejects.toThrow(
      message,
    );
  });
});
