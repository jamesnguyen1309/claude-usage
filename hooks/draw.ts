// SVG drawings for the desktop: the pane's cards and rows, and the band above the prompt.
// Pure functions of the mod's state; each returns markup and its height in CSS pixels.
import type { Burn } from './burn'
import type { LimitEstimate, SessionState, Totals } from './global'
import { stateOf } from './global'
import type { AgentRun, LedgerEntry, ModelUse, PromptRun, RunStatus, SessionFigures, Tokens } from '../types'

// ---- shared ---------------------------------------------------------------------

export const FONT = "-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI',sans-serif"
const MONO = "ui-monospace,'SF Mono',Menlo,Consolas,monospace"

// Theme tokens: light by default, dark under the system's dark scheme.
const CSS = `<style>
.fg{fill:#1c1c1b}.mu{fill:#6b6a66}.su{fill:#9a9994}.card{fill:#f7f6f3;stroke:#e7e5e0}.track{fill:#ebe9e4}.ln{stroke:#e7e5e0}.tks{fill:none;stroke:#ebe9e4}.hero{fill:#fbf3ee;stroke:#f0dccf}
@media (prefers-color-scheme: dark){.fg{fill:#ededeb}.mu{fill:#a9a8a3}.su{fill:#7c7b77}.card{fill:#222221;stroke:#343432}.track{fill:#30302e}.ln{stroke:#343432}.tks{stroke:#30302e}.hero{fill:#2a2420;stroke:#3d3029}}
.live{animation:pulse 1.6s ease-in-out infinite}@keyframes pulse{50%{opacity:.3}}
.crab .la{animation:step .5s steps(1) infinite}.crab .lb{animation:step .5s steps(1) infinite -.25s}
.crab .bd{animation:bob .5s steps(1) infinite -.125s}.crab .cl{animation:wave 1s steps(1) infinite}.crab .cr{animation:wave 1s steps(1) infinite -.5s}
@keyframes step{50%{transform:translateY(-1px)}}@keyframes bob{50%{transform:translateY(1px)}}@keyframes wave{50%{transform:translateY(-2px)}}
@media (prefers-reduced-motion: reduce){.live,.crab *{animation:none!important}}
</style>`

const svg = (W: number, H: number, body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${CSS}${body}</svg>`

const xml = (s: string): string =>
  s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c)

// Rough advance of system UI text, in em: enough to decide what fits. Digits are drawn
// tabular (every digit as wide as a 0), bold runs a little wider. Text that sits beside
// other text is never placed by this estimate: it shares one <text> (see spans).
const charEm = (ch: string): number =>
  /\d/.test(ch) ? 0.62 : /[\s.,:;'|!il()[\]]/.test(ch) ? 0.3 : /[A-ZMW@%mw]/.test(ch) ? 0.76 : 0.57

export const textWidth = (s: string, size: number, isMono = false, isBold = false): number =>
  isMono ? s.length * size * 0.6 : [...s].reduce((w, ch) => w + charEm(ch) * size, 0) * (isBold ? 1.07 : 1)

export const fitText = (s: string, size: number, maxW: number, isMono = false): string => {
  const flat = s.replace(/\s+/g, ' ').trim()
  if (textWidth(flat, size, isMono) <= maxW) return flat
  let out = ''
  for (const ch of flat) {
    if (textWidth(out + ch + '…', size, isMono) > maxW) break
    out += ch
  }
  return out + '…'
}

type TextOpts = { size?: number; cls?: string; weight?: number; anchor?: 'start' | 'end' | 'middle'; fill?: string; isMono?: boolean }

const text = (x: number, y: number, s: string, o: TextOpts = {}): string =>
  `<text x="${x}" y="${y}"${o.fill ? ` fill="${o.fill}"` : ` class="${o.cls ?? 'fg'}"`} font-family="${o.isMono ? MONO : FONT}" font-size="${o.size ?? 12}"${o.weight ? ` font-weight="${o.weight}"` : ''}${o.anchor && o.anchor !== 'start' ? ` text-anchor="${o.anchor}"` : ''} font-variant-numeric="tabular-nums">${xml(s)}</text>`

type Span = { s: string; size?: number; cls?: string; weight?: number; fill?: string; isMono?: boolean; gap?: number }

/**
 * Several styled runs as one <text>: the renderer lays them out end to end, so a label
 * never overlaps the number before it however wide that number draws. `gap` is the space
 * before a run, in pixels.
 */
const spans = (x: number, y: number, runs: Span[], anchor: 'start' | 'end' = 'start'): string =>
  `<text x="${x}" y="${y}" font-family="${FONT}" font-variant-numeric="tabular-nums"${anchor === 'end' ? ' text-anchor="end"' : ''}>` +
  runs
    .map(
      r =>
        `<tspan${r.gap ? ` dx="${r.gap}"` : ''}${r.fill ? ` fill="${r.fill}"` : ` class="${r.cls ?? 'fg'}"`} font-size="${r.size ?? 12}"` +
        `${r.weight ? ` font-weight="${r.weight}"` : ''}${r.isMono ? ` font-family="${MONO}"` : ''}>${xml(r.s)}</tspan>`,
    )
    .join('') +
  '</text>'

// ---- formatting -----------------------------------------------------------------

export const total = (t: Tokens): number => t.input + t.output + t.cacheRead + t.cacheWrite

export const fmtTokens = (n: number): string =>
  n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : `${Math.round(n)}`

export const fmtUsd = (usd: number): string => `$${usd < 1 ? usd.toFixed(3) : usd.toFixed(2)}`

export const fmtTime = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  const m = Math.floor(s / 60)
  return m ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`
}

