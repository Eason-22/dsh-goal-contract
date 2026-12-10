# t89 · WSL 托管 web 实例实测 B：勾不上诊断 + 可证伪预检 + 正式偏差单

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

- 实测人：ver-3b（**只做实测取证**，未改任何源码/测试）
- 实例：WSL 托管 web 实例 `http://127.0.0.1:5601`（**只测 web**；桌面客户端/桌面实例/主工作树一律未动）
- 工作树：`plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e`
- 日期：2026-12-08 22:51 ~ 23:03
- 取证物（可重跑）：`.work/t89/round-01.mjs` … `.work/t89/round-11.mjs`（11 个 ego 脚本）+ `.work/t89/shot-*.png`（10 张截图）
- 账本真读：`/home/fg/.dsh/storages/dsh-goal-contract/ledger/session-22cca99e-8a39-45ae-9ce7-840138ff4155.jsonl`

---

## 0. 前置核对（实例是「工作树那一份」，且跑的是新代码）

| 判据 | 读数 |
| --- | --- |
| profile 里插件是**软链**到工作树 | `lrwxrwxrwx … dsh-goal-contract -> /mnt/c/…/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e` |
| inode 证明**不是**主工作树那份 | 工作树 `src/client.js` inode `43347146415661666` ≠ 主工作树 `9288674233151916` |
| dist 已重建 | `node src/client.js` → 921632 字节，源哈希 `8094d0748b1bab3a`；`node scripts/check-client-build.mjs` → 退出 0 |
| dist mtime 晚于源码 | dist `22:51:16` > `src/client.js 19:45:43` > `src/tools.js 19:05:36` |
| 实例重启，pid 晚于源码 | 旧 pid 4193 → 新 pid **192659**，`ps -o lstart=` = **Tue Dec 8 22:51:38 2026**（晚于全部源码与 dist mtime） |
| pid 稳定（不是崩溃循环） | 两次读数间隔 6 秒，均为 192659 |
| token 现读 | `access.json` 里是**旧值**（autorestart 插件在 22:51:48 回写了陈旧 pid/token）；**权威新 token 在启动日志**：`dsh web: http://127.0.0.1:5601/?token=pOKGEbVhJcmJYUGBbnGu2y2vlMhiYDkwe0SqcHtitpw` → 带 token 请求根路径返回 **303**（旧 token 返回 401） |

> ⚠ 取证边界：web 实例 dsh `0.2.2-rc.2`，与桌面端 `0.2.2-rc.5` 不是同一条代码路径，**本记录不能代表桌面端**。
> 实例自带老问题 `dsh-agent-teams` 缺失（切之前就有，与本次无关）。

---

## 1. 逐条判据

### ① 被拒条目显示「为什么 + 三个下一步」 —— ✅ **pass**

**触发**（插件自己发起）：模型用 `goal_item(action=accept, index=1, evidence=[{kind:'command', command:'node --test test/t89-missing-a.test.mjs'}])` 去勾验收 → 命令跑失败 → 插件拒收。

**工具返回原文（模型贴出）**：

```
【为什么勾不上】compound（置信度 high）：验收原文「装插件后 node -v 能输出版本号并且插件面板能打开」里带了「并且」——
  一条验收里塞了多件事，拆成多条里程碑各自判。
【下一步 · 三条】1.[补证]先给其中一件事单独交一条证据（每件事一条命令）　2.[改措辞]把这条验收拆成多条里程碑：每条只写一个可观察行为
  3.[弃]其中一件事决定不做 → 经用户点头后把那一半去掉（每条的工具与参数见 diagnosis.nextSteps）
```

**面板 snapshot 原文（目标契约页签，`.work/t89/shot-05-panel-diagnosis.png`）**：

```
heading
  text "勾不上诊断"
container
  container
    text "验收写太硬"
    text "装插件后 node -v 能输出版本号并且插件面板能打开"
  text "一条验收里塞了多件事，拆成多条里程碑各自判。"
  unordered_list
    list_item "一条验收塞多件事时，证据永远对不上号 —— 先拆。"
      text "补证：先给其中一件事单独交一条证据（每件事一条命令）"
      text "goal_item ｜ action: 'accept'；index: <第几条>；milestone: <拆出来的那条里程碑 id>；evidence: [{kind:'command', command:'<只证明其中一件事的命令>'}]"
    list_item "拆条是 §15.4 对复合验收的标准改法。"
      text "改措辞：把这条验收拆成多条里程碑：每条只写一个可观察行为"
      text "goal_contract ｜ action: 'amend'；acceptance 里把这一条拆成 milestones: [{id:'m1', title:'…'}, {id:'m2', title:'…'}]"
    list_item "只做一半也要说清，不能含混过去。"
      text "弃：其中一件事决定不做 → 经用户点头后把那一半去掉"
      text "goal_contract ｜ action: 'amend'；acceptance 里删掉不做的那一半（需要用户点头）；reason 写清为什么不做"
```

