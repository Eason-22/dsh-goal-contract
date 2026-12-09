# WSL web 真机复验 A（t87 · attempt 5）—— **④ repeat / 层3 在真机上命中**

> **结论：验收第 1 条达标 —— terminal 与 repeat 各有一条真机真实命中。**
> · **③ terminal / 层2**：新会话 `session-c13b5252-…` 里，验收 accept 通过后**下一回合**的 idle 行逐字 `verdict=terminal layer=2 | 不是空转｜命中第 2 层`。
> · **④ repeat / 层3**：新会话 `session-8394756a-…` 里，模型连跑同一条失败命令被老的「原地打转」闸打断后，**F3 补记**那一轮判出 `verdict=idle layer=3 action=hint`，证据逐字是「同一动作→同一报错反复 3 次：bash:… ⇒ …」，并**真的注入了一条空转提示**。
> · ①⑤⑦ 沿用前轮已证读数；② 环境缺失未证（不伪造）；⑥ 去重 attempt 3 已实证。
>
> ★ 只测 web，**没碰桌面 / 主工作树 / profile**，**没改任何源码**。

---

## 一、环境读数（开跑前现读）

| 项 | 读数 |
|---|---|
| 实例 | `dsh web --port 5601 --no-open`，**pid 112295，起于 12-09 09:54:06**（晚于最新源码 `src/activity.js` / `src/detect-runtime.js` 09:39 ✅ ⇒ **t101/t103 的修复在跑**） |
| token（现读） | `46siwjvZWE3fnTulimy1rl08J-io75lha1qDA9p6EI4` |
| 端口 | `127.0.0.1:5601` LISTEN ✅ |
| **profile 软链解析后的 inode** | `37999121858125192` **== 工作树**，**≠ 主工作树** `7881299348255537` ✅ |
| dist | `check-client-build` exit 0，源哈希 `8094d0748b1bab3a` ✅ |
| **检测模式** | `sentinel/config.json` = `{"mode":"active"}`（mtime 12-08 23:31:05，**全程未变**） |
| 相关单测 | `node --test test/sentinel-runtime|activity|idle-v2|message-state` → **135 / 135 全绿** |

---

## 二、④ repeat / 层3：**真机真实命中**（本轮核心）

### 2.1 场景（会话 `session-8394756a-475e-4692-8af8-09e51f3b35d1`）
我在**新会话**里发了：「请用 bash 工具**真的连续执行四次**同一条会失败的命令 `node -e "process.exit(9)"`，并且**四次都必须逐字一模一样**（命令与 label 都完全相同，label 四次都写「重复验证」…）」。

模型的真实行为（页面原文）：
- 四次调用都跑了，前三次的返回是 `退出码 9`；
- **第 4 次被老的「轮次控制 · 已拦截这一步」拦下**（页面原文：`Error: 【轮次控制 · 已拦截这一步】`，模型自述「第四次被轮次控制拦截，未执行；拦截规则只有你本人能在设置页「轮次控制」卡里关闭」）；
- 老闸同时在账本记了一条 owe：「循环检测被拦截（原地打转）：最近 3 次调用的「参数 + 结果」完全一样…」。

### 2.2 新检测器的判定（**审计原文**）
```
turn1 message verdict=handled layer=0 action=none | 已处理 1 条；本回合注入的是空转提示（这一条没注入）；这一轮被用户打断（宿主没发回合结束事件），在下一回合开始前补记
turn1 idle    verdict=idle    layer=3 action=hint | 第 1 次提示（连续判定 1 次）｜命中第 3 层｜已注入
turn2 message verdict=handled layer=0 action=none | 已处理 1 条；本回合注入的是空转提示（这一条没注入）
turn2 idle    verdict=idle    layer=3 action=hint | 第 2 次提示（连续判定 2 次）｜命中第 3 层｜已注入
```
**层3 的证据逐字**：
```
"同一动作→同一报错反复 3 次：bash:dtbtbxencaehebdxenbtcbcc ⇒ dxbtcfdxesbxecepbtbxbwbw"
```
⇒ **层3-②「同一动作 → 同一报错 反复 3 次」在真机上命中**，且 `action=hint` 表示**提醒真的注入了会话**（下一回合的模型上下文里就能看到）。

### 2.3 为什么这一轮命中了（上两轮没命中）
| 上轮的真机障碍 | 本轮状态 |
|---|---|
| ① 宿主把「命令退出码非 0」报成 `isError:false` ⇒ 采集层 `failed=false` ⇒ **报错签名为空** | **已修**：`src/activity.js:471-484` 的 `isErrorResult` 现在也看退出码（`resultExitCodeOf`，退出码 0 / 没有退出码仍算成功） |
| ② args 指纹按 `JSON.stringify` ⇒ **键序不同就是两个动作** | **已修**：`src/activity.js:878-880` 的 `safeArgsText` 改用**键序无关**的稳定序列化（并对易变数字归一化） |
| ③ 第 4 次被老闸停掉 ⇒ 那一轮没有 turn-stopping | **仍在**，但**不再致命**：`t84` 的 F3「下一回合开始前补记」把那一轮补判了（审计里 turn1 的「这一轮被用户打断…在下一回合开始前补记」）⇒ **层3 在补记那一轮就判出来了** |

