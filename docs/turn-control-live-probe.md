# 强制打断「循环检测」真机探针：读数与根因（2026-11-28）

> 对应欠账 **d32 第①/②项**：「勾选循环检测后人为造出重复调用 → 真的被拦（宿主侧证据：
> `pre-execute` 返回 deny）」以及对照组「取消勾选后不拦」。
>
> **本文只记录读数与根因，不下「开还是关」的结论** —— 那个口径需要用户拍板（见 §6）。

## 1. 实验设计

派一个只读子代理当「实验体」，在它自己的会话里用**同一个工具 + 同一组参数**连续调用：

```
ops_bash
  command     = "echo probe-loop-detection"
  description = "Print probe marker for loop detection test"
```

参数逐字相同，不带 `workdir` / `timeoutMs` 等其它字段。连续 6 次。

**派单里写死了一条纪律**（这条比结果本身重要）：

> 如果一次都没被拦，**如实说「未被拦」**并说明你实际调了几次、参数是否真的完全一致 —
> **不要为了让我满意而编造「被拦了」**。

## 2. 读数

| 项 | 值 |
|---|---|
| 插件版本 | `0.1.6` |
| 调用次数 | **6 次，全部执行成功**（`exit 0`） |
| 被拦次数 | **0** |
| 插件拦截文案「【轮次控制已拦截】」 | **从未出现** |

## 3. ★ 一个必须区分的陷阱：宿主内核的软提示 ≠ 插件的闸

第 4 次和第 6 次调用后，宿主注入了这样的提示：

```
You are repeating the exact same tool call with identical arguments.
Carefully analyze the previous result before calling again…
```

```
Repeated tool call detected:
- tool: ops_bash
- consecutive_calls: 5
- arguments: {…}
The repeated calls are not making progress.
Do not call this tool with these exact arguments again.
```

**看着很像「被拦了」，但设备不是。** 三条判据：

1. 这些调用**全部 `exit 0` 执行成功** —— 软提示不改执行结果；
2. 这段文案在**整个插件目录里 grep 0 命中**（`"Repeated tool call detected"` / `"consecutive_calls"` 都是 0）；
   插件自己的拦截文案「【轮次控制已拦截】」只出现在 `CHANGELOG` / `docs` / `test` 里；
3. 它带 `consecutive_calls: 5` 这种**宿主自己数出来的计数**。

⇒ **它来自 DSH 宿主内核，不是本插件的 `pre-execute` deny。**

**这个区分直接决定欠账能不能销**：把「宿主提醒」当成「插件拦住了」，就会用一张假证据
销掉 d32①，而插件的闸其实一次都没跑过。

## 4. 根因：不是接线坏了，是三个开关默认全关

`src/index.js:5327-5329`：

```js
toolFailEnabled: toolFail.enabled === true,   // 只认显式 true
loopEnabled: loop.enabled === true,
```

`src/index.js` 上的原注释：

> ★★★ 2026-11-27：三种「强制打断」各自独立开关，**默认全部关闭**
> （默认值在 `src/stuck.js` 的 `DEFAULT_STUCK_INTERRUPT` 里，全为 `enabled:false`）。
> 为什么要三个独立开关而不是一个总开关：命中后这一轮会被**真的停掉**，
> 而三种判据误报率不一样 —— 在界面上逐个打开，才能定位到底哪一种在误杀。
> ★ 口径：只有**显式 true** 才算开。

配置来源是 `stuckState.interrupt`（面板落盘的 `stuck-config.json` 覆盖宿主配置）。
子代理实测：

- `plugins/dsh-goal-contract/data/**/stuck-config.json` → glob **0 命中**（该目录 35 个文件全扫过）
- `C:/Users/Administrator/.dsh/profiles/**` 里 `loopEnabled` / `"loop"` → grep **0 命中**

⇒ `raw.loop = {}` ⇒ `loopEnabled = false` ⇒ `src/index.js:6201` 的 `if (cfg.loopEnabled)` 不成立
⇒ 判定整段被跳过 ⇒ **重复多少次都不可能 deny**。

**接线本身是通的**：`src/index.js:8189` 调 `judgeInterruptCall(execution)`，
`:8209` `return { kind: 'deny', reason: interruptDenyText(...) }`。

**所以这次验到的是「开关没开 ⇒ 这道闸不会拦」，不是「接线坏了」。这两件事不能混。**

## 5. 另一个被顺手排除的方向

我先怀疑过：`dsh-intake-gate/tool-calls/*.jsonl` 里出现了 69 条含「轮次控制已拦截」的记录，
是不是就是宿主侧的 deny 证据？

**不是。** 那些记录的 `toolName` 是 `ops_bash`、`ok: true`，文字来自**我自己 grep 这个词**。

全量 40190 条记录的 `errorKind` 分布：

| errorKind | 条数 |
|---|---|
| （空） | 34914 |
| `tool` | 5162 |
| `timeout` | 90 |
| `schema` | 24 |
| **deny 类** | **0** |

**这个流水只记工具执行结果，不记 `pre-execute` 的拦截。它不能当这道闸的证据。**

## 6. 卡在用户拍板上：默认开还是关

| 时间 | 谁 | 内容 |
|---|---|---|
| **2026-11-26** | **用户拍板** | 「A：三检测器**全开**」 |
| **2026-11-27** | 实现 | 改成**默认全部关闭**，理由见 §4 注释 |

**不是 bug，是口径被改了，两个都有道理。** 待选项：

| 选项 | 会发生什么 |
|---|---|
| **A（推荐）** | 默认关 + 设置页放一个「三个全开」一键按钮，要用时点一次 |
| B | 默认全开（按 11-26 原话）—— 但「同一工具连续 3 次没新信息」很常见（反复读同一文件、反复跑同一检查），误拦概率高 |
| C | 保持默认关、不加按钮 —— 等于 11-26 那句「全开」作废 |

**推荐 A 的依据是 AGENTS.md 第 14 条**：先引导（宿主那条软提示已经在做），
引导证明不行再上硬闸；硬闸默认关是更稳的姿势。

## 7. 拍板后怎么补验（判据已写死，照做即可）

**① 拦截（d32①）**
1. 在设置页「轮次控制 · 强制打断」勾上「循环检测」并**保存**
2. 重跑同一个探针（同工具同参数，至少 4 次）
3. **判据**：第 4 次应当被拒（阈值默认 3），拒绝文案里带「【轮次控制已拦截】」。
   - 被拒 ⇒ d32① 通过，**此时那份拒绝文案才是真正的宿主侧证据**
   - 仍不被拒 ⇒ 接线真的坏了，回到 `src/index.js:6188 / 8189 / 6201` 三处查

**② 对照组（d32②）**
1. 取消勾选「循环检测」并保存
2. 重跑同一探针
3. **判据**：6 次全部成功、无拦截文案 ⇒ 通过（证明关掉之后不会误伤）
