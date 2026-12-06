// Comments: post a comment marked as ours, and list the comments with
// whether each is ours, with one tool for each kind, an issue or a PR, and
// each act. Each tool's handler runs gh against the session's repository.
import type { Tool } from "../shared.ts";
import * as issueList from "./issue-list.ts";
import * as issuePost from "./issue-post.ts";
import * as prList from "./pr-list.ts";
import * as prPost from "./pr-post.ts";

export const commentTools: readonly Tool[] = [issuePost.tool, issueList.tool, prPost.tool, prList.tool];
