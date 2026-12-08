import { decodePasteBytes, type ScrollBoxRenderable, type StyledText } from "@opentui/core";
import { useKeyboard, usePaste, useTerminalDimensions } from "@opentui/react";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ansiToStyled } from "./ansi";
import {
  hotkeysFor,
  SEARCH_KEYS,
  SORT_LABELS,
  VIEW_ACTIONS,
  viewCycle,
  viewForAction,
  type Action,
  type Config,
  type SortKey,
  type ViewName,
} from "./config";
import { helpSections, keyLabel } from "./help";
import { createKeymap, editLine, isPrintable, keyName } from "./keys";
import { filterSessions, sortSessions, type Match } from "./list";
import { autoGrouped } from "./auto-groups";
import { landingPane, needsMe, pinOrder, type NeedyPane, type Pins } from "./needs";
import { createFailure, nameProblem, startDirectory } from "./new-session";
import * as tmux from "./tmux";
import {
  ancestorIds,
  buildTree,
  filterTree,
  groupIds,
  sessionAt,
  visibleRows,
  type GroupNode,
  type Row,
} from "./tree";
import {
  focusTrees,
  initialTrees,
  perTreeView,
  renameInTrees,
  type TreeState,
  type Trees,
  type TreeView,
} from "./tree-state";

/** `pane`: where a switch lands, when not the session's active pane (see landingPane). */
export type Result = { type: "switch"; name: string; pane?: string } | { type: "create"; name: string } | null;

/** A session as the picker holds it: `context` is the path of the context it is a member of, empty for none. */
export interface PickerSession extends tmux.Session {
  context: readonly string[];
}

export interface Data {
  sessions: PickerSession[];
  current: string | null;
  /** Each context's title, by its path joined with "/" (see `contextPaths`). */
  titles: ReadonlyMap<string, string>;
}

interface Props {
  config: Config;
  /** A problem found on opening, such as with the config file, shown in the footer until the first key press. */
  warning: string | null;
  initial: Data;
  reload: () => Promise<Data>;
  onExit: (result: Result) => void;
}

/** `autoGroups` groups sessions by name prefix; the config names it `groups`. */
type View = "list" | TreeView;

const VIEW_LABELS: Record<View, string> = { list: "list", autoGroups: "groups", contexts: "contexts" };
const VIEW_OF: Record<ViewName, View> = { list: "list", groups: "autoGroups", contexts: "contexts" };

/**
 * The tree state a view uses. The list has none of its own, so it gets the contexts view's. Nothing
 * the list shows comes from that state, and the list's own keys never move its cursor or folds
 * (`updateTree` and `toggle` are not called from the list). A rename or a create from the list does
 * change it, as it changes every tree view's: the cursor follows the session (see `renameInTrees`,
 * `focusTrees`).
 */
const treeViewOf = (view: View): TreeView => (view === "list" ? "contexts" : view);

/** The views that take a query: the list filters its rows, the contexts view its tree (see filterTree). */
const searchable = (view: View) => view === "list" || view === "contexts";

/** The contexts view with a query: its tree is filtered, and every kept heading shown unfolded. */
const filtering = (ui: Pick<Ui, "view" | "query">) => ui.view === "contexts" && ui.query !== "";

/** What `toggleView` cycles through; the first is the view tms opens in. */
const viewsFor = (config: Config): View[] => viewCycle(config).map((name) => VIEW_OF[name]);
type Mode =
  | { kind: "nav" }
  | { kind: "search" }
  | { kind: "help" }
  | { kind: "rename"; target: string; value: string }
  /** `directory` is fixed when the prompt opens; `busy` while tmux creates the session. */
  | { kind: "newSession"; value: string; directory: string; error: string | null; busy: boolean }
  /** `then`: tree row to put the cursor on after the kill. */
  | { kind: "confirmKill"; target: string; then?: string };

const ConfigContext = createContext<Config>(null as unknown as Config);
const useConfig = () => useContext(ConfigContext);


interface Ui {
  data: Data;
  view: View;
  sortKey: SortKey;
  mode: Mode;
  query: string;
  listCursor: number;
  /** Fold state and cursor of each tree view, kept while switching views. */
  trees: Trees;
  message: string | null;
}

interface Derived {
  matches: Match<PickerSession>[];
  listIndex: number;
  rows: Row[];
  /** The whole tree of the view on screen, before any filter. */
  tree: GroupNode;
  /** The headings unfolded on screen: the view's own folds, or every heading while filtering. */
  expanded: ReadonlySet<string>;
  treeIndex: number;
  treeRow: Row | undefined;
  highlighted: tmux.Session | undefined;
  /** Session name → jump key, for the sessions in the current view. */
  hotkeys: Map<string, string>;
}

/** Hands out jump keys in order. The current session gets none: switching to it is a no-op. */
function assignHotkeys(names: string[], current: string | null, keys: string[]): Map<string, string> {
  const free = names.filter((n) => n !== current);
  return new Map(free.slice(0, keys.length).map((name, i) => [name, keys[i]!]));
}

