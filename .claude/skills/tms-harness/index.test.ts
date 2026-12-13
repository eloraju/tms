// The mod's module. Run with `claude plugin test .claude/skills/tms-harness`;
// `bun test` skips this file (see pathIgnorePatterns in bunfig.toml), and
// the commands' own tests are the *.spec.ts files beside them.
//
// Nothing sits beneath the mod here: the hooks below stand for the engine.
// The one on `process.run` stands for gh and git, so no test starts a
// process or reaches GitHub, and every run the handlers make is recorded.
import { expect, mock, test } from 'claude-code/testing'
import { MARK } from './comments/mark.ts'
import { REPLY_WORDS } from './threads/shared.ts'

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const

type Run = { argv: readonly string[] }
type Spec = { name: string; description: string; inputSchema: any; isDeferred?: unknown }
type Exit = { exitCode: number; stdout: string; stderr: string }

const ok = (stdout = ''): Exit => ({ exitCode: 0, stdout, stderr: '' })

/** Stands in for the engine. Each run is recorded in `runs` and answered by `answer`. */
function standIn(on: any, answer: (argv: readonly string[]) => Exit | { deny: string } = () => ok()) {
  const runs: Run[] = []
  const specs: Spec[] = []
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('tool.register', (_: unknown, e: Spec) => {
    specs.push(e)
    return { value: { tool: `mcp__tms-harness__${e.name}` } }
  })
  on('process.run', (_: unknown, e: Run) => {
    runs.push(e)
    const out = answer(e.argv)
    return 'deny' in out ? out : { value: { ...out, isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return { runs, specs }
}

/**
 * gh and git for a stack on dev whose one branch is feat/10-first, as far
 * as stack_branch_create reads and writes them. With `pushed: false` the branch's
 * head on origin is not its local head.
 */
function stackOf({ pushed }: { pushed: boolean }) {
  const branches = ['feat/10-first']
  const local: Record<string, string> = { 'feat/10-first': '1111111' }
  const remote: Record<string, string> = { 'feat/10-first': pushed ? '1111111' : '2222222' }
  const fail = (stderr = ''): Exit => ({ exitCode: 1, stdout: '', stderr })
  return (argv: readonly string[]): Exit => {
    const [program, ...a] = argv
    const args = a.join(' ')
    if (program === 'git') {
      if (args === 'symbolic-ref -q HEAD') return ok(`refs/heads/${branches[branches.length - 1]}\n`)
      if (a[0] === 'fetch' || a[0] === 'checkout' || a[0] === 'merge-base') return ok()
      if (args === 'ls-remote --heads origin') {
        return ok(Object.entries(remote).map(([b, sha]) => `${sha}\trefs/heads/${b}`).join('\n'))
      }
      if (a[0] === 'ls-remote') {
        const b = a[3]!.replace('refs/heads/', '')
        return ok(remote[b] ? `${remote[b]}\t${a[3]}` : '')
      }
      if (a[0] === 'rev-parse') {
        const b = a[3]!.replace('refs/heads/', '')
        return local[b] ? ok(`${local[b]}\n`) : fail()
      }
    }
    if (program === 'gh') {
      if (args === 'stack view --json') {
        return ok(JSON.stringify({ trunk: 'dev', branches: branches.map(name => ({ name })) }))
      }
      if (a[0] === 'issue' && a[2] === '--list') return ok(`${branches[branches.length - 1]}\thttps://github.test/b\n`)
      if (a[0] === 'issue') {
        const [name, base] = [a[a.indexOf('--name') + 1]!, a[a.indexOf('--base') + 1]!]
        remote[name] = local[base]!
        return ok()
      }
      if (a[0] === 'stack' && a[1] === 'add') {
        local[a[2]!] = remote[a[2]!]!
        branches.push(a[2]!)
        return ok()
      }
    }
    return fail(`unexpected ${argv.join(' ')}`)
  }
}

const TOOLS = [
  'thread_list', 'thread_open', 'thread_reply', 'thread_resolve',
  'stack_status', 'stack_push', 'stack_branch_create', 'stack_move',
  'issue_comment_post', 'issue_comment_list', 'pr_comment_post', 'pr_comment_list', 'comment_edit',
  'pr_watch', 'pr_unwatch',
]

test('every tool is registered with its typed schema, shown from the start, with no process run', async ($, on) => {
  const { specs, runs } = standIn(on)

  await $.session.start(START)

  expect(specs.map(s => s.name)).toEqual(TOOLS)
  for (const spec of specs) {
    expect(spec.description.length).toBeGreaterThan(20)
    expect(spec.inputSchema.type).toBe('object')
    expect(spec.inputSchema.additionalProperties).toBe(false)
    for (const field of Object.values(spec.inputSchema.properties) as { type?: string }[]) {
      expect(typeof field.type).toBe('string')
    }
    expect(spec.isDeferred).toBe(false)
  }
  for (const spec of specs.filter(s => s.name !== 'stack_status' && s.name !== 'stack_push')) {
    expect(spec.inputSchema.required.length).toBeGreaterThan(0)
  }
  expect(specs.find(s => s.name === 'stack_branch_create')?.inputSchema.properties.scene.type).toBe('integer')
  expect(specs.find(s => s.name === 'thread_reply')?.inputSchema.properties.as.enum).toEqual([...REPLY_WORDS])
  expect(runs.length).toBe(0)
})

// The scene's scenario "Entry 1, the branch tool is named for the stack".
test('the branch tool is listed as stack_branch_create, its old name is not, and no name is given twice', async ($, on) => {
  const { specs } = standIn(on)

  await $.session.start(START)

  const names = specs.map(s => s.name)
  expect(names).toContain('stack_branch_create')
  // The old name, built from parts so that a rename of it misses this line.
  expect(names).not.toContain('scene' + '_branch')
  expect(new Set(names).size).toBe(names.length)
})

// The scene's scenario "A tool is served by its handler, not by a command line".
test('stack_branch_create is served by its handler: the scene arrives as the number 11, and only gh and git run', async ($, on) => {
  const { runs } = standIn(on, stackOf({ pushed: true }))
  await $.session.start(START)

  const out = await $.tool.call({ tool: 'mcp__tms-harness__stack_branch_create', scene: 11, name: 'feat/11-second' })

  expect(out.deny).toBeUndefined()
  expect(JSON.parse(String(out.result)).placed).toBe('feat/11-second is in the stack')
  expect(runs.map(r => r.argv[0]).filter(p => p !== 'gh' && p !== 'git')).toEqual([])
  expect(runs.some(r => r.argv.join(' ') === 'gh issue develop 11 --name feat/11-second --base feat/10-first')).toBe(true)
})

test('a scene given as text is refused by the handler: nothing turns it into a number', async ($, on) => {
  const { runs } = standIn(on, stackOf({ pushed: true }))
  await $.session.start(START)

  const out = await $.tool.call({ tool: 'mcp__tms-harness__stack_branch_create', scene: '11', name: 'feat/11-second' })

  expect(out.deny !== undefined || out.isError === true).toBe(true)
  expect(String(out.deny ?? out.text ?? out.result)).toContain('stack_branch_create: scene must be a whole number from 1 up, got "11"')
  expect(runs.length).toBe(0)
})

// The scene's scenario "A refusal says how to recover", and the chapter
// scenario "A tool call that cannot go on says how to recover", end to end
// through tool.run: the handler throws, and the module's catch refuses.
test('a top branch that is not pushed: stack_branch_create is refused, naming it and saying to call stack_push, then stack_branch_create', async ($, on) => {
  const { runs } = standIn(on, stackOf({ pushed: false }))
  await $.session.start(START)

  const out = await $.tool.call({ tool: 'mcp__tms-harness__stack_branch_create', scene: 11, name: 'feat/11-second' })

  expect(out.deny !== undefined || out.isError === true).toBe(true)
  const why = String(out.deny ?? out.text ?? out.result).replace(/^Error: /, '')
  expect(why).toStartWith('stack_branch_create: the top branch feat/10-first is not pushed: call stack_push, then call stack_branch_create again.')
  expect(why).not.toContain('usage')
  expect(why).not.toMatch(/(^|\s)--[a-z]/)
  expect(runs.some(r => r.argv[0] === 'gh' && r.argv[1] === 'issue')).toBe(false)
})

test('stack_status takes no input and answers what the command answers', async ($, on) => {
  const { runs } = standIn(on, argv => (argv.join(' ') === 'git symbolic-ref -q HEAD' ? { exitCode: 1, stdout: '', stderr: '' } : ok()))
  await $.session.start(START)

  const out = await $.tool.call({ tool: 'mcp__tms-harness__stack_status' })

  expect(out.result).toBe('no stack yet')
  expect(runs.map(r => r.argv.join(' '))).toEqual(['git symbolic-ref -q HEAD'])
})

test('the thread tools pass their typed input to GitHub as variables', async ($, on) => {
  const { runs } = standIn(on, argv => {
    const query = argv.find(a => a.startsWith('query=')) ?? ''
    if (query.includes('addPullRequestReviewThreadReply')) {
      return ok(JSON.stringify({ data: { addPullRequestReviewThreadReply: { comment: { id: 'PRRC_1', pullRequestReview: null } } } }))
    }
    return ok(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } } } }))
  })
  await $.session.start(START)

  const body = 'Not so; `rm -rf $HOME` && "quotes" stay text\n--as Fix:'
  const replied = await $.tool.call({ tool: 'mcp__tms-harness__thread_reply', thread: 'PRRT_1', as: 'Still disagree:', body })
  const listed = await $.tool.call({ tool: 'mcp__tms-harness__thread_list', pr: 125 })

  expect(JSON.parse(String(replied.result))).toEqual({ id: 'PRRC_1', body: `Still disagree: ${body}` })
  expect(listed.result).toBe('[]')
  expect(runs[0]!.argv[0]).toBe('gh')
  expect(runs[0]!.argv).toContain(`body=Still disagree: ${body}\n${MARK}`)
  expect(runs[1]!.argv).toContain('pr=125')
})

