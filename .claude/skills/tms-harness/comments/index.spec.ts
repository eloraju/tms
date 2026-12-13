// The comment tools through their handlers, answered as the mod answers
// them, with a fake gh.
import { describe, expect, test } from "bun:test";
import { serve, type Git, type Input } from "../shared.ts";
import { fakeGh, postedBody, raw } from "./fake-gh.ts";
import { commentTools } from "./index.ts";
import { MARK } from "./mark.ts";

// The comment tools never run git.
const git: Git = async () => {
  throw new Error("a comment tool ran git");
};

const tool = (name: string) => commentTools.find((t) => t.name === name)!;

/** What GitHub's issues endpoint says of a number: 10 is a PR, every other number an issue. */
const PR_NUMBERS = new Set([10, 42]);
function kind(args: string[]): unknown {
  const n = Number(/^repos\/\{owner\}\/\{repo\}\/issues\/(\d+)$/.exec(args[1] ?? "")?.[1]);
  if (args[0] !== "api" || args.length !== 2 || !n) return undefined;
  return PR_NUMBERS.has(n) ? { number: n, pull_request: { url: `https://github.test/pulls/${n}` } } : { number: n };
}

/** A fake gh that answers the kind lookup as above, and everything else with `answer`. */
function call(name: string, answer: (args: string[]) => unknown, input: Input) {
  const { gh, calls } = fakeGh((args) => kind(args) ?? answer(args));
  return { out: serve(tool(name), { gh, git }, input), calls };
}

const posts = (calls: string[][]) => calls.filter((a) => a.includes("POST"));

