# sentinel v2 收口（t99）—— 全部验证证据汇总 + 最终全量 + 越界清单

> **本文件是 t99 的收口产物**：不改需求、不掩盖失败。
> 读数全部为**本轮实测**（不引用旧数）；**未证项一律写「未证」，不写通过**。
> ★ **检测器只有用户本人能关**：本轮**没有**关闭、调低阈值或削弱任何检测逻辑（mode 只读，只在实测中切过去又复原）。

---

## 〇、一句话结论

**新检测链路（active 默认）已通过 5 组验证（V1/V2/V3/V4/V5），V6 回归 8 pass / 1 部分 / 1 未证；全量 2834 项 0 失败；版本号仍 0.3.1（0.4.0 由 t100 执行）。**
**剩余 3 项未证**（waiting 环境缺失、欠账豁免控件未挂载、首次引导卡 seen 已 true）**均为环境/布局前提不成立**，不是实现缺陷。

---

## 一、最终全量（本次实测，收口基线）

| 项 | 读数 |
|---|---|
| 命令 | `npm test`（= `node --test test/`） |
| 退出码 | **0** |
| tests / pass / **fail** / skipped | **2834 / 2833 / 0 / 1** |
| 耗时 | 41.9s |
| 跳过的那 1 条 | 「真实 Cordis 里能挂载本插件」—— 本机缺 `@deepseek-ai/cordis`，**环境性跳过**（与 2528 基线那 1 条同类，**不是回归**） |
| `node scripts/check-client-build.mjs` | 退出码 **0**（源哈希 `8094d0748b1bab3a`，dist/client.js 与 src/client.js 同步） |
| 版本号 | package.json = **0.3.1**（0.4.0 由 t100 抬） |

★ 基线对照：初始基线 2528 项（2527 过 / 1 跳过 / 0 失败）⇒ 本轮 **+306 项**，**0 失败**。

---

## 二、六组验证逐项汇总（pass / fail / 未证）

| 组 | 结论单 | 总判定 | 关键证据 | 报告 |
|---|---|---|---|---|
| **V1** 检测链路功能验收 | t60(fail) → t82 修 → **t83 复验** | ✅ **pass** | 等待态修复（`Number(null)===0` 那个根因）后恢复命中，harness 18/18 exit 0；注入唯一、审计、不写账本 | 任务记录 t83 |
| **V2** 验收拒绝分类准确率 | t61(reject) → t74 修 → **t75 复验** | ✅ **pass** | 四类主分类 **126/126 = 100%**（阈值 95%），unknown 43→0；真失败 canMark=true 0、nextSteps 含「勾」0；老账本 3507 文件聚合 sha256 跑前=跑后 | 任务记录 t75 |
| **V3** 全量回归 + 面板 + dist + 7 工具 | **t88** | ✅ **pass** | 全量连跑两次 2816/2815/0/1 退出 0；check-client-build 退出 0；DEFINED 7 / VISIBLE 7 与 HEAD 逐字相同 | `docs/measurements/2026-12-08-full-regression-verify.md` |
| **V4** WSL web 真机 A（等待/终态/重复/消息处理/审计） | t63(reject) → t84 修 → t101/t102 → **t87 复验（attempt 6）** | ✅ **pass**（**1 项未证**：waiting） | terminal/层2 真机命中（干净会话、审计原文 `verdict=terminal layer=2`）；repeat/层3 真机命中（`verdict=idle layer=3 action=hint`，证据「同一动作→同一报错反复 3 次」且提醒已注入）；去重 30 分钟已实证；页面无错误条 | `docs/measurements/2026-12-08-web-detection-verify-t87e.md` |
| **V5** WSL web 真测 B（勾不上诊断 + 预检 + 偏差单） | t89(fail) → t93 → t94(fail) → t95 → t96(fail) → t97 → **t98 复验** | ✅ **pass**（**1 项低危残留**） | JSON 字符串形状下同证据第 2 次重交被闸拦下（不跑命令/不调二审/reject 不变/不新增偏差单，四条全中）——并拿到**形状正证**（轨迹页签原始参数） | `docs/measurements/2026-12-08-web-acceptance-diagnosis-round4.md` |
| **V6** WSL web 实测 C（既有功能全量回归） | **t90** | ⚠️ **8 pass / 1 部分 / 1 未证** | 10 组逐项判定；**legacy 回退真实生效已证**（审计行 turn=3 mode=legacy，非 UI 文案） | `docs/measurements/2026-12-08-web-regression-c.md` |

