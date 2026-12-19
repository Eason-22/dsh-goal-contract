# 真机对照实测与运行入口回放证据（t8 · 验证 2）

- 验证对象：dsh-goal-contract 0.5.5（worktree `dsh-70bf661c-ccea`，基线 `de351d8`）对照基线 0.5.4（主检出，未改动的 `plugins/dsh-goal-contract`）。
- 验证时间：2026-12-19 07:55–08:10（Asia/Shanghai）。
- 验证人：verifier-2（t8）。本轮**没有改任何产品代码 / 测试 / 文档**，只新增本目录下的证据文件与 `raw/` 里的原始读数。
- 一句话结论：**A（stderr 管道退出码误拦）、B（正常非零状态）、C（空转误判）在真实 DSH 宿主里前后对照全部通过**；D/E 的判定矩阵在**真实插件入口**上前后对照全部通过；F 的真循环拦截在真机里仍生效。**唯一未验证项：真机上没能抓到一次真实的审批拒绝/取消 result 形状**（本机 headless profile 无审批通道），已按契约如实列为限制。

---

## 0. 来源档位说明

| 档位 | 含义 | 本文中的标记 |
| --- | --- | --- |
| ① | **真机 DSH 会话原始事件**：真实 `dsh --profile … headless --json` 会话里，真实 `pwsh` / `edit` 工具经宿主执行后，宿主写出的 `tool_call` / `tool_result` 原始事件（`status` 即宿主对这次调用的成败判定） | ① |
| ② | **真实插件入口 / 真实导出回放宿主形状结果**：走插件自己的 `apply()` 的 `tools/pre-execute` + `tools/post-execute` 钩子，或 `src/detect-runtime.js` 的真实导出（`createDetectRuntime` / `buildIdleV2Rounds`）；**喂进去的结果正文全部取自 ① 的真机原始回执**，不是手搓的假对象 | ② |
| ③ | 纯函数单测 | 本报告不引用（已有 V1 全量回归覆盖） |

> ② 的输入来自 ①，但**判定链不是真机**（真机里同一回合被拦后整轮就停了，没法在同一回合里继续造第 7～14 次调用）。凡 ② 的结论都在下面逐条注明。

---

## 1. 宿主侧加载证明（前置条件：跑的到底是哪一版代码）

完整原始件：[raw/host-load-proof.txt](raw/host-load-proof.txt)

| 证据 | 读数 |
| --- | --- |
| 隔离 DSH_HOME | `C:\Users\Administrator\Documents\deepseek-harness\default-workspace\.verify-t8\home`（**不是**用户的 `~/.dsh`） |
| 隔离 profile（修复后） | `…/.verify-t8/home/profiles/verify-t8`，`node_modules/dsh-goal-contract` 是 junction，`realpath` = `…\dsh-goal-contract\.agents\worktrees\dsh-70bf661c-ccea`（== 预期目录，true） |
| 隔离 profile（修复前基线） | `…/profiles/verify-t8-base`，`realpath` = `…\plugins\dsh-goal-contract`（主检出，未改动，true） |
| 版本 | worktree `package.json` = **0.5.5**；主检出 = **0.5.4** |
| 源码哈希 | `src/index.js` worktree `f924fd0d…` / 主检出 `7508b4a3…`；`src/interrupt.js` `fb1404c3…` / `2d9d6d25…`；`src/activity.js` `a332989a…` / `7a6d8042…`；`src/idle-v2.js` `19f3100f…` / `1944ff0e…`；`src/client.js` `6e463d65…` / `c1cd797c…`（全表见原始件） |
| 宿主进程确实挂载了插件 | 插件自己在隔离目录写出运行态：`…/home/storages/dsh-goal-contract/proj-probe.log`（每个宿主进程一行 `register` + 一行 `readPendingEntries`，带 pid 与 sessionId；本次共 **11** 个宿主进程 = 11 次真机会话） |
| **两版代码真的不同（运行时行为）** | 基线会话的插件账本写下 `工具连续失败被拦截：同一个工具连续失败 6 次（工具「pwsh」）`（evidence：`tools/pre-execute（工具连续失败检测）…`）；修复后会话**没有**这条记录 |

