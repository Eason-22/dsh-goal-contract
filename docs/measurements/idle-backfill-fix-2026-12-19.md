# dsh-goal-contract 0.5.5 实测交付报告（补记等待态修复）：子代理还在跑时，不再误发空转提醒

- **最终交付结论：通过（Windows 全量全绿；Linux/WSL 目标用例已转绿，但 Linux 整包仍有 3 条既有平台缺口，不宣称 Linux 全绿）**。审查 t19 通过；验证 t20 / t21 / t22 完成且无阻断；t24 补齐多会话隔离回归；t25 只改测试修好跨平台「超时」子用例；t26 在 WSL2 真跑复验完成。**未提交、未推送、未发布。**
- 被测版本：`dsh-goal-contract` **0.5.5**（worktree `plugins/dsh-goal-contract/.agents/worktrees/dsh-70bf661c-ccea`，基线 commit `de351d8`，本轮**未再抬版本**）；对照基线为主检出未改动的 **0.5.4**。
- 报告日期：2026-12-19。本报告是 `CHANGELOG.md` 中 0.5.5 补修条目引用的 `docs/measurements/idle-backfill-fix-2026-12-19.md`。

> **部署状态更新（2026-12-19 10:51，报告收口之后）**：按用户选择 A，本报告收口时的 0.5.5 已验证内容已本地提交（commit `1536ff9`）并快进合入桌面加载的主检出，工作树与主检出 `src/index.js`、`src/detect-runtime.js` 哈希一致、`package.json` 为 0.5.5；桌面 profile 链接指向该主检出，宿主已检测到清单变化并**自动重启加载 0.5.5**（重启发生于 2026-12-19T02:51:52Z，本会话已恢复）。**仍未推送、未发布 npm**。因此：下文正文中所有“未提交 / 未合并 / 桌面仍 0.5.4 / 修复尚未在桌面生效”等表述均为**报告收口时刻**的交付边界与历史状态记录；**当前桌面宿主实际加载的是 0.5.5**，本报告的验证读数未改写，新增的只是这条部署事实。

## 先用大白话说清楚

**原来为什么会误报。**

插件在「一个回合结束」时判断这一轮是不是空转。按既有规则：只要主会话名下还有子代理正在跑，就应该命中**第 1 层等待态**——不提示、不判空转、不停目标。正常收尾的回合一直会去读「正在运行的子代理数」，所以没有问题。

但有一种回合是**被用户打断的**：宿主没有发回合结束事件，插件会在**下一条用户消息到来、新回合开始前**把上一轮「补记」掉。这条补记路径此前**没有把「正在运行的子代理数」带下去**，判定时便按 0 处理 ⇒ 跳过第 1 层等待态，继续往下判成「层3 同一报错反复」⇒ 子代理明明还在跑，却收到一条空转提醒。用户当前桌面宿主（0.5.4）的真实审计里，正常收尾回合是 `layer1 / waiting / continue`，而被补记的 turn 15 / 16 / 18 / 19 / 23 全是 `layer3 / idle / hint`，证据还写着「同一动作→同一报错反复 3 次：agent_teams_status…」。

另外，0.5.4 还有「命令退出码非 0 也算工具失败」的旧口径，会放大正常命令被判失败/空转；那一部分已在上一轮 0.5.5 修复（见 [round-control-fix-2026-12-19.md](round-control-fix-2026-12-19.md)，其原始读数代表补记修复前的状态，本报告不改写它）。

**现在你会看到什么变化。**

- 子代理正在跑时，不管是正常收尾，还是**被打断后补记**的回合，都判**第 1 层等待**、`action=continue`：**不发空转提醒、不升级、不停目标**。
- 补记回合里其它合法的提醒不受影响：例如「【未处理的消息】」仍照常注入（测试与回放都核对了原文与审计）。
- 子代理全都不在跑（`running=0`）时，检测器**没有被关掉**：补记回合仍按原规则判层3 并给空转提醒。
- 读取子代理状态**抛错 / 宿主没有这个服务 / 超时**时一律 **fail-open**：照常判空转、给提示，**不冒充等待**，也不会把 pre-step 拖死（超时上限 3000ms）。
- 普通**不需要补记**的 pre-step **不会多查子代理**；只有确实要补记的那一次才按需读取。代价是：只有当「确实要补记」且「宿主子代理服务挂起」同时发生，这一条 pre-step 最坏多等约 3 秒（有硬上限，详 §七）。
- 仍**没有在用户当前桌面会话生效**：桌面 profile 还指向主检出 0.5.4（未合并/未切换/未重载/未发布），桌面里的实际行为仍是旧版——桌面用户现在仍会看到旧误报，详见 §七。

### 用户视角变化（一眼看懂）

| 场景 | 修复前（0.5.4 / 本轮修复前） | 修复后（0.5.5 含补记修复） |
| --- | --- | --- |
| 子代理在跑，回合正常收尾 | 第1层等待，不提示 | 仍第1层等待，不提示（未回归） |
| 子代理在跑，上一轮被用户打断、下一句话触发补记 | **误判层3 空转，注入空转提醒**（真机审计 turn 15/16/18/19/23 为证） | **第1层等待 / continue，不注入空转提醒、不升级、不停目标** |
| 补记回合 + 子代理全不在跑（0） | 命中层3 空转并提示 | 仍命中层3 空转并提示（检测器没被关） |
| 补记回合 + 读子代理状态失败/超时 | 照常判空转给提示 | 仍 fail-open 判空转给提示，**不冒充等待**；超时封顶约 3s |
| 补记回合 + 非树根成员（成员/子代理自己的会话） | 不采用该来源，照常提示 | 仍不采用该来源，照常提示 |
| 补记回合等第1层等待时，有合法「未处理的消息」提醒 | 合法提醒本来就会注入（但同时误判空转） | 合法提醒**照常注入**，同时 idle 判等待、无空转提示 |
| 普通不需要补记的 pre-step | 不查子代理 | 仍不查子代理（零额外查询） |

---

## 一、关口核对：审查与三项验证（含跨平台补修/复验）

