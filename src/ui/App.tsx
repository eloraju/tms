import { decodePasteBytes, type ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard, usePaste, useTerminalDimensions } from "@opentui/react";
import { useMemo, useRef, useState } from "react";
import { SORT_LABELS } from "../config";
import { needyOutside } from "../needs";
import * as tmux from "../tmux";
import { createActions } from "./actions";
import { ConfigContext, derive, destinationIndex, initialUi, scopeTitle, TITLE_MARGIN, type Props, type Ui } from "./derive";
import { Footer } from "./Footer";
import { keyName } from "./keys";
import { HelpOverlay, PreviewPane, usePreview } from "./Overlays";
import { DestinationRowView, SessionsRow, TreeRow } from "./Rows";
import { destinationTitle, meetingLine } from "./tree";

export type { Data, Result } from "./derive";
export { nameColor } from "./Rows";

export function App(props: Props) {
  const { config, warning, initial, remembered } = props;
  const { width, height } = useTerminalDimensions();

  const uiRef = useRef<Ui>(null as unknown as Ui);
  if (!uiRef.current) uiRef.current = initialUi(initial, config, warning, remembered);
  const [ui, setUiState] = useState(uiRef.current);
  const update = (patch: Partial<Ui>) => { uiRef.current = { ...uiRef.current, ...patch }; setUiState(uiRef.current); };

  const previewRef = useRef<ScrollBoxRenderable>(null);
  const helpRef = useRef<ScrollBoxRenderable>(null);
  const actions = useMemo(() => createActions({ props, uiRef, previewRef, helpRef, update }), [config]);

  useKeyboard((event) => actions.handleKey(keyName(event)));
  usePaste((event) => actions.handlePaste(decodePasteBytes(event.bytes).replace(/[\r\n]+/g, " ")));

  const { view, sortKey, mode, query, message, data } = ui;
  const derived = derive(ui, config);
  const { matches, sessionsIndex, rows, expanded, treeIndex, highlighted, scope, outside, destinations, selected, needy } = derived;
  const destination = mode.kind === "destination" ? mode : null;
  const previewed = destination ? (destination.subject.kind === "sessions" ? destination.subject.shown : null) : (highlighted?.name ?? null);
  const preview = usePreview(ui.preview ? previewed : null, data, config.preview, ui.preview);

  const listHeight = Math.max(height - 3 - (outside ? 1 : 0), 1);
  const movedContext = destination?.subject.kind === "context" ? destination.subject.path : null;
  const destinationHeight = Math.max(height - 3 - (movedContext ? 1 : 0), 1);
  const leftWidth = Math.max(Math.min(Math.floor(width * 0.4), 60), 24);
  const paneWidth = (ui.preview ? leftWidth : width) - 2;
  const offset = useScrollOffset(view, view === "sessions" ? sessionsIndex : treeIndex, listHeight);
  const destinationCursor = destination ? destinationIndex(derived, destination, data) : 0;
  const destinationOffset = useScrollOffset(
    destination ? `open:${destination.query}` : "closed", destinationCursor, destinationHeight, destination !== null && destination.query !== "",
  );
  const headingIds = useMemo(() => new Set(destinations.map((row) => row.id)), [destinations]);
  const markedIds = useMemo(() => new Set(selected.map((session) => session.id)), [selected]);

  const others = data.sessions.length - (data.current && config.sessions.excludeCurrentSession ? 1 : 0);
  const title = destination
    ? destinationTitle(destination.subject.shown, destination.subject.kind === "sessions" ? destination.subject.sessions.length : 1, paneWidth - TITLE_MARGIN)
    : view === "sessions"
      ? ` all sessions · ${SORT_LABELS[sortKey]}${query ? ` · ${matches.length}/${others}` : ""} `
      : scopeTitle(scope, data.titles, selected.length, needyOutside(data.sessions, needy, scope), paneWidth - TITLE_MARGIN);

  const { theme } = config;
  return (
    <ConfigContext.Provider value={config}>
      <box flexDirection="column" width="100%" height="100%">
        <box flexDirection="row" flexGrow={1}>
          <box {...(ui.preview ? { width: leftWidth } : { flexGrow: 1 })} border borderColor={theme.border} title={title} titleColor={theme.accent} flexDirection="column" overflow="hidden">
            {movedContext ? <text fg={theme.dim} wrapMode="none" truncate>{` ${meetingLine(destinations[destinationCursor], movedContext)}`}</text> : null}
            {destination
              ? destinations.slice(destinationOffset, destinationOffset + destinationHeight).map((row, i) => (
                  <DestinationRowView key={row.id} row={row} paneWidth={paneWidth} headingIds={headingIds} selected={destinationOffset + i === destinationCursor} />
                ))
              : null}
            {destination && destinations.length === 0 ? <text fg={theme.dim} wrapMode="none" truncate>{"  no match"}</text> : null}
            {outside && !destination ? <text fg={theme.dim} wrapMode="none" truncate>{` no match in ${scope[scope.length - 1]} · all contexts shown`}</text> : null}
            {destination ? null : view === "sessions"
              ? matches.slice(offset, offset + listHeight).map((match, i) => (
                  <SessionsRow key={match.session.name} match={match} sortKey={sortKey} selected={offset + i === sessionsIndex} />
                ))
              : rows.slice(offset, offset + listHeight).map((row, i) => (
                  <TreeRow key={row.node.id} row={row} paneWidth={paneWidth} expanded={expanded} current={data.current} selected={offset + i === treeIndex} marked={row.node.kind === "session" && markedIds.has(row.node.session.id)} />
                ))}
            {view === "sessions" && matches.length === 0 ? (
              <text fg={theme.dim} wrapMode="none" truncate>{query ? `  no match · enter creates "${tmux.sanitizeName(query)}"` : "  no other sessions"}</text>
            ) : null}
          </box>
          {ui.preview ? <PreviewPane name={previewed} preview={preview} scrollRef={previewRef} /> : null}
          {mode.kind === "help" ? <HelpOverlay width={width} height={height - 1} scrollRef={helpRef} /> : null}
        </box>
        <Footer mode={mode} view={view} next={actions.nextView(view)} query={query} preview={ui.preview} message={message} line={derived.keyLine} />
      </box>
    </ConfigContext.Provider>
  );
}

function useScrollOffset(view: string, cursor: number, size: number, fromTop = false): number {
  const offset = useRef(0);
  const lastView = useRef(view);
  if (lastView.current !== view) {
    lastView.current = view;
    offset.current = fromTop ? 0 : Math.max(0, cursor - Math.floor(size / 2));
  }
  if (cursor < offset.current) offset.current = cursor;
  else if (cursor >= offset.current + size) offset.current = cursor - size + 1;
  return (offset.current = Math.max(0, offset.current));
}
