// The mark of a comment a harness session posted. The developer and the
// sessions post with one GitHub account, so the login cannot tell them
// apart; the mark can. It is the body's last line, an HTML comment GitHub
// does not show, and it names nothing but the harness: no session, scope or
// path goes on GitHub.

export const MARK = "<!-- tms-harness -->";

/** Whether the body's last line, past any trailing blank lines, is the mark. */
export function isOurs(body: string): boolean {
  const lines = body.trimEnd().split("\n");
  return lines[lines.length - 1]!.trim() === MARK;
}

/** The body without the mark, and without the blank space before it. */
export function unmark(body: string): string {
  if (!isOurs(body)) return body;
  const text = body.trimEnd();
  return text.slice(0, text.length - MARK.length).trimEnd();
}

/**
 * The body with the mark as its last line. A body that already ends with it
 * is not marked twice. A body with nothing but the mark is refused as empty.
 */
export function withMark(body: string): string {
  const text = unmark(body).trimEnd();
  if (text.trim() === "") throw new Error("the body is empty");
  return `${text}\n${MARK}`;
}
