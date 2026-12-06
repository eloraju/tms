// What the groups of the harness share: the gh and git runners, built on
// the engine's process runner, a tool's typed input, and how a tool's
// handler is answered or refused.
//
// The mod's module imports this file through each group's tools, so it imports
// nothing but files of the mod: a hooks module may import only its own
// files by relative path, and has no Node APIs. Runners that use `Bun.$`
// live in the tests' helpers, never here.

/** What a runner returns: the exit code and both outputs, never a throw. */
export type Ran = { exitCode: number; stdout: string; stderr: string };

export type Gh = (args: string[]) => Promise<Ran>;

/** Runs git in one working folder. */
export type Git = (args: string[]) => Promise<Ran>;

/** What a handler is given to reach GitHub and the repository. */
export type Runners = { gh: Gh; git: Git };

/** The message of anything thrown. */
export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ---- the engine's runners ----

/** What the handlers are given of the engine. */
export type Engine = {
  process: {
    run: (
      argv: readonly string[],
      init?: { timeoutMs?: number },
    ) => Promise<{ exitCode: number; stdout: string; stderr: string; isStdoutTruncated?: boolean }>;
  };
};

// Listing every thread of a large PR takes several GitHub calls, and a push
// or a fetch can be slow; this bounds each one call.
export const TIMEOUT_MS = 120_000;

/** Said when the engine rejects a run: the command did not start, or ran out of time. */
export const STOPPED = "did not start, or was stopped before it ended";

/** The exit code of a run the engine rejected: no program exits with it, so no command reads it as an answer. */
export const STOPPED_EXIT = -1;

/** The exit code of a run whose output the engine cut at its limit: a list read from it would be short without saying so. */
export const CUT_EXIT = -2;

/**
 * A runner for one program on the engine's process runner, in the session's
 * working folder. Like every runner it never throws: a run the engine
 * rejects is a failed run, with STOPPED_EXIT and the reason on standard
 * error, so each command handles it as it handles any failure. A run whose
 * output the engine cut at its limit fails the same way, with CUT_EXIT: a
 * command that reads it line by line would take a short list for the whole.
 */
function engineRunner($: Engine, program: string): (args: string[]) => Promise<Ran> {
  return async (args) => {
    try {
      const ran = await $.process.run([program, ...args], { timeoutMs: TIMEOUT_MS });
      if (ran.isStdoutTruncated) {
        return { exitCode: CUT_EXIT, stdout: "", stderr: `the output of ${program} ${args.slice(0, 2).join(" ")} is too long to read whole` };
      }
      return { exitCode: ran.exitCode, stdout: ran.stdout, stderr: ran.stderr };
    } catch (error) {
      return { exitCode: STOPPED_EXIT, stdout: "", stderr: `${program} ${args.slice(0, 2).join(" ")} ${STOPPED}: ${message(error)}` };
    }
  };
}

/** The gh and git runners on the engine, both in the session's working folder. */
export function engineRunners($: Engine): Runners {
  return { gh: engineRunner($, "gh"), git: engineRunner($, "git") };
}

// ---- a tool ----

export type Input = Record<string, unknown>;

/** A watch on one PR, as it is saved: what pr_watch starts and each tick reads. */
export type Watch = {
  number: number;
  intervalSeconds: number;
  /** The subagent that started it, which its messages go to; absent for the main conversation. */
  agentId?: string;
  /** The ids of the items already delivered or there when the watch began. */
  seen: string[];
};

/** The session's watches, kept by the engine: the one part of a call a handler cannot do with gh and git. */
export type Watches = {
  get: (number: number) => Promise<Watch | undefined>;
  /** Saves the watch and starts its timer; a watch on the same PR is replaced. */
  add: (watch: Watch) => Promise<void>;
  /** Stops the watch's timer and forgets it; false when there was none. */
  remove: (number: number) => Promise<boolean>;
};

/** Watches where the engine keeps none, as in a command's own tests: every use throws. */
export const NO_WATCHES: Watches = {
  get: async () => {
    throw new Error("no watches are kept here");
  },
  add: async () => {
    throw new Error("no watches are kept here");
  },
  remove: async () => {
    throw new Error("no watches are kept here");
  },
};

/** What a handler is given of the call beyond its input. */
export type Call = {
  /** The subagent the call came from; absent for the main conversation. */
  agentId?: string;
  watches: Watches;
};

/** One tool: what the model sees, and the handler that answers it. */
export type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Calls the command with the typed input; what it returns is the answer, what it throws the refusal. */
  handler: (runners: Runners, input: Input, call: Call) => Promise<unknown>;
  /**
   * For a tool that writes: what to check before calling it again when a
   * run was stopped, since it may already have written. Absent for a read.
   */
  beforeRetry?: string;
};

// The engine checks a call against the tool's schema; these keep a handler
// from going on with a value of the wrong type if it does not.

/** A whole number from 1 up. */
export function wholeNumber(input: Input, key: string): number {
  const value = input[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new Error(`${key} must be a whole number from 1 up, got ${JSON.stringify(value) ?? "nothing"}`);
  }
  return value;
}

/** A whole number from 1 up, or undefined when it is not given. */
export function maybeWholeNumber(input: Input, key: string): number | undefined {
  return input[key] == null ? undefined : wholeNumber(input, key);
}

/** A string that is not empty. */
export function text(input: Input, key: string): string {
  const value = input[key];
  if (typeof value !== "string" || value === "") {
    throw new Error(`${key} must be a string that is not empty, got ${JSON.stringify(value) ?? "nothing"}`);
  }
  return value;
}

/** A string that is not empty, or undefined when it is not given. */
export function maybeText(input: Input, key: string): string | undefined {
  return input[key] == null ? undefined : text(input, key);
}

/** A list of strings. */
export function texts(input: Input, key: string): string[] {
  const value = input[key];
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
    throw new Error(`${key} must be a list of strings, got ${JSON.stringify(value) ?? "nothing"}`);
  }
  return value;
}

// ---- the answer and the refusal ----

/** What the model reads of a handler's answer: a plain answer as it is, anything else as JSON. */
export function answer(out: unknown): string {
  return typeof out === "string" ? out : JSON.stringify(out, null, 2);
}

/**
 * What the model reads when a handler threw: the tool's name and the
 * message, and for a tool that writes, when a run was stopped, what to check
 * before calling it again.
 */
export function refusal(tool: Tool, said: string): string {
  const text = `${tool.name}: ${said.trim() || "its handler failed without saying why"}`;
  if (tool.beforeRetry === undefined || !said.includes(STOPPED)) return text;
  return `${text}. If it was stopped, it may already have written, so ${tool.beforeRetry}`;
}

/** Answers a call as the mod's module does, for the tests: `{ result }`, or `{ deny }` when the handler throws. */
export async function serve(
  tool: Tool,
  runners: Runners,
  input: Input,
  call: Call = { watches: NO_WATCHES },
): Promise<{ result: string } | { deny: string }> {
  try {
    return { result: answer(await tool.handler(runners, input, call)) };
  } catch (error) {
    return { deny: refusal(tool, message(error)) };
  }
}