| 关口（任务） | 最终结论 | 要点 |
| --- | --- | --- |
| 审查 D/E（**t19**，reviewer-2，只读） | **pass（无阻断）** | 根因闭环：补记先只读问 `willBackfillInterruptedTurn`，仅 true 时 await 同一个 `readRunningSubagentsForSentinel`（同来源/3000ms 超时/树根限制/null 降级），经 `onUserMessage(payload, {runningSubagents})` → `backfillInterruptedTurn` → `onTurnEnd`；running>0 时层1 waiting/continue、不注入空转提示，合法「未处理的消息」仍注入；按需读取、旧调用形状兼容；等待态/四层阈值/失败判定/拒绝/文案/旧计数器未被触碰；t18 新测试 8/8 实跑通过。4 条 low 提醒（文档指针待产出、3s 延迟待实测、隐含前提注释、合法提醒分工）均已在后续处理或列为非阻断 |
| 验证 4（**t20**，verifier-1，独立自动回归/构建/范围） | **通过（无阻断）** | 全量 `node --test test/` exit 0：tests 3563 / pass 3562 / fail 0 / skipped 1 / duration_ms 99529.9229（这是 t24 加第 9 例之前）；关键 9 文件单跑 178/178；`node src/client.js --check` exit 0、源哈希 `6e463d65fb1bbde3`；独立自写探针 25/25 PASS；265 份测试全登记；6 条非阻断残留（R1 已由本报告关闭） |
| 验证 5（**t21**，verifier-2，真机审计前后对照 + 宿主加载证明） | **通过（1 项核心格受限）** | 修复前=用户桌面宿主 0.5.4 真实审计行（正常回合 waiting、补记回合 layer3 idle/hint+注入）；修复后=隔离真实 DSH 宿主（`.verify-t21/home`，junction→worktree，SHA256/pid/session 已证）里真派子代理 ⇒ 正常收尾回合 layer1 waiting（①真机）；核心「补记+子代理在跑」修复后在真机**造不出来**，其修复后读数来自 **②真实插件入口回放**（审计行由插件自己写）；补记 pre-step 耗时实测常规 2–15ms、服务挂起时 3020–3028ms（封顶 3000ms、fail-open） |
| 验证 6（**t22**，verifier-3，独立对抗 + 变异） | **通过（无阻断）** | 独立对抗 24 项 / 0 失败 / 0 未处理 Promise 拒绝；6 类变异全部被守（变红 2/3/4/1/6/3 条，合计 92 例回归）；唯一覆盖缺口「多会话隔离无专门用例」随后由 t24 关闭 |
| 补强测试（**t24**，implementer-3） | **完成** | 仅改 `test/idle-backfill-running-subagent.test.mjs`，新增第 9 例 **h. 多会话隔离**（A running=2 补记判等待；C 读取失败不继承 A 的数；B running=0 仍判空转给提示）；目标文件 9/9、全量 3564/3563/0/1 exit 0 |
| 跨平台修复（**t25**，implementer-3） | **完成（仅改测试文件）** | 定位 WSL2 上「d. 超时」子用例红的测试侧根因：假宿主延迟 timer 用 `unref` + 生产超时哨兵也 `unref`，无其它 ref 句柄时事件循环提前结束；同文件 `tookMs` 用墙钟易受 WSL 时钟跳变影响。改动只在测试：延迟 timer 保持 ref、`pendingTimers` 清理、`tookMs` 改用单调时钟 `performance.now()`；断言强度不变（`2500 <= tookMs < 8000`，仍断言注入 1 条空转提醒、审计 interrupted/idle/layer3/hint 等），无新增 skip、生产 `src` 未改。Windows 目标 9/9、全量 3564/3563/0/1；WSL 目标 9/9 |
| 跨平台复验（**t26**，verifier-2） | **完成（目标用例转绿；Linux 全量仍 fail 3 既有平台缺口，不宣称全绿）** | WSL2 Ubuntu-22.04 真跑：目标文件 **EXIT=0 / 9 pass / 0 fail / 3225.70ms**（此前红的 d 转绿，实测 3024.43ms）；Linux 全量 **EXIT=1 / 3564 tests / 3556 pass / fail 3 / skipped 5 / 70925.33ms**，3 条 fail 与 t21 既有平台缺口逐条相同、**新增失败 0**，d 在全量里也绿（3020.42ms）；Windows 全量 3564/3563/0/1 exit 0。工作区外变异：生产超时失效 ⇒ d 红、立即兜底 ⇒ d 红 |

**关口结论：t19 verdict=pass；t20 / t21 / t22 全部 completed 且无阻断；t24 关闭覆盖缺口，t25/t26 关闭 Linux/WSL 新用例超时红。** 当前没有未解决的阻断 findings / repair。剩余是：Linux 整包 3 条**既有**平台缺口（基线同样红、不属本轮修复范围，不宣称 Linux 全绿）、真机核心格的受限、以及用户桌面尚未加载修复版等交付边界（§七）。

---

## 二、日期、版本、环境与测什么

| 字段 | 读数 |
| --- | --- |
| 日期 | 2026-12-19（本报告最终收尾快照实跑于 10:28–10:30 Asia/Shanghai） |
| 版本 | `package.json` = **0.5.5**（本轮未再抬版本；无 BOM、严格 JSON 可解析；相对基线只改 `version` 一行）；基线 commit `de351d8`；**未发布** |
| 环境 | **真机/Windows 收尾**：Windows 桌面版 DeepSeek Harness、Node **v24.22.1**、worktree `C:\Users\Administrator\Documents\deepseek-harness\default-workspace\plugins\dsh-goal-contract\.agents\worktrees\dsh-70bf661c-ccea`；真机对照走隔离 `DSH_HOME=…\.verify-t21\home`（不动用户 `~/.dsh`），修复后 profile `verify-t21` 以 junction 指向 worktree；修复前现场是用户桌面宿主（主检出 0.5.4）。**Linux 复验**：WSL2 Ubuntu-22.04、node v24.15.0、git 2.34.1，代码复制到 WSL 原生盘 `/tmp` 副本运行（866 个被跟踪文件清单 + `git init`，副本不含原 worktree 的 `.git`）；目标测试文件与 Windows 的 SHA256 完全相同 `919c764da080…` |
| 测什么 | ① 修复前真机审计（正常收尾 waiting、被打断补记 layer3 误判）与修复后并排读数；② 隔离宿主确实加载了修复版（realpath / SHA256 / pid+session / 审计）；③ 核心格「补记 + running>0 ⇒ layer1 waiting、无空转提示、不升级不停目标」（如实标 ②）；④ 对照：running=0、读取抛错/无服务/超时、非树根成员、正常收尾、合法「未处理的消息」提醒、旧调用形状、多会话隔离；⑤ 新回归测试 9 例与「去掉修复必红」变异；⑥ Windows 全量/构建/版本/改动范围；⑦ Linux/WSL 超时子用例修复前后与整包读数（不粉饰 fail 3） |

---

## 三、怎么跑（复现命令）

```powershell
# 最终状态收尾快照（Windows worktree 原位；本报告实测）
node --test test/
node --test test/idle-backfill-running-subagent.test.mjs
node src/client.js --check

# 版本 / BOM / 严格 JSON
node -e "const fs=require('fs');const b=fs.readFileSync('package.json');console.log('BOM3:',b[0]===0xEF&&b[1]===0xBB&&b[2]===0xBF);const j=JSON.parse(b.toString('utf8'));console.log('version:',j.version);console.log('strictparse:OK');"

# 改动范围
git status --short
git diff --stat de351d8

# 真机（隔离 DSH_HOME；完整命令原文见 verify-host.md §11）
#   $env:DSH_HOME = '…\.verify-t21\home'
#   & $dsh --expose-internals $cli --profile verify-t21 headless --json "<任务>"

# ② 档回放探针（真实插件入口；修复版 / 基线各跑一次）
#   node .verify-t21\probes\probe-idle-backfill.mjs "<插件根目录>"

# Linux/WSL（副本口径；完整命令见 verify-linux.md §6）
#   wsl.exe -d Ubuntu-22.04 -- bash -lc "cd /tmp/t26b-102627 && node --test test/idle-backfill-running-subagent.test.mjs"
#   wsl.exe -d Ubuntu-22.04 -- bash -lc "cd /tmp/t26-full2-102331 && node --test test/"
```

- 真机隔离 profile 构造、原始命令与复现说明：[verify-host.md](idle-backfill-fix-2026-12-19/verify-host.md) §11。
- 独立自动验证/独立对抗探针与变异命令：[verify-auto.md](idle-backfill-fix-2026-12-19/verify-auto.md)、[verify-adversarial.md](idle-backfill-fix-2026-12-19/verify-adversarial.md)；实验目录在系统 `%TEMP%`，不进版本库。
- Linux/WSL 复验命令与副本口径：[verify-linux.md](idle-backfill-fix-2026-12-19/verify-linux.md) §2.1、§6。
- 本轮最终全量输出临时落盘 `%TEMP%\t23b-fulltest.txt`（不进版本库）；原始尾部读数已贴在下文并由本报告留档。

---

## 四、原始读数：修复前 / 修复后并排

