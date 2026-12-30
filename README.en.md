# dsh-goal-contract

[中文](README.md) | **English**

Current version: 0.5.9

**While you are away, the AI's goal keeps moving forward — under control.**

Set a goal contract for a session — **milestones are the parents, acceptance items are the children** (every acceptance item carries its own judgement: a machine check, a model review, or a decision from you) — write every change into an append-only ledger, use deterministic rules to spot drift (edited a path you forbade, ran a command you forbade, changed the goal without a reason, no progress for a long time); when output repeats in bulk it truncates that output and stops the turn; going in circles, the same tool reporting the same error over and over, or several rounds without progress only produce one soft reminder — never a blocked call or a stopped turn; but when all that is left is waiting for you (a pending question is hung and this round is idle / made no progress, the pending-user-decision reminder is due and injected, or the goal is waiting for your decision) and no sub-agent is running, the end of the turn pauses the host native goal's automatic continuation and resumes it once you reply.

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

### 3. It reminds you when the AI goes in circles, and stops it when output repeats

**The only thing that truncates the output stream and ends the current turn is repeated text**: when the same output repeats consecutively up to the limit (the "Hard interrupt" row on the Settings page — default 30, choices 15 / 30 / 50 / 75 / 100; an old saved value of 50 is preserved by migration), the plugin truncates that output stream and ends the current turn; the anomaly notice records `text-repeat-interrupted` and the persistent red bar appears above the input box. Before reaching the limit it gives **one advance warning** (at limit − 5 repeats, at least 2), and at the start of the next turn after truncation it tells the model that the previous output was truncated because it repeated N times.

The reminders from the other three stuck signals **only remind — they never block a call or stop a turn**: the same tool reporting the same error, loop detection, and idleness. Each reminder is one sentence injected at the start of the next turn (「【轮次控制 · 软提示】…」); no call is refused, no turn is stopped, no round is cancelled (the idle reminder itself also only reminds; what actually pauses the native goal is the stop-wait mechanism under "Pausing the native goal when all that is left is waiting for you" below, not the reminder text):

