# 平台实测矩阵


**这份文件回答一件事：这个版本在哪几个宿主上真的跑过、哪几个没跑过。**
写「未验」不是谦虚，是防止别人把「没测过」当成「不支持」或「支持」。

本插件不涉及重启路径（没有看门狗、没有重启命令），所以两端真正的差异在**插件加载方式**与**profile 隔离**，不在重启。

## 0.5.10（2026-12-31）

| 端 | 本轮实测 | 读数（可核） |
|---|---|---|
| **Windows 桌面宿主**（真实 `DeepSeek Harness.exe` 窗口，profile `desktop`） | ✅ **插件详情页版本与运行态真机**（后台无障碍读取；本轮只验插件详情页，不在桌面端触发业务注入） | 真实窗口标题 `DeepSeek Harness`；插件详情页显示 `v0.5.10`、`当前版本 0.5.10`、`共 1 个`、`dsh-goal-contract / 运行中`、`代码来源 link:C:\Users\Administrator\Documents\deepseek-harness\default-workspace\plugins\dsh-goal-contract`。证据：`C:/Users/Administrator/.dsh-scratch/work/release-0510/desktop-plugin-detail.txt`（17788 字节无障碍树）与同目录 `desktop-plugin-detail-fullscreen.png`（167385 字节；窗口截图报 `WINDOW_CHANGED`，按 skill 降级为真实全屏 PNG）。 |
| **WSL2 Ubuntu-22.04 托管 `dsh web`**（独立 profile `web`，`127.0.0.1:5601`） | ✅ **长 token 真机复验 + 插件页版本与运行态真机**（ego-browser 真实 Chromium；1,590,948 字符单行 grep 场景完整走通） | 会话 `session-8b88a12b-0418-4a81-ae14-882d3d34ae7c`：`tool/call` seq18 → `tool/result` seq19（263ms，2057 字符）→ `turn/end completed` seq24；页面 paragraph `done`、「已完成，用时 5 秒」。HTTP 探活 30 个采样全部 `401`、0 超时，探针活动期间最大 `0.0349s`。插件详情页显示 `v0.5.10`、`当前版本：0.5.10`、`共 1 个 · 1 运行中`、`代码来源 link:/mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract`。证据：`C:/Users/Administrator/.dsh-scratch/work/release-0510/`（`web-after-probe.txt`、`web-after-probe.png`、`web-plugin-detail.txt`、`web-plugin-detail.png`、`web-http-monitor.log`、`web-session-summary.txt`）。 |
| Windows 宿主上的 `dsh web` / 原生 Linux 上的 `dsh web` | ❌ 未验 | — |

**备注（0.5.10 节）**

- 0.5.10 是在 0.5.9 之上的补丁版本，只修复工具结果处理链路两处归一化正则的二次回溯（临时路径与耗时字段），不改指纹口径、阈值、提醒行为、配置或接口；用户可见说明见 [`docs/releases/v0.5.10.md`](./releases/v0.5.10.md)，详细基线与修复后读数见 [`docs/measurements/2026-12-31-issue9-normalization-freeze.md`](./measurements/2026-12-31-issue9-normalization-freeze.md)。
- 自动化：全量 `npm test` exit 0，`tests 3534 / pass 3532 / fail 0 / skipped 2`（2 条为既有环境跳过）；定向 6 组 125 项与关键功能抽检 8 套 140 项全通过。
- **诚实限制**：桌面端只验了插件详情页的版本、运行态与代码来源（包版本读自当前主检出，宿主未为本轮重新执行业务注入）；本轮真机行为复验只在 WSL 托管 Web 完成，Windows 宿主上的 `dsh web` 与原生 Linux `dsh web` 未验。

## 0.5.9（2026-12-30）

| 端 | 本轮实测 | 读数（可核） |
|---|---|---|
| **Windows 桌面宿主**（真实 `DeepSeek Harness.exe` 窗口，profile `desktop`） | ✅ **插件详情页版本与运行态真机**（后台无障碍读取；本轮只验插件详情页，不在桌面端触发提醒/业务注入） | 真实窗口标题 `DeepSeek Harness`；插件详情页显示 `v0.5.9`、`当前版本 0.5.9`、`dsh-goal-contract / 运行中`、`代码来源 link:C:\Users\Administrator\Documents\deepseek-harness\default-workspace\plugins\dsh-goal-contract`；无目标契约的项目里共 1 个组件运行中。证据：`C:/Users/Administrator/.dsh-scratch/work/release-059/desktop-plugin-detail-tree.txt`（193 行无障碍树）与同目录 `desktop-plugin-detail-fullscreen.png`（197861 字节；窗口截图报 `WINDOW_CHANGED`，按 skill 降级为真实全屏 PNG）。 |
| **隔离真实模型会话（用于本版行为验证）** | ✅ **真实模型端到端盲测 A–E 通过**（每样本全新 DSH_HOME、全新进程/session/空工作区；输入为普通业务话术，不含测试/改动/预期行为字眼） | 全量 `node --test test/`（沙箱）`tests 3519 / pass 3517 / fail 0 / skipped 2 / exit 0`；README 一致性 exit 0；证据脚本 16/16。盲测：A 目标收尾确认提醒 3 个独立会话首次即发、逐字 194 码点、真完成后停；B 陈旧兜底第 14 轮（24 步）才首次出现，之后 48 步再出现，清单变化重置已观测；C 旧就绪提醒/进度行注入 0 条，而 `goal_milestone(list)` 仍返回任务证据块；D（补测）真实制造一次 `reject` 后下一个模型步收到 122 字【里程碑未过提醒】，不套 24+3；E 对照组无误报。证据根 `C:/Users/Administrator/.dsh-scratch/work/t8-blind/`（`PLAN.md`、`REPORT.md`、`ADDENDUM-02.md`、`runs/`、`home/`）。 |
| **WSL2 Ubuntu-22.04 托管 `dsh web`**（独立 profile `web`，`127.0.0.1:5601`） | ✅ **插件页版本与运行态真机**（ego-browser 真实 Chromium，打开插件页 → 查看 目标契约 → full snapshot + 截图；本轮只验插件详情页，不在 Web 会话里触发业务注入） | 真实页面 URL `http://127.0.0.1:5601/`；页面显示 `v0.5.9`、`当前版本：0.5.9`、`共 1 个 · 1 运行中`、`代码来源 link:/mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract`；插件代码来自主检出软链（并非旧副本）。证据：`C:/Users/Administrator/.dsh-scratch/work/release-059/web-059/04-goal-plugin-detail.txt`（183556 字节）与同目录 `04-goal-plugin-detail.png`（121683 字节）。 |
| Windows 宿主上的 `dsh web` / 原生 Linux 上的 `dsh web` | ❌ 未验 | — |

