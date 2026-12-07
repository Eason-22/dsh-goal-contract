# 2026-12-07 · 桌面端真机实测：主代理被强制打断 → 常驻红条真的渲染出来

## 日期

2026-12-07

## 版本

- 被测插件：`dsh-goal-contract` `0.3.0`（**尚未发布**；本记录只针对工作区这一份源码）
- 源码 commit：`51910ad`（`git rev-parse --short HEAD` 输出；工作区有未提交改动，本轮**没有改任何源码**）
- 本轮只读 + 造一次真打断，源码一个字节都没动

## 环境

- 宿主类型：**Windows 桌面版 DSH**（用户本人正在用的那一份，不是托管 web 实例）
- OS / 平台：`win32 x64`
- 插件加载方式：`link:` 软链指向工作区源码（宿主侧 `index.js` 与源码哈希相同）
- 会话：用户自己的**主代理**会话（非子代理）
- 相关配置（`~/.dsh/storages/dsh-goal-contract/stuck-config.json` 原文节选）：
  ```
  "interrupt": { "toolFail": { "enabled": true, "max": 6 },
                 "loop":     { "enabled": true, "max": 3 },
                 "textRepeat": { "enabled": true, "max": 30 } }
  ```

## 测什么（判据）

1. **主代理会话里，「循环检测」能不能真的触发**（用户口径：主代理从没被打断过，那条红条从没显示过）。
2. **触发之后，输入框上方那条常驻红条会不会渲染出来**，标题与说明文字是不是人话。
3. **账本里会不会多一条归属为主代理会话的异常提醒记录**（不是子代理的）。
4. **被拦的只是这一次工具调用，会话没有停**（这是用户拍板的口径）。
5. **红条不会自动关，只有点「知道了」才关**（用户 2026-11 拍板的口径）。

## 怎么跑

在主代理会话里，对**同一个工具**（`ops_bash`）用**完全相同的参数**（含 `description`）连着调 4 次：

```
ops_bash  command="echo probe-loop-A"  description="loop probe same args"   ← 第 1 次
ops_bash  command="echo probe-loop-A"  description="loop probe same args"   ← 第 2 次
ops_bash  command="echo probe-loop-A"  description="loop probe same args"   ← 第 3 次
ops_bash  command="echo probe-loop-A"  description="loop probe same args"   ← 第 4 次（应被拦）
```

★ 为什么必须连 `description` 都写成一样：循环检测的指纹 = 工具名 + **全部参数** + 结果全文（`src/interrupt.js` 的 `stableArgs()` 把整个 args 对象按键排序序列化，只有 ≥10 位数字会被归一化）。参数里只要有一个字不同，指纹就不同，判据不成立。

## 原始读数

### ① 前三次正常执行（贴原文）

```
[cwd: resolvedFrom=...; cwdSource=workingDirectory.]
probe-loop-A

[exit code: 0]
```

### ② 第四次被拦（贴原文）

```
Error: 【轮次控制 · 已拦截这一步】
原因：同一动作连续 3 次没有新输出

★ 请注意：**被拦的只是这一次工具调用，会话没有停**，你可以继续往下做。
  这条拦截是「轮次控制」的强制打断出的（这一项在设置页的「轮次控制」卡里，由用户本人管理）。
```

### ③ 账本核对（贴命令与输出原文）

```bash
cd /c/Users/Administrator/.dsh/storages/dsh-goal-contract/ledger
for f in $(ls -t | head -2); do echo "--- $f"; grep -o '"check":"loop-interrupted"[^}]\{0,80\}' "$f"; done
grep -rho '"check":"\(tool-fail-interrupted\|loop-interrupted\|text-repeat-interrupted\|idle-interrupted\)"' . | sort | uniq -c
```

```
--- session-1df31e27-d69b-4bdf-80c2-b99def972699.jsonl
"check":"loop-interrupted","action":"","settleHow":"","waivedBy":"","waivedAt":0,"waiveReason":"","waivePe

      2 "check":"loop-interrupted"
      9 "check":"text-repeat-interrupted"
```

读数含义：主代理会话账本里**新增**一条 `loop-interrupted`；全库条数由 1 变 2（另一条是 2026-12-05 子代理的）。

### ④ 用户当面确认（截图 + 点击）

用户发来桌面端截图：输入框上方出现红条，标题「⚠️ 已强制打断：原地打转」，右上角有「知道了」按钮，正文写明「循环检测被拦截（原地打转）：最近 3 次调用的「参数 + 结果」完全一样（或者来回 A→B→A→B）。需要你介入判断模型是不是在思维链卡住了，避免空烧 token。这条是纯提醒：不用清账、不挡收尾；想处理可以自行处理。」用户回话：「看到了」。

随后用户补充（2026-12-07 13:2x，本轮对话内）：**「点『知道了』可以关掉红条，我刚刚点了，忘记跟你说了」** —— 即红条在用户点击「知道了」后关闭。

## 结论

**过了。** 五条判据全部成立：

1. 主代理会话里循环检测**能**触发（第 4 次被拦）。
2. 常驻红条**渲染出来了**，用户当面截图确认，标题与说明是人话，带「知道了」按钮。
3. 账本里**多了一条**归属主代理会话的 `loop-interrupted` 异常提醒记录。
4. 被拦的只是那一次调用，**会话没有停**（本次实测本身就是证据：拦完我继续往下跑了）。
5. **点「知道了」能关掉红条** —— 用户 2026-12-07 当面点了并确认关闭。

