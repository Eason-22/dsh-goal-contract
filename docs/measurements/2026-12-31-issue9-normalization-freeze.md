# Issue #9 两处归一化二次回溯修复实测记录（2026-12-31）

> **0.5.10 发版定稿补记（2026-12-31 20:10–20:15，Asia/Shanghai）**：下文主体记录的是修复代码初版（当时版本仍为 0.5.9、工作树未提交）的实测；代码于 `679db3c` 提交，随后在 `fe2ed16` 完成 0.5.10 版本号、CHANGELOG、Release 文案、README 版本行与测试期望更新。最终 0.5.10 树的复验读数如下：
>
> - **被测版本**：`dsh-goal-contract@0.5.10`（`package.json`、`src/index.js` 的 `PLUGIN_VERSION`、`README.md`「当前版本：0.5.10」、`README.en.md`「Current version: 0.5.10」四处一致）；代码提交 `679db3c` + 发版收尾 `fe2ed16`。
> - **自动化最终复跑（Windows 本地，Node v24.22.1）**：`env -u PWD node test/support/dsh-test-sandbox/bin/dsh-sandbox.mjs run --owner dsh-goal-contract --task release-0510-win2 -- npm test`，退出码 0，`tests 3534 / pass 3532 / fail 0 / cancelled 0 / skipped 2 / todo 0`，`duration_ms 106732.4439`；`npm run build:client` 退出码 0，`dist/client.js` 源哈希 `fa24270bc234ff08`。首次版本号改动后 `test/host-0-4-compat.test.mjs` 的版本期望仍写 `0.5.9` 导致 1 条失败，已把期望更新为 `0.5.10` 并复跑 4/4 通过，再跑全量全绿。
> - **WSL2 Ubuntu-22.04 托管 Web 最终复验（0.5.10 主检出代码，全新会话）**：新会话 `session-8b88a12b-0418-4a81-ae14-882d3d34ae7c` 对同一 1,590,948 字符无空白 token 夹具执行 `grep PROBE_MATCH`：`tool/call` seq18 `1798719138419` → `tool/result` seq19 `1798719138682`（**263ms**、2057 字符、`isError=false`）→ `turn/end` seq24 `1798719141377`（`completed`），`tool/call → turn/end` 共 **2958ms**；页面命中 `paragraph "done"` 与「已完成，用时 5 秒」。HTTP 探活 30 个采样全部 `401`、0 超时，探针活动期间最大 `0.0349s`（首个冷启动采样 1.2306s，未发生 CURL_FAIL）。Web 插件详情页显示 `v0.5.10`、`当前版本：0.5.10`、`共 1 个 · 1 运行中`、`代码来源 link:/mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract`。证据：`C:/Users/Administrator/.dsh-scratch/work/release-0510/` 下 `web-session-summary.txt`、`web-http-monitor.log`、`web-after-probe.txt`、`web-after-probe.png`、`web-plugin-detail.txt`、`web-plugin-detail.png`。
> - **Windows 桌面宿主插件详情页（0.5.10）**：真实窗口标题 `DeepSeek Harness`；插件详情页读到 `v0.5.10`、`当前版本 0.5.10`、`共 1 个`、`dsh-goal-contract / 运行中`、`代码来源 link:C:\Users\Administrator\Documents\deepseek-harness\default-workspace\plugins\dsh-goal-contract`。证据：`C:/Users/Administrator/.dsh-scratch/work/release-0510/desktop-plugin-detail.txt`（17788 字节无障碍树）与 `desktop-plugin-detail-fullscreen.png`（167385 字节；窗口截图报 `WINDOW_CHANGED`，按 skill 降级为全屏截图）。限制：桌面端只验插件详情页版本与运行态，业务行为真机复验在托管 Web 完成。
> - **清理**：测试后已停止 WSL Web 实例与 supervisor、删除 `/home/fg/test/freeze-probe.txt`、关闭 ego 浏览器空间；WSL web profile 软链恢复指向主检出（`/mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract`）。主检出已本地快进到 `fe2ed16` 供桌面详情页读取版本；桌面宿主未为本轮重启。
> - **上文旧状态说明**：下文「版本 0.5.9 / 未提交 / 未发版 / 6 个文件」等描述是初版记录的当时状态；最终发版树为 0.5.10。两处修复代码与主体实测读数仍然有效，发版定稿的差异见本节与 `docs/platform-matrix.md` 0.5.10 节。

## 日期

- 实测与复验日期：**2026-12-31**（Asia/Shanghai）。
- 文档整理日期：2026-12-31（t10 集成整理；只汇总已有实测与原始日志，不新增或修改代码）。

## 版本

- 被测插件版本：`dsh-goal-contract` **0.5.9**（`package.json` 版本未改，仍为 0.5.9；本次不发版）。
- 源码基线 commit：`9bfcfb3b9ad78e96cc144615754bc797196f62ab`（`Release 0.5.9: stop-wait, pending-question persistence and milestone reminder rework`）。
- 被测修复版：上述 commit 之上的**未提交工作树**，分支 `dsh-a4e68b19-5518`，工作树路径 `C:\Users\Administrator\Documents\deepseek-harness\default-workspace\plugins\dsh-goal-contract\.agents\worktrees\dsh-a4e68b19-5518`。
- 改动范围（6 个文件，均未提交）：`CHANGELOG.md`、`src/idle-v2.js`、`src/interrupt.js`、`test/index.js`、`test/interrupt.test.mjs`，以及新增未跟踪的 `test/idle-volatile-normalize.test.mjs`。`CHANGELOG.md` 顶部为 **Unreleased（#9）** 条目。
- 未修改 `package.json` / `package-lock` / `dist/` / 版本号 / README。

## 环境

### 1. Windows 本地自动化（t7、t9）