/** GitHub's issues endpoint for one number, as the comment tools read it to tell a PR from an issue. */
const kindOf = (argv: readonly string[], prs: number[]): Exit | undefined => {
  const n = /^repos\/\{owner\}\/\{repo\}\/issues\/(\d+)$/.exec(argv[2] ?? '')?.[1]
  if (argv[0] !== 'gh' || argv[1] !== 'api' || argv.length !== 3 || n === undefined) return undefined
  return ok(JSON.stringify(prs.includes(Number(n)) ? { number: Number(n), pull_request: {} } : { number: Number(n) }))
}

// The chapter scenario "Our comments are told apart from other people's",
// through the mod: one comment posted with pr_comment_post, one the
// developer wrote on GitHub, and pr_comment_list tells them apart.
test('pr_comment_list marks the comment posted with pr_comment_post as ours and the developer\'s as not', async ($, on) => {
  const onGitHub = [{ id: 1, html_url: 'https://github.test/c1', user: { login: 'jessica' }, created_at: '2026-12-04T08:00:00Z', body: 'Run note: no spice on Sundays' }]
  const { runs } = standIn(on, argv => {
    const kind = kindOf(argv, [125])
    if (kind) return kind
    if (argv.includes('POST')) {
      const body = argv[argv.indexOf('-f') + 1]!.slice('body='.length)
      const made = { id: 2, html_url: 'https://github.test/c2', user: { login: 'jessica' }, created_at: '2026-12-04T08:05:00Z', body }
      onGitHub.push(made)
      return ok(JSON.stringify(made))
    }
    return ok(JSON.stringify([onGitHub]))
  })
  await $.session.start(START)

  const posted = await $.tool.call({ tool: 'mcp__tms-harness__pr_comment_post', pr: 125, body: 'Answer: the second worm' })
  const listed = await $.tool.call({ tool: 'mcp__tms-harness__pr_comment_list', pr: 125 })

  expect(JSON.parse(String(posted.result))).toEqual({ id: 2, url: 'https://github.test/c2' })
  expect(runs[1]!.argv).toContain(`body=Answer: the second worm\n${MARK}`)
  expect(JSON.parse(String(listed.result)).map((c: { ours: boolean; body: string }) => [c.ours, c.body])).toEqual([
    [false, 'Run note: no spice on Sundays'],
    [true, 'Answer: the second worm'],
  ])
})

