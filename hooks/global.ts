// All sessions: each session posts its finished prompts to a ledger in the store (account-wide,
// like the burn-rate readings), and the pane reads every session's from it. Pure functions here;
// the bookkeeping is in register.tsx and the drawing in draw.ts.
import { windowOf } from './burn'
import type { Burn } from './burn'
import type { LedgerEntry, LedgerPrompt } from '../types'

const HOUR = 60 * 60_000

/** Prompts older than this are dropped: past the longest window. */
export const LEDGER_KEEP_MS = 8 * 24 * HOUR
/** One session's prompts kept at most, newest kept. */
const LEDGER_PER_SESSION = 1000
/** The limit has to move this many points before a point's worth of use is estimated. */
const MIN_POINTS = 2

const isFresh = (p: LedgerPrompt, at: number): boolean => at - p.endedAt < LEDGER_KEEP_MS

/** Adds or replaces prompts in a session's own list, by id; drops the stale. */
export const upsertPrompts = (list: LedgerPrompt[], add: LedgerPrompt[], at: number): LedgerPrompt[] => {
  const ids = new Set(add.map(p => p.id))
  return [...list.filter(p => !ids.has(p.id)), ...add]
    .filter(p => isFresh(p, at))
    .sort((a, b) => a.endedAt - b.endedAt)
    .slice(-LEDGER_PER_SESSION)
}

/**
 * The ledger with one session's entry replaced by `entry`. Each session writes its whole entry, so
 * a write another session raced past is restored the next time this one writes.
 */
export const putEntry = (ledger: LedgerEntry[], entry: LedgerEntry, at: number): LedgerEntry[] => [
  ...ledger
    .filter(e => e.session !== entry.session)
    .map(e => ({ ...e, prompts: e.prompts.filter(p => isFresh(p, at)) }))
    // A session stays listed while it has prompts in the windows, or was active today.
    .filter(e => e.prompts.length > 0 || at - e.updatedAt < 24 * HOUR),
  entry,
]

/** A session that wrote nothing for this long is gone (killed, or its machine asleep). */
export const STALE_MS = 2 * 60_000

export type SessionState = 'waiting' | 'running' | 'idle' | 'ended' | 'silent'

/** What a session is doing, as its entry says, from how recently it wrote. */
/** Silent this long, a session was closed without saying so (its terminal tab or window shut). */
export const GONE_MS = 10 * 60_000

export const stateOf = (e: LedgerEntry, now: number): SessionState =>
  e.endedAt !== undefined || now - e.updatedAt > GONE_MS ? 'ended' : now - e.updatedAt > STALE_MS ? 'silent' : e.live?.waiting ? 'waiting' : e.live ? 'running' : 'idle'

/** An idle session stays listed this long after it last moved: then it is done, not active. */
export const IDLE_SHOWN_MS = 30 * 60_000

/**
 * When a session last moved: now while it works or waits on you; else its transcript's newest
 * message, or its newest finished prompt, whichever is later (a restart moves neither); 0 when
 * neither says, as for a session opened and left untouched.
 */
export const lastActiveOf = (e: LedgerEntry, now: number): number =>
  e.live && now - e.updatedAt <= STALE_MS ? e.updatedAt : Math.max(e.lastActiveAt ?? 0, e.prompts.at(-1)?.endedAt ?? 0)

/**
 * The sessions to list: the active ones, working, waiting on you, or idle but moved within the
 * last half hour (this one always); the ones waiting on you first, then the most recently active.
 * The rest drop out; their prompts still count in the totals.
 */
export const sessionsToShow = (ledger: LedgerEntry[], mine: string, now: number): LedgerEntry[] => {
  const isActive = (e: LedgerEntry) => {
    const s = stateOf(e, now)
    return s === 'waiting' || s === 'running' || (s === 'idle' && now - lastActiveOf(e, now) <= IDLE_SHOWN_MS)
  }
  const rank = (e: LedgerEntry) => (stateOf(e, now) === 'waiting' ? 0 : 1)
  return ledger
    .filter(e => e.session === mine || isActive(e))
    .sort((a, b) => rank(a) - rank(b) || lastActiveOf(b, now) - lastActiveOf(a, now))
}

