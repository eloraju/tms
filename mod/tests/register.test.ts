import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const PANE = '%7'
const SESSION = '7c9e6679-7425-40de-944b-e07fc1f90ae7'

type Call = { state: string; argv: readonly string[]; payload: Record<string, unknown> }
/** A `tms agent start` or `end` call: the event, the rest of its argv, and its payload. */
type Told = { event: string; argv: readonly string[]; payload: Record<string, unknown> }

/**
 * Stands for the engine beneath the mod: an environment, a session id and a fake `tms`. A run
 * that `isCut` says yes to is abandoned, as the engine abandons one that Esc interrupts.
 */
function engine(
  on: On,
  env: Record<string, string> = { TMUX_PANE: PANE, HOME: '/home/paul' },
  isCut: (state: string) => boolean = () => false,
) {
  const calls: Call[] = []
  const told: Told[] = []
  const order: string[] = []
  let session = SESSION
  let agents: { id: string; status: string }[] = []
  on('agent.list', () => ({ value: agents as never }))
  mock.env(on, env)
  on('session.id', () => ({ value: session }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('process.run', (_, e) => {
    if (e.argv[2] !== 'status') {
      order.push(e.argv[2] ?? '')
      told.push({ event: e.argv[2] ?? '', argv: e.argv, payload: JSON.parse(e.init?.stdin ?? '{}') })
      return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (isCut(e.argv[3] ?? '')) throw new Error('aborted')
    order.push(e.argv[3] ?? '')
    calls.push({ state: e.argv[3] ?? '', argv: e.argv, payload: JSON.parse(e.init?.stdin ?? '{}') })
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return {
    /** The state reports, in the order they were sent. */
    calls,
    /** The `agent start` and `agent end` calls, in the order they were sent. */
    told,
    /** Every call, as its state for a report and its event for the others. */
    order,
    states: () => calls.map(call => call.state),
    /** The session id the engine answers from now on. */
    becomeSession: (id: string) => {
      session = id
    },
    /** The agents `$.agent.list()` answers from now on. */
    list: (now: { id: string; status: string }[]) => {
      agents = now
    },
  }
}

const START = { cwd: '/home/paul/arrakis', surface: 'terminal', isInteractive: true } as const
const turn = { text: 'Survey the sietch.', turnId: 't1' }
const done = { answer: 'The spice must flow.', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' } as const

/** A check that asks is answered by this, so the call goes on to the test's own tool.call hook. */
const ALLOWED = { decision: { behavior: 'allow' } } as const
const JUDGED = { tool: 'Bash', input: { command: 'ls' }, tool_use_id: 'b1' }

test('a session start reports idle, with who is reporting', async ($, on) => {
  const tms = engine(on)

  await $.session.start(START)

  expect(tms.calls).toHaveLength(1)
  expect(tms.calls[0]?.argv).toEqual(['tms', 'agent', 'status', 'idle', '--source', 'claude-mod', '--pane', PANE])
  expect(tms.calls[0]?.payload).toEqual({
    v: 1,
    mod: '0.2.0',
    session_id: SESSION,
    config_dir: '/home/paul/.claude',
    why: '',
    tasks: [],
  })
})

test('the config dir is the one the session runs with', async ($, on) => {
  const tms = engine(on, { TMUX_PANE: PANE, HOME: '/home/paul', CLAUDE_CONFIG_DIR: '/home/paul/caladan' })

  await $.session.start(START)

  expect(tms.calls[0]?.payload.config_dir).toBe('/home/paul/caladan')
})

test('a turn reports running, then done', async ($, on) => {
  const tms = engine(on)

  await $.session.start(START)
  await $.turn.start(turn)
  await $.turn.complete(done)

  expect(tms.states()).toEqual(['idle', 'running', 'done'])
})

test('a subagent starting and ending is reported as tasks, with the state as it is', async ($, on) => {
  const tms = engine(on)

  await $.session.start(START)
  await $.turn.start(turn)
  await $.turn.start({ ...turn, turnId: 's1', agentId: 'agent-atreides' })
  // The list still has it running at the moment its turn ends.
  tms.list([{ id: 'agent-atreides', status: 'running' }])
  await $.turn.complete({ ...done, turnId: 's1', agentId: 'agent-atreides' })

  expect(tms.states()).toEqual(['idle', 'running', 'running', 'running'])
  expect(tms.calls.map(call => call.payload.tasks)).toEqual([[], [], ['agent-atreides'], []])
})

test('with two background subagents the turn stays running until both have ended, then is done', async ($, on) => {
  const tms = engine(on)
  const subagent = (id: string) => ({ ...done, turnId: id, agentId: id, answer: 'Report.' })

  await $.session.start(START)
  await $.turn.start(turn)
  await $.turn.start({ ...turn, turnId: 'agent-atreides', agentId: 'agent-atreides' })
  tms.list([{ id: 'agent-atreides', status: 'running' }])
  await $.turn.start({ ...turn, turnId: 'agent-harkonnen', agentId: 'agent-harkonnen' })
  tms.list([
    { id: 'agent-atreides', status: 'running' },
    { id: 'agent-harkonnen', status: 'running' },
  ])
  await $.turn.complete(done)
  expect(tms.states().at(-1)).toBe('running')

  tms.list([
    { id: 'agent-atreides', status: 'completed' },
    { id: 'agent-harkonnen', status: 'running' },
  ])
  await $.turn.complete(subagent('agent-atreides'))
  tms.list([
    { id: 'agent-atreides', status: 'completed' },
    { id: 'agent-harkonnen', status: 'completed' },
  ])
  await $.turn.complete(subagent('agent-harkonnen'))

  expect(tms.calls.slice(2).map(call => [call.state, call.payload.tasks])).toEqual([
    ['running', ['agent-atreides']],
    ['running', ['agent-atreides', 'agent-harkonnen']],
    ['running', ['agent-harkonnen']],
    ['done', []],
  ])
  expect(tms.calls.at(-1)?.payload.message).toBe('The spice must flow.')
})

test('done carries the final message and its last line; other reports carry no message', async ($, on) => {
  const tms = engine(on)
  const answer = 'The harvest is in.\n\nShall I send the carryall back?'

  await $.session.start(START)
  await $.turn.start(turn)
  await $.turn.complete({ ...done, answer })

  expect(tms.calls.map(call => call.payload.message)).toEqual([undefined, undefined, answer])
  expect(tms.calls.map(call => call.payload.why)).toEqual(['', '', 'Shall I send the carryall back?'])
})

test('a question waits with the question as the why', async ($, on) => {
  const tms = engine(on)
  on('tool.call', () => ({ result: {} }))

  await $.session.start(START)
  await $.turn.start(turn)
  await $.tool.call({
    tool: 'AskUserQuestion',
    tool_use_id: 'q1',
    questions: [{ question: 'Which house holds the spice contract?' }],
  } as never)

  expect(tms.calls.map(call => call.payload.why)).toEqual(['', '', 'Which house holds the spice contract?', ''])
})

test('a question waits while it is open and runs on once answered', async ($, on) => {
  const tms = engine(on)
  let during: string[] = []
  on('tool.call', () => {
    during = tms.states()
    return { result: {} }
  })

  await $.session.start(START)
  await $.turn.start(turn)
  await $.tool.call({ tool: 'AskUserQuestion', tool_use_id: 'q1', questions: [] } as never)

  expect(during).toEqual(['idle', 'running', 'waiting'])
  expect(tms.states()).toEqual(['idle', 'running', 'waiting', 'running'])
})

test('a dismissed question leaves the pane idle when the turn ends', async ($, on) => {
  const tms = engine(on)
  on('tool.call', () => ({ isError: true, result: 'dismissed' }))

  await $.session.start(START)
  await $.turn.start(turn)
  await $.tool.call({ tool: 'AskUserQuestion', tool_use_id: 'q1', questions: [] } as never)
  await $.turn.complete({ ...done, answer: '' })

  expect(tms.states()).toEqual(['idle', 'running', 'waiting', 'running', 'idle'])
})

test('an ordinary tool call reports nothing', async ($, on) => {
  const tms = engine(on)
  on('tool.call', () => ({ result: {} }))

  await $.session.start(START)
  await $.turn.start(turn)
  await $.tool.call({ tool: 'Bash', tool_use_id: 'b1', command: 'ls' })

  expect(tms.states()).toEqual(['idle', 'running'])
})

test('a permission prompt waits once it has stood for a moment, and a denial ends idle', async ($, on) => {
  const tms = engine(on)
  const clock = mock.clock(on)
  let during: string[] = []
  on('tool.check', () => ({ decision: 'ask' }))
  // The person looks at the prompt for a second, then says no.
  on('classic.PermissionRequest', async () => {
    await clock.advance(1000)
    await clock.settle()
    during = tms.states()
    return { decision: { behavior: 'deny' } } as const
  })

  await $.session.start(START)
  await $.turn.start(turn)
  const ran = await $.tool.call({ tool: 'Bash', tool_use_id: 'b1', command: 'rm -rf sietch' })
  await $.turn.complete({ ...done, answer: '' })

  expect(ran.isError).toBe(true)
  expect(during).toEqual(['idle', 'running', 'waiting'])
  expect(tms.states()).toEqual(['idle', 'running', 'waiting', 'running', 'idle'])
  expect(tms.calls[2]?.payload.why).toBe('Bash')
})

// With a tool.run hook in the test, the kit raises check and run itself, as the engine does: the
// PermissionRequest hook stands for the person (or auto mode) deciding, tool.run for the tool.

test('an allowed prompt is running from the moment the tool starts, not when it ends', async ($, on) => {
  const tms = engine(on)
  const clock = mock.clock(on)
  let during: string[] = []
  on('tool.check', () => ({ decision: 'ask' }))
  on('classic.PermissionRequest', async () => {
    await clock.advance(1000)
    return ALLOWED
  })
  on('tool.run', () => {
    during = tms.states()
    return { result: {} }
  })

  await $.session.start(START)
  await $.turn.start(turn)
  await $.tool.call({ tool: 'Bash', tool_use_id: 'b1', command: './harvest.sh' })

  expect(during).toEqual(['idle', 'running', 'waiting', 'running'])
  expect(tms.states()).toEqual(['idle', 'running', 'waiting', 'running'])
})

test('in auto mode an ask settled without the classifier is no prompt, however long the tool runs', async ($, on) => {
  const tms = engine(on)
  const clock = mock.clock(on)
  on('tool.check', () => ({ decision: 'ask' }))
  on('classic.PermissionRequest', async () => {
    await clock.advance(500)
    return ALLOWED
  })
  on('tool.run', async () => {
    await clock.advance(60_000)
    return { result: {} }
  })

  await $.session.start(START)
  await $.turn.start(turn)
  await $.tool.call({ tool: 'Bash', tool_use_id: 'b1', command: './harvest.sh' })

  expect(tms.states()).toEqual(['idle', 'running'])
})

test('a question stays open while its own tool runs', async ($, on) => {
  const tms = engine(on)
  let during: string[] = []
  on('tool.run', () => {
    during = tms.states()
    return { result: {} }
  })

  await $.session.start(START)
  await $.turn.start(turn)
  await $.tool.call({ tool: 'AskUserQuestion', tool_use_id: 'q1', questions: [] } as never)

  expect(during).toEqual(['idle', 'running', 'waiting'])
  expect(tms.states()).toEqual(['idle', 'running', 'waiting', 'running'])
})

test('in auto mode an ask the classifier allows is no prompt', async ($, on) => {
  const tms = engine(on)
  const clock = mock.clock(on)
  let isJudged = false
  on('tool.check', () => ({ decision: 'ask' }))
  on('classic.PermissionRequest', () => ALLOWED)
  on('tool.judge', () => ({ decision: 'allow' }))
  // The test's own handle on the engine raises the judge, as auto mode does after an ask.
  on('tool.call', async () => {
    await $.tool.judge(JUDGED)
    isJudged = true
    await clock.advance(1000)
    return { result: {} }
  })

  await $.session.start(START)
  await $.turn.start(turn)
  await $.tool.call({ tool: 'Bash', tool_use_id: 'b1', command: 'ls' })

  expect(isJudged).toBe(true)
  expect(tms.states()).toEqual(['idle', 'running'])
})

test('in auto mode an ask the classifier passes on to the person is a prompt', async ($, on) => {
  const tms = engine(on)
  mock.clock(on)
  let during: string[] = []
  on('tool.check', () => ({ decision: 'ask' }))
  on('classic.PermissionRequest', () => ALLOWED)
  on('tool.judge', () => ({ decision: 'ask' }))
  on('tool.call', async () => {
    await $.tool.judge(JUDGED)
    during = tms.states()
    return { result: {} }
  })

  await $.session.start(START)
  await $.turn.start(turn)
  await $.tool.call({ tool: 'Bash', tool_use_id: 'b1', command: 'ls' })

  expect(during).toEqual(['idle', 'running', 'waiting'])
  expect(tms.states()).toEqual(['idle', 'running', 'waiting', 'running'])
})

test('Esc leaves the pane idle', async ($, on) => {
  const tms = engine(on)

  await $.session.start(START)
  await $.turn.start(turn)
  await $.turn.complete({ ...done, answer: '', isAborted: true, reason: 'aborted' })

  expect(tms.states()).toEqual(['idle', 'running', 'idle'])
})

test('the session ending clears the pane', async ($, on) => {
  const tms = engine(on)

  await $.session.start(START)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: SESSION, resume: {} } as never)

  expect(tms.states()).toEqual(['idle', 'clear'])
})

test('/clear clears, then reports idle once the new session has its id', async ($, on) => {
  const tms = engine(on)
  const clock = mock.clock(on)

  await $.session.start(START)
  await $.session.end({ reason: 'clear', sessionId: SESSION, resume: {} } as never)
  expect(tms.states()).toEqual(['idle', 'clear'])

  tms.becomeSession('after-clear')
  await clock.advance(150)
  await clock.settle()

  expect(tms.states()).toEqual(['idle', 'clear', 'idle'])
  expect(tms.calls[2]?.payload.session_id).toBe('after-clear')
})

test('after /clear the next turn is reported, with the new session id', async ($, on) => {
  const tms = engine(on)
  const clock = mock.clock(on)

  await $.session.start(START)
  await $.session.end({ reason: 'clear', sessionId: SESSION, resume: {} } as never)
  tms.becomeSession('after-clear')
  await $.turn.start(turn)
  await clock.advance(150)
  await clock.settle()

  expect(tms.states()).toEqual(['idle', 'clear', 'running'])
  expect(tms.calls[2]?.payload.session_id).toBe('after-clear')
})

test('a session start is told to tms, with the directory, after the idle report', async ($, on) => {
  const tms = engine(on)

  await $.session.start(START)

  expect(tms.states()).toEqual(['idle'])
  expect(tms.told).toEqual([
    {
      event: 'start',
      argv: ['tms', 'agent', 'start', '--pane', PANE],
      payload: { v: 1, mod: '0.2.0', session_id: SESSION, config_dir: '/home/paul/.claude', cwd: '/home/paul/arrakis' },
    },
  ])
  expect(tms.order).toEqual(['idle', 'start'])
})

test('a session end is told to tms before the clear report, with the id of the session that ended and its directory', async ($, on) => {
  const tms = engine(on)

  await $.session.start(START)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: SESSION, resume: {} } as never)

  expect(tms.states()).toEqual(['idle', 'clear'])
  expect(tms.order).toEqual(['idle', 'start', 'end', 'clear'])
  expect(tms.told.map(call => call.argv)).toEqual([
    ['tms', 'agent', 'start', '--pane', PANE],
    ['tms', 'agent', 'end', '--pane', PANE],
  ])
  expect(tms.told[1]?.payload).toEqual({
    v: 1,
    mod: '0.2.0',
    session_id: SESSION,
    config_dir: '/home/paul/.claude',
    cwd: '/home/paul/arrakis',
  })
})

test('/clear ends one agent session and starts the next, with the new id and the same directory', async ($, on) => {
  const tms = engine(on, { TMUX_PANE: PANE, HOME: '/home/paul', CLAUDE_CONFIG_DIR: '/home/paul/caladan' })
  const clock = mock.clock(on)

  await $.session.start(START)
  await $.session.end({ reason: 'clear', sessionId: SESSION, resume: {} } as never)
  tms.becomeSession('after-clear')
  await clock.advance(150)
  await clock.settle()

  expect(tms.states()).toEqual(['idle', 'clear', 'idle'])
  expect(tms.told.map(call => [call.event, call.payload.session_id, call.payload.cwd, call.payload.config_dir])).toEqual([
    ['start', SESSION, '/home/paul/arrakis', '/home/paul/caladan'],
    ['end', SESSION, '/home/paul/arrakis', '/home/paul/caladan'],
    ['start', 'after-clear', '/home/paul/arrakis', '/home/paul/caladan'],
  ])
})

test('a /clear whose new id never arrives starts no agent session', async ($, on) => {
  const tms = engine(on)
  const clock = mock.clock(on)

  await $.session.start(START)
  await $.session.end({ reason: 'clear', sessionId: SESSION, resume: {} } as never)
  await clock.advance(5000)
  await clock.settle()

  expect(tms.told.map(call => call.event)).toEqual(['start', 'end'])
})

test('a start with no session id is not told', async ($, on) => {
  const tms = engine(on)
  tms.becomeSession('')

  await $.session.start(START)

  expect(tms.told).toEqual([])
})

test('a reload of the mod tells the start again', async ($, on) => {
  const tms = engine(on)

  await $.session.start(START)
  await $.session.start(START)

  expect(tms.told.map(call => [call.event, call.payload.session_id])).toEqual([
    ['start', SESSION],
    ['start', SESSION],
  ])
})

test('outside tmux nothing is reported', async ($, on) => {
  const tms = engine(on, { HOME: '/home/paul' })

  await $.session.start(START)
  await $.turn.start(turn)
  await $.turn.complete(done)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: SESSION, resume: {} } as never)

  expect(tms.calls).toEqual([])
  expect(tms.told).toEqual([])
})

