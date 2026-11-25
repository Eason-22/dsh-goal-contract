中文 / English

# Changelog

本文件记录 `dsh-goal-contract` 的对外变化。每条先中文整段、再英文整段。

## 0.1.1 — 2026-11-25

### 中文

这是本插件第一个对外发布的版本（`0.1.0` 从未发布）。它给一次会话立一份目标契约——要交付什么、允许动什么、明确不许动什么、怎样才算做完——并把每次变更记成 append-only 的台账。

**目标与里程碑**

- 面板上的「最近改了什么」改名为「目标和里程碑变更台账」，并且只记录**目标与里程碑本身的变化**（立目标、改目标、勾里程碑、报轮次、收尾、暂停、状态变化）。简报、诊断采样、对账闸标记这类过程记录一律不再出现——以前它们会以「技术原文」的名义混进台账。
- 删除旧的「契约详情」子页签与旧变更台账卡片，只保留新的三列仪表盘。
- 仪表盘第一列的目标文字加「当前目标：」前缀，过长时换行而不是截断。

**同步按钮**

- 按钮状态补上「未创建目标」与「读取中…」两态：还没有目标时不再假装能同步；状态还没取到时说「读取中」，不再闪一下「无法同步」。
- 目标文字与右侧状态栏按钮统一字号。
- 去掉这里的第二个同步按钮（同步入口保留在输入框上方那一条）。

**修掉两个状态显示错误**

- **换掉整套目标后按钮仍显示「已完成」**：判据原来是「账本里最后一条 phase 事件是不是 complete」，而 `goal_amend` 换掉验收条之后那条旧 phase 仍停在 complete。现在「完成」只认当前契约——phase 说完成、但契约还有没勾完的验收时，判定该 phase 属于上一版目标，不予采信。
- **「无法同步」一闪而过**：数据还没取到时被当成了「宿主不支持同步」。现在把「不知道」和「不可用」分成两态。

**目标做完后再提新需求时主动提醒**

- 以前「目标已完成 + 用户又提新活」只在模型真要动手时拦一下，**从不在对话里说任何话**。现在会在用户发新话的那一轮主动说一句：这条目标已经做完了，你现在说的是新的，先说清是重开旧里程碑还是加新的。
- 这个判断只用账本做本地计算，不经过路由抽取模型——模型没跑或超时也会照常提醒。

**设置页**

- 二审设置里说明「只用代码核对」和「加上大模型复核」的区别。
- 路由抽取模型的说明改为推荐配置小模型以节省成本，并把默认值改为跟随二审主模型（**已经保存过的配置不会被覆盖**）。模型要求：能稳定输出规定 JSON、响应快、优先非推理模型。

### English

This is the first published release of the plugin (`0.1.0` was never published). It gives a session a goal contract — what to deliver, what may be touched, what must not be touched, and what counts as done — and records every change in an append-only ledger.

**Goals and milestones**

- The panel's "what changed recently" is now the **goal and milestone change ledger**, and it records only changes to the goals and milestones themselves. Briefings, diagnostic samples and reconciliation markers no longer appear there — previously they leaked into the ledger as "raw technical text".
- The legacy "contract details" sub-tab and the legacy ledger card are removed; only the new three-column dashboard remains.
- The objective in the first column is prefixed with "Current goal:" and wraps instead of being truncated.

**Sync button**

- Two new states: "no goal yet" and "loading". The button no longer pretends it can sync when no goal exists, and no longer flashes "cannot sync" while the state is still loading.
- Button font size in the right-hand status bar now matches the objective text.
- The duplicate sync button in this area is gone (the sync entry point stays above the input box).

**Two status-display bugs fixed**

- **The button kept saying "done" after the whole goal was replaced**: the check used the latest `phase` event in the ledger, which still said `complete` after `goal_amend` replaced the acceptance items. "Done" now depends on the current contract only — a stale `complete` phase is ignored while the contract still has unchecked items.
- **"Cannot sync" flashed briefly**: a state that had not loaded yet was treated as "the host does not support sync". "Unknown" and "unavailable" are now separate states.

**A nudge when new work arrives after the goal is done**

- Previously the plugin only intercepted tool calls when a finished goal received new work; it never said anything in the conversation. It now speaks up in the turn where new work arrives: this goal is finished, what you just said is new — decide whether to reopen a milestone or add one.
- This decision is computed locally from the ledger, never through the route-extraction model, so it still fires when that model is unavailable.

**Settings**

- The review settings explain the difference between code-only verification and adding an LLM review pass.
- The route-extraction model hint now recommends a small model to save cost, and defaults to following the main review model (existing saved configuration is never overwritten). Requirements: reliable JSON output, low latency, prefer a non-reasoning model.
