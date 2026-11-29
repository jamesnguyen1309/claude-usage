import { atom, read, update } from 'claude-code'
import type { Elements, EngineInterface, Register, RenderSurface, SessionUsage, TurnUsage } from 'claude-code'

import { addSamples, burnOf } from './burn'
import { isRewrite, lastCallOf, learnTtl, promptsUntil, rewriteUsd, warmFor } from './cache'
import { fit, gauge, lane, ruleParts, share, spark, windowSpark } from './text'
import { costliestEvery, dayStart, everyPrompt, hourlyUsd, limitEstimate, putEntry, sessionsToShow, stateOf, totalsOf, upsertPrompts } from './global'
import type { AgentRun, BurnSample, CacheTtl, CompactPoint, LedgerEntry, LedgerPrompt, LiveRun, ModelUse, PromptRow, PromptRun, RateLimit, RunStatus, SessionFigures, Tokens } from '../types'
import {
  agentRow,
  bandRow,
  burnCard,
  cacheHit,
  estimateLines,
  fmtResetAt,
  fmtTime,
  fmtTokens,
  fmtUntil,
  fmtUsd,
  LANE_MS,
  limitName,
  mainModelOf,
  modelName,
  nextReset,
  modelColor,
  NEEDS_YOU,
  promptCard,
  sessionLine,
  sessionBody,
  sessionMark,
  sessionsAxis,
  sessionTiles,
  todayCard,
  topCard,
  total,
  whereOf,
} from './draw'

const PANE = 'usage-panel'
const TITLE = 'Usage'
const KEEP = 50

const prompts = atom({ plugin: 'usage-panel', key: 'prompts' } as const, [])
const session = atom({ plugin: 'usage-panel', key: 'session' } as const, {
  costUsd: 0,
  contextWindow: 0,
  rateLimits: [],
})
const rows = atom({ plugin: 'usage-panel', key: 'rows' } as const, [])

// Rate-limit readings, in the store: the limits are the account's, so their history spans sessions.
const SAMPLES = 'burn-samples'
const readSamples = async ($: EngineInterface): Promise<BurnSample[]> => ((await $.store.get(SAMPLES)) as BurnSample[] | undefined) ?? []

// The windows already warned of running out early, by kind and reset time: in the store too, so
// one window is warned of once, whichever session sees it first.
const WARNED = 'pace-warned'

/** Toasts once per window when its pace would use it up before it reloads. */
async function warnPace($: EngineInterface, limits: RateLimit[], samples: BurnSample[], at: number) {
  const warned = ((await $.store.get(WARNED)) as string[] | undefined) ?? []
  const fresh: string[] = []
  for (const r of limits) {
    const b = burnOf(r, samples, at)
    if (b.forecast.kind !== 'hits' || b.resetAt === undefined) continue
    const id = `${r.kind}@${r.resetsAt}`
    if (warned.includes(id)) continue
    fresh.push(id)
    $.ui.toast(`${limitName(r.kind)}: on pace to hit 100% at ${fmtResetAt(b.forecast.at, at)}, ${fmtUntil(b.resetAt - b.forecast.at)} before it reloads`, { timeoutMs: 10_000 })
  }
  // Windows past their reset are dropped, so the list stays a handful long.
  if (fresh.length) await $.store.set(WARNED, [...warned.filter(id => Date.parse(id.split('@')[1] ?? '') > at), ...fresh])
}

const now = atom({ plugin: 'usage-panel', key: 'now' } as const, 0)
const compact = atom({ plugin: 'usage-panel', key: 'compact' } as const, null as CompactPoint | null)
const cacheTtl = atom({ plugin: 'usage-panel', key: 'cacheTtl' } as const, '5m' as CacheTtl)
// The terminal's floating bar: the full report shown inside it, or its two lines alone.
const barOpen = atom({ plugin: 'usage-panel', key: 'barOpen' } as const, false)

// The cache lifetime, in the store: it is the account's, learned once for every session.
const TTL = 'cache-ttl'

// ---- all sessions -------------------------------------------------------------------
//
// Every session writes its own entry to one ledger in the store: what it is working on now and
// the prompts it finished. Each writes its whole entry, so an entry another session's write raced
// past comes back on this one's next write; the heartbeat makes that within half a minute.

const LEDGER = 'global-ledger'
const readLedger = async ($: EngineInterface): Promise<LedgerEntry[]> => ((await $.store.get(LEDGER)) as LedgerEntry[] | undefined) ?? []

const sessionKey = atom({ plugin: 'usage-panel', key: 'sessionKey' } as const, '')
const posted = atom({ plugin: 'usage-panel', key: 'posted' } as const, [] as LedgerPrompt[])
const othersSeen = atom({ plugin: 'usage-panel', key: 'othersSeen' } as const, 0)

/** How often a session posts what it is doing: while a prompt runs, and as a heartbeat otherwise. */
const POST_RUNNING_MS = 3000
const POST_IDLE_MS = 30_000
/** How often a session reads the others' entries. */
const READ_OTHERS_MS = 3000
let postedAt = 0
let readAt = 0

const newKey = (at: number): string => `${at.toString(36)}-${Math.random().toString(36).slice(2, 8)}`

async function keyOf($: EngineInterface): Promise<string> {
  const held = await read($, sessionKey)
  if (held) return held
  const key = newKey(await $.clock.now())
  await update($, sessionKey, () => key)
  return key
}

/** A prompt's cost: how much the session's total grew while it ran. */
const promptCost = (p: PromptRun, sessionUsd: number): number =>
  Math.max(0, (p.costAtEnd ?? (p.status === 'running' ? sessionUsd : p.costAtStart)) - p.costAtStart)

const promptCalls = (p: PromptRun): number => p.calls + p.agents.reduce((n, a) => n + a.calls, 0)

/** A prompt as the ledger keeps it; a running one counts as ending now, so far. */
const toLedger = (p: PromptRun, session: string, sessionUsd: number, at: number): LedgerPrompt => ({
  id: p.turnId,
  session,
  text: oneLine(p.text, 160),
  startedAt: p.startedAt,
  endedAt: p.endedAt ?? at,
  status: p.status,
  usd: promptCost(p, sessionUsd),
  tokens: total(promptTokens(p)),
  calls: promptCalls(p),
})

// What this session waits on the person for, by tool call: a question put to them (its tool call
// lasts until they answer), or a permission prompt (a check that asks a person). Module scope: a
// reload drops it, as the call it waited on is redrawn.
const QUESTION_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode'])
const asks = new Map<string, { kind: 'question' | 'permission'; tool: string; since: number }>()
/** A permission ask counts once it has waited this long: auto mode's classifier answers most sooner. */
const ASK_SHOWN_MS = 4000

/** The oldest ask still waiting on the person, once it counts. */
const waitingAt = (at: number): LiveRun['waiting'] => {
  const shown = [...asks.values()].filter(a => a.kind === 'question' || at - a.since >= ASK_SHOWN_MS)
  return shown.sort((a, b) => a.since - b.since)[0]
}

// Other sessions' waits already announced, by session and when it began.
const announced = new Set<string>()

const liveOf = (list: PromptRun[], sessionUsd: number, at: number): LiveRun | undefined => {
  const p = list.findLast(r => r.status === 'running')
  if (!p) return undefined
  return {
    text: oneLine(p.text, 160),
    startedAt: p.startedAt,
    model: mainModelOf(normalize(p)),
    usd: promptCost(p, sessionUsd),
    tokens: total(promptTokens(p)),
    calls: promptCalls(p),
    agentsRunning: p.agents.filter(a => a.status === 'running').length,
    waiting: waitingAt(at),
  }
}

