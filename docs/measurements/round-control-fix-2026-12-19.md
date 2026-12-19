# dsh-goal-contract 0.5.5 实测交付报告：只拦「同一个工具连续报同一个错」

> 后续说明（2026-12-19）：本报告完成于补记等待态修复前，原始读数未改；后续「被打断补记路径也读取运行中子代理数」修复与 Linux/WSL 复验见 [idle-backfill-fix-2026-12-19.md](idle-backfill-fix-2026-12-19.md)。

- **交付状态：通过**（三份审查最终均 `verdict=pass`；三份验证均已完成且无阻断项；最终全量回归 `fail 0`，退出码 0）。**未提交、未推送、未发布**——0.5.5 目前只在 worktree `dsh-70bf661c-ccea` 里。
- 被测版本：`dsh-goal-contract` **0.5.5**（worktree `plugins/dsh-goal-contract/.agents/worktrees/dsh-70bf661c-ccea`，基线 commit `de351d8`）；对照基线为未改动的主检出 **0.5.4**。
- 报告日期：2026-12-19。

## 先用大白话说清楚

以前插件把「命令退出码不是 0」也当成工具失败，而且轮次控制里另有一套旧计数器，只按「失败次数」累计到阈值就拦；空转哨兵也会凭退出码或正文里的 `[exit code: 1]` 猜失败。真实使用里就出现：PowerShell 5.1 下一段 stdout 正常、stderr 有内容、末尾被宿主追加 `[exit code: 1]` 的命令，连着跑 6 次后，第 7 次哪怕是一条正常命令也被拦下，**整轮被停掉**；`git diff --quiet` 这种答案本来就是非 0 的命令、只读日志、用户点拒绝的审批回执，也被算成失败，甚至被判成空转。

0.5.5 把尺子收成一把：

1. **只有宿主明确报告这次调用失败（`isError: true`）才算真失败**；退出码只是命令的答案，不是失败。
2. **被拒绝 / 被拦下的回执不算失败**：用户拒绝审批、各道闸与轮次控制自己拦下的调用，工具根本没执行，不喂计数，也不打断已有链。
3. **连续失败只数「同一个工具、连续同一个归一化报错」**：换一个错就断链，成功一次清零，取不到报错正文的未知失败不累计，不同工具各数各的。
4. **旧独立失败计数器整体退场**：只剩轮次控制这一套 `toolFail` 检测器，受同一个设置开关管理。
5. **空转识别用同一把尺**：退出码非 0 但宿主报成功的命令不再被判「失败 / 没进展 / 同报错」，真正的宿主失败仍会被看见；同一参数同一结果的循环仍由轮次控制拦。

### 用户视角变化（一眼看懂）

| 场景 | 修复前（0.5.4） | 修复后（0.5.5） |
| --- | --- | --- |
| PS5.1 stderr 管道、退出码 1、输出正常，连做 6 次再执行第 7 条正常命令 | 第 7 条被拦，整轮取消（旧文案「同一工具连续失败 6 次」） | 第 7 条正常执行，整轮正常完成 |
| `git diff --quiet`、`findstr` 没找到等「答案就是非 0」的命令连做 6 条 | 退出码被当失败累计（同机制在 A/C 场景被拦） | 6 条都正常完成；第 7 条也正常完成 |
| 只读日志 / 普通输出里出现 `[exit code: 1]` | 采集层按退出码猜失败、给报错签名 | 成功、不算空转，没有报错签名 |
| 同一个工具连续 6 次**不同的错** | 第 7 次被拦（「同一工具连续失败 6 次」） | 不拦 |
| 同一个工具连续 6 次**同一个真错** | 第 7 次被拦并停轮（旧文案） | 仍拦并停轮，文案为「同一工具连续 6 次报同一个错」 |
| 用户拒绝审批 / 拦截回执回放 | 拒绝回执被当失败累计，8 条就能顶到阈值 | 不累计、不清零；命中后必须重新实打实失败满 6 次才再拦 |
| 8 条退出码 1 的正常命令 / 3 次相同退出码 1 的命令 | 8 条判层4 空转（燃烧率 1）；3 次判层3 同报错 | 都判「四层都没命中」（layer 0，燃烧率 0） |
| 关掉「工具连续失败」开关 | 旧设计另有一套不受同一开关管理的独立计数器 | 旧计数器已整体退场；关掉开关后 6 次真失败不拦，也不再出现旧拦截文案 |
| 设置页 / 拦截文案 | 「工具连续失败」「同一工具连续失败 N 次」 | 「工具连续报同一个错」「同一工具连续 N 次报同一个错」（N 是真实次数） |

### 没修 / 没改变的边界

- 阈值不变：工具连续失败默认 **6**，设置页可调 **3–10**（非法值回落 6）；只读工具白名单照旧不计数。
- 循环检测（默认 3）、文本重复（默认 30）的判据与阈值不变；空转四层阈值、等待态、终态、提示节奏不变。
- 一个**有意取舍**：命令类工具只看宿主 `isError`，不看退出码。因此「命令真的失败了、但宿主没有标 `isError: true`」不会再触发 toolFail 拦截——这是用户拍板的口径，不是漏报。
- 归一化把时间戳、临时路径、耗时、UUID、地址、**数字**都抹平成占位符，所以「只差数字的两个错」算同一个错——已接受口径。
- 几条非阻断残留仍在（两份失败定义实现、采集层对未知对象的 JSON 兜底、第三方纯文本拒绝的边界、两处旧措辞、一个既有软提醒路径等），完整列在文末「限制、未完成与残余风险」，不省略、不粉饰。

---

## 一、关口核对：三份审查与三份验证