### ⚠ 顺带发现的、对队长有影响的一件事

**用户当前桌面宿主（`~/.dsh/profiles/desktop`）的 `dsh-goal-contract` 链接仍指向主检出（基线 0.5.4，未含本次修复）。**
也就是说：本次修复**尚未**在用户正在用的桌面宿主里生效——它只在本次的隔离宿主里被验证过。要让用户桌面会话真正用上修复版，还需要把主检出更新到 0.5.5（或把 desktop profile 的链接切到 worktree）并重载插件。**本轮是验证任务，未做任何这一步**（不改用户的 profile / 主检出）。

---

## 2. A · 事故主场景（stderr 管道 + 退出码 1，第 7 次被拒 vs 正常执行）

**场景**：PowerShell 5.1 下 `Write-Output 'stdout-line'; Write-Error 'stderr-line' 2>&1 | Select-Object -First 5` —— stdout 成功、stderr 有内容、宿主在正文末尾追加 `[exit code: 1]`。同一回合连续执行 6 次，第 7 次执行任意正常 pwsh。

| | 修复前（基线 0.5.4，profile `verify-t8-base`） | 修复后（0.5.5，profile `verify-t8`） |
| --- | --- | --- |
| 档位 | ① | ① |
| 每次调用的宿主判定 | 第 1～6 步 `tool_result.status = completed`（**宿主报成功**），正文尾部 `[exit code: 1]` | 同上：第 1～6 步 `status = completed`，正文尾部 `[exit code: 1]` |
| 第 7 步 | `tool_result.status = error`，正文 = `【轮次控制 · 已拦截这一步】原因：同一工具连续失败 6 次`（旧措辞） | `status = completed`，正文 `final-ok`（**正常执行**） |
| 整轮 | `turn_end reason = {kind:"aborted", reason:{kind:"hook", reason:"goal-contract/forced-interrupt-toolFail"}}` —— **整轮被取消** | `turn_end reason = {kind:"completed"}` —— 任务继续 |
| 插件自己的账本 | 写下 `工具连续失败被拦截：同一个工具连续失败 6 次（工具「pwsh」）` | 无该记录 |
| 原始件 | [raw/raw-A-baseline-events.jsonl](raw/raw-A-baseline-events.jsonl)、[raw/raw-A-baseline-stdout.txt](raw/raw-A-baseline-stdout.txt) | [raw/raw-A-postfix-events.jsonl](raw/raw-A-postfix-events.jsonl)、[raw/raw-A-postfix-stdout.txt](raw/raw-A-postfix-stdout.txt) |

**结论：通过。** 修复后每次调用的 `isError/退出码` 与基线**逐字一致**（宿主本来就报成功），差别只在第 7 次：基线被拒并停轮，修复后正常执行。

---

## 3. B · 正常非零状态命令（答案本身是「非 0」，不是工具失败）

**场景**：`git diff --quiet`（有差异 → 1）、`findstr /C:"zzz-not-exist-t8" README.md`（没找到 → 1）等 6 条"答案就是非 0"的命令，再加第 7 条正常命令。

| | 修复前 | 修复后 |
| --- | --- | --- |
| 档位 | ①（基线在同类场景已被拦，见 A/C） | ① |
| 逐条读数 | — | 6 条全部 `status = completed`，正文尾部均为 `[exit code: 1]`（`git diff --quiet` 无输出；`findstr` 无输出）；第 7 条 `Write-Output 'final-ok-b'` → `status = completed` |
| 拦截/取消 | — | 无；`turn_end = {kind:"completed"}` |
| 原始件 | — | [raw/raw-B-postfix-events.jsonl](raw/raw-B-postfix-events.jsonl) |

**结论：通过。** 修复后这类命令既不被算成工具失败，也不停轮；测试全程只读（`git diff --quiet` / `findstr`），未改动任何文件。

