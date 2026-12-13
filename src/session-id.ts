import { type Metadata, parseShowOptions, unquoteOptionValue } from "./meta";

export const TMS_ID_OPTION = "@tms_id";
export const newTmsId = (): string => crypto.randomUUID();

export interface SessionRow {
  id: string;
  name: string;
  tmsId: string;
}

export interface TmsIdIndex {
  sessions: Map<string, SessionRow>;
  shared: Map<string, SessionRow[]>;
}

export function indexByTmsId(rows: readonly SessionRow[]): TmsIdIndex {
  const carriers = new Map<string, SessionRow[]>();
  for (const row of rows) {
    if (!row.tmsId) continue;
    const list = carriers.get(row.tmsId);
    if (list) list.push(row);
    else carriers.set(row.tmsId, [row]);
  }
  const sessions = new Map<string, SessionRow>();
  const shared = new Map<string, SessionRow[]>();
  for (const [tmsId, list] of carriers) {
    if (list.length === 1) sessions.set(tmsId, list[0]!);
    else shared.set(tmsId, list);
  }
  return { sessions, shared };
}

export function parseOwnIdOption(out: string): string {
  const prefix = `${TMS_ID_OPTION} `;
  const line = out.split("\n").find((l) => l.startsWith(prefix));
  return line === undefined ? "" : unquoteOptionValue(line.slice(prefix.length));
}

export interface SessionOptions {
  meta: Metadata;
  tmsId: string;
}

export const parseSessionOptions = (out: string): SessionOptions => ({
  meta: parseShowOptions(out),
  tmsId: parseOwnIdOption(out),
});

export function sharedIdMessage(shared: ReadonlyMap<string, readonly SessionRow[]>): string {
  const lines = [...shared].map(([tmsId, list]) =>
    `sessions ${list.map((row) => `"${row.name}"`).join(", ")} share ${TMS_ID_OPTION} ${tmsId}`,
  );
  const last = [...shared.values()][0]?.at(-1);
  const quoted = `'${`=${last?.name ?? "<session>"}:`.replaceAll("'", `'\\''`)}'`;
  return [...lines, `unset it on all but one of them, e.g. tmux set-option -u -t ${quoted} ${TMS_ID_OPTION}`].join("\n");
}
