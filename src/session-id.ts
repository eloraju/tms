// A session's stable id: tms's own, kept in the session option `@tms_id`, so that what tms stores
// about a session survives a rename. Names change and tmux's `$N` ids are reused after a server
// restart, so neither is a key (ADR #74).

import { type Metadata, parseShowOptions, unquoteOptionValue } from "./meta";

/** The session option that holds the id. */
export const TMS_ID_OPTION = "@tms_id";

/** A fresh id for a session. */
export function newTmsId(): string {
  return crypto.randomUUID();
}

/** A live session as `list-sessions` reports it. `tmsId` is "" for a session without one. */
export interface SessionRow {
  /** tmux's `$N` id. */
  id: string;
  name: string;
  tmsId: string;
}

export interface TmsIdIndex {
  /** Each id carried by exactly one session. Sessions without an id are left out. */
  sessions: Map<string, SessionRow>;
  /** Each id that more than one session carries, with all of them. */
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

/**
 * The tmux arguments that print each session's own `@tms_id`: a line with the session's `$N`, then a
 * line with its value when it has one. A format such as `#{@tms_id}` is no use here: it falls back to
 * server, window and pane options of the same name, and those even win over the session's own.
 */
export function ownIdArgs(sessionIds: readonly string[]): string[] {
  return sessionIds.flatMap((id, i) => [
    ...(i > 0 ? [";"] : []),
    "display-message", "-p", id, ";", "show-options", "-qv", "-t", id, TMS_ID_OPTION,
  ]);
}

/** Reads what `ownIdArgs` printed: the own `@tms_id` of each session that has one, by `$N`. */
export function parseOwnIds(out: string): Map<string, string> {
  const ids = new Map<string, string>();
  let session = "";
  for (const line of out.split("\n")) {
    if (/^\$\d+$/.test(line)) session = line;
    else if (session && line) {
      ids.set(session, line);
      session = "";
    }
  }
  return ids;
}

/**
 * The session's own id in the output of `show-options -t <session>`, or "" when it has none. That
 * command lists only the session's own options, so a server-wide `@tms_id` never shows here.
 */
export function parseOwnIdOption(out: string): string {
  const prefix = `${TMS_ID_OPTION} `;
  const line = out.split("\n").find((l) => l.startsWith(prefix));
  return line === undefined ? "" : unquoteOptionValue(line.slice(prefix.length));
}

/** What tms reads from a session's own options: its metadata and its `@tms_id`. */
export interface SessionOptions {
  meta: Metadata;
  /** "" for a session without an id of its own. */
  tmsId: string;
}

/** A session's options in the output of `show-options -t <session>`. */
export function parseSessionOptions(out: string): SessionOptions {
  return { meta: parseShowOptions(out), tmsId: parseOwnIdOption(out) };
}

/** Why a lookup by id is refused: names every session that shares an id. tms never picks one itself. */
export function sharedIdMessage(shared: ReadonlyMap<string, readonly SessionRow[]>): string {
  const lines = [...shared].map(([tmsId, list]) => {
    const names = list.map((row) => `"${row.name}"`).join(", ");
    return `sessions ${names} share ${TMS_ID_OPTION} ${tmsId}`;
  });
  // A ready command for the last session of the first clash; tms gives it a new id when it next needs one.
  const last = [...shared.values()][0]?.at(-1);
  const fix = `unset it on all but one of them, e.g. tmux set-option -u -t ${shellQuote(`=${last?.name ?? "<session>"}:`)} ${TMS_ID_OPTION}`;
  return [...lines, fix].join("\n");
}

/** `text` as one single-quoted shell word. */
function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}
