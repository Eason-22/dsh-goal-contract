# 2026-12-06 · 托管 web 端面板实时更新 + 待答提问入口（不刷新页面就变）

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

> 本记录覆盖 task-100 的真机读数（轮次 01/02/03）与自动化侧读数。
> **原始读数一律贴原文**：DOM 快照逐行贴、事件计数贴 `t100-count.txt` 原文；
> 「看着没问题」这类说法不算读数。

## 日期
2026-12-06（实测当天；真机轮次跑在 2026-12-05 深夜 ～ 2026-12-06 凌晨，托管 web 实例与页面均未刷新过）

## 版本
- 插件版本：`package.json` version **`0.3.0`**（**尚未发布**）
- 源码：工作区本地副本，仓库 HEAD **`01984927577e8f83515459a58af5638b9358d28c`**（`fix: 面板投影缓存有界 + 投影盖回取数逐字段判空`）**加上 task-100 的未提交工作区改动**（`src/client.js` 等）；本次实测针对的就是这份工作区状态
- 被测的客户端产物：`dist/client.js`，**748761 字节**，md5 **`cd9d3f0e92be05cf508d798d9f944874`**
- 被测的源码：`src/client.js`，sha256 前 16 位 **`9257f7dea5a0924a`**（`sha256sum src/client.js | cut -c1-16` 读数）

## 环境
- 宿主：**WSL 托管 web 实例**（`dsh web --port 5601`，发行版 Ubuntu-22.04），访问入口 `http://127.0.0.1:5601/`
- OS：WSL Ubuntu-22.04（宿主侧 Windows）
- Node 版本：**v24.22.1**（`node -v`）
- 插件加载方式：**`link:` 指向工作区源码**（profile 侧 `dist/client.js` 与工作区 `dist/client.js` md5 一致）
- 被测会话：**新建会话**（每轮用新会话，避开「目标路由兜底」的排队重放）
- 浏览器自动化：ego-browser（Chromium）驱动真实页面，脚本落在 `.work/release-030/web/t100-r0*.mjs`
- **桌面版 DSH 未参与本次实测**（桌面版当时跑的是旧代码）

## 测什么（判据）
1. 面板开着**不刷新**，agent 真调 `goal_contract(amend)` 删一个里程碑 ⇒ 面板与输入框上方进度条的读数**一起变**（两处都从「0/4 点」变成「0/3 点」，里程碑从 4 条变 3 条）。
2. agent 真调 `goal_ask` 挂一个问题 ⇒ **不刷新**就出现提问入口按钮，文案是「查看待你回答的模型提问（还有 N 个）」。
3. 会话日志里按事件类型**精确匹配** `"type":"goal-contract/state"` ≥ 1 条。

## 怎么跑的
**① 拉起 / 体检托管 web 实例（幂等；不动用户桌面版 DSH：不同 profile / 端口 / 状态目录）**

```
bash .work/release-030/web/instance-up.sh      # 拉起 supervisor + dsh web --port 5601
bash .work/release-030/web/instance-check.sh   # 体检：进程 / 端口 / token / 插件版本 / 产物哈希
```

`instance-check.sh` 的第 5、6 段就是「profile 里是软链」与「宿主侧加载的 client 产物哈希 vs 工作区 dist」的核对。

**② 三轮真机探针（ego-browser 驱动真实页面；**全程不 reload**）**

```
node .work/release-030/web/t100-r01-setup.mjs        # 新建会话 → agent 真调 goal_lifecycle(declare) → 打开面板 → 打页面标记 → 读「改前」读数
node .work/release-030/web/t100-r02-amend-live.mjs   # 用例①：agent 真调 goal_contract(amend) 删一个里程碑 → 直接读两处读数（面板未重开、页面未刷新）
node .work/release-030/web/t100-r03-ask-live.mjs     # 用例②：agent 真调 goal_ask 挂一个问题 → 不刷新看提问入口
```