- **Same tool reporting the same error**: counts only **real execution failures explicitly reported by the host** (`isError: true`, or a non-empty meaningful legacy `error` field), accumulated as "the same tool reporting **the same normalized error** consecutively": different timestamps, temp paths, durations or request numbers still count as the same error. Default **6**, adjustable **3–10** on the Settings page. A different error breaks the chain and starts again at 1; one success resets it; an unknown failure with no error text neither continues the chain nor accumulates; rejected receipts are not failures and never feed the streak; read-only tools are excluded. **A non-zero command exit code is only a command result, not a tool failure**: when the host reports `isError: false` (even if the output contains `[exit code: 1]`) the call is not a failure, does not count as idling, and still counts as progress. Reaching the threshold sends one reminder only and clears just that tool's consecutive count.
- **Loop detection**: the same "arguments + result" fingerprint repeats consecutively, or alternates A→B→A→B; volatile fields such as timestamps and durations in the arguments are normalized first, and a changed result counts as progress. Default **3**, adjustable **1–6**. Internal sub-calls of `cua_run_code` such as `cua.scroll` are not counted. Reaching the threshold sends one reminder only and clears only loop detection's own history window. If both toolFail and loop hit on the same call, only the toolFail reminder is sent.
- **Idle reminder** (idle sentinel): deterministic, **no model call and no guessing** — ① **waiting exemption** (a sub-agent is running under the main session ⇒ waiting, not idle; main session only — team members' own sessions are judged as usual), ② **terminal exemption** (all milestones done and no work the agent can do itself — that is wrapping up, not idleness), ③ **multi-window burn rate** (the 8 sub-round long window is full, the no-progress share is over 0.6 **and** the most recent 1 round still shows no progress; hysteresis recovery at 0.3). Within one continuous idle segment it reminds **once**; as soon as the verdict is no longer idle (recovery / waiting / terminal) it resets and a new segment gets one reminder again. **The soft reminder itself no longer blocks, no longer stops the turn, and has no rhythm tiers.** The idle soft reminder states the two exits verbatim: 「还有别的办法就换个思路，不要原样反复尝试；如果只能等用户（等拍板、等回复），别原地重试，还没挂起问题就先用 goal_ask(action:"ask") 把问题挂起，然后停手等回复，别把未完成标成完成。」 — **known boundary: plain idleness only reminds and does not pause the native goal** (when the verdict is merely idle with **no wait-for-you signal yet** it leaves the model room to try a different approach or hang the question as the reminder suggests); once the model hangs a question with `goal_ask` and the end of a following turn is idle / made no progress, the stop-wait mechanism pauses the native goal.

★ The only switches for these four soft reminders are each row's own checkbox in the "只提醒（不拦）" (Remind only — never block) group of the "轮次控制" (Round control) card; there is no card-level master switch and no per-class toggle. Turning a row off only stops that reminder text (counting continues), and its audit class is the internal `round-control`.

★ **The waiting state has exactly one source — the host's live sub-agent running status**: while **sub-agents are still running** the main session stays in the **waiting** state — it never judges idle and never hints (no time window and no waiting budget). With no sub-agent running (including when the status cannot be read or errors out) it goes back to the normal judgement in the same round. If the read fails, times out or throws, it stays fail-open and never fakes waiting. ★ This applies to the **main session only** — a team member's own session still judges idle as usual and is never suppressed by a sibling's running state. ★ While sub-agents are still running, the stop-wait mechanism does not pause the native goal either (there is other work in flight).

★ **Pausing the native goal when all that is left is waiting for you (stop-wait mechanism; never interrupts the current turn, never cancels)**:
- **Triggers (evaluated at turn end)**: ① a pending question is hung (`goal_ask(action:"ask")`, or pending questions replayed from persisted session events after a restart) **and this round is idle / made no progress**; ② the pending-user-decision reminder (`goal-ask-followup`) is due and **actually injected**; ③ the goal is at "waiting for your decision". When at the same time **no sub-agent is running** (always the real count from the shared `readRunningSubagentsForSentinel` entry) ⇒ calls the host's `goals.disarm` to pause the native goal's automatic continuation, once per waiting segment; never cancels the goal, never writes a red bar / anomaly debt, only writes a diagnostic line to `<stateDir>/idle-audit.jsonl`. **With a pending question but this round still making progress (not idle / has progress) ⇒ no pause**, keeping `goal_ask` non-blocking (the model can keep doing other work and is not mis-stopped); with a running sub-agent ⇒ no pause; **known boundary: plain idleness with none of those wait-for-you signals only reminds and does not pause the native goal** (the model hangs a question, then a following no-progress round pauses).
- **Resume (including across a DSH restart)**: at the start of the next model step, when a human reply or a card answer is detected (later than the pause time, e.g. `goal-question-reply`), `goals.resume` is called to restore automatic continuation only for a goal "this plugin paused and the host still reports as `active` + `disarmed`"; a goal the user paused / completed / cleared is left alone; the turn in which it resumes is not paused a second time immediately. With no host `get` / `resume` or a failing call it fails open and never affects the turn. The host's `activation` is process-local while the durable phase stays `active` after a restart (the host disarms it again); this plugin persists its "I paused it" marker to `<stateDir>/goal-pause.json` (cleared after resume / invalidation), so after a restart your reply still takes the same resume path.
- Of the three wait signals only ②'s reminder is controlled by the `goal-ask-followup` injection switch (when it is off the reminder is not injected, so this stop-wait pause is not scheduled either); pauses for pending questions and "waiting for your decision" are not controlled by the round-control `soft.*` switches.

★ The "pending user decision reminder" lives in its own injection class (`goal-ask-followup`, see the injection-policy section) and is no longer delivered through the idle guard; when it is due and actually injected with no sub-agent running, it triggers one stop-wait pause at the end of this turn.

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

**Host 0.4 minor compatibility (0.4.0-alpha.1)**:

- `peerDependencies["@deepseek-ai/schemastery"]` is `^3.18.4 || ^3.20.2-alpha.3` (a union of two ranges): the first leg keeps older hosts on 3.18.4 through 3.20.1 (this machine's web 3.18.5 and desktop 3.20.0 are both covered); the second leg admits the `~3.20.2-alpha.3` prerelease family required by host 0.4.0-alpha.1 (host 0.4.0-alpha.2's `~3.20.2-alpha.4` is in the same family). `engines.dsh` stays `>=0.2.1-alpha.4`, the version number is unchanged, and no dependency is added.
- The host's new session event `environment/change` is ignored safely: no throw, no advance of model step / turn / milestone reminder state, no injection audit line, no projection refresh; mixed into a normal event stream it does not affect session-log parsing or the following pre-step / turn-stopping.
- **This round does not integrate `auxiliary-model`**: no reference, no new dependency / configuration / model call; the existing extraction-model and reviewer (second-pass) wiring is untouched.
- Compatibility guards live in `test/host-0-4-compat.test.mjs`. This is an unreleased working-tree change: no version bump, no release and no push.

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

**Task-linkage badge (read-only hint)**: when the bound AgentTeams tasks are all `completed` with an empty verdict or `pass`, while the target itself is still unchecked / unwaived, the left column shows a lightweight 「已达标·待确认」 badge next to the matching acceptance item or childless standalone milestone; hovering states the task basis (which tasks are `completed` with an empty verdict or `pass`) and that nothing is auto-ticked and acceptance still follows the existing criteria. It does not change checked state, acceptance counts, progress bar or write-back; pending / blocked show no badge, and a parent milestone node that still has unchecked child acceptance items gets no full 「已达标·待确认」 badge either (only the node-scoped wording — see "Task linkage").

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
| | | `list` | Read-only: list milestones and acceptance items; a successful receipt carries the read-only task linkage `taskReadiness` ("已达标·待确认" / blocking reasons / evidence clues once bound tasks pass — see "Task linkage"; it never auto-ticks) |
| `goal_note` | Outstanding items (3 actions, **no type field**) | `add` | Record an outstanding item (with cues) |
| | | `list` | Read-only: see what is still open |
| | | `settle` | Settle one |
| `goal_ask` | Questions (2 actions) | `ask` | **Ask without blocking**: hang it on the pending list and keep working |
| | | `void` | Withdraw a question that no longer needs an answer |

**4 tools / 14 actions in total** (5 + 4 + 3 + 2 = 14). One more action is a breach; these four names are the **only** tool names this plugin registers.

**Binding guidance in successful receipts**: successful `goal_lifecycle` receipts for `declare` (including a repeat declare booked as an amendment), `amend` and `restart` carry a `bindingGuidance` field and append the same 【任务绑定引导】 paragraph at the end of `message` — telling the model to put milestone ids / acceptance keys / exact milestone titles or acceptance text into an AgentTeams task's `coverageOf`. Failed / rejected receipts do not carry it. It is guidance only: no new action or parameter, no change to acceptance rules, and never an automatic accept. These are additive output fields; the four tool descriptions and inputs are unchanged.

### Closing needs your confirmation (since 0.5.3)

**Whether a goal is done is your call** — a `complete` call from the model only *requests* closure:

- After the request the goal is **still in progress**, marked as waiting for your confirmation, and **automatic continuation pauses** (it stops spinning empty rounds and stops burning tokens); there is **no** completion record in the ledger yet.
- Once you confirm (the model hangs the confirmation card on you, and calls `complete` again after you answer), it closes for real: the state becomes complete, the native goal closes too, and the ledger writes a completion record (including when you confirmed).
- If you say it is not done yet, the goal **stays in progress**, automatic continuation resumes, and the model keeps working.

**Restarting needs no confirmation from you**: to pick up a closed goal again, the model calls `goal_lifecycle` (`action:"restart"`) and the goal goes back to in progress — that path has **no approval card and no question card**, and **not one checked milestone or acceptance item is lost** (the ledger is append-only, a restart changes no check), and the native goal is reactivated as well. A `paused` goal whose wait for your decision has been cleared (the waiting mark is gone — for example the automatic resume after a confirmation failed to write, or an ordinary pause) can also be resumed with `restart`; **a pause still waiting for your decision is still refused** (that decision has to be made first). After `restart`, both the ledger state and the phase trace go back to "in progress" (`declare` / `amend` / `restart` share the same rule: `active`).

**Amending / redeclaring voids the old goal's "awaiting your confirmation"**: when the model calls `goal_lifecycle` (`action:"amend"`) to revise the contract or `action:"declare"` to write a new goal, any earlier unanswered completion request is **superseded** (the read side records `superseded`, no longer pending). The old request no longer blocks milestone reminders, no longer holds the auto-continue judgement at "awaiting your confirmation", and the panel no longer shows the waiting-for-your-confirmation hint; to close after that, simply call `complete` again against the new contract.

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
- When the work it can do is finished (this round is idle / made no progress), as long as a pending question is hung (or the pending-user-decision reminder is due and injected, or the goal is at "waiting for your decision") and **no sub-agent is running**, the end of the turn **pauses the host native goal's automatic continuation** (no more empty rounds, without interrupting the current turn); if this round is still making progress it does not pause and keeps doing other work. Once you reply or answer the card, the next turn resumes automatic continuation (the "this plugin paused it" marker is persisted to `<stateDir>/goal-pause.json`, so a reply after a DSH restart resumes the same way).
- When you come back, the **bell in the row above the input box** lights up with a badge (one per pending question); clicking it opens a **right-side drawer**: the list of questions on the left, the current one's details on the right, every question has options and a note box, and you submit when you're done.
- After you submit, the answer **goes straight to the model and wakes it up** (the message carries the original question text, so it won't forget what it asked), and that message also shows up in the conversation.
- Pending questions are **kept forever, with no expiry** — leaving one overnight is a normal need, it won't be cleared away. The questions are recorded in persisted session events: **they survive a DSH restart**; when an old session has not been loaded by the host after a restart and live state is unavailable, the plugin replays the pending list from the persisted session events, so the bell and the state route's `pendingCount` still show the hung questions. **Only your answer or the model's explicit `goal_ask(action:"void")` settles a question out of pending**, never elapsed time or a restart; if the read fails or data is corrupt it fails open with an empty list and never throws or wedges the state route.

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

## Task linkage: AgentTeams tasks passing → "已达标·待确认" (read-only hint, never auto-ticked)

C v1 binds milestones / acceptance items to AgentTeams team tasks: when the bound tasks are all completed and passing, the panel, `goal_milestone(action:"list")` and the unchecked list of the stale fallback reminder show 「已达标·待确认」 and evidence clues. **This is only a hint that task-side evidence is ready for you to confirm and submit — not a ledger verdict**: it writes no ledger entry, never ticks a checkbox, never bypasses acceptance; acceptance still goes through `goal_milestone(action:"accept")` under the existing criteria. Since 2026-12-29 **no readiness reminder is injected into the conversation** (the old `【已达标·待确认】` notice and `buildTaskReadinessNotice` are deleted): task passing only affects the panel badge, the `list` task evidence and the `taskReadiness` data; in the stale fallback's unchecked list only ready items get the `[已达标·待确认]` mark.

### Data source and team selection (read-only)

- Reads only `<current session workspace>/.agent-teams/<teamId>/team.json` (fixed `.agent-teams` directory; no custom directory, no recursion into `archive/`, no `inbox/`, no symlinks, no file or directory writes). The workspace root comes from the current session and is never replaced by the process working directory.
- Only teams whose `captainSessionId` exactly equals the current session id are considered; among several, the largest `createdAt` wins and a tie goes to the lexicographically largest directory name. At most 200 candidate directories are scanned; a `team.json` larger than 4 MiB is skipped; bad JSON / unreadable files / candidates missing key fields are skipped — nothing throws and no ready state is ever fabricated.
- No directory / no matching captain → `no-team`; all candidates bad / invalid input → `degraded`; a valid team that binds none of the pending targets → `unbound`; a goal not in progress (not started / paused / waiting for your decision / awaiting confirmation / closed) or with no unchecked items → `inactive`. All of these degrade quietly: there is no task-side readiness mark (no badge, no task block in `list`, no ready mark in the stale fallback's list), while the stale fallback and the goal-closure confirmation reminder keep working by their own rules; nothing throws.

### How to bind: the task's `coverageOf`

- Put target references into `coverageOf: string[]` of `agent_teams_create_task` (or `update_task` of `agent_teams_edit_plan` during planning). Each entry is trimmed, then resolved in this priority order:
  1. **Acceptance key**: `milestoneId/acceptanceId`, e.g. `"m1/a1"` → binds only that acceptance leaf;
  2. **Milestone id**: e.g. `"m1"` → binds only that milestone node (even when it has child acceptance items);
  3. **Exact title / acceptance text**: equal after the same normalisation (Unicode NFC, trim, collapse internal whitespace runs to one ASCII space) against a milestone `title` or an acceptance item's `claim ?? title`; if several targets match at once it is ambiguous and **nothing is bound**;
  4. No match (for example the task also covers other user constraints) → ignored, not an error.
- **Parent nodes and child acceptance items never infect each other**: a binding to parent `m1` only affects node `m1` itself; `m1/a1` or the exact acceptance text only affects that leaf. A parent binding never makes its unchecked child acceptance items look ready, and a child binding never lights up the parent.
- Only targets that are still unchecked, unwaived and not closed, while the goal is in progress (`active` and started, not waiting for your decision / confirmation), are evaluated; references to already-handled targets are ignored without affecting other targets.
- The binding guidance is also carried in successful receipts: `goal_lifecycle` receipts for `declare` (including a repeat declare booked as an amendment), `amend` and `restart` carry `bindingGuidance` and append the same 【任务绑定引导】 paragraph at the end of `message`; failed / rejected receipts do not. No AgentTeams code or tool description needs to change.

### Readiness criteria (exact)

For each still unchecked / unwaived target, take its set of bound tasks `B`:

| Condition | Result |
| --- | --- |
| `B` is empty | Unbound: no linkage item |
| Any task has `status` `failed` or `cancelled` | That task is `blocked`; the target is **blocked** |
| Any task has `status === "completed"` but `verdict` is a non-empty string other than `"pass"` (e.g. `needs_revision` / `reject`) | That task is `blocked`; the target is **blocked** |
| Otherwise any task is not `completed` yet (`pending` / `claimed` / `in_progress` / unknown) | That task is `pending`; the target is **pending** |
| All tasks have `status === "completed"` with `verdict` empty (missing / `null` / `""` / whitespace only) or `"pass"` | All `passed`; the target is **`ready`** |

- Priority `blocked > pending > ready`; global `status`: any blocked → `blocked`; else any ready → `ready`; else any pending → `pending`; else (valid team but no binding) → `unbound`.
- A **quality task** is one whose `kind` is `requirements` / `review` / `verification`: a completed review whose `verdict` is a non-empty non-`pass` value such as `needs_revision` / `reject` blocks; a missing verdict or `pass` passes. The rule applies to **every** bound task.
- **A veto only hits the targets it is bound to**: one failing bound task keeps its own target from being ready, but m1 can still be ready while m4 is blocked by a failed task (global `status` may be `blocked` while `readyKeys` still contains m1).
- The verdict comes solely from `team.json` `status` / `verdict`: no reading of the model's tone, no new judge, no model call, no mutation of team files or the ledger.

### Where you see it

**1) `goal_milestone(action:"list")`**

- A successful receipt gains `taskReadiness`, scoped to the milestones left by this `status` / `milestoneId` filter: `status` (`ready` / `pending` / `blocked` / `unbound` / `inactive` / `no-team` / `degraded` / `unavailable`), `teamId`, `items[]`, `summary`, `readyKeys`. Each item carries `targetKey`, `kind`, `milestoneId`, `acceptanceId`, `title`, `state`, `label`, `tasks[]` (bound tasks, `outcome`, `quality`, `verdict`), `evidenceHints[]` (ready only) and `nextStep`.
- When linkage items exist, a task-linkage block is appended after the existing `message` / `nextStep`; **with no bound item the rendered output is byte-for-byte the old one** (no block, no readiness label):
  - First line: `任务联动（AgentTeams，团队 <teamId>；只读，不会自动勾选；验收仍走既有判据）：`
  - Ready line (acceptance leaf / childless standalone milestone; compact single line): `- [已达标·待确认] <targetKey> <标题> — 任务 <passed task ids> 已通过；证据线索：<path> → <pointers>；下一步：<nextStep>` (`<path>` / `<pointers>` come from `evidenceHints`, normally `.agent-teams/<teamId>/team.json` and `tasks[id=t2]、tasks[id=t4]`; the text line no longer carries the old 「（看 output / acceptanceResults / commandsRun 等实际非空字段）」 hint — field clues live in the structured `evidenceHints[].fields`, see "Evidence clues" below)
  - Parent ready line (`nodeOnly:true`, still with unchecked children; also a compact single line): `- [节点绑定已通过·子验收未勾] <targetKey> <标题> — 任务 <passed task ids> 已通过；证据线索：<path> → <pointers>；下一步：<item.nextStep>` — only the node-specific tag `[节点绑定已通过·子验收未勾]`; the line contains no full 「已达标·待确认」 / 「已达标」 / 「待确认」, no `action:"accept"` and no whole accept template; after 「下一步：」 it is verbatim the canonical `item.nextStep`: `节点 m1 的绑定任务已通过；其下验收子项仍未勾（m1/a1、m1/a3）：请先按既有判据逐条验收子项，不要直接 accept 整个里程碑节点。` (no 「（已达标·待确认）」 parenthetical)
  - Pending line: `- [待完成] <targetKey> <标题> — 任务 <id> <status>；尚未达标。`
  - Blocked line: `- [被阻止] <targetKey> <标题> — 任务 <id> <status> / verdict=<verdict or 「空」>；被阻止，未通过前不会达标。`
- In the full path, the structured JSON (`结构化（JSON）：…`) includes `taskReadiness` when linkage items are non-empty; the whole block is ≤2000 code points (including the first line and the omission footer), whole targets that do not fit are omitted and closed with `…另有 N 项用结构化 taskReadiness 查看`. Each ready target's whole line (tag, task basis, evidence clue, nextStep) is ≤300 code points; when longer, title / task ids / path / pointers are tightened step by step with ellipses and `（详见结构化 taskReadiness）` is appended at the end of the line; only when the tightest budget still does not fit is the tail of `nextStep` clipped (`…`), with the full content taken from the structured item. Only structured fields and short excerpts are rendered — no full long output, command output or credentials.
- A ready item's `nextStep` is a copyable next call: `用 goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a1", evidence:"<引用任务 t2、t4 的通过记录原文；见 .agent-teams/<teamId>/team.json>") 提交验收；仍按既有判据判定。` (a childless milestone / whole-item binding omits `acceptanceId`; ≤300 code points). Pending / blocked `nextStep` only states the reason (`尚未达标：等待绑定任务完成（…）。` / `被阻止：绑定任务未通过或已失败（…）。`), with no accept template and no full readiness label. A parent node's canonical `nextStep` is the node wording above (accept each child item under the existing criteria, never push accepting the whole parent milestone, no parenthetical note), and the list line renders it verbatim after 「下一步：」.
- **Parent/child rule**: a parent milestone node `m1` that still has unchecked acceptance children is only about **the node itself** even if its m1-level bound tasks all pass — `state` stays `ready` (the read-only data layer still reports it as ready for the panel / list and the stale fallback's list; there is no readiness reminder injection any more), but `label` is emptied, `nodeOnly:true` is set and `pendingChildKeys` lists its still unchecked / unwaived child keys; `tasks` and `evidenceHints` stay. `list` renders it as the parent line above: `- [节点绑定已通过·子验收未勾] … — 任务 <passed ids> 已通过；证据线索：…；下一步：<item.nextStep>` — **no full `[已达标·待确认]` label (nor the words 「已达标」 / 「待确认」 or a full badge), and no whole-milestone accept template**; malformed legacy shapes (missing `nodeOnly` / `pendingChildKeys`, or an old `nextStep` carrying the parenthetical note / whole accept template) are stripped or derived by the renderer to the same node wording. Only acceptance leaves or childless standalone milestones show `[已达标·待确认]` with the full accept template. `label`, `summary`, badge, list lines and `nextStep` never give a parent node the full 「已达标·待确认」 label or full badge, nor push accepting the whole parent milestone.

**2) Panel**

- The state payload and projection views carry the same `taskReadiness` (missing / malformed shapes render nothing and keep any old value; no new hooks, timers or requests).
- Only an item with `state === "ready"` and `label === "已达标·待确认"` gets a lightweight badge next to its **unchecked** acceptance leaf or childless milestone: plain text 「已达标·待确认」, `data-role="task-readiness-badge"`, `data-target-key`, `data-task-ids`; its `title` reads `任务依据：<passed task ids> 已通过（completed，verdict 为空或 pass）；不会自动勾选，仍需按既有判据验收`.
- Pending / blocked show no badge; a `nodeOnly` parent has an empty `label` and therefore gets no badge; checked / waived / non-active targets get none. The badge changes no `checked`, acceptance counts, progress bar, existing `data-role` hierarchy or `toggleAcceptance` write-back; ready is never treated as checked.

**3) Evidence clues (structured)**

- Each ready target carries `evidenceHints[]` (one per passing task, at most 20): `kind:"team-task"`, `teamId`, `path:".agent-teams/<teamId>/team.json"`, `pointer:"tasks[id=<taskId>]"`, `taskId`, `taskKind`, `subject` (≤80 code points), `status:"completed"`, `verdict` (`""` or `"pass"`), `outputExcerpt` (first ≤160 code points of the task `output` with whitespace collapsed, `""` when empty), `fields` (the subset of actually non-empty fields among `output` / `acceptanceResults` / `commandsRun` / `changedPaths`).
- For the original text, follow the `pointer` into `.agent-teams/<teamId>/team.json` at `tasks[id=…]` and read `output` / `acceptanceResults` / `commandsRun` etc.; lists only show short excerpts and pointers, never whole long outputs (the stale fallback reminder only lists unchecked keys / titles and marks ready items `[已达标·待确认]`, with no evidence pointers).
- A `goal_milestone(list)` text line gives only 「任务 <passed ids> 已通过；证据线索：<path> → <pointers>；下一步：…」 and **no longer appends the old 「（看 output / acceptanceResults / commandsRun 等实际非空字段）」 hint**; field clues are carried by the structured `taskReadiness.items[].evidenceHints[].fields` (the subset of actually non-empty fields), and `outputExcerpt` / `pointer` stay. This is a known low-risk wording narrowing: no evidence field is lost, and nothing about 「不会自动勾选」 changes.

### Safety boundary and degradation

- **No automatic ledger writes / no ticking**: the linkage path never calls `ledger.append`, never calls `goal_milestone(action:"accept")` or reuses its write path, never mutates the contract / ledger / team state, and never changes the closing gate or reviewer rules. `ready` is not accepted: the target is still an unchecked item, still counted as unchecked, in the stale fallback and in the closing gate; only the existing `goal_milestone(action:"accept", …)` under the original criteria (machine `checks` / frozen `rubric` review / your confirmation / existing evidence rules) actually ticks it.
- **No bypass, no relaxation**: no evidence-free channel is added, no judge / rubric / checks handling changes, and task completion is never treated as ledger completion.
- **Read-only + fail-open**: team file read / parse failure, missing workspace, missing callback or a throwing callback → simply no linkage hint (`no-team` / `degraded` / `unavailable`); it never throws through a tool call, never blocks any tool, never writes errors to the ledger; the stale fallback and the goal-closure confirmation reminder keep working (the stale list simply has no ready marks), and **never fall back to completion-word detection**.
- **No new tool / action / model call / polling**: still 4 tools and 14 actions; the panel badge updates with existing state fetches and refresh signals; `taskReadiness` is not part of the reminder state (within a step it is only used for the ready marks in the stale list, and is not persisted).

## Injection policy: zero per-turn injection

Since 0.5.0 the plugin **no longer pushes reminders into the conversation every turn**. Only these classes remain:

| Class | When it appears | How often |
| --- | --- | --- |
| Milestone reminders (stale fallback / goal-closure confirmation reminder / failed-acceptance reminder, one class `milestone-reminder`) | The goal is `active` and started: ① **stale fallback**: unchecked milestones / acceptance items remain, and **24 model steps AND 3 turns** have passed since first eligibility or the latest change of the unchecked list, and likewise 24 model steps AND 3 turns since the last actual injection or the last stale attempt suppressed by the switch; ② **goal-closure confirmation reminder**: at least one milestone / acceptance item exists, all are checked or waived, and the goal is not truly complete yet (it still reminds while a completion request awaits your confirmation); it fires once immediately on the next model step after everything is checked, then every 24 model steps AND 3 turns after the last actual injection or suppressed attempt, until the goal is truly marked complete; adding an incomplete item pauses it and falls back to the stale fallback, and checking everything again re-triggers it immediately; ③ **failed-acceptance reminder**: a new acceptance rejection / reviewer-down event. **A completion sentence in the assistant's final reply no longer triggers a milestone update reminder** (the old completion-sentence path is retired); **the conversation injections of the readiness reminder 【已达标·待确认】 and the ultra-short progress line 【目标进度】 are deleted** (the panel badge and the task-side evidence in `goal_milestone(action:"list")` remain) | Stale fallback: once when due, with the unchecked list (at most 5 items; ready ones marked `[已达标·待确认]`), then at least another 24 steps and 3 turns; goal-closure confirmation reminder: immediately the first time, then once every 24 steps and 3 turns, until the goal is complete; failed-acceptance reminder: once on the next model step after each new failure event, not held by any cooldown and does not update the reminder cooldown |
| Goal-creation reminder | The main session has **no goal in progress** and it is an **even-numbered turn** (host turn number is a positive even integer: 2, 4, 6, …); it no longer looks at whether anything was done or at delivery evidence | Once on each even turn (never repeated within one turn); after a goal is completed it freezes for 2 turns (the rest of turn T plus T+1 and T+2 are silent), and from T+3 the first even turn sends the verbatim 《目标已完成·后续提醒》 (restart / add / amend) instead of telling the model to `declare` a new goal; otherwise the text says to create a goal only after an implementation plan is confirmed, while discussion / research / a small doc edit needs no goal; only a goal **in progress** (active, with no pending confirmation / decision wait) suppresses it |
| Pending user decision reminder (`goal-ask-followup`, own switch) | Main session only: the model asks the user for a decision within the last 500 Unicode code points of its final reply and has not hung the question with `goal_ask` yet, while the user has not replied (auto-run continues) | At the end of the immediately following turn (T+1) or at the 12th accumulated model step after asking, whichever comes first, inject once on the next model step; not sent if the user replied first / already hung / a pending question exists; each pending reminder is sent only once; when due and actually injected with no sub-agent running, the end of that turn pauses native-goal automatic continuation once (stop-wait mechanism) |
| Round control · soft reminder (`round-control`, internal audit class) | Same tool reporting the same error / loop detection / text-repeat reminder / idle reminder / the explanation after a text-repeat truncation — all only when they actually happen; controlled by each row's own `soft.*` switch on the "轮次控制" (Round control) card | Per event: toolFail and loop send one sentence at the start of the next turn after reaching the threshold; the text-repeat advance warning is once per session; idle is once per continuous idle segment; the post-truncation explanation is once |
| Sub-agent interrupted notice (`subagent-interrupt`) | When a sub-agent is truncated for repeated text (the only thing that truncates the output stream and ends the current turn), the main agent is told at the start of its next turn: which sub-agent, why, and a summary of the text | Per event |
| Hard-signal rejection | The tool receipt carries the reason and the next steps when a call is refused | Per event |
| Closing list (`closing-list`) | One after a successful `goal_lifecycle` (`action:"complete"`) (≤300 chars: goal done + debts + open notes in one) | **Once** (cleared after reading) |
| Recall (`recall`) | When the context hits a note's cue (≤3 notes × ≤80 chars) | Per cue |

**Audit log**: every decision about whether to inject appends a line to `<stateDir>/injections.jsonl` (`{at, sessionId, turn, class, chars, reason, injected}`) — event classes switched off also log a line with `injected: false`, so "why did it stay silent this turn" is always answerable. Round-control soft reminders follow each trigger's own `soft.*` switch: when it is off the trigger is not called, nothing is injected, and no audit line of that class is written; `round-control` is an **internal audit class** and does not appear in the per-class switch table. Historical audit lines are kept read-only and are never rewritten.

**Per-class switches** keep only **six event classes** (`subagent-interrupt`, `recall`, `closing-list`, `milestone-reminder`, `goal-create-reminder`, `goal-ask-followup`) in `<stateDir>/injection-toggles.json`; the "插话开关（事件类）" (Interjection switches) card on the Settings page reads the same file (single source of truth) and a change takes effect on the next turn. The old per-class switches `round-control` / `idle-guard` / `repeat-soft` / `repeat-correction` / `detector-notice` / `unhandled-message` / `session-status-line` / `pending-question` / `task-notice` are retired — their old keys in the file are ignored on read.

### Milestone reminders: stale fallback / goal-closure confirmation reminder / failed-acceptance (`milestone-reminder`, on by default, can be turned off in Settings)

> In Settings this row keeps the old name and hint 「里程碑更新提醒」 (the UI is unchanged); it now controls the three reminder kinds below, all under the audit class `milestone-reminder`. **The conversation injections of the readiness reminder 【已达标·待确认】 and the ultra-short progress line 【目标进度】 are deleted** (together with the notice / progress-line builders that only served them and the `readyPending` / `readyNotified` / `lastProgress*` state fields): `已达标·待确认` survives only as the panel badge, the task-side evidence in `goal_milestone(action:"list")` and the `taskReadiness` data, and as the mark on ready items in the stale fallback's list. **The old "only a completion sentence in the assistant's final reply triggers it" path is also retired**: merely saying 「已完成 / 测试全绿」 in the final reply triggers no milestone reminder (no second fallback, no double send, and the old completion-sentence trigger is not restored).

- **When and eligibility**: evaluated once at the start of every model step (`agent/pre-step`), from the ledger plus the read-only `taskReadiness` (only used to mark ready items in the stale list). The two timed reminders are mutually exclusive: **stale fallback** requires a readable contract, the goal `active` and started, and unchecked milestones / acceptance items still remaining; **goal-closure confirmation reminder** requires a readable contract, the goal `active` and started, at least one milestone / acceptance item, every item checked or waived (no unchecked item), and the goal not truly complete yet. Eligibility looks only at `active` + started and the unchecked items — waiting for your decision / confirmation no longer excludes a reminder: while a completion request awaits your confirmation, an unchecked item is assessed by the stale fallback, no unchecked item is assessed by the goal-closure confirmation reminder. A truly completed (`complete`), paused or not-started goal gets neither. When neither is eligible, the step reminds nothing and clears the unchecked-list timers and the closure event state (nothing accumulates, no old reminder is backfilled after resuming). If the ledger or the contract cannot be read, the step reminds nothing, advances no state and writes no audit line of this class; the next step retries.
- **① Stale fallback (with the unchecked list)**: while the goal is `active` and started and unchecked items remain, one `【里程碑更新提醒·兜底】` (≤800 code points, wording unchanged) is injected only when two two-dimensional cooldowns both hold: (a) at least **24 model steps** AND at least **3 turns** since the unchecked list last changed (or since first eligibility the first time); (b) at least **24 model steps** AND at least **3 turns** since the last actual injection (`lastInjectedStep / lastInjectedTurn / lastInjectedAt`, shared by the stale fallback and the goal-closure confirmation reminder) or the last stale attempt suppressed by the switch (`lastStaleAttemptStep / lastStaleAttemptTurn`). The text says that for N consecutive model steps there has been no acceptance update while unchecked items remain, asks the model to check the list with `goal_milestone(action:"list")`, submit what can be submitted under the existing criteria and honestly tell the user what cannot be done; it lists unchecked items (at most 5; ready ones are marked `[已达标·待确认]`, the rest note to view with list). `accept` / waiver / added milestones / amend / declare changing the unchecked list all reset the step / turn timers to the current step and current turn; a changed unchecked-list signature (including first eligibility) resets them too. After an actual injection or a suppressed attempt the earliest next one is 24 steps and 3 turns later. It **never states any item is done and never auto-ticks**; the audit reason starts with `陈旧兜底：已连续 N 个模型步没有验收更新且仍有未勾项（未勾 <all unchecked keys>）` (with the switch off the reason ends with 「该类注入被设置页开关关掉」).
- **② Goal-closure confirmation reminder (new; verbatim, 194 Unicode code points)**: active when the goal is `active` and started, at least one milestone / acceptance item exists (a milestone with acceptance children counts its children; a childless standalone milestone counts itself as one), every item is checked or waived (no unchecked item), and the goal is not truly marked complete yet (`complete`; while a completion request awaits your confirmation, `complete-requested`, the goal stays `active` and the reminder keeps working). It fires **once immediately on the next model step** after everything is checked; afterwards, while eligible, it fires again when at least **24 model steps** AND at least **3 turns** have passed since the last actual reminder (updating `lastInjectedStep / lastInjectedTurn / lastInjectedAt`) or the last attempt suppressed by the switch (`lastClosureAttemptStep / lastClosureAttemptTurn`), until the goal is truly `complete`. Adding an incomplete milestone / acceptance item midway (or any unchecked item appearing) pauses it and clears the closure event state, falling back to the stale fallback with newly counted steps / turns; once everything is checked again it re-triggers **immediately** on the next model step as a first-of-episode event. The audit reason is `目标收尾确认提醒：全部里程碑已完成·待用户确认是否收尾`, sharing `class:"milestone-reminder"` and the same `milestone-reminder` switch. Verbatim text (five lines):

```
【目标收尾确认提醒】所有里程碑都已勾选，但目标还没有标记为完成。
请先向用户确认：这项工作是否已经全部完成？还有没有需要补充的内容，或需要新增的里程碑？
如果有新增，请用 goal_milestone(action:"add") 把新增的里程碑加进去，再继续推进；
如果用户确认已经完成，再按既有流程完成目标。需要用户拍板时，可以用 goal_ask 挂起问题。
不要自行把目标标成完成。
```

  It is a soft reminder only: it never auto-ticks, never marks the goal complete by itself and never blocks tools or closing — the model follows the text to confirm with the user whether to wrap up and whether anything should be added.
- **The old completion-sentence path is retired**: the runtime no longer reads the final reply at `agent/turn-stopping` to judge completion sentences, keeps no in-memory hits and injects no old 179-code-point fixed text 「【里程碑更新提醒】…」; old completion-sentence detectors / the old 24-step + 4-turn cooldown / old fixed text constants and functions remain only as compatibility exports in `milestone-reminder.js` and drive nothing (the old 24 + 4 rule is not restored). When the team is unreadable / bad / unbound / `taskReadiness` is `no-team` / `degraded` / `unavailable`, only the ready marks in the stale list are absent; the stale fallback and the goal-closure confirmation reminder keep working and **never fall back to completion-word detection**.
- **One-shot failed-acceptance reminder (shares the same switch and class with the other two)**: only after a **new** acceptance rejection or acceptance-related "not reviewed" event appears in a turn, it reminds once — a new `reject` ledger entry carrying an acceptance payload, or an `owe` entry with `debt.type === 'owed'` whose `check` starts with `reviewer-down:` (reviewer did not review) / `milestone-lock:` (repeated evidence attempts failed). New events are detected by a persistent watermark: the next model step injects the verbatim text below once; with no new failure event it stays silent; on first seeing an old ledger it only records the watermark and does not backfill old reminders. It is not held by any cooldown and does not update `lastInjected*`; when the switch is off it likewise writes an `injected:false` audit line and clears the pending flag. It never auto-ticks, never blocks, and adds no model call:

```
【里程碑未过提醒】你刚才的验收没有通过（被拒或未评审），那些里程碑还不算完成。请用 goal_milestone(action:"list") 看未勾项：能补证的继续补证；做不了或需要用户拍板的，就如实告诉用户还差什么，不要把没过的说成已完成。
```

- **State file v4 (per session, cumulative across restarts)**: lives in `<stateDir>/milestone-reminder.json`, `version: 4`. Kept fields: `stepSeq`, `lastInjectedStep / lastInjectedTurn / lastInjectedAt` (updated only by an actual stale-fallback or goal-closure confirmation injection), `pendingFailedReminder`, `acceptanceFailedWatermark`, `lastPendingSignature`, `lastPendingChangeStep`, `lastStaleAttemptStep`; new step / turn fields: `lastPendingChangeTurn`, `lastStaleAttemptTurn`, `closureEpisodeActive`, `lastClosureAttemptStep`, `lastClosureAttemptTurn`. Old v1 / v2 / v3 state files are read directly and normalised to v4: existing step count / last-injection cooldown starting point / failed watermark / unchecked signature and stale attempt step are kept, the new fields start at zero values; the old readiness and progress-line fields (`readyPending` / `readyNotified` / `lastProgress*`, etc.) and the old `pendingReminder` pending field are ignored and dropped — **no old completion-sentence, readiness or progress-line reminder is backfilled on upgrade**, and no old hit is restored; old v2 / v3 `lastInjected*` values continue as the cooldown starting point.
- **Independent switch and audit**: the Settings page's "Interjection switches (event classes)" card still has one row (ticked by default; its UI name and hint are unchanged this round). **It controls all three: stale fallback, goal-closure confirmation reminder, one-shot failed-acceptance reminder.** Turning it off only stops injection; it affects no goal state / acceptance verdict / checkbox write-back. When due it still goes through the single exit `injectWithAudit` and writes `<stateDir>/injections.jsonl` with `class:"milestone-reminder"`, `injected:false`, `chars:0` and a reason ending with 「该类注入被设置页开关关掉」. While suppressed: the stale fallback records `lastStaleAttemptStep / lastStaleAttemptTurn` without updating `lastInjected*`, and does not backfill after reopening — the next reminder needs 24 steps and 3 turns from that attempt; the goal-closure confirmation reminder marks the event as handled (`closureEpisodeActive = true`) and records `lastClosureAttemptStep / lastClosureAttemptTurn` without updating `lastInjected*`, and does not send immediately after reopening — likewise 24 steps and 3 turns from that attempt; the one-shot failed-acceptance reminder writes an `injected:false` audit line and clears the pending flag, with no backfill after reopening. No audit line of this class is written while cooling down (not due yet), with nothing to remind, when the goal is ineligible, or with no new failed-acceptance event.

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

- **Independent switch and audit**: the Settings page's "Interjection switches (event classes)" card has a separate row "待用户决定提醒" (Pending user decision reminder), ticked by default, whose hint reads verbatim: 「模型在最终回复里问你要不要拍板、你一直没回复时，会在自动续跑继续时提醒模型用 goal_ask 把问题挂起；挂起后只需提示你到输入框右上方铃铛查看。关掉只是不再提醒，不会自动回答你，也不拦工具。」. It does not replace the milestone / failed reminder or the round-control soft reminders; turning it off only stops this class and does not affect others. Audit goes through the single exit with `class:"goal-ask-followup"`.
- **Cooperation with the stop-wait mechanism**: when this reminder is due and **actually injected**, if the host `goals` service provides `disarm` and **no sub-agent is running at that moment**, the plugin pauses native-goal automatic continuation once at the **end of this turn** (without interrupting the current turn or cancelling); if sub-agents are still running it does not pause; once you reply or answer the card, the next model step restores automatic continuation and that restoring turn is not paused a second time. With the switch off the reminder is not injected, so this stop-wait pause is not scheduled either.
- **Relation to the old idle bypass**: the old fixed-prompt bypass inside the idle guard is deleted; this class only matches final-reply keywords and is never triggered by idle counts.

### Language coverage of keyword judgements (Chinese + English)

- **These keyword judgements support Chinese and English**: the pending user decision reminder, goal completion confirmation (`completionConfirmationVerdict`), pure acknowledgements (`isPureAck`), explicit no-action declarations (`hasNoActionDeclaration`), and the quick user-dissatisfaction prefilter (`judgeUserReject`); plus the English whole-sentence boilerplate list for lazy ack reasons (`isLazyAckReason`). English is matched on word boundaries and sentence-ending punctuation, case-insensitively; mixed Chinese-English text works too, and the existing Chinese word lists and semantics are kept. Since this round milestone reminders are no longer triggered by completion sentences in the final reply (old completion-sentence detectors remain only as compatibility exports and drive nothing at runtime); they are no longer part of the current keyword-judgement scope.
- **Honest limits**: this is not a language detector but deterministic keyword / pattern / punctuation rules; the English rules are covered by hand-built positive and negative unit tests and **there is no English online sample or measured data of the same scale as the Chinese data — no English accuracy is claimed**; full English support for promise / debt extraction (`detectPromises`) is **out of scope for this round**; LLM-based semantic steps such as the reviewer / extraction model are not keyword lists and are not covered by this statement.

## Off by default / empty by default

| Item | Default | Notes |
| --- | --- | --- |
| Second review (model) | **Off** | With no model configured the review step is skipped; nothing is blocked |
| Extraction model (routing / cards) | **Empty** | Falls back to heuristics when unset; everything still works |
| Native goal sync | **Off** | Kept inside this plugin's own panel; the host's official goal is untouched |
| Round control · remind only (never block) | **All on** | `soft.toolFail` (default 6, adjustable 3–10), `soft.loop` (default 3, adjustable 1–6), `soft.textRepeat` and `soft.idle` each have their own switch on the Settings page's "轮次控制" card; turning one off only stops that reminder — counting continues |
| Round control · hard interrupt (stops) | **On**, default level 30 (15 / 30 / 50 / 75 / 100) | `hard.textRepeat` is the **only thing that truncates the output stream and ends the current turn**; turning it off means no truncation and no advance/post-truncation reminder; an old saved value of 50 is preserved by migration. Pausing native-goal automatic continuation through the stop-wait mechanism is separate and not controlled by this switch |
| Detector | **the new verdicts** (the only ones) | The legacy verdicts were retired in 0.5.3 — there is no second tier to pick |
| Per-class injection switches (event classes) | **All six on** | Only `subagent-interrupt` / `recall` / `closing-list` / `milestone-reminder` / `goal-create-reminder` / `goal-ask-followup` remain; the old nine have retired |
| Milestone reminders (stale fallback / goal-closure confirmation reminder / failed-acceptance reminder, `milestone-reminder`, all three share one class and switch) | **On** | Can be turned off independently in the event-class switches on the Settings page (the UI row is still named 「里程碑更新提醒」); the stale fallback, goal-closure confirmation reminder and one-shot failed-acceptance reminder share this one class and switch; when off it is still audited but not injected (`injected:false`, `chars:0`): the stale fallback and the closure confirmation each record one suppressed attempt and do not backfill after reopening, and neither updates `lastInjected*`; it never auto-ticks and never blocks tools |
| Goal-creation reminder (`goal-create-reminder`) | **On** | Can be turned off independently in the event-class switches on the Settings page; when off it is still audited (`injected:false`, `chars:0`) but not injected; it never creates a goal automatically and never blocks tools |
| Pending user decision reminder (`goal-ask-followup`) | **On** | Independent of the milestone / failed reminder and the round-control soft reminders; can be turned off independently in the event-class switches on the Settings page; when off it still audits (`injected:false`, `chars:0`), clears the pending reminder and does not backfill when turned back on; it never answers the user automatically and never blocks tools |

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
- **Round control and auto-continue are yours alone to turn off; the model has no switch.** (That sentence is at the bottom of the Settings page.)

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
| `maxGoalRounds` | integer | `256` | **Maximum automatic continuation rounds** when syncing to a DSH native goal (automatic continuation itself is kept: the goal stays armed and keeps running on its own; only when all that is left is waiting for you and no sub-agent is running does the end of the turn pause native-goal automatic continuation, resumed once you reply) |
| `requireContract` | boolean | `false` | **No-contract hard gate** (off by default since 2026-11-11): without a goal contract, actions that change things are no longer refused. Pass `true` explicitly to restore the old behavior |
| `card.provider` | string | follows `critic.provider` | The model route (provider) used by the **auto goal card** (= route extraction); when not set separately it **follows the second-pass main model**, not SiliconFlow (see the "choosing models" section below) |
| `card.model` | string | follows `critic.model` | The model name used by the **auto goal card** (= route extraction); when not set separately it **follows the second-pass main model** (switching it to a small model is cheaper and faster) |
| `card.timeoutMs` | integer | `15000` | Timeout for the **auto goal card**'s model call (on timeout → keep the old card, don't write dirty data) |
| `card.maxOutputTokens` | integer | `300` | Max output tokens for the **auto goal card**'s model call (four fields: quote / hint / near / conf) |
| `nativeGoal` | boolean | `false` | **Sync this session's goal to the DSH native goal**: changing the goal on the board also changes the native goal, and changing the native goal also raises an inconsistency notice (off by default; `NATIVE_GOAL_DEFAULT_ENABLED = false`) |
| `critic.enabled` | boolean | `false` | Review method: `false` = code check only (default, **calls no model at all**); `true` = add the second-pass model review (semantic assertions can only rely on it). When another still-protected lightweight second-pass review did not complete (model unavailable / timeout / the answer was not valid JSON), the second-pass card states 「最近一次没有评审」 (the most recent turn was not reviewed) and why; a milestone reviewer that did not review goes through the acceptance receipt and the existing `reviewer-down:` debt (reviewer subagent unavailable / fixed identity cannot be restored / provider cut off or refused / user cancelled, etc.) and is never shown as passed; when the switch is off it also states that the method right now is 「只用代码核对」 (code check only) |
| `critic.provider` | string | `deepseek-account` | The provider used for the second-pass review |
| `critic.model` | string | `deepseek-flash` | The model used for the second-pass review |
| `critic.timeoutMs` | integer | `120000` | Timeout for the other still-protected lightweight second-pass reviews (soft-signal drift review / out-of-scope approval question-card review) in ms; a timeout is treated as "not reviewed" (the default is 120 seconds). **The milestone reviewer (standard evidence / frozen rubric) has no plugin-set automatic timeout or total time budget and is not affected by this option** (an explicit user cancellation still aborts it and is treated as not reviewed) |
| `roundControl` | object (v2) | see below | Round-control v2 configuration (the key in the host config; same shape as `stuck-config.json`). What the panel saves is written to `<stateDir>/stuck-config.json`, which takes priority over this |

