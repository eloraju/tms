// The chapter scenario "A push that is checked", end to end: the stack_push
// tool's handler, answered as the mod answers it, in a real repository with
// a bare origin. A fake gh script answers
// `stack view --json` with FAKE_STACK_VIEW, and for `stack push` pushes only
// the branches named in FAKE_PUSHES and reports success, as a push that
// missed a branch did.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "../shared.ts";
import { stackTools } from "./index.ts";
import { realGit, scratch, scriptGh, stackOf, viewJson, type Scratch } from "./scratch.ts";

const FAKE_GH = `#!/usr/bin/env bun
const args = process.argv.slice(2).join(" ");
const log = Bun.file(process.env.FAKE_GH_LOG);
await Bun.write(log, ((await log.exists()) ? await log.text() : "") + args + "\\n");
if (args === "stack view --json") {
  const view = process.env.FAKE_STACK_VIEW ?? "";
  if (view === "") { console.error("current branch is not part of a stack"); process.exit(2); }
  console.log(view);
} else if (args === "stack push") {
  for (const b of (process.env.FAKE_PUSHES ?? "").split(" ").filter(Boolean)) {
    await Bun.$\`git push -q --force origin \${b}\`.quiet();
  }
} else {
  console.error("unexpected gh " + args); process.exit(3);
}
`;

let bin: string;
let s: Scratch;

beforeAll(async () => {
  bin = mkdtempSync(join(tmpdir(), "push-gh-"));
  await Bun.write(join(bin, "gh"), FAKE_GH);
  chmodSync(join(bin, "gh"), 0o755);
});
afterAll(() => rmSync(bin, { recursive: true, force: true }));
afterEach(() => s?.remove());

const tool = stackTools.find((t) => t.name === "stack_push")!;
const log = () => join(bin, "calls.log");

/** Answers the tool in the scratch repository, as the mod does. */
function call(view: string, pushes: string[]) {
  rmSync(log(), { force: true });
  const gh = scriptGh(join(bin, "gh"), s.dir, {
    FAKE_STACK_VIEW: view,
    FAKE_PUSHES: pushes.join(" "),
    FAKE_GH_LOG: log(),
  });
  return serve(tool, { gh, git: realGit(s.dir) }, {});
}

const pushes = async () => ((await Bun.file(log()).exists()) ? await Bun.file(log()).text() : "").split("\n").filter((l) => l === "stack push");

/** A stack of a and b on main, each one commit ahead of its remote. */
async function ahead() {
  s = await scratch();
  await stackOf(s, "a", "b");
  // origin's a is one commit behind; b gets one commit on top.
  await s.sh("push", "-q", "--force", "origin", "main:refs/heads/a");
  await s.commit("b, ahead");
}

describe("stack_push, through its handler", () => {
  test("a push that is checked: both branches ahead, both pushed, both listed as pushed", async () => {
    await ahead();

    const out = await call(viewJson("main", ["a", "b"]), ["a", "b"]);

    if (!("result" in out)) throw new Error(out.deny);
    const answer = JSON.parse(out.result);
    expect(answer.checked).toBe("every branch is pushed");
    expect(answer.branches.map((b: { branch: string; pushed: boolean }) => [b.branch, b.pushed])).toEqual([
      ["a", true],
      ["b", true],
    ]);
    for (const b of answer.branches) {
      expect(b.local).toBe(await s.sh("rev-parse", b.branch));
      expect(b.remote).toBe(b.local);
    }
    expect(await pushes()).toEqual(["stack push"]);
  });

  test("a push that missed the top branch is refused, naming it, with the stack status", async () => {
    await ahead();

    const out = await call(viewJson("main", ["a", "b"]), ["a"]);

    if (!("deny" in out)) throw new Error(out.result);
    expect(out.deny).toStartWith("stack_push: b is not pushed (b is ahead of origin), though gh stack push reported success");
    expect(out.deny).toContain("call stack_push again");
    expect(out.deny).toContain('"branch": "b"');
  });

  test("no stack yet: it is refused saying so, and gh stack push is never run", async () => {
    s = await scratch();

    const out = await call("", []);

    expect(out).toEqual({
      deny:
        "stack_push: no stack yet: there is no stack to push, so nothing was pushed; call stack_push from a branch of the stack",
    });
    expect(await pushes()).toEqual([]);
  });
});

test("the tool takes no input and says what to do before a retry", () => {
  expect(tool.inputSchema).toEqual({ type: "object", properties: {}, additionalProperties: false });
  expect(tool.beforeRetry).toBeDefined();
});
