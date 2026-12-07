# 2026-12-07 · 托管 web 端实测：铃铛首次说明只出现一次（0.3.0 · 第 ⑦ 条）

## 日期

2026-12-07

## 版本

- 被测插件：`dsh-goal-contract` `0.3.0`（**尚未发布**；本记录只针对工作区这一份源码）
- 源码 commit：`a685b6d`
- 本轮**没有改任何源码**

## 环境

- 宿主：WSL 托管 `dsh web`（Ubuntu-22.04，端口 5601，pid 504411）
- 页面：`http://127.0.0.1:5601/?token=…`（token 读自 `/home/fg/.dsh/storages/dsh-autorestart/access.json`）
- 工具：ego-browser（Chromium）自动化，脚本 `plugins/dsh-goal-contract/.work/onboarding-verify/round-11.mjs`
- 浏览器：同一个 task space `verify bell hint web`，页面 `p1`

## 测什么（判据）

0.3.0 的 CHANGELOG 第 ⑦ 条：

> **铃铛第一次出现给一句说明。** 第一次看到铃铛时有一句话解释「模型挂起的问题在这里，点开回答」，只出现一次。

拆成四条可判定的判据：

| # | 判据 | 怎么算过 |
|---|---|---|
| ① | 清掉「已看过」标记后，那句话真的渲染出来 | DOM 里出现 `[data-role="pending-bell-hint"]`，文字含原句 |
| ② | 旁边有「知道了」按钮 | 同一节点内有 `[data-role="pending-bell-hint-dismiss"]` |
| ③ | 首次渲染后自动写成「已看过」 | `localStorage['dsh-goal-contract.bell-hint-seen']` 变成 `1` |
| ④ | **只出现一次**：再刷新就不出现 | 第二次刷新后同一选择器查不到 |

## 怎么跑

源码里 `createGoalDockEntry` 把 `BellHint` **无条件**挂在「输入框上方那一行」（`src/client.js:7831` + `:7860` 附近），
显示条件只看 localStorage 的标记：

```js
const [open, setOpen] = useState(!isPendingBellHintSeen());
if (open) markPendingBellHintSeen();   // ★ 首次渲染就立刻标记已看过
if (!open) return null;
```

所以测法是「清标记 → 刷新 → 抓那一段 → 再刷新确认消失」：

1. 打开页面，读 `localStorage['dsh-goal-contract.bell-hint-seen']`
2. `localStorage.removeItem(...)`
3. 重新 `goto` 同一个 URL（让组件重新挂载）
4. 查 `[data-role="pending-bell-hint"]`
5. 再读一次标记
6. 再 `goto` 一次，确认它不在了

## 原始读数

### 清之前

```json
{"value":"1","allKeys":["dsh-goal-contract.bell-hint-seen"]}
```

### 清掉之后

```json
{"ok":true,"now":null}
```

### 第一次刷新后，DOM 里找到了这一段

```json
{
  "found": true,
  "text": "模型挂起的问题在这里，点开回答知道了",
  "visible": true,
  "rect": { "x": 400, "y": 284, "w": 120, "h": 70 },
  "html": "<div data-role=\"pending-bell-hint\" style=\"box-sizing: border-box; width: 100%; min-width: 0px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 2px 0px;\"><span style=\"font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary);\">模型挂起的问题在这里，点开回答</span><button type=\"button\" class=\"gb-focus\" data-role=\"pending-bell-hint-dismiss\" style=\"flex: 0 0 auto; min-height:"
}
```

> 文字串「模型挂起的问题在这里，点开回答**知道了**」= 那句说明 + 按钮文字，两者在同一个节点内。

### 刷新之后标记被自动写成

```
"1"
```

### 再刷新一次

```json
{"stillThere":false,"text":null}
```

## 结论

| # | 判据 | 结果 | 依据 |
|---|---|---|---|
| ① | 清标记后那句话真的渲染出来 | ✅ **过** | `text` 里是「模型挂起的问题在这里，点开回答」，`visible: true`，占位 120×70 @ (400,284) |
| ② | 旁边有「知道了」按钮 | ✅ **过** | 同一节点内有 `button[data-role="pending-bell-hint-dismiss"]`，按钮文字「知道了」也在 `text` 里 |
| ③ | 首次渲染后自动写「已看过」 | ✅ **过** | 标记值由 `null` 变 `"1"` |
| ④ | 只出现一次 | ✅ **过** | 第二次刷新 `stillThere: false` |

**四条全过 ⇒ 0.3.0 第 ⑦ 条「铃铛首次说明只出现一次」在托管 web 端验过。**

## 证据文件

- 截图：`C:/Users/Administrator/ego/goal-contract-web-02/shot-07-bell-hint.png`（本机，未入库）
- 探针脚本：`plugins/dsh-goal-contract/.work/onboarding-verify/round-11.mjs`（未入库）
- 源码对照：`src/client.js:6329`（`PENDING_BELL_HINT` 常量）、`:6331`（localStorage key）、`:6385-6435`（组件本体）、`:7831`（挂载处）

## 限制

1. **只验了「清掉标记后首次出现」这一条路径。** 真·第一次装插件时（localStorage 里从来没有过这个键）走的是同一条分支（`getItem !== '1'`），但本记录没从零装一遍。
2. **只验了托管 web 端。** 桌面端没单独跑；这条逻辑在浏览器端（`client.js`），两端共用同一份代码，但桌面端本轮没实测。
3. **测试过程中把 web 实例的「已看过」标记清掉又重新写成了 `1`**，最终状态与开始时一致（都是 `1`），没有留下副作用。
4. **没有对待答问题做任何操作**：那句话的显示与「有没有待答问题」无关（组件无条件挂载），所以本记录不声称验证了铃铛本身的行为。