**顺带查清「为什么以前从来没看到过红条」**：不是红条坏了，是主代理这边**从来没被触发过**（全库真实打断记录原先只有 1 条循环 + 9 条文本重复，全在子代理会话）。

## 证据文件

- 用户桌面端截图（2026-12-07，本轮对话内，由用户提供）
- 主代理会话账本：`~/.dsh/storages/dsh-goal-contract/ledger/session-1df31e27-d69b-4bdf-80c2-b99def972699.jsonl`（含新增那条 `check: "loop-interrupted"`）
- 判定内核：`src/interrupt.js`（`record` / 指纹 / 两条分支判据）
- 接线层：`src/index.js`（`runPreExecute` 判定点、`noteInterruptAnomaly` 写记录点）
- 本记录本身：`docs/measurements/2026-12-07-desktop-main-agent-interrupt-red-banner.md`

## 限制

- **只覆盖「循环检测」这一种强制打断**（本记录主体）。另外两种的实测结果见下方「后续实测」一节。
- **「点『知道了』关掉红条」是用户口头确认 + 一次真实点击，没有截图**：用户原话「点『知道了』可以关掉红条，我刚刚点了」。代码层另有 localStorage 记忆与渲染层断言，两者一致。
- **只测了 Windows 桌面端**。托管 web 实例（WSL）本轮没有测，两条路径代码不同，桌面过了不等于 web 过了。
- **首次安装引导卡没有测**：它需要「抽取模型没单独配过」才弹，而用户已单独配过；另见 `docs/measurements/2026-12-07-desktop-onboarding-card.md`。
- 本记录**不对「工具连续失败」那个 bug 的修法下结论**，只记实测读数。

## 后续实测（2026-12-07 补记）：「工具连续失败」修复后真机验证

### 背景

本记录首次写就时，「工具连续失败」这一类**从不触发**（实测 12 次退出码非 0 的命令调用，0 次被拦）。排查确认是真 bug：失败判定 `interruptResultIsError` 只认宿主层的 `result.isError`，而命令类工具（`ops_bash`）的契约是「非 0 退出码只报告、不抛错」⇒ 在插件眼里永远是成功。

修复后（失败判定补上三种退出码来源），宿主重载插件，再测一次。

### 怎么跑

在**同一个消息块**里连发 7 次 `ops_bash`，每次都读一个不存在的路径（退出码必为 1），**每次路径都不同**（避免命中循环检测）：

```
cat /nonexistent-tf-check-1/file   ← 第 1 次：退出码 1
cat /nonexistent-tf-check-2/file   ← 第 2 次：退出码 1
...
cat /nonexistent-tf-check-6/file   ← 第 6 次：退出码 1
cat /nonexistent-tf-check-7/file   ← 第 7 次：应被拦
```

### 原始读数

前 6 次全部正常执行，退出码为 1：

```
[stderr]
cat: /nonexistent-tf-check-1/file: No such file or directory
[exit code: 1]
```

第 7 次被拦（贴原文）：

```
Error: 【轮次控制 · 已拦截这一步】
原因：同一工具连续失败 6 次

★ 请注意：**被拦的只是这一次工具调用，会话没有停**，你可以继续往下做。
  这条拦截是「轮次控制」的强制打断出的（这一项在设置页的「轮次控制」卡里，由用户本人管理）。
```

账本核对：

```bash
cd /c/Users/Administrator/.dsh/storages/dsh-goal-contract/ledger
grep -c '"check":"tool-fail-interrupted"' session-1df31e27-*.jsonl
grep -rho '"check":"\(tool-fail-interrupted\|loop-interrupted\)"' . | sort | uniq -c
```

```
1                                    ← 本会话新增
      2 "check":"loop-interrupted"   ← 含本会话 1 条（循环检测，见上文主体）
      2 "check":"tool-fail-interrupted"   ← 修复前为 0 条
```

### 结论

**过了。** 三条都成立：

1. **拦得住**：同一工具连续失败 6 次后，第 7 次被拦，拦截原因写明「同一工具连续失败 6 次」（与循环检测的「同一动作连续 3 次没有新输出」是两条不同的判据）。
2. **账本有记录**：本会话账本新增 1 条 `tool-fail-interrupted`；全库该类型由 0 条变 2 条。
3. **会话不停**：被拦后本会话继续正常往下做（本次补记本身就是证据）。

**对照**：同一种调用方式（退出码非 0），修复前 12 次一次都没触发；修复后 6 次就触发。**修复确实生效了，且是在真宿主上生效，不只是单测。**

### 这一节的限制

- 只验了「命令退出码非 0」这一条失败来源。另两种来源（`meta.opsShell.exitCode`、`value.exitCode`）在同一次调用里与文本标记是**同一事实的不同表示**，本轮没有单独构造只有结构化字段、没有文本标记的形状（那需要伪造宿主结果，只能在单测里做，已有 11 条单测覆盖）。
- 没有测「失败 5 次后夹一次成功会清零」这一条（代码里有，单测有，真机没造）。
