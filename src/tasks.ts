/** Child task event log (`+id` / `-id`) appended atomically to `@agent_tasks`. */
export interface Tally {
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
      if (round.started.length > 0 && round.started.every((s) => round.ended.has(s))) round = { started: [], ended: new Set() };
      if (!round.started.includes(id)) round.started.push(id);
    } else if (round.started.includes(id)) {
      round.ended.add(id);
    }
  }
  return round;
}

export function tally(log: string): Tally | null {
  const { started, ended } = currentRound(log);
  const running = started.filter((id) => !ended.has(id));
  return running.length === 0 ? null : { ready: started.length - running.length, total: started.length, running };
}

export const taskEvent = (kind: "start" | "end", id: string) =>
  `${kind === "start" ? "+" : "-"}${id.replace(/\s+/g, "")}`;

export function syncLog(log: string, runningIds: readonly string[]): string {
  const { started } = currentRound(log);
  const listed = new Set(runningIds.map((id) => id.replace(/\s+/g, "")).filter(Boolean));
  if (listed.size === 0) return "";
  const all = [...started, ...[...listed].filter((id) => !started.includes(id))];
  const finished = all.filter((id) => !listed.has(id));
  return [...all.map((id) => `+${id}`), ...finished.map((id) => `-${id}`)].join(" ");
}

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
