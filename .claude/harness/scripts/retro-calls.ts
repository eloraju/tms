#!/usr/bin/env bun
// Count the tool calls made by every session registered for a scope, and
// by their subagents: how often each tool and each shell command was
// called, how often it failed, and which calls were repeated in nearly the
// same form. /retro uses it to see what the sessions spend their calls on:
// a missing tool, a workaround, a command that keeps failing, a lookup
// repeated hundreds of times.
//
// Usage: retro-calls.ts --scope chapter-123 [--top 40] [--repeats 25]
//
// BEST EFFORT, like retro-scan.ts: the transcript format is internal to
// Claude Code. The counts are approximate too:
// - A shell call that chains several commands counts once for each
//   distinct command in it. Commands are split out of the line with
//   regular expressions, not a shell parser; quoted text and heredoc
//   bodies are ignored.
// - A shell call fails or succeeds as a whole, so a failure is counted
//   against every command in the call, not only the one that failed.
// - "Failed" is what the transcript marks as an error: a non-zero exit, a
//   tool error, or a call that was denied or declined.
//
// The repeats section prints the start of the repeated calls, which is
// transcript content. It is for the retro session to read, never for
// GitHub.
//
// Only sessions in the registry are counted. A session that was never
// registered is missed.

import { homedir } from "node:os";
import { join } from "node:path";

type Entry = { role: string; issue: number; sessionId: string };
type Block = {
  type?: string;
  id?: string;
  name?: string;
  tool_use_id?: string;
  is_error?: boolean | null;
  content?: unknown;
  input?: Record<string, unknown>;
};
type Rec = { message?: { content?: string | Block[] } };

function fail(message: string): never {
  console.error(`retro-calls: ${message}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const valueOf = (flag: string) => {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] : undefined;
};
const scope = valueOf("--scope");
if (!scope) fail("--scope is required, for example --scope chapter-123");
const top = Number(valueOf("--top") ?? 40);
const topRepeats = Number(valueOf("--repeats") ?? 25);

const registry = join(import.meta.dir, "registry.ts");
const listed = await Bun.$`bun ${registry} list --scope ${scope} --all`.quiet().nothrow();
if (listed.exitCode !== 0) fail(listed.stderr.toString().trim());
const entries = JSON.parse(listed.stdout.toString()) as Entry[];
if (entries.length === 0) fail(`no sessions are registered for ${scope}`);

const configDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");

// A session's own transcript is projects/<dir>/<id>.jsonl. The transcripts
// of its subagents sit in the folder projects/<dir>/<id>/.
async function transcriptsOf(sessionId: string): Promise<{ own: string[]; subagents: string[] }> {
  const own: string[] = [];
  const subagents: string[] = [];
  for await (const path of new Bun.Glob(`projects/*/${sessionId}.jsonl`).scan({ cwd: configDir, absolute: true })) {
    own.push(path);
  }
  for await (const path of new Bun.Glob(`projects/*/${sessionId}/**/*.jsonl`).scan({ cwd: configDir, absolute: true })) {
    subagents.push(path);
  }
  return { own, subagents };
}

// --- shell commands inside one Bash call -------------------------------

// How many words name the command: `gh pr view`, `git status`, `bun test`.
const WORDS: Record<string, number> = { gh: 3, git: 2, bun: 2, bunx: 2, tmux: 2 };
const SHELL_WORDS = new Set([
  "do", "done", "then", "fi", "else", "elif", "for", "while", "until", "if", "case", "esac", "in",
  "{", "}", "(", ")", "[", "]", "[[", "]]", "echo", "true", "local", "return", "exit",
]);
const SKIP_SEGMENT = new Set(["cd", "export", "function"]);

function commandsIn(line: string): Set<string> {
  const found = new Set<string>();
  const bare = line
    .replace(/<<-?\s*'?(\w+)'?[\s\S]*?\n\1\n?/g, " ") // heredoc bodies
    .replace(/'[^']*'/g, " Q ")
    .replace(/"(?:[^"\\]|\\.)*"/g, " Q ");
  for (const segment of bare.split(/\n|;|&&|\|\||\||\$\(|`/)) {
    const words = segment.trim().replace(/^[({]\s*/, "").split(/\s+/).filter(Boolean);
    if (words.length === 0 || SKIP_SEGMENT.has(words[0])) continue;
    while (words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]) || SHELL_WORDS.has(words[0]))) {
      words.shift();
    }
    if (words.length === 0) continue;
    const head = words[0].replace(/^.*\//, "");
    // A name of two letters or more: drops loop variables and helper
    // functions such as `p` or `n` defined inside the same call.
    if (!/^[a-z][a-z0-9_.-]+$/.test(head)) continue;

    let name = head;
    const subcommands = words.slice(1).filter((w) => /^[a-z][a-z-]*$/.test(w));
    if (head === "git" && words[1] === "-C") {
      name = `git ${words.slice(3).find((w) => /^[a-z][a-z-]*$/.test(w)) ?? ""}`;
    } else if (head === "bun" && words[1] && /\.(ts|js)$/.test(words[1])) {
      name = `bun ${words[1].replace(/^.*\//, "")}`;
    } else if (WORDS[head]) {
      name = [head, ...subcommands.slice(0, WORDS[head] - 1)].join(" ");
    }
    found.add(name.trim());
  }
  return found;
}

