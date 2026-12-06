# The tms mod

A Claude Code mod that reports each session's agent state to tms. It runs inside the session and
calls `tms agent status <state> --source claude-mod` on every change, with a JSON payload on stdin.
tms writes the state to the session's tmux pane, where the picker reads it. It also tells tms when
its agent session starts and ends, for the context history. The payloads and the pane options are
described in the main README under "Reports from the tms mod".

It sees what the Claude hooks miss: an Esc interrupt, a dismissed or denied prompt, and a
permission prompt as it opens. Hooks and the mod can be active together: tms drops hook reports
for a pane the mod reports for.

Tested on Claude Code 2.1.332. The mod API is early access and can change between releases.

## Installing

The tms binary carries the mod, at its own version:

```sh
claude plugin install tms --marketplace "$(tms agent mod path)"
```

Run it once per Claude config dir. `tms agent setup` prints the full steps.

## What it reports

| When | Report |
|---|---|
| The session starts | `idle` |
| A turn of the main loop starts | `running` |
| A question opens | `waiting` |
| A permission prompt has been open for 0.8 s | `waiting` |
| The prompt is answered: the tool starts | `running` |
| The prompt is dismissed or denied, and the turn ends with no text | `idle` |
| Esc interrupts the turn | `idle` |
| The turn ends | `done` |
| The turn ends while subagents still run | `running`, then `done` or `idle` when the last one ends |
| A subagent starts or ends | the state as it is, with the new list of subagents |
| The session ends | `clear` |
| `/clear` | `clear`, then `idle` with the new session id |

Every report carries the mod's version, the Claude session id, the Claude config dir, and:

- `tasks`: the ids of the subagents running now. tms shows them as a count, such as `1/2`.
- `why`: one line on why the pane is in its state. It is the question for a question, the tool's
  name for a permission prompt, and the last line of the final message for `done`. For `running`
  and `idle` it is empty.
- `message`: the final message, with `done` only. tms does not store it; a resolver can read it
  (the main README has an example that turns a plain-text question into `waiting`).

It reports nothing, and makes none of the calls below, outside tmux (no `$TMUX_PANE`) and in
non-interactive sessions. If `tms` can't be run three times in a row it stops trying for the
session.

## Starts and ends

Beside the reports, and not through the state machine, the mod tells tms about the agent session
itself, so that tms can record it in the context history:

| When | Call |
|---|---|
| The session starts, after its `idle` report; also when the mod is reloaded | `tms agent start --pane <pane>` |
| The session ends, before its `clear` report | `tms agent end --pane <pane>`, with the id of the session that ended |
| `/clear`, once the new session has its id, after its `idle` report | `tms agent start --pane <pane>`, with the new id |

The payload is `{ v, mod, session_id, config_dir, cwd }`, where `cwd` is the directory the session
started in. A repeated start is the same agent session to tms, so the mod keeps no track of what it
sent. A failed call counts towards giving up like a failed report, and is not tried again.

## Things to know

- **The 0.8 s before a permission prompt counts.** The engine's permission check says "ask" both
  when a prompt opens and when auto mode is about to allow the call by itself, and the mod can't
  read the permission mode. So it waits 0.8 s: if the tool has started or the classifier was asked
  by then, there was no prompt. In auto mode a decision that takes longer shows a short false
  `waiting`.
- **It hooks every tool call**, to see prompts open and close. The API notes that a hook on a tool
  call can turn off what carries a tool's output past the hook. Moving a running command to the
  background with ctrl+b was checked and still works.
- **Not reported:** `!` commands until they end, `/compact`, and `kill -9` (tms ignores the
  leftover state once the pane is back at a shell). A background shell still running after the
  turn ended shows as `done`.

## Developing

```sh
claude --plugin-dir mod          # load it from the checkout; edits reload when a turn ends
claude plugin validate mod
claude plugin test mod           # tests/*.test.ts, against a fake tms
```

`hooks/machine.ts` is the state machine, a pure function. `hooks/register.ts` turns engine events
into its events and runs `tms`. `bun test` in the repo root does not run the mod's tests.

When Claude Code loads the mod from this folder it writes type declarations to
`.claude-plugin/types/` (ignored by git); `tsc -p mod` then type-checks it.
