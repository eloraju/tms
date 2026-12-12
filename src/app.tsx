import { decodePasteBytes, type ScrollBoxRenderable, type StyledText } from "@opentui/core";
import { useKeyboard, usePaste, useTerminalDimensions } from "@opentui/react";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ansiToStyled } from "./ansi";
import {
  SEARCH_KEYS,
  SORT_LABELS,
  VIEW_ACTIONS,
  viewForAction,
  type Action,
  type Config,
  type SortKey,
  type ViewName,
} from "./config";
import {
  cursorIndex,
  destinationTitle,
  filterDestinations,
  meetingLine,
  meets,
  startRow,
  withoutContext,
  type DestinationRow,
} from "./destination";
import { keyLine, type KeyLine } from "./context-key-line";
import { parseContextKey, parseTitle } from "./contexts";
import type { CreateRefusal, RenameRefusal } from "./store/contexts";
import { fitHeading, fitScopeTitle, MARK } from "./heading";
import { helpSections, keyLabel } from "./help";
import { createKeymap, editLine, isPrintable, keyName } from "./keys";
import { filterSessions, sortSessions, type Match } from "./list";
import { landingPane, needsMe, needyOutside, pinOrder, type NeedyPane, type Pins } from "./needs";
import { contextsInside, placeLabel } from "./new-context";
import { createFailure, nameProblem, startDirectory } from "./new-session";
import { selectedOf, toggleSelection, type Selection } from "./selection";
import type { Remembered } from "./store/picker";
import * as tmux from "./tmux";
import {
  buildTree,
  filterInScope,
  findAncestorIds,
  groupId,
  groupIds,
  leavesScope,
  renamedPath,
  scopeNode,
  sessionAt,
  sessionId,
  visibleRows,
  type GroupNode,
  type Row,
} from "./tree";
import { afterContextEdit, afterContextMove, afterMove, initialTree, renameContextInTree, renameInTree, type TreeState } from "./tree-state";

/**
 * `pane`: where a switch lands, when not the session's active pane (see landingPane). `resetScope`: the
 * switch leaves the scope of the contexts view, which is to be remembered as everything before it is made.
 */
export type Result = { type: "switch"; name: string; pane?: string; resetScope?: true } | { type: "create"; name: string } | null;

/** A session as the picker holds it: `context` is the path of the context it is a member of, empty for none. */
export interface PickerSession extends tmux.Session {
  context: readonly string[];
}

export interface Data {
  sessions: PickerSession[];
  current: string | null;
  /** Each context's title, by its path joined with "/" (see `contextPaths`). */
  titles: ReadonlyMap<string, string>;
  /** Every context in the store, archived ones too, by its path joined with "/". Empty with no store. */
  contexts: ReadonlySet<string>;
}

interface Props {
  config: Config;
  /** A problem found on opening, such as with the config file, shown in the footer until the first key press. */
  warning: string | null;
  initial: Data;
  /** What the picker remembers, read on opening: the picker opens the way it was left. */
  remembered: Remembered;
  reload: () => Promise<Data>;
  /** Writes what the picker remembers when it changes (ADR #43). */
  remember: (patch: Partial<Remembered>) => Promise<void>;
  /** Moves a session into the context at `destination`, or out of its context for the empty path. Throws with a message to show. */
  move: (session: tmux.SessionRef, destination: readonly string[]) => Promise<void>;
  /** Creates the context at `path` with these sessions as its members. Gives back the store's refusal, or null; throws with a message to show for anything else. */
  createContext: (
    sessions: readonly tmux.SessionRef[],
    path: readonly string[],
    title: string | null,
    options: { replaceArchived: boolean },
  ) => Promise<CreateRefusal | null>;
  /** The changes the picker makes to a context from its heading. */
  edit: {
    /** Sets the title, or removes it for null. Throws with a message to show. */
    title(path: readonly string[], title: string | null): Promise<void>;
    /** Changes the context key. Returns the store's refusal, or null. */
    rename(path: readonly string[], contextKey: string, options?: { replaceArchived?: boolean }): Promise<RenameRefusal | null>;
  };
  /** Moves the context at `path` under the context at `destination`, or to the top level for the empty path. Throws with a message to show. */
  moveContext: (path: readonly string[], destination: readonly string[], options: { replaceArchived: boolean }) => Promise<void>;
  onExit: (result: Result) => void;
}

/** Each view by its short term, as the hint for the view key names the view it leads to. */
const VIEW_LABELS: Record<ViewName, string> = { sessions: "sessions", contexts: "contexts" };

/** The contexts view with a query: its tree is filtered, and every kept heading shown unfolded. */
const filtering = (ui: Pick<Ui, "view" | "query">) => ui.view === "contexts" && ui.query !== "";

type Mode =
  | { kind: "nav" }
  | { kind: "search" }
  | { kind: "help" }
  | { kind: "rename"; target: string; value: string }
  /** `directory` is fixed when the prompt opens; `busy` while tmux creates the session. */
  | { kind: "newSession"; value: string; directory: string; error: string | null; busy: boolean }
  /** The choice `rename` opens on a heading: whether the context key or the title of the context at `path` is edited. */
  | { kind: "editContext"; path: string[] }
  /**
   * The prompt for the title of the context at `path`. `current` is the title it has, null for none.
   * `error` is why the text typed is not a title; `busy` while the store takes the title.
   */
  | { kind: "contextTitle"; path: string[]; current: string | null; value: string; error: string | null; busy: boolean }
  /**
   * The prompt for the context key of the context at `path`. `error` is why the text typed cannot be its
   * context key; `busy` while the store renames the context.
   */
  | { kind: "contextKey"; path: string[]; value: string; error: string | null; busy: boolean }
  /**
   * The prompts for a new context: first its context key, then its title. `ids`: tmux's ids of the
   * sessions the context is for, in the order of selecting. `place` is fixed when the prompt opens.
   * `contextKey` is the one confirmed at the first step; `value` the text of the step open. `error` is
   * why the text typed cannot be a context key; `busy` while the store creates the context.
   * `replaceArchived` when the context key was confirmed under the line that it replaces an archived
   * context: only then is the store asked to clear that one.
   */
  | {
      kind: "newContext";
      step: "contextKey" | "title";
      ids: readonly string[];
      place: readonly string[];
      contextKey: string;
      value: string;
      error: string | null;
      busy: boolean;
      replaceArchived: boolean;
    }
  /** `then`: tree row to put the cursor on after the kill. */
  | { kind: "confirmKill"; target: string; then?: string }
  /**
   * The destination step: the pane lists where `subject` can go, with the cursor on the row `cursorId`
   * (see `Subject`). `Ui.query`, `Ui.tree` and `Ui.scope` are left alone while it is
   * open, so going back shows the contexts view as it was. `query` is the step's own filter of its rows,
   * empty for none, and `searching` while its input is open. `busy` while the move is made.
   */
  | {
      kind: "destination";
      subject: Subject;
      cursorId: string;
      query: string;
      searching: boolean;
      busy: boolean;
    };

/**
 * What the destination step moves. For sessions, `sessions` are what is moved, and `shown` is the name
 * of the session the step is about: the one under the cursor when it opened, or the last selected when
 * `selection` says the step was opened for the selection. `Ui.selection` cannot tell: it may hold only
 * sessions that have ended. For a context, `path` is
 * the context's path, and `shown` the text its heading shows: its title, or its context key when it has
 * none.
 */
type Subject =
  | { kind: "sessions"; sessions: tmux.SessionRef[]; shown: string; selection: boolean }
  | { kind: "context"; path: readonly string[]; shown: string };

const ConfigContext = createContext<Config>(null as unknown as Config);
const useConfig = () => useContext(ConfigContext);


interface Ui {
  data: Data;
  view: ViewName;
  sortKey: SortKey;
  mode: Mode;
  query: string;
  sessionsCursor: number;
  /**
   * Fold state and cursor of the contexts view, kept while switching views. The sessions view's own keys
   * never move them; a rename or a create from the sessions view does, as the cursor follows the session.
   */
  tree: TreeState;
  /** Whether the preview is shown. It belongs to the picker, not to a view, so changing view leaves it. */
  preview: boolean;
  /**
   * The scope of the contexts view: the path of context keys of the context it is narrowed to, from the
   * top-level one down; empty for everything. Resolved against the tree on every derive (see `Derived.scope`).
   */
  scope: readonly string[];
  /**
   * The sessions selected with `toggleSelection`, as they were selected. It may hold a session that has
   * ended: what shows or uses the selection reads `Derived.selected`. Never remembered.
   */
  selection: Selection;
  message: string | null;
}