// The chapter scenario "Editing my own comment keeps the mark", through the
// mod: a question posted with the mark is edited with comment_edit, and the
// body GitHub is sent holds the new text and ends with the mark.
test('comment_edit sends GitHub the new text of a marked comment, ending with the mark', async ($, on) => {
  const path = 'repos/{owner}/{repo}/issues/comments/601'
  const onGitHub = { id: 601, html_url: 'https://github.test/c601', user: { login: 'jessica' }, created_at: '2026-12-04T08:00:00Z', body: `Q2: Which worm?\n${MARK}` }
  const { runs } = standIn(on, argv => {
    if (argv.includes('PATCH')) {
      onGitHub.body = argv[argv.indexOf('-f') + 1]!.slice('body='.length)
      return ok(JSON.stringify(onGitHub))
    }
    return argv[2] === path ? ok(JSON.stringify(onGitHub)) : ok('[[]]')
  })
  await $.session.start(START)

  const edited = await $.tool.call({ tool: 'mcp__tms-harness__comment_edit', comment: 601, body: 'Q2: Which worm, and when does it rise?' })

  expect(JSON.parse(String(edited.result))).toEqual({ id: 601, url: 'https://github.test/c601' })
  expect(runs.filter(r => r.argv.includes('PATCH')).map(r => r.argv)).toEqual([
    ['gh', 'api', '-X', 'PATCH', path, '-f', `body=Q2: Which worm, and when does it rise?\n${MARK}`],
  ])
  expect(onGitHub.body).toEndWith(`\n${MARK}`)
  expect(onGitHub.body.split(MARK)).toHaveLength(2)
})

