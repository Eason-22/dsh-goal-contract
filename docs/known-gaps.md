# 已知缺口（扫出来但这次没修的）

> 这份清单只记**已经确认为真、但这次决定不修**的东西。
> 每条都写清：怎么发现的、为什么现在不修、修的时候要注意什么。
> 下次翻到这里，不用重新取证。

---

## 1. `client.js` 里三个 state 定义了却没接进界面

**怎么发现的**：跑 `dsh-quality-gate` 的孤立状态扫描器

```bash
cd plugins/dsh-quality-gate
node scan/scan-orphan-usestate.mjs
# 输出：orphan-usestate: 0 / raw-suspect: 3
```

**三处**（全在 `plugins/dsh-goal-contract/src/client.js`）：

| 行 | state | 注释承诺的功能 | 实际 |
|---|---|---|---|
| 8828 | `expandedPaths` | 「允许 / 禁止两行的路径清单**默认收起来**（动辄几十条，占满一屏）」 | 除定义处，全文**零引用** → 折叠没做 |
| 8843 | `syncBusy` | 「只有明确是 true 才算忙」 | **零引用** → 同步中状态没进界面 |
| 8844 | `syncError` | 「同步出错时显示消息」 | **零引用** → 同步失败静默 |

**为什么确认是真缺口、不是误报**：

同文件里 `copyHint` 是同一套写法（`copyHintRaw` + 派生值 `copyHint`），但它在 9852 / 9860 行**被真正用到了**。
而这 3 个：`setter` 调用次数 0，派生值引用次数 0。**两半都缺。**

### 根因：不是三次手误，是同一个模式跨两次提交

查了 git 历史（`git log -S <变量名> -- src/client.js`）：

| state | 引入提交 | 那次提交的信息里写着 |
|---|---|---|
| `expandedPaths` | `e79c3f7` | feat(status): goal_status dashboard + **path collapse** + ledger gate fix |
| `syncBusy` | `6250c58` | feat(panel): **旧界面收敛**到只余台账 + 设置页二选一 + 待办合列 |
| `syncError` | `6250c58` | 同上 |

两次提交都在**提交信息里明确承诺了这个功能**，但代码里只加了 state 声明就停了 —— 渲染那半没写。

**共同点**：
- 都是 `xxxRaw` + 派生值模式（为了兼容「假 React 只喂固定几个状态」）；
- 都在 `GoalPanel` 组件内（`function GoalPanel(props)` 从 8718 行开始）；
- 都是「**声明 state 容易、接进渲染难**」，于是每次都只完成了容易的那半。

**所以修的时候别当成三件事**：先补 `syncBusy` / `syncError`（同一提交引入、同一类改动，只是把已有值塞进界面），
`expandedPaths` 单独一张单（它要动折叠展开的渲染逻辑，跟那两个不同量级）。

**为什么现在不修**：

1. 目标里的 13 步改造还没 100% 收口（卡在「③ 真机触发」那条等自然发生），此时插新功能会让「改造」和「补功能」混在一起，事后分不清哪条改动属于哪件事；
2. `client.js` 已经 **10748 行**。上次「面板整块空白」就是在这个文件里连续排查八个静态方向才定位到 —— 改它的风险不在改动本身，而在**改坏了不容易发现**；
3. 这三个都是「功能没做完」，不是「坏了」，急着修不会让现状更差。

**修的时候要注意什么**：

- **三个里 `syncError` 最该先修** —— 它是唯一「不显示等于误导用户」的：同步失败了，界面看着却像成功。
- `expandedPaths` 要动渲染逻辑（折叠展开），`syncBusy` / `syncError` 只是把已有值塞进界面，工作量差一个量级。
- 改之前先按 `AGENTS.md` §9 确认宿主加载的是软链；改完必须走 `codekg_workflow` start/finish。
- **别只看单测全绿** —— 这个文件的历史坑就是单测用的是「假渲染器」（只记录结构、不抛真错），真实渲染异常兜不住。要么上真渲染测试，要么 UI 真机看一遍。

---

## 3. ③ 文本重复：已实现、已测试、**但开关是关着的**（所以真机验不了）

**事实**（`~/.dsh/storages/dsh-goal-contract/stuck-config.json`）：

```json
"interrupt": {
  "toolFail":  { "enabled": false, "max": 6 },
  "loop":      { "enabled": false, "max": 3 },
  "textRepeat":{ "enabled": false, "max": 10 }
}
```