- 宿主机：Windows；工作树位于插件主检出的 `.agents/worktrees/dsh-a4e68b19-5518`。
- Node：**v24.22.1**；npm：**12.2.1**（`node -v` / `npm -v` 实读）。
- 测试启动方式：仓库内 vendored 的 `test/support/dsh-test-sandbox/bin/dsh-sandbox.mjs run --owner dsh-goal-contract --task t7 -- <命令>`（t7）；t9 为只读抽检，直接 `env -u PWD node --test ...` / `env -u PWD node --test test/`。
- Shell 注意：在 MSYS bash 下必须 `env -u PWD`。否则 `PWD=/c/...` 会让无关的 `test/tools.test.mjs`「没有团队时 taskReadiness 为空 no-team」误报 `degraded`；该失败在 HEAD 基线同样可复现，属环境相关既有问题。

### 2. WSL 托管 Web 真机（t8）

- 宿主机：Windows 上的 **WSL2 Ubuntu-22.04**（内核 `6.6.114.1-microsoft-standard-WSL2`）；WSL 内 Node **v24.15.0**。
- 被测实例：WSL 托管 Web **`dsh web --port 5601 --no-open`**（由 `start-web-test.sh` 经 `supervise-web.sh` 拉起），profile `/home/fg/.dsh/profiles/web`。
- 插件加载方式：**web profile 内软链到被测工作树**：
  - 修复轮：`/home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract -> /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-a4e68b19-5518`。
  - 宿主侧加载实证：在 `/home/fg/.dsh/profiles/web` 执行 `node --input-type=module -e "console.log(import.meta.resolve('dsh-goal-contract'))"` 输出 `file:///mnt/c/.../worktrees/dsh-a4e68b19-5518/src/index.js`；切回旧码对照轮同一命令输出 main repo 的 `src/index.js`。
  - 修复轮实例：pid **538546**，bootId `a538b7a5-1e69-4da4-a671-bfc4374d053f`，port 5601；access token 脱敏为 `qQZ0…CTbm0`（现读自 `/home/fg/.dsh/storages/dsh-autorestart/access.json`）。
  - 旧码对照轮实例：软链切回 main repo 后重启，pid **538152**。
  - 修复轮本次 boot 的宿主日志中 `goal-contract` 报错 0 条。
- 清理后状态（t10 于 19:34 只读复核）：软链已恢复指向 main repo；`5601` 无监听；`/home/fg/test/freeze-probe.txt` 不存在。

### 3. 被测输入夹具（t8）

- `/home/fg/test/freeze-probe.txt`：`"PROBE_MATCH " + 1,590,948 × 'a' + " tail\n"`，共 **1,590,966 字节**（python 写入实测）。
- 该夹具对应 Issue #9 报告的超长无空白 token 场景：最长 token 为 1,590,948 个 `a`，不含 `temp`；Web 会话对它执行 `grep PROBE_MATCH`。

## 测什么（逐条判据）

### A. 自动化回归（t7）

1. **定向回归 6 组全绿**：`idle-volatile-normalize`（新增）、`sentinel-idle-v2`、`sentinel-activity`、`round-control-fail-fix`、`interrupt`（更新）、`injection-v4-soft-core`，每组的 `tests/pass/fail/skipped` 必须为 `tests=pass`、`fail=0`、`skipped=0`。
2. **全量回归通过**：`npm test` 退出码 0，`tests 3534 / pass 3532 / fail 0 / cancelled 0 / skipped 2 / todo 0`，输出无 `✖` / `not ok`；2 条 skip 为既有环境项（见「限制」）。
3. **范围核对**：`git status --porcelain` + `git diff HEAD --name-only` + `git ls-files --others --exclude-standard` 去重后恰好 6 个文件，均在授权清单内；无 `package.json` / `package-lock` / `dist/` / 版本号改动。
4. **测试有效性**（t4 审查旁证）：把旧正则放进与新增耗时用例相同的隔离子进程与超时设置，必须失败（证明「旧实现会红」，不是只靠新实现碰巧通过）。

### B. 关键功能抽检（t9，只读）

1. **8 个代表性套件单跑全绿**：`goal-lifecycle` 6/6、`milestone-contract` 15/15、`note-tool` 7/7、`sentinel-idle-v2` 28/28、`sentinel-activity` 25/25、`round-control-fail-fix` 14/14、`interrupt` 21/21、`injection-v4-soft-core` 24/24（各自 `fail=0`、`skip=0`）；8 套合并一次跑 **140/140 pass**。覆盖目标契约、里程碑、备忘/待决、空转哨兵、活动采集、轮次控制与注入软提醒。
2. **全量抽检**：`env -u PWD node --test test/` 退出码 0，`tests 3534 / pass 3532 / fail 0 / skipped 2 / todo 0`。
3. **静态复核**：`src/` 内 `VOLATILE_TIMING_RE` 与旧 `[Tt]emp` 正则均 **0 命中**。
4. **线性探针**：1M 字符、10 种对抗形状分别喂给 `idleV2ResultFingerprint`、`activity.stableResultFingerprint`、`stableErrorSignature`、`interrupt tracker.record`，全部 **≤56ms**，无二次回溯。

### C. WSL 托管 Web 真机复验（t8）

1. **环境真实性**：记录 WSL 版本、Web 进程 pid、现读 token（脱敏）、web profile 软链指向修复工作树，以及宿主模块解析结果。
2. **原触发点不再卡死**：在 Web 新会话发消息让模型对夹具执行 `grep PROBE_MATCH`。判据：
   - 会话日志出现完整 `tool/call → tool/result → assistant/message "done" → turn/end completed`；
   - 记录 `tool/call → tool/result` 延迟；
   - HTTP 探活（每 2s 一次 `curl --max-time 6 http://127.0.0.1:5601/`）持续返回 **401**、无超时；
   - 宿主进程不持续高 CPU。
