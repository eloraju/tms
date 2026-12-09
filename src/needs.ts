import type { AgentStateName, StateStyle } from "./config";
import type { Session } from "./tmux";

/** A pane on the needs-me list. */
export interface NeedyPane {
  session: string;
  /** The pane's id, e.g. `%86`. */
  pane: string;
  state: "waiting" | "done";
  /** Unix seconds when the recorded state was entered. */
  since: number;
}

/** Session name → position on the needs-me list of its most urgent pane. */
export type Pins = ReadonlyMap<string, number>;

const RANK = { waiting: 0, done: 1 } as const;

/** `%9` before `%10`: tmux numbers panes in creation order. */
const paneNumber = (pane: string) => Number(pane.slice(1)) || 0;

/**
 * Every pane that needs you: those shown `waiting` or `done`. The shown state already makes a seen
 * `done` idle and a `done` with running tasks running, and the snapshot leaves out left-over
 * markers, so the shown state is all this reads. Waiting first, then done, the oldest first in
 * each, then by session name and pane id, so the order is the same on every read. The picker, `tms
 * next` and the status bar all read this list.
 */
export function needsMe(sessions: readonly Pick<Session, "name" | "agents">[]): NeedyPane[] {
  const needy: NeedyPane[] = [];
  for (const { name, agents } of sessions) {
    for (const { pane, state, since } of agents) {
      if (state === "waiting" || state === "done") needy.push({ session: name, pane, state, since });
    }
  }
  return needy.sort(
    (a, b) =>
      RANK[a.state] - RANK[b.state] ||
      a.since - b.since ||
      a.session.localeCompare(b.session) ||
      paneNumber(a.pane) - paneNumber(b.pane),
  );
}

/**
 * How many sessions with a pane on the needs-me list are outside `scope`: their context is neither
 * the scope nor inside it, and a session in no context is outside every scope. Sessions, not panes.
 * 0 for the empty scope, which holds everything.
 */
export function needyOutside(
  sessions: readonly { name: string; context: readonly string[] }[],
  needy: readonly NeedyPane[],
  scope: readonly string[],
): number {
  if (scope.length === 0) return 0;
  const inside = (context: readonly string[]) => scope.every((key, i) => context[i] === key);
  const outside = new Set(sessions.filter((s) => !inside(s.context)).map((s) => s.name));
  return new Set(needy.map((p) => p.session).filter((name) => outside.has(name))).size;
}

/** Where each session with a needy pane is pinned: the position of its most urgent pane. */
export function pinOrder(needy: readonly NeedyPane[]): Pins {
  const pins = new Map<string, number>();
  needy.forEach((p, i) => {
    if (!pins.has(p.session)) pins.set(p.session, i);
  });
  return pins;
}

/**
 * The pane a switch to a session lands on: its most urgent pane on the needs-me list, which may be
 * in a window other than the active one. Undefined for a session that isn't pinned, and with no
 * list (pinning off): the switch then opens the session's active pane.
 */
export function landingPane(needy: readonly NeedyPane[] | null, session: string): string | undefined {
  return needy?.find((p) => p.session === session)?.pane;
}

/**
 * The pane `tms next` goes to: the first that needs you, or the one after the pane on screen when
 * that is on the list too, so repeated presses reach every pane. Null when there is nowhere to go.
 */
export function nextPane(needy: readonly NeedyPane[], onScreen: string | null): NeedyPane | null {
  const at = needy.findIndex((p) => p.pane === onScreen);
  if (at < 0) return needy[0] ?? null;
  const next = needy[(at + 1) % needy.length]!;
  return next.pane === onScreen ? null : next;
}

/** In tmux markup a `#` can start a style or a format, so text that isn't markup doubles it. */
const escapeMarkup = (text: string) => text.replaceAll("#", "##");

const PLACEHOLDER = /\{(waiting|done|running|idle|next)\}/g;

/**
 * The status-bar summary, as tmux markup for `@tms_status`. `{waiting}`, `{done}`, `{running}` and
 * `{idle}` become the state's icon and its pane count in the state's colour and weight, and
 * nothing for a zero count. `{next}` becomes the session `tms next` would go to from a pane not on
 * the list. Other text is kept; runs of spaces collapse and the ends are trimmed, so a zero count
 * leaves no gap. Counts are panes, across every session given.
 */
export function summary(
  sessions: readonly Pick<Session, "name" | "agents">[],
  format: string,
  states: Record<AgentStateName, StateStyle>,
): string {
  const counts: Record<AgentStateName, number> = { waiting: 0, done: 0, running: 0, idle: 0 };
  for (const { agents } of sessions) for (const { state } of agents) counts[state]++;
  const filled = format.replace(PLACEHOLDER, (_, key: AgentStateName | "next") => {
    if (key === "next") return escapeMarkup(nextPane(needsMe(sessions), null)?.session ?? "");
    if (counts[key] === 0) return "";
    const { icon, color, bold } = states[key];
    return `#[fg=${color}${bold ? ",bold" : ""}]${escapeMarkup(icon)}${counts[key]}#[default]`;
  });
  return filled.replace(/ {2,}/g, " ").trim();
}
