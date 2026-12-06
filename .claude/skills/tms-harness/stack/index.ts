// The chapter's stack: read its state, push it, put a scene's branch on it
// and move it onto a new base, so that no session writes its own loop over
// the branches or its own recipe. Each tool's handler runs gh and git in
// the session's working folder.
import type { Tool } from "../shared.ts";
import * as branch from "./branch.ts";
import * as move from "./move.ts";
import * as push from "./push.ts";
import * as status from "./status.ts";

export const stackTools: readonly Tool[] = [status.tool, push.tool, branch.tool, move.tool];