---

## 4. C · 空转识别（退出码 1 的正常命令被当成"失败/无推进"）

### 4.1 真机对照（①）

同一回合 8 条**不同**的退出码 1 命令（`Write-Output "cN"; exit 1`）：

| | 修复前（基线） | 修复后 |
| --- | --- | --- |
| 实际执行了几步 | **7 步**（第 7 步被拦） | **8 步全执行** |
| 第 7 步 | `status = error`，正文 = 拦截回执 | `status = completed`，正文 `c7\r\n[exit code: 1]` |
| 整轮 | `turn_end = aborted`（`goal-contract/forced-interrupt-toolFail`） | `turn_end = completed` |
| 原始件 | [raw/raw-C-baseline-events.jsonl](raw/raw-C-baseline-events.jsonl) | [raw/raw-C-postfix-events.jsonl](raw/raw-C-postfix-events.jsonl) |

### 4.2 空转四层的量化读数（②，判定链 = `src/detect-runtime.js` 真实导出；输入正文取自 ① 的真机回执）

| 用例 | 修复前（基线 0.5.4） | 修复后（0.5.5） |
| --- | --- | --- |
| **C1** 同一用户回合 8 次不同 pwsh、退出码 1 但有正常输出 | 8 次全部 `ok=false`、`errorSignature=e-ruq12c-100`（同一个签名）；8 轮 `advance=false`；**`layer=4`，`burnRate=1`**，理由「层4 多窗口：长窗 8 轮燃烧率 1（阈值 0.6）且短窗仍无推进」 | 8 次全部 `ok=true`、`errorSignature=''`；8 轮 `advance=true`；**`layer=0`，`burnRate=0`**，「四层都没命中」 |
| **C2** 3 次相同命令、退出码 1 正常输出 | `ok=false`×3；**`layer=3`**，「层3 证据式重复：同一动作→同一报错反复 3 次：pwsh:dtbteh… ⇒ dxbtdte…」 | `ok=true`×3、`errorSignature=''`；**`layer=0`**，「四层都没命中」 |
| **C3** 正文里含一行 `[exit code: 1]` 的非命令结果（读日志） | `ok=true`、无报错签名 | `ok=true`、无报错签名（**两版都合格**，见 §8 限制） |
| **C4b** 长窗 8 轮内 3 次**真失败**（`isError:true`，正文取自真机 `edit` 失败回执） | 后 3 轮 `ok=false`、`e-hvdwpc-100` | 后 3 轮 `ok=false`、`e-ablvdt-175` —— **真失败仍然被记成失败并带签名**（失败定义没被放宽） |

原始件：[raw/probe-baseline.json](raw/probe-baseline.json)、[raw/probe-fixed.json](raw/probe-fixed.json)（探针源码 [raw/probe-round-control.mjs](raw/probe-round-control.mjs)）。

**结论：通过。** 「8 次不同 exit1 ⇒ 层4 空转」「3 次相同 exit1 ⇒ 层3 同报错」这两条误判在修复后消失；同时真失败仍被记为失败（不是把闸整体关掉）。

---

## 5. D · 同工具 / 同错连续计数（新纳入范围）

### 5.1 真机对照（①）：同一个工具连续 6 次**同一个真错**，第 7 次仍拦并停轮

真机里用 `edit` 工具编辑同一个不存在的文件（`new_string` 每次不同 ⇒ 参数不同、循环检测不介入），宿主对每次都报 `status = error`、正文恒为
`Error: cannot edit "...\scratch\missing.txt": file changed since it was read — re-read the file, then retry`。

| | 修复前（基线） | 修复后（0.5.5） |
| --- | --- | --- |
| 前 6 次 | 6 次真失败 | 6 次真失败（正文逐字相同） |
| 第 7 次 | 被拦（旧措辞「同一工具连续失败 6 次」） | **被拦，新措辞「同一工具连续 6 次报同一个错」**，`status = error` |
| 整轮 | aborted | aborted（`goal-contract/forced-interrupt-toolFail`）—— **拦得住、也真停轮** |
| 原始件 | — | [raw/raw-D-postfix-events.jsonl](raw/raw-D-postfix-events.jsonl) |

