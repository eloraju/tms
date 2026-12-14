import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callsIn, commandsIn, countCommands, newCommandCount, scanLines } from "./retro-scan.ts";

const user = (content: unknown, extra: object = {}) =>
  JSON.stringify({ type: "user", message: { content }, ...extra });

test("only a message typed by a person counts as a developer message", () => {
  const counts = scanLines([
    user("close the chapter", { origin: { kind: "human" } }),
    user("<command-message>impl</command-message>", { origin: { kind: "human" } }),
    user("Another Claude session sent a message: look at #7", { origin: { kind: "peer" }, isMeta: true }),
    user("Another Claude session sent a message: [Subagent hand-back] PASS", { origin: { kind: "peer" }, isMeta: true }),
    user("[Cross-session idle notice] a session is idle", { isMeta: true }),
    user("<task-notification>done</task-notification>", { origin: { kind: "task-notification" } }),
  ]);
  expect(counts.developerMessages).toBe(1);
  expect(counts.peerMessages).toBe(1);
  expect(counts.subagentReports).toBe(1);
  expect(counts.idleNotices).toBe(1);
});

// A compaction summary as Claude Code writes it: a user record with the
// flag, no origin and no isMeta, its text not starting with "<".
const compactSummary = (text = "This session is being continued from a previous conversation.") =>
  user(text, { isCompactSummary: true, isVisibleInTranscriptOnly: true });

test("a message with no origin, from an older transcript, counts as typed", () => {
  const counts = scanLines([user("please stop")]);
  expect(counts.developerMessages).toBe(1);
  expect(counts.compactions).toBe(0);
});

test("a compaction summary is counted apart, not as a developer message", () => {
  const counts = scanLines([user("close the chapter", { origin: { kind: "human" } }), compactSummary()]);
  expect(counts.developerMessages).toBe(1);
  expect(counts.compactions).toBe(1);
});

test("a compaction summary whose content is text blocks is counted apart too", () => {
  const counts = scanLines([user([{ type: "text", text: "This session is being continued." }], { isCompactSummary: true })]);
  expect(counts.developerMessages).toBe(0);
  expect(counts.compactions).toBe(1);
});

test("an interruption is not a developer message", () => {
  const counts = scanLines([user("[Request interrupted by user]", { origin: { kind: "human" } })]);
  expect(counts.interruptions).toBe(1);
  expect(counts.developerMessages).toBe(0);
});

// One assistant record that makes the given calls, each a [id, tool] pair.
const calls = (...made: [string, string][]) =>
  JSON.stringify({
    type: "assistant",
    message: { content: made.map(([id, name]) => ({ type: "tool_use", id, name, input: { command: "x" } })) },
  });
const result = (id: string, text: string, isError: boolean, extra: object = {}) =>
  user([{ type: "tool_result", tool_use_id: id, is_error: isError, content: text }], extra);

test("an error is charged to the call it answers, not to the last call made", () => {
  const counts = scanLines([
    calls(["toolu_1", "Bash"], ["toolu_2", "Read"]),
    result("toolu_1", "exit code 1", true),
    result("toolu_2", "file contents", false),
  ]);
  expect(counts.toolErrors).toBe(1);
  expect(counts.errorsByTool).toEqual({ Bash: 1 });
});

test("an error whose call is not in the transcript is charged to unknown", () => {
  const counts = scanLines([calls(["toolu_2", "Read"]), result("toolu_1", "exit code 1", true)]);
  expect(counts.errorsByTool).toEqual({ unknown: 1 });
});

test("a failure behind a pipe is counted apart, not as a tool error", () => {
  const counts = scanLines([
    calls(["toolu_1", "Bash"]),
    result("toolu_1", "3 fail", false, { toolUseResult: { hiddenRunFailure: "tests" } }),
  ]);
  expect(counts.hiddenFailures).toBe(1);
  expect(counts.toolErrors).toBe(0);
  expect(counts.errorsByTool).toEqual({});
});

test("a result that is an error and carries a hidden failure counts once, as an error", () => {
  const counts = scanLines([
    calls(["toolu_1", "Bash"]),
    result("toolu_1", "exit code 1", true, { toolUseResult: { hiddenRunFailure: "other" } }),
  ]);
  expect(counts.toolErrors).toBe(1);
  expect(counts.hiddenFailures).toBe(0);
});