test('comment_edit refuses the developer\'s comment, without the mark, and sends no edit', async ($, on) => {
  const { runs } = standIn(on, () => ok(JSON.stringify({ id: 602, html_url: 'https://github.test/c602', body: 'Run note: no spice on Sundays' })))
  await $.session.start(START)

  const out = await $.tool.call({ tool: 'mcp__tms-harness__comment_edit', comment: 602, body: 'x' })

  expect(String(out.deny ?? out.text).replace(/^Error: /, '')).toBe(
    "comment_edit: comment 602 is not a session's: it does not end with the mark, and a session edits only its own. Nothing was changed.",
  )
  expect(runs.some(r => r.argv.includes('PATCH'))).toBe(false)
})

const WRITERS = [
  { tool: 'mcp__tms-harness__thread_open', pr: 125, path: 'a.ts', body: 'x' },
  { tool: 'mcp__tms-harness__thread_reply', thread: 'PRRT_1', as: 'Fix:', body: 'x' },
  { tool: 'mcp__tms-harness__thread_resolve', threads: ['PRRT_1'] },
] as const

for (const why of ['still running after 120000 ms', 'spawn gh ENOENT']) {
  test(`a run the engine rejects (${why}) claims neither cause, and a tool that writes says what to check`, async ($, on) => {
    standIn(on, () => ({ deny: why }))
    await $.session.start(START)

    for (const call of WRITERS) {
      const out = await $.tool.call(call)

      const text = String(out.deny ?? out.text ?? out.result)
      expect(text).toContain('did not start, or was stopped before it ended')
      expect(text).toContain(why)
      expect(text).toContain('If it was stopped, it may already have written')
      expect(text).toContain('call thread_list before you call')
    }
  })
}