| 关口（任务） | 最终结论 | 要点 |
| --- | --- | --- |
| 审查 A：轮次控制失败判定、拒绝计数、同错连续计数、旧计数器收口（t4 初审 → t15 修复 → **t16 复审**） | **pass** | 初审 1 个阻断（空白结构化 content 被 `JSON.stringify` 当报错正文）已在 t15 接线层真正闭环；复审确认唯一失败定义、拒绝不计失败、同错连续、旧计数器退场、真实文案契约成立；余 4 条非阻断 |
| 审查 B：空转识别统一失败定义、清除文本猜错、界面文案与产物（t5 初审 → t11 修复 → t14 补修 → **t12 复审 + 复核**） | **pass** | 初审 1 high + 1 medium + 3 low 已修；复审确认只认 `isError`、不截断、空正文不产生 `e-0-0`；队长在 t12 之后追加的复核确认 t14 修掉空白结构化块伪签名；余 low 非阻断 |
| 审查 C：自动测试改写/新增、用户文档与版本说明（**t6**） | **pass** | 旧口径测试全仓 0 残留、旧断言真改写、正反覆盖齐、`test/` 无新增 skip/todo、264 份测试全登记；1 条非阻断提醒（发布前补一处旧提醒文案） |
| 验证 1：独立自动回归、契约符合性与旧路径残留（**t7**） | **通过（无阻断）** | 全量 `node --test test/` 退出码 0：tests 3555 / pass 3554 / fail 0 / skipped 1（既有环境型）；关键 8 个契约文件单跑 170/170；自写 19 项行为探针全 PASS；4 条非阻断残留 |
| 验证 2：真实 DSH 宿主前后对照实测与运行入口回放（**t8**） | **通过（1 项受限）** | A/B/C 在真实 DSH 宿主里前后对照通过；D/E 在真实插件入口回放通过；F 真循环仍第 4 次拦；**真机审批拒绝 result 形状未抓到**（headless 无审批通道），只做到宿主打包源码 + 回放入口；另发现用户桌面宿主仍加载 0.5.4 |
| 验证 3：独立黑盒对抗、旧残缺口与「故意改坏必红」变异检验（**t9**） | **有条件通过（无阻断）** | 独立黑盒 70 项检查 / 0 失败（另有 2 条 INFO）；6 类旧缺陷注入后变红用例数 6/4/2/2/4/2（去重后每类 ≥2）；3 条非阻断残留 |

**关口结论：三份审查最终均 `verdict=pass`；三份验证均已完成且无未解决阻断 findings / repair。** t4、t5 是已关闭的第一轮退回记录（needs_revision），分别由 t15→t16、t11/t14→t12 闭环；不是当前未解决项。t9 的「有条件」指它自己只能做本地 Node 黑盒与变异、未起真实 Cordis、未做真机（真机由 t8 承担），结论仍是无阻断通过。

---

## 二、日期、版本、环境与测什么

| 字段 | 读数 |
| --- | --- |
| 日期 | 2026-12-19（本报告收尾快照于 08:05–08:08 Asia/Shanghai 实跑） |
| 版本 | `package.json` = **0.5.5**（无 BOM、严格可解析；相对基线只改 `version` 一行）；`PLUGIN_VERSION` 已同步 0.5.5（t13）；基线 commit `de351d8`；**未发布** |
| 环境 | Windows 桌面版 DeepSeek Harness；Node **v24.22.1**；工作树 `C:\Users\Administrator\Documents\deepseek-harness\default-workspace\plugins\dsh-goal-contract\.agents\worktrees\dsh-70bf661c-ccea`。真机对照走隔离 `DSH_HOME=…\.verify-t8\home`（不改用户 `~/.dsh`），修复后 profile `verify-t8` 以 junction 指向本 worktree，基线 profile `verify-t8-base` 指向主检出 0.5.4；插件加载方式 = `link:` / junction 源码 |
| 测什么 | ① 修复前（0.5.4）与修复后（0.5.5）在同一场景的并排读数；② 唯一失败定义（只认宿主 `isError`，退出码/正文标记不算失败、空 error 不算失败）；③ 同工具同归一化错连续累计与断链、清零、未知、跨工具隔离、阈值、白名单；④ 拒绝/拦截回执不喂计数、命中清零后须重新满 6 次；⑤ 空转层3/层4 与真失败对照；⑥ 旧计数器退场与开关；⑦ 用户文案；⑧ 全量测试、构建同步、版本、改动范围、宿主确实加载修复版 |

---

## 三、怎么跑（复现命令）

```powershell
# 收尾快照（本报告实测）
node --test test/
node src/client.js --check

# 版本 / BOM / 严格 JSON
node -e "const fs=require('fs');const b=fs.readFileSync('package.json');console.log('BOM3:',b[0]===0xEF&&b[1]===0xBB&&b[2]===0xBF);const j=JSON.parse(b.toString('utf8'));console.log('version:',j.version,'strictparse:OK')"

# 改动范围
git status --short
git diff --stat de351d8

# 真机前后对照（隔离 DSH_HOME；完整命令原文见 verify-host.md §10）
# 修复后：& $dsh --expose-internals $cli --profile verify-t8      headless --json "<场景提示>"
# 修复前：& $dsh --expose-internals $cli --profile verify-t8-base headless --json "<场景提示>"
# 回放探针：node .verify-t8\probes\probe-round-control.mjs "<插件根目录>" ".verify-t8"
```

- 真机复现细节、隔离 profile 构造与原始命令：[verify-host.md](round-control-fix-2026-12-19/verify-host.md) §10。
- 验证 1/3 的独立探针与变异实验命令见 [verify-auto.md](round-control-fix-2026-12-19/verify-auto.md)、[verify-adversarial.md](round-control-fix-2026-12-19/verify-adversarial.md)；它们的临时实验目录在系统 `%TEMP%`，不进版本库。
- 本轮 `node --test test/` 完整输出临时落盘 `%TEMP%\t10-fulltest.txt`（不进版本库）；原始尾部读数已贴在下文，并以本报告留档。

---

## 四、原始读数：修复前 / 修复后并排

> **证据来源档位**（全文每组都标注）：
> - **① 真实 DSH 宿主原始日志**：真实 `dsh --profile … headless --json` 会话里，真实 `pwsh` / `edit` 工具经宿主执行后写出的 `tool_call` / `tool_result` 原始事件（`status` 即宿主对这次调用的成败判定）。
> - **② 真实插件入口回放**：走插件真实 `apply()` 的 `tools/pre-execute` + `tools/post-execute` 钩子，或 `src/detect-runtime.js` 的真实导出；喂进去的宿主结果正文取自 ① 的真机原始回执（或等价宿主形状）。**判定链在本地 Node 插件入口里跑，不是真机**；t9 的 `apply()` 用假 ctx、事件钩子为真。
> - **③ 纯函数或自动测试**：只调用公开导出纯函数，或跑仓库自动测试。
>
> 真机里同一回合一旦被拦整轮就停，造不出「第 7～14 次」这种连续序列，所以重复次数类结论只能走 ②/③，下面逐条如实标出，不把回放写成真机。

### 4.1 A · 事故主场景：PS5.1 stderr 管道 + 退出码 1，连做 6 次再执行第 7 条正常命令

**档位：① 真实 DSH 宿主原始日志**（修复前 profile `verify-t8-base` → 主检出 0.5.4；修复后 profile `verify-t8` → worktree 0.5.5）

场景命令：`Write-Output 'stdout-line'; Write-Error 'stderr-line' 2>&1 | Select-Object -First 5`（stdout 有成功输出、stderr 有内容、宿主在正文末尾追加 `[exit code: 1]`），同一回合连续执行 6 次，第 7 次执行任意正常 pwsh `Write-Output 'final-ok'`。

