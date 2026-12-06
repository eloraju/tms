import type { Session } from "../src/tmux";

export const REPOS = "/home/u/repos";
const DEV_ENV = `${REPOS}/clients/atreides/atreides-development-environment`;
const NEXT = `${DEV_ENV}/projects/atreides-next`;
const DESIGN = `${DEV_ENV}/projects/atreides-design-system`;

/** Pane path and the main checkout git reports for it: client repos, worktrees and plain repos. */
export const PATHS: Record<string, { path: string; root: string | null }> = {
  "atreides-development-environment": { path: DEV_ENV, root: DEV_ENV },
  main: { path: NEXT, root: NEXT },
  "chore-0412-stillsuit-recycler-cleanup": { path: `${NEXT}-0412`, root: NEXT },
  "review-0388-crawl-floor-three-loot": { path: `${NEXT}-0388-review`, root: NEXT },
  "review-design-system-8-house-mars-sigils": { path: `${DESIGN}-8-review`, root: DESIGN },
  dotfiles: { path: `${REPOS}/dotfiles`, root: `${REPOS}/dotfiles` },
  "sun-eater-main": { path: `${REPOS}/sun-eater/howling-dark`, root: `${REPOS}/sun-eater/howling-dark` },
  scratch: { path: "/home/u/Downloads", root: null },
};

export function session(name: string, lastAttached: number, extra: Partial<Session> = {}): Session {
  return {
    id: `$${lastAttached}`,
    name,
    lastAttached,
    activity: lastAttached,
    path: PATHS[name]?.path ?? "/home/u",
    attached: false,
    agent: null,
    agents: [],
    meta: {},
    tmsId: "",
    ...extra,
  };
}
