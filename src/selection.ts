/** The selected sessions by tmux's `$N` id, in the order of selecting. */
export type Selection = readonly string[];

/** `id` added as the last selected, or taken out when it is there. */
export function toggleSelection(selection: Selection, id: string): Selection {
  return selection.includes(id) ? selection.filter((selected) => selected !== id) : [...selection, id];
}

/** The selected sessions that are among `sessions`, in the order of selecting; the last one is the last selected. */
export function selectedOf<S extends { id: string }>(selection: Selection, sessions: readonly S[]): S[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  return selection.flatMap((id) => byId.get(id) ?? []);
}
