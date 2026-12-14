#!/usr/bin/env bun
// Scan the transcripts of every session registered for a scope and count
// signs of trouble, without printing transcript content. /retro uses the
// counts to decide which transcripts deserve a closer look.
//
// Usage: retro-scan.ts --scope chapter-123 [--commands]
//
// With --commands it prints only how many times each shell command was run
// by the sessions and their subagents, and how many of those calls failed,
// as one count for the scope, and no transcript path or session name.
//
// BEST EFFORT. The transcript format is internal to Claude Code and not
// documented; it can change between versions. If the counts look wrong,
// check the record shapes below against a current transcript.
//
// Transcripts are found by session id under the Claude config directory
// (CLAUDE_CONFIG_DIR, else ~/.claude). They are deleted after a retention
// period (30 days by default), and exist only on the machine that ran the
// session.

import { homedir } from "node:os";
import { dirname, join } from "node:path";

type Entry = {
  role: string;
  issue: number;
  name: string;
  sessionId: string;
  startedAt: string;
  endedAt: string | null;
};

type Block = {
  type?: string;
  // A tool_use block's own id, and the id of the call a tool_result answers.
  id?: string;
  tool_use_id?: string;
  name?: string;
  is_error?: boolean | null;
  content?: unknown;
  input?: { command?: string };
};
type Rec = {
  type?: string;
  origin?: { kind?: string };
  isMeta?: boolean;
  // Set on the summary Claude Code writes when a session runs out of room.
  isCompactSummary?: boolean;
  timestamp?: string;
  isSidechain?: boolean;
  message?: { content?: string | Block[] };
  // Set on the user record that carries a shell call's result when Claude
  // Code saw the run fail although the call's last command succeeded, as
  // when the tests fail before a pipe into `tail`. Not always set.
  toolUseResult?: { hiddenRunFailure?: string };
};

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((c) => (typeof c?.text === "string" ? c.text : "")).join(" ");
  }
  return "";
}

export type Counts = {
  firstRecord: string | null;
  lastRecord: string | null;
  assistantTurns: number;
  developerMessages: number;
  compactions: number;
  peerMessages: number;
  subagentReports: number;
  idleNotices: number;
  interruptions: number;
  toolErrors: number;
  hiddenFailures: number;
  deniedOrDeclined: number;
  errorsByTool: Record<string, number>;
  repeatedCommands: { count: number; command: string }[];
};

// Who sent a message that arrived as a plain user record. Only "developer"
// was typed by a person: nudges from other sessions, results handed back by
// subagents and idle notices arrive the same way and are counted apart.
// A record with no origin comes from an older format and counts as typed.
function senderOf(rec: Rec, content: string): "developer" | "peer" | "subagent" | "idle" | null {
  const text = content.trimStart();
  if (text.startsWith("[Cross-session idle notice]")) return "idle";
  const kind = rec.origin?.kind;
  if (kind === "peer") return text.includes("[Subagent hand-back]") ? "subagent" : "peer";
  if (kind !== undefined && kind !== "human") return null;
  if (kind === undefined && rec.isMeta) return null;
  return text.startsWith("<") ? null : "developer";
}

function recordsOf(lines: string[], sidechains: boolean): Rec[] {
  const records: Rec[] = [];
  for (const line of lines) {
    if (!line) continue;
    try {
      const rec = JSON.parse(line) as Rec;
      if (sidechains || !rec.isSidechain) records.push(rec);
    } catch {
      // A line cut short, as the last one of a running session can be.
    }
  }
  return records;
}

// How a call ended: an error, a failure Claude Code marked behind a pipe
// (`hidden`), refused by the developer or a permission (`denied`), or
// fine. null while its result is not in the transcript.
export type Outcome = "ok" | "error" | "hidden" | "denied";
export type Call = { id: string; tool: string; command?: string; outcome: Outcome | null };

const refused = /declined|denied|rejected|doesn't want to proceed/i;

// Every call in the records, in the order made, each with the outcome of
// the result that answers it, paired by the call's id. A result whose call
// is not in the records, made before the transcript starts, is a call of
// the tool `unknown`.
function callsOf(records: Rec[]): Call[] {
  const calls: Call[] = [];
  const byId = new Map<string, Call>();
  for (const rec of records) {
    const content = rec.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (rec.type === "assistant" && block.type === "tool_use") {
        const call: Call = { id: block.id ?? "", tool: block.name ?? "", outcome: null };
        const command = block.input?.command;
        if (typeof command === "string") call.command = command;
        calls.push(call);
        if (block.id) byId.set(block.id, call);
      }
      if (rec.type === "user" && block.type === "tool_result") {
        let call = byId.get(block.tool_use_id ?? "");
        if (!call) {
          call = { id: block.tool_use_id ?? "", tool: "unknown", outcome: null };
          calls.push(call);
        }
        // An error that carries the hidden-failure field too counts once, as
        // an error.
        if (block.is_error === true) call.outcome = refused.test(textOf(block.content)) ? "denied" : "error";
        else if (rec.toolUseResult?.hiddenRunFailure) call.outcome = "hidden";
        else call.outcome = "ok";
      }
    }
  }
  return calls;
}