// --- near-identical calls ----------------------------------------------

// Two calls are "nearly the same" when they differ only in numbers, hashes,
// ids and spacing: the same lookup for another PR, the same check a minute
// later. Shell calls only have to start the same way (see BASH_PREFIX).
function shape(text: string): string {
  return text
    .replace(/\b[0-9a-f]{7,40}\b/g, "H")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{20,}\b/g, "ID")
    .replace(/\d+/g, "N")
    .replace(/\s+/g, " ")
    .trim();
}

// How much of a shell call's shape has to match for two calls to count as
// nearly the same.
const BASH_PREFIX = 60;

// The start of a shell call, with the parts that vary by session taken out:
// absolute paths, and a leading `cd` or variable assignment.
function shellStart(command: string): string {
  let text = shape(command.replace(/(?:~|\/)[\w.@+-]*(?:\/[\w.@+-]+)+\/?/g, "P"));
  for (;;) {
    const next = text.replace(/^(?:cd \S+|[A-Za-z_]\w*=(?:"[^"]*"|\S*))\s*(?:;|&&)?\s*/, "");
    if (next === text) break;
    text = next;
  }
  return text.slice(0, BASH_PREFIX);
}

// The part of a call's input that says what it did, for tools other than
// the shell.
function inputOf(name: string, input: Record<string, unknown>): string {
  if (name === "Bash") return String(input.command ?? "");
  const picked: Record<string, unknown> = {};
  for (const key of ["file_path", "path", "pattern", "glob", "query", "url", "subagent_type", "skill", "to", "task_id"]) {
    if (input[key] !== undefined) picked[key] = input[key];
  }
  if (Object.keys(picked).length > 0) return JSON.stringify(picked);
  return JSON.stringify(input).slice(0, 300);
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c?.text === "string" ? c.text : "")).join(" ");
  return "";
}

// --- counting -----------------------------------------------------------

type Tally = { calls: number; failed: number; denied: number };
const tally = (): Tally => ({ calls: 0, failed: 0, denied: 0 });
const bump = (map: Map<string, Tally>, key: string) => {
  let t = map.get(key);
  if (!t) map.set(key, (t = tally()));
  return t;
};

const tools = new Map<string, Tally>();
const commands = new Map<string, Tally>();
type Repeat = Tally & { tool: string; sample: string; sessions: Set<string> };
const repeats = new Map<string, Repeat>();

let transcripts = 0;
let subagentTranscripts = 0;
let subagentCalls = 0;
const missing: string[] = [];