export const modelName = (id: string): string => {
  const m = /(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?/i.exec(id)
  if (!m) return id.replace(/^claude-/, '').replace(/\[.*\]$/, '') || '—'
  const [, family = '', major = '', minor] = m
  return `${family.charAt(0).toUpperCase()}${family.slice(1).toLowerCase()} ${major}${minor ? '.' + minor : ''}`
}

const FAMILY_COLOR: [RegExp, string][] = [
  [/fable|mythos/i, '#C98A2B'],
  [/opus/i, '#7F77DD'],
  [/sonnet/i, '#378ADD'],
  [/haiku/i, '#1D9E75'],
]
export const modelColor = (id: string): string => FAMILY_COLOR.find(([re]) => re.test(id))?.[1] ?? '#888780'

export const STATUS_COLOR: Record<RunStatus, string> = { running: '#3B82F6', done: '#3B9C5F', aborted: '#C9A227', failed: '#D0453F' }

const pctColor = (pct: number): string => (pct >= 90 ? '#D0453F' : pct >= 70 ? '#C9A227' : '#3B9C5F')

const LIMIT_NAME: Record<string, string> = { five_hour: '5-hour limit', seven_day: '7-day limit', spend_limit: 'Spend limit' }

// Claude at work: the pixel crab, 24×16 on its grid, scaled to `w` and centred on (cx, cy).
// Its legs step, its body bobs and its claws wave (CSS, so no redraws).
const CLAY = '#D97757'
const INK = '#1F1E1D'
export const crab = (cx: number, cy: number, w = 16): string => {
  const k = w / 24
  const px = (x: number, y: number, pw: number, ph: number, fill: string, cls = '') =>
    `<rect${cls ? ` class="${cls}"` : ''} x="${x}" y="${y}" width="${pw}" height="${ph}" fill="${fill}"/>`
  return (
    `<g transform="translate(${cx - w / 2},${cy - 8 * k}) scale(${k})" shape-rendering="crispEdges"><g class="crab">` +
    `<g class="bd">${px(4, 0, 16, 12, CLAY)}${px(6, 3, 2, 2, INK)}${px(16, 3, 2, 2, INK)}</g>` +
    px(0, 4, 4, 4, CLAY, 'cl') +
    px(20, 4, 4, 4, CLAY, 'cr') +
    px(4, 12, 2, 4, CLAY, 'la') +
    px(14, 12, 2, 4, CLAY, 'la') +
    px(8, 12, 2, 4, CLAY, 'lb') +
    px(18, 12, 2, 4, CLAY, 'lb') +
    '</g></g>'
  )
}

// Claude, done: the crab standing still with both claws raised, cheering. 24×20 on
// its grid, scaled to `w` and centred on (cx, cy).
export const crabDone = (cx: number, cy: number, w = 16): string => {
  const k = w / 24
  const px = (x: number, y: number, pw: number, ph: number, fill = CLAY) => `<rect x="${x}" y="${y}" width="${pw}" height="${ph}" fill="${fill}"/>`
  return (
    `<g transform="translate(${cx - w / 2},${cy - 10 * k}) scale(${k})" shape-rendering="crispEdges">` +
    // claws up, on arms reaching from the body's sides
    px(0, 0, 4, 4) + px(1, 4, 2, 4) + px(20, 0, 4, 4) + px(21, 4, 2, 4) +
    px(3, 7, 1, 2) + px(20, 7, 1, 2) +
    px(4, 4, 16, 12) + px(6, 7, 2, 2, INK) + px(16, 7, 2, 2, INK) +
    px(4, 16, 2, 4) + px(8, 16, 2, 4) + px(14, 16, 2, 4) + px(18, 16, 2, 4) +
    '</g>'
  )
}

const statusMark = (x: number, y: number, status: RunStatus): string => {
  const c = STATUS_COLOR[status]
  if (status === 'running') return crab(x, y, 16)
  if (status === 'done') return `<path d="M${x - 4.5} ${y}l3 3 6-6.5" fill="none" stroke="${c}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`
  if (status === 'aborted') return `<rect x="${x - 3.5}" y="${y - 3.5}" width="7" height="7" rx="1.5" fill="${c}"/>`
  return `<path d="M${x - 3.5} ${y - 3.5}l7 7M${x + 3.5} ${y - 3.5}l-7 7" stroke="${c}" stroke-width="1.8" stroke-linecap="round"/>`
}

// A track with a fill, rounded.
const meter = (x: number, y: number, w: number, h: number, frac: number, color: string): string =>
  `<rect class="track" x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}"/>` +
  (frac > 0 ? `<rect x="${x}" y="${y}" width="${Math.max(h, Math.round(w * Math.min(1, frac)))}" height="${h}" rx="${h / 2}" fill="${color}"/>` : '')

// An arc of a circle from fraction f0 to f1 of the way round, clockwise from twelve o'clock.
const arcPath = (cx: number, cy: number, r: number, f0: number, f1: number): string => {
  const a0 = -Math.PI / 2 + f0 * 2 * Math.PI
  const a1 = -Math.PI / 2 + Math.min(f1, f0 + 0.9999) * 2 * Math.PI
  const p = (a: number) => `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`
  return `M${p(a0)}A${r} ${r} 0 ${f1 - f0 > 0.5 ? 1 : 0} 1 ${p(a1)}`
}

/**
 * A ring meter: its track, the fill to `frac`, and optionally a dashed ghost on to `ghost` (where
 * a forecast leads).
 */
const ring = (cx: number, cy: number, r: number, w: number, frac: number, color: string, ghost?: { to: number; color: string }): string => {
  const f = Math.min(1, Math.max(0, frac))
  return (
    `<circle class="tks" cx="${cx}" cy="${cy}" r="${r}" stroke-width="${w}"/>` +
    (ghost && ghost.to > f
      ? `<path d="${arcPath(cx, cy, r, f, Math.min(1, ghost.to))}" fill="none" stroke="${ghost.color}" stroke-width="${w}" stroke-dasharray="2 2.5" opacity="0.7"/>`
      : '') +
    (f > 0.004 ? `<path d="${arcPath(cx, cy, r, 0, f)}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round"/>` : '')
  )
}

// A rounded pill with centred white text; returns markup and width.
const pill = (x: number, y: number, label: string, color: string, size = 11): { markup: string; w: number } => {
  const w = Math.round(textWidth(label, size, false, true) + 14)
  const h = size + 7
  return {
    markup: `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="${color}"/>${text(x + w / 2, y + h / 2 + size * 0.36, label, { size, weight: 600, anchor: 'middle', fill: '#ffffff' })}`,
    w,
  }
}

// ---- pane: session tiles ------------------------------------------------------------

// How long until a moment: 45m, 2h 14m, 3d 4h; "now" once it has passed.
export const fmtUntil = (ms: number): string => {
  const m = Math.ceil(ms / 60_000)
  if (m <= 0) return 'now'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, '0')}m`
  return `${Math.floor(h / 24)}d ${h % 24}h`
}

// When a window resets: 16:30 today, Thu 09:00 on another day.
export const fmtResetAt = (ms: number, now: number): string => {
  const d = new Date(ms)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
  return d.toDateString() === new Date(now).toDateString() ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`
}

