import { realpathSync } from "node:fs";
import { version } from "../../../package.json";
import { getConfig } from "../../config";

/**
 * `tms agent setup`: instructions for a coding agent asked by its user to wire its harness into
 * tms, so they're written for that agent and stay harness-neutral.
 */
export function setup(): void {
  const problem = pathProblem();
  if (problem) console.log(`STOP: ${problem}\n`);
  console.log(instructions(getConfig().config.statusBar.enabled));
}

/** Hooks call bare `tms`, so it has to resolve to this program. */
function pathProblem(): string | null {
  const found = Bun.which("tms");
  if (!found) {
    return "`tms` isn't on PATH, so hooks calling it would do nothing. Don't wire anything yet: ask the user to install it (`bun run link` in the tms repo) and run this again.";
  }
  const compiled = Bun.main.includes("$bunfs");
  if (compiled && realpathSync(found) !== realpathSync(process.execPath)) {
    return `\`tms\` on PATH is ${found}, not this binary (${process.execPath}). It may be a different program. Don't wire anything yet: ask the user which \`tms\` hooks should call.`;
  }
  return null;
}

/** The Claude Code version the mod was tested on. Older ones with mods may work; none was tried. */
export const MOD_NEEDS = "2.1.332";

/**
 * tmux hooks that mark the pane a switch puts on screen as seen, for switches made outside tms.
 * Plain tmux commands, so a switch starts no process. Each takes a numbered slot of its own, so
 * it sits beside hooks the user already has and loading the lines again changes nothing. Only an
 * agent's pane in an attached session is marked.
 */
const SEEN_HOOKS = ["client-session-changed", "session-window-changed", "window-pane-changed", "client-attached"];
const AGENT_PANE = "#{&&:#{session_attached},#{!=:#{@agent_state},}}";
const MARK_SEEN = "set-option -p @agent_seen 1";
const SEEN_HOOK = `if -F '${AGENT_PANE}' '${MARK_SEEN}'`;
const hookLines = (command: string) => SEEN_HOOKS.map((hook) => `set-hook -g '${hook}[86]' "${command}"`);
export const SEEN_HOOK_LINES = hookLines(SEEN_HOOK);

/**
 * The status-bar summary call the seen hooks start, guarded like a harness hook so a server whose
 * PATH has no tms shows no error, and quiet, since run-shell would show its output in the pane.
 */
export const SUMMARY_CALL = "command -v tms >/dev/null 2>&1 && tms agent summary >/dev/null 2>&1 || true";

/**
 * The seen hooks with the status bar on. Looking at an unseen done pane is the one switch that
 * changes the summary, so only then do they mark the pane and start `tms agent summary` in the
 * background. Every other pane gets slice 1's command, which starts no process. The same slots as
 * SEEN_HOOK_LINES, so loading one variant replaces the other.
 */
const UNSEEN_DONE = "#{&&:#{session_attached},#{&&:#{==:#{@agent_state},done},#{!=:#{@agent_seen},1}}}";
const quoted = (command: string) => command.replaceAll('"', '\\"');
export const SUMMARY_HOOK_LINES = hookLines(
  quoted(`if -F '${UNSEEN_DONE}' '${MARK_SEEN} ; run-shell -b "${SUMMARY_CALL}"' "${SEEN_HOOK}"`),
);

/** The seen-hook lines that fit the config: with the summary call only when the status bar is on. */
export function seenHookLines(statusBar: boolean): string[] {
  return statusBar ? SUMMARY_HOOK_LINES : SEEN_HOOK_LINES;
}

/** The tmux line that shows the status-bar summary (see `statusBar` in the config). */
export const STATUS_LINE = "set-option -g status-right '#{@tms_status}'";

/** The key binding for `tms next` that the usage, the setup text and the README suggest. */
export const NEXT_BINDING = "bind-key N run-shell 'tms next'";

const guarded = (state: string) =>
  `command -v tms >/dev/null 2>&1 && tms agent status ${state} --source <harness> || true`;

