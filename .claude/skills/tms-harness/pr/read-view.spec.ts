import { expect, test } from "bun:test";
import { fakeGh } from "../comments/fake-gh.ts";
import { comment, commit, emptyPr, ghAnswer, ourComment, ourCommit, review, threadComment, URL } from "./fake-pr.ts";
import { isOurCommit, readView } from "./read-view.ts";

test("every comment, review, review comment and commit is an item, each marked ours or not", async () => {
  const pr = emptyPr();
  pr.comments.push(comment("jessica", "Walk without rhythm"), ourComment("Answer: the second worm"));
  pr.reviews.push(review("gurney", "Approve with one nit", "COMMENTED"));
  pr.threadComments.push(threadComment("gurney", "Finding: the shield is too slow"));
  pr.commits.push(commit("feat: a thumper"), ourCommit("fix: the thumper's rhythm"));
  const { gh, calls } = fakeGh((args) => ghAnswer(pr, args));

  const view = await readView(gh, 7);

  expect(calls[0]).toEqual(["pr", "view", "7", "--json", "url,state,comments,reviews,commits"]);
  expect(calls[1]).toEqual(["api", "--paginate", "--slurp", "repos/{owner}/{repo}/pulls/7/comments?per_page=100"]);
  expect(view.url).toBe(URL);
  expect(view.state).toBe("OPEN");
  expect(view.items.map((i) => [i.kind, i.author, i.text, i.ours])).toEqual([
    ["comment", "jessica", "Walk without rhythm", false],
    ["comment", "jessica", "Answer: the second worm", true],
    ["review", "gurney", "Approve with one nit", false],
    ["thread comment", "gurney", "Finding: the shield is too slow", false],
    ["commit", "jessica", "feat: a thumper", false],
    ["commit", "jessica", "fix: the thumper's rhythm", true],
  ]);
  expect(new Set(view.items.map((i) => i.id)).size).toBe(6);
  expect(view.items[4]!.url).toBe(`${URL}/commits/${pr.commits[0]!.oid}`);
});

test("a review with no body that only commented is left to its review comments; an approval with none is news", async () => {
  const pr = emptyPr();
  pr.reviews.push(review("gurney", "", "COMMENTED"), review("gurney", "", "APPROVED"), review("gurney", "", "CHANGES_REQUESTED"));
  const { gh } = fakeGh((args) => ghAnswer(pr, args));

  const view = await readView(gh, 7);

  expect(view.items.map((i) => i.text)).toEqual(["approved", "changes requested"]);
});

test("a pending review is left out, so its id is new once it is submitted", async () => {
  const pr = emptyPr();
  const pending = review("gurney", "", "PENDING");
  pr.reviews.push(pending);
  const { gh } = fakeGh((args) => ghAnswer(pr, args));

  expect((await readView(gh, 7)).items).toEqual([]);
  pending.state = "CHANGES_REQUESTED";
  expect((await readView(gh, 7)).items.map((i) => i.id)).toEqual([`review:${pending.id}`]);
});

test("a PR gh cannot read is refused with what gh said and a hint", async () => {
  const { gh } = fakeGh(() => ({ exitCode: 1, stdout: "", stderr: "no pull requests found for branch \"99\"" }));

  await expect(readView(gh, 99)).rejects.toThrow('gh cannot read PR #99: no pull requests found for branch "99"; is there a PR #99 in this repository?');
});

test("a gh that did not start is not taken for a PR that is not there", async () => {
  const { gh } = fakeGh(() => ({ exitCode: -1, stdout: "", stderr: "gh pr view did not start, or was stopped before it ended: executable file not found" }));

  await expect(readView(gh, 7)).rejects.toThrow(/executable file not found$/);
});

test("a gh too old for --slurp is told to upgrade", async () => {
  const pr = emptyPr();
  const { gh } = fakeGh((args) => (args[0] === "api" ? { exitCode: 1, stdout: "", stderr: "unknown flag: --slurp" } : ghAnswer(pr, args)));

  await expect(readView(gh, 7)).rejects.toThrow("gh cannot read the review comments of PR #7: unknown flag: --slurp; this tool needs gh 2.48 or later, so upgrade gh");
});

test("review comments gh cannot read are refused", async () => {
  const pr = emptyPr();
  const { gh } = fakeGh((args) => (args[0] === "api" ? { exitCode: 1, stdout: "", stderr: "HTTP 502" } : ghAnswer(pr, args)));

  await expect(readView(gh, 7)).rejects.toThrow("gh cannot read the review comments of PR #7: HTTP 502");
});

test("a state that is none of the three is refused", async () => {
  const pr = { ...emptyPr(), state: "DRAFTED" };
  const { gh } = fakeGh((args) => ghAnswer(pr, args));

  await expect(readView(gh, 7)).rejects.toThrow('gh gave PR #7 the state "DRAFTED"');
});

test("a commit is ours by the harness's trailer, in any case, and not by a mention of Claude", () => {
  expect(isOurCommit("fix: x\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>")).toBe(true);
  expect(isOurCommit("fix: x\n\nco-authored-by: Claude Sonnet <noreply@anthropic.com>")).toBe(true);
  expect(isOurCommit("fix: x\n\nAsked Claude about it")).toBe(false);
  expect(isOurCommit("fix: x\n\nCo-Authored-By: Gurney Halleck <g@caladan.test>")).toBe(false);
});
