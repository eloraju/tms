// The mod's type contract: the values it keeps in the session's state.
// Self-contained, as the engine requires, so it cannot import shared.ts:
// TmsHarnessWatch is shared.ts's Watch written again, and the two must match.

declare module 'claude-code' {
  interface PluginState {
    'tms-harness': {
      /** Every watch pr_watch started, by PR number (pr/watch.ts). */
      watches: Record<string, TmsHarnessWatch>
    }
  }

  /** A watch on one PR, as it is saved: what pr_watch starts and each tick reads. */
  type TmsHarnessWatch = {
    number: number
    intervalSeconds: number
    /** The subagent that started it, which its messages go to; absent for the main conversation. */
    agentId?: string
    /** The ids of the items already delivered or there when the watch began. */
    seen: string[]
  }
}