3. **反向对照（因果证明）**：同一实例软链切回旧代码并重启，同一夹具、同一 `grep` 场景必须复现卡死：HTTP 探活连续 `http=000` / `CURL_FAIL`、CPU 持续升高、会话日志停在 `tool/call` 无 `tool/result`、`SIGTERM` 无效需 `SIGKILL`。
4. **Web 基础冒烟**：新会话能正常对话并完成普通工具调用（`bash` 执行 `echo SMOKE2_PROBE_OK`，页面出现 `SMOKE2_PROBE_OK`）；「目标契约」页签可打开且节点正常，无插件激活错误。
5. **隔离与清理**：仅在临时测试环境操作；结束前恢复原软链、停止测试 Web 实例/supervisor、删除夹具、结束浏览器测试空间；仓库源码零改动、桌面会话未触碰。

### D. 语义等价与直接探针（审查/实现自测旁证，t2 / t4 / t5 / t8）

- **输出语义不漂移**：旧、新实现做差分 fuzz，必须 0 mismatch（覆盖大小写 `temp`/`Temp`/`TEMP`/`teMP`/`tEmp`/`TemP`、`/tmp/` 与 `/tmp`、Unicode 空白、时间戳/UUID/0x 地址、引号、数字→`#`、空白折叠、结果指纹 200 字符截断、完整报错签名不截断、`applyToolResult` 上层链路）。
- **耗时字段口径不变**：仅 `duration`/`elapsed`/`took` 相关字段名（ASCII 大小写不敏感、可带引号、`:`/`=` 两侧允许空白）的数值替换为 `<num>`；普通数字（如「3 个文件 → 4 个文件」）不被抹平；`isAsciiDigit`/`isAsciiWordChar`/`isRegexWhitespace` 对 BMP 全码点 0..0xFFFF 与 `/\d/`、`/\w/`、`/\s/` 判定等价。
- **旧码耗时基线**：旧正则/旧函数在超长无空白 token 上必须呈现二次增长或超时；新实现在同一规模下线性完成。

## 怎么跑

以下命令要么由对应验证人实际执行并记录在台账，要么是台账记载的原始操作步骤；路径按各自机器路径书写。

### 1. 定向测试（t7）

```bash
# 在 worktree 根目录；MSYS bash 下必须 env -u PWD
env -u PWD node test/support/dsh-test-sandbox/bin/dsh-sandbox.mjs run --owner dsh-goal-contract --task t7 -- \
  node --test test/idle-volatile-normalize.test.mjs
# 其余 5 组同法，只换文件：
#   test/sentinel-idle-v2.test.mjs
#   test/sentinel-activity.test.mjs
#   test/round-control-fail-fix.test.mjs
#   test/interrupt.test.mjs
#   test/injection-v4-soft-core.test.mjs
```

### 2. 全量回归（t7）

```bash
env -u PWD node test/support/dsh-test-sandbox/bin/dsh-sandbox.mjs run --owner dsh-goal-contract --task t7 -- npm test
```

### 3. 关键功能抽检（t9）

```bash
# 8 个套件先单跑、再合并一次；均 env -u PWD
env -u PWD node --test test/goal-lifecycle.test.mjs test/milestone-contract.test.mjs \
  test/note-tool.test.mjs test/sentinel-idle-v2.test.mjs test/sentinel-activity.test.mjs \
  test/round-control-fail-fix.test.mjs test/interrupt.test.mjs test/injection-v4-soft-core.test.mjs

# 全量
env -u PWD node --test test/

# 静态复核（0 命中才算过）
grep -rnE 'VOLATILE_TIMING_RE|\[Tt\]emp' src
```

- 线性探针（1M 字符 × 10 种对抗形状）由 verifier-3 用临时脚本在只读前提下执行，未写入仓库。

### 4. WSL 托管 Web 真机（t8）

```bash
# ① 核对 profile 软链与宿主实际解析（修复轮应指向 worktree）
wsl -d Ubuntu-22.04 -- ls -ld /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract
wsl -d Ubuntu-22.04 -- readlink -f /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract
# 在 WSL 内：
cd /home/fg/.dsh/profiles/web && node --input-type=module -e "console.log(import.meta.resolve('dsh-goal-contract'))"

# ② 启动临时测试实例（约 35s 后 127.0.0.1:5601 LISTENING）
bash /home/fg/start-web-test.sh

# ③ 写夹具
python3 -c "open('/home/fg/test/freeze-probe.txt','wb').write(b'PROBE_MATCH ' + b'a'*1590948 + b' tail\n')"

# ④ 监控探活 + CPU（每 2s：curl -w '%{http_code} %{time_total}' --max-time 6 http://127.0.0.1:5601/
#    + ps pcpu + /proc/<pid>/stat）；脚本在 WSL 证据目录 monitor.sh
bash /home/fg/.dsh-scratch/work/t8-verify/monitor.sh <pid> <dur> <log>

# ⑤ 浏览器操作（ego-browser 驱动真实 Web 页面，脚本在 Windows 证据目录）
#    修复轮 A: round-11.mjs / round-12.mjs；修复轮 B: round-12.mjs；旧码对照与冒烟见 round-*.mjs
ego-browser nodejs -e "await import('file:///C:/Users/Administrator/.dsh-scratch/work/t8-verify/2026-12-31/round-12.mjs')"

# ⑥ 读会话原始事件链
zstd -dc <session>/session.v4.jsonl.zstd

# ⑦ 直接对新旧实现做夹具级探针（不经过页面）
node /c/Users/Administrator/.dsh-scratch/work/t8-verify/2026-12-31/control.mjs new   # 以及 old

# ⑧ 旧码反向对照：软链切回 main repo → 重启同端口实例 → 重复 ③–⑥
# ⑨ 清理：恢复原软链 + 停实例/supervisor + 删夹具；ego 空间 finish({keep:[]})
bash /home/fg/.dsh-scratch/work/t8-verify/cleanup.sh
```