关键点（脚本注释里写着，也是判据的一部分）：
- `t100-r01-setup.mjs` 会先核实浏览器**真的拿到的是重建后的产物**（脚本里含新代码才有的注释），再新建会话；
- `t100-r02-amend-live.mjs` 头部：「★ 本轮**绝不** reload / 绝不点页签；页面标记必须还在」；
- `t100-r03-ask-live.mjs` 头部：「★ 本轮**绝不** reload」。

**③ 会话日志事件计数（用例③）**

用仓库里的 `decompressSessionLog` 解压该会话日志，只扫 `sessions/`、**排除** `~/.dsh/storages/**`，再按 `e.type === 'goal-contract/state'` **精确匹配**。输出落盘在 `.work/release-030/web/t100-count.txt`（原文见下）。

**④ 自动化侧（可随时复跑）**

```
node --test test/
node --test test/goal-cache-background.test.mjs
```

**⑤ 红-绿反证**：把 `src/client.js` 临时改回旧写法（收到过一次通知就吞掉后续通知的写法）⇒ 同文件三条 task-100 用例**全红**；还原后文件 **byte-identical**。

## 原始读数
### 用例 ①（面板不刷新 ⇒ 面板与进度条一起变）

**改前**（`.work/release-030/web/t100-snapshot-01-改前.txt` 原文摘录）：

```
              container "已完成 0 / 2 条验收条目"
...
                  text "已完成 0/2"
                  text "0/4 点"
...
              progressindicator "0/2 项 · 0/4 点"
              text "0/2 项 · 0/4 点"
...
                container "0/4 已完成"
```

改前的 4 条里程碑（同一份快照原文）：

```
                        checkbox "验收点：零参数通知也取快照" [ref=23, loc=css:input[aria-label="验收点：零参数通知也取快照"]]
                        text "零参数通知也取快照"
                        checkbox "验收点：同一引用不重复渲染" [ref=24, loc=css:input[aria-label="验收点：同一引用不重复渲染"]]
                        text "同一引用不重复渲染"
                        checkbox "验收点：换了引用必须交出去" [ref=25, loc=css:input[aria-label="验收点：换了引用必须交出去"]]
                        text "换了引用必须交出去"
                      checkbox "验收点：goal_ask 后入口出现" [ref=27, loc=css:input[aria-label="验收点：goal_ask 后入口出现"]]
                      text "goal_ask 后入口出现"
```

**改后（面板未重开、页面未刷新）**（`.work/release-030/web/t100-snapshot-02-删里程碑后.txt` 原文摘录）：

```
              container "已完成 0 / 2 条验收条目"
...
                  text "已完成 0/2"
                  text "0/3 点"
...
              progressindicator "0/2 项 · 0/3 点"
              text "0/2 项 · 0/3 点"
...
                container "0/3 已完成"
```

改后的 3 条里程碑（同一份快照原文，「换了引用必须交出去」已不在）：

```
                        checkbox "验收点：零参数通知也取快照" [ref=23, loc=css:input[aria-label="验收点：零参数通知也取快照"]]
                        text "零参数通知也取快照"
                        checkbox "验收点：同一引用不重复渲染" [ref=24, loc=css:input[aria-label="验收点：同一引用不重复渲染"]]
                        text "同一引用不重复渲染"
                      checkbox "验收点：goal_ask 后入口出现" [ref=27, loc=css:input[aria-label="验收点：goal_ask 后入口出现"]]
                      text "goal_ask 后入口出现"
```

⇒ 改前 进度条 `0/2 项 · 0/4 点`、面板 `0/4 点`、里程碑 **4** 条；
改后（面板未重开、页面未刷新）进度条 `0/2 项 · 0/3 点`、面板 `0/3 点`、里程碑 **3** 条。

**「没有刷新」的证据**：页面标记前后一致；`performance.getEntriesByType('navigation').length = 1`（导航条目始终只有 1 条 ⇒ 没有发生过整页导航/刷新）。

### 用例 ②（不刷新就出现提问入口）

**改前**：`pendingTogglePresent=false`。

