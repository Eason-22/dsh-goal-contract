# 2026-12-08 · sentinel 重构：离线回放实测（空转差异 + 验收拒绝分类）

> 任务单：t30。用**真实桌面历史**（只读副本）重算新判定，逐条列出与老判定的差异。
> 全程不写老账本：跑前跑后对 3501 个文件比 sha256，实测**内容被改写 0 个**。

## 0. 结论速览

| 项 | 读数 |
|---|---|
| 重算 idle-audit 行数 | **2058** |
| 其中老引擎当时被关掉（不参与比较） | 211 |
| route-gate 唯一挂起 mark | **2272**（已结算 1388 / 未结算 884） |
| 被新挂起顶替（superseded） | 150 |
| **差异总条数** | **1104**（空转 1046 + 捕获 58） |
| 可解释比例 | **1104 / 1104 = 100%** |
| ledger 分片 / 总行数 | 3499 个 / 55806 行 |
| **reject 条数** | **2536**（坏行 0） |
| 四类主分类合计 | **235（9.27%）** |
| 真失败 `real-failure` | **1417（55.9%）** |
| 不可分类 `unknown` | **359（14.2%）** |
| 只读证明 | 3501 个文件，**内容被改写 0** |

两个最值得看的数字：

- **`evidence-mismatch` 150 条（5.91%）** —— 历史上「证据跟验收条对不上」的次数；
- **`continuation-evidence` 58 条** —— 老口径判定「这句没处理、挂起」，但同一会话之后**其实有推进**。
  这 58 条就是老捕获提醒最典型的一类误报（要求「回写结算」才算处理）。

---

## 1. 怎么跑的（命令原文）

```bash
# 契约里的两条 verify
node --test test/sentinel-replay.test.mjs          # → tests 35 / pass 35 / fail 0
node scripts/sentinel-replay.mjs --limit 20 --dry-run   # → exit 0

# 全量（产物落 .work/sentinel-replay/）
node scripts/sentinel-replay.mjs
node scripts/accept-replay.mjs
```

输出文件（**只落这两处**，`git status` 里也只多这两块）：

| 文件 | 大小 | 内容 |
|---|---|---|
| `.work/sentinel-replay/diff.jsonl` | 699 KB | 1104 条差异，每行 `{kind,sessionId,at,old,new,reason,explain,note,…}` |
| `.work/sentinel-replay/summary.md` | 3.5 KB | 条数、可解释比例、推进证据强度、只读证明、口径与局限 |
| `.work/sentinel-replay/accept.jsonl` | 2.3 MB | 2536 条 reject 的分类 + 置信度 + 是否占补证次数 + 三条建议 |
| `.work/sentinel-replay/accept-summary.md` | 17 KB | 四类分布、细分类分布、不可分类清单、验收排行、只读证明 |

---

## 2. 回放 A：空转 / 捕获差异

### 2.1 重算口径（**必须先读这段，否则差异清单会被读错**）

idle-audit 每行只带老判定自己的中间量，**没有**原始的每轮工具调用 / 正文 / 用户输入。
所以「这一轮有没有推进」只能靠两条间接证据还原（任一成立即算推进）：

1. `noProgressRounds` 比上一行**变小** ⇒ 老引擎自己的计数器被清零 = 这轮有进展；
2. `milestones` 里 done 的条数**增加** ⇒ 这轮确实勾掉了里程碑。

### 2.2 第一版踩的坑（**已修，值得记下来**）

第一版回放把每一轮都当 `userInput: false`（因为我拿不到这个字段），
于是 `idle-v2` 的**层3-③「连续自说自话」在 1246 条上命中**，
产出 1325 条差异、其中 1208 条被标成 `new-stricter`（"要人工看"）。

**那是回放自己造出来的假空转，不是新判定更严。**

修法不是换个分类名糊过去，而是**把这条判据主动关掉**（`REPLAY_IDLE_OPTIONS.selfTalkMin = Infinity`），
理由写进代码：**拿不到的数据不猜**。修完差异从 1325 → 1104，层3 归零。

> 这条留在这里是因为它会再犯：任何「回放既有审计」的尝试都会遇到
> 「某个判据需要的字段审计里没有」——正确做法一律是关掉它，不是默认成 false/0。

### 2.3 差异分布（修完的真实读数）

| 原因分类 | 条数 | 含义 |
|---|---|---|
| `new-stricter` | 1026 | 长窗满了且燃烧率过阈值（迟滞档阈值降到 0.3）—— 真差异 |
| `continuation-evidence` | 58 | 挂起之后有推进（续作证据）—— 老口径要求回写结算才算处理 |
| `new-laxer` | 20 | 老判空转、新没判 —— 新口径放过了 |

推进证据强度（人工看差异前先看这一列）：

| 还原方式 | 条数 | 强度 |
|---|---|---|
| `counter+milestone` | 691 | 强（用了老引擎自己的 `noProgressRounds`） |
| `milestone-only` | 355 | **弱**（早期审计行没有计数器字段，只能靠 done 数变化） |

### 2.4 我抽查过 `new-stricter` 的数值

标「要人工看」的条目**必须带判定依据**，否则"人工看"等于让他重跑一遍。
每条差异都带 `burnRate` / `longWindow` / `shortWindow` / `oldNoProgressRounds` / `progressEvidence`。抽查：