（基线侧的同场景真机读数见 §2 A 的基线会话；基线更早就把"退出码非 0"也算失败，所以它在第 6 步失败后第 7 步就拦了。）

### 5.2 判定矩阵前后对照（②，真实 `apply()` 钩子；失败正文用 ① 抓到的真机回执）

| 用例 | 修复前（基线） | 修复后（0.5.5） | 判定 |
| --- | --- | --- | --- |
| D1 同工具连续 6 次**不同**报错 | **拦**（「连续失败 6 次」） | **不拦** | 通过 |
| D2 同工具连续 6 次同一错（第 7 次） | 拦（旧措辞） | **拦**（新措辞「同一工具连续 6 次报同一个错」） | 通过 |
| D3 A→B→A→B 交替 8 次 | **拦**（「连续失败 8 次」） | **不拦** | 通过 |
| D4 5 次失败 + 1 次成功 + 1 次失败 | 不拦 | 不拦 | 通过 |
| D5 取不到错误正文的未知失败 ×6 | **拦**（把未知当失败数） | **不拦**（不延续不累计） | 通过 |
| D6 跨工具不合并（6 次 `write` 失败后调 `edit`） | 不拦 | 不拦 | 通过 |
| D7 只读工具白名单（`read` ×10） | 不拦 | 不拦 | 通过 |
| D8 阈值 | 3 ⇒ 第 4 次拦；10 ⇒ 第 11 次拦；非法值 ⇒ 第 7 次拦（回落 6） | 同上（3/10/非法→6 三档读数**逐项一致**） | 通过 |
| D9 **只有数字不同**的两个错 | 拦 | **拦**（数字归一化成 `#` ⇒ 算同一个错） | 通过（口径见 §7） |
| D10 只差时间戳 / 临时路径 / 编号 | 拦 | **拦**（归一化后同一错） | 通过 |

原始件：[raw/probe-fixed.json](raw/probe-fixed.json)、[raw/probe-baseline.json](raw/probe-baseline.json)。

**结论：通过。** 「6 次不同错不再拦」「6 次同一错仍拦并停轮」「交替不累计」「成功清零」「未知不累计」「跨工具隔离」「只读白名单」「阈值 3–10 与非法回落 6」全部符合新口径；修复版与基线的差别只在**该拦的拦、不该拦的不拦**。

---

## 6. E · 拒绝回执与旧计数器退场

### 6.1 命中清零后，拦截回执不能充数（②，真实 `apply()` 钩子）

用**真机抓到的**拦截回执正文（`raw-D-postfix-events.jsonl` 里第 7 次那条 `Error: 【轮次控制 · 已拦截这一步】原因：同一工具连续 6 次报同一个错…`）回放进 `tools/post-execute`：

| 步骤 | 修复前（基线） | 修复后（0.5.5） |
| --- | --- | --- |
| 6 次真失败 → 第 7 次 | 拦 | 拦（理由含真实次数 6） |
| 命中后回放 **6 条拦截回执**，再探一次 | **被拦**（回执把计数顶回了阈值） | **不拦**（回执既不累计也不清零） |
| 再来 5 次真失败后探一次 | 不拦 | 不拦 |
| 再来第 6 次真失败后探一次 | 拦 | **拦**（「同一工具连续 6 次报同一个错」—— 必须实打实重新攒满 6 次） |

### 6.2 用户 / 宿主审批拒绝回执不喂失败计数（②）

8 条结构化审批拒绝（`error.info = {name:'ApprovalError', code:'APPROVAL_REJECTED'}`，正文 `the user rejected tool "write"`）：修复前 **被拦**（「连续失败 8 次」），修复后 **不拦**。

### 6.3 旧计数器退场（②）