describe("the handlers", () => {
  // Scenario: Entry 1, a comment tool refuses the wrong kind
  test("issue_comment_post for a PR and pr_comment_list for an issue are refused, post nothing and name the right tool; pr_comment_post for the PR posts with the mark", async () => {
    const made = raw("jessica", "", "2026-12-04T08:05:00Z", 501);
    const answer = (args: string[]) => (args.includes("POST") ? made : [[]]);

    const wrongPost = call("issue_comment_post", answer, { issue: 10, body: "Answer: the second worm" });
    const refused = await wrongPost.out;
    expect(refused).toEqual({
      deny: "issue_comment_post: #10 is a PR, not an issue: call pr_comment_post for it. Nothing was posted.",
    });
    expect(posts(wrongPost.calls)).toEqual([]);

    const wrongList = call("pr_comment_list", answer, { pr: 11 });
    expect(await wrongList.out).toEqual({
      deny: "pr_comment_list: #11 is an issue, not a PR: call issue_comment_list for it.",
    });
    expect(wrongList.calls.filter((a) => a.includes("--paginate"))).toEqual([]);

    const right = call("pr_comment_post", answer, { pr: 10, body: "Answer: the second worm" });
    expect(await right.out).toEqual({ result: JSON.stringify({ id: 501, url: made.html_url }, null, 2) });
    expect(posts(right.calls)).toHaveLength(1);
    expect(postedBody(posts(right.calls)[0]!)).toBe(`Answer: the second worm\n${MARK}`);
  });

  test("each kind is checked before anything else is asked of GitHub", async () => {
    for (const [name, input] of [
      ["issue_comment_post", { issue: 11, body: "x" }],
      ["pr_comment_list", { pr: 10 }],
    ] as const) {
      const { out, calls } = call(name, (args) => (args.includes("POST") ? raw("x", "y") : [[]]), input);
      await out;
      expect(calls[0]).toEqual(["api", `repos/{owner}/{repo}/issues/${input.issue ?? input.pr}`]);
      expect(calls).toHaveLength(2);
    }
  });

  test("the other two refuse the other kind the same way", async () => {
    expect(await call("issue_comment_list", () => [[]], { issue: 10 }).out).toEqual({
      deny: "issue_comment_list: #10 is a PR, not an issue: call pr_comment_list for it.",
    });
    expect(await call("pr_comment_post", () => raw("x", "y"), { pr: 11, body: "x" }).out).toEqual({
      deny: "pr_comment_post: #11 is an issue, not a PR: call issue_comment_post for it. Nothing was posted.",
    });
  });

  test("issue_comment_post posts on an issue, and issue_comment_list lists it", async () => {
    const made = raw("jessica", "", "2026-12-04T08:05:00Z", 7);
    const page = [raw("jessica", `Answer: yes\n${MARK}`, "2026-12-04T08:00:00Z", 1)];
    const posted = call("issue_comment_post", () => made, { issue: 11, body: "Answer: yes" });
    expect(await posted.out).toEqual({ result: JSON.stringify({ id: 7, url: made.html_url }, null, 2) });
    expect(posts(posted.calls)[0]).toContain("repos/{owner}/{repo}/issues/11/comments");

    const listed = await call("issue_comment_list", () => [page], { issue: 11 }).out;
    if (!("result" in listed)) throw new Error(listed.deny);
    expect(JSON.parse(listed.result)).toMatchObject([{ id: 1, ours: true, body: "Answer: yes" }]);
  });

  // The chapter scenario "Our comments are told apart from other people's",
  // end to end through the handlers: one comment posted with
  // pr_comment_post, one the developer wrote on GitHub, and pr_comment_list
  // tells them apart.
  test("pr_comment_list tells the comment posted with pr_comment_post from the developer's", async () => {
    const onGitHub: ReturnType<typeof raw>[] = [raw("jessica", "Run note: no spice on Sundays", "2026-12-04T08:00:00Z", 1)];
    const gh = (args: string[]) => {
      if (args.includes("POST")) {
        const made = raw("jessica", postedBody(args), "2026-12-04T08:05:00Z", 2);
        onGitHub.push(made);
        return made;
      }
      return [onGitHub];
    };

    const posted = await call("pr_comment_post", gh, { pr: 42, body: "Fix: abc1234" }).out;
    if (!("result" in posted)) throw new Error(posted.deny);
    expect(JSON.parse(posted.result)).toEqual({ id: 2, url: onGitHub[1]!.html_url });

    const listed = await call("pr_comment_list", gh, { pr: 42 }).out;
    if (!("result" in listed)) throw new Error(listed.deny);
    const [developers, mine] = JSON.parse(listed.result);
    expect(developers).toMatchObject({ id: 1, ours: false, body: "Run note: no spice on Sundays" });
    expect(mine).toMatchObject({ id: 2, ours: true, body: "Fix: abc1234" });
  });

  test("pr_comment_list: of one comment ending in the mark and one without, the first is ours, and neither body shows the mark", async () => {
    const page = [raw("jessica", `Answer: yes\n${MARK}`, "2026-12-04T08:00:00Z", 1), raw("jessica", "Looks good", "2026-12-04T08:01:00Z", 2)];
    const out = await call("pr_comment_list", () => [page], { pr: 42 }).out;
    if (!("result" in out)) throw new Error(out.deny);
    const listed = JSON.parse(out.result);
    expect(listed.map((c: { ours: boolean }) => c.ours)).toEqual([true, false]);
    expect(listed.map((c: { body: string }) => c.body)).toEqual(["Answer: yes", "Looks good"]);
  });

  test("the list tools pass ours on", async () => {
    const page = [raw("x", `ours\n${MARK}`, "2026-12-04T08:00:00Z", 1), raw("x", "theirs", "2026-12-04T08:01:00Z", 2)];
    for (const [name, input] of [["pr_comment_list", { pr: 42, ours: false }], ["issue_comment_list", { issue: 11, ours: false }]] as const) {
      const out = await call(name, () => [page], input).out;
      if (!("result" in out)) throw new Error(out.deny);
      expect(JSON.parse(out.result).map((c: { id: number }) => c.id)).toEqual([2]);
    }
  });

  test("bad input is refused, naming the tool, before GitHub; a post tool says nothing was posted", async () => {
    const refusals: [string, Input, string][] = [
      ["pr_comment_post", { pr: 42 }, "pr_comment_post: body must be a string that is not empty, got nothing. Nothing was posted."],
      ["issue_comment_post", { issue: 11, body: "" }, 'issue_comment_post: body must be a string that is not empty, got "". Nothing was posted.'],
      ["pr_comment_post", { pr: 42, body: MARK }, "pr_comment_post: the body is empty. Nothing was posted."],
      ["issue_comment_post", { issue: "11", body: "x" }, 'issue_comment_post: issue must be a whole number from 1 up, got "11". Nothing was posted.'],
      ["pr_comment_post", { number: 42, body: "x" }, "pr_comment_post: pr must be a whole number from 1 up, got nothing. Nothing was posted."],
      ["pr_comment_list", { pr: 0 }, "pr_comment_list: pr must be a whole number from 1 up, got 0"],
      ["issue_comment_list", { issue: 11, ours: "yes" }, 'issue_comment_list: ours must be true or false, got "yes"'],
    ];
    for (const [name, input, said] of refusals) {
      const { out, calls } = call(name, () => [[]], input);
      expect(await out).toEqual({ deny: said });
      expect(calls).toHaveLength(0);
    }
  });

  test("a number GitHub does not know is refused with what gh said, and a post tool says nothing was posted", async () => {
    const notFound = { exitCode: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
    const { gh } = fakeGh(() => notFound);
    expect(await serve(tool("issue_comment_post"), { gh, git }, { issue: 99999, body: "x" })).toEqual({
      deny: "issue_comment_post: gh: Not Found (HTTP 404); is there an issue #99999 in this repository? Nothing was posted.",
    });
    expect(await serve(tool("pr_comment_list"), { gh, git }, { pr: 99999 })).toEqual({
      deny: "pr_comment_list: gh: Not Found (HTTP 404); is there a PR #99999 in this repository?",
    });
  });

  test("a post GitHub refuses says nothing was posted", async () => {
    const out = await call("pr_comment_post", () => ({ exitCode: 1, stdout: "", stderr: "HTTP 422: Validation Failed" }), { pr: 42, body: "x" }).out;
    expect(out).toEqual({ deny: "pr_comment_post: HTTP 422: Validation Failed. Nothing was posted." });
  });

  test("a stopped post says to look with the list tool of its kind before posting again, and not that nothing was posted", async () => {
    const stopped = { exitCode: -1, stdout: "", stderr: "gh api -X did not start, or was stopped before it ended: timeout" };
    for (const [name, input, list] of [
      ["pr_comment_post", { pr: 42, body: "x" }, "pr_comment_list"],
      ["issue_comment_post", { issue: 11, body: "x" }, "issue_comment_list"],
    ] as const) {
      const out = await call(name, (args) => (args.includes("POST") ? stopped : undefined), input).out;
      if (!("deny" in out)) throw new Error(out.result);
      expect(out.deny).toEndWith(`call ${list} with ours before you call ${name} again`);
      expect(out.deny).not.toContain("Nothing was posted");
    }
  });
});

describe("comment_edit", () => {
  const COMMENT = "repos/{owner}/{repo}/issues/comments/601";
  const patches = (calls: string[][]) => calls.filter((a) => a.includes("PATCH"));
  /** A fake gh with comment 601 on GitHub holding `body`; a PATCH answers with the comment edited. */
  const onGitHub = (body: string, patched: (args: string[]) => unknown = (args) => ({ ...raw("jessica", postedBody(args), undefined, 601) })) =>
    fakeGh((args) => (args.includes("PATCH") ? patched(args) : args[1] === COMMENT ? raw("jessica", body, undefined, 601) : undefined));
  const edit = (gh: ReturnType<typeof fakeGh>["gh"], input: Input) => serve(tool("comment_edit"), { gh, git }, input);

  // Scenario: an edit of a marked comment keeps the mark
  test("a marked comment is edited to the new body with the mark as its last line, once", async () => {
    const { gh, calls } = onGitHub(`Q2: Which worm?\n${MARK}`);
    const out = await edit(gh, { comment: 601, body: "Q2: Which worm, and when?" });
    expect(out).toEqual({ result: JSON.stringify({ id: 601, url: raw("x", "", undefined, 601).html_url }, null, 2) });
    expect(calls[0]).toEqual(["api", COMMENT]);
    expect(patches(calls)).toEqual([["api", "-X", "PATCH", COMMENT, "-f", `body=Q2: Which worm, and when?\n${MARK}`]]);
  });

  test("a new body that already ends with the mark is not marked twice", async () => {
    const { gh, calls } = onGitHub(`old\n${MARK}`);
    await edit(gh, { comment: 601, body: `new\n\n${MARK}\n` });
    const sent = postedBody(patches(calls)[0]!);
    expect(sent).toBe(`new\n${MARK}`);
    expect(sent.split(MARK)).toHaveLength(2);
  });

  // Scenario: a comment without the mark is refused
  test("the developer's comment, without the mark, is refused as not a session's, and no edit is sent", async () => {
    const { gh, calls } = onGitHub("Run note: no spice on Sundays");
    expect(await edit(gh, { comment: 601, body: "x" })).toEqual({
      deny: "comment_edit: comment 601 is not a session's: it does not end with the mark, and a session edits only its own. Nothing was changed.",
    });
    expect(patches(calls)).toEqual([]);
  });

  test("a comment that names the mark but does not end with it is not a session's", async () => {
    const { gh, calls } = onGitHub(`${MARK}\nThe developer's words after it`);
    const out = await edit(gh, { comment: 601, body: "x" });
    expect("deny" in out && out.deny).toContain("is not a session's");
    expect(patches(calls)).toEqual([]);
  });

  // Scenario: an id that is not there is refused
  test("an id GitHub answers with 404 is refused, saying nothing was changed", async () => {
    const { gh, calls } = fakeGh(() => ({ exitCode: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" }));
    expect(await edit(gh, { comment: 99999, body: "x" })).toEqual({
      deny: "comment_edit: gh: Not Found (HTTP 404); is there a comment 99999 in this repository? Nothing was changed.",
    });
    expect(patches(calls)).toEqual([]);
  });

  test("bad input is refused before GitHub, saying nothing was changed", async () => {
    const refusals: [Input, string][] = [
      [{ comment: 601 }, "comment_edit: body must be a string that is not empty, got nothing. Nothing was changed."],
      [{ comment: 601, body: MARK }, "comment_edit: the body is empty. Nothing was changed."],
      [{ comment: "601", body: "x" }, 'comment_edit: comment must be a whole number from 1 up, got "601". Nothing was changed.'],
    ];
    for (const [input, said] of refusals) {
      const { gh, calls } = onGitHub(`x\n${MARK}`);
      expect(await edit(gh, input)).toEqual({ deny: said });
      expect(calls).toHaveLength(0);
    }
  });

  test("an edit GitHub refuses with a 4xx says nothing was changed", async () => {
    const { gh } = onGitHub(`x\n${MARK}`, () => ({ exitCode: 1, stdout: "", stderr: "HTTP 422: Validation Failed" }));
    expect(await edit(gh, { comment: 601, body: "y" })).toEqual({ deny: "comment_edit: HTTP 422: Validation Failed. Nothing was changed." });
  });

  test("a failure after the edit reached GitHub says it may have been made, and to list the comments first", async () => {
    for (const patched of [
      () => ({ exitCode: 1, stdout: "", stderr: "HTTP 502: Bad Gateway" }),
      () => ({ exitCode: 0, stdout: "<html>", stderr: "" }),
      () => ({ exitCode: 0, stdout: "{}", stderr: "" }),
    ]) {
      const { gh } = onGitHub(`x\n${MARK}`, patched);
      const out = await edit(gh, { comment: 601, body: "y" });
      if (!("deny" in out)) throw new Error(out.result);
      expect(out.deny).toEndWith(
        "The edit may have been made, so call issue_comment_list or pr_comment_list with ours before you call comment_edit again.",
      );
      expect(out.deny).not.toContain("Nothing was changed");
    }
  });

  test("a stopped edit says to list the comments before editing again; a stopped lookup says nothing was changed", async () => {
    const stopped = { exitCode: -1, stdout: "", stderr: "gh api -X did not start, or was stopped before it ended: timeout" };
    const late = await edit(onGitHub(`x\n${MARK}`, () => stopped).gh, { comment: 601, body: "y" });
    if (!("deny" in late)) throw new Error(late.result);
    expect(late.deny).toEndWith("call issue_comment_list or pr_comment_list with ours before you call comment_edit again");
    expect(late.deny).not.toContain("Nothing was changed");

    const early = await edit(fakeGh(() => ({ ...stopped, stderr: "gh api repos/{owner}/{repo}/issues/comments/601 did not start, or was stopped before it ended: timeout" })).gh, {
      comment: 601,
      body: "y",
    });
    if (!("deny" in early)) throw new Error(early.result);
    expect(early.deny).toEndWith("Nothing was changed.");
    expect(early.deny).not.toContain("may already have written");
  });
});

/** The tools for one kind and act, named <kind>_comment_<act>. */
const kindTools = commentTools.filter((t) => t.name !== "comment_edit");

describe("the schemas", () => {
  test("the group offers exactly its five tools: one for each kind and act, and one edit for both kinds", () => {
    expect(commentTools.map((t) => t.name)).toEqual(["issue_comment_post", "issue_comment_list", "pr_comment_post", "pr_comment_list", "comment_edit"]);
  });

  test("comment_edit takes the comment's id as an integer and the body, and nothing else", () => {
    const t = tool("comment_edit");
    expect(t.inputSchema.additionalProperties).toBe(false);
    expect(t.inputSchema.required).toEqual(["comment", "body"]);
    expect((t.inputSchema.properties as any).comment.type).toBe("integer");
    expect((t.inputSchema.properties as any).body.type).toBe("string");
    expect(t.beforeRetry).toBeDefined();
  });

  test("every field is typed, and no other field is taken; each tool takes the number of its own kind", () => {
    for (const t of kindTools) {
      expect(t.inputSchema.additionalProperties).toBe(false);
      for (const field of Object.values(t.inputSchema.properties as Record<string, { type?: string }>)) {
        expect(field.type).toBeDefined();
      }
      const key = t.name.startsWith("pr_") ? "pr" : "issue";
      expect((t.inputSchema.properties as any)[key].type).toBe("integer");
      expect((t.inputSchema.required as string[])[0]).toBe(key);
      expect((t.inputSchema.properties as any).number).toBeUndefined();
    }
    expect((tool("pr_comment_list").inputSchema.properties as any).ours.type).toBe("boolean");
    expect(tool("pr_comment_list").beforeRetry).toBeUndefined();
    expect(tool("issue_comment_list").beforeRetry).toBeUndefined();
  });

  test("each description names its kind, and names the other kind's tools only to send the wrong kind there", () => {
    const kinds = {
      issue: { says: "an issue that is not a PR", other: "pr", sendTo: "use pr_comment_<act> for a PR." },
      pr: { says: "a PR", other: "issue", sendTo: "use issue_comment_<act> for an issue." },
    } as const;
    for (const t of kindTools) {
      const [kind, , act] = t.name.split("_") as ["issue" | "pr", string, string];
      const { says, other, sendTo } = kinds[kind];
      expect(t.description).toContain(says);
      const pointer = sendTo.replace("<act>", act);
      expect(t.description).toContain(pointer);
      expect(t.description.replace(pointer, "")).not.toContain(`${other}_comment_`);
    }
  });
});
