// comment_edit: edit a comment of a session's own, keeping the mark.
import type { Tool } from "../shared.ts";
import { beforeEditRetry, edit, editInput } from "./shared.ts";

export const tool: Tool = {
  name: "comment_edit",
  description:
    "Edits a comment a harness session posted, on an issue or a PR, outside review threads: the " +
    "new body gets the hidden mark as its last line, so the comment stays marked as a session's. " +
    "Refuses a comment without the mark, the developer's, changing nothing. Take the comment's id " +
    "from issue_comment_list or pr_comment_list. Returns the comment's id and URL.",
  inputSchema: editInput,
  handler: ({ gh }, input) => edit(gh, input),
  beforeRetry: beforeEditRetry,
};