**备注（0.5.9 节）**

- 0.5.8 已发布（npm 0.5.8 / tag v0.5.8 / GitHub Release）；0.5.9 是在 0.5.8 之上的补丁版本，包含 P1–P6 审计修复、停等机制、待答问题跨重启保留、里程碑提醒改造（删除就绪提醒与极短进度行；陈旧兜底 24 模型步且 3 轮；新增目标收尾确认提醒）及文档口径同步。
- 全量自动化测试、独立验证、复审与真实盲测记录见工作区证据目录 `C:/Users/Administrator/.dsh-scratch/work/t8-blind/` 与提交说明；本版没有改动客户端渲染与设置页 UI。
- **诚实限制**：两端 UI 实测只覆盖插件详情页的版本、运行态与代码来源（读到真实 0.5.9 与真实截图），未在桌面窗口或共享 Web 页面里复验提醒注入/任务联动等业务交互；行为结论来自隔离真实模型会话的持久化事件、注入审计与账本。Windows 宿主 `dsh web`、原生 Linux `dsh web` 未验。

## 0.5.8（2026-12-27）

| 端 | 本轮实测 | 读数（可核） |
|---|---|---|
| **Windows 桌面宿主**（DSH 0.4.0-rc.1，真实 `DeepSeek Harness.exe` 窗口，profile `desktop`） | ✅ **插件详情页版本真机 + 目标契约面板真机**（同会话、后台无障碍读取；本轮未在桌面端触发任务徽章） | ① 真实窗口标题 `里程碑注入问题修复 — DeepSeek Harness`；`cua_run_code` 后台读窗口无障碍树。插件页显示 `v0.5.8`、`当前版本 0.5.8`、`代码来源 link:C:\Users\Administrator\Documents\deepseek-harness\default-workspace\plugins\dsh-goal-contract`、`运行中`（代码来源确为本地插件仓软链/联结点）。② 切到本会话「目标契约」页签，真实面板读到 `目标状态：进行中`、`已完成 0 / 4 条验收条目`、`已完成 0/4`、`验收 0/4`、`还差 4 个里程碑 / 阶段没勾` 及四条里程碑 / 验收点原文，与账本 4 条未勾一致。证据：`C:/Users/Administrator/.dsh-scratch/work/goal-contract-release-20261227/desktop-evidence/06-plugin-detail-tree.txt`（插件详情页树）与 `03-goal-panel-tree.txt`（目标契约面板树）。★ 限制：桌面端本轮只验了版本、运行态与目标契约面板正常渲染，**没有在桌面端复验任务联动徽章 / 就绪提醒**；它们由下方隔离 Web 实例实测与自动测试覆盖。本轮桌面窗口截图未取得：`win.getScreenshot()` 重试均报 `WINDOW_CHANGED`，证据是真实无障碍树文本。 |
| **WSL 托管 `dsh web`**（WSL2 Ubuntu-22.04，`@deepseek-ai/dsh 0.2.2-rc.2`，隔离 `DSH_HOME`，`127.0.0.1:57301 --no-open`） | ✅ **真实 Chromium 页面：目标契约面板任务徽章 + 真实模型收到的提醒 + 工具回执** | 真实页面目标契约面板在未勾验收叶子 `a1` 旁出现「已达标·待确认」与任务依据 `t1 已通过（completed，verdict 为空或 pass）；不会自动勾选，仍需按既有判据验收`；计数始终 `已完成 0/2`、`里程碑 0/1`、`验收 0/2`；把 `t1` verdict 改为 `needs_revision` 后徽章消失，恢复后重现。真实模型（`deepseek-account/deepseek-flash` High）实际收到就绪提醒 320 码点、目标进度行 81/79 码点、陈旧兜底 216 码点（连续 18 步）；模型调 `goal_milestone(action:"list")` 实得任务联动块（父节点 `[节点绑定已通过·子验收未勾]`、叶子 `[已达标·待确认]` 带证据线索与 accept 模板、pending `[待完成]`），对证据不足的验收未自动 accept。证据与限制见 [`docs/measurements/task-reminder-bc-completion-20261226.md`](./measurements/task-reminder-bc-completion-20261226.md) §1；原件 `C:/Users/Administrator/.dsh-scratch/work/goal-reminder-bc/completion-20261226/evidence-web/`（25 个文件，含真实页面截图、snapshot、注入与会话日志）。 |
| Windows 宿主上的 `dsh web` | ❌ 未验 | — |
| 原生 Linux 上的 `dsh web` | ❌ 未验 | — |

