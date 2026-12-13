import type { AgentStateName, StateStyle } from "./config";
import type { Session } from "./tmux";
import { pathStartsWith } from "./utils";

export interface NeedyPane {
  session: string;
  pane: string;
  state: "waiting" | "done";
  since: number;
}

export type Pins = ReadonlyMap<string, number>;

const RANK = { waiting: 0, done: 1 } as const;
const paneNumber = (pane: string) => Number(pane.slice(1)) || 0;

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

export function needyOutside(
  sessions: readonly { name: string; context: readonly string[] }[],
  needy: readonly NeedyPane[],
  scope: readonly string[],
): number {
  if (scope.length === 0) return 0;
  const outside = new Set(sessions.filter((s) => !pathStartsWith(s.context, scope)).map((s) => s.name));
  return new Set(needy.map((p) => p.session).filter((name) => outside.has(name))).size;
}

export function pinOrder(needy: readonly NeedyPane[]): Pins {
  const pins = new Map<string, number>();
  needy.forEach((p, i) => {
    if (!pins.has(p.session)) pins.set(p.session, i);
  });
  return pins;
}

export const landingPane = (needy: readonly NeedyPane[] | null, session: string): string | undefined =>
  needy?.find((p) => p.session === session)?.pane;

export function nextPane(needy: readonly NeedyPane[], onScreen: string | null): NeedyPane | null {
  const at = needy.findIndex((p) => p.pane === onScreen);
  if (at < 0) return needy[0] ?? null;
  const next = needy[(at + 1) % needy.length]!;
  return next.pane === onScreen ? null : next;
}

const escapeMarkup = (text: string) => text.replaceAll("#", "##");
const PLACEHOLDER = /\{(waiting|done|running|idle|next)\}/g;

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
