import type { ScrollBoxRenderable } from "@opentui/core";
import { SEARCH_KEYS, VIEW_ACTIONS, viewForAction, type Action, type Config, type ViewName } from "../config";
import { parseContextKey, parseTitle } from "../contexts";
import { landingPane } from "../needs";
import type { StoreRefusal } from "../store/contexts";
import type { Remembered } from "../store/picker";
import * as tmux from "../tmux";
import { errorMessage, formatPath, pathEq } from "../utils";
import {
  derive, destinationIndex, filtering, subjectContext,
  type ChoiceMode, type Derived, type DestinationMode, type PromptMode, type PromptSpec, type Props, type Subject, type Ui,
} from "./derive";
import { createKeymap, editLine, isPrintable } from "./keys";
import { findAncestorIds, groupId, leavesScope, renamedPath, sessionAt, sessionId, startRow } from "./tree";
import { afterContextEdit, afterContextMove, afterMove, renameContextInTree, renameInTree, selectedOf, toggleSelection, type TreeState } from "./tree-state";

export const nameProblem = (name: string, existing: readonly string[]): string | null =>
  /[.:]/.test(name) ? 'can\'t contain "." or ":"' : existing.includes(name) ? `session "${name}" exists` : null;

export const startDirectory = (newSession: Config["newSession"], highlighted: { path: string } | undefined): string =>
  newSession.startIn === "highlighted" && highlighted ? highlighted.path : newSession.directory;

export const createFailure = (error: unknown, name: string): string => {
  const msg = errorMessage(error);
  return msg.includes("duplicate session") ? `session "${name}" exists` : msg;
};

const navKeys = ({ confirm, ...keys }: Config["keys"]): Record<Exclude<Action, "confirm">, string[]> => keys;
const clampIndex = (index: number, length: number) => Math.max(0, Math.min(Math.max(length - 1, 0), index));
const openPrompt = (spec: PromptSpec, value = ""): PromptMode => ({ kind: "prompt", spec, value, error: null, busy: false });

export interface TmuxOps {
  kill: typeof tmux.kill;
  rename: typeof tmux.rename;
  create: typeof tmux.create;
}

const DEFAULT_TMUX_OPS: TmuxOps = {
  kill: tmux.kill,
  rename: tmux.rename,
  create: tmux.create,
};

export interface ActionContext {
  props: Props;
  uiRef: React.RefObject<Ui>;
  previewRef: React.RefObject<ScrollBoxRenderable | null>;
  helpRef: React.RefObject<ScrollBoxRenderable | null>;
  update: (patch: Partial<Ui>) => void;
  tmuxOps?: Partial<TmuxOps>;
}

