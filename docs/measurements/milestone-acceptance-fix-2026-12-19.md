# dsh-goal-contract 0.5.5 实测交付报告：里程碑软提醒、验收员链路与收尾闸修复（2026-12-19 集成验收）

> 历史实测记录（0.5.5）：文中的「shared 线索 / 泛词、无线索反例不命中」等读数只反映 2026-12-19 当时的「完成句与未勾项共有实词、按条匹配」旧门槛；该旧门槛已在 0.5.8 被方案 A 彻底废止，现行口径见 [0.5.8 现行需求](../requirements-milestone-reminder-trigger-20261223.md) 与中英文 README。以下正文不改写，只作历史留档。

- **交付状态：通过（仅限本任务要求的自动化验收门）**——三路审查最终均 `verdict=pass`（t7、t12、t9；t8 的 `needs_revision` 已由 t11 修复并经 t12 复审 pass；t14 文档一行修补已完成），最终全量回归 `node --test test/` 退出 0、`fail 0`，证据脚本 `node scripts/evidence-0.5.0.mjs` 退出 0（15/15），diff 范围受控，版本仍是 0.5.5；已在本 worktree 分支做本地提交，**未 push、未发布、未打 tag**。
- **本轮没有做真实宿主上的真机/长会话盲测**（团队任务链中没有对应产出）；本报告的「通过」只覆盖自动化回归、证据脚本、定向测试与三路审查/验证记录，详见文末「限制、未过项、已知边界与风险」。
- 报告日期：2026-12-19（Asia/Shanghai）。

## 一、日期、版本、环境与测什么

| 字段 | 读数 |
| --- | --- |
| 日期 | 2026-12-19 |
| 版本 | `dsh-goal-contract` **0.5.5**（`package.json` 相对基线 `git diff -- package.json` 为空；无 BOM、严格 JSON 可解析；**未抬版本、未发布**）；源码基线 commit `783435fd540082b0d836daa09b857051fb41bd0d`；最终本地提交的 commit hash 见 `git log -1`（未 push） |
| 环境 | Windows 桌面版 DeepSeek Harness 仓库 worktree：`plugins/dsh-goal-contract/.agents/worktrees/dsh-5cea72a8-24c9`；分支 `dsh-5cea72a8-24c9`；Node **v24.22.1**；`origin` 仍为 `https://github.com/Eason-22/dsh-goal-contract.git`，未改 remote、未 push；本轮为仓库内自动化验收，不涉及宿主加载方式变更 |
| 测什么 | ① 三路审查是否均 pass、有无未关闭的 needs_revision；② 全量 `node --test test/` 退出 0 且 fail 0；③ `node scripts/evidence-0.5.0.mjs` 退出 0；④ 定向回归关键行为：文案 B / 未过提醒逐字与不点名、待发冷却不丢、验收员 2048/4096/截断识别、未评审回执、收尾闸、过期欠账自动结清；⑤ diff 是否只在授权范围、版本是否未动、有无临时文件/发布/push；⑥ 中文实测记录是否如实落地 |

## 二、关口核对：三路审查与三路验证

