#!/usr/bin/env bun
// Bring the repository's labels to the state the harness expects.
// Safe to run again: bun .claude/harness/scripts/labels.ts
//
// The levels were once called epic, feature and task. Where a label still
// has its old name it is renamed, so the issues carrying it keep it.
// Otherwise the label is created, or updated if it already exists. A retired
// label that still exists is deleted, which also takes it off every issue.

type Label = { name: string; color: string; description: string; was?: string };

const labels: Label[] = [
  { name: "saga", color: "b60205", description: "A long-running goal that spans several arcs" },
  {
    name: "arc",
    was: "epic",
    color: "5319e7",
    description: "One outcome that can be shipped and used on its own; split into chapters",
  },
  {
    name: "chapter",
    was: "feature",
    color: "1d76db",
    description: "One logical part of an arc, or a small part that stands alone",
  },
  {
    name: "scene",
    was: "task",
    color: "0e8a16",
    description: "One PR; the body is the implementation plan",
  },
  {
    name: "adr",
    color: "fbca04",
    description: "A technical decision; open is proposed, closed is accepted",
  },
  {
    name: "change-request",
    color: "d93f0b",
    description: "A proposed edit to a plan, spec or ADR; blocks the waiting scene",
  },
  {
    name: "ready-for-development",
    color: "0e8a16",
    description: "A chapter whose plan is complete; it can be built",
  },
];

/** Labels the harness no longer uses. */
const retired = ["draft-plan"];

function fail(message: string): never {
  console.error(`labels: ${message}`);
  process.exit(1);
}

const listed = await Bun.$`gh label list --limit 300 --json name`.quiet().nothrow();
if (listed.exitCode !== 0) fail(listed.stderr.toString().trim());
const existing = new Set(
  (JSON.parse(listed.stdout.toString()) as { name: string }[]).map((l) => l.name),
);

for (const { name, color, description, was } of labels) {
  if (was && existing.has(was) && existing.has(name)) {
    fail(`both "${was}" and "${name}" exist; move the issues to "${name}" and delete "${was}"`);
  }
  const rename = was !== undefined && existing.has(was);
  const out = rename
    ? await Bun.$`gh label edit ${was} --name ${name} --color ${color} --description ${description}`
        .quiet()
        .nothrow()
    : await Bun.$`gh label create ${name} --color ${color} --description ${description} --force`
        .quiet()
        .nothrow();
  if (out.exitCode !== 0) fail(`${name}: ${out.stderr.toString().trim()}`);
  console.log(rename ? `renamed ${was} to ${name}` : `ok ${name}`);
}

for (const name of retired) {
  if (!existing.has(name)) continue;
  const out = await Bun.$`gh label delete ${name} --yes`.quiet().nothrow();
  if (out.exitCode !== 0) fail(`${name}: ${out.stderr.toString().trim()}`);
  console.log(`deleted ${name}`);
}