/** This session's entry as of now, from its own state: what the pane shows for it, and what it posts. */
// Reads state only, so a render may call it too.
async function ownEntry($: EngineInterface, at: number, key: string, ended = false): Promise<LedgerEntry> {
  const list = (await read($, prompts)).map(normalize)
  const s = await read($, session)
  const promptRows = await read($, rows)
  const finished = list.filter(p => p.status !== 'running' && p.endedAt !== undefined).map(p => toLedger(p, key, s.costUsd, at))
  const done = upsertPrompts(await read($, posted), finished, at)
  const first = promptRows[0]?.text ?? done[0]?.text ?? list[0]?.text
  const latest = promptRows.at(-1)?.text ?? list.at(-1)?.text
  return {
    session: key,
    updatedAt: at,
    startedAt: Math.min(at, done[0]?.startedAt ?? at, list[0]?.startedAt ?? at),
    label: first ? oneLine(first, 80) : '',
    ...(transcriptSeen.title ? { title: transcriptSeen.title } : {}),
    ...(transcriptSeen.lastActiveAt ? { lastActiveAt: transcriptSeen.lastActiveAt } : {}),
    latest: latest && latest !== first ? oneLine(latest, 80) : undefined,
    costUsd: s.costUsd,
    endedAt: ended ? at : undefined,
    live: ended ? undefined : liveOf(list, s.costUsd, at),
    prompts: done,
  }
}

/** Posts this session's entry to the ledger. */
// This session's own id and whether the desktop app draws it: read once per load, posted with
// every entry so another session's pane can link to it.
let selfId: { sessionId: string; isDesktop: boolean } | undefined
// What the session's own transcript says of it, read from its tail at most every 30 seconds and
// only when it grew: the title the sidebar shows (its latest custom title), and when the
// conversation last moved (its newest message's timestamp; a restart adds none).
const TRANSCRIPT_EVERY_MS = 30_000
const TRANSCRIPT_TAIL = 256 * 1024
let transcriptSeen: { at: number; size: number; title?: string; lastActiveAt?: number } = { at: -Infinity, size: -1 }

async function readTranscript($: EngineInterface, at: number): Promise<{ title?: string; lastActiveAt?: number }> {
  if (at - transcriptSeen.at < TRANSCRIPT_EVERY_MS) return transcriptSeen
  transcriptSeen = { ...transcriptSeen, at }
  try {
    const { transcriptPath } = await $.session.info()
    const { size } = await $.fs.stat(transcriptPath)
    if (size === transcriptSeen.size) return transcriptSeen
    const offset = Math.max(0, size - TRANSCRIPT_TAIL)
    const tail = (await $.fs.read(transcriptPath, { offset, length: size - offset })) as string
    let { title, lastActiveAt } = transcriptSeen
    for (const line of tail.split('\n')) {
      const isTitle = line.includes('"custom-title"')
      if (!isTitle && !line.includes('"timestamp"')) continue
      try {
        const row = JSON.parse(line) as { type?: string; customTitle?: string; timestamp?: string }
        if (row.type === 'custom-title' && row.customTitle?.trim()) title = oneLine(row.customTitle, 80)
        if ((row.type === 'user' || row.type === 'assistant') && row.timestamp) {
          const t = Date.parse(row.timestamp)
          if (Number.isFinite(t)) lastActiveAt = Math.max(lastActiveAt ?? 0, t)
        }
      } catch {
        // A row cut by the tail's start: the next one says it again.
      }
    }
    transcriptSeen = { at, size, title, lastActiveAt }
  } catch {
    // No transcript yet, or reads refused: the first prompt names the session instead.
  }
  return transcriptSeen
}

async function post($: EngineInterface, ended = false): Promise<void> {
  try {
    const at = await $.clock.now()
    try {
      selfId ??= { sessionId: await $.session.id(), isDesktop: await hasDesktop($) }
    } catch {
      // Unknown for now: the entry goes without a link, and the next post asks again.
    }
    const { title, lastActiveAt } = await readTranscript($, at)
    const entry = { ...(await ownEntry($, at, await keyOf($), ended)), ...selfId, ...(title ? { title } : {}), ...(lastActiveAt ? { lastActiveAt } : {}) }
    await update($, posted, () => entry.prompts)
    await $.store.set(LEDGER, putEntry(await readLedger($), entry, at))
    postedAt = at
  } catch {
    // Bookkeeping only: the next event or heartbeat posts again.
  }
}

// Whether this module's ticker runs. A reload of the mod mid-session starts no session, so the
// first event after it starts the ticker again (module scope starts over with the reload).
let ticking = false

// Set once the session has started: an event that finds it set with no ticker running follows a reload.
const hasStarted = atom({ plugin: 'usage-panel', key: 'hasStarted' } as const, false)

async function resume($: EngineInterface): Promise<void> {
  if (!ticking && (await read($, hasStarted))) tick($)
}

/**
 * Once a second: saves rows seen drawn, posts and reads the all-sessions ledger, and ticks running
 * clocks and the cache's countdown; when nothing runs and the cache has lapsed, once a minute, for
 * the reload countdown.
 */
function tick($: EngineInterface): void {
  if (ticking) return
  ticking = true
  $.clock.every(1000, () => {
    void (async () => {
      await saveDrawn($)
      const at = await $.clock.now()
      const list = await read($, prompts)
      const isRunning = list.some(p => p.status === 'running' || p.agents.some(a => a.status === 'running'))
      // All sessions: post what this one is doing, and read what the others are.
      if (at - postedAt >= (isRunning ? POST_RUNNING_MS : POST_IDLE_MS)) await post($)
      if (at - readAt >= READ_OTHERS_MS) {
        const others = await readOthers($, at)
        // Another session's clock ticks here too while it works.
        if (others.some(e => stateOf(e, at) === 'running')) {
          await update($, now, () => at)
          return
        }
      }
      // A second past the lapse too, so the band turns cold on time.
      const isWarm = (warmFor(list, await read($, cacheTtl), at) ?? -Infinity) > -1000
      if (!isRunning && !isWarm && Math.floor(at / 60_000) === Math.floor((await read($, now)) / 60_000)) return
      await update($, now, () => at)
    })()
  })
}

/**
 * Switches the desktop app to another session: its resume link names the session by its own id
 * and, for one the app already holds, brings it to the front. The pane cannot follow a `claude:`
 * link itself (it draws only `https:` ones), so the system's opener does.
 */
async function openSession($: EngineInterface, sessionId: string): Promise<void> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) return
  const url = `claude://resume?session=${sessionId}`
  let platform: string | undefined
  try {
    platform = (await $.session.info()).platform
  } catch {
    // Unknown: macOS's opener, the desktop app's main home.
  }
  const argv = platform === 'windows' ? ['cmd', '/c', 'start', '', url] : platform === 'linux' || platform === 'wsl' ? ['xdg-open', url] : ['open', url]
  try {
    const { exitCode, stderr } = await $.process.run(argv, { timeoutMs: 10_000 })
    if (exitCode !== 0) $.ui.toast(`Could not open that session: ${stderr.trim() || `exit ${exitCode}`}`)
  } catch (error) {
    $.ui.toast(`Could not open that session: ${String(error)}`)
  }
}

