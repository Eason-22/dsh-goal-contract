# t94 · WSL 托管 web 实例复验（t93 修复后）：F1 / F2 / F3 + 偏差单 + ①③⑤⑥

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

- 实测人：ver-3b（**只做实测取证**，未改任何源码/测试）
- 实例：WSL 托管 web `http://127.0.0.1:5601`（**只测 web**；桌面端/主工作树/profile 未动；**未清账本、未再重启宿主**）
- 工作树：`plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e`
- 日期：2026-12-08 23:16 ~ 23:41
- 取证物：`.work/t94/round-01..09.mjs`（9 个 ego 脚本）+ `.work/t94/shot-*.png`（12 张截图）+ `.work/t94/session-ledger.mjs` / `sig-compare.mjs` / `guard-probe.mjs` / `block-chain.mjs`（只读账本探针）
- **我的会话账本（按 sessionId 过滤，只认这一个）**：`session-f8523f87-b4b5-40cc-98cf-067d5220c260.jsonl`

> ★ **环境说明（队长已知）**：本轮开头发现 t87（ver-2）/ t90（ver-1b）与我在**同一个目标契约会话**里（他们的提示词落进了我的会话、把目标整个改了，账本 session-04296948… 里混着两家的条目）。队长让 ver-1b/ver-2 停手后，我**新建了一个干净会话**（`session-f8523f87…`，账本里只有我的条目），本报告的所有读数都出自这个会话（逐条按 sessionId 过滤）。

---

## 0. 前置核对

| 判据 | 读数 |
| --- | --- |
| pid 晚于源码 | `220031`，`ps -o lstart=` = **Tue Dec 8 23:17:15 2026**；t93 的 `src/ledger.js` / `src/tools.js` mtime = **23:14:45** ⇒ 进程在修复之后起 |
| pid 稳定 | 6 秒间隔两次读数均 220031 |
| token 现读 | 启动日志最后一行 `dsh web: http://127.0.0.1:5601/?token=XbLRRQqoPmOkg8A495Muak8nh7Ub2AcOF3bK6qP1tTo`（`access.json` 仍是陈旧值，**按队长指示以启动日志为准**）；带该 token 请求根路径 → **303** |
| dist 已重建 | `node src/client.js` → 921632 字节，源哈希 `8094d0748b1bab3a`；`node scripts/check-client-build.mjs` → 退出 0；dist mtime 23:16:43 > src/client.js 19:45:43 |
| inode 证明是工作树 | 工作树 `src/ledger.js` inode `45317471252604231` ≠ 主工作树 `26740122789594924`；profile 软链 → 工作树 |
| **检测器模式 = active** | 读 `sentinel/config.json` 发现 **mode=legacy**（别人在 23:21:13 切的）⇒ 按队长指示**用面板自己的「检测器」卡**切回：卡片原文「当前模式：老判定」→ 点「切到新判定」→ 卡片原文「当前模式：新判定」；再读 config.json = `{"mode":"active","updatedAt":1796743865393}`（23:31:05）。**测完保持 active** |
| 合同 Verify 命令 | `node --test test/accept-diagnosis.test.mjs test/acceptance-preflight.test.mjs test/accept-env-failure.test.mjs test/acceptance-reviewer.test.mjs test/accept-evidence.test.mjs` → **47/47 绿** |

---

## 1. 逐条判据

### F2 真机（记账插入不再打断补证链 ⇒ 连续计数到第 2 次并 escalate + 登记偏差单） —— ✅ **pass**

**触发**：同一轮里连续三次 `goal_item(accept, index=2, evidence=[{kind:'command', command:<三条不同命令>}])`，三条命令都跑不通（文件不存在）。中间插件照常写 `action` / `route` 记账。

**返回原文（模型贴出）**：
- 第 1 次：`这是第 1 次被拒（超过 2 次只会记一条欠账，不会拦你继续试）。`
- 第 2 次：`这是第 2 次被拒（…）。`
- 第 3 次：`这是第 3 次被拒（…）。`
⇒ **计数正常递增**（t89 真机上这里会从 2 掉回 1）。