| 读数 | 修复前（0.5.4） | 修复后（0.5.5） |
| --- | --- | --- |
| 第 1～6 次宿主判定 | 6 次全部 `status = completed`（宿主报成功），正文尾部 `[exit code: 1]`（433 字符） | 完全一致：6 次全部 `status = completed`，正文尾部 `[exit code: 1]`（433 字符） |
| 第 7 次 | `status = error`，正文是拦截回执，原因行原文：`原因：同一工具连续失败 6 次` | `status = completed`，正文 `final-ok`（10 字符） |
| 整轮结束 | `turn_end reason = {"kind":"aborted","reason":{"kind":"hook","reason":"goal-contract/forced-interrupt-toolFail"}}`（整轮取消） | `turn_end reason = {"kind":"completed"}`（任务继续） |
| 插件自己的账本 | 写下旧记录：`工具连续失败被拦截：同一个工具连续失败 6 次（工具「pwsh」）。…` | **无**该拦截记录 |
| 原始件 | [raw/raw-A-baseline-events.jsonl](round-control-fix-2026-12-19/raw/raw-A-baseline-events.jsonl)、[raw/raw-A-baseline-stdout.txt](round-control-fix-2026-12-19/raw/raw-A-baseline-stdout.txt)、[raw/plugin-ledger-baseline-session-9007656d.jsonl](round-control-fix-2026-12-19/raw/plugin-ledger-baseline-session-9007656d.jsonl) | [raw/raw-A-postfix-events.jsonl](round-control-fix-2026-12-19/raw/raw-A-postfix-events.jsonl)、[raw/raw-A-postfix-stdout.txt](round-control-fix-2026-12-19/raw/raw-A-postfix-stdout.txt)、[raw/plugin-ledger-postfix-session-cd535437.jsonl](round-control-fix-2026-12-19/raw/plugin-ledger-postfix-session-cd535437.jsonl) |

**结论：通过。** 两版前 6 次的宿主判定逐字一致；差别只在第 7 次：基线被拒并停轮，修复后正常执行、无拦截记录。

### 4.2 B · 正常非零状态命令（答案本身就是「非 0」，不是工具失败）

**档位：① 真实 DSH 宿主原始日志（仅修复后有独立真机跑；修复前未单跑 B 场景）**

场景：`git diff --quiet`（有差异 → 1）、`findstr /C:"zzz-not-exist-t8" README.md`（没找到 → 1）等 6 条「答案就是非 0」的只读命令，再加第 7 条正常命令 `Write-Output 'final-ok-b'`。

| 读数 | 修复前（0.5.4） | 修复后（0.5.5） |
| --- | --- | --- |
| 6 条非零状态命令 | 未单独跑 B 场景。同机制在 A / C 两个基线真机会话里，退出码 1 的正常命令被计入失败并在第 7 次被拦（旧文案「同一工具连续失败 6 次」） | 6 条全部 `status = completed`，正文尾部均为 `(no output) [exit code: 1]`（26 字符） |
| 第 7 条 | —（同 A：第 7 次被拦、`turn_end=aborted`） | `status = completed`，正文 `final-ok-b`（12 字符） |
| 整轮 / 拦截 | 同 A/C 的 aborted | 无拦截；`turn_end reason = {"kind":"completed"}` |
| 原始件 | 同 4.1 的基线 A / C 原始件 | [raw/raw-B-postfix-events.jsonl](round-control-fix-2026-12-19/raw/raw-B-postfix-events.jsonl) |

**结论：通过（修复后真机读数）。** 这类命令既不被算工具失败，也不停轮；全程只读，未改动任何文件。修复前没有单独跑 B，故修复前列如实标为「同机制在 A/C 被拦」，不冒充 B 的前后对照。

### 4.3 C · 空转识别（退出码 1 的正常命令被当成失败 / 无推进）

#### 4.3.1 真机对照（档位 ①）

同一回合 8 条**不同**的退出码 1 命令（`Write-Output "cN"; exit 1`）：

| 读数 | 修复前（0.5.4） | 修复后（0.5.5） |
| --- | --- | --- |
| 实际执行了几步 | **7 步**：第 1～6 步 `status=completed`、正文 `cN [exit code: 1]`；第 7 步 `status=error`（旧拦截回执） | **8 步全执行**：每一步 `status=completed`，正文 `cN [exit code: 1]` |
| 整轮 | `turn_end = aborted`（`goal-contract/forced-interrupt-toolFail`） | `turn_end = completed` |
| 原始件 | [raw/raw-C-baseline-events.jsonl](round-control-fix-2026-12-19/raw/raw-C-baseline-events.jsonl) | [raw/raw-C-postfix-events.jsonl](round-control-fix-2026-12-19/raw/raw-C-postfix-events.jsonl) |

#### 4.3.2 四层判定量化读数（档位 ② 真实插件入口回放：`src/detect-runtime.js` 真实导出；输入正文取自 ① 的真机回执）

| 用例 | 修复前（0.5.4） | 修复后（0.5.5） |
| --- | --- | --- |
| **C1** 同一用户回合 8 次不同 pwsh、退出码 1 但有正常输出 | 8 次全部 `ok=false`、`errorSignature=e-ruq12c-100`（同一个签名）；8 轮 `advance=false`；判定 `verdict=idle`，**`layer=4`，`burnRate=1`**；理由「层4 多窗口：长窗 8 轮燃烧率 1（阈值 0.6）且短窗仍无推进 ⇒ 提示。」 | 8 次全部 `ok=true`、`errorSignature=''`；8 轮 `advance=true`；判定 `verdict=not-idle`，**`layer=0`，`burnRate=0`**；理由「四层都没命中：…双窗也没到阈值（燃烧率 0，阈值 0.6）。」 |
| **C2** 3 次相同命令、退出码 1 正常输出 | 3 次全部 `ok=false`、`errorSignature=e-ahw5b0-72`；判定 `verdict=idle`，**`layer=3`**；证据「同一动作→同一报错反复 3 次：pwsh:dtbteheqcfcaeicbbtbzcd ⇒ dxbtdteaepcbdubwbtcdby」 | 3 次全部 `ok=true`、`errorSignature=''`；判定 `verdict=not-idle`，**`layer=0`，`burnRate=0`**，「四层都没命中」 |
| **C3** 正文里含 `[exit code: 1]` 的非命令结果（读日志） | `ok=true`、`e=''`（**基线本来就合格**，如实记录两版无差别） | `ok=true`、`e=''` |
| **C4b** 长窗 8 轮内后 3 轮是**真失败**（`isError:true`，正文取自真机 `edit` 失败回执） | 后 3 轮 `ok=false`、`e=e-hvdwpc-100`；前 5 轮 `ok=true`/`e=''`；`verdict=not-idle`、`layer=0`、`burnRate=0.375` | 后 3 轮 `ok=false`、`e=e-ablvdt-175`；前 5 轮 `ok=true`/`e=''`；`verdict=not-idle`、`layer=0`、`burnRate=0.375` —— **真失败仍被记成失败并带签名** |