| 关口（任务） | 最终结论 | 要点 |
| --- | --- | --- |
| 审查 A：里程碑提醒软文案 B / 待发落盘 / 未过提醒（t7） | **pass** | t1 的 8 条判据逐条核对通过；5 条非阻塞观察见文末（F1–F5） |
| 审查 B：验收员截断与重试 / 未评审回执 / 收尾闸 / 过期欠账自动结清（t8 → t11 修复 → **t12 复审**） | **pass**（t8 初审 `needs_revision` 已关闭） | t8 的 7 条 findings F-A…F-G 已由 t11 全部落地并有回归用例；t12 独立探针复核 F-A 等关键路径后判 pass；3 条非阻塞观察见文末 |
| 审查 C：文档口径、需求定稿与证据脚本同步（t9） | **pass** | t3 的 5 条判据逐条通过；3 条非阻塞 findings 已由 t13（README/CHANGELOG/旧文档）与 t14（权威需求文档 :30/:88 审计理由口径）闭环；本次核对权威文档旧矛盾措辞 0 命中 |
| 验证 1：提醒文案 B / 待发状态机 / 未过提醒（t4） | **通过（5/5）** | 独立探针逐字比对：文案 B 与方案引文 equal=true（均 187 码点）；未过提醒逐字 equal=true（均 122 码点）；旧设计零残留 |
| 验证 2：验收员额度/截断/加额重试/回执 + 收尾闸 + 过期欠账自动结清（t5） | **通过（6/6）** | 独立探针确认 2048 额度、`collectStream` 只增字段、截断识别、未评审仍记 owed、收尾闸与自动结清 |
| 验证 3：文档口径、证据脚本与全量回归（t6） | **通过（5/5）** | 文档旧说法两 README 0 命中、证据脚本 15/15、客户端产物同步、全量回归绿 |

**关口结论：三路审查最终均 `verdict=pass`，t8 的 `needs_revision` 已由 t11→t12 闭环；无未关闭的打回项。** t13/t14 是审查后的文档补漏，只改文档，不改行为。

## 三、用户视角变化（一眼看懂）

| 场景 | 修复前 | 修复后 |
| --- | --- | --- |
| 里程碑更新提醒 | 硬断言「你刚才说的事已完成」、点名条目、最多 2 条、按分数排序、标题截断 40 字 | 固定软提醒（文案 B）：「检测到可能有工作事项已经完成了。请你自己判断……」；不点名、不拼 `milestoneId`、不排序不截断；空/无效命中不发；核对与提交验收由模型自己决定；不自动勾选、不阻断、不要求回复 |
| 冷却期命中 | 命中进入内存单槽，下一模型步先取走删除，冷却中直接丢弃（42 轮 10 个命中只有 4 次注入） | 回合末命中把待发标记落盘（只记首次命中的 `at/step/turn`，不存标题/段落）；冷却中保留待发，满 24 模型步 AND 4 turn 后注入一次并清零；目标失格清掉不补发；开关关闭写 `injected:false` 审计并清掉；跨重启保留；旧 v1 状态可读、默认无待发、不翻旧账 |
| 验收员输出额度与截断 | 每次 800 额度，思考用光后正文为空被记成「空回复」，四条路线重试同参数 | 里程碑验收员额度 2048；读取 `finishKind` 与思考字数（按码点）；到上限报「输出被上限截断（思考 X 字、正文 Y 字）」（正文 0 字含「思考占满了额度」），不再叫空回复；仍归未评审、不算通过；截断时该路线第二次自动抬到 4096（主/兜底各 2 次、共 4 次封顶、120 秒总预算不变）；普通坏 JSON 不加额 |
| 未评审回执 | 只说换一条新证据，模型容易以为没救了 | 明确写出「未评审≠被拒，不占补证次数；验收员恢复或修好后，同一份证据可以原样再交」，同时保留「不算完成、已记欠账、请提示用户」；单条/多条两处一致；未评审不写 reject、不占补证次数 |
| 被拒 / 未评审之后 | 没有后续推动 | 新增一次性「里程碑未过提醒」：新 reject（带验收载荷）或新 `reviewer-down:` / `milestone-lock:` owed 后，下一个模型步注入一次固定文案；不按 24/4 冷却卡、不更新更新提醒冷却；无新事件不重复；与更新提醒共用开关与类；首见旧账本只记水位不补提醒 |
| 收尾闸 | 只拦带子验收条目的里程碑，无子验收条目的独立里程碑看不到 | 收尾闸改用同一份待办单元口径：无子验收条目的独立里程碑、旧式纯文本验收条都纳入；未勾/未豁免/未结案就拒绝 `complete` 并逐条列出、写 `complete-blocked` 留痕；拒绝文案分类型：带子验收的可提示 `waive`，独立里程碑不能用 waive，只提示留着或 `goal_note(action:"add")` 记未完结事项 |
| 验收通过后的过期欠账 | 旧的 `owed` 欠账仍 open，把已通过的里程碑继续挡住收尾 | 四个 accept 成功出口按同身份哈希自动结清两类过期 owed（`reviewer-down:` / `milestone-lock:`，只结 `status !== 'done'` 的），写 done 留痕不删历史；未通过不结；旧欠账已结清后再次未评审/锁死会新记一条 open 欠账（新 id，回执指新欠账，照旧挡完成）；同前缀身份不同/结清失败写可读告警 |
| 设置页 hint | 「你说某条里程碑已做完、却还没勾选时…」 | 「里程碑可能完成、或验收被拒/未评审时，提醒你自己核对并补交验收；不会自动勾选，也不会拦你。关掉只是不再提醒。」；源与构建产物同步（源哈希 `2bcd37835f4bec43`）；开关 key、默认值与保存通道不变 |

