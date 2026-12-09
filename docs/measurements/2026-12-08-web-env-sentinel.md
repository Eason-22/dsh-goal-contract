# 2026-12-08 · sentinel 重构：WSL 托管 web 实例切到本次工作树

> 任务单：t1（环境）。目标是把 WSL Ubuntu-22.04 上端口 5601 的托管 web 实例，从**主工作树**切到
> **本次工作树**（`.agents/worktrees/dsh-d8193892-092e`），重启并留下可核读数。
> 只动测试 profile；桌面客户端、桌面 profile、主工作树源码一律没碰。

## 0. 结论速览

| 项 | 切前 | 切后 |
|---|---|---|
| 软链目标 | `…/plugins/dsh-goal-contract`（主工作树） | `…/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e` |
| `dsh web` pid | 12743 | **51483**（6 秒间隔两次一致） |
| bootId | `c5b120fc-49c0-4395-ad92-79b3aa435e6e` | `048108ca-ff5b-4a74-a18a-3065ccfd8a50` |
| token（前 6 位） | `q3kutsi` | `cC25Sv` |
| 实例 dsh 版本 | 0.2.2-rc.2 | 0.2.2-rc.2（同一个实例，只换了插件指向） |

- ✅ 带 token 的 HTTP 请求返回 **303**（WSL 侧与 Windows 侧都试了）。
- ✅ ego-browser 打开 `http://127.0.0.1:5601/?token=<现读>`，snapshot 原文里**能看到「目标契约」页签**，
  点开后目标契约面板正常渲染。
- ✅ 插件服务端路由活着：`/api/dsh-goal-contract/debts` → 200、`/api/dsh-goal-contract/state?sessionId=…` → 200。
- ✅ 切后老账本**零写入**（`storages/dsh-goal-contract/` 下 15:52 之后无任何文件被改）。
- ⚠️ 桌面实例（pid 17600 / 端口 63817）**没有重启、没有改动**；桌面 profile 里插件软链仍指向主工作树。

---

## 1. 边界：动了什么、没动什么

**动了（只有这一处）**

```bash
ln -sfn /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e \
       /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract
```

即：测试 profile 里插件软链的**指向**。以及工作树内 `dist/client.js` 的重新构建产物。

**没动**

- `/home/fg/.dsh/profiles/web/package.json`（未读写）
- 未卸载/安装任何插件（`dsh plugin install` 一次没跑）
- 桌面 profile `C:/Users/Administrator/.dsh/profiles/desktop/`（只读查了一次软链指向）
- 桌面实例（只读查了一次 `runtime.json` 的版本号；没发请求、没重启）
- 主工作树源码 `C:/…/plugins/dsh-goal-contract/`（只读；本次唯一写入是它自己的 `dist/client.js`，
  而它是**构建产物**、与本次改动无关的既有文件）
- 老账本 `~/.dsh/storages/dsh-goal-contract/`（只读；实测见 §7）
- `--host` 参数、`dsh-autorestart` 配置：都没碰（实例仍是 loopback）

---

## 2. 切前读数（命令原文 + 输出）

```bash
wsl.exe -d Ubuntu-22.04 -- bash -lc 'ls -ld /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract;
  readlink -f /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract;
  pgrep -af "dsh web --port 560[1]";
  cat /home/fg/.dsh/storages/dsh-autorestart/access.json'
```

> 注：进程匹配一律用 `560[1]` 这个字符类写法。正则里的 `[1]` 只匹配字面量 `5601`，
> 而 shell 自己的命令行里写的是 `560[1]`，所以 pgrep/pkill **不会把自己杀掉**。
> （第一次试 `pgrep -f 'dsh web --port 5601'` 时确实多出一条 49915，那是 shell 自己。）

输出：

```
lrwxrwxrwx 1 fg fg 97 Nov 25 20:31 /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract -> /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
/mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
12743 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open
{
  "bootId": "c5b120fc-49c0-4395-ad92-79b3aa435e6e",
  "pid": 12743,
  "port": 5601,
  "url": "http://127.0.0.1:5601/?token=q3kutsiAH_e4W4fUp13LHZluBGOJ6EkfssMVmqs_j-M",
  "token": "q3kutsiAH_e4W4fUp13LHZluBGOJ6EkfssMVmqs_j-M",
  "at": 1796714403344
}
```

