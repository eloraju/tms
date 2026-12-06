// The harness's tools, as one mod: the model sees each as
// mcp__tms-harness__<name>.
//
// The module holds no logic of its own. It registers each group's tools at
// session.start, and starts again the timers of the PR watches saved before
// a reload or a resume (pr/watch.ts). It answers each tool at tool.run by
// calling its handler with the typed input, gh and git runners on the
// engine's process runner, and the session's watches. A handler that throws
// is caught here and its message is the refusal. Its
// one guard, on Bash, refuses a direct run of tms; the rule is in
// hooks/require-isolated-tms-env.ts.
import type { Register } from 'claude-code'
import { commentTools } from './comments/index.ts'
import { prTools } from './pr/index.ts'
import { stackTools } from './stack/index.ts'
import { threadTools } from './threads/index.ts'
import { engineWatches, resume } from './pr/watch.ts'
import { refusal as tmsRefusal } from './hooks/require-isolated-tms-env.ts'
import { answer, engineRunners, refusal, type Input } from './shared.ts'

// Each tool's name says what it does to which kind of object, so no two
// share one; index.test.ts checks it.
const TOOLS = [...threadTools, ...stackTools, ...commentTools, ...prTools]

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    for (const { name, description, inputSchema } of TOOLS) {
      // Shown from the start, not behind a tool search.
      await $.tool.register({ name, description, inputSchema, isDeferred: false })
    }
    await resume($, engineRunners($).gh)
    return started
  })

  // Served at tool.run, so a call is answered only once the permission check
  // has allowed it.
  for (const tool of TOOLS) {
    on('tool.run', { tool: `mcp__tms-harness__${tool.name}` }, async ($, e) => {
      const runners = engineRunners($)
      const call = { ...(e.agentId === undefined ? {} : { agentId: e.agentId }), watches: engineWatches($, runners.gh) }
      return { result: answer(await tool.handler(runners, e as unknown as Input, call)) }
    }).catch(($, e, next) => ({
      // The engine reports a throw as "Error: <message>"; the message is the refusal.
      deny: refusal(tool, next.error.message?.replace(/^Error: ?/, '') || `its handler failed (${next.error.kind})`),
    }))
  }

  // A guard: it judges before it calls next, and a check that fails refuses.
  on('tool.call', { tool: 'Bash' }, ($, e, next) => {
    const why = tmsRefusal(e.command)
    return why === undefined ? next(e) : { deny: `${$.plugin.name}: ${why}` }
  }).catch(($, e, next) =>
    next.called ? next(e) : { deny: `${$.plugin.name}: its check for a direct run of tms failed, so the command is refused.` },
  )
}
