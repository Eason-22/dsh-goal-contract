# 2026-12-07 · 托管 web 端实测：首次安装引导卡（0.3.0）

## 日期

2026-12-07

## 版本

- 被测插件：`dsh-goal-contract` `0.3.0`（**尚未发布**；本记录只针对工作区这一份源码）
- 源码 commit：`51910ad`（`git rev-parse --short HEAD`；工作区有未提交改动，本轮未改任何源码逻辑）
- 本轮只做了文案定稿（`src/client.js` 的 `ONBOARDING_BODY`）与重建 `dist/client.js`，**没动任何行为逻辑**

## 环境

| 项 | 值 |
| --- | --- |
| 宿主类型 | **托管 web 实例**（WSL2 + `dsh web --port 5601 --no-open`） |
| WSL 发行版 | `Ubuntu-22.04` |
| 内核 | `6.6.114.1-microsoft-standard-WSL2 x86_64` |
| Node | `v24.15.0` |
| 实例 pid | `504411`（启动时间 `2026-12-07 15:14:03`，**晚于全部源码修改时间 13:47** ⇒ 跑的是最新代码） |
| 插件加载方式 | `link:` 软链 → `/mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract` |
| `dist/client.js` 源哈希 | `0f515bebb4b72cf5`（与 `src/client.js` 的 sha256 前 16 位一致） |
| 访问地址 | `http://127.0.0.1:5601/?token=<脱敏>`（token 由 `dsh-autorestart` 的 `access.json` 现读） |

## 测什么（判据）

本版在 web 端唯一用户可见的改动是**首次安装引导卡**（含本轮改的那句文案）。按四类场景拆成五条判据：

| # | 判据 | 怎么算对 |
| --- | --- | --- |
| A | **看得见**：卡片标题、正文、三步、唯一按钮都渲染出来 | 无障碍树里能找到这些原文 |
| B | **回归**：旧文案与报错都不出现 | 树里找不到「几乎不花钱」「免费模型」；也找不到任何报错文案 |
| C | **边界**：按钮只能有一个 | 「晚点再说」「现在去换」出现次数必须为 0 |
| D | **点得动**：点「我知道了」后卡片消失 | 点击后树上不再有卡片标题 |
| E | **副作用**：点完后端真写「已看过」，且刷新不再弹 | `onboarding.json` 出现 `seen: true`；重新打开页面卡片不复现 |

## 怎么跑

### ① 准备（临时移除 `routeExtract` 让卡片有理由弹）

```bash
wsl.exe -d Ubuntu-22.04 -- bash <插件仓>/.work/onboarding-verify/web-prepare.sh
```

脚本做三件事：备份 `critic-config.json` → 移除 `routeExtract` → 确认 `onboarding.json` 不存在。
备份 md5 `92a9e1a17bf7487ca117d3445fec5a40`。

### ② 探针

```bash
ego-browser nodejs -e "await import('file:///C:/.../.work/onboarding-verify/round-01.mjs')"   # 内容判据
ego-browser nodejs -e "await import('file:///C:/.../.work/onboarding-verify/round-02.mjs')"   # 点击 + 副作用
```

两份脚本都在 `<插件仓>/.work/onboarding-verify/` 下，别人照着能重跑。

### ③ 收尾

```bash
wsl.exe -d Ubuntu-22.04 -- bash <插件仓>/.work/onboarding-verify/web-restore.sh   # 验后端写入 + 恢复配置
ego-browser nodejs -e "await import('file:///C:/.../.work/onboarding-verify/cleanup.mjs')"  # 关自己开的浏览器空间
```

## 原始读数

### A（看得见）—— 全过

```
✅ 应出现: 抽取模型现在用的是你的主模型
✅ 应出现: 又快又准且免费
✅ 应出现: 目标追踪
✅ 应出现: 设置
✅ 应出现: 抽取模型
✅ 应出现: 保存
✅ 应出现: 我知道了
```

### B（回归）—— 全过

```
✅ 不应出现: 几乎不花钱
✅ 不应出现: 免费模型
✅ 不应出现: cannot get required service
✅ 不应出现: Something went wrong
✅ 不应出现: authentication required
```

### C（边界）—— 过

```
「我知道了」出现次数: 2
「晚点再说」出现次数: 0（必须是 0）
「现在去换」出现次数: 0（必须是 0）
判据 C: PASS
```

