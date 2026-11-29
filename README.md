<div align="center">

# 📊 claude-usage

**See what every prompt costs you in Claude Code, what your other sessions are doing, and how much of your rate limits is left, live.**

`usage-panel` is a Claude Code mod: a live **Usage** pane beside the conversation and a one-line band above the prompt input.

![version](https://img.shields.io/badge/version-0.13.6-7F77DD) ![Claude Code](https://img.shields.io/badge/Claude%20Code-mod-D97757) ![surfaces](https://img.shields.io/badge/desktop%20%2B%20terminal-supported-1D9E75) ![license](https://img.shields.io/badge/license-MIT-888780) ![pulls](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fjamesnguyen1309%2Fclaude-usage%2Fmain%2F.github%2Fbadges%2Fpulls.json) ![unique pulls in the last 14 days](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fjamesnguyen1309%2Fclaude-usage%2Fmain%2F.github%2Fbadges%2Funique-pulls.json)

</div>

---

## 👀 Preview

**The band above the prompt input**, while a prompt runs:

<img src=".github/screenshots/band.png" alt="The band above the prompt input: the main model Opus 5.5 with subagent chips for Haiku 5.5 and Sonnet 5.5, 596k tokens, 9k out, 1m 12s, about $0.61, and the Usage button" width="100%">

**The Usage pane** beside the conversation, in light and dark mode:

<table>
<tr>
<td width="50%"><img src=".github/screenshots/pane.png" alt="The Usage pane in light mode: this session's card with the context ring, reload countdown and cost; the prompt in progress with each model's share; its subagents; every session with a five-hour activity strip; today's spend by the hour; the 5-hour and 7-day limits with their burn rate and what is left; and the costliest prompts across sessions"></td>
<td width="50%"><img src=".github/screenshots/pane-dark.png" alt="The same Usage pane in dark mode"></td>
</tr>
</table>

**In the terminal**, the bar above the prompt unfolds the same report, drawn in characters:

<img src=".github/screenshots/terminal.png" alt="The terminal report: this session's reload countdown and context gauge; every session with an activity strip and its cost; today by the hour; each limit with a gauge, a sparkline of its window and the pace carried on, and what is used, the pace and what is left; this prompt with each model's share and its subagents as a tree; and the costliest prompts across sessions" width="100%">

<sub>Drawn from made-up demo data.</sub>

## ⚡ Install

On each device, in any shell:

```bash
gh api repos/jamesnguyen1309/claude-usage/contents/install.sh -H "Accept: application/vnd.github.raw" | bash
```

Then start a new Claude Code session: in the desktop app the Usage pane opens on its own; in the terminal the figures sit in a framed bar above the prompt, and its **Usage** button (or `/usage-panel`) unfolds the full report inside it.

<details>
<summary>Other ways to install</summary>

**Two commands, no script:**

```bash
claude plugin marketplace add jamesnguyen1309/claude-usage
claude plugin install usage-panel@claude-usage --scope user
```

**From inside a terminal `claude` session:**

```
/plugin install usage-panel --marketplace jamesnguyen1309/claude-usage
```

Answer `y` to add the marketplace, then pick the **user** scope.

**Only for one project:** run the script with `SCOPE=project` (shared through the project's `.claude/settings.json`) or `SCOPE=local` (just you).

</details>

## ✨ What you get

### Above the prompt input

One line for the prompt in progress (or the last one):

| | |
| --- | --- |
| **Model** | the main model as a chip, with its full id (`claude-opus-5-5`), plus a chip for each other model its subagents used |
| **Tokens** | the prompt's total across the main conversation and every subagent, and how many were output |
| **Time · cost** | how long it has run, and what it cost |
| **Cache** | once the prompt is done, how long the prompt cache stays warm (*cache warm 3m 12s*), then *cache cold*: a prompt sent while it is warm reads the conversation at a tenth of the price |
| **Usage** | a button that shows or hides the pane |

### The Usage pane

| Section | Shows |
| --- | --- |
| **This session** | a card led by the context window as a ring, the countdown to when your tokens next reload (the soonest rate-limit reset, and which window), the session cost and prompts sent, and how many prompts until auto-compact at your recent growth per prompt (*Auto-compact in ~6 prompts · +20k each*), amber when only a couple are left. Meters turn amber at 70% and red at 90%. |
| **This prompt** | its total tokens and cache hit rate, and each model that worked on it with its share of the prompt's tokens |
| **Subagents** | each subagent the prompt started, nested under the one that started it: live status, model, time, calls, tools and tokens |
| **All sessions** | every active Claude Code session on this machine, live, however many there are, the most recently active first, so you can see the others without switching to them: what each is working on now (its prompt, time, cost, tokens and running subagents), or how long it has been idle, and what it cost. Under each, a strip of its prompts over the last five hours on one shared time axis: which sessions worked when, and where they overlapped (darker for costlier prompts; the one in progress pulses). A session **waiting on your answer** (a permission prompt, a question or a plan to approve) moves to the top, lit in amber with what it is asking and for how long, and the heading counts it (*All sessions · 1 needs you*). Sessions sit in a list parted by thin rules; in the desktop app, **click another session's title** to switch the app to it. |
| **Today** | what every session spent today, its tokens, prompts and sessions, and a bar per hour of the spend |
| **Burn rate** | the **5-hour and 7-day limits**, side by side when the pane is wide. Each has a ring of how much is used, ghosted on to where the pace leads, and when it reloads; its pace (% per hour or per day) and where it ends: *Hits 100% at 14:52, 1h 22m before it reloads* in red, or *On pace for 81% when it reloads*; a chart of the window so far, solid, with the pace carried on, dashed; and, across every session, what was **used** in the window, the **spend pace** and where it leads by the reload, and what is **left** (*≈$15.00 · 1.8M tok · ~30 prompts · 1% ≈ $0.20*) |
| **Costliest prompts** | the five most expensive prompts of the past 7 days across every session, each with the session it came from (yours marked *this session*) |

### Warnings

| When | You see |
| --- | --- |
| A rate-limit window's pace means it runs out before it reloads | a toast, even with the pane closed: *5-hour limit: on pace to hit 100% at 14:52, 20m before it reloads*. Once per window, whichever session notices first. |
| Another session starts waiting on your answer | a toast in every other session: *“Deploy staging” needs your answer: permission to use Bash*, once per wait, and its row turns amber |
| A prompt had to write the whole conversation to the cache again | an amber line on its card saying why and what it cost: *Cache rewritten after 12m 04s idle (the cache lasts 5m): 180k tokens, ≈$0.40 of this prompt* |
| Only a couple of prompts are left before auto-compact | the forecast turns amber |

While Claude works, a little animated Claude (the orange pixel crab, stepping and waving) marks what is running: the prompt card, each subagent and the band. The desktop app draws cards, rings and charts; a terminal gets the same figures drawn in characters: section rules with their totals, gauges, share bars for each model, a tree of subagents, each session's activity strip, the day by the hour and each limit's window as a sparkline with its pace carried on to the reload. There the account-wide sections come right after this session's figures, since the bar shows its first rows and scrolls the rest. `/usage-panel` shows or hides the pane.

## 🔄 Update · remove

```bash
# after a new version is pushed (the install script does this too)
claude plugin marketplace update claude-usage && claude plugin update usage-panel@claude-usage

# remove
claude plugin uninstall usage-panel@claude-usage
```

Start a new session afterwards for the change to load.

Installed before the GitHub account was renamed? `claude plugin marketplace update` will show it cloning from `jamesbrad1309/claude-usage`. That still works through GitHub's redirect, but to point it at the current name, add the marketplace again (this resets the mod's saved burn-rate readings and learned cache lifetime):

```bash
claude plugin marketplace remove claude-usage && claude plugin marketplace add jamesnguyen1309/claude-usage && claude plugin install usage-panel@claude-usage --scope user
```

## 📐 How the figures are counted

- **Tokens** come from each model call's usage as the API reports it, main conversation and subagents together. Cache reads usually dominate: each call re-reads the conversation from cache, at a fraction of the price of fresh input.
- **Cost** is Claude Code's own ledger, the one `/cost` totals. A prompt's cost is how much the session's total grew while it ran, subagents included; subagents show tokens, not dollars.
- **The cache's lifetime** isn't reported by Claude Code, so the mod learns it: 5 minutes to begin with, an hour once a prompt reads the cache after more than 5 idle minutes (and 5 again if one then finds it gone). It is kept across sessions.
- **A cache rewrite's cost** is its share of the prompt's cost, with each kind of token weighed by its price relative to fresh input (output 5×, cache read 0.1×, cache write 1.25× or 2× for the hour-long cache). Subagents on cheaper models make it a slight overestimate.
- **Prompts until auto-compact** compares the context with the point where it compacts, the window less the compaction buffer as `/context` shows them, at the average growth over your last few prompts.
- **Burn-rate readings** are kept across sessions, since the limits are your account's; readings older than 8 days are dropped. A pace is forecast once it spans 10 minutes for the 5-hour limit and 3 hours for the 7-day one, whose points can tick in minutes then sit for hours.
- **Per session:** This session, This prompt and Subagents show only this session's prompts, and it keeps its latest 50. *Prompts sent* also counts the ones sent before the mod loaded, once the conversation has drawn them.
- **All sessions:** each session posts what it is doing to a ledger kept by Claude Code's mod store (on this machine, like the burn-rate readings): every 3 seconds while a prompt runs, every 30 seconds otherwise, plus its finished prompts for the past 8 days. The list shows the active ones: working, waiting on you, or idle but active in the last 30 minutes (when its transcript last had a message, so a restart does not count), sorted by last activity with any waiting on you on top. A session done for longer, one that exits, or one that has not posted for 2 minutes (a terminal tab or window shut without exiting) drops out of the list; its prompts still count in the totals. A background subagent's run is filed under the prompt that started it, and the turn its hand-back starts is listed as *Subagent hand-back*. Sessions that started before this version, and Claude use outside Claude Code (claude.ai, the API), are not in the ledger.
- **Waiting on your answer** is a question tool (AskUserQuestion, ExitPlanMode) while it runs, or a permission check that asks a person, until its tool call ends. A permission ask counts after 4 seconds, since in auto mode the classifier answers most asks sooner.
- **Session names** are their titles as the desktop app's sidebar shows them: each session reads the latest title, and when it last had a message, from the end of its own transcript (at most every 30 seconds) and shares it with the others. One without a title yet (a terminal session, say) is named by its first prompt.
- **Clicking a title** runs the system's opener (`open` on macOS) with the desktop app's own resume link for that session, which switches the app to it. The pane can't follow a `claude:` link itself, so the title is a link the mod answers; a terminal session lives in its own window, so only sessions the desktop app holds get a clickable title.
- **What is left of a limit** is estimated from how far the limit moved since its first reading in the window against what every session used meanwhile: one point's worth of dollars and tokens, times the points left. It needs the limit to move 2 points first. Use outside these sessions counts against the limit but not in the ledger, so the estimate errs low then.
- **Nothing leaves your machine:** the mod reads Claude Code's own figures and keeps what it learns (burn-rate readings, the cache lifetime, the sessions ledger) in Claude Code's mod store on this machine. It reads one file, the end of its own session's transcript, for the title the sidebar shows; it writes no files, and runs a program only when you click a session's title.

## 🛠 Develop

```bash
claude plugin validate .   # manifest, marketplace and hooks module
claude plugin test .       # behaviour tests, terminal and desktop
claude --plugin-dir .      # run a session with this working copy
```

| File | Role |
| --- | --- |
| `hooks/register.tsx` | the hooks: bookkeeping, the pane, the band, the terminal views |
| `hooks/draw.ts` | the desktop drawings (SVG) |
| `hooks/burn.ts` | the burn rate and its forecast |
| `hooks/cache.ts` | the cache countdown and rewrites, and the auto-compact forecast |
| `hooks/global.ts` | the all-sessions ledger: each session's entry, the totals, and each limit's estimate |
| `hooks/text.ts` | the terminal's drawings in characters: rules, gauges, sparklines, activity strips |
| `types/index.d.ts` | the state contract |
| `tests/usage-panel.test.ts` | behaviour tests |
| `install.sh` | installs or updates the mod on a device |
| `.claude-plugin/` | the mod's manifest and the marketplace that lists it |

To release: bump `version` in `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json` and the README's version badge, push, then update on each device. Installed copies only update when the version changes.