**账本（我的会话，按 sessionId 过滤）**：
```
4020469 | reject | node --test test/t94-missing-b.test.mjs | exit=1
4020538 | route  | 捕获未裁决自动流转…（记账记录，**不再打断链**）
4025669 | owe    | 验收《t94 插件版本号能被 node -v 打印出来》已连续补证 2 次未通过（不会锁死，留意即可）
4025710 | reject | node --test test/t94-missing-c.test.mjs | exit=1
4025711 | deviation | 正式偏差单：补证锁死：验收条《t94 插件版本号能被 node -v 打印出来》连续 3 次未通过｜最近一次分类 real-failure（…这次拒绝算模型的。）
```
**偏差单 accept 锚点**：`{"index":1,"checked":false,"text":"t94 插件版本号能被 node -v 打印出来","evidence":"","exitCode":-1}` ✔

### F3 真机（连续两次环境类失败仍显示「第 1 次」，不涨计数、不 escalate） —— ✅ **pass**

**触发**：同一轮里连续两次 `goal_item(accept, index=2, command=t94-no-such-binary-one|two --version)`（都返回 127）。

**返回原文**：两次都是 `这是第 1 次被拒（超过 2 次只会记一条欠账，不会拦你继续试）。`，且两次都是
`【为什么勾不上】env（置信度 high）：退出码 127 —— 命令没跑起来（命令不存在/缺依赖/被中止），这是**环境问题**，不是「活没干」。｜★ 这次不算补证失败（不占补证次数）。`
⇒ **计数不涨**（t89 真机上这里是 1 → 2）；返回里**没有** milestoneLock / deviation / 出路 A/B/C。
**账本**：两条 exit=127 的 reject 都留痕（属 F4 已说明的两支之一），但**没有**因它们产生偏差单。

### F1 真机（同一证据原样重交 ⇒ 判 repeat-evidence、不再重跑命令、不再新增 reject） —— ⚠️ **部分通过（机制半修）**

**已成立的部分**：
- **指纹真的写进账本了**（t93 F1 的白名单修复生效）：本会话 9 条 reject **全部**带 `evidenceSignature`，例如 `"command:node --test test/t94-missing-a.test.mjs"`。
- **诊断判对了**：第 2 次同一条证据交上来，返回是
  `【为什么勾不上】repeat-evidence（置信度 high）：这条证据跟上一次**原样重交**（没跑新东西）—— 该拒，得交一条新证据。`

**没成立的部分**：
- **命令仍然被重跑**：第 2 次提交同一条证据后，返回里**仍然有本次真实输出与退出码**
  （`stderr：Could not find 'test/t94-missing-d.test.mjs'`，退出码 1）—— 模型当场如实报了出来：「第 2 次虽然被标为「原样重交」，但它仍然实际执行了命令」。
- **账本仍然多了一条 reject**：`node --test test/t94-missing-d.test.mjs` 在账本里有**两条**指纹相同的 reject（`t94 插件的设置页能打开并显示检测器卡片`）。

**根因（源码 + 探针双证）**：
- 「原样重交」闸在 `src/tools.js:6722`：`if (evidenceWasRejected(historyEntries, zeroIndex, milestoneIdForLock, args?.evidence ?? evidence)) { … }`，
  而它的**外层块是 `src/tools.js:6692` 的 `if (escalated) {`**（块链探针 `.work/t94/block-chain.mjs` 输出：`6475 handleAccept ← 6692 if (escalated) ← 6722 evidenceWasRejected`）。
  ⇒ **这条闸只在补证次数已经到上限（escalated）时才会被评估**；没到上限时，同一条证据再交一次照样跑命令、照样再写一条 reject。
- 而**每次失败**的报文里都写着「原样重复同一条会被直接退回（不跑命令、不调二审）」⇒ 这句承诺在未到上限时**是假的**。
- 闸的**逻辑本身是对的**（不是指纹口径问题）：用真机账本喂给插件自己导出的 `evidenceWasRejected`，
  `.work/t94/guard-probe.mjs` 输出：模拟「第 2 次调用当时的历史」时 `evidenceWasRejected(history, 2, '', [{kind:'command',command:'node --test test/t94-missing-d.test.mjs'}])` = **true** ⇒ 只要闸被评估到，它会拦。
  （`sig-compare.mjs` 也逐字比过：账本里存的 `"command:node --test test/t94-missing-d.test.mjs"` 与原始载荷算出的指纹**完全相等**。）

**另一条观察（次要）**：补证计数是**按验收条分开**的，碰过别的验收就会归零（t83 的口径）。
实测：在我用第 2 条验收做完 escalate 之后，又去勾了第 1 条（触发了二审），再回头勾第 2 条时计数回到「第 1 次被拒」⇒
「连续被拒」是**同一验收条上、且中间没有别的验收条插进来**才算连续。

