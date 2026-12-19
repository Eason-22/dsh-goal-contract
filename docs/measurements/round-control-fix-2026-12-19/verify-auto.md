# 轮次控制 / 失败判定扩大修复 —— 独立自动验证记录（verify-auto）

- 记录人：verifier-1（只读验证；本轮只写本文件，未改 src / test / README / package.json / dist）
- 工作树：`plugins/dsh-goal-contract/.agents/worktrees/dsh-70bf661c-ccea`
- 基线：`de351d8 fix(goal-contract): 解开目标提醒与验收等待的死锁`
- 日期：2026-12-19
- 结论：**通过（无阻断项）**。另列 3 条非阻断残留 + 3 条信息项（见 §6）。

---

## 0. 本次实际执行的命令与原始读数

| # | 命令 | 退出码 | 关键读数 |
|---|---|---|---|
| C1 | `node --test test/` | 0 | `tests 3555 / pass 3554 / fail 0 / cancelled 0 / skipped 1 / todo 0 / duration_ms 94608.6888` |
| C2 | `node --test test/round-control-fail-fix.test.mjs test/lane-fail-wire.test.mjs test/lane-fail-counter.test.mjs test/interrupt.test.mjs test/interrupt-exit-code.test.mjs test/interrupt-wiring.test.mjs test/sentinel-activity.test.mjs test/sentinel-runtime.test.mjs` | 0 | `tests 170 / pass 170 / fail 0 / skipped 0 / todo 0` |
| C3 | `node src/client.js --check` | 0 | `[dsh-goal-contract] 客户端产物与源码同步（源哈希 6e463d65fb1bbde3）：…/dist/client.js` |
| C4 | `node --check src/index.js` / `src/activity.js` / `src/idle-v2.js` / `src/interrupt.js` / `src/debts.js` / `dist/client.js` | 全部 0 | 无语法错误 |
| C5 | `node -e "…JSON.parse(package.json)…"` | 0 | `BOM3: false` / `version: 0.5.5` / `strictparse:OK` |
| C6 | 自写探针（跑完即删，见 §5） | 0 | 19/19 PASS |

全量回归原始尾部读数（C1 落盘文件 `$env:TEMP\verify-auto-fulltest.txt` 尾部）：

```
ℹ tests 3555
ℹ suites 0
ℹ pass 3554
ℹ fail 0
ℹ cancelled 0
ℹ skipped 1
ℹ todo 0
ℹ duration_ms 94608.6888
```

唯一 skipped 项（原始行）：

```
﹣ 真实 Cordis 里能挂载本插件 (0.1277ms) # 本机找不到 @deepseek-ai/cordis，跳过真实挂载
```

---

## 1. 全量自动回归（C1 / C2）

**判定：通过。**

- `fail 0`、`cancelled 0`、`todo 0`，退出码 0；不满足「任何 fail>0 即不通过」的否决条件。
- 唯一 skipped 是**既有环境型 smoke**（本机缺 `@deepseek-ai/cordis` ⇒ 跳过一次真实挂载），与本轮失败判定口径无关，也不属于「关键契约测试」。
- skip/todo 盘点（对 `test/` 全量扫描 `.skip(` / `todo:` / `xit(`）：
  - `test/evidence-matching.test.mjs:156,191`（本机不能 spawn 子进程 EPERM）、`test/real-stream-fixture.test.mjs:175,203,228,267`（本机没有那份会话日志）、`test/verify-tests-script.test.mjs:146`（**被测脚本里的字符串**，不是真 skip）——**全部为既有、与本轮无关的跳过**。
  - `git diff de351d8 -- test/` 中**没有新增任何 skip/todo**（唯一命中是 `process.exit(7)` 被我的 `xit\(` 正则误匹配，非新增跳过）。
  - 本轮**没有删除任何测试文件**（`test/` 下 `*.test.mjs` 仍为 264 个）。
