export type RunStatus = 'running' | 'done' | 'aborted' | 'failed'

/** Token counts summed over a loop's model calls. */
export type Tokens = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export type AgentRun = {
  id: string
  parentId?: string
  type: string
  description: string
  model: string
  status: RunStatus
  startedAt: number
  endedAt?: number
  calls: number
  tools: number
  tokens: Tokens
}

/** One model's share of a prompt: main loop and subagents together. */
export type ModelUse = {
  model: string
  /** Model calls made on the main loop and inside subagents. */
  mainCalls: number
  agentCalls: number
  /** The subagents that called it. */
  agentIds: string[]
  tokens: Tokens
}

/** One prompt: the main turn it started and every subagent spawned during it. */
export type PromptRun = {
  turnId: string
  text: string
  status: RunStatus
  startedAt: number
  endedAt?: number
  model: string
  calls: number
  tools: number
  tokens: Tokens
  /** The session's cost (USD) when the prompt started and when it ended. */
  costAtStart: number
  costAtEnd?: number
  agents: AgentRun[]
  /** Every model that worked on the prompt, first used first. */
  models: ModelUse[]
  /** When its main conversation last called the model ($.clock.now() ms): the cache is warm from then. */
  lastCallAt?: number
  /** The context after its latest main-loop call: input, cache and output tokens. */
  contextAfter?: number
  /** Set when its first call rewrote the cache: how many tokens, and how long the conversation sat idle before it. */
  cacheRewrite?: { tokens: number; idleMs: number; ttl: CacheTtl }
}

/** How long the prompt cache keeps the conversation after its last call. */
export type CacheTtl = '5m' | '1h'

/** Where the context window compacts, from /context's breakdown: its window less the compaction buffer. */
export type CompactPoint = { tokens: number; isAuto: boolean }

/** One of your prompts as the conversation keeps it: an entry of the prompt list. */
export type PromptRow = {
  /** The transcript row's id (session.append's uuid, or the drawn row's requestId). */
  id: string
  /** The id the conversation draws the row under, once seen drawn. */
  renderId?: string
  text: string
  /** When you sent it ($.clock.now() ms); absent for a prompt sent before the mod loaded. */
  sentAt?: number
}

/** One reading of a rate-limit window, kept (in the store, across sessions) when it moved. */
export type BurnSample = { at: number; kind: string; pct: number; resetsAt?: string }

export type RateLimit = { kind: string; percentUsed: number; resetsAt?: string }

export type SessionFigures = {
  costUsd: number
  contextTokens?: number
  contextWindow: number
  contextPercent?: number
  rateLimits: RateLimit[]
}

/** One finished prompt as the all-sessions ledger keeps it (in the store, across sessions). */
export type LedgerPrompt = {
  /** The prompt's turn id: unique within its session. */
  id: string
  session: string
  text: string
  startedAt: number
  endedAt: number
  status: RunStatus
  usd: number
  tokens: number
  calls: number
}

/** What a session is working on right now, as it last posted it. */
export type LiveRun = {
  text: string
  startedAt: number
  model: string
  usd: number
  tokens: number
  calls: number
  agentsRunning: number
  /** Set while it waits on the person: a question put to them, or a permission prompt. */
  waiting?: { kind: 'question' | 'permission'; tool: string; since: number }
}

/** One session's entry in the all-sessions ledger: written by that session alone. */
export type LedgerEntry = {
  session: string
  /** The session's own id (its transcript's name): what the desktop app's resume link opens. */
  sessionId?: string
  /** Whether the desktop app draws it, so a link there switches to it rather than importing it. */
  isDesktop?: boolean
  /** The session's title, as the desktop app's sidebar names it (its transcript's latest custom title). */
  title?: string
  /** When the conversation last moved ($.clock.now() ms): its transcript's newest message. */
  lastActiveAt?: number
  /** When the session last wrote it ($.clock.now() ms): a heartbeat while it is open. */
  updatedAt: number
  startedAt: number
  /** The session's first prompt, to tell it apart; its latest too. */
  label: string
  latest?: string
  costUsd: number
  /** Set when the session closed (not by /clear). */
  endedAt?: number
  live?: LiveRun
  prompts: LedgerPrompt[]
}

declare module 'claude-code' {
  interface PluginState {
    'usage-panel': {
      prompts: PromptRun[]
      session: SessionFigures
      rows: PromptRow[]
      now: number
      /** Where the context compacts (or fills, with auto-compact off); null until measured. */
      compact: CompactPoint | null
      /** The cache lifetime the mod has learned, mirrored from the store for the drawings. */
      cacheTtl: CacheTtl
      /** Whether the terminal's floating bar shows the full report. */
      barOpen: boolean
      /** This session's key in the all-sessions ledger: a new one after /clear. */
      sessionKey: string
      /** This session's finished prompts as posted to the ledger (all of them, not only the latest 50). */
      posted: LedgerPrompt[]
      /** The other sessions' latest write seen in the ledger: the pane redraws when it moves. */
      othersSeen: number
      /** Set once the session started: an event that finds no ticker running then follows a reload. */
      hasStarted: boolean
    }
  }
}
