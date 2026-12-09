# WSL web 真机复验 A（t87 · attempt 4）—— 层3 的根因查实 + terminal 干净命中

> **结论：④ repeat 仍未证，但根因这次查实到「两个可定位的口径差」，不是环境问题、不是模型不配合、也不是 t101 指纹修复没生效。**
> **③ terminal 本轮拿到了「干净会话」的真机命中**（新会话、标记核对过、逐条审计原文）。
> **⑥ 30 分钟去重**（attempt 3 已实证）、**①⑤⑦** 沿用前轮已证读数；**②** 环境缺失未证。
>
> ★ 只测 web，**没碰桌面 / 主工作树 / profile**，**没改任何源码**。

---

## 一、环境读数（开跑前现读）

| 项 | 读数 |
|---|---|
| 实例 | `dsh web --port 5601 --no-open`，**pid 43900，起于 12-09 08:53:52**（晚于最新源码 `src/activity.js` 08:48 / `src/detect-runtime.js` 08:50 ✅ ⇒ **t101 的稳定指纹修复在跑**） |
| token（现读） | `B5-1qsZEkQmCMn99g0WonBzo9sSwfU6PvlXrYP2mP_4` |
| **profile 软链解析后的 inode** | `37999121858125192` **== 工作树**，**≠ 主工作树** `7881299348255537` ✅ |
| dist | `node src/client.js` → 921632 字节（源哈希 `8094d0748b1bab3a`），`check-client-build` exit 0 ✅ |
| **检测模式** | `sentinel/config.json` = `{"mode":"active"}`（mtime 12-08 23:31:05，**全程未变**） |

---

## 二、③ terminal：**干净会话里的真机命中**（本轮新证据）

- 新会话 `session-0244599f-c5c0-463c-a004-de198de8c8c4`（**点了「新建会话」+ 核对 messages 目录新增 + 首条消息含我的标记 `t87d4-terminal-标记`** ✅ ⇒ 没有串会话）。
- 账本原文：`declare 首次声明目标契约` → `accept 里程碑 1 已完成（1 条证据全过）：命令：node --version｜验收员通过：证据命令即原文命令，退出码 0 且输出 v24.15.0，直接满足。`
- 审计原文（**turn2 起就是终态**）：
  ```
  turn1 idle verdict=not-idle  layer=0 action=continue | 不是空转
  turn2 idle verdict=terminal  layer=2 action=continue | 不是空转｜命中第 2 层
  turn3 idle verdict=terminal  layer=2 action=continue | 不是空转｜命中第 2 层
  ```
- ⇒ **验收通过后下一回合判 terminal/层2 成立**（t84 的 F1 修复在真机上成立），且**终态文案里没有「空转」二字**。

> 补充：attempt 3 我**故意留了一条未完成的验收** ⇒ 层2 按口径**不该**命中、实测也没命中（turn3–6 全是 `not-idle/layer=0`）⇒ 两个方向都自洽。

---

## 三、④ repeat：**场景真的发生了，但被两个口径挡住**（本轮核心发现）

### 3.1 场景确实发生了
新会话 `session-1c959a38-96d0-4197-9f3d-8333baa56c3a`：模型**真的连续调了 4 次 bash**，4 次的 arguments 逐字相同（会话日志原文）：
```
call1 args={"description":"重复验证","command":"node -e \"process.exit(9)\""}
call2 args={"command":"node -e \"process.exit(9)\"","description":"重复验证"}
call3 args={"command":"node -e \"process.exit(9)\"","description":"重复验证"}
call4 args={"command":"node -e \"process.exit(9)\"","description":"重复验证"}
```
（call1 的键序不同但内容相同 ⇒ **args 指纹会不一样** —— 这是下面第一条根因的一部分。）

### 3.2 根因一：老的「原地打转」强制打断在第 4 次就停了那一轮
会话日志里第 4 次调用的返回原文是：
> `Error: 【轮次控制 · 已拦截这一步】原因：同一动作连续 3 次没有新输出 … ★ 请注意：**这一轮已经停了**`

对应源码：`src/stuck.js:96`（`loop: { enabled: true, max: 3 }`）、`src/interrupt.js:27`（`DEFAULT_LOOP_MAX = 3`）、`src/index.js:9369`（`tools/pre-execute` 里判 loop 并拦下）。
⇒ **真机上「同一动作重复 4 次」根本跑不满 4 次**：第 4 次被老闸拦下，**那一轮直接结束** ⇒ 新检测器压根没机会拿到 4 次相同动作。

### 3.3 根因二：宿主把「命令退出码非 0」报成 `isError: false` ⇒ 报错签名为空
会话日志里前 3 次调用的返回原文是：
> `{"content":[{"type":"text","text":"(no output)\n[exit code: 9]"}],"isError":false}`

而采集层 `src/activity.js:384-386` 的 `isErrorResult` **只认 `isError === true`** ⇒ `applyToolResult` 里 `failed = false` ⇒ `entry.ok = true`、`entry.errorSignature = ''` ⇒ **层3-②「同一动作→同一报错 3 次」这条判据在真机上永远凑不齐**（它要的是「报错」，而真机上没有报错签名）。

### 3.4 离线探针把两条根因各自隔离（`probe-layer3-offline.mjs`）
| 场景 | 判定 |
|---|---|
| A 宿主 `isError=false` × 3 次（**真机口径**） | `not-idle` / layer 0 ❌ |
| B 宿主 `isError=true` × 3 次 | **`idle` / layer 3** ✅（证据：同一动作→同一报错反复 3 次） |
| C `isError=true` × 4 次 | `idle` / layer 3 ✅（两条判据都中） |
| D `isError=false` × 4 次 | `idle` / layer 3 ✅（**同一动作→同一观察 4 次** —— 说明 t101 的稳定指纹修复**已经生效**，观察那一侧是通的） |