// Every call one transcript makes, with its outcome. Sidechain records, a
// subagent's calls inside the session's own transcript, are read only with
// `sidechains`.
export function callsIn(lines: string[], options: { sidechains?: boolean } = {}): Call[] {
  return callsOf(recordsOf(lines, options.sidechains ?? false));
}

export function scanLines(lines: string[]): Counts {
  let developerMessages = 0;
  let compactions = 0;
  let peerMessages = 0;
  let subagentReports = 0;
  let idleNotices = 0;
  let interruptions = 0;
  let assistantTurns = 0;
  let first: string | undefined;
  let last: string | undefined;
  const commands = new Map<string, number>();
  const records = recordsOf(lines, false);

  for (const rec of records) {
    if (rec.timestamp) {
      first ??= rec.timestamp;
      last = rec.timestamp;
    }
    const content = rec.message?.content;

    if (rec.type === "assistant" && Array.isArray(content)) {
      assistantTurns++;
      for (const block of content) {
        if (block.type !== "tool_use") continue;
        const command = block.input?.command;
        if (block.name === "Bash" && typeof command === "string") {
          commands.set(command, (commands.get(command) ?? 0) + 1);
        }
      }
    }

    // A compaction summary is written as a user record but was not typed by
    // anyone: it is counted apart, whatever its content's shape.
    if (rec.type === "user" && rec.isCompactSummary === true) {
      compactions++;
      continue;
    }

    if (rec.type === "user" && typeof content === "string") {
      if (content.includes("[Request interrupted")) interruptions++;
      else {
        const sender = senderOf(rec, content);
        if (sender === "developer") developerMessages++;
        else if (sender === "peer") peerMessages++;
        else if (sender === "subagent") subagentReports++;
        else if (sender === "idle") idleNotices++;
      }
    }

    if (rec.type === "user" && Array.isArray(content)) {
      for (const block of content) {
        if (block.type === "text" && textOf([block]).includes("[Request interrupted")) {
          interruptions++;
        }
      }
    }
  }

  // A refused action is counted once, as denied, not also as an error.
  let toolErrors = 0;
  let hiddenFailures = 0;
  let deniedOrDeclined = 0;
  const errorTools = new Map<string, number>();
  for (const call of callsOf(records)) {
    if (call.outcome === "hidden") hiddenFailures++;
    if (call.outcome === "denied") deniedOrDeclined++;
    if (call.outcome !== "error") continue;
    toolErrors++;
    errorTools.set(call.tool, (errorTools.get(call.tool) ?? 0) + 1);
  }

  const repeated = [...commands.entries()]
    .filter(([, count]) => count >= 3)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([command, count]) => ({ count, command: command.slice(0, 120) }));

  return {
    firstRecord: first ?? null,
    lastRecord: last ?? null,
    assistantTurns,
    developerMessages,
    compactions,
    peerMessages,
    subagentReports,
    idleNotices,
    interruptions,
    toolErrors,
    hiddenFailures,
    deniedOrDeclined,
    errorsByTool: Object.fromEntries(errorTools),
    repeatedCommands: repeated,
  };
}

// Where the quote opened at `open` closes: the end of the call if it never
// does. Inside double quotes a backslash escapes the next character, and a
// substitution is skipped whole, so a quote inside it does not close.
function closingQuote(call: string, open: number): number {
  const quote = call[open];
  for (let i = open + 1; i < call.length; i++) {
    if (quote === '"' && call[i] === "\\") i++;
    else if (quote === '"' && call[i] === "$" && call[i + 1] === "(") i = closingParen(call, i + 1);
    else if (call[i] === quote) return i;
  }
  return call.length;
}

// The here-document marker that starts at `at`, as in `<<'EOF'`, and how
// many characters it takes; null when there is none.
function heredocAt(call: string, at: number): { marker: string; length: number } | null {
  if (call[at] !== "<" || call[at + 1] !== "<" || call[at + 2] === "<") return null;
  const found = /^<<-?[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([^\s;|&<>()]+))/.exec(call.slice(at));
  if (!found) return null;
  return { marker: found[1] ?? found[2] ?? found[3]!, length: found[0].length };
}