async function count(path: string, session: string, isSubagent: boolean) {
  transcripts++;
  if (isSubagent) subagentTranscripts++;
  // What each call was, by its id, so that its result can be counted
  // against it when the result record comes.
  const pending = new Map<string, { tool: Tally; commands: Tally[]; repeat: Repeat }>();

  for (const line of (await Bun.file(path).text()).split("\n")) {
    if (!line.includes("tool_use") && !line.includes("tool_result")) continue;
    let rec: Rec;
    try {
      rec = JSON.parse(line) as Rec;
    } catch {
      continue;
    }
    const content = rec.message?.content;
    if (!Array.isArray(content)) continue;

    for (const block of content) {
      if (block.type === "tool_use" && block.name) {
        const input = block.input ?? {};
        const toolTally = bump(tools, block.name);
        toolTally.calls++;
        if (isSubagent) subagentCalls++;

        const commandTallies: Tally[] = [];
        if (block.name === "Bash" && typeof input.command === "string") {
          for (const name of commandsIn(input.command)) {
            const t = bump(commands, name);
            t.calls++;
            commandTallies.push(t);
          }
        }

        const text = inputOf(block.name, input);
        // Shell calls are long and rarely repeat to the letter, so they are
        // compared by how they start.
        const form = block.name === "Bash" ? shellStart(text) : shape(text);
        const key = `${block.name}\u0000${form}`;
        let repeat = repeats.get(key);
        if (!repeat) {
          const sample = block.name === "Bash" ? form : text.replace(/\s+/g, " ").trim();
          repeat = { ...tally(), tool: block.name, sample, sessions: new Set() };
          repeats.set(key, repeat);
        }
        repeat.calls++;
        repeat.sessions.add(session);

        if (block.id) pending.set(block.id, { tool: toolTally, commands: commandTallies, repeat });
      }

      if (block.type === "tool_result" && block.tool_use_id && block.is_error === true) {
        const call = pending.get(block.tool_use_id);
        if (!call) continue;
        const denied = /declined|denied|rejected|doesn't want to proceed/i.test(textOf(block.content));
        for (const t of [call.tool, ...call.commands, call.repeat]) {
          t.failed++;
          if (denied) t.denied++;
        }
      }
    }
  }
}

for (const entry of entries) {
  const session = `${entry.role}-${entry.issue}`;
  const { own, subagents } = await transcriptsOf(entry.sessionId);
  if (own.length === 0) missing.push(session);
  for (const path of own) await count(path, session, false);
  for (const path of subagents) await count(path, session, true);
}

// --- report -------------------------------------------------------------

const byCalls = <T extends Tally>(a: [string, T], b: [string, T]) => b[1].calls - a[1].calls;
const pct = (t: Tally) => (t.failed === 0 ? "" : `${Math.round((100 * t.failed) / t.calls)}%`);
const row = (t: Tally, name: string) =>
  `${String(t.calls).padStart(6)} ${String(t.failed).padStart(6)} ${pct(t).padStart(5)} ${String(t.denied).padStart(6)}  ${name}`;
const header = ` calls failed  rate denied`;

const allCalls = [...tools.values()].reduce((n, t) => n + t.calls, 0);
const allFailed = [...tools.values()].reduce((n, t) => n + t.failed, 0);
console.log(
  `${transcripts} transcripts (${subagentTranscripts} of subagents), ` +
    `${allCalls} tool calls (${subagentCalls} by subagents), ${allFailed} failed`,
);
if (missing.length) console.log(`transcript not found: ${missing.join(", ")}`);

console.log(`\n## Tools\n${header}  tool`);
for (const [name, t] of [...tools.entries()].sort(byCalls)) console.log(row(t, name));

const commandRows = [...commands.entries()].sort(byCalls);
console.log(`\n## Shell commands (${commandRows.length} distinct, top ${top})\n${header}  command`);
for (const [name, t] of commandRows.slice(0, top)) console.log(row(t, name));

const failing = commandRows
  .filter(([, t]) => t.failed >= 3)
  .sort((a, b) => b[1].failed / b[1].calls - a[1].failed / a[1].calls)
  .slice(0, 15);
if (failing.length) {
  console.log(`\n## Shell commands that fail most often (3 failures or more)\n${header}  command`);
  for (const [name, t] of failing) console.log(row(t, name));
}

const repeated = [...repeats.values()].filter((r) => r.calls >= 3).sort((a, b) => b.calls - a.calls);
console.log(
  `\n## Calls repeated in nearly the same form (3 times or more: ${repeated.length}, top ${topRepeats})` +
    `\n${header} sessions  tool: start of the call`,
);
for (const r of repeated.slice(0, topRepeats)) {
  console.log(`${row(r, "").trimEnd()} ${String(r.sessions.size).padStart(8)}  ${r.tool}: ${r.sample.slice(0, 110)}`);
}
