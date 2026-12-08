import type { Session } from "../src/tmux";

const REPOS = "/home/u/repos";
const DEV_ENV = `${REPOS}/clients/atreides/atreides-development-environment`;
const NEXT = `${DEV_ENV}/projects/atreides-next`;
const DESIGN = `${DEV_ENV}/projects/atreides-design-system`;

/** Pane paths: client repos, worktrees and plain repos. */
const PATHS: Record<string, string> = {
  "atreides-development-environment": DEV_ENV,
  main: NEXT,
  "chore-0412-stillsuit-recycler-cleanup": `${NEXT}-0412`,
  "review-0388-crawl-floor-three-loot": `${NEXT}-0388-review`,
  "review-design-system-8-house-mars-sigils": `${DESIGN}-8-review`,
  dotfiles: `${REPOS}/dotfiles`,
  "sun-eater-main": `${REPOS}/sun-eater/howling-dark`,
  scratch: "/home/u/Downloads",
};

export function session(name: string, lastAttached: number, extra: Partial<Session> = {}): Session {
  return {
    id: `$${lastAttached}`,
    name,
    lastAttached,
    activity: lastAttached,
    path: PATHS[name] ?? "/home/u",
    attached: false,
    agent: null,
    agents: [],
    meta: {},
    tmsId: "",
    ...extra,
  };
}
