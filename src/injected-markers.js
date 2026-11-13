/**
 * 宿主注入消息的**标记名单**（**全仓唯一真相**）。
 *
 * ★★ 为什么单独抽一个叶子模块（2026-11-12 t19）：
 *   这份名单以前存了**两份** —— `rules.js` 的 `HARNESS_INJECTED_MARKERS` 与
 *   `goal-card.js` 的 `INJECTED_TEXT_MARKERS`，靠一条 deepEqual 用例钉着「两边一致」。
 *   **两份真相 = 同一个 bug 要修两次**：t9 把 rules.js 那份的 `<system_`（下划线）改成
 *   `<system`（连字符能判），t11 才发现 goal-card.js 里还有第二份没改。
 *
 *   ★ 为什么不能直接让 goal-card.js `import` rules.js（**别再试这条**）：
 *     rules.js **已经** import goal-card.js（`import { CARD_CONF_MIN, findNearItem } from './goal-card.js'`）
 *     → 反向 import 就是**循环依赖**；而 rules.js 在**模块顶层**就用了 CARD_CONF_MIN
 *     （`export const ROUTE_CONF_MIN = CARD_CONF_MIN`）→ 循环初始化时那是 **TDZ 崩溃**
 *     （本仓 index.js 先 import goal-card.js，goal-card.js 先被求值 → 正好踩这条）。
 *   ⇒ 抽成**叶子模块**（本文件不 import 任何仓内模块，谁都能 import 它）就绕开了环 ✓。
 *
 * ★ 名单口径（**只保留 `<` + 单词本体，不保留尾部分隔符**）：
 *   这样 `startsWith` 对 `_` / `-` / 空格 / 直接结尾**全都成立**
 *   —— 真机上宿主注入的是 `<system-reminder>`（连字符 `-`），早期写成 `<system_`（下划线）
 *   → `'<system-reminder>'.startsWith('<system_')` 是 false → **系统提醒被当成用户原话**
 *   （害得路由闸把「用户原话」记成提醒文本，见 t9/t11）。
 *   ★ 防误伤：单词本体要足够长（system / session / tool / goal / continuum / harness 都够）；
 *   绝不能放 `<s` 这种太短的前缀。
 *
 * @type {readonly string[]}
 */
export const INJECTED_MARKERS = Object.freeze([
    // ★ 真机上原样见过的标签（**原样保留**：对账时能一眼对上，也被既有断言钉着）。
    '<goal_round',
    // ★ 单词本体（**不带尾部分隔符**）：`_` / `-` / 空格 / 直接结尾都命中。
    '<goal',
    '<continuum',
    '<harness',
    '<system',
    '<session',
    '<tool',
]);