**备注（0.5.8 节）**

- 本版最终口径：里程碑提醒由 AgentTeams 任务/验证事件与状态变化驱动（就绪提醒、极短进度行、陈旧兜底、一次性未过提醒），旧完成句触发退役；任务联动只读显示「已达标·待确认」，不自动勾选；另外完成对 DSH 0.4 的小兼容。12-27 的改动只是把 12-26 的行为写入最终 CHANGELOG / Release 说明，并澄清 12-23 草案已被取代；按用户要求本次只发 Release 文案，npm 包 description、市场条目简介与运行代码均不改。
- 全量自动化测试、文档守卫与跨平台读数见本次最终验证报告与 `CHANGELOG.md` 0.5.8 的「验证」节。
- **诚实限制**：任务提醒行为的真实界面验证在隔离 WSL Web 实例完成（独立 `DSH_HOME`、真实 Chromium、真实模型），不是在桌面客户端或共享 5601 实例；桌面端本版只验版本、加载方式与目标契约面板。12 次开/关对照是**非盲** A/B 对照，不是盲测；严格盲测为另一轮 6/6，两步的样本量、污染与限制均见对应报告，不能当「提醒提高正确率」的因果证据。Windows 宿主 `dsh web`、原生 Linux `dsh web` 本版未验。

## 0.5.6（2026-12-19）

| 端 | 本轮实测 | 读数（可核） |
|---|---|---|
| **Windows 桌面宿主** | ✅ **设置页真机 + 真行为触发（修复前误报 / 修复后消除）** | 真实窗口「目标契约 → 设置」的无障碍树读到：只提醒（不拦）4 项（工具同错 6 次、循环检测 5 次、文本重复提醒、空转提醒）、强制打断仅文本重复 50 次、插话开关（事件类）6 项。真机上以 `cua_run_code` 连续 5 次内部滚动时，修复前下一轮收到一条误报「工具「cua」最近 5 次调用结果相同…」并新增 `round-control` 审计（chars 81）；修复后重放同样的 5 次内部滚动，不再出现提醒、审计不新增。截图与原文见 [`docs/measurements/2026-12-19-injection-v4-real-host.md`](./measurements/2026-12-19-injection-v4-real-host.md)。★ 本版没有在桌面端单独真机触发一次顶层循环 / 工具同错 / 空转软提醒；顶层循环的正向真机触发在 Web 端，其余行为由自动测试与行为脚本覆盖。 |
| **WSL 托管 `dsh web`**（Ubuntu-22.04 / 端口 5601） | ✅ **设置页真机 + 真实行为触发** | 修复后重启实例（pid 159455）；真实页面打开设置：4 项只提醒的勾选框与 2 个阈值下拉、硬打断的勾选框与下拉（30）、6 个事件开关都出现（DOM data-role 列表：soft-* 6 个、hard-* 2 个、injection-toggle-* 6 个）；页面文字无旧 shortfall / 旧节奏档。点保存后页面显示「已保存，下一轮就按新参数判断」，WSL 的 `stuck-config.json` 写成 `version: 2`（soft 4 类 + hard.textRepeat）。修复后新会话里模型主动调用 `bash` 3 次同参同果命令，下一轮会话事件真实收到 v4 循环软句（seq 43），`injections.jsonl` 新增 `round-control`（chars 82）。截图、页面原文与日志摘录见 [`docs/measurements/2026-12-19-injection-v4-real-host.md`](./measurements/2026-12-19-injection-v4-real-host.md)。 |
| Windows 宿主上的 `dsh web` | ❌ 未验 | — |
| 原生 Linux 上的 `dsh web` | ❌ 未验 | — |

**备注（0.5.6 节）**

- 本版是注入整改 v4：唯一硬拦截只剩文本重复；工具同错、循环检测、文本重复提前/事后说明、空转都只发软提醒；旧 shortfall / 旧强制指令 / 旧写锁与旧注入退场。
- 发版前实测记录（环境、版本、模型、过程、原始读数、限制）见 [`docs/measurements/2026-12-19-injection-v4-real-host.md`](./measurements/2026-12-19-injection-v4-real-host.md)；全量测试：Windows 本机 **3358 条 / 3358 通过 / 0 失败 / 0 条跳过**，WSL Ubuntu-22.04（TZ=UTC）**3358 条 / 3353 通过 / 0 失败 / 5 条平台相关跳过**。
- **诚实限制**：真机只成功触发了循环检测这一条新软提醒；工具连续同错、空转、文本重复提醒与硬截断由自动化行为测试覆盖，未在真机逐条人为触发。

## 0.5.5（2026-12-19）