// The last character of a here-document's body that starts after the line
// break at `newline`: the end of the line holding the marker.
function heredocEnd(call: string, newline: number, marker: string): number {
  let at = newline;
  while (at < call.length) {
    const next = call.indexOf("\n", at + 1);
    const end = next < 0 ? call.length : next;
    if (call.slice(at + 1, end).trim() === marker) return end;
    at = end;
  }
  return call.length;
}

// Where the parenthesis opened at `open` closes, skipping quoted text,
// here-documents and nested parentheses: the end of the call if it never
// does.
function closingParen(call: string, open: number): number {
  let depth = 0;
  let heredoc: string | null = null;
  for (let i = open; i < call.length; i++) {
    const c = call[i];
    const marker = heredocAt(call, i);
    if (marker) {
      heredoc = marker.marker;
      i += marker.length - 1;
    } else if (c === "\n" && heredoc !== null) {
      i = heredocEnd(call, i, heredoc) - 1;
      heredoc = null;
    } else if (c === "\\") i++;
    else if (c === "'" || c === '"') i = closingQuote(call, i);
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i;
  }
  return call.length;
}

// The words of each command in one shell call. Splits on &&, ||, ;, |, &
// and line breaks outside quotes. Quotes are removed from a word, and what
// is inside them never splits. A here-document's body is skipped, and so is
// a comment.
function commandWords(call: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [];
  let word = "";
  let inWord = false;
  let heredoc: string | null = null;

  const endWord = () => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };

  for (let i = 0; i < call.length; i++) {
    const c = call[i]!;
    if (c === "\\" && call[i + 1] === "\n") {
      i++;
      continue;
    }
    if (c === "\\" && i + 1 < call.length) {
      word += call[++i];
      inWord = true;
      continue;
    }
    if (c === "'" || c === '"') {
      const end = closingQuote(call, i);
      word += call.slice(i + 1, end);
      inWord = true;
      i = end;
      continue;
    }
    if (c === "(" && /^[A-Za-z_][A-Za-z0-9_]*\+?=$/.test(word)) {
      // An array assignment, such as ARGS+=(-e x), is one word.
      const end = closingParen(call, i);
      word += call.slice(i, end + 1);
      i = end;
      continue;
    }
    if ((c === "$" || c === "<" || c === ">") && call[i + 1] === "(") {
      // The commands a substitution runs are counted too; its text stays
      // in the word it is part of. Arithmetic, $((...)), runs none.
      const end = closingParen(call, i + 1);
      if (!(c === "$" && call[i + 2] === "(")) commands.push(...commandWords(call.slice(i + 2, end)));
      word += call.slice(i, end + 1);
      inWord = true;
      i = end;
      continue;
    }
    if (c === "`") {
      const close = call.indexOf("`", i + 1);
      const end = close < 0 ? call.length : close;
      commands.push(...commandWords(call.slice(i + 1, end)));
      word += call.slice(i, end + 1);
      inWord = true;
      i = end;
      continue;
    }
    if (c === "#" && !inWord) {
      while (i + 1 < call.length && call[i + 1] !== "\n") i++;
      continue;
    }
    const marker = heredocAt(call, i);
    if (marker) {
      endWord();
      heredoc = marker.marker;
      i += marker.length - 1;
      continue;
    }
    if (c === "\n") {
      endCommand();
      if (heredoc !== null) {
        // Skip the body, up to and including the line holding the marker.
        i = heredocEnd(call, i, heredoc);
        heredoc = null;
      }
      continue;
    }
    if (c === ";" && call[i + 1] === ";") {
      // The end of a case branch: the next words are a pattern.
      endCommand();
      commands.push([";;"]);
      i++;
      continue;
    }
    if (c === ";" || c === "|") {
      endCommand();
      continue;
    }
    if (c === "[" && call[i + 1] === "[" && !inWord && /\s/.test(call[i + 2] ?? "")) {
      // A [[ ... ]] condition is one command, whatever && or || it holds.
      let end = i + 2;
      while (end < call.length && !(call[end] === "]" && call[end + 1] === "]")) {
        if (call[end] === "'" || call[end] === '"') end = closingQuote(call, end);
        else if (call[end] === "$" && call[end + 1] === "(") {
          // A substitution in the condition, in either spelling, still runs
          // its commands.
          const close = closingParen(call, end + 1);
          if (call[end + 2] !== "(") commands.push(...commandWords(call.slice(end + 2, close)));
          end = close;
        } else if (call[end] === "`") {
          const close = call.indexOf("`", end + 1);
          const stop = close < 0 ? call.length : close;
          commands.push(...commandWords(call.slice(end + 1, stop)));
          end = stop;
        }
        end++;
      }
      words.push("[[");
      i = end + 1;
      continue;
    }
    if (c === "&") {
      // `2>&1` and `&>` are redirections, not a separator.
      if (call[i - 1] === ">" || call[i - 1] === "<" || call[i + 1] === ">") {
        word += c;
        inWord = true;
        continue;
      }
      endCommand();
      continue;
    }
    if (c === " " || c === "\t") {
      endWord();
      continue;
    }
    if (c === "(") {
      // A subshell's parenthesis is dropped; `()` marks a function.
      endWord();
      if (call[i + 1] === ")") {
        words.push("()");
        i++;
      }
      continue;
    }
    if (c === ")") {
      // Kept as a word of its own: it ends a subshell or a case pattern.
      endWord();
      words.push(")");
      continue;
    }
    if ((c === "{" || c === "}") && !inWord) {
      endWord();
      continue;
    }
    word += c;
    inWord = true;
  }
  endCommand();
  return commands;
}

