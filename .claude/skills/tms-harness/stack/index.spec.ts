// The stack group end to end: the stack_status tool's handler, answered as
// the mod answers it, in a real repository with a bare origin, with a fake
// gh script that answers `gh stack view --json`.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "../shared.ts";
import { stackTools } from "./index.ts";
import { realGit, scratch, scriptGh, stackOf, viewJson, type Scratch } from "./scratch.ts";

// Prints FAKE_STACK_VIEW for `gh stack view --json`, or fails as gh stack
// does on a branch in no stack when FAKE_STACK_VIEW is empty.
const FAKE_GH = `#!/usr/bin/env bun
const args = process.argv.slice(2).join(" ");
if (args !== "stack view --json") { console.error("unexpected gh " + args); process.exit(3); }
const view = process.env.FAKE_STACK_VIEW ?? "";
if (view === "") { console.error('current branch is not part of a stack'); process.exit(2); }
console.log(view);
`;

let bin: string;
let s: Scratch;

beforeAll(async () => {
  bin = mkdtempSync(join(tmpdir(), "stack-gh-"));
  await Bun.write(join(bin, "gh"), FAKE_GH);
  chmodSync(join(bin, "gh"), 0o755);
});
afterAll(() => rmSync(bin, { recursive: true, force: true }));
afterEach(() => s?.remove());

const tool = stackTools.find((t) => t.name === "stack_status")!;

/** Answers the tool in the scratch repository, as the mod does. */
function call(view = "") {
  return serve(tool, { gh: scriptGh(join(bin, "gh"), s.dir, { FAKE_STACK_VIEW: view }), git: realGit(s.dir) }, {});
}

describe("stack_status, through its handler", () => {
  test("a stack of three on a moved base, the top one commit ahead of its remote", async () => {
    s = await scratch();
    await stackOf(s, "a", "b", "c");
    await s.moveBase();
    await s.commit("c, not pushed");

    const out = await call(viewJson("main", ["a", "b", "c"]));

    if (!("result" in out)) throw new Error(out.deny);
    const state = JSON.parse(out.result);
    expect(state.base).toBe("main");
    expect(
      state.branches.map((b: { branch: string; parent: string; needsRestack: boolean; pushed: boolean }) => [
        b.branch,
        b.parent,
        b.needsRestack,
        b.pushed,
      ]),
    ).toEqual([
      ["a", "origin/main", true, true],
      ["b", "a", false, true],
      ["c", "b", false, false],
    ]);
    for (const b of state.branches) expect(b.local).toBe(await s.sh("rev-parse", b.branch));
  });

  test('a detached HEAD answers "no stack yet"', async () => {
    s = await scratch();
    await s.sh("checkout", "-q", "--detach");

    expect(await call()).toEqual({ result: "no stack yet" });
  });
});

test("the tool takes no input, and is a read", () => {
  expect(tool.inputSchema).toEqual({ type: "object", properties: {}, additionalProperties: false });
  expect(tool.beforeRetry).toBeUndefined();
});