| 端 | 本轮实测 | 读数（可核） |
|---|---|---|
| **Windows 桌面宿主** | ✅ **设置页真机 + 插件页版本真机** | ① 插件详情页显示「目标契约 v0.5.5」「当前版本：0.5.5」「运行中」（截图 `C:/Users/Administrator/AppData/Local/Temp/dsh-release-055/desktop-screen-06.png`）。② 目标契约 → 设置 的真实页面里能看到新增的独立行「待用户决定提醒」（复选框已勾选），紧跟在「目标创建提醒」之后；截图 `C:/Users/Administrator/AppData/Local/Temp/dsh-release-055/desktop-screen-13.png`。★ 本轮桌面端只验了设置页与版本页；没有在桌面端独立触发一次业务注入（注入逻辑由自动测试与证据脚本覆盖）。 |
| **WSL 托管 `dsh web`**（Ubuntu-22.04 / 端口 5601） | ✅ **设置页真机读数** | 实例 pid 21894，从主检出（当前 commit）启动；打开已有会话 → 目标契约 → 打开设置 → full-page snapshot：插话开关（事件类）含新增「待用户决定提醒」一行，checkboxCount=1、checked=true、disabled=false，hint 与 README 逐字一致；旧「第二轮会固定有一个发 ask 卡的提示」已不在页面；「空转拦截」说明为现行一句。读数见 `C:/Users/Administrator/ego/goal-contract-055-web/06-row-info.json`、快照 `04-settings-full-snapshot.txt` / `05-settings-fullpage.txt`、截图 `06-settings-new-row.png`。★ Web 端本轮只验了设置页与文案，未在 Web 端触发业务注入。 |
| Windows 宿主上的 `dsh web` | ❌ 未验 | — |
| 原生 Linux 上的 `dsh web` | ❌ 未验 | — |

**备注（0.5.5 节）**

- 本版合并 0.5.4 之后三批未发布的修复，统一发布为 0.5.5：提醒与双语关键词补齐、里程碑提醒软文案与验收员链路修复、工具失败判定与空转识别收口。版本号四处均为 0.5.5；`package.json` 未在最后一轮再改。
- 全量自动回归的最终读数、证据脚本、客户端产物同步与实测记录：见 `docs/measurements/goal-reminder-bilingual-2026-12-19.md` 及其中引用的 `milestone-acceptance-fix-2026-12-19.md`、`round-control-fix-2026-12-19.md`、`idle-backfill-fix-2026-12-19.md`。
- 本轮设置页真机结果只覆盖「看到/默认勾选」，没有点击保存改开关；开关读写与独立开关语义由客户端镜像/服务端测试覆盖。两端都未做业务注入的真机触发，行为由自动测试 + 证据脚本覆盖。

## 0.5.4（2026-12-17）

| 端 | 本轮实测 | 读数（可核） |
|---|---|---|
| **Windows 桌面宿主** | ✅ **行为真机读数 + 版本页真机读数**（含一次重启） | ① 目标创建提醒真实触发：本会话在 13:18 写入验收记录后，`injections.jsonl` 新增 1 条 `goal-create-reminder`（`injected:true`、`chars:181`、`turn:60`），下一条模型步收到逐字文案；按提醒创建目标后，再查该类审计仍仅 1 条、状态 `deliverySeen=false`、`evidenceAt=0`，提醒停止。② 真实设置页里「里程碑更新提醒」与「目标创建提醒」两行均在、均默认勾选，提示文案逐字一致（`C:/Users/Administrator/AppData/Local/Temp/ga2-ui-6.png`）。③ 合并 0.5.4 文档/版本后，因 `package.json` 变化走排队重启；重启后用户提供的插件页截图显示「目标契约 v0.5.4 / 当前版本：0.5.4 / 运行中」（存证 `C:/Users/Administrator/ego/goal-contract-054-desktop/plugin-page-v0.5.4.png`）。全量回归 3508 项 / 3508 通过 / 0 失败 / 0 跳过（Windows、TZ=UTC）。★ 「里程碑更新提醒」的注入行为由自动测试与契约验收覆盖，本轮没有单独在桌面真机触发一次里程碑提醒。 |
| **WSL 托管 `dsh web`**（Ubuntu-22.04 / 端口 5601） | ✅ **设置页真机读数**（0.5.4 主检出；Web 端未触发业务注入） | 重启后实例 pid 144631；打开已有目标契约会话 → 目标契约 → 设置 → 滚动到插话开关（事件类）卡：DOM 实读 `目标创建提醒` 行 `found:true / checked:true / disabled:false / checkboxCount:1`，hint 逐字为「你已经动手干活、这个会话却还没有目标时，提醒你创建目标、里程碑及对应验收。关掉只是不再提醒；不会自动建目标，也不会拦工具。」。快照 `C:/Users/Administrator/ego/goal-contract-054-web-final/web-settings-snapshot.txt`、截图 `C:/Users/Administrator/ego/goal-contract-054-web-final/web-settings-row.png`。**Web 端只验了设置页与文案，未在 Web 端验证触发/节奏/审计。** |
| Windows 宿主上的 `dsh web` | ❌ 未验 | — |
| 原生 Linux 上的 `dsh web` | ❌ 未验 | — |

**备注（0.5.4 节）**