**痕迹**：账本里 `kind='reject'` 一条（`exit=1`，`idx=0`，验收原文一致）。
**结论**：徽标 + 一句为什么 + 三个下一步（每条带工具名与参数提示）齐全，**pass**。

### ② 环境类分类正确、不写 reject —— ⚠ **部分 pass**（分类正确；「不写 reject」不成立）

**触发**：`goal_item(accept, evidence=[{kind:'command', command:'t89-no-such-binary-xyz --version'}])` → 退出码 127。

**工具返回原文**：

```
· 命令：t89-no-such-binary-xyz --version —— 退出码 127｜真实输出：
stderr：/bin/sh: 1: t89-no-such-binary-xyz: not found｜命令执行目录：/home/fg/test｜…
【为什么勾不上】env（置信度 high）：退出码 127 —— 命令没跑起来（命令不存在/缺依赖/被中止），
  这是**环境问题**，不是「活没干」。｜★ 这次不算补证失败（不占补证次数）。
【下一步 · 三条】1.[补证]先把环境修好　2.[改措辞]把这条验收改写成不依赖当前环境的一条（写清在哪个环境跑）
  3.[偏差流程]环境长期不可用 → 走正式偏差单（原因 + 补偿证据 + …）
```

**面板 snapshot 原文**：徽标 `text "环境失败"`；为什么 `text "命令没跑起来（环境问题），不是活没干。"`；三条下一步（`ops_bash ｜ command: "<同一条命令>"…` / `goal_contract ｜ action: 'amend'…` / 偏差流程）。

**但账本里确实留下了一条 reject**（`exit=127`）⇒ 「环境类不写 reject」这条**在真机上不成立**（见下方 F-3、F-4）。

### ③ 复合验收预检有改写建议 —— ✅ **pass**

**触发**：`goal_lifecycle(action=declare)`，验收原文含「并且」。

**工具返回原文**：

```
目标契约已声明（revision 1）。目标：验证目标契约的验收诊断；验收：装插件后 node -v 能输出版本号并且插件面板能打开。…
⚠ 可证伪预检：有 1 处以后可能勾不上（**只是提醒，这次声明已经生效**）：
  - 验收条 #1·compound：把「装插件后 node -v 能输出版本号并且插件面板能打开」拆成多条里程碑：
    每条只写一个可观察行为（「前提 → 动作 → 可观察结果」），再分别交证据。
    改法：goal_contract（action: 'amend'；acceptance 里把这一条拆成 milestones: [{id:'m1', title:'…'}, {id:'m2', title:'…'}]）
```

⇒ 给了**可照做的改法**（拆成 milestones + 具体工具与参数），且明说「只是提醒，已经生效」，**pass**。

### ④ 偏差单写账本、可读回、面板可见 —— ❌ **fail（真机路径走不通）**

真机上**试了三条路，两条被机制挡住**：

| 尝试 | 做法 | 结果 |
| --- | --- | --- |
| A | 同一轮里连续 3 次 accept（3 条不同命令） | 计数「第 1 次 → 第 2 次 → **第 1 次**」，**没到上限** ⇒ 没 escalate、没偏差单 |
| B | 把**同一条证据原样**再交一次（应走「原样重交 ⇒ 直接退回 ⇒ 登记偏差单」） | **命令被又跑了一遍**（没退回），又写了一条 reject ⇒ 偏差单没登记 |
| C | 连续 2 次环境类失败（期望计数不涨） | 计数「第 1 次 → **第 2 次**」⇒ 反而涨了 |

**账本终态**：31 条，`kind` 分布 `{reject: 9, route: 11, action: 6, capture-sample: 2, declare: 1, phase: 1, ack-gate-armed: 1}` ⇒ **`kind='deviation'` 0 条**。
**面板**：「未完结事项」列里**没有**偏差单行，也没有「展开」按钮 ⇒ 面板偏差单展示在真机上**未被触发过**。

根因见下方 F-1 / F-2 / F-3（三条都是真机缺陷，不是操作问题）。

### ⑤ 二审 insufficient 原因可执行 —— ✅ **pass**