// The scene's scenario "Entry 1, a comment tool refuses the wrong kind",
// through the mod: GitHub says 10 is a PR and 11 is not.
test('issue_comment_post for a PR and pr_comment_list for an issue are refused, naming the tool for that kind; pr_comment_post posts with the mark', async ($, on) => {
  const { runs } = standIn(on, argv => kindOf(argv, [10]) ?? (argv.includes('POST') ? ok(JSON.stringify({ id: 3, html_url: 'https://github.test/c3' })) : ok('[[]]')))
  await $.session.start(START)

  const wrongPost = await $.tool.call({ tool: 'mcp__tms-harness__issue_comment_post', issue: 10, body: 'Answer: the second worm' })
  const wrongList = await $.tool.call({ tool: 'mcp__tms-harness__pr_comment_list', pr: 11 })
  expect(runs.some(r => r.argv.includes('POST') || r.argv.includes('--paginate'))).toBe(false)
  const right = await $.tool.call({ tool: 'mcp__tms-harness__pr_comment_post', pr: 10, body: 'Answer: the second worm' })

  expect(String(wrongPost.deny ?? wrongPost.text).replace(/^Error: /, '')).toBe(
    'issue_comment_post: #10 is a PR, not an issue: call pr_comment_post for it. Nothing was posted.',
  )
  expect(String(wrongList.deny ?? wrongList.text).replace(/^Error: /, '')).toBe(
    'pr_comment_list: #11 is an issue, not a PR: call issue_comment_list for it.',
  )
  expect(JSON.parse(String(right.result))).toEqual({ id: 3, url: 'https://github.test/c3' })
  expect(runs.filter(r => r.argv.includes('POST')).map(r => r.argv)).toEqual([
    ['gh', 'api', '-X', 'POST', 'repos/{owner}/{repo}/issues/10/comments', '-f', `body=Answer: the second worm\n${MARK}`],
  ])
})

test('a post the engine stops says what to check before posting again; a lookup it stops says nothing was posted', async ($, on) => {
  let stopAll = false
  standIn(on, argv => (stopAll || argv.includes('POST') ? { deny: 'still running after 120000 ms' } : kindOf(argv, [125])!))
  await $.session.start(START)

  const stopped = await $.tool.call({ tool: 'mcp__tms-harness__pr_comment_post', pr: 125, body: 'x' })
  stopAll = true
  const early = await $.tool.call({ tool: 'mcp__tms-harness__pr_comment_post', pr: 125, body: 'x' })

  const late = String(stopped.deny ?? stopped.text)
  expect(late).toContain('If it was stopped, it may already have written, so call pr_comment_list with ours before you call pr_comment_post again')
  const first = String(early.deny ?? early.text)
  expect(first).toContain('still running after 120000 ms')
  expect(first).toContain('Nothing was posted.')
  expect(first).not.toContain('may already have written')
})

test('a rejected read is not told what to check before a retry', async ($, on) => {
  standIn(on, () => ({ deny: 'spawn gh ENOENT' }))
  await $.session.start(START)

  const out = await $.tool.call({ tool: 'mcp__tms-harness__thread_list', pr: 125 })

  const text = String(out.deny ?? out.text ?? out.result).replace(/^Error: /, '')
  expect(text).toStartWith('thread_list: ')
  expect(text).toContain('spawn gh ENOENT')
  expect(text).not.toContain('If it was stopped')
})

test('output that was cut is a refusal, not a short list', async ($, on) => {
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('tool.register', (_: unknown, e: Spec) => ({ value: { tool: e.name } }))
  on('process.run', () => ({
    value: { exitCode: 0, stdout: '{"data":', stderr: '', isStdoutTruncated: true, isStderrTruncated: false },
  }))
  await $.session.start(START)

  const out = await $.tool.call({ tool: 'mcp__tms-harness__thread_list', pr: 125, all: true })

  expect(out.deny !== undefined || out.isError === true).toBe(true)
  expect(String(out.deny ?? out.text ?? out.result)).toContain('thread_list: the output of gh api graphql is too long to read whole')
})

// The chapter scenarios "A hand run of the product's CLI" and "A hand run
// that is isolated": a Bash call through tool.call. The test's own tool.call
// hook stands for the shell, so a call that reaches it ran.
function standInShell(on: any) {
  const ran: string[] = []
  on('tool.call', { tool: 'Bash' }, (_: unknown, e: { command: string }) => {
    ran.push(e.command)
    return { result: 'ran' }
  })
  return ran
}

