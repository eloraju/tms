// The rule behind the hook that refuses a direct run of tms: a run of the
// product's CLI must set its state path and its tmux server on that same
// command, so that it cannot reach the developer's real store or sessions.
//
// It steers a session to the right command; it is not a sandbox. A run that
// is not direct, such as `sh -c "…"`, `eval`, an alias, a script or
// `bun src/index.ts`, is not seen.
//
// The hooks module imports this file, so it imports nothing.

const NEEDED = ["TMS_STATE_PATH", "TMUX"] as const;

/** Words before the program that run it, and options of their own. */
const PREFIXES = new Set(["!", "{", "if", "then", "elif", "else", "do", "while", "until", "time", "command", "exec", "nohup", "builtin"]);

/** `env`'s options that take the next word as their value. */
const ENV_VALUE_OPTIONS = new Set(["-C", "-P", "-S", "--chdir"]);

/** `timeout`'s options that take the next word as their value. */
const TIMEOUT_VALUE_OPTIONS = new Set(["-s", "-k", "--signal", "--kill-after"]);

const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;

/** Where a `$(` or a backtick at `start` ends: the index of its closer. */
function substitutionEnd(text: string, start: number): number {
  if (text[start] === "`") {
    for (let i = start + 1; i < text.length; i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === "`") return i;
    }
    return text.length;
  }
  // `start` is the opening parenthesis, which the loop steps past.
  let depth = 1;
  let quote: '"' | "'" | null = null;
  for (let i = start + 1; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if (c === "\\") i++;
    else if (c === '"' || c === "'") quote = c;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i;
  }
  return text.length;
}

/**
 * The word that ends a heredoc whose `<<` ends at `start`, read as bash
 * reads it: quotes and backslashes are taken off, so `\\EOF`, `'EOF'` and
 * `E"OF"` all end at a line `EOF`. `end` is the index after the word.
 */
function heredocDelimiter(text: string, start: number): { word: string; end: number } | undefined {
  let i = start;
  if (text[i] === "-") i++;
  while (text[i] === " " || text[i] === "\t") i++;
  let word = "";
  const begin = i;
  while (i < text.length && !/[\s;&|<>()]/.test(text[i]!)) {
    const c = text[i]!;
    if (c === "'" || c === '"') {
      const close = text.indexOf(c, i + 1);
      const stop = close === -1 ? text.length : close;
      word += text.slice(i + 1, stop);
      i = stop + 1;
    } else if (c === "\\" && i + 1 < text.length) {
      word += text[i + 1];
      i += 2;
    } else {
      word += c;
      i++;
    }
  }
  return i === begin ? undefined : { word, end: i };
}

/**
 * Splits a command into its parts on `&&`, `||`, `;`, `|`, `|&`, a lone
 * `&`, `(`, `)` and newlines, outside quotes. A heredoc's body is not a
 * part. The text inside `$(…)` and backticks, which runs too, is split the
 * same way and its parts follow.
 */
export function parts(command: string): string[] {
  const out: string[] = [];
  const nested: string[] = [];
  const heredocs: { word: string; isTabbed: boolean }[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  const cut = () => {
    out.push(current);
    current = "";
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (c === "\\" && command[i + 1] === "\n" && quote !== "'") {
      i++;
      continue;
    }
    if (quote === "'") {
      current += c;
      if (c === "'") quote = null;
      continue;
    }
    if ((c === "$" && command[i + 1] === "(") || c === "`") {
      const end = substitutionEnd(command, c === "`" ? i : i + 1);
      nested.push(command.slice(c === "`" ? i + 1 : i + 2, end));
      current += command.slice(i, end + 1);
      i = end;
      continue;
    }
    if (quote === '"') {
      current += c;
      if (c === "\\" && i + 1 < command.length) current += command[++i];
      else if (c === '"') quote = null;
      continue;
    }
    if (c === "\\" && i + 1 < command.length) {
      current += c + command[++i];
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      current += c;
      continue;
    }
    if (c === "<" && command[i + 1] === "<" && command[i + 2] !== "<" && command[i - 1] !== "<") {
      const delimiter = heredocDelimiter(command, i + 2);
      if (delimiter) {
        heredocs.push({ word: delimiter.word, isTabbed: command[i + 2] === "-" });
        current += command.slice(i, delimiter.end);
        i = delimiter.end - 1;
        continue;
      }
    }
    if (c === "\n") {
      cut();
      for (const { word, isTabbed } of heredocs.splice(0)) {
        // Skip the body, up to and with the line that ends it.
        while (i < command.length) {
          const next = command.indexOf("\n", i + 1);
          const end = next === -1 ? command.length : next;
          const line = command.slice(i + 1, end);
          i = end;
          if ((isTabbed ? line.replace(/^\t+/, "") : line) === word) break;
        }
      }
      continue;
    }
    const pair = command.slice(i, i + 2);
    if (pair === "&&" || pair === "||" || pair === "|&") {
      cut();
      i++;
      continue;
    }
    if (c === "&" && (command[i - 1] === ">" || command[i - 1] === "<" || command[i + 1] === ">")) {
      current += c;
      continue;
    }
    if (c === ";" || c === "|" || c === "&" || c === "(" || c === ")") {
      cut();
      continue;
    }
    current += c;
  }
  cut();
  return [...out.map(p => p.trim()).filter(p => p !== ""), ...nested.flatMap(parts)];
}

/** The words of one part, with quotes taken off. */
function words(part: string): string[] {
  const out: string[] = [];
  let word = "";
  let inWord = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < part.length; i++) {
    const c = part[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < part.length) word += part[++i];
      else word += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      inWord = true;
    } else if (c === "\\" && i + 1 < part.length) {
      word += part[++i];
      inWord = true;
    } else if (/\s/.test(c)) {
      if (inWord) out.push(word);
      word = "";
      inWord = false;
    } else {
      word += c;
      inWord = true;
    }
  }
  if (inWord) out.push(word);
  return out;
}