```json
{"at":"2026-12-03T12:25:58.209Z","burnRate":1,"long":{"rounds":8,"noAdvance":8,"rate":1},
 "short":{"rounds":1,"noAdvance":1,"rate":1},"oldWhy":"debug:struct-has-own-work"}
```

另有 5 条 `burnRate` 只有 0.5 却仍判 idle —— 那是**迟滞档**（`burnActive` 为真时阈值降到 0.3），
`idle-v2` 的 reason 里明写「阈值 0.3」，不是标错。

---

## 3. 回放 B：历史 reject 分类

### 3.1 四类主分类（§15.4）

| 主分类 | 条数 | 占比 |
|---|---|---|
| `env` 环境失败 | 44 | 1.74% |
| `brittle-evidence` 证据太脆 | 41 | 1.62% |
| `evidence-mismatch` 证据对不上 | 150 | 5.91% |
| `unprovable` 压根判不了 | 0 | 0.00% |
| **合计** | **235** | **9.27%** |

### 3.2 其它细分类

| 细分类 | 条数 |
|---|---|
| `real-failure` **真失败** | **1417** |
| `unknown` **不可分类** | **359** |
| `implementation-detail` 写成实现细节 | 285 |
| `repeat-evidence` 同一证据重交 | 204 |
| `compound` 一勾勾几条 | 22 |
| `reviewer-down` 验收员自己挂了 | 13 |
| `acceptance-replaced` 验收被改过 | 1 |

### 3.3 两条必须说清的

1. **`unknown` 359 条不代表真失败。** 分类器的口径是「读不出来就落 unknown」，
   绝不把「无法判定」当成「模型没干好」。清单在 `accept-summary.md` 第四节。
2. **`real-failure` 1417 条（55.9%）才是模型真没干好的**——这批不该被新口径洗白。
   四类主分类只占 9.27%，说明新验收机制要消灭的误报是**少数但真实存在**的那一撮。

---

## 4. 只读证明（本单的红线）

脚本自己在跑前跑后对**受保护文件**取整文件 sha256，判定分三档：

| 判据 | 含义 | 实测 |
|---|---|---|
| 整文件 sha256 相同 | 没动过 | **3501** |
| 变长 + 旧前缀逐字节不变 | 只可能是宿主自己在尾部追加 | **0** |
| 变短 / 前缀变了 | 有人改写了内容 ⇒ **exit 3** | **0** |

结论：**✅ 只读守住，老账本一个字都没被改。**

> 为什么不直接「比哈希」：桌面实例一直在跑，它会自己往 `idle-audit.jsonl` 追加新判定。
> 只比整文件哈希会把「宿主自己写」误判成「我们写了」。
> 前缀比对把这两件事分开，**比单纯比哈希更严**。

---

## 5. 局限（换个人接手前必须知道）

1. **层3 在回放里没有发言权。** 四条层3 判据都需要 `calls`/`results`/`userInput`，审计行里没有。
   ⇒ 回放实际只能验证**层4（双窗燃烧率）**与层1/层2 需要的里程碑状态。
   这不是偷懒，是**不拿回放去断言自己验证不了的判据**。
2. **`milestone-only` 那 355 条的「没推进」可能被高估**（早期行没有计数器）。
   `diff.jsonl` 里用 `progressEvidence` 字段逐条标出，人工看先看这列。
3. **`--limit` 是「先截断再算」**，不是「算完再切」：`--limit 20` 只重算前 20 行。
   所以 limit 模式下的比例不能当全量结论。
4. **会话日志默认不读**（`~/.dsh/sessions` 实测 4.6 GB）。回放要的证据已经全在审计行里，
   读它既慢又不增加哈希证明的强度。要读得显式传 `--sessions-dir`，且脚本不拿它当判据。
5. **老账本仍在被桌面实例写**：两次全量跑之间 `idle-audit` 从 2057 → 2058 行。
   本报告的数字是**跑那一刻**的读数，不是冻结值。

---

## 6. 怎么重跑

```bash
cd plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e

# 单测（35 例：形状 / 只读守卫三态 / limit / dry-run / 分类 / 端到端）
node --test test/sentinel-replay.test.mjs

# 只看不算（不写盘，打印 summary）
node scripts/sentinel-replay.mjs --limit 20 --dry-run

# 全量出清单
node scripts/sentinel-replay.mjs
node scripts/accept-replay.mjs

# 换夹具（单测就是这么跑的，一个字节都不碰真账本）
node scripts/sentinel-replay.mjs --state-dir <夹具目录> --out-dir <临时输出>
```

退出码：`0` = 正常（**有差异也是 0**，差异是结果不是错误）；`3` = 只读守卫失败；`4` = 入参错。

---

## 7. 产物清单

| 路径 | 说明 |
|---|---|
| `scripts/sentinel-replay.mjs` | 回放 A（空转/捕获），781 行，导出纯函数供单测 import |
| `scripts/accept-replay.mjs` | 回放 B（reject 分类），复用 A 的只读守卫与入参解析 |
| `test/sentinel-replay.test.mjs` | 35 例：形状 / 只读守卫三态（没变·追加·改写·截短·删除）/ limit / dry-run / 分类 / 端到端 |
| `.work/sentinel-replay/diff.jsonl` | 1104 条差异 |
| `.work/sentinel-replay/summary.md` | 回放 A 报告 |
| `.work/sentinel-replay/accept.jsonl` | 2536 条 reject 分类 |
| `.work/sentinel-replay/accept-summary.md` | 回放 B 报告 |