实例 dsh 版本（只读）：

```bash
wsl.exe -d Ubuntu-22.04 -- bash -lc "/home/fg/.npm-global/bin/dsh --version"
# 0.2.2-rc.2
```

---

## 3. 构建客户端产物（切之前先构建，避免重启后拿到旧 bundle）

```bash
wsl.exe -d Ubuntu-22.04 -- bash -lc "cd '<工作树>' && node src/client.js; echo \"client.js exit=\$?\"; node scripts/check-client-build.mjs; echo \"check-client-build exit=\$?\""
```

```
[dsh-goal-contract] 客户端产物已生成：<工作树>/dist/client.js（865258 字节，源哈希 45b141d4522b3f38）
client.js exit=0
[dsh-goal-contract] 客户端产物与源码同步（源哈希 45b141d4522b3f38）：<工作树>/dist/client.js
check-client-build exit=0
```

✅ 两条命令退出码都是 0。

---

## 4. 切软链

```bash
wsl.exe -d Ubuntu-22.04 -- bash -lc "ln -sfn /mnt/c/…/dsh-d8193892-092e /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract && readlink -f … && ls -ld …"
```

```
--- readlink -f ---
/mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e
--- ls -ld ---
lrwxrwxrwx 1 fg fg 133 Dec  8 15:52 /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract -> /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e
```

---

## 5. 重启实例

守护循环存在（`/home/fg/supervise-web.sh`，退出后 2 秒自动拉起），所以只 kill 进程、让守护自己拉：

```bash
wsl.exe -d Ubuntu-22.04 -- bash -lc "pkill -f 'dsh web --port 560[1]'; echo pkill-done; sleep 15;
  pgrep -af 'dsh web --port 560[1]'; cat /home/fg/.dsh/storages/dsh-autorestart/access.json;
  pgrep -f 'dsh web --port 560[1]'; sleep 6; pgrep -f 'dsh web --port 560[1]'"
```

```
pkill-done
--- pgrep -af ---
51483 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open
{
  "bootId": "048108ca-ff5b-4a74-a18a-3065ccfd8a50",
  "pid": 51483,
  "port": 5601,
  "url": "http://127.0.0.1:5601/?token=cC25SvstNOLTA5q4qSFIj-XOb8TvzU9L8LbdAXm12fk",
  "token": "cC25SvstNOLTA5q4qSFIj-XOb8TvzU9L8LbdAXm12fk",
  "at": 1796716351385
}
--- stability check (6s apart) ---
51483
51483
```

✅ 新 pid 51483，6 秒间隔两次一致（不是崩溃循环）。**没有**用到 `restart-web-full.sh`。

启动日志（`/home/fg/dsh-web-supervisor.log` 尾部）——插件在切软链之后重新加载过：

```
[supervisor] dsh web exited at 2026-12-08T15:52:17+08:00, relaunching in 2s
[dsh-goal-contract][PROJ-PROBE] event="register" outcome="resolved" … startedAt=1796716345451 …
[dsh-goal-contract][PROJ-PROBE] event="register-settled" registerPhase="settled" registerOutcome="resolved" … settledAt=1796716345486 …
dsh web: http://127.0.0.1:5601/?token=cC25SvstNOLTA5q4qSFIj-XOb8TvzU9L8LbdAXm12fk
```

✅ 日志里的 token 与 `access.json` 一致；`register-settled` 说明插件在这轮实例里成功注册。

---

## 6. web 端实测

### 6.1 HTTP（带 token）

```bash
# WSL 侧
curl -s -o /dev/null -w 'HTTP=%{http_code} redirect=%{redirect_url}\n' \
  'http://127.0.0.1:5601/?token=cC25SvstNOLTA5q4qSFIj-XOb8TvzU9L8LbdAXm12fk'
# → HTTP=303 redirect=http://127.0.0.1:5601/

# Windows 侧（走 wslrelay 桥接）
curl -s -o /dev/null -w "HTTP=%{http_code}\n" "http://127.0.0.1:5601/?token=cC25Svst…"
# → HTTP=303

netstat -ano | grep ':5601' | head -5
# TCP  127.0.0.1:5601  0.0.0.0:0  LISTENING  21352
```

