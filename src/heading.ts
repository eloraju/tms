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

/** `text` whole if it fits in `columns`, else its first characters and an ellipsis, never splitting one. */
function cut(text: string, columns: number): string {
  if (Bun.stringWidth(text) <= columns) return text;
  if (columns < 1) return "";
  const room = columns - Bun.stringWidth(ELLIPSIS);
  let kept = "";
  let used = 0;
  for (const { segment } of segmenter.segment(text)) {
    const w = Bun.stringWidth(segment);
    if (used + w > room) break;
    kept += segment;
    used += w;
  }
  return kept + ELLIPSIS;
}
