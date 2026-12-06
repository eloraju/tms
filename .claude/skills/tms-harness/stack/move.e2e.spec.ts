// The chapter scenarios "Moving a stack onto the branch its base merged
// into" and "A move that would change a branch is refused", end to end: the
// stack_move tool's handler, answered as the mod answers it, in a real
// repository with a bare origin. A fake gh script plays
// GitHub and gh stack for a stack of x and y on feat/a, keeping its state
// in a file: the stack is tracked until unstacked and again after init, a
// PR's base cannot change while the stack is on GitHub, and feat/a has a
// merged PR into main unless FAKE_MERGED is "no".
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve, type Input } from "../shared.ts";
import { stackTools } from "./index.ts";
import { realGit, scratch, scriptGh, type Scratch } from "./scratch.ts";

const FAKE_GH = `#!/usr/bin/env bun
const args = process.argv.slice(2).join(" ");
const log = Bun.file(process.env.FAKE_GH_LOG);
await Bun.write(log, ((await log.exists()) ? await log.text() : "") + args + "\\n");
const file = Bun.file(process.env.FAKE_GH_STATE);
const state = (await file.exists())
  ? await file.json()
  : { tracked: true, onGitHub: true, trunk: "feat/a", prBase: { 11: "feat/a", 12: "x" } };
const save = () => Bun.write(file, JSON.stringify(state));
let m;
if (args === "stack view --json") {
  if (!state.tracked) { console.error('current branch "y" is not part of a stack'); process.exit(2); }
  console.log(JSON.stringify({ trunk: state.trunk, branches: [
    { name: "x", pr: { number: 11 } }, { name: "y", pr: { number: 12 } },
  ] }));
} else if (args === "pr list --head feat/a --base main --state merged --json number,headRefOid") {
  console.log(process.env.FAKE_MERGED === "no" ? "[]" : '[{"number":9}]');
} else if (args === "stack unstack") {
  state.tracked = false; state.onGitHub = false; await save();
} else if (args === "stack init --base main x y") {
  state.tracked = true; state.trunk = "main"; await save();
} else if ((m = args.match(/^pr view (\\d+) --json baseRefName --jq \\.baseRefName$/))) {
  console.log(state.prBase[m[1]]);
} else if ((m = args.match(/^pr edit (\\d+) --base (\\S+)$/))) {
  if (state.onGitHub) { console.error("Cannot change the base branch because the pull request is part of a stack."); process.exit(1); }
  state.prBase[m[1]] = m[2]; await save();
} else if (args === "stack link --base main x y") {
  state.onGitHub = true; await save();
} else if (args === "stack submit --auto") {
} else {
  console.error("unexpected gh " + args); process.exit(3);
}
`;

let bin: string;
let s: Scratch;

beforeAll(async () => {
  bin = mkdtempSync(join(tmpdir(), "move-gh-"));
  await Bun.write(join(bin, "gh"), FAKE_GH);
  chmodSync(join(bin, "gh"), 0o755);
});
afterAll(() => rmSync(bin, { recursive: true, force: true }));
afterEach(() => s?.remove());

const tool = stackTools.find((t) => t.name === "stack_move")!;
const log = () => join(bin, "calls.log");

/** Answers the tool in the scratch repository, as the mod does. */
function call(input: Input, merged = true) {
  rmSync(log(), { force: true });
  rmSync(join(bin, "state.json"), { force: true });
  const gh = scriptGh(join(bin, "gh"), s.dir, {
    FAKE_GH_LOG: log(),
    FAKE_GH_STATE: join(bin, "state.json"),
    FAKE_MERGED: merged ? "yes" : "no",
  });
  return serve(tool, { gh, git: realGit(s.dir) }, input);
}

/** The refusal of a call that must be refused. */
async function refused(input: Input, merged = true): Promise<string> {
  const out = await call(input, merged);
  if (!("deny" in out)) throw new Error(`answered: ${out.result}`);
  return out.deny;
}

/** The calls that change something or ask GitHub, without the reads of the stack and the PRs' bases. */
const actions = async () =>
  (await Bun.file(log()).text())
    .split("\n")
    .filter((l) => l !== "" && l !== "stack view --json" && !l.startsWith("pr view"));

async function commitFile(file: string, text: string, what = file) {
  await Bun.write(join(s.dir, file), text);
  await s.sh("add", file);
  await s.sh("commit", "-q", "-m", what);
}

