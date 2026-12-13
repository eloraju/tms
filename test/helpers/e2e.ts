/**
 * For tests that need a real tmux server and the real CLI: a server of the test's own, never the
 * developer's, and a `tms` that runs this checkout against it with its own state and config.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const hasTmux = Bun.which("tmux") !== null;


/** This checkout's CLI. */
export const ENTRY = resolve(import.meta.dir, "../../src/index.ts");

export interface Ran {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface Server {
  /** The name given to `tmux -L`. */
  name: string;
  /** A temp directory of the server's own, removed by `kill()`, which is made even without tmux. */
  dir: string;
  /** Runs tmux on this server and returns its trimmed stdout. */
  tmux(...args: string[]): string;
  /** Runs tmux on this server and returns everything it printed, untrimmed. */
  run(...args: string[]): Ran;
  /** The server's socket. Needs a session to exist, since tmux starts the server with the first one. */
  socket(): string;
  kill(): void;
}

let servers = 0;

/**
 * An isolated tmux server: no config file, no `$TMUX` to follow back to the developer's server,
 * `/bin/sh` as the shell, and state and config directories of its own for any `tms` its hooks run.
 * `env` adds variables to what the server starts with, which its hooks and `run-shell` see.
 */
export function startServer(label: string, options: { env?: Record<string, string> } = {}): Server {
  // Test files share one process, so the pid alone does not keep two servers apart.
  const name = `${label}-${process.pid}-${++servers}`;
  const dir = mkdtempSync(join(tmpdir(), "tms-e2e-"));
  const env: Record<string, string | undefined> = {
    ...isolatedEnv(dir),
    ...options.env,
    TMUX: "",
    TMUX_PANE: "",
    SHELL: "/bin/sh",
  };
  const run = (...args: string[]): Ran => {
    const done = Bun.spawnSync(["tmux", "-L", name, "-f", "/dev/null", ...args], { env });
    return { exitCode: done.exitCode, stdout: done.stdout.toString(), stderr: done.stderr.toString() };
  };
  let socket = "";
  return {
    name,
    dir,
    run,
    tmux: (...args) => run(...args).stdout.trim(),
    socket() {
      if (socket) return socket;
      const found = run("display-message", "-p", "#{socket_path}").stdout.trim();
      // Without a socket of its own, tms would fall back to the developer's server.
      if (!found.endsWith(`/${name}`)) throw new Error(`the test's tmux server ${name} is not running`);
      return (socket = found);
    },
    /**
     * Stops the server and removes its socket, which tmux leaves behind, and its directory. Call it
     * whether or not tmux exists, so the directory goes in either case.
     */
    kill() {
      if (hasTmux) {
        const path = socket || run("display-message", "-p", "#{socket_path}").stdout.trim();
        run("kill-server");
        if (path.endsWith(`/${name}`)) rmSync(path, { force: true });
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export interface Cli {
  (...args: string[]): Promise<Ran>;
  /** The same call, with `stdin` written to its standard input. */
  withStdin(stdin: string, ...args: string[]): Promise<Ran>;
  /** `$XDG_STATE_HOME` of every call, the one given in `env` if any. */
  stateHome: string;
  /** `$TMS_CONFIG_PATH` of every call, the one given in `env` if any. The helper's own holds `{}`. */
  configPath: string;
}

/**
 * `tms` against `server`, with a fresh directory for its state, config and data inside the server's.
 * `session` makes each call come from inside that session, through `$TMUX_PANE`; `env` adds or
 * overrides variables.
 */
export function cli(server: Server, options: { session?: string; env?: Record<string, string> } = {}): Cli {
  const dir = mkdtempSync(join(server.dir, "cli-"));
  const stateHome = options.env?.XDG_STATE_HOME ?? join(dir, "state");
  const configPath = options.env?.TMS_CONFIG_PATH ?? join(dir, "config.json");
  // Sync, so that a test file can set up its runners at the top level.
  if (!options.env?.TMS_CONFIG_PATH) writeFileSync(configPath, "{}\n");
  const base = { ...isolatedEnv(dir), TMS_CONFIG_PATH: configPath };

  const call = async (stdin: string | undefined, args: string[]): Promise<Ran> => {
    const socket = server.socket();
    const pane = options.session
      ? server.tmux("display-message", "-p", "-t", `=${options.session}:`, "#{pane_id}")
      : "";
    if (options.session && !pane) throw new Error(`no session "${options.session}" on ${server.name}`);
    const proc = Bun.spawn(["bun", ENTRY, ...args], {
      env: { ...base, TMUX: `${socket},0,0`, TMUX_PANE: pane, ...options.env },
      ...(stdin === undefined ? {} : { stdin: new TextEncoder().encode(stdin) }),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { exitCode, stdout, stderr };
  };
  const tms = (...args: string[]) => call(undefined, args);
  const withStdin = (stdin: string, ...args: string[]) => call(stdin, args);
  return Object.assign(tms, { withStdin, stateHome, configPath });
}

/**
 * This process's environment with the directories tms writes to moved under `dir`. For calls that
 * need no server, such as ones from outside tmux; the caller removes `dir`.
 */
export function isolatedEnv(dir: string): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {
    ...process.env,
    XDG_STATE_HOME: join(dir, "state"),
    XDG_CONFIG_HOME: join(dir, "config"),
    // `tms agent mod path` unpacks the mod here.
    XDG_DATA_HOME: join(dir, "data"),
  };
  // Each would win over the XDG directories: $TMS_STATE_PATH once the store reads it (#73).
  delete out.TMS_STATE_PATH;
  delete out.TMS_CONFIG_PATH;
  return out;
}

/** Polls `check` every 10 ms until it holds or `ms` have passed; the last answer is returned. */
export async function until(check: () => boolean, ms = 3000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(10)) if (check()) return true;
  return check();
}

export interface Picker {
  /** The picker's screen as text, one line per row. */
  screen(): string;
  /** The picker's screen with its colours and styles, as tmux's capture-pane -e gives them. */
  styled(): string;
  /** Presses keys, by their tmux names: "C-t", "Enter", "j". */
  press(...keys: string[]): void;
  /** Pastes `text` as a terminal does, between the marks of a bracketed paste when the picker asked for them. */
  paste(text: string): void;
  /** Polls until the screen contains `text`; false when it never did. */
  shows(text: string, ms?: number): Promise<boolean>;
  /** Kills the picker's own server. The test's server stays the test's to kill. */
  close(): void;
}

/**
 * The real picker of this checkout, open on `server` with the state and config of `tms`. It runs in
 * a detached session of a second server, whose pane is the picker's terminal: `screen` reads that
 * pane and `press` types into it. `session` makes that session of `server` the picker's current
 * one. No client is attached to `server`, so selecting a session cannot switch to it. `env` adds
 * variables to the picker's own.
 */
export function picker(
  tms: Cli,
  server: Server,
  options: { session?: string; width?: number; height?: number; env?: Record<string, string> } = {},
): Picker {
  const pane = options.session
    ? server.tmux("display-message", "-p", "-t", `=${options.session}:`, "#{pane_id}")
    : "";
  if (options.session && !pane) throw new Error(`no session "${options.session}" on ${server.name}`);
  const env: Record<string, string> = {
    TMUX: `${server.socket()},0,0`,
    TMUX_PANE: pane,
    XDG_STATE_HOME: tms.stateHome,
    TMS_CONFIG_PATH: tms.configPath,
    ...options.env,
  };
  const screen = startServer("tms-picker");
  const command = [
    "env",
    ...Object.entries(env).map(([k, v]) => `${k}=${v}`),
    "bun",
    ENTRY,
  ].map(shellQuote).join(" ");
  const started = screen.run(
    "new-session", "-d", "-s", "picker",
    "-x", String(options.width ?? 120), "-y", String(options.height ?? 30),
    command,
  );
  if (started.exitCode !== 0) {
    screen.kill();
    throw new Error(`the picker did not start: ${started.stderr.trim()}`);
  }
  // Learnt now, so close() can remove the socket even after the picker exited and its server with it.
  screen.socket();
  // A picker that crashes leaves its pane, and with it what it printed, on the screen.
  screen.tmux("set-option", "-t", "=picker:", "remain-on-exit", "on");
  const read = () => screen.run("capture-pane", "-p", "-t", "=picker:").stdout;
  return {
    screen: read,
    styled: () => screen.run("capture-pane", "-p", "-e", "-t", "=picker:").stdout,
    press: (...keys) => {
      if (keys.length > 0) screen.tmux("send-keys", "-t", "=picker:", "--", ...keys);
    },
    paste: (text) => {
      screen.tmux("set-buffer", "-b", "pasted", text);
      screen.tmux("paste-buffer", "-d", "-p", "-b", "pasted", "-t", "=picker:");
    },
    shows: (text, ms) => until(() => read().includes(text), ms),
    close: () => screen.kill(),
  };
}

/**
 * Polls until `p` shows the contexts view: the screen's first line is the session pane's top border,
 * and its title is not the sessions view's, which always names the view. The contexts view's title is
 * empty at everything and says the scope when narrowed.
 */
export function showsContextsView(p: Picker, ms?: number): Promise<boolean> {
  return until(() => {
    const top = p.screen().split("\n")[0] ?? "";
    return top.startsWith("┌─") && !top.startsWith("┌─ all sessions ");
  }, ms);
}

const shellQuote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** The session pane's rows whole, the cursor marker first. */
function paneRows(screen: string): string[] {
  return screen
    .split("\n")
    .slice(1)
    .map((line) => line.split("│")[1] ?? "")
    .filter((line) => line.trim() !== "" && !line.includes("─"));
}

/**
 * Moves the picker's cursor to the visible row whose trimmed label (without cursor marker or status
 * column) satisfies `match`, by computing the row delta directly and sending one batch of keys.
 */
export async function goToRow(
  p: Picker,
  match: (rowLabel: string) => boolean,
  options: { up?: string; down?: string } = {},
): Promise<void> {
  const rows = () => paneRows(p.screen()).map((row) => row.replace(/\s{2,}[!·✓⋯].*$/, "").trimEnd());
  const cursor = (list: string[]) => list.findIndex((row) => row.startsWith("▌"));
  const targetOf = (list: string[]) => list.findIndex((row) => match(row.slice(1).trim()));
  const up = options.up ?? "Up";
  const down = options.down ?? "Down";

  if (
    !(await until(() => {
      const list = rows();
      return cursor(list) >= 0 && targetOf(list) >= 0;
    }))
  ) {
    throw new Error(`target row not visible:\n${p.screen()}`);
  }
  const list = rows();
  const delta = targetOf(list) - cursor(list);
  if (delta !== 0) p.press(...Array<string>(Math.abs(delta)).fill(delta > 0 ? down : up));
  if (
    !(await until(() => {
      const current = rows();
      const at = cursor(current);
      return at >= 0 && match(current[at]!.slice(1).trim());
    }))
  ) {
    throw new Error(`cursor did not reach target row:\n${p.screen()}`);
  }
}

/**
 * Unfolds every heading of the contexts view by key, the way the developer would, and puts the cursor
 * back on the row it started on. The picker opens with headings folded, except those above the current
 * session, so a test that reads rows under other headings unfolds them first.
 */
export async function unfoldAll(p: Picker): Promise<void> {
  const rows = () => paneRows(p.screen());
  const cursor = () => rows().findIndex((row) => row.startsWith("▌"));
  /**
   * A row without the cursor marker and the status column, which can change while the test runs, and
   * without a heading's fold mark and count, which unfolding changes.
   */
  const label = (row: string) =>
    row.slice(1).trim().replace(/\s{2,}.*$/, "").replace(/^[▾▸] /, "").replace(/ \(\d+\)$/, "");
  const moveTo = async (target: number) => {
    const delta = target - cursor();
    if (delta !== 0) p.press(...Array<string>(Math.abs(delta)).fill(delta > 0 ? "Down" : "Up"));
    if (!(await until(() => cursor() === target))) throw new Error(`the cursor did not reach row ${target}:\n${p.screen()}`);
  };

  if (!(await until(() => cursor() >= 0, 5000))) throw new Error(`the contexts view shows no cursor:\n${p.screen()}`);
  const start = label(rows()[cursor()]!);
  for (let folded = rows().findIndex((row) => /^.\s*▸ /.test(row)); folded >= 0; folded = rows().findIndex((row) => /^.\s*▸ /.test(row))) {
    await moveTo(folded);
    p.press("l");
    if (!(await until(() => /^.\s*▾ /.test(rows()[folded] ?? "")))) throw new Error(`row ${folded} did not unfold:\n${p.screen()}`);
  }
  await moveTo(rows().findIndex((row) => label(row) === start));
}

/**
 * The foreground colour in force at `index` of a row captured with its escape sequences: `r;g;b` for
 * a colour set as RGB, the SGR code for any other, and null for the terminal's own.
 */
export function foregroundAt(row: string, index: number): string | null {
  let fg: string | null = null;
  for (const m of row.slice(0, index).matchAll(/\x1b\[([\d;]*)m/g)) {
    const codes = m[1]!.split(";");
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i]!;
      if (code === "" || code === "0" || code === "39") fg = null;
      else if (code === "38" && codes[i + 1] === "2") {
        fg = codes.slice(i + 2, i + 5).join(";");
        i += 4;
      } else if (code === "38" && codes[i + 1] === "5") {
        fg = `5;${codes[i + 2]}`;
        i += 2;
      } else if (code === "48") i += codes[i + 1] === "2" ? 4 : 2;
      else if (/^(3[0-7]|9[0-7])$/.test(code)) fg = code;
    }
  }
  return fg;
}
