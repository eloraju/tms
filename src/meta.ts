export const META_PREFIX = "@tms_meta_";
export type Metadata = Readonly<Record<string, string>>;

const KEY = /^[a-z][a-z0-9_]{0,63}$/;

export const validateKey = (key: string): string | null =>
  KEY.test(key) ? null : `invalid key "${key}": lowercase letters, digits and underscores, starting with a letter, at most 64 characters`;

export function validateValue(value: string): string | null {
  if (value === "") return "value is empty (use unset to remove a key)";
  if (/[\x00-\x1f\x7f]/.test(value)) return "value contains control characters (newlines, tabs)";
  return null;
}

export const optionName = (key: string) => META_PREFIX + key;

export function keyOf(option: string): string | null {
  if (!option.startsWith(META_PREFIX)) return null;
  const key = option.slice(META_PREFIX.length);
  return KEY.test(key) ? key : null;
}

const C_ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", f: "\f", v: "\v", s: " " };

/** Undoes tmux `show-options` quoting (`'...'`, `"..."`, octal and C backslash escapes). */
export function unquoteOptionValue(text: string): string {
  const quote = text[0];
  const inner = (quote === '"' || quote === "'") && text.length >= 2 && text.endsWith(quote) ? text.slice(1, -1) : text;
  return inner.replace(/\\([0-7]{1,3}|.)/gs, (_, seq: string) =>
    /^[0-7]+$/.test(seq) ? String.fromCharCode(parseInt(seq, 8)) : (C_ESCAPES[seq] ?? seq),
  );
}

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

export function showOptionsBlocks(out: string, count: number): string[] {
  const blocks: string[][] = [[]];
  for (const line of out.split("\n")) {
    if (line === "") blocks.push([]);
    else blocks[blocks.length - 1]!.push(line);
  }
  return Array.from({ length: count }, (_, i) => (blocks[i] ?? []).join("\n"));
}
