// The watches of the session, on the engine: each saved in the mod's state
// and read on a timer of the mod, outside the model. A tick that finds
// something new no harness session made, or a PR that merged or closed,
// delivers one message: to the subagent that started the watch, or to the
// session as a prompt, which starts a turn once it is idle. Items count as
// seen only once a message about them is delivered.
//
// This file needs the engine, so it is tested through the module with
// `claude plugin test` (index.test.ts), not with bun.
import { atom, read, update, type EngineInterface, type Timer } from 'claude-code'
import type { Gh, Watch, Watches } from '../shared.ts'
import { endMessage, ids, newItems, wakeMessage } from './new-items.ts'
import { readView } from './read-view.ts'

type Saved = Record<string, Watch>

/** Every watch, by PR number. In the mod's state, so a reload keeps it; kept with the transcript, so a resume does too. */
export const WATCHES = atom({ plugin: 'tms-harness', key: 'watches' } as const, {} as Saved)

// The timers and the polls under way, of this copy of the module. A reload
// stops every timer and starts this map empty; session.start resumes them.
const timers = new Map<number, Timer>()
const polling = new Set<number>()
// The reads in a row that failed, by PR, and whether the session was told of them.
const failures = new Map<number, { count: number; told: boolean }>()

function save($: EngineInterface, change: (saved: Saved) => Saved): Promise<Saved> {
  return update($, WATCHES, change, { lasts: 'transcript' })
}

function stop(number: number): void {
  timers.get(number)?.cancel()
  timers.delete(number)
  failures.delete(number)
}

function start($: EngineInterface, gh: Gh, watch: Watch): void {
  stop(watch.number)
  timers.set(watch.number, $.clock.every(watch.intervalSeconds * 1000, () => void tick($, gh, watch.number)))
}

/**
 * Sends the message to the subagent that started the watch, or, when the
 * main conversation did or the subagent no longer receives it, as a prompt
 * to the session. Whether it was delivered.
 */
async function deliver($: EngineInterface, watch: Watch, text: string): Promise<boolean> {
  if (watch.agentId !== undefined) {
    try {
      const sent = await $.session.send({ to: { agentId: watch.agentId }, text })
      if (sent.isDelivered) return true
    } catch {
      // An agent the engine no longer knows: the session gets it instead.
    }
  }
  const submitted = await $.prompt.submit({ text })
  return submitted.drop === undefined
}

/** After this many reads in a row that fail, the session is told once, so a watch never fails unseen. */
export const FAILURES_TOLD = 3

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** One look at one PR. One poll per PR at a time: a tick that finds one under way does nothing. Never throws. */
export async function tick($: EngineInterface, gh: Gh, number: number): Promise<void> {
  if (polling.has(number)) return
  polling.add(number)
  try {
    await look($, gh, number)
  } catch (error) {
    // A failed delivery or save: nothing counts as seen, and the next tick tries again.
    $.ui.log(`pr_watch: #${number}: ${errorText(error)}`)
  } finally {
    polling.delete(number)
  }
}

async function look($: EngineInterface, gh: Gh, number: number): Promise<void> {
  const watch = (await read($, WATCHES))[number]
  if (watch === undefined) return stop(number)
  let view
  try {
    view = await readView(gh, number)
  } catch (error) {
    // GitHub or gh may be down for a while; the next tick reads again. A
    // watch that keeps failing says so once, and goes on trying.
    const why = errorText(error)
    $.ui.log(`pr_watch: #${number}: ${why}`)
    const failed = { count: (failures.get(number)?.count ?? 0) + 1, told: failures.get(number)?.told ?? false }
    failures.set(number, failed)
    if (failed.count >= FAILURES_TOLD && !failed.told) {
      const text = `The watch on PR #${number} has failed to read it ${failed.count} times in a row, and goes on trying every ${watch.intervalSeconds} seconds; call pr_unwatch to end it. The last failure: ${why}`
      failed.told = await deliver($, watch, text)
    }
    return
  }
  failures.delete(number)
  const fresh = newItems(view, watch.seen)
  const ended = view.state !== 'OPEN'
  if (fresh.length === 0 && !ended) return
  if (!(await deliver($, watch, ended ? endMessage(view, fresh) : wakeMessage(view, fresh)))) return
  if (ended) {
    stop(number)
    await save($, ({ [number]: _, ...rest }) => rest)
    return
  }
  const seen = [...new Set([...watch.seen, ...ids(view)])]
  await save($, saved => (saved[number] ? { ...saved, [number]: { ...saved[number], seen } } : saved))
}

/** The session's watches on this engine, as the pr tools' handlers use them. */
export function engineWatches($: EngineInterface, gh: Gh): Watches {
  return {
    get: async number => (await read($, WATCHES))[number],
    add: async watch => {
      await save($, saved => ({ ...saved, [watch.number]: watch }))
      start($, gh, watch)
    },
    remove: async number => {
      stop(number)
      let had = false
      await save($, saved => {
        had = saved[number] !== undefined
        const { [number]: _, ...rest } = saved
        return rest
      })
      return had
    },
  }
}

/** Starts the timer of every saved watch again: at session.start, so a reload or a resume keeps them. */
export async function resume($: EngineInterface, gh: Gh): Promise<void> {
  for (const watch of Object.values(await read($, WATCHES))) start($, gh, watch)
}
