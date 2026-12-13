import { Fzf } from "fzf";
import type { SortKey } from "../config";
import type { Pins } from "../needs";
import type { Session } from "../tmux";

export interface Match<T> { session: T; positions: Set<number> }

export const sortSessions = <T extends Session>(sessions: readonly T[], key: SortKey, pins?: Pins): T[] =>
  [...sessions].sort((a, b) => compareSessions(a, b, key, pins));

export const compareSessions = (a: Session, b: Session, key: SortKey, pins?: Pins): number =>
  comparePins(a, b, pins) ?? (key === "name" ? a.name.localeCompare(b.name) : b[key] - a[key] || a.name.localeCompare(b.name));

export function comparePins(a: Session, b: Session, pins?: Pins): number | null {
  const pa = pins?.get(a.name);
  const pb = pins?.get(b.name);
  if (pa === undefined && pb === undefined) return null;
  if (pa === undefined) return 1;
  if (pb === undefined) return -1;
  return pa - pb;
}

export function filterSessions<T extends Session>(sessions: readonly T[], query: string): Match<T>[] {
  if (query === "") return sessions.map((session) => ({ session, positions: new Set() }));
  const fzf = new Fzf(sessions as readonly Session[], { selector: (s) => s.name, casing: "smart-case" });
  return fzf.find(query).map((entry) => ({ session: entry.item as T, positions: entry.positions }));
}