★ **Round control v2 config** (single writable source of truth: `<stateDir>/stuck-config.json`; priority `stuck-config.json` → host config `roundControl` → built-in defaults):

```json
{
  "version": 2,
  "soft": {
    "toolFail": { "enabled": true, "max": 6 },
    "loop": { "enabled": true, "max": 3 },
    "textRepeat": { "enabled": true },
    "idle": { "enabled": true }
  },
  "hard": { "textRepeat": { "enabled": true, "max": 30 } }
}
```

- `soft.toolFail.max` is an integer from 3 to 10; `soft.loop.max` is an integer from 1 to 6; `hard.textRepeat.max` is an integer from 1 to 100 (the panel only offers 15, 30, 50, 75 and 100). An invalid value rejects the whole write (the panel save returns 400) — it is never silently clamped.
- **Read migration** (old `stuck-config.json` or old host config): `interrupt.toolFail` → `soft.toolFail`, `interrupt.loop` → `soft.loop`, `interrupt.textRepeat` → `hard.textRepeat` (old values 6 / 5 / 50 are kept); `soft.idle.enabled` is migrated once from the `enabled` field of `idle-rhythm.json` in the same directory when the old file has no such field (default true); old `shortfall.threshold`, `enabled` (the old master switch), `threshold`, `action`, `sameTurn*` are dropped; the old `stuck` / `shortfall` / `idle` keys in the host config are removed.
- The old `idle-rhythm.json` is no longer read or written (it can stay on disk harmlessly); historical `injections.jsonl` audit lines are kept read-only and never rewritten.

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