★ **V5 的历史链**（不把 t96 的失败重复写成未解决）：
`t89(V5 首轮 fail) → t93(修) → t94(复验 fail，F1 只修一半) → t95(修) → t96(复验 fail，F1 差最后一步) → t97(最后一处指纹形状修复) → t98(复验 pass)` ⇒ **V5 的最终结论 = t98**。

### 另有已过复审的实现/修复（verdict = pass）

t53（四层空转判定）、t57（宿主接线）、t69（detect-runtime 修复）、t71（验收接线修复）、t73（偏差单结案原文匹配）、t77（同名验收按 index 对齐）、t79（序号+原文双比对）、t86（面板三个下一步与服务端口径一致）—— 全部 pass。

---

## 三、未证项清单（**不得写成通过**）

| # | 属于 | 未证内容 | 原因 | 方向 |
|---|---|---|---|---|
| U1 | **V4** | waiting（层1）真机命中 | web profile 的 `dsh-agent-teams` 软链指向不存在的目录 ⇒ 没有派活类工具、运行层 `pendingTasks` 恒 null ⇒ **环境缺失，造不出这个场景**（不伪造） | 环境 |
| U2 | **V6** | 欠账「不追究了」豁免控件 | 该控件只在「未完结事项（一览）」欠账看板卡（`data-role=debt-board-list`）里渲染，**该卡在本 web 布局没挂载**（DOM 计数 0）；穷举 aria-label / placeholder / 按钮文字三处 0 命中 ⇒ 记未证 | 布局 |
| U3 | **V6** | 首次引导卡 | `onboarding.json` 已 `{"seen":true}` ⇒ 插件不会再显示该卡 ⇒ **前提不成立**；按指示**不动 seen 标记**、不为凑通过改插件状态 | 前提 |

### 已知低危残留（方向安全或功能不受影响，**如实记录**，不写成通过）

| # | 内容 | 现状 |
|---|---|---|
| L1 | **V5**：原样重交提前退回那条路径，结构化诊断类别是 `unknown`（low）而不是 `repeat-evidence` | **报文本身语义正确**（"这条证据和之前被拒的那条一模一样……没有执行命令、也没有调二审"），面板不显示它（无 reject 记录）⇒ **功能不受影响**；建议下一轮让该路径显式给 `category='repeat-evidence'` |
| L2 | **偏差单结案**：条目被**改名**后，其偏差单关不掉 | 方向安全（宁可多留一张待复审）；彻底解决需给锚点加稳定的条目指纹 |
| L3 | **偏差单结案**：条目被**删除**后，其偏差单保持 open | 同上，方向安全 |
| L4 | **面板兜底分类** `classifyRejectForBadge` 是服务端的简化镜像 | 边界样本 6/6 口径不同（最危险：英文 'timeout' 之类）。服务端一旦在账本里带上 `diagnosis` 就自动改用权威口径（已实现） |
| L5 | **服务端把 diagnosis 写进账本** | 仍未做（src/tools.js 不在当时的写区）⇒ 属已知工程债，**非回归** |
| L6 | **原生目标同步按钮此刻渲染尺寸 0×0**（dock 行被宿主压扁） | t90 用 DOM click 触发同一按钮同一 handler，以 dock 文案变化 + 插件写的 `native-sync.json` 为准 |
| L7 | **真机串会话现象** | t90 报告里如实注明：上一轮看到的那组坐标是**别的 agent 写进他旧会话的**，不冒认 |

---

## 四、越界清单（git 改动 × 各单 In scope 对照）

`git status --porcelain -z --untracked-files=all` ⇒ **353 个变更文件**（文件级，含新增目录内的文件；含本文件自身）。

### 4.1 被某个单的 In scope 明确覆盖（34 个）—— 全部合规