- 本版包含两块此前未发版的前置提交：`783043d`「简化目标契约并新增里程碑更新提醒」与 `f78bf23`「新增目标创建提醒并移除 Goals and milestones 系统提示段」；上一版 0.5.3 的内容以 tag `v0.5.3` / 主分支 `77d78e9` 为准，不含这两块。
- 全量回归 3508 项全部通过（0 失败、0 跳过）；发布前修了 Linux CI 下的测试平台差异（临时目录路径按平台构造；收尾确认跨轮用例在说话前跨过同一毫秒），不改产品逻辑。
- 桌面真实会话证据：`injections.jsonl` 共 449 条，其中 `goal-create-reminder` 恰 1 条（`at:1797484733312`、`sessionId:session-c180627a-bb08-46bd-8c49-e64b9dd9eb8a`、`turn:60`、`chars:181`、`injected:true`）；注入事件时间为 `13:18:53.448`（中文时区），早于写入后的下一模型步；创建目标后提醒停止。
- 本地 WSL 完整回归在 worktree 上仅因「Windows gitdir 路径在 Linux 下不可解析」的行尾守卫环境差异红；同一套测试在 Windows 0 失败，Linux CI 为最终平台读数。

## 0.5.3（2026-12-16）

| 端 | 本轮实测 | 读数（可核） |
|---|---|---|
| **Windows 桌面宿主** | ✅ **行为真机读数**（空转提醒 / 等待态有 2026-12-15 桌面宿主真机读数；另有 2026-12-16 点卡确认→完成→恢复的真机过程） | 空转提醒与等待态有 2026-12-15 桌面宿主真机读数；2026-12-16 09:10 真机实际走过「点卡确认 → 完成 → 恢复」，暴露两处 bug（恢复回执被宿主判 invalid output、恢复后同步按钮仍显示「已完成」），均已修复。收尾确认 / 恢复免确认由自动测试 + 独立验证员真接线探针验证（**没有在桌面或 Web 界面里再手动点一遍**）；全量 **3493** 条 / 0 失败；收尾确认门端到端 **42** 条；另有输出枚举守卫 **2** 条、同步按钮状态守卫 **10** 条、老判定复辟必红 **7** 条；客户端产物同步（源哈希 `2b4874c9797c0807`）。★ 2026-12-16 下午的修复（老判定下架 / 旧配置自动迁移 / 无通道先挂着等你）需**重载插件或重启宿主**才对存量会话生效（验证员踩到旧进程仍跑旧模块）。 |
| **WSL 托管 `dsh web`**（Ubuntu-22.04） | ✅ **文案层已验**（实例从最新代码起；**插件详情页文案验到**） | 插件详情页（实例从最新代码起）读到本版 README：新档位「第3轮提示，第4轮拦截」在、旧档位「第2/3轮提示」已不在；当时说明句末尾关于空转内固定提示的那一句（空转内固定第 2 轮发 ask 卡提示的旁路）已在 2026-12-19《提醒与双语关键词》方案中连同该机制整套删除——当前「空转拦截」说明只剩「拦截越早越省 token 但越容易误拦，越晚越少误拦但空转多烧 token，需权衡。」；原 ask 卡引导已拆为独立类「待用户决定提醒」（`goal-ask-followup`），有独立开关，说明在设置页「插话开关（事件类）」里。现行「拒绝之后怎么再确认完成」「确认卡只认照抄的那张卡面」在（`restart` 字样在）。★ **行为真机读数不在 Web 端**：本版没有在 Web 上做行为真机验证，不写成「Web 行为真机已验」。 |
| Windows 宿主上的 `dsh web` | ❌ 未验 | — |
| 原生 Linux 上的 `dsh web` | ❌ 未验 | — |

**备注（0.5.3 节）**

- 本版不涉及重启 / 看门狗路径；两端差异仍只在插件加载方式与 profile 隔离，不在重启。
- **别把 Web 端的文案验证读成「Web 行为已验证」**：Web 端这次只验到「实例从最新代码起、插件详情页文案是新版」，**本版没有在 Web 上做行为真机验证**。收尾确认 / 恢复免确认由自动测试 + 独立验证员真接线探针验证（没有在桌面或 Web 界面里再手动点一遍）；空转提醒 / 等待态有 2026-12-15 桌面宿主真机读数；另 2026-12-16 09:10 真机实际走过一遍「点卡确认 → 完成 → 恢复」，暴露出恢复回执被判 invalid output 与恢复后同步按钮仍显示「已完成」两处 bug，均已修复（见 `docs/measurements/2026-12-16-goal-output-schema-t23.md` 与 `docs/measurements/2026-12-16-sync-button-restart-state-t24.md`）。
- 全量回归 **3493** 条 / 0 失败；收尾确认门端到端 **42** 条；另有输出枚举守卫 **2** 条、同步按钮状态守卫 **10** 条、老判定复辟必红 **7** 条；客户端产物 `--check` 同步（源哈希 `2b4874c9797c0807`）。实测记录见 `docs/measurements/2026-12-16-goal-confirm-gate-round7.md`（收尾确认门读数）、`docs/measurements/2026-12-16-goal-output-schema-t23.md`、`docs/measurements/2026-12-16-sync-button-restart-state-t24.md` 与 `docs/measurements/2026-12-15-idle-askcard-wait/`（Web 端探针脚本、快照、截图与读数；该目录为工作区文件，由对应任务另行入库）。
- **本版新增的三条事实（都属于「自动测试 + 独立验证员真接线探针」这一档，没有新的行为真机读数）**：① **老判定已下架** —— 检测器只剩一套判定，设置里旧的判定开关与模式选项已删除，老引擎整段删除，并留了「复辟必红」的守卫用例；② **旧配置自动迁到新判定** —— 旧存档里带「判定方式」的那份配置在读的时候自动去掉那一项（幂等、不读坏），默认档位不变（r3-hint2-stop5）、旧档位别名能读回不落错档；③ **确认通道接不上时不再直接结案** —— 问不了你就先挂着等你（仍进行中、续跑暂停、不写完成记录、原生不结掉），你点头后才完成。
- ★ **2026-12-16 下午的修复需重载/重启才生效**：验证员发现旧进程仍在跑旧模块、行为看着没变 —— 读数里若出现「行为没变」，先确认插件已重载或宿主已重启。
- 桌面宿主本轮的具体行为读数以对应实测记录为准；本表只登记上述口径（空转提醒 / 等待态有 2026-12-15 真机读数；2026-12-16 真机过程暴露的两处 bug 已修）。