interface Derived {
  matches: Match<PickerSession>[];
  sessionsIndex: number;
  rows: Row[];
  /** The node of the scope in the tree, before any filter: its children are the rows at depth 0. */
  tree: GroupNode;
  /** `Ui.scope` cut to its longest leading part that is a heading in the tree; empty for everything. */
  scope: readonly string[];
  /** The query kept nothing in the scope, and the rows are its matches from all contexts (see `filterInScope`). */
  outside: boolean;
  /** The headings unfolded on screen: the tree's folds, or every heading while filtering. */
  expanded: ReadonlySet<string>;
  treeIndex: number;
  treeRow: Row | undefined;
  highlighted: tmux.Session | undefined;
  /** The selected sessions that still exist, in the order of selecting: the last one is the last selected. */
  selected: PickerSession[];
  /**
   * The rows of the destination step, from the whole tree whatever the scope and the view's query: all of
   * them, or those the step's own filter keeps.
   */
  destinations: DestinationRow[];
  /** The first row the step's filter matches itself; none with no filter, or with nothing kept. */
  firstDestination: string | undefined;
  /** What the context key prompt says about the text typed; `none` when the prompt is not open. */
  keyLine: KeyLine;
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
  // The sessions view: by default everything but the current session, so Enter right away jumps back.
  const listed = memo((data: Data, sortKey: SortKey, query: string) =>
    filterSessions(
      sortSessions(
        config.sessions.excludeCurrentSession ? data.sessions.filter((s) => s.name !== data.current) : data.sessions,
        sortKey,
        pinsFor(data, config),
      ),
      query,
    ),
  );
  const contextTree = memo((data: Data) => buildContextTree(data));
  const rows = memo((root: GroupNode, expanded: ReadonlySet<string>) => visibleRows(root, expanded));
  const filtered = memo((root: GroupNode, scope: readonly string[], query: string) => filterInScope(root, scope, query));
  const unfolded = memo((root: GroupNode): ReadonlySet<string> => new Set(groupIds(root)));
  // For a context, the rows are made from the tree without it, so it and the contexts inside it are no rows.
  // Each row for a context carries what the context would meet there, judged on the tree with it.
  const destinations = memo((whole: GroupNode, contexts: ReadonlySet<string>, query: string, subject: Subject | null) => {
    if (subject?.kind !== "context") return filterDestinations(whole, query, "no context");
    const step = filterDestinations(withoutContext(whole, subject.path), query, "top level");
    return { ...step, rows: step.rows.map((row) => ({ ...row, meets: meets(whole, contexts, subject.path, row.path) })) };
  });
  const selected = memo((selection: Selection, sessions: PickerSession[]) => selectedOf(selection, sessions));