/** Text set inside a markdown link, its markup characters taken literally. */
const mdEscape = (s: string): string => s.replace(/[\\`*_[\]()<>#!|~]/g, c => `\\${c}`)

/** A session's state in a word, for the mark's alt. */
const STATE_WORD: Record<string, string> = { waiting: 'Needs your answer', running: 'Working', idle: 'Idle', ended: 'Closed', silent: 'Not responding' }

/** Reads the others' entries; the pane redraws when one of them moved. */
async function readOthers($: EngineInterface, at: number): Promise<LedgerEntry[]> {
  readAt = at
  const key = await read($, sessionKey)
  const others = (await readLedger($)).filter(e => e.session !== key)
  const latest = Math.max(0, ...others.map(e => e.updatedAt))
  if (latest !== (await read($, othersSeen))) await update($, othersSeen, () => latest)
  // A session that began waiting on you: said once, here too, so it is seen from any session.
  for (const e of others) {
    const w = e.live?.waiting
    if (!w || stateOf(e, at) !== 'waiting') continue
    const id = `${e.session}@${w.since}`
    if (announced.has(id)) continue
    announced.add(id)
    const what = w.kind === 'question' ? (w.tool === 'ExitPlanMode' ? 'a plan to approve' : 'a question') : `permission to use ${w.tool}`
    $.ui.toast(`“${oneLine(e.title || e.label || 'A session', 48)}” needs your answer: ${what}`, { timeoutMs: 10_000 })
  }
  return others
}

/** Where the context compacts: /context's window less its compaction buffer, estimated locally. */
async function measureCompact($: EngineInterface): Promise<void> {
  try {
    const b = (await $.session.usage({ breakdown: 'summary' })).context.breakdown
    if (!b) return
    const buffer = b.categories.find(c => c.kind === 'buffer')?.tokens ?? 0
    await update($, compact, () => ({ tokens: b.rawMaxTokens - buffer, isAuto: buffer > 0 }))
  } catch {
    // No session bound yet: the next turn measures it.
  }
}

/** The prompts shown in Costliest prompts. */
const TOP = 5

// ---- bookkeeping ------------------------------------------------------------------

const zero = (): Tokens => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })

const add = (t: Tokens, u: TurnUsage): Tokens => ({
  input: t.input + (u.input_tokens || 0),
  output: t.output + (u.output_tokens || 0),
  cacheRead: t.cacheRead + (u.cache_read_input_tokens || 0),
  cacheWrite: t.cacheWrite + (u.cache_creation_input_tokens || 0),
})

const sum = (a: Tokens, b: Tokens): Tokens => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
})

/** The prompt's tokens: its main loop and every subagent. */
const promptTokens = (p: PromptRun): Tokens => p.agents.reduce((t, a) => sum(t, a.tokens), p.tokens)

// Credits one model call to its model in the prompt's breakdown.
const useModel = (models: ModelUse[], model: string, usage: TurnUsage | null, agentId?: string): ModelUse[] => {
  if (!model) return models
  const one = models.find(m => m.model === model) ?? { model, mainCalls: 0, agentCalls: 0, agentIds: [], tokens: zero() }
  const next: ModelUse = {
    ...one,
    mainCalls: one.mainCalls + (agentId ? 0 : 1),
    agentCalls: one.agentCalls + (agentId ? 1 : 0),
    agentIds: agentId && !one.agentIds.includes(agentId) ? [...one.agentIds, agentId] : one.agentIds,
    tokens: usage ? add(one.tokens, usage) : one.tokens,
  }
  return models.some(m => m.model === model) ? models.map(m => (m.model === model ? next : m)) : [...models, next]
}

const figures = (u: Pick<SessionUsage, 'context' | 'rateLimits' | 'cost'>): SessionFigures => ({
  costUsd: u.cost?.usd ?? 0,
  contextTokens: u.context.tokens,
  contextWindow: u.context.window,
  contextPercent: u.context.percent,
  rateLimits: u.rateLimits.map(r => ({ kind: r.kind, percentUsed: r.percentUsed, resetsAt: r.resetsAt })),
})

// Subagents are filed under the prompt that was running when they started.
const withCurrent = (list: PromptRun[], fn: (p: PromptRun) => PromptRun): PromptRun[] => {
  const i = list.findLastIndex(p => p.status === 'running')
  return i < 0 ? list : list.map((p, j) => (j === i ? fn(p) : p))
}

const withAgent = (list: PromptRun[], id: string, fn: (a: AgentRun) => AgentRun): PromptRun[] =>
  list.map(p => (p.agents.some(a => a.id === id) ? { ...p, agents: p.agents.map(a => (a.id === id ? fn(a) : a)) } : p))

const statusOf = (reason: string): RunStatus => (reason === 'answer' ? 'done' : reason === 'aborted' ? 'aborted' : 'failed')

// Prompts kept by an earlier version of this mod may lack newer fields.
const normalize = (p: PromptRun): PromptRun => ({ ...p, models: p.models ?? [] })

const norm = (s: string): string => s.replace(/\s+/g, ' ').trim()

// A turn a background subagent's hand-back started reads as that, not as the message's markup.
const promptText = (text: string): string => (/^\s*<agent-message /.test(text) ? 'Subagent hand-back' : text)

// Your own prompts: typed here or sent from the Remote Control bridge.
const isPersons = (origin: { kind: string } | undefined): boolean => origin?.kind === 'composer' || origin?.kind === 'bridge'

// Records a prompt row once, by its id or, for a row first seen drawn, by its text.
const addRow = (list: PromptRow[], row: { id: string; text: string; isDrawn: boolean; sentAt?: number }): PromptRow[] => {
  const text = norm(row.text)
  if (!text || list.some(r => r.id === row.id || r.renderId === row.id)) return list
  if (row.isDrawn) {
    // The row was appended earlier under its uuid: remember the id it is drawn under.
    const i = list.findIndex(r => !r.renderId && r.text === text)
    if (i >= 0) return list.map((r, j) => (j === i ? { ...r, renderId: row.id } : r))
  }
  if (!row.isDrawn) return [...list, { id: row.id, text, sentAt: row.sentAt }]
  // Known only from its drawn row: sent before this mod was watching, so older than every
  // appended row; it goes after the other rows like it, in the order they are drawn.
  const at = list.findIndex(r => r.renderId !== r.id)
  const drawnRow = { id: row.id, renderId: row.id, text }
  return at < 0 ? [...list, drawnRow] : [...list.slice(0, at), drawnRow, ...list.slice(at)]
}

const oneLine = (s: string, max: number): string => {
  const flat = norm(s)
  return flat.length > max ? flat.slice(0, Math.max(1, max - 1)) + '…' : flat
}

const GLYPH: Record<RunStatus, string> = { running: '●', done: '✓', aborted: '◼', failed: '✗' }
const COLOR: Record<RunStatus, string> = { running: 'cyan', done: 'green', aborted: 'yellow', failed: 'red' }

const pctColor = (pct: number): string => (pct >= 90 ? 'red' : pct >= 70 ? 'yellow' : 'green')

const bar = (pct: number, width: number): string => {
  const filled = Math.round((Math.min(100, Math.max(0, pct)) / 100) * width)
  return '█'.repeat(filled) + '░'.repeat(width - filled)
}

const LIMIT_NAME: Record<string, string> = { five_hour: '5-hour', seven_day: '7-day', spend_limit: 'spend' }

/** Why a prompt cost more than its tokens suggest: its first call rewrote the cache. */
const rewriteNote = (p: PromptRun, costUsd: number): string | undefined => {
  const r = p.cacheRewrite
  if (!r) return undefined
  const why = r.idleMs > 5 * 60_000 ? `after ${fmtTime(r.idleMs)} idle (the cache lasts ${r.ttl})` : 'as the conversation changed (a compaction or model switch)'
  return `Cache rewritten ${why}: ${fmtTokens(r.tokens)} tokens, ≈${fmtUsd(rewriteUsd(r.tokens, r.ttl, promptTokens(p), costUsd))} of this prompt`
}

/** The band's cache countdown: warm while the next prompt still reads it; cold once it lapsed. */
const cacheLabel = (list: PromptRun[], ttl: CacheTtl, at: number): { label: string; isWarm: boolean } | undefined => {
  const left = warmFor(list, ttl, at)
  if (left === undefined) return undefined
  return left > 0 ? { label: `cache warm ${fmtTime(left)}`, isWarm: true } : { label: 'cache cold', isWarm: false }
}

// The desktop app draws the Usage pane; a terminal-only session draws the floating bar instead.
const hasDesktop = async ($: EngineInterface): Promise<boolean> => (await $.session.surfaces()).includes('desktop')

/** Expands or folds the terminal's floating bar. */
async function toggleBar($: EngineInterface): Promise<boolean> {
  const open = !(await read($, barOpen))
  await update($, barOpen, () => open)
  return open
}

async function togglePane($: EngineInterface): Promise<boolean> {
  if ((await $.ui.panes()).some(p => p.id === PANE)) {
    await $.ui.close({ id: PANE })
    return false
  }
  await $.ui.open({ id: PANE, title: TITLE })
  return true
}

// Prompt rows seen drawn, waiting to be saved: a render hook may not write state, so the
// next event or the ticker saves them (within a second). Module scope: a reload redraws.
let drawn: { id: string; text: string }[] = []

async function saveDrawn($: EngineInterface): Promise<void> {
  if (!drawn.length) return
  const batch = drawn
  drawn = []
  await update($, rows, list => batch.reduce((l, r) => addRow(l, { ...r, isDrawn: true }), list))
}

/** The full report: the pane's body, and the terminal's floating bar when it is expanded. */
async function report($: EngineInterface, ui: Elements[RenderSurface], surface: RenderSurface, bodyColumns: number) {
  const { Box, Text } = ui
  const list = (await read($, prompts)).map(normalize)
  const s = await read($, session)
  const promptRows = await read($, rows)
  const samples = await readSamples($)
  // `now` subscribes the pane to the ticker; the clock itself is what the burn rate reads against.
  const at = Math.max(await read($, now), await $.clock.now(), ...list.map(p => p.startedAt), 0)

  const costOf = (p: PromptRun): number =>
    Math.max(0, (p.costAtEnd ?? (p.status === 'running' ? s.costUsd : p.costAtStart)) - p.costAtStart)
  const elapsed = (r: { startedAt: number; endedAt?: number }) => (r.endedAt ?? at) - r.startedAt
  const calls = (p: PromptRun) => p.calls + p.agents.reduce((n, a) => n + a.calls, 0)
  const tools = (p: PromptRun) => p.tools + p.agents.reduce((n, a) => n + a.tools, 0)

  // Agents in spawn order, each child right under its parent.
  const ordered = (agents: AgentRun[]): { a: AgentRun; depth: number }[] => {
    const ids = new Set(agents.map(a => a.id))
    const out: { a: AgentRun; depth: number }[] = []
    const walk = (parent: string | undefined, depth: number) => {
      for (const a of agents) {
        const isChild = parent === undefined ? !a.parentId || !ids.has(a.parentId) : a.parentId === parent
        if (isChild) {
          out.push({ a, depth })
          walk(a.id, depth + 1)
        }
      }
    }
    walk(undefined, 0)
    return out
  }

  const comp = await read($, compact)
  const growth = comp && s.contextTokens !== undefined ? promptsUntil(list, s.contextTokens, comp.tokens) : undefined
  const forecast = growth && comp ? { ...growth, isAuto: comp.isAuto } : undefined

  const latest = list.at(-1)
  // The prompt card and subagents show the latest prompt.
  const focus = latest
  const agents = focus ? ordered(focus.agents) : []

  // All sessions: the others as they last posted, this one from its own state (live, to the second).
  // `othersSeen` subscribes the pane to their posts.
  await read($, othersSeen)
  const key = (await read($, sessionKey)) || 'this-session'
  const mine = await ownEntry($, at, key)
  const others = (await readLedger($)).filter(e => e.session !== key)
  const running = list.filter(p => p.status === 'running').map(p => toLedger(p, key, s.costUsd, at))
  const every = everyPrompt(others, key, [...mine.prompts, ...running])
  const shown = sessionsToShow([...others, mine], key, at)
  const today = totalsOf(every, dayStart(at), at)
  const hourly = hourlyUsd(every, dayStart(at), at)
  const limits = s.rateLimits.map(r => {
    const b = burnOf(r, samples, at)
    return { r, b, est: limitEstimate(b, every, at) }
  })
  const topEvery = costliestEvery(every, at - 7 * 24 * 60 * 60_000, TOP).map(p => ({
    p,
    usd: p.usd,
    tokens: p.tokens,
    where: p.session === key ? 'this session' : ((o => o?.title || o?.label)(others.find(e => e.session === p.session)) ?? 'another session'),
  }))
  const elsewhere = others.filter(e => stateOf(e, at) === 'running').length
  // Sessions waiting on you, this one included: they lead the heading, in amber where it can be.
  const needYou = [...others, mine].filter(e => stateOf(e, at) === 'waiting').length
  const sessionsTitle = `All sessions${needYou ? ` · ${needYou} need${needYou === 1 ? 's' : ''} you` : ''}${elsewhere ? ` · ${elsewhere} working elsewhere` : ''}`

  if (surface !== 'terminal' && 'Svg' in ui) {
    const { Svg } = ui
    const W = Math.max(260, Math.min(900, (bodyColumns || 48) * 8 - 8))
    const tiles = sessionTiles(W, s, { now: at, prompts: promptRows.length, compact: forecast })
    const card = focus
      ? promptCard(W, focus, promptTokens(focus), {
          costUsd: costOf(focus),
          elapsedMs: elapsed(focus),
          calls: calls(focus),
          tools: tools(focus),
          note: rewriteNote(focus, costOf(focus)),
        })
      : null
    return (
      <Box flexDirection="column" gap={1}>
        <Svg key="tiles" source={tiles.source} alt={tiles.alt} width={W} height={tiles.height} />
        {card ? (
          <Svg key="prompt" source={card.source} alt={card.alt} width={W} height={card.height} />
        ) : (
          <Text dimColor>Send a prompt to see its tokens, models and subagents.</Text>
        )}
        {agents.length > 0 && (
          <Box flexDirection="column">
            <Text bold>
              Subagents · {agents.length}
              {focus && focus.agents.some(a => a.status === 'running') ? ` (${focus.agents.filter(a => a.status === 'running').length} running)` : ''}
            </Text>
            {agents.map(({ a, depth }) => {
              const r = agentRow(W, a, depth, elapsed(a))
              return (
                <Svg
                  key={`agent:${a.id}`}
                  source={r.source}
                  alt={`${a.description || a.type}: ${a.type}, ${modelName(a.model)}, ${a.status}, ${fmtTokens(total(a.tokens))} tokens`}
                  width={W}
                  height={r.height}
                />
              )
            })}
          </Box>
        )}
        <Box flexDirection="column" gap={1}>
          <Text bold color={needYou ? NEEDS_YOU : undefined}>
            {sessionsTitle}
          </Text>
          {(() => {
            // A card per session: its mark, its title (a link that switches the desktop app to it,
            // where it has one there), its cost, then what it is doing and its strip, drawn.
            const { Markdown } = ui as Elements['desktop']
            const inner = W - 28
            const from = at - LANE_MS
            const maxUsd = Math.max(0.01, ...shown.flatMap(e => e.prompts.filter(p => p.endedAt > from).map(p => p.usd)))
            const alts: string[] = []
            const cards = shown.map((e, i) => {
              const isMine = e.session === key
              const l = sessionLine(e, at, isMine)
              const mark = sessionMark(l.state)
              // Cards sit unframed, a rule between them; only one waiting on you is framed, in amber.
              const nextWaits = i + 1 < shown.length && stateOf(shown[i + 1]!, at) === 'waiting'
              const isWaiting = l.state === 'waiting'
              const body = sessionBody(inner, e, at, { isMine, index: i, maxUsd, rule: !isWaiting && !nextWaits && i < shown.length - 1 })
              alts.push(body.alt)
              const href = `https://claude.ai/#usage-panel-open-${e.session}`
              const canOpen = !isMine && !!e.sessionId && e.isDesktop === true && l.state !== 'ended'
              const title = canOpen ? (
                <Markdown
                  key={`title:${e.session}`}
                  text={`**[${mdEscape(oneLine(l.title, 80))}](${href})**`}
                  pressableLinks={[href]}
                  onLinkPress={() => openSession($, e.sessionId ?? '')}
                />
              ) : (
                <Text key={`title:${e.session}`} bold dimColor={l.state === 'ended'} wrap="truncate-end">
                  {l.title}
                </Text>
              )
              return (
                <Box
                  key={`session:${e.session}`}
                  flexDirection="column"
                  borderStyle={l.state === 'waiting' ? 'round' : undefined}
                  borderColor={l.state === 'waiting' ? 'warning' : undefined}
                  paddingX="sm"
                  paddingY="xs"
                  gap="xs"
                >
                  <Box flexDirection="row" alignItems="center" justifyContent="space-between" gap="sm">
                    <Box flexDirection="row" alignItems="center" gap="sm" flexShrink={1}>
                      <Svg source={mark.source} alt={STATE_WORD[l.state] ?? l.state} width={18} height={18} />
                      {title}
                    </Box>
                    <Text bold dimColor={l.state === 'ended'}>
                      {fmtUsd(e.costUsd)}
                    </Text>
                  </Box>
                  <Svg source={body.source} alt={body.alt} />
                </Box>
              )
            })
            const axis = sessionsAxis(inner, alts)
            return (
              <Box key="sessions" flexDirection="column" gap="xs">
                {cards}
                <Box paddingX="sm">
                  <Svg source={axis.source} alt={axis.alt} />
                </Box>
              </Box>
            )
          })()}
          {(() => {
            const c = todayCard(W, today, hourly, new Date(at).getHours())
            return <Svg key="today" source={c.source} alt={c.alt} width={W} height={c.height} />
          })()}
          {limits.length > 0 && <Text bold>Burn rate</Text>}
          {limits.length > 0 &&
            (() => {
              // Side by side when the pane is wide enough, each as tall as the taller.
              const isRow = limits.length > 1 && W >= 560
              // Room for the Box's gap, whatever it measures on this surface.
              const gap = 16
              const cw = isRow ? Math.floor((W - gap * (limits.length - 1)) / limits.length) : W
              const tall = isRow ? Math.max(...limits.map(l => burnCard(cw, l.b, at, l.est).height)) : 0
              const cards = limits.map(l => ({ kind: l.r.kind, ...burnCard(cw, l.b, at, l.est, tall) }))
              return (
                <Box key="burn" flexDirection={isRow ? 'row' : 'column'} gap={1}>
                  {cards.map(c => (
                    <Svg key={`burn:${c.kind}`} source={c.source} alt={c.alt} width={cw} height={c.height} />
                  ))}
                </Box>
              )
            })()}
          {topEvery.length >= 2 &&
            (() => {
              const c = topCard(W, topEvery, at, 'Costliest prompts, all sessions')
              return (
                <Box key="top-every" flexDirection="column">
                  <Text bold>Costliest prompts · all sessions, 7 days</Text>
                  <Svg source={c.source} alt={c.alt} width={W} height={c.height} />
                </Box>
              )
            })()}
        </Box>
      </Box>
    )
  }

  // Terminal (and the editor and phone): the same content as text, drawn in characters.
  const cols = Math.max(40, bodyColumns || 60)
  const ctxPct = s.contextPercent ?? (s.contextTokens && s.contextWindow ? (s.contextTokens / s.contextWindow) * 100 : undefined)
  const t = focus ? promptTokens(focus) : zero()
  const reload = nextReset(s, at)
  const hit = cacheHit(t)
  const gaugeW = Math.max(10, Math.min(24, cols - 50))

  // A section's rule: the title in bold on a line in the accent, a figure at the right end.
  const rule = (title: string, right?: string) => {
    const r = ruleParts(title, cols, right)
    return (
      <Text key={`rule:${title}`} wrap="truncate-end">
        <Text color="claude">{r.lead}</Text>
        <Text bold>{r.title}</Text>
        <Text color="claude" dimColor>
          {r.fill}
        </Text>
        <Text bold>{r.right}</Text>
      </Text>
    )
  }
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

  // This session's figures.
  const ctx = ctxPct !== undefined ? gauge(ctxPct, gaugeW) : undefined
  const sessionBlock = (
    <Box flexDirection="column">
      {rule('This session', `${fmtUsd(s.costUsd)} · ${plural(promptRows.length, 'prompt')}`)}
      {reload && (
        <Text wrap="truncate-end">
          {'  '}Tokens reload in <Text bold color="claude">{fmtUntil(reload.at - at)}</Text>
          <Text dimColor>
            {' '}
            · {limitName(reload.kind)} · {fmtResetAt(reload.at, at)}
          </Text>
        </Text>
      )}
      {ctx && ctxPct !== undefined && (
        <Text wrap="truncate-end">
          {'  '}Context <Text color={pctColor(ctxPct)}>{ctx.on}</Text>
          <Text dimColor>{ctx.off}</Text> <Text bold>{Math.round(ctxPct)}%</Text>
          <Text dimColor>
            {s.contextTokens !== undefined ? ` · ${fmtTokens(s.contextTokens)} / ${fmtTokens(s.contextWindow)}` : ''}
            {forecast ? ' · ' : ''}
          </Text>
          {forecast && (
            <Text color={forecast.prompts <= 2 ? 'yellow' : undefined} dimColor={forecast.prompts > 2}>
              ~{plural(forecast.prompts, 'prompt')} to {forecast.isAuto ? 'auto-compact' : 'full'} (+{fmtTokens(forecast.perPrompt)} each)
            </Text>
          )}
        </Text>
      )}
    </Box>
  )

  // The prompt in progress (or the last one): its tokens, each model's share, its subagents as a tree.
  const promptTotal = total(t)
  const nameW = Math.max(10, ...(focus?.models ?? []).map(m => modelName(m.model).length + 1))
  const shareW = Math.max(6, Math.min(16, cols - 70))
  const promptBlock = (
    <Box flexDirection="column" marginTop={1}>
      {rule('This prompt', focus ? `≈${fmtUsd(costOf(focus))} · ${fmtTime(elapsed(focus))}` : undefined)}
      {focus ? (
        <Box flexDirection="column">
          <Text wrap="truncate-end">
            {'  '}
            <Text color={COLOR[focus.status]}>{GLYPH[focus.status]}</Text> <Text bold>“{oneLine(focus.text, cols - 8) || '(no text)'}”</Text>
          </Text>
          <Text wrap="truncate-end">
            {'    '}Tokens <Text bold>{fmtTokens(promptTotal)}</Text>
            <Text dimColor>{hit === undefined ? '' : ` · ${Math.round(hit)}% cache hit`}</Text>
          </Text>
          {focus.cacheRewrite && (
            <Text color="yellow" wrap="wrap">
              {'    '}
              {rewriteNote(focus, costOf(focus))}
            </Text>
          )}
          {focus.models.length ? (
            focus.models.map(m => {
              const frac = promptTotal ? total(m.tokens) / promptTotal : 0
              const b = share(frac, shareW)
              return (
                <Text key={m.model} wrap="truncate-end">
                  {'    '}
                  <Text bold>{modelName(m.model).padEnd(nameW)}</Text>
                  <Text color={modelColor(m.model)}>{b.on}</Text>
                  <Text dimColor>{b.off}</Text> {String(Math.round(frac * 100)).padStart(3)}%{' '}
                  <Text dimColor>
                    {fmtTokens(total(m.tokens))} tok
                  </Text>
                </Text>
              )
            })
          ) : (
            <Text dimColor>{'    '}waiting for the first model call…</Text>
          )}
          {agents.length > 0 && (
            <Text wrap="truncate-end">
              {'    '}Subagents · {agents.length}
              <Text dimColor>{focus.agents.some(a => a.status === 'running') ? ` (${focus.agents.filter(a => a.status === 'running').length} running)` : ''}</Text>
            </Text>
          )}
          {agents.map(({ a, depth }, i) => {
            const isLast = !agents.slice(i + 1).some(x => x.depth <= depth)
            return (
              <Text key={a.id} wrap="truncate-end">
                {'    '}
                <Text dimColor>
                  {'│ '.repeat(depth)}
                  {isLast ? '└ ' : '├ '}
                </Text>
                <Text color={COLOR[a.status]}>{GLYPH[a.status]}</Text> <Text bold>{a.description || a.type}</Text>
                <Text dimColor>
                  {' '}
                  · {a.type} · {modelName(a.model)} · {fmtTime(elapsed(a))} · {a.calls} calls · {a.tools} tools · {fmtTokens(total(a.tokens))} tok
                </Text>
              </Text>
            )
          })}
        </Box>
      ) : (
        <Text dimColor>{'  '}Send a prompt to see its tokens, models and subagents.</Text>
      )}
    </Box>
  )

  // Every session: a row each with its strip of the last five hours, then today by the hour.
  const laneW = Math.max(12, Math.min(30, Math.floor(cols * 0.28)))
  const titleW = Math.max(12, cols - laneW - 18)
  const hourNow = new Date(at).getHours()
  const hours = spark(hourly)
  const peak = hourly.indexOf(Math.max(...hourly))
  const sessionsBlock = (
    <Box flexDirection="column" marginTop={1}>
      {rule(sessionsTitle, `today ${fmtUsd(today.usd)}`)}
      {shown.map(e => {
        const l = sessionLine(e, at, e.session === key)
        const runs = lane(e, at - LANE_MS, at, laneW, l.state === 'running')
        return (
          <Box key={`session:${e.session}`} flexDirection="column">
            <Text wrap="truncate-end">
              {'  '}
              <Text color={l.state === 'waiting' ? 'yellow' : l.state === 'running' ? 'cyan' : l.state === 'silent' ? 'yellow' : undefined} bold={l.state === 'waiting'} dimColor={l.state === 'ended'}>
                {l.state === 'waiting' ? '!' : l.state === 'running' ? '●' : l.state === 'idle' ? '✓' : '○'}
              </Text>{' '}
              <Text bold={l.state !== 'ended'} color={l.state === 'waiting' ? 'yellow' : undefined} dimColor={l.state === 'ended'}>
                {fit(l.title, titleW)}
              </Text>{' '}
              <Text dimColor>▕</Text>
              {runs.map((r, i) => (
                <Text key={`run:${i}`} color={r.kind === 'live' ? (l.state === 'waiting' ? 'yellow' : 'cyan') : r.kind === 'done' ? (e.session === key ? 'claude' : undefined) : undefined} dimColor={r.kind === 'idle'}>
                  {r.text}
                </Text>
              ))}
              <Text dimColor>▏</Text> <Text bold={l.state !== 'ended'}>{fmtUsd(e.costUsd).padStart(7)}</Text>
            </Text>
            <Text color={l.state === 'waiting' ? 'yellow' : undefined} dimColor={l.state !== 'waiting'} wrap="truncate-end">
              {'      '}
              {l.sub}
            </Text>
          </Box>
        )
      })}
      <Text dimColor wrap="truncate-end">
        {' '.repeat(5 + titleW + 1)}
        {'5h ago'.padEnd(laneW - 1)}now
      </Text>
      <Text wrap="truncate-end">
        {'  '}Today <Text bold>{fmtUsd(today.usd)}</Text>
        <Text dimColor>
          {' '}
          · {fmtTokens(today.tokens)} tokens · {plural(today.prompts, 'prompt')} · {plural(today.sessions, 'session')}
        </Text>
      </Text>
      {today.usd > 0 && (
        <Text wrap="truncate-end">
          {'  '}
          <Text dimColor>by hour ▕</Text>
          <Text dimColor>{hours.slice(0, hourNow)}</Text>
          <Text color="claude">{hours.slice(hourNow, hourNow + 1) || ' '}</Text>
          <Text dimColor>{hours.slice(hourNow + 1)}▏ 00–23 · peak {String(peak).padStart(2, '0')}:00 {fmtUsd(hourly[peak] ?? 0)}</Text>
        </Text>
      )}
    </Box>
  )

  // Each limit: how full, its window as a sparkline with the pace carried on, and the estimate.
  const sparkW = Math.max(12, Math.min(36, cols - 50))
  const limitsBlock = limits.length > 0 && (
    <Box flexDirection="column" marginTop={1}>
      {rule('Limits · all sessions')}
      {limits.map(({ r, b, est }) => {
        const g = gauge(r.percentUsed, gaugeW)
        const f = b.forecast
        const pace = b.rate === undefined ? 'measuring…' : `${b.rate >= 10 ? Math.round(b.rate) : b.rate.toFixed(1)}%/${b.perLabel}`
        const reset = b.resetAt !== undefined ? fmtResetAt(b.resetAt, at) : ''
        const [line, color] =
          f.kind === 'measuring'
            ? ['shows once the window has moved', undefined]
            : f.kind === 'idle'
              ? [`no use lately, stays at ${Math.round(b.pct)}%`, 'green']
              : f.kind === 'hits'
                ? [`hits 100% at ${fmtResetAt(f.at, at)}${b.resetAt !== undefined ? `, ${fmtUntil(b.resetAt - f.at)} before reload` : ''}`, 'red']
                : [`on pace for ${Math.round(f.atReset)}% at reload ${reset}`.trim(), pctColor(f.atReset)]
        const w = windowSpark(b, at, sparkW)
        const pad = ' '.repeat(10)
        return (
          <Box key={`limit:${r.kind}`} flexDirection="column">
            <Text wrap="truncate-end">
              {'  '}
              <Text bold>{(LIMIT_NAME[r.kind] ?? r.kind).padEnd(8)}</Text>
              <Text color={pctColor(r.percentUsed)}>{g.on}</Text>
              <Text dimColor>{g.off}</Text> <Text bold>{Math.round(r.percentUsed)}%</Text>
              <Text dimColor>{b.resetAt !== undefined ? ` · resets ${reset} · in ${fmtUntil(b.resetAt - at)}` : ''}</Text>
            </Text>
            <Text wrap="truncate-end">
              {pad}
              <Text color={pctColor(r.percentUsed)}>{w.past}</Text>
              <Text color={color} dimColor>
                {w.future}
              </Text>{' '}
              <Text bold>{pace}</Text> · <Text color={color}>{line}</Text>
            </Text>
            <Text wrap="truncate-end">
              {pad}
              <Text dimColor>used </Text>
              <Text bold>{fmtUsd(est.spent.usd)}</Text>
              <Text dimColor>
                {' '}
                · {fmtTokens(est.spent.tokens)} tok · {plural(est.spent.prompts, 'prompt')} · {plural(est.spent.sessions, 'session')}
              </Text>
            </Text>
            {est.pace && (
              <Text wrap="truncate-end">
                {pad}
                <Text dimColor>pace </Text>
                <Text bold>
                  {fmtUsd(est.pace.usd)}/{est.pace.perLabel}
                </Text>
                <Text dimColor>{est.usdAtReset !== undefined ? ` → ≈${fmtUsd(est.usdAtReset)} by the reload` : ''}</Text>
              </Text>
            )}
            <Text wrap="truncate-end">
              {pad}
              <Text dimColor>left </Text>
              {est.left && est.perPoint ? (
                <Text>
                  <Text bold color={pctColor(r.percentUsed)}>
                    ≈{fmtUsd(est.left.usd)}
                  </Text>
                  <Text dimColor>
                    {' '}
                    · {fmtTokens(est.left.tokens)} tok{est.left.prompts !== undefined ? ` · ~${plural(est.left.prompts, 'prompt')}` : ''} · 1% ≈ {fmtUsd(est.perPoint.usd)}
                  </Text>
                </Text>
              ) : (
                <Text dimColor>estimated once the limit has moved 2 points</Text>
              )}
            </Text>
          </Box>
        )
      })}
    </Box>
  )

  const topEveryBlock = topEvery.length >= 2 && (
    <Box flexDirection="column" marginTop={1}>
      {rule('Costliest prompts · all sessions, 7 days')}
      {topEvery.map(({ p, usd, tokens, where }, i) => (
        <Text key={`top-every:${p.session}:${p.id}`} wrap="truncate-end">
          {'  '}
          {i + 1}. <Text bold>{fmtUsd(usd).padStart(6)}</Text> “{oneLine(p.text, Math.max(16, cols - 60)) || '(no text)'}”
          <Text dimColor>
            {' '}
            · {fmtTokens(tokens)} tok · {where}
          </Text>
        </Text>
      ))}
    </Box>
  )

  return (
    <Box flexDirection="column">
      {/* The terminal's bar shows the first rows and scrolls the rest: the account-wide view comes
          right after this session's figures, as the band's first line already sums up the prompt. */}
      {sessionBlock}
      {sessionsBlock}
      {limitsBlock}
      {promptBlock}
      {topEveryBlock}
    </Box>
  )
}

