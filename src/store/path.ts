/**
 * Where the store lives. Kept apart from the store itself, so that a caller can check whether the
 * file exists without loading `bun:sqlite` (ADR #73).
 */
import { join, resolve } from "node:path";
import { expandHome, stateDir } from "../config";

/** $TMS_STATE_PATH (resolved against the working directory), else tms.db in the state directory. */
export function storePath(env: NodeJS.ProcessEnv = process.env): string {
  const given = env.TMS_STATE_PATH;
  return given ? resolve(expandHome(given)) : join(stateDir(env), "tms.db");
}
