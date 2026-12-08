/**
 * The guard on the words a context no longer has: its name and its description. A session still
 * has a name, so every mention of a session's name is taken out before a text is searched.
 */
const SESSION_NAME = /--session <name>|<session name>|\bsession(?:'s)?(?: current| id and)? names?\b/gi;
const OLD_WORD = /\b(?:names?|named)\b|descri/i;

/** The paragraphs of `text` that use an old word for anything but a session, each on one line. */
export function oldWords(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/\s+/g, " ").trim())
    .filter((paragraph) => OLD_WORD.test(paragraph.replace(SESSION_NAME, "")));
}