（「我知道了」2 次是因为无障碍树里同时有 `button [ref=39, loc=role:button[name="我知道了"]]` 和它内部的 `text "我知道了"`——同一个按钮的两种节点表示，不是两个按钮。）

### D（点得动）—— 过

```
✅ 点成功，选择器: loc=role:button[name='我知道了']
树长度: 3437（点击前 4171）
✅ 卡片应消失（实际: 已消失）
```

### E（副作用 + 刷新不再弹）—— 过

后端落盘原文：

```
=== ① 点「我知道了」后后端有没有写入 ===
✅ 存在，内容：
{
  "seen": true,
  "seenAt": 1796629066907
}
```

刷新后：

```
=== [场景3/失败路径] 刷新后不该再弹 ===
✅ 刷新后卡片不应再出现（实际: 没再出现）
```

### 配置恢复读数

```
恢复后 md5（应为 92a9e1a17bf7487ca117d3445fec5a40）：
92a9e1a17bf7487ca117d3445fec5a40  /home/fg/.dsh/storages/dsh-goal-contract/critic-config.json
```

## 结论

**全部五条通过。** 结论行：

> web 端：用例 5 条全绿（正常 A/D、边界 C、失败路径 E、回归 B）｜本版动作的副作用读数：`onboarding.json` 由「不存在」→ `{"seen":true,"seenAt":1796629066907}`｜页面重新可用（刷新后卡片不复现、无报错）｜证据：截图 3 张 + snapshot 命中节点原文 + 上述读数

**为什么这算「验过」而不是「看着对」**（按 skill 的 3.1/3.2 自查）：

| 证据 | 删掉插件还会出现吗 | 结论 |
| --- | --- | --- |
| 页面能打开 | 会（宿主自己就能开） | ❌ 只证明宿主活着，不作为插件证据 |
| 卡片在输入框上方渲染出来（标题+新文案+三步+唯一按钮） | **不会**（这是插件 `createOnboardingDockEntry` 画的） | ✅ 插件证据 |
| 点「我知道了」后卡片消失 | **不会**（点击处理是插件的） | ✅ 插件证据 |
| `onboarding.json` 写入 `seen:true` | **不会**（服务端 `onboardingState` 回调是插件的） | ✅ 插件证据 |
| 刷新后不再弹 | **不会**（`shouldShowOnboarding` 是插件的） | ✅ 插件证据 |

## 证据文件

- 截图（**未入库**，在 `C:/Users/Administrator/ego/goal-contract-web-01/`）：
  - `shot-01-opened.png`（卡片在，86 KB）
  - `shot-02-after-ack.png`（点完后，68 KB）
  - `shot-03-after-reload.png`（刷新后，68 KB）
- 探针脚本（进版本库）：`.work/onboarding-verify/round-01.mjs`、`round-02.mjs`、`web-prepare.sh`、`web-restore.sh`、`cleanup.mjs`
  - ⚠️ 这几个在 `.work/` 下，按仓库惯例不入库；要重跑需从本记录复制命令
- 判据实现：`src/client.js` 的 `shouldShowOnboardingCard` / `createOnboardingDockEntry` / `ONBOARDING_*` 常量；`src/index.js` 的 `shouldShowOnboarding` / `criticRouteExtractConfigured`
- 本记录本身：`docs/measurements/2026-12-07-web-onboarding-card.md`

## 限制

1. **只验了「首次安装引导卡」这一处 web 端可见的改动**。本版其它改动（「工具连续失败」认退出码、子代理打断通知、空转异常记录）都是**服务端行为**，web 端不产生可见 UI —— 那些在本记录里**未验**，它们在桌面端另有两份记录（`2026-12-07-desktop-main-agent-interrupt-red-banner.md`、`2026-12-07-desktop-onboarding-card.md`）。
2. **没有造「服务端写不进去」的失败路径**：`shouldShowOnboarding` 里 `writeFailed === true` 时也返回 false（不弹），这条只有单测覆盖，web 端没造过磁盘只读之类的故障。
3. **`pending-ui-design/` 下那些设计稿没有在 web 端逐个核对**，本轮只验引导卡。
4. **原生 Linux 的 `dsh web` 未验**（本机只有 WSL2）。按发版矩阵那栏应如实写「未验」。
5. **实例没有重启**：本轮实现代码在 13:47 前改完、实例 15:14 启动，晚于所有源码修改，所以跑的就是最新代码；这一点用 `ps -o lstart` 与 `ls -l` 时间戳对比确认，不是假设。
