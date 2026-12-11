/**
 * What a context heading shows in the contexts view, fitted to the columns its row has for it.
 * The terminal can only cut a row at its end, which would cut the context key before dropping it
 * and could lose the count, so the picker fits a heading itself.
 */

export interface Heading {
  title?: string;
  contextKey: string;
  /** Sessions below, shown when folded; null when unfolded. */
  count: number | null;
}

export interface FittedHeading {
  text: string;
  /** Shown after " · ", or null when dropped or when it is the text. */
  contextKey: string | null;
  count: number | null;
}

export const MARK = " · ";
const ELLIPSIS = "…";

const segmenter = new Intl.Segmenter();

/**
 * The title first, then the mark and the context key; the count after them. Short of columns, the
 * mark and the context key go first, whole; only then is the text cut at its end. The count is
 * never cut or dropped here: on a row too narrow even for the count, the text is empty and the row's
 * own cut takes what does not fit. A heading with no title shows its context key as its text.
 */
export function fitHeading(heading: Heading, columns: number): FittedHeading {
  const { contextKey, count } = heading;
  const title = heading.title || null;
  const text = title ?? contextKey;
  const room = columns - (count === null ? 0 : Bun.stringWidth(` (${count})`));
  if (title !== null && Bun.stringWidth(title + MARK + contextKey) <= room) return { text, contextKey, count };
  return { text: cut(text, room), contextKey: null, count };
}

/** Between the context keys of a path, as paths are written on the command line. */
const PATH_SEPARATOR = " / ";

export interface Scope {
  /** Context keys from the top-level context down; empty for everything. */
  path: readonly string[];
  title?: string;
  /** Appended whole and never cut. */
  suffix?: string;
}

/**
 * The text of the view's title for a scope: "Atreides / Arrakis · Spice operations". `suffix` is
 * appended whole and never cut. Empty for the empty path with no suffix. Short of columns, the scope's
 * title is cut at its end first, and goes with its mark when no character of it is left; only then is
 * the path cut, from its start, so that the scope's own context key is the last to go.
 */
export function fitScopeTitle(scope: Scope, columns: number): string {
  const path = scope.path.join(PATH_SEPARATOR);
  const suffix = scope.suffix ?? "";
  const room = columns - Bun.stringWidth(suffix);
  const title = scope.title || null;
  if (title !== null && path !== "") {
    const titleRoom = room - Bun.stringWidth(path + MARK);
    const kept = cut(title, titleRoom);
    // Whole, or cut with at least one character before its ellipsis; else it goes.
    if (Bun.stringWidth(title) <= titleRoom || (kept !== "" && kept !== ELLIPSIS)) return path + MARK + kept + suffix;
  }
  return cutStart(path, room) + suffix;
}

/** `text` whole if it fits in `columns`, else its first characters and an ellipsis, never splitting one. */
export function cut(text: string, columns: number): string {
  if (Bun.stringWidth(text) <= columns) return text;
  if (columns < 1) return "";
  return keep([...segmenter.segment(text)].map((s) => s.segment), columns - Bun.stringWidth(ELLIPSIS)).join("") + ELLIPSIS;
}

/** `text` whole if it fits in `columns`, else an ellipsis and its last characters, never splitting one. */
function cutStart(text: string, columns: number): string {
  if (Bun.stringWidth(text) <= columns) return text;
  if (columns < 1) return "";
  const reversed = [...segmenter.segment(text)].map((s) => s.segment).reverse();
  return ELLIPSIS + keep(reversed, columns - Bun.stringWidth(ELLIPSIS)).reverse().join("");
}

/** The leading characters of `segments` that fit in `columns` together. */
function keep(segments: readonly string[], columns: number): string[] {
  const kept: string[] = [];
  let used = 0;
  for (const segment of segments) {
    const w = Bun.stringWidth(segment);
    if (used + w > columns) break;
    kept.push(segment);
    used += w;
  }
  return kept;
}