export function createActions({ props, uiRef, previewRef, helpRef, update, tmuxOps }: ActionContext) {
  const { config, reload, remember, move: moveSession, moveContext, createContext: createInStore, edit, onExit } = props;
  const ops: TmuxOps = { ...DEFAULT_TMUX_OPS, ...tmuxOps };
  const { views } = config;
  const keymap = createKeymap(navKeys(config.keys));
  const searchKeymap = createKeymap(SEARCH_KEYS);

  const nextView = (view: ViewName) => views[(views.indexOf(view) + 1) % views.length]!;
  const updateTree = (patch: Partial<TreeState>) => update({ tree: { ...uiRef.current.tree, ...patch } });
  const persist = (patch: Partial<Remembered>) => void remember(patch).catch((e) => update({ message: errorMessage(e) }));
  const reread = async (): Promise<Partial<Ui>> => {
    try { return { data: await reload() }; } catch (e) { return { message: errorMessage(e) }; }
  };
  const run = async (action: () => Promise<void>) => {
    update({ message: null });
    try { await action(); } catch (e) { update({ message: errorMessage(e) }); }
    update(await reread());
  };
  const resetScope = () => { update({ scope: [] }); persist({ scope: [] }); };

  const moveCursor = (delta: number | "top" | "bottom") => {
    const s = uiRef.current;
    const d = derive(s, config);
    if (s.view === "sessions") {
      const next = delta === "top" ? 0 : delta === "bottom" ? d.matches.length - 1 : d.sessionsIndex + delta;
      update({ sessionsCursor: clampIndex(next, d.matches.length) });
    } else {
      const next = delta === "top" ? 0 : delta === "bottom" ? d.rows.length - 1 : d.treeIndex + delta;
      const row = d.rows[clampIndex(next, d.rows.length)];
      if (row) updateTree({ cursorId: row.node.id });
    }
  };

  const toggleFold = (id: string) => {
    if (filtering(uiRef.current)) return;
    const expanded = new Set(uiRef.current.tree.expanded);
    if (!expanded.delete(id)) expanded.add(id);
    updateTree({ expanded });
  };

  const moveScope = (scope: readonly string[] | null, cursorId: (d: Derived) => string | undefined) => {
    const s = uiRef.current;
    if (s.view !== "contexts" || s.query !== "" || !scope || pathEq(scope, derive(s, config).scope)) return;
    update({ scope });
    persist({ scope });
    const id = cursorId(derive(uiRef.current, config));
    if (id !== undefined) updateTree({ cursorId: id });
  };

  const switchTo = (name: string) => {
    const s = uiRef.current;
    const d = derive(s, config);
    const context = s.data.sessions.find((session) => session.name === name)?.context ?? [];
    const leaves = s.view === "contexts" && leavesScope(d.scope, context);
    onExit({ type: "switch", name, pane: landingPane(config.sessions.pinNeedsMe ? d.needy : null, name), ...(leaves && { resetScope: true }) });
  };

  const selectInSessions = () => {
    const s = uiRef.current;
    const { matches, sessionsIndex } = derive(s, config);
    const match = matches[sessionsIndex];
    if (match) switchTo(match.session.name);
    else if (s.query.trim()) onExit({ type: "create", name: tmux.sanitizeName(s.query) });
  };

  const settleContextsCursor = (queryChanged: boolean) => {
    const s = uiRef.current;
    if (s.view !== "contexts") return;
    const { rows, tree } = derive(s, config);
    const { cursorId, expanded } = s.tree;
    if (!queryChanged && rows.some((r) => r.node.id === cursorId)) return;
    if (s.query) {
      const first = rows.find((r) => r.node.kind === "session");
      if (first) updateTree({ cursorId: first.node.id });
      return;
    }
    const trail = findAncestorIds(tree, cursorId);
    const target = !trail ? rows[0]?.node.id : trail.find((id) => !expanded.has(id));
    if (target) updateTree({ cursorId: target });
  };

  const typeQuery = (next: string | null) => {
    if (next === null) return;
    const changed = next !== uiRef.current.query;
    update({ query: next, sessionsCursor: 0 });
    if (changed) settleContextsCursor(true);
  };

  const showView = (view: ViewName, patch: Partial<Ui> = {}) => {
    update({ ...patch, view, ...(view === "sessions" ? { selection: [] } : {}) });
    settleContextsCursor(false);
  };

  const afterEdit = (read: Partial<Ui>, path: readonly string[], change: Partial<Ui> = {}) => {
    update({ ...read, ...change, mode: { kind: "nav" }, query: "", tree: afterContextEdit(change.tree ?? uiRef.current.tree, path) });
    const scope = derive(uiRef.current, config).scope;
    if (leavesScope(scope, path) && leavesScope(path, scope)) resetScope();
  };

  const handleTakenRefusal = async (backMode: PromptMode, exists: string, archived: boolean) => {
    const read = await reread();
    const open: PromptMode = { ...backMode, busy: false, error: null };
    if (!archived) return update({ ...read, mode: { ...open, error: exists } });
    if (!read.data) return update({ ...read, mode: open });
    const still = derive({ ...uiRef.current, ...read, mode: open }, config).keyLine.kind === "none";
    return update({ ...read, mode: still ? { ...open, error: exists } : open });
  };

  const handleSearchInput = (key: string, value: string, handlers: {
    onEscape: () => void; onReturn: () => void; onMove: (delta: number) => void; onChange: (next: string) => void;
  }) => {
    if (key === "escape") return handlers.onEscape();
    if (key === "return") return handlers.onReturn();
    if (key === "ctrl+c") return onExit(null);
    const step = searchKeymap(key);
    if (step) return handlers.onMove(step === "down" ? 1 : -1);
    const next = editLine(value, key);
    if (next !== null) handlers.onChange(next);
  };

  const handleNav = (key: string) => {
    const action = keymap(key);
    if (!action) return;
    const s = uiRef.current;
    const { treeRow, highlighted, rows, treeIndex, expanded, scope, selected } = derive(s, config);
    if (s.message) update({ message: null });
    switch (action) {
      case "down": return moveCursor(1);
      case "up": return moveCursor(-1);
      case "top": return moveCursor("top");
      case "bottom": return moveCursor("bottom");
      case "select":
        if (s.view === "sessions") return selectInSessions();
        return treeRow && (treeRow.node.kind === "group" ? toggleFold(treeRow.node.id) : switchTo(treeRow.node.session.name));
      case "search": return update({ mode: { kind: "search" } });
      case "sort": {
        if (s.view !== "sessions") return;
        const order = config.sessions.sortOrder;
        return update({ sortKey: order[(order.indexOf(s.sortKey) + 1) % order.length]! });
      }
      case "toggleView": return showView(nextView(s.view));
      case "sessionsView":
      case "contextsView": { const view = viewForAction(config, action); if (view) showView(view); return; }
      case "collapse":
        if (s.view === "sessions" || !treeRow) return;
        if (treeRow.node.kind === "group" && expanded.has(treeRow.node.id) && !filtering(s)) return toggleFold(treeRow.node.id);
        if (treeRow.parent) updateTree({ cursorId: treeRow.parent });
        return;
      case "expand": if (s.view !== "sessions" && treeRow?.node.kind === "group") toggleFold(treeRow.node.id); return;
      case "narrow": {
        const path = treeRow?.node.kind === "group" ? treeRow.node.path : treeRow?.node.session.group;
        return moveScope(path?.length ? path : null, (d) => d.rows[0]?.node.id);
      }
      case "widen": return moveScope(scope.length ? scope.slice(0, -1) : null, () => groupId(scope));
      case "resetScope": return moveScope(scope.length ? [] : null, () => groupId([scope[0]!]));
      case "togglePreview": { const preview = !s.preview; update({ preview }); return persist({ preview }); }
      case "previewDown": if (s.preview) previewRef.current?.scrollBy(config.preview.scrollLines); return;
      case "previewUp": if (s.preview) previewRef.current?.scrollBy(-config.preview.scrollLines); return;
      case "kill": {
        if (!highlighted) return;
        const then = s.view !== "sessions" ? (rows[treeIndex + 1] ?? rows[treeIndex - 1])?.node.id : undefined;
        return update({ mode: { kind: "choice", spec: { type: "confirmKill", target: highlighted.name, then } } });
      }
      case "rename":
        if (s.view === "contexts" && treeRow?.node.kind === "group") {
          return update({ mode: { kind: "choice", spec: { type: "editContext", path: treeRow.node.path } } });
        }
        if (highlighted) update({ mode: openPrompt({ type: "rename", target: highlighted.name }, highlighted.name) });
        return;
      case "toggleSelection":
        if (s.view === "contexts" && treeRow?.node.kind === "session") update({ selection: toggleSelection(s.selection, treeRow.node.session.id) });
        return;
      case "move": {
        if (s.view !== "contexts") return;
        const open = (subject: Subject) => {
          const mode: DestinationMode = { kind: "destination", subject, cursorId: "", query: "", searching: false, busy: false };
          update({ mode: { ...mode, cursorId: startRow(derive({ ...s, mode }, config).destinations, subjectContext(mode, s.data)) } });
        };
        const last = selected.at(-1);
        if (last) return open({ kind: "sessions", sessions: selected.map(({ id, name }) => ({ id, name })), shown: last.name, selection: true });
        if (!treeRow) return;
        if (treeRow.node.kind === "group") return open({ kind: "context", path: treeRow.node.path, shown: treeRow.node.title ?? treeRow.node.path.at(-1)! });
        const { id, name } = treeRow.node.session;
        return open({ kind: "sessions", sessions: [{ id, name }], shown: name, selection: false });
      }
      case "newContext": {
        if (s.view !== "contexts") return;
        const last = selected.at(-1);
        if (last) return update({ mode: openPrompt({ type: "newContextKey", ids: selected.map((x) => x.id), place: last.context }) });
        if (treeRow?.node.kind === "session") update({ mode: openPrompt({ type: "newContextKey", ids: [treeRow.node.session.id], place: treeRow.node.session.group }) });
        return;
      }
      case "newSession": {
        const target = s.view === "sessions" ? highlighted : sessionAt(treeRow);
        return update({ mode: openPrompt({ type: "newSession", directory: startDirectory(config.newSession, target) }, s.view === "sessions" ? s.query : "") });
      }
      case "quit": return onExit(null);
      case "back": return selected.length ? update({ selection: [] }) : s.query ? typeQuery("") : onExit(null);
      case "help": return update({ mode: { kind: "help" } });
    }
  };

  const handleHelp = (key: string) => {
    const { keys } = config;
    if (keys.help.includes(key) || key === "escape") return update({ mode: { kind: "nav" } });
    if (keys.quit.includes(key)) return onExit(null);
    if (keys.down.includes(key) || keys.previewDown.includes(key)) return helpRef.current?.scrollBy(1);
    if (keys.up.includes(key) || keys.previewUp.includes(key)) return helpRef.current?.scrollBy(-1);
  };

  const handleSearch = (key: string) => {
    if (views.length > 1 && config.keys.toggleView.includes(key)) return showView(nextView(uiRef.current.view), { mode: { kind: "nav" } });
    const viewAction = isPrintable(key) ? undefined : Object.values(VIEW_ACTIONS).find((a) => config.keys[a].includes(key));
    const view = viewAction && viewForAction(config, viewAction);
    if (view) return showView(view, { mode: { kind: "nav" } });
    handleSearchInput(key, uiRef.current.query, {
      onEscape: () => update({ mode: { kind: "nav" } }),
      onReturn: () => {
        if (uiRef.current.view === "sessions") return selectInSessions();
        const { treeRow } = derive(uiRef.current, config);
        if (treeRow?.node.kind === "session") switchTo(treeRow.node.session.name);
      },
      onMove: moveCursor,
      onChange: typeQuery,
    });
  };

  const filterStep = (mode: DestinationMode, query: string) => {
    const s = uiRef.current;
    const next = { ...mode, query };
    const { destinations, firstDestination } = derive({ ...s, mode: next }, config);
    update({ mode: { ...next, cursorId: firstDestination ?? startRow(destinations, subjectContext(mode, s.data)) } });
  };

  const moveSubject = async (mode: DestinationMode, destination: readonly string[], options = { replaceArchived: false }) => {
    const { subject } = mode;
    const scopeBefore = derive(uiRef.current, config).scope;
    update({ mode: { ...mode, busy: true } });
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
      return update({ ...(await reread()), mode: { kind: "nav" }, message: errorMessage(e) });
    }
    const read = await reread();
    const after = subject.kind === "context"
      ? afterContextMove(uiRef.current.tree, subject.path, [...destination, subject.path.at(-1)!])
      : afterMove(uiRef.current.tree, destination, shown);
    update({ ...read, mode: { kind: "nav" }, query: "", selection: [], tree: after });
    if ((subject.kind === "context" && !leavesScope(subject.path, scopeBefore)) || leavesScope(derive(uiRef.current, config).scope, destination)) resetScope();
  };

  const handleDestination = (mode: DestinationMode, key: string) => {
    if (mode.busy) return;
    const action = mode.searching ? null : keymap(key);
    if (!mode.searching && !action) return;
    const s = uiRef.current;
    if (s.message) update({ message: null });
    const derived = derive(s, config);
    const rows = derived.destinations;
    const at = destinationIndex(derived, mode, s.data);
    const moveTo = (index: number) => { const row = rows[clampIndex(index, rows.length)]; if (row) update({ mode: { ...mode, cursorId: row.id } }); };
    const moveToRow = () => {
      const row = rows[at];
      if (!row || row.meets === "shown") return;
      if (mode.subject.kind === "context" && pathEq(row.path, mode.subject.path.slice(0, -1))) return update({ mode: { kind: "nav" } });
      void moveSubject(mode, row.path, { replaceArchived: row.meets === "archived" });
    };
    if (mode.searching) {
      return handleSearchInput(key, mode.query, {
        onEscape: () => update({ mode: { ...mode, searching: false } }),
        onReturn: moveToRow,
        onMove: (delta) => moveTo(at + delta),
        onChange: (q) => { if (q !== mode.query) filterStep(mode, q); },
      });
    }
    if (action === "down") return moveTo(at + 1);
    if (action === "up") return moveTo(at - 1);
    if (action === "top") return moveTo(0);
    if (action === "bottom") return moveTo(rows.length - 1);
    if (action === "select") return moveToRow();
    if (action === "search") return update({ mode: { ...mode, searching: true } });
    if (action === "back") return mode.query ? filterStep(mode, "") : update({ mode: { kind: "nav" } });
    if (action === "quit") return onExit(null);
  };

  const handleChoice = (mode: ChoiceMode, key: string) => {
    if (mode.spec.type === "confirmKill") {
      const { target, then } = mode.spec;
      update({ mode: { kind: "nav" } });
      if (!config.keys.confirm.includes(key)) return;
      if (then) updateTree({ cursorId: then });
      return void run(() => ops.kill(target));
    }
    if (uiRef.current.message) update({ message: null });
    if (key === "escape" || key === "ctrl+c") return update({ mode: { kind: "nav" } });
    const { path } = mode.spec;
    if (key === "k") return update({ mode: openPrompt({ type: "contextKey", path }, path.at(-1)!) });
    if (key === "t") {
      const current = uiRef.current.data.titles.get(path.join("/")) ?? null;
      return update({ mode: openPrompt({ type: "contextTitle", path, current }, current ?? "") });
    }
  };

  const parseValidKey = (value: string) => {
    if (value.trim() === "") return null;
    const line = derive(uiRef.current, config).keyLine;
    if (line.kind === "invalid" || line.kind === "taken") return null;
    const parsed = parseContextKey(value);
    return "problem" in parsed ? null : { contextKey: parsed.contextKey, replaces: line.kind === "replaces" };
  };

  const submitPrompt = async (mode: PromptMode) => {
    const { spec } = mode;
    switch (spec.type) {
      case "rename": {
        const to = tmux.sanitizeName(mode.value);
        update({ mode: { kind: "nav" } });
        if (!to || to === spec.target) return;
        update({ tree: renameInTree(uiRef.current.tree, spec.target, to) });
        return void run(() => ops.rename(spec.target, to));
      }
      case "newSession": {
        const name = mode.value.trim();
        if (!name) return;
        const problem = nameProblem(name, uiRef.current.data.sessions.map((s) => s.name));
        if (problem) return update({ mode: { ...mode, error: problem } });
        update({ mode: { ...mode, busy: true } });
        try { await ops.create(name, spec.directory); }
        catch (e) { return update({ mode: { ...mode, busy: false, error: createFailure(e, name) } }); }
        if (config.newSession.switch) return onExit({ type: "switch", name });
        update({ mode: { kind: "nav" }, message: null });
        update(await reread());
        const s = uiRef.current;
        const sessionsCursor = Math.max(derive({ ...s, query: "" }, config).matches.findIndex((m) => m.session.name === name), 0);
        return update({ query: "", sessionsCursor, tree: { ...s.tree, cursorId: sessionId(name) } });
      }
      case "contextTitle": {
        const parsed = parseTitle(mode.value);
        if ("problem" in parsed) return update({ mode: { ...mode, error: parsed.problem } });
        if (parsed.title === spec.current) return update({ mode: { kind: "nav" } });
        update({ mode: { ...mode, busy: true } });
        let failure: string | null = null;
        try { await edit.title(spec.path, parsed.title); } catch (e) { failure = errorMessage(e); }
        const read = await reread();
        return failure !== null ? update({ ...read, mode: { kind: "nav" }, message: failure }) : afterEdit(read, spec.path);
      }
      case "contextKey": {
        const valid = parseValidKey(mode.value);
        if (!valid) return;
        const from = spec.path;
        if (valid.contextKey === from.at(-1)) return update({ mode: { kind: "nav" } });
        update({ mode: { ...mode, busy: true } });
        const to = [...from.slice(0, -1), valid.contextKey];
        let refusal: StoreRefusal | null;
        try { refusal = valid.replaces ? await edit.rename(from, valid.contextKey, { replaceArchived: true }) : await edit.rename(from, valid.contextKey); }
        catch (e) { return update({ ...(await reread()), mode: { kind: "nav" }, message: errorMessage(e) }); }
        if (refusal?.refused === "taken" || refusal?.refused === "taken-archived") {
          return handleTakenRefusal(mode, `"${formatPath(to)}" already exists`, refusal.refused === "taken-archived");
        }
        if (refusal) return update({ ...(await reread()), mode: { kind: "nav" }, message: refusal.message });
        const read = await reread();
        const { tree, scope } = uiRef.current;
        const followed = renamedPath(scope, from, to);
        afterEdit(read, to, { tree: renameContextInTree(tree, from, to), scope: followed });
        if (followed !== scope) persist({ scope: followed });
        return;
      }
      case "newContextKey": {
        const valid = parseValidKey(mode.value);
        if (valid) update({ mode: openPrompt({ type: "newContextTitle", ids: spec.ids, place: spec.place, contextKey: valid.contextKey, replaceArchived: valid.replaces }) });
        return;
      }
      case "newContextTitle": {
        const parsed = parseTitle(mode.value);
        if ("problem" in parsed) return update({ mode: { ...mode, error: parsed.problem } });
        update({ mode: { ...mode, busy: true } });
        const before = await reread();
        if (!before.data) return update({ ...before, mode: { kind: "nav" } });
        const sessions = selectedOf(spec.ids, before.data.sessions).map(({ id, name }) => ({ id, name }));
        const last = sessions.at(-1);
        if (!last) return update({ ...before, mode: { kind: "nav" } });
        const path = [...spec.place, spec.contextKey];
        const back = openPrompt({ type: "newContextKey", ids: spec.ids, place: spec.place }, spec.contextKey);
        let refusal: StoreRefusal | null;
        try { refusal = await createInStore(sessions, path, parsed.title, { replaceArchived: spec.replaceArchived }); }
        catch (e) { return update({ ...(await reread()), mode: { ...back, error: errorMessage(e) } }); }
        if (refusal) return handleTakenRefusal(back, `"${formatPath(path)}" already exists`, Boolean(refusal.archived));
        const read = await reread();
        update({ ...read, mode: { kind: "nav" }, query: "", selection: [], tree: afterMove(uiRef.current.tree, path, last.name) });
        if (leavesScope(derive(uiRef.current, config).scope, path)) resetScope();
      }
    }
  };

  const handlePrompt = (mode: PromptMode, key: string) => {
    if (mode.busy) return;
    if (mode.spec.type !== "rename" && mode.spec.type !== "newSession" && uiRef.current.message) update({ message: null });
    if (key === "escape" || key === "ctrl+c") return update({ mode: { kind: "nav" } });
    if (key === "return") return void submitPrompt(mode);
    const value = editLine(mode.value, key);
    if (value !== null) update({ mode: { ...mode, value, error: null } });
  };

  const handleKey = (key: string) => {
    const { mode } = uiRef.current;
    if (mode.kind === "nav") return handleNav(key);
    if (mode.kind === "search") return handleSearch(key);
    if (mode.kind === "help") return handleHelp(key);
    if (mode.kind === "prompt") return handlePrompt(mode, key);
    if (mode.kind === "choice") return handleChoice(mode, key);
    return handleDestination(mode, key);
  };

  const handlePaste = (text: string) => {
    const { mode, query } = uiRef.current;
    if (mode.kind === "search") typeQuery(query + text);
    else if (mode.kind === "prompt" && !mode.busy) update({ mode: { ...mode, value: mode.value + text, error: null } });
    else if (mode.kind === "destination" && mode.searching && !mode.busy && text) filterStep(mode, mode.query + text);
  };

  return { handleKey, handlePaste, nextView };
}
