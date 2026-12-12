// What sits beside a context, worked out from the picker's own data: nothing here reads the store.
import { groupId, type GroupNode } from "./tree";

/** The contexts directly inside `place`: those with a heading in `whole` as not archived, those only in `contexts` as archived. */
export function contextsInside(
  whole: GroupNode,
  contexts: ReadonlySet<string>,
  place: readonly string[],
): { contextKey: string; archived: boolean }[] {
  let node: GroupNode | undefined = whole;
  for (let i = 1; node && i <= place.length; i++) {
    const id = groupId(place.slice(0, i));
    node = node.children.find((c): c is GroupNode => c.kind === "group" && c.id === id);
  }
  const shown = (node?.children ?? []).flatMap((c) => (c.kind === "group" ? [c.name] : []));
  const inside: { contextKey: string; archived: boolean }[] = shown.map((contextKey) => ({ contextKey, archived: false }));
  // A context key cannot contain "/" (`parsePath`), so a path splits back into its context keys.
  for (const joined of contexts) {
    const path = joined.split("/");
    if (path.length !== place.length + 1 || !place.every((contextKey, i) => path[i] === contextKey)) continue;
    const contextKey = path.at(-1)!;
    if (!shown.includes(contextKey)) inside.push({ contextKey, archived: true });
  }
  return inside;
}

/** What the first prompt says before the arrow: "new context in Atreides / Arrakis", or "new context at the top level" for the empty path. */
export function placeLabel(place: readonly string[]): string {
  return place.length ? `new context in ${place.join(" / ")}` : "new context at the top level";
}
