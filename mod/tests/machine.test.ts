import { describe, expect, test } from 'claude-code/testing'

import { INITIAL, lastLine, runningIds, step, type Event, type Report } from '../hooks/machine'
import type { Machine } from '../types'

/** Runs events in order and gives back what was reported, and the machine at the end. */
function run(events: Event[], from: Machine = INITIAL) {
  const full: Report[] = []
  let machine = from
  for (const event of events) {
    const stepped = step(machine, event)
    machine = stepped.machine
    if (stepped.report) full.push(stepped.report)
  }
  return { reports: full.map(report => report.state), full, machine }
}

const START: Event = { type: 'session.start' }
const ANSWER: Event = { type: 'turn.complete', reason: 'answer', answer: 'The spice must flow.' }

describe('the state machine', () => {
  test('a session starts idle, runs a turn and is done', async () => {
    expect(run([START, { type: 'turn.start' }, ANSWER]).reports).toEqual(['idle', 'running', 'done'])
  })

  test('a question waits until it is answered', async () => {
    const { reports } = run([
      START,
      { type: 'turn.start' },
      { type: 'prompt.open', id: 'q1', why: 'Bash' },
      { type: 'prompt.close', id: 'q1', isRejected: false },
      ANSWER,
    ])
    expect(reports).toEqual(['idle', 'running', 'waiting', 'running', 'done'])
  })

  test('a dismissed or denied prompt ends the turn idle, not done', async () => {
    const { reports } = run([
      START,
      { type: 'turn.start' },
      { type: 'prompt.open', id: 'p1', why: 'Bash' },
      { type: 'prompt.close', id: 'p1', isRejected: true },
      { type: 'turn.complete', reason: 'answer', answer: '' },
    ])
    expect(reports).toEqual(['idle', 'running', 'waiting', 'running', 'idle'])
  })

  test('a turn that goes on after a denied prompt and answers is done', async () => {
    const { reports } = run([
      START,
      { type: 'turn.start' },
      { type: 'prompt.open', id: 'p1', why: 'Bash' },
      { type: 'prompt.close', id: 'p1', isRejected: true },
      ANSWER,
    ])
    expect(reports.at(-1)).toBe('done')
  })

  test('a rejection is forgotten when the next turn starts', async () => {
    const { reports } = run([
      START,
      { type: 'turn.start' },
      { type: 'prompt.open', id: 'p1', why: 'Bash' },
      { type: 'prompt.close', id: 'p1', isRejected: true },
      { type: 'turn.complete', reason: 'answer', answer: '' },
      { type: 'turn.start' },
      { type: 'turn.complete', reason: 'answer', answer: '' },
    ])
    expect(reports.at(-1)).toBe('done')
  })

  test('an interrupted turn is idle', async () => {
    const { reports } = run([START, { type: 'turn.start' }, { type: 'turn.complete', reason: 'aborted', answer: '' }])
    expect(reports).toEqual(['idle', 'running', 'idle'])
  })

  test('stays waiting while another prompt is still open', async () => {
    const { reports } = run([
      START,
      { type: 'turn.start' },
      { type: 'prompt.open', id: 'p1', why: 'Bash' },
      { type: 'prompt.open', id: 'p2', why: 'Bash' },
      { type: 'prompt.close', id: 'p1', isRejected: false },
      { type: 'prompt.close', id: 'p2', isRejected: false },
    ])
    expect(reports).toEqual(['idle', 'running', 'waiting', 'running'])
  })

  test('closing a prompt that was never open reports nothing', async () => {
    const { reports } = run([START, { type: 'turn.start' }, { type: 'prompt.close', id: 'ls', isRejected: true }, ANSWER])
    expect(reports).toEqual(['idle', 'running', 'done'])
  })

  test('the session ending clears, and /clear then starts idle again', async () => {
    const { reports, machine } = run([START, { type: 'turn.start' }, { type: 'session.end' }, { type: 'session.clear' }])
    expect(reports).toEqual(['idle', 'running', 'clear', 'idle'])
    expect(machine).toEqual({ ...INITIAL, reported: 'idle' })
  })

  test('a /clear noticed after the first turn of the new session started changes nothing', async () => {
    const { reports } = run([START, { type: 'session.end' }, { type: 'turn.start' }, { type: 'session.clear' }])
    expect(reports).toEqual(['idle', 'clear', 'running'])
  })

  test('a reload in the middle of a turn repeats the state it was in', async () => {
    const midTurn = run([START, { type: 'turn.start' }, { type: 'prompt.open', id: 'q1', why: 'Bash' }]).machine
    const { reports, machine } = run([START], midTurn)
    expect(reports).toEqual(['waiting'])
    expect(machine).toEqual(midTurn)
  })

  test('a question waits with what it asks, and the line goes when it is answered', async () => {
    const { full } = run([
      START,
      { type: 'turn.start' },
      { type: 'prompt.open', id: 'q1', why: 'Which house holds the spice contract?' },
      { type: 'prompt.close', id: 'q1', isRejected: false },
    ])
    expect(full.map(report => report.why)).toEqual(['', '', 'Which house holds the spice contract?', ''])
  })

  test('with two prompts open, closing the newer one shows the older one again', async () => {
    const { full } = run([
      START,
      { type: 'turn.start' },
      { type: 'prompt.open', id: 'p1', why: 'Bash' },
      { type: 'prompt.open', id: 'p2', why: 'Write' },
      { type: 'prompt.close', id: 'p2', isRejected: false },
    ])
    expect(full.map(report => `${report.state} ${report.why}`)).toEqual(['idle ', 'running ', 'waiting Bash', 'waiting Write', 'waiting Bash'])
  })

  test('done carries the final message, and its last line as the why', async () => {
    const answer = 'The harvest is in.\n\nShall I send the carryall back?\n'
    const { full } = run([START, { type: 'turn.start' }, { type: 'turn.complete', reason: 'answer', answer }])
    expect(full.at(-1)).toEqual({ state: 'done', why: 'Shall I send the carryall back?', tasks: [], message: answer })
  })

  test('only done carries a message', async () => {
    const { full } = run([START, { type: 'turn.start' }, { type: 'turn.complete', reason: 'aborted', answer: 'Half a thought' }])
    expect(full.every(report => !('message' in report))).toBe(true)
    expect(full.at(-1)).toEqual({ state: 'idle', why: '', tasks: [] })
  })

  test('a subagent starting or ending is reported with the state as it is', async () => {
    const { full } = run([
      START,
      { type: 'turn.start' },
      { type: 'tasks', ids: ['agent-atreides'] },
      { type: 'tasks', ids: ['agent-atreides', 'agent-harkonnen'] },
      { type: 'tasks', ids: ['agent-harkonnen'] },
    ])
    expect(full.slice(2)).toEqual([
      { state: 'running', why: '', tasks: ['agent-atreides'] },
      { state: 'running', why: '', tasks: ['agent-atreides', 'agent-harkonnen'] },
      { state: 'running', why: '', tasks: ['agent-harkonnen'] },
    ])
  })

  test('the same subagents again report nothing', async () => {
    const { full } = run([START, { type: 'tasks', ids: ['b', 'a'] }, { type: 'tasks', ids: ['a', 'b', 'a'] }])
    expect(full).toHaveLength(2)
  })

  test('a turn that ends with subagents running stays running until the last one ends, then is done', async () => {
    const { full } = run([
      START,
      { type: 'turn.start' },
      { type: 'tasks', ids: ['agent-atreides', 'agent-harkonnen'] },
      ANSWER,
      { type: 'tasks', ids: ['agent-harkonnen'] },
      { type: 'tasks', ids: [] },
    ])
    expect(full.slice(3)).toEqual([
      { state: 'running', why: '', tasks: ['agent-harkonnen'] },
      { state: 'done', why: 'The spice must flow.', tasks: [], message: 'The spice must flow.' },
    ])
    expect(full).toHaveLength(5)
  })

  test('an interrupted turn with a subagent still running is idle once that ends', async () => {
    const { reports } = run([
      START,
      { type: 'turn.start' },
      { type: 'tasks', ids: ['agent-atreides'] },
      { type: 'turn.complete', reason: 'aborted', answer: '' },
      { type: 'tasks', ids: [] },
    ])
    expect(reports).toEqual(['idle', 'running', 'running', 'idle'])
  })

  test('a new turn forgets how the last one ended', async () => {
    const { reports } = run([
      START,
      { type: 'turn.start' },
      { type: 'tasks', ids: ['agent-atreides'] },
      ANSWER,
      { type: 'turn.start' },
      { type: 'tasks', ids: [] },
    ])
    expect(reports).toEqual(['idle', 'running', 'running', 'running'])
  })

  test('the session ending clears the subagents too', async () => {
    const { full, machine } = run([START, { type: 'tasks', ids: ['agent-atreides'] }, { type: 'session.end' }])
    expect(full.at(-1)).toEqual({ state: 'clear', why: '', tasks: [] })
    expect(machine).toEqual(INITIAL)
  })
})

describe('runningIds', () => {
  const agents = [
    { id: 'agent-atreides', status: 'running' },
    { id: 'agent-harkonnen', status: 'completed' },
    { id: 'agent-corrino', status: 'idle' },
    { id: 'agent-fenring', status: 'waiting' },
  ]

  test('keeps the agents that are working', async () => {
    expect(runningIds(agents)).toEqual(['agent-atreides', 'agent-fenring'])
  })

  test('counts one that just started before the list has it', async () => {
    expect(runningIds(agents, { started: 'agent-ix' })).toEqual(['agent-atreides', 'agent-fenring', 'agent-ix'])
  })

  test('drops one that just ended while the list still has it running', async () => {
    expect(runningIds(agents, { ended: 'agent-atreides' })).toEqual(['agent-fenring'])
  })
})

describe('lastLine', () => {
  test('is the last line with text', async () => {
    expect(lastLine('Done.\n\n  Which sietch next?  \n\n')).toBe('Which sietch next?')
    expect(lastLine('')).toBe('')
  })
})