/** Every session's prompts: the others' from the ledger, this one's from its own live list. */
export const everyPrompt = (ledger: LedgerEntry[], mine: string, own: LedgerPrompt[]): LedgerPrompt[] => [
  ...ledger.filter(e => e.session !== mine).flatMap(e => e.prompts),
  ...own,
]

export type Totals = { usd: number; tokens: number; prompts: number; calls: number; sessions: number }

/** What the prompts that ended in (from, to] used, across sessions. */
export const totalsOf = (list: LedgerPrompt[], from: number, to: number): Totals => {
  const inside = list.filter(p => p.endedAt > from && p.endedAt <= to)
  return {
    usd: inside.reduce((n, p) => n + p.usd, 0),
    tokens: inside.reduce((n, p) => n + p.tokens, 0),
    prompts: inside.length,
    calls: inside.reduce((n, p) => n + p.calls, 0),
    sessions: new Set(inside.map(p => p.session)).size,
  }
}

/** Local midnight of the day `at` falls in. */
export const dayStart = (at: number): number => {
  const d = new Date(at)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

export type LimitEstimate = {
  kind: string
  pct: number
  resetAt?: number
  /** Used across sessions since the window opened (as far back as the ledger reaches). */
  spent: Totals
  /** Spend per hour (5-hour) or per day (7-day) over the burn rate's lookback. */
  pace?: { usd: number; perLabel: string }
  /** Where that pace leads by the reload. */
  usdAtReset?: number
  /** What one point of the limit took, and what the points left are worth at that rate. */
  perPoint?: { usd: number; tokens: number }
  left?: { usd: number; tokens: number; prompts?: number }
}

/**
 * One limit's estimate: what every session used in its window, how fast, and what the rest of it
 * is worth, from how far the limit moved against what the sessions used meanwhile.
 */
export function limitEstimate(b: Burn, list: LedgerPrompt[], now: number): LimitEstimate {
  const w = windowOf(b.kind)
  const spent = totalsOf(list, b.start, now)
  const out: LimitEstimate = { kind: b.kind, pct: b.pct, resetAt: b.resetAt, spent }

  // The pace: the lookback, or the window so far when it is younger than that.
  const span = Math.min(w.lookback, now - b.start)
  if (span >= 10 * 60_000) {
    const recent = totalsOf(list, now - span, now)
    const usdPer = (recent.usd / span) * w.per
    out.pace = { usd: usdPer, perLabel: w.perLabel }
    if (b.resetAt !== undefined && b.resetAt > now) out.usdAtReset = spent.usd + (recent.usd / span) * (b.resetAt - now)
  }

  // A point's worth: the use since the window's first reading, against how far the limit moved since.
  const first = b.series[0]
  const moved = first ? b.pct - first.pct : 0
  if (first && moved >= MIN_POINTS) {
    const used = totalsOf(list, first.at, now)
    if (used.usd > 0 || used.tokens > 0) {
      const perPoint = { usd: used.usd / moved, tokens: used.tokens / moved }
      const points = Math.max(0, 100 - b.pct)
      const perPrompt = used.prompts ? used.usd / used.prompts : 0
      out.perPoint = perPoint
      out.left = {
        usd: perPoint.usd * points,
        tokens: perPoint.tokens * points,
        prompts: perPrompt > 0 ? Math.floor((perPoint.usd * points) / perPrompt) : undefined,
      }
    }
  }
  return out
}

/** The costliest prompts of every session since `from`, costliest first. */
export const costliestEvery = (list: LedgerPrompt[], from: number, n: number): LedgerPrompt[] =>
  list
    .filter(p => p.endedAt > from && p.usd > 0)
    .sort((a, b) => b.usd - a.usd)
    .slice(0, n)

/** What every session spent in each hour of the day that `from` (local midnight) starts. */
export const hourlyUsd = (list: LedgerPrompt[], from: number, now: number): number[] => {
  const out = Array.from({ length: 24 }, () => 0)
  for (const p of list) {
    if (p.endedAt <= from || p.endedAt > now) continue
    const h = new Date(p.endedAt).getHours()
    out[h] = (out[h] ?? 0) + p.usd
  }
  return out
}
