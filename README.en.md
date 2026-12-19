# dsh-goal-contract

[中文](README.md) | **English**

Current version: 0.5.5

**While you are away, the AI's goal keeps moving forward — under control.**

Set a goal contract for a session — **milestones are the parents, acceptance items are the children** (every acceptance item carries its own judgement: a machine check, a model review, or a decision from you) — write every change into an append-only ledger, use deterministic rules to spot drift (edited a path you forbade, ran a command you forbade, changed the goal without a reason, no progress for a long time), and stop the AI when it goes in circles, the same tool keeps reporting the same error, it repeats itself, or gets stuck.

★ Since 0.5.0 the plugin gives the AI **4 tools and 14 actions** (`goal_lifecycle` / `goal_milestone` / `goal_note` / `goal_ask`). The old set of tools is gone; existing contracts **migrate automatically** — nothing to fix by hand.

> ⚠ This plugin is an **interrogator + bookkeeper**, not a security boundary.
> The model can only propose; the contract and its amendments are decided by you.

## What it can do for you

### 1. Your goal can't be quietly changed while you're away

Only you can change the goal — the model can only propose. When it says "I want to change the goal to X", that has to land first as a proposal with a reason, written into the contract and the ledger, so you can see it and reject it.

The "paths you must not touch" and "commands you must not run" you wrote into the contract: the call that steps outside them is refused on the spot, and you get back one line saying which boundary was crossed and what to do next.

Deleting an acceptance item, rewriting a milestone, rewriting the goal statement — all of those count as "downgrades". Without your explicit permission, every one of them is refused.

### 2. Progress is computed, not self-reported

The progress on the panel comes from the milestones ticked off one by one in the ledger, not from the model's self-report.

Marking something done requires a **command you can re-run** (or a file location you can check); only exit code 0 counts. Evidence that doesn't meet the bar is refused.

"Done N/M" and the percentage are reduced from the ledger and match what the panel shows; they survive a page refresh and a DSH restart.

### 3. It stops the AI before it goes in circles

The same tool reporting the same error again and again, the same call swinging back and forth, long repeated output — all three stuck signals are cut off on the spot: the first two **refuse that one call outright**, the third **stops the round**.

Loops and the same tool reporting the same error are **hard blocks**: they really stop you — you can't get through without changing the approach (one block resets the counter; it is not a permanent ban). The detector counts only **real execution failures the host explicitly reports**, and accumulates them as "within one session, the same tool reporting **the same normalized error** consecutively": different timestamps, temp paths, durations or request numbers still count as the same error; once the count reaches the threshold (default **6**, adjustable from **3 to 10** on the settings page), the next call to that tool is blocked and the round is stopped. A different error breaks the chain and starts again at 1; one success resets the count; an unknown failure with no error text neither continues the chain nor accumulates; different tools are counted separately; rejected or blocked receipts are not failures and never feed the streak. **A non-zero command exit code is only a command result, not a tool failure**: when the host reports `isError: false` (even if the output contains `[exit code: 1]`) the call is not a failure, does not count as idling, and still counts as progress; only `isError: true` (or a non-empty, meaningful legacy `error` field) is a real failure. The block reason states "the same tool reported the same error N times in a row", and the anomaly notice carries the same meaning with the real count and the tool name (「同一个工具连续报同一个错被拦截：连续 N 次（工具「…」）」), where N is the real consecutive count. The row's switch, default threshold and allowed range on the settings page are unchanged; turning it off stops blocking on tool failures.

Several rounds on the same problem with no progress: it stops and reports the way you configured, or researches first and then reports. Running out of rounds is only a **soft hint** — one reminder, no block.

There is one more gate, and it watches something different from tool calls: an **idle guard** that asks "does this goal still have work you can do yourself?". It judges idleness from **three deterministic checks** — waiting (a subagent is still running), terminal (everything is done — that is wrapping up, not idleness), and a multi-window burn rate (too many rounds with no progress). It also watches the **message lifecycle**: if your message was not handled this round, you get one reminder. When the guard judges "idle" it **parks the goal** until you come back, instead of burning tokens for nothing.

