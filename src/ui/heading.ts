/** Fits context headings and scope titles to available terminal columns without splitting graphemes. */
import { formatPath } from "../utils";

export interface Heading {
  title?: string;
  contextKey: string;
  count: number | null;
}

export interface FittedHeading {
  text: string;
  contextKey: string | null;
  count: number | null;
}

export const MARK = " · ";
const ELLIPSIS = "…";
const segmenter = new Intl.Segmenter();

export function fitHeading(heading: Heading, columns: number): FittedHeading {
  const { contextKey, count } = heading;
  const title = heading.title || null;
  const text = title ?? contextKey;
  const room = columns - (count === null ? 0 : Bun.stringWidth(` (${count})`));
  if (title !== null && Bun.stringWidth(title + MARK + contextKey) <= room) return { text, contextKey, count };
  return { text: cut(text, room), contextKey: null, count };
}

export interface Scope {
  path: readonly string[];
  title?: string;
  suffix?: string;
}

export function fitScopeTitle(scope: Scope, columns: number): string {
  const path = formatPath(scope.path);
  const suffix = scope.suffix ?? "";
  const room = columns - Bun.stringWidth(suffix);
  const title = scope.title || null;
  if (title !== null && path !== "") {
    const titleRoom = room - Bun.stringWidth(path + MARK);
    const kept = cut(title, titleRoom);
    if (Bun.stringWidth(title) <= titleRoom || (kept !== "" && kept !== ELLIPSIS)) return path + MARK + kept + suffix;
  }
  return cut(path, room, "start") + suffix;
}

/** Truncates `text` to `columns` with an ellipsis at the end (default) or start, never splitting a grapheme. */
export function cut(text: string, columns: number, from: "end" | "start" = "end"): string {
  if (Bun.stringWidth(text) <= columns) return text;
  if (columns < 1) return "";
  const segments = [...segmenter.segment(text)].map((s) => s.segment);
  const ordered = from === "start" ? segments.reverse() : segments;
  const limit = columns - Bun.stringWidth(ELLIPSIS);
  const kept: string[] = [];
  let used = 0;
  for (const segment of ordered) {
    const w = Bun.stringWidth(segment);
    if (used + w > limit) break;
    kept.push(segment);
    used += w;
  }
  return from === "start" ? ELLIPSIS + kept.reverse().join("") : kept.join("") + ELLIPSIS;
}