## 四、改动范围（可读语言，不逐列源码文件）

- **提醒线**：软文案 B、未过提醒、待发落盘状态 v2（兼容 v1）、双冷却与资格判断、pre-step / 回合末接线、统一注入出口与审计；旧常量/函数/单槽/排序截断设计连名字删除。
- **验收员与收尾线**：2048/4096 额度、流读取只增字段、截断分类与加额重试、未评审回执与欠账、收尾闸统一口径与分类型拒绝文案、过期 owed 自动结清与重复未评审重记。
- **文档与证据线**：README 中英、CHANGELOG 未发布条目、新权威需求文档、旧需求定稿逐处加取代标注、证据脚本 [2.3] 看门狗改为新口径、设置页 hint 与客户端构建产物同步。
- **测试线**：既有相关测试改写为断言新口径（未放宽），新增 3 个测试文件覆盖验收欠账自动结清、无子验收里程碑收尾闸、验收员截断重试；定向回归 13 个关键测试文件 372/372 通过。
- 范围复核：`git status --short` 显示 28 个已跟踪文件改动 + 4 个新增未跟踪文件（1 份新权威需求文档 + 3 个新测试），全部属于 t1/t2/t3/t11/t13/t14 的授权写区；`git diff --stat` 为 28 files changed, 2157 insertions(+), 465 deletions(-)；`git diff -- package.json` 为空；无临时探针/缓存/日志落进工作树（本轮原始日志只写 `%TEMP%`，未入库）；无发布、无 push、无 tag。

## 五、怎么跑（复现命令）

```powershell
# 全量回归（最终读数见下）
node --test test/

# 证据脚本（15 条）
node scripts/evidence-0.5.0.mjs

# 定向关键行为回归（13 个测试文件）
node --test test/milestone-reminder.test.mjs test/milestone-reminder-wiring.test.mjs test/reviewer-truncation.test.mjs test/reviewer-retry.test.mjs test/reviewer-budget.test.mjs test/reviewer-down.test.mjs test/acceptance-reviewer.test.mjs test/complete-gate-bare-milestones.test.mjs test/acceptance-owe-auto-settle.test.mjs test/evidence-script.test.mjs test/client-settings-toggles.test.mjs test/tools.test.mjs test/collectors.test.mjs

# 构建同步 / README 守卫 / 版本与 BOM
node scripts/check-client-build.mjs
node scripts/check-readme-consistency.mjs
node -e "const fs=require('fs');const b=fs.readFileSync('package.json');console.log('BOM3:',b[0]===0xEF&&b[1]===0xBB&&b[2]===0xBF);const j=JSON.parse(b.toString('utf8'));console.log('version:',j.version,'strictparse:OK')"

# 范围复核
git status --short
git diff --stat
git diff --name-only
git diff -- package.json
```

## 六、原始读数

### 1) 全量回归 `node --test test/`