/** The rate-limit window that resets soonest, still ahead of `now`. */
export const nextReset = (s: SessionFigures, now: number): { kind: string; at: number } | undefined =>
  s.rateLimits
    .map(r => ({ kind: r.kind, at: r.resetsAt ? Date.parse(r.resetsAt) : NaN }))
    .filter(r => Number.isFinite(r.at) && r.at > now)
    .sort((a, b) => a.at - b.at)[0]

export const limitName = (kind: string): string => LIMIT_NAME[kind] ?? kind

/**
 * The statistics: when tokens next reload, the conversation's model and tool calls and prompts,
 * then cost, context and each rate limit with its own reset.
 */
export function sessionTiles(
  W: number,
  s: SessionFigures,
  o: { now: number; prompts: number; compact?: { prompts: number; perPrompt: number; isAuto: boolean } },
): { source: string; height: number; alt: string } {
  const ctxPct = s.contextPercent ?? (s.contextTokens && s.contextWindow ? (s.contextTokens / s.contextWindow) * 100 : undefined)
  const tiles: Tile[] = []
  const next = nextReset(s, o.now)
  if (next) {
    tiles.push({
      label: 'Tokens reload in',
      value: fmtUntil(next.at - o.now),
      sub: `${limitName(next.kind).replace(/ limit$/, '')} · ${fmtResetAt(next.at, o.now)}`,
      accent: CLAY,
    })
  }
  tiles.push(
    { label: 'Prompts sent', value: String(o.prompts) },
    { label: 'Session cost', value: fmtUsd(s.costUsd) },
  )
  if (ctxPct !== undefined) {
    tiles.push({
      label: 'Context',
      value: `${Math.round(ctxPct)}%`,
      sub: s.contextTokens !== undefined ? `${fmtTokens(s.contextTokens)} / ${fmtTokens(s.contextWindow)}` : undefined,
      pct: ctxPct,
    })
  }
  if (o.compact) {
    tiles.push({
      label: o.compact.isAuto ? 'Auto-compact in' : 'Context full in',
      value: `~${o.compact.prompts} prompt${o.compact.prompts === 1 ? '' : 's'}`,
      sub: `+${fmtTokens(o.compact.perPrompt)} per prompt`,
      accent: o.compact.prompts <= 2 ? '#C9A227' : undefined,
    })
  }
  // The rate limits are the account's: they are drawn under All sessions.
  const alt = tiles.map(t => `${t.label} ${t.value}${t.sub ? ` (${t.sub})` : ''}`).join(', ')

  // The hero: the context as a ring, when the tokens reload, and what the session cost; under
  // them a row of the session's counts.
  const pad = 16
  const r = W >= 360 ? 38 : 30
  const cx = pad + r + 4
  const cy = pad + r + 4
  const out: string[] = []
  out.push(ring(cx, cy, r, 9, (ctxPct ?? 0) / 100, ctxPct !== undefined ? pctColor(ctxPct) : '#9a9994'))
  out.push(text(cx, cy + 5, ctxPct !== undefined ? `${Math.round(ctxPct)}%` : '—', { size: r >= 38 ? 21 : 17, weight: 700, anchor: 'middle' }))
  out.push(text(cx, cy + 20, 'context', { size: 9.5, cls: 'su', anchor: 'middle' }))
  if (s.contextTokens !== undefined && s.contextWindow) out.push(text(cx, cy + r + 22, `${fmtTokens(s.contextTokens)} / ${fmtTokens(s.contextWindow)}`, { size: 10.5, cls: 'mu', anchor: 'middle' }))

  const x0 = cx + r + 24
  const room = W - pad - x0
  const costBeside = room >= 300
  if (next) {
    out.push(text(x0, pad + 14, 'Tokens reload in', { size: 11, cls: 'mu' }))
    out.push(text(x0, pad + 48, fmtUntil(next.at - o.now), { size: 30, weight: 700, fill: CLAY }))
    out.push(text(x0, pad + 68, `${limitName(next.kind).replace(/ limit$/, '')} window · ${fmtResetAt(next.at, o.now)}`, { size: 11, cls: 'su' }))
  } else {
    out.push(text(x0, pad + 14, 'Session cost', { size: 11, cls: 'mu' }))
    out.push(text(x0, pad + 48, fmtUsd(s.costUsd), { size: 30, weight: 700 }))
  }
  const xc = Math.max(x0 + 170, W - pad - 130)
  if (next && costBeside) {
    out.push(text(xc, pad + 14, 'Session cost', { size: 11, cls: 'mu' }))
    out.push(text(xc, pad + 46, fmtUsd(s.costUsd), { size: 24, weight: 700 }))
    out.push(text(xc, pad + 68, `${o.prompts} prompt${o.prompts === 1 ? '' : 's'}`, { size: 11, cls: 'su' }))
  }

  // Under the countdown: the session cost when it has no room beside it, and how many prompts
  // until the context compacts (amber when only a couple are left).
  let ly = pad + 68
  if (next && !costBeside) {
    ly += 20
    out.push(spans(x0, ly, [{ s: 'Session cost', size: 11, cls: 'mu' }, { s: fmtUsd(s.costUsd), size: 13, weight: 700, gap: 6 }]))
  }
  if (o.compact) {
    ly += 20
    const c = o.compact
    out.push(
      text(x0, ly, fitText(`${c.isAuto ? 'Auto-compact' : 'Context full'} in ~${c.prompts} prompt${c.prompts === 1 ? '' : 's'} · +${fmtTokens(c.perPrompt)} each`, 11, W - pad - x0), {
        size: 11,
        weight: 550,
        ...(c.prompts <= 2 ? { fill: '#C9A227' } : { cls: 'mu' }),
      }),
    )
  }
  const height = Math.max(cy + r + 34, ly + 16)
  const card = `<rect class="hero" x="0.5" y="0.5" width="${W - 1}" height="${height - 1}" rx="14"/>`
  return { source: svg(W, height, card + out.join('')), height, alt }
}

export type Tile = { label: string; value: string; sub?: string; pct?: number; accent?: string }

// ---- pane: the current prompt -----------------------------------------------------