### 5. 旧实现基线探针（t4 / t5 / t2）

- t4：从 `git show 9bfcfb3:src/idle-v2.js`（HEAD 真实旧实现）抽出旧模块，与新实现分别对同一批随机/对抗样本计时与差分；旧正则以 `n=50k/200k/1M` 无空白 token 计时，新实现对 1M token 整函数计时。
- t5：对新旧 `VOLATILE_TIMING_RE` / `normalizeVolatileTimings` 在 `100k/300k/1M/2M` 无空白 token 上计时；差分 fuzz 以固定随机种子生成短文本与关键词注入样本，逐字比较输出。
- t8：`control.mjs new|old` 对真实 1,590,966 字节夹具直接调用 `idleV2ResultFingerprint`，旧实现设 60s 超时、新实现计时。

## 原始读数

> 口径说明：以下读数逐项来自团队任务台账（t2、t4、t5、t7、t8、t9）与 t8 原始监控日志；t10 只做了文档集成与只读复核（核对 t8 `monitor-fix-run.log` 的 90 行 401 与最大值 0.032379s、首尾 stat 差值、当前软链/端口/夹具状态），没有重新跑一轮整测试，也不改写任何原始读数。

### 一、基线（修复前）原始读数

| 探针 | 旧实现原始读数 | 出处 |
| --- | --- | --- |
| idle-v2 旧正则 `/[^\s]*[Tt]emp[^\s]*/g`，无空白 token 长度 n | n=50k → **1212ms**；n=200k → **19250ms**；n=1M → **503858ms**（每翻倍约 4 倍，O(n²)） | t4 |
| 新实现整函数同一 1M token 对照 | **1ms**（旧 503858ms） | t4 |
| 真实夹具直接调用 `idleV2ResultFingerprint`（1,590,966 字节） | 旧实现 **60s 超时，exit 124**；新实现 **61ms** | t8 |
| interrupt 旧 `VOLATILE_TIMING_RE`，无空白 token 长度 n | n=100k → **3.76s**；n=300k → **34s**（二次增长；1M 折算约 376s，折算值非实测） | t5 |
| interrupt 旧管线 1M 无空白 token 探针（2000ms 超时） | 旧实现 **ETIMEDOUT（2000ms 超时）**；新实现 **291ms** | t2 |
| interrupt 新 `normalizeVolatileTimings` 线性性对照 | 1M → **49.8ms**；2M → **90.6ms**（规模翻倍耗时约翻倍） | t5 |
| 旧正则放入新增隔离子进程用例同款设置（20s 超时） | `status=null / signal=SIGTERM / error=ETIMEDOUT`（用例会红） | t4 |
| 旧 interrupt 放入新增隔离子进程用例同款设置（5000ms 超时） | 1M 无空白 token 远超 5000ms 超时（用例会红） | t5 |
| 旧码 Web 反向对照（main repo，pid 538152，同一夹具同一 `grep`） | HTTP 自 `1798716520` 起连续 `http=000`、单次 **6.0s** `CURL_FAIL`（6.001008s…6.001735s 共 10 次，随后 1.677s 及连接拒绝）；CPU `26.1% → 32.9% → 38.6% → 43.3% → 47.4% → 50.9% → 54.1% → 56.8% → 59.2%` 单调上升；会话日志停在 `seq36 tool/call`、无 `tool/result`；`SIGTERM` 无法处理，只能 `SIGKILL` | t8 |

旧码 Web 对照原始监控行（`/home/fg/.dsh-scratch/work/t8-verify/monitor-old-run.log`）：

```text
1798716518.442693075 http=401 0.005117 cpu=19.8 stat=1200 210
1798716520.462535384 http=000 6.001008CURL_FAIL cpu=26.1 stat=1851 216
1798716528.475260080 http=000 6.001127CURL_FAIL cpu=32.9 stat=2650 216
1798716536.488239662 http=000 6.000952CURL_FAIL cpu=38.6 stat=3452 216
...
1798716584.572798519 http=000 6.001735CURL_FAIL cpu=59.2 stat=8260 216
```

语义等价旁证（审查/实现自测原始读数，均 0 mismatch）：

- t4：两轮差分 fuzz 共 **40 万组**随机样本（对测试内 oracle 20 万组 + 直接对 git HEAD 真实旧 `src/idle-v2.js` 20 万组）→ `fp 0 mismatch / sig 0 mismatch`；整函数 8 类 1M 对抗输入（纯 a/纯数字/hex+dash/0x/斜杠/空格/词/日期）全部 ≤58ms；`/\/tmp\/[^\s]*/` 在 n=1e4…1.6e5 恒 0ms（线性，非回溯源）。
- t2：差分 fuzz **254,280 例**与旧正则输出逐字一致。
- t5：差分 fuzz **200k 随机 + 300k 关键词注入（含 3,146 例真正触发替换）+ 83k 结构化组合 + 26 形状用例**，旧新输出全部一致；辅助函数对 BMP 全码点 `0..0xFFFF` 与 `/\d/`、`/\w/`、`/\s/` 等价。

### 二、修复后原始读数

#### 1. t7 定向回归（6 组，全部 fail 0 / skipped 0）