```text
ℹ tests 3598
ℹ suites 0
ℹ pass 3597
ℹ fail 0
ℹ cancelled 0
ℹ skipped 1
ℹ todo 0
ℹ duration_ms 100284.48
EXITCODE=0
```

- `skipped 1` 是既有环境型跳过（与 t6/t12 读数一致，不是本次新增的 skip）；`fail 0`、退出码 0。

### 2) 证据脚本 `node scripts/evidence-0.5.0.mjs`

```text
[5.2] ✔ 守卫读数（错误路径 + 裸 await） —— 错误路径未表态 0 处（扫描了全部 catch 块，真实数量以扫描器现算，不在此写死）｜handler 裸 await 新增 0 处 / 已护栏 57 处

合计 15 条：15 通过 / 0 未通过
EXITCODE=0
```

其中 [2.3] 原文关键读数：

```text
[2.3] ✔ 里程碑更新提醒 / 未过提醒（软提醒文案 B 逐字不点名 + 命中不排序不截断 + 24 步/4 turn 双冷却且待发不丢 + amend/declare 作废旧申请 + 状态 v2/v1 兼容 + 未过提醒一次性）
正例命中 1 条（「面板收成两列」shared 线索 4 个：面板、收成、成两、两列）｜反例（泛词/无线索/问句/否定）命中 0/0/0/0｜多命中全部返回且按 pending 原序不截断=true（3 条）｜双冷却：23 步冷却=true、24 步冷却=false；3 turn 冷却=true、4 turn 冷却=false｜文案 B 逐字=true、不点名/不拼 id=true、空→空串=true｜未过提醒逐字=true｜旧常量/旧函数/旧单槽残留 0 处｜状态 v2=true、旧 v1 兼容默认无待发=true｜amend/declare 作废旧完成申请：修订前旧 pending 挡住提醒=true；amend 后 pending=false/status=superseded/恢复可评估=true；declare 后 pending=false/status=superseded/恢复可评估=true；修订后的新 pending 仍挡住=true｜运行层：冷却中(23步)待发保留=true｜到期(24步)注入文案 B 一次并清零=true｜新 reject 后未过提醒一次(不按冷却卡/不改更新冷却/水位→1)=true｜无新事件不重复=true
```

### 3) 定向关键行为回归（13 个测试文件）

```text
✔ ★★★ t8/F-A：reviewer-down 欠账自动结清后再次未评审 ⇒ 新记一条 open 欠账（新 id），回执 debtId 指新那条
✔ ★★★ t8/F-A（同步）：milestone-lock 旧欠账已结清后再撞锁死 ⇒ 新记一条 open 欠账（新 id），不吞
✔ ★★ t8/F-B：收尾拒绝文案按待办类型分措辞 —— 独立里程碑不提示可用 waive，带子验收才提示 waive
✔ ★★ t8/F-D：finish.reason.kind 别名归一（max-tokens / max_tokens / length / max_output_tokens）并触发截断加额
✔ ★★ t8/F-E：字数与摘录统一按码点计（emoji 不被 UTF-16 长度算成 2 字/切半）
✔ ★★ t8/F-F：验收通过但匹配不到同身份欠账时，日志点明「有同前缀但身份不同的欠账待人工确认」
✔ ★★ t8/F-G：加额只认 max-tokens 或明确 JSON 半截；非半截的坏 JSON 仍 2048 重试
ℹ tests 372
ℹ suites 0
ℹ pass 372
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 25957.0853
EXITCODE=0
```

### 4) 其它守卫与版本读数

```text
[dsh-goal-contract] 客户端产物与源码同步（源哈希 2bcd37835f4bec43）... EXIT=0
[dsh-goal-contract] README 两处措辞与同页表格 / 面板文案一致。 EXIT=0
BOM3: false
version: 0.5.5 strictparse:OK
```

### 5) CI 包装脚本 `node scripts/ci-run-tests.mjs`（本地实跑）

