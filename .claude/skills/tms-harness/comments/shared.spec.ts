import { describe, expect, test } from "bun:test";
import { fakeGh, postedBody, raw } from "./fake-gh.ts";
import { MARK } from "./mark.ts";
import { ensureKind, list, post } from "./shared.ts";

const made = { id: 501, html_url: "https://github.test/arrakis/issues/7#issuecomment-501" };
const KIND_OF_7 = ["api", "repos/{owner}/{repo}/issues/7"];

/** A fake gh where #7 is an issue (or a PR, with `pr`), and everything else is answered by `answer`. */
function ghFor(answer: (args: string[]) => unknown, { pr = false } = {}) {
  return fakeGh((args) => (args.join(" ") === KIND_OF_7.join(" ") ? (pr ? { number: 7, pull_request: {} } : { number: 7 }) : answer(args)));
}

describe("ensureKind", () => {
  test("a number of the kind asked for passes", async () => {
    await ensureKind(ghFor(() => null).gh, 7, "issue", "post");
    await ensureKind(ghFor(() => null, { pr: true }).gh, 7, "pr", "list");
  });

  test("a number of the other kind is refused, naming the tool for that kind and act", async () => {
    await expect(ensureKind(ghFor(() => null, { pr: true }).gh, 7, "issue", "list")).rejects.toThrow(
      "#7 is a PR, not an issue: call pr_comment_list for it",
    );
    await expect(ensureKind(ghFor(() => null).gh, 7, "pr", "post")).rejects.toThrow("#7 is an issue, not a PR: call issue_comment_post for it");
  });
});