| 套件 | tests | pass | fail | skipped | duration_ms |
| --- | --- | --- | --- | --- | --- |
| `idle-volatile-normalize`（新增） | 13 | 13 | 0 | 0 | 1272.23 |
| `sentinel-idle-v2` | 28 | 28 | 0 | 0 | 95.82 |
| `sentinel-activity` | 25 | 25 | 0 | 0 | 105.73 |
| `round-control-fail-fix` | 14 | 14 | 0 | 0 | 255.36 |
| `interrupt`（更新） | 21 | 21 | 0 | 0 | 425.61 |
| `injection-v4-soft-core` | 24 | 24 | 0 | 0 | 303.76 |

- `idle-volatile-normalize` 中 5 条 1M 字符无空白 token 的隔离子进程用例实测 **179–308ms**/条（t7）；t1 自测为约 0.16–0.27s/条。

#### 2. t7 全量 `npm test`

```text
退出码 0；沙箱 run-summary: exitCode=0 / signal=null / cleanup.ok=true
tests 3534 / pass 3532 / fail 0 / cancelled 0 / skipped 2 / todo 0 / duration_ms 114219.20
输出中 '^✖|^not ok' 计数 = 0
```

- 2 条 skip 均为既有环境型：①「P2 中文调研样本离线回测」——临时调研样本不可用；②「真实 Cordis 里能挂载本插件」——本机找不到 `@deepseek-ai/cordis`。
- 改动范围核对：`git status --porcelain` + `git diff HEAD --name-only` + `git ls-files --others --exclude-standard` 合并去重后恰好 6 个文件：`CHANGELOG.md`、`src/idle-v2.js`、`src/interrupt.js`、`test/idle-volatile-normalize.test.mjs`（新增未跟踪）、`test/index.js`、`test/interrupt.test.mjs`；`package.json` 在 HEAD 与工作树均为 `0.5.9`，过滤 `package.json|dist|version` 命中 `NONE`；测试跑完再查 `git status` 与跑前一致。

#### 3. t9 关键功能抽检

| 套件 | tests | pass | fail | skipped |
| --- | --- | --- | --- | --- |
| `goal-lifecycle` | 6 | 6 | 0 | 0 |
| `milestone-contract` | 15 | 15 | 0 | 0 |
| `note-tool` | 7 | 7 | 0 | 0 |
| `sentinel-idle-v2` | 28 | 28 | 0 | 0 |
| `sentinel-activity` | 25 | 25 | 0 | 0 |
| `round-control-fail-fix` | 14 | 14 | 0 | 0 |
| `interrupt` | 21 | 21 | 0 | 0 |
| `injection-v4-soft-core` | 24 | 24 | 0 | 0 |
| **8 套合并** | **140** | **140** | **0** | **0** |

```text
全量 env -u PWD node --test test/：exit 0
tests 3534 / pass 3532 / fail 0 / skipped 2 / todo 0 / duration_ms 114433
静态：src 内 VOLATILE_TIMING_RE 命中 0；旧 [Tt]emp 正则命中 0
线性探针（1M 字符 × 10 种对抗形状）：idleV2ResultFingerprint / activity.stableResultFingerprint /
  stableErrorSignature / interrupt tracker.record 全部 ≤56ms
```

- 2 条 skip 与 t7 同项：`goal-ask-followup` 调研样本不可用、`smoke` 真实 Cordis 挂载缺 `cordis` 包。

#### 4. t8 WSL 托管 Web 真机（修复轮）

**修复轮 A**（session `session-9a5c9c03-a415-424e-b89a-628b873f8cc6`，实例 pid 538546）：

```text
seq17 assistant/tool-call
seq18 tool/call  { pattern=PROBE_MATCH, path=/home/fg/test/freeze-probe.txt }
seq19 tool/result（文本 2057 字符，含 "Found 1 match … (line truncated)"）
seq22 assistant/message "done"
seq24 turn/end {"kind":"completed"}
tool/call → tool/result 延迟 262ms
```

**修复轮 B**（重启后的全新实例，session `session-ce8520f8-b5f5-404e-a671-bfc4374d053f`）：

```text
seq18 tool/call → seq19 tool/result(len=2057) → seq22 assistant "done" → seq24 turn/end completed
tool/call → tool/result 延迟 237ms
页面 snapshot：paragraph "done"、按钮 "已完成，用时 8 秒"
```

**HTTP 探活与 CPU（修复轮 A，180s 窗口，每 2s 一次）**：

```text
首行: 1798715987.190721813 http=401 0.002195 cpu=11.1 stat=1784 385
末行: 1798716166.511647538 http=401 0.001409 cpu=8.6 stat=2676 573
共 90 个采样：http=401 计 90，CURL_FAIL 计 0，0 次超时
time_total 最大值: 0.032379s（四舍五入 0.0324s）
CPU: utime+stime 增量 (2676+573)-(1784+385)=1080 ticks，窗口 179.32s，平均约 6.0%
```

- 修复轮 B（重启后）同样完成上述链路（237ms）；t8 报告记录其探活期间全部 401、无超时。

**直接夹具探针**：新实现 `idleV2ResultFingerprint(1,590,966 字节夹具)` **61ms** 完成；旧实现同夹具 60s 超时 exit 124。

**Web 基础冒烟**（新会话，修复实例 pid 538546）：

```text
seq18 tool/call {"command":"echo SMOKE2_PROBE_OK"}
seq21 tool/result(len=15)
seq26 turn/end completed
页面 snapshot：paragraph "SMOKE2_PROBE_OK"、"已完成，用时 4 秒"
```

- 「目标契约」页签（点击 `role:tab[name="目标契约"]` 后 snapshot）：出现「当前目标：还没有目标一句话」、「目标状态：进行中」、`h3 "目标里程碑详情"`、`h3 "未完结事项"`、「修订 0 次」；脚本检查 `cannot get required service`、`failed to import/激活失败` 均为 false。
- 插件自身留痕：`/home/fg/.dsh/storages/dsh-goal-contract/ledger/session-ce8520f8-….jsonl` 有本轮 `tools:["grep:5366cd67"]`、`tool:"grep"` 与 `ack-gate-armed` 记录，证明插件实际参与了本轮判定。