- 注册守卫：`test/index.js` 逐条引用，脚本核对结果 `files: 264 / missing: []`，且 `round-control-fail-fix` 已登记；仓内自带用例「垫片自检：目录里每份 *.test.mjs 都必须被本文件引用」在 C1 中通过。
- 关键 8 个契约文件单跑（C2）170/170 全绿，确认不是「被别处的失败掩盖」。

## 2. 构建同步 / 版本 / 改动范围（C3 / C4 / C5 + `git status`）

**判定：通过。**

- `node src/client.js --check` 退出 0，并打印「客户端产物与源码同步（源哈希 6e463d65fb1bbde3）」；`dist/client.js` 首行 `source-sha256` 与之相同（`git diff` 显示 `c1cd797c16d7bc1c → 6e463d65fb1bbde3`）⇒ 客户端产物与源码同步。
- `package.json`：版本 `0.5.5`；前 3 字节非 `EF BB BF`（**无 BOM**）；`JSON.parse` **严格可解析**；`git diff` 显示该文件**只改了 version 一行**。
- 改动范围（`git status --porcelain`，相对基线 `de351d8`）：改动 20 个已跟踪文件 + 1 个新增测试文件 `test/round-control-fail-fix.test.mjs`，全部落在 `src/ dist/ test/ docs/measurements/ README*.md CHANGELOG.md package.json` 之内，**无越界、无临时垃圾**（我自写的两个探针脚本 `tmp-verify-probe*.mjs` 已在验证结束后删除，最终 `git status` 中不存在）。
- `git diff --stat de351d8`：20 files changed, 1758 insertions(+), 1109 deletions(-)。

## 3. 独立源码 / 调用面审计

### 3.1 唯一失败定义（通过）

- 判定入口收敛在两处导出：`src/index.js:16310 interruptResultIsError`、`src/activity.js:517 isErrorResult`；两者口径一致：`isError === true` ⇒ 失败；`isError === false` ⇒ 成功；`isError` 缺失时才看旧格式 `error` 字段，且空白串 / `false` / `0` / `null` / 空对象不算失败。
- **不存在按退出码判失败的活路径**：`grep exitCode|opsShell|\[exit code` 在 `src/` 内命中的全部位置，除下述注释外都不是判定输入：
  - `src/activity.js:484-485,507-509,850` —— 明确写明「退出码非 0 / 正文 `[exit code: N]` 不再参与失败判定」的注释；
  - `src/idle-v2.js:251-253,324-326` —— 明确写明「不再看正文里的 `[exit code: 1-9]`、error、失败、拒绝、denied 字样」；
  - `src/index.js:16380` —— 注释「不读 `result.value`（stdout/exitCode 不是报错正文）」；
  - `src/ledger.js` / `src/critic.js` / `src/tools.js` / `src/accept-precheck.js` / `src/client.js:15642` 里的 `exitCode` 属于**验收证据命令 / 里程碑证据**这一另一个领域（判断「证据命令跑没跑通」），与「工具调用失败判定」无关，不在本轮口径内（`src/accept-precheck.js:947` 同理）。
- 接线层（`src/index.js:10255-10274 recordInterruptCall`）把失败态统一成 `{isError, rejected, errorText}` 交给追踪器；`tools/result` 钩子（`src/index.js:13841-13842`）先判 `interruptResultIsRejection` 再判 `interruptResultIsError`，**被拒绝的调用既不进失败记录也不进成功记录**。

### 3.2 空转识别对齐（通过）

