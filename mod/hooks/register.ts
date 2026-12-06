/**
 * The tms mod: reports this session's agent state to tms (the tmux session picker) on every
 * change, by running `tms agent status <state> --source claude-mod` with a JSON payload on stdin.
 * tms writes it to the session's tmux pane. The contract is in tms issue #15; the README says
 * what is reported when.
 *
 * The mod sees what hooks miss: an Esc interrupt, a dismissed or denied prompt, and a permission
 * prompt as it opens. It stays thin: no interface, one `tms` call per change, and it does nothing
 * outside tmux, in a non-interactive session, or when `tms` can't be run.
 *
 * Beside the reports, and not through the state machine, it tells tms when an agent session starts
 * and ends (`tms agent start|end`), so that tms can record it in the context history.
 */
import { atom, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import { INITIAL, runningIds, step, type Event, type Report } from './machine'
import { MOD_VERSION } from './version'

// In `$.state`, so a reload of the mod in the middle of a turn keeps the turn's state.
const machine = atom({ plugin: 'tms', key: 'machine' } as const, INITIAL, { shape: 'machine-2' })

/**
 * `tool.check` saying `ask` doesn't mean a prompt opens: in auto mode the call is then allowed
 * with no prompt, by the classifier (`tool.judge`) or without it, about half a second later. The
 * mod can't read the permission mode, so an ask counts as a prompt once this long has passed with
 * no judge asked and the tool not started. A real prompt shows as waiting this much late.
 */
const PROMPT_GRACE_MS = 800

/** Asks that may become prompts, by tool call id, while their grace time runs. */
const pending = new Map<string, Timer>()

/**
 * Reports go out: an interactive session in a tmux pane. Settled at session.start, and kept here
 * rather than in `$.state` because a /clear wipes that while the process and its pane go on.
 */
let isActive = false

/**
 * The directory the session runs in, from session.start, for the end and for the start after a
 * /clear. A reload of the mod runs session.start again, which sets it again.
 */
let cwd = ''

/** After a /clear the new session's id arrives a moment later: how often to look, and how long. */
const CLEAR_POLL_MS = 100
const CLEAR_TRIES = 20

/** Events are handled one at a time, in the order they arrived, so reports leave in order too. */
let queue: Promise<void> = Promise.resolve()

/**
 * Reports in a row that failed. One can fail when Esc abandons it; after a few with none arriving
 * `tms` isn't there to run, and the mod stops trying for this session.
 */
let failures = 0
const MAX_FAILURES = 3

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    isActive = e.isInteractive && Boolean(await $.env.get('TMUX_PANE').catch(() => undefined))
    cwd = e.cwd ?? ''
    await handle($, { type: 'session.start' })
    // A reload runs this again; tms takes a repeated start as the same agent session.
    await tell($, 'start', await $.session.id().catch(() => ''))

    return started
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId) await look($, { started: e.agentId })
    else await handle($, { type: 'turn.start' })

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId) {
      await look($, { ended: e.agentId })
    } else {
      // Look first, so a turn that leaves subagents running isn't reported as done in between.
      await look($)
      await handle($, { type: 'turn.complete', reason: e.reason, answer: e.answer })
    }

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    // The end first: on an exit every session.end hook shares one short time limit, and a pane
    // back at its shell drops a leftover state on its own, while a lost end is not made up.
    await tell($, 'end', e.sessionId)
    await handle($, { type: 'session.end' })
    const ended = await next(e)
    // After a /clear the same process goes on as a new session, with a new id.
    if (e.reason === 'clear') await announceNewSession($, e.sessionId, CLEAR_TRIES)

    return ended
  })

  on('tool.call', async ($, e, next) => {
    const id = e.tool_use_id ?? ''
    if (String(e.tool) === 'AskUserQuestion') await handle($, { type: 'prompt.open', id, why: questionOf(e) })
    const ran = await next(e)
    forget(id)
    const isRejected = !e.agentId && (ran.isError === true || ran.deny !== undefined)
    await handle($, { type: 'prompt.close', id, isRejected })

    return ran
  }).catch(passOn)

  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    const id = e.tool_use_id
    if (verdict.decision === 'ask' && id && !e.op && !pending.has(id)) {
      const timer = $.clock.after(PROMPT_GRACE_MS, () => {
        if (pending.get(id) !== timer) return
        pending.delete(id)
        void handle($, { type: 'prompt.open', id, why: String(e.tool) })
      })
      pending.set(id, timer)
    }

    return verdict
  }).catch(passOn)

  on('tool.run', async ($, e, next) => {
    // The call was allowed and the tool starts: if it had a prompt, that is answered. The question
    // tool is the exception: running it is what shows the question.
    if (String(e.tool) !== 'AskUserQuestion') {
      const id = e.tool_use_id ?? ''
      forget(id)
      await handle($, { type: 'prompt.close', id, isRejected: false })
    }

    return next(e)
  }).catch(passOn)

  on('tool.judge', async ($, e, next) => {
    forget(e.tool_use_id)
    const verdict = await next(e)
    // The classifier left it to the person: now the prompt is real.
    if (verdict.decision === 'ask') await handle($, { type: 'prompt.open', id: e.tool_use_id, why: String(e.tool) })

    return verdict
  }).catch(passOn)
}