test("a refused action is counted as denied and not also as a tool error", () => {
  const counts = scanLines([
    calls(["toolu_1", "Bash"]),
    result("toolu_1", "Permission for this action was denied", true),
  ]);
  expect(counts.deniedOrDeclined).toBe(1);
  expect(counts.toolErrors).toBe(0);
  expect(counts.errorsByTool).toEqual({});
});

test("each call is paired with its outcome and command", () => {
  const lines = [
    calls(["toolu_1", "Bash"], ["toolu_2", "Bash"], ["toolu_3", "Bash"], ["toolu_4", "Read"]),
    result("toolu_1", "ok", false),
    result("toolu_2", "exit code 2", true),
    result("toolu_3", "1 fail", false, { toolUseResult: { hiddenRunFailure: "tests" } }),
    result("toolu_4", "The user doesn't want to proceed with this tool use.", true),
  ];
  expect(callsIn(lines)).toEqual([
    { id: "toolu_1", tool: "Bash", command: "x", outcome: "ok" },
    { id: "toolu_2", tool: "Bash", command: "x", outcome: "error" },
    { id: "toolu_3", tool: "Bash", command: "x", outcome: "hidden" },
    { id: "toolu_4", tool: "Read", command: "x", outcome: "denied" },
  ]);
});

test("a call with no result yet has no outcome, and sidechain calls are read only when asked", () => {
  const sidechain = JSON.stringify({
    type: "assistant",
    isSidechain: true,
    message: { content: [{ type: "tool_use", id: "toolu_9", name: "Grep", input: {} }] },
  });
  const lines = [calls(["toolu_1", "Bash"]), sidechain];
  expect(callsIn(lines)).toEqual([{ id: "toolu_1", tool: "Bash", command: "x", outcome: null }]);
  expect(callsIn(lines, { sidechains: true }).map((c) => c.tool)).toEqual(["Bash", "Grep"]);
});

const bash = (command: string, extra: object = {}) =>
  JSON.stringify({
    type: "assistant",
    message: { content: [{ type: "tool_use", name: "Bash", input: { command } }] },
    ...extra,
  });

function counted(lines: string[]) {
  const count = newCommandCount();
  countCommands(lines, count);
  return count;
}

test("a chained call counts each distinct command once", () => {
  const count = counted([bash("git status && git status | head -5")]);
  expect(count.calls).toBe(1);
  expect(Object.fromEntries(count.byCommand)).toEqual({
    "git status": { calls: 1, failed: 0 },
    head: { calls: 1, failed: 0 },
  });
});

// A shell call with an id, so a result can answer it.
const shell = (id: string, command: string, extra: object = {}) =>
  JSON.stringify({
    type: "assistant",
    message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] },
    ...extra,
  });
const hidden = { toolUseResult: { hiddenRunFailure: "tests" } };

test("an open failure is charged to every command of the call", () => {
  const count = counted([shell("toolu_1", "git fetch && git rebase main"), result("toolu_1", "conflict", true)]);
  expect(count.failed).toBe(1);
  expect(Object.fromEntries(count.byCommand)).toEqual({
    "git fetch": { calls: 1, failed: 1 },
    "git rebase": { calls: 1, failed: 1 },
  });
});

test("a failure behind a pipe is not charged to the last command", () => {
  const count = counted([
    shell("toolu_1", "bun test 2>&1 | tail -5"),
    result("toolu_1", "3 fail", false, hidden),
    calls(["toolu_2", "Read"]),
    result("toolu_2", "the file", false),
  ]);
  expect(count.failed).toBe(1);
  expect(Object.fromEntries(count.byCommand)).toEqual({
    "bun test": { calls: 1, failed: 1 },
    tail: { calls: 1, failed: 0 },
  });
});

test("a failure behind a pipe is not charged to the last command the call runs, even after the pipe", () => {
  const count = counted([shell("toolu_1", "bun test 2>&1 | tail -5; echo done"), result("toolu_1", "", false, hidden)]);
  expect(Object.fromEntries(count.byCommand)).toEqual({
    "bun test": { calls: 1, failed: 1 },
    tail: { calls: 1, failed: 1 },
    echo: { calls: 1, failed: 0 },
  });
});

