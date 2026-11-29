// The terminal's drawings, in characters: rules, gauges, sparklines and the sessions' activity
// strips. Pure functions; register.tsx lays them out.
import type { Burn } from './burn'
import type { LedgerEntry } from '../types'

const BLOCKS = '▁▂▃▄▅▆▇█'

/** A section's rule: its title, a line to the width, and a figure at the right end. */
export const ruleParts = (title: string, cols: number, right = ''): { lead: string; title: string; fill: string; right: string } => {
  const lead = '── '
  const tail = right ? ` ${right} ──` : ''
  const fill = Math.max(3, cols - lead.length - title.length - 1 - tail.length)
  return { lead, title, fill: ' ' + '─'.repeat(fill), right: tail }
}

/** A gauge of `width` cells, filled to `pct`. */
export const gauge = (pct: number, width: number): { on: string; off: string } => {
  const n = Math.round((Math.min(100, Math.max(0, pct)) / 100) * width)
  return { on: '▰'.repeat(n), off: '▱'.repeat(width - n) }
}

/** A share bar of `width` cells: a solid part and a faint rest. */
export const share = (frac: number, width: number): { on: string; off: string } => {
  const n = Math.max(frac > 0 ? 1 : 0, Math.round(Math.min(1, Math.max(0, frac)) * width))
  return { on: '█'.repeat(n), off: '░'.repeat(width - n) }
}

/** Values as a row of block characters, scaled to the largest (or to `max`). */
export const spark = (values: number[], max?: number): string => {
  const top = max ?? Math.max(0, ...values)
  return values.map(v => (v <= 0 || top <= 0 ? ' ' : (BLOCKS[Math.min(7, Math.floor((v / top) * 7.999))] ?? '▁'))).join('')
}

/**
 * A limit's window as a sparkline from its start to its reload: the readings so far, then the
 * pace carried on to the reload (or to 100%, where it runs out). Percent of the limit, 0 to 100.
 */
export const windowSpark = (b: Burn, now: number, width: number): { past: string; future: string } => {
  const end = b.resetAt ?? now
  const span = Math.max(1, end - b.start)
  const at = (i: number) => b.start + ((i + 0.5) / width) * span
  const nowCell = Math.min(width, Math.max(1, Math.round(((now - b.start) / span) * width)))
  const pctAt = (t: number): number => b.series.findLast(p => p.at <= t)?.pct ?? 0
  const past = Array.from({ length: nowCell }, (_, i) => (i === nowCell - 1 ? b.pct : pctAt(at(i))))
  const f = b.forecast
  const future = Array.from({ length: width - nowCell }, (_, i) => {
    const t = at(nowCell + i)
    if (f.kind === 'hits') return t >= f.at ? 100 : b.pct + ((100 - b.pct) * (t - now)) / Math.max(1, f.at - now)
    if (f.kind === 'makes') return b.pct + ((f.atReset - b.pct) * (t - now)) / Math.max(1, end - now)
    return f.kind === 'idle' ? b.pct : 0
  })
  const draw = (v: number) => (v <= 0 ? '▁' : (BLOCKS[Math.min(7, Math.floor((v / 100) * 7.999))] ?? '▁'))
  return { past: past.map(draw).join(''), future: future.map(v => (v <= 0 ? ' ' : draw(v))).join('') }
}

/**
 * A session's activity over [from, now] in `width` cells: '█' where a prompt ran, '▓' where the
 * one in progress runs, '·' where it sat idle.
 */
export type LaneRun = { kind: 'idle' | 'done' | 'live'; text: string }

export const lane = (e: LedgerEntry, from: number, now: number, width: number, isRunning: boolean): LaneRun[] => {
  const span = Math.max(1, now - from)
  const cells: ('idle' | 'done' | 'live')[] = Array.from({ length: width }, () => 'idle')
  const mark = (a: number, b: number, kind: 'done' | 'live') => {
    if (b <= from) return
    const i0 = Math.max(0, Math.floor(((Math.max(from, a) - from) / span) * width))
    const i1 = Math.min(width - 1, Math.max(i0, Math.ceil(((Math.min(now, b) - from) / span) * width) - 1))
    for (let i = i0; i <= i1; i++) cells[i] = kind === 'live' || cells[i] !== 'live' ? kind : cells[i]!
  }
  for (const p of e.prompts) mark(p.startedAt, p.endedAt, 'done')
  if (isRunning && e.live) mark(e.live.startedAt, now, 'live')
  // Runs of one kind, so each can take its own colour.
  const CH = { idle: '·', done: '█', live: '▓' } as const
  const runs: LaneRun[] = []
  for (const c of cells) {
    const last = runs.at(-1)
    if (last?.kind === c) last.text += CH[c]
    else runs.push({ kind: c, text: CH[c] })
  }
  return runs
}

/** Pads or cuts to exactly `n` columns, with an ellipsis when cut. */
export const fit = (s: string, n: number): string => {
  const flat = s.replace(/\s+/g, ' ').trim()
  if (n <= 0) return ''
  return flat.length > n ? flat.slice(0, Math.max(0, n - 1)) + '…' : flat.padEnd(n)
}