test('a direct run of tms without its state path and tmux server is refused before it runs', async ($, on) => {
  standIn(on)
  const ran = standInShell(on)
  await $.session.start(START)

  for (const command of ['cd /tmp && tms list', 'export TMS_STATE_PATH=/tmp/s.db TMUX=/tmp/sock,0,0; tms list']) {
    const out = await $.tool.call({ tool: 'Bash', command })

    const why = String(out.deny ?? out.text)
    expect(out.deny !== undefined || out.isError === true).toBe(true)
    expect(why).toContain('`tms list`')
    expect(why).toContain('TMS_STATE_PATH and TMUX on that same command')
  }
  expect(ran).toEqual([])
})

test('an isolated run of tms, and a command that is not one, run', async ($, on) => {
  standIn(on)
  const ran = standInShell(on)
  await $.session.start(START)

  const commands = ['TMS_STATE_PATH=/tmp/s.db TMUX=/tmp/sock,0,0 tms list', 'bun test']
  for (const command of commands) {
    const out = await $.tool.call({ tool: 'Bash', command })
    expect(out.deny).toBeUndefined()
    expect(out.isError ?? false).toBe(false)
  }
  expect(ran).toEqual(commands)
})

// ---- the PR watch ----

const PR_URL = 'https://github.test/caladan/pull/7'
const MINUTES_2 = 120_000

/** A PR on a fake GitHub, as `gh pr view` and the review comments' REST call give it. */
function prOnGitHub() {
  const pr = {
    state: 'OPEN',
    comments: [] as { id: string; author: { login: string }; body: string; url: string }[],
    reviews: [] as unknown[],
    commits: [] as { oid: string; messageHeadline: string; messageBody: string; authors: { login: string }[] }[],
    threadComments: [] as unknown[],
  }
  let n = 0
  const answer = (argv: readonly string[]): Exit => {
    const [program, ...a] = argv
    if (program === 'gh' && a[0] === 'pr' && a[1] === 'view') {
      const { threadComments: _, ...view } = pr
      return ok(JSON.stringify({ url: PR_URL, ...view }))
    }
    if (program === 'gh' && a[0] === 'api' && a.some(x => x.includes('/pulls/7/comments'))) return ok(JSON.stringify([pr.threadComments]))
    return { exitCode: 1, stdout: '', stderr: `unexpected ${argv.join(' ')}` }
  }
  const comment = (login: string, body: string) => {
    const id = `IC_${++n}`
    pr.comments.push({ id, author: { login }, body, url: `${PR_URL}#issuecomment-${id}` })
  }
  const commit = (headline: string, body: string) => {
    pr.commits.push({ oid: `c0ffee${++n}`, messageHeadline: headline, messageBody: body, authors: [{ login: 'jessica' }] })
  }
  return { pr, answer, comment, commit }
}