**触发**：`goal_item(accept, evidence=[{kind:'command', command:'echo hello'}])` → 命令**退出码 0**（机械检查通过）⇒ 二审介入。

**工具返回原文**：

```
证据都跑通了（1 条），但**验收员说这些证据不够**，所以这条里程碑仍算未完成（没有写入账本）。它的理由：
证据只是 echo hello，与 node、插件无关。请分别跑 `node -v` 贴版本号行，并给出打开插件面板的命令及其输出。
｜这是第 1 次被拒（超过 2 次只会记一条欠账，不会拦你继续试）。…
```

⇒ 理由**点明了缺哪条读数**（版本号行 / 打开插件面板的命令及其输出）**并给出下一条要跑的命令**（`node -v`）⇒ **可执行，pass**。
**痕迹**：账本 `reject` 一条，`reason='验收员说证据不够：证据只是 echo hello，与 node、插件无关。请分别跑 \`node -v\` 贴版本号行，并给出打开插件面板的命令及其输出。'`，`exit=-1`。

### ⑥ 页面无错误条 —— ✅ **pass**

每一轮的面板 snapshot 都扫过 `错误|异常|cannot |Error|error:|失败：|未授权|authentication` ⇒ **"(没有错误条)"**；对话页正文也没有异常文案。唯一一条"像错误"的文案是插件自己写的业务提示（`stderr：/bin/sh: 1: …: not found`），属证据真实输出，不是页面错误条。

---

## 2. 真机发现（findings）

### F-1（中·阻塞 ④）`evidenceSignature` 被账本白名单丢掉 ⇒「同一条证据原样重交」在真机上**永远不生效**

- 写入端：`src/tools.js` 的 `recordReject` 把 `evidenceSignature` 放进 accept 载荷。
- 读入端：`src/ledger.js` 的 `normalizeAcceptPayload` 是**严格白名单**（index / checked / text / evidence / exitCode / milestone / milestoneText）⇒ **这个字段被丢弃**。
- 后果：`evidenceWasRejected` 回落到 `evidenceSignature(info.evidence)`，而 `info.evidence` 存的是**摘要串**（`命令：node --test …`），本次比对用的是**原始载荷的指纹**（`command:node --test …`）⇒ 两者**永远不相等**。
- 实测：原样重交后命令**又被跑了一遍**、又写了一条 reject（模型当场如实报了出来）。真机账本里 9 条 reject 的 `evidenceSignature` **全是 None**。
- 连带影响：原样重交这条路径正是**登记正式偏差单**的两条路径之一 ⇒ 它不生效 ⇒ 偏差单在真机上少一条来源。
- 建议：要么在 `normalizeAcceptPayload` 的白名单里加 `evidenceSignature`（老记录没有该字段时读侧已有回落逻辑，兼容），要么写入端改成存**能被指纹函数算出来的同一口径**。

### F-2（中·阻塞 ④）补证计数只数「连续被拒」，而插件自己写的 `route`/`action` 记录会把链打断 ⇒ 补证锁死真机够不到

- `countRejections`（`src/ledger.js:331`）从账本尾部往回数，遇到**任何非 reject 记录就 break**。
- 但插件每轮都会写 `action`（「第 N 轮动了 1 种工具调用」）与 `route`（「捕获未裁决自动流转…」）——它们不是 reject ⇒ 链被打断。
- 实测（尝试 A，账本时间戳逐条）：

  ```
  870883 action   第 3 轮动了 1 种工具调用
  877899 reject   node --test test/t89-missing-b.test.mjs
  881369 reject   node --test test/t89-missing-c.test.mjs
  881421 route    捕获未裁决自动流转：这一轮结束仍没有 amend/accept/route 记录…   ← 断链点
  884247 reject   node --test test/t89-missing-d.test.mjs
  ```

  第 3 次 accept 计算时从尾部数：先撞上这条 `route` ⇒ `rejectedBefore=0` ⇒ 返回「这是第 1 次被拒」（实测原文），永远到不了 `MAX_ACCEPT_ATTEMPTS = 2` ⇒ 既不 escalate、也不登记偏差单。
- 建议：`countRejections` 断链时**跳过插件自己写的记账类记录**（`action` / `route` / `capture-sample` / `phase`），只认「有人介入」的记录；或改用「同一验收的最近 N 条 reject」而不是「尾部连续链」。

### F-3（中·与文案自相矛盾）诊断说「不占补证次数」，但环境类失败**照样涨计数**

