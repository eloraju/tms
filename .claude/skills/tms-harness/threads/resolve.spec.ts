import { describe, expect, test } from "bun:test";
import type { Gh } from "../shared.ts";
import { failingGh, fakeGh, type Call } from "./fake-gh.ts";
import { resolve } from "./resolve.ts";

describe("resolve", () => {
  // The last reply of each thread, by id.
  function withLastReplies(last: Record<string, string | null>) {
    return fakeGh((call) => {
      if (call.query.includes("resolveReviewThread")) {
        return { resolveReviewThread: { thread: { id: call.vars.thread, isResolved: true } } };
      }
      return Object.fromEntries(
        Object.entries(call.vars).map(([alias, id]) => {
          const body = last[id];
          return [alias, body == null ? {} : { id, comments: { nodes: [{ body }] } }];
        }),
      );
    });
  }
  const resolves = (calls: Call[]) => calls.filter((c) => c.query.includes("resolveReviewThread"));

  test("refuses when one thread was not accepted, and resolves neither", async () => {
    const { gh, calls } = withLastReplies({ T1: "Accepted: thanks", T2: "Fix: abc1234" });
    const message = await resolve(gh, ["T1", "T2"]).catch((e: Error) => e.message);
    expect(message).toContain("T2");
    expect(message).not.toContain("T1");
    expect(message).toContain("Accepted:");
    expect(resolves(calls)).toHaveLength(0);
  });

  test("refuses a thread whose last reply sent a ruling back", async () => {
    const { gh, calls } = withLastReplies({ T1: "Sent back: the count is still wrong" });
    await expect(resolve(gh, ["T1"])).rejects.toThrow("nothing resolved");
    expect(resolves(calls)).toHaveLength(0);
  });

  test("resolves each thread when all were accepted", async () => {
    const { gh, calls } = withLastReplies({ T1: "Accepted: thanks", T2: "Accepted: good" });
    expect(await resolve(gh, ["T1", "T2"])).toEqual({ resolved: ["T1", "T2"] });
    expect(resolves(calls).map((c) => c.vars.thread)).toEqual(["T1", "T2"]);
  });

  test("says how far it got when GitHub fails part of the way", async () => {
    const accepted = withLastReplies({ T1: "Accepted: a", T2: "Accepted: b", T3: "Accepted: c" });
    const gh: Gh = async (args) =>
      args.includes("thread=T2")
        ? { exitCode: 1, stdout: "", stderr: "gh: rate limited" }
        : accepted.gh(args);
    const message = await resolve(gh, ["T1", "T2", "T3"]).catch((e: Error) => e.message);
    expect(message).toBe("gh: rate limited; failed on T2; resolved before it: T1; not tried: T3");
  });

  test("resolves a thread named twice only once", async () => {
    const { gh, calls } = withLastReplies({ T1: "Accepted: thanks" });
    await resolve(gh, ["T1", "T1"]);
    expect(resolves(calls)).toHaveLength(1);
  });

  test("refuses an id that is not a review thread, and resolves nothing", async () => {
    const { gh, calls } = withLastReplies({ T1: "Accepted: thanks", X9: null });
    await expect(resolve(gh, ["T1", "X9"])).rejects.toThrow("X9 is not a review thread");
    expect(resolves(calls)).toHaveLength(0);
  });

  test("refuses to run with no thread", async () => {
    const { gh, calls } = withLastReplies({});
    await expect(resolve(gh, [])).rejects.toThrow("at least one thread");
    expect(calls).toHaveLength(0);
  });
});

describe("resolve with a failing gh call", () => {
  test("fails with gh's message, after one call", async () => {
    const message = "GraphQL: Could not resolve to a node with the global id of 'T1'";
    const failing = failingGh(message);
    await expect(resolve(failing.gh, ["T1"])).rejects.toThrow(message);
    expect(failing.calls).toBe(1);
  });
});