✅ 判据「带 token 的 HTTP 请求返回 303/200」**通过**（303 = token 被接受并跳转）。

### 6.2 ego-browser（真实浏览器）

脚本：`docs/measurements/2026-12-08-web-env-sentinel/round-01-web-env.mjs`（重跑方法见 §9）。

**判据 ①：页面能打开** → `url = http://127.0.0.1:5601/`，`title = 单字回复好 — DeepSeek Harness` ✅

**判据 ②：snapshot 里出现「目标契约」页签** —— snapshot 原文命中（`snapshot-01-首屏.txt` L52-53）：

```
L52: tab [ref=17, loc=role:tab[name="目标契约"]]
L53: text "目标契约"
```

DOM 侧同时命中（`page.evaluate` 扫 `[role="tab"],button,[role="button"]`）：

```json
[ { "tag": "BUTTON", "role": "tab", "label": "目标契约", "text": "目标契约" } ]
```

**点开页签后面板确实渲染**（`round-02-web-env-tab.mjs`，快照 `snapshot-02-打开目标契约页签.txt`）：

```
tablist
  tab [ref=64, loc=role:tab[name="对话"]]
  tab [ref=65, loc=role:tab[name="轨迹"]]
  tab [ref=66, loc=role:tab[name="目标契约"]]
…
button "打开目标执行文档" [ref=99, loc=css:button[aria-label="打开目标执行文档"]]
```

✅ 判据 ② **通过**（「目标契约」页签在，点了有面板，不是空壳）。

### 6.3 插件服务端路由也活着（`round-03-web-env-api.mjs`）

在**浏览器会话内** fetch（自带鉴权 cookie；裸 curl 没 cookie 会 401）：

| 路由 | 状态 | 字节 |
|---|---|---|
| `/api/dsh-goal-contract/debts` | **200** | 34089（真欠账数据） |
| `/api/dsh-goal-contract/state?sessionId=session-106ab23c-…` | **200** | 4881（真契约/账本数据） |
| `/api/dsh-goal-contract/state`（不带 sessionId） | 403 `session-id-required` | 42（身份闸按预期生效） |

存档：`docs/measurements/2026-12-08-web-env-sentinel/api-routes-01.txt`

---

## 7. 「跑的是工作树这份代码」——证据链（含一处**不能**用的证据）

**先说不能用的一条**：工作树与主工作树当前在同一个 commit（`39a7a7d`），而 `dist/` 是构建产物，
所以两份 `dist/client.js` **字节完全相同**：

```
工作树   dist/client.js sha256 = 573263dd23cddd6013177f0e740ac1c9783bba78d6e18256e0bf3ea9bede2838  (865258 B, mtime 15:51)
主工作树 dist/client.js sha256 = 573263dd23cddd6013177f0e740ac1c9783bba78d6e18256e0bf3ea9bede2838  (865258 B, mtime 10:51)
```

⇒ **内容哈希无法区分工作树与主工作树**，拿它当证据是错的。

另外，宿主下发的是**多插件拼在一起的 bundle**（`/plugins/??…,dsh-goal-contract/client.js,…`，长度 6153490），
单独请求 `/plugins/dsh-goal-contract/client.js` 返回 404，所以也无法直接逐字节比对单插件文件。

**真正能区分的是 inode（同一路径解析到哪个文件）**：

```bash
stat -c '%i %n %y' /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract/dist/client.js
# 11821949024036034  …/node_modules/dsh-goal-contract/dist/client.js  2026-12-08 15:51:23.867494000 +0800
stat -c '%i %n %y' …/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/dist/client.js
# 11821949024036034  …/worktrees/dsh-d8193892-092e/dist/client.js      2026-12-08 15:51:23.867494000 +0800
stat -c '%i %n %y' …/plugins/dsh-goal-contract/dist/client.js
# 14918173767404282  …/plugins/dsh-goal-contract/dist/client.js       2026-12-08 10:51:48.619947300 +0800
```

⇒ 宿主按 `node_modules/dsh-goal-contract` 解析时，拿到的是**工作树那个文件**（inode 11821949024036034，
mtime 15:51 = §3 重新构建的时间），**不是**主工作树那份（inode 14918173767404282）。

