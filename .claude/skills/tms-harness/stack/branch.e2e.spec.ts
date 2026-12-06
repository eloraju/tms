// The chapter scenarios "A later scene's branch" and "The first scene's
// branch", end to end: the stack_branch_create and stack_status tools' handlers,
// answered as the mod answers them, in a real repository with a bare
// origin. A fake gh script acts out what the real one does to
// the repository: `issue develop` creates the branch on origin and fetches
// it, and checks it out only with --checkout; `stack init` and `stack add`
// keep the stack in a file, and `stack add` creates the local branch at
// HEAD, as the real one did on a scratch stack.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve, type Input } from "../shared.ts";
import { stackTools } from "./index.ts";
import { realGit, scratch, scriptGh, stackOf, type Scratch } from "./scratch.ts";

const FAKE_GH = `#!/usr/bin/env bun
const args = process.argv.slice(2);
const dir = process.env.FAKE_GH_DIR;
const log = Bun.file(dir + "/calls.log");
await Bun.write(log, ((await log.exists()) ? await log.text() : "") + JSON.stringify(args) + "\\n");
const stackFile = dir + "/stack.json";
const linksFile = dir + "/links.json";
const read = async (f, empty) => ((await Bun.file(f).exists()) ? await Bun.file(f).json() : empty);
const git = async (...a) => {
  const out = await Bun.$\`git \${a}\`.quiet().nothrow();
  if (out.exitCode !== 0) { console.error(out.stderr.toString()); process.exit(1); }
  return out.stdout.toString().trim();
};
const flag = (name) => args[args.indexOf(name) + 1];
const key = args.slice(0, 2).join(" ");
if (key === "stack view") {
  const current = await git("branch", "--show-current");
  const s = await read(stackFile, null);
  if (!s || !s.branches.includes(current)) {
    console.error('current branch "' + current + '" is not part of a stack'); process.exit(2);
  }
  console.log(JSON.stringify({ trunk: s.trunk, currentBranch: current, branches: s.branches.map((name) => ({ name })) }));
} else if (key === "issue develop" && args[2] === "--list") {
  const links = await read(linksFile, {});
  for (const b of links[args[3]] ?? []) console.log(b + "\\thttps://github.test/tree/" + b);
} else if (key === "issue develop") {
  const name = flag("--name"), base = flag("--base");
  await git("push", "-q", "origin", "refs/remotes/origin/" + base + ":refs/heads/" + name);
  await git("fetch", "-q", "origin", "+refs/heads/" + name + ":refs/remotes/origin/" + name);
  if (args.includes("--checkout")) await git("checkout", "-q", "-b", name, "--track", "origin/" + name);
  const links = await read(linksFile, {});
  (links[args[2]] ??= []).push(name);
  await Bun.write(linksFile, JSON.stringify(links));
} else if (key === "stack init") {
  await Bun.write(stackFile, JSON.stringify({ trunk: flag("--base"), branches: [args[4]] }));
} else if (key === "stack add") {
  await git("checkout", "-q", "-b", args[2]);
  const s = await read(stackFile, null);
  s.branches.push(args[2]);
  await Bun.write(stackFile, JSON.stringify(s));
} else {
  console.error("unexpected gh " + args.join(" ")); process.exit(3);
}
`;

let bin: string;
let s: Scratch;
let state: string;

beforeAll(async () => {
  bin = mkdtempSync(join(tmpdir(), "branch-gh-"));
  await Bun.write(join(bin, "gh"), FAKE_GH);
  chmodSync(join(bin, "gh"), 0o755);
});
afterAll(() => rmSync(bin, { recursive: true, force: true }));
afterEach(() => {
  s?.remove();
  if (state) rmSync(state, { recursive: true, force: true });
});

const tool = (name: string) => stackTools.find((t) => t.name === name)!;

/** Answers the tool in the scratch repository, as the mod does. */
function call(name: string, input: Input = {}) {
  const gh = scriptGh(join(bin, "gh"), s.dir, { FAKE_GH_DIR: state });
  return serve(tool(name), { gh, git: realGit(s.dir) }, input);
}

