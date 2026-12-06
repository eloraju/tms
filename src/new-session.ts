// Rules for sessions created with the `newSession` key. Search-create doesn't use these: it
// sanitises its name and always starts in `newSession.directory`.
import type { Config } from "./config";

/** Why `name` can't be a new session's name, or null when it can. Expects a trimmed name. */
export function nameProblem(name: string, existing: readonly string[]): string | null {
  // tmux treats `.` and `:` as target separators.
  if (/[.:]/.test(name)) return 'can\'t contain "." or ":"';
  if (existing.includes(name)) return `session "${name}" exists`;
  return null;
}

/** Where a new session starts, given `startIn` and what the cursor is on. */
export function startDirectory(newSession: Config["newSession"], highlighted: { path: string } | undefined): string {
  if (newSession.startIn === "highlighted" && highlighted) return highlighted.path;
  return newSession.directory;
}

/** The prompt's error for a failed create. tmux's `duplicate session` (a stale snapshot) reads like `nameProblem`'s. */
export function createFailure(error: unknown, name: string): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("duplicate session") ? `session "${name}" exists` : message;
}
