/** Fold state, cursor, and multi-session selection for the contexts view. */
import { findAncestorIds, groupId, sessionId, type GroupNode } from "./tree";

export interface TreeState {
  expanded: ReadonlySet<string>;
  cursorId: string;
}

export type Selection = readonly string[];

export function toggleSelection(selection: Selection, id: string): Selection {
  return selection.includes(id) ? selection.filter((selected) => selected !== id) : [...selection, id];
}

export function selectedOf<S extends { id: string }>(selection: Selection, sessions: readonly S[]): S[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  return selection.flatMap((id) => byId.get(id) ?? []);
}

export function initialTree(scope: GroupNode, current: string | null): TreeState {
  const id = current === null ? null : sessionId(current);
  const above = id === null ? null : findAncestorIds(scope, id);
  return id !== null && above !== null
    ? { expanded: new Set(above), cursorId: id }
    : { expanded: new Set(), cursorId: scope.children[0]?.id ?? "" };
}

export const renameInTree = (state: TreeState, from: string, to: string): TreeState =>
  state.cursorId === sessionId(from) ? { ...state, cursorId: sessionId(to) } : state;

export const afterMove = (state: TreeState, destination: readonly string[], name: string): TreeState => ({
  expanded: unfoldedTo(state.expanded, destination),
  cursorId: sessionId(name),
});

export const afterContextEdit = (state: TreeState, path: readonly string[]): TreeState => ({
  expanded: unfoldedTo(state.expanded, path.slice(0, -1)),
  cursorId: groupId([...path]),
});

function unfoldedTo(expanded: ReadonlySet<string>, path: readonly string[]): Set<string> {
  const unfolded = new Set(expanded);
  for (let i = 1; i <= path.length; i++) unfolded.add(groupId(path.slice(0, i)));
  return unfolded;
}

export function renameContextInTree(state: TreeState, from: readonly string[], to: readonly string[]): TreeState {
  const old = groupId([...from]);
  const now = groupId([...to]);
  const rewrite = (id: string) => (id === old || id.startsWith(`${old}/`) ? now + id.slice(old.length) : id);
  return { expanded: new Set([...state.expanded].map(rewrite)), cursorId: rewrite(state.cursorId) };
}

export const afterContextMove = (state: TreeState, from: readonly string[], to: readonly string[]): TreeState =>
  afterContextEdit(renameContextInTree(state, from, to), to);