  return (ui: Ui): Derived => {
    const matches = listed(ui.data, ui.sortKey, ui.query);
    const sessionsIndex = Math.min(ui.sessionsCursor, Math.max(matches.length - 1, 0));
    // The scope is resolved on every derive, so the view moves up when its context goes while the picker is open.
    const whole = contextTree(ui.data);
    const built = scopeNode(whole, ui.scope);
    const { tree: root, outside } = filtering(ui) ? filtered(whole, ui.scope, ui.query) : { tree: built, outside: false };
    const expanded = filtering(ui) ? unfolded(root) : ui.tree.expanded;
    const visible = rows(root, expanded);
    // A row the filter hid, by a rename, a kill or a reload, leaves the cursor on the first session row.
    const cursorAt = visible.findIndex((r) => r.node.id === ui.tree.cursorId);
    const fallback = filtering(ui) ? visible.findIndex((r) => r.node.kind === "session") : 0;
    const treeIndex = Math.max(cursorAt >= 0 ? cursorAt : fallback, 0);
    const treeRow = visible[treeIndex];
    const highlighted =
      ui.view === "sessions"
        ? matches[sessionsIndex]?.session
        : treeRow?.node.kind === "session"
          ? treeRow.node.session
          : undefined;
    const step =
      ui.mode.kind === "destination"
        ? destinations(whole, ui.data.contexts, ui.mode.query, ui.mode.subject)
        : destinations(whole, ui.data.contexts, "", null);
    // From the whole tree, never the scoped one: a context outside the scope is shown, not archived.
    const line: KeyLine =
      ui.mode.kind === "contextKey"
        ? keyLine(ui.mode.value, ui.mode.path.slice(0, -1), ui.mode.path.at(-1)!, contextsInside(whole, ui.data.contexts, ui.mode.path.slice(0, -1)))
        : ui.mode.kind === "newContext" && ui.mode.step === "contextKey"
          ? keyLine(ui.mode.value, ui.mode.place, null, contextsInside(whole, ui.data.contexts, ui.mode.place))
          : { kind: "none" };
    return {
      matches,
      sessionsIndex,
      rows: visible,
      tree: built,
      scope: built.path,
      outside,
      expanded,
      treeIndex,
      treeRow,
      highlighted,
      selected: selected(ui.selection, ui.data.sessions),
      destinations: step.rows,
      firstDestination: step.first,
      keyLine: line,
    };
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

/** Where the sessions that need you are pinned. None when `sessions.pinNeedsMe` is off. */
function pinsFor(data: Data, config: Config): Pins | undefined {
  return config.sessions.pinNeedsMe ? needsOf(data).pins : undefined;
}

/** The needs-me list that picks where a switch lands. None when `sessions.pinNeedsMe` is off. */
function needyFor(data: Data, config: Config): NeedyPane[] | null {
  return config.sessions.pinNeedsMe ? needsOf(data).needy : null;
}

/**
 * Sessions under the contexts they are members of, each heading kept even with one member, and the
 * sessions in no context after the headings. By name at every level, whatever the sort key.
 */
function buildContextTree(data: Data): GroupNode {
  const sessions = data.sessions.map((s) => ({ ...s, group: [...s.context] }));
  return buildTree(sessions, { titles: data.titles });
}

function initialUi(data: Data, config: Config, warning: string | null, remembered: Remembered): Ui {
  const sortKey = config.sessions.sortOrder[0]!;
  return {
    data,
    // The first of the configured views is the one tms opens in.
    view: config.views[0]!,
    sortKey,
    mode: { kind: "nav" },
    query: "",
    sessionsCursor: 0,
    // Folds and cursor are made in the scope as it resolves: a remembered context that is no longer shown
    // falls back to the nearest one above it that is. The remembered path is kept as it is, so a context
    // that comes back is the scope again.
    tree: initialTree(scopeNode(buildContextTree(data), remembered.scope), data.current),
    preview: remembered.preview,
    scope: remembered.scope,
    selection: [],
    message: warning,
  };
}

/**
 * Where what the destination step is about is now: the context the session is a member of, empty for
 * none, or the context a moved context sits in, empty for a top-level one.
 */
function subjectContext(mode: Extract<Mode, { kind: "destination" }>, data: Data): readonly string[] {
  const { subject } = mode;
  if (subject.kind === "context") return subject.path.slice(0, -1);
  return data.sessions.find((session) => session.name === subject.shown)?.context ?? [];
}

/**
 * Where the cursor of the destination step is among its rows. When a reload took its row away, it is
 * back on where what the step is about is now (see `cursorIndex`), or, with a filter, on the
 * first row that matches it.
 */
function destinationIndex(
  { destinations: rows, firstDestination: first }: Pick<Derived, "destinations" | "firstDestination">,
  mode: Extract<Mode, { kind: "destination" }>,
  data: Data,
): number {
  if (first !== undefined && !rows.some((row) => row.id === mode.cursorId)) return rows.findIndex((row) => row.id === first);
  return cursorIndex(rows, mode.cursorId, subjectContext(mode, data));
}

/** Whether two paths of context keys name the same place. */
const samePath = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((key, i) => key === b[i]);

/** Navigation keys: everything but `confirm`, which only applies while confirming a kill. */
const navKeys = ({ confirm, ...keys }: Config["keys"]): Record<Exclude<Action, "confirm">, string[]> => keys;

export function App({ config, warning, initial, remembered, reload, remember, move: moveSession, moveContext, createContext: createInStore, edit, onExit }: Props) {
  const { width, height } = useTerminalDimensions();
  const derive = useMemo(() => createDerive(config), [config]);

  const { views } = config;
  const nextView = (view: ViewName) => views[(views.indexOf(view) + 1) % views.length]!;

  // Several keys can arrive before React re-renders (fast typing, key repeat), so handlers read
  // and write this ref synchronously and React state only triggers the redraw.
  const uiRef = useRef<Ui>(null as unknown as Ui);
  if (!uiRef.current) uiRef.current = initialUi(initial, config, warning, remembered);
  const [ui, setUiState] = useState(uiRef.current);
  const update = (patch: Partial<Ui>) => {
    uiRef.current = { ...uiRef.current, ...patch };
    setUiState(uiRef.current);
  };
  /** Updates the contexts view's fold state and cursor. */
  const updateTree = (patch: Partial<TreeState>) => update({ tree: { ...uiRef.current.tree, ...patch } });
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

  /**
   * Puts both views' cursors on a session, with the query cleared. No heading is unfolded: a new
   * session is in no context, and a cursor on a row that is not on screen falls to the first row.
   */
  const focusSession = (name: string) => {
    const s = uiRef.current;
    const sessionsCursor = Math.max(derive({ ...s, query: "" }).matches.findIndex((m) => m.session.name === name), 0);
    update({ query: "", sessionsCursor, tree: { ...s.tree, cursorId: sessionId(name) } });
  };

  const move = (delta: number | "top" | "bottom") => {
    const s = uiRef.current;
    const d = derive(s);
    if (s.view === "sessions") {
      const last = Math.max(d.matches.length - 1, 0);
      const next = delta === "top" ? 0 : delta === "bottom" ? last : d.sessionsIndex + delta;
      update({ sessionsCursor: Math.max(0, Math.min(last, next)) });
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
    const expanded = new Set(uiRef.current.tree.expanded);
    if (!expanded.delete(id)) expanded.add(id);
    updateTree({ expanded });
  };

  /**
   * Moves the scope of the contexts view, with the cursor on `cursorId`, and remembers it. `scope` is worked
   * out from the scope as it resolves, so a scope that fell back moves from what is on screen. Folds are
   * left as they are. Does nothing in the sessions view, while there is a query, also one left in place,
   * and when the scope would not change.
   */
  const moveScope = (scope: readonly string[] | null, cursorId: (d: Derived) => string | undefined) => {
    const s = uiRef.current;
    if (s.view !== "contexts" || s.query !== "" || !scope) return;
    const current = derive(s).scope;
    if (scope.length === current.length && scope.every((key, i) => key === current[i])) return;
    update({ scope });
    // Not awaited: the scope moves whether or not the store takes it.
    void remember({ scope }).catch((e) => update({ message: e instanceof Error ? e.message : String(e) }));
    const id = cursorId(derive(uiRef.current));
    if (id !== undefined) updateTree({ cursorId: id });
  };

  /**
   * A pinned session lands on its most urgent pane; any other on its active pane. A switch from the
   * contexts view to a session outside the scope as it resolves, which only a query that found nothing
   * inside puts on screen, resets the scope. A switch from the sessions view never does.
   */
  const switchTo = (name: string) => {
    const s = uiRef.current;
    const context = s.data.sessions.find((session) => session.name === name)?.context ?? [];
    const leaves = s.view === "contexts" && leavesScope(derive(s).scope, context);
    onExit({ type: "switch", name, pane: landingPane(needyFor(s.data, config), name), ...(leaves && { resetScope: true }) });
  };

  const selectInSessions = () => {
    const s = uiRef.current;
    const { matches, sessionsIndex } = derive(s);
    const match = matches[sessionsIndex];
    if (match) switchTo(match.session.name);
    else if (s.query.trim()) onExit({ type: "create", name: tmux.sanitizeName(s.query) });
  };

  const typeQuery = (next: string | null) => {
    if (next === null) return;
    const changed = next !== uiRef.current.query;
    update({ query: next, sessionsCursor: 0 });
    if (changed) settleContextsCursor(true);
  };

  /** In the search input, select switches to the session under the cursor; in the sessions view, it creates one on no match. */
  const selectInSearch = () => {
    if (uiRef.current.view === "sessions") return selectInSessions();
    const { treeRow } = derive(uiRef.current);
    if (treeRow?.node.kind === "session") switchTo(treeRow.node.session.name);
  };

  /**
   * Shows another view, putting the cursor where the contexts view's query wants it. The sessions view
   * ends the selection: it has no headings, so a selection there could be neither seen nor used.
   */
  const showView = (view: ViewName, patch: Partial<Ui> = {}) => {
    update({ ...patch, view, ...(view === "sessions" ? { selection: [] } : {}) });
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
    const { cursorId, expanded } = s.tree;
    if (!queryChanged && rows.some((r) => r.node.id === cursorId)) return;
    if (s.query) {
      const first = rows.find((r) => r.node.kind === "session");
      if (first) updateTree({ cursorId: first.node.id });
      return;
    }
    // A session followed out of the scope by a query is not in it once the query is cleared: the first row.
    const trail = findAncestorIds(tree, cursorId);
    if (!trail) {
      if (rows[0]) updateTree({ cursorId: rows[0].node.id });
      return;
    }
    const folded = trail.find((id) => !expanded.has(id));
    if (folded) updateTree({ cursorId: folded });
  };

  const handleNav = (key: string) => {
    const action = keymap(key);
    // Nothing to do: the key is bound to no action, or starts a sequence still pending.
    if (!action) return;
    const s = uiRef.current;
    const { treeRow, highlighted, rows, treeIndex, expanded, scope, selected } = derive(s);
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
        if (s.view === "sessions") return selectInSessions();
        if (!treeRow) return;
        if (treeRow.node.kind === "group") return toggle(treeRow.node.id);
        return switchTo(treeRow.node.session.name);
      case "search":
        return update({ mode: { kind: "search" } });
      case "sort": {
        // The contexts view is ordered by name and has no sort order; the sessions view keeps its own.
        if (s.view !== "sessions") return;
        const order = config.sessions.sortOrder;
        return update({ sortKey: order[(order.indexOf(s.sortKey) + 1) % order.length]! });
      }
      case "toggleView":
        return showView(nextView(s.view));
      case "sessionsView":
      case "contextsView": {
        const view = viewForAction(config, action);
        if (view) showView(view);
        return;
      }
      case "collapse":
        if (s.view === "sessions" || !treeRow) return;
        if (treeRow.node.kind === "group" && expanded.has(treeRow.node.id) && !filtering(s)) {
          return toggle(treeRow.node.id);
        }
        if (treeRow.parent) updateTree({ cursorId: treeRow.parent });
        return;
      case "expand":
        if (s.view !== "sessions" && treeRow?.node.kind === "group") toggle(treeRow.node.id);
        return;
      case "narrow": {
        // A heading's own context, or the one a session is a member of; nothing for a session in none.
        const path = treeRow?.node.kind === "group" ? treeRow.node.path : treeRow?.node.session.group;
        return moveScope(path?.length ? path : null, (d) => d.rows[0]?.node.id);
      }
      case "widen":
        // To the heading of the context just left.
        return moveScope(scope.length ? scope.slice(0, -1) : null, () => groupId([...scope]));
      case "resetScope":
        // To the top-level heading that held the scope.
        return moveScope(scope.length ? [] : null, () => groupId([scope[0]!]));
      case "togglePreview": {
        const preview = !s.preview;
        update({ preview });
        // Not awaited: the preview flips whether or not the store takes it.
        void remember({ preview }).catch((e) => update({ message: e instanceof Error ? e.message : String(e) }));
        return;
      }
      case "previewDown":
        if (s.preview) previewRef.current?.scrollBy(config.preview.scrollLines);
        return;
      case "previewUp":
        if (s.preview) previewRef.current?.scrollBy(-config.preview.scrollLines);
        return;
      case "kill":
        if (!highlighted) return;
        if (s.view !== "sessions") {
          // Land on a neighbour once the row is gone.
          const neighbour = rows[treeIndex + 1] ?? rows[treeIndex - 1];
          return update({ mode: { kind: "confirmKill", target: highlighted.name, then: neighbour?.node.id } });
        }
        return update({ mode: { kind: "confirmKill", target: highlighted.name } });
      case "rename":
        // On a heading, the choice of what to edit of its context; on a session, the session's name.
        if (s.view === "contexts" && treeRow?.node.kind === "group") {
          return update({ mode: { kind: "editContext", path: treeRow.node.path } });
        }
        if (highlighted) update({ mode: { kind: "rename", target: highlighted.name, value: highlighted.name } });
        return;
      case "toggleSelection":
        // A session in the contexts view only: a context is never selected, and the sessions view has no headings.
        if (s.view !== "contexts" || treeRow?.node.kind !== "session") return;
        return update({ selection: toggleSelection(s.selection, treeRow.node.session.id) });
      case "move": {
        // The contexts view only: the sessions view has no headings.
        if (s.view !== "contexts") return;
        const open = (subject: Subject) => {
          const mode = { kind: "destination" as const, subject, cursorId: "", query: "", searching: false, busy: false };
          // The rows depend on the subject: a context is no row of its own step.
          const rows = derive({ ...s, mode }).destinations;
          update({ mode: { ...mode, cursorId: startRow(rows, subjectContext(mode, s.data)) } });
        };
        // A selection wins over the cursor, also on a heading: the step is about the last selected.
        const last = selected.at(-1);
        if (last) {
          const sessions = selected.map(({ id, name }) => ({ id, name }));
          return open({ kind: "sessions", sessions, shown: last.name, selection: true });
        }
        if (!treeRow) return;
        if (treeRow.node.kind === "group") {
          // With nothing selected, a heading moves its context, also the context of the scope or one above
          // it when a query shows matches from all contexts.
          const { path, title } = treeRow.node;
          return open({ kind: "context", path, shown: title ?? path.at(-1)! });
        }
        const { id, name } = treeRow.node.session;
        return open({ kind: "sessions", sessions: [{ id, name }], shown: name, selection: false });
      }
      case "newContext": {
        // The contexts view only: the sessions view has no headings.
        if (s.view !== "contexts") return;
        // A selection wins over the cursor, also on a heading: the place is that of the last selected.
        const last = selected.at(-1);
        const prompt = { kind: "newContext" as const, step: "contextKey" as const, contextKey: "", value: "", error: null, busy: false, replaceArchived: false };
        if (last) return update({ mode: { ...prompt, ids: selected.map((session) => session.id), place: last.context } });
        // With nothing selected, the session under the cursor: a context is never created without a member.
        if (treeRow?.node.kind !== "session") return;
        const { id, group } = treeRow.node.session;
        return update({ mode: { ...prompt, ids: [id], place: group } });
      }
      case "newSession": {
        const value = s.view === "sessions" ? s.query : "";
        // On a heading, its first session.
        const target = s.view === "sessions" ? highlighted : sessionAt(treeRow);
        const directory = startDirectory(config.newSession, target);
        return update({ mode: { kind: "newSession", value, directory, error: null, busy: false } });
      }
      case "quit":
        return onExit(null);
      case "back":
        // A selection is cleared first. Only a selected session that is still there counts, so a
        // selection of ended sessions does not take an escape.
        if (selected.length) return update({ selection: [] });
        if (s.query) return typeQuery("");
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
    if (view) return showView(view, { mode: { kind: "nav" } });
    const action = searchKeymap(key);
    if (action) return move(action === "down" ? 1 : -1);
    typeQuery(editLine(uiRef.current.query, key));
  };

  /**
   * Sets the filter of the destination step. The cursor goes to the first row that matches it, or, for
   * no filter, back to the row it started on: where the session the step is about is.
   */
  const filterStep = (mode: Extract<Mode, { kind: "destination" }>, query: string) => {
    const s = uiRef.current;
    const next = { ...mode, query };
    const { destinations, firstDestination } = derive({ ...s, mode: next });
    const cursorId = firstDestination ?? startRow(destinations, subjectContext(mode, s.data));
    update({ mode: { ...next, cursorId } });
  };

  /**
   * The destination step: the movement keys move its cursor, select moves the subject to the row under
   * it, search opens the input of its filter and quit closes the picker. Back clears a filter left in
   * place, and with none returns to the contexts view as it was. Every other key does nothing, and
   * while the move is made no key does anything.
   *
   * In the input, keys are read as the search input of a view reads them (see `handleSearch`): what is
   * typed goes into the step's filter, enter moves the subject to the row under the cursor, escape
   * closes the input and keeps the filter. The view keys do nothing there.
   */
  const handleDestination = (mode: Extract<Mode, { kind: "destination" }>, key: string) => {
    if (mode.busy) return;
    const action = mode.searching ? null : keymap(key);
    if (!mode.searching && !action) return;
    const s = uiRef.current;
    if (s.message) update({ message: null });
    const derived = derive(s);
    const rows = derived.destinations;
    const last = rows.length - 1;
    const at = destinationIndex(derived, mode, s.data);
    const moveTo = (index: number) => {
      const row = rows[Math.max(0, Math.min(last, index))];
      if (row) update({ mode: { ...mode, cursorId: row.id } });
    };
    /**
     * With a filter that keeps nothing there is no row, and nothing is moved. A context's own place is no
     * move: the contexts view is back as `esc` gives it back, and the store is not asked.
     */
    const moveToRow = () => {
      const row = rows[at];
      // A row where a context with the same context key is shown refuses the move: the line says why.
      if (!row || row.meets === "shown") return;
      const { subject } = mode;
      if (subject.kind === "context" && samePath(row.path, subject.path.slice(0, -1))) return update({ mode: { kind: "nav" } });
      // A replacement is asked for only where the line said so.
      void moveSubject(mode, row.path, { replaceArchived: row.meets === "archived" });
    };
    if (mode.searching) {
      if (key === "escape") return update({ mode: { ...mode, searching: false } });
      if (key === "return") return moveToRow();
      if (key === "ctrl+c") return onExit(null);
      const step = searchKeymap(key);
      if (step) return moveTo(at + (step === "down" ? 1 : -1));
      const query = editLine(mode.query, key);
      if (query !== null && query !== mode.query) filterStep(mode, query);
      return;
    }
    switch (action) {
      case "down":
        return moveTo(at + 1);
      case "up":
        return moveTo(at - 1);
      case "top":
        return moveTo(0);
      case "bottom":
        return moveTo(last);
      case "select":
        return moveToRow();
      case "search":
        return update({ mode: { ...mode, searching: true } });
      case "back":
        if (mode.query) return filterStep(mode, "");
        return update({ mode: { kind: "nav" } });
      case "quit":
        return onExit(null);
    }
  };

  /**
   * Moves the subject of the destination step to `destination`, the empty path for no context or the top
   * level, while the TUI is up. Then the contexts view is back with the query cleared, nothing selected,
   * the way to the destination unfolded and the cursor on the session the step was about, or on the moved
   * context's heading in its new place with its folds kept (see `afterContextMove`). When the destination
   * is outside the scope as it resolves once the move is made, the scope is reset to everything, and that
   * is remembered; so it is when the scope, as it resolved before, was the moved context or one inside
   * it, since its path then leads nowhere. A move that fails stops at the session it failed on, and the
   * view is back with the sessions read again, the reason in the footer and the selection kept: as it was
   * before the step for one session or a context, and for several sessions with those moved before the
   * failure in their new place.
   *
   * A step opened for the selection reads the sessions again first, and moves the selected sessions that
   * are still there: one that has ended is left out without a message, and the last one left is the one
   * the step is about. With none left, nothing is moved.
   *
   * `replaceArchived`, for a context, clears an archived context in the way: it is asked for only where
   * the step's line said so, and the store decides again.
   */
  const moveSubject = async (
    mode: Extract<Mode, { kind: "destination" }>,
    destination: readonly string[],
    options: { replaceArchived: boolean } = { replaceArchived: false },
  ) => {
    const { subject } = mode;
    const scopeBefore = derive(uiRef.current).scope;
    update({ mode: { ...mode, busy: true } });
    const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
    // Read while the step is still busy, so no reload started by a later key can be overtaken by this one.
    const reread = async (): Promise<Partial<Ui>> => {
      try {
        return { data: await reload() };
      } catch (e) {
        return { message: said(e) };
      }
    };
    let sessions = subject.kind === "sessions" ? subject.sessions : [];
    let shown = subject.shown;
    if (subject.kind === "sessions" && subject.selection) {
      const before = await reread();
      if (!before.data) return update({ ...before, mode: { kind: "nav" } });
      const still = selectedOf(uiRef.current.selection, before.data.sessions);
      const last = still.at(-1);
      if (!last) return update({ ...before, mode: { kind: "nav" } });
      sessions = still.map(({ id, name }) => ({ id, name }));
      shown = last.name;
    }
    try {
      if (subject.kind === "context") await moveContext(subject.path, destination, options);
      else for (const session of sessions) await moveSession(session, destination);
    } catch (e) {
      // What the picker shows is read again, as a move may have been made in part. The reason stays.
      return update({ ...(await reread()), mode: { kind: "nav" }, message: said(e) });
    }
    // The move is made, so the view follows it also when it could not be read again: the reason is then
    // in the footer, and the session is shown where it was until the next reload. The selection ends.
    const read = await reread();
    const { tree } = uiRef.current;
    const after =
      subject.kind === "context"
        ? afterContextMove(tree, subject.path, [...destination, subject.path.at(-1)!])
        : afterMove(tree, destination, shown);
    update({ ...read, mode: { kind: "nav" }, query: "", selection: [], tree: after });
    // Against the scope as it resolves now: a scope whose context the move archived has fallen back already.
    // The moved heading is a row exactly when its destination is the scope or inside it.
    const movedScope = subject.kind === "context" && !leavesScope(subject.path, scopeBefore);
    if (movedScope || leavesScope(derive(uiRef.current).scope, destination)) resetScope();
  };

  /** Resets the scope to everything, so that what was just moved, created or edited is in sight, and remembers that. */
  const resetScope = () => {
    update({ scope: [] });
    // Not awaited: the scope moves whether or not the store takes it.
    void remember({ scope: [] }).catch((e) => update({ message: e instanceof Error ? e.message : String(e) }));
  };

  /**
   * After a completed edit of the context at `path`, its path as it is now: the query is cleared, the way
   * to its heading is unfolded and the cursor is on it. When the heading is outside the scope as it
   * resolves now, the scope is reset to everything. A scope at the edited context or inside it, which only
   * a query that showed all contexts puts the heading on screen from, is left: the heading is not a row
   * there, and the cursor falls to the first row. `read` is what reading the view again brought.
   */
  const afterEdit = (read: Partial<Ui>, path: readonly string[], change: Partial<Ui> = {}) => {
    const tree = afterContextEdit(change.tree ?? uiRef.current.tree, path);
    update({ ...read, ...change, mode: { kind: "nav" }, query: "", tree });
    const scope = derive(uiRef.current).scope;
    // A heading is a row when the scope is a leading part of its path, and the scope is the edited context
    // or one inside it when the path is a leading part of the scope: outside is neither.
    if (leavesScope(scope, path) && leavesScope(path, scope)) resetScope();
  };

  const handleRename = (mode: Extract<Mode, { kind: "rename" }>, key: string) => {
    if (key === "escape" || key === "ctrl+c") return update({ mode: { kind: "nav" } });
    if (key === "return") {
      const to = tmux.sanitizeName(mode.value);
      update({ mode: { kind: "nav" } });
      if (!to || to === mode.target) return;
      // Keep the tree's cursor on the renamed session.
      update({ tree: renameInTree(uiRef.current.tree, mode.target, to) });
      return void run(() => tmux.rename(mode.target, to));
    }
    const value = editLine(mode.value, key);
    if (value !== null) update({ mode: { ...mode, value } });
  };

  /**
   * The choice on a heading. "k" opens the prompt for the context key, and "t" the one for the title, each
   * filled in with what the context has.
   * The letters are part of the question, not actions under `keys`. Every other key does nothing, so a
   * slip of the finger costs nothing.
   */
  const handleEditContext = (mode: Extract<Mode, { kind: "editContext" }>, key: string) => {
    // A message that came while the choice was open is drawn in its place: any key takes it away.
    if (uiRef.current.message) update({ message: null });
    if (key === "escape" || key === "ctrl+c") return update({ mode: { kind: "nav" } });
    if (key === "k") {
      return update({ mode: { kind: "contextKey", path: mode.path, value: mode.path.at(-1)!, error: null, busy: false } });
    }
    if (key !== "t") return;
    const current = uiRef.current.data.titles.get(mode.path.join("/")) ?? null;
    update({ mode: { kind: "contextTitle", path: mode.path, current, value: current ?? "", error: null, busy: false } });
  };

  const handleContextTitle = (mode: Extract<Mode, { kind: "contextTitle" }>, key: string) => {
    if (mode.busy) return;
    // As at the choice: the prompt is never left hidden behind a message.
    if (uiRef.current.message) update({ message: null });
    if (key === "escape" || key === "ctrl+c") return update({ mode: { kind: "nav" } });
    if (key === "return") return void saveTitle(mode);
    const value = editLine(mode.value, key);
    if (value !== null) update({ mode: { ...mode, value, error: null } });
  };

  /**
   * Saves the title typed, while the TUI is up; an empty one removes the title. A text that is not a
   * title keeps the prompt open with the reason, and the title the context has changes nothing. A saved
   * title puts the heading on screen as `afterEdit` says: a heading's id is its path, so the cursor is on
   * it wherever its new title sorts it. When the store refuses, the reason is in the footer, the view is
   * read again, and the query, the folds and the scope are left as they are.
   */
  const saveTitle = async (mode: Extract<Mode, { kind: "contextTitle" }>) => {
    const parsed = parseTitle(mode.value);
    if ("problem" in parsed) return update({ mode: { ...mode, error: parsed.problem } });
    if (parsed.title === mode.current) return update({ mode: { kind: "nav" } });
    update({ mode: { ...mode, busy: true } });
    const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
    let failure: string | null = null;
    try {
      await edit.title(mode.path, parsed.title);
    } catch (e) {
      failure = said(e);
    }
    // Read while the prompt is still busy, so no reload started by a later key can be overtaken by this one.
    let read: Partial<Ui>;
    try {
      read = { data: await reload() };
    } catch (e) {
      read = { message: said(e) };
    }
    if (failure !== null) return update({ ...read, mode: { kind: "nav" }, message: failure });
    afterEdit(read, mode.path);
  };

  const handleContextKey = (mode: Extract<Mode, { kind: "contextKey" }>, key: string) => {
    if (mode.busy) return;
    // As at the choice: the prompt is never left hidden behind a message.
    if (uiRef.current.message) update({ message: null });
    if (key === "escape" || key === "ctrl+c") return update({ mode: { kind: "nav" } });
    if (key === "return") return void saveContextKey(mode);
    const value = editLine(mode.value, key);
    if (value !== null) update({ mode: { ...mode, value, error: null } });
  };

  /**
   * Renames the context to the context key typed, while the TUI is up. An empty text does nothing, and
   * so does one under a line that it cannot be the context key or is taken: the line is on screen. The
   * context key it has changes nothing. Under the line that it replaces an archived context, the store is
   * asked to clear that one; never otherwise. What the picker knows is as old as its last read, so a
   * refusal for a taken context key reads the view again and keeps the prompt open: one that is shown
   * now is said to exist, and one that turned out archived gets its line, to be confirmed with another
   * enter. After the rename the folds, the cursor and the scope follow the context to its new path, and
   * the heading is put on screen as `afterEdit` says, in one update with the data read again, so that no
   * frame is drawn with the cursor fallen to the first row. A scope that moved is remembered. A context
   * that is gone, or a store that fails, closes the prompt with the reason in the footer and reads the
   * view again.
   */
  const saveContextKey = async (mode: Extract<Mode, { kind: "contextKey" }>) => {
    if (mode.value.trim() === "") return;
    const line = derive(uiRef.current).keyLine;
    if (line.kind === "invalid" || line.kind === "taken") return;
    const parsed = parseContextKey(mode.value);
    if ("problem" in parsed) return;
    const from = mode.path;
    if (parsed.contextKey === from.at(-1)) return update({ mode: { kind: "nav" } });
    update({ mode: { ...mode, busy: true } });
    const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
    // Read while the prompt is still busy, so no reload started by a later key can be overtaken by this one.
    const reread = async (): Promise<Partial<Ui>> => {
      try {
        return { data: await reload() };
      } catch (e) {
        return { message: said(e) };
      }
    };
    const exists = `"${[...from.slice(0, -1), parsed.contextKey].join(" / ")}" already exists`;
    let refusal: RenameRefusal | null;
    try {
      refusal = line.kind === "replaces" ? await edit.rename(from, parsed.contextKey, { replaceArchived: true }) : await edit.rename(from, parsed.contextKey);
    } catch (e) {
      return update({ ...(await reread()), mode: { kind: "nav" }, message: said(e) });
    }
    // The store's message is never shown: for an archived context it names `--replace-archived`.
    if (refusal?.refused === "taken") return update({ ...(await reread()), mode: { ...mode, busy: false, error: exists } });
    if (refusal?.refused === "taken-archived") {
      const read = await reread();
      const open = { ...mode, busy: false, error: null };
      // A read that failed says why in the footer; the data it did not bring cannot say what is beside.
      if (!read.data) return update({ ...read, mode: open });
      const still = derive({ ...uiRef.current, ...read, mode: open }).keyLine.kind === "none";
      return update({ ...read, mode: still ? { ...open, error: exists } : open });
    }
    if (refusal) return update({ ...(await reread()), mode: { kind: "nav" }, message: refusal.message });
    // The rename is made, so the view follows it also when it could not be read again: the reason is then
    // in the footer.
    const read = await reread();
    const to = [...from.slice(0, -1), parsed.contextKey];
    const { tree, scope } = uiRef.current;
    const followed = renamedPath(scope, from, to);
    afterEdit(read, to, { tree: renameContextInTree(tree, from, to), scope: followed });
    // The store has rewritten the scope it remembers already. This write goes through the queue after any
    // write still waiting, so the old path cannot be the last one written.
    if (followed !== scope) void remember({ scope: followed }).catch((e) => update({ message: said(e) }));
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

  const handleNewContext = (mode: Extract<Mode, { kind: "newContext" }>, key: string) => {
    if (mode.busy) return;
    // As in the rename prompts: the prompt is never left hidden behind a message.
    if (uiRef.current.message) update({ message: null });
    // Either step cancels the whole create; the selection, the query, the folds and the cursor stay as they were.
    if (key === "escape" || key === "ctrl+c") return update({ mode: { kind: "nav" } });
    if (key === "return") {
      if (mode.step === "title") return void createNewContext(mode);
      // Nothing for an empty text, nor under a line that it cannot be the context key or is taken: the
      // line is on screen. Under the line that it replaces an archived context, the title is asked with
      // that line kept, and only then is the store asked to clear it.
      if (mode.value.trim() === "") return;
      const line = derive(uiRef.current).keyLine;
      if (line.kind === "invalid" || line.kind === "taken") return;
      const parsed = parseContextKey(mode.value);
      if ("problem" in parsed) return;
      const replaceArchived = line.kind === "replaces";
      return update({ mode: { ...mode, step: "title", contextKey: parsed.contextKey, value: "", error: null, replaceArchived } });
    }
    const value = editLine(mode.value, key);
    if (value !== null) update({ mode: { ...mode, value, error: null } });
  };

  /**
   * Creates the context the prompt is for, at the place it named, with the title typed, while the TUI is up.
   * A text that is not a title keeps the prompt open with the reason. The sessions are read again first,
   * and those of the prompt that are still there become the members, in the order of selecting: one that
   * has ended is left out without a message, and with none left nothing is created. The place stays the
   * one the prompt named, also when the session that decided it has ended.
   *
   * The store is asked to clear an archived context in the way only when the context key was confirmed
   * under the line that says so. A create that the store refuses, or that fails, reads the view again and
   * goes back to the context key, as typed, with the selection, the query, the folds, the cursor and the
   * scope left as they are. Under it, as after a refused rename: for a context that has a member, that it
   * already exists; for one that turned out archived, its line, to be confirmed with another enter, or
   * that it exists when the line does not say so; for a failure, the reason. The store's own message is
   * never shown for a refusal: for an archived context it names `--replace-archived`. A completed create is followed as a move is: in one update with the data read again,
   * the query cleared, the selection ended, the way to the new heading unfolded and the cursor on the last
   * of the sessions; and the scope is reset to everything when the new context is outside it.
   */
  const createNewContext = async (mode: Extract<Mode, { kind: "newContext" }>) => {
    const parsed = parseTitle(mode.value);
    if ("problem" in parsed) return update({ mode: { ...mode, error: parsed.problem } });
    update({ mode: { ...mode, busy: true } });
    const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
    // Read while the prompt is still busy, so no reload started by a later key can be overtaken by this one.
    const reread = async (): Promise<Partial<Ui>> => {
      try {
        return { data: await reload() };
      } catch (e) {
        return { message: said(e) };
      }
    };
    const before = await reread();
    if (!before.data) return update({ ...before, mode: { kind: "nav" } });
    const sessions = selectedOf(mode.ids, before.data.sessions).map(({ id, name }) => ({ id, name }));
    const last = sessions.at(-1);
    if (!last) return update({ ...before, mode: { kind: "nav" } });
    const path = [...mode.place, mode.contextKey];
    const back = { ...mode, step: "contextKey" as const, value: mode.contextKey, busy: false, error: null, replaceArchived: false };
    const exists = `"${path.join(" / ")}" already exists`;
    let refusal: CreateRefusal | null;
    try {
      refusal = await createInStore(sessions, path, parsed.title, { replaceArchived: mode.replaceArchived });
    } catch (e) {
      return update({ ...(await reread()), mode: { ...back, error: said(e) } });
    }
    if (refusal && !refusal.archived) return update({ ...(await reread()), mode: { ...back, error: exists } });
    if (refusal) {
      const read = await reread();
      // A read that failed says why in the footer; the data it did not bring cannot say what is beside.
      if (!read.data) return update({ ...read, mode: back });
      const still = derive({ ...uiRef.current, ...read, mode: back }).keyLine.kind === "none";
      return update({ ...read, mode: still ? { ...back, error: exists } : back });
    }
    // The context is created, so the view follows it also when it could not be read again: the reason is
    // then in the footer. The selection ends.
    const read = await reread();
    const tree = afterMove(uiRef.current.tree, path, last.name);
    update({ ...read, mode: { kind: "nav" }, query: "", selection: [], tree });
    // Against the scope as it resolves now, as after a move.
    if (leavesScope(derive(uiRef.current).scope, path)) resetScope();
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
      case "editContext":
        return handleEditContext(mode, key);
      case "contextTitle":
        return handleContextTitle(mode, key);
      case "contextKey":
        return handleContextKey(mode, key);
      case "newContext":
        return handleNewContext(mode, key);
      case "confirmKill":
        return handleConfirmKill(mode, key);
      case "destination":
        return handleDestination(mode, key);
    }
  });

  usePaste((event) => {
    const text = decodePasteBytes(event.bytes).replace(/[\r\n]+/g, " ");
    const { mode, query } = uiRef.current;
    if (mode.kind === "search") typeQuery(query + text);
    else if (mode.kind === "rename") update({ mode: { ...mode, value: mode.value + text } });
    else if ((mode.kind === "newSession" || mode.kind === "newContext") && !mode.busy) update({ mode: { ...mode, value: mode.value + text, error: null } });
    else if ((mode.kind === "contextTitle" || mode.kind === "contextKey") && !mode.busy) {
      update({ mode: { ...mode, value: mode.value + text, error: null } });
    }
    else if (mode.kind === "destination" && mode.searching && !mode.busy && text) filterStep(mode, mode.query + text);
  });

  const { view, sortKey, mode, query, message, data } = ui;
  const derived = derive(ui);
  const { matches, sessionsIndex, rows, expanded, treeIndex, highlighted, scope, outside, destinations, selected } = derived;
  const destination = mode.kind === "destination" ? mode : null;
  // The destination step is about one session, whatever row its cursor is on; one about a context shows
  // no session, as a heading does.
  const previewed = destination
    ? destination.subject.kind === "sessions"
      ? destination.subject.shown
      : null
    : (highlighted?.name ?? null);
  // Hidden, the preview is given no name, so nothing is captured from tmux.
  const preview = usePreview(ui.preview ? previewed : null, data, config.preview, ui.preview);

  // Borders take two rows, the footer one, and the line saying all contexts are shown one more.
  const listHeight = Math.max(height - 3 - (outside ? 1 : 0), 1);
  // The destination step has no such line. For a context its first line is kept for the line that says
  // what is in the way, so the rows stay where they are as the cursor moves.
  const movedContext = destination?.subject.kind === "context" ? destination.subject.path : null;
  const destinationHeight = Math.max(height - 3 - (movedContext ? 1 : 0), 1);
  const leftWidth = Math.max(Math.min(Math.floor(width * 0.4), 60), 24);
  // Inside the session pane's border: the whole width when the preview is hidden.
  const paneWidth = (ui.preview ? leftWidth : width) - 2;
  const offset = useScrollOffset(view, view === "sessions" ? sessionsIndex : treeIndex, listHeight);
  // A window of the step's own, so the view's is where it was when the step closes.
  const destinationCursor = destination ? destinationIndex(derived, destination, data) : 0;
  // A change of its filter starts the window anew, since the rows are other rows: from the top with a
  // filter, so as many of the headings above the match as fit are seen, and around the cursor with none.
  const destinationOffset = useScrollOffset(
    destination ? `open:${destination.query}` : "closed",
    destinationCursor,
    destinationHeight,
    destination !== null && destination.query !== "",
  );
  const headingIds = useMemo(() => new Set(destinations.map((row) => row.id)), [destinations]);
  const markedIds = useMemo(() => new Set(selected.map((session) => session.id)), [selected]);

  const others = data.sessions.length - (data.current && config.sessions.excludeCurrentSession ? 1 : 0);
  // The sessions view says what it lists and its sort order. The contexts view has no sort order: it
  // says its scope, and nothing at everything, and how many sessions are selected while any is.
  const title = destination
    ? destinationTitle(
        destination.subject.shown,
        destination.subject.kind === "sessions" ? destination.subject.sessions.length : 1,
        paneWidth - TITLE_MARGIN,
      )
    : view === "sessions"
        ? ` all sessions · ${SORT_LABELS[sortKey]}${query ? ` · ${matches.length}/${others}` : ""} `
        : scopeTitle(scope, data.titles, selected.length, needyOutside(data.sessions, needsOf(data).needy, scope), paneWidth - TITLE_MARGIN);

  const { theme } = config;
  return (
    <ConfigContext.Provider value={config}>
      <box flexDirection="column" width="100%" height="100%">
        <box flexDirection="row" flexGrow={1}>
          <box
            // Hidden, the preview leaves the whole width to the rows.
            {...(ui.preview ? { width: leftWidth } : { flexGrow: 1 })}
            border
            borderColor={theme.border}
            title={title}
            titleColor={theme.accent}
            flexDirection="column"
            overflow="hidden"
          >
            {movedContext ? (
              // Not a row: about the row under the cursor, empty when nothing is in the way.
              <text fg={theme.dim} wrapMode="none" truncate>{` ${meetingLine(destinations[destinationCursor], movedContext)}`}</text>
            ) : null}
            {/* The destination step draws its own rows in place of the view's. */}
            {destination
              ? destinations
                  .slice(destinationOffset, destinationOffset + destinationHeight)
                  .map((row, i) => (
                    <DestinationRowView
                      key={row.id}
                      row={row}
                      paneWidth={paneWidth}
                      headingIds={headingIds}
                      selected={destinationOffset + i === destinationCursor}
                    />
                  ))
              : null}
            {destination && destinations.length === 0 ? (
              <text fg={theme.dim} wrapMode="none" truncate>{"  no match"}</text>
            ) : null}
            {outside && !destination ? (
              // Not a row: the cursor never rests on it. Past the cursor's column, as a heading's text is.
              <text fg={theme.dim} wrapMode="none" truncate>{` no match in ${scope[scope.length - 1]} · all contexts shown`}</text>
            ) : null}
            {destination
              ? null
              : view === "sessions"
              ? matches
                  .slice(offset, offset + listHeight)
                  .map((match, i) => (
                    <SessionsRow
                      key={match.session.name}
                      match={match}
                      sortKey={sortKey}
                      selected={offset + i === sessionsIndex}
                    />
                  ))
              : rows
                  .slice(offset, offset + listHeight)
                  .map((row, i) => (
                    <TreeRow
                      key={row.node.id}
                      row={row}
                      paneWidth={paneWidth}
                      expanded={expanded}
                      current={data.current}
                      selected={offset + i === treeIndex}
                      marked={row.node.kind === "session" && markedIds.has(row.node.session.id)}
                    />
                  ))}
            {view === "sessions" && matches.length === 0 ? (
              <text fg={theme.dim} wrapMode="none" truncate>{query ? `  no match · enter creates "${tmux.sanitizeName(query)}"` : "  no other sessions"}</text>
            ) : null}
          </box>
          {ui.preview ? <PreviewPane name={previewed} preview={preview} scrollRef={previewRef} /> : null}
          {mode.kind === "help" ? <HelpOverlay width={width} height={height - 1} scrollRef={helpRef} /> : null}
        </box>
        <Footer mode={mode} view={view} next={nextView(view)} query={query} preview={ui.preview} message={message} line={derived.keyLine} />
      </box>
    </ConfigContext.Provider>
  );
}

/**
 * Keeps the cursor inside a window of `size` rows, scrolling as little as possible. A change of `view`
 * starts the window anew: around the cursor, or, with `fromTop`, as near the first row as holds the cursor.
 */
function useScrollOffset(view: string, cursor: number, size: number, fromTop = false): number {
  const offset = useRef(0);
  const lastView = useRef(view);
  if (lastView.current !== view) {
    lastView.current = view;
    offset.current = fromTop ? 0 : Math.max(0, cursor - Math.floor(size / 2));
  }
  if (cursor < offset.current) offset.current = cursor;
  else if (cursor >= offset.current + size) offset.current = cursor - size + 1;
  offset.current = Math.max(0, offset.current);
  return offset.current;
}

type PreviewState =
  | { name: string; status: "ok"; windows: tmux.PreviewWindow[]; content: StyledText }
  | { name: string; status: "error"; error: string };

/**
 * Loads the preview of the highlighted session after a short pause, caching per snapshot and while
 * `shown`: showing the preview again captures the panes afresh.
 */
function usePreview(name: string | null, data: Data, options: Config["preview"], shown: boolean): PreviewState | null {
  const [state, setState] = useState<PreviewState | null>(null);
  const cache = useRef(new Map<string, PreviewState>());

  useEffect(() => cache.current.clear(), [data, shown]);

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
      // A capture overtaken by a hide, a move or a new snapshot is dropped: cached, it could outlive the clear.
      if (cancelled) return;
      cache.current.set(name, next);
      setState(next);
    }, options.debounceMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [name, data, options]);

