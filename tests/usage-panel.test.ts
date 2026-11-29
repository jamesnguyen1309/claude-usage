import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import type { On } from 'claude-code'


const PANE = { plugin: 'usage-panel', component: 'Pane', requestId: 'usage-panel' } as const
const paneProps = { title: 'Usage', isFocused: false, bodyColumns: 100, placement: 'dock' } as never
const BAND = { plugin: 'usage-panel', component: 'AbovePrompt', requestId: 'above-prompt' } as const
const bandProps = { hasSurvey: false, isWorking: true, maxRows: 3, bodyColumns: 120 } as never
const COMPOSER = { kind: 'composer' } as const

// The engine's answers beneath the plugin: a main loop on Opus, subagents on Haiku.
function engine(on: On) {
  mock.clock(on)
  mock.store(on)
  on('turn.start', async (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', async () => ({ text: '' }))
  on('agent.spawn', async (_$, e) => ({ model: 'claude-haiku-5-5', agentId: e.description === 'Find files' ? 'a1' : 'a2' }))
  on('turn.step', async function* (_$, e) {
    const isAgent = Boolean(e.agentId)
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [],
      stopReason: 'end_turn',
      usage: {
        model: isAgent ? 'claude-haiku-5-5' : 'claude-opus-5-5',
        input_tokens: isAgent ? 100 : 1000,
        output_tokens: isAgent ? 50 : 500,
        cache_read_input_tokens: isAgent ? 0 : 20000,
        cache_creation_input_tokens: 0,
      },
    } as never
  })
}

type Found = { key?: string; text?: string; props: Record<string, unknown> }

// An Svg carries no key: it is found by what its alt text says.
const svgProps = async (ui: { findAll: (q: object) => Promise<Found[]> }, alt: RegExp) =>
  (await ui.findAll({ type: 'Svg' })).map(x => x.props as { alt: string; source: string }).find(p => alt.test(p.alt))

test('a prompt lists the subagents it started, nested, with their status', async ($, on) => {
  engine(on)
  await $.turn.start({ text: 'Plan the AWS deploy', turnId: 't1' })
  await $.agent.spawn({ tool_use_id: 'u1', prompt: 'p', description: 'Find files', subagentType: 'Explore' } as never)
  await $.agent.spawn({ tool_use_id: 'u2', prompt: 'p', description: 'Check prices', subagentType: 'general-purpose', parentAgentId: 'a1' } as never)
  await $.turn.complete({ turnId: 'r1', agentId: 'a2', reason: 'answer', isAborted: false, answer: '' } as never)

  const term = await $.ui.mount({ ...PANE, surface: 'terminal', props: paneProps })
  expect(await term.find({ type: 'Text', text: /Plan the AWS deploy/ })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /Subagents · 2/ })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /Find files/ })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /Check prices/ })).toBeDefined()
  await term.unmount()

  const desk = await $.ui.mount({ ...PANE, surface: 'desktop', props: paneProps })
  expect(await desk.find({ type: 'Text', text: /Subagents · 2 \(1 running\)/ })).toBeDefined()
  expect(await svgProps(desk, /^Find files: Explore, Haiku 5\.5, running/)).toBeDefined()
  expect(await svgProps(desk, /^Check prices: general-purpose, Haiku 5\.5, done/)).toBeDefined()
  expect(await svgProps(desk, /^Working on: Plan the AWS deploy/)).toBeDefined()
  await desk.unmount()
})

test('the prompt totals tokens over the main loop and its subagents, by model', async ($, on) => {
  engine(on)
  const step = async (e: object) => {
    for await (const _ of $.turn.step({ messageCount: 1, ...e } as never)) void _
  }
  await $.session.append({ uuid: 'u1', door: 'prompt', origin: COMPOSER, message: { type: 'user', role: 'user', content: [{ type: 'text', text: 'Count my tokens' }] } } as never)
  await $.turn.start({ text: 'Count my tokens', turnId: 't1' })
  await step({ turnId: 't1', index: 0, model: 'claude-opus-5-5' })
  await $.agent.spawn({ tool_use_id: 'u1', prompt: 'p', description: 'Find files', subagentType: 'Explore' } as never)
  await step({ turnId: 'r1', index: 0, model: 'claude-haiku-5-5', agentId: 'a1' })
  await step({ turnId: 'r1', index: 1, model: 'claude-haiku-5-5', agentId: 'a1' })

  // 21,500 on main + 2 × 150 in the subagent
  const term = await $.ui.mount({ ...PANE, surface: 'terminal', props: paneProps })
  expect(await term.find({ type: 'Text', text: /Tokens 22k/ })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /Opus 5\.5 +[█░]+ +\d+% 22k tok/ })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /Haiku 5\.5 +[█░]+ +\d+% 300 tok/ })).toBeDefined()
  await term.unmount()

  const desk = await $.ui.mount({ ...PANE, surface: 'desktop', props: paneProps })
  const card = await svgProps(desk, /^Working on: Count my tokens/)
  expect(card?.alt).toMatch(/22k tokens, \d+% cache hit\./)
  expect(card?.alt).toMatch(/Models: Opus 5\.5 22k; Haiku 5\.5 300\./)
  expect(card?.source).toMatch(/^<svg /)
  // The count and its label share one <text>, so a wide number never runs into "tokens".
  expect(card?.source).toMatch(/<text [^>]*><tspan [^>]*>22k<\/tspan><tspan dx="7"[^>]*>tokens<\/tspan><\/text>/)
  // Claude at work: the running mark is the animated crab, not a dot.
  expect(card?.source).toMatch(/<g class="crab">/)
  await desk.unmount()
})