```text
（测试段与 node --test test/ 重复，同 3598 条用例）
ℹ tests 3598
ℹ suites 0
ℹ pass 3597
ℹ fail 0
ℹ cancelled 0
ℹ skipped 1
ℹ todo 0
ℹ duration_ms 98980.9978
::group::验证报告机器校验（最近一份 docs/measurements 报告）
报告校验：...\docs\measurements\2026-12-17-goal-create-reminder-rev2-web.md
  扫了 68 行｜实例配置：C:\Users\Administrator\.dsh\storages\dsh-goal-contract\critic-config.json
  实例 profile：desktop
  · ✘ 缺「本次模型配置：抽取 …｜评审 …」这一行（环境没记 ⇒ 结论无从判断能不能信）
  · ✘ 缺 lock/check 的结论行里的 **HEAD**（没有 HEAD 就说不清验的是哪一份字节）
  · ✘ 缺 lock/check 的结论行（要有「字节有效 / 验证结论有效」这样的字样）
**报告不合格**（3 项）—— 这份报告不许结单。
::error title=Report check failed::**报告不合格**（3 项）—— 这份报告不许结单。
::endgroup::
```

- 读数说明：包装脚本的**测试段全绿**（pass 3597 / fail 0 / skipped 1，与直接跑 `node --test test/` 一致）；随后它调用 `scripts/verify-report-check.mjs --latest` 做「最近一份测量文档」机器校验，选中了带日期前缀的既有报告 `docs/measurements/2026-12-17-goal-create-reminder-rev2-web.md`（该文件基线未改动），在本机因存在实例配置而做硬校验，缺「本次模型配置」、缺 HEAD、缺字节有效结论行 ⇒ `verify-report-check --latest` 实测退出 1，包装脚本整体退出 1（见下节边界 8）。

## 七、结论

- 本任务要求的自动化验收门全部通过：三路 review 均 pass 且无未关闭的 needs_revision；全量回归 `node --test test/` 退出 0、fail 0（3598 tests / 3597 pass / 1 skipped）；证据脚本 15/15 退出 0；定向关键行为 372/372 通过；diff 只在授权范围内、`package.json` 仍 0.5.5 且无改动；无越界、无临时文件、无发布/push；已做本地提交。
- **结论只覆盖上述自动化与静态/审查证据**；未做真实宿主真机与长会话盲测，见下节限制。

## 八、证据文件

- 权威需求口径：[requirements-milestone-reminder-acceptance-20261219.md](../requirements-milestone-reminder-acceptance-20261219.md)
- 被取代的旧需求定稿标注：[requirements-simplify-20261217.md](../requirements-simplify-20261217.md)
- 相关文档修订：[requirements-goal-create-reminder-20261217.md](../requirements-goal-create-reminder-20261217.md)、[README.md](../../README.md)、[README.en.md](../../README.en.md)、[CHANGELOG.md](../../CHANGELOG.md)
- 可重跑证据脚本：[evidence-0.5.0.mjs](../../scripts/evidence-0.5.0.mjs)
- 本轮原始命令日志（未入库，仅本机临时文件）：`%TEMP%\t10-full-test.log`（全量回归原文）、`%TEMP%\t10-evidence-final.log`（证据脚本原文）、`%TEMP%\t10-ci.log`（CI 包装脚本文，如存在）

## 九、限制、未过项、已知边界与风险（如实列出）