export function instructions(statusBar = false): string {
  return `# Reporting agent state to tms (tms ${version})

tms is the user's tmux session picker. It marks each session with the state of the agents
running in it, so the user can see which sessions need them:

  ! waiting   blocked on the user: a permission prompt, a question, a choice (name in red)
  ✓ done      finished its turn; the result is ready to read
  ⋯ running   working; nothing for the user to do yet
  · idle      up, with nothing to read: just started, or the turn was interrupted

Your job: make your harness report these states automatically, using its own hook / event /
callback mechanism. Don't rely on remembering to run the commands yourself during work.

## Claude Code: install the tms mod first

If your harness is Claude Code, install the tms mod before wiring any hooks. It is a Claude Code
plugin that tms carries. It runs inside each session and reports what hooks can't see: an
interrupted turn, a dismissed or denied prompt, a permission prompt as it opens, and which
subagents are running. It needs Claude Code ${MOD_NEEDS} or later, the version it was tested on
(\`claude --version\`).

1. Unpack the mod. This prints its folder:

     tms agent mod path

2. Install it once per Claude config dir: the default one, and each one the user selects with
   $CLAUDE_CONFIG_DIR (step 2 under Steps below). Show the user the commands first.

     claude plugin install tms --marketplace "$(tms agent mod path)"
     CLAUDE_CONFIG_DIR=<dir> claude plugin install tms --marketplace "$(tms agent mod path)"

3. Sessions started from now on load it. A session that is already running, yours included,
   loads it when the user types /reload-plugins in it.
4. Check, inside tmux, in a session that has loaded it:

     tmux show-options -pv -t "$TMUX_PANE" @agent_mod

   This prints the mod's version, which is the tms version above. Nothing printed means the mod
   isn't reporting for that session.

After a tms upgrade, run \`tms agent mod path\` again: it replaces the folder with the new mod.
Sessions get it at their next start, or with /reload-plugins.

Hooks and the mod can be active together, and the mod wins: while it reports for a pane, tms
drops what hooks report for that pane. So keep the hooks, or wire them as described below, as
the fallback for sessions that run without the mod. Every other harness uses the hooks alone.

## tmux: mark panes the user looks at as seen

A finished turn shows as ✓ until the user has seen its pane, then as · idle. tms marks the pane
when the user switches with tms. For switches made with tmux itself (another session, window or
pane, or attaching), these lines mark it too. This applies to every harness.

${seenHookLines(statusBar)
  .map((line) => `    ${line}`)
  .join("\n")}

- Ask the user where they want them: their tmux config (~/.tmux.conf or
  ~/.config/tmux/tmux.conf), or a file that config loads with source-file. Show the lines and
  let the user add them, or add them only after the user agrees. tms doesn't edit the tmux config.
- Load them into the running server too: \`tmux source-file <that file>\`.
${
  statusBar
    ? `- The status bar is on (statusBar.enabled), so these lines also keep its summary fresh: when a
  switch shows a finished pane the user hasn't seen, they start \`tms agent summary\` in the
  background, guarded so a server without tms shows no error. Every other switch runs plain tmux
  commands and starts no process.`
    : `- They are plain tmux commands and start no process.`
}
- Each uses slot 86 of its hook, so hooks the user already has stay, and loading the lines again
  changes nothing. If the user already uses slot 86 of one of these hooks, pick another number.
- After turning the status bar on or off (statusBar.enabled), run \`tms agent setup\` again and
  replace these lines with the ones it prints, then load them: the lines differ by that setting,
  and use the same slots, so the new ones replace the old.
- Check: \`tmux show-hooks -g | grep agent_seen\` lists them.

## tmux: a key for the pane that needs the user

\`tms next\` switches to the pane that needs the user most (waiting, or done and not yet seen),
and pressing it again goes through the rest. Suggest a key for it:

    ${NEXT_BINDING}

Add it the same way as the lines above: where the user wants it, after they agree, then load
it with \`tmux source-file\`. \`N\` follows the prefix key; pick another if the user has \`N\` bound.

## tmux: show who needs the user in the status bar

Only if the user wants it: with \`statusBar.enabled\` set to true in the tms config, tms keeps
a summary such as \`!2 ✓1\` (two panes waiting, one finished and not yet seen) in the tmux option
@tms_status. This line shows it:

    ${STATUS_LINE}

If the user already has a status-right, add \`#{@tms_status}\` to it instead of replacing it.
It only reads an option, so a status refresh starts no process. Check with
\`tms agent summary\`, which rebuilds the summary and prints it.

## The command

  tms agent status running    # started or resumed work
  tms agent status waiting    # blocked until the user answers
  tms agent status done       # finished the turn
  tms agent status idle       # stopped with nothing to read (an interrupted turn), if your harness can tell
  tms agent status clear      # agent exited; drop the marker
  tms agent status            # print this pane's current state (for checking)
  tms --version               # the installed version, to compare with the one above

- It records the state on the tmux pane the agent runs in, taken from $TMUX_PANE. If your
  harness doesn't pass that variable to hooks, find the pane id another way and pass it:
  \`tms agent status --pane %86 running\`. Without either it does nothing.
- Always pass \`--source <harness>\`, a short lowercase name for your harness (e.g.
  "claude-code"), and leave the hook's stdin connected. The user can configure resolvers in
  tms: scripts that read the hook's payload from stdin and change the recorded state, for
  example turning "done" into "waiting" when the last message asks the user something. The
  source tells tms which of them apply.
- It is quick and always exits 0, so it can't block or fail a hook. Arguments after the state
  are ignored.
- Repeating the current state is a no-op, so calling "running" on every tool call is fine.
- If the agent dies without clearing (a crash, a kill), tms ignores the leftover marker once
  the pane is back at a shell prompt. If the pane closes, the marker goes with it.

## Write hooks in this portable form

Hook config often lives in dotfiles and gets committed and shared across machines, so:

- Call \`tms\` by name, never by an absolute path: paths differ between machines and users.
- Guard it, so machines without tms skip it instead of reporting a failing hook:

    ${guarded("running")}

- This is a shell command. If your harness runs hook commands without a shell, wrap it in
  \`sh -c '...'\`.
- Filtering on the event payload (see below) may need more than one line, e.g. a small script
  reading the payload from stdin. Keep it next to the hook config, call it by a path relative to
  that config or $HOME, guard the tms call the same way, and exit 0 whatever happens. If the
  script reads stdin itself, pipe the payload on to \`tms agent status\` so resolvers still
  get it.

## Map your harness's lifecycle events

| When                                                            | Run                            |
|-----------------------------------------------------------------|--------------------------------|
| The user submits a prompt                                       | status running                 |
| A tool call finishes (work resumed after an approval or answer) | status running                 |
| A subagent or background agent's tool call finishes             | status running --background    |
| The harness asks the user for permission                        | status waiting                 |
| A tool that asks the user a question starts                     | status waiting                 |
| A child task (subagent, delegated task) starts                  | task start --id-field <its id> |
| A child task ends                                               | task end --id-field <its id>   |
| The main agent's turn ends and it waits for the next prompt     | status done                    |
| The agent session ends                                          | status clear                   |

Every "Run" entry is a \`tms agent ...\` command in the guarded form above. Find the
equivalent events in your harness's documentation; names differ between harnesses. Get these
right, or sessions show the wrong state in common cases:

- Only permission requests and other prompts that wait for the user's input (dialogs asking
  for a value, a login, a confirmation) mean "waiting". Harnesses often send other
  notifications through the same event, such as an idle reminder after a while without input.
  Filter to the ones that block on the user (with a matcher, or by checking the event's
  payload); look up the full list of notification types rather than only the permission one.
  Mapping every notification to "waiting" turns a finished ✓ into ! some time later.
- Questions can be tool calls. If the agent asks the user things through a tool (a question or
  choice tool) rather than a permission prompt, no permission event fires. Set "waiting" when
  that tool starts, using the event that runs before a tool, matched to that tool's name.
  "Tool call finishes" then sets "running" again once the user answers.
- Only the main agent's turn end counts as "done". Subagents, delegated tasks or child agents
  often have their own "stopped" event; never map it to "done", or the session shows ✓ while
  the main agent is still working. It is the "child task ends" event below.
- Report subagent tool calls with --background. If the harness reports them through the same
  event as the main agent's (the payload usually names the agent or marks it as a subagent),
  call "tms agent status running --background" for those. A background report only moves the
  session on from "done": a subagent working after the main turn ended shows ⋯, but it never
  replaces "waiting", which still needs the user. Reporting them as plain "running" would turn
  ! into ⋯ while the user's answer is still needed. If the payload can't tell them apart, say so
  to the user and report them as plain "running" only from the main agent's events.
- If there's no event after a permission prompt is answered, "tool call finishes" covers it:
  without one, the session would stay "waiting" until the turn ends. If the harness has no
  event for permission prompts at all, wire the rest; "waiting" is then never shown.
- Child tasks drive the \`⋯ 2/5\` count (ready out of started) and keep the session ⋯ while
  they run, even after the main turn ends. Wire them if the harness has events for a child task
  starting and ending that carry the same id; skip both otherwise. If an end event can be
  missed (a cancelled task may send none) and the turn-end payload lists the child tasks still
  running, add \`--tasks-field <path to that list>\` to the turn-end call: tms then drops
  tasks not in the list. The list may hold ids, or objects with an "id" (and a "status", of
  which only "running" counts). If the list also holds other kinds of work (background shell
  commands, say) and its objects have a "type", add \`--tasks-type <the child tasks' type>\` so
  only child tasks count.

Expected, don't work around it: when the main turn ends while background work it started is
still running, the session shows ✓ until that work's next tool call reports in with
--background. Background work that fires no hooks at all (a background shell command, say)
leaves it at ✓.

## Steps

1. Identify your harness and where its user-level hook configuration lives. Prefer the
   user-level (global) config over a project's, so every session reports state.
2. Check for several configuration directories or profiles (for example one per client or
   account, chosen by an environment variable). Wire each of them, or the shared file they all
   load; otherwise sessions started under the other profiles report nothing. List what you
   found to the user.
3. Show the user the exact change before writing it, and merge with existing hooks rather than
   replacing them.
4. Check you're inside tmux: $TMUX_PANE must be set. If it's empty, tell the user: the hooks
   can still be wired, but they only report from sessions started inside tmux, and the checks
   below need one. Then check the command works: "tms agent status running" then
   "tms agent status" prints "running". Run "tms agent status clear" afterwards.
5. Check the hooks fire. Running the command by hand doesn't prove that. The harness may need a
   restart to load new hooks; tell the user if so. Then:
   - Print your pane id (echo $TMUX_PANE) and give the user this command to run from another
     pane once your turn has ended: "tms agent status --pane <id>". It should print "done".
   - At the start of your next turn, "tms agent status" should print "running" (the prompt
     hook fired).
   - If you wired a question tool, ask the user something with it and have them check
     "--pane <id>" shows "waiting" while it's open.
   - If the user has resolvers (agent.resolvers in "tms config show"), save a real payload
     from your harness to a file and run "tms agent status done --source <harness> --check
     < payload.json": it shows what each resolver decides, without recording anything.
6. Tell the user to open tms (it reads state when it opens) to see the markers.
`;
}