> **证据来源档位**（全文逐条标注，不把回放写成真机）：
> - **① 真机 DSH 宿主原始事件 / 插件审计**：真实宿主进程写出的 `tool_call`/`tool_result` 事件、插件自己写的 `sentinel/audit.jsonl`、`proj-probe.log`（含宿主 pid 与 sessionId）。
> - **② 真实插件入口回放**：插件自己的 `apply()`（`agent/pre-step` / `tools/result` / `agent/turn-stopping` 钩子）+ 宿主形状的 `subagents`/`agents` 服务；输入/宿主环境是桩，**判定链在本地 Node 插件入口里跑，不是真机**；t22 的 `apply()` 用假 ctx、事件钩子为真；读数取自插件自己写的审计文件。
> - **③ 纯函数或自动测试**：只调用公开导出纯函数，或跑仓库自动测试。
>
> 真机里同一进程只有一条任务、正常收尾，没有用户打断通道与第二条用户消息；两个条件凑不齐，所以**核心格修复后只能走 ②**（原因详 §4.4）。

### 4.1 修复前真机现场：用户桌面宿主 0.5.4 的真实审计（档位 ①）

来源：`~/.dsh/storages/dsh-goal-contract/sentinel/audit.jsonl`，会话 `session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff`（就是本轮 t21 所在的团队会话）。用户桌面宿主 `~/.dsh/profiles/desktop` 的插件链接指向主检出（`package.json` version = **0.5.4**，未含本轮修复），所以这些是**修复前**读数，不等于修复后。

- 原始 24 行留档（逐行原样）：[pre-fix-desktop-audit-session-70bf661c.jsonl](idle-backfill-fix-2026-12-19/pre-fix-desktop-audit-session-70bf661c.jsonl)（实际在证据目录根下；`verify-host.md` 文字里写作 `raw/…`，见 §七书目说明）
- 抽取与分类说明：[raw/pre-fix-desktop-audit-extract.md](idle-backfill-fix-2026-12-19/raw/pre-fix-desktop-audit-extract.md)

**（a）正常收尾回合 → 第 1 层等待（正确，共 16 行）**：turn 5/6/7/8/9/10/12/13/14/17/20/21/22/25/26/28 全是 `layer:1 / verdict:"waiting" / action:"continue"`，证据为「还有 N 个子代理正在跑」。下面摘 5 行原文（含 `at` 毫秒时间戳与换算后的本地时间）：

```
turnNo 12  at=1797637380108 (07:43:00)  layer1 waiting continue  evidence=["还有 2 个子代理正在跑"]  reason="不是空转｜命中第 1 层"
turnNo 13  at=1797637517507 (07:45:17)  layer1 waiting continue  evidence=["还有 2 个子代理正在跑"]  reason="不是空转｜命中第 1 层"
turnNo 14  at=1797637540838 (07:45:40)  layer1 waiting continue  evidence=["还有 3 个子代理正在跑"]  reason="不是空转｜命中第 1 层"
turnNo 17  at=1797637945043 (07:52:25)  layer1 waiting continue  evidence=["还有 1 个子代理正在跑"]  reason="不是空转｜命中第 1 层"
turnNo 20  at=1797638327856 (07:58:47)  layer1 waiting continue  evidence=["还有 1 个子代理正在跑"]  reason="不是空转｜命中第 1 层"
```

**（b）被打断补记回合 → 第 3 层空转（误判，且注入「空转提醒」）**：这些行都带 `"interrupted":true`。

| turnNo | at（本地时间） | layer / verdict / action | evidence（原文） | reason（原文） |
| --- | --- | --- | --- | --- |
| 15 | 1797637542409（07:45:42） | 3 / idle / hint | 同一动作→同一报错反复 3 次：agent_teams_status:dtbtegdybwekeoeibtby ⇒ dxbtdudueledeadwbtbxbwbw | 第 1 次提示（连续判定 1 次）｜命中第 3 层｜本回合注入的是消息提醒（这一条没注入） |
| 16 | 1797637657191（07:47:37） | 3 / idle / hint | 同上 | 第 2 次提示（连续判定 2 次）｜命中第 3 层｜已注入 |
| 18 | 1797638027207（07:53:47） | 3 / idle / hint | 同上 | 第 1 次提示（连续判定 1 次）｜命中第 3 层｜已注入 |
| 19 | 1797638264231（07:57:44） | 3 / idle / hint | 同上 | 第 2 次提示（连续判定 2 次）｜命中第 3 层｜已注入 |
| 23 | 1797639291881（08:14:51） | 3 / idle / hint | 同上 | 第 1 次提示（连续判定 1 次）｜命中第 3 层｜已注入 |

另外 3 条带 `interrupted:true` 的审计行（turn 11 at=1797637139487 层0 not-idle；turn 24 at=1797639666346 层0 not-idle；turn 27 at=1797640103762 层0 not-idle）没有误判。同回合的 `message` 审计行显示补记确实发生（原因含「这一轮被用户打断（宿主没发回合结束事件），在下一回合开始前补记」），turn 15 的 message 行 `action:"inject"`。

**根因对应**：补记路径（`agent/pre-step` → `runtime.onUserMessage` → `backfillInterruptedTurn` → `api.onTurnEnd({interrupted:true})`）原先**没有把「正在运行的子代理数」传下去**，`detectIdleV2` 按 0 处理 ⇒ 跳过第 1 层等待态，继续往下命中层3。t17 修的就是这条接线。

### 4.2 修复后：隔离真实 DSH 宿主加载的是当前 worktree（档位 ①，宿主侧证据）

| 证据 | 读数 |
| --- | --- |
| 隔离 DSH_HOME | `C:\Users\Administrator\Documents\deepseek-harness\default-workspace\.verify-t21\home`（**不是**用户 `~/.dsh`） |
| 隔离 profile | `…\.verify-t21\home\profiles\verify-t21`；`node_modules/dsh-goal-contract` 是 junction，`realpath` = `…\.agents\worktrees\dsh-70bf661c-ccea`（== 修复后 worktree，**true**） |
| 用户桌面 profile | `C:\Users\Administrator\.dsh\profiles\desktop` **未改**，链接仍指向主检出 0.5.4 |
| 源文件 SHA256（修复版 vs 基线） | `src/index.js` `1523d08b1dd6…` vs `7508b4a36f67…`；`src/detect-runtime.js` `5d9a3cf158aa…` vs `3a7579ea973d…`；`src/idle-v2.js` `19f3100f7a60…` vs `1944ff1e360e…`；`src/activity.js` `a332989a8b73…` vs `7a6d80426f9c…`；`src/interrupt.js` `fb1404c3641f…` vs `2d9d6d257acb…`；`package.json` `0a027008bf83…` vs `bbefbdfe441a…` |
| 版本 | 修复后 `package.json` = **0.5.5**；基线 = **0.5.4** |
| 宿主进程确实挂载插件 | 插件自己写的 `…\.verify-t21\home\storages\dsh-goal-contract\proj-probe.log`（10 行）里有本轮隔离宿主的宿主 **pid 9704 / 4140 / 16876** 与对应 sessionId（`session-fafb7ccd…`、`session-f1cb7a82…`、`8eec60b4…`、`session-961ddd2e…`） |
| 最终 worktree 与真机加载版逐字节一致 | 收尾重新计算最终 worktree SHA256 与原始件所列逐一相同：`src/index.js 1523d08b…`、`src/detect-runtime.js 5d9a3cf1…`、`src/idle-v2.js 19f3100f…`、`src/activity.js a332989a…`、`src/interrupt.js fb1404c3…`、`package.json 0a027008…`；另测试文件 `test/idle-backfill-running-subagent.test.mjs` = `919c764da080…`，与 Linux 复验副本同一文件哈希一致 ⇒ 真机实测与最终交付是同一份源码 |

原始件：[raw/host-load-proof.txt](idle-backfill-fix-2026-12-19/raw/host-load-proof.txt)、[raw/isolated-host-proj-probe.log](idle-backfill-fix-2026-12-19/raw/isolated-host-proj-probe.log)、[raw/isolated-host-plugin-audit.jsonl](idle-backfill-fix-2026-12-19/raw/isolated-host-plugin-audit.jsonl)。

