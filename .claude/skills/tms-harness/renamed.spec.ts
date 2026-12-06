// The thread tools moved here from a mod of their own and a script under
// .claude/harness/scripts, and later lost their command line and took the
// names thread_<verb>. Nothing may name the old mod, its script, the
// command line or the old tool names any more. The names are built from
// parts so that this file does not name them itself.
import { expect, test } from "bun:test";

const PREFIX = "mcp__tms-" + "harness__";
const OLD_NAMES = [
  "review" + "-threads",
  "scripts/" + "threads.ts",
  "tms-harness/" + "harness.ts",
  ...["list", "open", "reply", "resolve"].map((verb) => PREFIX + verb + "`"),
  ...["list", "open", "reply", "resolve"].map((verb) => PREFIX + verb + ","),
  ...["list", "open", "reply", "resolve"].map((verb) => PREFIX + verb + ")"),
];
const ROOT = new URL("../../..", import.meta.url).pathname;

test("nothing names the old mod, its script, the command line or the old tool names", async () => {
  const args = OLD_NAMES.flatMap((name) => ["-e", name]);
  const out = await Bun.$`git grep -n -F ${args}`.cwd(ROOT).quiet().nothrow();
  // git grep exits 1 when nothing matches.
  expect(out.exitCode === 0 || out.exitCode === 1).toBe(true);
  const files = [...new Set(out.stdout.toString().split("\n").filter(Boolean).map((l) => l.split(":")[0]))];
  expect(files).toEqual([]);
});
