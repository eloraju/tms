// `bun test` skips folders that start with a dot, so it never finds the
// harness's own tests under .claude. This file finds them and imports them
// into the root test run, so a new harness test file needs no entry here.
//
// In the tms-harness mod only the commands' tests, *.spec.ts, are bun's.
// Its *.test.ts are the module's, run with `claude plugin test`.
import { expect, test } from "bun:test";
import { join } from "node:path";

const claude = join(import.meta.dir, "..", ".claude");
const found = (dir: string, pattern: string) =>
  [...new Bun.Glob(pattern).scanSync({ cwd: join(claude, dir), dot: true })].sort();

const scripts = found("harness/scripts", "**/*.test.ts");
const mod = found("skills/tms-harness", "**/*.spec.ts");

for (const file of scripts) await import(join(claude, "harness/scripts", file));
for (const file of mod) await import(join(claude, "skills/tms-harness", file));

test("the harness test files were found", () => {
  expect(scripts).toContain("chain.test.ts");
  expect(mod).toContain("threads/list.spec.ts");
});