// Memoised on the inputs that change least often, so cursor moves don't rebuild the tree.
const memo = <A extends unknown[], R>(fn: (...args: A) => R) => {
  let lastArgs: A | null = null;
  let last: R;
  return (...args: A): R => {
    if (!lastArgs || args.some((a, i) => a !== lastArgs![i])) {
      last = fn(...args);
      lastArgs = args;
    }
    return last;
  };
};

function createDerive(config: Config) {
  const jumpKeys = hotkeysFor(config);
  // List: by default everything but the current session, so Enter right away jumps back.
  const listed = memo((data: Data, sortKey: SortKey, query: string) =>
    filterSessions(
      sortSessions(
        config.list.excludeCurrentSession ? data.sessions.filter((s) => s.name !== data.current) : data.sessions,
        sortKey,
        pinsFor(data, config),
      ),
      query,
    ),
  );
  const trees = perTreeView((view) => memo((data: Data, sortKey: SortKey) => buildTreeView(view, data, sortKey, config)));
  const rows = memo((root: GroupNode, expanded: ReadonlySet<string>) => visibleRows(root, expanded));
  const filtered = memo((root: GroupNode, query: string) => filterTree(root, query));
  const unfolded = memo((root: GroupNode): ReadonlySet<string> => new Set(groupIds(root)));
  const listHotkeys = memo((matches: Match<PickerSession>[], current: string | null) =>
    assignHotkeys(
      matches.map((m) => m.session.name),
      current,
      jumpKeys,
    ),
  );
  const treeHotkeys = memo((rows: Row[], current: string | null) =>
    assignHotkeys(
      rows.flatMap((r) => (r.node.kind === "session" ? [r.node.session.name] : [])),
      current,
      jumpKeys,
    ),
  );

  return (ui: Ui): Derived => {
    const matches = listed(ui.data, ui.sortKey, ui.query);
    const listIndex = Math.min(ui.listCursor, Math.max(matches.length - 1, 0));
    const treeView = treeViewOf(ui.view);
    const built = trees[treeView](ui.data, ui.sortKey);
    const root = filtering(ui) ? filtered(built, ui.query) : built;
    const expanded = filtering(ui) ? unfolded(root) : ui.trees[treeView].expanded;
    const visible = rows(root, expanded);
    // A row the filter hid, by a rename, a kill or a reload, leaves the cursor on the first session row.
    const cursorAt = visible.findIndex((r) => r.node.id === ui.trees[treeView].cursorId);
    const fallback = filtering(ui) ? visible.findIndex((r) => r.node.kind === "session") : 0;
    const treeIndex = Math.max(cursorAt >= 0 ? cursorAt : fallback, 0);
    const treeRow = visible[treeIndex];
    const highlighted =
      ui.view === "list"
        ? matches[listIndex]?.session
        : treeRow?.node.kind === "session"
          ? treeRow.node.session
          : undefined;
    const hotkeys =
      ui.view === "list"
        ? listHotkeys(matches, ui.data.current)
        : treeHotkeys(visible, ui.data.current);
    return { matches, listIndex, rows: visible, tree: built, expanded, treeIndex, treeRow, highlighted, hotkeys };
  };
}

const needyCache = new WeakMap<Data, { needy: NeedyPane[]; pins: Pins }>();

/** The snapshot's needs-me list and the pins it gives, built once per snapshot. */
function needsOf(data: Data): { needy: NeedyPane[]; pins: Pins } {
  let needs = needyCache.get(data);
  if (!needs) {
    const needy = needsMe(data.sessions);
    needyCache.set(data, (needs = { needy, pins: pinOrder(needy) }));
  }
  return needs;
}

/** Where the sessions that need you are pinned. None when `list.pinNeedsMe` is off. */
function pinsFor(data: Data, config: Config): Pins | undefined {
  return config.list.pinNeedsMe ? needsOf(data).pins : undefined;
}

/** The needs-me list that picks where a switch lands. None when `list.pinNeedsMe` is off. */
function needyFor(data: Data, config: Config): NeedyPane[] | null {
  return config.list.pinNeedsMe ? needsOf(data).needy : null;
}

/** Sessions in the auto-groups view: one level, a group per prefix plus `other`, always shown as groups. */
function buildAutoGroupTree(data: Data, sortKey: SortKey, config: Config): GroupNode {
  const sessions = data.sessions.map((s) => autoGrouped(s, config.autoGroups.prefixes));
  return buildTree(sessions, sortKey, { pins: pinsFor(data, config) });
}

/**
 * Sessions under the contexts they are members of, each heading kept even with one member, and the
 * sessions in no context after the headings.
 */
function buildContextTree(data: Data, sortKey: SortKey, config: Config): GroupNode {
  const sessions = data.sessions.map((s) => ({ ...s, group: [...s.context] }));
  return buildTree(sessions, sortKey, {
    looseSessionsLast: true,
    titles: data.titles,
    pins: pinsFor(data, config),
  });
}

/** The tree a tree view draws. The one place that tells the tree views apart by name. */
function buildTreeView(view: TreeView, data: Data, sortKey: SortKey, config: Config): GroupNode {
  switch (view) {
    case "autoGroups":
      return buildAutoGroupTree(data, sortKey, config);
    case "contexts":
      return buildContextTree(data, sortKey, config);
  }
}