### The "轮次控制" (Round control) card on the panel

The "轮次控制" card on the "Settings" page has two groups, **no card-level master switch and no rhythm tiers** — each row's own checkbox is the only switch:

**只提醒（不拦）(Remind only — never block)** — four rows, mapping one-to-one onto `soft.*`:

| Row | Note | Switch / threshold |
|---|---|---|
| Same tool reporting the same error | Same tool reports the same error this many times in a row: remind only, never refuse the call, never stop the turn | `soft.toolFail.enabled` + threshold 3–10 (default 6) |
| Loop detection | Arguments and results repeat or swing back and forth: remind only, never refuse the call, never stop the turn | `soft.loop.enabled` + threshold 1–6 (default 3) |
| Text-repeat reminder | One advance reminder before the limit, plus the explanation after truncation; affects reminders only — the hard truncation is the "Text repeat" row below | `soft.textRepeat.enabled` |
| Idle reminder | One reminder when several consecutive rounds show no new progress; once per continuous idle segment, reset after recovery; the reminder itself never refuses the call and never stops the turn. If a pending question is hung and this round is idle / made no progress, or the pending-user-decision reminder is due and injected, or the goal is waiting for your decision, and no sub-agent is running, the end of the turn pauses native-goal automatic continuation (stop-wait mechanism, not controlled by this switch; see "Pausing the native goal when all that is left is waiting for you"). A pending question with this round still making progress does not pause; known boundary: plain idleness with no wait-for-you signal only reminds and does not pause | `soft.idle.enabled` |