- 报文原文：`【为什么勾不上】env（置信度 high）：…｜★ 这次不算补证失败（不占补证次数）。`
- 实测（连续 2 次环境类失败，同一轮）：第 1 次「这是第 1 次被拒」→ 第 2 次「**这是第 2 次被拒**」。
- 根因：`countRejections` 只看 `kind='reject'`，不看诊断类别；而退出码 127 的环境失败**会写 reject 记录**（子进程起来了，只是命令没找到）。
- 建议：要么 `countRejections` 按 `diagnosis.category` 过滤（env / reviewer-down / acceptance-replaced / unknown 不计），要么把「不占补证次数」这句改成「不改变失败性质」之类不承诺计数的说法。

### F-4（低·与任务单口径不一致）真机上「环境类不写 reject」只在一种口味成立

- 「不写 reject」的那条分支（`run.envFailed === true`，即**子进程根本没起来**：EPERM / EACCES / ENOENT）实测**触发不了**：cwd 不是工具参数（`resolveEvidenceCwd` 注释明确写了「cwd 不能做成工具参数」），模型没法让宿主去一个不存在的目录里跑 ⇒ 只能造出「退出码 127（命令不存在）」这一种，而它**会写 reject**。
- 结论：任务单写的「环境类失败（cwd 不存在）→ 不写 reject」在真机不可达；能验到的是「分类 = env + 明确说环境问题」。
- 建议：要么给「不写 reject」补一条真机可触发的路径（如把 `cwd` 作为**只读白名单**参数放开），要么把任务单口径改成「命令不存在（127）也归 env」。

### F-5（低·提示）`access.json` 会回写陈旧 pid/token

- 实例重启后 `access.json`（22:51:48）里仍是**旧 pid 4193 + 旧 token**，而活着的进程是 192659、启动日志里印的是新 token。
- 实测：旧 token 请求根路径 **401**，新 token **303**。
- 影响：任何人按「现读 access.json 的 url」去开页面会撞 401。权威来源是**启动日志最后一行** `dsh web: http://127.0.0.1:5601/?token=…`。

---

## 3. 跑过的命令（可复现）

```bash
cd plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e
node src/client.js                                   # 重建 dist（921632 字节，源哈希 8094d0748b1bab3a）
node scripts/check-client-build.mjs                  # 退出 0
wsl.exe -d Ubuntu-22.04 -- ls -ld /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract
wsl.exe -d Ubuntu-22.04 -- readlink -f …            # → 工作树
wsl.exe -d Ubuntu-22.04 -- stat -c '%i %n' …/worktrees/…/src/client.js …/plugins/dsh-goal-contract/src/client.js
wsl.exe -d Ubuntu-22.04 -- bash -c "pgrep -f 'dsh web --port 560[1]'"   # 重启前后 + 6 秒间隔两次
wsl.exe -d Ubuntu-22.04 -- tail -5 /home/fg/dsh-web-supervisor.log     # 新 token 在这里
wsl.exe -d Ubuntu-22.04 -- cat /home/fg/.dsh/storages/dsh-goal-contract/ledger/session-22cca99e-….jsonl   # 账本真读
ego-browser nodejs -e "await import('file:///C:/…/.work/t89/round-01.mjs')"   # …round-11.mjs
```

## 4. 结论（逐条 pass / fail / 未证）

| 判据 | 结果 |
| --- | --- |
| ① 被拒条目显示「为什么 + 三个下一步」，有快照原文 | **pass**（工具返回 + 面板 snapshot 原文 + 截图 shot-05） |
| ② 环境类分类正确、不写 reject | **部分 pass**：分类 = env（高置信度、面板徽标「环境失败」、明说「不算补证失败」）；**但账本里确实写了 reject** ⇒「不写 reject」不成立（F-3 / F-4） |
| ③ 复合验收预检有改写建议 | **pass**（给了拆 milestones 的具体改法 + 工具参数） |
| ④ 偏差单写账本、可读回、面板可见 | **fail**：真机账本 `kind='deviation'` **0 条**，面板无偏差单行；三条尝试路径都被 F-1 / F-2 挡住 |
| ⑤ 二审原因可执行 | **pass**（理由写明缺哪条读数 + 下一条跑 `node -v`） |
| ⑥ 页面无错误条 | **pass**（每轮面板扫描均「没有错误条」） |

**总评**：面板这一侧（①③⑤⑥）在真机上站得住；**偏差单这条链在真机上够不到**（F-1 + F-2），「环境类不占补证」这句与机制自相矛盾（F-3）。建议先修 F-1 / F-2，再补一轮真机实测验偏差单的写入与面板展开。