export function promptCard(
  W: number,
  p: PromptRun,
  t: Tokens,
  extra: { costUsd: number; elapsedMs: number; calls: number; tools: number; title?: string; note?: string },
): { source: string; height: number; alt: string } {
  const pad = 14
  const inner = W - pad * 2
  const sum = total(t)
  let y = 0
  const out: string[] = []

  // Status, elapsed and cost.
  y += 22
  out.push(statusMark(pad + 4, y - 4, p.status))
  const title = extra.title ?? (p.status === 'running' ? 'Working on your prompt' : 'Last prompt')
  out.push(text(pad + 16, y, title, { size: 11, cls: 'mu', weight: 500 }))
  out.push(text(W - pad, y, `${fmtTime(extra.elapsedMs)}  ·  ≈${fmtUsd(extra.costUsd)}`, { size: 11, cls: 'mu', anchor: 'end' }))

  // The prompt itself.
  y += 21
  out.push(text(pad, y, fitText(`“${p.text || '(no text)'}”`, 13, inner), { size: 13, weight: 500 }))

  // The token count, and how much of what the model read came from the cache.
  y += 36
  const big = fmtTokens(sum)
  const hit = cacheHit(t)
  out.push(spans(pad, y, [{ s: big, size: 26, weight: 700 }, { s: 'tokens', size: 12, cls: 'mu', gap: 7 }]))
  if (hit !== undefined) out.push(text(W - pad, y, `${Math.round(hit)}% cache hit`, { size: 11.5, cls: 'mu', anchor: 'end' }))

  // A cache rewrite, in amber: why this prompt cost more than its tokens suggest.
  if (extra.note) {
    y += 20
    out.push(text(pad, y, fitText(extra.note, 11, inner), { size: 11, weight: 500, fill: '#C9A227' }))
  }

  // Each model: its name, and its share of the prompt's tokens as a bar.
  y += 14
  out.push(`<line class="ln" x1="${pad}" y1="${y}" x2="${W - pad}" y2="${y}"/>`)
  if (p.models.length === 0) {
    y += 22
    out.push(text(pad, y, 'Waiting for the first model call…', { size: 12, cls: 'su' }))
  }
  const nameW = Math.max(0, ...p.models.map(m => textWidth(modelName(m.model), 12, false, true))) + 26
  for (const m of p.models) {
    y += 24
    const tokens = total(m.tokens)
    const tok = fmtTokens(tokens)
    const tokW = 46
    const barX = pad + nameW
    const barW = Math.max(30, inner - nameW - tokW - 8)
    out.push(`<rect x="${pad}" y="${y - 9}" width="9" height="9" rx="2.5" fill="${modelColor(m.model)}"/>`)
    out.push(text(pad + 15, y, modelName(m.model), { size: 12, weight: 600 }))
    out.push(meter(barX, y - 7, barW, 5, sum ? tokens / sum : 0, modelColor(m.model)))
    out.push(text(W - pad, y, tok, { size: 11.5, cls: 'mu', anchor: 'end' }))
  }
  y += 16

  const height = y
  const card = `<rect class="card" x="0.5" y="0.5" width="${W - 1}" height="${height - 1}" rx="12"/>`
  const alt =
    `${extra.title ?? (p.status === 'running' ? 'Working on' : 'Last prompt')}: ${p.text}. ${fmtTokens(sum)} tokens` +
    `${hit === undefined ? '' : `, ${Math.round(hit)}% cache hit`}. ` +
    `Models: ${p.models.map(m => `${modelName(m.model)} ${fmtTokens(total(m.tokens))}`).join('; ') || 'none yet'}.` +
    (extra.note ? ` ${extra.note}.` : '')
  return { source: svg(W, height, card + out.join('')), height, alt }
}

/** Of the input the model read, the share served from the cache, 0 to 100; undefined with no input. */
export const cacheHit = (t: Tokens): number | undefined => {
  const read = t.input + t.cacheRead + t.cacheWrite
  return read > 0 ? (t.cacheRead / read) * 100 : undefined
}

/**
 * The model the prompt's main conversation ran on: the one with the most main-loop calls (the
 * first used, on a tie). Not the last call's model: the engine makes small side calls inside a
 * turn (on Haiku, say) that would win that. Never a subagent's model: falls back to the model
 * the turn named, else none.
 */
export const mainModelOf = (p: PromptRun): string => {
  const best = p.models.reduce<ModelUse | undefined>((top, m) => (m.mainCalls > (top?.mainCalls ?? 0) ? m : top), undefined)
  return best?.model ?? p.model ?? ''
}

export const whereOf = (m: ModelUse): string => {
  const n = m.agentIds.length
  return [m.mainCalls ? 'main' : '', n ? `${n} subagent${n === 1 ? '' : 's'}` : ''].filter(Boolean).join(' + ')
}

// ---- pane: subagent and history rows ------------------------------------------------

export function agentRow(W: number, a: AgentRun, depth: number, elapsedMs: number): { source: string; height: number } {
  const H = 46
  const x0 = 6 + depth * 16
  const tokens = fmtTokens(total(a.tokens))
  const right = textWidth(tokens, 13) + 8
  const color = modelColor(a.model)
  const body =
    (depth ? `<path class="ln" d="M${x0 - 10} 6v14h6" fill="none" stroke-width="1.2"/>` : '') +
    statusMark(x0 + 4, 17, a.status) +
    text(x0 + 16, 21, fitText(a.description || a.type, 13, W - x0 - 16 - right), { size: 13, weight: 600 }) +
    text(W - 4, 21, tokens, { size: 13, weight: 650, anchor: 'end' }) +
    `<rect x="${x0 + 16}" y="${29}" width="7" height="7" rx="2" fill="${color}"/>` +
    text(
      x0 + 28,
      36,
      fitText(`${a.type}  ·  ${modelName(a.model)}  ·  ${fmtTime(elapsedMs)}  ·  ${a.calls} calls  ·  ${a.tools} tools`, 11, W - x0 - 32),
      { size: 11, cls: 'mu' },
    ) +
    `<line class="ln" x1="${x0 + 16}" y1="${H - 0.5}" x2="${W}" y2="${H - 0.5}"/>`
  return { source: svg(W, H, body), height: H }
}

// ---- pane: costliest prompts ---------------------------------------------------------