| 文件 | 覆盖它的单 |
|---|---|
| `src/tools.js` | t7 t29 t70 t72 t76 t78 t93 t95 t97 |
| `src/index.js` | t9 t31 t52 t84 |
| `src/client.js` / `dist/client.js` | t10 t32 t56 t80 |
| `src/ledger.js` | t7 t29 t93 |
| `src/state-route.js` | t9 t31 t52 |
| `src/critic.js` | t7 t29 |
| `src/activity.js` | t2 t25 t101 t102 |
| `src/detect-runtime.js` | t6 t28 t68 t84 t101 t102 |
| `src/idle-v2.js` | t3 t82 |
| `src/message-state.js` | t2 t25 |
| `src/accept-precheck.js` | t4 t26 t74 |
| `test/index.js` | t70 |
| `test/accept-evidence.test.mjs` | t95 t97 |
| `test/accept-env-failure.test.mjs` | t93 |
| `test/accept-diagnosis.test.mjs` | t7 t29 t93 |
| `test/acceptance-preflight.test.mjs` | t7 t29 |
| `test/deviation.test.mjs` | t7 t29 t72 t76 t78 t93 t95 t97 |
| `test/sentinel-activity.test.mjs` | t2 t25 t101 t102 |
| `test/sentinel-message-state.test.mjs` | t2 t25 |
| `test/sentinel-accept-precheck.test.mjs` | t4 t26 t74 |
| `test/sentinel-idle-v2.test.mjs` | t3 t82 |
| `test/sentinel-runtime.test.mjs` | t6 t28 t68 t82 t84 t101 t102 |
| `test/sentinel-wiring.test.mjs` | t9 t31 t52 t84 |
| `test/sentinel-injection-gate.test.mjs` | t9 t31 t52 |
| `test/sentinel-panel.test.mjs` | t10 t32 t56 t80 |
| `test/sentinel-replay.test.mjs` | t8 t30 |
| `test/turn-end-tip.test.mjs` | t70 |
| `test/inject-message-id.test.mjs` / `test/lane-capture-merge.test.mjs` | t31 t52 |
| `scripts/sentinel-replay.mjs` / `scripts/accept-replay.mjs` | t8 t30 |
| `scripts/accept-accuracy.mjs` | t74 |
| `docs/measurements/2026-12-08-sentinel-replay.md` | t8 t30 |

### 4.2 验证与复审留档（316 个，`docs/measurements/**`）—— **不是越界**

这些正是本文件「证据索引」要引用的东西：各轮真机复验报告（`web-detection-verify-t87b/c/d/e.md`、`web-acceptance-diagnosis-round2/3/4.md`、`web-regression-c.md`）、各轮复审报告（`t55/t58/t71/t73/t77/t79-review-*.md`）、可重跑的验证脚本（`*verify.mjs`、`*-harness.mjs`）、快照原文（`snapshot-*.txt`）、截图（`shot-*.png`）、账本/审计读数（`audit-*.jsonl`、`ledger-*.jsonl`、`messages-*.jsonl`）。

### 4.3 **真正的越界项：只有 3 个**（全部由 t95 连带改，逐条说明是否必要）

| 文件 | 谁改的 | 改了什么 | 是否必要 |
|---|---|---|---|
| `test/milestone-lock-debt.test.mjs` | **t95**（不在其写区） | `rejectTimes` 助手：每次用**不同**的证据（第 1 次仍用传进来的那条） | **必要**：t95 把「原样重交闸」移出锁上下文后，补证次数**只数换了证据的真失败** ⇒ 旧用例用「同一条失败证据交两次」顶数会被闸直接退回（不写 reject、不占次数）⇒ 到不了阈值。**判据与意图一个字没动**，只把「凑数」那次换成另一条证据。t95 已在自己的输出里逐个点名说明 |
| `test/milestone-lock-options.test.mjs` | **t95** | 3 处第 2 次改用 `OTHER_EVIDENCE` | 同上 |
| `test/tools.test.mjs` | **t95** | 2 处第 2 次改用 `node -v`（其中一处是「撤销后计数清零」那条，它测的是计数重置，与原样重交闸是两件事） | 同上 |

★ 另有一份同款连带改动 `test/accept-env-failure.test.mjs`（t95 改了 1 处第 2 次用 `node -v`）——它**在 t93 的写区里**（t93 也改过这份），故未进上表。

**结论：3 个越界项全部必要、全部由 t95 主动点名、且与 t52/t70 同款（那两张单的 changedPaths 也都点名过）。除此之外没有越界。**

---

## 五、证据索引

### 5.1 本轮（t99）自己跑的读数

| 读数 | 值 |
|---|---|
| `npm test` | 2834 / 2833 / **0** / 1，退出码 0，41.9s |
| `node scripts/check-client-build.mjs` | 退出码 0，源哈希 `8094d0748b1bab3a` |
| `package.json` version | 0.3.1 |
| `git status --porcelain -z` | 353 个变更文件（34 覆盖 / 316 留档 / 3 越界） |
| 7 个工具 | `src/tools.js` 真定义 7 个 goal_*，与 `git show HEAD:src/tools.js` **逐字相同**（无新增/改名/丢失）；`src/index.js:4536` 注册可见名单 |

### 5.2 复核（不只转述旧 verdict，按**当前字节**重验）