### 4.3 修复后真机（档位 ①）：隔离宿主里真的有一个子代理在跑 ⇒ 正常收尾判第 1 层等待

- 会话原始事件：[raw/raw-team-session.jsonl](idle-backfill-fix-2026-12-19/raw/raw-team-session.jsonl)（真实 `dsh --profile verify-t21 headless --json`，隔离 DSH_HOME）。
- 插件自己写的审计：`raw/isolated-host-plugin-audit.jsonl` 中的行（原文）：

```
{"sessionId":"session-f1cb7a82-89b6-45ad-974b-3f3e4c0be561","turnNo":1,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 1 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
```

真机里模型用 `agent_teams_create` 建团队并派出成员 `t1`（要跑 45 秒命令），`agent_teams_status` 显示成员仍在跑，模型没等它结束就结束了这一回合；修复后的插件在真实宿主 + 真实子代理下判**第 1 层等待 / continue**（不提示、不升级、不停目标）。**注意：这一格是「正常收尾」，不是「补记」**——它证明修复版在真机、真子代理下正常工作且正常路径未回归；核心「补记 + 子代理在跑」的修复后读数在 §4.4（档位 ②）。

**无回归（① 真机复跑）**：上一轮事故主场景在 t21 隔离宿主复跑：前 6 次 stderr 管道退出码 1 的命令 `status=completed`（正文尾 `[exit code: 1]`），第 7 次正常命令 `status=completed`（`final-ok`），`turn_end = {kind:"completed"}`，无拦截无停轮。原始件 [raw/raw-regression-A-events.jsonl](idle-backfill-fix-2026-12-19/raw/raw-regression-A-events.jsonl)；隔离宿主基本会话 [raw/raw-basic-session.jsonl](idle-backfill-fix-2026-12-19/raw/raw-basic-session.jsonl)。

### 4.4 核心格：**被打断补记 + 子代理在跑**（修复前 ① 真机 → 修复后 **② 真实插件入口回放，不是真机**）

**为什么修复后这一格只能走 ②（真机造不出来的原因，如实）：**

- 真机自然触发「补记」必须同时满足：上一轮被用户打断（宿主没发回合结束事件）+ 下一条用户消息到来。headless 形态是「一个进程 = 一条任务 = 正常收尾」，没有用户打断通道，也没有第二条用户消息；`--session-id` 续跑会起新进程，插件运行态 pending 不跨进程。
- 真机自然触发「子代理在跑」需要成员在主回合结束时仍在跑——本轮用隔离 profile 的 `@nanmicoder/dsh-agent-teams` 做到了（§4.3），但那是正常收尾，不是补记。两个条件在 headless 里无法同时自然满足。
- 因此：**修复后的核心格读数取自 ② 真实插件入口回放**（走插件真实 `apply()` 与 `agent/pre-step` 接线 + 宿主形状的 `subagents`/`agents` 服务；读数取自**插件自己写的 `sentinel/audit.jsonl`**），**不是真机**。修复前的同一场景有 **① 真机现场**（§4.1 的 turn 15/16/18/19/23）。

**② 前后对照（真实 `apply()`；原始件 [raw/probe-baseline.json](idle-backfill-fix-2026-12-19/raw/probe-baseline.json)（基线 0.5.4）、[raw/probe-fixed.json](idle-backfill-fix-2026-12-19/raw/probe-fixed.json)（修复版 0.5.5）、探针源码 [raw/probe-idle-backfill.mjs](idle-backfill-fix-2026-12-19/raw/probe-idle-backfill.mjs)）：**

| 用例 | 修复前（基线 0.5.4） | 修复后（0.5.5） | 判定 |
| --- | --- | --- | --- |
| **a. 补记 + running>0** | `injectedIdleHints = 1`；审计 `interrupted:true, verdict:"idle", layer:3, action:"hint"`，evidence「同一动作→同一观察反复 4 次：ops_read:dtbtdxemeledelekbtbxca ⇒ ekbtedeseicbeqcfbtce」；`serviceCalls rootOf=0 / listDescendants=0 / agentsGet=2` | **`injectedIdleHints = 0`**；审计 `interrupted:true, verdict:"waiting", layer:1, action:"continue"`，evidence「还有 1 个子代理正在跑」，reason「不是空转｜命中第 1 层」；`serviceCalls rootOf=1 / listDescendants=1 / agentsGet=3` ⇒ running 数**真的**来自宿主形状服务，不是手传 | **通过** |
| **b. 补记 + running=0** | `injectedIdleHints = 1`；`idle / layer3 / hint`，evidence 同上 | `injectedIdleHints = 1`；`idle / layer3 / hint`（**检测器没被整体关掉**，照常给空转提示） | 通过 |
| **c. 补记 + 读取抛错** | `injectedIdleHints = 1`；`idle / layer3 / hint` | `injectedIdleHints = 1`；`idle / layer3 / hint`（**fail-open，不冒充等待**） | 通过 |
| **d. 正常收尾 + running>0** | `waiting / layer1 / continue`（`interrupted:false`） | `waiting / layer1 / continue`（`interrupted:false`，evidence「还有 1 个子代理正在跑」） | 通过（未回归） |
| **e. 非树根成员** | `injectedIdleHints = 1`；`idle / layer3 / hint`；`rootOf=0 / listDescendants=0` | `injectedIdleHints = 1`；`idle / layer3 / hint`；`rootOf=1, listDescendants=0`（**不采用该来源**） | 通过 |
| **f. 补记回合的合法「未处理的消息」提醒** | `injectedUnhandled = 1`（含「帮我把周报发给张三」）；`messageAudit verdict:"reminder", action:"inject", interrupted:true`；`idleAudit verdict:"not-idle", layer:0, action:"continue"`（此时仍误判空转那条没算） | `injectedUnhandled = 1`（同一提醒正文）；`messageAudit verdict:"reminder", action:"inject", interrupted:true`；**`idleAudit` 同时是 `waiting / layer1 / continue`**，`injectedIdleHints = 0` ⇒ 提醒**没被等待态吞掉**，空转提示也没发 | 通过 |

**结论：通过（修复后核心格为 ② 回放读数）。** 补记 + running>0：修复后不注入空转提醒、判第1层等待/continue；running=0、读取抛错、非根成员都按原语义照常判空转/提示；合法「未处理的消息」提醒照常注入。

### 4.5 独立对抗与更多边界（档位 ② 真实入口回放 / ③ 纯函数或自动测试；t22 + t24）

t22 自写独立对抗（不复用仓内 test；真实 `apply()` + 宿主形状服务 + 读插件自己写的审计；实验在 `%TEMP%\dsh-verify3-lab-2`，工作区零改动）：**24 项 / 0 失败 / 0 未处理 Promise 拒绝**。关键读数：

