// thread_list: the PR's unresolved threads as JSON, each with the link to it
// on GitHub; with `all`, the resolved ones too.
import { isOurs, unmark } from "../comments/mark.ts";
import { wholeNumber, type Gh, type Tool } from "../shared.ts";
import { firstWord, graphql, PR_INPUT, type FirstWord } from "./shared.ts";

/** One reply: `ours` when its body ends with the mark, and the body without it. */
export type Reply = { author: string; ours: boolean; body: string };
export type Thread = {
  id: string;
  /** The link to the thread's first comment on GitHub; null when GitHub gives the thread no comment. */
  url: string | null;
  file: string;
  line: number | null;
  resolved: boolean;
  replies: Reply[];
  lastWord: FirstWord | null;
};

type PageInfo = { hasNextPage: boolean; endCursor: string | null };
type CommentPage = {
  pageInfo: PageInfo;
  nodes: { author: { login: string } | null; body: string; url: string }[];
};
type ThreadNode = {
  id: string;
  isResolved: boolean;
  path: string;
  subjectType: string;
  line: number | null;
  originalLine: number | null;
  comments: CommentPage;
};

const COMMENTS = "pageInfo{hasNextPage endCursor} nodes{author{login} body url}";

const LIST_QUERY = `query($owner:String!,$repo:String!,$pr:Int!,$after:String){
  repository(owner:$owner,name:$repo){pullRequest(number:$pr){
    reviewThreads(first:100,after:$after){
      pageInfo{hasNextPage endCursor}
      nodes{id isResolved path subjectType line originalLine comments(first:100){${COMMENTS}}}
    }
  }}
}`;

const MORE_COMMENTS_QUERY = `query($thread:ID!,$after:String!){
  node(id:$thread){... on PullRequestReviewThread{comments(first:100,after:$after){${COMMENTS}}}}
}`;

/** The PR's unresolved threads, from every page; all of them with `all`. */
export async function list(gh: Gh, pr: number, opts: { all?: boolean } = {}): Promise<Thread[]> {
  const threads: Thread[] = [];
  let after: string | undefined;
  for (;;) {
    const data = await graphql<{
      repository: {
        pullRequest: { reviewThreads: { pageInfo: PageInfo; nodes: ThreadNode[] } } | null;
      } | null;
    }>(gh, LIST_QUERY, { pr, after }, true);
    const page = data.repository?.pullRequest?.reviewThreads;
    if (!page) throw new Error(`there is no PR #${pr}`);
    for (const node of page.nodes) {
      if (node.isResolved && !opts.all) continue;
      const replies = await allReplies(gh, node);
      threads.push({
        id: node.id,
        url: node.comments.nodes[0]?.url ?? null,
        file: node.path,
        // GitHub gives a thread on the file line 1; it has no line. An
        // outdated thread has lost its line, and the original one still
        // says where it was.
        line: node.subjectType === "FILE" ? null : (node.line ?? node.originalLine),
        resolved: node.isResolved,
        replies,
        lastWord: firstWord(replies[replies.length - 1]?.body ?? ""),
      });
    }
    if (!page.pageInfo.hasNextPage || !page.pageInfo.endCursor) return threads;
    after = page.pageInfo.endCursor;
  }
}

async function allReplies(gh: Gh, node: ThreadNode): Promise<Reply[]> {
  const nodes = [...node.comments.nodes];
  let info = node.comments.pageInfo;
  while (info.hasNextPage && info.endCursor) {
    const data = await graphql<{ node: { comments?: CommentPage } | null }>(
      gh,
      MORE_COMMENTS_QUERY,
      { thread: node.id, after: info.endCursor },
    );
    const page = data.node?.comments;
    if (!page) throw new Error(`cannot read the replies of thread ${node.id}`);
    nodes.push(...page.nodes);
    info = page.pageInfo;
  }
  return nodes.map((c) => ({ author: c.author?.login ?? "ghost", ours: isOurs(c.body), body: unmark(c.body) }));
}

export const tool: Tool = {
  name: "thread_list",
  description:
    "Lists the unresolved review threads of a PR as JSON: for each its id, file, line, " +
    "replies in order, each with whether it is ours (posted by a harness session), and " +
    "the first word of the last reply. With `all`, the resolved threads too. Call it before thread_reply or thread_resolve, for the threads' ids.",
  inputSchema: {
    type: "object",
    properties: {
      pr: PR_INPUT,
      all: { type: "boolean", description: "Also list the resolved threads." },
    },
    required: ["pr"],
    additionalProperties: false,
  },
  handler: ({ gh }, input) => list(gh, wholeNumber(input, "pr"), { all: input.all === true }),
};
