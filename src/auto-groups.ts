import type { Session } from "./tmux";
import type { GroupedSession } from "./tree";

export const OTHER_GROUP = "other";

/**
 * The listed prefix a session name starts with, with something after it. With several matches
 * the longest wins, so `feat-ui-` beats `feat-`. `null` if none matches.
 */
export function prefixOf(name: string, prefixes: readonly string[]): string | null {
  let best: string | null = null;
  for (const prefix of prefixes) {
    if (name.length > prefix.length && name.startsWith(prefix) && (!best || prefix.length > best.length)) {
      best = prefix;
    }
  }
  return best;
}

/** A prefix's group name: the prefix without its trailing punctuation, so `feat-` reads `feat`. */
export function groupName(prefix: string): string {
  return prefix.replace(/[^\p{L}\p{N}]+$/u, "") || prefix;
}

/** A session placed in the auto-groups view: under its prefix with the prefix left off, else under `other`. */
export function autoGrouped(session: Session, prefixes: readonly string[]): GroupedSession {
  const prefix = prefixOf(session.name, prefixes);
  if (prefix === null) return { ...session, group: [OTHER_GROUP] };
  return { ...session, group: [groupName(prefix)], label: session.name.slice(prefix.length) };
}