★ The guard is now **three deterministic checks** (cheapest first, the first hit wins, **no model, no guessing**): ① **waiting exemption** (only the host's own "a subagent is still running" signal), ② **terminal exemption** (every milestone is done and there is no work the agent can do itself — that is "wrapping up", **not** idleness), ③ **multi-window burn rate** (the long window of 8 sub-rounds is full, the share of no-progress rounds is over 0.6 **and** the most recent round still shows no progress; hysteresis recovery at 0.3). The old hard-coded **evidence-based repetition layer** (same action → same observation 4 times / same action → same error 3 times / 3 rounds of talking to yourself / 6 switches between two actions) is **deleted**, so idleness no longer lets hard-coded repetition thresholds decide in place of the settings page. On top of that there is a **message lifecycle** check: if the user's message was **not handled** this round (not answered, no successful tool, no question asked), one reminder is produced.

★ **A running subagent means the main session is waiting — no hint and no idleness verdict**: only the tree-root main session adopts this source; as long as a subagent under it is still running, the session stays in waiting (no time window and no waiting budget) with action `continue` — no hint, no escalation and no stopping the goal. This waiting state covers **both paths**: a normal turn end (the host sent the turn-ending event) and the interrupted turn backfilled when the next user message arrives. Both paths use the **same source, the same read rules and the same timeout**; the running-subagent count is read lazily only when a backfill will actually happen, so an ordinary `agent/pre-step` with nothing to backfill makes no extra query. If the read cannot be obtained, times out or throws, it stays fail-open and never fakes waiting; when the running count really is 0, the later checks decide as usual. Waiting only keeps the idle verdict from false alarms — other legitimate reminders for the same backfilled turn, such as the unhandled-message reminder, are still delivered.

★ Tool failures and the **"hard interrupt" detectors** still use the **same failure definition**: a command's non-zero exit code is only a command result; when the host reports `isError:false` (even if the output contains `[exit code: 1]`) the call is not a failure, does not count as idling, and still counts as progress; only a real failure explicitly reported by the host counts. The idle cleanup does not affect the first three hard-interrupt items — same tool reporting the same error, loop detection, repeated text — they still work independently and still follow their own thresholds on the settings page (consecutive same-tool errors count only real host-reported failures; repeated calls with the same arguments and the same result are still blocked by loop detection, default threshold 3).

★ **Rhythm**: with the default level "hint on rounds 3/4, block on round 5", the 1st–2nd consecutive idle rounds give no hint, the 3rd gives hint ①, the 4th gives hint ②, and only the 5th parks the goal; the "hint on rounds 4/5, block on round 6" level gives no hint on the first 3 rounds, hints on the 4th/5th and stops on the 6th. The level's `detectFrom` now really takes effect: the first hint is given only when the consecutive idle count reaches that level's start, hints are used up one per round, and the stop happens on the round after the hints are used up; after a block it can block **at most once every 8 rounds**. The level is configurable on the panel's "Settings" page (see "The 'Idle intercept' row on the panel" at the end of the "Configuration options" section).

★ The old fixed-prompt bypass inside the idle guard is **deleted**; the "pending user decision reminder" now lives in its own injection class (`goal-ask-followup`, see the injection-policy section) and is no longer delivered through the idle guard.

★ One more: the **waiting state has exactly one source — the host's live sub-agent running status**. While **sub-agents are still running** the guard stays in the **waiting** state — it never judges idle, never hints and never blocks (you dispatched work, the members are on it, so the guard keeps quiet until you are back). With no sub-agent running (including when the status cannot be read or errors out) it goes back to the normal judgement in the same round — no time window and no waiting budget. ★ This applies to the **main session only** — a team member's own session still judges idle as usual and is never suppressed by a sibling's running state.

### 4. You won't come back to "an idea nobody wrote down"

Every word you say gets filed: what fits an acceptance item gets attached to it, what doesn't becomes an **outstanding item** (a single note record carrying **cues**: keywords / paths / milestones / a due time), and **your exact words are always kept** — never rewritten into the model's own paraphrase.

Promises the model makes land as the same kind of note record — there is no longer a parallel set of "debt" books. What makes a note come back is **recall by cue**, not a reminder every turn: only when the current work touches the same cue does the plugin bring that note up — at most 3 notes at a time, 80 characters each; a note is mentioned once per turn and stops being mentioned after the 4th time in a session. **With no cue hit, nothing is injected at all.**

Notes left open in a long task stay on the panel; when you want to wrap up, open notes block it and you get an itemized list of what is still open — or you say "close it as is" and they are kept as carryover entries in the ledger, nothing is lost (no disk documents are written).

### 5. Every step is visible on the panel

In the "Goal Contract" tab on the right of the session, the top bar keeps only one button, **"Settings"** (the one-line goal, run state and progress stay as before).

Below it **two cards sit side by side** (on narrow screens CSS auto-fit collapses them into one column): **Goal Milestone Details** (milestones as parents, acceptance items as children, each tickable; the "Change Log" entry sits on the right of its card title) and **Outstanding Items** (debts + notes; the "Recall Log" entry sits on the right of its card title).

Both entries open as **overlays**: **Change Log** (what changed, why, what it became; at the top of the overlay are the three filters "All / Root agent only / Sub-agents only", plus the truncation notice and "Load all" when the records were truncated) and **Recall Log** (which note was recalled, when, and by which cue).

Outstanding items are shown from the reduced list the server computes from the full ledger: one note takes exactly one row no matter how many times it was recalled, and verification scripts in the system temp directory are not outstanding items (see "Outstanding items and recall" below).

## Installation

**From the plugin marketplace (recommended)**: search for `dsh-goal-contract` in the DSH marketplace, install, then restart DSH.

**From the command line** (replace `<profile>` with your own profile name; the desktop and web builds are the same):

```bash
dsh plugin --profile <profile> add dsh-goal-contract
```

Restart DSH after installing and it takes effect. The plugin has zero third-party dependencies; it only borrows DSH's own general services.

**Local development** (source edits take effect immediately; install it as a symlink):

```bash
dsh plugin --profile <profile> add link:./plugins/dsh-goal-contract
```

### What you have to change in another environment

**Nothing.** Every capability runs on its defaults and depends on no local path, user name, profile name or particular host shape:

- State lives in the **plugin's own state directory** (provided by the host, `<stateDir>`); the docs never hard-code an absolute path;
- The panel uses the **relative** path `api/dsh-goal-contract/state` (no leading slash) — the same form on desktop and web;
- The review and extraction models are **empty by default**: with nothing configured that step is skipped (no error, no blocking); it only switches on once you configure it;
- Injection follows the v5 disposition table by default (see "Injection policy" below) and depends on no local environment variable.

**Requires DSH host 0.2.1-alpha.4 or newer** (the goal contract panel, the pending-question list, the idle guard and answer write-back need it). On earlier hosts the plugin will still try to load, but the full feature set is not guaranteed to work. The requirement is declared in `package.json` under `engines.dsh`; hosts read and enforce that field from `0.2.1-alpha.4` onward.

## Five-minute start

Four steps and you can watch it keep an eye on things for you.

**Step 1 · Declare the goal.**
Just tell the AI "turn what we're doing into a goal, with acceptance written as …" and it calls `goal_lifecycle` (`action:"declare"`) to lay down a contract.
> What you see: a "Goal Contract" tab appears on the right of the session, and the top bar shows the revision count, the engine state and the rounds run (e.g. "revision 1 · engine active · 3 rounds run").

**Step 2 · Watch progress on the panel.**
Open "Goal Contract": two cards side by side — "Goal Milestone Details" and "Outstanding Items" (the old right-hand change ledger card is gone; change records are viewed in the "Change Log" overlay).
> What you see: milestones as parents with acceptance items as children, each tickable, and the cards read "milestones N/M" and "acceptance N/M" separately.

**Step 3 · Tick one acceptance item.**
Tick it on the panel, or let the AI call `goal_milestone` (`action:"accept"`). When the acceptance item declares machine checks (`checks`), the host runs them and a pass is enough — **no separate evidence is needed**; only older items without declared checks require the re-runnable command as evidence.
> What you see: that item turns grey with a strikethrough and both progress readings go up.

**Step 4 · Read the change log.**
Click "Change Log" on the title of the "Goal Milestone Details" card.
> What you see: an overlay listing every change record with its time, revision number and source, saying why it changed and what it became; at the top are the three filters "All / Root agent only / Sub-agents only".

## How to read the panel

**Where the settings are (the easiest thing to miss — this comes first)**

There is a row of tabs at the top of the session — "Chat / Trace / Context / Crew / **Goal Contract**" — **click the rightmost one, "Goal Contract"**; on the page that opens, the **top right** has a "Settings" button. That is the settings area (three cards: "Extraction Model", "Second Review", "Round Control").

> **Prerequisite**: the "Goal Contract" tab only appears once this session **has a goal**. In a session with no goal yet, that spot shows a single "No goal yet" button — declare a goal first (step 1 above) and the tab shows up.

The panel lives in the "Goal Contract" tab on the right of the session. There is exactly one top-level tab and no sub-tabs inside it.

**Top bar** (the strip at the very top of the "Goal Contract" page): on the left the one-line goal, the run state and the progress (milestones N/M · acceptance N/M); **on the right only one button — "Settings"**.

**Two-column dashboard** (collapses into one column on narrow screens):

| Column | Title | What you see in it |
| --- | --- | --- |
| Left | Goal Milestone Details | **Milestones as parents, acceptance items as children**, each tickable; under every acceptance item a line of judgement (machine check / model review / your call + which check failed + how many attempts). The "Change Log" entry sits on its card title: it opens an overlay containing the three filters "All / Root agent only / Sub-agents only"; when records were truncated the overlay also shows the truncation notice and "Load all" |
| Middle | Outstanding Items | Debts + **notes (open)** in the same list; a note carries its cues, recall count and source; plus "Notices (reminders only, nothing to act on)". "Recall Log" sits on this card's title |

> The old right-hand "Goal and Milestone Change Ledger" card has been removed; all change records are viewed in the "Change Log" overlay.

**Acceptance items can be ticked off to close**: an item that is not fully ticked shows a grey line underneath saying how many milestones / stages are still unticked; once all of them are ticked, that line says they are all complete and the goal can be closed, and the item turns grey with a strikethrough.

**How to read the "Outstanding Items" table**:

- One row per item: debts / pending items / **notes** share the list, with a settlement checkbox first.
- Under the "item" cell there is a line of small grey text with the **cues** (keywords / paths / milestones / due time) and the **recall count**.
- Ticking = settled, and it can be undone; once settled, the item moves into the "Completed" section (collapsed by default, searchable, reopenable).
- "Waive" is a single button; clicking it opens a small box for you to write a reason (it can be left empty). Writing back only touches the debt, **not the goal contract**.
- Top right there is also "Waive all (N)", with a second confirmation.
- By default only this session's debts are listed; at the bottom there is a collapsed section "Outstanding Items from other sessions" you can expand to see what other sessions still owe.
- Source labels come in three kinds: automatically detected ones show the name of the check (e.g. "git has uncommitted changes"), ones the model records show "Recorded by me", ones the panel adds show "Added by me".
- If the write-back fails, the checkbox snaps back and the server's reason is shown right there on the row — you never get a "nothing happened" click.
- "Show original" expands the words from that round in place, without switching sessions.
- **Outstanding items are rendered from the server-side reduced list**: the server reduces the full ledger into `state.notes` (deduplicated by id, last state wins, only actionable open items); the panel renders only that list and no longer scans raw ledger events ⇒ a note recalled 31 times still takes one row (with its recall count), and an old note survives even when the ledger payload is truncated.
- **Verification scripts in the system temp directory are not outstanding items**: for `temp-artifact` notes whose paths all live under the system temp directory (`os.tmpdir()`), newly discovered ones are not recorded; legacy open ones are excluded immediately on the read side (not shown on the panel, not counted, never blocking close-out) and are automatically settled with a fixed reason recorded in the ledger. Notes you explicitly asked to record, temp docs inside the workspace, or notes that also involve a workspace path are not excluded.

**What the panel can't do**:

- It can't change the goal contract — only the model can, via `goal_lifecycle` (`action:"declare"`, the first declaration) or `goal_lifecycle` (`action:"amend"`, amendment, **which must state a reason**).
- It only sees the requester's own copy — other sessions' content never leaks into yours.

## The row above the input box

Right above the input box there is a row of the plugin's own, three segments: **sync button | progress bar | bell**.

- **Sync button** — syncs this goal to the DSH native goal; before it is synced the button reads "已创建目标，点此开启同步".
- **Progress bar** — the bar in the middle segment plus one reading, `N/M done`, same source as the "Goal Contract" panel; the sync button on the left carries a separate two-part reading, `N/M items · K/L points` (items + milestones).
- **Bell** — the entry for pending questions. Collapsed it reads "查看待你回答的模型提问（还有 N 个）"; once everything is answered it reads "待答问题（已全部回答）" — the bell stays, but no number is shown.

Clicking the bell opens a **right-side drawer**: the list of questions on the left, the current one's details on the right, the submit button at the bottom.

- The drawer's **width follows the main conversation's text width**: measured, the drawer renders 680 → 748 as the window widens, pixel-for-pixel equal to the conversation's text width.
- The drawer's **height never pushes past the visible area**: the title and the × at the top right stay visible; long content scrolls inside the drawer.
- **Submitting only touches the question you are on**: with several questions in the drawer, the one you pick is the one that gets sent, the rest stay in the bell; the sentence to the left of the submit button reads "只提交当前这一条提问，其余仍留在铃铛里".
- After the last one is submitted, the bell **returns to its collapsed state**.

That row sits **above** the host's native goal banner (the plugin row at y=708–752, the host's native goal banner at y=766–802).

The readings in this section come from `docs/measurements/2026-12-06-hosted-web-task146-batch.md` and `docs/measurements/2026-12-06-hosted-web-task149-drawer-width-height.md` (the real host was the WSL hosted web instance; the desktop DSH was not verified in that round).

## 4 tools · 14 actions

These tools are for the AI to use; you normally don't call them by hand — what you say makes it call them.

**Who owns what**: `goal_lifecycle` owns the **goal contract**, `goal_milestone` owns **milestones and acceptance items**, `goal_note` owns **outstanding items**, `goal_ask` owns **questions**. Four tools, four separate concerns — none of them reaches into another.

| Tool | Owns | Action | What it does |
| --- | --- | --- | --- |
| `goal_lifecycle` | Goal contract (5 actions) | `declare` | Lay down the contract for the first time (objective + milestones + acceptance items) |
| | | `amend` | Revise the contract (**reason required**; changing scope or acceptance needs your approval) |
| | | `complete` | **Request** close-out (open notes block it unless you pass `force`) — **it closes for real only after you confirm**, see "Closing needs your confirmation" below |
| | | `restart` | Restart a goal that was already closed, or a paused goal whose wait for your decision has been cleared (a pause still waiting for your decision is still refused) (**needs no approval from you**; every milestone you already checked stays checked) |
| | | `status` | Read-only: how far it got |
| `goal_milestone` | Milestones + acceptance items (4 actions) | `add` | Add a milestone |
| | | `accept` | Tick an acceptance item (**when `checks` are declared the host runs them, so no separate evidence is needed; `machine` passes on all checks, `model` then judges the frozen `rubric`, `human` still waits for you**; only items without checks require re-runnable evidence) |
| | | `waive` | Explicitly give up on an acceptance item (reason required) |
| | | `list` | Read-only: list milestones and acceptance items |
| `goal_note` | Outstanding items (3 actions, **no type field**) | `add` | Record an outstanding item (with cues) |
| | | `list` | Read-only: see what is still open |
| | | `settle` | Settle one |
| `goal_ask` | Questions (2 actions) | `ask` | **Ask without blocking**: hang it on the pending list and keep working |
| | | `void` | Withdraw a question that no longer needs an answer |

**4 tools / 14 actions in total** (5 + 4 + 3 + 2 = 14). One more action is a breach; these four names are the **only** tool names this plugin registers.

### Closing needs your confirmation (since 0.5.3)

**Whether a goal is done is your call** — a `complete` call from the model only *requests* closure:

- After the request the goal is **still in progress**, marked as waiting for your confirmation, and **automatic continuation pauses** (it stops spinning empty rounds and stops burning tokens); there is **no** completion record in the ledger yet.
- Once you confirm (the model hangs the confirmation card on you, and calls `complete` again after you answer), it closes for real: the state becomes complete, the native goal closes too, and the ledger writes a completion record (including when you confirmed).
- If you say it is not done yet, the goal **stays in progress**, automatic continuation resumes, and the model keeps working.

**Restarting needs no confirmation from you**: to pick up a closed goal again, the model calls `goal_lifecycle` (`action:"restart"`) and the goal goes back to in progress — that path has **no approval card and no question card**, and **not one checked milestone or acceptance item is lost** (the ledger is append-only, a restart changes no check), and the native goal is reactivated as well. A `paused` goal whose wait for your decision has been cleared (the waiting mark is gone — for example the automatic resume after a confirmation failed to write, or an ordinary pause) can also be resumed with `restart`; **a pause still waiting for your decision is still refused** (that decision has to be made first). After `restart`, both the ledger state and the phase trace go back to "in progress" (`declare` / `amend` / `restart` share the same rule: `active`).