**旧码反向对照（同一实例软链切回 main repo 后重启，pid 538152）**：复现卡死——探活自 `1798716520` 起连续 `http=000` 6.0s `CURL_FAIL`（持续 9 次以上直到 `SIGKILL`），CPU 由 `26.1%` 单调升到 `59.2%`，会话日志停在 `seq36 tool/call`、无 `tool/result`，且 `SIGTERM` 杀不掉、只能 `SIGKILL`。

**隔离与清理读数**：

```text
软链恢复：readlink 指回 main repo（与原备份 /home/fg/.dsh-link-backup.txt 一致，备份已删）
实例停止：pgrep 'port 5601' 无结果；pgrep 'supervise-web' 无结果；ss -ltn 中 5601 未监听
夹具删除：ls /home/fg/test/freeze-probe.txt → No such file or directory
浏览器：finish({keep:[]}) 返回 {closedSpace:true, closedManagedLabels:['p1'], preservedUnmanagedCount:0}；
        之后仅剩用户自己的 0::user
仓库：worktree 与主仓 git status 均无本次验证新增改动；桌面会话未触碰
```

## 结论

**通过（pass）。**

1. **两处二次回溯已被消除**：`idle-v2` 临时路径正则从 O(n²)（1M token 503858ms）改为单趟线性（1M 整函数 1ms；真实 1,590,966 字节夹具 61ms）；`interrupt` 耗时字段正则从 O(n²)（300k token 34s，1M 探针 2000ms 超时）改为线性（1M 49.8ms、2M 90.6ms，新管线 291ms）。
2. **语义未漂移**：idle-v2 40 万组差分 0 mismatch；interrupt 差分 fuzz 全 0 mismatch、BMP 全码点等价；结果指纹 200 字符截断、完整报错签名、普通数字不被抹平、轮次控制「结果变了算进展」均保持原口径。
3. **自动化回归全绿**：t7 定向 6 组全过，全量 `tests 3534 / pass 3532 / fail 0 / skipped 2`（114.2s）；t9 关键 8 套 `140/140`，全量同口径（114.4s），静态 0 命中、线性探针全部 ≤56ms。
4. **真机复验闭环**：修复版在 WSL 托管 Web 上对 1,590,948 字符单行夹具执行 `grep`，`tool/call → tool/result` 237–262ms、`turn/end completed`、最终回复 `done`，HTTP 探活 90/90 返回 401、最大 0.0324s、0 超时、CPU 平均约 6.0%；旧码反向对照立即复现 `http=000` 6.0s `CURL_FAIL`、CPU 升至 59.2%、日志停在 `tool/call`。因果明确，且 Web 冒烟（`echo SMOKE2_PROBE_OK`、目标契约页签）正常。
5. **范围干净**：仅 6 个文件的工作树改动，无版本号/构建产物/依赖改动；清理后环境与仓库恢复原状，无远端推送/评论/合并。

## 证据文件

- **t8 原始证据（未入库）**：
  - Windows：`C:/Users/Administrator/.dsh-scratch/work/t8-verify/2026-12-31/`，含脚本 `round-01.mjs`…`round-15.mjs`、`control.mjs`、`cleanup.sh`、`stop-all.sh`、`stop-instance.sh`，以及截图：
    - `shot-fix-probe-done.png`（修复轮 B 页面显示 `done`）
    - `shot-smoke2-conversation.png`（`SMOKE2_PROBE_OK` 冒烟）
    - `shot-goal-contract-tab-final.png`（目标契约页签）
    - 过程截图 `shot-smoke-conversation.png`、`shot-goal-contract-tab.png`
  - WSL：`/home/fg/.dsh-scratch/work/t8-verify/`，含 `monitor-fix-run.log`（90 行全 401，最大 0.032379s）、`monitor-fix-run2.log`、`monitor-old-run.log`（旧码 6.0s `CURL_FAIL` 与 CPU 升至 59.2%）、`monitor.sh`、`stop-instance.sh`、`stop-all.sh`、`cleanup.sh`。
- **t7 / t9（及 t1/t2/t4/t5）任务报告与结构化验收证据（未入库）**：团队台账 `plugins/dsh-goal-contract/.agent-teams/issue9-normalization-fix/team.json`（只读；本工作树位于该插件主检出的 `.agents/worktrees/dsh-a4e68b19-5518`）。
- **源码差异**：工作树内 `git diff -- src/idle-v2.js src/interrupt.js test/index.js test/interrupt.test.mjs CHANGELOG.md` 与未跟踪文件 `test/idle-volatile-normalize.test.mjs`（未提交；无新增 commit）。
- **本记录**：`docs/measurements/2026-12-31-issue9-normalization-freeze.md`（本文件，提交前为未跟踪新文件）。

## 限制

