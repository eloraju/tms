import { SEARCH_KEYS, VIEW_ACTIONS, viewForAction, type Action, type Config } from "./config";
import { isPrintable } from "./keys";

export interface HelpEntry {
  /** Already formatted for display, see `keyLabel`. Never empty. */
  keys: string[];
  label: string;
}

export interface HelpSection {
  title: string;
  entries: HelpEntry[];
}

/** How a key is shown in help: `enter`, `esc`, `^t`, `j`. */
export function keyLabel(key: string | undefined): string {
  if (!key) return "?";
  if (key.startsWith("ctrl+")) return `^${key.slice(5)}`;
  if (key.startsWith("meta+")) return `alt+${key.slice(5)}`;
  return ({ return: "enter", escape: "esc", " ": "space" } as Record<string, string>)[key] ?? key;
}

const LABELS: Record<Action, string> = {
  down: "move down",
  up: "move up",
  top: "first row",
  bottom: "last row",
  select: "switch to session, fold a heading, or move to the row of the destination step",
  search: "search",
  sort: "cycle the sort order of the sessions view",
  toggleView: "flip to the other view",
  sessionsView: "sessions view",
  contextsView: "contexts view",
  collapse: "fold a heading, or go to its parent",
  expand: "unfold a heading",
  narrow: "narrow the contexts view to the context under the cursor",
  widen: "widen the contexts view by one level",
  resetScope: "show all contexts",
  togglePreview: "show or hide the preview",
  previewDown: "scroll preview down",
  previewUp: "scroll preview up",
  kill: "kill session",
  confirm: "confirm a kill (any other key cancels)",
  rename: "rename a session, or a context from its heading",
  toggleSelection: "select the session, or take it out of the selection",
  move: "move the selected sessions, or the session or the context under the cursor",
  newContext: "create a context for the session, or for the selected sessions",
  newSession: "new session",
  quit: "quit",
  back: "clear the selection first, then the search, or quit; in the destination step, clear its filter or leave the step",
  help: "toggle this help",
};

/** The actions of the contexts view: the scope keys, selecting, the move and the create. They do nothing without that view. */
const CONTEXTS_VIEW_ACTIONS: Action[] = ["narrow", "widen", "resetScope", "toggleSelection", "move", "newContext"];

/** Actions in display order; those in no group aren't shown. */
const GROUPS: [string, Action[]][] = [
  ["navigation", ["down", "up", "top", "bottom"]],
  ["views", ["toggleView", "sessionsView", "contextsView", "sort", "search", "collapse", "expand", "narrow", "widen", "resetScope"]],
  ["preview", ["togglePreview", "previewDown", "previewUp"]],
  ["session", ["select", "newSession", "rename", "toggleSelection", "move", "newContext", "kill", "confirm"]],
  ["general", ["help", "back", "quit"]],
];

/**
 * The bindings in effect, grouped for the help overlay. Unbound actions are left out, and the
 * search-mode keys, which can't be rebound, make up the last section.
 */
export function helpSections(config: Config): HelpSection[] {
  // Keys going straight to a view not in `views` do nothing, so they aren't shown; nor is the view key with one
  // view, nor the sort key without the sessions view, nor the actions of the contexts view without it.
  const offCycle = (action: Action) =>
    ((Object.values(VIEW_ACTIONS) as Action[]).includes(action) && !viewForAction(config, action)) ||
    (action === "toggleView" && config.views.length < 2) ||
    // Sorting is the sessions view's alone; the scope, selecting, the move and the create are the contexts view's.
    (action === "sort" && !config.views.includes("sessions")) ||
    (CONTEXTS_VIEW_ACTIONS.includes(action) && !config.views.includes("contexts"));
  const entry = (action: Action, keys = config.keys[action]): HelpEntry[] =>
    keys.length && !offCycle(action) ? [{ keys: keys.map(keyLabel), label: LABELS[action] }] : [];
  const sections = GROUPS.map(([title, actions]) => ({ title, entries: actions.flatMap((a) => entry(a)) }));

  sections.push({
    title: "while searching",
    entries: [
      { keys: ["enter"], label: "switch to the match; in the sessions view, create a session named after a query with none" },
      { keys: SEARCH_KEYS.down.map(keyLabel), label: "move down" },
      { keys: SEARCH_KEYS.up.map(keyLabel), label: "move up" },
      ...entry("toggleView").map((e) => ({ ...e, label: "leave the input and flip to the other view" })),
      // Printed characters type into the query instead.
      ...Object.values(VIEW_ACTIONS).flatMap((action) =>
        entry(action, config.keys[action].filter((k) => !isPrintable(k))).map((e) => ({
          ...e,
          label: `leave the input for the ${e.label}`,
        })),
      ),
      { keys: ["esc"], label: "leave the input, keeping the filter" },
      { keys: ["^w", "^u"], label: "delete the last word, or everything" },
    ],
  });

  return sections.filter((s) => s.entries.length > 0);
}
