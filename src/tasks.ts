/**
 * Child tasks of an agent (subagents, delegated work), tracked per pane as a log of events:
 * `+id` when one starts, `-id` when one ends. Hooks append to the log, which tmux does atomically,
 * so tasks starting in parallel can't overwrite each other's update the way a counter could.
 *
 * A round starts when a task starts while none are running; the tally covers the current round.
 */

export interface Tally {
  /** Tasks of the current round that have finished. */
  ready: number;
  total: number;
  running: string[];
}

interface Round {
  started: string[];
  ended: Set<string>;
}

const tokens = (log: string) => log.split(/\s+/).filter((t) => /^[+-]\S/.test(t));

function currentRound(log: string): Round {
  let round: Round = { started: [], ended: new Set() };
  for (const token of tokens(log)) {
    const id = token.slice(1);
    if (token[0] === "+") {
      const running = round.started.filter((s) => !round.ended.has(s));
      if (round.started.length > 0 && running.length === 0) round = { started: [], ended: new Set() };
      if (!round.started.includes(id)) round.started.push(id);
    } else if (round.started.includes(id)) {
      round.ended.add(id);
    }
  }
  return round;
}

/** The current round's tally, or null when no task is running. */
export function tally(log: string): Tally | null {
  const { started, ended } = currentRound(log);
  const running = started.filter((id) => !ended.has(id));
  if (running.length === 0) return null;
  return { ready: started.length - running.length, total: started.length, running };
}

/** A token for the log; ids lose any whitespace so they stay one token. */
export const taskEvent = (kind: "start" | "end", id: string) => `${kind === "start" ? "+" : "-"}${id.replace(/\s+/g, "")}`;

/**
 * The log after the harness says exactly which tasks are running: tasks tms thought were running
 * but aren't listed have ended (their end event was missed, e.g. a cancelled subagent), and listed
 * ones tms never saw start are added. Only the current round is kept, and nothing at all once no
 * task runs.
 */
export function syncLog(log: string, runningIds: readonly string[]): string {
  const { started, ended } = currentRound(log);
  const listed = new Set(runningIds.map((id) => id.replace(/\s+/g, "")).filter(Boolean));
  if (listed.size === 0) return "";
  const all = [...started, ...[...listed].filter((id) => !started.includes(id))];
  // Everything not listed has finished, whether its end was seen (it's in `ended`) or not.
  const finished = all.filter((id) => !listed.has(id));
  return [...all.map((id) => `+${id}`), ...finished.map((id) => `-${id}`)].join(" ");
}

/**
 * Task ids from a JSON payload field (dotted path, e.g. `background_tasks`): an array of ids, or of
 * objects with an `id`. Objects with a `status` count only while it is "running"; with `type` given,
 * only objects of that `type` count (bare ids then don't). Null when the field is missing or isn't
 * such an array.
 */
export function idsFromField(payload: unknown, field: string, type?: string): string[] | null {
  const value = lookup(payload, field);
  if (!Array.isArray(value)) return null;
  return value.flatMap((item): string[] => {
    if (typeof item === "string") return type === undefined ? [item] : [];
    if (item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string") {
      const { id, status, type: itemType } = item as { id: string; status?: unknown; type?: unknown };
      if (type !== undefined && itemType !== type) return [];
      return status === undefined || status === "running" ? [id] : [];
    }
    return [];
  });
}

/** A string field from a JSON payload (dotted path), e.g. `agent_id`. */
export function stringField(payload: unknown, field: string): string | null {
  const value = lookup(payload, field);
  return typeof value === "string" && value !== "" ? value : null;
}

function lookup(payload: unknown, path: string): unknown {
  let value = payload;
  for (const key of path.split(".")) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}