**Amending / redeclaring voids the old goal's "awaiting your confirmation"**: when the model calls `goal_lifecycle` (`action:"amend"`) to revise the contract or `action:"declare"` to write a new goal, any earlier unanswered completion request is **superseded** (the read side records `superseded`, no longer pending). The old request no longer blocks milestone update reminders, no longer holds the auto-continue judgement at "awaiting your confirmation", and the panel no longer shows the waiting-for-your-confirmation hint; to close after that, simply call `complete` again against the new contract.

**After a confirmation or passing evidence, the goal automatically resumes "in progress"**: whenever the goal was sitting in a "waiting for your decision" pause right **before** `goal_milestone(action:"accept")` (`paused` with the waiting mark still active), **any successful accept** — `byUser:true` user confirmation, a `machine` / `model` frozen-judgement pass, or a pass through the old single / multi evidence path — appends a `restart` after ticking the item, brings the goal back to "in progress" and re-syncs the native goal (if syncing is enabled); the receipt states "目标已恢复为『进行中』，继续推进（不用再手动 restart）". If the goal was already `active` before accept, no `restart` is appended. If the automatic resume cannot be written to the ledger, the accept still stands and the receipt says plainly that `goal_lifecycle(action:"restart")` can be called manually.

**No closing request while acceptance is unfinished**: when the model calls `goal_lifecycle` (`action:"complete"`), the closing gate uses the **same yardstick** as the milestone reminder / list to check every unchecked milestone / acceptance item — **standalone milestones without sub-acceptance items count too**, and **legacy plain-text acceptance items (such as `acceptance:['跑通测试']`) land as standalone milestones and are bound by the same gate** (the old "legacy acceptance items do not block closing" exemption is gone, and **old sessions are equally affected**); checked / waived / closed ones do not. If anything is still unchecked the completion is refused (nothing is written to the ledger), the missing milestones are listed one by one, a `complete-blocked` record is left for the panel, and the model is told to finish with `goal_milestone(action:"accept")` item by item (with `milestoneId`). `goal_milestone(action:"waive")` (user approval required) **only applies to milestones with sub-acceptance items**; **standalone milestones without sub-acceptance items (including legacy plain-text acceptance items) cannot be waived** — if the work truly will not be done, leave it, or record an unfinished note with `goal_note(action:"add")` explaining why; when both kinds are pending, the hint states both by kind. The v5 path with sub-acceptance items is unchanged.

**Expired debts are auto-settled after acceptance passes**: when a milestone later really passes acceptance (all four success exits count: single evidence, multiple evidence, `byUser:true`, frozen criteria), the plugin uses the same identity key as when the debt was filed to auto-settle the **same-identity** expired `owed` debts of two kinds — `reviewer-down:` left by a reviewer that did not review, and `milestone-lock:` left by repeated failed evidence attempts. They are settled as `done` with a trace (reason: 「该里程碑后来验收通过，过期欠账自动结清」), the history is kept. Before acceptance passes they stay open and keep blocking close-out; debts of other types / identities are untouched, and you can still settle manually.

> ⚠ The exceptions: **closing** a goal needs your confirmation, and so do **changing scope / acceptance / waiving acceptance** (unchanged rule); **adding a milestone** still needs nothing from you.

**A few details worth knowing** (so you are not puzzled when you audit the ledger later):

- **When the channel is unavailable, the goal waits for you (fail-closed)**: in the rare case where the host has no completion-confirmation channel wired up (or asking fails), closing does **not** fall through to an outright close — it is treated the same as "you have not answered yet": only a completion request is recorded, the goal stays in progress, automatic continuation pauses, no completion record is written and the native goal is not closed, and the receipt says plainly that the channel is unavailable. Once the channel works and you give the go-ahead, calling `complete` again closes the goal for real (the completion record carries the `userApproved` credential).
- **Across a restart: chat answers are cleared, card answers persist**:
  - A confirmation or a "not done yet" said **in chat** lives in **this process's memory** and is **cleared by a restart** ⇒ it does **not** count, you have to **say it again** (the model hangs the confirmation card again).
  - An answer you give by **clicking the card** is recorded **on disk** (with the click time) ⇒ it **survives a restart**; that timestamp is what the "the answer must be later than this request / the latest decline" check relies on (an old clicked card never closes a new goal).