原始件：[raw/probe-baseline.json](round-control-fix-2026-12-19/raw/probe-baseline.json)、[raw/probe-fixed.json](round-control-fix-2026-12-19/raw/probe-fixed.json)、探针源码 [raw/probe-round-control.mjs](round-control-fix-2026-12-19/raw/probe-round-control.mjs)。

**关于「3 次真失败仍命中层3」的诚实说明：** 上面 C4/C4b 这个**综合运行态探针**在两版里都只到 `layer=0`（探针里第三次/长窗那组没触发层3，verify-host §9.2 已如实列为限制）。「真正的宿主失败、同一动作同一报错反复 3 次仍被层3 看见」由**档位 ③ 纯函数/自动测试**证明：验证 3 的 S4b（`detectIdleV2` 纯函数，3 轮同一动作 `isError:true` 同一报错 ⇒ `layer=3`，证据「同一动作→同一报错反复 3 次」）、S4k（采集 → `buildIdleV2Rounds` → `detectIdleV2` 整链同样产生该证据），以及自动测试 `test/sentinel-runtime.test.mjs` 的对照用例（真失败同一动作同报错 3 次 ⇒ `layer=3`、reason 含「同一报错反复 3 次」；对照组退出码 1 的 `isError:false` ⇒ 不命中层3；空正文真失败 3 次 ⇒ 不产生共用签名、不被当同报错）。**这三条不是真机读数。**

**同组其它边界（档位 ③ 纯函数/自动测试，见 verify-adversarial §2.4）：** S4a 3 次相同退出码 1（`isError:false`）不判层3；S4c 8 次不同命令（退出码 1 但有正常输出/新读数）不判层4、燃烧率 0；S4d 8 轮完全无推进仍命中层4（阈值未被改坏）；S4e 等待态（层1）/终态（层2）未被改坏；S4f `idleV2ErrorSignature` 只认 `isError===true`；S4g `idleV2WriteLanded` 只认 `isError`（退出码非 0 的写也算落盘 = 已知代价）；S4h 采集层未知失败（空正文）`ok=false` 且 `errorSignature=''`、`resultFingerprint=''`（不是 `e-0-0`）；S4i 退出码 1 但 `isError:false` ⇒ `ok=true`、无报错签名；S4j 整链 3 次空正文失败不产生层3「同一报错」证据。

**结论：通过。**「8 次不同 exit1 ⇒ 层4 空转」「3 次相同 exit1 ⇒ 层3 同报错」两条误判在修复后消失；真失败仍记为失败并带签名，真失败触发层3 由纯函数/自动测试守住。

### 4.4 D · 同工具 / 同错连续计数（新纳入范围）

#### 4.4.1 真机读数（档位 ①，**修复后单跑真机 D；基线未单跑 D 场景，基线侧见 A/C 真机与 ② 回放**）：同一个工具连续 6 次同一个真错，第 7 次仍拦并停轮

真机里用 `edit` 工具编辑同一个不存在的文件（`new_string` 每次不同 ⇒ 参数不同、循环检测不介入），宿主对每次报 `status=error`，正文恒为 `Error: cannot edit "...\scratch\missing.txt": file changed since it was read — re-read the file, then retry`。

| 读数 | 修复前（0.5.4） | 修复后（0.5.5） |
| --- | --- | --- |
| 前 6 次 | 未单跑真机 D 场景；基线真机 A/C 显示退出码非 0 的正常命令也会被计入失败，第 7 次即拦 | 6 次 `status=error`，正文逐字相同（182 字符） |
| 第 7 次 | 未单跑真机 D；档位 ② 回放 D2 显示基线同样拦，文案为旧措辞「同一工具连续失败 6 次」 | **被拦**：`status=error`，原因行原文 `原因：同一工具连续 6 次报同一个错` |
| 整轮 | 未单跑真机 D；基线 A/C 为 aborted（同类强制打断机制） | `turn_end = aborted`（`goal-contract/forced-interrupt-toolFail`）——拦得住、也真停轮 |
| 原始件 | 基线真机原始件见 4.1 / 4.3；回放基线见 [raw/probe-baseline.json](round-control-fix-2026-12-19/raw/probe-baseline.json) | [raw/raw-D-postfix-events.jsonl](round-control-fix-2026-12-19/raw/raw-D-postfix-events.jsonl)、[raw/raw-D-probe-edit-events.jsonl](round-control-fix-2026-12-19/raw/raw-D-probe-edit-events.jsonl)、[raw/plugin-ledger-postfix-session-cd535437.jsonl](round-control-fix-2026-12-19/raw/plugin-ledger-postfix-session-cd535437.jsonl) |

修复后真机账本记录原文（见 [raw/host-load-proof.txt](round-control-fix-2026-12-19/raw/host-load-proof.txt) §6）：`同一个工具连续报同一个错被拦截：连续 6 次（工具「edit」）。…`；证据 `tools/pre-execute（工具连续失败检测）：同一个工具连续 6 次报同一个错（配置阈值），工具「edit」`。

#### 4.4.2 判定矩阵前后对照（档位 ② 真实插件入口回放：真实 `apply()` 钩子；失败正文用 ① 抓到的真机回执）

| 用例 | 修复前（0.5.4） | 修复后（0.5.5） | 判定 |
| --- | --- | --- | --- |
| D1 同工具连续 6 次**不同**报错 | **拦**（旧文案「原因：同一工具连续失败 6 次」） | **不拦** | 通过 |
| D2 同工具连续 6 次同一错（第 7 次） | 拦（旧措辞） | **拦**（「原因：同一工具连续 6 次报同一个错」） | 通过 |
| D3 同工具 A→B→A→B 交替 8 次 | **拦**（旧文案「同一工具连续失败 8 次」） | **不拦** | 通过 |
| D4 5 次失败 + 1 次成功 + 1 次失败 | 不拦 | 不拦 | 通过 |
| D5 取不到错误正文的未知失败 ×6 | **拦**（把未知当失败数） | **不拦**（不延续不累计） | 通过 |
| D6 跨工具不合并（6 次 `write` 失败后调 `edit`） | 不拦 | 不拦 | 通过 |
| D7 只读工具白名单（`read` ×10） | 不拦 | 不拦 | 通过 |
| D8 阈值 3 / 10 / 非法值 | 3 ⇒ 第 4 次拦；10 ⇒ 第 11 次拦；非法值 ⇒ 第 7 次拦（回落 6） | 同上：`deniedAtCall` 分别为 4 / 11 / 7，与基线逐项一致 | 通过 |
| D9 **只有数字不同**的两个错（`attempt 100…600, took 1ms…6ms`） | 拦（旧措辞） | **拦**（数字归一化成 `#` ⇒ 算同一个错） | 通过（已接受口径） |
| D10 只差时间戳 / 临时路径 / 编号 / 耗时 | 拦（旧措辞） | **拦**（归一化后同一错） | 通过（已接受口径） |