- 补记 + running=**1 / 2 / 5** 均 `waiting / layer1 / action=continue / idle=false`、不注入空转提醒，evidence 分别含「还有 1/2/5 个子代理正在跑」；层3「同观察」候选与「同报错」候选下都仍等待（等待态优先于层3）。
- 层4 优先级（**档位 ③ `detectIdleV2` 纯函数直测**）：8 轮无推进、running=0 ⇒ 层4 idle；running=2 ⇒ 层1 waiting。（补充如实：在**真实入口**的层4 形状上采集层把该回合标成「有推进」⇒ `burnRate=0`、不产生层4候选，所以层4 优先级只在判定层直测。）
- 读取**抛错 / 宿主无子代理服务 / 超时**（假宿主延迟 3600ms > 3000ms 上限）：fail-open 不冒充等待、照常给层3 提示、pre-step 未被拖死；超时等到约 3s 上限才放行（<8s）。非树根成员：`rootOf` 被调用但 `listDescendants` **调用 0 次**，照常判空转给提示。
- **多会话隔离**：A 有 2 个 running、B 没有 ⇒ A `waiting`（evidence「还有 2 个子代理正在跑」），B `idle/layer3`（不被 A 压制）。t22 当时指出仓库无专门回归用例（M5b 靠同进程残留偶然 catch）；**t24 已补第 9 例 h 并实跑**：同一 apply() 实例、同一进程，A running=2 补记判等待（无空转提醒），C 在 A 成功读到 2 之后读取失败仍 fail-open 判 idle/层3/hint（不继承 A 的数），B running=0 补记仍判 idle/层3/hint 并注入提醒；三个会话 rootOfAgents / descendantRoots 各自独立（`root-A` / `root-C` / `root-B`），idle 审计恰好三条各自会话。→ **该覆盖缺口已关闭。**
- 补记 waiting 时合法「未处理的消息」提醒仍注入（1 条，含被打断那一轮原话）；旧调用形状 `runtime.onUserMessage(payload)` 不抛错、返回补记对象、**不冒充等待**（判 idle/层3、照常注入提示）；新形状 `onUserMessage(payload,{runningSubagents:3})` ⇒ waiting/layer1/不注入；`willBackfillInterruptedTurn` 纯只读（连问两次都 true）；连续三条用户消息顺序不串（第三条补记第二轮 `turnNo=2`）；无 pending 的普通 pre-step `rootOf=0 / listDescendants=0`、耗时 <800ms，同回合后续模型步 1ms / 零查询。
- 抽样确认上一轮（t8）修复仍在：退出码 1（结构化 `exitCode` / 正文 `[exit code:1]`）不算工具失败；同一错连续 6 次拦、不同错不拦；空转阈值常量与基线同值（`REPEAT_OBSERVATION_MIN=4`、`REPEAT_ERROR_MIN=3`、`BURN_TRIGGER=0.6`、`LONG_WINDOW_ROUNDS=8`、`SELF_TALK_MIN=3`、`PING_PONG_MIN=6`）。

验证 4（t20）的独立自写探针（25 项断言 / 25 PASS / 0 FAIL，走真实 `apply()`，不引用仓内 test）与上列一致：补记+running>0 审计 `waiting/layer1/continue/injected:false`；running=0 仍给空转提醒；超时分支实测 3009ms 放行；无 pending 普通 pre-step 不查询；等待态无升级无 stop（`escalated:0`，审计无 `stop`/`escalate` 动作）。

### 4.6 新回归测试与「去掉修复必红」变异读数

**最终新回归文件** `test/idle-backfill-running-subagent.test.mjs`：**9 个用例 a–h**（a 补记+running>0；b 补记+running=0 对照；c1 正常收尾 running>0；c2 非树根成员；d 抛错/服务缺失/超时 fail-open；e 合法「未处理的消息」提醒；f 懒读取对照；g 旧调用形状兼容；h 多会话隔离）。文件内 `skip` / `todo` / `only` 0 命中；`test/*.test.mjs` 共 265 份全部在 `test/index.js` 登记（missing=[]）。**最终目标文件实跑**：EXIT=0，tests 9 / pass 9 / fail 0 / skipped 0 / duration_ms 3383.3652（Windows，本报告收尾实跑）。

**变异检验（t22；工作区外隔离副本 `%TEMP%\dsh-verify3-mut2\M*`；跑 92 例回归 = 当轮新文件 8 例 + 既有 idle-subagent-waiting / sentinel-runtime；每次注入后回读文件自检 6/6 生效）：**

| 变异（还原/改坏） | 注入内容 | 读数（tests/pass/fail） | 变红用例数（去重） |
| --- | --- | --- | --- |
| M1 丢掉补记上下文里的 runningSubagents（回到旧 bug） | `onUserMessage(payload)` 不传 context | 92 / 90 / **2** | **2**：a（补记+running>0 等待/无提示）、e（等待态下合法提醒仍注入） |
| M2 读取失败/读不到时伪造等待 | `runningSubagents = info?.running ?? null` 改 `?? 1` | 92 / 89 / **3** | **3**：c2 非树根、d fail-open、既有 t16（H 真实接线）成员会话不判 waiting |
| M3 非根成员也采用 root 后代计数 | 取消树根限制 | 92 / 88 / **4** | **4**：c2 与 3 条既有 t16（H）成员会话不判 waiting |
| M4 补记等待态吞掉合法未处理消息提醒 | waiting 时把 reminderText 一起吞掉 | 92 / 91 / **1** | **1**：e 合法提醒仍注入 |
| M5a 普通 pre-step 也无条件多读一次 | `if (willBackfill)` 改 `if (true)` | 92 / 86 / **6** | **6**：a、b、c1、c2、d、f（懒读取对照） |
| M5b 跨会话串数（复用上一次读到的运行数） | 读不到时回退到模块外全局上次值 | 92 / 89 / **3** | **3**：c2、d、既有 t16（H 真实接线） |

**结论：6 类变异全部被守，变红 2 / 3 / 4 / 1 / 6 / 3 条，无「改坏仍绿」的漏测项。** 如实说明：这组变红读数是 t22 在 t24 增加 h、t25 加固 d **之前**的 92 例回归集上取得的；t24/t26 没有整套重跑这 6 类变异。针对最终测试文件，t26 在 Linux 上另做了两项生产变异：**生产超时失效 ⇒ d 红（3633.08ms，「读取不到 running ⇒ 不冒充等待」0 !== 1）；生产读取立即兜底 ⇒ d 红（17.17ms，「至少等到近 3000ms 上限」被下界抓住）**，证明超时断言仍有区分力。

### 4.7 跨平台（t25 修复 + t26 复验）：Linux/WSL「超时」子用例修复前后并排

**问题是什么（t25 定位 + t26 如实记录）**：t18 新增的这组回归里，`d` 的「超时」子用例在 Linux/WSL 上红、Windows 绿——这是本轮新引入的**自动测试**问题，不是生产跨平台 bug。t25 在 WSL2 真实复现并定位：测试假宿主的延迟 Promise 用了 `setTimeout(...); timer.unref?.()`，而生产 `withSentinelTimeout` 的 3000ms 超时哨兵本身也 `unref`（设计为不吊住宿主进程）；Linux/WSL 上当事件循环没有其它 ref 句柄时，测试自己的 3600ms 延迟 timer 不保持事件循环活跃，事件循环提前结束/取消（单独跑 d 报 `Promise resolution is still pending but the event loop has already resolved`，76ms 被取消；全量下 d 总耗时约 3021ms 但墙钟测得 `tookMs≈1266–1379ms`，触发 `>=2500ms` 下界红）。Windows 运行器/宿主句柄掩盖了这个测试缺陷。

**t25 只改测试文件**（未改生产 `src`，mtime 核对：t25 窗口唯一改动 `test/idle-backfill-running-subagent.test.mjs` 09:15:58；生产 `src/index.js` 08:12:39、`src/detect-runtime.js` 08:14:17 仍是 t17 时间）：假宿主延迟 timer 保持 ref（去掉 `unref`）、`pendingTimers` 在 resolve 时移除并在 `host.cleanup()` 统一 `clearTimeout`；`tookMs` 改用单调时钟 `performance.now()`；**断言强度不变**：仍 `2500 <= tookMs < 8000`，仍断言注入 1 条空转提醒、审计 `interrupted:true / idle / layer3 / hint`、`listDescendants` 调用次数；无新增 skip、用例仍 9 条。