- `src/idle-v2.js:262 idleV2ErrorSignature`：**只认 `result.isError === true`**，其余一律返回空串；不再按正文猜。
- `src/idle-v2.js:336 idleV2WriteLanded`：**只认 `hit.isError !== true`** 判「没落盘」，不再看 `[exit code]` / 拒绝 / denied 字样；「退出码非 0 的写也算落盘」这一**已知代价**已在 `src/idle-v2.js:327-330` 写明。
- `src/activity.js:877-887`：失败但取不到报错正文时，`errorSignature` 与 `resultFingerprint` **同时置空**，堵住 `src/detect-runtime.js:454` 的 `tool.errorSignature || tool.resultFingerprint` 兜底把结果指纹当报错签名。
- 真循环仍由 `src/interrupt.js:265-332` 的循环检测（一模一样 / 来回摆）负责，判据与阈值未动。

### 3.3 旧计数器退场（通过）

- `grep failCounter|createFailCounter|formatFailInterruptDenial|FAIL_INTERRUPT_THRESHOLD|FAIL_COUNTER_SESSION_TTL_MS|FAIL_COUNTER_FALLBACK_SESSION|failInterruptDenial` 在 `src/` 内 **0 命中** ⇒ 旧独立计数器不再能在运行时独立拦截。
- `src/index.js:10296-10299`：toolFail 判定**只在** `tools/pre-execute` 的同一个检测器里做，且受 `cfg.toolFailEnabled`（= `interrupt.toolFail.enabled`）开关管理；`src/index.js:9200-9208`：每个会话各建 `fail` / `loop` 两套追踪器 ⇒ **计数按会话隔离**。
- `src/interrupt.js:145` 仍保留一行 `/^【连续失败拦截】/`：**只作历史拒绝回执的识别模式**（不产出、不参与判定），理由与守卫写在 `test/lane-fail-counter.test.mjs:73-75`（逐字断言它只能是 `DENIAL_RECEIPT_PATTERNS` 里的正则）⇒ 符合 AGENTS.md §14「有意保留须有明确理由且不参与判定」。

### 3.4 拒绝 / 拦截回执不喂失败计数（通过）

- `src/index.js:16433 interruptResultIsRejection`：结构化身份（`ApprovalError` / `APPROVAL_REJECTED|CANCELLED|UNAVAILABLE` / `ABORTED|ABORTED_BEFORE_DISPATCH`）+ 文本回执（本插件拒绝文案、宿主审批英文原文）。
- `src/interrupt.js:225-237`：被拒绝的调用**既不累计、也不清零已有链**；未知失败（正文空）**断链不累计**；成功一次**清零**。

## 4. 按已批准契约逐项判定

