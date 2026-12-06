import { expect, test } from "bun:test";
import { fakeGh } from "../comments/fake-gh.ts";
import { serve, type Watch, type Watches } from "../shared.ts";
import { comment, emptyPr, ghAnswer, ourComment, type Fake } from "./fake-pr.ts";
import { prTools, unwatchTool, watchTool } from "./index.ts";

function memoryWatches(): Watches & { saved: Map<number, Watch> } {
  const saved = new Map<number, Watch>();
  return {
    saved,
    get: async (n) => saved.get(n),
    add: async (w) => void saved.set(w.number, w),
    remove: async (n) => saved.delete(n),
  };
}

const git = async () => ({ exitCode: 1, stdout: "", stderr: "git is not used" });

function call(fake: Fake, input: Record<string, unknown>, agentId?: string, watches = memoryWatches(), tool = watchTool) {
  const { gh, calls } = fakeGh((args) => ghAnswer(fake, args));
  return { out: serve(tool, { gh, git }, input, { agentId, watches }), watches, calls };
}

test("the group offers pr_watch and pr_unwatch", () => {
  expect(prTools.map((t) => t.name)).toEqual(["pr_watch", "pr_unwatch"]);
});

test("pr_watch reads the PR once, saves what is on it as seen, and answers at once", async () => {
  const fake = emptyPr();
  fake.comments.push(comment("jessica", "Walk without rhythm"), ourComment("Answer: the second worm"));
  const { out, watches, calls } = call(fake, { number: 7 });

  expect(await out).toEqual({ result: "Watching #7 every 120 seconds" });
  expect(calls.length).toBe(2);
  expect(watches.saved.get(7)).toEqual({ number: 7, intervalSeconds: 120, seen: fake.comments.map((c) => `comment:${c.id}`) });
});

test("pr_watch from a subagent saves the subagent, and takes an interval", async () => {
  const { out, watches } = call(emptyPr(), { number: 7, intervalSeconds: 45 }, "agent-12");

  expect(await out).toEqual({ result: "Watching #7 every 45 seconds" });
  expect(watches.saved.get(7)).toMatchObject({ agentId: "agent-12", intervalSeconds: 45 });
});

test("pr_watch on a PR already watched replaces the watch and says so", async () => {
  const watches = memoryWatches();
  await watches.add({ number: 7, intervalSeconds: 300, seen: [] });

  const { out } = call(emptyPr(), { number: 7 }, undefined, watches);

  expect(await out).toEqual({ result: "Watching #7 every 120 seconds, in place of the watch every 300 seconds" });
});

for (const state of ["MERGED", "CLOSED"]) {
  test(`pr_watch refuses a PR that is ${state.toLowerCase()} and saves nothing`, async () => {
    const { out, watches } = call({ ...emptyPr(), state }, { number: 7 });

    expect(await out).toEqual({ deny: `pr_watch: PR #7 is ${state.toLowerCase()}, so there is nothing to watch for: only an open PR is watched` });
    expect(watches.saved.size).toBe(0);
  });
}

test("pr_watch refuses a PR gh cannot read", async () => {
  const watches = memoryWatches();
  const { gh } = fakeGh(() => ({ exitCode: 1, stdout: "", stderr: "GraphQL: Could not resolve to a PullRequest with the number of 99." }));

  const out = await serve(watchTool, { gh, git }, { number: 99 }, { watches });

  expect("deny" in out && out.deny).toStartWith("pr_watch: gh cannot read PR #99: GraphQL: Could not resolve");
  expect("deny" in out && out.deny).toEndWith("is there a PR #99 in this repository?");
  expect(watches.saved.size).toBe(0);
});

test("pr_watch refuses an interval under 30 seconds before it reads anything", async () => {
  const { out, calls } = call(emptyPr(), { number: 7, intervalSeconds: 10 });

  expect(await out).toEqual({ deny: "pr_watch: intervalSeconds must be at least 30, got 10" });
  expect(calls.length).toBe(0);
});

test("pr_unwatch ends a watch, and says so for a PR with none", async () => {
  const watches = memoryWatches();
  await watches.add({ number: 7, intervalSeconds: 120, seen: [] });

  expect(await call(emptyPr(), { number: 7 }, undefined, watches, unwatchTool).out).toEqual({ result: "Stopped watching #7" });
  expect(watches.saved.size).toBe(0);
  expect(await call(emptyPr(), { number: 7 }, undefined, watches, unwatchTool).out).toEqual({ result: "There is no watch on #7" });
});
