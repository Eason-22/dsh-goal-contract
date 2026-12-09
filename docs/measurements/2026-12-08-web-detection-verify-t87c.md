# WSL web 真机复验 A（t87 · attempt 3）—— 干净会话读数

> **结论：部分通过；验收第 1 条「terminal 与 repeat 各一条真机真实命中」只满足一半（terminal ✅ / repeat ❌），且 repeat 这条是「机制在真机上打不中」，不是环境问题、不是模型不配合 —— 根因已定位到代码。**
> **本轮拿到的硬证据**：⑥「30 分钟去重」在真机上再次命中（同一句在 16 分钟前被提醒过，这一轮同句**没有再提醒**，去重表沿用同一条指纹）；打断轮仍被补记进审计；①⑤⑦ 全过；② 环境不可造（如实未证）。
>
> ★ 只测 web，**没碰桌面 / 主工作树 / profile**，**没改任何源码**（只新增本目录取证文件与本报告）。

---

## 一、环境读数（开跑前现读）

| 项 | 读数 |
|---|---|
| 实例 | `dsh web --port 5601 --no-open`，**pid 7853，起于 12-09 08:23:40**（晚于最新源码 `src/tools.js` 12-09 08:21:19 ✅，即 t98 重启过的那一版） |
| token（现读，不复用） | `3fpD202xOaGNINM5pQIhVdqpfk8VPQtLtQoTzgFndUM`（bootId `667d13a8-…`） |
| 端口 | `127.0.0.1:5601` LISTEN ✅ |
| **profile 软链解析后的 inode** | `37999121858125192` **== 工作树**，**≠ 主工作树** `7881299348255537` ✅ |
| dist | `node src/client.js` → 921632 字节（源哈希 `8094d0748b1bab3a`），`check-client-build` exit 0 ✅ |
| **检测模式** | `sentinel/config.json` = `{"mode":"active"}`（mtime 12-08 23:31:05，**本轮全程未变**） |

---

## 二、场景逐条（证据全是插件自己写下的东西）

| # | 场景 | 判定 | 证据（原文） |
|---|---|---|---|
| ① | 声明目标后审计开始写 | ✅ 已证 | 新会话 `session-458d1770-…`（**本轮点了「新建会话」并核对过是新增的**）：turn1 起每回合两行，`{"turnNo":1,"kind":"message","verdict":"handled","action":"none","mode":"active","reason":"已处理 1 条"}` + 同行 idle 行 |
| ② | waiting | ❌ **未证（环境缺失，不伪造）** | web profile 的 `dsh-agent-teams` 软链指向**不存在的目录**（启动日志 `dsh: warning: 1 entry did not activate`）⇒ 网页会话里没有派活类工具；运行层 `pendingTasks` 恒 null ⇒ waiting 两条触发路径都不通。**本轮审计里没有 waiting 行** |
| ③ | accept 通过后下一回合 terminal/层2 | ✅ **已证（attempt 1）** | attempt 1 的 turn3–6 逐字 `"verdict":"terminal","layer":2`、reason「不是空转｜命中第 2 层」⇒ 终态文案无「空转」二字。**本轮**我故意留第二条未完成验收（层2 不该命中）⇒ turn3–6 的 idle 行确实都是 `not-idle/layer=0` ⇒ 与口径一致 |
| ④ | **同一用户轮内 4 次同一失败动作 ⇒ repeat/层3** | ❌ **未证（机制在真机打不中；根因见第五节）** | **场景这次真的发生了**：新会话 `session-8b7a7f2b-…` 里模型**真的调了 4 次 bash**，snapshot 原文有 4 个按钮「失败 运行命令 Run failing node command (1st/2nd/3rd/4th) 退出码 9」（截图 `shot-F-…png`）。但那一回合的 idle 判定是 `{"verdict":"not-idle","layer":0,"evidence":[],"reason":"不是空转"}` ⇒ **层3 没命中** |
| ⑤ | 正常回一句 ⇒ 无未处理提醒 | ✅ 已证 | turn4 `verdict=handled / action=none`；6 份 snapshot 里没有【未处理的消息】；`remindedAtTurn` 全 0（turn5 除外，见 ⑥） |
| ⑥ | **30 分钟去重** | ✅ **已证（本轮再次实证）** | 打断轮 turn5 的审计行：`{"turnNo":5,"kind":"message","verdict":"none","action":"none","reason":"本回合没有待处理的消息；这一轮被用户打断（宿主没发回合结束事件），在下一回合开始前补记"}`；消息状态 turn5 `remindedAtTurn=0` —— 因为**同一句（指纹 `m-1ynfjao-49`）在 16 分钟前（attempt 2 的 00:21:14）已经被提醒过并记进 `seen.json`**，这一轮同句（00:37:40）**没有再提醒** ⇒ **30 分钟去重在真机上生效**；`seen.json` 仍只有那一条指纹（`{"m-1ynfjao-49":1796775674058}`）⇒ 没有重复登记 |
| ⑦ | 页面无红色错误条 | ✅ 已证 | 7 份 snapshot 里 `cannot get required service / authentication required / TypeError / ReferenceError / Unhandled` **命中 0 处** |