const assignment = /^([A-Za-z_][A-Za-z0-9_]*)\+?=(.*)$/s;
// Words that lead into a command, and words that start a part of a loop or
// condition that runs no command of its own.
const leadingKeywords = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "time"]);
const noCommand = new Set(["for", "select", "done", "fi", "esac", "in"]);
const wordsInName: Record<string, number> = { git: 2, bun: 2, tmux: 2, gh: 3 };

function nameOf(words: string[]): string | null {
  const [first, ...rest] = words;
  if (!first) return null;
  const script = /\.(ts|tsx|js|mjs)$/;
  const file = first === "bun" ? rest[rest[0] === "run" ? 1 : 0] : undefined;
  if (file && script.test(file)) return file.split("/").pop()!;
  // A command run by its path is named by its file name, so the count
  // holds no local path.
  if (first.includes("/")) return first.split("/").pop() || null;
  const length = wordsInName[first] ?? 1;
  const name = [first];
  for (const word of rest) {
    // Only a word that looks like a subcommand: lowercase letters, digits
    // and hyphens. So a flag, a path, or an argument with a dot, a digit
    // first or a capital is never taken; a plain lowercase argument, such
    // as a folder named `src`, still is.
    if (name.length >= length || !/^[a-z][a-z0-9-]*$/.test(word)) break;
    if (first === "gh" && name.length === 2 && name[1] === "api" && word !== "graphql") break;
    name.push(word);
  }
  return name.join(" ");
}

// The distinct commands one shell call runs, named by their kind: the first
// word; two words for git, bun and tmux; three for gh, where `gh api` takes
// a third only when it is `graphql`. A command run by its path, and a
// script run with bun, is named by its file name. A later word is taken
// only when it looks like a subcommand, so a flag or a word with a slash
// never is; a plain lowercase argument, such as a folder named `src`, can
// be. Variable assignments in front of a command are skipped, and a
// variable set in the call is filled in where a later command uses it, as
// in `R=scripts/registry.ts; bun $R`.
export function commandsIn(call: string): string[] {
  return [...new Set(commandNames(call))];
}

// The name of each command one shell call runs, as commandsIn names them,
// in the order the call runs them, once for each command: so the last name
// is the last command's.
function commandNames(call: string): string[] {
  const names: string[] = [];
  const variables = new Map<string, string>();
  // In a case statement, the words up to `)` after `in` or `;;` are a
  // pattern, even across the `|` of its alternatives.
  let inPattern = false;
  for (let words of commandWords(call)) {
    if (words[0] === "esac") {
      inPattern = false;
      continue;
    }
    if (words[0] === ";;") {
      inPattern = true;
      continue;
    }
    if (words[0] === "case") {
      inPattern = true;
      words = words.slice(words.indexOf("in") + 1);
    }
    if (inPattern) {
      const close = words.indexOf(")");
      if (close < 0) continue;
      words = words.slice(close + 1);
      inPattern = false;
    }
    // Outside a pattern, `)` ends a subshell: nothing after it names the
    // command. A function definition, `f() { ... }`, names its body.
    if (words.includes(")")) words = words.slice(0, words.indexOf(")"));
    if (words[1] === "()") words = words.slice(2);
    let at = 0;
    for (; at < words.length; at++) {
      const set = assignment.exec(words[at]!);
      if (set) variables.set(set[1]!, set[2]!);
      else if (!leadingKeywords.has(words[at]!)) break;
    }
    if (noCommand.has(words[at] ?? "")) continue;
    const filled = words
      .slice(at)
      .map((word) =>
        word.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (whole, name) => variables.get(name) ?? whole),
      );
    const name = nameOf(filled);
    if (name) names.push(name);
  }
  return names;
}