test('the band above the prompt shows the prompt’s tokens and model id', async ($, on) => {
  engine(on)
  // Another plugin's row beneath this one in the shared band.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, { key: 'beneath' }, 'beneath') as never
  })
  await $.turn.start({ text: 'Count my tokens', turnId: 't1' })
  for await (const _ of $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 } as never)) void _

  const term = await $.ui.mount({ ...BAND, surface: 'terminal', props: bandProps })
  expect(await term.find({ type: 'Text', text: /claude-opus-5-5/ })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /22k tokens/ })).toBeDefined()
  expect(await term.find({ text: 'beneath' })).toBeDefined()
  await term.unmount()

  const desk = await $.ui.mount({ ...BAND, surface: 'desktop', props: bandProps })
  const band = await svgProps(desk, /claude-opus-5-5/)
  expect(band?.alt).toMatch(/^claude-opus-5-5: 22k tokens \(500 out\)/)
  expect(band?.source).toMatch(/claude-opus-5-5/)
  expect(band?.source).toMatch(/<text [^>]*text-anchor="end"><tspan [^>]*>22k<\/tspan><tspan dx="5"[^>]*>tokens<\/tspan>/)
  expect(await desk.find({ type: 'Button', key: 'usage-open' })).toBeDefined()
  expect(await desk.find({ text: 'beneath' })).toBeDefined()
  await desk.unmount()
})

test('the session card shows when tokens reload, the cost and the prompts sent', async ($, on) => {
  const start = Date.parse('2026-10-18T10:00:00Z')
  mock.clock(on, { now: start })
  mock.store(on)
  on('session.measure', async () => ({ changed: [] }) as never)
  on('turn.start', async (_$, e) => ({ turnId: e.turnId }))
  on('agent.spawn', async () => ({ model: 'claude-haiku-5-5', agentId: 'a1' }))
  // Main-loop calls ask for one tool each; the subagent's ask for none.
  on('turn.step', async function* (_$, e) {
    const isAgent = Boolean(e.agentId)
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: isAgent ? [] : [{ id: `tool-${e.turnId}`, name: 'Read', input: {} }],
      stopReason: 'end_turn',
      usage: {
        model: isAgent ? 'claude-haiku-5-5' : 'claude-opus-5-5',
        input_tokens: isAgent ? 100 : 1000,
        output_tokens: isAgent ? 50 : 500,
        cache_read_input_tokens: isAgent ? 0 : 20000,
        cache_creation_input_tokens: 0,
      },
    } as never
  })
  const step = async (e: object) => {
    for await (const _ of $.turn.step({ messageCount: 1, ...e } as never)) void _
  }
  const send = (uuid: string, text: string) =>
    $.session.append({ uuid, door: 'prompt', origin: COMPOSER, message: { type: 'user', role: 'user', content: [{ type: 'text', text }] } } as never)

  await $.session.measure({
    context: { tokens: 50_000, window: 200_000, percent: 25 },
    rateLimits: [
      { kind: 'seven_day', percentUsed: 40, resetsAt: '2026-10-22T09:00:00Z' },
      { kind: 'five_hour', percentUsed: 62, resetsAt: '2026-10-18T12:14:00Z' },
    ],
    cost: { usd: 1.25 },
  } as never)

  await send('u1', 'First prompt')
  await $.turn.start({ text: 'First prompt', turnId: 't1' })
  await step({ turnId: 't1', index: 0, model: 'claude-opus-5-5' })
  await $.agent.spawn({ tool_use_id: 'x1', prompt: 'p', description: 'Look around', subagentType: 'Explore' } as never)
  await step({ turnId: 'r1', index: 0, model: 'claude-haiku-5-5', agentId: 'a1' })
  await step({ turnId: 'r1', index: 1, model: 'claude-haiku-5-5', agentId: 'a1' })
  await send('u2', 'Second prompt')
  await $.turn.start({ text: 'Second prompt', turnId: 't2' })
  await step({ turnId: 't2', index: 0, model: 'claude-opus-5-5' })

  // The 5-hour window resets first: 2h 14m away. 2 main calls + 2 subagent calls; a tool per main call.
  const desk = await $.ui.mount({ ...PANE, surface: 'desktop', props: paneProps })
  const tiles = await svgProps(desk, /^Tokens reload in /)
  expect(tiles?.alt).toMatch(/^Tokens reload in 2h 14m \(5-hour · \d\d:\d\d\), Prompts sent 2, Session cost \$1\.25/)
  // The rate limits are the account's: they moved to All sessions, beside their burn rate.
  expect(tiles?.alt).not.toMatch(/7-day limit/)
  expect((await svgProps(desk, /^7-day limit: 40% used/))).toBeDefined()
  // The conversation card is gone, and the prompt card shows figures, not a bar.
  expect(await svgProps(desk, /^This conversation: /)).toBeUndefined()
  const card = await svgProps(desk, /^Working on: Second prompt/)
  expect(card?.source).not.toMatch(/clip-path/)
  expect(card?.source).toMatch(/cache hit/)
  await desk.unmount()

  const term = await $.ui.mount({ ...PANE, surface: 'terminal', props: paneProps })
  expect(await term.find({ type: 'Text', text: /^  Tokens reload in 2h 14m · 5-hour limit · \d\d:\d\d$/ })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /^── This session ─+ \$1\.25 · 2 prompts ──$/ })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /This conversation/ })).toBeUndefined()
  await term.unmount()
})