## 0.5.2（2026-12-13）

| 端 | 本轮实测 | 读数（可核） |
|---|---|---|
| **Windows 桌面宿主** | ⏳ 合并 + 重载后由用户目视；本表先记**未验读数** | 主检出已 ff 合并到 0.5.2（`d523b2a`）并重载；桌面面板与 web 用同一份客户端代码（client 源哈希 `15b4fc4d2688ddae`），但本轮**没有**桌面端自动化读数。 |
| **WSL 托管 `dsh web`**（Ubuntu-22.04 / 端口 5601） | ✅ **已验**（2026-12-13，三轮） | ① 回包含 `entryTotal` / `entriesTruncated` / `acceptanceProgress`：`entries` 200、`entryTotal` 1312、回包 **708655 字节**（≤1.2MB；同场景 master 0.5.1 为 3453683 字节）；② 点一条**早期**验收的勾：44/57 → **43/57**，**1.5 秒内、不刷新页面**，再点回来恢复；③ 每次点击恰好 **1 条**写后请求（不是 0、不是 2）；④ 与 master 对照：旧版「点了要刷新才变」的差异**已消失**。证据：`C:/Users/Administrator/AppData/Local/Temp/web-verify-2026-12-13/REPORT-t20.md` / `REPORT-t23.md` / `REPORT-t25.md`（临时目录，未入库）。 |
| Windows 宿主上的 `dsh web` | ❌ 未验 | — |
| 原生 Linux 上的 `dsh web` | ❌ 未验 | — |

**备注（0.5.2 节）**

- 桌面端只做了「合并 + 重载」；**用户目视确认之前，对外不得写「桌面端已验」**。
- 本版没有重启 / 看门狗路径，两端差异只在插件加载方式与 profile 隔离，不在重启。
- 全量回归 3469 条 / 0 失败；客户端产物 `--check` 退出 0（源哈希 `15b4fc4d2688ddae`）。

## 0.4.0（2026-12-08）

| 端 | 本轮实测 | 读数（可核） |
|---|---|---|
| **Windows 桌面宿主** | ⚠️ **用户自用客户端，本轮未动、未验** | 本轮所有真机实测**只做 WSL 托管 web**，桌面实例、桌面 profile 与主工作树**一律未动**（用户口径：桌面端是他自用的客户端，本轮不纳入）。⇒ **web 读数不代表桌面端**（web 是 dsh 0.2.2-rc.2，桌面是 0.2.2-rc.5）。 |
| **WSL 托管 `dsh web`**（Ubuntu-22.04 / 端口 5601） | ✅ **已验**（2026-12-09） | **V4 新检测真机 A**：终态与重复层各一条真机真实命中 —— 终态：验收 accept 通过后下一回合审计逐字 `verdict=terminal layer=2`；重复层：同一失败命令连跑被老闸打断后，审计 `verdict=idle layer=3 action=hint`、证据「同一动作→同一报错反复 3 次」且提醒已注入；去重 30 分钟已实证；页面无错误条。证据：`docs/measurements/2026-12-08-web-detection-verify-t87e.md` ｜ **V5 勾不上诊断 + 预检 + 偏差单**：四条判据全 pass —— JSON 字符串形状下同证据第 2 次重交被闸拦下（不跑命令 / 不调二审 / reject 不变 / 不新增偏差单），并拿到形状正证（轨迹页签原始参数）；诊断区三类徽标各带「为什么」与三条带工具参数的下一步；偏差单面板可读（原因 + 补偿证据 + 期限）。证据：`docs/measurements/2026-12-08-web-acceptance-diagnosis-round4.md` ｜ **V3 全量回归**：npm test 连跑两次全绿、check-client-build 退出 0、7 个工具名全在且无新增。证据：`docs/measurements/2026-12-08-full-regression-verify.md` ｜ **V6 既有功能全量回归**：10 组里 **8 pass / 1 部分 / 1 未证**；legacy 回退真实生效（审计行 `mode=legacy`，非 UI 文案），已复原 active。证据：`docs/measurements/2026-12-08-web-regression-c.md` |
| Windows 宿主上的 `dsh web` | ❌ 未验 | — |
| 原生 Linux 上的 `dsh web` | ❌ 未验 | — |

**备注（0.4.0 节）**