### 偏差单：账本出现 kind=deviation，面板可见并可展开 —— ✅ **pass**

- **账本**：`kind='deviation'` 1 张（reason 含「补证锁死：验收条《t94 插件版本号能被 node -v 打印出来》连续 3 次未通过｜最近一次分类 real-failure…」；accept 锚点 index=1 + 验收原文）。
- **面板 snapshot 原文**：
  ```
  text "正式偏差单（1 张）"
    button [ref=85, loc=role:button[name="展开"]]
    text "待复审"
  ```
- **点「展开」后**：
  ```
  text "正式偏差单（1 张）"
    button "收起"
    text "补证锁死：验收条《t94 插件版本号能被 node -v 打印出来》连续 3 次未通过｜最近一次分类 real-failure（…这次拒绝算模型的。）"
    text "待复审"
    container
      text "补偿证据：已提交过的最强证据：命令：node --test test/t94-missing-c.test.mjs"
      text "期限：23:33"
  ```
  ⇒ **原因 + 状态 + 补偿证据 + 期限都在**（截图 `shot-11-panel-diagnosis-and-deviation.png` / `shot-12-deviation-expanded.png` / `shot-13-deviation-expanded-full.png`）。
- **账本载荷**：`deviation` 字段齐全 —— `{"reason":"补证锁死：…","compensation":"已提交过的最强证据：命令：node --test test/t94-missing-c.test.mjs","dueAt":1797348825711,"status":"open","createdAt":1796744025711}`
  ⇒ `dueAt` = 2026-12-15T15:33:45Z（**登记后 7 天**，面板那句「期限：23:33」就是它）。
  顶层还有 `accept` 身份锚点 `{"index":1,"checked":false,"text":"t94 插件版本号能被 node -v 打印出来","evidence":"","exitCode":-1}`。

### ① 被拒诊断（徽标 + 为什么 + 三步）、③ 复合验收预检、⑤ 二审原因、⑥ 无错误条 —— ✅ **pass**

**① 面板「勾不上诊断」三条行（snapshot 原文）**：
```
heading text "勾不上诊断"
  container → text "真没干完" / text "t94 插件版本号能被 node -v 打印出来"
             text "证据命令真的跑了并失败了 —— 这次算没干完。"
             list_item "这次拒绝算模型的：证据证明事情还没做成。"
               text "补证：把活做完再跑一次同一条命令，把真实输出与退出码重新交上来"
               text "goal_item ｜ action: 'accept'；evidence: [{kind:'command', command:'<同一条命令>'}]（这次要先真的跑通）"
             list_item "标准确实写错时才走这条；活没做完就别改标准。"
               text "改措辞：若验收标准本身写错了 → 改写成能证明的标准"
               text "goal_contract ｜ action: 'amend'；acceptance 里改写这一条（每条只写一个可观察行为）"
             list_item "弃是正式出路之一，但要先跟用户说清。"
               text "弃：确认这条本轮不做 → 经用户点头后从验收里去掉"
               text "goal_contract ｜ action: 'amend'；从 acceptance 里去掉这一条（需要用户点头）；reason 写清为什么这轮不做"
  → 第二行同款（验收第 3 条）
  → 第三行：text "验收写太硬" / text "t94 装插件后 node -v 能输出版本号并且插件面板能打开"
             text "一条验收里塞了多件事，拆成多条里程碑各自判。"
             三步：补证（goal_item） / 改措辞（goal_contract） / 弃（goal_contract）
```
⇒ 徽标 + 一句为什么 + 三条带工具名与参数的下一步，**三类徽标**（真没干完 / 验收写太硬）都在。

**③ 复合验收预检（declare 返回原文）**：
```
⚠ 可证伪预检：有 1 处以后可能勾不上（**只是提醒，这次声明已经生效**）：
  - 验收条 #1·compound：把「t94 装插件后 node -v 能输出版本号并且插件面板能打开」拆成多条里程碑：每条只写一个可观察行为…
    改法：goal_contract（action: 'amend'；acceptance 里把这一条拆成 milestones: [{id:'m1', title:'…'}, {id:'m2', title:'…'}]）
```