test('the burn rate reads each window’s pace and forecasts where it ends', async ($, on) => {
  const start = Date.parse('2026-10-18T10:00:00Z')
  const clock = mock.clock(on, { now: start })
  mock.store(on)
  on('session.measure', async () => ({ changed: [] }) as never)
  const measure = (fiveHour: number) =>
    $.session.measure({
      context: { tokens: 1000, window: 200_000, percent: 1 },
      rateLimits: [
        { kind: 'five_hour', percentUsed: fiveHour, resetsAt: '2026-10-18T13:00:00Z' },
        { kind: 'seven_day', percentUsed: 30, resetsAt: '2026-10-22T09:00:00Z' },
      ],
      changed: ['rateLimits'],
    } as never)
  const burn = async (surface: 'desktop' | 'terminal') => {
    const ui = await $.ui.mount({ ...PANE, surface, props: paneProps })
    const found = surface === 'desktop' ? (await svgProps(ui, /^5-hour limit: /))?.alt : (await ui.find({ type: 'Text', text: /(\/hour|measuring…) · / }))?.text
    await ui.unmount()
    return found
  }

  // One reading: too soon to tell.
  await measure(20)
  expect(await burn('desktop')).toMatch(/measuring…/)

  // 20% → 50% in an hour, 2h from the reload: at 30% an hour it runs out 20 minutes early.
  await clock.advance(30 * 60_000)
  await measure(35)
  await clock.advance(30 * 60_000)
  await measure(50)
  expect(await burn('desktop')).toMatch(/^5-hour limit: 50% used, 30% \/ hour\. Hits 100% at \d\d:\d\d, 20m before it reloads( Used|$)/)
  expect(await burn('terminal')).toMatch(/30%\/hour · hits 100% at \d\d:\d\d, 20m before reload$/)

  // An idle hour: no rise over the lookback, so it stays put.
  await clock.advance(60 * 60_000)
  await measure(50)
  expect(await burn('desktop')).toMatch(/No use lately: stays at 50% until it reloads \d\d:\d\d( Used|$)/)

  // A slower pace that lasts to the reload: 50% → 55% over 75 minutes, 45 left: 58% at the reload.
  await clock.advance(15 * 60_000)
  await measure(55)
  expect(await burn('desktop')).toMatch(/4\.0% \/ hour\. On pace for 58% when it reloads \d\d:\d\d( Used|$)/)

  // The 7-day window has one reading: still measuring.
  const desk = await $.ui.mount({ ...PANE, surface: 'desktop', props: paneProps })
  expect((await svgProps(desk, /^7-day limit: /))?.alt).toMatch(/measuring…/)
  await desk.unmount()
})

test('a toast warns once per window when its pace runs out before it reloads', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-10-18T10:00:00Z') })
  mock.store(on)
  on('session.measure', async () => ({ changed: [] }) as never)
  const toasts: string[] = []
  on('ui.toast', async (_$, e) => (toasts.push(e.text), { value: undefined }) as never)
  const measure = (pct: number, resetsAt = '2026-10-18T13:00:00Z') =>
    $.session.measure({
      context: { tokens: 1000, window: 200_000, percent: 1 },
      rateLimits: [{ kind: 'five_hour', percentUsed: pct, resetsAt }],
      changed: ['rateLimits'],
    } as never)

  // 20% → 30% in half an hour, 2h30m from the reload: at 20% an hour it lasts, so nothing yet.
  await measure(20)
  await clock.advance(30 * 60_000)
  await measure(30)
  expect(toasts).toEqual([])

  // 50% an hour in: at 30% an hour it runs out 20 minutes early.
  await clock.advance(30 * 60_000)
  await measure(50)
  expect(toasts).toHaveLength(1)
  expect(toasts[0]).toMatch(/^5-hour limit: on pace to hit 100% at \d\d:\d\d, 20m before it reloads$/)

  // Still on that pace: the same window is not warned of again.
  await clock.advance(10 * 60_000)
  await measure(55)
  expect(toasts).toHaveLength(1)

  // The next window, burnt as fast, is warned of in its turn.
  await clock.advance(3 * 60 * 60_000)
  await measure(0, '2026-10-18T18:00:00Z')
  await clock.advance(60 * 60_000)
  await measure(40, '2026-10-18T18:00:00Z')
  expect(toasts).toHaveLength(2)
})