/** The prompts that cost the most: each one's text, cost, tokens, time and when it was sent. */
export function topCard(
  W: number,
  top: { p: { text: string; startedAt: number; endedAt?: number }; usd: number; tokens: number; where?: string }[],
  now: number,
  title = 'Costliest prompts',
): { source: string; height: number; alt: string } {
  const pad = 14
  const rowH = 40
  const max = top[0]?.usd ?? 0
  const out: string[] = []
  top.forEach(({ p, usd, tokens, where }, i) => {
    const y = 10 + i * rowH
    const cost = fmtUsd(usd)
    const costW = textWidth(cost, 13, false, true) + 12
    const sent = fmtResetAt(p.startedAt, now)
    out.push(text(pad, y + 16, `${i + 1}`, { size: 12, cls: 'su', weight: 600 }))
    out.push(text(pad + 18, y + 16, fitText(`“${p.text || '(no text)'}”`, 12.5, W - pad * 2 - 18 - costW), { size: 12.5, weight: 500 }))
    out.push(text(W - pad, y + 16, cost, { size: 13, weight: 700, anchor: 'end' }))
    out.push(text(pad + 18, y + 31, fitText(`${fmtTokens(tokens)} tokens  ·  ${fmtTime((p.endedAt ?? p.startedAt) - p.startedAt)}  ·  sent ${sent}${where ? `  ·  ${where}` : ''}`, 10.5, W - pad * 2 - 18 - 64), { size: 10.5, cls: 'su' }))
    out.push(meter(W - pad - 56, y + 26, 56, 4, max ? usd / max : 0, CLAY))
    if (i < top.length - 1) out.push(`<line class="ln" x1="${pad + 18}" y1="${y + rowH - 0.5}" x2="${W - pad}" y2="${y + rowH - 0.5}"/>`)
  })
  const height = 10 + top.length * rowH + 4
  const card = `<rect class="card" x="0.5" y="0.5" width="${W - 1}" height="${height - 1}" rx="12"/>`
  const alt = `${title}: ${top.map(({ p, usd, tokens }, i) => `${i + 1}. ${p.text} ${fmtUsd(usd)}, ${fmtTokens(tokens)} tokens`).join('; ')}`
  return { source: svg(W, height, card + out.join('')), height, alt }
}

// ---- band above the prompt ------------------------------------------------------------

/**
 * One line: status, the main model's id (and other models as chips), the prompt's tokens
 * with output beside them, elapsed time and cost; trimmed from the right as space runs out.
 */
export function bandRow(
  W: number,
  p: PromptRun,
  t: Tokens,
  elapsedMs: number,
  costUsd: number,
  cache?: { label: string; isWarm: boolean },
): { source: string; height: number } {
  const H = 24
  const mid = H / 2
  const parts: string[] = [statusMark(9, mid, p.status)]
  let x = 22

  const mainModel = mainModelOf(p)
  if (mainModel) {
    const chip = pill(x, mid - 9, modelName(mainModel), modelColor(mainModel))
    parts.push(chip.markup)
    x += chip.w + 6
    const id = fitText(mainModel, 11, Math.max(0, W * 0.32), true)
    parts.push(text(x, mid + 4, id, { size: 11, cls: 'mu', isMono: true }))
    x += textWidth(id, 11, true) + 10
  }

  // Right side, one <text> anchored at the right edge: tokens, then output, time and cost
  // while they fit. Decided by estimate; laid out by the renderer, so nothing overlaps.
  const tokens = fmtTokens(total(t))
  const right: Span[] = [
    { s: tokens, size: 14, weight: 700 },
    { s: 'tokens', size: 11, cls: 'mu', gap: 5 },
  ]
  let rightW = textWidth(tokens, 14, false, true) + 5 + textWidth('tokens', 11)
  for (const extra of [`·  ${fmtTokens(t.output)} out`, `·  ${fmtTime(elapsedMs)}`, `·  ≈${fmtUsd(costUsd)}`]) {
    const w = 10 + textWidth(extra, 11)
    if (x + rightW + w + 24 > W) break
    right.push({ s: extra, size: 11, cls: 'su', gap: 10 })
    rightW += w
  }
  // The cache's countdown, teal while warm: the next prompt reads it for a tenth of the price.
  if (cache) {
    const seg = `·  ${cache.label}`
    const w = 10 + textWidth(seg, 11)
    if (x + rightW + w + 24 <= W) {
      right.push({ s: seg, size: 11, gap: 10, ...(cache.isWarm ? { fill: '#14B8A6' } : { cls: 'su' }) })
      rightW += w
    }
  }

  // Subagents' models, as small chips, while there is room before the right side.
  for (const m of p.models.filter(one => one.model !== mainModel)) {
    const label = `+ ${modelName(m.model)}`
    const w = textWidth(label, 10, false, true) + 14
    if (x + w + 24 > W - rightW) break
    const chip = pill(x, mid - 8, label, modelColor(m.model), 10)
    parts.push(chip.markup)
    x += chip.w + 4
  }
  parts.push(spans(W - 2, mid + 5, right, 'end'))

  return { source: svg(W, H, parts.join('')), height: H }
}

// ---- pane: burn rate ----------------------------------------------------------------------

/**
 * One rate-limit window: its pace, where that pace leads before it reloads, and a small chart
 * of the window so far (solid) and the pace carried on to the reload or to 100% (dashed).
 */