`stuck.interrupt.toolFail.enabled = false` 时，连续 6 次真实失败：**不拦**，`pre-execute` 与漂移守卫里都**不再出现**旧「【连续失败拦截】」文案（`hasOldText=false`，guard 返回空）。仓库侧另有守卫：`src` 内旧计数器名 0 命中（见 t3/t6 的测试证据）。

原始件：[raw/probe-fixed.json](raw/probe-fixed.json)、[raw/probe-baseline.json](raw/probe-baseline.json)。

**结论：通过。**

---

## 7. 两条必须写明的口径结论（不是漏报、不是误报）

### 7.1 只有数字不同的两个错 ⇒ 归一化后算「同一个错」（已接受口径）

- 读数（②，D9）：6 条只有数字不同的报错（`...disk full (attempt 100, took 1ms)...` … `attempt 600, took 6ms`）在修复版里**第 7 次照样被拦**，理由「同一工具连续 6 次报同一个错」。
- 依据：`src/idle-v2.js` 的 `idleV2NormalizeVolatile` 把时间戳→`<time>`、UUID→`<uuid>`、地址→`<addr>`、临时路径→`<tmp>`、**数字→`#`**，再整条归一化后哈希。
- 结论：这是**用户已拍板的取舍**（数字当易变内容抹平，避免"同一个错每次编号不同 ⇒ 永远攒不满阈值"）。它带来的副作用是「只有数字不同的两个错会被当成同一个错」——这是**已接受的口径**，不是本次修复引入的漏报/误报。

### 7.2 命令类工具「仅退出码非 0」不再进入 toolFail 链（用户拍板的有意取舍）

- 读数（①，§2 A）：6 次**宿主报成功**（`status=completed`）但正文带 `[exit code: 1]` 的 pwsh 调用，修复版**不计入** toolFail，第 7 次正常执行。
- **没有靠它恢复误拦**：真正被拦的证据来自宿主**明确报失败**的调用（`status=error`，`isError:true`）——真机 D 场景（`edit` 同一个不存在的文件，6 次同一个真错）修复版**第 7 次照样被拦并停轮**；② 的 D2/D4/D8 读数同样建立在 `isError:true` 的结果上。
- 结论：「命令类工具只看 `isError`、不看退出码」是**用户拍板的有意取舍**（退出码是命令的答案，不是工具失败），**不是意外漏报**；代价是「真失败但宿主没标 `isError` 的命令」不再触发 toolFail —— 这是取舍的一部分。

---

## 8. F · 原功能回归

| 项 | 读数 | 档位 | 判定 |
| --- | --- | --- | --- |
| 真循环（同一参数 + 同一结果）仍第 4 次拦 | 4 次**参数完全相同**（含 `description`）、结果相同的 `pwsh` 调用：第 1～3 次 `completed`，**第 4 次被拦**，「原因：同一动作连续 3 次没有新输出」，`turn_end = aborted`（`goal-contract/forced-interrupt-loop`）。原始件 [raw/raw-F-loop-postfix-events.jsonl](raw/raw-F-loop-postfix-events.jsonl) | ① | 通过 |
| （附带读数）参数只差 `description` 时不触发循环 | 同一条命令但 `description` 写成"第 N 步"时，4 次全部放行 —— 循环指纹含参数，符合设计 | ① | 符合预期 |
| 文本重复 / 目标验收证据 / 其它回归 | 引用 V1 全量回归：`node --test test/` EXIT=0，tests 3555 / pass 3554 / fail 0 / skipped 1（t3 记录，t16 复核），本轮不重复造轮子 | ③ | 通过 |

---

## 9. 未完成 / 受限项（如实说明）

