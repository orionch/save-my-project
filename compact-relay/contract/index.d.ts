export type CompactRelayState = {
  // Session this state belongs to; a different current session id = start fresh.
  sid: string
  // true = the user handed the job off and is away (unattended session).
  away: boolean
  // ms of the person input that last confirmed "away" (grace window start).
  awayAt: number
  // ms of the last person input that looked like a hand-off (candidate).
  lastCandAt: number
  // Sequence number of the last candidate person input.
  candSeq: number
  // Count of person inputs so far (any person input cancels a yield request).
  humanSeq: number
  // ms of the last person input; no yield request within GRACE_MS of it.
  lastHumanAt: number
  // true = the model was asked to end its turn so the context can be compacted.
  yielding: boolean
  // humanSeq when the model was asked; compaction only runs while it still holds.
  yieldSeq: number
  // Context tokens when the model was last asked (0 = never / reset).
  lastAskTokens: number
  // true = a mod compaction has succeeded in this session.
  hasCompacted: boolean
  // true = compacted, and the baseline is still to be taken.
  awaitBase: boolean
  // First defined token count after the last compaction.
  baseline: number | null
  // A compaction cycle in progress (survives a hot reload of the module).
  pending: { since: number; tries: number; done: boolean } | null
  // A resume line was sent; the turn it starts is watched for a bare answer.
  armed: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'compact-relay': { relay: CompactRelayState }
  }
}