export function burnCard(W: number, b: Burn, now: number, est?: LimitEstimate, minHeight = 0): { source: string; height: number; alt: string } {
  const pad = 14
  const inner = W - pad * 2
  const out: string[] = []
  const name = limitName(b.kind)
  const reset = b.resetAt !== undefined ? fmtResetAt(b.resetAt, now) : undefined
  const rate = b.rate === undefined ? 'measuring…' : `${b.rate >= 10 ? Math.round(b.rate) : b.rate.toFixed(1)}% / ${b.perLabel}`

  // The forecast, coloured by how it ends.
  const f = b.forecast
  const [line, color] =
    f.kind === 'measuring'
      ? ['Measuring the pace: it shows once the window has moved', undefined]
      : f.kind === 'idle'
        ? [`No use lately: stays at ${Math.round(b.pct)}%${reset ? ` until it reloads ${reset}` : ''}`, '#3B9C5F']
        : f.kind === 'hits'
          ? [`Hits 100% at ${fmtResetAt(f.at, now)}${b.resetAt !== undefined ? `, ${fmtUntil(b.resetAt - f.at)} before it reloads` : ''}`, '#D0453F']
          : [`On pace for ${Math.round(f.atReset)}% when it reloads ${reset ?? ''}`.trim(), pctColor(f.atReset)]

  // The header: a ring of how much is used, ghosted on to where the pace leads; the name and the
  // reload beside it; the pace at the right.
  const rr = 22
  const rcx = pad + rr + 2
  const rcy = 14 + rr
  const to = f.kind === 'hits' ? 1 : f.kind === 'makes' ? f.atReset / 100 : undefined
  out.push(ring(rcx, rcy, rr, 6, b.pct / 100, pctColor(b.pct), to !== undefined && color ? { to, color } : undefined))
  out.push(text(rcx, rcy + 4.5, `${Math.round(b.pct)}%`, { size: 12.5, weight: 700, anchor: 'middle' }))
  const hx = rcx + rr + 12
  const rateW = textWidth(rate, 13, false, true) + 8
  out.push(text(hx, rcy - 3, fitText(name, 13.5, W - pad - hx - rateW), { size: 13.5, weight: 650 }))
  if (b.resetAt !== undefined) out.push(text(hx, rcy + 13, fitText(`reloads ${reset} · in ${fmtUntil(b.resetAt - now)}`, 11, W - pad - hx - rateW), { size: 11, cls: 'su' }))
  out.push(text(W - pad, rcy - 3, rate, { size: 13, weight: 700, anchor: 'end' }))
  out.push(text(W - pad, rcy + 13, 'pace', { size: 10, cls: 'su', anchor: 'end' }))

  let y = rcy + rr + 22
  out.push(text(pad, y, fitText(line, 11.5, inner), { size: 11.5, weight: 550, ...(color ? { fill: color } : { cls: 'mu' }) }))

  // The chart: the window from its start to its reload, 0 to 100%.
  y += 10
  const ch = 58
  const x0 = b.start
  const x1 = b.resetAt ?? Math.max(now + 1, ...b.series.map(p => p.at))
  const fx = (t: number) => pad + ((Math.min(x1, Math.max(x0, t)) - x0) / Math.max(1, x1 - x0)) * inner
  const fy = (pct: number) => y + ch - (Math.min(100, Math.max(0, pct)) / 100) * ch
  out.push(`<rect class="track" x="${pad}" y="${y}" width="${inner}" height="${ch}" rx="7" opacity="0.4"/>`)
  for (const g of [50, 70, 90]) out.push(`<line class="ln" x1="${pad}" y1="${fy(g)}" x2="${W - pad}" y2="${fy(g)}" stroke-dasharray="2 3"/>`)
  // Actual: a step line, each reading held until the next, over a light fill.
  const pts = b.series.filter(p => p.at >= x0)
  const first = b.series.findLast(p => p.at < x0)
  const steps = first ? [{ at: x0, pct: first.pct }, ...pts] : pts
  if (steps.length) {
    let d = `M${fx(steps[0]!.at)} ${fy(steps[0]!.pct)}`
    for (let i = 1; i < steps.length; i++) d += `H${fx(steps[i]!.at)}V${fy(steps[i]!.pct)}`
    out.push(`<path d="${d}V${fy(0)}H${fx(steps[0]!.at)}Z" fill="${pctColor(b.pct)}" opacity="0.13"/>`)
    out.push(`<path d="${d}" fill="none" stroke="${pctColor(b.pct)}" stroke-width="2" stroke-linejoin="round"/>`)
  }
  // Projected: the pace carried on.
  if (f.kind === 'hits' || f.kind === 'makes' || f.kind === 'idle') {
    const endAt = f.kind === 'hits' ? f.at : x1
    const endPct = f.kind === 'hits' ? 100 : f.kind === 'makes' ? f.atReset : b.pct
    out.push(`<path d="M${fx(now)} ${fy(b.pct)}L${fx(endAt)} ${fy(endPct)}" fill="none" stroke="${color ?? '#888780'}" stroke-width="1.6" stroke-dasharray="4 3"/>`)
    if (f.kind === 'hits') out.push(`<circle cx="${fx(endAt)}" cy="${fy(100)}" r="3" fill="${color}"/>`)
  }
  out.push(`<line class="ln" x1="${fx(now)}" y1="${y}" x2="${fx(now)}" y2="${y + ch}"/>`)
  out.push(`<circle cx="${fx(now)}" cy="${fy(b.pct)}" r="3.4" fill="${pctColor(b.pct)}"/>`)
  y += ch + 14
  out.push(text(pad, y, 'window start', { size: 9.5, cls: 'su' }))
  out.push(text(fx(now), y, 'now', { size: 9.5, cls: 'su', anchor: fx(now) > W - pad - 40 ? 'end' : fx(now) < pad + 70 ? 'start' : 'middle' }))
  if (reset) out.push(text(W - pad, y, reset, { size: 9.5, cls: 'su', anchor: 'end' }))

  // Every session's use in this window, its pace, and what the rest is worth: three columns
  // when they fit, else the lines one under another.
  const lines = est ? estimateLines(est, now) : []
  if (est) {
    y += 12
    out.push(`<line class="ln" x1="${pad}" y1="${y}" x2="${W - pad}" y2="${y}"/>`)
    const cw = inner / 3
    if (cw >= 104) {
      const t = est.spent
      const cols = [
        { label: 'Used · all sessions', value: fmtUsd(t.usd), subs: [`${fmtTokens(t.tokens)} tok · ${t.prompts} prompt${t.prompts === 1 ? '' : 's'}`, `${t.sessions} session${t.sessions === 1 ? '' : 's'}`] },
        est.pace
          ? { label: 'Spend pace', value: `${fmtUsd(est.pace.usd)}/${est.pace.perLabel === 'hour' ? 'h' : 'd'}`, subs: est.usdAtReset !== undefined ? [`≈${fmtUsd(est.usdAtReset)} by reload`] : [] }
          : { label: 'Spend pace', value: '—', subs: ['measuring'] },
        est.left && est.perPoint
          ? { label: 'Left', value: `≈${fmtUsd(est.left.usd)}`, color: pctColor(est.pct), subs: [`${fmtTokens(est.left.tokens)} tok${est.left.prompts !== undefined ? ` · ~${est.left.prompts} prompts` : ''}`, `1% ≈ ${fmtUsd(est.perPoint.usd)}`] }
          : { label: 'Left', value: '—', subs: ['once it moves 2 points'] },
      ]
      cols.forEach((c, i) => {
        const x = pad + i * cw
        out.push(text(x, y + 18, fitText(c.label, 10, cw - 8), { size: 10, cls: 'su' }))
        out.push(text(x, y + 38, fitText(c.value, 16, cw - 8), { size: 16, weight: 700, ...('color' in c && c.color ? { fill: c.color } : {}) }))
        c.subs.forEach((s, j) => out.push(text(x, y + 54 + j * 13, fitText(s, 10.5, cw - 8), { size: 10.5, cls: 'mu' })))
      })
      y += 54 + 13 + 10
    } else {
      for (const l of lines) {
        y += 16
        out.push(text(pad, y, l.label, { size: 10.5, cls: 'su' }))
        y += 15
        out.push(text(pad, y, fitText(l.value, 11.5, inner), { size: 11.5, weight: 600, ...(l.color ? { fill: l.color } : {}) }))
      }
      y += 12
    }
  } else {
    y += 10
  }

  // Side by side, the shorter card is drawn as tall as the other.
  const height = Math.max(y, minHeight)
  const card = `<rect class="card" x="0.5" y="0.5" width="${W - 1}" height="${height - 1}" rx="12"/>`
  const estAlt = lines.length ? ` ${lines.map(l => `${l.label}: ${l.value}`).join('. ')}.` : ''
  return { source: svg(W, height, card + out.join('')), height, alt: `${name}: ${Math.round(b.pct)}% used, ${rate}. ${line}${estAlt}` }
}