function initialUi(data: Data, config: Config, views: View[], warning: string | null): Ui {
  const sortKey = config.list.sortOrder[0]!;
  return {
    data,
    view: views[0]!,
    sortKey,
    mode: { kind: "nav" },
    query: "",
    listCursor: 0,
    trees: initialTrees((view) => buildTreeView(view, data, sortKey, config), data.current),
    message: warning,
  };
}

/** Navigation keys: everything but `confirm`, which only applies while confirming a kill. */
const navKeys = ({ confirm, ...keys }: Config["keys"]): Record<Exclude<Action, "confirm">, string[]> => keys;

export function App({ config, warning, initial, reload, onExit }: Props) {
  const { width, height } = useTerminalDimensions();
  const derive = useMemo(() => createDerive(config), [config]);

  // Several keys can arrive before React re-renders (fast typing, key repeat), so handlers read
  // and write this ref synchronously and React state only triggers the redraw.
  const views = useMemo(() => viewsFor(config), [config]);
  const nextView = (view: View) => views[(views.indexOf(view) + 1) % views.length]!;

  const uiRef = useRef<Ui>(null as unknown as Ui);
  if (!uiRef.current) uiRef.current = initialUi(initial, config, views, warning);
  const [ui, setUiState] = useState(uiRef.current);
  const update = (patch: Partial<Ui>) => {
    uiRef.current = { ...uiRef.current, ...patch };
    setUiState(uiRef.current);
  };
  /** Updates the state of the tree view on screen. */
  const updateTree = (patch: Partial<TreeState>) => {
    const { trees, view } = uiRef.current;
    const treeView = treeViewOf(view);
    update({ trees: { ...trees, [treeView]: { ...trees[treeView], ...patch } } });
  };
  const previewRef = useRef<ScrollBoxRenderable>(null);
  const helpRef = useRef<ScrollBoxRenderable>(null);
  const keymap = useMemo(() => createKeymap(navKeys(config.keys)), [config]);
  const searchKeymap = useMemo(() => createKeymap(SEARCH_KEYS), []);

  const refresh = async () => {
    try {
      update({ data: await reload() });
    } catch (e) {
      update({ message: e instanceof Error ? e.message : String(e) });
    }
  };

  const run = async (action: () => Promise<void>) => {
    update({ message: null });
    try {
      await action();
    } catch (e) {
      update({ message: e instanceof Error ? e.message : String(e) });
    }
    await refresh();
  };

  /** Puts every view's cursor on a session: the list's query cleared, each tree's branch expanded. */
  const focusSession = (name: string) => {
    const s = uiRef.current;
    const listCursor = Math.max(derive({ ...s, query: "" }).matches.findIndex((m) => m.session.name === name), 0);
    const trees = focusTrees(s.trees, (view) => buildTreeView(view, s.data, s.sortKey, config), name);
    update({ query: "", listCursor, trees });
  };

  const move = (delta: number | "top" | "bottom") => {
    const s = uiRef.current;
    const d = derive(s);
    if (s.view === "list") {
      const last = Math.max(d.matches.length - 1, 0);
      const next = delta === "top" ? 0 : delta === "bottom" ? last : d.listIndex + delta;
      update({ listCursor: Math.max(0, Math.min(last, next)) });
    } else {
      const last = d.rows.length - 1;
      const next = delta === "top" ? 0 : delta === "bottom" ? last : d.treeIndex + delta;
      const row = d.rows[Math.max(0, Math.min(last, next))];
      if (row) updateTree({ cursorId: row.node.id });
    }
  };

  /** Folds or unfolds a heading. Inert while filtering, so clearing the query brings back the folds as they were. */
  const toggle = (id: string) => {
    if (filtering(uiRef.current)) return;
    const { trees, view } = uiRef.current;
    const expanded = new Set(trees[treeViewOf(view)].expanded);
    if (!expanded.delete(id)) expanded.add(id);
    updateTree({ expanded });
  };

  /** A pinned session lands on its most urgent pane; any other on its active pane. */
  const switchTo = (name: string) =>
    onExit({ type: "switch", name, pane: landingPane(needyFor(uiRef.current.data, config), name) });

  const selectInList = () => {
    const s = uiRef.current;
    const { matches, listIndex } = derive(s);
    const match = matches[listIndex];
    if (match) switchTo(match.session.name);
    else if (s.query.trim()) onExit({ type: "create", name: tmux.sanitizeName(s.query) });
  };

  const typeQuery = (next: string | null) => {
    if (next === null) return;
    const changed = next !== uiRef.current.query;
    update({ query: next, listCursor: 0 });
    if (changed) settleContextsCursor(true);
  };

  /** In the search input, select switches to the session under the cursor; in the list, it creates one on no match. */
  const selectInSearch = () => {
    if (uiRef.current.view === "list") return selectInList();
    const { treeRow } = derive(uiRef.current);
    if (treeRow?.node.kind === "session") switchTo(treeRow.node.session.name);
  };

  /** Shows another view, putting the cursor where the contexts view's query wants it. */
  const showView = (view: View, patch: Partial<Ui> = {}) => {
    update({ ...patch, view });
    settleContextsCursor(false);
  };

  /**
   * Keeps the contexts view's cursor on a row on screen. A new query puts it on the first session row,
   * and so does arriving with a query when its row is filtered out. A cleared query leaves it where it
   * was, or on the folded heading that hides it.
   */
  const settleContextsCursor = (queryChanged: boolean) => {
    const s = uiRef.current;
    if (s.view !== "contexts") return;
    const { rows, tree } = derive(s);
    const { cursorId, expanded } = s.trees.contexts;
    if (!queryChanged && rows.some((r) => r.node.id === cursorId)) return;
    if (s.query) {
      const first = rows.find((r) => r.node.kind === "session");
      if (first) updateTree({ cursorId: first.node.id });
      return;
    }
    const folded = ancestorIds(tree, cursorId).find((id) => !expanded.has(id));
    if (folded) updateTree({ cursorId: folded });
  };

  const handleNav = (key: string) => {
    const action = keymap(key);
    if (!action) {
      const target = [...derive(uiRef.current).hotkeys].find(([, k]) => k === key)?.[0];
      if (target) switchTo(target);
      return;
    }
    const s = uiRef.current;
    const { treeRow, highlighted, rows, treeIndex, expanded } = derive(s);
    if (s.message) update({ message: null });
    switch (action) {
      case "down":
        return move(1);
      case "up":
        return move(-1);
      case "top":
        return move("top");
      case "bottom":
        return move("bottom");
      case "select":
        if (s.view === "list") return selectInList();
        if (!treeRow) return;
        if (treeRow.node.kind === "group") return toggle(treeRow.node.id);
        return switchTo(treeRow.node.session.name);
      case "search":
        if (searchable(s.view)) update({ mode: { kind: "search" } });
        return;
      case "sort": {
        const order = config.list.sortOrder;
        return update({ sortKey: order[(order.indexOf(s.sortKey) + 1) % order.length]! });
      }
      case "toggleView":
        return showView(nextView(s.view));
      case "listView":
      case "groupsView":
      case "contextsView": {
        const view = viewForAction(config, action);
        if (view) showView(VIEW_OF[view]);
        return;
      }
      case "collapse":
        if (s.view === "list" || !treeRow) return;
        if (treeRow.node.kind === "group" && expanded.has(treeRow.node.id) && !filtering(s)) {
          return toggle(treeRow.node.id);
        }
        if (treeRow.parent) updateTree({ cursorId: treeRow.parent });
        return;
      case "expand":
        if (s.view !== "list" && treeRow?.node.kind === "group") toggle(treeRow.node.id);
        return;
      case "previewDown":
        return previewRef.current?.scrollBy(config.preview.scrollLines);
      case "previewUp":
        return previewRef.current?.scrollBy(-config.preview.scrollLines);
      case "kill":
        if (!highlighted) return;
        if (s.view !== "list") {
          // Land on a neighbour once the row is gone.
          const neighbour = rows[treeIndex + 1] ?? rows[treeIndex - 1];
          return update({ mode: { kind: "confirmKill", target: highlighted.name, then: neighbour?.node.id } });
        }
        return update({ mode: { kind: "confirmKill", target: highlighted.name } });
      case "rename":
        if (highlighted) update({ mode: { kind: "rename", target: highlighted.name, value: highlighted.name } });
        return;
      case "newSession": {
        const value = s.view === "list" ? s.query : "";
        // On a group row, the group's first session.
        const target = s.view === "list" ? highlighted : sessionAt(treeRow);
        const directory = startDirectory(config.newSession, target);
        return update({ mode: { kind: "newSession", value, directory, error: null, busy: false } });
      }
      case "quit":
        return onExit(null);
      case "back":
        if (searchable(s.view) && s.query) return typeQuery("");
        return onExit(null);
      case "help":
        return update({ mode: { kind: "help" } });
    }
  };

  /** The help overlay: its own key or escape closes it, the movement keys scroll it, quit still quits. */
  const handleHelp = (key: string) => {
    const { keys } = config;
    if (keys.help.includes(key) || key === "escape") return update({ mode: { kind: "nav" } });
    if (keys.quit.includes(key)) return onExit(null);
    if (keys.down.includes(key) || keys.previewDown.includes(key)) return helpRef.current?.scrollBy(1);
    if (keys.up.includes(key) || keys.previewUp.includes(key)) return helpRef.current?.scrollBy(-1);
  };

  const handleSearch = (key: string) => {
    if (key === "escape") return update({ mode: { kind: "nav" } });
    if (key === "return") return selectInSearch();
    if (key === "ctrl+c") return onExit(null);
    if (views.length > 1 && config.keys.toggleView.includes(key)) {
      return showView(nextView(uiRef.current.view), { mode: { kind: "nav" } });
    }
    // Printed characters type into the query, whatever they are bound to.
    const viewAction = isPrintable(key) ? undefined : Object.values(VIEW_ACTIONS).find((a) => config.keys[a].includes(key));
    const view = viewAction && viewForAction(config, viewAction);
    if (view) return showView(VIEW_OF[view], { mode: { kind: "nav" } });
    const action = searchKeymap(key);
    if (action) return move(action === "down" ? 1 : -1);
    typeQuery(editLine(uiRef.current.query, key));
  };

  const handleRename = (mode: Extract<Mode, { kind: "rename" }>, key: string) => {
    if (key === "escape" || key === "ctrl+c") return update({ mode: { kind: "nav" } });
    if (key === "return") {
      const to = tmux.sanitizeName(mode.value);
      update({ mode: { kind: "nav" } });
      if (!to || to === mode.target) return;
      // Keep each tree's cursor on the renamed session.
      update({ trees: renameInTrees(uiRef.current.trees, mode.target, to) });
      return void run(() => tmux.rename(mode.target, to));
    }
    const value = editLine(mode.value, key);
    if (value !== null) update({ mode: { ...mode, value } });
  };

  const handleNewSession = (mode: Extract<Mode, { kind: "newSession" }>, key: string) => {
    if (mode.busy) return;
    if (key === "escape" || key === "ctrl+c") return update({ mode: { kind: "nav" } });
    if (key === "return") return void createSession(mode);
    const value = editLine(mode.value, key);
    if (value !== null) update({ mode: { ...mode, value, error: null } });
  };

  /** Creates the session while the TUI is up, so a failure goes back on the prompt; then switches or focuses it. */
  const createSession = async (mode: Extract<Mode, { kind: "newSession" }>) => {
    const name = mode.value.trim();
    if (!name) return;
    const problem = nameProblem(name, uiRef.current.data.sessions.map((s) => s.name));
    if (problem) return update({ mode: { ...mode, error: problem } });
    update({ mode: { ...mode, busy: true } });
    try {
      await tmux.create(name, mode.directory);
    } catch (e) {
      return update({ mode: { ...mode, busy: false, error: createFailure(e, name) } });
    }
    if (config.newSession.switch) return onExit({ type: "switch", name });
    update({ mode: { kind: "nav" }, message: null });
    await refresh();
    focusSession(name);
  };

  const handleConfirmKill = (mode: Extract<Mode, { kind: "confirmKill" }>, key: string) => {
    update({ mode: { kind: "nav" } });
    if (!config.keys.confirm.includes(key)) return;
    if (mode.then) updateTree({ cursorId: mode.then });
    void run(() => tmux.kill(mode.target));
  };

  useKeyboard((event) => {
    const key = keyName(event);
    const { mode } = uiRef.current;
    switch (mode.kind) {
      case "nav":
        return handleNav(key);
      case "search":
        return handleSearch(key);
      case "help":
        return handleHelp(key);
      case "rename":
        return handleRename(mode, key);
      case "newSession":
        return handleNewSession(mode, key);
      case "confirmKill":
        return handleConfirmKill(mode, key);
    }
  });

  usePaste((event) => {
    const text = decodePasteBytes(event.bytes).replace(/[\r\n]+/g, " ");
    const { mode, query } = uiRef.current;
    if (mode.kind === "search") typeQuery(query + text);
    else if (mode.kind === "rename") update({ mode: { ...mode, value: mode.value + text } });
    else if (mode.kind === "newSession" && !mode.busy) update({ mode: { ...mode, value: mode.value + text, error: null } });
  });

  const { view, sortKey, mode, query, message, data } = ui;
  const { matches, listIndex, rows, expanded, treeIndex, highlighted, hotkeys } = derive(ui);
  const preview = usePreview(highlighted?.name ?? null, data, config.preview);

  // Borders take two rows, the footer one.
  const listHeight = Math.max(height - 3, 1);
  const leftWidth = Math.max(Math.min(Math.floor(width * 0.4), 60), 24);
  const offset = useScrollOffset(view, view === "list" ? listIndex : treeIndex, listHeight);

  const others = data.sessions.length - (data.current && config.list.excludeCurrentSession ? 1 : 0);
  const title =
    view === "list"
      ? ` sessions · ${SORT_LABELS[sortKey]}${query ? ` · ${matches.length}/${others}` : ""} `
      : ` ${VIEW_LABELS[view]} · ${SORT_LABELS[sortKey]} `;

  const { theme } = config;
  return (
    <ConfigContext.Provider value={config}>
      <box flexDirection="column" width="100%" height="100%">
        <box flexDirection="row" flexGrow={1}>
          <box
            width={leftWidth}
            border
            borderColor={theme.border}
            title={title}
            titleColor={theme.accent}
            flexDirection="column"
            overflow="hidden"
          >
            {view === "list"
              ? matches
                  .slice(offset, offset + listHeight)
                  .map((match, i) => (
                    <ListRow
                      key={match.session.name}
                      match={match}
                      sortKey={sortKey}
                      hotkey={hotkeys.get(match.session.name)}
                      selected={offset + i === listIndex}
                    />
                  ))
              : rows
                  .slice(offset, offset + listHeight)
                  .map((row, i) => (
                    <TreeRow
                      key={row.node.id}
                      row={row}
                      expanded={expanded}
                      current={data.current}
                      hotkey={row.node.kind === "session" ? hotkeys.get(row.node.session.name) : undefined}
                      selected={offset + i === treeIndex}
                      headings={view === "contexts"}
                    />
                  ))}
            {view === "list" && matches.length === 0 ? (
              <text fg={theme.dim} wrapMode="none" truncate>{query ? `  no match · enter creates "${tmux.sanitizeName(query)}"` : "  no other sessions"}</text>
            ) : null}
          </box>
          <PreviewPane name={highlighted?.name ?? null} preview={preview} scrollRef={previewRef} />
          {mode.kind === "help" ? <HelpOverlay width={width} height={height - 1} scrollRef={helpRef} /> : null}
        </box>
        <Footer mode={mode} view={view} next={nextView(view)} query={query} message={message} />
      </box>
    </ConfigContext.Provider>
  );
}