/** A value that sets the variable to something of its own: not empty, and not the variable it had. */
function isOwnValue(name: string, value: string): boolean {
  return value !== "" && !value.includes(`$${name}`) && !value.includes(`\${${name}`);
}

/** Whether a part runs tms directly, and if so whether it sets both on itself. */
function judge(part: string): { isDirect: boolean; isIsolated: boolean } {
  const ws = words(part);
  const set = new Map<string, string>();
  let i = 0;
  const skipOptions = () => {
    while (ws[i]?.startsWith("-")) i++;
  };
  while (i < ws.length) {
    const w = ws[i]!;
    const assignment = ASSIGNMENT.exec(w);
    if (assignment) {
      set.set(assignment[1]!, assignment[2]!);
      i++;
    } else if (PREFIXES.has(w)) {
      i++;
      const options = i;
      skipOptions();
      // `command -v tms` and `command -V tms` only look tms up, as `which` does.
      if (w === "command" && ws.slice(options, i).some(o => /^-[a-zA-Z]*[vV]/.test(o))) {
        return { isDirect: false, isIsolated: false };
      }
    } else if (w === "timeout") {
      i++;
      while (ws[i]?.startsWith("-")) i += TIMEOUT_VALUE_OPTIONS.has(ws[i]!) ? 2 : 1;
      i++; // the duration
    } else if (w === "env" || w.endsWith("/env")) {
      i++;
      while (i < ws.length) {
        const o = ws[i]!;
        if (o === "-" || o === "-i" || o === "--ignore-environment") {
          set.clear();
          i++;
        } else if (o === "-u" || o === "--unset") {
          set.delete(ws[i + 1] ?? "");
          i += 2;
        } else if (o.startsWith("--unset=")) {
          set.delete(o.slice("--unset=".length));
          i++;
        } else if (o.startsWith("-u")) {
          set.delete(o.slice(2));
          i++;
        } else if (ENV_VALUE_OPTIONS.has(o)) {
          i += 2;
        } else if (o.startsWith("-")) {
          i++;
        } else if (ASSIGNMENT.test(o)) {
          const [, name, value] = ASSIGNMENT.exec(o)!;
          set.set(name!, value!);
          i++;
        } else break;
      }
    } else break;
  }
  const program = ws[i];
  const isDirect = program === "tms" || (program?.endsWith("/tms") ?? false);
  const isIsolated = NEEDED.every(name => set.has(name) && isOwnValue(name, set.get(name)!));
  return { isDirect, isIsolated };
}

/**
 * The refusal for a Bash command that runs tms directly without setting
 * TMS_STATE_PATH and TMUX on that same command, or undefined when it may run.
 */
export function refusal(command: string): string | undefined {
  const bad = parts(command).filter(part => {
    const { isDirect, isIsolated } = judge(part);
    return isDirect && !isIsolated;
  });
  if (bad.length === 0) return undefined;
  const named = bad.map(p => `\`${p}\``).join(", ");
  return (
    `Refused: ${named} runs tms directly, which could reach the developer's real tmux server and state. ` +
    `Set TMS_STATE_PATH and TMUX on that same command, as in ` +
    `\`TMS_STATE_PATH=/tmp/<dir>/state.db TMUX=/tmp/<dir>/sock,0,0 tms …\`, ` +
    `or run it through the test helper (test/helpers/e2e.ts). An export earlier does not count.`
  );
}