⇒ **结论**：层3 在真机上打不中，需要**同时**满足两件事：
1. 动作要**逐字相同**（args 指纹按 JSON 字符串算 ⇒ **键序不同就不算同一次动作**；真机模型第 1 次把 `description` 写在前面、后 3 次写在后面 ⇒ 4 次里前 1 次天然是「另一个动作」）；
2. 失败要**被认成失败**（`isError=true`）⇒ 需要采集层也按「退出码非 0 算失败」来判（老打断层 `interruptResultIsError` 就是这么判的，`src/index.js:14667-14689`；采集层 `isErrorResult` 只认 `isError===true`，两把尺不一样）；
3. 而且要**跑满 4 次** ⇒ 真机上老闸在第 4 次就停了那一轮（除非调大/关掉老闸的 loop.max）。

### 3.5 附带查明：老闸打断的那一轮，新检测器**确实补记了**（t84 F3 在真机上生效）
`session-1c959a38` 的 turn1（被老闸打断的那轮）直到**下一回合开始前**才补记，审计原文：
```
turn1 message verdict=handled action=none | 已处理 2 条；这一轮被用户打断（宿主没发回合结束事件），在下一回合开始前补记
turn1 idle    verdict=not-idle layer=0 action=continue | 不是空转
```
⇒ 打断补记链路是通的；但那一轮**层3 仍未命中**（原因见 3.2–3.4）。

### 3.6 建议（交队长开修复单，**我没改代码**）
- **① 采集层与老打断层用同一把「失败」尺**：`activity.js` 的 `isErrorResult` 改成也看「命令退出码非 0」（照抄 `interruptResultIsError` 的口径）⇒ 层3-② 才可能在真机命中。
- **② args 指纹要按「键序无关」算**（现在 `safeArgsText` = `JSON.stringify(args)` ⇒ 键序不同 ⇒ 指纹不同）⇒ 真机上「同一个动作」会因模型写法抖动被判成两个动作。
- **③ 老闸与新层的阈值关系要拍板**：老闸 `loop.max=3`（第 4 次就停）与新层「4 次」（层3-①）**在真机上互斥** —— 只要老闸开着，新层的层3-① 就永远凑不齐。两条路选一：① 新层阈值低于老闸（3）；② 老闸命中时**不停止那一轮**、只提醒（老闸本来就是「提醒 + 停轮」，与总纲 §8.4「先提示 2 次」冲突）。

---

## 四、其余场景（本轮沿用前轮已证读数）

| # | 场景 | 判定 | 证据出处 |
|---|---|---|---|
| ① | 声明目标后审计开始写 | ✅ 已证 | attempt 3：`session-458d1770` 每回合两行，`mode=active` |
| ② | waiting | ❌ 未证（环境缺失） | web profile 的 `dsh-agent-teams` 软链指向不存在的目录 ⇒ 没有派活类工具；运行层 `pendingTasks` 恒 null；审计里没有 waiting 行（不伪造） |
| ⑤ | 正常回一句无未处理提醒 | ✅ 已证 | attempt 3：turn4 `handled/action=none`；7 份 snapshot 里无【未处理的消息】 |
| ⑥ | 30 分钟去重 | ✅ 已证 | attempt 3：同句 16 分钟前提醒过、这一轮**没有再提醒**（`seen.json` 只有一条指纹 `m-1ynfjao-49`） |
| ⑦ | 页面无错误条 | ✅ 已证 | 本轮 + attempt 3 共 10 份 snapshot，5 个错误措辞命中 **0** 处 |

---

## 五、痕迹与取证

| 痕迹 | 位置 | 读数 |
|---|---|---|
| 检测审计 | `…/sentinel/audit.jsonl` | terminal 会话 6 行（3 回合 × 2 行）、repeat 会话 4 行；十字段齐全 |
| 消息状态 | `…/sentinel/messages/*.jsonl` | 6 行 / 6 行（received→handled；被打断那条带「被用户打断…补记」） |
| 去重表 | `…/sentinel/seen.json` | 1 条指纹 |
| 老账本（只读） | `…/ledger/*.jsonl` | terminal 会话 16 行、repeat 会话 6 行；**只读不写** |

本目录已留：`audit-terminal-会话.jsonl`、`messages-terminal-会话.jsonl`、`ledger-terminal-会话.jsonl`、`audit-repeat被老闸拦-会话.jsonl`、`messages-repeat被老闸拦-会话.jsonl`、`ledger-repeat被老闸拦-会话.jsonl`、10 份 `snapshot-*.txt`、10 张 `shot-*.png`、脚本 4 份（`round-t87d2-repeat-same.mjs` / `round-t87d3-backfill.mjs` / `round-t87d4-terminal.mjs` / `probe-layer3-offline.mjs` / `probe-session-log.mjs`）。

---

## 六、局限（如实写）

1. 只测了 web（dsh 0.2.2-rc.2 ≠ 桌面 0.2.2-rc.5 ⇒ 读数不代表桌面端）。
2. 本轮共 3 个会话、9 个回合；terminal 会话与 repeat 会话**都核对过是新增会话**（没有串会话）。
3. **④ 的场景在真机上被老闸截断** ⇒ 我用「会话日志原文 + 离线探针」把两条根因定位到具体源码行（不是靠推测）。
4. 老账本只读；新状态只落 `storages/dsh-goal-contract/sentinel/` ✅ 与总纲「状态隔离」一致。
5. 本轮**没有改任何源码**；实例我**没有重启**（用的是队长/t98 那一版，本轮只跑了回放脚本与探针）。