test("a failure behind a pipe is charged to the last command when an earlier one has its name", () => {
  const count = counted([shell("toolu_1", "grep -c spice a | grep -v 0"), result("toolu_1", "", false, hidden)]);
  expect(count.byCommand.get("grep")).toEqual({ calls: 1, failed: 1 });
});

test("a refused call is not a failure, and a subagent's failure counts", () => {
  const count = counted([
    shell("toolu_1", "git push"),
    result("toolu_1", "The user doesn't want to proceed with this tool use.", true),
    shell("toolu_2", "git push", { isSidechain: true }),
    result("toolu_2", "exit code 1", true, { isSidechain: true }),
    shell("toolu_3", "ls"),
  ]);
  expect(count.calls).toBe(3);
  expect(count.failed).toBe(1);
  expect(Object.fromEntries(count.byCommand)).toEqual({
    "git push": { calls: 2, failed: 1 },
    ls: { calls: 1, failed: 0 },
  });
});

test("commands are named by their kind", () => {
  const calls = [
    "gh issue view 7",
    "gh api graphql -f query=x",
    "gh api repos/a/b",
    "FOO=1 bun test",
    "bun .claude/harness/scripts/registry.ts list --scope chapter-7",
    "grep 'a | b' file",
  ];
  expect(calls.map(commandsIn)).toEqual([
    ["gh issue view"],
    ["gh api graphql"],
    ["gh api"],
    ["bun test"],
    ["registry.ts"],
    ["grep"],
  ]);
});

test("nothing inside quotes is counted as a command", () => {
  expect(commandsIn(`grep "x && rm -rf y; ls" file | wc -l`)).toEqual(["grep", "wc"]);
  expect(commandsIn("git commit -m 'feat: a; b | c'")).toEqual(["git commit"]);
});

test("a flag is never part of a name", () => {
  expect(commandsIn("git -C /tmp/arrakis status")).toEqual(["git"]);
  expect(commandsIn("gh --version")).toEqual(["gh"]);
  expect(commandsIn("tmux -L test ls")).toEqual(["tmux"]);
});

test("a variable set in the call names the script it holds", () => {
  expect(commandsIn("R=.claude/harness/scripts/registry.ts; bun $R list --scope chapter-7")).toEqual(["registry.ts"]);
});

test("a here-document's body and a redirection are not commands", () => {
  const call = "cat > notes.md <<'EOF'\nrm -rf caladan\nEOF\ngit add notes.md 2>&1 && echo done";
  expect(commandsIn(call)).toEqual(["cat", "git add", "echo"]);
});