/** Keeps the cursor inside a window of `size` rows, scrolling as little as possible. */
function useScrollOffset(view: View, cursor: number, size: number): number {
  const offset = useRef(0);
  const lastView = useRef(view);
  if (lastView.current !== view) {
    lastView.current = view;
    offset.current = Math.max(0, cursor - Math.floor(size / 2));
  }
  if (cursor < offset.current) offset.current = cursor;
  else if (cursor >= offset.current + size) offset.current = cursor - size + 1;
  offset.current = Math.max(0, offset.current);
  return offset.current;
}

type PreviewState =
  | { name: string; status: "ok"; windows: tmux.PreviewWindow[]; content: StyledText }
  | { name: string; status: "error"; error: string };

/** Loads the preview of the highlighted session after a short pause, caching per snapshot. */
function usePreview(name: string | null, data: Data, options: Config["preview"]): PreviewState | null {
  const [state, setState] = useState<PreviewState | null>(null);
  const cache = useRef(new Map<string, PreviewState>());

  useEffect(() => cache.current.clear(), [data]);

  useEffect(() => {
    if (!name) return;
    const cached = cache.current.get(name);
    if (cached) {
      setState(cached);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      let next: PreviewState;
      try {
        const p = await tmux.preview(name, options.historyLines);
        next = { name, status: "ok", windows: p.windows, content: ansiToStyled(p.content) };
      } catch (e) {
        next = { name, status: "error", error: e instanceof Error ? e.message : String(e) };
      }
      cache.current.set(name, next);
      if (!cancelled) setState(next);
    }, options.debounceMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [name, data, options]);

  return name && state?.name === name ? state : null;
}

/**
 * Fixed width of the list's time column, so the status column beside it lines up on every row:
 * a gap, the longest usual `ago()` output ("59m", "23h", "999d") and a trailing space.
 */
const TIME_WIDTH = 6;

function ago(seconds: number): string {
  if (!seconds) return "-";
  const s = Math.max(0, Math.floor(Date.now() / 1000) - seconds);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/**
 * Fits the widest badge: a leading gap, the icon and, with showAge, an age like ` 59m`; then on a
 * session, with showTasks, a task count up to ` 99/99`, and on a context heading a count of running
 * subagents up to ` 99`. `headings` is set on every row of the contexts view, so its rows line up.
 */
function statusWidth(states: Config["agent"]["states"], headings: boolean): number {
  return Math.max(
    ...Object.values(states).map(
      (s) => 1 + [...s.icon].length + (s.showAge ? 4 : 0) + Math.max(s.showTasks ? 6 : 0, headings ? 3 : 0),
    ),
  );
}

/**
 * Agent state column, e.g. `! 3m` waiting (with how long), `✓` done, `⋯ 1/3` running. With
 * `running`, a context heading's: the bare number of subagents running below, when above zero, in
 * place of the task count and whatever the state's showTasks says.
 */
function StatusColumn({
  agent,
  running,
  headings = false,
}: {
  agent: tmux.Agent | null;
  running?: number;
  headings?: boolean;
}) {
  const { states } = useConfig().agent;
  return (
    <text width={statusWidth(states, headings)} flexShrink={0} wrapMode="none">
      {agent ? <AgentBadge agent={agent} running={running} /> : ""}
    </text>
  );
}

function AgentBadge({ agent, running }: { agent: tmux.Agent; running?: number }) {
  const style = useConfig().agent.states[agent.state];
  const count =
    running !== undefined
      ? running > 0 ? ` ${running}` : ""
      : style.showTasks && agent.tasks ? ` ${agent.tasks.ready}/${agent.tasks.total}` : "";
  return (
    <span fg={style.color}>
      {" "}
      {style.bold ? <strong>{style.icon}</strong> : style.icon}
      {style.showAge ? ` ${ago(agent.since)}` : ""}
      {count}
    </span>
  );
}

/** Name colour for a row: its agent state's colour when that state colours names. */
function useNameColor(agent: tmux.Agent | null, fallback?: string): string | undefined {
  const { states } = useConfig().agent;
  return agent && states[agent.state].colorName ? states[agent.state].color : fallback;
}

/** Fixed-width `(k) ` column, blank for rows without a key. */
function HotkeyLabel({ hotkey }: { hotkey: string | undefined }) {
  return <span fg={useConfig().theme.dim}>{hotkey ? `(${hotkey}) ` : "    "}</span>;
}

function ListRow({
  match,
  sortKey,
  hotkey,
  selected,
}: {
  match: Match<tmux.Session>;
  sortKey: SortKey;
  hotkey: string | undefined;
  selected: boolean;
}) {
  const { theme } = useConfig();
  const { session, positions } = match;
  const time = sortKey === "activity" ? session.activity : session.lastAttached;
  return (
    <box flexDirection="row" height={1} backgroundColor={selected ? theme.selectedBg : undefined}>
      <text flexGrow={1} wrapMode="none" truncate>
        <span fg={selected ? theme.accent : undefined}>{selected ? "▌" : " "}</span>
        <HotkeyLabel hotkey={hotkey} />
        <span fg={useNameColor(session.agent)}>
          {[...session.name].map((ch, i) =>
            positions.has(i) ? (
              <span key={i} fg={theme.match}>
                {ch}
              </span>
            ) : (
              ch
            ),
          )}
        </span>
      </text>
      <StatusColumn agent={session.agent} />
      <text fg={theme.dim} width={TIME_WIDTH} flexShrink={0} textAlign="right" wrapMode="none">
        {`${ago(time)} `}
      </text>
    </box>
  );
}

function TreeRow({
  row,
  expanded,
  current,
  hotkey,
  selected,
  headings = false,
}: {
  row: Row;
  expanded: ReadonlySet<string>;
  current: string | null;
  hotkey: string | undefined;
  selected: boolean;
  /** Groups are context headings: they show their rolled-up state and running count, folded or not. */
  headings?: boolean;
}) {
  const { theme } = useConfig();
  const { node, depth } = row;
  const indent = "  ".repeat(depth);
  const bg = selected ? theme.selectedBg : undefined;
  const marker = <span fg={selected ? theme.accent : undefined}>{selected ? "▌" : " "}</span>;
  const open = node.kind === "group" && expanded.has(node.id);
  const agent = node.kind === "group" ? (open && !headings ? null : node.agent) : node.session.agent;
  const isCurrent = node.kind === "session" && node.session.name === current;
  const nameColor = useNameColor(agent, isCurrent ? theme.current : undefined);

  if (node.kind === "group") {
    return (
      <box flexDirection="row" height={1} backgroundColor={bg}>
        <text flexGrow={1} wrapMode="none" truncate>
          {marker}
          <HotkeyLabel hotkey={undefined} />
          {indent}
          <span fg={theme.accent}>{open ? "▾ " : "▸ "}</span>
          <strong>
            <span fg={nameColor}>{node.name}</span>
          </strong>
          {open ? "" : <span fg={theme.dim}>{` (${node.count})`}</span>}
          {node.title ? <span fg={theme.dim}>{` — ${node.title}`}</span> : ""}
        </text>
        <StatusColumn agent={agent} running={headings ? node.running : undefined} headings={headings} />
      </box>
    );
  }

  return (
    <box flexDirection="row" height={1} backgroundColor={bg}>
      <text flexGrow={1} wrapMode="none" truncate>
        {marker}
        <HotkeyLabel hotkey={hotkey} />
        {indent}
        {"  "}
        <span fg={nameColor}>{node.session.label ?? node.session.name}</span>
        {isCurrent ? <span fg={theme.dim}> (current)</span> : ""}
      </text>
      <StatusColumn agent={agent} headings={headings} />
    </box>
  );
}

function PreviewPane({
  name,
  preview,
  scrollRef,
}: {
  name: string | null;
  preview: PreviewState | null;
  scrollRef: React.RefObject<ScrollBoxRenderable | null>;
}) {
  const { theme } = useConfig();
  return (
    <box
      flexGrow={1}
      border
      borderColor={theme.border}
      title={name ? ` ${name} ` : " preview "}
      titleColor={theme.accent}
      flexDirection="column"
      overflow="hidden"
      paddingLeft={1}
    >
      {preview?.status === "error" ? <text fg={theme.error}>{preview.error}</text> : null}
      {preview?.status === "ok" ? (
        <>
          {preview.windows.map((w) => (
            <text key={w.label} wrapMode="none" truncate>
              <span fg={w.active ? theme.accent : theme.dim}>{w.active ? "* " : "  "}</span>
              {w.active ? <strong>{w.label}</strong> : w.label}
              <span fg={theme.dim}>{`  ${w.path}`}</span>
            </text>
          ))}
          <box height={1} border={["bottom"]} borderColor={theme.border} />
          {/* Keyed by session so each one opens at the bottom, where the latest output is. */}
          <scrollbox key={preview.name} ref={scrollRef} flexGrow={1} stickyScroll stickyStart="bottom">
            <text content={preview.content} wrapMode="none" />
          </scrollbox>
        </>
      ) : null}
    </box>
  );
}

/** The key bindings in effect, as a modal over the panes. Scrolls when the popup is too short. */
function HelpOverlay({
  width,
  height,
  scrollRef,
}: {
  width: number;
  height: number;
  scrollRef: React.RefObject<ScrollBoxRenderable | null>;
}) {
  const config = useConfig();
  const { theme } = config;
  const sections = useMemo(() => helpSections(config), [config]);
  const keyWidth = Math.min(
    Math.max(...sections.flatMap((s) => s.entries.map((e) => e.keys.join(" ").length))),
    HELP_KEY_WIDTH,
  );
  // A blank line between sections; borders and padding take two rows and columns each.
  const lines = sections.reduce((n, s) => n + 1 + s.entries.length, sections.length - 1);
  const boxWidth = Math.min(width, HELP_WIDTH);
  const boxHeight = Math.min(height, lines + 2);
  return (
    <box
      position="absolute"
      left={Math.floor((width - boxWidth) / 2)}
      top={Math.floor((height - boxHeight) / 2)}
      width={boxWidth}
      height={boxHeight}
      zIndex={1}
      border
      borderColor={theme.border}
      backgroundColor={theme.selectedBg}
      title=" keys "
      titleColor={theme.accent}
      paddingLeft={1}
      paddingRight={1}
      overflow="hidden"
    >
      <scrollbox ref={scrollRef} flexGrow={1}>
        {sections.map((section, i) => (
          <box key={section.title} flexDirection="column" marginTop={i ? 1 : 0}>
            <text fg={theme.accent} wrapMode="none" truncate>
              <strong>{section.title}</strong>
            </text>
            {section.entries.map((entry) => (
              <text key={entry.label} wrapMode="none" truncate>
                <span fg={theme.match}>{entry.keys.join(" ").padEnd(keyWidth)}</span>
                <span fg={theme.dim}>{"  "}</span>
                {entry.label}
              </text>
            ))}
          </box>
        ))}
      </scrollbox>
    </box>
  );
}

/** The help modal's width, and the widest its key column grows before labels move right. */
const HELP_WIDTH = 72;
const HELP_KEY_WIDTH = 22;

function Footer({
  mode,
  view,
  next,
  query,
  message,
}: {
  mode: Mode;
  view: View;
  /** Where `toggleView` goes; the view itself when there is nothing to cycle to. */
  next: View;
  query: string;
  message: string | null;
}) {
  const { theme, keys } = useConfig();
  const k = (action: Action) => keyLabel(keys[action][0]);
  if (message) {
    return (
      <text height={1} fg={theme.error} wrapMode="none" truncate>
        {` ${message}`}
      </text>
    );
  }
  switch (mode.kind) {
    case "search":
      return (
        <text height={1} wrapMode="none">
          <span fg={theme.accent}> /</span>
          {query}
          <span bg={theme.accent}> </span>
          <span fg={theme.dim}>{`   enter ${view === "list" ? "switch/create" : "switch"} · ^n/^p move · esc done`}</span>
        </text>
      );
    case "rename":
      return (
        <text height={1} wrapMode="none">
          <span fg={theme.accent}>{` rename ${mode.target} → `}</span>
          {mode.value}
          <span bg={theme.accent}> </span>
          <span fg={theme.dim}>{"   enter save · esc cancel"}</span>
        </text>
      );
    case "help":
      return (
        <text height={1} fg={theme.dim} wrapMode="none" truncate>
          {` ${k("help")}/esc close · ${k("down")}/${k("up")} scroll`}
        </text>
      );
    case "newSession":
      return (
        <text height={1} wrapMode="none">
          <span fg={theme.accent}>{` new session in ${tmux.tildify(mode.directory)} → `}</span>
          {mode.value}
          <span bg={theme.accent}> </span>
          {mode.error ? (
            <span fg={theme.error}>{`   ${mode.error}`}</span>
          ) : (
            <span fg={theme.dim}>{mode.busy ? "   creating…" : "   enter create · esc cancel"}</span>
          )}
        </text>
      );
    case "confirmKill":
      return (
        <text height={1} fg={theme.error} wrapMode="none">
          {` kill session ${mode.target}? (${k("confirm")}/n)`}
        </text>
      );
    case "nav": {
      const preview = `${k("previewDown")}/${k("previewUp")} preview`;
      const toggle = next === view ? "" : `${k("toggleView")} ${VIEW_LABELS[next]} · `;
      const common = `${toggle}${k("sort")} sort · ${preview} · ${k("rename")} rename · ${k("newSession")} new · ${k("kill")} kill · ${k("quit")} quit · ${k("help")} help`;
      const search = searchable(view) ? `${k("search")} search · ` : "";
      // Folds are off while a query filters the contexts view.
      const fold = view === "list" || (view === "contexts" && query) ? "" : `${k("collapse")}/${k("expand")} fold · `;
      const help = `${k("select")} switch · ${search}${fold}${common}`;
      return (
        <text height={1} wrapMode="none" truncate>
          {searchable(view) && query ? (
            <>
              <span fg={theme.accent}> /</span>
              {query}
              <span fg={theme.dim}>{" · esc clears   "}</span>
            </>
          ) : (
            " "
          )}
          <span fg={theme.dim}>{help}</span>
        </text>
      );
    }
  }
}