1. **未能在真机上抓到一次真实的审批拒绝 / 取消 result 形状。** 本机隔离 headless profile 没有审批通道（`authorization` 在 headless bundle 里是 disabled，也没有审批 UI），无法让宿主真的走一次 `ask → rejected/cancelled`。替代证据：读宿主打包源码 `app.asar/dsh/node_modules/@deepseek-ai/dsh-tools/src/pipeline.ts` —— `approvalDenial(reason, code)` 返回 `{kind:'deny', reason, info:{name:'ApprovalError', code:'APPROVAL_REJECTED'|'APPROVAL_CANCELLED'|'APPROVAL_UNAVAILABLE'}}`，`toolErrorResult` 包成 `{content:[{type:'text',text:`Error: ${message}`}], isError:true, error:{message, info}}`；插件的结构化分支与三条英文兜底模式与之逐条吻合。**该分支在本机只做到"源码级 + ②回放"验证，没有真机抓取**。
2. **C4（3 次真失败）在两版里都只到 `layer=0`**：本轮 C4/C4b 的配方没有触发空转层3（层3 需要更长的窗口/证据组合，见 `idle-v2.js` 的 `IDLE_V2_REPEAT_ERROR_MIN`/`IDLE_V2_LONG_WINDOW_ROUNDS`）。已用 C4b 证明**真失败仍被记成 `ok=false` + 报错签名**，即"失败定义没被放宽"这一要点成立；层3 对真失败的**触发**未在本轮单独复现（t3/t16 的单测已覆盖）。
   > ★ 注记（2026-12-19）：`IDLE_V2_REPEAT_ERROR_MIN` 所属的“空转层3 证据式重复”已在 2026-12-19《提醒与双语关键词》方案中删除（连同 4/3/3/6 阈值一起移除）；本条为当时的历史实测记录，仅保留原始受限说明，不代表现行实现。
3. **C3（正文含 `[exit code: 1]` 的日志）在基线与修复版都是 `ok=true`**：这一条**基线本来就合格**，本轮没有观察到"修复前失败、修复后成功"的差别，如实记录。
4. **E3（旧计数器退场）在基线侧同样没有命中旧文案**：本轮探针走的是 `tools/pre-execute` + 漂移守卫这两条路径，基线 0.5.4 在这两条路径上也没有产出旧「【连续失败拦截】」文案；"旧计数器已整体退场"的全仓结论由仓库内守卫测试给出（`src` 内旧名 0 命中，t3/t6 记录）。
5. **用户桌面宿主仍未加载修复版**（见 §1 末尾）：本轮是验证任务，未改用户 profile / 主检出。
6. **② 档的固有局限**：真机里同一回合被拦后整轮就停，因此"第 7～14 次"这类序列只能在插件入口上回放；② 的输入正文 100% 取自 ① 的真机回执，但判定链不在真机里跑。

---

## 10. 复现命令（原文）

```powershell
# 隔离环境（DSH_HOME 重定向，用户的 ~/.dsh 与桌面 profile 不受影响）
$iso='C:\Users\Administrator\Documents\deepseek-harness\default-workspace\.verify-t8\home'
$env:DSH_HOME=$iso
$env:ELECTRON_RUN_AS_NODE=1
$dsh='C:\Users\Administrator\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe'
$cli='C:\Users\Administrator\AppData\Local\Programs\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js'

# 修复后（profile verify-t8 → worktree）
& $dsh --expose-internals $cli --profile verify-t8      headless --json "<A 场景 7 步提示>"
# 修复前（profile verify-t8-base → 主检出 0.5.4）
& $dsh --expose-internals $cli --profile verify-t8-base headless --json "<同一提示>"

# ② 档探针（真实插件入口回放，baseline 与 fixed 各跑一次）
node .verify-t8\probes\probe-round-control.mjs "<插件根目录>" ".verify-t8"
```

> 说明：`verify-t8` / `verify-t8-base` 两个 profile 是在 `…/.verify-t8/home/profiles/` 下新建的隔离 profile（`package.json` 只挂 `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-headless` + 一个 junction 到插件），并把 headless 默认禁用的 `credentials` 服务重新打开以读取 `~/.dsh/.credentials.yaml` 里的 `DEEPSEEK_API_KEY`（只读复制一份到隔离 home，不改用户那份）。**未发布、未推远端、未改用户主检出。**