// Prompts run one after another on Opus: each step answers with the usage the test names, and
// the session's cost moves by the amount the prompt names while it runs.
function prompts($: Parameters<TestBody>[0], on: On) {
  const clock = mock.clock(on, { now: Date.parse('2026-10-18T10:00:00Z') })
  mock.store(on)
  on('session.measure', async () => ({ changed: [] }) as never)
  on('turn.start', async (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', async () => ({ text: '' }))
  on('ui.render', { component: 'AbovePrompt' }, async ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, { key: 'beneath' }, '') as never
  })
  let usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { model: 'claude-opus-5-5', ...usage } } as never
  })
  let cost = 0
  const measure = (contextTokens: number) =>
    $.session.measure({ context: { tokens: contextTokens, window: 200_000, percent: (contextTokens / 2000) | 0 }, rateLimits: [], cost: { usd: cost }, changed: ['cost'] } as never)
  let n = 0
  const run = async (text: string, o: { read: number; write: number; output?: number; usd: number }) => {
    const turnId = `t${++n}`
    usage = { input_tokens: 50, output_tokens: o.output ?? 500, cache_read_input_tokens: o.read, cache_creation_input_tokens: o.write }
    await $.turn.start({ text, turnId })
    for await (const _ of $.turn.step({ turnId, index: 0, model: 'claude-opus-5-5', messageCount: 1 } as never)) void _
    cost += o.usd
    await measure(50 + o.read + o.write + (o.output ?? 500))
    await $.turn.complete({ turnId, reason: 'answer', isAborted: false, answer: '' } as never)
  }
  return { clock, run, measure }
}

const bandText = async (ui: { findAll: (q: object) => Promise<Found[]> }) =>
  (await ui.findAll({ type: 'Text' })).map(x => x.text ?? '').join(' ')

test('the band counts down the cache, and a prompt that rewrote it says what that cost', async ($, on) => {
  const { clock, run } = prompts($, on)
  await run('Read the codebase', { read: 0, write: 20_000, usd: 0.2 })

  // Done: the cache holds the conversation for 5 minutes from the last call.
  await clock.advance(2 * 60_000)
  let term = await $.ui.mount({ ...BAND, surface: 'terminal', props: bandProps })
  expect(await term.find({ type: 'Text', text: 'cache warm 3m 00s' })).toBeDefined()
  await term.unmount()
  const desk = await $.ui.mount({ ...BAND, surface: 'desktop', props: bandProps })
  expect((await svgProps(desk, /claude-opus-5-5/))?.alt).toMatch(/, cache warm 3m 00s$/)
  await desk.unmount()

  // Past 5 minutes: cold.
  await clock.advance(4 * 60_000)
  term = await $.ui.mount({ ...BAND, surface: 'terminal', props: bandProps })
  expect(await term.find({ type: 'Text', text: 'cache cold' })).toBeDefined()
  await term.unmount()

  // The next prompt, 6 minutes on, wrote the whole conversation again.
  await run('Now fix the bug', { read: 0, write: 180_000, usd: 0.5 })
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal', props: paneProps })
  const note = (await pane.find({ type: 'Text', text: /^ {4}Cache rewritten/ }))?.text
  // 180k written at 1.25 against 50 in + 2,500 for 500 out: nearly all of the $0.50.
  expect(note).toMatch(/^ {4}Cache rewritten after 6m 00s idle \(the cache lasts 5m\): 180k tokens, ≈\$0\.494 of this prompt$/)
  await pane.unmount()
  const card = await $.ui.mount({ ...PANE, surface: 'desktop', props: paneProps })
  expect((await svgProps(card, /^Last prompt: Now fix the bug/))?.alt).toMatch(/Cache rewritten after 6m 00s idle/)
  await card.unmount()
})

test('a cache read after more than 5 idle minutes teaches it the cache lasts an hour', async ($, on) => {
  const { clock, run } = prompts($, on)
  await run('First', { read: 0, write: 20_000, usd: 0.2 })
  await clock.advance(10 * 60_000)
  await run('Second', { read: 20_000, write: 300, usd: 0.05 })
  // No rewrite, and 10 minutes on the cache is still warm, for 50 more.
  await clock.advance(10 * 60_000)
  const term = await $.ui.mount({ ...BAND, surface: 'terminal', props: bandProps })
  expect(await bandText(term)).toMatch(/cache warm 50m 00s/)
  await term.unmount()
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal', props: paneProps })
  expect(await pane.find({ type: 'Text', text: /Cache rewritten/ })).toBeUndefined()
  await pane.unmount()
})

test('the statistics forecast how many prompts until auto-compact', async ($, on) => {
  const { run } = prompts($, on)
  // A 200k window less a 33k compaction buffer: it compacts at 167k.
  on('session.usage', async () =>
    ({ value: {
      startedAt: 0,
      context: {
        tokens: 0,
        window: 200_000,
        breakdown: {
          categories: [{ name: 'Autocompact buffer', tokens: 33_000, color: 'inactive', isDeferred: false, kind: 'buffer' }],
          totalTokens: 0,
          maxTokens: 200_000,
          rawMaxTokens: 200_000,
        },
      },
      rateLimits: [],
    } }) as never,
  )
  // 40k, then 60k, then 80k: 20k a prompt; from 80.55k, 87k to go is 5 more prompts.
  for (const read of [40_000, 60_000, 80_000]) await run('Grow', { read, write: 0, usd: 0.01 })

  const term = await $.ui.mount({ ...PANE, surface: 'terminal', props: paneProps })
  expect(await term.find({ type: 'Text', text: /· ~5 prompts to auto-compact \(\+20k each\)$/ })).toBeDefined()
  await term.unmount()
  const desk = await $.ui.mount({ ...PANE, surface: 'desktop', props: paneProps })
  expect((await svgProps(desk, /Session cost/))?.alt).toMatch(/Auto-compact in ~5 prompts \(\+20k per prompt\)/)
  await desk.unmount()
})

