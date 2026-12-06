/** A state the mod reports to tms. */
export type Reported = 'running' | 'waiting' | 'done' | 'idle'

/** A question or a permission prompt on screen. */
export type Prompt = {
  /** Its tool call's id. */
  id: string
  /** What it asks, for the why line: the question, or the tool it wants to run. */
  why: string
}

/** How the main turn ended, kept back while subagents still run. */
export type Held = {
  state: 'done' | 'idle'
  why: string
  /** The final message, for a `done`. */
  message: string
}

/**
 * What the mod remembers about its session between events. It outlives a reload of the mod, and
 * starts over with the session: a /clear wipes it.
 */
export type Machine = {
  /** The state last reported; null before the first report and after the session ended. */
  reported: Reported | null
  /** The why line last reported. */
  why: string
  /** Ids of the subagents running now. */
  tasks: string[]
  /** The prompts open now, oldest first. */
  open: Prompt[]
  /** A prompt of this turn was dismissed or denied. */
  isRejected: boolean
  /** Set from the main turn's end until the last subagent has ended. */
  held: Held | null
}

declare module 'claude-code' {
  interface PluginState {
    tms: { machine: Shaped<Machine> }
  }
}
