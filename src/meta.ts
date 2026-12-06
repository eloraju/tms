/**
 * Per-session user metadata, stored in tmux session options under one prefix: the key `ticket`
 * lives in `@tms_meta_ticket`. Scripts write it with `tms meta set` (or plain `set-option`) and
 * consumers read it from the snapshot or from tmux formats (`#{@tms_meta_ticket}`). This module
 * is the pure part: naming rules and parsing of `show-options` output.
 */

export const META_PREFIX = "@tms_meta_";

export type Metadata = Readonly<Record<string, string>>;

const KEY = /^[a-z][a-z0-9_]{0,63}$/;

/** Why a key can't be used, or null when it can. */
export function validateKey(key: string): string | null {
  if (KEY.test(key)) return null;
  return `invalid key "${key}": lowercase letters, digits and underscores, starting with a letter, at most 64 characters`;
}

/** Why a value can't be stored, or null when it can: single line, no control characters. */
export function validateValue(value: string): string | null {
  if (value === "") return "value is empty (use unset to remove a key)";
  if (/[\x00-\x1f\x7f]/.test(value)) return "value contains control characters (newlines, tabs)";
  return null;
}

export const optionName = (key: string) => META_PREFIX + key;

/** The key of a metadata option name, or null for other options. */
export function keyOf(option: string): string | null {
  if (!option.startsWith(META_PREFIX)) return null;
  const key = option.slice(META_PREFIX.length);
  return KEY.test(key) ? key : null;
}

const C_ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", f: "\f", v: "\v", s: " " };

/**
 * Undoes how `show-options` prints a value (tmux's args_escape): `''` for empty, `"..."` or
 * `'...'` around values with spaces or special characters, and C-style backslash escapes
 * (`\"`, `\\`, `\n`, `\001`, `\#`, `\~`) with or without the quotes.
 */
export function unquoteOptionValue(text: string): string {
  let inner = text;
  const quote = text[0];
  if ((quote === '"' || quote === "'") && text.length >= 2 && text.endsWith(quote)) inner = text.slice(1, -1);
  return inner.replace(/\\([0-7]{1,3}|.)/gs, (_, seq: string) => {
    if (/^[0-7]+$/.test(seq)) return String.fromCharCode(parseInt(seq, 8));
    return C_ESCAPES[seq] ?? seq;
  });
}

/** Metadata in `show-options` output lines (`@tms_meta_ticket 0388`); other options are ignored. */
export function parseShowOptions(out: string): Metadata {
  const meta: Record<string, string> = {};
  for (const line of out.split("\n")) {
    const space = line.indexOf(" ");
    const key = keyOf(space === -1 ? line : line.slice(0, space));
    if (key === null) continue;
    meta[key] = space === -1 ? "" : unquoteOptionValue(line.slice(space + 1));
  }
  return meta;
}

/**
 * Output of `show-options` for several sessions run in one tmux process, each followed by a
 * `display-message -p ''` that prints the empty line separating the blocks. Option lines are never
 * empty. Returns each session's block, in order.
 */
export function showOptionsBlocks(out: string, count: number): string[] {
  const blocks: string[][] = [[]];
  for (const line of out.split("\n")) {
    if (line === "") blocks.push([]);
    else blocks[blocks.length - 1]!.push(line);
  }
  return Array.from({ length: count }, (_, i) => (blocks[i] ?? []).join("\n"));
}