test('the costliest prompts are listed, costliest first, this session’s among every session’s', async ($, on) => {
  const { run } = prompts($, on)
  await run('Cheap question', { read: 1000, write: 0, usd: 0.02 })
  await run('Refactor the whole app', { read: 1000, write: 0, usd: 1.4 })
  await run('Write the tests', { read: 1000, write: 0, usd: 0.35 })

  const term = await $.ui.mount({ ...PANE, surface: 'terminal', props: paneProps })
  const lines = (await term.findAll({ type: 'Text', text: /^ {2}\d\. / })).map(x => x.text)
  expect(lines[0]).toMatch(/^ {2}1\. {2}\$1\.40 “Refactor the whole app”/)
  expect(lines[1]).toMatch(/^ {2}2\. \$0\.350 “Write the tests”/)
  expect(lines[2]).toMatch(/^ {2}3\. \$0\.020 “Cheap question”/)
  await term.unmount()
  const desk = await $.ui.mount({ ...PANE, surface: 'desktop', props: paneProps })
  expect((await svgProps(desk, /^Costliest prompts, all sessions: /))?.alt).toMatch(/^Costliest prompts, all sessions: 1\. Refactor the whole app \$1\.40, .*; 2\. Write the tests \$0\.350, .*; 3\. Cheap question \$0\.020/)
  await desk.unmount()
})

test('the strip names the main conversation’s model, not a subagent’s or a side call’s', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  on('turn.start', async (_$, e) => ({ turnId: e.turnId }))
  on('agent.spawn', async () => ({ model: 'claude-haiku-5-5', agentId: 'a1' }))
  // Each step answers on the model it names.
  on('turn.step', async function* (_$, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [],
      stopReason: 'end_turn',
      usage: { model: e.model, input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    } as never
  })
  const step = async (e: object) => {
    for await (const _ of $.turn.step({ messageCount: 1, ...e } as never)) void _
  }
  on('ui.render', { component: 'AbovePrompt' }, async ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, { key: 'beneath' }, '') as never
  })
  await $.turn.start({ text: 'Plan and build it', turnId: 't1' })
  // A subagent on Haiku is the first model seen; the main loop runs on Opus; the turn ends with
  // a small side call on Haiku in the main loop.
  await $.agent.spawn({ tool_use_id: 'x1', prompt: 'p', description: 'Plan', subagentType: 'Plan' } as never)
  await step({ turnId: 'r1', index: 0, model: 'claude-haiku-5-5', agentId: 'a1' })
  await step({ turnId: 't1', index: 0, model: 'claude-opus-5-5' })
  await step({ turnId: 't1', index: 1, model: 'claude-opus-5-5' })
  await step({ turnId: 't1', index: 2, model: 'claude-haiku-5-5' })

  const desk = await $.ui.mount({ ...BAND, surface: 'desktop', props: bandProps })
  const band = await svgProps(desk, /claude-opus-5-5|claude-haiku-5-5/)
  expect(band?.alt).toMatch(/^claude-opus-5-5 \+ Haiku 5\.5: /)
  expect(band?.source).toMatch(/>Opus 5\.5</)
  await desk.unmount()
  const term = await $.ui.mount({ ...BAND, surface: 'terminal', props: bandProps })
  expect(await term.find({ type: 'Text', text: 'Opus 5.5' })).toBeDefined()
  await term.unmount()
})

test('in the terminal the band is a framed bar that unfolds the full report', async ($, on) => {
  engine(on)
  on('session.measure', async () => ({ changed: [] }) as never)
  on('ui.render', { component: 'AbovePrompt' }, async ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, { key: 'beneath' }, '') as never
  })
  await $.turn.start({ text: 'Plan the AWS deploy', turnId: 't1' })
  for await (const _ of $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 } as never)) void _
  await $.session.measure({ context: { tokens: 50_000, window: 200_000, percent: 25 }, rateLimits: [{ kind: 'five_hour', percentUsed: 42 }], cost: { usd: 1.25 }, changed: ['cost'] } as never)

  let bar = await $.ui.mount({ ...BAND, surface: 'terminal', props: bandProps })
  expect((await bar.findAll({ type: 'Box' })).some(b => b.props.borderStyle === 'round')).toBe(true)
  const folded = await bandText(bar)
  expect(folded).toMatch(/Opus 5\.5/)
  expect(folded).toMatch(/Cost.*\$1\.25.*context.*25%.*5-hour.*42%/)
  expect(folded).not.toMatch(/This session/)

  await bar.press({ key: 'usage-toggle' })
  await bar.unmount()
  bar = await $.ui.mount({ ...BAND, surface: 'terminal', props: bandProps })
  const open = await bandText(bar)
  expect(open).toMatch(/This session/)
  expect(open).toMatch(/This prompt/)
  await bar.unmount()
})

