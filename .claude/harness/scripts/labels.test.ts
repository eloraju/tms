import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "labels.ts");
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/**
 * Runs the labels script with a stand-in `gh` first on PATH. The stand-in answers `label list`
 * with `labels`, answers every other call with success, and logs every call.
 */
async function runLabels(labels: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "labels-"));
  dirs.push(dir);
  writeFileSync(join(dir, "labels.json"), JSON.stringify(labels.map((name) => ({ name }))));
  writeFileSync(
    join(dir, "gh"),
    [
      "#!/bin/sh",
      `printf '%s\\n' "$*" >> '${dir}/gh.log'`,
      `case "$1 $2" in`,
      `  "label list") cat '${dir}/labels.json' ;;`,
      `esac`,
    ].join("\n"),
  );
  chmodSync(join(dir, "gh"), 0o755);
  const proc = Bun.spawn([process.execPath, SCRIPT], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
    stdout: "pipe",
    stderr: "pipe",
  });
  const exitCode = await proc.exited;
  const log = join(dir, "gh.log");
  const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  return { exitCode, stderr: await new Response(proc.stderr).text(), calls };
}

const HARNESS = ["saga", "arc", "chapter", "scene", "adr", "change-request", "ready-for-development"];

describe("the labels script", () => {
  test("deletes the retired label draft-plan when gh lists it", async () => {
    // Given a gh that lists draft-plan among the labels
    const ran = await runLabels([...HARNESS, "draft-plan"]);

    // When the labels script runs
    expect(ran).toMatchObject({ exitCode: 0, stderr: "" });

    // Then it deletes draft-plan with gh label delete
    expect(ran.calls).toContain("label delete draft-plan --yes");
    // And it creates ready-for-development with the new description
    expect(ran.calls).toContain(
      "label create ready-for-development --color 0e8a16 --description A chapter whose plan is complete; it can be built --force",
    );
    // And it never creates the retired label again
    expect(ran.calls.filter((c) => c.includes("draft-plan"))).toEqual(["label delete draft-plan --yes"]);
  });

  test("leaves alone a retired label that is already gone", async () => {
    // Given a gh whose label list has no draft-plan
    const ran = await runLabels(HARNESS);

    // When the labels script runs
    // Then it calls no gh label delete and exits 0
    expect(ran.exitCode).toBe(0);
    expect(ran.calls.filter((c) => c.startsWith("label delete"))).toEqual([]);
  });
});
