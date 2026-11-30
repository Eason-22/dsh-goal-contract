# dsh-goal-contract

[中文](README.md) | **English**

Current version: 0.2.11

**While you are away, the AI's goal keeps moving forward — under control.**

Set a goal contract for a session (objective / allow / deny / acceptance), write every change into an append-only ledger, use deterministic rules to spot drift (edited a path you forbade, ran a command you forbade, changed the goal without a reason, no progress for a long time), and stop the AI when it goes in circles, fails repeatedly, repeats itself, or gets stuck.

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

The same tool failing again and again, the same call swinging back and forth, long repeated output — all three stuck signals are cut off on the spot.

Loops and being stuck are **hard blocks**: once they fire, there is no way through until you change the approach.

Several rounds on the same problem with no progress: it stops and reports the way you configured, or researches first and then reports. Running out of rounds is only a **soft hint** — one reminder, no block.

### 4. You won't come back to "an idea nobody wrote down"

Every word you say gets filed: what fits an acceptance item gets attached to it, what doesn't go into "Outstanding Items", and **your exact words are always kept** — never rewritten into the model's own paraphrase.

Promises the AI makes like "I'll give you X later" are recorded as debts automatically, so it doesn't have to remember them. Before work starts you're reminded of the most important ones; the rest you can find on the panel.

Debts left open in a long task stay on the panel; when you want to wrap up or archive a session, open debts block it, and you get an itemized list of what is still owed.

### 5. Every step is visible on the panel

In the "Goal Tracking" tab on the right of the session, the top bar shows the revision count, the run state and the progress; the acceptance list has a checkbox on every entry.

The top bar's "Change Log" is an overlay: every change to the goal and the contract is in there — what changed, why it changed, what it became.

How long something has been owed isn't written into the table; color says it: over 24 hours is yellow, over 72 hours is red.

## Installation

```bash
dsh plugin --profile <your profile name> add dsh-goal-contract
```

Restart DSH after installing and it takes effect. The plugin has zero third-party dependencies; it only borrows DSH's own general services.

## Five-minute start

Four steps and you can see it watching for you.

**Step 1 · Declare the goal.**
Just tell the AI "make this a goal, with the acceptance written as…" and it will call `goal_declare` to lay down a contract.
> What you'll see: a "Goal Tracking" tab appears on the right of the session; the top bar shows the revision count, the engine state and the rounds run (e.g. "1 revision · engine active · 3 rounds run").

**Step 2 · Watch the progress on the panel.**
Open "Goal Tracking": the left column is "Goal Milestone Details", the middle column is "Outstanding Items", the right column is "Goal and Milestone Change Ledger".
> What you'll see: every acceptance item has a checkbox, and the card says "Done N/M".

**Step 3 · Tick a milestone.**
Tick it on the panel, or let the AI call `goal_accept` with the re-runnable verification command attached.
> What you'll see: that milestone gets a strikethrough and turns grey, and "Done N/M" goes up.

**Step 4 · Read the change log.**
Click "Change Log" in the top bar.
> What you'll see: a three-column table — what changed / why / what it became, every row with a timestamp and a reason.

## How to read the panel

The panel lives in the "Goal Tracking" tab on the right of the session. There is exactly one top-level tab and no sub-tabs inside it.

**Top bar**: two buttons on the left — "Goal Execution Doc" (opens the execution doc for this goal) and "Change Log" (an overlay); in the middle, the one-line goal, the run state and the progress (Done N/M); on the right, "Settings".

**Three-column dashboard**:

| Column | Title | What you see in it |
| --- | --- | --- |
| Left | Goal Milestone Details | The acceptance items, each with its milestones underneath, each one tickable; ticked items get a strikethrough and turn grey |
| Middle | Outstanding Items | Three groups: "I owe you" (debts owed), "Your pending items" (things you said that haven't been filed yet), "Notices (reminders only, nothing to act on)" |
| Right | Goal and Milestone Change Ledger | A three-column table: what changed / why / what it became |

**Acceptance items can be ticked off to close**: an item that is not fully ticked shows a grey line underneath saying how many milestones / stages are still unticked; once all of them are ticked, that line says they are all complete and the goal can be closed, and the item turns grey with a strikethrough.

**How to read the "Outstanding Items" table**:

- One row per item: a settlement checkbox first, then the type / item / created time / actions.
- The table does **not** have an "owed for how long" column — overdue is expressed with color: over 24 hours is yellow, over 72 hours is red.
- Under the "item" cell there is a line of small grey text with the evidence and the retrieval hints.
- Ticking = settled, and it can be undone; once settled, the item moves into the "Completed" section (collapsed by default, searchable, reopenable).
- "Waive" is a single button; clicking it opens a small box for you to write a reason (it can be left empty). Writing back only touches the debt, **not the goal contract**.
- Top right there is also "Waive all (N)", with a second confirmation.
- By default only this session's debts are listed; at the bottom there is a collapsed section "Outstanding Items from other sessions" you can expand to see what other sessions still owe.
- Source labels come in three kinds: automatically detected ones show the name of the check (e.g. "git has uncommitted changes"), ones the model records show "Recorded by me", ones the panel adds show "Added by me".
- If the write-back fails, the checkbox snaps back and the server's reason is shown right there on the row — you never get a "nothing happened" click.
- "Show original" expands the words from that round in place, without switching sessions.

**Debts come in four kinds**:

| Type | Meaning | Example |
| --- | --- | --- |
| Promise | Something you said you'd do, not done yet | "I'll fill in the README later" |
| Owed delivery | A deliverable promised to someone | "I'll bring you that draft by Wednesday" |
| Loose end | Small unfinished bits | "That switch isn't back where it was" "CI is still red" |
| Temp file | A temp file this session wrote and hasn't cleaned up | `.work/scratch.tmp` |

**What the panel can't do**:

- It can't change the goal contract — only the model can, via `goal_declare` (first declaration) or `goal_amend` (amendment, **which must state a reason**).
- It only sees the requester's own copy — other sessions' content never leaks into yours.

## The 15 tools at a glance

These tools are for the AI to use; you normally don't call them by hand — what you say makes it call them.

| Tool | What it does | When you'll run into it |
| --- | --- | --- |
| `goal_declare` | Lay down the goal contract for the first time (goal / allow / deny / acceptance) | When you set a goal for a long job |
| `goal_amend` | Amend the goal contract; a reason is required | When you find the goal has to change, or acceptance items need adding/removing |
| `goal_ack` | Record one reconciliation: this round's work matches the goal | When you want to keep a trace of "still on track" |
| `goal_milestone` | Record one piece of progress, stating "what got done" (doesn't change the contract, doesn't take a revision number) | When there is a milestone result mid-way you want to keep |
| `goal_accept` | Mark an acceptance item or one of its milestones done; must attach re-runnable evidence | When you see something really finished and want to tick it off |
| `goal_history` | Read this goal's change ledger (append-only, history can't be changed) | When you want to see how many times the goal changed and why each time |
| `goal_complete` | Close the goal out; it checks the acceptance items and open debts and lists what is missing if it isn't done | When you think the job can be closed |
| `goal_owe` | Record a debt (promise / owed delivery / loose end / temp file); evidence required | When you or the AI say "I'll do X later" and want it pinned down |
| `goal_settle` | Settle one debt (clear it / in progress / reopen / waive) | When you actually finished something, or decide to stop chasing it |
| `goal_debts` | Read-only query of the debt list, filterable by type and status | When you want to ask "what is still owed" without clicking through the UI |
| `goal_contract_claim` | One call records a reconciliation, pulls the claim board, and registers the file range this round will touch | When several sessions edit one repo and you fear they will overwrite each other |
| `goal_round` | Record one round: what this round set out to solve, and how it turned out | Once a long task is running and you want traceable progress |
| `goal_route` | Decide where a sentence that fits no acceptance item goes: append to the goal / replace it wholesale / record it as an outstanding item / ignore it (a reason is required) | When you raise a new request and the AI can't tell where it belongs |
| `goal_settle_queue` | Clear one outstanding item directly (done / dropped, reason required) | When the outstanding items list gets long and you want to clear one |
| `goal_status` | Read-only dashboard: how far the goal got (completed count / percentage / milestone list) | When you want to know "where are we now" without clicking through the UI |

## Configuration options

Want to change the behavior? Start with this table — every option has a default, and you get the default if you leave it empty.