/**
 * The terminal's band: a framed bar floating above the prompt, in place of the pane. Its first
 * line is the prompt in progress (or the last one), its second the session's figures; the
 * Usage button unfolds the full report inside it.
 */
async function floatingBar($: EngineInterface, ui: Elements[RenderSurface], bodyColumns: number, list: PromptRun[], below: unknown) {
  const { Box, Text, Button } = ui
  const s = await read($, session)
  const isOpen = await read($, barOpen)
  const last = list.at(-1)
  const at = Math.max(await read($, now), last?.startedAt ?? 0)
  // Inside the frame: its two borders and one cell of padding each side.
  const cols = Math.max(30, (bodyColumns || 100) - 4)
  const toggle = <Button key="usage-toggle" label={isOpen ? 'Less' : 'Usage'} plain onPress={() => void toggleBar($)} />

  let promptLine = <Text dimColor>Send a prompt to see its tokens, models and cost.</Text>
  if (last) {
    const p = normalize(last)
    const t = promptTokens(p)
    const elapsedMs = (p.endedAt ?? at) - p.startedAt
    const cost = Math.max(0, (p.costAtEnd ?? (p.status === 'running' ? s.costUsd : p.costAtStart)) - p.costAtStart)
    const mainModel = mainModelOf(p)
    const others = p.models.filter(m => m.model !== mainModel).map(m => modelName(m.model))
    // The cache's countdown once the prompt is done: while it runs, every call keeps it warm.
    const cache = p.status === 'running' ? undefined : cacheLabel(list, await read($, cacheTtl), Math.max(at, await $.clock.now()))
    promptLine = (
      <Box flexDirection="row" gap={1}>
        <Text color={COLOR[p.status]}>{GLYPH[p.status]}</Text>
        <Text bold>{mainModel ? modelName(mainModel) : '—'}</Text>
        <Text dimColor wrap="truncate-end">
          {mainModel}
          {others.length ? ` +${others.join(', +')}` : ''}
        </Text>
        <Text>│</Text>
        <Text bold>{fmtTokens(total(t))} tokens</Text>
        <Text dimColor>({fmtTokens(t.output)} out)</Text>
        <Text>│</Text>
        <Text dimColor>
          {fmtTime(elapsedMs)} · ≈{fmtUsd(cost)}
        </Text>
        {cache && (
          <Box flexDirection="row" gap={1}>
            <Text>│</Text>
            <Text color={cache.isWarm ? 'cyan' : undefined} dimColor={!cache.isWarm}>
              {cache.label}
            </Text>
          </Box>
        )}
      </Box>
    )
  }

  const reload = nextReset(s, at)
  const ctxPct = s.contextPercent ?? (s.contextTokens && s.contextWindow ? (s.contextTokens / s.contextWindow) * 100 : undefined)
  const summary = (
    <Text wrap="truncate-end">
      {reload ? (
        <Text>
          Reload in <Text bold color="claude">{fmtUntil(reload.at - at)}</Text>
          <Text dimColor> · </Text>
        </Text>
      ) : null}
      Cost <Text bold>{fmtUsd(s.costUsd)}</Text>
      {ctxPct !== undefined && (
        <Text>
          <Text dimColor> · </Text>context <Text color={pctColor(ctxPct)}>{bar(ctxPct, 8)}</Text> {Math.round(ctxPct)}%
        </Text>
      )}
      {s.rateLimits.map(r => (
        <Text key={`limit:${r.kind}`}>
          <Text dimColor> · </Text>
          {LIMIT_NAME[r.kind] ?? r.kind} <Text color={pctColor(r.percentUsed)}>{Math.round(r.percentUsed)}%</Text>
        </Text>
      ))}
    </Text>
  )

  return (
    <Box flexDirection="column">
      <Box flexDirection="column" borderStyle="round" borderColor="claude" paddingX={1}>
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          {promptLine}
          {toggle}
        </Box>
        {summary}
        {isOpen && (
          <Box marginTop={1} flexDirection="column">
            {await report($, ui, 'terminal', cols)}
          </Box>
        )}
      </Box>
      {below as never}
    </Box>
  )
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'usage-panel',
      description: 'Show or hide the live Usage pane: this session, this prompt, every session and the limits',
    })
    try {
      const usage = await $.session.usage()
      await update($, session, () => figures(usage))
      const at = await $.clock.now()
      await update($, now, () => at)
      if (usage.rateLimits.length) await $.store.set(SAMPLES, addSamples(await readSamples($), figures(usage).rateLimits, at))
    } catch {
      // No figures yet: the first session.measure fills them.
    }
    const ttl = (await $.store.get(TTL)) as CacheTtl | undefined
    if (ttl) await update($, cacheTtl, () => ttl)
    void measureCompact($)
    void post($)
    await update($, hasStarted, () => true)
    tick($)
    if (await hasDesktop($)) void $.ui.open({ id: PANE, title: TITLE })
    return started
  })

  // The desktop app may attach after the session started: it gets the pane then.
  on('session.attach', { surface: 'desktop' }, async ($, e, next) => {
    const result = await next(e)
    void $.ui.open({ id: PANE, title: TITLE })
    return result
  })

  on('command.run', { command: 'usage-panel' }, async $ =>
    (await hasDesktop($))
      ? { text: (await togglePane($)) ? 'Usage pane opened.' : 'Usage pane closed.' }
      : { text: (await toggleBar($)) ? 'Usage bar expanded.' : 'Usage bar folded.' },
  )

  // /clear starts the session over. Its prompts so far stay in the ledger under the old key, which
  // closes; the session carries on under a new one.
  on('session.end', async ($, e, next) => {
    await post($, true)
    if (e.reason === 'clear') {
      await update($, sessionKey, () => '')
      await update($, posted, () => [])
      await update($, prompts, () => [])
      await update($, rows, () => [])
      await update($, session, s => ({ ...s, costUsd: 0 }))
    }
    return next(e)
  })

  // Cost, context and rate limits, as the status line and /cost see them.
  on('session.measure', async ($, e, next) => {
    await resume($)
    const result = await next(e)
    await update($, session, () => figures(e))
    // The cost often lands just after the prompt completed: it belongs to that prompt, while no
    // newer one has started.
    const usd = figures(e).costUsd
    const last = (await read($, prompts)).at(-1)
    if (last && last.status !== 'running' && last.costAtEnd !== undefined && usd > last.costAtEnd) {
      await update($, prompts, list => list.map(p => (p === list.at(-1) ? { ...p, costAtEnd: usd } : p)))
      await post($)
    }
    if (e.rateLimits.length) {
      const at = await $.clock.now()
      const kept = await readSamples($)
      const moved = addSamples(kept, figures(e).rateLimits, at)
      if (JSON.stringify(moved) !== JSON.stringify(kept)) await $.store.set(SAMPLES, moved)
      await warnPace($, figures(e).rateLimits, moved, at)
    }
    return result
  })

  // Your prompts as the conversation keeps them, by row id: the prompt list.
  on('session.append', { door: 'prompt' }, async ($, e, next) => {
    await resume($)
    const result = await next(e)
    await saveDrawn($)
    if (!e.agentId && isPersons(e.origin)) {
      const text = e.message.content.map(b => (b.type === 'text' ? b.text : '')).join('\n')
      const sentAt = await $.clock.now()
      await update($, rows, list => addRow(list, { id: e.uuid, text, isDrawn: false, sentAt }))
    }
    return result
  })

  // Your prompts' rows in the conversation, as drawn: prompts sent before this mod loaded,
  // and the id each is drawn under (so it is listed once). The drawing is the engine's.
  on('ui.render', { component: 'UserMessage' }, async ($, e, next) => {
    if (isPersons(e.props.origin)) {
      const id = e.requestId
      const known = await read($, rows)
      if (!known.some(r => r.id === id || r.renderId === id) && !drawn.some(r => r.id === id)) {
        drawn.push({ id, text: e.props.text })
      }
    }
    return next(e)
  })

  // A main-loop turn: one per prompt (a subagent's run raises none).
  on('turn.start', async ($, e, next) => {
    await resume($)
    const result = await next(e)
    // A background subagent's run starts a turn of its own: it is not a prompt (its calls are
    // filed under its spawn), and must not close the prompt that is running.
    if ((e as { agentId?: string }).agentId) return result
    await saveDrawn($)
    const at = await $.clock.now()
    const { costUsd } = await read($, session)
    const run: PromptRun = {
      turnId: result.turnId ?? e.turnId,
      text: promptText(e.text),
      status: 'running',
      startedAt: at,
      model: '',
      calls: 0,
      tools: 0,
      tokens: zero(),
      costAtStart: costUsd,
      agents: [],
      models: [],
    }
    // A turn that never completed (the session was killed mid-turn) is closed here.
    await update($, prompts, list =>
      [...list.map(p => (p.status === 'running' ? { ...p, status: 'aborted' as const, endedAt: p.endedAt ?? at } : p)), run].slice(-KEEP),
    )
    await update($, now, () => at)
    await post($)
    return result
  })

  // Every model call, main loop or subagent: tokens, model and the tools it asked for.
  on('turn.step', async function* ($, e, next) {
    await resume($)
    const calledAt = await $.clock.now()
    const result = yield* next(e)
    const usage = result.usage
    const tools = result.toolUses.length
    const model = usage?.model || e.model
    const held = await read($, prompts)
    if (e.agentId) {
      const id = e.agentId
      await update($, prompts, list =>
        withAgent(list, id, a => ({
          ...a,
          model: model || a.model,
          calls: a.calls + 1,
          tools: a.tools + tools,
          tokens: usage ? add(a.tokens, usage) : a.tokens,
        })).map(p => (p.agents.some(a => a.id === id) ? { ...p, models: useModel(p.models ?? [], model, usage, id) } : p)),
      )
    } else {
      const at = await $.clock.now()
      // The prompt's first call: did the cache still hold the conversation since the last call?
      const mine = held.find(p => p.turnId === e.turnId)
      const before = mine && mine.calls === 0 ? lastCallOf(held.filter(p => p !== mine)) : undefined
      let rewrite: PromptRun['cacheRewrite']
      if (usage && before !== undefined) {
        const t = add(zero(), usage)
        const idleMs = calledAt - before
        const ttl = await read($, cacheTtl)
        const learned = learnTtl(ttl, idleMs, !isRewrite(t))
        if (learned !== ttl) {
          await update($, cacheTtl, () => learned)
          await $.store.set(TTL, learned)
        }
        if (isRewrite(t)) rewrite = { tokens: t.cacheWrite, idleMs, ttl: learned }
      }
      await update($, prompts, list =>
        list.map(p =>
          p.turnId !== e.turnId
            ? p
            : {
                ...p,
                model: p.model || model,
                calls: p.calls + 1,
                tools: p.tools + tools,
                tokens: usage ? add(p.tokens, usage) : p.tokens,
                models: useModel(p.models ?? [], model, usage),
                lastCallAt: at,
                contextAfter: usage
                  ? usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens + usage.output_tokens
                  : p.contextAfter,
                cacheRewrite: rewrite ?? p.cacheRewrite,
              },
        ),
      )
    }
    return result
  })

  // Waiting on the person: a permission check that asks a person, kept until its call ends.
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    if (verdict.decision === 'ask' && e.approver === 'person' && e.tool_use_id && !asks.has(e.tool_use_id)) {
      asks.set(e.tool_use_id, { kind: 'permission', tool: e.tool, since: await $.clock.now() })
    }
    return verdict
  }).catch(($, e, next) => next(e)) // bookkeeping only: never stand in a check's way

  // A question put to the person lasts as long as its call; any wait ends with the call.
  on('tool.call', async ($, e, next) => {
    const id = e.tool_use_id
    if (QUESTION_TOOLS.has(e.tool) && !asks.has(id)) asks.set(id, { kind: 'question', tool: e.tool, since: await $.clock.now() })
    try {
      return await next(e)
    } finally {
      if (asks.delete(id)) void post($)
    }
  }).catch(($, e, next) => next(e))

  // A subagent started: filed under the running prompt, nested under its parent.
  on('agent.spawn', async ($, e, next) => {
    const started = await next(e)
    if (started.deny !== undefined) return started
    const at = await $.clock.now()
    const run: AgentRun = {
      id: started.agentId ?? e.tool_use_id,
      parentId: e.parentAgentId,
      type: e.subagentType,
      description: e.description,
      model: started.model,
      status: 'running',
      startedAt: at,
      calls: 0,
      tools: 0,
      tokens: zero(),
    }
    await update($, prompts, list => withCurrent(list, p => ({ ...p, agents: [...p.agents.filter(a => a.id !== run.id), run] })))
    await update($, now, () => at)
    return started
  }).catch(($, e, next) => next(e)) // bookkeeping only: never stand in a spawn's way

  on('turn.complete', async ($, e, next) => {
    await resume($)
    const result = await next(e)
    const at = await $.clock.now()
    const status = statusOf(e.reason)
    if (e.agentId) {
      const id = e.agentId
      await update($, prompts, list => withAgent(list, id, a => ({ ...a, status, endedAt: at })))
    } else {
      const { costUsd } = await read($, session)
      await update($, prompts, list =>
        list.map(p => (p.turnId === e.turnId ? { ...p, status, endedAt: at, costAtEnd: costUsd } : p)),
      )
      await measureCompact($)
      // A turn that ended waits on nobody, whatever a call left behind.
      asks.clear()
    }
    await update($, now, () => at)
    await post($)
    return result
  })

  // ---- the pane -------------------------------------------------------------------

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => report($, $.ui.resolve(e), e.surface, e.props.bodyColumns))

  // ---- the band above the prompt: this prompt's tokens and model ------------------------

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const list = await read($, prompts)
    const last = list.at(-1)
    if (e.props.hasSurvey) return next(e)
    if (e.surface === 'terminal') return floatingBar($, $.ui.resolve(e), e.props.bodyColumns, list, await next(e))
    if (!last) return next(e)
    // The band is shared: what the plugins beneath draw there stays, below this row.
    const below = await next(e)
    const p = normalize(last)
    const s = await read($, session)
    const at = Math.max(await read($, now), p.startedAt)
    const t = promptTokens(p)
    const elapsedMs = (p.endedAt ?? at) - p.startedAt
    const cost = Math.max(0, (p.costAtEnd ?? (p.status === 'running' ? s.costUsd : p.costAtStart)) - p.costAtStart)
    const mainModel = mainModelOf(p)
    const others = p.models.filter(m => m.model !== mainModel).map(m => modelName(m.model))
    // The cache's countdown once the prompt is done: while it runs, every call keeps it warm.
    const cache = p.status === 'running' ? undefined : cacheLabel(list, await read($, cacheTtl), Math.max(at, await $.clock.now()))
    const alt = `${mainModel || 'no model yet'}${others.length ? ` + ${others.join(', ')}` : ''}: ${fmtTokens(total(t))} tokens (${fmtTokens(t.output)} out), ${fmtTime(elapsedMs)}, ≈${fmtUsd(cost)}${cache ? `, ${cache.label}` : ''}`

    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const open = <Button key="usage-open" label="Usage" plain onPress={() => void togglePane($)} />

    if ('Svg' in ui) {
      const { Svg } = ui
      const W = Math.max(220, Math.min(1400, (e.props.bodyColumns || 100) * 8 - 72))
      const row = bandRow(W, p, t, elapsedMs, cost, cache)
      return (
        <Box flexDirection="column">
          <Box flexDirection="row" alignItems="center" gap={1}>
            <Svg key="usage-band" source={row.source} alt={alt} width={W} height={row.height} />
            {open}
          </Box>
          {below}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Box flexDirection="row" alignItems="center" gap={1}>
          <Text>{alt}</Text>
          {open}
        </Box>
        {below}
      </Box>
    )
  })
}