| 契约条目 | 判定 | 证据（文件:行 / 原始读数） |
|---|---|---|
| 唯一失败定义（只认宿主 `isError`；退出码不算失败） | **通过** | `src/index.js:16310-16315`、`src/activity.js:517-522`；探针 §5.1：退出码非 0 且 `isError:false` 连续 6 次 ⇒ 不拦 |
| 拒绝 / 拦截回执不计失败 | **通过** | `src/index.js:16433-16447`、`src/interrupt.js:225`；探针：拒绝回执 12 次 ⇒ 不拦；5 次真失败 + 1 条拒绝 + 1 次真失败 ⇒ 第 6 次真失败才拦（count=6） |
| 「同会话 + 同工具 + 连续同一归一化报错」累计 | **通过** | `src/interrupt.js:215-236`（`failChain` 按会话实例 + 工具名分桶 + 签名比较）；探针：同错 6 次 ⇒ `toolFail` count=6，理由「工具「write」已连续 6 次报同一个错（阈值 6）」 |
| 不同错断链 | **通过** | 探针：6 次不同错 ⇒ 不拦；`test/interrupt.test.mjs:140` |
| A↔B 交替不累计 | **通过** | 探针：A/B 交替 8 次 ⇒ 不拦；`test/interrupt.test.mjs:161`、`test/lane-fail-wire.test.mjs:221` |
| 成功清零 | **通过** | 探针：5 失败 + 1 成功 + 1 失败 ⇒ 不拦；`src/interrupt.js:228`；`test/lane-fail-wire.test.mjs:199` |
| 未知失败（取不到正文）不累计 | **通过** | 探针：空正文失败 6 次 ⇒ 不拦；`src/interrupt.js:229-230`；`test/lane-fail-wire.test.mjs:315`（接线⑤b） |
| 跨工具隔离 | **通过** | 探针：A 工具 6 次 ⇒ B 工具不连坐、A 仍拦；`src/interrupt.js:190`（`Map` 按工具名分桶） |
| 阈值默认 6、范围 3–10 不变 | **通过** | 探针：阈值 3 ⇒ 第 4 次拦；阈值 10 ⇒ 第 10 次拦；非法值回落 6；`src/interrupt.js:183`（`readMax` + `DEFAULT_TOOL_FAIL_MAX`）；`test/round-control-fail-fix.test.mjs:347` 断言 `[3,10,6]`；`src/stuck.js:95` |
| 归一化（时间/临时路径/耗时/编号不同仍算同一个错） | **通过** | 探针：6 条仅时间/路径/耗时不同的报错 ⇒ count=6；`test/lane-fail-wire.test.mjs:249` |
| 空转四层对齐（不再按正文/退出码猜失败） | **通过** | `src/idle-v2.js:262,336`；`test/round-control-fail-fix.test.mjs:326-335` |
| 真循环仍由循环检测保护 | **通过** | `src/interrupt.js:286-325`；`test/interrupt.test.mjs` 循环段 9 例 + `test/interrupt-wiring.test.mjs` 全绿 |
| toolFail 用户文案真实 | **通过** | `src/interrupt.js:277`（真实 streak 与阈值）、`src/index.js:5803`（证据「同一个工具连续 N 次报同一个错（配置阈值）」）、`src/debts.js:450`（「同一个工具连续报同一个错被拦截」）、`src/client.js` 设置行 label「工具连续报同一个错」/ 横幅「⚠️ 已强制打断：同一个工具连续报同一个错」；`test/round-control-fail-fix.test.mjs:341-379` 逐字断言（含 dist 产物） |
| 旧计数器退场且开关关闭无旧文案拦截 | **通过** | `src/` 旧名 0 命中；`test/lane-fail-wire.test.mjs:399`（接线⑧：`toolFail.enabled=false` 时 6 次真失败不拦、guard 不返回旧「【连续失败拦截】」） |
| 回归全绿（循环 / 文本重复 / 证据验收等） | **通过** | C1 全量 `fail 0`；C2 关键 8 文件 170/170 |

## 5. 独立探针（不引用仓内任何 test/ 文件，跑完删除）

### 5.1 行为探针（19 项全 PASS，原始输出见 §0-C6）

覆盖：同错 6 次拦截 / 新文案 / 无旧措辞；6 次不同错不拦；A↔B 交替不拦；成功清零；空正文失败不累计；拒绝回执 12 次不拦且不打断已有链；跨工具隔离；退出码非 0 不拦；阈值 3/10/非法回落 6；易变内容归一化后仍是同一个错。
`FAIL 数： 0 / 共 19`。

### 5.2 两层口径差异探针（发现差异，如实记录）

输入形状 → 两层读数：

| 输入 | `activity.toolErrorTextOf` | `index.interruptResultErrorText` | `activity.isErrorResult` | `index.interruptResultIsError` |
|---|---|---|---|---|
| `{isError:true, content:[], meta:{opsShell:{exitCode:1}}}` | `'{"opsShell":{"exitCode":1}}'`（伪正文） | `''` | true | true |
| `{error:{exitCode:1}}`（无 isError） | `''` | `''` | **false** | **true** |
| `{error:{code:500}}`（无 isError） | `''` | `''` | **false** | **true** |
| `{isError:true, content:[{type:'text',text:'   '}]}` | `''` | `''` | true | true |
| 真失败（EACCES） | `'EACCES: permission denied'` | 同左 | true | true |

（真失败的签名两层一致：`e-1t47cbf-25`；与 `test/round-control-fail-fix.test.mjs:112-143` 的断言一致。）

