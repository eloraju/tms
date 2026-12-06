// pr_comment_list: the comments of a PR, outside its review threads, oldest
// first, each with whether it is ours.
import type { Tool } from "../shared.ts";
import { listFrom, listInput } from "./shared.ts";

export const tool: Tool = {
  name: "pr_comment_list",
  description:
    "Lists every comment of a PR as JSON, outside its review threads (thread_list lists those), " +
    "oldest first: its id, URL, author, created time, whether it is ours (posted by a harness " +
    "session with pr_comment_post) and its body. With `ours` true only ours, with false only " +
    "the others'. Refuses an issue's number: use issue_comment_list for an issue.",
  inputSchema: listInput("pr"),
  handler: ({ gh }, input) => listFrom(gh, "pr", input),
};