1. **后续风险（不在本次范围，建议单开 Issue）**：`src/idle-v2.js` 的 `idleV2ReadingTokens` 中「带扩展名的文件路径」正则 `/[\w\-./\\:]+\.(?:js|mjs|json|...)\b/g` 仍是 O(n²)——审查 t4 实测 160k → 12s、320k → 48s、640k → 194s；抽检 t9 实测 320k 字符约 50s；1M 级别足以再次卡死事件循环，症状与 Issue #9 同类。它不在已确认的两处修复范围内，且当前生产链路不可达（`detect-runtime` 的 `buildIdleV2Rounds` 喂的是指纹 token，不是原文），但应单开 Issue 跟踪，不夹带进本次修复。
2. **MSYS 环境陷阱**：在 MSYS bash 下若保留 `PWD=/c/...`，无关的 `tools.test` taskReadiness 用例会误报 `degraded`（t5 已在 HEAD 基线复现同样失败）；必须 `env -u PWD`。因此全量数字只在该条件下成立，不代表 Windows 原生 shell 不加处理时的表现。
3. **2 条 skip 是环境既有项**，不是本次修复失败，也不是本次新增覆盖：调研样本不可用与缺少 `@deepseek-ai/cordis`。
4. **Web 探活 401 的含义**：`GET http://127.0.0.1:5601/` 未带 token 时预期返回 401；它只用于证明事件循环仍能及时响应 HTTP（无超时），页面是否正常另由浏览器 snapshot / 截图验证。运行期 HTTP 读数以修复轮 A 的 90 个采样为准；修复轮 B 的报告记录其运行期探活同样全部 401、无超时。
5. **宿主 grep 截断**：宿主 `grep` 自身把单行预览截断为 2057 字符；卡死发生在插件对**原始长结果**做归一化的路径上，已由 t8 的同夹具直接探针（旧 60s 超时 / 新 61ms）独立复现，不依赖宿主预览长度。
6. **旧码 SIGTERM 无效是硬阻塞现象**：旧码对照轮事件循环被同步正则占满，`SIGTERM` 无法被处理、只能 `SIGKILL`；这说明卡死不是「慢一点」，而是宿主事件循环被堵死。
7. **覆盖边界**：真机只在 WSL Ubuntu-22.04 的托管 Web 实例验证（Node v24.15.0）；本地自动化在 Windows Node v24.22.1 上跑；本轮未做 Windows 桌面客户端真机 UI 复验、未测 npm 安装包形态（工作树为源码软链加载）、未测其它操作系统/Node 版本。两处修复只消除这两条归一化的二次回溯，不主张任意正则或任意输入的整体耗时问题都已解决。
8. **状态边界**：被测修复是工作树未提交改动，版本仍 0.5.9；发版、推送、PR 合并、Issue 评论均未执行。本记录随改动提交后，上述临时证据路径（`.dsh-scratch`、团队台账）仍不入库。
9. **整理方式**：t10 是集成整理，未重新执行 t7/t8/t9 的整轮测试；读数逐项对照台账原文与 t8 原始日志，且只读复核了清理后的软链、5601 端口、夹具与当前 `git status`。

## 最终交付摘要（供队长收尾）

### 1. 修改文件清单（工作树 6 个文件，均未提交）

| 文件 | 状态与读数 | 改动说明 |
| --- | --- | --- |
| `CHANGELOG.md` | 修改 `+12 / -0` | 顶部新增 `## Unreleased — 修复工具结果处理链路两处归一化正则的二次回溯（#9）` 中英文条目：只把含 `temp`/`Temp` 的 `[^\s]*[Tt]emp[^\s]*` 写为二次回溯源并注明 `/\/tmp\/[^\s]*/` 保持原样；interrupt 侧写明删除 `VOLATILE_TIMING_RE`、新增 `normalizeVolatileTimings`；列出新增/更新回归测试与用户可见影响。不改版本号。 |
| `src/idle-v2.js` | 修改 `+6 / -1` | `idleV2NormalizeVolatile` 中 `s = s.replace(/[^\s]*[Tt]emp[^\s]*/g, '<tmp>')` 改为 `s = s.replace(/\S+/g, (token) => (token.includes('temp') || token.includes('Temp') ? '<tmp>' : token))`：单趟 O(n) token 扫描，整 token 含 `temp` 或 `Temp` 即替换为 `<tmp>`，大小写口径不变。`/\/tmp\/[^\s]*/g`、数字/时间/UUID/地址规则、空白折叠与结果/报错签名口径均未动。 |
| `src/interrupt.js` | 修改 `+99 / -2` | 删除回溯正则常量 `VOLATILE_TIMING_RE`；新增 ASCII 判定辅助（`isAsciiDigit`、`isAsciiWordChar`、`isRegexWhitespace`、`containsTimingKeyword`）与单趟扫描函数 `normalizeVolatileTimings`（按 `[\w]` 词段扫描，匹配 `duration`/`elapsed`/`took` 相关键名 + 可选引号 + 空白 + `:`/`=` + 空白 + ASCII 数字，只替换数字为 `<num>`）；`record` 的 `resultKey` 改为 `normalizeVolatileTimings(normalizeVolatile(resultText))`，轮次控制「参数+结果」指纹比较语义不变。 |
| `test/idle-volatile-normalize.test.mjs` | 新增（未跟踪，416 行；13 用例） | 覆盖实现守卫（旧可回溯正则不存在）、与旧实现逐字语义对照、大小写、Unicode 空白、独立 `/tmp/` 规则、200 字符结果指纹截断与完整报错签名、`stableResultFingerprint` / `stableErrorSignature` / `applyToolResult`；含 5 条 1,000,000 字符无空白 token 的隔离子进程耗时回归（20s 超时，实测 179–308ms/条）。 |
| `test/index.js` | 修改 `+3 / -0` | 登记 `import './idle-volatile-normalize.test.mjs';`（附 Issue #9 注释），确保垫片自检与 `npm test` 能跑到新用例。 |
| `test/interrupt.test.mjs` | 修改 `+98 / -0`（总 21 用例） | 新增耗时字段语义边界用例（应归一化 / 不应归一化两组）与隔离子进程 1M 无空白 token 回归（`readonly=false/true` 均验证，超时 5000ms）；普通数字不被抹平、「结果变了算进展」保持。 |