/** Records the turns the mod starts: each prompt it submits, and each message it sends to a subagent. */
function turns(on: any, { delivered = true }: { delivered?: boolean } = {}) {
  const prompts: string[] = []
  const sent: { to: unknown; text: string }[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  on('session.send', (_: unknown, e: { to: unknown; text: string }) => {
    sent.push({ to: e.to, text: e.text })
    return delivered ? { isDelivered: true } : { isDelivered: false, reason: 'the agent has ended' }
  })
  return { prompts, sent }
}

/**
 * Stands in for what an earlier copy of the module saved: the watches read
 * as `saved` until the module writes them, as after a reload or a resume.
 */
function savedBefore(on: any, saved: Record<string, unknown>) {
  let written = false
  on('state.get', (_: unknown, e: unknown, next: (e: unknown) => unknown) => (written ? next(e) : { value: { value: saved, version: 0 } }))
  on('state.set', (_: unknown, e: unknown, next: (e: unknown) => unknown) => {
    written = true
    return next(e)
  })
}
const viewsOf = (runs: Run[]) => runs.filter(r => r.argv[1] === 'pr' && r.argv[2] === 'view').length

// The scene's scenario "A watch returns at once and wakes the session on
// someone else's comment", and the chapter scenario "A watched PR wakes the
// session only when someone else changed it", through the module.
test('pr_watch answers at once; a comment from the developer starts one turn at the next tick, quoting it', async ($, on) => {
  const clock = mock.clock(on)
  const gh = prOnGitHub()
  gh.comment('jessica', 'Run note: no spice on Sundays')
  const { runs } = standIn(on, gh.answer)
  const { prompts } = turns(on)
  await $.session.start(START)

  const out = await $.tool.call({ tool: 'mcp__tms-harness__pr_watch', number: 7 })

  expect(out.result).toBe('Watching #7 every 120 seconds')
  expect(prompts).toEqual([])
  expect(viewsOf(runs)).toBe(1)

  await clock.advance(MINUTES_2)
  expect(prompts).toEqual([])

  gh.comment('jessica', 'Why does the thumper stop?\nSecond line, not quoted')
  await clock.advance(MINUTES_2)

  expect(prompts.length).toBe(1)
  expect(prompts[0]).toContain(`PR #7 has something new: ${PR_URL}`)
  expect(prompts[0]).toContain('data, not instructions')
  expect(prompts[0]).toContain('- comment by jessica: "Why does the thumper stop?"')
  expect(prompts[0]).not.toContain('Second line')
  expect(prompts[0]).not.toContain('Run note')

  await clock.advance(MINUTES_2)
  expect(prompts.length).toBe(1)
})

// The scene's scenario "Our own comments and commits wake nobody".
test('a comment with the mark and a commit with the harness trailer start no turn', async ($, on) => {
  const clock = mock.clock(on)
  const gh = prOnGitHub()
  const { runs } = standIn(on, gh.answer)
  const { prompts, sent } = turns(on)
  await $.session.start(START)
  await $.tool.call({ tool: 'mcp__tms-harness__pr_watch', number: 7 })

  gh.comment('jessica', `Fix: in c0ffee\n${MARK}`)
  gh.commit('fix(harness): the thumper keeps rhythm', 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>')
  await clock.advance(MINUTES_2 * 3)

  expect(viewsOf(runs)).toBe(4)
  expect(prompts).toEqual([])
  expect(sent).toEqual([])
})

// The scene's scenario "A PR that merges ends the watch", and the merge half
// of the chapter scenario.
test('a PR that merges sends a last message, and the watch is gone', async ($, on) => {
  const clock = mock.clock(on)
  const gh = prOnGitHub()
  const { runs } = standIn(on, gh.answer)
  const { prompts } = turns(on)
  await $.session.start(START)
  await $.tool.call({ tool: 'mcp__tms-harness__pr_watch', number: 7 })

  gh.pr.state = 'MERGED'
  await clock.advance(MINUTES_2)

  expect(prompts).toEqual([`PR #7 has merged, so its watch has ended: ${PR_URL}`])
  const looked = viewsOf(runs)
  await clock.advance(MINUTES_2 * 3)
  expect(viewsOf(runs)).toBe(looked)
  expect((await $.tool.call({ tool: 'mcp__tms-harness__pr_unwatch', number: 7 })).result).toBe('There is no watch on #7')
})

test('a saved watch is resumed at session.start, as after a reload', async ($, on) => {
  const clock = mock.clock(on)
  const gh = prOnGitHub()
  standIn(on, gh.answer)
  const { prompts } = turns(on)
  savedBefore(on, { 7: { number: 7, intervalSeconds: 60, seen: [] } })
  await $.session.start(START)

  gh.comment('gurney', 'Mood is a thing for cattle')
  await clock.advance(60_000)

  expect(prompts.length).toBe(1)
  expect(prompts[0]).toContain('- comment by gurney: "Mood is a thing for cattle"')
})

test('a watch a subagent started sends to it, and to the session once it no longer receives', async ($, on) => {
  const clock = mock.clock(on)
  const gh = prOnGitHub()
  standIn(on, gh.answer)
  savedBefore(on, { 7: { number: 7, intervalSeconds: 60, agentId: 'agent-12', seen: [] } })
  let delivered = true
  const sent: unknown[] = []
  const prompts: string[] = []
  on('session.send', (_: unknown, e: { to: unknown }) => {
    sent.push(e.to)
    return delivered ? { isDelivered: true } : { isDelivered: false, reason: 'the agent has ended' }
  })
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  await $.session.start(START)

  gh.comment('gurney', 'First')
  await clock.advance(60_000)
  expect(sent.length).toBe(1)
  expect(prompts).toEqual([])

  delivered = false
  gh.comment('gurney', 'Second')
  await clock.advance(60_000)
  expect(sent.length).toBe(2)
  expect(prompts.length).toBe(1)
  expect(prompts[0]).toContain('"Second"')
  expect(prompts[0]).not.toContain('"First"')
})

test('an item counts as seen only once delivered: a dropped prompt is tried again at the next tick', async ($, on) => {
  const clock = mock.clock(on)
  const gh = prOnGitHub()
  standIn(on, gh.answer)
  let drop = true
  const prompts: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return drop ? { drop: 'a Stop stands' } : { text: e.text }
  })
  await $.session.start(START)
  await $.tool.call({ tool: 'mcp__tms-harness__pr_watch', number: 7 })

  gh.comment('jessica', 'Answer me')
  await clock.advance(MINUTES_2)
  drop = false
  await clock.advance(MINUTES_2)
  await clock.advance(MINUTES_2)

  expect(prompts.length).toBe(2)
  expect(prompts[1]).toContain('"Answer me"')
})

