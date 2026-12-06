import { Fzf } from "fzf";
import type { SortKey } from "./config";
import type { Pins } from "./needs";
import type { Session } from "./tmux";

/**
 * Sessions with a pane that needs you first, in pin order; the rest by the sort key. Most recent
 * first for the time keys, alphabetical for name. Doesn't mutate.
 */
export function sortSessions<T extends Session>(sessions: readonly T[], key: SortKey, pins?: Pins): T[] {
  return [...sessions].sort((a, b) => compareSessions(a, b, key, pins));
}

export function compareSessions(a: Session, b: Session, key: SortKey, pins?: Pins): number {
  return comparePins(a, b, pins) ?? compareByKey(a, b, key);
}

/**
 * Pinned before unpinned, and pinned ones by position. Null when neither is pinned, so the sort
 * key decides and agent state plays no part.
 */
export function comparePins(a: Session, b: Session, pins?: Pins): number | null {
  const pa = pins?.get(a.name);
  const pb = pins?.get(b.name);
  if (pa === undefined && pb === undefined) return null;
  if (pa === undefined) return 1;
  if (pb === undefined) return -1;
  return pa - pb;
}

function compareByKey(a: Session, b: Session, key: SortKey): number {
  if (key === "name") return a.name.localeCompare(b.name);
  return b[key] - a[key] || a.name.localeCompare(b.name);
}

export interface Match<T> {
  session: T;
  /** Indexes of the matched characters in the name. */
  positions: Set<number>;
}

/** Fuzzy filter by name. An empty query keeps everything in its current order. */
export function filterSessions<T extends Session>(sessions: readonly T[], query: string): Match<T>[] {
  if (query === "") return sessions.map((session) => ({ session, positions: new Set() }));
  // fzf's option types don't infer through a generic element type.
  const fzf = new Fzf(sessions as readonly Session[], { selector: (s) => s.name, casing: "smart-case" });
  return fzf.find(query).map((entry) => ({ session: entry.item as T, positions: entry.positions }));
}