test('all sessions: the others’ work shows live, and each limit estimates what is left', async ($, on) => {
  const start = Date.parse('2026-10-18T10:00:00Z')
  const clock = mock.clock(on, { now: start })
  // Another session, working right now, that finished a $0.50 prompt in this window.
  mock.store(on, {
    'global-ledger': [
      {
        session: 'other',
        sessionId: '11111111-2222-4333-8444-555555555555',
        isDesktop: true,
        updatedAt: start + 29 * 60_000,
        startedAt: start,
        label: 'Deploy staging',
        costUsd: 0.5,
        live: { text: 'Roll back the API', startedAt: start + 25 * 60_000, model: 'claude-sonnet-5-5', usd: 0.12, tokens: 40_000, calls: 3, agentsRunning: 1 },
        prompts: [{ id: 'o1', session: 'other', text: 'Deploy staging', startedAt: start + 5 * 60_000, endedAt: start + 15 * 60_000, status: 'done', usd: 0.5, tokens: 100_000, calls: 4 }],
      },
    ],
  } as never)
  // The system's opener, which the Open button runs.
  let ran: readonly string[] = []
  on('process.run', async (_$, e) => {
    ran = (e as { argv: readonly string[] }).argv
    return { value: { exitCode: 0, stdout: '', stderr: '' } } as never
  })
  on('session.measure', async () => ({ changed: [] }) as never)
  on('turn.start', async (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', async () => ({ text: '' }))
  on('turn.step', async function* (_$, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [],
      stopReason: 'end_turn',
      usage: { model: 'claude-opus-5-5', input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 20000, cache_creation_input_tokens: 0 },
    } as never
  })
  const measure = (fiveHour: number, usd: number) =>
    $.session.measure({
      context: { tokens: 1000, window: 200_000, percent: 1 },
      rateLimits: [
        { kind: 'five_hour', percentUsed: fiveHour, resetsAt: '2026-10-18T13:00:00Z' },
        { kind: 'seven_day', percentUsed: 30, resetsAt: '2026-10-22T09:00:00Z' },
      ],
      cost: { usd },
      changed: ['rateLimits'],
    } as never)

  await measure(20, 0)
  await clock.advance(10 * 60_000)
  await $.turn.start({ text: 'Write the docs', turnId: 't1' })
  for await (const _ of $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 } as never)) void _
  await measure(22, 0.5)
  await $.turn.complete({ turnId: 't1', reason: 'answer', isAborted: false, answer: '' } as never)
  await clock.advance(20 * 60_000)
  await measure(25, 0.5)

  // $1.00 across both sessions moved the 5-hour limit 5 points: 1% ≈ $0.20, 75 left ≈ $15, ~30 prompts.
  const desk = await $.ui.mount({ ...PANE, surface: 'desktop', props: { title: 'Usage', isFocused: false, bodyColumns: 120, placement: 'dock' } as never })
  expect(await desk.find({ type: 'Text', text: /^All sessions · 1 working elsewhere$/ })).toBeDefined()
  const sessions = (await svgProps(desk, /^Sessions: /))?.alt
  expect(sessions).toMatch(/This session · Write the docs \(idle\)/)
  expect(sessions).toMatch(/Deploy staging \(working\): “Roll back the API” · 5m 00s · ≈\$0\.120 · 40k tokens · 1 subagent running/)
  // Another session the desktop app draws: its title is a link that switches to it there.
  expect((await desk.find({ type: 'Markdown', key: 'title:other' }))?.props).toMatchObject({ text: '**[Deploy staging](https://claude.ai/#usage-panel-open-other)**' })
  await desk.press({ key: 'title:other', link: { href: 'https://claude.ai/#usage-panel-open-other' } } as never)
  expect(ran.at(-1)).toBe('claude://resume?session=11111111-2222-4333-8444-555555555555')
  const five = (await svgProps(desk, /^5-hour limit: /))?.alt
  expect(five).toMatch(/Used this window · all sessions: \$1\.00 · 122k tokens · 2 prompts · 2 sessions/)
  expect(five).toMatch(/Left · 1% ≈ \$0\.200: ≈\$15\.00 · 1\.8M tokens · ~30 prompts/)
  // Side by side: the two limits share the width.
  const widths = (await desk.findAll({ type: 'Svg' })).map(x => x.props as { alt: string; width: number }).filter(p => /^(5-hour|7-day) limit: /.test(p.alt)).map(p => p.width)
  expect(widths).toHaveLength(2)
  expect(widths[0]).toBeLessThan(500)
  expect((await svgProps(desk, /^Costliest prompts, all sessions: /))?.alt).toMatch(/Write the docs \$0\.500.*Deploy staging \$0\.500|Deploy staging \$0\.500.*Write the docs \$0\.500/)
  await desk.unmount()

  const term = await $.ui.mount({ ...PANE, surface: 'terminal', props: paneProps })
  expect(await term.find({ type: 'Text', text: /Deploy staging/ })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /left ≈\$15\.00 · 1\.8M tok · ~30 prompts · 1% ≈ \$0\.200/ })).toBeDefined()
  await term.unmount()
})