| 读数 | 修复前（t21 观察到的旧文件 / t25 记录） | 修复后（t25 + t26 实测） |
| --- | --- | --- |
| **Linux 目标文件**（WSL2 Ubuntu-22.04，node v24.15.0） | **红**：d 子用例红（t25 记录 `tookMs≈1266–1379ms` 触发下界；单独跑 d 报 `Promise resolution is still pending but the event loop has already resolved`） | **EXIT=0，tests 9 / pass 9 / fail 0 / skipped 0 / todo 0，duration_ms 3225.70**；d 实测 **3024.43ms** 绿（真的等到约 3s 上限）——[raw-linux/linux-t26-target.log](idle-backfill-fix-2026-12-19/raw-linux/linux-t26-target.log) |
| **Linux 全量**（WSL 原生盘副本 `/tmp/t26-full2-102331`，866 个被跟踪文件 + `git init`，`CRLF_MIXED=0`） | 含 d 的失败；另有行尾守卫因 Windows worktree 的 `.git` 指针在 WSL 读不了而红 | **EXIT=1，tests 3564 / pass 3556 / fail 3 / skipped 5 / todo 0，duration_ms 70925.33**；**d 在全量里也绿（3020.42ms）**、行尾守卫绿；3 条 fail 逐条 = t21 已存在的既有平台缺口，**新增失败 = 0**（不宣称 Linux 全绿）——[raw-linux/linux-t26-full2.log](idle-backfill-fix-2026-12-19/raw-linux/linux-t26-full2.log) |
| **Windows 目标文件**（worktree 原位） | 绿 | **EXIT=0，tests 9 / pass 9 / fail 0 / skipped 0 / duration_ms 3403.22**（t26）；本报告收尾复跑 9/9 / 3383.3652ms——[raw-windows/windows-target-idle-backfill.log](idle-backfill-fix-2026-12-19/raw-windows/windows-target-idle-backfill.log) |
| **Windows 全量**（worktree 原位） | 绿 | **EXIT=0，tests 3564 / pass 3563 / fail 0 / skipped 1 / todo 0，duration_ms 97124.75**（t26）；本报告最终收尾实跑见 §4.9——[raw-windows/windows-full-suite.log](idle-backfill-fix-2026-12-19/raw-windows/windows-full-suite.log) |

**Linux 全量 3 条 fail 逐条区分（与 t21 旧失败集合完全一致，均与本轮修复无关）：**

1. `isUnderSystemTempDir：严格在 tmpDir 之下才 true；相对路径 / 兄弟目录 / 自身 / 坏输入一律 false`
2. `captureNote 防线：source=temp-artifact 且全部路径在 os.tmpdir() 下 ⇒ {ok:true,skipped:true} 且零账本写入`
3. `T-C3：系统临时目录 temp-artifact 未结项不出现在 state.notes；工作区路径 / 非 temp-artifact 对照仍出现`

**根因复现的诚实说明（t26 §4）**：t26 在 Linux 副本上把 t25 的两处改动回退——**M1** 只把测试延迟 timer 改回 `unref` ⇒ d 仍绿（3049.46ms）；**M1b** 完整回退（`unref` + 墙钟 `Date.now()`）⇒ d 仍绿（3026.29ms）。也就是 **t26 没能独立复现旧红**；旧红只在 t21/t25 当时的上下文里出现（依赖事件循环里是否有别的活跃句柄/全量并发时句柄分布），属上下文相关的偶发。t25 在自己的上下文里真实复现并给出成因；t26 的 M2/M3 证明生产超时/兜底真的被改坏时 d 会红 ⇒ t25 不是靠放宽/删断言/skip 过关。两条都如实写在这里，不硬套结论。

**Linux 副本口径（如实）**：WSL 的 git 读不了 worktree 的 `.git` 文件（里面写的是 Windows 绝对路径）⇒ 代码复制到 WSL 原生盘再跑；目标文件跑 = `src/` + `package.json` + 目标测试文件（副本目标文件 sha256 `919c764d…` 与 worktree 相同）；全量跑 = `git ls-files -z` 的 866 条被跟踪文件清单 + 副本内 `git init` + `git add -A`（副本自带新 git 仓，不含原 worktree 的 `.git`）。不是直接在 `/mnt/c` 的 worktree 原位跑。另：复验中曾因验证脚本用 PowerShell `>` 写出 UTF-16 文件清单导致 tar 误复制、WSL 服务 `0x8007274c` 超时；用 `wsl --terminate Ubuntu-22.04` 恢复（仅影响 WSL 内进程、Windows 侧无影响、磁盘未占满），改用 Node 写 UTF-8/LF 清单后一次跑通；该次失败没有产生读数，不作数。

### 4.8 文档、CHANGELOG 与证据路径核对

- 中英文 README 已补等待态说明：子代理运行中则主会话判等待、不提示不升级不停目标，覆盖正常收尾与被打断补记两条路径，共用来源/口径/超时，补记时懒读取、fail-open 不冒充等待、合法提醒不吞。`CHANGELOG.md` 顶部 0.5.5 中英文各补「补修（被打断补记路径也看运行中子代理）」条目，版本仍 0.5.5。
- **CHANGELOG 引用路径核对**：`CHANGELOG.md` 第 18 / 27 / 40 / 49 行引用的是 `docs/measurements/idle-backfill-fix-2026-12-19.md`（文件），不是 `…/verify-host.md`。写入本报告之前该文件尚不存在（t19 L1 / t20 R1 已列为待办）；**本报告写入后该路径已实际存在**；同时 `verify-host.md`、`verify-auto.md`、`verify-adversarial.md`、`verify-linux.md` 均存在于 `docs/measurements/idle-backfill-fix-2026-12-19/`。本轮未改 `CHANGELOG.md`。
- 证据书目小偏差（不改原始件，仅如实注明）：① `verify-host.md §3` 正文把宿主 pid 写成 `1704 / 4140 / 16876`，原始件 `raw/host-load-proof.txt` 与 `raw/isolated-host-proj-probe.log` 实际为 **9704 / 4140 / 16876**（本报告以原始件为准）；② `verify-host.md §2/§12` 与 `raw/pre-fix-desktop-audit-extract.md` 文字把修复前审计的行级文件写成 `raw/pre-fix-desktop-audit-session-70bf661c.jsonl`，实际文件位于证据目录根下 `idle-backfill-fix-2026-12-19/pre-fix-desktop-audit-session-70bf661c.jsonl`（已核实存在，24 行；本报告链接指向实际位置）。③ t21/t26 旧记录里 Linux 曾红过的「行尾守卫」已由证据文件转 LF + 副本 `git init` 后绿（`CRLF_MIXED=0`）。
- `docs/measurements/README.md` 是记录规范/模板本身，不含按日期索引表，本轮未改。

### 4.9 最终收尾快照：全量测试、构建同步、版本、改动范围

**本次在最终 worktree 实际运行（t25 测试修复之后、所有上游完成之后；未改 src / dist / test / README / CHANGELOG / package.json）：**

| 检查 | 命令 | 退出码 | 原始读数 |
| --- | --- | --- | --- |
| 全量回归（Windows） | `node --test test/` | **0** | 见下原始尾部；`duration_ms 95579.8489`（外层墙钟 95653.6356 ms） |
| 新回归目标文件 | `node --test test/idle-backfill-running-subagent.test.mjs` | **0** | tests 9 / pass 9 / fail 0 / skipped 0 / todo 0 / duration_ms 3383.3652 |
| 客户端构建同步 | `node src/client.js --check` | **0** | `[dsh-goal-contract] 客户端产物与源码同步（源哈希 6e463d65fb1bbde3）：…\dist\client.js` |
| 版本 / BOM | `node -e "...JSON.parse(package.json)..."` | **0** | `BOM3: false`；`version: 0.5.5`；`strictparse:OK` |

`node --test test/` 原始尾部原文：

