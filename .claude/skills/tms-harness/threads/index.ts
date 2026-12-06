// Review threads: read, open, answer and resolve the review threads of a
// PR, so that no session writes its own query. Each tool's handler runs gh
// against the session's repository.
import type { Tool } from "../shared.ts";
import * as list from "./list.ts";
import * as open from "./open.ts";
import * as reply from "./reply.ts";
import * as resolve from "./resolve.ts";

export const threadTools: readonly Tool[] = [list.tool, open.tool, reply.tool, resolve.tool];