- 未修改：`package.json`、`package-lock.json`、`dist/`、`README.md`、`README.en.md`、版本号（仍 `0.5.9`）。
- 两个方向均已过审：t4（idle-v2 实现与测试）verdict=pass；t5（interrupt 实现与测试）verdict=pass；t12（CHANGELOG）verdict=pass；t7/t8/t9 验证通过。

### 2. 两处修复说明

1. **idle-v2 临时路径归一化（`src/idle-v2.js` 的 `idleV2NormalizeVolatile`）**
   - 根因：`/[^\s]*[Tt]emp[^\s]*/g` 在没有 `temp`/`Temp` 子串的超长无空白 token 上，会从每个起始位置反复试探再回溯（O(n²)），堵死宿主事件循环。
   - 修法：改为 `/\S+/g` 单趟 token 扫描；一个 token 含 `temp` 或 `Temp` 就整 token 换 `<tmp>`（`TEMP`/`teMP` 等不命中，口径不变）。同函数中字面量前缀 `/\/tmp\/[^\s]*/g` 本身线性、不是回溯源，保持原样未动。
   - 影响：仅消除回溯；时间/UUID/地址/临时路径/数字→`#`、空白折叠、200 字符结果指纹、完整报错签名、`applyToolResult` 链路行为不变。
2. **interrupt 耗时字段归一化（`src/interrupt.js`）**
   - 根因：`VOLATILE_TIMING_RE`（`[\w]*…[\w]*` 结构）在超长无空白 token 上二次回溯，拖慢 `record` 的结果指纹计算（`resultKey`）。
   - 修法：删除 `VOLATILE_TIMING_RE`；新增线性扫描 `normalizeVolatileTimings`，按 `[\w]` 词段从左到右单趟处理，仅把 `duration`/`elapsed`/`took` 相关字段值里的 ASCII 数字换为 `<num>`，键名/引号/大小写/空白/分隔符原样保留；`record` 的 `resultKey` 调用 `normalizeVolatileTimings(normalizeVolatile(resultText))`。
   - 影响：只消除回溯；普通数字（如「3 个文件 → 4 个文件」）不被抹平，「参数+结果」结果指纹比较语义不变：结果变了仍算有进展，仅耗时数值变化不算新进展。

### 3. PR #10 采纳来源说明

> 以下 PR/Issue 元数据为 2026-12-31 只读查询 GitHub API（`Eason-22/dsh-goal-contract`）所得；本任务及本团队**未执行**任何远端推送、评论、合并或 cherry-pick 操作。

- **Issue #9**（作者 `taoji89`，2026-12-31T09:17:27Z 创建，状态 **open**，评论 0）：标题《[Bug] 工具结果含超长无空白 token 时 idle-v2 归一化正则灾难性回溯，卡死宿主事件循环》。报告了 0.5.8/0.5.9 的 `src/idle-v2.js:175` 旧正则二次回溯、5.73 MB source map 单行 / 1,590,948 字符最长 token 的卡死复现，并给出按 token 线性扫描的建议 `s.replace(/\S+/g, token => (/[Tt]emp/.test(token) ? '<tmp>' : token))` 与 13 组样本 0 差异的本地验证。
- **PR #10**（作者 `sunxiuguo`，2026-12-31T09:39:17Z 创建，状态 **open / merged=false**，head 分支 `fix/linear-temp-normalization-9` @ `1f96bee871aaae24511059e880535befdb3f35c7`，base `master` @ `8f61b2b8075de741a3b080901b6b3b4fc13604a9`）：标题《fix: 避免超长工具结果临时路径归一化卡住宿主》，正文写 `Closes #9.`，感谢 `@taoji89` 的定位和修复思路。改动 4 个文件 `+71 / -1`：`src/idle-v2.js`（+1/-1，线性 token 扫描）、`test/idle-volatile-normalize.test.mjs`（新增 59 行）、`test/index.js`（+1）、`CHANGELOG.md`（+10）。
- **采纳关系**：
  - 方向和问题定位与 Issue #9 的建议、PR #10 的 idle-v2 临时路径线性化一致：本仓 `src/idle-v2.js` 同样改为 `\S+` 单趟 token 扫描，并保留大小写、Unicode 空白、独立 `/tmp/` 规则、200 字符结果指纹与完整错误签名口径。
  - 本工作树由 t1/t2 在本仓**独立实现**（未直接采用 PR #10 的提交内容或 cherry-pick）；t1 实现带本仓中文注释与实现守卫测试；t2 额外修复了 PR #10 **未覆盖**的 `src/interrupt.js` 耗时字段归一化，并补了 `test/interrupt.test.mjs`、更多回归用例、双语文档与本次真机实测记录。
  - 因此 PR #10 仅是 **idle-v2 这一半修复的同类来源/先例**，不足以完整关闭 Issue #9：若维护者合并 PR #10，应视为**部分合并**并在 PR/Issue 留痕说明 interrupt 侧与完整验证另见本仓后续提交；不建议在完整修复（两处归一化）合并并发布前关闭 Issue #9。

### 4. Issue #9 保持打开的建议

- **建议：Issue #9 保持 open，直到两处归一化修复（idle-v2 + interrupt）完整代码、回归测试、CHANGELOG 与实测记录合并进 master 并随版本发布后再关闭。**
- 当前仅 PR #10 覆盖 idle-v2 临时路径一半；interrupt 耗时字段归一化的二次回溯仍未在上游 PR 中体现。可在 Issue #9 下留痕（待用户/队长授权后执行）：说明本仓已完成两处修复与真机复验，PR #10 只覆盖一半，完整修复合并前不关闭；同时提示 `idleV2ReadingTokens` 文件路径正则的 O(n²) 残留风险另开 Issue 跟踪。
- 本轮未执行：`git push`、PR 评论/审查、PR 合并、Issue 关闭、npm 发布、版本号变更。以上均需用户明确点头后由队长按发布流程处理。