原始件同 4.3：[raw/probe-baseline.json](round-control-fix-2026-12-19/raw/probe-baseline.json)、[raw/probe-fixed.json](round-control-fix-2026-12-19/raw/probe-fixed.json)。

**结论：通过。**「6 次不同错不再拦」「6 次同一错仍拦并停轮」「交替不累计」「成功清零」「未知不累计」「跨工具隔离」「只读白名单」「阈值 3–10 与非法回落 6」全部符合新口径；差别只在「该拦的拦、不该拦的不拦」。

#### 4.4.3 状态机更多边界（档位 ②/③，见 verify-adversarial §2.3）

| 场景 | 修复后读数 |
| --- | --- |
| 命中清零只清自己（`resetHitInterruptCounters`） | `toolFail` ⇒ 只清 fail；`loop` ⇒ 只清 loop；未知 kind ⇒ 一个都不清（S3n） |
| 真实接线跨工具独立性 | 工具 A 命中清零后，工具 B 已攒的 5 次仍在，B 第 6 次失败照样被拦（S3p） |
| 未知失败断链 | 3×A + 1×未知 + 3×A ⇒ 不拦（S3r） |
| 真循环（同参数同结果） | 第 4 次调用前被拦，文案「同一动作连续 3 次没有新输出」（S3o，loop 口径未被改坏）；真机 [raw/raw-F-loop-postfix-events.jsonl](round-control-fix-2026-12-19/raw/raw-F-loop-postfix-events.jsonl) 同样第 4 次拦、`turn_end=aborted`（`forced-interrupt-loop`）（档位 ①） |

### 4.5 E · 拒绝回执与旧计数器退场

#### 4.5.1 命中清零后，拦截回执不能充数（档位 ② 真实 `apply()` 钩子回放；拦截回执正文取自真机 `raw-D-postfix-events.jsonl` 第 7 条）

| 步骤 | 修复前（0.5.4） | 修复后（0.5.5） |
| --- | --- | --- |
| 6 次真失败 → 第 7 次探一次 | 拦 | 拦（理由含真实次数 6） |
| 命中后回放 **6 条拦截回执**，再探一次 | **被拦**：回执把计数顶回了阈值（旧文案「同一工具连续失败 6 次」） | **不拦**：回执既不累计也不清零 |
| 再来 5 次真失败后探一次 | 不拦 | 不拦 |
| 再来第 6 次真失败后探一次 | 拦 | **拦**（「同一工具连续 6 次报同一个错」）——必须实打实重新攒满 6 次 |

#### 4.5.2 用户 / 宿主审批拒绝回执不喂失败计数（档位 ②）

8 条结构化审批拒绝（`error.info = {name:'ApprovalError', code:'APPROVAL_REJECTED'}`，正文 `the user rejected tool "write"`）：修复前 **被拦**（旧文案「同一工具连续失败 8 次」）；修复后 **不拦**。

#### 4.5.3 旧计数器退场与开关（档位 ② 回放 + ③ 自动测试/源码审计）

- 修复前基线 `de351d8` 的 `src/index.js` 里确有另一套独立失败计数器：旧名（`createFailCounter` / `failCounter` / `FAIL_INTERRUPT_THRESHOLD` / `formatFailInterruptDenial` / `failInterruptDenial` 等）在基线 `src/` 共 **32 处命中**（全部在 `src/index.js`）。
- 修复后最终 worktree：同一组旧名在 `src/` **0 命中**（本轮收尾独立复核，与 t7/t9 一致）；旧文案「工具连续失败被拦截」在 `src/` **0 命中**。`【连续失败拦截】` 仅在 `src/interrupt.js` 保留 1 行，作为**识别历史拒绝回执**的匹配模式，不产出、不参与判定（守卫测试逐字断言）。
- 档位 ② 回放 E3：`stuck.interrupt.toolFail.enabled = false` 时，连续 6 次真实失败 ⇒ **不拦**；`hasOldText=false`，`guardText=''`。但**基线与修复版在这条探针上读数相同**（verify-host §9.4 如实记录：基线走 pre-execute + 漂移守卫两条路径也没吐出旧文案）——所以「旧计数器已整体退场」靠的是上面的**基线 32 处 → 最终 0 处**源码差异 + 下列守卫测试，而不是 E3 的前后差异。
- 档位 ③：`lane-fail-wire.test.mjs` ⑧（`toolFail.enabled=false` 时 6 次真失败不拦，guard 不再返回旧文案）、`lane-fail-counter.test.mjs` ①（旧计数器旧名 0 残留守卫）、验证 3 的 S3k（回放：6 次真失败不拦、返回值与 guard 里都无旧「【连续失败拦截】」）。
- 变异检验 M4：把 `judgeInterruptCall` 里的 `cfg.toolFailEnabled` 判断去掉（开关失效）⇒ 2 条用例变红（「开关真的管用」与「接线⑧ 旧计数器退场」），说明开关确实管用、不是摆设。

### 4.6 其它边界与「故意改坏必红」变异检验（档位 ③）

验证 3 把 6 类旧缺陷逐项注入当前工作区的**临时隔离副本**（`%TEMP%\dsh-verify3-mut\M1..M6`，工作区零改动），跑对应新测试：

| 变异（还原旧行为） | 跑的新测试文件数 | 变红用例数（去重） | 被哪类断言抓住（举例） |
| --- | --- | --- | --- |
| M1 退出码非 0 又算失败 | 6 | **6** | 退出码三来源都不再判失败；接线⑥退出码非 0 不触发 toolFail |
| M2 只按工具名任意失败计数 | 4 | **4** | 同工具 6 次不同错不拦；A↔B 交替不拦；不同错断链 |
| M3 拒绝回执计入失败 | 3 | **2** | 拒绝/拦下回执不算失败也不清零；命中清零后不能充数 |
| M4 旧计数器/开关失效 | 3 | **2** | 开关关掉不拦；接线⑧旧计数器退场 |
| M5 空转又按退出码/正文猜失败 | 4 | **4** | 只认 isError；前 100 字符相同、之后才不同必须得到不同签名（不截断） |
| M6 空正文产出共用签名 `e-0-0` | 4 | **2** | 空正文 ⇒ 空签名；失败且无正文 ⇒ errorSignature 与 resultFingerprint 都空 |