配套的两条：

- 宿主是**切软链之后**才重启的（pid 12743 → 51483），重启后日志出现新的 `register-settled`（15:52:25）
  —— 这轮实例加载的是切软链之后的路径。
- 插件自己的 HTTP 路由在浏览器里拿到 200 + 真数据（§6.3）——说明服务端代码也起来了。

**给后续任务的提醒**：之后谁改了工作树的 `src/` 或 `dist/client.js`，只要刷新页面 / 重启实例即可生效；
但**若要让「内容哈希」这类证据成立，工作树与主工作树必须先产生真实差异**（例如合并主分支或改代码），
否则哈希永远相同、区分不了。

---

## 8. 限制

1. **宿主版本不同**：web 托管实例是 dsh **0.2.2-rc.2**；桌面实例是 **0.2.2-rc.5**
   （只读来源 `C:/Users/Administrator/.dsh/dsh-runtimes/dsh-primary-runtime/runtime.json` 的
   `"desktopVersion": "0.2.2-rc.5"`）。**web 端读数不能直接代表桌面端行为**，
   桌面端的渲染/行为差异需要另行实测。
2. **实例自带的老问题（与本次切换无关）**：启动日志里一直有
   `dsh: warning: 1 entry did not activate` —— `agent-teams (dsh-agent-teams): failed to import:
   Cannot find package 'dsh-agent-teams'`。切前（15:11/15:12/15:19 三次重启）就有同样记录，
   不是这次切换引入的；按红线没有去动 profile 的 package.json。
3. **token 每次重启都变**：`access.json` 里的 token 只在当前这一轮实例有效，任何后续实测都要**现读**。
4. **老账本仍是老账本**：切后 `storages/dsh-goal-contract/` 下**零写入**（15:52 之后无文件被改），
   证实本次只读；`storages/dsh-goal-contract/sentinel/` 隔离目录**尚未创建**——那是后续任务（t2+）的事，
   本任务没有碰它。
5. 宿主进程 cwd 是工作区根 `/mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace`，
   插件是靠 profile 里 `node_modules/` 的名字解析的，所以**改软链指向**就是换版本的唯一入口。

---

## 9. 怎么重跑

```bash
# ① 读当前 token（每次重启都变）
wsl.exe -d Ubuntu-22.04 -- bash -lc "cat /home/fg/.dsh/storages/dsh-autorestart/access.json"

# ② 改脚本里的 TOKEN，然后跑（三个脚本都可独立跑）
cd <工作树>
ego-browser nodejs -e "await import('file:///C:/…/docs/measurements/2026-12-08-web-env-sentinel/round-01-web-env.mjs')"
ego-browser nodejs -e "await import('file:///C:/…/docs/measurements/2026-12-08-web-env-sentinel/round-02-web-env-tab.mjs')"
ego-browser nodejs -e "await import('file:///C:/…/docs/measurements/2026-12-08-web-env-sentinel/round-03-web-env-api.mjs')"
```

三个脚本都不写插件状态：只用 GET 与只读 fetch，**不 POST**（POST 会写老账本，违反红线）。

---

## 10. 产物清单（`docs/measurements/2026-12-08-web-env-sentinel/`）

| 文件 | 内容 |
|---|---|
| `round-01-web-env.mjs` | 首屏：url/title + snapshot + 「目标契约」命中行 + 截图 |
| `round-02-web-env-tab.mjs` | 点开「目标契约」页签后的 snapshot + 截图 + 资源 URL 清单 + 哈希对照 |
| `round-03-web-env-api.mjs` | 插件 HTTP 路由读数（debts / state / state?sessionId） |
| `snapshot-01-首屏.txt` | 首屏 snapshot 全文（L52-53 是「目标契约」页签原文） |
| `snapshot-02-打开目标契约页签.txt` | 打开页签后的 snapshot 全文 |
| `api-routes-01.txt` | 三条路由的 status + 响应体 |
| `served-client-bundle.sha256` | 宿主下发的拼接 bundle 与两份本地 `dist/client.js` 的 sha256 对照 |
| `shot-01-首屏.png` | 首屏截图（「目标契约」页签在 tablist 里） |
| `shot-02-打开目标契约页签.png` | 打开页签后的截图（目标契约面板） |