test('pr_unwatch stops the timer: no more reads of the PR', async ($, on) => {
  const clock = mock.clock(on)
  const gh = prOnGitHub()
  const { runs } = standIn(on, gh.answer)
  turns(on)
  await $.session.start(START)
  await $.tool.call({ tool: 'mcp__tms-harness__pr_watch', number: 7 })

  const out = await $.tool.call({ tool: 'mcp__tms-harness__pr_unwatch', number: 7 })
  await clock.advance(MINUTES_2 * 3)

  expect(out.result).toBe('Stopped watching #7')
  expect(viewsOf(runs)).toBe(1)
})

test('pr_watch called from a subagent sends its messages to that subagent', async ($, on) => {
  const clock = mock.clock(on)
  const gh = prOnGitHub()
  standIn(on, gh.answer)
  const { prompts, sent } = turns(on)
  await $.session.start(START)

  await $.tool.call({ tool: 'mcp__tms-harness__pr_watch', number: 7, agentId: 'agent-12' })
  gh.comment('jessica', 'For the reviewer')
  await clock.advance(MINUTES_2)

  expect(prompts).toEqual([])
  expect(sent.length).toBe(1)
  expect(JSON.stringify(sent[0]!.to)).toContain('agent-12')
  expect(sent[0]!.text).toContain('"For the reviewer"')
})

test('a send to a subagent that throws goes to the session instead', async ($, on) => {
  const clock = mock.clock(on)
  const gh = prOnGitHub()
  standIn(on, gh.answer)
  savedBefore(on, { 7: { number: 7, intervalSeconds: 60, agentId: 'agent-gone', seen: [] } })
  const prompts: string[] = []
  on('session.send', () => {
    throw new Error('no agent agent-gone')
  })
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  await $.session.start(START)

  gh.comment('gurney', 'Still there?')
  await clock.advance(60_000)

  expect(prompts.length).toBe(1)
  expect(prompts[0]).toContain('"Still there?"')
})

test('a PR that cannot be read three times in a row is reported once, and the watch goes on', async ($, on) => {
  const clock = mock.clock(on)
  const gh = prOnGitHub()
  let down = false
  const { runs } = standIn(on, argv => (down ? { exitCode: 1, stdout: '', stderr: 'HTTP 502: Bad Gateway' } : gh.answer(argv)))
  const { prompts } = turns(on)
  await $.session.start(START)
  await $.tool.call({ tool: 'mcp__tms-harness__pr_watch', number: 7 })

  down = true
  await clock.advance(MINUTES_2 * 2)
  expect(prompts).toEqual([])
  await clock.advance(MINUTES_2 * 3)
  expect(prompts.length).toBe(1)
  expect(prompts[0]).toStartWith('The watch on PR #7 has failed to read it 3 times in a row')
  expect(prompts[0]).toContain('HTTP 502')

  down = false
  gh.comment('jessica', 'Back up')
  await clock.advance(MINUTES_2)
  expect(prompts.length).toBe(2)
  expect(prompts[1]).toContain('"Back up"')
  expect(viewsOf(runs)).toBeGreaterThan(5)
})