说明：M1 第一次注入位置落在 `isError===false` 早退之后导致变异未生效、测试全绿；修正插入位置后立即变红 6 条（验证 3 §3 已自检记录，此处保留以免误读）。6 类旧缺陷**每一类都有 ≥2 条新测试变红，没有「改坏仍绿」的漏测项**。

独立黑盒（验证 3，档位 ③，公开导出 + 真实 `apply` 假 ctx）：70 项检查 / 0 失败，另 2 条 INFO（纯数字结构化载荷两套定义分歧、第三方纯文本拒绝边界）。覆盖唯一失败定义 28、正文取值 10、状态机 17、空转 11、产物/文案 3、口径一致性 1。

### 4.7 文案变化（修复前 → 修复后）

| 位置 | 修复前（0.5.4） | 修复后（0.5.5） | 来源 |
| --- | --- | --- | --- |
| 轮次控制拦截原因行 | `原因：同一工具连续失败 6 次`（6 为真实次数） | `原因：同一工具连续 6 次报同一个错`（6 为真实次数，不是阈值占位） | ① 真机 [raw/raw-A-baseline-events.jsonl](round-control-fix-2026-12-19/raw/raw-A-baseline-events.jsonl) 第 7 条 → [raw/raw-D-postfix-events.jsonl](round-control-fix-2026-12-19/raw/raw-D-postfix-events.jsonl) 第 7 条；② 矩阵 D2/D9/D10 |
| 异常提醒标题（账本） | `工具连续失败被拦截：同一个工具连续失败 6 次（工具「pwsh」）。…` | `同一个工具连续报同一个错被拦截：连续 6 次（工具「edit」）。…` | ① 真机 [raw/host-load-proof.txt](round-control-fix-2026-12-19/raw/host-load-proof.txt) §6；源码审计 |
| 异常提醒证据行 | `tools/pre-execute（工具连续失败检测）：同一个工具连续失败已达 6 次（配置阈值），工具「pwsh」` | `tools/pre-execute（工具连续失败检测）：同一个工具连续 6 次报同一个错（配置阈值），工具「edit」` | 同上 |
| 异常提醒 check 标签 | `工具连续失败被拦截` | `同一个工具连续报同一个错被拦截`（check id 仍 `tool-fail-interrupted`） | 审查 A（t15/t16） |
| 跟踪器理由串 | `工具「…」已连续失败 N 次（阈值 X）` | `工具「…」已连续 N 次报同一个错（阈值 X）` | 验证 1 独立探针；自动测试 `round-control-fail-fix.test.mjs` |
| 设置页该行标题 / 说明 | `工具连续失败` / `同一个工具原地报错，连续出现这么多次` | 标题 `工具连续报同一个错`；说明 `同一个工具连续报同一个错，出现这么多次` | 审查 B（t11/t12）；`client.js` 与 `dist/client.js` 新标签各 11 处、旧标签各 0 处 |
| 主代理红条 / 横幅 | `⚠️ 已强制打断：同一个工具连续失败` | `⚠️ 已强制打断：同一个工具连续报同一个错` | 审查 B（t12）；`src/client.js` diff |

**旧措辞残留（非阻断，见文末）：** `src/index.js:6189` 的 `SUBAGENT_INTERRUPT_REASONS['tool-fail-interrupted'] = '工具连续失败'` 作为稳定类别名被 reviewer-1 裁决保留；`src/debts.js:4187` 的 `TOOL_FAILURE_POLICY_REASON` 仍写「同一工具连续失败 3 次的那条是异常提醒」（现行阈值 6），会落进账本；`src/` 注释里仍多处写「工具连续失败」。设置页、横幅、拦截原因、异常提醒标题这些用户主要看到的地方已改齐。

### 4.8 收尾快照：全量测试、构建同步、版本、改动范围

**本次在最终 worktree 实际运行（修复全部落地之后，未改任何 src / dist / test / README / package.json）：**

| 检查 | 命令 | 退出码 | 原始读数 |
| --- | --- | --- | --- |
| 全量回归 | `node --test test/` | **0** | 见下原始尾部；耗时 `duration_ms 93215.0371`（外层墙钟 93288.832 ms） |
| 客户端构建同步 | `node src/client.js --check` | **0** | `[dsh-goal-contract] 客户端产物与源码同步（源哈希 6e463d65fb1bbde3）：…\dist\client.js` |
| 版本 / BOM | `node -e "...JSON.parse(package.json)..."` | **0** | `BOM3: false`；`version: 0.5.5`；`strictparse:OK` |
| Node 版本 | `node --version` | 0 | `v24.22.1` |

`node --test test/` 原始尾部原文：

```
✔ ★★★ t155 F11/F12：对外只有 4 个工具，注释里不许再说「老名字还在 definitions」 (0.6357ms)
✔ ★★★ 垫片自检：目录里每份 *.test.mjs 都必须被本文件引用 (0.0604ms)
ℹ tests 3555
ℹ suites 0
ℹ pass 3554
ℹ fail 0
ℹ cancelled 0
ℹ skipped 1
ℹ todo 0
ℹ duration_ms 93215.0371
```

唯一跳过项原文（既有环境型 smoke，与本轮改动无关）：

```
﹣ 真实 Cordis 里能挂载本插件 (0.1279ms) # 本机找不到 @deepseek-ai/cordis，跳过真实挂载
```

**改动范围核对（相对基线 `de351d8`，收尾时）：**

- `git diff --stat de351d8`：`20 files changed, 1758 insertions(+), 1109 deletions(-)`（实现源码、对应测试、中英文 README / CHANGELOG、`docs/measurements/2026-12-06-hard-blocks.md` 的退场注记、`dist/client.js` 重建产物、`package.json` 版本一行）。
- `git status --short`：20 个已跟踪文件修改；未跟踪仅 `test/round-control-fail-fix.test.mjs` 与本报告目录/文件（写报告前 21 个未跟踪 = 该测试 + `round-control-fix-2026-12-19/` 下 20 个证据文件；本报告写入后多 1 个）。**无临时垃圾、无自写探针脚本、无越界文件。**
- 没有执行 `git commit` / `git push` / 任何发布动作。

**宿主加载修复版证明（档位 ①）：**