test('a cost reported just after a prompt completed is that prompt’s', async ($, on) => {
  engine(on)
  on('session.measure', async () => ({ changed: [] }) as never)
  const measure = (usd: number) => $.session.measure({ context: { tokens: 1000, window: 200_000, percent: 1 }, rateLimits: [], cost: { usd }, changed: ['cost'] } as never)
  await $.turn.start({ text: 'Count my tokens', turnId: 't1' })
  for await (const _ of $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 } as never)) void _
  await $.turn.complete({ turnId: 't1', reason: 'answer', isAborted: false, answer: '' } as never)
  await measure(0.5)
  const desk = await $.ui.mount({ ...BAND, surface: 'desktop', props: bandProps })
  expect((await svgProps(desk, /claude-opus-5-5/))?.alt).toMatch(/≈\$0\.500/)
  await desk.unmount()
})

test('a background subagent’s turn is not a prompt, and its hand-back reads as one', async ($, on) => {
  engine(on)
  await $.turn.start({ text: 'Write the docs', turnId: 't1' })
  for await (const _ of $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 } as never)) void _
  // The background agent's own run starts a turn carrying its agentId.
  await $.turn.start({ text: 'Reply with the word hi.', turnId: 'b1', agentId: 'bg1' } as never)
  let term = await $.ui.mount({ ...PANE, surface: 'terminal', props: paneProps })
  expect(await term.find({ type: 'Text', text: /Write the docs/ })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /Reply with the word hi/ })).toBeUndefined()
  await term.unmount()

  await $.turn.complete({ turnId: 't1', reason: 'answer', isAborted: false, answer: '' } as never)
  await $.turn.start({ text: '<agent-message from="bg1">\n[Subagent hand-back] hi', turnId: 't2' })
  term = await $.ui.mount({ ...PANE, surface: 'terminal', props: paneProps })
  expect(await term.find({ type: 'Text', text: /“Subagent hand-back”/ })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /agent-message/ })).toBeUndefined()
  await term.unmount()
})

test('a 7-day pace is not forecast from under 3 hours of readings', async ($, on) => {
  const start = Date.parse('2026-10-18T10:00:00Z')
  const clock = mock.clock(on, { now: start })
  mock.store(on)
  on('session.measure', async () => ({ changed: [] }) as never)
  let toasts = 0
  on('ui.toast', async () => {
    toasts++
    return { value: undefined } as never
  })
  const measure = (pct: number) =>
    $.session.measure({
      context: { tokens: 1000, window: 200_000, percent: 1 },
      rateLimits: [{ kind: 'seven_day', percentUsed: pct, resetsAt: '2026-10-22T09:00:00Z' }],
      changed: ['rateLimits'],
    } as never)
  // A point in half an hour would run it out in days: too soon to say.
  await measure(20)
  await clock.advance(30 * 60_000)
  await measure(21)
  const desk = await $.ui.mount({ ...PANE, surface: 'desktop', props: paneProps })
  expect((await svgProps(desk, /^7-day limit: /))?.alt).toMatch(/measuring…/)
  await desk.unmount()
  expect(toasts).toBe(0)
})

test('a session waiting on your answer is lit, listed first, and announced once', async ($, on) => {
  const start = Date.parse('2026-10-18T10:00:00Z')
  const clock = mock.clock(on, { now: start })
  mock.store(on, {
    'global-ledger': [
      {
        session: 'idle', updatedAt: start, startedAt: start - 60 * 60_000, label: 'Tidy the docs', costUsd: 0.2,
        prompts: [{ id: 'i1', session: 'idle', text: 'Tidy the docs', startedAt: start - 50 * 60_000, endedAt: start - 40 * 60_000, status: 'done', usd: 0.2, tokens: 50_000, calls: 2 }],
      },
      {
        session: 'deploy', sessionId: '11111111-2222-4333-8444-555555555555', isDesktop: true, updatedAt: start, startedAt: start - 30 * 60_000, label: 'Deploy staging', costUsd: 1.1,
        live: { text: 'Push the release', startedAt: start - 5 * 60_000, model: 'claude-opus-5-5', usd: 0.3, tokens: 90_000, calls: 4, agentsRunning: 0, waiting: { kind: 'permission', tool: 'Bash', since: start - 90_000 } },
        prompts: [],
      },
    ],
  } as never)
  const toasts: string[] = []
  on('ui.toast', async (_$, e) => {
    toasts.push((e as { text: string }).text)
    return { value: undefined } as never
  })
  on('session.start', async (_$, e) => ({ cwd: (e as { cwd: string }).cwd }) as never)
  on('command.register', async () => ({ value: { command: 'usage-panel' } }) as never)
  on('session.surfaces', async () => ({ value: ['desktop'] }) as never)
  on('ui.open', async () => ({ value: { isPlaced: true } }) as never)
  on('session.measure', async () => ({ changed: [] }) as never)
  await $.session.start({ cwd: "/tmp" } as never)
  // The ticker reads the others within a few seconds, and says so once however often it reads.
  await clock.advance(4_000)
  await clock.advance(4_000)
  expect(toasts.filter(t => /needs your answer/.test(t))).toEqual(['“Deploy staging” needs your answer: permission to use Bash'])

  const desk = await $.ui.mount({ ...PANE, surface: 'desktop', props: paneProps })
  expect(await desk.find({ type: 'Text', text: /^All sessions · 1 needs you$/ })).toBeDefined()
  const sessions = (await svgProps(desk, /^Sessions: /))?.alt
  expect(sessions).toMatch(/^Sessions: Deploy staging \(needs your answer\): Needs your answer: permission to use Bash · waiting 1m 38s · “Push the release”; This session/)
  expect(await desk.find({ type: 'Markdown', key: 'title:deploy' })).toBeDefined()
  expect((await desk.findAll({ type: 'Box' })).some(b => b.props.borderColor === 'warning')).toBe(true)
  await desk.unmount()

  const term = await $.ui.mount({ ...PANE, surface: 'terminal', props: paneProps })
  expect(await term.find({ type: 'Text', text: /^── All sessions · 1 needs you ─/ })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /^ {2}! Deploy staging/ })).toBeDefined()
  await term.unmount()
})