test('a non-interactive session reports nothing', async ($, on) => {
  const tms = engine(on)

  await $.session.start({ ...START, isInteractive: false })
  await $.turn.start(turn)
  await $.turn.complete(done)
  await $.session.end({ reason: 'other', sessionId: SESSION, resume: {} } as never)

  expect(tms.calls).toEqual([])
  expect(tms.told).toEqual([])
})

test('a tms that cannot be run is given up on after a few tries, and never fails a hook', async ($, on) => {
  let runs = 0
  mock.env(on, { TMUX_PANE: PANE, HOME: '/home/paul' })
  on('session.id', () => ({ value: SESSION }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('process.run', () => {
    runs++
    throw new Error('spawn tms ENOENT')
  })

  await $.session.start(START)
  const started = await $.turn.start(turn)
  await $.turn.complete(done)
  await $.turn.start({ ...turn, turnId: 't2' })
  await $.turn.complete({ ...done, turnId: 't2' })

  expect(started).toEqual({ turnId: 't1' })
  expect(runs).toBe(3)
})

test('a report cut short by Esc is not taken for a missing tms: the turn still ends idle', async ($, on) => {
  let isClosing = false
  const tms = engine(on, undefined, state => isClosing && state === 'running')
  on('tool.call', () => {
    isClosing = true
    return { isError: true, result: 'dismissed' }
  })

  await $.session.start(START)
  await $.turn.start(turn)
  await $.tool.call({ tool: 'AskUserQuestion', tool_use_id: 'q1', questions: [] } as never)
  await $.turn.complete({ ...done, answer: '' })

  expect(tms.states()).toEqual(['idle', 'running', 'waiting', 'idle'])
})

test('a report that failed is sent again even when the state repeats', async ($, on) => {
  let cuts = 1
  const tms = engine(on, undefined, state => state === 'running' && cuts-- > 0)

  await $.session.start(START)
  await $.turn.start(turn)
  await $.turn.start({ ...turn, turnId: 't2' })

  expect(tms.states()).toEqual(['idle', 'running'])
})