| 证据 | 读数 |
| --- | --- |
| 隔离环境 | `DSH_HOME=C:\Users\Administrator\Documents\deepseek-harness\default-workspace\.verify-t8\home`（**不是**用户 `~/.dsh`） |
| 修复后 profile 链接 | `…\profiles\verify-t8\node_modules\dsh-goal-contract` 是 junction，`realpath` = `…\plugins\dsh-goal-contract\.agents\worktrees\dsh-70bf661c-ccea`（== 预期目录，true） |
| 修复前 profile 链接 | `…\profiles\verify-t8-base\node_modules\dsh-goal-contract`，`realpath` = `…\plugins\dsh-goal-contract`（主检出未改动 0.5.4，true） |
| 版本 | worktree `package.json` = **0.5.5**；主检出 = **0.5.4** |
| 源码哈希与最终状态一致 | 收尾重新计算 worktree SHA256 与 [raw/host-load-proof.txt](round-control-fix-2026-12-19/raw/host-load-proof.txt) 所列逐一相同：`src/index.js` `f924fd0de7d3…`、`src/interrupt.js` `fb1404c3641f…`、`src/activity.js` `a332989a8b73…`、`src/idle-v2.js` `19f3100f7a60…`、`src/client.js` `6e463d65fb1b…`、`src/debts.js` `7f1d8db78721…`、`package.json` `0a027008bf83…` ⇒ 真机实测跑的就是本次交付的同一份代码 |
| 宿主进程确实挂载了插件 | 插件自己在隔离目录写出运行态 `…\home\storages\dsh-goal-contract\proj-probe.log`（33 行；本次共 **11** 个宿主进程 = 11 次真机会话，每行 `register` + `readPendingEntries`，带 pid/sessionId） |
| 两版运行时行为确实不同 | 基线会话账本写下旧拦截记录（见 4.1 / 4.7）；修复后 A/B/C 会话账本**没有**旧拦截记录，D 会话写下的新记录措辞为「同一个工具连续报同一个错被拦截：连续 6 次（工具「edit」）…」 |

原始件：[raw/host-load-proof.txt](round-control-fix-2026-12-19/raw/host-load-proof.txt)、[raw/plugin-ledger-baseline-session-9007656d.jsonl](round-control-fix-2026-12-19/raw/plugin-ledger-baseline-session-9007656d.jsonl)、[raw/plugin-ledger-postfix-session-cd535437.jsonl](round-control-fix-2026-12-19/raw/plugin-ledger-postfix-session-cd535437.jsonl)。

**验证 1（t7）当时的历史读数（供交叉核对）：** 全量 `node --test test/` exit 0，tests 3555 / pass 3554 / fail 0 / cancelled 0 / skipped 1 / todo 0 / duration_ms 94608.6888；关键 8 个契约文件 170/170；独立探针 19/19 PASS。与本次收尾实跑一致（测试数相同、耗时略差属正常波动）。

---

## 五、结论

1. **全部关口通过。** 三份审查最终均 `verdict=pass`（审查 A：t4→t15→t16；审查 B：t5→t11/t14→t12；审查 C：t6）；三份验证均 completed 且无阻断（t7 通过、t8 通过含 1 项真机受限、t9 有条件通过无阻断）。无未解决阻断 findings / repair。
2. **最终状态实跑通过。** `node --test test/`：tests 3555 / pass 3554 / fail 0 / cancelled 0 / skipped 1（既有 `@deepseek-ai/cordis` 环境型 smoke）/ todo 0 / duration_ms 93215.0371，退出码 0；`node src/client.js --check` 退出码 0、源哈希 `6e463d65fb1bbde3`；`package.json` 0.5.5、无 BOM、严格可解析。
3. **改动范围干净。** 仅预期实现、测试、文档、证据与构建产物；无临时垃圾；**未提交、未推送、未发布**。
4. **核心行为已被真机前后对照证实。** A（stderr 管道退出码误拦）、B（正常非零状态）、C（空转误判与真机拦截）在真实 DSH 宿主里修复前后结果相反且符合预期；D 的真失败重复第 7 次仍拦并停轮；F 的真循环仍第 4 次拦；E 与其余矩阵由回放/自动测试补齐。
5. **仍有非阻断残留与未完成项**（见下一节），尤其：**修复还没在用户正在用的桌面宿主里生效**（它仍指向主检出 0.5.4），且真机审批拒绝 result 形状没抓到（只有宿主源码 + 回放 + 自动测试）。

---

## 六、证据文件

**三份验证记录：**

- [verify-auto.md](round-control-fix-2026-12-19/verify-auto.md) —— 验证 1（t7）：全量回归、契约逐项、源码审计、独立探针。
- [verify-host.md](round-control-fix-2026-12-19/verify-host.md) —— 验证 2（t8）：真实宿主 A/B/C/D/F 前后对照、D/E 真实入口回放、未做项与两项口径结论。
- [verify-adversarial.md](round-control-fix-2026-12-19/verify-adversarial.md) —— 验证 3（t9）：独立黑盒 70 项、变异检验 M1–M6、3 条非阻断残留。

**原始件（`docs/measurements/round-control-fix-2026-12-19/raw/`，共 17 个）：**

- 真机宿主：`raw-A-baseline-events.jsonl`、`raw-A-baseline-stdout.txt`、`raw-A-postfix-events.jsonl`、`raw-A-postfix-stdout.txt`、`raw-B-postfix-events.jsonl`、`raw-C-baseline-events.jsonl`、`raw-C-postfix-events.jsonl`、`raw-D-postfix-events.jsonl`、`raw-D-probe-edit-events.jsonl`、`raw-F-loop-postfix-events.jsonl`
- 宿主加载证明与账本：`host-load-proof.txt`、`plugin-ledger-baseline-session-9007656d.jsonl`、`plugin-ledger-postfix-session-cd535437.jsonl`、`host-source-approvalDenial.txt`
- 回放探针与读数：`probe-round-control.mjs`、`probe-baseline.json`、`probe-fixed.json`

（均位于 `docs/measurements/round-control-fix-2026-12-19/raw/`，可从上文各组表格的链接直接打开。）

---

## 七、限制、未完成与残余风险

**未解决阻断项：无。** 以下均为非阻断残留、未完成项或已接受的口径取舍，逐条列明，供后续收敛或向用户交代：

### A. 尚未落到用户桌面 / 未发布（对用户影响最大，非本次缺陷）

1. **用户当前桌面宿主仍未加载修复版。** `~/.dsh/profiles/desktop` 的 `dsh-goal-contract` 链接仍指向主检出（基线 0.5.4，未含本次修复）；本轮真机实测都在隔离 `DSH_HOME=.verify-t8\home` 里做，未改用户 profile / 主检出。0.5.5 仍在 worktree 里，**未提交、未合并、未推送、未发布**。要让桌面会话真正用上，需要后续把主检出更新到 0.5.5（或切 desktop profile 链接到修复版）并重载插件。来源：verify-host §1 末尾、§9.5。
2. 本轮集成只新增本报告；`docs/measurements/README.md` 是模板/规范本身，不含按日期索引表，未改；仓库自带的 `check-records-fields.mjs` 在基线上就对 44 项旧记录报字段不全（与本报告无关），本报告自身九个字段齐（写了「日期/版本/环境/测什么/怎么跑/原始读数/结论/证据文件/限制」小节）。