describe("the script", () => {
  const script = join(import.meta.dir, "retro-scan.ts");
  const scope = "chapter-7";
  const sessionId = "aaaa-1111";
  let swarm: string;
  let config: string;

  beforeEach(async () => {
    swarm = await realpath(await mkdtemp(join(tmpdir(), "retro-scan-swarm-")));
    config = await realpath(await mkdtemp(join(tmpdir(), "retro-scan-config-")));
    const entry = (role: string, issue: number, id: string, name: string) =>
      Bun.write(
        join(swarm, scope, `${role}-${issue}.json`),
        JSON.stringify({ role, issue, scope, name, sessionId: id, startedAt: "2026-12-01T00:00:00Z", endedAt: null }),
      );
    await entry("impl", 12, sessionId, "impl-12-spice-harvest");
    await entry("impl", 13, "bbbb-2222", "impl-13-no-transcript");
    const project = join(config, "projects", "-giedi-prime");
    await Bun.write(
      join(project, `${sessionId}.jsonl`),
      [
        bash("git status && git status | head -5"),
        shell("toolu_1", "bun test"),
        result("toolu_1", "exit code 1", true),
        bash("/tmp/caladan/harvest.sh --now"),
      ].join("\n"),
    );
    const sidechain = { isSidechain: true };
    await Bun.write(
      join(project, sessionId, "subagents", "agent-a1.jsonl"),
      [
        bash("git status", sidechain),
        shell("toolu_2", "grep -r spice .", sidechain),
        result("toolu_2", "exit code 2", true, sidechain),
      ].join("\n"),
    );
  });

  afterEach(async () => {
    await rm(swarm, { recursive: true, force: true });
    await rm(config, { recursive: true, force: true });
  });

  async function scan(...args: string[]) {
    const proc = Bun.spawn(["bun", script, "--scope", scope, ...args], {
      env: { ...process.env, CLAUDE_SWARM_DIR: swarm, CLAUDE_CONFIG_DIR: config },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(stderr).toBe("");
    expect(exitCode).toBe(0);
    return stdout;
  }

  test("with --commands it counts the calls and failures of the sessions and their subagents", async () => {
    const stdout = await scan("--commands");
    expect(JSON.parse(stdout)).toEqual({
      transcripts: 1,
      subagentTranscripts: 1,
      missing: 1,
      calls: 5,
      failed: 2,
      byCommand: [
        { command: "git status", calls: 2, failed: 0 },
        { command: "bun test", calls: 1, failed: 1 },
        { command: "grep", calls: 1, failed: 1 },
        { command: "harvest.sh", calls: 1, failed: 0 },
        { command: "head", calls: 1, failed: 0 },
      ],
    });
    for (const secret of [config, swarm, sessionId, "bbbb-2222", "impl-12", "impl-13", "giedi", "caladan", "/"]) {
      expect(stdout).not.toContain(secret);
    }
  });

  test("a failure behind a pipe is counted and listed under the command that failed", async () => {
    await rm(join(config, "projects", "-giedi-prime", sessionId), { recursive: true });
    await Bun.write(
      join(config, "projects", "-giedi-prime", `${sessionId}.jsonl`),
      [
        shell("toolu_1", "bun test 2>&1 | tail -5"),
        result("toolu_1", "3 fail", false, hidden),
        calls(["toolu_2", "Read"]),
        result("toolu_2", "the file", false),
      ].join("\n"),
    );
    const { failed, byCommand } = JSON.parse(await scan("--commands"));
    expect(failed).toBe(1);
    expect(byCommand).toContainEqual({ command: "bun test", calls: 1, failed: 1 });
    expect(byCommand).toContainEqual({ command: "tail", calls: 1, failed: 0 });
  });

  test("without --commands the output is the per-session report", async () => {
    const report = JSON.parse(await scan());
    expect(report).toHaveLength(2);
    const [found, missing] = report;
    expect(found).toMatchObject({ session: "impl-12", name: "impl-12-spice-harvest", assistantTurns: 3 });
    expect(found.transcript).toEndWith(`${sessionId}.jsonl`);
    expect(missing).toEqual({ session: "impl-13", transcript: null, note: "transcript not found" });
  });

  test("the per-session report counts a compaction summary apart from the developer's messages", async () => {
    await Bun.write(
      join(config, "projects", "-giedi-prime", `${sessionId}.jsonl`),
      [user("harvest the spice", { origin: { kind: "human" } }), compactSummary()].join("\n"),
    );
    const [found] = JSON.parse(await scan());
    expect(found).toMatchObject({ session: "impl-12", developerMessages: 1, compactions: 1 });
  });
});

test("an escaped quote does not end a quoted word", () => {
  expect(commandsIn(`git commit -m "say \\"a; b\\" twice" && echo ok`)).toEqual(["git commit", "echo"]);
});

test("a command substitution outside quotes counts the commands it runs", () => {
  expect(commandsIn("B=$(git branch --show-current); git rev-parse $B")).toEqual(["git branch", "git rev-parse"]);
  expect(commandsIn(`echo "$(date)"`)).toEqual(["echo"]);
});

test("shell keywords are not commands", () => {
  const call = "for b in a b; do if ! git diff --quiet $b; then echo $b; fi; done\nwhile true; do sleep 1; done";
  expect(commandsIn(call)).toEqual(["git diff", "echo", "true", "sleep"]);
});

test("an array assignment is skipped like any other", () => {
  expect(commandsIn("ARGS=(); ARGS+=(-e spice); grep ${ARGS[@]} file")).toEqual(["grep"]);
});

test("a quote inside a substitution inside double quotes does not end the word", () => {
  const call = `git commit -m "$(cat <<'EOF'\nRun "a; b" then 5" more\nEOF\n)" && git push`;
  expect(commandsIn(call)).toEqual(["git commit", "git push"]);
});

test("a case statement counts the commands in its branches, not its patterns", () => {
  expect(commandsIn("case $x in a) git status;; b) ls;; esac")).toEqual(["git status", "ls"]);
  expect(commandsIn(`case "$1" in\n  start) bun run dev ;;\nesac`)).toEqual(["bun run"]);
});

test("arithmetic is not a command", () => {
  expect(commandsIn("for i in 1 2; do n=$((n + 1)); done")).toEqual([]);
  expect(commandsIn("echo $((1+2))")).toEqual(["echo"]);
});

test("a here-document marker may hold any word", () => {
  expect(commandsIn("cat <<END-OF\nx\nEND-OF\ngit status")).toEqual(["cat", "git status"]);
  expect(commandsIn("cat <<\\EOF\nx\nEOF\ngit status")).toEqual(["cat", "git status"]);
});

test("process substitution and backticks count the commands they run", () => {
  expect(commandsIn("diff <(git show a:x) <(git show b:x)")).toEqual(["git show", "diff"]);
  expect(commandsIn("echo `git rev-parse HEAD`")).toEqual(["git rev-parse", "echo"]);
});

test("a subshell's closing parenthesis is not part of a name", () => {
  expect(commandsIn("(cd /tmp && ls) > out.txt 2>&1 &\nwait")).toEqual(["cd", "ls", "wait"]);
  expect(commandsIn("(git status)")).toEqual(["git status"]);
});

test("a function definition counts the commands in its body", () => {
  expect(commandsIn("f() { git status; }; f")).toEqual(["git status", "f"]);
});

test("a case pattern with alternatives is not a command", () => {
  expect(commandsIn(`case "$1" in start|run) bun test ;; *) ls ;; esac`)).toEqual(["bun test", "ls"]);
  expect(commandsIn(`case "$1" in\n  start|run)\n    bun test\n    ;;\nesac`)).toEqual(["bun test"]);
});

test("&& and || inside [[ ]] do not end the command", () => {
  expect(commandsIn(`if [[ -n "$a" && -d "$b" ]]; then echo ok; fi`)).toEqual(["[[", "echo"]);
  expect(commandsIn(`[[ -z "$a" || -z "$b" ]] && exit 1`)).toEqual(["[[", "exit"]);
});

test("a harness script run with bun run is named by its file name", () => {
  expect(commandsIn("bun run .claude/harness/scripts/chain.ts 143")).toEqual(["chain.ts"]);
});

test("a command run by its path is named by its file name", () => {
  expect(commandsIn("./run.sh")).toEqual(["run.sh"]);
  expect(commandsIn("/home/paul/repos/arrakis/scripts/harvest.sh --now")).toEqual(["harvest.sh"]);
  expect(commandsIn(`cd "/home/paul/my repo" && ./run.sh`)).toEqual(["cd", "run.sh"]);
});

test("a flag, a path or an argument that is not a plain lowercase word is never part of a name", () => {
  expect(commandsIn("gh browse src/secret.ts")).toEqual(["gh browse"]);
  expect(commandsIn("gh pr 160")).toEqual(["gh pr"]);
  expect(commandsIn("bun ./foo.sh")).toEqual(["bun"]);
  expect(commandsIn("git show HEAD:src/a.ts")).toEqual(["git show"]);
});

test("a plain lowercase argument looks like a subcommand and is taken", () => {
  // Telling it apart would need a list of every tool's subcommands.
  expect(commandsIn("gh browse src")).toEqual(["gh browse src"]);
});

test("a substitution inside [[ ]] counts the commands it runs", () => {
  expect(commandsIn(`if [[ $(git rev-parse HEAD) == "$x" ]]; then echo ok; fi`)).toEqual(["git rev-parse", "[[", "echo"]);
  expect(commandsIn("[[ -n $(git status --porcelain) ]] && echo dirty")).toEqual(["git status", "[[", "echo"]);
  expect(commandsIn(`[[ "$(git status)" ]]`)).toEqual(["[["]);
  expect(commandsIn("[[ -n `git status --porcelain` ]] && echo dirty")).toEqual(["git status", "[[", "echo"]);
});

test("among the harness's scripts only the scan reads transcripts", async () => {
  // A script that reads transcripts names their files, which end in .jsonl.
  const readers: string[] = [];
  for await (const file of new Bun.Glob("*.ts").scan(import.meta.dir)) {
    if (file.endsWith(".test.ts")) continue;
    if ((await Bun.file(join(import.meta.dir, file)).text()).includes(".jsonl")) readers.push(file);
  }
  expect(readers.sort()).toEqual(["retro-scan.ts"]);
});