/** The mod only watches these events: if a hook of its own fails, the call goes on as if unhooked. */
const passOn = <E, R>(_: EngineInterface, e: E, next: (e: E) => R): R => next(e)

/** The first question of a question call, as the why line. */
function questionOf(e: object): string {
  const questions = (e as { questions?: unknown }).questions
  const first: unknown = Array.isArray(questions) ? questions[0] : undefined
  const question = (first as { question?: unknown } | undefined)?.question

  return typeof question === 'string' ? question : ''
}

/** Asks the engine which subagents run now, after one started or ended, and reports a change. */
async function look($: EngineInterface, change: { started?: string; ended?: string } = {}): Promise<void> {
  if (!isActive) return
  const agents = await $.agent.list().catch(() => null)
  // Without the list, only what the event itself says is known: leave the rest as it was.
  if (agents) await handle($, { type: 'tasks', ids: runningIds(agents, change) })
}

function forget(id: string): void {
  pending.get(id)?.cancel()
  pending.delete(id)
}

/**
 * Reports idle for the session a /clear started, once it has an id of its own, and tells tms that
 * it started. If no new id arrives the idle report still goes out, but no start: the id is not new.
 */
async function announceNewSession($: EngineInterface, endedId: string, tries: number): Promise<void> {
  const id = await $.session.id().catch(() => endedId)
  if (id === endedId && tries > 0) {
    $.clock.after(CLEAR_POLL_MS, () => void announceNewSession($, endedId, tries - 1))

    return
  }
  await handle($, { type: 'session.clear' })
  if (id !== endedId) await tell($, 'start', id)
}

/**
 * Tells tms that the agent session `sessionId` started or ended in this pane, in turn with the
 * reports. Never rejects. A call that fails counts towards giving up, and is not tried again.
 */
function tell($: EngineInterface, event: 'start' | 'end', sessionId: string): Promise<void> {
  // Without an id tms records nothing, so the call would be wasted.
  if (!isActive || !sessionId) return Promise.resolve()
  queue = queue.then(async () => {
    await run($, ['agent', event], { session_id: sessionId, cwd })
  }).catch(() => {})

  return queue
}

/** Feeds an event to the machine and sends what it reports. Never rejects: a hook must not fail. */
function handle($: EngineInterface, event: Event): Promise<void> {
  if (!isActive) return Promise.resolve()
  queue = queue.then(async () => {
    let report: Report | null = null
    await update($, machine, current => {
      const stepped = step(current, event)
      report = stepped.report

      return stepped.machine
    })
    if (report && !(await send($, report))) {
      // Not delivered (Esc abandons a run in flight): forget it, so the next report goes out even
      // when it repeats this state.
      await update($, machine, current => ({ ...current, reported: null }))
    }
  }).catch(() => {})

  return queue
}

/** Runs `tms` with a report. False when the report didn't arrive. */
async function send($: EngineInterface, report: Report): Promise<boolean> {
  return run($, ['agent', 'status', report.state, '--source', 'claude-mod'], {
    session_id: await $.session.id(),
    why: report.why,
    tasks: report.tasks,
    message: report.message,
  })
}

/**
 * Runs `tms <args> --pane <pane>` with the version 1 payload on stdin: the mod's version, the
 * config dir, and `fields`, which carry the session id. False when the call didn't arrive.
 */
async function run(
  $: EngineInterface,
  args: string[],
  fields: { session_id: string } & Record<string, unknown>,
): Promise<boolean> {
  if (failures >= MAX_FAILURES) return false
  const pane = await $.env.get('TMUX_PANE')
  if (!pane) return false
  const home = (await $.env.get('HOME')) ?? ''
  const payload = {
    v: 1,
    mod: MOD_VERSION,
    config_dir: (await $.env.get('CLAUDE_CONFIG_DIR')) || `${home}/.claude`,
    ...fields,
  }
  try {
    const ran = await $.process.run(['tms', ...args, '--pane', pane], {
      stdin: JSON.stringify(payload),
      timeoutMs: 5000,
    })

    // tms exits 0 whatever it is told.
    failures = ran.exitCode === 0 ? 0 : failures + 1

    return ran.exitCode === 0
  } catch {
    failures++

    return false
  }
}
