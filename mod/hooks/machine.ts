/**
 * The state machine: which state a session is in for tms, from the events the mod sees. Pure, so
 * the hooks module only translates engine events into these and sends what `step` reports.
 */
import type { Held, Machine, Reported } from '../types'

export type Event =
  /** The session is ready, or the mod was reloaded. */
  | { type: 'session.start' }
  /** A turn of the main loop started. */
  | { type: 'turn.start' }
  /** A question or a permission prompt is on screen; `why` is what it asks. */
  | { type: 'prompt.open'; id: string; why: string }
  /** A prompt's call went on (the tool starts) or ended; `isRejected` when it ended in an error. */
  | { type: 'prompt.close'; id: string; isRejected: boolean }
  /** A turn of the main loop ended. */
  | { type: 'turn.complete'; reason: string; answer: string }
  /** The subagents running now, after one started or ended. */
  | { type: 'tasks'; ids: string[] }
  /** The session ended (an exit, or a /clear). */
  | { type: 'session.end' }
  /** A /clear finished: a new session goes on in the same process. */
  | { type: 'session.clear' }

export const INITIAL: Machine = { reported: null, why: '', tasks: [], open: [], isRejected: false, held: null }

/** What goes to tms: the state, and the rest of the payload that changes with it. */
export type Report = {
  state: Reported | 'clear'
  /** One line on why the pane is in this state; empty removes the old line. */
  why: string
  tasks: string[]
  /** The final message, with a `done` only. */
  message?: string
}

export type Step = { machine: Machine; report: Report | null }

/** The machine after an event, and the report for tms, if there is something new to say. */
export function step(machine: Machine, event: Event): Step {
  switch (event.type) {
    case 'session.start':
      // A reload of the mod runs session.start again: say the turn's state again rather than
      // falling back to idle in the middle of a turn. The first report also marks the pane.
      return moved(machine, machine.reported ?? 'idle', machine.why, { isForced: true })
    case 'turn.start':
      return moved({ ...machine, open: [], isRejected: false, held: null }, 'running', '')
    case 'prompt.open':
      if (machine.open.some(prompt => prompt.id === event.id)) return { machine, report: null }
      return moved({ ...machine, open: [...machine.open, { id: event.id, why: event.why }] }, 'waiting', event.why)
    case 'prompt.close': {
      if (!machine.open.some(prompt => prompt.id === event.id)) return { machine, report: null }
      const open = machine.open.filter(prompt => prompt.id !== event.id)
      const next = { ...machine, open, isRejected: machine.isRejected || event.isRejected }
      const still = open.at(-1)

      return still ? moved(next, 'waiting', still.why) : moved(next, 'running', '')
    }
    case 'turn.complete': {
      // A dismissed or denied prompt ends the turn as an answer with no text, not as aborted.
      const isNothingToRead =
        event.reason === 'aborted' || (machine.isRejected && event.answer.trim() === '')
      const end: Held = isNothingToRead
        ? { state: 'idle', why: '', message: '' }
        : { state: 'done', why: lastLine(event.answer), message: event.answer }
      const next = { ...machine, open: [], isRejected: false }
      // Subagents in the background go on after the turn: the session is still working.
      if (machine.tasks.length > 0) return moved({ ...next, held: end }, 'running', '')

      return settled(next, end)
    }
    case 'tasks': {
      const ids = [...new Set(event.ids)].sort()
      if (ids.join('\n') === machine.tasks.join('\n')) return { machine, report: null }
      const next = { ...machine, tasks: ids }
      if (machine.held && ids.length === 0) return settled({ ...next, held: null }, machine.held)
      // Nothing was reported yet (or the last report didn't arrive): the next one carries the ids.
      if (machine.reported === null) return { machine: next, report: null }

      return moved(next, machine.reported, machine.why, { isForced: true })
    }
    case 'session.end':
      return { machine: INITIAL, report: { state: 'clear', why: '', tasks: [] } }
    case 'session.clear':
      // The new session's id can arrive after its first turn started: that turn's report stands.
      if (machine.reported !== null) return { machine, report: null }
      return moved(INITIAL, 'idle', '', { isForced: true })
  }
}

/** The ids of the subagents running now, from `$.agent.list()` and the event that made us look. */
export function runningIds(
  agents: readonly { id: string; status: string }[],
  change: { started?: string; ended?: string } = {},
): string[] {
  const ids = agents.filter(agent => RUNNING.has(agent.status)).map(agent => agent.id)
  // The list can be a step behind the event: a run that just started isn't in it yet, and one that
  // just ended may still read as running.
  if (change.started && !ids.includes(change.started)) ids.push(change.started)

  return ids.filter(id => id !== change.ended)
}

/** A teammate between turns (`idle`) isn't working, and the rest have ended. */
const RUNNING = new Set(['pending', 'running', 'waiting'])

/** The last line of a message that has text. */
export function lastLine(text: string): string {
  return text.trim().split('\n').at(-1)?.trim() ?? ''
}

/** The end of the main turn, reported: the final message goes with a `done`. */
function settled(machine: Machine, end: Held): Step {
  return moved(machine, end.state, end.why, { message: end.state === 'done' ? end.message : undefined })
}

/** Reports a state when it or its why line changed, or always with `isForced`. */
function moved(
  machine: Machine,
  state: Reported,
  why: string,
  options: { isForced?: boolean; message?: string } = {},
): Step {
  const isNew = options.isForced || machine.reported !== state || machine.why !== why
  const report: Report = { state, why, tasks: machine.tasks }
  if (options.message !== undefined) report.message = options.message

  return { machine: { ...machine, reported: state, why }, report: isNew ? report : null }
}