- **三项未证**（不是「已验证」）：① **等待态（层 1）**真机不可造 —— web profile 的 `dsh-agent-teams` 软链指向不存在的目录 ⇒ 没有派活类工具、运行层 `pendingTasks` 恒 null；② 欠账**「不追究了」控件**在本 web 布局未挂载（`data-role=debt-board-list` 的 DOM 计数 0）；③ **首次引导卡**前提不成立（`onboarding.json` 已 `{"seen":true}`，按指示**未动**该标记）。
- 本版的真机读数**全部来自 WSL 托管 web**；桌面端本轮**未动、未验** ⇒ 对外说明里**不得**把 web 读数说成桌面端行为。
- 收口读数（最终全量 2834 项 / 0 失败、越界清单、证据索引）见 `docs/measurements/2026-12-08-sentinel-v2-final.md`。

## 0.3.1（2026-12-08）

| 端 | 本轮实测 | 读数（可核） |
|---|---|---|
| **Windows 桌面宿主** | ✅ **已验**（用户本人目视确认） | 三项全过：① 重启后「怎么审」仍停在「加上大模型复核」，**未退回**「只用代码核对」；② 文本重复命中后**这一轮真的停住**，不再自己往下跑；③ 点一次「知道了」把这一批打断一次关掉，**不再逐条弹**。用户原话「前三条我都看了没问题」。证据：`docs/measurements/2026-12-08-forced-interrupt-real-host.md` |
| **WSL 托管 `dsh web`**（Ubuntu-22.04 / 端口 5601） | ✅ **已验**（2026-12-08） | 3 条用例全过：① 插件画的两个按钮出现在 snapshot（「未创建目标」「待答问题」）；② **本版核心**——盘上写 `enabled:true` 后**重启实例**（bootId `6397b2b5…` → `dea0f52e…`、pid 3814 → 5130），设置页「怎么审」仍把「当前使用」标在「加上大模型复核」上（修复前会退回「只用代码核对」）；③ 回归：设置页「主模型 / 兜底模型」两组在、页面无报错文案。证据：`docs/measurements/2026-12-08-forced-interrupt-web-hosted.md` |
| Windows 宿主上的 `dsh web` | ❌ 未验 | — |
| 原生 Linux 上的 `dsh web` | ❌ 未验 | — |

**备注（0.3.1 节）**

- 桌面端三项是**用户目视确认**，没有自动化读数与截图；本表按实情记为「已验（目视）」，不升级成「有读数」。
- 「前端搜到的重复次数少于落盘条数」（32 vs 79）这件事**未验**（用户说晚点再看）⇒ 对外说明里**不得**声称前端显示与落盘一致。
- 本版改的是**判定行为**（真停轮）与**配置读写**（审法开关），不涉及面板新增元素；面板元素那条（0.3.0 的「空转拦截」行）仍沿用上一节结论。

## 0.3.0（2026-12-06，2026-12-07 补验桌面端）

| 端 | 本轮实测 | 读数（可核） |
|---|---|---|
| **Windows 桌面宿主** | ✅ **已验**（2026-12-07 补验） | 两批全绿：<br>① **强制打断红条**：循环检测在同参数第 4 次调用被拦（提示原文「同一动作连续 3 次没有新输出」）；**「工具连续失败」在同工具第 7 次调用被拦**（提示原文「同一工具连续失败 6 次」），账本 `tool-fail-interrupted` 由 0 条变 1 条；红条常驻、点「知道了」才关（用户本人点击确认）<br>② **首次引导卡 6 条判据全过**：卡片在输入框上方渲染、内容与三步逐字一致、点「我知道了」后端写入 `{"seen":true,...}`、配置恢复后不再弹、点完无任何跳转 |
| **WSL 托管 `dsh web`**（Ubuntu-22.04 / 端口 5601） | ✅ 已验 | 三批全绿：<br>① 面板开着**不刷新**时 agent 真调 `goal_contract(amend)`（**0.4.0 的老工具名**，现在叫 `goal_lifecycle(action="amend")`）删一个里程碑 → 输入框上方进度条与「目标追踪」面板**一起变**（`0/2 项 · 0/4 点` → `0/2 项 · 0/3 点`；面板 `0/4 点` → `0/3 点`；里程碑 4 条 → 3 条），且 `performance.getEntriesByType('navigation').length = 1`（没发生过整页导航 / 刷新）⇒ 这不是刷新出来的；② agent 真调 `goal_ask` 挂一个问题 → **不刷新**就出现提问入口按钮（`pendingTogglePresent=false` → `true`，文案「查看待你回答的模型提问（还有 1 个）」、`data-count="1"`）；③ 被测会话日志里按事件 type **精确匹配** `"goal-contract/state"` = **2** 条（seq 24、43），≥ 1<br>④ **首次引导卡 5 条判据全过**（2026-12-07）：标题与新文案「又快又准且免费」渲染出来、旧文案「几乎不花钱」已消失、唯一按钮（无「晚点再说」）、点「我知道了」后卡片消失、后端写入 `{"seen":true,"seenAt":1796629066907}`、刷新后不再弹 |
| Windows 宿主上的 `dsh web` | ❌ **未验** | — |
| 原生 Linux 上的 `dsh web` | ❌ **未验** | — |

证据位置（**入库**，读者可核）：
- 桌面端强制打断：`docs/measurements/2026-12-07-desktop-main-agent-interrupt-red-banner.md`
- 桌面端引导卡：`docs/measurements/2026-12-07-desktop-onboarding-card.md`
- 托管 web 端引导卡：`docs/measurements/2026-12-07-web-onboarding-card.md`
- 面板实时更新 / 待答提问入口：`docs/measurements/2026-12-06-panel-live-update-and-pending-entry.md`