```
✔ ★★★ t155 F11/F12：对外只有 4 个工具，注释里不许再说「老名字还在 definitions」 (0.6645ms)
✔ ★★★ 垫片自检：目录里每份 *.test.mjs 都必须被本文件引用 (0.0664ms)
ℹ tests 3564
ℹ suites 0
ℹ pass 3563
ℹ fail 0
ℹ cancelled 0
ℹ skipped 1
ℹ todo 0
ℹ duration_ms 95579.8489
```

唯一跳过项原文（既有环境型 smoke，与本轮改动无关）：

```
﹣ 真实 Cordis 里能挂载本插件 (0.1518ms) # 本机找不到 @deepseek-ai/cordis，跳过真实挂载
```

**改动范围核对（相对基线 `de351d8`，收尾时）：**

- `git diff --stat de351d8`：**21 files changed, 1872 insertions(+), 1132 deletions(-)**。相对上一轮（t10 时的 20 文件 / 1758+ / 1109−），本轮新增的源码改动只有补记等待态这一处接线与其只读判定方法；其余为对应回归测试、测试登记、中英文 README、CHANGELOG 和原有构建产物/版本行等既有改动。未越界改产品文档/版本。
- `git status`：21 个已跟踪文件修改；未跟踪项全部属于预期证据与测试（`git status --porcelain -uall` 共 **41** 个未跟踪文件：`idle-backfill-fix-2026-12-19/` 中非 ignored 的证据 17 个 = 4 份验证记录 + `raw/` 12 个非 `.log` 原始件 + 根下修复前审计 jsonl 1；`round-control-fix-2026-12-19/` 20 个旧证据 + 旧报告 1；`test/idle-backfill-running-subagent.test.mjs`、`test/round-control-fail-fix.test.mjs`、本报告 1）。**另有 9 个 `.log` 证据文件在磁盘上但被仓库 `.gitignore` 的 `*.log` 规则忽略**（`raw-linux/` 6 个、`raw-windows/` 2 个、`raw/isolated-host-proj-probe.log` 1 个；`git status --ignored` 可列出，文件均实际可读，见 §六）。**无临时垃圾、无自写探针脚本、无越界文件**。
- **没有执行 `git commit` / `git push` / 任何发布动作**；版本 0.5.5 未发布。

---

## 五、结论

1. **关口全通过（无未解决阻断 findings/repair）**：t19 审查 **pass**；t20 / t21 / t22 验证完成且无阻断；t24 补强关闭多会话覆盖缺口；t25 只改测试修好跨平台时序；t26 WSL 复验完成、d 子用例在目标文件与全量中均转绿。上一版报告遗留的 `CHANGELOG` 证据路径（`docs/measurements/idle-backfill-fix-2026-12-19.md`）随本报告产出而落实。
2. **最终状态 Windows 实跑通过**：`node --test test/`：tests **3564** / pass **3563** / fail **0** / cancelled 0 / skipped **1**（既有 Cordis smoke）/ todo 0 / `duration_ms 95579.8489`，退出码 **0**；目标文件 9/9；`node src/client.js --check` 退出码 **0**、源哈希 `6e463d65fb1bbde3`；`package.json` **0.5.5**、无 BOM、严格可解析。
3. **核心修复成立**：修复前用户桌面真机审计明确显示补记回合被误判层3 并注入空转提醒；修复后同一格在真实插件入口回放为第1层等待/continue、不注入空转提醒、不升级不停目标，且合法「未处理的消息」提醒仍注入；running=0、读取失败/超时、非根成员、旧调用形状、多会话隔离全部按预期；变异检验 6 类全部被守（变红 2/3/4/1/6/3），Linux 上生产超时/兜底破坏也让 d 变红。
4. **如实边界**：修复后的核心格（补记 + 子代理在跑）**没有真机读数，只有 ② 真实插件入口回放**；修复前有 ① 真机现场，修复后真机①只覆盖正常收尾 + 真子代理与回归复跑。**Linux 全量不是全绿**（fail 3 是既有平台缺口，新增失败 0），不宣称 Linux 全绿；旧红在 t26 回退试验里未独立复现（上下文相关偶发）。**用户桌面宿主仍指向主检出 0.5.4，本轮修复尚未在桌面会话生效；未提交/未合并/未推送/未发布。**

---

## 六、证据文件

**四份验证/审查证据记录（位于 `docs/measurements/idle-backfill-fix-2026-12-19/`）：**

- [verify-auto.md](idle-backfill-fix-2026-12-19/verify-auto.md) —— 验证 4（t20）：全量回归、构建/版本/范围、源码审计、独立探针 25 项。
- [verify-host.md](idle-backfill-fix-2026-12-19/verify-host.md) —— 验证 5（t21）：修复前桌面真机审计、隔离宿主加载证明、真机正常收尾+真子代理、② 核心格前后对照、耗时、限制。
- [verify-adversarial.md](idle-backfill-fix-2026-12-19/verify-adversarial.md) —— 验证 6（t22）：独立对抗 24 项、M1–M6 变异与覆盖缺口、延迟量化。
- [verify-linux.md](idle-backfill-fix-2026-12-19/verify-linux.md) —— 验证 7（t26）：WSL2 复验、t25 改动核对、Linux 全量 3 条既有缺口区分、M1/M1b/M2/M3 变异区分力。

**原始件（实际路径）：**

