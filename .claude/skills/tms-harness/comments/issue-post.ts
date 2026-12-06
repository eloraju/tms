// issue_comment_post: post a comment on an issue, marked as ours.
import type { Tool } from "../shared.ts";
import { beforeRetry, post, postInput } from "./shared.ts";

export const tool: Tool = {
  name: "issue_comment_post",
  description:
    "Posts a comment on an issue that is not a PR, with a hidden last line that marks it as " +
    "posted by a harness session, so issue_comment_list tells it from the developer's. Every " +
    "comment a session posts on an issue goes through this tool. Refuses a PR's number, posting " +
    "nothing: use pr_comment_post for a PR. Returns the comment's id and URL.",
  inputSchema: postInput("issue"),
  handler: ({ gh }, input) => post(gh, "issue", input),
  beforeRetry: beforeRetry("issue"),
};