探针脚本、无障碍树快照原文、截图在本机 `.work/`（**未入版本库**，不进 npm 包）。

**备注（本节）**

- **最低宿主版本要求（此前矩阵里没有体现，这次补上）**：`package.json` 的 `engines.dsh = ">=0.2.1-alpha.4"` —— 这是**完整提供全部功能**所需的最低 DSH 宿主版本（与 `README.md:70` 同口径）；更早的宿主上插件仍会尝试加载，但不保证全部功能可用，宿主从 `0.2.1-alpha.4` 起才会读取并执行这个字段。这是**声明**，不是实测读数；矩阵里此前没写，不代表这条门槛已在哪一端验过。
- **Windows 桌面宿主为什么记「未验」**：本轮修复（面板实时更新 / 待答提问入口 / 推送落地）落地后，**桌面端未重启、未做实测**。`docs/measurements/2026-12-06-panel-live-update-and-pending-entry.md:23`（环境节）与 `:193`（限制节）都写明「桌面版 DSH 未参与本次实测（桌面版当时跑的是旧代码）」。`docs/measurements/2026-12-05-desktop-three-spots.md` 记的是**早于本轮修复**的桌面端目视确认（对应 commit `4448015` / `0198492`），且该记录自己写明「这三处若再改动，必须重做本记录」⇒ **不能算本轮的验证**。
- **另外两端为什么记「未验」**：本机没有「Windows 宿主上的 `dsh web`」与「原生 Linux 上的 `dsh web`」这两个环境，没有任何读数。**「WSL 无 systemd 的 `dsh web`」归到「原生 Linux」这一行** —— 本轮只在 Ubuntu-22.04 / 端口 5601 那台实例上取过读数；换一台 Linux 主机、换一个 WSL 环境，仍是未验。
- **同一端（WSL 托管 `dsh web`）在 2026-12-06 晚些时候还验过今天这批界面改动**：输入框上方那一行改成「同步 ｜ 进度条 ｜ 铃铛」三段、点铃铛开**右侧抽屉**、与宿主原生目标横幅**位置对调**、抽屉**宽度跟随主会话文字宽度**、**高度不顶出可见区**、**提交只管当前这一条**、**铃铛状态复位**。读数见 `docs/measurements/2026-12-06-hosted-web-task146-batch.md` 与 `docs/measurements/2026-12-06-hosted-web-task149-drawer-width-height.md`。**桌面版 DSH 那一轮仍然没碰**（那两份记录的限制节都写明「桌面版 DSH 本轮完全没碰」—— 两条路径代码不同，web 过了不等于桌面过了）。
- **「空转拦截」设置项另有一份托管 web 真机记录**（2026-12-06 晚）：重启后走**真实设置页**勾选 / 取消那一行，确认它是**真开关**（勾掉 ⇒ 哨兵下一轮不参与，连判定都不做），读数见 `docs/measurements/2026-12-06-idle-interrupt-switch-real-host.md`。桌面端那一半（显示名、格式、勾选框长相）由**用户本人目视确认**，该记录**不声称**桌面端已验证。
- **桌面端那一半的口径**：0.3.0 新增的「空转拦截」那一行（显示名、格式、勾选框长相）由**用户本人目视确认**；
  读数见 `docs/measurements/2026-12-06-idle-interrupt-switch-real-host.md` 的「限制」节。该记录**不声称**桌面端已验证
  ⇒ 「Windows 桌面宿主」仍记「未验」，但**不是「完全没碰过」**。
- **本节对应的版本**：`package.json` version `0.3.0`（`docs/measurements/2026-12-06-panel-live-update-and-pending-entry.md:11` 记的是「尚未发布」）。

## 0.2.11（2026-12-01）

| 端 | 本轮实测 | 读数（可核） |
|---|---|---|
| **Windows 桌面宿主** | ✅ 已验 | 真调 `goal_amend` 带 `confirmReplace: true` → **拒绝**；拒绝后账本字节数 165762 与触发前备份**完全相同**（拒绝不写账本）；`amend` 计数仍 4、`acceptance-replaced` 仍 0；契约修订号未推进 |
| **WSL 托管 `dsh web`**（Ubuntu-22.04 / 端口 5601） | ✅ 已验 | 拒绝态：页面渲染出拒绝文案并点名 `a1`，账本零写入、修订号停在 1、契约仍含甲/乙；放行态：先弹覆盖卡（问句含「甲」与 `a1`），同意后放行，账本**恰好 1 条** `acceptance-replaced`、`voided=1` |
| Windows 宿主上的 `dsh web` | ❌ **未验** | — |
| 原生 Linux 上的 `dsh web` | ❌ **未验** | — |

证据位置（本机，不随包发布）：`scratch/web-0211/`（两份 snapshot 原文、两张 PNG、账本核对脚本）。

## 怎么读这张表

- 标 ✅ 的端，本轮改动在**该宿主进程里**真跑过，且证据是可重算的读数（账本字节数 / 条数 / 页面原文），不是「看着对」。
- 标 ❌ 的端**没有任何结论**——既不表示不支持，也不表示支持。要验就在那一端按同一套判据再跑一遍。
- 版本升级时只更新「本轮实测」列与行；不要因为「代码是同一份」就把未验的端改成已验。
