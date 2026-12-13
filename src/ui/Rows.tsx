import type { ReactNode } from "react";
import type { Config, SortKey } from "../config";
import type * as tmux from "../tmux";
import { formatAge } from "../utils";
import { useConfig } from "./derive";
import { fitHeading, MARK } from "./heading";
import type { Match } from "./list";
import type { DestinationRow, Row } from "./tree";

const TIME_WIDTH = 6;
const ago = (ts: number): string => (ts ? formatAge(Math.floor(Date.now() / 1000) - ts) : "-");

const statusWidth = (states: Config["agent"]["states"], headings: boolean) =>
  Math.max(...Object.values(states).map((s) => 1 + [...s.icon].length + (s.showAge ? 4 : 0) + Math.max(s.showTasks ? 6 : 0, headings ? 3 : 0)));

export const nameColor = (agent: tmux.Agent | null, states: Config["agent"]["states"], fallback?: string): string | undefined =>
  agent && states[agent.state].colorName ? states[agent.state].color : fallback;

function StatusColumn({ agent, running, headings = false }: { agent: tmux.Agent | null; running?: number; headings?: boolean }) {
  const { states } = useConfig().agent;
  const style = agent ? states[agent.state] : null;
  const count = !agent || !style ? "" : running !== undefined ? (running > 0 ? ` ${running}` : "") : style.showTasks && agent.tasks ? ` ${agent.tasks.ready}/${agent.tasks.total}` : "";
  return (
    <text width={statusWidth(states, headings)} flexShrink={0} wrapMode="none">
      {agent && style ? (
        <span fg={style.color}>{" "}{style.bold ? <strong>{style.icon}</strong> : style.icon}{style.showAge ? ` ${ago(agent.since)}` : ""}{count}</span>
      ) : ""}
    </text>
  );
}

function RowBox({ selected, children, right }: { selected: boolean; children: ReactNode; right?: ReactNode }) {
  const { theme } = useConfig();
  return (
    <box flexDirection="row" height={1} backgroundColor={selected ? theme.selectedBg : undefined}>
      <text flexGrow={1} wrapMode="none" truncate>
        <span fg={selected ? theme.accent : undefined}>{selected ? "▌" : " "}</span>
        {children}
      </text>
      {right}
    </box>
  );
}

export function SessionsRow({ match, sortKey, selected }: { match: Match<tmux.Session>; sortKey: SortKey; selected: boolean }) {
  const { theme, agent } = useConfig();
  const { session, positions } = match;
  const time = sortKey === "activity" ? session.activity : session.lastAttached;
  return (
    <RowBox
      selected={selected}
      right={
        <>
          <StatusColumn agent={session.agent} />
          <text fg={theme.dim} width={TIME_WIDTH} flexShrink={0} textAlign="right" wrapMode="none">{`${ago(time)} `}</text>
        </>
      }
    >
      <span fg={nameColor(session.agent, agent.states)}>
        {[...session.name].map((ch, i) => (positions.has(i) ? <span key={i} fg={theme.match}>{ch}</span> : ch))}
      </span>
    </RowBox>
  );
}

export function TreeRow({
  row, paneWidth, expanded, current, selected, marked = false, dim = false,
}: {
  row: Row; paneWidth: number; expanded: ReadonlySet<string>; current: string | null; selected: boolean; marked?: boolean; dim?: boolean;
}) {
  const { theme, agent: agentConfig } = useConfig();
  const { node, depth } = row;
  const indent = "  ".repeat(depth);
  const open = node.kind === "group" && expanded.has(node.id);
  const agent = node.kind === "group" ? node.agent : node.session.agent;
  const isCurrent = node.kind === "session" && node.session.name === current;
  const fallback = node.kind === "group" ? theme.heading : isCurrent ? theme.current : undefined;
  const textColor = dim ? theme.dim : nameColor(agent, agentConfig.states, fallback);

  if (node.kind === "group") {
    const columns = paneWidth - 1 - indent.length - 2 - statusWidth(agentConfig.states, true);
    const heading = fitHeading({ title: node.title, contextKey: node.name, count: open ? null : node.count }, columns);
    return (
      <RowBox selected={selected} right={<StatusColumn agent={agent} running={node.running} headings />}>
        {indent}
        <span fg={dim ? theme.dim : theme.accent}>{open ? "▾ " : "▸ "}</span>
        <strong><span fg={textColor}>{heading.text}</span></strong>
        {heading.contextKey === null ? "" : <span fg={theme.dim}>{`${MARK}${heading.contextKey}`}</span>}
        {heading.count === null ? "" : <span fg={theme.dim}>{` (${heading.count})`}</span>}
      </RowBox>
    );
  }
  return (
    <RowBox selected={selected} right={<StatusColumn agent={agent} headings />}>
      {indent}
      {marked ? <span fg={theme.accent}>{"● "}</span> : "  "}
      <span fg={textColor}>{node.session.name}</span>
      {isCurrent ? <span fg={theme.dim}> (current)</span> : ""}
    </RowBox>
  );
}

export function DestinationRowView({
  row, paneWidth, headingIds, selected,
}: {
  row: DestinationRow; paneWidth: number; headingIds: ReadonlySet<string>; selected: boolean;
}) {
  const { theme } = useConfig();
  if (row.group) {
    return (
      <TreeRow
        row={{ node: row.group, depth: row.depth, parent: null }}
        paneWidth={paneWidth}
        expanded={headingIds}
        current={null}
        selected={selected}
        dim={row.meets === "shown"}
      />
    );
  }
  return <RowBox selected={selected}><span fg={theme.dim}>{`  ${row.label}`}</span></RowBox>;
}