| 复核项 | 结果 |
|---|---|
| **面板 ≡ 服务端**（t58/t86 主判据） | 服务端 `NEXT_STEPS`（src/accept-precheck.js）与面板 `REJECT_NEXT_STEPS_BY_CATEGORY`（src/client.js）按**稳定键 id** 逐条对比：**11 个分类 × 3 个动作 = 33 条，id 与 action 逐条同序同字** |
| 面板优先用服务端 diagnosis | `entry?.diagnosis?.category` / `entry?.accept?.diagnosis?.category` 两处引用在位 |
| 「读不出来」兜底 | src/client.js:14866-14869 逐字写着「读不出可判定的信号 ⇒ 落 'unknown'……绝不当成真失败」，只有 `exit>=1` 才落 real-failure |
| **V1 硬约束七条**（detect-runtime 当前字节） | 不 import ledger ✔；节奏只走老 `decideIdleAction`、未用 `decideIdleV2Action` ✔；mode 只读（无 setMode/switchMode/useMode/toggleMode）✔；写路径只在自己的 `sentinel/` ✔；审计带 turnNo ✔；F1 分行归属标志在位 ✔；F2 回合绑定在位 ✔ |
| **写路径隔离（真跑一轮）** | stateDir 下只有 `sentinel/{audit.jsonl, messages/s1.jsonl, seen.json}`；**ledger 目录不存在**；**审计里搜不到用户原话** |
| **F1 审计按行归属（真跑一轮）** | message 行 reason=「要提醒 1 条；**已注入**」/ idle 行 reason=「…｜**本回合注入的是消息提醒（这一条没注入）**」⇒ 只有真注入的那一行写「已注入」 |
| **t68 的 13 条回归用例**（t101/t102 改动后） | **13/13 全绿**（3 条审计归属 + 10 条注入门，含回合外认领、跨回合认领、空转提示那条路） |
| sentinel 两份用例 | sentinel-runtime + sentinel-activity = **83/83 全绿** |

### 5.3 各组验证报告（文件）

- V3：`docs/measurements/2026-12-08-full-regression-verify.md`
- V4：`docs/measurements/2026-12-08-web-detection-verify-t87e.md`（+ t87b/c/d 前轮、目录 `web-detection-verify-t87*/`）
- V5：`docs/measurements/2026-12-08-web-acceptance-diagnosis-round4.md`（+ round2/3）
- V6：`docs/measurements/2026-12-08-web-regression-c.md`（+ 目录 `web-regression-c/`，157 个文件）
- 环境/取证：`docs/measurements/2026-12-08-web-env-sentinel.md`（+ 目录）
- 复审报告：`t55-review-t29.md` / `t58-review-t56.md` / `t71-review-round2.md` / `t73-review-t72.md` / `t77-review-t76.md` / `t79-review-t78.md`
- 离线回放：`docs/measurements/2026-12-08-sentinel-replay.md` + `scripts/sentinel-replay.mjs`
- 分类准确率：`docs/measurements/2026-12-08-accept-classification-verify.md` + `scripts/accept-accuracy.mjs`

---

## 六、共享状态复原情况（实测方各自复原，本轮只读）

| 状态 | 现状 | 谁做的 |
|---|---|---|
| 检测模式 `sentinel/config.json` | **active**（V6 跑完用插件自己的 POST 路由复原，读回 `{"mode":"active"}`） | t90 |
| 二审超时 `critic-config.json` | 120000（改 130 后已改回，读回确认） | t90 |
| 桌面实例 / 桌面 profile / 主工作树 | **一律未动**（所有实测只测 web） | 全部 |
| 老账本 `ledger/` | 只读；V2 实测逐文件聚合 sha256 跑前=跑后，**改写 0** | t75 |

---

## 七、建议下一步（给发版准备 t100）

1. **发版前把 U1/U2/U3 三项未证在发版说明里写明**（都是环境/布局前提不成立，不是实现缺陷），不要含糊成「已验证」。
2. **版本号抬 0.4.0 + README/CHANGELOG 双语**（t100 的活；当前 0.3.1）。
3. **L1 值得下一轮修**（提前退回那条路径显式给 `category='repeat-evidence'`）——功能不受影响，但分类不准会让面板分类口径与权威诊断漂移。
4. **L5 建议排进下一轮**：把服务端 diagnosis 写进账本 ⇒ 面板兜底分类就不再需要、边界样本口径差自动消失。
5. **桌面端尚未实测**：本轮所有真机读数都来自 **WSL web（dsh 0.2.2-rc.2）**，桌面端是 0.2.2-rc.5 ⇒ **web 读数不代表桌面端**（这是本轮所有 V4/V5/V6 的共同限制）。