/** The answer of a call that must be answered, parsed. */
async function answered(name: string, input: Input) {
  const out = await call(name, input);
  if (!("result" in out)) throw new Error(out.deny);
  return JSON.parse(out.result);
}

async function calls(): Promise<string[][]> {
  const text = await Bun.file(join(state, "calls.log")).text();
  return text.trim().split("\n").map((line) => JSON.parse(line));
}

describe("stack_branch_create, through its handler", () => {
  test("a later scene's branch: it goes on top of the stack, from its issue, and the tool says it is in the stack", async () => {
    s = await scratch();
    state = mkdtempSync(join(tmpdir(), "branch-state-"));
    await stackOf(s, "feat/10-first");
    await Bun.write(join(state, "stack.json"), JSON.stringify({ trunk: "main", branches: ["feat/10-first"] }));
    const top = await s.sh("rev-parse", "feat/10-first");

    const answer = await answered("stack_branch_create", { scene: 11, name: "feat/11-second" });

    expect(answer.placed).toBe("feat/11-second is in the stack");
    expect(answer.branches.map((b: { branch: string; parent: string; pushed: boolean }) => [b.branch, b.parent, b.pushed])).toEqual([
      ["feat/10-first", "origin/main", true],
      ["feat/11-second", "feat/10-first", true],
    ]);
    expect(await s.sh("branch", "--show-current")).toBe("feat/11-second");
    expect(await s.sh("rev-parse", "feat/11-second")).toBe(top);
    const made = await calls();
    expect(made.filter((c) => c[0] !== "stack" || c[1] !== "view")).toEqual([
      ["issue", "develop", "11", "--name", "feat/11-second", "--base", "feat/10-first"],
      ["stack", "add", "feat/11-second"],
      ["issue", "develop", "--list", "11"],
    ]);
  });

  test('the first scene\'s branch: stack status says "no stack yet", then the branch starts the stack on its base', async () => {
    s = await scratch();
    state = mkdtempSync(join(tmpdir(), "branch-state-"));

    expect(await call("stack_status")).toEqual({ result: "no stack yet" });

    const answer = await answered("stack_branch_create", { scene: 10, name: "feat/10-first", base: "main" });

    expect(answer.placed).toBe("feat/10-first is in the stack");
    expect(answer.base).toBe("main");
    expect(answer.branches.map((b: { branch: string; parent: string; pushed: boolean }) => [b.branch, b.parent, b.pushed])).toEqual([
      ["feat/10-first", "origin/main", true],
    ]);
    expect(await s.sh("branch", "--show-current")).toBe("feat/10-first");
    const made = await calls();
    expect(made.filter((c) => c[0] !== "stack" || c[1] !== "view")).toEqual([
      ["issue", "develop", "10", "--name", "feat/10-first", "--base", "main", "--checkout"],
      ["stack", "init", "--base", "main", "feat/10-first"],
      ["issue", "develop", "--list", "10"],
    ]);
  });

  test("a refusal says what was wrong and what to do next, and the input is checked", async () => {
    s = await scratch();
    state = mkdtempSync(join(tmpdir(), "branch-state-"));

    const noBase = await call("stack_branch_create", { scene: 10, name: "feat/10-first" });
    expect(noBase).toEqual({
      deny:
        "stack_branch_create: no stack yet: this scene starts the stack, so give base, from the `Base branch:` line " +
        "in the Approach of the chapter's first scene, and call stack_branch_create again",
    });

    const badScene = await call("stack_branch_create", { scene: "ten", name: "feat/10-first" });
    expect(badScene).toEqual({ deny: 'stack_branch_create: scene must be a whole number from 1 up, got "ten"' });

    const missing = await call("stack_branch_create", { scene: 10 });
    expect(missing).toEqual({ deny: "stack_branch_create: name must be a string that is not empty, got nothing" });
  });
});

test("the tool's schema takes the scene as a number, and it says what to do before a retry", () => {
  const t = tool("stack_branch_create");
  expect((t.inputSchema.properties as any).scene.type).toBe("integer");
  expect(t.inputSchema.required).toEqual(["scene", "name"]);
  expect(t.inputSchema.additionalProperties).toBe(false);
  expect(t.beforeRetry).toBeDefined();
});