**强制打断（会停）(Hard interrupt — stops)** — only the "文本重复" (Text repeat) row is left: when the same output repeats consecutively up to the limit, this turn is truncated and stopped; the "文本重复提醒" row above is only its advance/post-truncation reminder. Switch `hard.textRepeat.enabled`, threshold choices 15 / 30 / 50 / 75 / 100 (default 30; an old saved value of 50 is preserved by migration).

- Save posts both groups together to `api/dsh-goal-contract/stuck-config` (v2 shape `{soft, hard}`) and shows 「已保存，下一轮就按新参数判断」 on success.
- Turning `soft.textRepeat.enabled` off only skips the advance warning and the post-truncation explanation; hard truncation still follows `hard.textRepeat`. Turning `hard.textRepeat.enabled` off = no truncation and no advance/post-truncation reminder.
- The interjection-switches card has only six rows: sub-agent interrupted notice, recall, closing list, milestone update reminder, goal-creation reminder, pending user decision reminder. The old "安全提醒" (safety reminders) card is deleted; round-control reminders no longer have per-class switches and are controlled solely by each row on this card.

### Hard interrupt: the main agent interrupted shows a red bar, a sub-agent interrupted only tells the main agent

The "强制打断" group now contains only **Text repeat** (the only thing that truncates the output stream and ends the current turn; the turn-end stop-wait pause of native-goal automatic continuation is not part of this group and never writes a red bar). When repeated text reaches the limit, truncates the stream and ends the current turn, **who** was interrupted decides what you see in the interface:

- **The main agent is interrupted** → the **persistent red bar** appears above the input box (it does not close on its own; you press 「知道了」 (Got it) to close it), the anomaly notice records `text-repeat-interrupted`, and the same entry appears in the panel's 「异常提醒」 (anomaly notices) group. The advance warning (`text-repeat-warning`) is a pure reminder and never enters the red bar; the old `tool-fail-interrupted` / `loop-interrupted` / `idle-interrupted` records are no longer written, and historical records are no longer shown as "hard-interrupted".
- **A sub-agent is interrupted** → it **does not pop up in your front end**; instead `subagent-interrupt` tells the main agent at the start of its next turn (which sub-agent, why, and a summary of the text). Nothing extra appears in your interface.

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
- **Why you should change it**: the extraction model is called in model-extraction mode or when judging "is this message answering a pending question?"
  (goal-card extraction / recognising a reply in the body text). Running it on the main model = paying main-model prices, and if the main model is a reasoning model it is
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
4. **Being slower is fine, but know the two review kinds** — lightweight reviews that still keep their guard (soft-signal drift / out-of-scope approval question card) degrade to "not reviewed" on a timeout; the milestone reviewer (standard evidence / frozen rubric) **has no automatic timeout, no total time budget and no output maxTokens** (a slow model is allowed to finish; only an explicit user cancellation aborts it), and any failure is truthfully recorded as "not reviewed".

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