  return name && state?.name === name ? state : null;
}

/**
 * The columns of the pane's inner width that its title's text cannot use. The border draws a title only
 * when a border column is left on each side of it, and hides it whole, without cutting, when one is not;
 * inside those, a space on each side of the text.
 */
const TITLE_MARGIN = 4;

/**
 * The title of the contexts view: the path to its scope, the scope's title, how many sessions are
 * selected and how many outside the scope need attention; empty at everything with none selected. The
 * two counts are never cut here: path and title give way to them, and the rest is fitted to `columns`
 * so that the border cuts nothing. On a pane too narrow even for the counts alone, they are still given
 * whole, and the border cuts what does not fit.
 */
function scopeTitle(
  scope: readonly string[],
  titles: ReadonlyMap<string, string>,
  selected: number,
  outside: number,
  columns: number,
): string {
  const counts = [
    ...(selected > 0 ? [`${selected} selected`] : []),
    ...(outside > 0 ? [`${outside} outside need${outside === 1 ? "s" : ""} you`] : []),
  ].join(MARK);
  const suffix = counts === "" ? undefined : MARK + counts;
  const text = fitScopeTitle({ path: scope, title: titles.get(scope.join("/")), suffix }, columns);
  // With no path, at everything or with no room left for it, the counts stand alone, without a mark before them.
  return text ? ` ${text === suffix ? counts : text} ` : "";
}

