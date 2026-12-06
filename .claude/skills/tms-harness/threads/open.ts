// thread_open: open a thread that starts with "Finding:"; without a line it
// is on the file. Its body ends with the mark, as the comment tools add it.
import { maybeWholeNumber, text, wholeNumber, type Gh, type Tool } from "../shared.ts";
import { unmark, withMark } from "../comments/mark.ts";
import { graphql, OPEN_WORD, PR_INPUT, publish, REVIEW, withWord, type ReviewRef } from "./shared.ts";

const PR_ID_QUERY = `query($owner:String!,$repo:String!,$pr:Int!){
  repository(owner:$owner,name:$repo){pullRequest(number:$pr){id}}
}`;

const OPEN_MUTATION = `mutation($pr:ID!,$path:String!,$body:String!,$line:Int,$subject:PullRequestReviewThreadSubjectType!){
  addPullRequestReviewThread(input:{pullRequestId:$pr,path:$path,body:$body,line:$line,subjectType:$subject}){
    thread{id comments(first:1){nodes{${REVIEW}}}}
  }
}`;

/** Opens a thread that starts with "Finding:", on a line or on the file. */
export async function open(
  gh: Gh,
  pr: number,
  input: { path: string; line?: number; body: string },
): Promise<{ id: string }> {
  const body = withMark(withWord(OPEN_WORD, unmark(input.body)));
  const found = await graphql<{ repository: { pullRequest: { id: string } | null } | null }>(
    gh,
    PR_ID_QUERY,
    { pr },
    true,
  );
  const prId = found.repository?.pullRequest?.id;
  if (!prId) throw new Error(`there is no PR #${pr}`);
  const data = await graphql<{
    addPullRequestReviewThread: {
      thread: { id: string; comments: { nodes: { pullRequestReview: ReviewRef }[] } } | null;
    } | null;
  }>(gh, OPEN_MUTATION, {
    pr: prId,
    path: input.path,
    body,
    line: input.line,
    subject: input.line === undefined ? "FILE" : "LINE",
  });
  const thread = data.addPullRequestReviewThread?.thread;
  if (!thread) {
    const where = input.line === undefined ? input.path : `${input.path}:${input.line}`;
    throw new Error(`GitHub opened no thread on ${where}; is it on the new side of the PR's diff?`);
  }
  await publish(gh, thread.comments.nodes[0]?.pullRequestReview, `thread ${thread.id}`);
  return { id: thread.id };
}

export const tool: Tool = {
  name: "thread_open",
  description:
    'Opens a review thread on a PR. Its body starts with "Finding:", which is added for ' +
    "you, and ends with the hidden mark of a harness session, as the comment tools add it. With `line` the thread is on that line of the file, on the new side of the " +
    "PR's diff; without it, on the file. Returns the new thread's id.",
  inputSchema: {
    type: "object",
    properties: {
      pr: PR_INPUT,
      path: { type: "string", description: "The file, relative to the repository root." },
      line: { type: "integer", minimum: 1, description: "The line of the file." },
      body: { type: "string", description: "The finding, without the first word." },
    },
    required: ["pr", "path", "body"],
    additionalProperties: false,
  },
  handler: ({ gh }, input) =>
    open(gh, wholeNumber(input, "pr"), {
      path: text(input, "path"),
      line: maybeWholeNumber(input, "line"),
      body: text(input, "body"),
    }),
  beforeRetry: "call thread_list before you call thread_open again",
};