// ---- pane: all sessions ---------------------------------------------------------------

/** A limit's all-sessions figures as labelled lines: what was used, the pace, and what is left. */
export function estimateLines(e: LimitEstimate, now: number): { label: string; value: string; color?: string }[] {
  const t = e.spent
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
  const out: { label: string; value: string; color?: string }[] = [
    {
      label: 'Used this window · all sessions',
      value: `${fmtUsd(t.usd)} · ${fmtTokens(t.tokens)} tokens · ${plural(t.prompts, 'prompt')} · ${plural(t.sessions, 'session')}`,
    },
  ]
  if (e.pace) {
    const reload = e.resetAt !== undefined ? ` ${fmtResetAt(e.resetAt, now)}` : ''
    out.push({
      label: 'Spend pace',
      value: `${fmtUsd(e.pace.usd)} / ${e.pace.perLabel}${e.usdAtReset !== undefined ? ` · ≈${fmtUsd(e.usdAtReset)} by the reload${reload}` : ''}`,
    })
  }
  out.push(
    e.left && e.perPoint
      ? {
          label: `Left · 1% ≈ ${fmtUsd(e.perPoint.usd)}`,
          value: `≈${fmtUsd(e.left.usd)} · ${fmtTokens(e.left.tokens)} tokens${e.left.prompts !== undefined ? ` · ~${plural(e.left.prompts, 'prompt')}` : ''}`,
          color: pctColor(e.pct),
        }
      : { label: 'Left', value: 'estimated once the limit has moved 2 points' },
  )
  return out
}

const STATE_LABEL: Record<SessionState, string> = { waiting: 'needs your answer', running: 'working', idle: 'idle', ended: 'closed', silent: 'not responding' }

/** The amber that marks a session waiting on you. */
export const NEEDS_YOU = '#D9930D'

/** A session's row: what it is working on now, what it waits on you for, or what it last did. */
export function sessionLine(e: LedgerEntry, now: number, isMine: boolean): { title: string; sub: string; state: SessionState } {
  const state = stateOf(e, now)
  const title = isMine ? `This session${e.label ? ` · ${e.label}` : ''}` : e.label || 'Untitled session'
  if (state === 'waiting' && e.live?.waiting) {
    const w = e.live.waiting
    const what = w.kind === 'question' ? (w.tool === 'ExitPlanMode' ? 'a plan to approve' : 'a question for you') : `permission to use ${w.tool}`
    return { title, sub: `Needs your answer: ${what} · waiting ${fmtTime(now - w.since)} · “${e.live.text || '(no text)'}”`, state }
  }
  if (state === 'running' && e.live) {
    const l = e.live
    const agents = l.agentsRunning ? ` · ${l.agentsRunning} subagent${l.agentsRunning === 1 ? '' : 's'} running` : ''
    return { title, sub: `“${l.text || '(no text)'}” · ${fmtTime(now - l.startedAt)} · ≈${fmtUsd(l.usd)} · ${fmtTokens(l.tokens)} tokens${agents}`, state }
  }
  const since = state === 'ended' && e.endedAt !== undefined ? e.endedAt : (e.prompts.at(-1)?.endedAt ?? e.updatedAt)
  const last = e.latest ? ` · last “${e.latest}”` : ''
  return { title, sub: `${STATE_LABEL[state]} ${fmtUntil(now - since)}${last}`, state }
}

/** How far back the sessions' activity strips reach. */
export const LANE_MS = 5 * 60 * 60_000

const SESSION_HUE = ['#D97757', '#7F77DD', '#1D9E75', '#378ADD', '#C98A2B', '#C2577A']

/**
 * The sessions: one row each, what it is doing, and under it a strip of its prompts over the last
 * five hours (each prompt a block from when it started to when it ended, deeper for costlier ones;
 * the one in progress pulses). One time axis for all, so overlapping work lines up. A session that
 * waits on you is lit in amber, so it catches the eye.
 */