**⑤ 二审 insufficient 原因可执行**（`echo hello`，退出码 0 ⇒ 二审介入）：
```
证据都跑通了（1 条），但**验收员说这些证据不够**，所以这条里程碑仍算未完成（没有写入账本）。它的理由：
echo hello 与 node 版本、插件面板无关；缺跑 node -v 的版本行与打开面板的读数
```
⇒ **缺哪条读数**（node -v 的版本行、打开面板的读数）**和要跑的命令（node -v）**都在。
（比 t89 那次略短：这次没写成「请分别跑 `node -v` 贴版本号行」那样完整，但 `node -v` 这个命令本身在理由里。）

**⑥ 无错误条**：每一轮面板 snapshot 扫 `错误|异常|cannot |Error|error:|失败：|未授权|authentication` ⇒「(没有错误条)」。

---

## 2. 结论（逐条 pass / fail / 未证）

| 判据 | 结果 |
| --- | --- |
| F1 真机：同一证据原样重交直接判 repeat-evidence，**不再重跑命令、不再新增 reject** | **部分通过**：判 repeat-evidence ✔、指纹入账 ✔；但命令仍被重跑、账本仍多一条 reject ✘ —— 闸被关在 `if (escalated)` 里（src/tools.js:6692→6722），未到补证上限时不评估 |
| F2 真机：有 route/action 记账插入时，连续两次 reject 仍到「第 2 次」并 escalate/登记偏差单 | **pass**（1→2→3 次；escalate 后账本出现 `kind='deviation'`） |
| F3 真机：连续两次环境类失败仍显示「第 1 次」，不增加补证次数、不 escalate | **pass**（两次都是「第 1 次被拒」，无偏差单） |
| 偏差单：账本出现 kind=deviation，面板可见并可展开 | **pass**（1 张；面板「正式偏差单（1 张）」+ 待复审 + 展开后见原因与补偿证据） |
| ① 被拒诊断、③ 复合验收预检、⑤ 二审原因、⑥ 无错误条 | **pass**（四项全部有 snapshot 原文） |
| 先重启实例、token 从启动日志现读、pid 晚于源码、dist 重建、inode 证明工作树；只测 web | **pass**（pid 220031@23:17:15 > t93 23:14:45；token 取自启动日志并 303；dist 重建退出 0；inode 证明工作树；**只测 web**，桌面/主树/profile 未动；**检测器已切回 active 并留在 active**） |

**总评**：t93 的三条修复，**F2 / F3 在真机上完全成立**；**F1 只修了一半** —— 指纹终于入账、诊断终于判成 repeat-evidence，但「不再重跑命令 / 不再新增 reject」这条**机制**因为闸被关在 `if (escalated)` 里而没有生效，而失败报文仍向模型承诺「原样重复同一条会被直接退回（不跑命令、不调二审）」。

**建议下一轮（最小改动）**：把 `src/tools.js:6722` 的「原样重交」闸**移出 `if (escalated)` 块**（它只需要 history + 指纹 + index/milestone，不需要锁上下文），并补一条真机回归：同一条证据连交两次 ⇒ 第 2 次返回「没有执行命令、也没有调二审」、账本 reject 条数不变、不新增偏差单。

---

## 3. 跑过的命令（可复现）

```bash
cd plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e
node --test test/accept-diagnosis.test.mjs test/acceptance-preflight.test.mjs test/accept-env-failure.test.mjs test/acceptance-reviewer.test.mjs test/accept-evidence.test.mjs   # 47/47
node src/client.js                                   # dist 重建（921632 字节，源哈希 8094d0748b1bab3a）
node scripts/check-client-build.mjs                  # 退出 0
wsl.exe -d Ubuntu-22.04 -- cat /home/fg/.dsh/storages/dsh-goal-contract/sentinel/config.json   # 模式（切回后 = active）
wsl.exe -d Ubuntu-22.04 -- grep -a 'dsh web: http' /home/fg/dsh-web-supervisor.log | tail -1     # 权威 token
wsl.exe -d Ubuntu-22.04 -- ps -o pid=,lstart= -p <pid>
node .work/t94/session-ledger.mjs     # 我的会话账本（按 sessionId 过滤）
node .work/t94/sig-compare.mjs        # 账本指纹 vs 原始载荷指纹（逐字比）
node .work/t94/guard-probe.mjs        # evidenceWasRejected 用真机数据问「会不会被识别」
node .work/t94/block-chain.mjs       # 闸所在的块链（证明它被关在 if (escalated) 里）
ego-browser nodejs -e "await import('file:///C:/…/.work/t94/round-01.mjs')"   # …round-09.mjs
```