- **Confirming again after a "not done yet"**: after you clicked "not done yet" or said so in chat, your **next** confirmation counts right away — click "确认收尾" on the **new confirmation card the model hangs again**, or say "完成了 / 确认收尾 / 可以收尾 / 收工吧" in chat; you do not have to repeat it twice. The model is told to hang a fresh card (copied verbatim) before asking you again. Whichever is newer wins between the card and chat (a "not done yet" said in chat after clicking the card still blocks closing).
- **Questions do not count as confirmation (same ruler for chat and card)**: questions and rhetorical questions such as "做完了吗 / 做完了没 / 做完了吧 / 可以收尾了吧" — whether said in chat or written in the confirmation card's **remark** — do **not** count as confirmation. Only an explicit go-ahead to close does.
- **A go-ahead must be the whole sentence**: "完成了" / "完成了。" / "确认收尾" / "可以收尾了" / "收尾吧" count; reporting something else such as "完成了 README", "做完了这个文件" or "完成了这个任务" (the agreement word followed by other content) does **not** count as confirmation, and the goal is not closed. **No need to repeat yourself**: such a natural affirmative with an object is treated as reporting something else — the model asks again (hangs the confirmation card again), and you just **click "确认收尾" on the card** to close (the credential time is the moment you clicked).
- **The confirmation card is recognised only when copied verbatim**: it must contain the sentence "要不要现在收尾" word for word (the receipt tells the model to copy the card and its two options exactly, and spells out the two option labels: "确认收尾" and "还没完"). A rewritten card, or your "确认" on some other approval card (for example a scope-change card asking "确认完成这次修改吗？"), does **not** count as closing confirmation — the plugin returns a diagnostic telling the model to copy the card again. When clicking a card option, either the short label or the whole card line (including the plugin's own explanation after "——") is recognised; but your own hedge typed on the card such as "确认收尾 —— 但还有活没干完" does **not** count as confirmation (whatever you write after "——" yourself still takes part in the verdict).

### What an acceptance item looks like

In the contract **milestones are the parents and acceptance items are the children**:

```
Milestone "Export entry"
  └ Acceptance "Clicking export produces a file"
      · Judgement: machine check (`node --test test/export.test.mjs` exits 0)
      · Attempts: 2 (the last failure was check c1)
```

Every acceptance item carries three things: a **claim** (one sentence saying what counts as done), **checks** (commands a machine can run) and a **judge** (`machine` check / `model` review / `human` — you). **Machine checks come first** — when `checks` exist they run first; any failing check is an outright fail with no reviewer call, and when all pass a `machine` item completes with no model review, while a `model` item goes on to the frozen `rubric` review.

**How to pick the `judge`**: use `machine` when a command or file check can verify it with a deterministic outcome (it only runs `checks`, a pass completes the item, no model is called); use `model` when evidence has to be read or a quality judgement made against the frozen `rubric` (it runs `checks` first: any failing check is an outright fail with no reviewer call; only when all pass does the reviewer judge the frozen `rubric`); use `human` only when the decision genuinely has to be yours (subjective, descriptive, a machine cannot tell) — one `accept` call puts the whole goal on hold waiting for your decision, so do not write ordinary acceptance items as `human`.

**When an item is bounced back as "waiting for your decision", the model does not just sit there**: for a `judge: "human"` acceptance bounced by `accept`, or when the model review says only a human can decide, both receipts are generated from the **same shared template**: the model is told to **immediately** hang a confirmation card for you with `goal_ask(action:"ask")` (the question carries the milestone title, the acceptance text and the reason; options 「确认通过」 / 「还没通过」) instead of asking in plain text and ending the turn. The `goal_milestone(action:"accept", milestoneId, acceptanceId, byUser:true, evidence)` locator is built from the real ids in the current contract; when the acceptance id is empty, **`acceptanceId` is omitted** (never an empty `acceptanceId:""`). When you pick 「确认通过」, the model records completion with `byUser:true` and the goal automatically resumes "in progress"; `byUser:true` is only valid **within 10 minutes** of the user having just spoken (clicking the confirmation card counts as speaking) — if it is refused for being late, the model asks again with a fresh `goal_ask`; passing `byUser:true` before you answer is refused, the model cannot tick it on your behalf.

**After you pick 「还没通过」**: a `judge: "human"` item is never judged by a machine — submitting more evidence will not make it pass automatically (it only pauses again and hangs another card). There are exactly two real exits: ① keep fixing; when the work is done, call `goal_ask(action:"ask")` again to ask you once more, and only after you click 「确认通过」 record completion with `byUser:true`, which resumes the goal; ② if the item can actually be judged by a machine or model, call `goal_lifecycle(action:"amend")` to change `judge` to `machine` (with `checks`) or `model` (with `rubric`) — changing the acceptance needs your approval (the model first hangs a `goal_ask` card stating what changes and why, and retries `amend` after your answer). For the model-review abstention path (`waitForHuman`), 「还没通过」 still allows continuing the work and submitting the item again with new evidence.

Old contracts (the flat `acceptance` string array of 0.4.0) are **migrated automatically** when read into this two-level shape; the bytes on disk are not touched.

### How "asking without blocking" works

- When the model has a question that needs your decision it **does not stop and wait**: it hangs the question on the list and goes off to do the work it can do.
- When there is nothing left it can do, it **pauses by itself** (no more burning time) and waits for you to come back.
- When you come back, the **bell in the row above the input box** lights up with a badge (one per pending question); clicking it opens a **right-side drawer**: the list of questions on the left, the current one's details on the right, every question has options and a note box, and you submit when you're done.
- After you submit, the answer **goes straight to the model and wakes it up** (the message carries the original question text, so it won't forget what it asked), and that message also shows up in the conversation.
- Pending questions are **kept forever, with no expiry** — leaving one overnight is a normal need, it won't be cleared away.

### How "asking without blocking" works

- When the model has a question that needs your decision it **does not stop and wait**: it hangs the question on the list and goes off to do the work it can do.
- When there is nothing left it can do, it **pauses by itself** (no more burning time) and waits for you to come back.
- When you come back, the **bell in the row above the input box** lights up with a badge (one per pending question); clicking it opens a **right-side drawer**: the list of questions on the left, the current one's details on the right, every question has options and a note box, and you submit when you're done.
- After you submit, the answer **goes straight to the model and wakes it up** (the message carries the original question text, so it won't forget what it asked), and that message also shows up in the conversation.
- Pending questions are **kept forever, with no expiry** — leaving one overnight is a normal need, it won't be cleared away.

## Goal contract

The contract only carries: the one-line objective (`objective`), allowed and forbidden paths/commands (`allow` / `deny`), and milestones with acceptance items (`milestones`; older readers can still read the derived `acceptance` projection).

- **Changing scope or acceptance needs your approval**: when the model wants to touch `allow` / `deny` / the acceptance commitment, it is asked to bring you in first; your own words are what counts as approval.
- **Out-of-bounds paths / commands are refused by the hard guards**: touching a `deny` path or a forbidden command gets that call refused on the spot.
- Legacy extension fields that remain in old raw ledger entries are left untouched on disk, but are no longer read, enforced or displayed, and no disk documents are written.

## Outstanding items and recall

**One note record covers it all.** What you said, what the model promised, temporary artifacts it wrote but has not cleaned up — all land as the same kind of note:

```
[ n01 ] The export needs a date range
         cues: export, date · recalled 1 time
         source: user-request
```

- **Cues**: keywords / paths / milestones / a due time (`at`). Recall means "match the current context against these cues".
- **Recall**: only when a cue is hit — at most **3 notes**, **80 characters** each; a note is mentioned once per turn and stops after the 4th mention in a session. **With no cue hit, nothing is injected at all.**
- **Recall log**: the "Recall Log" overlay on the title of the "Outstanding Items" card records which note was recalled, when, and by which cue (the ledger is the single source of truth).
- **The panel shows the server-reduced list**: the server reduces the full ledger by id into `state.notes` (only actionable open items), and the panel renders only that; one note recalled many times draws one row, and old notes survive when the ledger response is truncated.
- **Temp artifacts in the system temp directory are not outstanding items**: only `source === 'temp-artifact'` notes whose non-empty paths all live under `os.tmpdir()` are covered. New ones are not recorded; legacy open ones are excluded immediately on the read side (not shown, not counted, never blocking close-out) and are settled automatically at turn end with a fixed reason recorded in the ledger. Temp docs under the workspace `docs/`, notes you explicitly asked to record, or notes containing a workspace path are not excluded.
- **Closing gate**: `goal_lifecycle` (`action:"complete"`) is blocked while actionable notes are still open, and they are listed one by one; if you explicitly say "close it as is", use `force` and they are kept as carryover entries in the ledger, nothing is lost (no disk documents are written any more).

## Injection policy: zero per-turn injection

Since 0.5.0 the plugin **no longer pushes reminders into the conversation every turn**. Only these classes remain:

| Class | When it appears | How often |
| --- | --- | --- |
| Session status line | First turn of a session, and only when a contract already exists (≤80 chars: goal ｜ progress ｜ open notes ｜ next step) | **Once** (deduplicated on disk, so a restart does not repeat it) |
| Milestone update reminder / failed-acceptance reminder | The goal is still in progress with unchecked milestones / acceptance items; the assistant's final reply contains an explicit completion sentence sharing real content clues with an unchecked item (update reminder); or a new acceptance rejection / reviewer-down event appears (failed-acceptance reminder); after `amend` / `declare` an old "awaiting your confirmation" request is superseded and no longer blocks the reminder | Update reminder: 24 model steps + 4 turns dual cooldown — a hit during cooldown is **discarded on the spot, nothing saved as pending**; only when both cooldown conditions pass AND a new final-reply hit appears is it injected once on the immediately following model step (no backfill of old hits); failed-acceptance reminder: not held by cooldown, once on the next model step after each new failure event; neither text names any item |
| Goal-creation reminder | The main session has **no goal in progress** and it is an **even-numbered turn** (host turn number is a positive even integer: 2, 4, 6, …); it no longer looks at whether anything was done or at delivery evidence | Once on each even turn (never repeated within one turn); after a goal is completed it freezes for 2 turns (the rest of turn T plus T+1 and T+2 are silent), and from T+3 the first even turn sends the verbatim 《目标已完成·后续提醒》 (restart / add / amend) instead of telling the model to `declare` a new goal; otherwise the text says to create a goal only after an implementation plan is confirmed, while discussion / research / a small doc edit needs no goal; only a goal **in progress** (active, with no pending confirmation / decision wait) suppresses it |
| Pending user decision reminder (`goal-ask-followup`, own switch) | Main session only: the model asks the user for a decision within the last 500 Unicode code points of its final reply and has not hung the question with `goal_ask` yet, while the user has not replied (auto-run continues) | At the end of the immediately following turn (T+1) or at the 12th accumulated model step after asking, whichever comes first, inject once on the next model step; not sent if the user replied first / already hung / a pending question exists; each pending reminder is sent only once |
| Event-type keepers | Idle loop / repeated text / sub-agent interrupted / round control / pending questions — all only when they actually happen | Per event |
| Hard-signal rejection | The tool receipt carries the reason and the next steps when a call is refused | Per event |
| Closing list | One after a successful `goal_lifecycle` (`action:"complete"`) (≤300 chars: goal done + debts + open notes in one) | **Once** (cleared after reading) |
| Recall | When the context hits a note's cue (≤3 notes × ≤80 chars) | Per cue |

**Audit log**: every decision about whether to inject appends a line to `<stateDir>/injections.jsonl` (`{at, sessionId, turn, class, chars, reason, injected}`) — classes switched off also log a line with `injected: false`, so "why did it stay silent this turn" is always answerable.

**Per-class switches** cover 15 classes in total and live in `<stateDir>/injection-toggles.json`; the "Settings" page reads the same file (single source of truth) and a change takes effect on the next turn.

### Milestone update / failed-acceptance reminder (`milestone-reminder`, on by default, can be turned off in Settings)

- **The update reminder is only evaluated while the goal is in progress and has unchecked milestones / acceptance items**; checked, waived, closed items and paused / completed / awaiting-your-confirmation / waiting-for-your-decision goals are never reminded.
- **After `amend` / `declare`, an old "awaiting your confirmation" request is superseded**: the earlier pending completion request no longer counts as pending (aligned with `waitingHumanOf` treating `amend` / `declare` as no longer waiting); an amended goal can never be blocked from milestone reminders by an old request, and the waiting-for-your-confirmation hint disappears from the panel as well.
- **The only evidence is the final reply text the assistant shows the user** (reasoning, tool calls and tool outputs are not read): after splitting by Chinese / English sentence-ending punctuation and newlines, only sentences that contain an explicit completion expression (Chinese such as 已完成 / 已实现 / 已修复 / 测试通过 / **验收通过** / 已上线; English such as done / completed / finished / fixed / all tests pass / acceptance passed / acceptance checks passed / acceptance criteria met / validation passed / validated), are not questions, and contain no negative / failure / to-do / plan / future word count as completion sentences. Chinese negatives such as 「未验收通过」「验收还没通过」「验收未通过」 never match; English is matched on word boundaries case-insensitively, negatives / unfinished / plans (not passed yet / will fix next / still broken / pending) and questions ending in `?` or starting with an auxiliary / question word (Should I… / Which… / Did…) do not match; English period splitting avoids mis-splitting `v1.2` / `Node.js` / `e.g.` / `i.e.` / paths.
- **Generic words alone never match**: completion / test / pass / verify / fix / implement / merge / release / deploy are stripped out, so a completion sentence must share at least one real content clue (topic words, Latin identifiers, or Chinese bigrams after stop-word removal) with some still-unchecked item's title or acceptance claim; otherwise nothing is reminded. English stop words (the / a / an / is / are / was / were / be / and / or / to / of / in / on / for / with / by / from / that / this / it …) and generic words (all / finished / completed / ready / checks / tests / passed / done …) are stripped on word boundaries case-insensitively and never count as shared clues; the Chinese bigram algorithm is unchanged. Matching still checks every pending item; matched items only decide whether to remind (they are not persisted and do not go into the audit reason — the audit reason lists the keys of all unchecked items at that moment), with no score sorting and no item-count truncation.
- **Soft reminder (text B, verbatim)**: the code no longer asserts "what you just said is done", no longer names any milestone / acceptance item, and no longer concatenates `milestoneId` / `acceptanceId`; it only hints that some work may be done and leaves the model to check `goal_milestone(action:"list")` itself, then submit evidence with `goal_milestone(action:"accept")` if it really is done; if the reminder is wrong or the work is unfinished, ignore it. It does not list everything, never auto-ticks, never blocks a tool call or a turn, and asks for no reply:

```
【里程碑更新提醒】检测到可能有工作事项已经完成了。请你自己判断：如果确实有里程碑已经完成，就马上用 goal_milestone(action:"list") 查看未勾项，再用 goal_milestone（action:"accept"，milestoneId、证据按实际填）提交验收，让用户看到真实进度；如果还没完成，或这条提醒不对，直接忽略本条即可，不影响你继续做事。
```

- **Dual cooldown (per session, cumulative across turns, persisted)**: since the last **actual injection** at least **24 model steps** AND at least **4 turns** must have passed (for example, if the last injection was on turn t, then t+1 / t+2 / t+3 do not inject, and the earliest is t+4 with a step gap of at least 24). Nothing is cooled down when no injection has ever happened. The model-step counter is cumulative per session (persisted across restarts), not the per-turn step reset. Cooldown is only a throttle — **a hit during cooldown is discarded on the spot and nothing is saved as pending**.
- **Hits during cooldown are discarded; old hits are never backfilled**: at turn end (`agent/turn-stopping`), after reading the final reply and matching "completion sentence × real content clues of unchecked items", cooldown is checked first. If the 24 model steps and 4 turns conditions are not both satisfied, the hit is **discarded on the spot** — no pending mark, no scheduled retry, no candidate kept; that step injects nothing and writes no audit line of this class. Once both cooldown conditions pass, only a **new** final-reply hit is eligible for injection on the immediately following model step (that step still re-checks the goal is active, still has unchecked items, is not waiting for a decision / confirmation, and the switch is on); with no new hit nothing is ever sent — reaching the due point does not backfill an old hit. Turning the switch off neither updates the cooldown nor creates a backfill queue; only an actual injection updates `lastInjectedStep / lastInjectedTurn / lastInjectedAt`. State lives in `<stateDir>/milestone-reminder.json` (version v2: `stepSeq / lastInjectedStep / lastInjectedTurn / lastInjectedAt / pendingFailedReminder / acceptanceFailedWatermark`); **there is no `pendingReminder` field any more** — old v1 / v2 files that still carry it are ignored and dropped on read and never restore a pending hit; an old v1 state file is readable directly with the remaining new fields defaulting to "no pending failed reminder, watermark uninitialised (-1)".
- **One-shot failed-acceptance reminder (shares the same switch and class)**: only after a **new** acceptance rejection or acceptance-related "not reviewed" event appears in a turn, it reminds once — a new `reject` ledger entry carrying an acceptance payload, or an `owe` entry with `debt.type === 'owed'` whose `check` starts with `reviewer-down:` (reviewer did not review) / `milestone-lock:` (repeated evidence attempts failed). New events are detected by a persistent watermark: the next model step injects the verbatim text below once; with no new failure event it stays silent; on first seeing an old ledger it only records the watermark and does not backfill old reminders. It is not held by the 24-step / 4-turn cooldown and does not update the update reminder's cooldown; when the switch is off it likewise writes an `injected:false` audit line and clears the pending flag. It never auto-ticks, never blocks, and adds no model call:

```
【里程碑未过提醒】你刚才的验收没有通过（被拒或未评审），那些里程碑还不算完成。请用 goal_milestone(action:"list") 看未勾项：能补证的继续补证；做不了或需要用户拍板的，就如实告诉用户还差什么，不要把没过的说成已完成。
```

- **Independent switch and audit**: the Settings page's "Interjection switches (event classes)" card has a separate row "里程碑更新提醒" (Milestone update reminder), ticked by default, whose hint reads verbatim: "里程碑可能完成、或验收被拒/未评审时，提醒你自己核对并补交验收；不会自动勾选，也不会拦你。关掉只是不再提醒。". **The update reminder and the failed-acceptance reminder share this one switch**; turning it off only stops both reminders — it does not affect the goal state, verdicts, or auto-ticking. When off and due, it still goes through the single injection exit and writes `injections.jsonl` (`class:"milestone-reminder"`, `injected:false`, `chars:0`). No audit line of this class is written when a hit is discarded during cooldown (nothing injected this step), when nothing matches, when the goal is not eligible, or when there is no new failure event.

### Goal-creation reminder (`goal-create-reminder`, on by default, can be turned off in Settings)

- **When it reminds**: only for the **main session (root)** with **no goal in progress**, on an **even-numbered turn** (the host turn number is a positive even integer: 2, 4, 6, …), once on that turn. Multiple steps inside one turn never repeat it; odd turns never inject it. **It no longer looks at whether anything was done, whether delivery evidence exists, tool-call counts or step counts.**
- **Freeze after a goal is completed (2 turns)**: let the turn in which the goal becomes `complete` be T — the rest of T's model steps do not remind, T+1 and T+2 stay silent; from T+3 the session is eligible again, but reminders still happen only on positive even turns (e.g. T=4 → turn 8; T=5 → turn 8; T=3 → turn 6). If `restart` / `goal_milestone(action:"add")` / `amend` pulls the goal back into progress, the freeze stops; completing again starts a new freeze. An old state file without a freeze start treats its first sighting of `complete` as T, so an upgrade does not disturb the user immediately.
- **What "no goal in progress" means**: the ledger has never had a goal; or the old goal is paused / complete / awaiting your confirmation / waiting for your decision (including a pause after a `human` acceptance or a model review saying only a human can decide). A goal counts as **in progress** only when it has been created, is currently `active`, is not waiting for your decision, and has no pending completion request — only then is the reminder suppressed.
- **What it says (not pushing you to create a goal)**: create a goal first only when you and the user have already confirmed an implementation plan and the work ahead is a multi-step task to be delivered and accepted; while still discussing the plan, just researching / answering a question, or doing a small job such as a simple document edit, no goal is needed (just ignore the reminder).
- **Missing turn fallback**: only a positive integer `turn` from the host counts; missing, non-integer or non-positive → no injection (it never guesses parity and no longer falls back to a real user-message id).
- **Suppressed only by a goal in progress**: before injecting, it reads the main session ledger (if the ledger read or the state judgement fails it conservatively does not inject and does not block the turn); only a **goal in progress** suppresses the reminder and writes no audit line of this class. A paused / completed / awaiting-your-confirmation / waiting-for-your-decision old goal no longer locks out the reminder — the next even turn reminds as usual. Only the main session is reminded; sub-session pre-steps are skipped entirely.
- **Reminder text (verbatim, fixed Chinese, 210 code points)**:

```
【目标创建提醒】如果你和用户已经确认了实施方案，且接下来是要落地并验收的多步任务，请先调用 goal_lifecycle({ action: "declare", objective: "这次要做成什么", milestones: [{ title: "做完能看见的结果" }] }) 建好目标、里程碑及对应验收，再动手；如果还在讨论方案、只是查资料或回答提问，或者只是简单改个文档这类小活，不用创建目标，忽略本条即可。
```

- **Completed-branch text (verbatim, replaces the creation text above)**: after the goal is complete and the freeze has ended, the first eligible even turn sends 《目标已完成·后续提醒》 instead of asking the model to `declare` a new goal:

```
【目标已完成·后续提醒】这个目标已经完成。请先看用户想做什么：如果用户要继续原来的目标，用 goal_lifecycle(action:"restart") 恢复；如果用户要给这个目标新增里程碑，用 goal_milestone(action:"add")；如果用户要改目标或验收，先用 goal_ask 跟用户确认，再用 goal_lifecycle(action:"amend") 修改。已经有目标契约时，不要再调 goal_lifecycle(action:"declare") 当作新建目标；没有要继续的事，就忽略本条。
```

- **Reminds only — never acts or blocks**: it never creates a goal automatically, never auto-declares / records a note / files a debt, and never blocks a tool call or a turn; the text only gives the criterion and leaves the decision to the model.
- **Independent switch and audit**: the Settings page's "Interjection switches (event classes)" card (插话开关（事件类）) has a separate row "目标创建提醒" (Goal-creation reminder), ticked by default; turning it off POSTs only that class (`{"toggles":{"goal-create-reminder":false}}`). The row's hint reads verbatim: "这个会话没有正在推进的目标时（目标已暂停 / 已完成 / 等你确认 / 等你拍板也算），每逢第 2、4、6…轮（双数轮）提醒你：已确认实施方案要落地才建目标，讨论方案、查资料、改文档这类小活不用建。关掉只是不再提醒；不会自动建目标，也不会拦工具。". Turning it off only stops the reminder; when off and due on an even turn, it still goes through the single injection exit and writes `injections.jsonl` (`class:"goal-create-reminder"`, `injected:false`, `chars:0`, at most one line per turn, without updating the actual-injection state); after turning it back on, the next even turn resumes the reminder. An actual injection writes `injected:true`, `chars:210` (the completed branch uses its actual text code-point count). No audit line of this class is written on odd turns, when `turn` is missing or not a positive even integer, during the freeze, when the same turn was already evaluated, when a goal is in progress, or when the ledger read fails. State lives in `<stateDir>/goal-create-reminder.json` (whitelisted keys `lastInjectedTurnKey / lastInjectedAt / lastSuppressedTurnKey / completedFreezeStartTurn / completedAt`, per main session, persisted across restarts; legacy deliverySeen / evidenceAt fields are dropped on read).
- **The old static system-prompt section is removed**: the plugin no longer registers the "Goals and milestones" static section on the host's systemPrompt service (its constants / register function / call are deleted); goal guidance is now carried by this runtime reminder, so it is not duplicated in two places. The four tool descriptions are unchanged.

### Pending user decision reminder (`goal-ask-followup`, on by default, can be turned off in Settings)

- **When it reminds**: **main session (root) only**. The model asks the user for a decision within the last 500 Unicode code points of its **final reply** (Chinese / English request, question or conditional-promise patterns such as 「请确认…」, 「你希望选 A 还是 B？」, "Let me know which option you prefer", "Please confirm whether…", "Should I …?", "Would you like me to …?", "Click Approve & Run"), has not hung the question with `goal_ask(action:"ask")` yet, auto-run continues, and the user still has not replied. Ordinary progress reports and receipts such as already confirmed / no action needed / no reply needed / for your information / FYI do not trigger it; whether the goal is active does not matter, and sub-sessions are never reminded.
- **When it is sent (whichever comes first)**: after the question, one pending reminder is recorded per session (a newer question resets the start, persisted to `<stateDir>/goal-ask-followup.json` across restarts) — ① at the end of the immediately following turn (T+1), if the user still has not replied, the next model step is due; ② or when the accumulated model steps after asking reach **12** (not reset across turns); whichever comes first injects once at the start of the following model step. Each pending reminder is sent **only once** and cleared when sent.
- **When it is not sent**: the user replied first (including card answers / auto-settle), the model already called `goal_ask(action:"ask")`, or a pending question already exists ⇒ the pending reminder is cleared and not injected. With the switch off it still writes an `injected:false / chars:0` audit line and clears the pending reminder; no retry, and turning it back on does not backfill.
- **Verbatim text (127 Unicode code points)**:

```
【待用户决定提醒】用户还没回复刚才需要他决定的事项，可能暂时不在电脑前。请用 goal_ask(action:"ask") 把刚才的问题挂起；挂起后正文不用再重复完整问题，只提示用户在输入框右上方的铃铛查看。没有其他事可做就停手等回复，别把目标标成完成。
```

- **Independent switch and audit**: the Settings page's "Interjection switches (event classes)" card has a separate row "待用户决定提醒" (Pending user decision reminder), ticked by default, whose hint reads verbatim: 「模型在最终回复里问你要不要拍板、你一直没回复时，会在自动续跑继续时提醒模型用 goal_ask 把问题挂起；挂起后只需提示你到输入框右上方铃铛查看。关掉只是不再提醒，不会自动回答你，也不拦工具。」. It does not replace the milestone / failed reminder, the pending-question companion or the idle guard; turning it off only stops this class and does not affect others. Audit goes through the single exit with `class:"goal-ask-followup"`.
- **Relation to the old idle bypass**: the old fixed-prompt bypass inside the idle guard is deleted; this class only matches final-reply keywords and is never triggered by idle counts.

### Language coverage of keyword judgements (Chinese + English)

- **These keyword judgements support Chinese and English**: milestone completion sentences / negation / questions / shared clues, the pending user decision reminder, goal completion confirmation (`completionConfirmationVerdict`), pure acknowledgements (`isPureAck`), explicit no-action declarations (`hasNoActionDeclaration`), and the quick user-dissatisfaction prefilter (`judgeUserReject`); plus the English whole-sentence boilerplate list for lazy ack reasons (`isLazyAckReason`). English is matched on word boundaries and sentence-ending punctuation, case-insensitively; mixed Chinese-English text works too, and the existing Chinese word lists and semantics are kept.
- **Honest limits**: this is not a language detector but deterministic keyword / pattern / punctuation rules; the English rules are covered by hand-built positive and negative unit tests and **there is no English online sample or measured data of the same scale as the Chinese data — no English accuracy is claimed**; full English support for promise / debt extraction (`detectPromises`) is **out of scope for this round**; LLM-based semantic steps such as the reviewer / extraction model are not keyword lists and are not covered by this statement.

## Off by default / empty by default

| Item | Default | Notes |
| --- | --- | --- |
| Second review (model) | **Off** | With no model configured the review step is skipped; nothing is blocked |
| Extraction model (routing / cards) | **Empty** | Falls back to heuristics when unset; everything still works |
| Native goal sync | **Off** | Kept inside this plugin's own panel; the host's official goal is untouched |
| Idle intercept | **On** (fail-open) | Unreadable config still counts as on; only you can turn it off |
| Detector | **the new verdicts** (the only ones) | The legacy verdicts were retired in 0.5.3 — there is no second tier to pick |
| Per-class injection switches | Per the v5 disposition table | Kept classes default to `true`; removed classes are not in the table at all |
| Milestone update reminder / failed-acceptance reminder (`milestone-reminder`, both share the same class and switch) | **On** | Can be turned off independently in the event-class switches on the Settings page; the update reminder and the one-shot failed-acceptance reminder share this one class and switch; when off it is still audited but not injected |
| Goal-creation reminder (`goal-create-reminder`) | **On** | Can be turned off independently in the event-class switches on the Settings page; when off it is still audited (`injected:false`, `chars:0`) but not injected; it never creates a goal automatically and never blocks tools |
| Pending user decision reminder (`goal-ask-followup`) | **On** | Independent of the milestone / failed reminder, the pending-question companion and the idle guard; can be turned off independently in the event-class switches on the Settings page; when off it still audits (`injected:false`, `chars:0`), clears the pending reminder and does not backfill when turned back on; it never answers the user automatically and never blocks tools |

## What you see when a check can't be ticked

When an acceptance is rejected, the panel's "what to do next" column gives every rejected acceptance item or milestone **one diagnosis line** (not just "evidence did not pass"):

| What you see | What it means |
|---|---|
| A **category badge** | which kind of rejection this is: environment failure / brittle evidence / evidence doesn't match the conclusion / standard too hard / genuinely not done / reviewer didn't review / verbatim resubmit / standard was changed / can't tell |
| **One sentence saying why**, in plain words | e.g. "the command didn't run — that's an environment problem, not unfinished work." |
| **Three next steps** | each with a **real tool name and parameter hints**: fix it / reword it / waive it / file a deviation |

- On a genuine failure **not one of the next steps contains the word "tick"** — it never nudges you to sign off on unfinished work.
- Categories and next steps come from the **same source as the server** (11 categories × 3 actions = 33 identical entries).
- At declaration time you also get a **falsifiable preflight**: a criterion that bundles several things, one written as an implementation detail, or one that cannot be proven is called out on the spot with a concrete rewrite — **advice only, it never blocks you**.

## The detector (one set of verdicts)

Settings **no longer has** the "检测器" (Detector) card — since 0.5.3 the legacy verdicts are retired, so there is no tier left to switch to:

- **one set of verdicts** (the new ones): message handling and idleness are judged by it, and it is the only source of reminders and intercepts;
- the whole legacy engine (model judging / structural judging / semantic window / code-level evidence) is **gone** — there is no entry point left that could bring it back;
- an old configuration left on your machine (the `sentinel/config.json` that still carries a `mode` field) is **migrated automatically**: the `mode` field is dropped on read and everything else is kept as-is (idempotent, never corrupts the file);
- **round control / auto-continue / idle intercept are still yours alone** to turn off — the model has no switch (that sentence is still at the bottom of the settings page).

★ The **rhythm** (how many reminders, which round intercepts) is still **your** choice: the "强制打断" group in the settings page offers four tiers, the default being "remind on rounds 3/4, intercept on round 5".

## Deviation records (the official exit when the criterion itself is wrong)

When re-supplementation hits its limit, the plugin **files a formal deviation record**:

- it is visible in the panel's "outstanding items" column: **reason + status (awaiting review / reviewed / closed) + deadline**; expanding shows the compensating evidence and the deadline, and overdue ones are flagged in red;
- it is **only a record**: it never ticks an acceptance, **never counts as done**, never consumes a re-supply attempt, and never changes your contract;
- if you later supply passing evidence, the record **closes automatically** (no open record left contradicting reality).

★ This round's measured readings and **three unproven items** (waiting layer — missing environment; the debt "don't pursue this" control — not mounted in this web layout; the first-run guide card — `seen:true`, false premise) are in [`docs/measurements/2026-12-08-sentinel-v2-final.md`](./docs/measurements/2026-12-08-sentinel-v2-final.md); **the desktop client was not tested this round** — every real-machine reading comes from the WSL-hosted web instance ⇒ **web readings do not represent the desktop**.

## Configuration options

Want to change the behavior? Start with this table — every option has a default, and you get the default if you leave it empty.

| Option | Type | Default | What it does |
|---|---|---|---|
| `maxGoalRounds` | integer | `256` | **Maximum automatic continuation rounds** when syncing to a DSH native goal (automatic continuation itself is kept: the goal stays armed and keeps running on its own) |
| `requireContract` | boolean | `false` | **No-contract hard gate** (off by default since 2026-11-11): without a goal contract, actions that change things are no longer refused. Pass `true` explicitly to restore the old behavior |
| `card.provider` | string | follows `critic.provider` | The model route (provider) used by the **auto goal card** (= route extraction); when not set separately it **follows the second-pass main model**, not SiliconFlow (see the "choosing models" section below) |
| `card.model` | string | follows `critic.model` | The model name used by the **auto goal card** (= route extraction); when not set separately it **follows the second-pass main model** (switching it to a small model is cheaper and faster) |
| `card.timeoutMs` | integer | `15000` | Timeout for the **auto goal card**'s model call (on timeout → keep the old card, don't write dirty data) |
| `card.maxOutputTokens` | integer | `300` | Max output tokens for the **auto goal card**'s model call (four fields: quote / hint / near / conf) |
| `nativeGoal` | boolean | `false` | **Sync this session's goal to the DSH native goal**: changing the goal on the board also changes the native goal, and changing the native goal also raises an inconsistency notice (off by default; `NATIVE_GOAL_DEFAULT_ENABLED = false`) |
| `critic.enabled` | boolean | `false` | Review method: `false` = code check only (default, **calls no model at all**); `true` = add the second-pass model review (semantic assertions can only rely on it). When the second pass did not review (model unavailable / timeout / the answer was not valid JSON), the second-pass card states 「最近一次没有评审」 (the most recent turn was not reviewed) and why; when the switch is off it also states that the method right now is 「只用代码核对」 (code check only) |
| `critic.provider` | string | `deepseek-account` | The provider used for the second-pass review |
| `critic.model` | string | `deepseek-flash` | The model used for the second-pass review |
| `critic.timeoutMs` | integer | `120000` | Timeout for the second-pass review (ms); a timeout is treated as "not reviewed" (the default is 120 seconds) |
| `idle.stop` | boolean | `true` | **The idle guard's stop mode**: on by default (it hints twice first and only stops if it is still idle); turning it off = hints only, the goal is not stopped |
| `stuck.threshold` | integer | `2` | How many consecutive rounds without progress on the same problem count as "stuck" (min 1, max 10) |
| `stuck.action` | one of three | `research-after` | What is forced after being stuck: `report-only` = stop and report / `research` = go research / `research-after` = research, then report |
| `shortfall.threshold` | integer | `3` | The threshold for the round-count **soft hint** (min 1, max 10): after a few bad rounds in a row you get one reminder |

★ **`stuck.*` is a hard gate, `shortfall.*` is a soft hint** — `stuck.*` / `shortfall.*` are the plugin's own config options; on the panel only the **soft-hint count** maps directly onto `shortfall.threshold`, while `stuck.threshold` / `stuck.action` no longer have any control on the panel and can only be changed through the config (what the panel changes is written into the plugin's own config file and takes priority over the options here).

How `maxGoalRounds` is interpreted:

- **Left empty** (the option isn't in the config) → use the default **256**.
- **A positive integer** (`5`, `64`, `1024`…) → use it as is.
- **`0` (or `null`)** → **no limit** on rounds (when creating/changing the native goal the field is **not passed**, and the native goals service decides for itself).
- **An invalid value** (negative, not an integer, NaN, a string that isn't a number) → **fall back to 256**, and **the plugin log states the reason for the fallback**.

How to change it: override the `config` section in the composition layer under `id: dsh-goal-contract` (whole-section replacement, no deep merge):

```yaml
- insert:
    - id: dsh-goal-contract
      name: dsh-goal-contract
      config:
        maxGoalRounds: 5     # ← for example: at most 5 automatic rounds; leave this line out and it is 256
```

It takes effect after you **restart DSH** (the config is read once at mount time).
You can check it on a real machine: after creating or changing a goal, the `maxGoalRounds` returned by the DSH native goal is the configured value.

### The "Idle intercept" row on the panel

In the "Round control" card on the "Settings" page, the "Hard interrupt" group has a **fourth row**, "Idle intercept" — same row layout as "Same tool reporting the same error" / "Loop detection" / "Repeated text", under the same master switch. Its own one-line note reads 「拦截越早越省 token 但越容易误拦，越晚越少误拦但空转多烧 token，需权衡。」 (intercepting earlier saves tokens but blocks too easily; intercepting later blocks less wrongly but idling burns more tokens — you have to weigh it).

- **Checkbox**: the idle intercept's **own switch**, on by default. **Unchecking it stops even the hints** (not just the block) — it is a separate thing from the `idle.stop` config option (that one only turns off the block and keeps the hints).
- **Dropdown on the right**: four round-based levels — "**Hint on round 3, block on round 4**", "**Hint on rounds 3/4, block on round 5**" (default), "Hint on rounds 4/5, block on round 6", "Hint every round from round 3, never block". The level changes only the **hint / block rhythm**, not the verdict (idleness only looks at the waiting / terminal exemptions + the multi-window burn rate).
- **The level's `detectFrom` now really takes effect**: the first hint is given only when the consecutive idle count reaches that level's start; then one hint per round, and the stop happens on the round after the hints are used up. Default "hint on rounds 3/4, block on round 5": 1st–2nd idle rounds continue only, 3rd gives hint ①, 4th gives hint ②, 5th stops; "hint on rounds 4/5, block on round 6": 1st–3rd continue, 4th/5th hints, 6th stops; "hint every round from round 3, never block": hints every round from the 3rd, never stops. After a block it can block at most once every 8 rounds.
- **First three hard-interrupt items stay independent**: same tool reporting the same error (default 6, adjustable 3–10), loop detection and repeated text still run independently with their own settings thresholds under the same master switch; their verdicts do not reuse idleness and are unaffected by the idle cleanup.
- **The old fixed prompt is deleted**: the idle guard no longer carries the old fixed-prompt bypass; reminding the model to hang a question for your decision is now handled by the independent "pending user decision reminder" (`goal-ask-followup`, see the injection-policy section).

### Forced interrupt: the main agent interrupted shows a red bar, a sub-agent interrupted only tells the main agent

When one of the four detectors in the "Hard interrupt" group fires (Same tool reporting the same error / Loop detection / Repeated text / Idle intercept), **who** was interrupted decides what you see in the interface:

- **The main agent is interrupted** → the **persistent red bar** appears above the input box (it does not close on its own; you press 「知道了」 (Got it) to close it). As of this release, **the idle intercept also lands in that red bar**, and the same entry appears in the panel's 「异常提醒」 (anomaly notices) group.
- **A sub-agent is interrupted** → it **does not pop up in your front end**; the main agent is told to deal with it, and on its next turn it receives which sub-agent was interrupted and why. Nothing extra appears in your interface.
- **When the idle intercept itself is switched off** → the top of the round-control card states 「空转拦截当前是关的」 (the idle intercept is currently off); the master switch's checkbox also says 「总闸：关掉后下面四项全部不生效」 (master switch: turning it off makes all four items below inactive).

## If you want to switch models: measured reference

The places in this plugin that use a model fall into **two groups**. They are **two different things** and their requirements on the model are completely different — do not mix the two sets of requirements up.

- **Extraction model** — the standalone "Extraction Model" card on the panel (config key `routeExtract`, falling back to `card.*`). It does **structured extraction**: mapping what you said onto an acceptance item, turning judgements like "is this round idle?" into signals the code can use directly. **The model only extracts; the routing and the verdicts live in code.**
- **Second-pass model** — config keys `critic.*`. It does **semantic review and rewriting**: read a piece of something (one piece of evidence, one soft signal, one out-of-scope classification, one sentence plus its surrounding context), decide whether it actually holds, or rewrite it into a different sentence.

The two groups' **config keys, panel location and default models never overwrite each other**: the extraction group's fallback order is "its own value → the second pass's main model → `card.*` → the built-in default", while the second-pass group always uses `critic.*`.

### 1. The extraction model (`routeExtract` / `card.*`)

**0.5.0 and later: goal attribution is rule-first (no model call by default).** Explicit naming, the item just accepted, keyword hits and path overlap are scored by weight; when it cannot decide, the sentence goes to a queue and the original text is kept. Set `card.mode` to `model` to switch back to the per-turn model call (kept for comparison).

**What it does**: turn natural language into **a structure the code can use directly**.

| Call site | What the model must output | Does the model get to decide? | On failure |
| --- | --- | --- | --- |
| **Automatic goal-card extraction** | Strict JSON: only `quote` / `hint` / `near` / `conf` are accepted | No — which acceptance item it hangs on is decided by fixed rules in code | **No card, no queue entry**; the previous card is kept |
| **"Did this answer a pending question?"** | Strict JSON: one verdict per pending question | No — code writes the settlement according to its verdict | **Nothing is withdrawn**; the model is merely prompted to withdraw it itself |
| **Round control · semantic judgement of the soft hint** | Strict JSON: one "does this count as not meeting the goal" per utterance | No — a keyword list and the model are two channels; the model only supplies the signal | Degrades to **keyword mode** |
| **Idle-sentinel verdict** | — (no model involved: the four layers are deterministic) | No | fail-open: a layer that cannot be judged lets the round through as **"not idle"** |

**What the model has to do** (these four apply to extraction only):

1. **Emit valid JSON reliably** (you can't dig fields out of prose with regex);
2. **Be able to turn thinking off** (`enable_thinking:false`) — this group **never** passes a reasoning-effort: the host's adapter layer is `enable_thinking = !!options?.reasoningEffort`, so as long as that key is present thinking is on and the latency sits right on the timeout line;
3. **Have enough parameters** (in the measurement below, every 4B call timed out);
4. **Not be a reasoning model**.

**Measured data** (the same batch of **extraction tasks**; accuracy = the share of outputs the code could use directly; the raw record is `docs/measurements/2026-11-12-model-selection-benchmark.md`):

| Model | Accuracy | Single-call latency | Notes |
| --- | --- | --- | --- |
| **Qwen3-8B** (`enable_thinking:false`) | **83%** | **827ms** | 0 failures; **the current first choice** |
| GLM-4-9B-0414 | 75% | 2011ms | Accurate but 2.4× slower |
| Qwen2.5-7B-Instruct | 75% | 4316ms | Same accuracy, 5× the latency |
| DeepSeek-R1-0528 | 58% | 12916ms | **Reasoning model: slow and inaccurate**, not suitable |
| Qwen3.5-4B | — | All calls timed out | 4B is too small, dropped outright |
| XingChen 29B | 25% | — | Output **malformed JSON**; more parameters made it worse |

**★ The key point: parameter count is not a predictor.** 8B Qwen3 (83%) beats 29B XingChen (25%) —
a bigger model doesn't mean it speaks the format you want.

**★ Model + code fallback → 92%** (higher than the single model's 83%): the part the model gets wrong
is caught by the code fallback (grounding check / missing fields / invalid JSON all degrade to "nothing extracted" — no guessing, no inventing).

**The default extraction model = it follows the second-pass main model** (a freshly installed user actually gets `deepseek-account` / `deepseek-flash`):

- **Fallback order** (`resolveRouteExtractConfig`): the extraction model's own setting → **the second-pass main model** →
  the profile's card config → the constants `siliconflow` / `Qwen/Qwen3-8B`.
  ★ That last pair is only a **last-resort fallback**: the second-pass group always has defaults, so the real code path **never reaches it**.
- **Why you should change it**: the extraction model is called **once every round** (goal-card extraction / recognising a reply in the body text / soft hints /
  idle detection all go through it). Running it on the main model = paying main-model prices, and if the main model is a reasoning model it is
  **an order of magnitude slower**.
- **What to switch to**: in the table above **Qwen3-8B has the highest accuracy (83%) and the lowest latency (827ms)**, and it isn't a reasoning model
  (so thinking can be turned off → 20× faster). It is the SiliconFlow free model DSH already has configured — no extra key needed.
- **Only two backends are kept** (these are the two options on the **"Source" row of the extraction-model card**):
  - **`dsh-builtin`** (including SiliconFlow's free models) — works out of the box;
  - **`local-model`** — custom provider / local weights (**the host must also have a credential for that provider**).
- **Where to change it**: sidebar "目标契约" (goal contract) → the "设置" (Settings) button at the top right of the dashboard → the standalone "**Extraction Model**" card (the UI labels are Chinese only: the card is titled 「抽取模型」, tagged 「独立功能」) → the "**Source**" row (「来源」).
- **Where it lands**: an **independent entry** in the plugin config (`routeExtract`), which does **not overwrite** the second-pass group
  (provider / model / fallback).
- **Old configs need no change**: an old config without this entry **automatically follows the second-pass main model**, and works just as well.
- **The second pass's own defaults are untouched**: still `deepseek-account` / `deepseek-flash`.
- **Failures are always silent**: model unavailable / timeout / invalid JSON → that round **writes no card and no queue entry**
  (the previous result is kept, and the panel keeps showing the last card) — **it never throws and never writes dirty data**.

★ **A guidance card on the first install**: as long as the extraction model has never been configured separately, a card appears **in the row above the input box**. It says that the extraction model is currently running on your main model — slow and expensive, and a small model is worth switching to — and it spells out the way to change it in three steps (click the 「目标契约」 (goal contract) tab above the conversation → click the 「设置」 (Settings) button at the top right of the panel → find the second card 「抽取模型」 (Extraction Model), pick the provider and the model, then press 「保存」 (Save) under that card). The card carries a single button, 「我知道了」 (Got it); once you press it, it does not come back. It does not take focus, does not block your input, and it **does not navigate anywhere** — the path is written on the card itself.

**JEV is not adopted**: the free channel (classifier.dev) and Laya self-hosting were both checked,
but an independent evaluation put it at **62.6% on the phishing-email task, while regex rules got 91.8%** —
**measurably worse than a small local model**, so it is not integrated. (This is another conclusion from the same extraction-selection measurement — **it says nothing about the second pass**.)

### 2. The second-pass model (`critic.*`)

**What it does**: **semantic review and rewriting**. The model has to **understand** a piece of something before it judges it, or **rewrite** a sentence as instructed.

| Call site | What the model must output | Switch |
| --- | --- | --- |
| **Second-pass review of a soft signal** | Strict JSON: `verdict` (none / soft / hard) + reason + suggestion | `critic.enabled`, **off by default** |
| **Acceptance-evidence review** (the reviewer) | Strict JSON: pass / insufficient / needs-human | `critic.enabled`, **off by default** |
| **Out-of-scope approval review** | Strict JSON: should the user be asked? | The out-of-scope call is made by a **deterministic classifier**; the second pass **has no power to let anything through** — "don't ask" just hands the decision back to the existing gate |
| **Rewriting the promise sentence into a human-readable line** (the one you see on the panel) | ★ **A sentence of Chinese prose, not JSON** | **No switch** |

★ **The promise-sentence rewrite needs "document editor" ability**: it is given the original sentence plus its
surrounding context and asked to rewrite it into a line that **makes sense even out of context** (keep the
"when" and the "what", fill in the object the original sentence left out, stay within a length limit, output
nothing but the rewritten line). **This is not a JSON task** — a model that only knows how to emit JSON
has no way of "writing that sentence".

★ **There is no end-of-round model call for plan / progress extraction any more** (that suggestion channel was removed completely); the second-pass group only handles the semantic review and promise rewrite above.

**What the model has to do** (these four apply to the second pass, and they are **not** the extraction group's requirements):

1. **Understand the semantics normally** — this is the primary requirement. The acceptance-evidence review is a
   **semantic assertion** ("does this piece of evidence actually prove this claim?"), which code cannot check; only a model can.
2. **Be able to rewrite into a natural-language sentence as instructed** — that is exactly what the promise-sentence rewrite asks for;
3. **Emit valid JSON reliably** — the three review tasks still want a JSON verdict,
   but that is an **additional** requirement, not the only one;
4. **Being slower is fine, but it must not drag the session down** — a single call that times out degrades to "not reviewed", and a failing main route falls back to the fallback route.

**This group has no model-selection measurement yet.** The only model-selection measurement in the repository
(`docs/measurements/2026-11-12-model-selection-benchmark.md`) **measured extraction tasks** —
its accuracy criterion is "valid JSON + all fields present + the grounding check passes", and the grounding check is the hard gate on the goal-card side.
**Those readings cannot be used as selection evidence for the second pass**, so this section **states no selection conclusion with any numbers in it**.
The default is the `deepseek-account` / `deepseek-flash` the host has configured; if you want to switch, pick by the four rules above —
**the first one (understanding the semantics) matters most**.

★ The second-pass card's main route and fallback route are **picked from DSH's model list**; the two-way
"Source" choice (DSH configured models / custom provider) belongs to the **extraction-model card** only.

**★ The table with readings above belongs to the extraction tasks only, not to the second pass.**

## What the second review says now: three verdicts + real rejection data

Marking a milestone done: **when the item declares machine checks (`checks`) the host runs them first and no separate evidence is needed** (`machine`: all checks passing completes it; `model`: all checks pass, then the frozen `rubric` is reviewed; `human`: still waits for your decision); only items without declared checks need evidence. **Hard evidence (a command's exit code) only proves "the command ran", not "the command that ran proves this claim"** — hence the second review. The second review now gives three verdicts:

| Verdict | When it's given | What happens next |
| --- | --- | --- |
| **pass** | The evidence directly supports this claim and is specific enough | Booked; the milestone is marked done |
| **insufficient** | The evidence could have proved it, but some observable reading is missing (add one and it can be added) | Sent back, with a prompt to use a different piece of evidence; **not locked — a new piece of evidence lets you try again** |
| **needs-human** | The evidence itself is descriptive/subjective and a machine can't tell true from false ("does the UI look good", "is the user satisfied") | **The goal stops at "waiting for your decision"**, a pause is filed, and it **stops burning tokens**; the non-escalated tier **does not use up your evidence attempts** (the escalated tier — the same check failing 2 times in a row — first records a `reject` and counts as one failed attempt); the receipt asks the model to hang a confirmation card with `goal_ask` right away |

★ **needs-human is only ever given when the second review itself judges "a machine cannot decide this"** — it is never escalated automatically from "not enough evidence several times in a row"; the latter would overturn the rule that "two failed attempts do not hard-lock; a new piece of evidence lets you try again".

★ **When something is bounced back as "waiting for your decision" it does not just sit there**: for a `judge: "human"` acceptance bounced by `accept`, or when the model review says only a human can decide, both receipts come from the **same shared template**, telling the model to **immediately** hang a confirmation card for you with `goal_ask(action:"ask")` (options 「确认通过」 / 「还没通过」; when the acceptance id is empty the receipt omits `acceptanceId` and gives only `milestoneId`). When you pick 「确认通过」, the model records completion with `byUser:true` and the goal automatically resumes "in progress"; `byUser:true` is only valid **within 10 minutes** of the user having just spoken (clicking the confirmation card counts as speaking) — if it is refused for being late, the model asks again with a fresh `goal_ask`; passing it before you answer is refused. When you pick 「还没通过」: a `judge: "human"` item is never judged by a machine, and more evidence will not make it pass automatically — the exits are to keep fixing and hang a fresh card to ask you again, or to `amend` the `judge` to `machine`+`checks` / `model`+`rubric` through the user-approval flow; the model-review abstention path can still keep fixing and submit again with new evidence.

★ **The same check failing 2 times in a row escalates automatically to "waiting for your decision" (escalated)**: that failed attempt first writes a `reject` (truthfully **one failed evidence attempt**), then a "waiting for your decision" pause. The escalated receipt is worded by the item's real `judge`: a `judge=model/machine` escalation gets "keep fixing as the user says; after fixing the failing check submit again (`checks` all passing means pass), or bring new evidence", never the human-only admonition; only a `judge=human` escalation gets the human-specific admonition and states that this attempt counted as one failed evidence attempt. Non-escalated `judge: "human"` / model-review abstention tiers still say it does **not** count as a failed evidence attempt.

★ **Reviewer not reviewed ≠ rejected**: when the reviewer is unavailable, times out, returns invalid JSON, returns an empty reply, or is cut off by the output limit, the evidence is recorded as "not reviewed" (`degraded`): **the milestone does not count as done** (no `accept` is written), an `owed` debt is still filed, and the receipt asks the model to tell you; but it **does not use up an evidence attempt** and writes no rejection fingerprint. The not-reviewed receipt says verbatim 「未评审≠被拒，不占补证次数；验收员恢复或修好后，同一份证据可以原样再交」 — the model need not find new evidence; once the reviewer recovers, resubmitting the same evidence can pass.

★ **Reviewer budget and truncation retry**: the milestone reviewer's output limit is **2048** (the soft-signal second review stays at 400 and question judging at 200); reading the stream also records the reasoning character count from `reasoning-delta` and the host finish reason (`finish.reason.kind`). When the finish reason is `max-tokens` and the text is empty or invalid, the failure reason truthfully says "output was cut off by the output limit (reasoning X chars, text Y chars)" (with "reasoning used up the budget" when the text is 0 chars) instead of misreporting "empty reply"; a normal `stop` with empty text is an empty reply, and aborted / error are reported as what they are. A **truncation-class failure** (hit the limit, JSON cut in half) makes that route's second attempt boost the budget to **4096** (capped); ordinary invalid JSON gets no boost. Each route has at most 2 attempts and main + fallback at most 4 calls in total; the 120-second overall budget and stop-at-deadline behaviour are unchanged, and a first valid answer costs only 1 call. Failure warnings and the evidence summary of the not-reviewed debt keep the key readings (route, attempt number, elapsed time, maxTokens, finish reason, reasoning chars, text chars, raw-excerpt cap); the tool receipt does not carry them.

**Real rejection data (a single scan on this machine: all 2,856 ledger shards, measured 2026-12-03)**:

> ⚠️ **These numbers come from one scan on one machine — they are not a general metric of the plugin.**
> The shard count grows with the local ledger (2,856 on 2026-12-03; 3,122 by the time the numbers were
> re-checked), and another user's install will not have 2,856 shards at all — read them as "what this
> machine looked like at that moment".

| Item | Reading |
| --- | --- |
| Total rejections | **1,462** |
| Of which "the command itself never ran (non-zero exit code)" | **1,232 (84.3%)** |
| Of which "the second review said the evidence wasn't enough" | **202 (13.8%)** |

★ **How the total is classified**: of the 1,462, **1,434 are classified (1,232 + 202)**; the remaining **28 are unclassified** (1,462 − 1,434, derived by subtraction — not a measured category). The original reading has no "other" category and no 1.9% figure.

★ **In one sentence: the large majority of the rejections are not the second review being picky — the evidence command itself was wrong / was written as a description instead of a command.**
So the thing actually worth doing next round is "catch a wrong evidence command early + tell the model how to write one properly", not adding more tiers to the second review.

### Blind test: how accurate are the three verdicts (measured 2026-12-03)

12 questions (3 pass / 6 insufficient / 3 needs-human), **the questions do not carry the standard answer**, a real model judges them blind, and code scores every one against the answer.

- Three independent models each judge all of them: **36 / 36 = 100%** (pass 9/9, insufficient 18/18, needs-human 9/9)
- Then feed the **plugin's real prompt text verbatim** to one model for the same 12 questions: **12 / 12 = 100%**, and it emitted the assertions and the verdict completely in the new format
- Total **48 / 48**

★ **How to read this number**: what it proves is "the three-verdict rule itself is judged correctly" + "a model can produce the output format the real prompt asks for".
It is **not** the online accuracy — real evidence is far messier than these 12 questions, and in real rejections most of them are the evidence command itself being wrong (see the table above).

## What it can't do (known limitations)

These are the things it can't do — better to say them up front than to find out later.

**It is not a security boundary. Three things can really stop you: loop detection, the same tool repeatedly reporting the same error, and the drift guard (forbidden paths / commands). On top of that, "stuck detection" forces the model to stop and report or go research, and the "idle guard" parks the goal until you are back; everything else is "stop for one round" or "just a reminder".**

| Mechanism | Default threshold | Hardness | What happens after it fires |
|---|---|---|---|
| Loop detection | 3 | **Truly hard** | Refuses that one call outright; changing the approach gets you through (it is not a permanent ban) |
| Stuck detection | 2 | Injects an instruction | It injects a mandatory instruction (stop and report / go research / research then report) + files a debt; it does **not** refuse tool calls |
| Same tool reporting the same error | 6 | **Truly hard** | Refuses that one call outright; changing the approach gets you through |
| Repeated text | 30 | Stops one round | Same |
| Round soft hint | 3 | **Purely soft** | Reminds only, doesn't block |
| Drift guard (forbidden paths / commands) | No threshold | Hard refusal | The call is refused outright |

- **Only tools that take a file path argument can be blocked.** Running a script on the command line that edits files gets around the lock — there is no physical enforcement layer here.
- **Members of the same session do not lock against each other.** The task graph already handles the ordering, otherwise it would deadlock itself.
- **The panel can't change the goal contract**; only the model can, via `goal_lifecycle` (`action:"declare"`) / `goal_lifecycle` (`action:"amend"`, amendments must state a reason).
- **The panel only sees the requester's own copy**; other sessions' content never leaks into yours.
- **Notes about temporary artifacts**: temp artifacts written inside the workspace still become outstanding items — they can only be settled once the file is gone (settling checks whether the path is still there); if you don't want to delete it, waive it (leaves a trace, can be undone). **Verification scripts in the system temp directory (`os.tmpdir()`) are not outstanding items**: newly discovered ones are not recorded, and legacy ones are auto-settled with a trace and excluded from open views so they never block close-out; notes you explicitly asked to record, temp docs in the workspace, or notes involving a workspace path are not excluded. The plugin **only records, it never deletes anything for you**.
- **By default, semantic judgments rely on code, not on the model.** `critic.enabled` is off by default, and acceptance is checked only by "command exit code / is that text in the file / is it in the ledger". Once you explicitly turn the second review on, it gives the three verdicts and **does affect closing**: not enough evidence (insufficient) sends it back and files one "evidence still needed"; needs your decision (needs-human) parks the goal at "waiting for your decision", and the receipt asks the model to hang a confirmation card with `goal_ask` right away. When the reviewer is unavailable, times out, returns invalid JSON, returns an empty reply, or is cut off by the output limit, the result is "not reviewed": the milestone does not count as done, an `owed` debt is still filed, and the model is asked to tell you — it is never let through; once the reviewer recovers, the same evidence can be resubmitted as-is. A reviewer that isn't sure is more dangerous than no reviewer.
- **When extraction isn't accurate, it is better to queue it than to attach it wrongly.** Your exact words are always kept, but the cost is that "Outstanding Items" may keep piling up.
- **"Show original" only expands inside the current panel**; it doesn't switch to another session.

## Measurements

Every sentence in this document that carries a number (test counts, coverage, number of measurements, percentages, real-machine readings...) can be traced back to the original record in the `docs/measurements/` directory of the **source repository**; the record template and the field requirements are in that directory's `README.md`. Treat any sentence with no matching record as unverified.

These records are **not shipped in the npm package** (if you only installed the package, that directory is not on your disk). To check them, look in the GitHub repository: <https://github.com/Eason-22/dsh-goal-contract/tree/main/docs/measurements>

## Where the full docs are

For the details: implementation notes, design decisions and the change history live in `docs/`, where `docs/implementation-notes.md` is an internal developer memo. The plugin's origins and design intent are in [`ORIGIN.md`](./ORIGIN.md), and the version changes are in [`CHANGELOG.md`](./CHANGELOG.md).

## Problems / feedback

The repository is at <https://github.com/Eason-22/dsh-goal-contract>; please open an issue for problems and suggestions: <https://github.com/Eason-22/dsh-goal-contract/issues>.