★ **Reviewer not reviewed ≠ rejected**: when the reviewer subagent is unavailable, its fixed identity cannot be restored, it returns invalid JSON or an empty reply, the provider itself cuts off or refuses the output, or the user cancels, the evidence is recorded as "not reviewed" (`degraded`): **the milestone does not count as done** (no `accept` is written), an `owed` debt is still filed, and the receipt asks the model to tell you; but it **does not use up an evidence attempt** and writes no rejection fingerprint. The not-reviewed receipt says verbatim 「未评审≠被拒，不占补证次数；验收员恢复或修好后，同一份证据可以原样再交」 — the model need not find new evidence; once the reviewer recovers, resubmitting the same evidence can pass.

★ **The milestone reviewer now has no artificial input / output / timeout limits (since 0.5.7)**:

- **Complete input**: the full stdout / stderr of evidence commands and the full output of multiple evidence items are sent to the reviewer (no capture truncation, and the user prompt is no longer head/tail-trimmed or marked "middle omitted"); frozen-rubric review history keeps every round and the full evidence at that time (no round cap and no shortened evidence summary). **The tool failure receipt for the main model stays compact**: displayed command output still obeys the existing per-stream capture cap, multi-evidence total cap and injection budget — only the reviewer receives the full text.
- **No output token limit**: calls to the milestone reviewer no longer pass `maxTokens` (the old output cap and truncation budget-boost retry are deleted); the small limits on lightweight calls such as soft-signal review and question judging are unchanged.
- **No automatic timeout / total time budget**: the plugin no longer sets a single-call automatic timeout, timeout cap or total time budget for the milestone reviewer, and no longer does the truncation budget-boost retry; only an **explicit user cancellation** (external `signal`) aborts the wait, and a cancelled review is recorded as "not reviewed", never as passed. `critic.timeoutMs` applies only to the still-protected lightweight reviews (soft-signal drift review / out-of-scope approval question card). **A review may wait for a long time**: a slow model or a stuck reviewer subagent can make this acceptance wait a long time — the plugin will not cut it off on the user's behalf; only the user's explicit cancellation stops the wait.
- **Fixed named reviewer subagent**: on the first acceptance of each parent session, one dedicated zero-tool subagent named `reviewer` (label 「里程碑验收员」) is created, and its identity (parent session → childId etc.) is persisted in `<stateDir>/reviewer-agent.json`; every later acceptance in the same parent session (both the standard-evidence and frozen-rubric paths) reuses the same identity; after a plugin reload / restart it cold-restores the same subagent by the persisted identity — never creating a replacement and never falling back to a raw model call. If the subagent service is unavailable, the fixed identity cannot be restored, or the turn does not finish normally, the result is truthfully recorded as "not reviewed" and goes through the existing `reviewer-down:` debt — it never silently switches to another reviewer. **When the fixed reviewer cannot be restored, that session keeps recording "not reviewed"**: for example if its subagent session is damaged, the persisted identity is unusable, or the host subagent service is missing, later milestone reviews in this session never silently create another reviewer in its place and never fall back to a raw model call; fix the host subagent / session storage, or start a new session (a new session gets its own fixed identity on its first acceptance). The `critic.*` model route is handed over only when that subagent is first created; a fixed identity does not switch models, and only new sessions start on a new route. **Both host generations are supported**: on the newer desktop host, a native tool registry with an empty `allow` list blocks the CUA-injected `cua_run_code`; the older host used by the hosted Web instance (0.2.2-rc.2 family) has no such package, so the plugin falls back to an empty-plugin preset, reads visible tools through `tools.definitions(agent)` and recognises continuable providers through `prepareContinuable()`. In both cases the plugin explicitly verifies that the model-visible tool set is empty and fails closed as "not reviewed" otherwise.
- **Host notification boundary**: the first creation uses `delivery:'caller'` and sends no extra completion notice to the main session; however, **on each later reuse / cold-restore round**, the host's default behavior delivers a "background subagent completed" notice to the main session (lead)'s inbox when that review round ends. The current public API offers no way to suppress this notice — the plugin cannot turn it off and does not claim to.
- **Provider physical limits remain**: the model provider's own context window, maximum output and similar physical limits cannot be removed by the plugin; a truncated or refused reply, invalid JSON, an empty reply, or a subagent failure mid-way is still recorded as "not reviewed" (no `accept`, never disguised as pass).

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