| Option | Type | Default | What it does |
|---|---|---|---|
| `maxGoalRounds` | integer | `256` | **Maximum automatic continuation rounds** when syncing to a DSH native goal (automatic continuation itself is kept: the goal stays armed and keeps running on its own) |
| `requireContract` | boolean | `false` | **No-contract hard gate** (off by default since 2026-11-11): without a goal contract, actions that change things are no longer refused. Pass `true` explicitly to restore the old behavior |
| `card.provider` | string | `siliconflow` | The model route (provider) used by the **auto goal card** (= route extraction); by default DSH's configured SiliconFlow free model |
| `card.model` | string | `Qwen/Qwen3-8B` | The model name used by the **auto goal card** (= route extraction); by default Qwen3-8B (measured 83% accuracy / 827ms) |
| `card.timeoutMs` | integer | `15000` | Timeout for the **auto goal card**'s model call (on timeout → keep the old card, don't write dirty data) |
| `card.maxOutputTokens` | integer | `300` | Max output tokens for the **auto goal card**'s model call (six fields, enough) |
| `nativeGoal` | boolean | `false` | **Sync this session's goal to the DSH native goal**: changing the goal on the board also changes the native goal, and changing the native goal also raises an inconsistency notice (off by default; `NATIVE_GOAL_DEFAULT_ENABLED = false`) |
| `critic.enabled` | boolean | `false` | Review method: `false` = code check only (default, **calls no model at all**); `true` = add the second-pass model review (semantic assertions can only rely on it) |
| `critic.provider` | string | `deepseek-account` | The provider used for the second-pass review |
| `critic.model` | string | `deepseek-flash` | The model used for the second-pass review |
| `critic.timeoutMs` | integer | `15000` | Timeout for the second-pass review (ms); a timeout is treated as "not reviewed" |
| `critic.rounds` | integer | `10` | Second-pass throttle: at most one review per N rounds per session |
| `stuck.threshold` | integer | `2` | How many consecutive rounds without progress on the same problem count as "stuck" (min 1, max 10) |
| `stuck.action` | one of three | `research-after` | What is forced after being stuck: `report-only` = stop and report / `research` = go research / `research-after` = research, then report |
| `shortfall.threshold` | integer | `3` | The threshold for the round-count **soft hint** (min 1, max 10): after a few bad rounds in a row you get one reminder |

★ **`stuck.*` is a hard gate, `shortfall.*` is a soft hint** — these two rows plus `stuck.action` are the **underlying mechanism behind the three "round control" items on the panel's "Settings" page** (what the panel changes is written into the plugin's own config file and takes priority over the options here).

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

## If you want to switch models: measured reference

The plugin defaults to **deepseek-account / deepseek-flash** for the second-pass review and **siliconflow / Qwen/Qwen3-8B** for route extraction. If you want to switch, here are measured readings you can use as a reference.

There are three places in this plugin that use a model: mapping your words onto an acceptance item, the second-pass review, and giving "plan / progress" suggestions at the end of a round. All three are "**the model only extracts, the code decides**", so there is just one requirement for the model: **it must be able to emit valid JSON**.

**Measured data** (same batch of extraction tasks; accuracy = the share of outputs the code could use directly):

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