**三个检测器全是 `enabled: false`**，`mode.txt` 是 `full`（总开关正常）。

**这意味什么**：`enabled !== true` 时 `max` 返回 `Infinity` → 计数器永不达标 → 整条流一字不改透传。
**所以「等它自然触发」等不到 —— 关着就永远不会触发。**

**结论**：验收第 2 条的「截断后会话保持存活、可直接继续」这一项，**在开关打开前无法真机验证**。
代码（`src/stream-breaker.js`）、测试（13 例全绿）、宿主加载（哈希一致）都已就位，
缺的只是「把它打开跑一次」。

**为什么关着**：用户 2026-11-27 明确说「我刚刚已经把这个文字重复的这个强制停止功能先关掉了，
你先测另外两个功能」—— 是**有意关闭**，不是遗漏。

**要验这条只需**：把 `interrupt.textRepeat.enabled` 改成 `true`（`max` 建议保持 60，对方标定值）。
**但不要为了验它把 `max` 调低** —— 那会制造真实误伤，比「没验过」代价更大。



**这条不是本仓的缺口，是扫描器的判据缺口。** 记在这里是因为它是上面那 3 个被漏掉的原因。

### 判据现状

`plugins/dsh-quality-gate/scan/scan-orphan-usestate.mjs` 第 449–456 行：

```js
const occurrences = countWord(code, setterName)
// 出现次数 === 1 → 只剩声明那一处 → 从没被调用过
if (occurrences !== 1) continue
...
if (valueName.endsWith('Raw')) rawSuspects.push(item)   // ← 只看名字
else orphans.push(item)
```

脚本注释（第 61–63 行）写的理由：

> value 名以 `Raw` 结尾的单独列进 raw-suspect，**不算错**
> （这类常见于「外部值 → 派生只读」，setter 本来就不该用）

### 盲区在哪

**两个桶里的东西证据强度完全一样** —— 都是「setter 出现次数 = 1，即从声明后从没被调用」。唯一区别是变量叫不叫 `Raw`。

「派生只读」这个假设对**一部分**情况成立。但我们的 3 个正好反着：

| 变量 | setter 调用 | 派生值被读 | 实际 |
|---|---|---|---|
| `copyHint`（正常对照） | 多次 | 2 次 | ✅ 压根不会进桶 |
| `expandedPathsRaw` | **0** | **0** | ❌ 折叠功能没做 |
| `syncBusyRaw` | **0** | **0** | ❌ 同步状态没接 |
| `syncErrorRaw` | **0** | **0** | ❌ 同步失败静默 |

关键：**能进桶就说明 setter 是 0 调用** —— 命名只是把「错」降级成「提示」，证据没变弱。

代价已经量化：这次扫出 `orphan-usestate: 0`，看起来一片干净，实际藏着 3 个真缺口。

### 建议改法（**没有实施**，因为要改 `dsh-quality-gate` 的共享判据，需先获授权）

把判据从一维（命名）改成二维（命名 + 派生值有没有被读）：

- `Raw` 且**派生值被读过** → 放行（现在的行为是对的，「外部值→只读派生」）
- `Raw` 但**派生值一次没被读** → 与 `orphans` 同等待遇（setter 不用 + 值也不用 = 纯死代码）

**动手前必须知道的两件事**：

1. 脚本自带对照组夹具 `.tmp-orphan-usestate-fixture/`，6 个 useState 覆盖 6 种情况，其中 `setDataRaw` 期望落在 raw-suspect。**改判据会动到这个期望**，必须同步改夹具与期望值，否则规则自检会假绿。
2. `dsh-quality-gate` 的 `rules/no-orphan-usestate.rule.json` 是 `against: "dsh-quality-gate"` 的活规则，改扫描器就是改所有跑这条规则的人的产出 —— 属于「改别人在用的共享流程」。



| 东西 | 状态 |
|---|---|
| `sweepOrphanHolds`（清孤立写锁） | 已存在并接线（`index.js:5997`） |
| `ledger.js` 的 `removedOrphans`（清孤立目标目录） | 已存在 |
| `dsh-quality-gate` 的 `no-orphan-usestate` 规则 | 已注册为 6 条规则之一，实跑通过（扫 1041 文件、退出码 0） |