**It is not a security boundary. The only detector that truncates the current output in the stream and ends the turn is repeated text; the drift guard (forbidden paths / commands) still refuses that call outright.** Same tool reporting the same error, loop detection, idleness, and the advance/post-truncation text-repeat reminders are all **one soft reminder**: no call is refused, no turn is stopped, no round is cancelled. The **stop-wait mechanism** is separate: only when all that is left is waiting for you (a pending question is hung and this round is idle / made no progress, or the pending-user-decision reminder is due and injected, or the goal is waiting for your decision) and no sub-agent is running, the end of the turn calls the host's `goals.disarm` to pause native-goal automatic continuation; it never cancels, never truncates the current turn and writes no red bar, and the next turn resumes automatically once you reply or answer the card (the pause marker is persisted, so this also works across a DSH restart); a pending question with this round still making progress does not pause; **known boundary: plain idleness with no wait-for-you signal only reminds and does not pause**.

| Mechanism | Default threshold | Hardness | What happens after it fires |
|---|---|---|---|
| Repeated text (hard interrupt) | 30 (panel choices 15/30/50/75/100; an old value of 50 is preserved by migration) | **The only hard truncation** | At the limit it truncates this output stream and ends the current turn; red bar `text-repeat-interrupted`; next turn starts with the explanation |
| Text-repeat reminder (soft) | limit − 5 (at least 2) | Purely soft | One advance reminder + one sentence after truncation; no block |
| Same tool reporting the same error | 6 (3–10) | Purely soft | One reminder at the threshold; no refusal, no turn stop |
| Loop detection | 3 (1–6) | Purely soft | One reminder at the threshold; no refusal, no turn stop |
| Idle reminder | None (multi-window burn rate) | Purely soft | Once per continuous idle segment, reset after recovery; the reminder itself never blocks or stops. When all that is left is waiting for you and no sub-agent is running, a separate stop-wait mechanism pauses native-goal automatic continuation at turn end and resumes it once the user replies |
| Drift guard (forbidden paths / commands) | No threshold | Hard refusal | The call is refused outright |

- **It is not a physical enforcement layer**: the drift guard only checks the tool calls the plugin can see (for example write / edit with a `file_path`, and shell commands that match forbidden command keywords); a script run on the command line that edits files, a different way of writing it, or an external process can get around the rules.
- **The panel can't change the goal contract**; only the model can, via `goal_lifecycle` (`action:"declare"`) / `goal_lifecycle` (`action:"amend"`, amendments must state a reason).
- **The panel only sees the requester's own copy**; other sessions' content never leaks into yours.
- **Notes about temporary artifacts**: temp artifacts written inside the workspace still become outstanding items — they can only be settled once the file is gone (settling checks whether the path is still there); if you don't want to delete it, waive it (leaves a trace, can be undone). **Verification scripts in the system temp directory (`os.tmpdir()`) are not outstanding items**: newly discovered ones are not recorded, and legacy ones are auto-settled with a trace and excluded from open views so they never block close-out; notes you explicitly asked to record, temp docs in the workspace, or notes involving a workspace path are not excluded. The plugin **only records, it never deletes anything for you**.
- **By default, semantic judgments rely on code, not on the model.** `critic.enabled` is off by default, and acceptance is checked only by "command exit code / is that text in the file / is it in the ledger". Once you explicitly turn the second review on, it gives the three verdicts and **does affect closing**: not enough evidence (insufficient) sends it back and files one "evidence still needed"; needs your decision (needs-human) parks the goal at "waiting for your decision", and the receipt asks the model to hang a confirmation card with `goal_ask` right away. When the reviewer subagent is unavailable, its fixed identity cannot be restored, the provider returns invalid JSON, an empty reply or an output truncated by its own limit, or the user cancels, the result is "not reviewed" (the plugin sets no automatic timeout and no output token limit; the main-model failure receipt stays compact): the milestone does not count as done, an `owed` debt is still filed, and the model is asked to tell you — it is never let through; once the reviewer recovers, the same evidence can be resubmitted as-is. A reviewer that isn't sure is more dangerous than no reviewer.
- **When extraction isn't accurate, it is better to queue it than to attach it wrongly.** Your exact words are always kept, but the cost is that "Outstanding Items" may keep piling up.
- **"Show original" only expands inside the current panel**; it doesn't switch to another session.

## Measurements

Every sentence in this document that carries a number (test counts, coverage, number of measurements, percentages, real-machine readings...) can be traced back to the original record in the `docs/measurements/` directory of the **source repository**; the record template and the field requirements are in that directory's `README.md`. Treat any sentence with no matching record as unverified.

These records are **not shipped in the npm package** (if you only installed the package, that directory is not on your disk). To check them, look in the GitHub repository: <https://github.com/Eason-22/dsh-goal-contract/tree/main/docs/measurements>

## Where the full docs are

For the details: implementation notes, design decisions and the change history live in `docs/`, where `docs/implementation-notes.md` is an internal developer memo. The plugin's origins and design intent are in [`ORIGIN.md`](./ORIGIN.md), and the version changes are in [`CHANGELOG.md`](./CHANGELOG.md).

## Problems / feedback

The repository is at <https://github.com/Eason-22/dsh-goal-contract>; please open an issue for problems and suggestions: <https://github.com/Eason-22/dsh-goal-contract/issues>.