## 6. 残留与风险（均**非阻断**，如实列出）

- **N1（中·文案口径）** `src/index.js:6189` `SUBAGENT_INTERRUPT_REASONS['tool-fail-interrupted'] = '工具连续失败'`，而同一 check id 在 `src/debts.js:450` 的标签是「同一个工具连续报同一个错被拦截」——同一件事两种说法（AGENTS.md §14「一处口径只有一种说法」）。该值用于「通知主代理时的简短原因」，且经 reviewer-1 裁决保留为稳定类别名，故不判阻断；但面向用户的文案仍存在两种说法，建议后续统一。
- **N2（低·旧格式分支两套失败定义）** `src/activity.js:517 isErrorResult` 的旧格式判定（`legacyErrorFieldIsFailure`）只认字符串 / 对象 / `Error` 实例，**数字字段不算失败**；`src/index.js:16310 interruptResultIsError` 的 `hasMeaningfulErrorPayload` 把**任何有限数字都算有效载荷**。故 `{error:{exitCode:1}}` / `{error:{code:500}}` 两层结论相反（见 §5.2）。t11 已把「收敛到同一导出」列为后续项（F5），评审亦按非阻断处理；但「唯一失败定义」在**旧格式分支**上尚未真正合一。
- **N3（低·伪正文）** `src/activity.js:421-448 visibleErrorTextOf` 对「没有已知文本字段 / 没有 type / 非空对象」仍保留 `JSON.stringify` 兜底，`src/index.js:16386-16398` 的同名逻辑**没有**兜底。故 `meta={opsShell:{exitCode:1}}` 时采集层会得到 `'{"opsShell":{"exitCode":1}}'` 这段**由退出码拼出来的伪正文**并生成签名（实测 `e-au0uq1-27`），而轮次控制层得到空串。退出码仍然**不决定失败**，但它仍可能以 JSON 形式进入采集层的报错签名 —— 与「不按退出码/不拼 JSON 猜正文」的初衷有一处不一致。
- **N4（低·既有软路径）** `src/debts.js:4110-4144` 仍有「同一工具连续失败 ≥3 次 ⇒ 记一条欠账（工具 X 可能坏了）」的软路径（**不拦截、只记账**），其失败输入已统一到 `interruptResultIsError` 且拒绝不计。它与硬拦那条「必须同一个错」的语义不同，属既有行为，非本轮引入。
- **N5（信息）** `src/interrupt.js:145` 的 `/^【连续失败拦截】/` 有理由保留（识别历史拒绝回执），不参与判定产出，守卫测试在 `test/lane-fail-counter.test.mjs:73-75`。
- **N6（信息·残留边界）** 无结构化身份、也不在已知拒绝文案名单内的第三方闸拒绝（纯文本校验型）仍按普通失败计数 —— 实现者已上报、待队长裁决，本轮未擅自扩展名单。
- **N7（信息·归一化代价）** 「只差编号/数字」的两个错会被归一化成同一个错（探针实测 count=6）——属已批准的归一化口径，README 第 38 行已写明「编号等易变内容不同仍算同一个错」。

## 7. 判定

**通过。** 全量自动回归 `fail 0 / skipped 1（既有环境型）/ todo 0`、退出码 0；客户端产物与源码同步（哈希 `6e463d65fb1bbde3`）；`package.json` 为 0.5.5、无 BOM、严格 JSON 可解析；改动范围无越界、无临时垃圾；源码审计确认**不存在活跃的退出码/正文字样猜工具失败或空转失败的路径**，旧 `failCounter` 已整体退场且不再独立拦截，拒绝回执不喂计数；已批准契约的每一项都有可复跑的原始读数支撑，正反两面并存、期望值与契约一致（非按当前实现倒推）。无阻断项；N1–N4 为非阻断残留，已给出文件与行号，供后续收敛。