test('this session counts as waiting once a permission prompt has asked you for 4 seconds', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-10-18T10:00:00Z') })
  mock.store(on)
  on('turn.start', async (_$, e) => ({ turnId: e.turnId }))
  on('tool.check', async () => ({ decision: 'ask' }) as never)
  await $.turn.start({ text: 'Ship it', turnId: 't1' })
  await $.tool.check({ tool: 'Bash', input: { command: 'git push' }, tool_use_id: 'p1', approver: 'person' } as never)
  const sessionsAlt = async () => {
    const desk = await $.ui.mount({ ...PANE, surface: 'desktop', props: paneProps })
    const alt = (await svgProps(desk, /^Sessions: /))?.alt
    await desk.unmount()
    return alt
  }
  // Under 4 seconds it may still be auto mode's classifier deciding: not yet.
  expect(await sessionsAlt()).toMatch(/This session · Ship it \(working\)/)
  await clock.advance(5_000)
  expect(await sessionsAlt()).toMatch(/This session · Ship it \(needs your answer\): Needs your answer: permission to use Bash · waiting 5s/)
})

test('all sessions lists the active ones, however many, most recent first, and none done or closed', async ($, on) => {
  const start = Date.parse('2026-10-18T10:00:00Z')
  mock.clock(on, { now: start })
  // Eight idle sessions that moved in the last half hour, the first most recently.
  const active = Array.from({ length: 8 }, (_, i) => ({
    session: `open${i}`, updatedAt: start - 30_000, startedAt: start - 60 * 60_000, lastActiveAt: start - (i + 1) * 60_000,
    label: `Active session ${i + 1}`, costUsd: 0.1, prompts: [],
  }))
  mock.store(on, {
    'global-ledger': [
      ...active.reverse(),
      // Open but done: idle for two hours, its process still running.
      { session: 'done', updatedAt: start - 30_000, startedAt: start - 3 * 60 * 60_000, lastActiveAt: start - 2 * 60 * 60_000, label: 'Done session', costUsd: 0.2, prompts: [] },
      { session: 'closed', updatedAt: start - 60_000, endedAt: start - 60_000, startedAt: start - 90 * 60_000, label: 'Closed session', costUsd: 0.4, prompts: [] },
      { session: 'silent', updatedAt: start - 5 * 60_000, startedAt: start - 90 * 60_000, label: 'Silent session', costUsd: 0.3, prompts: [] },
    ],
  } as never)
  const desk = await $.ui.mount({ ...PANE, surface: 'desktop', props: paneProps })
  const rows = ((await svgProps(desk, /^Sessions: /))?.alt ?? '').replace(/^Sessions: /, '').split('; ')
  // This session and the eight active ones, the most recently active first.
  expect(rows).toHaveLength(9)
  expect(rows.filter(r => r.startsWith('Active')).map(r => r.split(' (')[0])).toEqual(Array.from({ length: 8 }, (_, i) => `Active session ${i + 1}`))
  expect(rows.join('; ')).not.toMatch(/Done session|Closed session|Silent session/)
  await desk.unmount()
})

test('sessions are named by their sidebar title, read from the transcript, not their first prompt', async ($, on) => {
  const start = Date.parse('2026-10-18T10:00:00Z')
  mock.clock(on, { now: start })
  mock.store(on, {
    'global-ledger': [
      { session: 'vault', updatedAt: start, startedAt: start - 60 * 60_000, label: 'lets create a app, its like a small profile page', title: 'Couple vault app', lastActiveAt: start - 60_000, costUsd: 0.4, prompts: [] },
    ],
  } as never)
  // This session's transcript: rows, then the title the app gave it.
  const transcript = ['{"type":"user","message":"Ship it"}', '{"type":"custom-title","customTitle":"Release pipeline","sessionId":"s1"}', ''].join('\n')
  on('session.info', async () => ({ value: { transcriptPath: '/sessions/s1.jsonl' } }) as never)
  on('fs.stat', async () => ({ value: { kind: 'file', size: transcript.length, mtimeMs: start, isLink: false } }) as never)
  on('fs.read', async () => ({ value: transcript }) as never)
  on('turn.start', async (_$, e) => ({ turnId: e.turnId }))
  await $.turn.start({ text: 'Ship it', turnId: 't1' })

  const desk = await $.ui.mount({ ...PANE, surface: 'desktop', props: paneProps })
  const sessions = (await svgProps(desk, /^Sessions: /))?.alt ?? ''
  expect(sessions).toMatch(/This session · Release pipeline \(working\)/)
  expect(sessions).toMatch(/Couple vault app \(idle\)/)
  expect(sessions).not.toMatch(/lets create a app/)
  await desk.unmount()
})