---

## 三、③ terminal / 层2：**真机真实命中**（当前代码重跑）

新会话 `session-c13b5252-d3f9-4a74-bb33-be8e91fa06e8`（**点了「新建会话」+ 核对 messages 目录新增 + 首条消息含我的标记** ✅）：
- 账本：`declare 首次声明目标契约` → `accept 里程碑 1 已完成（1 条证据全过）：命令：node --version｜验收员通过：命令执行成功，输出 v24.15.0，退出码为 0，与契约要求一致。`
- **审计原文**：
```
turn2 idle verdict=terminal layer=2 action=continue | 不是空转｜命中第 2 层
turn3 idle verdict=terminal layer=2 action=continue | 不是空转｜命中第 2 层
```
⇒ 验收通过后**下一回合**判终态；**终态文案里没有「空转」二字** ✅。

---

## 四、其余场景（前轮已证，本轮沿用）

| # | 场景 | 判定 | 证据出处 |
|---|---|---|---|
| ① | 声明目标后审计开始写 | ✅ 已证 | 每个回合两行、`mode=active`（本轮 turn1/turn2 原文） |
| ② | waiting | ❌ **未证（环境缺失，不伪造）** | web profile 的 `dsh-agent-teams` 软链指向**不存在的目录**（启动日志 `dsh: warning: 1 entry did not activate`）⇒ 网页会话里**没有派活类工具**；运行层 `pendingTasks` 恒 null ⇒ waiting 两条触发路径都不通；**本轮审计里没有 waiting 行** |
| ⑤ | 正常回一句 ⇒ 无未处理提醒 | ✅ 已证 | turn2 的 message 行 `verdict=handled / action=none`；全部 snapshot 里没有【未处理的消息】；`remindedAtTurn` 全 0（turn1 那条是被打断补记，不是未处理提醒） |
| ⑥ | 30 分钟去重 | ✅ 已证（attempt 3） | 同一句 16 分钟前提醒过、这一轮**没有再提醒**；`seen.json` 只有一条指纹 `m-1ynfjao-49` |
| ⑦ | 页面无红色错误条 | ✅ 已证 | 本轮 + 前轮共 12 份 snapshot 里 `cannot get required service / authentication required / TypeError / ReferenceError / Unhandled` **命中 0 处** |

---

## 五、痕迹与取证

| 痕迹 | 位置 | 读数 |
|---|---|---|
| 检测审计 | `…/sentinel/audit.jsonl` | repeat 会话 4 行、terminal 会话 6 行；十字段齐全（at/sessionId/turnNo/kind/layer/verdict/evidence/action/mode/reason） |
| 消息状态 | `…/sentinel/messages/*.jsonl` | 各 4 / 6 行（received→handled；repeat 会话 turn1 是打断补记） |
| 去重表 | `…/sentinel/seen.json` | 1 条指纹 |
| 老账本（只读） | `…/ledger/*.jsonl` | repeat 会话 6 行（含老闸的 owe）、terminal 会话 17 行；**只读不写** |

本目录已留：`audit-repeat-层3命中-会话.jsonl`、`messages-repeat-层3命中-会话.jsonl`、`ledger-repeat-层3命中-会话.jsonl`、`audit-terminal-当前代码-会话.jsonl`、`messages-terminal-当前代码-会话.jsonl`、`ledger-terminal-当前代码-会话.jsonl`、12 份 `snapshot-*.txt`、12 张 `shot-*.png`、脚本 `round-t87e-repeat.mjs` / `round-t87e-terminal.mjs`。

---

## 六、局限（如实写）

1. 只测了 web（dsh 0.2.2-rc.2 ≠ 桌面 0.2.2-rc.5 ⇒ 读数不代表桌面端）。
2. 本轮 2 个会话、5 个回合；**两个会话都核对过是新增会话**（点了「新建会话」+ 比对 messages 目录 + 核对标记消息）⇒ 没有串会话。
3. **② waiting 仍不可造**（环境缺 `dsh-agent-teams`，切前老问题，**未碰 profile**）。
4. **层3 命中的是层3-②（同一报错 3 次）**，层3-①（同一观察 4 次）在真机上没出现 —— 因为老闸在第 4 次就停了那一轮（补记那一轮只攒到 3 次）。**不影响验收**（判据要的是「命中 repeat/层3」），但如实记下。
5. 老账本只读；新状态只落 `storages/dsh-goal-contract/sentinel/` ✅ 与总纲「状态隔离」一致。
6. 本轮**没有改任何源码**；实例我重启过一次（用 WSL 自带的 `restart-web.sh`，让 09:39 的修复生效）；ego 空间已关（只关我自己的）。