export function sessionsCard(W: number, list: LedgerEntry[], mine: string, now: number): { source: string; height: number; alt: string } {
  const pad = 14
  const rowH = 62
  const from = now - LANE_MS
  const x0 = pad + 24
  const x1 = W - pad
  const fx = (t: number) => x0 + ((Math.min(now, Math.max(from, t)) - from) / LANE_MS) * (x1 - x0)
  const maxUsd = Math.max(0.01, ...list.flatMap(e => e.prompts.filter(p => p.endedAt > from).map(p => p.usd)))
  const out: string[] = []
  const alts: string[] = []
  list.forEach((e, i) => {
    const y = 10 + i * rowH
    const l = sessionLine(e, now, e.session === mine)
    const isWaiting = l.state === 'waiting'
    const hue = isWaiting ? NEEDS_YOU : e.session === mine ? CLAY : (SESSION_HUE[(i % (SESSION_HUE.length - 1)) + 1] ?? '#888780')
    if (isWaiting) {
      // The row lit: a soft amber band with a bar down its left edge.
      out.push(`<rect x="6" y="${y - 4}" width="${W - 12}" height="${rowH - 4}" rx="9" fill="${NEEDS_YOU}" opacity="0.13"/>`)
      out.push(`<rect x="6" y="${y - 4}" width="3.5" height="${rowH - 4}" rx="1.75" fill="${NEEDS_YOU}"/>`)
    }
    out.push(
      isWaiting
        ? `<circle class="live" cx="${pad + 8}" cy="${y + 12}" r="7.5" fill="${NEEDS_YOU}"/>` +
            text(pad + 8, y + 16, '!', { size: 11, weight: 800, anchor: 'middle', fill: '#ffffff' })
        : l.state === 'running'
          ? crab(pad + 8, y + 12, 16)
          : l.state === 'idle'
            ? statusMark(pad + 8, y + 12, 'done')
            : `<circle cx="${pad + 8}" cy="${y + 12}" r="3.5" fill="${l.state === 'silent' ? '#C9A227' : '#9a9994'}"/>`,
    )
    // The session's cost at the right, its name taking the rest.
    const cost = fmtUsd(e.costUsd)
    const costW = textWidth(cost, 12.5, false, true) + 10
    out.push(text(x0, y + 16, fitText(l.title, 13, x1 - x0 - costW), { size: 13, weight: isWaiting ? 700 : 600 }))
    out.push(text(x1, y + 16, cost, { size: 12.5, weight: 650, anchor: 'end', cls: l.state === 'ended' ? 'mu' : 'fg' }))
    out.push(text(x0, y + 31, fitText(l.sub, 11, x1 - x0), { size: 11, ...(isWaiting ? { fill: NEEDS_YOU, weight: 600 } : { cls: l.state === 'running' ? 'mu' : 'su' }) }))
    // The strip.
    const ly = y + 40
    out.push(`<rect class="track" x="${x0}" y="${ly}" width="${x1 - x0}" height="8" rx="3" opacity="0.6"/>`)
    for (const p of e.prompts) {
      if (p.endedAt <= from) continue
      const a = fx(p.startedAt)
      const w = Math.max(2.5, fx(p.endedAt) - a)
      const depth = 0.35 + 0.65 * Math.min(1, p.usd / maxUsd)
      out.push(`<rect x="${a.toFixed(1)}" y="${ly}" width="${w.toFixed(1)}" height="8" rx="2" fill="${hue}" opacity="${depth.toFixed(2)}"/>`)
    }
    if ((l.state === 'running' || isWaiting) && e.live) {
      const a = fx(e.live.startedAt)
      out.push(`<rect class="live" x="${a.toFixed(1)}" y="${ly - 1}" width="${Math.max(3, fx(now) - a).toFixed(1)}" height="10" rx="2.5" fill="${hue}"/>`)
    }
    if (i < list.length - 1 && !isWaiting && sessionLine(list[i + 1]!, now, list[i + 1]!.session === mine).state !== 'waiting') {
      out.push(`<line class="ln" x1="${x0}" y1="${y + rowH - 4.5}" x2="${x1}" y2="${y + rowH - 4.5}"/>`)
    }
    alts.push(`${l.title} (${STATE_LABEL[l.state]}): ${l.sub}`)
  })
  // The axis: the hours under the last strip.
  const ay = 10 + list.length * rowH + 4
  for (let h = 0; h <= 5; h++) {
    const x = x0 + (h / 5) * (x1 - x0)
    const label = h === 5 ? 'now' : `${5 - h}h ago`
    out.push(text(x, ay, label, { size: 9.5, cls: 'su', anchor: h === 0 ? 'start' : h === 5 ? 'end' : 'middle' }))
  }
  const height = ay + 10
  const card = `<rect class="card" x="0.5" y="0.5" width="${W - 1}" height="${height - 1}" rx="12"/>`
  return { source: svg(W, height, card + out.join('')), height, alt: `Sessions: ${alts.join('; ')}` }
}

/**
 * Today across every session: what it cost, its tokens, prompts and sessions, and a bar per hour
 * of what was spent in it (the hour in progress in the accent).
 */
export function todayCard(W: number, t: Totals, hourly: number[], hourNow: number): { source: string; height: number; alt: string } {
  const pad = 16
  const out: string[] = []
  out.push(text(pad, pad + 12, 'Today · all sessions', { size: 11, cls: 'mu' }))
  out.push(text(pad, pad + 42, fmtUsd(t.usd), { size: 26, weight: 700 }))
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
  out.push(text(pad, pad + 61, fitText(`${fmtTokens(t.tokens)} tokens · ${plural(t.prompts, 'prompt')} · ${plural(t.sessions, 'session')}`, 11, W - pad * 2), { size: 11, cls: 'su' }))

  // The hours: beside the figures when there is room, else under them.
  const isBeside = W >= 520
  const bx = isBeside ? Math.max(pad + 200, W * 0.42) : pad
  const by = isBeside ? pad + 4 : pad + 78
  const bw = W - pad - bx
  const bh = 50
  const max = Math.max(0.0001, ...hourly)
  const step = bw / 24
  hourly.forEach((usd, h) => {
    const hgt = usd > 0 ? Math.max(2, (usd / max) * bh) : 1.5
    const color = h === hourNow ? CLAY : usd > 0 ? '#C9B8AE' : undefined
    out.push(
      color
        ? `<rect x="${(bx + h * step + 1).toFixed(1)}" y="${(by + bh - hgt).toFixed(1)}" width="${Math.max(1.5, step - 2).toFixed(1)}" height="${hgt.toFixed(1)}" rx="1.5" fill="${color}"/>`
        : `<rect class="track" x="${(bx + h * step + 1).toFixed(1)}" y="${(by + bh - hgt).toFixed(1)}" width="${Math.max(1.5, step - 2).toFixed(1)}" height="${hgt.toFixed(1)}" rx="0.75"/>`,
    )
  })
  // The peak at the right end of the axis, and the hours it leaves room for.
  const peak = hourly.indexOf(Math.max(...hourly))
  const peakLabel = hourly[peak] ? `peak ${String(peak).padStart(2, '0')}:00 · ${fmtUsd(hourly[peak] ?? 0)}` : ''
  const peakFrom = peakLabel ? W - pad - textWidth(peakLabel, 9.5) - 8 : Infinity
  if (peakLabel) out.push(text(W - pad, by + bh + 13, peakLabel, { size: 9.5, cls: 'su', anchor: 'end' }))
  for (const h of [0, 6, 12, 18]) {
    const x = bx + h * step + 1
    if (x + 14 < peakFrom) out.push(text(x, by + bh + 13, String(h).padStart(2, '0'), { size: 9.5, cls: 'su' }))
  }
  const height = (isBeside ? pad + 4 + bh + 13 : by + bh + 13) + pad - 2
  const card = `<rect class="card" x="0.5" y="0.5" width="${W - 1}" height="${height - 1}" rx="12"/>`
  const alt = `Today, all sessions: ${fmtUsd(t.usd)}, ${fmtTokens(t.tokens)} tokens, ${plural(t.prompts, 'prompt')}, ${plural(t.sessions, 'session')}`
  return { source: svg(W, height, card + out.join('')), height, alt }
}