- 证据目录根下：[pre-fix-desktop-audit-session-70bf661c.jsonl](idle-backfill-fix-2026-12-19/pre-fix-desktop-audit-session-70bf661c.jsonl)（桌面 0.5.4 会话 24 行 `idle` 审计原文，档位 ①）。
- `raw/`（13 个）：`host-load-proof.txt`、`isolated-host-proj-probe.log`、`isolated-host-plugin-audit.jsonl`、`pre-fix-desktop-audit-extract.md`、`raw-team-session.jsonl`、`raw-regression-A-events.jsonl`、`raw-basic-session.jsonl`、`probe-idle-backfill.mjs`、`probe-baseline.json`、`probe-fixed.json`、`probe-latency.mjs`、`probe-latency-baseline.json`、`probe-latency-fixed.json`（均位于 `docs/measurements/idle-backfill-fix-2026-12-19/raw/`，可从上文表格的链接打开）。
- `raw-linux/`（6 个）：[linux-t26-target.log](idle-backfill-fix-2026-12-19/raw-linux/linux-t26-target.log)、[linux-t26-full2.log](idle-backfill-fix-2026-12-19/raw-linux/linux-t26-full2.log)、[linux-t26-M1.log](idle-backfill-fix-2026-12-19/raw-linux/linux-t26-M1.log)、[linux-t26-M1b.log](idle-backfill-fix-2026-12-19/raw-linux/linux-t26-M1b.log)、[linux-t26-M2.log](idle-backfill-fix-2026-12-19/raw-linux/linux-t26-M2.log)、[linux-t26-M3.log](idle-backfill-fix-2026-12-19/raw-linux/linux-t26-M3.log)。
- `raw-windows/`（2 个）：[windows-target-idle-backfill.log](idle-backfill-fix-2026-12-19/raw-windows/windows-target-idle-backfill.log)、[windows-full-suite.log](idle-backfill-fix-2026-12-19/raw-windows/windows-full-suite.log)。
- 变异的机器可读读数 `mutation-report-2.json` 在 `%TEMP%\dsh-verify3-lab-2\`（不进版本库，摘要已抄入 verify-adversarial.md 与本报告 §4.6）。

---

## 七、限制、未完成与残余风险

**未解决阻断 findings / repair：无。** 以下均为未完成项、已知受限、非阻断残留或已接受的口径，逐条列明：

### A. 尚未落到用户桌面 / 未发布（对用户影响最大，非本轮代码缺陷）

1. **用户当前桌面宿主仍加载基线 0.5.4。** `~/.dsh/profiles/desktop` 的 `dsh-goal-contract` 链接仍指向主检出（0.5.4）；本轮真机与隔离复验都在隔离 `DSH_HOME=.verify-t21\home` 里做，未动用户 profile 与主检出。0.5.5 仍在 worktree 里，**未提交、未合并、未推送、未发布**。因此用户桌面会话里**实际仍有旧行为**：被打断补记且子代理在跑时仍可能被误判层3并收到空转提醒；也仍有 0.5.4 的退出码误判旧口径。要让桌面真正用上，需要后续把主检出更新到 0.5.5（或把 desktop profile 链接切到修复版）并重载插件。
2. **版本仍未发布**：`package.json` 保持 0.5.5（本补修未重复抬版本，按「一批改动只抬一次补丁号」）；尚无发布 tag/推送。上一轮 0.5.5 的其余非阻断残留（两份失败定义旧格式纯数字载荷分歧、采集层未知对象 JSON 兜底、第三方纯文本拒绝边界、两处旧措辞与既有软异常提醒路径等）仍如 [round-control-fix-2026-12-19.md](round-control-fix-2026-12-19.md) 所述，本轮未触碰。

### B. 真机未覆盖 / 证据受限

3. **修复后的「补记 + 子代理在跑」核心格没有真机读数。** 真机①只做到：修复前桌面宿主 0.5.4 的真实误判审计行；修复后隔离真实宿主里「正常收尾 + 真子代理在跑 ⇒ layer1 waiting」；修复后事故主场景真机复跑无回归。核心格修复后是 **② 真实插件入口回放**（真实 `apply()` 钩子、宿主形状 `subagents`/`agents` 服务、读插件自己写的审计），**不是真机**。原因：headless 一个进程=一条任务、正常收尾，没有用户打断通道与第二条用户消息，pending 不跨进程，「被打断」与「子代理在跑」无法自然同时出现。t22 的独立对抗同样是假 ctx、事件钩子为真；本机缺 `@deepseek-ai/cordis`，未起真实 Cordis（Windows 全量唯一 skipped 即该既有 smoke）。
4. **补记 pre-step 耗时只有 ② 读数**（真机事件流不带毫秒时间戳，审计行 `at` 只覆盖判定本身、不覆盖读子代理那一段）：常规路径 2–15ms（普通 pre-step max 15ms、补记服务正常 max 3ms、无服务/抛错 max 2–3ms、正常收尾对照 max 7ms）；唯一额外成本是「确实要补记」且「宿主子代理服务挂起/无响应」时多等约 3s（实测 **3020–3028ms**，封顶 3000ms 超时上限，不会拖死 pre-step，超时后 fail-open 判空转不冒充等待）。基线因为补记路径根本不读所以没有这 3s；若嫌保守可调小 `SENTINEL_SUBAGENT_READ_TIMEOUT_MS`（现 3000ms）——属 owner 决定，本轮未改实现。
5. **耗时探针 L1 标签的一处如实说明**：`raw/probe-latency-fixed.json` 的 L1 标为「普通 pre-step（无 pending，不读子代理）」，但修复版读数里 `listDescendantsCalls = 4`（基线为 0）——该探针连续 5 次 pre-step 不发 turn-stopping，与修复版接线一致的解释是后 4 次实际进入了补记读取。因此 **L1 只用于读耗时量级（2–15ms），不能当作「无 pending 零查询」的证据**；「无 pending 的普通 pre-step 零查询」由 verify-auto 探针①⑪（首步 `rootOf:0/list:0`、正常结算后不再增加）、新回归测试 f 与 t22 独立对抗（无 pending pre-step `rootOf=0/listDescendants=0`、<800ms；同回合后续模型步 1ms/零查询）证明。
6. **Linux/WSL 全量仍不是全绿**：目标文件 9/9 绿、d 在目标与全量均绿、行尾守卫绿、新增失败 0，但整包 **fail 3**（`isUnderSystemTempDir`、`captureNote 防线`、`T-C3`），与 t21 基线记录的既有平台缺口逐条相同，不属本轮修复也不在本轮范围；Linux 还有 skipped 5。因此发版闸的跨平台项（`intake_verify ⑥`）仍不满足**——不伪称「跨平台已通过」**。此外 Linux 跑的是 WSL 原生盘副本（866 个被跟踪文件 + `git init`），不是 `/mnt/c` 上 worktree 原位；目标测试文件 sha256 与 worktree 相同。
7. **旧红未在 t26 独立复现**：t26 在 Linux 回退 t25 的测试改动（M1 只回退 `unref`、M1b 回退 `unref`+墙钟）后 d 仍绿 ⇒ 旧红是上下文相关偶发（句柄分布/全量并发），不是必现；修复前 Linux 红引用的是 t21 观察与 t25 复现记录，不是 t26 本轮跑出的；t25 的加固（保持 ref + 单调时钟）消除了两个不确定性来源，且 M2/M3 证明断言区分力仍在。
8. **语义近似与冒烟边界**：补记读到的是**补记时刻**的运行态而非被补记那一轮被打断时刻的运行态——若子代理在打断后、补记前就结束，补记读到 `running=0` 仍会判空转给提示（可能误报，概率低；与正常收尾「结束时刻读」本质相同）。连续打断 N 轮会多读 N 次子代理树（每次都受 3000ms 上限约束）。t19 L3 提及「willBackfill 判定与真正补记之间隔一次 await，另一个 pre-step 若抢先消费 pending 会读了但没补记」——只多一次读、不影响正确性，隐含前提未写进注释（非阻断低提醒）。等待态仍会注入「未处理的消息」合法提醒属分工正确（t19 L4），已由测试 e / h 与对抗用例钉住，勿误改为等待态吞掉全部提醒。
9. **验证历史说明**：t20 全量读数 3563 tests 是 t24 新增第 9 例之前；本报告最终快照 3564 tests 是 t24 之后的最终状态，二者差异即新增用例 h。t22 变异读数（92 例，变红 2/3/4/1/6/3）取自 t24/t25 之前的回归集；t26 针对最终测试补充了 Linux 上的 M2/M3 变异。上一轮报告 [round-control-fix-2026-12-19.md](round-control-fix-2026-12-19.md) 的原始读数保持原样（仅顶部加一行指向本报告的后续说明），其代表的是补记修复前的 0.5.5 状态，不是最终全部代码的读数。
10. **证据入库的注意点（非阻断，供队长/后续提交处理）**：① `CHANGELOG.md` 第 18/27/40/49 行引用的 `docs/measurements/idle-backfill-fix-2026-12-19.md` 已由本报告产出并存在；`verify-host.md` 等 4 份验证记录也在 `docs/measurements/idle-backfill-fix-2026-12-19/` 内。② `raw-linux/` 6 个、`raw-windows/` 2 个与 `raw/isolated-host-proj-probe.log` 共 **9 个 `.log` 证据文件被 `.gitignore` 的 `*.log` 规则忽略**（磁盘上实际存在、本报告与 verify-linux 的链接可读；若要把它们纳入版本库，需要 `git add -f` 或调整忽略规则，由 owner 决定；本轮未改 `.gitignore`）。③ `verify-host.md §3` 的 pid `1704` 与原始件 `9704` 不一致、修复前审计 jsonl 在 `verify-host.md` 文字里被写作 `raw/…` 而实际在证据目录根下——均为证据书目笔误，原始数据本身存在且已核对，本报告以原始件为准，未改上游验证文档。④ 证据文件 `round-control-fix-2026-12-19/` 中亦无日志类文件；本轮未改上一轮原始读数。

---

*本报告只写中文；全部数字来自本轮收尾实跑或已列档位的原始证据，回放不写成真机，Linux 全量不写成全绿，未产生读数的事项如实标为未做。*
