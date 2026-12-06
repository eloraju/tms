// issue_comment_list: the comments of an issue, oldest first, each with
// whether it is ours.
import type { Tool } from "../shared.ts";
import { listFrom, listInput } from "./shared.ts";

export const tool: Tool = {
  name: "issue_comment_list",
  description:
    "Lists every comment of an issue that is not a PR as JSON, oldest first: its id, URL, " +
    "author, created time, whether it is ours (posted by a harness session with " +
    "issue_comment_post) and its body. With `ours` true only ours, with false only the " +
    "others'. Refuses a PR's number: use pr_comment_list for a PR.",
  inputSchema: listInput("issue"),
  handler: ({ gh }, input) => listFrom(gh, "issue", input),
};
