// The thread tools through their handlers, answered as the mod answers
// them, with a fake gh: what each answers for its typed input, and what it
// refuses before it reaches GitHub.
import { describe, expect, test } from "bun:test";
import { serve, type Git, type Input } from "../shared.ts";
import { fakeGh, threadNode, threadsPage, type Call } from "./fake-gh.ts";
import { threadTools } from "./index.ts";
import { REPLY_WORDS } from "./shared.ts";

// The thread tools never run git.
const git: Git = async () => {
  throw new Error("a thread tool ran git");
};

const tool = (name: string) => threadTools.find((t) => t.name === name)!;

function call(name: string, answer: (call: Call) => unknown, input: Input) {
  const { gh, calls } = fakeGh(answer);
  return { out: serve(tool(name), { gh, git }, input), calls };
}

const listing = () => threadsPage([threadNode("T1"), threadNode("T2", { isResolved: true })]);

const opened = (c: Call) =>
  c.query.includes("addPullRequestReviewThread")
    ? { addPullRequestReviewThread: { thread: { id: "T9", comments: { nodes: [{ pullRequestReview: null }] } } } }
    : { repository: { pullRequest: { id: "PR_42" } } };

const accepted = (c: Call) =>
  c.query.includes("resolveReviewThread")
    ? { resolveReviewThread: { thread: { id: c.vars.thread, isResolved: true } } }
    : Object.fromEntries(
        Object.entries(c.vars).map(([alias, id]) => [alias, { id, comments: { nodes: [{ body: "Accepted: ok" }] } }]),
      );

describe("the handlers", () => {
  test("thread_list answers the unresolved threads; with all, the rest too", async () => {
    const unresolved = await call("thread_list", listing, { pr: 42 }).out;
    if (!("result" in unresolved)) throw new Error(unresolved.deny);
    const [first, ...rest] = JSON.parse(unresolved.result);
    expect(rest).toEqual([]);
    expect(first).toEqual({
      id: "T1",
      url: "https://github.test/arrakis/pull/42#discussion_r0",
      file: "src/spice.ts",
      line: 7,
      resolved: false,
      replies: [{ author: "stilgar", ours: false, body: "Finding: the count is off by one" }],
      lastWord: "Finding:",
    });

    const all = await call("thread_list", listing, { pr: 42, all: true }).out;
    if (!("result" in all)) throw new Error(all.deny);
    expect(JSON.parse(all.result).map((t: { id: string }) => t.id)).toEqual(["T1", "T2"]);
  });

  test("thread_open passes the path, the line as a number and the body as it is", async () => {
    const { out, calls } = call("thread_open", opened, { pr: 42, path: "src/spice.ts", line: 7, body: "--all is odd" });
    expect(await out).toEqual({ result: '{\n  "id": "T9"\n}' });
    expect(calls[0]!.vars).toMatchObject({ pr: "42" });
    expect(calls[1]!.vars).toMatchObject({ path: "src/spice.ts", line: "7", body: "Finding: --all is odd\n<!-- tms-harness -->" });
  });

  test("thread_reply needs as and body, and asks nothing of GitHub without them", async () => {
    const noWord = call("thread_reply", listing, { thread: "T1", body: "abc1234" });
    expect(await noWord.out).toEqual({ deny: "thread_reply: as must be a string that is not empty, got nothing" });
    const noBody = call("thread_reply", listing, { thread: "T1", as: "Fix:" });
    expect(await noBody.out).toEqual({ deny: "thread_reply: body must be a string that is not empty, got nothing" });
    expect([...noWord.calls, ...noBody.calls]).toHaveLength(0);
  });

  test("thread_reply refuses a word that is not a reply word, before GitHub", async () => {
    const { out, calls } = call("thread_reply", listing, { thread: "T1", as: "done", body: "x" });
    const answer = await out;
    if (!("deny" in answer)) throw new Error(answer.result);
    expect(answer.deny).toStartWith('thread_reply: "done" is not a first word of a reply');
    expect(calls).toHaveLength(0);
  });

  test("thread_resolve takes several threads", async () => {
    const { out, calls } = call("thread_resolve", accepted, { threads: ["T1", "T2", "T3"] });
    const answer = await out;
    if (!("result" in answer)) throw new Error(answer.deny);
    expect(JSON.parse(answer.result)).toEqual({ resolved: ["T1", "T2", "T3"] });
    expect(calls).toHaveLength(4);
  });

  test("a PR that is not a whole number and threads that are not a list are refused, before GitHub", async () => {
    const refusals: [string, Input, string][] = [
      ["thread_list", { pr: "T1" }, 'thread_list: pr must be a whole number from 1 up, got "T1"'],
      ["thread_list", { pr: 0 }, "thread_list: pr must be a whole number from 1 up, got 0"],
      ["thread_open", { pr: 42, path: "a.ts", line: 1.5, body: "x" }, "thread_open: line must be a whole number from 1 up, got 1.5"],
      ["thread_resolve", { threads: "T1" }, 'thread_resolve: threads must be a list of strings, got "T1"'],
    ];
    for (const [name, input, said] of refusals) {
      const { out, calls } = call(name, listing, input);
      expect(await out).toEqual({ deny: said });
      expect(calls).toHaveLength(0);
    }
  });
});

describe("the schemas", () => {
  test("the group offers exactly its four tools", () => {
    expect(threadTools.map((t) => t.name)).toEqual(["thread_list", "thread_open", "thread_reply", "thread_resolve"]);
  });

  test("every field is typed, and no other field is taken", () => {
    for (const t of threadTools) {
      expect(t.inputSchema.additionalProperties).toBe(false);
      for (const field of Object.values(t.inputSchema.properties as Record<string, { type?: string }>)) {
        expect(field.type).toBeDefined();
      }
    }
    const props = (name: string) => tool(name).inputSchema.properties as any;
    expect(props("thread_list").pr.type).toBe("integer");
    expect(props("thread_open").line.type).toBe("integer");
    expect(props("thread_resolve").threads.type).toBe("array");
  });

  test("thread_reply offers exactly the words reply accepts", () => {
    expect((tool("thread_reply").inputSchema.properties as any).as.enum).toEqual([...REPLY_WORDS]);
  });

  test("every tool that writes says what to check before it is called again", () => {
    expect(tool("thread_list").beforeRetry).toBeUndefined();
    for (const name of ["thread_open", "thread_reply", "thread_resolve"]) {
      expect(tool(name).beforeRetry).toContain("call thread_list");
    }
  });
});
