// The line a context key prompt shows about the text typed: pure, from what the picker already knows.
import { parseContextKey } from "./contexts";

export type KeyLine =
  | { kind: "none" }
  | { kind: "invalid"; text: string }
  | { kind: "taken"; text: string }
  | { kind: "replaces"; text: string };

/** What the prompt says about `value` as the context key of a context inside `parent`. `own` is the context key it has now, or null for a context that is new. */
export function keyLine(
  value: string,
  parent: readonly string[],
  own: string | null,
  beside: readonly { contextKey: string; archived: boolean }[],
): KeyLine {
  if (value.trim() === "") return { kind: "none" };
  const parsed = parseContextKey(value);
  if ("problem" in parsed) return { kind: "invalid", text: parsed.problem };
  const { contextKey } = parsed;
  if (contextKey === own) return { kind: "none" };
  // Exactly, byte for byte: a context is found by its context key exactly, so "caladan" is not "Caladan".
  const other = beside.find((b) => b.contextKey === contextKey);
  if (!other) return { kind: "none" };
  if (other.archived) return { kind: "replaces", text: "replaces an archived context" };
  return { kind: "taken", text: `"${[...parent, contextKey].join(" / ")}" already exists` };
}
