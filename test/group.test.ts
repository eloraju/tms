import { describe, expect, test } from "bun:test";
import { groupPath } from "../src/group";
import { PATHS, REPOS } from "./fixtures";

const opts = { reposRoot: REPOS, skipDirs: ["clients", "projects"] };
const group = (name: string) => groupPath(PATHS[name]!.path, PATHS[name]!.root, opts);

describe("groupPath", () => {
  test("drops skip dirs", () => {
    expect(group("atreides-development-environment")).toEqual(["atreides", "atreides-development-environment"]);
  });

  test("main checkout nests under its parent repo", () => {
    expect(group("main")).toEqual(["atreides", "atreides-development-environment", "atreides-next"]);
  });

  test("worktrees fold under their main checkout", () => {
    const next = ["atreides", "atreides-development-environment", "atreides-next"];
    expect(group("chore-0412-stillsuit-recycler-cleanup")).toEqual(next);
    expect(group("review-0388-crawl-floor-three-loot")).toEqual(next);
    expect(group("review-design-system-8-house-mars-sigils")).toEqual([
      "atreides",
      "atreides-development-environment",
      "atreides-design-system",
    ]);
  });

  test("uses the pane path, not the session name", () => {
    expect(group("sun-eater-main")).toEqual(["sun-eater", "howling-dark"]);
    expect(group("dotfiles")).toEqual(["dotfiles"]);
  });

  test("subdirectories of a repo fold into the repo", () => {
    expect(groupPath(`${REPOS}/dotfiles/shared/dot-bin`, `${REPOS}/dotfiles`, opts)).toEqual(["dotfiles"]);
  });

  test("non-git paths under the repos root keep their own path", () => {
    expect(groupPath(`${REPOS}/notes/2026`, null, opts)).toEqual(["notes", "2026"]);
  });

  test("anything outside the repos root goes under ~", () => {
    expect(group("scratch")).toEqual(["~"]);
    expect(groupPath("/home/u", null, opts)).toEqual(["~"]);
    expect(groupPath(REPOS, null, opts)).toEqual(["~"]);
    expect(groupPath("/home/u/repos-old/x", null, opts)).toEqual(["~"]);
  });
});