### B. 真机未覆盖 / 受限项

3. **真机没有抓到一次真实的审批拒绝 / 取消 result 形状。** 隔离 headless profile 无审批通道（`authorization` disabled、无审批 UI），无法让宿主真的走一次 `ask → rejected/cancelled`。替代证据只到：宿主打包源码 `app.asar/dsh/node_modules/@deepseek-ai/dsh-tools/src/pipeline.ts`（`approvalDenial` 返回 `{kind:'deny', reason, info:{name:'ApprovalError', code:'APPROVAL_REJECTED'|'APPROVAL_CANCELLED'|'APPROVAL_UNAVAILABLE'}}`；`toolErrorResult` 包成 `{content:[{type:'text', text:'Error: ' + message}], isError:true, error:{message, info}}`）+ 档位 ② 回放 + 自动测试。原始件 [raw/host-source-approvalDenial.txt](round-control-fix-2026-12-19/raw/host-source-approvalDenial.txt)。
4. **重复次数类结论（第 7～14 次、命中清零后重新累计等）来自档位 ② 真实插件入口回放或 ③ 纯函数/自动测试，不是真机**：真机同一回合被拦后整轮就停，无法续造。回放输入正文取自 ① 真机回执，但判定链在本地 Node 里跑；t9 的 `apply()` 用假 ctx（事件钩子为真），未起真实 Cordis（本机缺 `@deepseek-ai/cordis`，全量测试里 1 个既有 smoke 因此跳过）。
5. **几个探针的诚实边界：** C3（正文含 `[exit code: 1]` 的日志）在基线与修复版都 `ok=true`，基线本来就合格，没有前后差异；综合运行态探针 C4/C4b 在两版都只到 `layer=0`，「3 次真失败命中层3」靠纯函数/自动测试（S4b/S4k、sentinel-runtime）而非该探针；E3 探针在基线侧也没命中旧文案，旧计数器退场由基线 32 处→最终 0 处的源码差异 + 守卫测试 + M4 变异证明。
6. **复审 round 2 曾用另一种调用方式看到 3 个既有失败**（acceptance-6-evidence、mutation-proof、probe-critic-mode 在基线 `de351d8` 同样红，非本次引入）以及 1 次与本次无关的顺序偶发（goal-change-gate「t20 B」，单独复跑 130 通过 0 失败，复跑全量未复现）。本次收尾严格按合约命令 `node --test test/` 实跑为 `fail 0`。

### C. 实现层非阻断残留（可后续收敛，不影响本轮结论）

7. **「算不算失败」在旧格式分支仍有两份实现，纯数字结构化载荷上结论相反**（F5 后续项）：`{error:{exitCode:1}}` / `{error:{code:500}}`（无 `isError`）在接线层 `interruptResultIsError` 判 true、采集层 `isErrorResult` 判 false；两边取到的报错正文都是 `''`（未知）⇒ 轮次控制按未知断链不累计，不会因此误拦，但 AGENTS.md §14「一个决定只有一条路」尚未收干净。本轮收尾只读复测：`idxIsError:true / actIsError:false / idxText:"" / actText:""`。
8. **采集层对未知非空对象仍有 `JSON.stringify` 兜底**：`{isError:true, content:[], meta:{opsShell:{exitCode:1}}}` 时 `activity.toolErrorTextOf` 得到伪正文 `'{"opsShell":{"exitCode":1}}'` 并生成签名（验证 1 实测签名为 `e-au0uq1-27`），而接线层 `interruptResultErrorText` 返回 `''`。退出码仍**不决定失败**（这里 `isError:true` 本来就是真失败），只是「不拼 JSON 猜报错正文」在采集层还有一处不一致。空白文本块/空对象已由 t14 修掉（本轮复测：`{isError:true, content:[{type:'text',text:'   '}], error:{}}` ⇒ `idxText:"" / actText:""`；`error:{message:'inner message'}` 与 `content:'outer context line'` 并存时两层都取 `'inner message'`）。
9. **第三份正文提取实现**：`src/debts.js` 的 `toolFailureText` 取值顺序是 content→meta、不读 error 载荷，只影响账本里「人话失败原因」的展示，不影响判定。
10. **第三方闸 / 用户拒绝的纯文本回执仍按普通失败计数**：没有结构化 `ApprovalError` / `ABORTED*` 身份、也不在本插件与宿主审批固定文案名单（16 条）里的纯文本校验拒绝（例如 `update_task rejected: cannot be taken over yet` / `not the owner`），仍算普通失败，连错 6 次会被拦。严重度低到中：误伤窗口窄（要连续 6 次同错），但一旦命中会以工具失败名义停轮。已上报队长待裁决，未获扩展指令前未扩名单。
11. **两处用户可见旧措辞 + 一条既有软路径仍在**：
    - `src/index.js:6189` `SUBAGENT_INTERRUPT_REASONS['tool-fail-interrupted'] = '工具连续失败'`（通知主代理时的稳定类别名，reviewer-1 裁决保留，丢了「同一个错」限定）；
    - `src/debts.js:4187` `TOOL_FAILURE_POLICY_REASON` 写「同一工具连续失败 3 次的那条是异常提醒」，旧措辞且次数写成 3（现行阈值 6），该串会写进账本；
    - `src/debts.js:4110-4144` 仍有「同一工具连续失败 ≥3 次 ⇒ 记一条异常提醒（工具 X 可能坏了）」的**既有软路径**（不拦截、只记账），其失败输入已统一走真实失败判定、拒绝不计，但语义与硬拦的「必须同一个错」不同；本轮未改，属既有行为；
    - `src/` 注释里仍多处写「工具连续失败」（无害，但 AGENTS.md §14 口径统一尚有整理空间）。
12. **已接受的口径代价（不是缺陷，写清以免误读）**：
    - 只差数字/时间戳/临时路径/耗时/编号/地址的错误会被归一化成同一个错（D9/D10 修复后仍拦）；
    - 命令类工具只看宿主 `isError`，不再看退出码：真失败但宿主没标 `isError:true` 的命令不会触发 toolFail 拦截；
    - 未知失败（`isError:true` 但取不到任何报错正文）不延续不累计、空转层3也不产生「同一报错」证据（`e-0-0` 共用签名已消灭）；
    - 退出码非 0 的写操作也算落盘（`idleV2WriteLanded` 只认 `isError`），真正原地循环由轮次控制循环检测负责；
    - 空转四层阈值、等待态、终态、提示节奏未改；循环与文本重复判据/阈值未改。

---

*本报告只写中文；全部数字来自本轮收尾实跑或已列档位的原始证据，未用「倒推值」充当实测读数。*