/**
 * Fixed width of the sessions view's time column, so the status column beside it lines up on every row:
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
 * subagents up to ` 99`. `headings` is set on every row of the tree, so its rows line up.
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

/** The colour of a row's text: the state's when it colours names, else the fallback. */
export function nameColor(
  agent: tmux.Agent | null,
  states: Config["agent"]["states"],
  fallback?: string,
): string | undefined {
  return agent && states[agent.state].colorName ? states[agent.state].color : fallback;
}

/** Name colour for a row, from the config in effect: see nameColor. */
function useNameColor(agent: tmux.Agent | null, fallback?: string): string | undefined {
  return nameColor(agent, useConfig().agent.states, fallback);
}

function SessionsRow({
  match,
  sortKey,
  selected,
}: {
  match: Match<tmux.Session>;
  sortKey: SortKey;
  selected: boolean;
}) {
  const { theme } = useConfig();
  const { session, positions } = match;
  const time = sortKey === "activity" ? session.activity : session.lastAttached;
  return (
    <box flexDirection="row" height={1} backgroundColor={selected ? theme.selectedBg : undefined}>
      <text flexGrow={1} wrapMode="none" truncate>
        <span fg={selected ? theme.accent : undefined}>{selected ? "▌" : " "}</span>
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

/** What a selected session's row has before its name, in place of two spaces. */
const SELECTED_MARK = "● ";

function TreeRow({
  row,
  paneWidth,
  expanded,
  current,
  selected,
  marked = false,
  dim = false,
}: {
  row: Row;
  /** The columns inside the session pane's border. */
  paneWidth: number;
  expanded: ReadonlySet<string>;
  current: string | null;
  /** The cursor is on this row. */
  selected: boolean;
  /** The session of this row is in the selection. Never set for a heading. */
  marked?: boolean;
  /** Drawn in the dim colour, cursor on it or not: a heading of the destination step that is refused. */
  dim?: boolean;
}) {
  const { theme, agent: agentConfig } = useConfig();
  const { node, depth } = row;
  const indent = "  ".repeat(depth);
  const bg = selected ? theme.selectedBg : undefined;
  const marker = <span fg={selected ? theme.accent : undefined}>{selected ? "▌" : " "}</span>;
  const open = node.kind === "group" && expanded.has(node.id);
  // A heading shows its rolled-up state and running count, folded or not.
  const agent = node.kind === "group" ? node.agent : node.session.agent;
  const isCurrent = node.kind === "session" && node.session.name === current;
  // A heading's text has the heading colour, a session's none of its own; a state that colours names wins.
  const nameColor = useNameColor(
    agent,
    node.kind === "group" ? theme.heading : isCurrent ? theme.current : undefined,
  );
  const textColor = dim ? theme.dim : nameColor;

  if (node.kind === "group") {
    // What is left for the heading's text: the pane less the marker, the indent, the fold mark and the status column.
    const columns = paneWidth - 1 - indent.length - 2 - statusWidth(agentConfig.states, true);
    const heading = fitHeading({ title: node.title, contextKey: node.name, count: open ? null : node.count }, columns);
    return (
      <box flexDirection="row" height={1} backgroundColor={bg}>
        {/* truncate is a net: a fitted heading never needs it. */}
        <text flexGrow={1} wrapMode="none" truncate>
          {marker}
          {indent}
          <span fg={dim ? theme.dim : theme.accent}>{open ? "▾ " : "▸ "}</span>
          <strong>
            <span fg={textColor}>{heading.text}</span>
          </strong>
          {heading.contextKey === null ? "" : <span fg={theme.dim}>{`${MARK}${heading.contextKey}`}</span>}
          {heading.count === null ? "" : <span fg={theme.dim}>{` (${heading.count})`}</span>}
        </text>
        <StatusColumn agent={agent} running={node.running} headings />
      </box>
    );
  }

  return (
    <box flexDirection="row" height={1} backgroundColor={bg}>
      <text flexGrow={1} wrapMode="none" truncate>
        {marker}
        {indent}
        {/* The mark takes the two columns before the name, so names stay in one column. */}
        {marked ? <span fg={theme.accent}>{SELECTED_MARK}</span> : "  "}
        <span fg={textColor}>{node.session.name}</span>
        {isCurrent ? <span fg={theme.dim}> (current)</span> : ""}
      </text>
      <StatusColumn agent={agent} headings />
    </box>
  );
}

/**
 * A row of the destination step. A heading is drawn as the contexts view draws one, unfolded and so
 * with no count, and dim where a context with the moved context's key is shown; "no context" is a plain
 * row at the left edge, its text in line with the headings'.
 */
function DestinationRowView({
  row,
  paneWidth,
  headingIds,
  selected,
}: {
  row: DestinationRow;
  /** The columns inside the session pane's border. */
  paneWidth: number;
  /** The ids of every heading of the step: all are unfolded. */
  headingIds: ReadonlySet<string>;
  selected: boolean;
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
  return (
    <box flexDirection="row" height={1} backgroundColor={selected ? theme.selectedBg : undefined}>
      <text flexGrow={1} wrapMode="none" truncate>
        <span fg={selected ? theme.accent : undefined}>{selected ? "▌" : " "}</span>
        <span fg={theme.dim}>{`  ${row.label}`}</span>
      </text>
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
  preview,
  message,
  line,
}: {
  mode: Mode;
  view: ViewName;
  /** Where `toggleView` flips to; the view itself when it is the only one. */
  next: ViewName;
  query: string;
  /** Whether the preview is shown. */
  preview: boolean;
  message: string | null;
  /** What the context key prompt says about the text typed. */
  line: KeyLine;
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
          <span fg={theme.dim}>{`   enter ${view === "sessions" ? "switch/create" : "switch"} · ^n/^p move · esc done`}</span>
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
    case "newContext":
      return mode.step === "contextKey" ? (
        <text height={1} wrapMode="none">
          <span fg={theme.accent}>{` ${placeLabel(mode.place)} → `}</span>
          {mode.value}
          <span bg={theme.accent}> </span>
          {mode.error ? (
            <span fg={theme.error}>{`   ${mode.error}`}</span>
          ) : mode.busy ? (
            <span fg={theme.dim}>{"   creating…"}</span>
          ) : line.kind === "invalid" || line.kind === "taken" ? (
            <span fg={theme.error}>{`   ${line.text}`}</span>
          ) : line.kind === "replaces" ? (
            <span fg={theme.accent}>{`   ${line.text}`}</span>
          ) : (
            <span fg={theme.dim}>{"   enter next · esc cancel"}</span>
          )}
        </text>
      ) : (
        <text height={1} wrapMode="none">
          <span fg={theme.accent}>{` title for ${[...mode.place, mode.contextKey].join(" / ")} → `}</span>
          {mode.value}
          <span bg={theme.accent}> </span>
          {mode.error ? (
            <span fg={theme.error}>{`   ${mode.error}`}</span>
          ) : mode.busy ? (
            <span fg={theme.dim}>{"   creating…"}</span>
          ) : mode.replaceArchived ? (
            // On screen at the enter that clears the archived context.
            <span fg={theme.accent}>{"   replaces an archived context"}</span>
          ) : (
            <span fg={theme.dim}>{"   enter create · esc cancel"}</span>
          )}
        </text>
      );
    case "editContext":
      return (
        <text height={1} wrapMode="none" truncate>
          <span fg={theme.accent}>{` rename ${mode.path.at(-1)}: (k)ey/(t)itle`}</span>
          <span fg={theme.dim}>{" · esc cancel"}</span>
        </text>
      );
    case "contextKey":
      return (
        <text height={1} wrapMode="none">
          <span fg={theme.accent}>{` context key of ${mode.path.join(" / ")} → `}</span>
          {mode.value}
          <span bg={theme.accent}> </span>
          {mode.error ? (
            <span fg={theme.error}>{`   ${mode.error}`}</span>
          ) : mode.busy ? (
            <span fg={theme.dim}>{"   saving…"}</span>
          ) : line.kind === "invalid" || line.kind === "taken" ? (
            <span fg={theme.error}>{`   ${line.text}`}</span>
          ) : line.kind === "replaces" ? (
            <span fg={theme.accent}>{`   ${line.text}`}</span>
          ) : (
            <span fg={theme.dim}>{"   enter save · esc cancel"}</span>
          )}
        </text>
      );
    case "contextTitle":
      return (
        <text height={1} wrapMode="none">
          <span fg={theme.accent}>{` title of ${mode.path.join(" / ")} → `}</span>
          {mode.value}
          <span bg={theme.accent}> </span>
          {mode.error ? (
            <span fg={theme.error}>{`   ${mode.error}`}</span>
          ) : (
            <span fg={theme.dim}>{mode.busy ? "   saving…" : "   enter save · esc cancel"}</span>
          )}
        </text>
      );
    case "confirmKill":
      return (
        <text height={1} fg={theme.error} wrapMode="none">
          {` kill session ${mode.target}? (${k("confirm")}/n)`}
        </text>
      );
    case "destination":
      // The step's filter is shown as a view shows its query: the input while typing, then left in place.
      if (mode.busy) {
        return (
          <text height={1} fg={theme.dim} wrapMode="none" truncate>
            {" moving…"}
          </text>
        );
      }
      if (mode.searching) {
        return (
          <text height={1} wrapMode="none">
            <span fg={theme.accent}> /</span>
            {mode.query}
            <span bg={theme.accent}> </span>
            <span fg={theme.dim}>{"   enter move · ^n/^p up/down · esc done"}</span>
          </text>
        );
      }
      return (
        <text height={1} wrapMode="none" truncate>
          {mode.query ? (
            <>
              <span fg={theme.accent}> /</span>
              {mode.query}
              <span fg={theme.dim}>{" · esc clears   "}</span>
            </>
          ) : (
            " "
          )}
          <span fg={theme.dim}>{`${k("select")} move · ${k("search")} filter${mode.query ? "" : ` · ${k("back")} cancel`}`}</span>
        </text>
      );
    case "nav": {
      // Hidden: the key that shows it. Shown: the key that hides it, and the scroll keys.
      const bound = keys.togglePreview.length > 0;
      const scroll = `${k("previewDown")}/${k("previewUp")} scroll`;
      const previewHint = preview
        ? `${bound ? `${k("togglePreview")} hide · ` : ""}${scroll} · `
        : bound
          ? `${k("togglePreview")} preview · `
          : "";
      const toggle = next === view ? "" : `${k("toggleView")} ${VIEW_LABELS[next]} · `;
      // Sorting is the sessions view's alone.
      const sort = view === "sessions" && keys.sort.length > 0 ? `${k("sort")} sort · ` : "";
      // Selecting and moving are the contexts view's alone.
      const selecting = view === "contexts" && keys.toggleSelection.length > 0 ? `${k("toggleSelection")} select · ` : "";
      const moving = view === "contexts" && keys.move.length > 0 ? `${k("move")} move · ` : "";
      const creating = view === "contexts" && keys.newContext.length > 0 ? `${k("newContext")} context · ` : "";
      const common = `${toggle}${sort}${previewHint}${k("rename")} rename · ${selecting}${moving}${creating}${k("newSession")} new · ${k("kill")} kill · ${k("quit")} quit · ${k("help")} help`;
      const search = `${k("search")} search · `;
      // Folds are off while a query filters the contexts view.
      const fold = view === "sessions" || query ? "" : `${k("collapse")}/${k("expand")} fold · `;
      const help = `${k("select")} switch · ${search}${fold}${common}`;
      return (
        <text height={1} wrapMode="none" truncate>
          {query ? (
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