export type CommandCount = {
  calls: number;
  failed: number;
  byCommand: Map<string, { calls: number; failed: number }>;
};

export function newCommandCount(): CommandCount {
  return { calls: 0, failed: 0, byCommand: new Map() };
}

// The commands of one shell call that its failure is charged to. A call
// that failed openly charges every command in it. A call that failed behind
// a pipe charges every command but the last one the call runs, which
// decided the exit and hid the failure, unless an earlier command of the
// call has the same name. When the pipe does not end the call, that is the
// command after it, not the last command of the pipe.
function chargedFor(command: string, outcome: Outcome | null): Set<string> {
  if (outcome === "error") return new Set(commandsIn(command));
  if (outcome !== "hidden") return new Set();
  const names = commandNames(command);
  return new Set(names.slice(0, -1));
}

// Add the shell calls in one transcript to a running count, each with
// whether it failed: openly, or behind a pipe where Claude Code marked it.
// A refused call is not a failure. Unlike scanLines, it reads sidechain
// records, so a subagent's transcript counts.
export function countCommands(lines: string[], count: CommandCount): void {
  for (const call of callsIn(lines, { sidechains: true })) {
    if (call.tool !== "Bash" || call.command === undefined) continue;
    count.calls++;
    const failed = call.outcome === "error" || call.outcome === "hidden";
    if (failed) count.failed++;
    const charged = chargedFor(call.command, call.outcome);
    for (const name of commandsIn(call.command)) {
      const entry = count.byCommand.get(name) ?? { calls: 0, failed: 0 };
      entry.calls++;
      if (charged.has(name)) entry.failed++;
      count.byCommand.set(name, entry);
    }
  }
}

async function main() {
  function fail(message: string): never {
    console.error(`retro-scan: ${message}`);
    process.exit(1);
  }

  const args = process.argv.slice(2);
  const scopeAt = args.indexOf("--scope");
  const scope = scopeAt >= 0 ? args[scopeAt + 1] : undefined;
  if (!scope) fail("--scope is required, for example --scope chapter-123");

  const registry = join(import.meta.dir, "registry.ts");
  const listed = await Bun.$`bun ${registry} list --scope ${scope} --all`.quiet().nothrow();
  if (listed.exitCode !== 0) fail(listed.stderr.toString().trim());
  const entries = JSON.parse(listed.stdout.toString()) as Entry[];
  if (entries.length === 0) fail(`no sessions are registered for ${scope}`);

  const configDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");

  async function findTranscript(sessionId: string): Promise<string | null> {
    const glob = new Bun.Glob(`projects/*/${sessionId}.jsonl`);
    for await (const path of glob.scan({ cwd: configDir, absolute: true })) return path;
    return null;
  }

  if (args.includes("--commands")) {
    const count = newCommandCount();
    let transcripts = 0;
    let subagentTranscripts = 0;
    let missing = 0;
    for (const entry of entries) {
      const path = await findTranscript(entry.sessionId);
      if (!path) {
        missing++;
        continue;
      }
      transcripts++;
      countCommands((await Bun.file(path).text()).split("\n"), count);
      // A subagent's transcript sits beside the session's own, in a folder
      // named after the session.
      const subagents = new Bun.Glob(`${entry.sessionId}/subagents/agent-*.jsonl`);
      for await (const agent of subagents.scan({ cwd: dirname(path), absolute: true })) {
        subagentTranscripts++;
        countCommands((await Bun.file(agent).text()).split("\n"), count);
      }
    }
    const byCommand = [...count.byCommand.entries()]
      .sort((a, b) => b[1].calls - a[1].calls || a[0].localeCompare(b[0]))
      .map(([command, { calls, failed }]) => ({ command, calls, failed }));
    const { calls, failed } = count;
    console.log(JSON.stringify({ transcripts, subagentTranscripts, missing, calls, failed, byCommand }, null, 2));
    return;
  }

  const report = [];
  for (const entry of entries) {
    const path = await findTranscript(entry.sessionId);
    if (!path) {
      report.push({ session: `${entry.role}-${entry.issue}`, transcript: null, note: "transcript not found" });
      continue;
    }
    const lines = (await Bun.file(path).text()).split("\n");
    report.push({
      session: `${entry.role}-${entry.issue}`,
      name: entry.name,
      transcript: path,
      ...scanLines(lines),
    });
  }

  console.log(JSON.stringify(report, null, 2));
}

if (import.meta.main) await main();
