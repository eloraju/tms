// pr_comment_post: post a comment on a PR, marked as ours.
import type { Tool } from "../shared.ts";
import { beforeRetry, post, postInput } from "./shared.ts";

export const tool: Tool = {
  name: "pr_comment_post",
  description:
    "Posts a comment on a PR, outside its review threads, with a hidden last line that marks it " +
    "as posted by a harness session, so pr_comment_list tells it from the developer's. Every " +
    "comment a session posts on a PR goes through this tool or the thread tools. Refuses an " +
    "issue's number, posting nothing: use issue_comment_post for an issue. Returns the " +
    "comment's id and URL.",
  inputSchema: postInput("pr"),
  handler: ({ gh }, input) => post(gh, "pr", input),
  beforeRetry: beforeRetry("pr"),
};
