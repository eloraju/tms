import type { KeyEvent } from "@opentui/core";

/** Normalises a key event to the notation used in `config.ts`. */
export function keyName(e: Pick<KeyEvent, "name" | "sequence" | "ctrl" | "meta" | "shift">): string {
  if (e.ctrl) return `ctrl+${e.name}`;
  if (e.meta) return `meta+${e.name}`;
  if (e.sequence.length === 1 && e.sequence >= " " && e.sequence !== "\x7f" && e.name !== "space") {
    return e.sequence;
  }
  if (e.name === "space") return " ";
  if (e.name.length === 1) return e.shift ? e.name.toUpperCase() : e.name;
  return e.name;
}

/** A single printable character, as typed into an input. */
export const isPrintable = (key: string) => key.length === 1;

const NAMED_KEYS = new Set([
  "return", "escape", "tab", "backspace", "delete", "insert", "space",
  "up", "down", "left", "right", "home", "end", "pageup", "pagedown",
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`),
]);

/** A binding of several printed characters pressed in turn, like `gg`. */
export const isSequence = (binding: string) =>
  binding.length > 1 && !binding.includes("+") && !NAMED_KEYS.has(binding);

/** Single printed keys a key map uses, on their own or as the start of a sequence. */
export function claimedKeys(map: Record<string, string[]>): Set<string> {
  const keys = Object.values(map).flat();
  return new Set([...keys.filter(isPrintable), ...keys.filter(isSequence).map((k) => k[0]!)]);
}

/**
 * Resolves keys to actions, including multi-key sequences like `gg`.
 * Returns the action, or null while a sequence is pending or nothing matched.
 */
export function createKeymap<A extends string>(map: Record<A, string[]>) {
  const bindings = Object.entries(map) as [A, string[]][];
  let pending = "";

  return (key: string): A | null => {
    const candidate = pending + key;
    pending = "";
    const exact = bindings.find(([, keys]) => keys.includes(candidate));
    if (exact) return exact[0];
    if (isPrintable(key) && bindings.some(([, keys]) => keys.some((k) => isSequence(k) && k.startsWith(candidate)))) {
      pending = candidate;
      return null;
    }
    // A broken sequence: the last key may still be bound on its own.
    if (candidate !== key) return bindings.find(([, keys]) => keys.includes(key))?.[0] ?? null;
    return null;
  };
}

/** Applies an editing key to a line of text. Returns null when the key isn't an edit. */
export function editLine(value: string, key: string): string | null {
  if (isPrintable(key)) return value + key;
  switch (key) {
    case "backspace":
      return value.slice(0, -1);
    case "ctrl+w":
      return value.replace(/\S*\s*$/, "");
    case "ctrl+u":
      return "";
  }
  return null;
}
