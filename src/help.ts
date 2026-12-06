import { hotkeysFor, SEARCH_KEYS, VIEW_ACTIONS, viewForAction, type Action, type Config } from "./config";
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
  select: "switch to session, or fold a group",
  search: "search (list and contexts views)",
  sort: "cycle sort order",
  toggleView: "cycle views",
  listView: "list view",
  treeView: "tree view",
  groupsView: "groups view",
  contextsView: "contexts view",
  collapse: "fold a group, or go to its parent",
  expand: "unfold a group",
  previewDown: "scroll preview down",
  previewUp: "scroll preview up",
  kill: "kill session",
  confirm: "confirm a kill (any other key cancels)",
  rename: "rename session",
  newSession: "new session",
  quit: "quit",
  back: "clear the search, or quit",
  help: "toggle this help",
};

/** Actions in display order; those in no group aren't shown. */
const GROUPS: [string, Action[]][] = [
  ["navigation", ["down", "up", "top", "bottom"]],
  ["views", ["toggleView", "listView", "treeView", "groupsView", "contextsView", "sort", "search", "collapse", "expand"]],
  ["preview", ["previewDown", "previewUp"]],
  ["session", ["select", "newSession", "rename", "kill", "confirm"]],
  ["general", ["help", "back", "quit"]],
];

/**
 * The bindings in effect, grouped for the help overlay. Unbound actions are left out, and the
 * search-mode keys, which can't be rebound, make up the last section.
 */
export function helpSections(config: Config): HelpSection[] {
  // Keys going straight to a view out of the cycle do nothing, so they aren't shown.
  const offCycle = (action: Action) =>
    (Object.values(VIEW_ACTIONS) as Action[]).includes(action) && !viewForAction(config, action);
  const entry = (action: Action, keys = config.keys[action]): HelpEntry[] =>
    keys.length && !offCycle(action) ? [{ keys: keys.map(keyLabel), label: LABELS[action] }] : [];
  const sections = GROUPS.map(([title, actions]) => ({ title, entries: actions.flatMap((a) => entry(a)) }));

  const jumpKeys = hotkeysFor(config);
  if (jumpKeys.length) {
    // One compact string: the pool is long, and shown as `(k)` before each session anyway.
    sections.find((s) => s.title === "session")!.entries.push({ keys: [jumpKeys.join("")], label: "jump to the session marked (key)" });
  }

  sections.push({
    title: "while searching",
    entries: [
      { keys: ["enter"], label: "switch to the match; in the list, create a session named after a query with none" },
      { keys: SEARCH_KEYS.down.map(keyLabel), label: "move down" },
      { keys: SEARCH_KEYS.up.map(keyLabel), label: "move up" },
      ...entry("toggleView").map((e) => ({ ...e, label: "leave the input and cycle views" })),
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