1. **23/32 轮归属是推断**：复核方案只把 42 轮里 10 个命中、4 次实际注入的机制判为实锤；其中 20/28/30/42 轮可确认，23 轮无记录、32 轮按宿主步数与插件计步口径不同无法钉死，属推断，不是逐轮实测；本报告不把它写成已证实。
2. **旧状态不补发**：v1 状态升级后新字段默认 `pendingReminder:null`、`pendingFailedReminder:false`、`acceptanceFailedWatermark:-1`；旧账本首见只记水位，不翻旧账补提醒；旧单槽候选没有落盘，升级后不补。
3. **方案 §5 明确未做**：不要求「必须写可机器判定的验收条目」（可选以后加强）；不自动勾选、不阻断、不要求模型回复提醒、不新增大模型调用；不改目标声明/账本形状；不动 0.5.4 三个锁、0.5.5 轮次控制/空转补记；不碰软信号二审（400）与提问判定（200）；不加新设置开关；不做猜测式防漏（多位置评估、补同义完成词、验收证据格式引导等）。
4. **reviewer-1 对 t1 的 5 条非阻塞观察**（不影响 pass，原样留档）：
   - F1：同一里程碑重复 `reviewer-down` 因欠账幂等不重复提醒；
   - F2：审计 `reason` 列当时全部未勾项，不是命中项（t13/t14 已把文档口径改准，代码本来如此）；
   - F3：宿主 `turn` 字段缺失时按回退计数处理的边界；
   - F4：每个模型步读账本带来的额外 IO；
   - F5：设置页/文档/证据脚本的新口径已归 t3（及 t13/t14）处理。
5. **reviewer-2 在 t12 的三条非阻塞观察**：F-G 加额口径比原方案略严（解析器判 TRUNCATED 但错误信息既非 end-of-input 也非「没有闭合（缺 }）」的半截 JSON 不再加额；已在权威文档 §3.3 写明并有用例）；`finish.kind` 别名归一会把大写 `'ERROR'` 也当成 error（防御性增强，非宿主形状）；同身份重复欠账内容结尾多「（同身份第 N 次）」（观感问题，用于避开账本对已终结内容的闭卷去重）。
6. **reviewer-3 在 t9 的三条非阻塞 findings**：F-1 文档审计理由口径矛盾（t13 改 README/CHANGELOG，t14 改权威文档 :30/:88，本次复核旧措辞 0 命中）；F-2 旧文档里已删除函数锚点（t13 改为现存锚点）；F-3 按类开关总表该行未写未过提醒（t13 已更新）。均已闭环。
7. **本轮未做真实宿主真机 / 长会话盲测 / 实会话回放**：复核方案 §6.2 要求的真机同参数对照、长会话多汇报盲测、70bf661c 实会话回放，不在本轮任务链产出中；本报告不把自动化读数当作真机/盲测通过，若需要应以单独真机/盲测任务补证。
8. **CI 包装脚本的本地边界**：`node scripts/ci-run-tests.mjs` 的测试段全绿（3598 tests / 3597 pass / fail 0 / skipped 1），但整体退出 1——原因是脚本绿了之后还调用 `verify-report-check --latest` 校验「按文件名日期前缀最新的报告」，它选中的是既有 `docs/measurements/2026-12-17-goal-create-reminder-rev2-web.md`（缺「本次模型配置」、HEAD、字节有效结论行；该文件基线未改），而本机存在实例配置 `C:\Users\Administrator\.dsh\storages\dsh-goal-contract\critic-config.json`，所以硬校验失败；`node scripts/verify-report-check.mjs --latest` 实测退出 1。GitHub CI 的干净检出没有实例配置，这条检查会跳过并打印原因（脚本内 `allowSkipWithoutInstance`），与本轮代码改动无关。本任务指定的新报告文件名 `milestone-acceptance-fix-2026-12-19.md` 不带 `YYYY-MM-DD-` 前缀，不会被 `latestReport` 选中；为遵守任务指定路径未改名。该问题不是本轮引入、也不代表测试失败，但如实记录：**本地 CI 包装脚本整体 exit 1，不是全绿**。
9. **全量测试中 1 条 skipped**：为既有环境型跳过（t6/t12 读数同样为 1 skipped），本次没有新增 skip/todo，`fail 0`。
10. **非阻塞残留的观感/口径项** 见上 4–6；无未过项被写成通过。版本未抬（仍 0.5.5）、未 push、未打 tag、未发布；本次只做本地提交。