**改后**（页面未刷新）：`pendingTogglePresent=true`，文案「查看待你回答的模型提问（还有 1 个）」、`data-count="1"`。

DOM 快照原文（`.work/release-030/web/t100-snapshot-03-待答入口.txt`）：

```
          button [ref=41, loc=role:button[name="查看待你回答的模型提问（还有 1 个）"]]
            text "查看待你回答的模型提问（还有 1 个）"
...
              progressindicator "0/2 项 · 0/3 点"
              text "0/2 项 · 0/3 点"
```

### 用例 ③（会话日志里精确匹配 `"type":"goal-contract/state"`）

`.work/release-030/web/t100-count.txt` **原文**（逐行贴）：

```
storages 目录（**已排除**，不参与计数）: \\wsl.localhost\Ubuntu-22.04\home\fg\.dsh\storages  存在: true
候选会话日志（按 mtime 倒序，前 5 个）:
   d7138452-489c-41f5-bdea-578b8ab6e76d 2026-12-05T16:55:35.663Z
   d2fd5496-d8b7-47a0-903c-d3187d738bc3 2026-12-05T16:38:17.324Z
   877780e4-f0ae-4e5f-8170-d4fce3d1836e 2026-12-05T15:54:36.461Z
   b2d10991-9370-4b88-ab29-b9e8289dc654 2026-12-05T15:08:02.722Z
   d3d8cf56-1291-499d-b1cd-3002ae147efa 2026-12-05T09:33:08.392Z
=== 会话 ===
sessionId = d7138452-489c-41f5-bdea-578b8ab6e76d
文件 = \\wsl.localhost\Ubuntu-22.04\home\fg\.dsh\sessions\--home-fg-test--\session-d7138452-489c-41f5-bdea-578b8ab6e76d\session.v4.jsonl.zstd
日志总行数 = 69 ；能解析成事件的对象数 = 69
=== 计数（按 type 精确匹配）===
"goal-contract/state" 精确匹配 = 2
含 "goal-contract" 的其它 type（逐个列出，证明没有混进来）= ["goal-contract/state","goal-contract/state"]
命中行 = [{"seq":24,"type":"goal-contract/state","dataKeys":["ok","sessionId","contract","revision","entries","debts","rounds","card","queue","waived","blocks","critic","stuck","nativeGoal","nativeSync","goalStatus","sources","align","goalChangePending","goalGateDebug","approvalPending","contractStale","execDoc"]},{"seq":43,"type":"goal-contract/state","dataKeys":["ok","sessionId","contract","revision","entries","debts","rounds","card","queue","waived","blocks","critic","stuck","nativeGoal","nativeSync","goalStatus","sources","align","goalChangePending","goalGateDebug","approvalPending","contractStale","execDoc"]}]
对照：会话里出现 "goal-contract/state" 字符串的次数 = 2
```

⇒ 精确匹配 = **2** 条（seq 24、43）≥ 1 条，判据达成。

### 自动化侧读数

- `node --test test/` → **`tests 2244 / pass 2244 / fail 0 / skipped 0`**
- `node --test test/goal-cache-background.test.mjs` 里的 **3 条 task-100 用例全绿**：
  - `★ task-100 ①：宿主推的是**零参数**通知 ⇒ 收到通知后仍会去取快照并把新视图交给回调`
  - `★ task-100 ②（回归）：回调**带了视图**时原样用上；**同一个引用**不重复渲染、**换了引用**照样交出去`
  - `★ task-100 ③：提问入口在收到**零参数**通知后出现（goal_ask 挂问题 ⇒ 不刷新页面就出现入口）`
- **红-绿反证**：把 `src/client.js` 临时改回旧写法 ⇒ 同文件 **`tests 13 / pass 10 / fail 3`**（三条全红）；还原后 **byte-identical**。