---

## 三、模式读数（队长硬前提：每回合前后各读一次）

| 回合 | 发送前 | 发送后 |
|---|---|---|
| A 声明两条验收 | `active` / mtime 12-08 23:31:05 | 同上 |
| B 只完成第 1 条 | 同上 | 同上 |
| C 四次同一失败动作 | 同上 | 同上 |
| D 正常回一句 | 同上 | 同上 |
| E 打断一轮 | 同上 | 同上 |
| E2 同一句再发一次 | 同上 | 同上 |
| F 四次失败命令（新会话） | `active` / 同 mtime | 同上 |

⇒ **全程 active、config.json 一字没被改**。

---

## 四、痕迹可读性

| 痕迹 | 位置 | 读数 |
|---|---|---|
| 检测审计 | `…/sentinel/audit.jsonl` | 会话 `458d1770` 12 行（6 回合 × 2 行）、会话 `8b7a7f2b` 2 行；十字段齐全 |
| 消息状态 | `…/sentinel/messages/*.jsonl` | 会话 `458d1770` 11 行（received→handled；turn5 是打断补记）、会话 `8b7a7f2b` 2 行 |
| 去重表 | `…/sentinel/seen.json` | 1 条指纹 `m-1ynfjao-49` |
| 老账本（只读） | `…/ledger/*.jsonl` | 会话 `458d1770` 30+ 行（declare/accept/action/card/queue…）、会话 `8b7a7f2b` 4 行；**本轮只读不写** |

> 本目录已留：`audit-我这会话-审计.jsonl`、`messages-我这会话-消息状态.jsonl`、`ledger-我这会话-流水.jsonl`、`audit-F-repeat会话-审计.jsonl`、`messages-F-repeat会话-消息状态.jsonl`、`ledger-F-repeat会话-流水.jsonl`、7 份 `snapshot-*.txt`、7 张 `shot-*.png`、脚本 `round-t87c.mjs` / `round-t87d-repeat.mjs`。

---

## 五、★ ④ repeat 的根因（**这是实现口径问题，需要开修复单**）

场景真的发生了（模型 4 次 bash、退出码都是 9），采集层也把它拆成了**同一 userTurn 的 4 轮**（t84 的拆轮口径成立），但层3 两条判据都不成立：

- **层3-①「同一动作 → 同一观察 反复 4 次」**：运行层喂给判定内核的观察键是 `encodeFingerprintToken(tool.resultFingerprint)`（`src/detect-runtime.js:327`），而 `resultFingerprint` 是**采集层对结果原文的原始哈希**（`src/activity.js:665`）。失败命令的输出里带**运行期信息（耗时/临时路径/时间戳）** ⇒ 四次的哈希各不相同 ⇒ 「同一观察」凑不出 4 次。
- **层3-②「同一动作 → 同一报错 反复 3 次」**：`errorSignature` 同样是**原始文本哈希**（`src/activity.js:666`，`工具名\n报错原文`），同样带运行期信息 ⇒ 四次也各不相同。

⇒ **判定内核自己本来有「归一化指纹」**（`src/idle-v2.js:217 idleV2ResultFingerprint`：数字→`#`、时间→`<time>`、临时路径→`<tmp>`；`idle-v2.js:234 idleV2ErrorSignature`：取第一行报错 + 数字归一化），**但运行层喂进去的是「已经哈希过的字母 token」，归一化无从下手** ⇒ 这两个函数在真机链路上**根本没被用上**。

⇒ **建议（交队长，未改代码）**：让采集层在算指纹时**先做归一化再哈希**（把 `idleV2ResultFingerprint` 那套归一化下沉到 `activity.js`，或让 `activity.js` 额外算一个「稳定指纹」），运行层喂这个稳定指纹 ⇒ 「同一条失败命令跑 N 次」才可能命中层3。

> ★ 口径提醒：采集层**只留指纹、不落原文**是有意设计 ⇒ 修法应当是「**归一化后再哈希**」，不是把原文喂回判定内核。

---

## 六、局限与边界（如实写）

1. 只测了 web（dsh 0.2.2-rc.2 ≠ 桌面 0.2.2-rc.5 ⇒ 读数不代表桌面端）。
2. 本轮共 2 个会话、7 个回合（会话 `458d1770` 六回合 + 会话 `8b7a7f2b` 一回合）；**已确认是新增会话、没有再落进别人的会话**（attempt 2 的污染没有复现）。
3. ② waiting 因 `dsh-agent-teams` 缺失**不可造**（切前老问题，**未碰 profile**）。
4. 老账本只读；新状态只落 `storages/dsh-goal-contract/sentinel/`（audit.jsonl / messages/ / seen.json）✅ 与总纲「状态隔离」一致。
5. 本轮**没有改任何源码**；实例我没重启（用的是 t98 重启后的那一版）；ego 空间已关（只关我自己的）。