**Selection criteria** (filter by these four, ignore the rest for now):
1. **Supports JSON output** (you can't dig fields out of prose with regex);
2. **Can turn thinking off** (`enable_thinking:false`): for Qwen3 that is **14027ms → 694ms (about 20×)**;
3. **≥7B** (4B timed out on every call in the test);
4. **Not a reasoning model** (R1 measured 12916ms; among the **candidates that can actually produce JSON** it has the lowest accuracy — the 25% XingChen 29B emits malformed JSON and Qwen3.5-4B times out entirely, so neither counts as "a candidate that can actually produce JSON").

**★ Model + code fallback → 92%** (higher than the single model's 83%): the part the model gets wrong
is caught by the code fallback (grounding check / missing fields / invalid JSON all degrade to "nothing extracted" — no guessing, no inventing).

**Only two backends are kept**:
- **`dsh-builtin`** (including SiliconFlow's free models) — the default first choice, works out of the box;
- **`local-model`** — local weights, data never leaves the machine.

**The default model for route extraction (mapping your words onto an acceptance item) = `siliconflow` / `Qwen/Qwen3-8B`**:

- **Source**: **the SiliconFlow free model DSH has already configured** — the `siliconflow` provider and
  the `Qwen/Qwen3-8B` model **are already in the host's llm config**, so it works out of the box (no extra
  key to configure, no account to sign up for).
- **Why this one**: in the table above it has the **highest accuracy (83%) and the lowest latency (827ms)**, and it isn't a reasoning model
  (so thinking can be turned off → 20× faster).
- **Where to change it**: panel "Settings" page → the "Second-Pass Review Settings" card has one more row, "**Route extraction model**".
  Two sources to choose from: **DSH configured models** (both provider and model are picked from **DSH's model list**, **nothing hard-coded**)
  / **local model** (local weights that aren't in the list → type the provider and model name in by hand).
- **Where it lands**: an **independent entry** in the plugin config, which does **not overwrite** the second-pass group
  (provider / model / fallback / rounds).
- **Old configs need no change**: an old config without this entry **falls back to the default automatically**
  (`siliconflow` / `Qwen/Qwen3-8B`), and works just as well.
- **The second pass's own defaults are untouched**: still `deepseek-account` / `deepseek-flash`.
- **Failures are always silent**: model unavailable / timeout / invalid JSON → that round **writes no card and no queue entry**
  (the previous result is kept, and the panel keeps showing the last card) — **it never throws and never writes dirty data**.

**JEV is not adopted**: the free channel (classifier.dev) and Laya self-hosting were both checked,
but an independent evaluation put it at **62.6% on the phishing-email task, while regex rules got 91.8%** —
**measurably worse than a small local model**, so it is not integrated.

## What it can't do (known limitations)

These are the things it can't do — better to say them up front than to find out later.

**It is not a security boundary. Only two things can really stop you: loop detection and stuck detection. Everything else is "stop for one round" or "just a reminder".**

| Mechanism | Default threshold | Hardness | What happens after it fires |
|---|---|---|---|
| Loop detection | 3 | **Truly hard** | Blocked for good; you have to change the approach |
| Stuck detection | 2 | **Truly hard** | It asks you directly (stop and report / go research / research then report) |
| Consecutive tool failures | 6 | Stops one round | Answering "continue" lets it through |
| Repeated text | 30 | Stops one round | Same |
| Round soft hint | 3 | **Purely soft** | Reminds only, doesn't block |
| Drift guard (forbidden paths / commands) | No threshold | Hard refusal | The call is refused outright |

- **Only tools that take a file path argument can be blocked.** Running a script on the command line that edits files gets around the lock — there is no physical enforcement layer here.
- **Members of the same session do not lock against each other.** The task graph already handles the ordering, otherwise it would deadlock itself.
- **The panel can't change the goal contract**; only the model can, via `goal_declare` / `goal_amend` (amendments must state a reason).
- **The panel only sees the requester's own copy**; other sessions' content never leaks into yours.
- **Temp file debts must have their file deleted before they can be settled** (settling checks whether the path is still there); if you don't want to delete it, waive it (leaves a trace, can be undone). The plugin **only records, it never deletes anything for you**.
- **Semantic judgments rely on code, not on the model.** The second review model (if you enabled it) only records, it never blocks; when the model is unavailable, times out, or returns invalid JSON, everything degrades gracefully — no blocking, no conviction. A reviewer that isn't sure is more dangerous than no reviewer.
- **When extraction isn't accurate, it is better to queue it than to attach it wrongly.** Your exact words are always kept, but the cost is that "Outstanding Items" may keep piling up.
- **"Show original" only expands inside the current panel**; it doesn't switch to another session.

## Where the full docs are

For the details: implementation notes, design decisions and the change history live in `docs/`, where `docs/implementation-notes.md` is an internal developer memo. The plugin's origins and design intent are in [`ORIGIN.md`](./ORIGIN.md), and the version changes are in [`CHANGELOG.md`](./CHANGELOG.md).

## Problems / feedback

The repository is at <https://github.com/Eason-22/dsh-goal-contract>; please open an issue for problems and suggestions: <https://github.com/Eason-22/dsh-goal-contract/issues>.