## 结论
- **用例① 通过**：面板开着不刷新时，删掉一个里程碑后，**输入框上方进度条与「目标追踪」面板一起变**（`0/2 项 · 0/4 点` → `0/2 项 · 0/3 点`；面板 `0/4 点` → `0/3 点`；里程碑 4 条 → 3 条），且 `performance.getEntriesByType('navigation').length = 1`、页面标记前后一致 ⇒ 这不是刷新出来的。
- **用例② 通过**：`goal_ask` 挂出问题后，**不刷新**就出现提问入口按钮，文案「查看待你回答的模型提问（还有 1 个）」、`data-count="1"`。
- **用例③ 通过**：该会话日志里按事件 type 精确匹配 `"goal-contract/state"` = **2** 条（seq 24、43），≥ 1 条。
- 自动化侧双证：`node --test test/` → `tests 2244 / pass 2244 / fail 0 / skipped 0`；task-100 的 3 条用例全绿，且**改回旧写法就 3 条全红**（红-绿反证成立）。

## 证据文件
- **探针脚本（未入版本库）**：`.work/release-030/web/t100-r01-setup.mjs`、`.work/release-030/web/t100-r02-amend-live.mjs`、`.work/release-030/web/t100-r03-ask-live.mjs`
- **可访问性快照原文（未入版本库）**：`.work/release-030/web/t100-snapshot-01-改前.txt`、`.work/release-030/web/t100-snapshot-02-删里程碑后.txt`、`.work/release-030/web/t100-snapshot-03-待答入口.txt`
- **截图（未入版本库）**：`.work/release-030/web/t100-shot-01-改前.png`、`.work/release-030/web/t100-shot-02-删里程碑后.png`、`.work/release-030/web/t100-shot-03-待答入口.png`
- **事件计数输出（未入版本库）**：`.work/release-030/web/t100-count.txt`
- **实例拉起 / 体检脚本（未入版本库）**：`.work/release-030/web/instance-up.sh`、`.work/release-030/web/instance-check.sh`
- ★ 上面这一整批 `.work/...` 都**未入版本库**（`.work/` 不在 git 跟踪范围内，不进 npm 包），只能在本机这个工作区里找到。
- **客户端产物（入库）**：`dist/client.js`（748761 字节，md5 `cd9d3f0e92be05cf508d798d9f944874`）；被测源码 `src/client.js`（sha256 前 16 位 `9257f7dea5a0924a`）
- **仓内自动化断言（入库）**：`test/goal-cache-background.test.mjs`（task-100 的 3 条用例）

## 限制
- **只覆盖托管 web 端**；桌面端未参与本次实测（桌面版当时跑的是旧代码）。
- **事件计数口径：按事件 type 精确匹配 + 排除 `~/.dsh/storages/**`。** ★ 之所以要写死这条口径，是因为**同一晚出现过两次假读数**：① 用坏的多帧解压只读到第一帧 ⇒ 假「**0 条**」；② 用字符串包含 ⇒ 把任务书正文算成事件 ⇒ 假「**311 条**」。**判据是精确匹配后的条数，不是子串出现次数。**
- **根因是宿主推送的是「零参数通知」（只说「变了，去取」），旧代码收到过一次后就把后续通知吞掉了** —— 这条也要写进记录，因为它解释了「为什么刷新一下就对、不刷新就不动」：刷新 ⇒ 组件重新挂载 ⇒ 重新取一次快照 ⇒ 数字对了；不刷新 ⇒ 旧代码不取 ⇒ 数字停在旧值。
- 探针轮次 02/03 的 JSON 字段值（`pendingTogglePresent` / `data-count` / `navEntries` / 页面标记 / 里程碑条数）当时**打印在会话里、没有落盘**；落盘的是上面列出的快照原文、截图与 `t100-count.txt`。
- 会话日志还在长；本记录的计数 = **被测那一份会话**（`sessionId = d7138452-489c-41f5-bdea-578b8ab6e76d`）在当时的读数，换一份会话数字会不同。
- 本记录只覆盖 task-100 这一轮修复涉及的三个判据；**没有覆盖**多标签页、并发会话、长时间挂起等场景。