/** x and y on feat/a, pushed; feat/a merged into main by squash. Ends on y. */
async function mergedBase() {
  s = await scratch();
  await s.sh("checkout", "-q", "-b", "feat/a", "main");
  await commitFile("a.txt", "a\n");
  await s.sh("checkout", "-q", "-b", "x");
  await commitFile("x.txt", "x\n");
  await s.sh("checkout", "-q", "-b", "y");
  await commitFile("y.txt", "y\n");
  await s.sh("push", "-q", "origin", "feat/a", "x", "y");
  await s.sh("checkout", "-q", "main");
  await s.sh("merge", "-q", "--squash", "feat/a");
  await s.sh("commit", "-q", "-m", "feat/a, squashed");
  await s.sh("push", "-q", "origin", "main");
  await s.sh("checkout", "-q", "y");
}

/** Every branch's local head and its head on origin. */
const heads = async () => {
  const out: Record<string, string> = {};
  for (const b of ["x", "y"]) {
    out[b] = await s.sh("rev-parse", b);
    out[`origin/${b}`] = (await s.sh("ls-remote", "origin", `refs/heads/${b}`)).split("\t")[0]!;
  }
  return out;
};

describe("stack_move, through its handler", () => {
  test("moving a stack onto the branch its base merged into", async () => {
    await mergedBase();
    const before = { x: await s.sh("diff", "feat/a", "x"), y: await s.sh("diff", "x", "y") };

    const out = await call({ base: "main" });

    if (!("result" in out)) throw new Error(out.deny);
    const answer = JSON.parse(out.result);
    expect(answer.base).toBe("main");
    expect(answer.prs).toEqual([
      { branch: "x", pr: 11, base: "main" },
      { branch: "y", pr: 12, base: "x" },
    ]);
    expect(answer.branches.map((b: { branch: string; parent: string; needsRestack: boolean; pushed: boolean }) =>
      [b.branch, b.parent, b.needsRestack, b.pushed])).toEqual([
      ["x", "origin/main", false, true],
      ["y", "x", false, true],
    ]);
    const after = await heads();
    expect(after["origin/x"]).toBe(after.x!);
    expect(after["origin/y"]).toBe(after.y!);
    expect(await s.sh("rev-parse", "x^")).toBe(await s.sh("rev-parse", "origin/main"));
    expect({ x: await s.sh("diff", "origin/main", "x"), y: await s.sh("diff", "x", "y") }).toEqual(before);
    expect(await actions()).toEqual([
      "pr list --head feat/a --base main --state merged --json number,headRefOid",
      "stack unstack",
      "stack init --base main x y",
      "pr edit 11 --base main",
      "stack link --base main x y",
      "stack submit --auto",
    ]);
  });

  test("a move that would change a branch is refused: x named, every branch as it was", async () => {
    await mergedBase();
    await s.sh("checkout", "-q", "main");
    await commitFile("x.txt", "something else\n", "main changes x.txt");
    await s.sh("push", "-q", "origin", "main");
    await s.sh("checkout", "-q", "y");
    const before = await heads();

    expect(await refused({ base: "main" })).toStartWith(
      "stack_move: x conflicts when rebased onto origin/main, so every branch is back at its old head and nothing was pushed",
    );
    expect(await heads()).toEqual(before);
    expect(await actions()).toEqual(["pr list --head feat/a --base main --state merged --json number,headRefOid"]);
  });

  test("a move that would leave a branch with other changes is refused: y named, every branch as it was", async () => {
    await mergedBase();
    // main already holds y's change, so the rebase would drop y's commit.
    await s.sh("checkout", "-q", "main");
    await commitFile("y.txt", "y\n", "y's change, on main already");
    await s.sh("push", "-q", "origin", "main");
    await s.sh("checkout", "-q", "y");
    const before = await heads();

    expect(await refused({ base: "main" })).toStartWith(
      "stack_move: y's changes against the branch below would differ after the move",
    );
    expect(await heads()).toEqual(before);
    expect(await actions()).toEqual(["pr list --head feat/a --base main --state merged --json number,headRefOid"]);
  });

  test("a base that has not merged is refused: it says so and what to do, nothing changes", async () => {
    await mergedBase();
    const before = await heads();

    expect(await refused({ base: "main" }, false)).toBe(
      "stack_move: feat/a has not merged into main: there is no merged PR from feat/a into main, so nothing was moved: " +
        "give base the branch feat/a merged into, or wait until its PR has merged",
    );
    expect(await heads()).toEqual(before);
    expect(await actions()).toEqual(["pr list --head feat/a --base main --state merged --json number,headRefOid"]);
  });

  test("an empty base is refused before anything runs", async () => {
    s = await scratch();
    expect(await refused({ base: " " })).toBe("stack_move: base is empty: give the branch the stack's base merged into");
    expect(await Bun.file(log()).exists()).toBe(false);
  });
});

test("the tool takes the new base as a string, and says what to do before a retry", () => {
  expect((tool.inputSchema.properties as any).base.type).toBe("string");
  expect(tool.inputSchema.required).toEqual(["base"]);
  expect(tool.beforeRetry).toBeDefined();
});