describe("post", () => {
  // Scenario: A posted comment is marked as ours
  test('looks up the kind, then asks gh to post "Answer: yes" followed by the line of the mark', async () => {
    const { gh, calls } = ghFor(() => made);
    expect(await post(gh, "issue", { issue: 7, body: "Answer: yes" })).toEqual({ id: 501, url: made.html_url });
    expect(calls).toEqual([KIND_OF_7, ["api", "-X", "POST", "repos/{owner}/{repo}/issues/7/comments", "-f", "body=Answer: yes\n<!-- tms-harness -->"]]);
  });

  test("does not mark a body twice that already ends with the mark", async () => {
    const { gh, calls } = ghFor(() => made, { pr: true });
    await post(gh, "pr", { pr: 7, body: `Answer: yes\n${MARK}\n` });
    expect(postedBody(calls[1]!)).toBe(`Answer: yes\n${MARK}`);
  });

  test("refuses an empty body before it asks GitHub, saying nothing was posted", async () => {
    const { gh, calls } = ghFor(() => made);
    for (const body of ["", " \n ", MARK]) {
      await expect(post(gh, "issue", { issue: 7, body })).rejects.toThrow("Nothing was posted.");
    }
    expect(calls).toHaveLength(0);
  });

  test("a kind lookup that was stopped says nothing was posted, and not that it may have written", async () => {
    const { gh } = fakeGh(() => ({ exitCode: -1, stdout: "", stderr: "gh api repos/{owner}/{repo}/issues/7 did not start, or was stopped before it ended: timeout" }));
    const said = await post(gh, "issue", { issue: 7, body: "x" }).catch((e: Error) => e.message);
    expect(said).toBe("gh api repos/{owner}/{repo}/issues/7 did not start, or was stopped, before the post: timeout. Nothing was posted.");
  });

  test("a number GitHub does not know is refused with what gh said and what to check", async () => {
    const { gh } = fakeGh(() => ({ exitCode: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)\n" }));
    await expect(post(gh, "pr", { pr: 99999, body: "Answer: yes" })).rejects.toThrow(
      "gh: Not Found (HTTP 404); is there a PR #99999 in this repository? Nothing was posted.",
    );
  });

  test("a post whose output was cut may have posted, and does not say it did not", async () => {
    const { gh } = ghFor(() => ({ exitCode: -2, stdout: "", stderr: "the output of gh api -X is too long to read whole" }));
    const said = await post(gh, "issue", { issue: 7, body: "x" }).catch((e: Error) => e.message);
    expect(said).toBe(
      "the output of gh api -X is too long to read whole. The comment may have been posted, so call issue_comment_list with ours before you call issue_comment_post again.",
    );
  });

  test("a post GitHub failed on with a 5xx, or a reset, may have posted, and says what to check", async () => {
    for (const stderr of ["HTTP 502: Bad Gateway", "connection reset by peer"]) {
      const { gh } = ghFor(() => ({ exitCode: 1, stdout: "", stderr }), { pr: true });
      const said = await post(gh, "pr", { pr: 7, body: "x" }).catch((e: Error) => e.message);
      expect(said).toBe(`${stderr}. The comment may have been posted, so call pr_comment_list with ours before you call pr_comment_post again.`);
    }
  });

  test("a post GitHub refused with a 4xx says nothing was posted", async () => {
    const { gh } = ghFor(() => ({ exitCode: 1, stdout: "", stderr: "HTTP 422: Validation Failed" }));
    const said = await post(gh, "issue", { issue: 7, body: "x" }).catch((e: Error) => e.message);
    expect(said).toBe("HTTP 422: Validation Failed. Nothing was posted.");
  });

  test("a post whose answer is not JSON may have posted, and says what to check", async () => {
    const { gh } = fakeGh((args) => (args.includes("POST") ? { exitCode: 0, stdout: "{oops", stderr: "" } : { number: 7 }));
    const said = await post(gh, "issue", { issue: 7, body: "x" }).catch((e: Error) => e.message);
    expect(said).toBe(
      "gh returned something that is not JSON: {oops. The comment may have been posted, so call issue_comment_list with ours before you call issue_comment_post again.",
    );
  });

  test("an answer without the comment's id is refused", async () => {
    const { gh } = ghFor(() => ({}));
    await expect(post(gh, "issue", { issue: 7, body: "Answer: yes" })).rejects.toThrow("without the comment's id and URL. The comment may have been posted, so call issue_comment_list");
  });
});

describe("list", () => {
  test("looks up the kind, then reads every page with gh's pagination, oldest first, telling ours by the mark", async () => {
    const first = [
      raw("jessica", `Question: which worm?\n${MARK}`, "2026-12-04T08:00:00Z", 1),
      raw("jessica", "Run note: keep the spice flowing", "2026-12-04T08:01:00Z", 2),
    ];
    const second = [raw("jessica", `Answer: Shai-Hulud\n\n${MARK}\n`, "2026-12-04T08:02:00Z", 3)];
    const { gh, calls } = ghFor(() => [first, second]);

    const comments = await list(gh, "issue", 7);

    expect(calls).toEqual([KIND_OF_7, ["api", "--paginate", "--slurp", "repos/{owner}/{repo}/issues/7/comments?per_page=100"]]);
    expect(comments).toEqual([
      { id: 1, url: first[0]!.html_url, author: "jessica", created: "2026-12-04T08:00:00Z", ours: true, body: "Question: which worm?" },
      { id: 2, url: first[1]!.html_url, author: "jessica", created: "2026-12-04T08:01:00Z", ours: false, body: "Run note: keep the spice flowing" },
      { id: 3, url: second[0]!.html_url, author: "jessica", created: "2026-12-04T08:02:00Z", ours: true, body: "Answer: Shai-Hulud" },
    ]);
  });

  test("puts the comments oldest first whatever order the pages came in", async () => {
    const { gh } = ghFor(() => [[raw("a", "later", "2026-12-04T09:00:00Z", 9)], [raw("b", "earlier", "2026-12-04T08:00:00Z", 8)]], { pr: true });
    expect((await list(gh, "pr", 7)).map((c) => c.id)).toEqual([8, 9]);
  });

  test("with ours, only ours; with ours false, only the others'", async () => {
    const page = [raw("x", `ours\n${MARK}`, "2026-12-04T08:00:00Z", 1), raw("x", "theirs", "2026-12-04T08:01:00Z", 2)];
    const { gh } = ghFor(() => [page]);
    expect((await list(gh, "issue", 7, { ours: true })).map((c) => c.id)).toEqual([1]);
    expect((await list(gh, "issue", 7, { ours: false })).map((c) => c.id)).toEqual([2]);
  });

  test("lists a comment whose author is gone, and one with no body", async () => {
    const { gh } = ghFor(() => [[{ ...raw("x", "y", "2026-12-04T08:00:00Z", 1), user: null, body: null }]]);
    expect(await list(gh, "issue", 7)).toMatchObject([{ author: "ghost", ours: false, body: "" }]);
  });

  test("an issue with no comments lists none", async () => {
    const { gh } = ghFor(() => [[]]);
    expect(await list(gh, "issue", 7)).toEqual([]);
  });

  test("a failed gh is refused with what it said", async () => {
    const { gh } = fakeGh(() => ({ exitCode: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" }));
    await expect(list(gh, "issue", 99999)).rejects.toThrow("gh: Not Found (HTTP 404); is there an issue #99999 in this repository?");
  });

  test("a gh too old for --slurp is refused, saying to upgrade it", async () => {
    const { gh } = ghFor(() => ({ exitCode: 1, stdout: "", stderr: "unknown flag: --slurp" }));
    await expect(list(gh, "issue", 7)).rejects.toThrow("unknown flag: --slurp; this tool needs gh 2.48 or later, so upgrade gh");
  });

  test("an answer that is not a list of pages is refused", async () => {
    const { gh } = ghFor(() => [{ id: 1 }]);
    await expect(list(gh, "issue", 7)).rejects.toThrow("not a list of pages");
  });
});
