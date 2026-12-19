/**
 * 「欠账清单」的核心数据模型与自动检查项。
 *
 * ★ 这个模块**不依赖账本**（不 import ledger.js）：它只认「账本条目」这种
 *   普通对象，所以账本那边反过来 import 它 —— 依赖只有一个方向，不会绕圈。
 *
 * ── 四类欠账（白名单，别处一律从这里派生） ─────────────────────────────────
 *   - `promise`（承诺）：说过要做、还没做的那件事（"我一会儿把 README 补上"）。
 *   - `owed`（欠交付）：答应别人的交付物（"周三前给你那版方案"）。
 *   - `loose-end`（尾巴）：没收口的零碎（"那个开关还没调回来"、"CI 还红着"）。
 *   - `temp-file`（临时文件）：本会话写出来、还没收拾的临时物。
 *
 * ── 三条硬规矩 ─────────────────────────────────────────────────────────────
 *   1. **证据必填**：欠账必须有可核对的位置（路径 / 命令 / 链接），没有就不记。
 *   2. **临时文件只认本会话**：只收「本会话工具调用里出现过的写入路径」，
 *      绝不扫描、绝不列别的会话或用户自己的文件；删除仍由用户确认。
 *   3. **账本只追加**：欠账的每一次变化都落一条账本条目，状态是**算出来的**。
 *
 * ── 五个客观自动检查项 ─────────────────────────────────────────────────────
 *   每项都只按**真实状态**判定，且每项都能给出**可核对的路径或命令**：
 *     ① `git-dirty`     git 有未提交改动        → `git status --porcelain`
 *     ② `git-unpushed`  已提交未 push          → `git log --branches --not --remotes --oneline`
 *     ③ `version-bumped`版本变了但没发版记录    → `package.json` + `git tag --list`
 *     ④ `temp-leftover` 本会话写过的临时路径还在 → 该路径本身
 *     ⑤ `tool-failed`   最近有失败的工具调用    → `tools/result` 的 isError
 *
 * @module dsh-goal-contract/debts
 */

/**
 * ★★ t48：**本地版** `isVanishedTempDebt`（原先是从 `./rules.js` 静态导入）。
 *
 * 为什么要复制一份：`debts → rules → ledger → debts` 是一条**循环依赖**，而
 * `ledger.js` 在模块顶层就读 `LEDGER_DEBT_KINDS`（本文件的导出）。于是「入口先求值
 * debts」的那条路径必踩 TDZ：
 *
 *     ReferenceError: Cannot access 'LEDGER_DEBT_KINDS' before initialization
 *
 * 真机上 `node --test test/promise-capture.test.mjs` / `test/promise-noise.test.mjs`
 * 单独跑就是这么挂的（t46 的 `closed.test.mjs` 是同一个病）。把这条边从 debts 侧
 * 断掉，`import './debts.js'` 作为入口就安全了，其它模块（`ledger → debts`、
 * `client → ledger → debts`）的求值顺序一点没变。
 *
 * ★ 逻辑与 `rules.js` 里的同名函数**逐字一致**；那边仍然是权威实现，本副本只用于
 *   本文件的 `tempFileDebtsToClear`。改规则时两处一起改（`temp-file-gone.test.mjs`
 *   会盯着行为）。
 *
 * @param {any} debt 一条归约后的欠账。
 * @param {(target: string) => boolean} exists 路径还在吗。
 * @returns {boolean}
 */
function isVanishedTempDebt(debt, exists) {
    if (!debt || typeof debt !== 'object') return false;
    if (debtTypeOf(debt) !== 'temp-file') return false;
    if (String(debt.status ?? '') === 'done') return false;
    const target = String(debt.evidence ?? '').trim();
    if (target === '') return false;
    if (typeof exists !== 'function') return false;
    try {
        return exists(target) !== true;
    } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        return false;
    }
}
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 四类欠账（**白名单**：白名单外的值一律丢弃，不许瞎显示）。
 *
 * ★ 为什么是常量而不是散落的字符串：面板、工具参数、账本归约、注入简报
 *   四处都要用同一份 —— 写散了就迟早对不上（对不上的后果是「模型记了一条，
 *   面板看不到，拦的时候又报不出来」）。
 */
export const DEBT_KINDS = Object.freeze(['promise', 'owed', 'loose-end', 'temp-file']);

/**
 * ★★★ t217（F1）：**面板与工具共用的那几句文案，只允许有一份**。
 *
 * ★ 为什么要有这些常量：它们同时出现在
 *   ① 服务端（本文件抛错 → 工具结果里模型看得到）
 *   ② 面板（`src/client.js` 的 `DEBT_ERROR_TEXT` 文案表 / 欠账锁说明 → 用户看得到）
 *   以前两处各写一份字面量，而「文案单源」那道守卫只扫「工具说明 + 参数树 + 导出常量」
 *   ⇒ 面板那份与 handler 内联那份都**不在面上** ⇒ 手抄看不见（t217 F1 点名的就是这 2 处）。
 *   现在它们从本模块导出，面板 import 同一份（客户端产物构建时内联成字面量）。
 *
 * ★ 为什么住在 `debts.js`：本模块是**叶子**（只 import Node 内置模块）——
 *   面板与服务端都能安全 import 它，不会成环、也不会把整棵服务端依赖拖进浏览器产物
 *   （构建段把这条 import 换成字面量，模块本身不进产物）。
 */
export const DEBT_ERROR_CONTENT_EMPTY = '欠账内容不能为空';

/** 证据必填那一条（服务端抛错 + 面板文案表共用）。 */
export const DEBT_ERROR_EVIDENCE_REQUIRED = '证据必填：写清这条欠账在哪里能核对（路径 / 命令 / 链接）';

/**
 * 欠账锁的**局限**如实说（工具结果 + 面板说明共用同一句）。
 *
 * ★ 这句话必须两边一字不差：模型读到的是它，用户在面板上看到的也是它 ——
 *   一处改了另一处不改，就是「对同一个限制给出两种说法」。
 */
export const DEBT_LOCK_SHELL_BYPASS_NOTE = '只有 write / edit 这类带 file_path 的工具会被拦；在 bash / pwsh 里跑脚本改文件绕得过锁（没有物理强制层）。';

/**
 * ★★ 「异常提醒」的**类型**（2026-11-26 用户拍板）。
 *
 * 用户原话：
 *   「类型不要叫欠账，加一个类型叫异常提醒就行了，这种就是纯提醒，不用处理，
 *     用户看了想处理的话自行去处理就好了，就在结尾清账的时候提醒一嘴就好了」
 *
 * ★ 它与四类欠账**并列**，但**不是欠账**：
 *   · 不进「还有 N 条没清」的计数（那是欠账数，不是提醒数）；
 *   · 不挡收尾（goal_complete / 归档）；
 *   · 不要求清账（用户想处理可以自行处理；用 note 让它消失也行）。
 * ★ 所以它**不进** {@link DEBT_KINDS}（那份白名单是「欠账类型」，
 *   账本的欠账载荷也只放行这四个 —— 写了别的名字，整条载荷会被丢掉，
 *   证据 / 检索锚点 / 时刻全丢）。
 */
export const ANOMALY_KIND = 'anomaly';

/**
 * 面板载荷**放行**的类型（白名单 ∪ 异常提醒）。
 *
 * ★ 为什么要有这份「并集」（2026-12-02 task-34 真机读数）：
 *   面板第 2 列那个「异常提醒（纯提醒，不用处理）」分组**从上线起一直是空的** ——
 *   服务端 `buildDebtsPayload` / `buildWaivedDebtsPayload` 两处都按
 *   `DEBT_KINDS.includes(type)` 过滤，而 `ANOMALY_KIND` **不在**那四类里
 *   ⇒ 异常提醒被整条 continue 掉 ⇒ 面板一条都拿不到。
 * ★ 为什么**不**把 `anomaly` 塞进 {@link DEBT_KINDS}：
 *   `DEBT_KINDS` 是「欠账类型」的白名单，它同时管着**账本欠账载荷**与
 *   **`note` 工具 output.schema 的 enum** —— 把 anomaly 塞进去，
 *   2026-11-28 那次「越界 → 整只工具报废」的事故就会重演
 *   （那条主清单的 kind enum 只放行四类欠账，混进 anomaly 整次输出被判 invalid）。
 * ★ 所以这里取**并集**：`DEBT_KINDS`（四类欠账）∪ `{ ANOMALY_KIND }`（异常提醒）。
 *   · 白名单过滤**仍在**（不认识的类型照旧丢掉 —— 载荷层不做显示决策，但也不放脏数据）；
 *   · 异常提醒能进载荷 → 面板那个分组终于有内容；
 *   · 异常提醒**仍然不是欠账**：不进「还有 N 条没清」（见 {@link openDebts}）。
 */
export const DEBT_PAYLOAD_KINDS = Object.freeze([...DEBT_KINDS, ANOMALY_KIND]);

/**
 * 异常提醒的**默认 check id**（模型自己记的提醒用它）。
 *
 * ★ 身份靠 `check` 认（不是靠类型）—— 见 {@link isAnomalyDebt}。
 */
export const ANOMALY_CHECK_ID = 'tool-anomaly';

/**
 * 自动检查项产出的「这个工具可能坏了」那条的 check id。
 *
 * ★ **沿用老 id**（不新造）：历史账本里那几条就是靠它归类的，
 *   换 id 就认不出来（老记录会被当成普通欠账继续挡路）。
 */
export const TOOL_ANOMALY_CHECK_ID = 'tool-failed-broken';

/**
 * 「文本重复被拦下」那条**异常提醒**的 check id（2026-11-28）。
 *
 * ★ 为什么单独一个 id：这条不是「工具坏了」，是**轮次控制**拦下的输出重复 ——
 *   共用旧 id 的话，面板上分不清是哪种异常。
 * ★ 身份靠 `check` 认（见 {@link isAnomalyDebt} 与 `reduceDebts`）：
 *   所以这个 id **必须**在这两处的 check 白名单里登记 ——
 *   不登记的话，这条读回来既不算异常提醒，又因为落盘时类型留空而**整条消失**
 *   （比看不见更糟：用户连「被拦过」都不知道）。
 */
export const TEXT_REPEAT_ANOMALY_CHECK_ID = 'text-repeat-interrupted';

/**
 * 「文本重复**软提醒**」那条的 check id（2026-12-08，用户口径「提前 5 次提醒」）。
 *
 * ★ 为什么与 {@link TEXT_REPEAT_ANOMALY_CHECK_ID} 分开：
 *   那一条是**已经截断了**（红条「⚠️ 已强制打断」）；
 *   这一条是**还没截断**、只是提前提醒了一次 —— 混用同一个 id 会让面板说
 *   「已强制打断」而实际什么都没打断（用户报过障：提示与事实对不上）。
 *   ★ 分开之后：这条只落在面板的「异常提醒（纯提醒，不用处理）」那一组，
 *   **不会**进红条（红条只认 client.js 的 INTERRUPT_CHECK_IDS 那四个 id）。
 * ★ 身份靠 `check` 认（见 {@link isAnomalyDebt} 与 {@link reduceDebts}）——
 *   所以这个 id **必须**在那两处的 check 白名单里登记，
 *   不登记的话这条读回来既不算异常提醒、又因类型留空而**整条消失**。
 */
export const TEXT_REPEAT_WARNING_CHECK_ID = 'text-repeat-warning';

/**
 * 「工具连续失败被拦下」那条**异常提醒**的 check id（2026-12-02）。
 *
 * ★ 为什么单独一个 id：三种强制打断（文本重复 / 工具连续失败 / 循环检测）是**三件事**，
 *   共用一个 id 的话，面板上分不清这次是被哪一种拦下的。
 * ★ 身份靠 `check` 认（见 {@link isAnomalyDebt} 与 {@link reduceDebts}）——
 *   异常提醒落盘时**类型是留空的**（见 normalizeDebtInput：type 只放行四类欠账类型），
 *   所以这个 id **必须**在那两处的 check 白名单里登记；
 *   不登记的话，这条读回来既不算异常提醒，又因为类型留空而**整条消失**。
 */
export const TOOL_FAIL_ANOMALY_CHECK_ID = 'tool-fail-interrupted';

/**
 * 「循环检测（原地打转）被拦下」那条**异常提醒**的 check id（2026-12-02）。
 *
 * ★ 同 {@link TOOL_FAIL_ANOMALY_CHECK_ID}：身份靠 check 认，
 *   必须在 {@link isAnomalyDebt} 与 {@link reduceDebts} 的白名单里登记。
 */
export const LOOP_ANOMALY_CHECK_ID = 'loop-interrupted';

/**
 * 「空转拦截（已停下）」那条**异常提醒**的 check id（2026-12-07）。
 *
 * ★ 同 {@link TOOL_FAIL_ANOMALY_CHECK_ID}：身份靠 check 认，
 *   必须在 {@link isAnomalyDebt} 与 {@link reduceDebts} 的白名单里登记 ——
 *   不登记的话，这条读回来既不算异常提醒，又因为类型留空而**整条消失**
 *   （面板「异常提醒」分组与 note 里都读不到它）。
 * ★ `src/index.js` 里有一份**同名同值**的常量（写入侧用），
 *   两处必须永远相等 —— 由 `test/idle-anomaly-registration.test.mjs` 钉死。
 */
export const IDLE_INTERRUPT_CHECK_ID = 'idle-interrupted';

/**
 * 异常提醒的**一句话说明**（面板分组标题 / 收尾文案共用）。
 */
export const ANOMALY_HINT = '纯提醒：不用清账、不挡收尾；想处理可以自行处理。';

/**
 * 这个值是不是「异常提醒」这个类型。
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isAnomalyKind(value) {
    return value === ANOMALY_KIND;
}

/**
 * ★★★ 欠账条目的**类型字段名**：`type` 是唯一口径，`kind` 只作旧形状的兜底
 *   （2026-12-04 task-25「欠账字段名统一」——**只改名，不改语义**）。
 *
 * ★ 为什么要有这个函数（同一份数据两个名字的病）：
 *   欠账条目以前**同一个类型写了两遍**（`type` + `kind`，值一样），读代码的人
 *   要来回对照，改动时很容易只改一边 —— 一改就出现「写进去的读不出来」。
 *   这里把口径**写死成一处**，谁读欠账类型都走它：
 *
 *   ① **欠账条目**（一条欠账 = `{id, type, content, evidence, …}`）：
 *      类型字段统一叫 **`type`**（promise / owed / loose-end / temp-file / anomaly）。
 *      · 产出侧：**只写 `type`**（`kind` 那份已删）；
 *      · 读取侧：**两个名字都认**（`type` 优先、`kind` 兜底）
 *        —— 兼容磁盘上的旧账本与旧调用方。
 *
 *   ② **账本条目自己的 `kind`**（`owe` / `settle` / `archive-blocked` / …）：
 *      那是「这条账本记录做了什么」的**动作类别**，**不是欠账的类型**，
 *      跟欠账条目没有字段名冲突 —— 保持原样，**一个字不动**。
 *      （另有一处模型侧工具输出把欠账类型叫 `kind`：`note` 的 output schema，
 *        在 src/tools.js 里 —— **另一个文件、另一层口径**，本单不动。）
 *
 * @param {any} debt 欠账条目 / 欠账载荷 / 欠账输入。
 * @returns {string} 欠账类型（空串 = 没有类型）。
 */
function debtTypeOf(debt) {
    if (!debt || typeof debt !== 'object') return '';
    const type = String(debt.type ?? '');
    if (type !== '') return type;
    return String(debt.kind ?? '');
}

/**
 * 这条记录是不是**异常提醒**（不是欠账）。
 *
 * 判据三条（任一命中即是）：
 *   ① 类型就是 `anomaly`（新记的）；
 *   ② `check` 是提醒 id（`tool-anomaly` / `tool-failed-broken`）；
 *   ③ **历史口径**：内容带「可能坏了」且类型是欠账类型（loose-end）或空
 *      —— 老账本里那几条就是这么写的，**读取时重新归类**（不是丢弃）。
 *
 * @param {any} debt 欠账 / 提醒记录。
 * @returns {boolean}
 */
export function isAnomalyDebt(debt) {
    if (!debt || typeof debt !== 'object') return false;
    const type = debtTypeOf(debt).trim();
    if (type === ANOMALY_KIND) return true;
    const check = String(debt.check ?? '').trim();
    if (check === TOOL_ANOMALY_CHECK_ID || check === ANOMALY_CHECK_ID) return true;
    // ★ 2026-11-28：文本重复被拦下的那条（专属 check id）也是异常提醒。
    if (check === TEXT_REPEAT_ANOMALY_CHECK_ID) return true;
    // ★ 2026-12-08：文本重复的**软提醒**（提前 5 次，还没截断）也是异常提醒。
    if (check === TEXT_REPEAT_WARNING_CHECK_ID) return true;
    // ★ 2026-12-02：另两种强制打断被拦下的那两条同样是异常提醒。
    if (check === TOOL_FAIL_ANOMALY_CHECK_ID || check === LOOP_ANOMALY_CHECK_ID) return true;
    // ★ 2026-12-07：空转拦截（已停下）那条同样是异常提醒。
    if (check === IDLE_INTERRUPT_CHECK_ID) return true;
    const content = String(debt.content ?? '');
    return content.includes('可能坏了') && (type === '' || type === 'loose-end');
}

/**
 * 欠账的三个状态。
 *
 * - `open`：欠着（默认）。
 * - `doing`：已经在做了。
 * - `done`：清掉了。
 */
export const DEBT_STATES = Object.freeze(['open', 'doing', 'done']);

/**
 * `note` 的**清账动作**（白名单）。
 *
 * - `done`：清掉了。
 * - `doing`：标记为「在做了」。
 * - `reopen`：**撤销**清账（重新打开）。
 * - `waive`：**豁免**（「我认了，保留」）—— 用户/模型明确表示这条不用再追了。
 *   ★ 豁免会**留痕**（谁、什么时候、为什么都进账本），并且**可以撤销**
 *   （`reopen` 把它重新打开）。临时文件类欠账有了这条出口 ——
 *   不必非得删掉文件才能过闸。
 *
 * ★★ t35（低-9，名字撞车提醒）：这里的 `reopen` 是**欠账撤销清账**，
 *   与**目标**那边的 `restart`（恢复目标）**不是一件事** —— 两个词都叫「再来一次」，
 *   但一个开的是一条欠账、一个开的是整个目标。改这里之前先看清自己在改哪一条。
 */
export const DEBT_SETTLE_ACTIONS = Object.freeze(['done', 'doing', 'reopen', 'waive']);

/**
 * 豁免（waive）时**必须写清的理由**的最少字数。
 *
 * ★ 豁免是「我认了」的表态 —— 没有理由的豁免等于凭空消失一条账。
 */
export const DEBT_WAIVE_REASON_MIN = 4;

/** 欠账类型的**中文标签**（面板与注入简报共用）。 */
export const DEBT_KIND_LABELS = Object.freeze({
    promise: '承诺',
    owed: '欠交付',
    'loose-end': '尾巴',
    'temp-file': '临时文件',
    // ★ 异常提醒**不是欠账**（2026-11-26 用户拍板）：标签不一样，账也不一样算。
    anomaly: '异常提醒',
});

/**
 * 每条欠账的**来源标签**（面板上要能看出「这条是谁记的」）。
 *
 * - `auto`：机器自动检查发现的 → 显示**那项检查的中文名**。
 * - `model`：模型记的 → 「我记的」。
 * - `panel`：用户在面板上加的 → 「我加的」。
 */
export const DEBT_SOURCE_LABELS = Object.freeze({
    model: '我记的',
    panel: '我加的',
});

// ── ★★ task-126：承诺记**两本**（用户说的 / 助手说的）──────────────────────
//
// ★ 为什么要分两本（真机查实，docs/measurements/2026-12-06-promise-capture-realmachine.md）：
//   规则层抓候选句时，助手自己说的话（`I'll look at that edge case later`）也会被当成
//   **用户的承诺**记进账本 —— 用户在面板上看到的是「机器从你的话里抓到的承诺」，
//   可那句话明明是助手说的。用户拍板：**两本分开记、互不判重、面板可区分**。
//
// ★ 怎么存（**不许新增账本字段** —— 账本条目会流进工具 output schema 的嵌套严格节点，
//   新增键漏声明会让整个工具每次调用都报废）：用**已有的 `source` 字段加取值**。
//   · `auto`          = 规则层 · **用户说的**（原来就是这个值，语义不变）；
//   · `auto-assistant` = 规则层 · **助手说的**（新增取值）；
//   历史旧值（model / panel / system）一个都不炸。

/** 规则层 · 用户说的那一条。 */
export const DEBT_PROMISE_SOURCE_USER = 'auto';

/** 规则层 · 助手说的那一条（新增取值）。 */
export const DEBT_PROMISE_SOURCE_ASSISTANT = 'auto-assistant';

/** 助手那一本的中文来源标签（面板上要一眼分清是谁说的）。 */
export const DEBT_PROMISE_ASSISTANT_LABEL = '机器从助手的话里抓到的承诺';

/**
 * 账本欠账 `source` 字段的**全部合法取值**（守卫测试拿它当「允许集合」）。
 *
 * ★ 为什么要有这张表：产出侧的取值必须落在工具 output schema 允许的集合里，
 *   否则宿主判 invalid output，整只工具每次调用都报废。
 *   （schema 那边 `source` 声明的是 `{type:'string'}`，没有 enum —— 哪天有人加了 enum，
 *   这张表就会与它对不上，守卫测试当场变红。）
 */
export const DEBT_SOURCE_VALUES = Object.freeze([
    DEBT_PROMISE_SOURCE_USER,
    DEBT_PROMISE_SOURCE_ASSISTANT,
    'model',
    'panel',
    'system',
]);

/** 两本的名字：用户说的 / 助手说的。 */
export const PROMISE_BOOK_USER = 'user';
export const PROMISE_BOOK_ASSISTANT = 'assistant';

/**
 * 一条欠账属于**哪一本**（按它的 `source` 判）。
 *
 * ★ 口径：只有 `auto-assistant`（规则层 · 助手说的）算助手那一本；
 *   其余（`auto` / `model` / `panel` / 空）都算**用户**那一本 ——
 *   模型记的、面板上加的，说的都是**用户自己的承诺**，跟规则层从用户话里抓的是同一本。
 *
 * @param {unknown} source 欠账的 `source` 字段。
 * @returns {'user'|'assistant'} 本子。
 */
export function promiseBookOf(source) {
    return String(source ?? '').trim() === DEBT_PROMISE_SOURCE_ASSISTANT
        ? PROMISE_BOOK_ASSISTANT
        : PROMISE_BOOK_USER;
}

/**
 * 这一本该写什么 `source` 值（落账时用）。
 *
 * @param {unknown} book 本子（'user' / 'assistant'）。
 * @returns {string} `source` 取值。
 */
export function promiseSourceOfBook(book) {
    return String(book ?? '').trim() === PROMISE_BOOK_ASSISTANT
        ? DEBT_PROMISE_SOURCE_ASSISTANT
        : DEBT_PROMISE_SOURCE_USER;
}

/**
 * 账本里「欠账事件」的条目类型（**白名单**）。
 *
 * ★ `archive-blocked` / `complete-blocked`：两个**出口被拦**的留痕
 *   （归档被拦 / 标完成被拒）—— 它们不是欠账（不进未清清单），
 *   但必须**在面板上看得见**（用户要知道「刚才为什么没关掉」）。
 */
export const LEDGER_DEBT_KINDS = Object.freeze([
    'owe', 'settle', 'archive-blocked', 'complete-blocked', 'brief',
]);

/** 五个自动检查项的 id（**白名单**：面板与注入简报都按这份渲染）。 */
export const AUTO_CHECK_IDS = Object.freeze([
    'git-dirty',
    'git-unpushed',
    'version-bumped',
    'temp-leftover',
    'tool-failed-broken',
]);

/** 自动检查项的中文名。 */
export const AUTO_CHECK_LABELS = Object.freeze({
    'git-dirty': 'git 有未提交改动',
    'git-unpushed': '已提交未 push',
    'version-bumped': '版本变了但没发版记录',
    'temp-leftover': '本会话写过的临时路径仍存在',
    'tool-failed': '最近有失败的工具调用',
    'tool-failed-broken': '工具异常提醒（这个工具可能坏了）',
    // ★ 2026-11-28：文本重复被拦下的那条（专属 check id，见 TEXT_REPEAT_ANOMALY_CHECK_ID）。
    'text-repeat-interrupted': '文本重复被拦截（已截断本轮）',
    // ★ 2026-12-02：另两种强制打断（工具连续失败 / 循环检测）被拦下的那两条。
    'tool-fail-interrupted': '同一个工具连续报同一个错被拦截',
    // ★ 2026-12-07：空转拦截（已停下）被拦下的那一条。
    'idle-interrupted': '空转被拦截（已停下）',
    'loop-interrupted': '循环检测被拦截（原地打转）',
});

/** 欠了多久开始**标黄**（24 小时）。 */
export const DEBT_AGE_WARN_MS = 24 * 60 * 60 * 1000;

/** 欠了多久开始**标红**（72 小时）。 */
export const DEBT_AGE_ERROR_MS = 72 * 60 * 60 * 1000;

/** 欠账内容的最大长度（截断用；证据另算）。 */
export const DEBT_CONTENT_MAX = 400;

/** 证据的最大长度（截断用）。 */
export const DEBT_EVIDENCE_MAX = 400;

/** `check`（哪个自动检查项发现的）的最大长度（截断用）。 */
export const DEBT_CHECK_MAX = 64;

/**
 * `milestone`（这条欠账并入了哪条验收/里程碑）的最大长度（截断用）。
 *
 * ★ 用户既可能写验收条序号（`"3"`），也可能写验收标题原文 —— 所以给到 120 字。
 */
export const DEBT_MILESTONE_MAX = 120;

/**
 * 这个值是不是认识的欠账类型。
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isDebtKind(value) {
    return DEBT_KINDS.includes(value);
}

/**
 * 这个值是不是认识的欠账状态。
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isDebtState(value) {
    return DEBT_STATES.includes(value);
}

/**
 * 这个值是不是认识的清账动作。
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isSettleAction(value) {
    return DEBT_SETTLE_ACTIONS.includes(value);
}

/**
 * 生成一条欠账的 id（**确定性**：同一会话里序号 + 时刻 → 可复算、可断言）。
 *
 * @param {number} seq 本会话已有多少条欠账（从 1 开始）。
 * @param {number} at 记录时刻（epoch 毫秒）。
 * @returns {string}
 */
export function makeDebtId(seq, at) {
    const n = Number.isFinite(Number(seq)) && Number(seq) > 0 ? Math.floor(Number(seq)) : 1;
    const stamp = Number.isFinite(Number(at)) && Number(at) > 0 ? Math.floor(Number(at)) : 0;
    return `d${n}-${stamp.toString(36)}`;
}

/**
 * 归一化一条欠账的输入（**非法就抛错**，由调用方转成可读中文）。
 *
 * ★ 三条校验都在这里收口：类型必须在白名单里、内容不能空、**证据不能空**
 *   （证据必填 —— 没有可核对的位置就不算一条欠账）。
 *
 * @param {any} input 原始输入。
 * @returns {{type: string, content: string, evidence: string, dueHint: string, check: string, milestone: string}}
 */
export function normalizeDebtInput(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('欠账必须是一个对象');
    }
    const type = debtTypeOf(input);
    // ★ 异常提醒（2026-11-26 用户拍板）：**不是欠账** —— 类型走 `anomaly`，
    //   但落盘时**类型留空**（账本的欠账载荷白名单只放行四类欠账类型，
    //   写了别的名字整条载荷会被丢掉 —— 证据 / 检索锚点 / 时刻全丢）。
    //   身份靠 `check` 认（见 isAnomalyDebt）。
    const isAnomaly = type === ANOMALY_KIND;
    if (!isAnomaly && !isDebtKind(type)) {
        throw new Error(`欠账类型必须是 ${DEBT_KINDS.join(' / ')}（异常提醒用 ${ANOMALY_KIND}）`);
    }
    const content = typeof input.content === 'string' ? input.content.trim() : '';
    if (content === '') {
        throw new Error(DEBT_ERROR_CONTENT_EMPTY);
    }
    const evidence = typeof input.evidence === 'string' ? input.evidence.trim() : '';
    if (evidence === '') {
        throw new Error(DEBT_ERROR_EVIDENCE_REQUIRED);
    }
    const dueHint = typeof input.dueHint === 'string' ? input.dueHint.trim() : '';
    // ★ `check` = 「这条欠账是哪个自动检查项发现的」（模型自己记的欠账留空）。
    //   它是**去重键的一半**：不落盘的话，自动检查每轮都会把同一条再记一遍。
    //   异常提醒**必须**有 check —— 读取时靠它认出来（没有 check 就认不出哪条是提醒）。
    const rawCheck = typeof input.check === 'string' ? input.check.trim() : '';
    const check = isAnomaly ? (rawCheck === '' ? ANOMALY_CHECK_ID : rawCheck) : rawCheck;
    // ★ `milestone` = 「这条欠账并入了哪条验收/里程碑」（**可选**，默认空串）。
    //   非字符串 / 空 → 一律当没挂（空串）：**脏数据不许把整条欠账卡住**
    //   （挂不上只是少一层视图，丢掉这条账才是真事故）。
    const milestone = typeof input.milestone === 'string' ? input.milestone.trim() : '';
    return {
        // ★ 异常提醒落盘时类型留空（它不是欠账类型 —— 见上面那段说明）。
        type: isAnomaly ? '' : type,
        content: content.slice(0, DEBT_CONTENT_MAX),
        evidence: evidence.slice(0, DEBT_EVIDENCE_MAX),
        dueHint: dueHint.slice(0, 120),
        check: check.slice(0, DEBT_CHECK_MAX),
        milestone: milestone.slice(0, DEBT_MILESTONE_MAX),
    };
}

/**
 * 里程碑挂靠的**落盘载体前缀**（挂在 entry 级 `plain` 字段上）。
 *
 * ★★ 为什么需要这个载体（账本把直接写字段的路挡住了）：
 *   账本对欠账载荷是**逐字段白名单**的 —— src/ledger.js:1025 `normalizeDebtPayload`
 *   只放行 id / type / content / evidence / dueHint / status / source / check /
 *   action / settleHow / waivedBy / waivedAt / waiveReason / waivePending /
 *   items / count / anchor，**白名单外的值一律丢掉** → 直接写 `debt.milestone`
 *   会在落盘时**当场消失**（freezeEntry 用归一化后的载荷整体覆盖原载荷）。
 *   entry 级的额外字段表（LEDGER_KIND_EXTRA_FIELDS）里也**没有 'owe'** 这一档。
 *   唯一对所有 kind 都原样保留、又不改变别人在用的语义的通道，是 entry 级 `plain`
 *   （人话一句；freezeEntry:881「没有就不建字段」，面板默认显示它，非程序员看得懂）。
 *   → 所以：写入端把里程碑写进 `plain`（`并入验收：<序号或标题>`），读回端解析它。
 *   ★ 等账本白名单放行了 `milestone` 字段，这里就可以退化成「只读 debt.milestone」。
 */
export const DEBT_MILESTONE_CARRIER = '并入验收：';

/**
 * 把里程碑串写成**落盘载体**（给 entry 级 `plain` 用）。
 *
 * @param {string} milestone 里程碑串（用户原样写的内容）。
 * @returns {string} 载体文本（空串 = 没挂里程碑 → 不写 plain，账本一个字都不多）。
 */
export function debtMilestoneCarrier(milestone) {
    const wanted = typeof milestone === 'string' ? milestone.trim() : '';
    if (wanted === '') return '';
    return `${DEBT_MILESTONE_CARRIER}${wanted}`;
}

/**
 * 从**落盘载体**里读回里程碑串（**纯函数**：只读，不改任何东西）。
 *
 * @param {string} plain entry 级 `plain` 文本。
 * @returns {string} 里程碑串（空串 = 没挂 / 不是载体 → 当没挂，欠账留在主列表）。
 */
export function parseDebtMilestoneCarrier(plain) {
    const text = typeof plain === 'string' ? plain.trim() : '';
    if (!text.startsWith(DEBT_MILESTONE_CARRIER)) return '';
    return text.slice(DEBT_MILESTONE_CARRIER.length).trim();
}

/**
 * 这条欠账挂的里程碑，是不是已经「完成」了（**纯函数**：只读，不改任何东西）。
 *
 * ★ 匹配口径写死为「**字符串完全相等**」：既比验收条序号，也比验收条标题原文，
 *   **不做子串匹配**。为什么不用子串：'3' 会命中第 13 / 23 条、或命中标题里带 '3'
 *   的别的验收条 → 把**还没做完**的欠账误吞进 coveredByMilestone（吞错了用户就再也
 *   看不到那条欠账）。口径原则：**宁可多显示，不可误吞** —— 匹配不上就一律留在主列表。
 *
 * @param {string} milestone 欠账上挂的里程碑串（用户原样写的内容）。
 * @param {Array<{index?: number, title?: string, done?: boolean}>} targets 契约里的验收条及其完成状态。
 * @returns {string} 命中的验收条标题（空串 = 没命中 = 这条欠账留在主列表）。
 */
export function matchCompletedMilestone(milestone, targets) {
    const wanted = typeof milestone === 'string' ? milestone.trim() : '';
    if (wanted === '') return '';
    const list = Array.isArray(targets) ? targets : [];
    const hit = list.find((one) => one && one.done === true
        && (String(one.index ?? '') === wanted || String(one.title ?? '').trim() === wanted));
    if (!hit) return '';
    const title = String(hit.title ?? '').trim();
    return title !== '' ? title : `第 ${hit.index} 条`;
}

/**
 * 归约账本条目 → 欠账清单（**纯函数**：只读，不改任何东西）。
 *
 * ★ 口径与目标状态的归约一模一样：**事件流归约** —— 最后一条说了算，
 *   历史条目一个字都不改（账本是 append-only，状态是**算出来的**）。
 *
 *   - `owe`      → 新建一条欠账（同一 id 再记一条 = 改状态，不新建）。
 *   - `settle`   → 按 id 改状态（done / doing / reopen）。
 *   - 其余 kind  → **一律忽略**（目标契约那套事件不许混进欠账清单）。
 *
 * @param {any[]} entries 账本条目（正序）。
 * @returns {Array<{id: string, type: string, content: string, evidence: string, dueHint: string, status: string, at: number, settledAt: number|null, settleHow: string, source: string, check: string}>}
 */
export function reduceDebts(entries) {
    const list = Array.isArray(entries) ? entries : [];
    /** @type {Map<string, any>} */
    const map = new Map();
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        const kind = String(entry.kind ?? '');
        const debt = entry.debt && typeof entry.debt === 'object' && !Array.isArray(entry.debt)
            ? entry.debt
            : null;
        if (!debt) continue;
        const id = typeof debt.id === 'string' ? debt.id.trim() : '';
        if (id === '') continue;
        if (kind === 'owe') {
            // ★ 这里的 `kind` 是**账本条目的动作类别**（'owe' / 'settle'），
            //   **不是欠账的类型** —— 欠账的类型在 `debt` 载荷里（`type` 优先、
            //   `kind` 兜底，见 debtTypeOf）。两个口径别混。
            const rawType = debtTypeOf(debt).trim();
            const rawCheck = typeof debt.check === 'string' ? debt.check : '';
            const rawContent = typeof debt.content === 'string' ? debt.content : '';
            // ★★ 异常提醒（2026-11-26 用户拍板）：**不是欠账** —— 读取时**重新归类**。
            //   · 新记的：类型留空（不是四类欠账之一）+ check 是提醒 id；
            //   · 历史那几条：写的是欠账类型（loose-end）+ 内容带「可能坏了」→ 同样归 anomaly。
            //   ★ 账本一个字都不改（append-only）：只是**读出来时**换个身份 ——
            //   用户现在就能看到它们变成「异常提醒」，而不是继续挡着收尾。
            const anomaly = rawType === ANOMALY_KIND
                || rawCheck === TOOL_ANOMALY_CHECK_ID
                || rawCheck === ANOMALY_CHECK_ID
                // ★ 2026-11-28：文本重复被拦下的那条（专属 check id）同样归 anomaly ——
                //   不登记的话，这条读回来既不是异常提醒，又因类型留空被整条丢掉。
                || rawCheck === TEXT_REPEAT_ANOMALY_CHECK_ID
                // ★ 2026-12-08：文本重复的软提醒（提前 5 次，还没截断）同理 ——
                //   不登记的话，这条读回来既不是异常提醒，又因类型留空被整条丢掉。
                || rawCheck === TEXT_REPEAT_WARNING_CHECK_ID
                // ★ 2026-12-02：另两种强制打断（工具连续失败 / 循环检测）同理 ——
                //   不登记的话，这条读回来既不是异常提醒，又因类型留空被整条丢掉。
                || rawCheck === TOOL_FAIL_ANOMALY_CHECK_ID
                || rawCheck === LOOP_ANOMALY_CHECK_ID
                // ★ 2026-12-07：空转拦截（已停下）同理 —— 不登记就会被整条丢掉。
                || rawCheck === IDLE_INTERRUPT_CHECK_ID
                || (rawContent.includes('可能坏了') && (rawType === '' || rawType === 'loose-end'));
            const type = anomaly ? ANOMALY_KIND : (isDebtKind(rawType) ? rawType : '');
            if (type === '') continue;
            const existing = map.get(id);
            if (existing) {
                // 同一个 id 再记一条 = **改状态**（不改原始时刻）。
                const status = isDebtState(debt.status) ? debt.status : existing.status;
                existing.status = status;
                // ★★ task-137：**内容与来源**也允许被后一条同 id 的记录改写。
                //   场景：规则层发现「用户那句」已被**模型先记过**（source='model'）⇒
                //   不再静默跳过，而是把（共享）/（无期限）标记补到**那一条**的 content 末尾、
                //   并把 source 改成 'auto'（面板标签变成「机器从你的话里抓到的承诺」），
                //   **不新增第二条**。evidence（原话）保持不动。
                //   ★ 只有**确实带了内容**的后一条才改 content —— 空内容不许把已有那条抹掉。
                //   ★ 来源**只升不降**：已有的是 'auto' / 'auto-assistant' 时不许被改回 'model'
                //     （载荷没写 source 时归一化会补成 'model'，不能因此把标签改回去）。
                //   ★ 原始时刻（at）永远不动 —— 这一条还是「当初那一条」。
                const nextContent = typeof debt.content === 'string' ? debt.content : '';
                if (nextContent !== '' && nextContent !== existing.content) {
                    existing.content = nextContent;
                }
                const nextSource = typeof debt.source === 'string' && debt.source !== '' ? debt.source : '';
                if (nextSource !== '' && (existing.source === 'model' || nextSource !== 'model')) {
                    existing.source = nextSource;
                }
                continue;
            }
            map.set(id, {
                id,
                type,
                content: typeof debt.content === 'string' ? debt.content : '',
                evidence: typeof debt.evidence === 'string' ? debt.evidence : '',
                dueHint: typeof debt.dueHint === 'string' ? debt.dueHint : '',
                status: isDebtState(debt.status) ? debt.status : 'open',
                at: Number(entry.at) || 0,
                settledAt: null,
                settleHow: '',
                // ★ 谁结清的（用户 / 模型 / 自动）：账本条目上的 `by` ——
                //   面板上点的 = user，模型调 note 的 = model，自动发现的 = auto。
                settledBy: '',
                // ★ 结清/豁免时**用户写的理由**（没写就是空串 —— 不编一句假理由）。
                settleReason: '',
                source: typeof debt.source === 'string' && debt.source !== '' ? debt.source : 'model',
                check: typeof debt.check === 'string' ? debt.check : '',
                // ★ 挂靠的里程碑（可选）：这条欠账并入了契约里的哪条验收/里程碑。
                //   老账本里没有这个字段 → 空串（= 没挂，主清单照旧显示）。
                                // ★ 挂靠的里程碑（可选）：优先读载荷里的 `debt.milestone`；载荷白名单没放行时
                //   （src/ledger.js normalizeDebtPayload 会丢掉白名单外的值），
                //   从 entry 级 `plain` 载体里读回来 —— 见 DEBT_MILESTONE_CARRIER 的说明。
                milestone: typeof debt.milestone === 'string' && debt.milestone.trim() !== ''
                    ? debt.milestone
                    : parseDebtMilestoneCarrier(entry.plain),
                // ★ 检索锚点（拿它能搜回当时的上下文；没有就是空锚点）。
                anchor: normalizeAnchor(debt.anchor),
                waivedBy: '',
                waivedAt: 0,
                waiveReason: '',
                // ★ 待确认（模型自己豁免的）—— 面板上要标出来，让用户看见。
                waivePending: false,
            });
            continue;
        }
        if (kind === 'settle') {
            const existing = map.get(id);
            if (!existing) continue;
            const action = String(debt.action ?? '');
            // ★ 谁结清的：账本条目上的 `by`（面板 = user / 模型 = model / 自动 = auto）。
            const settledBy = typeof entry.by === 'string' ? entry.by : '';
            if (action === 'done') {
                existing.status = 'done';
                existing.settledAt = Number(entry.at) || 0;
                existing.settleHow = typeof debt.settleHow === 'string' ? debt.settleHow : '';
                // ★ 结清留痕：谁结清的（面板上要显示「用户结清 / 模型结清 / 自动结清」）。
                existing.settledBy = settledBy;
                existing.settleReason = '';
                // ★ 真清掉了 → 豁免痕迹不再挂着（这一条是「清掉」，不是「豁免」）。
                existing.waivedBy = '';
                existing.waivedAt = 0;
                existing.waiveReason = '';
                existing.waivePending = false;
            } else if (action === 'doing') {
                existing.status = 'doing';
            } else if (action === 'reopen') {
                existing.status = 'open';
                existing.settledAt = null;
                existing.settleHow = '';
                existing.settledBy = '';
                existing.settleReason = '';
                existing.waivedBy = '';
                existing.waivedAt = 0;
                existing.waiveReason = '';
                existing.waivePending = false;
            } else if (action === 'waive') {
                // ★ 豁免：「我认了，保留」—— 不再阻塞完成/归档，但**留痕**
                //   （谁、什么时候、为什么都记在账本里），而且可以 reopen 撤销。
                //   ★ 豁免**不等于删除**：账本里这条记录一直在，reopen 能回到未清，
                //     重新参与 goal_complete 与归档的拦截。
                existing.status = 'done';
                existing.settledAt = Number(entry.at) || 0;
                existing.settleHow = 'waive';
                existing.settledBy = settledBy;
                // ★ 豁免理由 = 用户/模型写的那句（没写就是空串 —— 不编一句假理由）。
                existing.settleReason = typeof debt.waiveReason === 'string' ? debt.waiveReason : '';
                existing.waivedBy = typeof debt.waivedBy === 'string' ? debt.waivedBy : '';
                existing.waivedAt = Number(entry.at) || 0;
                existing.waiveReason = typeof debt.waiveReason === 'string' ? debt.waiveReason : '';
                // ★ 模型自己豁免的 → 待用户确认（面板上单列显示，不与用户豁免混在一起）。
                existing.waivePending = debt.waivePending === true;
            }
        }
    }
    return [...map.values()];
}

/**
 * 把账本里「两个出口被拦」的留痕整理成面板能直接显示的形状。
 *
 * ★ 这两类条目**不是欠账**（不进未清清单，也不再阻塞任何闸），
 *   但它们必须**看得见** —— 用户要知道「刚才为什么归档没成 / 目标没标完成」。
 *   - rchive-blocked：归档被拦（还有 N 条未清欠账）。
 *   - complete-blocked：标完成被拒（还有 N 条未清欠账）。
 *
 * ★ 每种只留**最后一条**（状态条显示最近一次就行）。
 *
 * ★★★ 这里的 `kind` **不是欠账条目的类型**（2026-12-04 task-25 把口径写死）：
 *   · 欠账条目的类型统一叫 **`type`**（promise / owed / loose-end / temp-file / anomaly）
 *     —— 产出侧只写 `type`，读取侧两个名字都认（见 debtTypeOf）；
 *   · 本函数返回的 `kind` 是**「哪个出口被拦了」**的留痕类别
 *     （archive-blocked / complete-blocked）—— 这些条目**根本不是欠账**
 *     （不进未清清单、不挡任何闸），所以**保持 `kind` 不动**：
 *     它跟欠账类型不是一回事，别合并、别改名。
 *
 * @param {any[]} entries 账本条目（正序）。
 * @returns {Array<{kind: string, at: number, count: number, message: string, items: Array<{id: string, label: string}>}>}
 */
export function buildBlockNotices(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const latest = new Map();
    for (const entry of list) {
        const kind = String(entry?.kind ?? '');
        if (kind !== 'archive-blocked' && kind !== 'complete-blocked') continue;
        const debt = entry?.debt && typeof entry.debt === 'object' && !Array.isArray(entry.debt)
            ? entry.debt
            : {};
        const rawItems = Array.isArray(debt.items) ? debt.items : [];
        const items = [];
        for (const item of rawItems) {
            if (!item || typeof item !== 'object') continue;
            const id = String(item.id ?? '');
            const label = String(item.label ?? '');
            if (id === '' && label === '') continue;
            items.push({ id, label });
        }
        latest.set(kind, {
            kind,
            at: Number(entry?.at) || 0,
            count: Number.isFinite(Number(debt.count)) ? Number(debt.count) : items.length,
            message: String(entry?.reason ?? ''),
            items,
        });
    }
    return [...latest.values()];
}
/**
 * 未清的欠账（`status !== 'done'`）。
 *
 * @param {any[]} debts 归约后的欠账清单。
 * @returns {any[]}
 */
export function openDebts(debts) {
    const list = Array.isArray(debts) ? debts : [];
    // ★ 异常提醒**不是欠账** → 不进「还有 N 条没清」（那是欠账数，不是提醒数）。
    return list.filter((debt) => debt && debt.status !== 'done' && !isAnomalyDebt(debt));
}

/**
 * 未清的**异常提醒**（不是欠账 —— 纯提醒，用户想处理可以自行处理）。
 *
 * @param {any[]} debts 归约后的清单（含欠账 + 异常提醒）。
 * @returns {any[]}
 */
export function openAnomalies(debts) {
    const list = Array.isArray(debts) ? debts : [];
    return list.filter((debt) => debt && debt.status !== 'done' && isAnomalyDebt(debt));
}

/**
 * 把清单分成两组：真欠账 + 异常提醒（面板分组显示用）。
 *
 * @param {any[]} debts 归约后的清单。
 * @returns {{debts: any[], anomalies: any[]}}
 */
export function splitDebts(debts) {
    const list = Array.isArray(debts) ? debts : [];
    return {
        debts: openDebts(list),
        anomalies: openAnomalies(list),
    };
}

/**
 * 收尾时提一嘴的那句（goal_complete 的汇总文案用）。
 *
 * ★ 没有异常提醒 → 返回**空串**（调用方据此什么都不加）。
 *
 * @param {any[]} anomalies 异常提醒（可以是整份清单，会自己筛）。
 * @returns {string}
 */
export function buildAnomalyNote(anomalies) {
    const list = openAnomalies(anomalies);
    if (list.length === 0) return '';
    const shown = list
        .slice(0, 3)
        .map((one) => String(one?.content ?? '').trim())
        .filter((text) => text !== '');
    const rest = list.length - shown.length;
    // ★ 2026-11-26 修标点：ANOMALY_HINT 以「。」结尾，后面又接「：工具…」
    //   会拼出「…可以自行处理。：工具 pwsh 可能坏了…」——句号后紧跟冒号，读起来是断的。
    //   ★ 只在**拼接时**去掉句尾那个句号；ANOMALY_HINT 常量本身不动
    //     （面板上单独显示它时仍然需要句号）。
    const hint = ANOMALY_HINT.replace(/。\s*$/, '');
    return `（另有 ${list.length} 条工具异常提醒，不影响收尾 —— ${hint}`
        + (shown.length > 0 ? `：${shown.join('；')}` : '')
        + (rest > 0 ? `；另有 ${rest} 条，面板或 goal_note（action:"list"）可查` : '')
        + '）';
}

/**
 * 这条欠账欠了多久（毫秒；负数按 0 算）。
 *
 * @param {any} debt 欠账。
 * @param {number} [now] 当前时刻。
 * @returns {number}
 */
export function debtAgeMs(debt, now = Date.now()) {
    const at = Number(debt?.at);
    if (!Number.isFinite(at) || at <= 0) return 0;
    const current = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    return Math.max(0, current - at);
}

/**
 * 这条欠账的**严重度**（面板据此上色）。
 *
 * - `normal`：不满 24 小时。
 * - `warn`：超过 24 小时（标黄）。
 * - `error`：超过 72 小时（标红）。
 *
 * @param {any} debt 欠账。
 * @param {number} [now] 当前时刻。
 * @returns {'normal'|'warn'|'error'}
 */
export function debtSeverity(debt, now = Date.now()) {
    const age = debtAgeMs(debt, now);
    if (age > DEBT_AGE_ERROR_MS) return 'error';
    if (age > DEBT_AGE_WARN_MS) return 'warn';
    return 'normal';
}

/**
 * 把「欠了多久」说成人话（小时 / 天）。
 *
 * @param {number} ms 毫秒。
 * @returns {string}
 */
export function formatDebtAge(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value) || value <= 0) return '刚刚';
    const minutes = Math.floor(value / 60000);
    if (minutes < 60) return `${Math.max(1, minutes)} 分钟`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} 小时`;
    const days = Math.floor(hours / 24);
    return `${days} 天`;
}

/**
 * 欠账类型的中文标签（未知类型给「欠账」，不许瞎显示）。
 *
 * @param {unknown} type
 * @returns {string}
 */
export function debtKindLabel(type) {
    const key = String(type ?? '');
    return DEBT_KIND_LABELS[key] ?? '欠账';
}

/**
 * 一条欠账的一行摘要（给面板与拒绝文案用）。
 *
 * @param {any} debt 欠账。
 * @param {number} [now] 当前时刻。
 * @returns {string}
 */
export function describeDebt(debt, now = Date.now()) {
    const label = debtKindLabel(debtTypeOf(debt));
    const content = String(debt?.content ?? '').trim();
    const age = formatDebtAge(debtAgeMs(debt, now));
    // ★ 异常提醒不是欠账 —— 不说「欠了多久」，说「多久前的提醒」。
    if (isAnomalyDebt(debt)) return `[${label}] ${content}（${age}前）`;
    return `[${label}] ${content}（欠了 ${age}）`;
}

/**
 * 生成「开工前简报」——把未清欠账贴进上下文用的一段文字。
 *
 * ★ 纯函数：输入是欠账清单，输出是一段文本。**没有欠账就返回空串**
 *   （调用方据此什么都不注入 —— 不注入比注入一句「你没有欠账」好）。
 *
 * ★ ★ 瘦身（2026-11-05 真机第三轮，用户原话）：
 *   「是不是所有工具失败都值得作为尾巴记录进来，我怕到时候一两百轮的对话，
 *     这个尾巴也得上百条…清这个尾巴都清到吐都清不，回头核实更是一个难度」
 *   → **最多列 3 条**（超期最久的优先），末尾加一句「另有 N 条…用 note 工具查」。
 *   ★ **不做自动过期**（用户明确不要：欠账该在就在着，由人来清）。
 *
 * @param {any[]} debts 未清欠账。
 * @param {number} [now] 当前时刻。
 * @param {{limit?: number}} [options] limit = 最多列几条（默认 3）。
 * @returns {string}
 */
export const DEBT_BRIEF_LIMIT = 3;

export function buildDebtBriefing(debts, now = Date.now(), { limit = DEBT_BRIEF_LIMIT } = {}) {
    const list = openDebts(debts);
    if (list.length === 0) return '';
    // ★ 排序：**超期最久的排最前**（最该先清的）。
    const sorted = [...list].sort((a, b) => (debtAgeMs(b, now) - debtAgeMs(a, now))
        || (String(a?.id ?? '') < String(b?.id ?? '') ? -1 : 1));
    const max = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : DEBT_BRIEF_LIMIT;
    const shown = sorted.slice(0, max);
    const rest = sorted.length - shown.length;
    const lines = shown.map((debt) => {
        const evidence = String(debt?.evidence ?? '').trim();
        return `- ${describeDebt(debt, now)}｜证据：${evidence === '' ? '（缺）' : evidence}`;
    });
    // ★ 2026-11-25 用户口径：「不要太啰嗦」。这一段原来四层（标题 + 清单 + 尾巴 +
    //   两句动作说明），压成三层：标题直给条数，清单照旧，动作压一行。
    //   「证据」字段必须留着 —— 它是「这条欠账凭什么成立」的唯一线索，删了就成了空话。
    const tail = rest > 0
        ? `另有 ${rest} 条，面板或 goal_note（action:"list"）可查。`
        : '';
    return [
        `【欠账提醒】还有 ${sorted.length} 条没清：`,
        ...lines,
        ...(tail === '' ? [] : [tail]),
        '清掉用 goal_note（action:"settle"，临时文件要确认真删了），新欠账用 goal_note（action:"add"）。',
    ].join('\n');
}

// ── 临时路径的判定 ──────────────────────────────────────────────────────────

/**
 * 这些目录段出现时，路径就按「临时目录」看。
 *
 * ★ 为什么要有这一层判定：本会话写过的文件里，**源码**不是临时文件。
 *   只有落在临时目录 / 带临时后缀的那些才算「没收拾的尾巴」。
 *   规则写死在这里（不靠猜、不靠模型自述）→ 同一个路径永远得到同一个答案。
 *
 * ★ ★ `.cache` **不在**这份名单里：它是**产物/缓存目录**（常见于源码仓里），
 *   把它当临时目录会把 `.cache/x.json` 这种普通产物文件误判成「临时文件欠账」。
 */
export const TEMP_DIR_SEGMENTS = Object.freeze(['.work', '.tmp', 'tmp', 'temp', '.trash']);

/**
 * **源码 / 产物目录**段：路径里只要有一段是这些，**就不算临时物**。
 *
 * ★ 为什么要有这一层：`src/temp/x.ts`、`tests/temp/y.ts` 这种目录名里
 *   带 "temp"，但它们是**源码目录**（不是临时目录）；
 *   `.cache/`、`.git/`、`dist/`、`node_modules/` 更是产物/依赖目录。
 *   只凭目录名字定性 → 把源码当尾巴 → 用户被无端提醒。
 */
export const SOURCE_DIR_SEGMENTS = Object.freeze([
    'src', 'source', 'sources', 'lib', 'libs', 'pkg', 'packages',
    'test', 'tests', 'spec', 'specs', '__tests__', 'e2e', 'fixtures', 'migrations',
    'node_modules', 'dist', 'build', 'out', 'coverage', 'public', 'assets', 'static',
    'vendor', 'docs', 'examples', 'scripts', 'tools', 'bin',
    '.cache', '.git', '.next', '.nuxt', '.output', '.turbo', '.venv', 'venv',
]);

/**
 * 临时文件名的后缀（`.bak` / `.tmp` / `~` 之类）。
 */
export const TEMP_FILE_SUFFIXES = Object.freeze([
    '.tmp', '.temp', '.bak', '.old', '.orig', '.swp', '.rej', '.log.1',
]);

/**
 * 这个路径**看起来**是不是临时物（**纯判断，不碰磁盘**）。
 *
 * ★ 三条客观规则（写死 → 可复算、可断言），**顺序有意义**：
 *   ① 文件名带临时后缀（`.tmp` / `.bak` / `~` …）；
 *   ② 落在操作系统的临时目录里（**先于**源码目录排除判 —— `%TEMP%\build\out.json`
 *      落在系统临时目录里，就是临时物，哪怕目录名撞了 `build`）；
 *   ③ 路径里有一段是源码/产物目录名（`src` / `tests` / `.cache` …）→ **不算**临时物
 *      （只凭目录名字定性 → 把源码当尾巴 → 用户被无端提醒）；
 *   ④ 路径里有一段是临时目录名（`.work` / `tmp` …）。
 *
 * @param {string} target 路径。
 * @param {{tmpDir?: string}} [options] 临时目录（可注入，方便测试）。
 * @returns {boolean}
 */
export function looksTemporaryPath(target, { tmpDir = os.tmpdir() } = {}) {
    const raw = typeof target === 'string' ? target.trim() : '';
    if (raw === '') return false;
    const unified = raw.split('\\').join('/');
    const base = unified.slice(unified.lastIndexOf('/') + 1);
    const segments = unified.split('/').filter((item) => item !== '');
    const lowerTail = segments.slice(0, -1).map((segment) => segment.toLowerCase());
    const lowerBase = base.toLowerCase();
    // ① 临时后缀（**显眼的临时标记**：`.tmp` / `.bak` / `~` …）—— 这条最硬，
    //    连源码目录里的 `src/a.tmp` 也算（那确实是没收拾干净的备份）。
    if (lowerBase.startsWith('~')) return true;
    if (TEMP_FILE_SUFFIXES.some((suffix) => lowerBase.endsWith(suffix))) return true;
    // ② 系统临时目录（**先于**源码目录排除判 —— 否则 `%TEMP%\build\out.json`
    //    会因为目录名撞了 `build` 被漏报：它就在系统临时目录里，删了就没了）。
    const tempRoot = String(tmpDir ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (tempRoot !== '' && unified.toLowerCase().startsWith(`${tempRoot.toLowerCase()}/`)) return true;
    // ③ 源码 / 产物目录里的一律**不算**临时物：
    //    `src/temp/x.ts`、`.cache/x.json` 这些是普通源码 / 配置文件 ——
    //    只凭目录名字定性 → 把源码当尾巴 → 用户被无端提醒。
    if (lowerTail.some((segment) => SOURCE_DIR_SEGMENTS.includes(segment))) return false;
    // ④ 临时目录段（`.work` / `tmp` / `temp` …）。
    if (lowerTail.some((segment) => TEMP_DIR_SEGMENTS.includes(segment))) return true;
    return false;
}

/**
 * 规则层（自动抓取）写进来的承诺的**来源标签**。
 *
 * ★ 为什么单独一条：它跟「五项自动检查」不是一回事 ——
 *   自动检查是机器**查出来的事实**（git 有未提交改动…），
 *   这一条是机器**从用户自己的话里抓到的承诺**。
 *   混成「机器自动发现」会让人以为这是查出来的客观事实，看不出「这是你自己说过的那句话」。
 *
 * ★ 面板侧同款副本在 src/client.js（客户端产物是单文件、import 会被剥掉 → 只能各留一份；
 *   改一处就要改另一处）。
 */
export const DEBT_PROMISE_AUTO_LABEL = '机器从你的话里抓到的承诺';

/**
 * 这条欠账的**来源标签**（面板上要能看出「这条是谁记的」）。
 *
 * ★ 自动检查发现的 → 显示**那项检查的中文名**（如「git 有未提交改动」）；
 *   规则层从**用户**的话里抓到的承诺 → 「机器从你的话里抓到的承诺」；
 *   规则层从**助手**的话里抓到的承诺 → 「机器从助手的话里抓到的承诺」（task-126 两本分开记）；
 *   模型记的 → 「我记的」；面板上加的 → 「我加的」。
 *
 * @param {any} debt 欠账。
 * @returns {string} 没有来源就返回空串（面板不显示这一项）。
 */
export function debtSourceLabel(debt) {
    const source = String(debt?.source ?? '').trim();
    const check = String(debt?.check ?? '').trim();
    if (source === 'auto') {
        // ★ 有 check ⇒ 是五项自动检查之一（git 有未提交改动…）：显示那项检查的中文名。
        if (check !== '') return AUTO_CHECK_LABELS[check] ?? '机器自动发现';
        // ★ 2026-12-06（task-121）：`auto` + **没有 check** + 类型是承诺
        //   ⇒ 规则层从用户的话里抓到的承诺（写入点：src/index.js 的规则层捕获 ——
        //   写 source:'auto' 且不写 check，因为它不属于任何一项自动检查）。
        //   以前这里回落到「机器自动发现」，跟客观检查混在一起，用户看不出这是自己的承诺。
        if (debtTypeOf(debt) === 'promise') return DEBT_PROMISE_AUTO_LABEL;
        return '机器自动发现';
    }
    // ★★ task-126：助手自己说的话 → **单独一本**，面板上必须写明「这是从助手的话里抓到的」。
    //   （以前助手那句英文被当成用户承诺记进来，标签还写着「机器从你的话里抓到的承诺」——
    //    用户在面板上分不出哪句是自己的、哪句是助手自己说的。）
    if (source === DEBT_PROMISE_SOURCE_ASSISTANT) {
        if (check !== '') return AUTO_CHECK_LABELS[check] ?? '机器自动发现';
        if (debtTypeOf(debt) === 'promise') return DEBT_PROMISE_ASSISTANT_LABEL;
        return '机器自动发现';
    }
    if (source === 'panel') return DEBT_SOURCE_LABELS.panel;
    if (source === 'model') return DEBT_SOURCE_LABELS.model;
    return '';
}

/**
 * 从一次工具调用里取出「这次写到了哪个路径」（**只取路径，不留参数全文**）。
 *
 * ★ 归属口径：临时文件**只认本会话工具调用里出现过的写入路径**。
 *   所以这里只认**会写文件**的工具（write / edit / 之类），命令类一律不算
 *   （命令里出现的路径可能是读，也可能是写 —— 猜不得，宁可漏）。
 *
 * @param {any} execution 宿主的执行上下文。
 * @returns {string} 路径（取不到就是空串）。
 */
export function writePathOf(execution = {}) {
    const args = execution?.args ?? execution?.arguments ?? execution?.input ?? null;
    if (!args || typeof args !== 'object' || Array.isArray(args)) return '';
    const tool = String(execution?.name ?? execution?.tool ?? '').toLowerCase();
    const isWriter = tool === 'write'
        || tool === 'edit'
        || tool === 'str_replace_editor'
        || tool === 'str_replace_based_edit_tool'
        || tool === 'create_file'
        || tool === 'apply_patch';
    if (!isWriter) return '';
    for (const key of ['file_path', 'filePath', 'path', 'filepath', 'filename', 'file']) {
        const value = args[key];
        if (typeof value === 'string' && value.trim() !== '') return value.trim();
    }
    return '';
}

// ── 五个客观自动检查项 ──────────────────────────────────────────────────────

/**
 * 一次 git 调用失败时的统一返回形状。
 *
 * @param {any} error execFileSync 抛出的异常。
 * @returns {{ok: boolean, stdout: string, stderr: string, code: number}}
 */
function gitFailure(error) {
    const stdout = error?.stdout ? String(error.stdout) : '';
    const stderr = error?.stderr ? String(error.stderr) : '';
    const code = Number.isFinite(Number(error?.status)) ? Number(error.status) : 1;
    return { ok: false, stdout, stderr: stderr || String(error?.message ?? error), code };
}

/**
 * 跑 `git status --porcelain`（**默认实现**；测试注入自己的 run）。
 *
 * ★ 只读命令 —— 本功能**绝不**改用户的仓库。
 * ★ ★ 程序名**写死成 `git`**、参数**写死成常量数组**：
 *   安检闸把「程序名 / 参数由外部值决定」判成 blocker（可以执行任意程序）。
 *   这里三个 git 只读命令各写一份 —— 参数是字面量，没有注入面。
 *
 * @param {string} cwd 工作目录。
 * @returns {{ok: boolean, stdout: string, stderr: string, code: number}}
 */
function gitStatusPorcelain(cwd) {
    try {
        const stdout = execFileSync('git', ['status', '--porcelain'], {
            cwd,
            encoding: 'utf8',
            timeout: 5000,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
        });
        return { ok: true, stdout: String(stdout ?? ''), stderr: '', code: 0 };
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        return gitFailure(error);
    }
}

/**
 * 跑 `git log --branches --not --remotes --oneline`（已提交但没 push 的那些）。
 *
 * @param {string} cwd 工作目录。
 * @returns {{ok: boolean, stdout: string, stderr: string, code: number}}
 */
function gitUnpushedLog(cwd) {
    try {
        const stdout = execFileSync('git', ['log', '--branches', '--not', '--remotes', '--oneline'], {
            cwd,
            encoding: 'utf8',
            timeout: 5000,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
        });
        return { ok: true, stdout: String(stdout ?? ''), stderr: '', code: 0 };
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        return gitFailure(error);
    }
}

/**
 * 跑 `git tag --list`（发版记录的客观依据）。
 *
 * @param {string} cwd 工作目录。
 * @returns {{ok: boolean, stdout: string, stderr: string, code: number}}
 */
function gitTagList(cwd) {
    try {
        const stdout = execFileSync('git', ['tag', '--list'], {
            cwd,
            encoding: 'utf8',
            timeout: 5000,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
        });
        return { ok: true, stdout: String(stdout ?? ''), stderr: '', code: 0 };
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        return gitFailure(error);
    }
}

/**
 * 解析 `x.y.z` 版本号（解析不了就是 null）。
 *
 * @param {unknown} value
 * @returns {{major: number, minor: number, patch: number}|null}
 */
export function parseVersion(value) {
    const text = typeof value === 'string' ? value.trim().replace(/^v/i, '') : '';
    const match = /^(\d+)\.(\d+)\.(\d+)/.exec(text);
    if (!match) return null;
    return {
        major: Number(match[1]),
        minor: Number(match[2]),
        patch: Number(match[3]),
    };
}

/**
 * 比较两个版本（a 比 b 新 → 1；一样 → 0；更旧 → -1）。
 *
 * @param {any} a
 * @param {any} b
 * @returns {number}
 */
export function compareVersions(a, b) {
    const left = parseVersion(a);
    const right = parseVersion(b);
    if (!left || !right) return 0;
    if (left.major !== right.major) return left.major > right.major ? 1 : -1;
    if (left.minor !== right.minor) return left.minor > right.minor ? 1 : -1;
    if (left.patch !== right.patch) return left.patch > right.patch ? 1 : -1;
    return 0;
}

/**
 * 检查①：git 有未提交改动。
 *
 * @param {{cwd: string, run?: Function}} input
 * @returns {{id: string, type: string, content: string, evidence: string, dueHint: string, check: string}|null}
 */
export function checkGitDirty({ cwd = '', run = null } = {}) {
    const dir = String(cwd ?? '').trim();
    if (dir === '') return null;
    const result = typeof run === 'function' ? run(['status', '--porcelain'], dir) : gitStatusPorcelain(dir);
    if (!result?.ok) return null;
    const lines = String(result.stdout ?? '').split('\n').map((line) => line.trim()).filter((line) => line !== '');
    if (lines.length === 0) return null;
    return {
        id: 'git-dirty',
        type: 'loose-end',
        content: `仓库里有 ${lines.length} 处未提交的改动`,
        evidence: `${dir}（核对命令：git status --porcelain）`,
        dueHint: '',
        check: 'git-dirty',
    };
}

/**
 * 检查②：已提交但还没 push。
 *
 * @param {{cwd: string, run?: Function}} input
 * @returns {{id: string, type: string, content: string, evidence: string, dueHint: string, check: string}|null}
 */
export function checkGitUnpushed({ cwd = '', run = null } = {}) {
    const dir = String(cwd ?? '').trim();
    if (dir === '') return null;
    const result = typeof run === 'function'
        ? run(['log', '--branches', '--not', '--remotes', '--oneline'], dir)
        : gitUnpushedLog(dir);
    if (!result?.ok) return null;
    const lines = String(result.stdout ?? '').split('\n').map((line) => line.trim()).filter((line) => line !== '');
    if (lines.length === 0) return null;
    return {
        id: 'git-unpushed',
        type: 'promise',
        content: `有 ${lines.length} 个提交还没 push`,
        evidence: `${dir}（核对命令：git log --branches --not --remotes --oneline）`,
        dueHint: '',
        check: 'git-unpushed',
    };
}

/**
 * 检查③：package.json 的版本变了但没有对应的发版记录（tag）。
 *
 * @param {{cwd: string, run?: Function, readVersion?: Function}} input
 * @returns {{id: string, type: string, content: string, evidence: string, dueHint: string, check: string}|null}
 */
export function checkVersionBumped({ cwd = '', run = null, readVersion = defaultReadVersion } = {}) {
    const dir = String(cwd ?? '').trim();
    if (dir === '') return null;
    const manifest = path.join(dir, 'package.json');
    const version = readVersion(manifest);
    if (!version) return null;
    const result = typeof run === 'function' ? run(['tag', '--list'], dir) : gitTagList(dir);
    if (!result?.ok) return null;
    const tags = String(result.stdout ?? '')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '');
    let newest = '';
    for (const tag of tags) {
        if (!parseVersion(tag)) continue;
        if (newest === '' || compareVersions(tag, newest) > 0) newest = tag;
    }
    if (newest !== '' && compareVersions(version, newest) <= 0) return null;
    return {
        id: 'version-bumped',
        type: 'promise',
        content: `package.json 的版本是 ${version}，但仓库里没有对应的发版记录`,
        evidence: `${manifest}（核对命令：git tag --list）`,
        dueHint: '',
        check: 'version-bumped',
    };
}

/**
 * 默认读版本号（读不到就是空串）。
 *
 * @param {string} manifest package.json 的路径。
 * @returns {string}
 */
function defaultReadVersion(manifest) {
    try {
        const parsed = JSON.parse(fs.readFileSync(manifest, 'utf8'));
        const version = typeof parsed?.version === 'string' ? parsed.version.trim() : '';
        return version;
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空串（降级）
        return '';
    }
}

/**
 * 检查④：本会话写过的临时路径**仍然存在**。
 *
 * ★ 归属铁律：只看 `writePaths`（**本会话**工具调用里出现过的写入路径），
 *   绝不扫描目录、绝不列别的会话或用户自己的文件。
 *
 * @param {{writePaths?: string[], exists?: Function, tmpDir?: string}} input
 * @returns {Array<object>} 候选欠账（一条路径一条）。
 */
export function checkTempLeftover({ writePaths = [], exists = defaultExists, tmpDir = os.tmpdir() } = {}) {
    const list = Array.isArray(writePaths) ? writePaths : [];
    const out = [];
    const seen = new Set();
    for (const raw of list) {
        const target = typeof raw === 'string' ? raw.trim() : '';
        if (target === '' || seen.has(target)) continue;
        seen.add(target);
        if (!looksTemporaryPath(target, { tmpDir })) continue;
        if (!exists(target)) continue;
        out.push({
            id: 'temp-leftover',
            type: 'temp-file',
            content: `本会话写过的临时文件还在：${target}`,
            evidence: target,
            dueHint: '',
            check: 'temp-leftover',
        });
    }
    return out;
}

/**
 * 默认的「路径还在吗」（读不到就当不在 —— 宁可漏报，不误报）。
 *
 * @param {string} target 路径。
 * @returns {boolean}
 */
function defaultExists(target) {
    try {
        return fs.existsSync(target);
    } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        return false;
    }
}

/**
 * 「工具失败」的两种性质：**被拒绝**（策略 / 权限 / 前置条件不满足）与**真失败**。
 *
 * ★ ★ 为什么要分清（2026-11-05 真机教训）：
 *   自动检查项⑤ `tool-failed` 以前把**所有** isError 都记成欠账，于是真机一轮
 *   就记了 5 条，其中 4 条是**误报**：
 *     - 没先声明桌面操作目标 → 被插件按设计拒绝（补声明后同一动作成功）；
 *     - 后台投递不受支持 → 工具明确回了「改用前台投递」（前台重试立刻成功）；
 *     - 运行中的团队不允许删任务 → 规则拒绝（它本来就不该成功）；
 *     - 任务归属不符（不是你的任务）→ 规则拒绝（拒绝得对）。
 *   「狼来了」比不报更糟 —— 所以**被拒绝的不许自动记成欠账**。
 *
 * ★ 判定**只看返回文本里的确定信号**（不靠猜工具名白名单）：
 *   真正的失败（命令非零退出、路径不存在、读写失败）里不会出现这些信号，
 *   所以它们天然留在「真失败」那边。
 *
 * @type {ReadonlyArray<{id: string, label: string, patterns: RegExp[]}>}
 */
// ── 承诺自动取证（2026-11-06 用户契约第⑥条）────────────────────────────────
//
// ★ 要解决的问题（欠了 4 小时的那条）：
//   我在回复里说过「明天问你转正」这类话，但**没有任何机制把它记下来** ——
//   只有我主动调 note 才会进「本会话未完结事项」。
//   用户的原话是：这类承诺必须**被自动捕获**，不能靠我自觉。
//
// ★ 这三层是怎么分工的：
//   ① 取证：模型输出的文本里出现了承诺句式 → 抓成候选（本段）；
//   ② 入队：候选写进账本，成为一条 type=promise 的欠账；
//   ③ 提醒：已有的 `agent/pre-step` 注入会自动把它塞回给模型
//      （「不清空就一直提醒」——因为 open 的欠账每轮都会被 brief 一遍）。
//
// ★ 为什么用「句式匹配」而不是让模型自己判：
//   模型自判 = 又回到「靠自觉」。正则虽然笨，但它是**确定性**的：
//   同一段文字永远得到同一个结果，不依赖模型当时的心情。

/**
 * 承诺句式（命中即视为「我答应了什么」）。
 *
 * ★ 设计口径：**宁可错抓，不要漏抓**。错抓的代价是用户多点一次「豁免」，
 *   漏抓的代价是承诺消失——用户明确说过，后者才是他要防的。
 */
// ── 触发源词表（四类）──────────────────────────────────────────────────────
//
// ★ 为什么分四类（task-115，2026-12-06）：「以后要做」在真实口语里有四种触发源，
//   原来的词表只覆盖了「时间点」那一类，于是另外三类一句都抓不到：
//   ① 时间点：明天 / 下周 / 下班前 / 稍后 …
//   ② 外部事件：等…跑完 / 等…回复 / 等…确认 …
//   ③ 下次会话：下次 / 下轮 / 回头 / 之后再说 …
//   ④ 不确定的以后：改天 / 找时间 / 有空 …
//
// ★ 许可说明（本单「允许抄的作业」那一节的边界，逐条对应）：
//   · 中文触发词来自本仓既有词表 + 通用口语，**不是抄来的**。
//   · 英文触发词表（will / going to / need to / have to / make sure / follow up /
//     get back to you / later / next time / when … finishes）取自 PlanOpticon / echomind
//     两个**无许可证**仓库 —— 只借**词表这类事实性内容**，**没有抄任何代码**。
//   · ISO 24617-2 只借「承诺类」这个分类思路，**没有搬标准正文与例句**。
//   · 「拿不准的不入账、打旗标等人确认、绝不静默丢弃」的做法来自
//     alirezarezvani/claude-skills 的 meetings 插件 action_item_extractor.py（MIT，已核实）：
//     本仓的对应做法是「过不了闸的候选进**待确认区**，由主模型确认要不要记账」。

/** ① 时间点触发源（跨回合的日历词）。 */
export const PROMISE_TRIGGER_TIME = Object.freeze([
    '明天', '后天', '今天', '今晚', '今早', '下班前', '上午', '下午', '中午', '晚上', '早上', '傍晚',
    '下星期', '下周', '周末', '稍后', '一会儿', '过会儿', '晚点', '待会', '待会儿',
    '等一会儿', '等会儿', '等一下', '等下', '过几天', '之后', '以后',
]);

/** ② 外部事件触发源（触发条件不在日历上，在别的事情上）。 */
export const PROMISE_TRIGGER_EVENT = Object.freeze([
    '跑完', '结束', '完成', '回来', '恢复', '通过', '好了', '搞定',
    '回复', '确认', '答复', '通知', '消息', '结果',
]);

/** ③ 下次会话触发源（换一次对话再说）。 */
export const PROMISE_TRIGGER_NEXT = Object.freeze(['下次', '下轮', '下一轮']);

/** ④ 不确定的以后（连时间点都没有）。 */
export const PROMISE_TRIGGER_VAGUE = Object.freeze(['改天', '找时间', '有空']);

// ★ 2026-12-06（task-121）：原来这里的「弱承诺」词表常量（名字：PROMISE_TRIGGER_WEAK）
//   **已删除** —— 全仓零引用（只有这一处定义，没有任何使用点；grep 证据见单据）。
//   留着它的风险：以后有人「顺手接上」这条词表，就把行为悄悄改掉了。
//
//   ★ 口径（**替代**这条词表的规则，务必照此理解）：
//   **弱时间词（回头 / 改天 / 找时间）本身不决定入不入账；决定的是有没有说清要做什么**
//   —— 说了具体事的（「我回头把那个补上」）→ 直接入账；
//   只有「回头再说」这类没说要做什么的 → 进**待确认区**等主模型确认。
//
//   ★ 口径出处：主代理裁决（**保留现有行为**：说了具体要做什么的 → 直接入账；
//   只有「回头再说」没说要做什么的 → 进待确认区）；
//   评测语料 test/promise-eval-corpus.test.mjs 的正例「弱『以后』型」与待确认集「弱承诺」两类
//   （评测读数：正例 40/40、负例误报 0/40、待确认命中 16/16 —— 动这里必须让这三个数不变）。

/** 触发源拼成正则用的片段（长的排前面，避免「等下」抢在「等一下」前面把字吃掉）。 */
const PROMISE_TRIGGER_TIME_SRC = '明天|后天|今天|今晚|今早|下班前|上午|下午|中午|晚上|早上|傍晚'
    + '|下星期[一二三四五六日天]?|下周[一二三四五六日天]?|周末'
    + '|稍后|一会儿|过会儿|晚点|待会儿|待会|回头|过几天'
    + '|等一会儿|等会儿|等一下|等下|之后|以后';
const PROMISE_TRIGGER_VAGUE_SRC = '改天|找时间|有空';
const PROMISE_TRIGGER_NEXT_SRC = '下次|下一轮|下轮';
/** 不带主语也认的触发源（兜底用：「明天出结果」「回头再说」这种主语不明的说法）。 */
const PROMISE_TRIGGER_BARE_SRC = PROMISE_TRIGGER_TIME_SRC + '|' + PROMISE_TRIGGER_VAGUE_SRC + '|下次';
/** 必须带主语「我 / 我们」的触发源（「下轮我…」「下一轮我…」——碎片「下一轮查」永远匹配不到）。 */
const PROMISE_TRIGGER_SUBJECT_SRC = PROMISE_TRIGGER_BARE_SRC + '|' + PROMISE_TRIGGER_NEXT_SRC;
const PROMISE_TRIGGER_EVENT_SRC = '跑完|结束|完成|回来|恢复|通过|过了|好了|搞定|回复|确认|答复|通知|消息|结果'
    // ★★★ t113：外部事件触发补上「发版/上线」这一类 ——
    //   「等这版上线了，再把文档收尾」原来一个触发词都撞不上 ⇒ 整句漏捕（t109 s5）。
    + '|上线|发版|发布|部署|合入|合并|定稿|落地';
/** 第一人称（含复数）——「我们」「咱们」也算第一人称，只是带**共享**标记。 */
const PROMISE_FIRST_PERSON_SRC = '我们|咱们|我|俩';

export const PROMISE_PATTERNS = Object.freeze([
    // ① 第一人称 + 触发源：「我明天把那个看一下」「我们明天把那个跑一下」
    //    「咱们回头把这事对一遍」「我和同事明天把方案定下来」（中间允许夹最多 8 个字的主语成分）
    new RegExp('(?:' + PROMISE_FIRST_PERSON_SRC + ')[^。；;！!？?\\n]{0,8}?(?:' + PROMISE_TRIGGER_SUBJECT_SRC + ')[^。；;！!？?\\n]{0,60}', 'gu'),
    // ② 触发源在前、主语在后：「下次你说这个的时候我再展开」「回头我们把这事对一下」
    new RegExp('(?:' + PROMISE_TRIGGER_BARE_SRC + ')[^。；;！!？?\\n]{0,20}?(?:' + PROMISE_FIRST_PERSON_SRC + ')[^。；;！!？?\\n]{0,60}', 'gu'),
    // ③ 外部事件触发：「等构建跑完我告诉你结果」「等评审意见回来我马上改这一版」
    new RegExp('等[^。；;！!？?\\n]{0,20}(?:' + PROMISE_TRIGGER_EVENT_SRC + ')[^。；;！!？?\\n]{0,60}', 'gu'),
    // ④ 条件式：「如果构建过了我就告诉你」——条件成立才做 → 进待确认区，不直接入账
    new RegExp('(?:如果|要是|若|倘若|万一|一旦)[^。；;！!？?\\n]{0,30}(?:' + PROMISE_FIRST_PERSON_SRC + ')[^。；;！!？?\\n]{0,60}', 'gu'),
    // ⑤ 我把 / 我将…（**只有动作、没有时间词**的那一类）
    new RegExp('(?:' + PROMISE_FIRST_PERSON_SRC + ')(?:来|去|要|得)?(?:把|将)[^。；;！!？?\\n]{2,40}', 'gu'),
    // ⑥ 「我会/我要 + 尽快/马上/立刻/回头」（2026-11-06 起就有，保留原口径）
    new RegExp('我(?:会|要)(?:尽快|马上|立刻|回头)[^。；;！!？?\\n]{0,60}', 'gu'),
    // ⑦ 「回头我…」「等下我…」（2026-11-06 起就有，保留原口径）
    new RegExp('(?:回头|等下|晚些时候)我[^。；;！!？?\\n]{0,60}', 'gu'),
    // ⑧ 「下轮我…」「下一轮我把…」—— **必须带主语「我」**（2026-11-06 补）。
    //   碎片「下一轮查」「下一轮才知道」「下一轮的事」没有主语，永远匹配不到。
    new RegExp('(?:下轮|下一轮)我[^。；;！!？?\\n]{0,60}', 'gu'),
    // ⑨ 英文承诺：I'll / We will / need to / have to / make sure / follow up / get back to you …
    new RegExp("\\bI(?:'ll| will|'m going to| am going to)\\b[^.!?\\n]{0,80}", 'giu'),
    new RegExp("\\bWe(?:'ll| will|'re going to| are going to)\\b[^.!?\\n]{0,80}", 'giu'),
    new RegExp('\\b(?:i|we)\\s+(?:need to|have to|must|should|will)\\b[^.!?\\n]{0,80}', 'giu'),
    new RegExp('\\b(?:make sure|follow up|get back to you|check back|come back to)\\b[^.!?\\n]{0,80}', 'giu'),
    // ⑨-b ★★★ t113：「let us ship the docs later」这类**集体延后**说法。
    //   ★ 只认 `let us`（两个词），**不认** `let's / lets` —— 那两个是「提议一起做」，
    //     在排除清单 ⑫ 里明确不算承诺（语料口径），t113 不动那条。
    new RegExp('\\blet us\\b[^.!?\\n]{0,80}', 'giu'),
    // ⑩ 裸触发源（主语不明的说法：「明天出结果」「回头再说」…）—— 放最后，靠包含关系去重
    new RegExp('(?:' + PROMISE_TRIGGER_BARE_SRC + ')[^。；;！!？?\\n]{0,60}', 'gu'),
]);

/** 一次最多抓几条（防止一段话刷出几十条欠账）。 */
export const PROMISE_MAX_ITEMS = 3;

/**
 * ★★★ t238（D3）：排除清单第 ④ 条「等对方动作」（句首：「等你发文件我就看」）。
 *
 * ★ 为什么单独命名：助手侧要把它从清单里摘掉（真承诺天然会以「等你回来我把清单贴出来」开头），
 *   摘的动作必须按**这个规则对象**引用。旧写法是
 *   `.filter((pattern) => pattern.source !== '^(?:等你)')` —— 规则一改（哪怕只是加个词），
 *   字面量比较就静默失效，助手侧会把真承诺又排掉，而且没有任何用例会红。
 *   现在两边引用同一个对象：改**内容**不影响关联；改**结构**（谁替换了这条规则）
 *   由 test/mechanism-guards.test.mjs 的守卫用例当场报红。
 *
 * @type {RegExp}
 */
export const PROMISE_FRAGMENT_WAIT_FOR_USER_ACTION = /^(?:等你)/u;

/**
 * 「这不是承诺」的排除清单（2026-11-06，照 arXiv 2610.01045 的分类落地）。
 *
 * ★ 为什么要有这一层：arXiv 那篇论文明确列了**什么不是承诺**——
 *   能力陈述、给用户的建议、限制陈述、对其他系统的描述、
 *   回合内的计划叙述、寒暄收尾、为用户代写的文本。
 *   我原来的实现只有「抓」没有「排」，于是把这些全抓进了面板。
 *
 * ★ 全部只匹配**句首**（除最后一条名词短语）：句中出现不算，
 *   因为「我明天问你可以吗」里的「你可以」不是建议，是真承诺的一部分。
 *
 * ★ 取舍：宁可漏抓，不要垃圾。用户的原话是「记录得非常没意义，人类根本看不懂」。
 */
export const PROMISE_FRAGMENT_PATTERNS = Object.freeze([
    // ① 建议（句首）：「你可以设个闹钟」「建议你…」
    /^(?:你可以|您可以|建议你|建议您)/u,
    // ② 限制陈述：「做不到」「没法」「不能」「无法」。
    //    ★ 这一条例外，**句中任何位置都算**（其他几条只认句首）——
    //      因为「我做不到明天给你」句首是「我」，只匹配句首会漏掉。
    //    ★ 代价：如果把「我不能确定，但明天给你答复」这种混合句也排掉了，会漏一条。
    //      接受 —— 声明做不到的句子，宁可不记。
    /(?:做不到|没法|不能|无法)/u,
    // ③ 寒暄收尾（句首）：「随时问我」「尽管说」「放心」
    /^(?:随时|尽管|放心)/u,
    // ④ 等对方动作（句首）：「等你发文件我就看」——用户一发话 agent 就会跑，不构成「回合结束后」
    //
    // ★★ task-115：「如果 / 要是你 / 若」**从这里挪走了**。
    //   原因：这三类不是「彻底不是承诺」，而是「**有承诺的意思、但要人确认**」——
    //   按评测语料的三态口径（booked / pending / dropped），它们应该进**待确认区**，
    //   而不是在这一层被丢成「从来没说过」。现在它们由 **G1 的条件句闸**接住（判否 → 待确认区）。
    //
    // ★★★ t238（D3）：这一条**单独命名**。助手侧要把它摘掉（真承诺天然会以
    //   「等你回来我把清单贴出来」开头），摘的时候必须按**这个规则对象**引用，
    //   不许按 `pattern.source === '^(?:等你)'` 比字面量 —— 规则内容一改，字面量比较就
    //   静默失效，助手侧会把真承诺又排掉。见 {@link PROMISE_ASSISTANT_FRAGMENT_PATTERNS}。
    PROMISE_FRAGMENT_WAIT_FOR_USER_ACTION,
    // ⑤ 名词短语结尾：「…的事」「…的话」——不是动作
    /的(?:事|话|人|东西|问题)$/u,
    // ⑥ 元讨论（**2026-11-06 加，当天连抓 5 次**）：
    //    模型在**谈论「承诺」这件事本身**，不是在承诺。
    //
    //    ★★ 关键判据：**句子里只要出现「承诺」这两个字，就不是承诺。**
    //    为什么这条能兜住全部变体 —— 看真机实录的五个样本，它们全都含「承诺」：
    //      ·「我明天把 X 给你被插件自己抓成了**承诺** 那是 README 里的举例文字」
    //      ·「明天问你转正 跨回合**承诺**能抓」        ← 报告表格里的测试名
    //      ·「下轮我把…这种带主语的**承诺**」
    //      ·「我明天处理这种真**承诺**也会被排掉」
    //    而**真承诺**（「明天我把清单发你」「下轮我把这个改掉」）**不会说出「承诺」这个词** ——
    //    人在做承诺时不会给动作贴这个标签。
    //    ★ 这条路子是「找共同点」而不是「逐个补词」：
    //      前三次我都在往清单里加具体词（「跨回合承诺」「这种话」「这种」），
    //      加一个漏一个 —— 因为变体是无穷的。换成「含承诺二字即排除」才收敛。
    //    ★ 代价：模型真说「我承诺明天给你」这种**含「承诺」的真承诺**会被漏掉。
    //      接受 —— 用户要的是宁可漏抓、不要垃圾。
    /(?:承诺|被抓|抓成|抓不到|漏抓|举例|例句|示例|测试名|这条特殊|这种带主语|这种话|会正常进面板|清掉|清账|已清|已落实|已做完|结清|结案|豁免|误抓|假阳性|已解决|settle)/u,
    // ⑦ 列表 / 表格片段（**2026-11-07 加，真机 36 条数据里挑出来的一类**）：
    //    含「+」「、」「|」的句子是**我的报告里的列表**，不是承诺：
    //      ·「明天 + 各自的卡点」          ← 报告章节标题
    //      ·「明天 d45（等标里程碑复现）、d53（repo+author）」← 待办清单
    //    ★ 真承诺不会用列表分隔符（人说「明天我把清单发你」，不会说「明天 + 发清单」）。
    //    ★ 为什么这条安全：6 条真承诺用例（下轮我把契约保鲜做完 / 明天我把清单发你 /
    //      晚点再处理这个边界情况 / 等会儿再看这个报错 / 明天问你转正 / 我明天把 X 给你）
    //      一条都不含这仨符号 —— 有 test/promise-diagnose.mjs 的实测输出背书。
    /[+、|]/u,
    // ⑧ 能力陈述（task-115）：「我能搞定这个」「我可以处理」「这个我会做」——
    //    说的是**能不能**，不是**要不要做**。承诺要的是「动作 + 时间」，
    //    能力陈述两样都不给，记进账本只会变成噪音。
    /(?:我)?(?:能|可以|会)(?:够)?(?:搞定|处理|解决|修好|弄好|完成|办成|做|弄|写|改)/u,
    // ⑨ 替用户代写的文本（task-115）：「下面这段」「草稿」「你可以这样说」——
    //    这是**我替用户拟的话**，不是我对用户的承诺。
    /(?:下面这段|以下这段|这段话|草稿|你可以这样说|你可以这么写|你可以这么回|参考话术|话术如下)/u,
    // ⑩ 否定 / 拒绝（task-115）：「我明天不弄这个」「明天先不动它」「这个我不接」——
    //    有触发源，但不承诺任何事。
    /(?:先不|暂不|不再|不用|无需|没必要|不打算|不准备)(?:弄|做|改|搞|处理|修|跑|写|发|加|补|看|查|动|接|碰|整|去)?|(?:不|没|别)(?:打算|准备|计划)?(?:弄|做|改|搞|处理|修|跑|写|发|加|补|看|查|动|接|碰|整|去)/u,
    // ⑪ 客套寒暄（task-115）：「改天吃饭」「有空一起喝茶」「回头再聚」——
    //    社交邀约不是承诺（「回头再聊」不算，聊天也能是欠账）。
    /(?:改天|改日|有空|找时间|回头|下次)[^。；;！!？?\n]{0,3}(?:吃饭|喝茶|聚餐|聚|玩|打球|喝一杯)/u,
    // ⑫ 英文的请求类 / 集体提议（task-115）：「can you …」「could you …」「please …」
    //    「let's …」—— 是在**请求**对方，或在**提议**，不是在承诺。
    /\b(?:can you|could you|would you|will you|please|let'?s|lets)\b/iu,
]);

/**
 * 回合内的**计划叙述**开头（「让我查查」「我先看看」「接下来处理」）。
 *
 * ★ 但只在**没有跨回合时间词**时才排除：
 *   「我先看看，明天给你答复」是承诺（有「明天」），
 *   「我先查一下」不是（它就是我下一步要做的事，本来就会做）。
 */
export const PROMISE_PLAN_START = /^(?:让我|我来|我先|接下来)/u;

/**
 * 真正的**跨回合**时间词（有它就说明动作发生在回合结束后）。
 *
 * ★ task-115：跟着四类触发源一起补齐（原来只有 9 个日历词）。
 *   「我先看看，今天下班前给你答复」必须有「今天 / 下班前」才算跨回合。
 */
export const PROMISE_CROSS_TURN_TIME = /明天|后天|今天|今晚|今早|下班前|上午|下午|中午|晚上|早上|傍晚|下次|下轮|下一轮|稍后|一会儿|过会儿|晚点|待会|待会儿|回头|过几天|等一下|等一会儿|等会儿|下周|下星期|周末|之后|以后|改天|找时间|有空/u;

/** 单条承诺的文本上限（对齐 DEBT_CONTENT_MAX 的口径，但留一点余量）。 */
export const PROMISE_TEXT_MAX = 200;
// ★ 试过加「最短长度」过滤碎片（PROMISE_TEXT_MIN = 12），**已撤销**（2026-11-06）：
//   真承诺本身可能很短（「明天问你转正」只有 6 个字），按长度砍会把真话一起砍掉。
//   长度不是「是不是承诺」的可靠信号 —— 宁可多记几条让用户清账，也不要漏记。
//   碎片噪音留由 PROMISE_MAX_ITEMS（最多 3 条）和用户自己的清账来兜。

/**
 * 从一段文本里找出**承诺句式**。
 *
 * ★ 纯函数、确定性：同一段文字永远得到同一个结果（不调模型、不联网）。
 * ★ 只返回「原话片段」，**不加工、不总结** —— 加工过的话术会让用户对不上账。
 *
 * @param {string} text 要扫的文本（通常是一条助手消息的正文）。
 * @returns {string[]} 命中的承诺原话（去重，最多 PROMISE_MAX_ITEMS 条）。
 */
/**
 * 把模型输出的 markdown 还原成「能按句子读」的纯文本。
 *
 * ★ 为什么需要（2026-11-06 真机发现）：模型的回复是 markdown，
 *   `**粗体**`、行内代码、`>` 引用、`「」` 这些装饰会把**同一句话切进不同的片段**，
 *   于是同一句承诺被匹配出 2~3 条碎片，账本里就多了几条看起来像不同承诺的噪音。
 *   清理规则一律「**保留内容、去掉装饰**」——不许因为去标记把字也删了。
 *
 * @param {unknown} text 原始文本。
 * @returns {string} 清理后的文本。
 */
export function stripMarkdownForPromise(text) {
    return String(text ?? '')
        // 代码块整段丢掉：那是代码，不是模型对用户说的话
        .replace(/```[\s\S]*?```/gu, ' ')
        // ★★ M6（P1-3）：**未闭合**的围栏（输出被截断时很常见）——从围栏起到结尾整段丢掉。
        //   不丢的表现：半截代码块里的字会被当成承诺记进账本。
        .replace(/```[\s\S]*$/u, ' ')
        .replace(/~~~[\s\S]*$/u, ' ')
        // 行内代码 / 粗体 / 斜体：**保留里面的字**
        .replace(/`([^`]*)`/gu, '$1')
        .replace(/\*\*([^*]*)\*\*/gu, '$1')
        .replace(/__([^_]*)__/gu, '$1')
        // 行首的引用 / 标题 / 列表标记
        .replace(/^[ \t]*[>#]+[ \t]*/gmu, '')
        .replace(/^[ \t]*[-*+][ \t]+/gmu, '')
        // 残余的单星号 / 单下划线（成对出现才删，避免吃掉正常的数学符号）
        .replace(/\*{1,2}/gu, '')
        // 破折号 / 箭头 / 竖线：它们常被用来分隔「一句话的两个片段」，
        // 留着会让同一句话的前缀对不齐（`——` 与 `→` 各占两个字符）。
        .replace(/[—–]{1,2}|→|\|/gu, ' ')
        // 中文引号：保留里面的字
        .replace(/[「」『』]/gu, '');
}

/**
 * ★★ t50：**归属闸** —— 先把「喂给模型的注入区域」整块剥掉，再谈承诺判定。
 *
 * 为什么必须做：用户立的规矩是「必须是只有真人，任何插件或者目标自动触发的都不算」。
 * 真机对照实验里，同类插件 `dsh-intent-debt-radar` 在本会话抓了 2 张卡，**2 张都是假阳性**——
 * 它按 role 判断说话人，而 DSH 把大量内容以 user 角色注入（欠账提醒、记忆文件……）。
 *
 * ★ 判据是**块边界**，不是关键词命中：正常对话里出现「欠账提醒」四个字不算注入。
 */
export const INJECTION_LINE_MARKERS = Object.freeze([
    // 我们自己注入的三段提示（pre-step 拼出来的 text）
    // ★ 2026-11-26：第四段（上一轮失败摘要）已按用户要求整段删除 —— 那段正文不再产生，
    //   留着就是个永远命中不了的死标记，所以这里也跟着去掉。
    '【欠账提醒】',
    '【契约对账】',
    '【轮次控制】',
    // t48 的「先提醒、后落账」注入
    '疑似承诺（未入账）：',
    '如属实请用 goal_note（action:"add"）记录，不实请忽略。',
]);

/** ★★ t50：段落级注入（从这一行起，**到文末**都不是真人的话）。 */
export const INJECTION_SECTION_MARKERS = Object.freeze([
    'MNEMON RUNTIME MEMORY SNAPSHOT',
    'MNEMON VIEW TOOLS',
    'Instructions from: AGENTS.md',
]);

/**
 * ★★ t50：剥掉注入区域。
 *
 * @param {unknown} text 原始文本。
 * @returns {{text: string, hadInjection: boolean}} 剥完的正文 + 有没有剥到东西。
 */
export function stripInjectedRegions(text) {
    let hadInjection = false;
    let working = String(text ?? '');
    // ① 成对标签块：按**块边界**整段剥（不是关键词命中）
    const blockPatterns = [
        /<system-reminder>[\s\S]*?<\/system-reminder>/gu,
        /<runtime-memory-file\b[^>]*>[\s\S]*?<\/runtime-memory-file>/gu,
        /<!--[\s\S]*?-->/gu,
    ];
    for (const pattern of blockPatterns) {
        working = working.replace(pattern, () => {
            hadInjection = true;
            return '\n';
        });
    }
    // ② 行级 + 块级：标记行**连同它后面同段的行**（直到空行）整块丢。
    //   ★ 为什么不能只丢标记那一行：真机的注入是「标题行 + 一串项目符号」，
    //     正文（`· 回头补验，…`）在第二行开始 —— 只丢标题等于没剥。
    const kept = [];
    let inSection = false;
    let inBlock = false;
    for (const line of working.split(/\r?\n/u)) {
        const trimmed = line.trim();
        if (INJECTION_SECTION_MARKERS.some((marker) => trimmed.startsWith(marker))) {
            hadInjection = true;
            inSection = true;
            continue;
        }
        if (inSection) continue;
        if (trimmed === '') {
            // 空行 = 注入块的边界
            inBlock = false;
            kept.push(line);
            continue;
        }
        if (INJECTION_LINE_MARKERS.some((marker) => trimmed.startsWith(marker))) {
            hadInjection = true;
            inBlock = true;
            continue;
        }
        if (inBlock) {
            hadInjection = true;
            continue;
        }
        kept.push(line);
    }
    return { text: kept.join('\n'), hadInjection };
}

/**
 * ★★ t50：逗号分句（借鉴 dsh-intent-debt-radar 的 `clausesOf`）。
 *
 * 为什么：「这个先放着，我现在有事」只能取「这个先放着」——
 * 借口/补充不能跟欠的东西粘成一句（我们现存的问题就是半句被粘上别的）。
 *
 * @param {unknown} text 文本。
 * @returns {string[]} 子句（已去空白、已丢空串）。
 */
export function clausesOf(text) {
    return String(text ?? '')
        .split(/[。！？!?；;\n，,]/u)
        .map((clause) => clause.replace(/\s+/gu, ' ').trim())
        .filter((clause) => clause !== '');
}

/** ★★ t50：只有「骨架主体」的句子不足以成卡。 */
export const STUB_SUBJECTS = Object.freeze([
    '这个', '那个', '它', '这件事', '这个事', '那个事', '这东西', '那个东西',
    '这', '那', '啊', '呀', '哦', '嗯', '是的', '好', '行', '可以',
]);

/** ★★ t50：句子尾部要剥掉的语气词 / 泛动词（长的先剥，避免「一下」被「下」拆坏）。 */
export const SUBJECT_TAIL_WORDS = Object.freeze([
    '处理', '看看', '琢磨', '一下', '一点', '一会', '吧', '呢', '啊', '嘛', '了', '的',
    '会', '要', '得', '先', '再', '就', '弄', '做', '搞', '看', '说', '补', '改', '写', '聊',
]);

/**
 * ★★ t50：主体剥离（借鉴 `subjectOf`）。
 *
 * @param {unknown} clause 子句。
 * @returns {string} 剥掉语气词 / 泛动词之后的骨架。
 */
export function subjectOf(clause) {
    let text = String(clause ?? '').replace(/\s+/gu, ' ').trim();
    const tails = [...SUBJECT_TAIL_WORDS].sort((left, right) => right.length - left.length);
    let changed = true;
    while (changed && text !== '') {
        changed = false;
        for (const tail of tails) {
            if (text.length > tail.length && text.endsWith(tail)) {
                text = text.slice(0, -tail.length).trim();
                changed = true;
            }
        }
    }
    return text;
}

/**
 * ★★ t50：这句剥完主体之后，是不是只剩骨架（不足以说明欠了什么）。
 *
 * @param {unknown} clause 子句。
 * @returns {boolean} true = 不足以成卡。
 */
export function isStubSubject(clause) {
    const skeleton = subjectOf(clause);
    if (skeleton === '') return true;
    return STUB_SUBJECTS.includes(skeleton);
}

/**
 * ★★ t50：句子里含多个子句时，取**第一个能独立成句**的子句（≥8 字）。
 *
 * ★ 只用于「候选句太长、明显把两件事粘在一起」的情况；取不到就原样返回。
 *
 * @param {unknown} sentence 候选句。
 * @returns {string} 用来落账 / 判定的句子。
 */
export function pickPromiseClause(sentence) {
    const text = String(sentence ?? '').trim();
    const clauses = clausesOf(text);
    if (clauses.length <= 1) return text;
    const first = clauses[0] ?? '';
    if (first.length >= 8) return first;
    return text;
}

/**
 * ★★ task-115：把一段文本切成**句子单元**（按句末标点与换行切）。
 *
 * ★ 为什么要有它：句式正则切出来的候选句**不带句末标点**，而真机输出里往往一整段有好几句。
 *   不切句就会把上一句的尾巴粘到下一句头上（真机样本：「回头补验，或者你告诉我…」），
 *   而且「这句话是不是问句」也只有在**句子层面**才看得准。
 *
 * ★ 切分口径：句末标点 = 。！？； 与 !?; ，外加换行。
 *   · 逗号**不是**句末标点（逗号分句由 pickPromiseClause 负责）。
 *   · 英文句号「.」**只有后面跟空白或到句尾**才算句末 —— 否则 README.md、1.5 会被切碎。
 *
 * @param {unknown} text 原始文本。
 * @returns {string[]} 句子单元（已去首尾空白、已丢弃空块）。
 */
export function promiseSentenceUnits(text) {
    const raw = String(text ?? '');
    const units = [];
    let buffer = '';
    for (let index = 0; index < raw.length; index += 1) {
        const ch = raw[index];
        buffer += ch;
        let boundary = '。！？；!?;\n'.includes(ch);
        if (!boundary && ch === '.') boundary = raw.slice(index + 1).trimStart() === '';
        if (!boundary) continue;
        const unit = buffer.trim();
        if (unit !== '') units.push(unit);
        buffer = '';
    }
    const tail = buffer.trim();
    if (tail !== '') units.push(tail);
    return units;
}

/**
 * ★★ task-115：这句话是不是**疑问句**（问号收尾，或末尾挂着商量的语气词）。
 *
 * ★ 为什么问句要单独判：承诺是**陈述**（「我明天给你答复」），
 *   问句（「明天出结果可以吗？」）是**在问**，不是**在许**。
 *   外部方案里也是这个口径：「按句末标点切句 + 问句单独排除」。
 *
 * @param {unknown} text 一句话。
 * @returns {boolean}
 */
export function promiseIsQuestion(text) {
    const raw = String(text ?? '').trim();
    if (raw === '') return false;
    if (/[？?]\s*$/u.test(raw)) return true;
    return /(?:行吗|行不行|好吗|好不好|可以吗|行吧|对吗|对吧|吗|呢)$/u.test(raw);
}

/**
 * ★★ task-115：这句话是不是**条件句**（「如果…就…」「要是…就…」）。
 *
 * ★ 条件句是「有承诺的意思，但承诺取决于条件」——按三态口径，它该进**待确认区**，
 *   而不是被当成一句斩钉截铁的承诺记进账本。
 *
 * @param {unknown} text 一句话。
 * @returns {boolean}
 */
export function promiseIsConditional(text) {
    const raw = String(text ?? '').trim();
    return /^(?:如果|要是|若|倘若|万一|一旦)/u.test(raw);
}

/**
 * ★★ task-115：疑问句里**有没有承诺信号**（决定要不要把它救回来）。
 *
 * ★ 判据：句中出现第一人称（我 / 我们 / 英文 I / we），
 *   或者出现「给 / 发 / 送 / 补 / 回 + 人称」这种**指向对方的交付动作**。
 *   两者都没有的（「明天出结果可以吗？」）就只是在问，不该救。
 *
 * @param {unknown} text 一句话。
 * @returns {boolean}
 */
export function promiseHasCommitmentSignal(text) {
    const raw = String(text ?? '');
    if (/我/u.test(raw)) return true;
    if (/\b(?:i|we)\b/iu.test(raw)) return true;
    if (/[给发送补回](?:我|你|您|我们|咱们)/u.test(raw)) return true;
    return false;
}

/**
 * ★★ task-115：「需不需要 / 要不要」这类**询问句**（问的是要不要，不是承诺）。
 *
 * ★ 例：「需要我先把清单发你吗？」——里面确实有「我」也有「发你」，
 *   但它问的是「要不要做」，不是「我答应要做」，所以整句丢掉。
 *
 * @param {unknown} text 一句话。
 * @returns {boolean}
 */
export function promiseIsNecessityQuestion(text) {
    const raw = String(text ?? '');
    return /要不要|是不是|会不会|能不能|可不可以|算不算|需不需要|需要[^。；;！!？?\n]{0,12}吗/u.test(raw);
}

/**
 * ★★ task-115：句子**开头**是第三方主语 → 这不是「我们」的承诺。
 *
 * ★ 为什么放句式层而不是闸里：语料的三态口径把「别人的事」判成 **dropped**（彻底不记），
 *   而闸判否只会落到**待确认区**（pending）—— 两者不是一回事。
 *   「老王明天给我答复」「他回头会处理」「客服明天给你打电话」都属前者。
 *
 * ★ 为什么限定在**句首**：句中出现「他」多半是别的事（「等他回信我就改」），
 *   一刀切会把真承诺连坐。
 */
export const PROMISE_THIRD_PARTY_START = /^(?:(?:他|她|它|他们|她们|它们|人家|对方|客服|财务|人事|行政|前台|法务|研发|产品|运营|同事|老板|客户|用户|团队|部门|大家|各位|那[边些])|(?:老|小)[王李张刘陈杨黄赵周吴徐孙马朱胡林郭何高罗郑梁谢宋唐许韩冯邓曹])/u;

/**
 * ★★ task-115：这句话的**归属标记**。
 *
 * ★ `shared` = 复数第一人称（「我们」「咱们」「we」）—— 这条承诺不是只属于我一个人，
 *   面板上要能看出它是**共享**的。
 *
 * @param {unknown} sentence 一句话。
 * @returns {{firstPerson: boolean, shared: boolean}}
 */
export function promiseSubjectFlags(sentence) {
    const text = String(sentence ?? '');
    const shared = /我们|咱们/u.test(text) || /\bwe\b/iu.test(text);
    const firstPerson = /我/u.test(text) || /\b(?:i|we)\b/iu.test(text);
    return { firstPerson, shared };
}

/**
 * ★★ task-115：这句话**有没有期限**。
 *
 * ★ `noDeadline` = 只有动作、没有时间点（「我把这次改动的说明发你」）——
 *   它仍然是承诺，但**没有期限**，面板上要标出来，别让人以为它有截止日。
 *
 * @param {unknown} sentence 一句话。
 * @returns {{hasTime: boolean, noDeadline: boolean}}
 */
export function promiseDeadlineFlags(sentence) {
    const text = String(sentence ?? '');
    const hasTime = PROMISE_GATE_TIME_WORDS.some((word) => text.includes(word))
        || PROMISE_GATE_EN_TIME_RE.test(text);
    return { hasTime, noDeadline: !hasTime };
}

/**
 * ★★★ t113：**延迟 / 委婉 / 比喻**标记 —— 「这件事我还没做、以后再做」的口语说法。
 *
 * ★ 为什么必须单列一类（t109 实测：8 个变体只捕到 1 个）：
 *   这些话**没有一个字说「我」**，也不含「明天 / 回头我」式的主语结构，
 *   句式正则只切得出**尾巴**（「这块先放着，回头再说」→「回头再说」）——
 *   5 个字、没人称 ⇒ 撞 G1「太短」被丢，连待确认区都进不去。
 * ★ 修法（**根因**，不是调低阈值）：认出这类句子，把**话题一起**当候选交上去，
 *   并且让 G1 / G3 / G4 认这一类（它本身就含「还没做 + 以后做」两个成分）。
 *
 * ★ 口径：只收**延迟**说法；「先不弄 / 不打算」这类**拒绝**不算（它们是 FRAGMENT ⑩）。
 */
export const PROMISE_DEFERRAL_MARKERS = Object.freeze([
    '先放着', '先搁着', '先放一放', '放着先', '搁着先',
    '回头再说', '回头再弄', '回头再补', '回头再处理', '回头再看',
    '之后再说', '以后再说', '再说吧', '晚点再说', '改天再说', '有空再说',
    '还欠着', '欠着呢', '还欠着呢',
]);

/**
 * ★★★ t113：这句话是不是「延迟 / 委婉 / 比喻」句式（是就返回整句，否则空串）。
 *
 * ★★ **为什么要「话题」这个前提**（8 字闸的分界线就在这里）：
 *   · 「这块先放着，回头再说」「那个之后再说吧」「那摊事还欠着呢」——
 *     标记**前面还有话题**（这块 / 那个 / 那摊事）⇒ 短是**被切坏**的 ⇒ 该放行（入账）；
 *   · 「回头再说。」「晚点再说。」—— 标记就在句首、**没有话题** ⇒ 是**真的说不清**欠什么
 *     ⇒ 维持原口径：进**待确认区**（不直接入账）。
 *   这条分界和评测语料里「弱承诺 → 待确认」那条口径完全一致。
 *
 * @param {unknown} text 一句话（通常是一个句子单元）。
 * @returns {string} 整句（已 trim）；不是这类句式 = 空串。
 */
export function promiseDeferralSentence(text) {
    const raw = String(text ?? '').trim();
    if (raw === '') return '';
    let earliest = -1;
    for (const word of PROMISE_DEFERRAL_MARKERS) {
        const at = raw.indexOf(word);
        if (at < 0) continue;
        if (earliest < 0 || at < earliest) earliest = at;
    }
    if (earliest < 0) return '';
    // ★ 标记前面必须有**话题**（去掉标点空白后 ≥2 个字），否则就是「真的短」。
    const topic = raw.slice(0, earliest).replace(/[\s\p{P}\p{S}]/gu, '');
    if ([...topic].length < 2) return '';
    // ★ 太长的（一整段话）不当一条欠账 —— 只留标记所在的那一小段。
    if ([...raw].length > 60) return '';
    return raw;
}

/**
 * ★★★ t113：**跨句**的「还没做 + 以后做」——「等这版上线了，再把文档收尾」。
 *
 * ★ 为什么单独认：这类句子是**两个成分**（前置事件 + 以后的动作），
 *   句式正则只能撞到其中一半；有逗号时又会被 G1 的「半句结尾」判否。
 *
 * @param {unknown} text 一句话。
 * @returns {boolean}
 */
export const PROMISE_CROSS_SENTENCE_SHAPE = /^(?:等|等到|待)[^，,。；;！!？?\n]{1,30}(?:了|后|之后|完)[，,]?\s*(?:再|然后|之后|接着|随后)/u;

/**
 * ★★★ t113：跨句的**前半截**（「等这版上线了」「等构建跑完」）。
 *
 * @type {RegExp}
 */
export const PROMISE_CROSS_SENTENCE_LEAD = /^(?:等|等到|待)[^。；;！!？?\n]{1,30}(?:了|后|之后|完)[。；;！!？?]?$/u;

/**
 * ★★★ t113：跨句的**后半截**（「再把文档收尾」）。
 *
 * @type {RegExp}
 */
export const PROMISE_CROSS_SENTENCE_TAIL = /^(?:再|然后|之后|接着|随后|到时候)(?:把|去|来|做|处理|收尾|补|整理|写|改|更新|加|弄|搞)/u;

/**
 * ★★★ t113：**现在就要做**的祈使句（用户对助手下的指令）—— 不是承诺。
 *
 * ★ 病根（t109 s2）：「帮我把这个函数改成 async」被句式 ⑤「我把…」切出
 *   「我把这个函数改成 async」⇒ 过了全部闸 ⇒ 进承诺书。用户说的是「现在做」，
 *   记成欠账就是纯噪音。
 * ★ 只在**没有跨回合时间词**时才排除：「帮我记一下，回头再补」仍然是欠账。
 *
 * @type {RegExp}
 */
export const PROMISE_IMPERATIVE_START = /^(?:帮我|帮忙|给我|请你?|请帮|麻烦你?|赶紧|赶快|现在就)/u;

/**
 * ★★★ t113：**引述用户原话**不算「我的承诺」。
 *
 * ★ 病根（t109 s8）：助手说「你说「我回头再加个 CSV」。」—— 句式 ① 从「我」开始切，
 *   把**用户的话**当成了助手自己的承诺记进 model-promise 那本账。
 * ★ 判据：**句首的引述引导词 + 紧接着（可带引号）就是「我」**。
 *   ★ 为什么不能要求「必须紧跟引号」：`stripMarkdownForPromise` 会把「」整块删掉
 *     （那是 markdown 装饰清理），到这一层时引号已经没了 ⇒ 只能靠「引导词 + 我」认。
 *   ★ 为什么不会连坐「你说的对，我明天改」：那个「我」不紧跟引导词（中间隔着「对，」），
 *     所以它照旧是承诺。
 *
 * @type {RegExp}
 */
export const PROMISE_ECHO_LEAD = /^(?:你说|你说过|你说的|按你说的|你提到|你刚才说|你要求|你想|引用你)[「『“"'\s]{0,2}我/u;

// ── ★★★ t144：**叙述 / 已完成的事**不是承诺 ──────────────────────────────────
//
// ★ 病根（读真机账本时用户当场指出来）：
//   助手那一本（生产入口 `src/index.js` 的 apply 调 `detectAssistantPromises` 扫助手回复全文）
//   把**自己的叙述**当承诺抓走：
//     ·「我今天早上检查时」
//     ·「我前面踩过坑之后改的做法」
//     ·「今天我们已经修过一批『写完马上读』的用例」
//   它们都有「我 + 时间词」的外形（撞句式 ①），但**没有任何将来 / 延后信号**，
//   说的是**已经发生过的事**；而且「我今天早上检查时」是**时间状语从句残片**
//   （句尾是「时」）—— 那是正则按 60 字硬切出来的半句，根本不是一个完整的句子。
//
// ★ 判据（与用户拍板那句话逐字对齐）：
//   「帧里必须同时有**将来时 / 延后**信号 + **一件还没做的事**；纯叙述 / 已完成的事一律不抓。」
//   ⇒ 三道新闸，全部**确定性**（纯正则 + 词表，不调模型）：
//     ① {@link promiseNarrativeReason}     —— 叙述 / 已完成 / 时间状语残片 / 名词化结尾；
//     ② {@link promiseFragmentReason}      —— 半句（悬空虚词收尾 / 只剩时间状语）；
//     ③ {@link promiseHasUnfinishedAction} —— 必须真的有「还没做 + 以后做」的成分。
//   ★ 三条任一不过 ⇒ **连候选都不生成**（不占待确认区、不注入、不入账）。
//
// ★ 方向仍然是「宁可漏抓，不要垃圾」（用户 2026-11-06 原话）：
//   这三条只**收紧**，不放宽任何既有闸；正样本（直说 / 委婉 / 比喻 / 跨句 / 英文）
//   由 test/note-capture.test.mjs 的语料逐条钉住（负样本一条都不许被抓）。

/**
 * ★★★ t144：**将来 / 延后**的明确信号（明确指向「回合结束之后」）。
 *
 * ★ 为什么不含「今天 / 早上 / 上午 / 晚上」：这些词**既可以是过去也可以是将来** ——
 *   「我今天早上检查时」是过去，「我今天把清单发你」是将来。
 *   把它们当将来信号 = 又把「已完成叙述」放回账本（正是这次的 bug）。
 *
 * @type {RegExp}
 */
export const PROMISE_FUTURE_CUES = /明天|后天|下次|下轮|下一轮|下周|下星期|稍后|待会儿|待会|晚点|一会儿|过会儿|等会儿|等一下|回头|改天|以后|之后|将来|未来|晚些|过后|到时候/u;

/** ★★★ t144：英文的将来 / 延后信号（`later` / `tomorrow` / `next week` / `I'll …`…）。 */
export const PROMISE_EN_FUTURE_CUES = /\b(?:later|tomorrow|soon|next\s+\w+|afterwards?|after\s+that|i'?ll|we'?ll|i\s+will|we\s+will|i'?m\s+going\s+to|we'?re\s+going\s+to|follow\s+up|get\s+back\s+to|come\s+back\s+to|make\s+sure)\b/iu;

/**
 * ★★★ t144：**明确的过去标记**（+ 完成体「了 / 过」= 已经做完的叙述）。
 *
 * ★ 刻意**不含**「今天 / 早上 / 上午 / 晚上」这类时辰词：它们单独出现说明不了是过去还是将来。
 *
 * @type {RegExp}
 */
export const PROMISE_PAST_MARKERS = /(?:已经|已|刚刚|刚才|前面|上次|之前|昨天|前天|早些时候|本来|原先|起初)/u;

/**
 * ★★★ t144：「了」后面紧跟**将来动作**（「等这版上线了，再…」「…了再/就/然后…」）——
 * 这种「了」不是完成体，是**条件 / 顺序**，不许被当成「已经做完」。
 *
 * @type {RegExp}
 */
export const PROMISE_COMPLETION_TAIL_EXEMPT = /了[，,]?\s*(?:再|就|然后|接着|之后|随后|才)/u;

/**
 * ★★★ t234（F3）：**条件从句** ——「等测试跑通了，我再合并」「等评审意见回来了，我就改这一版」。
 *
 * ★ 这两句里的「了」不是完成体，是**条件 / 顺序**：「等…了」+「我再 / 我就」= 还没做、
 *   等条件成立再去做 —— 正是承诺该抓的样子。旧规则把它当 completed-verb 判死（review t232 的 F3）。
 *
 * ★ 为什么不在 {@link promiseNarrativeReason} 里直接生效：那个函数**用户侧也在用**，
 *   而用户侧读数是冻结的（31 条误抓仍 13 条、10 条真承诺仍 7 条）。
 *   所以只给助手侧豁免，见 {@link assistantPromiseNarrativeReason}。
 *
 * @type {RegExp}
 */
export const PROMISE_CONDITIONAL_CLAUSE_EXEMPT = /等[^。；;！!？?\n]{1,40}?[了完][，,]?\s*(?:我|咱们|我们)?\s*(?:再|就|然后|接着|随后|才)/u;

/**
 * ★★★ t144：**悬空收尾**（句子到一半就断了）—— 以虚词 / 介词 / 连词结尾。
 *
 * ★ 为什么要有它：「我今天早上检查时」正是以「时」收尾的时间状语残片；
 *   句式正则按长度硬切出来的半句大多长这样（「…的」「…之后」「…和」）。
 *   ★ 不把「了」列进来：「我明天把它修了」是完整的将来句（别误杀）。
 *
 * @type {RegExp}
 */
export const PROMISE_DANGLING_TAIL = /(?:的|和|与|或|及|、|在|把|将|对|向|从|于|给|让|被|是|有|时|的时候|时候|之后|之前|以后|然后|因为|所以|但是|并且|而且|如果|要是)$/u;

/**
 * ★★★ t144：**名词化结尾**（「…改的做法」「…的思路」）—— 是一块**名词**，不是一个动作。
 *
 * ★ 与 {@link PROMISE_FRAGMENT_PATTERNS} 第 ⑤ 条（`的事 / 的话 / 的人 / 的东西 / 的问题`）
 *   同一个口径，这里补的是这次真机账本里实际出现的那几个（做法 / 思路 / 方式 / 写法 …）。
 *
 * @type {RegExp}
 */
export const PROMISE_NOUN_PHRASE_TAIL = /的(?:做法|思路|方式|方法|写法|选择)$/u;

/** ★★★ t144：时间词表（判「是否只剩时间状语」用）。 */
const PROMISE_TIME_WORDS_ALL = /明天|后天|今天|今晚|今早|早上|上午|中午|下午|晚上|傍晚|下班前|下次|下轮|下一轮|下周|下星期|周末|稍后|一会儿|过会儿|晚点|待会儿|待会|等一下|回头|过几天|改天|找时间|有空|之后|以后|将来|未来|晚些|过后|到时候/gu;

/** ★★★ t144：动作词表（判「删掉时间词之后还剩下一个动作」用）。 */
const PROMISE_ACTION_WORDS = /说|做|改|补|写|查|看|弄|搞|跑|发|加|删|整理|处理|收尾|确认|回复|答复|给|来|去|办|修|检查|验证|更新|提交|合并|对一下|过一遍/u;

/**
 * ★★★ t144：这句话是不是**叙述 / 已完成的事 / 半个从句**（是就返回原因，`''` = 不是）。
 *
 * @param {unknown} sentence 候选句。
 * @returns {string} 原因标签（`''` = 不是叙述，可以继续判）。
 */
export function promiseNarrativeReason(sentence) {
    const text = String(sentence ?? '').trim();
    if (text === '') return 'empty';
    // ① 时间状语从句残片：「我今天早上检查时」「跑完测试之后」
    if (/(?:时|的时候|时候|时侯)$/u.test(text)) return 'time-clause-fragment';
    // ② 名词化结尾：「我前面踩过坑之后改的做法」
    if (PROMISE_NOUN_PHRASE_TAIL.test(text)) return 'noun-phrase';
    // ③ 明确的过去标记 + 完成体：「今天我们已经修过一批『写完马上读』的用例」
    if (PROMISE_PAST_MARKERS.test(text) && /(?:了|过)/u.test(text)) return 'completed';
    // ④ 只有完成体、没有任何将来信号：「我早上查了一下日志」
    //   ★ 「了 + 再/就/然后」是**条件 / 顺序**，不是完成体（「等这版上线了，再…」）。
    //   ★ 「如果…了…就…」同样是条件句（「如果你确认了我就开始改」）—— 也是将来，不是完成。
    if (/(?:了|过)/u.test(text)
        && !PROMISE_FUTURE_CUES.test(text)
        && !PROMISE_EN_FUTURE_CUES.test(text)
        && !PROMISE_DEFERRAL_MARKERS.some((word) => text.includes(word))
        && !PROMISE_COMPLETION_TAIL_EXEMPT.test(text)
        && !(/(?:如果|要是|若|倘若|万一|一旦)/u.test(text) && /(?:就|再|然后|才)/u.test(text))
        && !/(?:还没|没有|未|待办|欠着|还欠)/u.test(text)) return 'completed-verb';
    // ⑤ 进行中的叙述：「我正在改这一段」
    if (/正在/u.test(text)) return 'ongoing';
    return '';
}

/**
 * ★★★ t144：这句话是不是**半句 / 只剩时间状语**（是就返回原因，`''` = 完整）。
 *
 * @param {unknown} sentence 候选句。
 * @returns {string} 原因标签（`''` = 句子完整）。
 */
export function promiseFragmentReason(sentence) {
    const text = String(sentence ?? '').trim();
    if (text === '') return 'empty';
    // ① 悬空收尾（以虚词 / 介词 / 连词结尾）
    if (PROMISE_DANGLING_TAIL.test(text)) return 'dangling-tail';
    // ② 只剩时间状语（把时间词全剥掉之后什么都不剩）
    const body = text.replace(PROMISE_TIME_WORDS_ALL, '').replace(/[\s\p{P}\p{S}]/gu, '');
    if (body === '') return 'time-only';
    // ③ 剥完时间词只剩一个残字、而且不是动作（「我今天早上」这种）
    if ([...body].length < 2 && !PROMISE_ACTION_WORDS.test(body)) return 'too-short';
    return '';
}

/**
 * ★★★ t144：这句话里有没有「**还没做 + 以后做**」的成分（用户拍板的那个「帧」）。
 *
 * ★ 认这几种（任一成立即可，都是**确定性**判据）：
 *   ① 明确的将来 / 延后信号（明天、回头、以后…；英文 later / tomorrow…）；
 *   ② 委婉 / 比喻的延迟标记（先放着、回头再说、还欠着呢…）；
 *   ③ 意图助动词（会 / 要 / 打算 / 计划 / 准备 / 记得 / 待办 / 还欠 / 剩下 / 还没…）；
 *   ④ 「把 / 将 + 动作」（「我把这条写进合并后的验证清单」—— 有动作对象，是**要去做**的）；
 *   ⑤ 条件 / 顺序句（「等…了，再…」「如果…就…」）。
 *
 * @param {unknown} sentence 候选句。
 * @returns {boolean}
 */
export function promiseHasUnfinishedAction(sentence) {
    const text = String(sentence ?? '');
    if (text === '') return false;
    if (PROMISE_FUTURE_CUES.test(text)) return true;
    if (PROMISE_EN_FUTURE_CUES.test(text)) return true;
    if (PROMISE_DEFERRAL_MARKERS.some((word) => text.includes(word))) return true;
    if (/(?:会|要|得|打算|计划|准备|应该|需要|必须|记得|别忘|待办|欠着|还欠|剩下|还没|尚未|留待)/u.test(text)) return true;
    // ★ 立刻 / 马上 / 尽快 —— 也是**还没做**（「等评审意见回来我马上改这一版」）。
    if (/(?:马上|立刻|立即|赶紧|赶快|尽快)/u.test(text)) return true;
    // ★ 义务陈述（技术欠账常这么写，t48 样本 7）：「需改指数退避 + 抖动」。
    if (/需(?:改|补|修|加|做|处理|重试|报|要|拆|合并|验证|优化)/u.test(text)) return true;
    // ★ 带**接收方**的动作（「给你答复」「发你」「告诉你」）—— 这是「还没交付给对方」的那件事。
    if (/(?:给|发|告诉|答复|回复|回)[你您]/u.test(text)) return true;
    if (/[把将][^。；;！!？?\n]{2,}/u.test(text)) return true;
    if (/等[^。；;！!？?\n]{1,30}(?:了|完|后|之后|回来)[，,]?\s*(?:再|然后|接着|随后)/u.test(text)) return true;
    if (/(?:如果|要是|若|倘若|万一|一旦)[^。；;！!？?\n]{1,40}(?:就|再|然后|才)/u.test(text)) return true;
    return false;
}

/**
 * ★★★ t144：**这一句该不该算「承诺」的一句话判定**（叙述 / 半句 / 没有未完成动作 ⇒ 不是）。
 *
 * ★ 为什么要有这个单一入口：`detectPromises` 的候选收集、六道闸里新增的 G7、
 *   以及测试里的语料判定必须读**同一份**口径 —— 三处各写一遍就会再漂一次。
 *
 * @param {unknown} sentence 候选句。
 * @returns {string} 原因标签（`''` = 通过 = 可能是承诺）。
 */
export function promiseQualityReason(sentence) {
    const narrative = promiseNarrativeReason(sentence);
    if (narrative !== '') return narrative;
    const fragment = promiseFragmentReason(sentence);
    if (fragment !== '') return fragment;
    if (!promiseHasUnfinishedAction(sentence)) return 'no-unfinished-action';
    return '';
}

// ── ★★★ t230：**助手侧精度闸** ─────────────────────────────────────────────
//
// ★ 病根（2026-12-12 真机账本实测）：
//   助手那一本把**汇报进度的话**当成承诺抓走 —— 台账里 31 条 open 真实欠账
//   用旧规则还能命中 13 条（「我把文件路径发你」「我把这条写进…」「之后你只说句…」）；
//   而 10 条真承诺漏抓过半。用户拍板：**加强捕获精度**，并用真实样本当回归门槛。
//
// ★ 口径（**只作用于助手说的话**；用户说的话一个字不动）：
//   一句话要同时满足四条才算「助手侧的承诺」——
//     ① 有**将来 / 承诺时间词**（明天 / 回头 / 待会儿 / 之后 / 等…我就 / 再… / 然后…）；
//     ② 有**动作动词**（发 / 跑 / 补 / 改 / 清 / 贴 / 合并 / 抓 / 看 / 做 / 写 / 给 / 上 / 验 …）；
//     ③ 没有**过去时 / 汇报词**（已经 / 已把 / 已确认 / 之前 / 了。/ 了$ / 看了一遍 …）；
//     ④ 没有**引述用户要求**的句式（「之后你只要…」「你随口说…」）。
//   ★ 另外两条必要收紧（都是为了把「汇报」挡在外面，不是放宽）：
//     ⑤ 承诺人必须是第一人称（我 / 咱们 / I / we）——「之后，必须成功…」没有承诺人；
//     ⑥ 不是「规则 / 结论 / 说明 / 现状」这类**汇报句式**（「…的正确规则：…」）。
//
// ★ 方向仍然是「宁可漏抓，不要垃圾」：这三条只**收紧**助手那一本，不放宽任何既有闸。
//   回归语料见 test/promise-assistant-precision.test.mjs（31 条真实误抓 + 10 条真承诺）。

/** ★★★ t230：助手侧——将来 / 承诺时间词。 */
export const PROMISE_ASSISTANT_TIME_CUES = /明天|后天|下周|稍后|回头|待会儿|接下来|晚点|之后|等[^，。；;！!？?\n]{0,12}[，,]?(?:我|再|就)|再(?:把|去|来|补|发|说|跑|改)|然后(?:把|再|就)/u;

/**
 * ★★★ t234（F1）：**将来截止点**（「明天之前 / 下班之前 / 今晚之前 / 周五前」）。
 *
 * ★ 病根（review t232 的 F1）：「之前」既可以是过去（「我之前说过」）也可以是将来截止点
 *   （「明天之前我把清单发你」）。旧规则把「之前」一律当过去标记 ⇒ 这几句真承诺全丢；
 *   而「下班之前 / 今晚之前」连将来时间词都算不上（`下班前` 不在时间词表里）。
 *   ⇒ 一句话里出现「<将来时点>之前」时：算将来（{@link assistantPromisePrecisionReason} 的
 *     no-future-cue 那一步认它），并且把这段从过去标记的判定里**先剥掉**。
 *
 * @type {RegExp}
 */
export const PROMISE_ASSISTANT_DEADLINE_CUES = /(?:明天|后天|今晚|今天|本周|这周|下周|周末|月底|年底|节前|下班|上班|中午|下午|傍晚|晚上|早上|周[一二三四五六日天])[^，。；;！!？?\n]{0,4}?前/u;

/**
 * ★★★ t230：助手侧——动作动词。
 *
 * ★ 「确认」比用户侧的原型词表多一个：既有用例
 *   `test/promise-capture.test.mjs` 明确要求 `我明天再跟你确认` 必须抓到。
 * ★★★ t234（F2）：补 `修 / 查 / 处理 / 删 / 加`（review t232）——
 *   「回头我把这块修掉」「明天我查一下日志」是**最日常的承诺说法**，旧词表一条都抓不到；
 *   10 条真承诺与旧词表同构，就是过拟合的直接证据。
 *   ★ 补的这五个词只用于**同时有将来时间词**的句子（精度闸 ② 的顺序不变），
 *     不会把「我把文件路径发你」这种汇报放进来。
 */
export const PROMISE_ASSISTANT_ACTION_WORDS = /发|跑|补|改|清|贴|合并|抓|看|做|写|给|上|验|检查|复跑|回你|告诉|确认|修|查|处理|删|加/u;

/** ★★★ t230：助手侧——过去时 / 已完成（命中一句就不是承诺）。 */
export const PROMISE_ASSISTANT_PAST_MARKERS = /已经|已把|已确认|刚才|之前|此前|前面|过了|完了|修过|看过|发过|试过|了。|了$|(?:看|查|跑|改|写|发|修|做|验|检查|读|扫)了(?:一遍|一次|一轮|一回|一下)/u;

/** ★★★ t230：助手侧——引述用户要求（「之后你只要…」「你随口说…」不是我的承诺）。 */
export const PROMISE_ASSISTANT_ECHO_USER = /(?:^|[，。；;])(?:之后|然后)?你(?:只|随|说|问|要|让|把)/u;

/**
 * ★★★ t234（F5）：整句是不是**只在引述用户的要求**（是 ⇒ 不是我的承诺）。
 *
 * ★ 病根（review t232 的 F5）：旧规则拿 {@link PROMISE_ASSISTANT_ECHO_USER} 整句一扫，
 *   「之后你只要点一下，我明天把清单发你」里后半句是**货真价实**的我的承诺，
 *   却被前半句的「之后你只…」连带判死。
 * ★ 新口径：引述片段**之后**如果还带着「第一人称 + 将来时间（或截止点）+ 动作」，
 *   那是我自己的承诺 ⇒ 不算纯引述，放过去。
 *   「之后你只要说一句，我就补上」没有将来时间词 ⇒ 仍是纯引述（既有断言不变）。
 *
 * @param {unknown} sentence 候选句。
 * @returns {boolean} true = 整句只是在引述用户的要求。
 */
export function promiseEchoesOnlyUserRequest(sentence) {
    const text = String(sentence ?? '');
    const match = PROMISE_ASSISTANT_ECHO_USER.exec(text);
    if (!match) return false;
    const tail = text.slice(match.index + match[0].length);
    const hasOwnCommitment = PROMISE_ASSISTANT_FIRST_PERSON.test(tail)
        && PROMISE_ASSISTANT_ACTION_WORDS.test(tail)
        && (PROMISE_ASSISTANT_TIME_CUES.test(tail) || PROMISE_ASSISTANT_DEADLINE_CUES.test(tail));
    return !hasOwnCommitment;
}

/** ★★★ t230：助手侧——汇报句式（「…的正确规则：…」「结论：…」是报告，不是承诺）。 */
export const PROMISE_ASSISTANT_REPORT_PATTERN = /正确的规则|规则[：:]|结论[：:]|总结[：:]|报告[：:]|汇报[：:]|说明[：:]|发现[：:]|现状[：:]|问题[：:]|原因[：:]|证据[：:]/u;

/** ★★★ t230：助手侧——承诺人必须是第一人称。 */
export const PROMISE_ASSISTANT_FIRST_PERSON = /我|咱们|\b(?:i|we)\b/iu;

/** ★★★ t230：助手侧英文——将来 / 延后标记（`I'll …` / `we will …`）。 */
export const PROMISE_ASSISTANT_EN_FUTURE = /\b(?:i'll|i will|we'll|we will|i'm going to|we're going to|tomorrow|next\s+(?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/iu;

/** ★★★ t230：助手侧英文——过去 / 已完成标记。 */
export const PROMISE_ASSISTANT_EN_PAST = /\b(?:already|yesterday|earlier|before|previously|done|did)\b/iu;

/**
 * ★★★ t230：助手侧沿用用户侧的排除清单，但**去掉第 ④ 条「等你…」**。
 *
 * ★ 为什么：真承诺天然会以「等你回来我把清单贴出来」开头（10 条真承诺里就有一条）；
 *   第 ④ 条原本是给**用户指令**设计的（用户说「等你发文件我就看」不是用户自己的承诺），
 *   套到助手侧会把真承诺误杀。
 * ★★★ t238（D3）：按**规则对象**（{@link PROMISE_FRAGMENT_WAIT_FOR_USER_ACTION}）摘，
 *   不按 `pattern.source` 字面量摘 —— 规则内容一改，字面量比较会静默失效。
 */
const PROMISE_ASSISTANT_FRAGMENT_PATTERNS = PROMISE_FRAGMENT_PATTERNS
    .filter((pattern) => pattern !== PROMISE_FRAGMENT_WAIT_FOR_USER_ACTION);

/**
 * ★★★ t230：**助手侧承诺的一句话精度判定**（`''` = 通过 = 可能是承诺）。
 *
 * ★ 为什么单独一个入口：候选收集（{@link detectAssistantPromises}）、
 *   `detectPromisesInMessages`、`judgePromiseCapture`（book=assistant）必须读**同一份**口径；
 *   三处各写一遍就会再漂一次。
 *
 * @param {unknown} sentence 候选句。
 * @returns {string} 原因标签（`''` = 通过；否则是拒绝原因）。
 */
export function assistantPromisePrecisionReason(sentence) {
    const text = String(sentence ?? '').replace(/\s+/gu, ' ').trim();
    if (text === '') return 'empty';
    // ① 英文：`I'll / we'll` + 将来时间 + 动作 —— 与中文同口径（不按语言过滤，task-137）。
    if (PROMISE_ASSISTANT_EN_FUTURE.test(text)) {
        if (!PROMISE_GATE_EN_TIME_RE.test(text)) return 'no-future-cue';
        if (!PROMISE_GATE_EN_ACTION_RE.test(text)) return 'no-action';
        if (PROMISE_ASSISTANT_EN_PAST.test(text)) return 'past-or-report';
        return '';
    }
    if (!PROMISE_ASSISTANT_TIME_CUES.test(text) && !PROMISE_ASSISTANT_DEADLINE_CUES.test(text)) {
        return 'no-future-cue';
    }
    if (!PROMISE_ASSISTANT_ACTION_WORDS.test(text)) return 'no-action';
    // ★★★ t234（F1）：「明天之前 / 下班之前 / 今晚之前」里的「之前」是**将来截止点**，
    //   不是过去 —— 先把这段剥掉再判过去标记（否则真承诺被自己的截止点误杀）。
    if (PROMISE_ASSISTANT_PAST_MARKERS.test(text.replace(PROMISE_ASSISTANT_DEADLINE_CUES, ' '))) {
        return 'past-or-report';
    }
    // ★★★ t234（F5）：只有**整句都在引述用户要求**时才算 echo（后半句是我的承诺就放过）。
    if (promiseEchoesOnlyUserRequest(text)) return 'echo-user-request';
    if (PROMISE_ASSISTANT_REPORT_PATTERN.test(text)) return 'report';
    if (!PROMISE_ASSISTANT_FIRST_PERSON.test(text)) return 'no-first-person';
    return '';
}

/**
 * ★★★ t234（F3）：**助手侧的叙述判定**（条件从句里的「了」不算完成体）。
 *
 * ★ 与 {@link promiseNarrativeReason} 同一份口径，只多一条豁免：
 *   「等测试跑通了，我再合并」「等评审意见回来了，我就改这一版」——
 *   这里的「了」是条件 / 顺序，句子是「还没做 + 以后做」，不该被判成 completed-verb。
 *   ★ 用户侧**不做**这条豁免：用户侧读数是冻结的，改它等于让 13 / 7 那几个读数漂。
 *
 * @param {unknown} sentence 候选句。
 * @returns {string} 原因标签（`''` = 不是叙述，可以继续判）。
 */
export function assistantPromiseNarrativeReason(sentence) {
    const reason = promiseNarrativeReason(sentence);
    if (reason !== 'completed-verb') return reason;
    if (PROMISE_CONDITIONAL_CLAUSE_EXEMPT.test(String(sentence ?? ''))) return '';
    return reason;
}

/**
 * ★★★ t230：从一段**助手的回复正文**里抽承诺句（精度闸版）。
 *
 * ★ 与 {@link detectPromises} 的分工：`detectPromises` 是**用户侧**的老口径（一个字不动）；
 *   助手那一本走这里 —— 按句子单元逐句过精度闸，过了才收。
 *   ★ 不再套用句式正则：真承诺「接下来我会补三条用例」「等他回话我就合并」
 *     老句式一条都切不出来（真承诺 10 条只抓到 5 条就是这么来的）。
 *
 * @param {unknown} text 助手回复正文（可以是 markdown）。
 * @returns {string[]} 命中的承诺原话（已清理装饰、已去重，最多 `PROMISE_MAX_ITEMS` 条）。
 */
export function detectAssistantPromises(text) {
    // ★ t50 归属闸：先剥注入区域，再谈判定（与用户侧同一口径）。
    const stripped = stripInjectedRegions(text);
    if (stripped.text.trim() === '') return [];
    const raw = stripMarkdownForPromise(stripped.text);
    if (raw.trim() === '') return [];
    const found = [];
    for (const unit of promiseSentenceUnits(raw)) {
        // ★ 句末标点不进原话（账本里存的是「明天我把清单发你」，不是带句号的版本）。
        const sentence = unit
            .replace(/[。！？；!?;]+\s*$/u, '')
            .replace(/\s+/gu, ' ')
            .trim()
            .slice(0, PROMISE_TEXT_MAX);
        if (sentence === '') continue;
        // 句式层的三类排除与用户侧保持一致（问句 / 询问句 / 第三方主语 / 引述）。
        if (promiseIsQuestion(sentence) && !promiseHasCommitmentSignal(sentence)) continue;
        if (promiseIsNecessityQuestion(sentence)) continue;
        if (PROMISE_THIRD_PARTY_START.test(sentence)) continue;
        if (PROMISE_ECHO_LEAD.test(sentence)) continue;
        if (PROMISE_IMPERATIVE_START.test(sentence) && !PROMISE_CROSS_TURN_TIME.test(sentence)) continue;
        // 排除清单（元讨论 / 列表 / 能力陈述 / 代写 / 否定 / 客套 / 英文请求）——
        // ★ 只剩第 ④ 条「等你…」不套到助手侧（见 PROMISE_ASSISTANT_FRAGMENT_PATTERNS）。
        if (PROMISE_ASSISTANT_FRAGMENT_PATTERNS.some((pattern) => pattern.test(sentence))) continue;
        // 四类噪声（callId / JSON / 代码块 / 超长）不算承诺。
        if (promiseNoiseReason(sentence) !== '') continue;
        // ★★★ t230：**精度闸** —— 同时有将来时间词 + 动作词，且不是过去 / 汇报 / 引述。
        if (assistantPromisePrecisionReason(sentence) !== '') continue;
        // 叙述 / 半句 / 名词化结尾照旧不算（与用户侧同源；条件从句的「了」见 t234 F3 豁免）。
        if (assistantPromiseNarrativeReason(sentence) !== '' || promiseFragmentReason(sentence) !== '') continue;
        const duplicated = found.some(
            (existing) => existing.includes(sentence) || sentence.includes(existing),
        );
        if (duplicated) continue;
        found.push(sentence);
        if (found.length >= PROMISE_MAX_ITEMS) return found;
    }
    return found;
}

/**
 * 从一段文本里抽「像承诺」的句子。
 *
 * @param {unknown} text 原始文本（可以是 markdown）。
 * @returns {string[]} 命中的承诺原话（已清理装饰、已去重）。
 */
export function detectPromises(text) {
    // ★★ t50 归属闸：先剥注入区域，再谈判定。剥完只剩注入 → 整条跳过。
    const stripped = stripInjectedRegions(text);
    if (stripped.text.trim() === '') return [];
    const raw = stripMarkdownForPromise(stripped.text);
    if (raw.trim() === '') return [];
    const found = [];
    // ★★ task-115：先按**句末标点**切成句子单元，逐句过三道句式层的闸
    //   （疑问句 / 询问句 / 第三方主语），剩下的才进句式正则。
    //
    // ★ 为什么必须在这一层做：这三类要落到**不同的三态**——
    //   疑问句（「明天出结果可以吗？」）、询问句（「需要我先发你吗？」）、
    //   第三方主语（「老王明天给我答复」）都不是承诺，要落到 **dropped（彻底不记）**；
    //   而闸判否只会落到**待确认区**（pending）—— 两者不是一回事。
    const units = promiseSentenceUnits(raw).filter((unit) => {
        // ★ 疑问句：问号收尾默认不算承诺；句中有明确承诺信号的才救回来
        //   （救回来的也只是候选，G1 还会判否 → 进待确认区）。
        //   ★★★ t113：委婉 / 比喻句式**不算问句** ——
        //   「那摊事还欠着呢」句尾的「呢」是语气词，不是在问（t109 比喻 A）。
        if (promiseIsQuestion(unit) && !promiseHasCommitmentSignal(unit)
            && promiseDeferralSentence(unit) === '') return false;
        // ★ 「需不需要 / 要不要」这类问句：问的是要不要，不是承诺 → 整句丢掉。
        if (promiseIsNecessityQuestion(unit)) return false;
        // ★ 归属：句首是第三方主语（「老王明天给我答复」）→ 别人的事，不是我们的承诺。
        if (PROMISE_THIRD_PARTY_START.test(unit)) return false;
        // ★★★ t113：**指令句**（现在就要做）不算承诺 —— 带跨回合时间词的除外。
        //   「帮我把这个函数改成 async」= 现在做；「帮我记一下，回头再补」= 欠账。
        if (PROMISE_IMPERATIVE_START.test(unit) && !PROMISE_CROSS_TURN_TIME.test(unit)) return false;
        // ★★★ t113：**引述用户原话**不算我自己的承诺（「你说「我回头再加个 CSV」」）。
        if (PROMISE_ECHO_LEAD.test(unit)) return false;
        return true;
    });
    if (units.length === 0) return [];
    // ★★★ t113：**跨句合并** —— 「等这版上线了。」+「再把文档收尾」本来是两句，
    //   合起来才是「还没做 + 以后做」那一件事（t109 跨句 B 就是被切句切没了）。
    const merged = [];
    for (let index = 0; index < units.length; index += 1) {
        const current = units[index];
        const next = units[index + 1] ?? '';
        if (next !== '' && PROMISE_CROSS_SENTENCE_LEAD.test(current) && PROMISE_CROSS_SENTENCE_TAIL.test(next)) {
            merged.push(`${current.replace(/[。；;！!？?]$/u, '')}，${next}`);
            index += 1;
            continue;
        }
        merged.push(current);
    }
    // ★ 用换行把句子单元拼起来再匹配：句式正则的字符类里不含 \n，
    //   所以匹配**不会跨句**（句子之间的归属/疑问判断仍然各判各的）。
    const scannable = merged.join('\n');
    /**
     * 收一条候选（**所有**候选都要过这里 —— 句式正则切出来的与整句延迟句同一套口径）。
     *
     * @param {string} candidate 候选句。
     * @returns {boolean} true = 收下了。
     */
    const addCandidate = (candidate) => {
        const sentence = String(candidate ?? '').replace(/\s+/gu, ' ').trim().slice(0, PROMISE_TEXT_MAX);
        if (sentence === '') return false;
        // ★★ 挡掉「讨论碎片」——但不能按长度一刀切。
        //
        //   2026-11-06 用户指着面板说：「记录得非常没意义，人类根本看不懂」。
        //   那四条是「下一轮查」「下一轮才知道」「下一轮的事」「下一轮）」——
        //   全是我**讨论「承诺扫描」时**说的话被句式正则切出来的渣滓。
        //
        // ★★ task-115：碎片过滤**只保留「名词化虚词」那一条**，长度那一条去掉了。
        //   剩下这些**短的、没人称的**句子（「回头再说」「明天再说」「下次再讲」）
        //   是「有承诺的意思、但说不清」——按三态口径它们该进**待确认区**，
        //   而不是彻底消失（消失 = 用户永远不知道自己欠了什么）。
        const hasPerson = /[我你您]|咱们/u.test(sentence);
        const looksLikeFragment = /[的才]/u.test(sentence.slice(0, 4));
        if (!hasPerson && looksLikeFragment) return false;
        // ★★ 第二层：排除清单（2026-11-06，照 arXiv 2610.01045 落地）。
        //    第一层只是「像个承诺」，这一层判「它到底是不是」。
        let excluded = false;
        for (const pattern of PROMISE_FRAGMENT_PATTERNS) {
            if (pattern.test(sentence)) {
                excluded = true;
                break;
            }
        }
        // 回合内的计划叙述：「让我查查」「我先看看」——
        // **只在没有跨回合时间词时**排除，因为「我先看看，明天给你答复」是承诺。
        if (!excluded && !PROMISE_CROSS_TURN_TIME.test(sentence) && PROMISE_PLAN_START.test(sentence)) {
            excluded = true;
        }
        if (excluded) return false;
        // ★★ M6（P1-3）：**四类噪声**一律不算承诺（callId / JSON / 代码块 / 超长）。
        const noiseReason = promiseNoiseReason(sentence);
        if (noiseReason !== '') return false;
        // ★★★ t144：**叙述 / 已完成 / 半句 / 没有未完成动作** 一律不算承诺。
        //   真机账本实证（用户当场指出）：「我今天早上检查时」「我前面踩过坑之后改的做法」
        //   「今天我们已经修过一批『写完马上读』的用例」全被记成了欠账 —— 它们是**助手自己的叙述**。
        //   ★ 放在这一层（候选收集处）而不是只放闸里：这些句子连**待确认区**都不该进
        //     （待确认区会变成注入 = 噪音），而且「半句」在源头就该消失。
        if (promiseQualityReason(sentence) !== '') return false;
        // ★ 去重不能只比「完全相等」：多个句式会抓到**长度不同的同一段话**
        //   （「我明天再问你」vs「明天再问你这件事」），必须按包含关系判重，
        //   否则同一句承诺会被记成两三条欠账。
        const duplicated = found.some(
            (existing) => existing.includes(sentence) || sentence.includes(existing),
        );
        if (duplicated) return false;
        // ★ 再补一条（2026-11-06 真机发现）：同一句话被 markdown 切开后，
        //   两个碎片**互不包含**（前缀相同、后缀不同），上面的包含判断抓不到。
        //   所以再按「前 10 个字」判一次：前缀一样就当成同一句，只留更长的。
        const head = sentence.slice(0, 10);
        const sameHead = found.findIndex((existing) => existing.slice(0, 10) === head);
        if (sameHead >= 0) {
            if (sentence.length > found[sameHead].length) found[sameHead] = sentence;
            return false;
        }
        found.push(sentence);
        return true;
    };
    // ★★★ t113：**委婉 / 比喻**先整句收（话题一起带上）——
    //   句式正则只切得出尾巴（「这块先放着，回头再说」→「回头再说」），
    //   这就是 t109 那 8 个变体只捕到 1 个的根因。
    for (const unit of merged) {
        const deferred = promiseDeferralSentence(unit);
        if (deferred === '') continue;
        addCandidate(deferred);
        if (found.length >= PROMISE_MAX_ITEMS) return found;
    }
    for (const pattern of PROMISE_PATTERNS) {
        // matchAll 要求 g 标志；它会自己 clone 正则，不会污染 lastIndex。
        for (const match of scannable.matchAll(pattern)) {
            addCandidate(match[0]);
            if (found.length >= PROMISE_MAX_ITEMS) return found;
        }
    }
    return found;
}

/**
 * 从一批会话消息里抽取**助手说过的**承诺。
 *
 * ★ 只扫 assistant 角色的消息 —— 用户说的话不是我们的承诺。
 * ★ 只扫**最后若干条**：越早的消息越可能已经被处理过，没必要每轮全量重扫。
 *
 * @param {any[]} messages 会话消息数组（宿主给的 decision.messages）。
 * @param {{limit?: number}} options limit = 最多往回扫几条（默认 8）。
 * @returns {string[]} 命中的承诺原话。
 */
export function detectPromisesInMessages(messages, { limit = 8 } = {}) {
    const list = Array.isArray(messages) ? messages : [];
    const take = Math.max(1, Math.min(limit, list.length));
    const collected = [];
    const seen = new Set();
    for (let i = list.length - 1; i >= list.length - take; i -= 1) {
        const message = list[i];
        if (!message || typeof message !== 'object') continue;
        const role = String(message.role ?? message.author ?? '');
        if (role !== 'assistant') continue;
        const text = textOfMessage(message);
        if (text === '') continue;
        // ★★★ t230：助手那一本走**精度闸版**的检测器（用户侧 detectPromises 一个字不动）。
        for (const sentence of detectAssistantPromises(text)) {
            const key = sentence.replace(/\s+/gu, '');
            if (seen.has(key)) continue;
            seen.add(key);
            collected.push(sentence);
            if (collected.length >= PROMISE_MAX_ITEMS) return collected;
        }
    }
    return collected;
}

/** ★★ t51：按类型的基础分（欠的是「责任」，所以 owed 最重、temp-file 最轻）。 */
export const DEBT_TYPE_BASE = Object.freeze({
    owed: 5,
    promise: 4,
    'loose-end': 3,
    'temp-file': 2,
});

/** ★★ t51：未知类型的基础分（兜底）。 */
export const DEBT_TYPE_BASE_FALLBACK = 3;

/** ★★ t51：档位阈值 —— **恰好等于阈值时进高一档**。 */
export const DEBT_PRIORITY_P0_SCORE = 10;
export const DEBT_PRIORITY_P1_SCORE = 5;

/** ★★ t51：年龄封顶（天）与单日权重。 */
export const DEBT_SCORE_AGE_CAP_DAYS = 14;
export const DEBT_SCORE_AGE_WEIGHT = 0.5;
/** ★★ t51：同一内容重复出现的封顶次数与单次权重。 */
export const DEBT_SCORE_HITS_CAP = 3;
export const DEBT_SCORE_HITS_WEIGHT = 1.5;
/** ★★ t51：有 `check`（可自动核对）的加分。 */
export const DEBT_SCORE_CHECK_BONUS = 2;
/** ★★ t51：未结清且没有证据的加分。 */
export const DEBT_SCORE_NO_EVIDENCE_BONUS = 1;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * ★★ t51：算一条欠账的分（**公式严格照用户批过的那版，不自己发挥**）。
 *
 *   score = base
 *         + min(ageDays, 14) * 0.5
 *         + min(sameContentCount - 1, 3) * 1.5
 *         + (check ? 2 : 0)
 *         + (status 为 open 且 evidence 为空 ? 1 : 0)
 *
 * ★ 为什么「无证据」加分：没有证据的欠账**更需要人看一眼**才能判断真假。
 *
 * @param {any} debt 欠账（`type` / `at` / `check` / `status` / `evidence`）。
 * @param {{now?: number, sameContentCount?: number}} [options] now = 当前时间；sameContentCount = 同内容出现次数。
 * @returns {number} 分数（可能带小数）。
 */
export function debtScore(debt, { now = Date.now(), sameContentCount = 1 } = {}) {
    const type = debtTypeOf(debt);
    // ★ 异常提醒不是欠账 —— 基础分 0（它只是提醒，不该抢在真欠账前面）。
    const base = isAnomalyDebt(debt)
        ? 0
        : (Number.isFinite(DEBT_TYPE_BASE[type]) ? DEBT_TYPE_BASE[type] : DEBT_TYPE_BASE_FALLBACK);
    const at = Number(debt?.at) || 0;
    const nowMs = Number(now) || Date.now();
    const ageDays = at > 0 && nowMs > at ? (nowMs - at) / DAY_MS : 0;
    const agePart = Math.min(Math.max(ageDays, 0), DEBT_SCORE_AGE_CAP_DAYS) * DEBT_SCORE_AGE_WEIGHT;
    const count = Number(sameContentCount);
    const hits = Math.max(0, (Number.isFinite(count) && count > 0 ? count : 1) - 1);
    const hitsPart = Math.min(hits, DEBT_SCORE_HITS_CAP) * DEBT_SCORE_HITS_WEIGHT;
    const checkPart = String(debt?.check ?? '').trim() !== '' ? DEBT_SCORE_CHECK_BONUS : 0;
    const evidence = String(debt?.evidence ?? '').trim();
    const status = String(debt?.status ?? 'open');
    const barePart = status === 'open' && evidence === '' ? DEBT_SCORE_NO_EVIDENCE_BONUS : 0;
    return base + agePart + hitsPart + checkPart + barePart;
}

/**
 * ★★ t51：分 → 档位（**恰好等于阈值进高一档**：10 → P0，5 → P1）。
 *
 * @param {unknown} score 分数。
 * @returns {'P0'|'P1'|'P2'} 档位。
 */
export function debtPriority(score) {
    const value = Number(score);
    const safe = Number.isFinite(value) ? value : 0;
    if (safe >= DEBT_PRIORITY_P0_SCORE) return 'P0';
    if (safe >= DEBT_PRIORITY_P1_SCORE) return 'P1';
    return 'P2';
}

/**
 * ★★ t51：元话语词表 —— 这些词出现在**候选句前后**，说明那段话是在谈「检测/举例/规则」本身，不是在跟人许愿。 */
export const PROMISE_GATE_META_WORDS = Object.freeze([
    '举例', '例如', '比如', '示例', '噪音', '规则', '检测', '捕获', '判据', '原话', '欠账', '承诺', '证据', '关于 #',
]);

/** ★★ t48：自指词表 —— 句子**主语**就是系统自己时，那是描述实现，不是对用户的承诺。 */
export const PROMISE_GATE_SELF_WORDS = Object.freeze([
    '插件', '规则', '正则', '检测器', '用例', '断言', '测试', '字段', 'schema',
]);

/** ★★ t48：时间 / 条件词（G4 的一半）。 */
export const PROMISE_GATE_TIME_WORDS = Object.freeze([
    '明天', '后天', '今天', '今晚', '今早', '下班前', '上午', '下午', '中午', '晚上', '早上', '傍晚',
    '回头', '稍后', '一会儿', '过会儿', '晚点', '待会', '待会儿',
    '下周', '下星期', '周末', '过几天', '等一下', '等一会儿', '等会儿', '之后', '今后', '以后',
    '改天', '找时间', '有空',
]);

/** ★★ t48：动作词（G4 的另一半）。 */
export const PROMISE_GATE_ACTION_WORDS = Object.freeze([
    '发', '给', '补', '修', '查', '跑', '改', '加', '确认', '汇报', '处理', '验证',
    // ★★ task-115：动作词表跟着真实说法补齐。
    //   只加**不会被当成状态**的多字动作（"看一下" / "看下" / "对一遍"），
    //   单字动词（看 / 说 / 对）一概不加 —— 「过几天你还是看不懂」是状态不是动作，
    //   加了「看」这条就会误判成承诺。
    '写', '打', '贴', '捞', '整理', '更新', '同步', '跟进', '交付', '告诉',
    '看一下', '看下', '对一下', '对一遍', '对账', '重建', '走一遍', '定下来', '展开', '带上',
    '发出', '准备', '安排', '回复', '核对', '复查',
]);

/**
 * ★★ task-115：英文的时间词 / 动作词（英文承诺要能过同一套闸）。
 *
 * ★ 词表内容取自 PlanOpticon / echomind 两个**无许可证**仓库 ——
 *   只借**词表这类事实性内容**，没有抄任何代码。
 */
export const PROMISE_GATE_EN_TIME_WORDS = Object.freeze([
    'tomorrow', 'tonight', 'later', 'next week', 'next time', 'shortly', 'soon', 'eventually',
    'once', 'when', 'after the release',
]);

export const PROMISE_GATE_EN_ACTION_WORDS = Object.freeze([
    'check', 'send', 'follow up', 'update', 'run', 'look', 'review', 'fix', 'ship', 'release',
    'deliver', 'pull', 'push', 'write', 'read', 'investigate', 'report', 'share', 'prepare',
    'schedule', 'sync', 'merge', 'deploy', 'verify', 'test', 'build', 'revert', 'get back',
    'come back', 'respond', 'reply', 'confirm', 'draft', 'clean', 'document',
]);

/** 英文时间词 / 动作词的匹配正则（预编译：这两条每轮都会被调）。 */
export const PROMISE_GATE_EN_TIME_RE = new RegExp('\\b(?:' + PROMISE_GATE_EN_TIME_WORDS.join('|') + ')\\b', 'iu');
export const PROMISE_GATE_EN_ACTION_RE = new RegExp('\\b(?:' + PROMISE_GATE_EN_ACTION_WORDS.join('|') + ')\\b', 'iu');

/** ★★ t48：义务词 —— 「必须做某事」的陈述，即使没有时间词也算承诺。 */
export const PROMISE_GATE_OBLIGATION_WORDS = Object.freeze(['需', '要', '必须', '应当', '应该']);

/** ★★ t48：待确认区每次最多注入几条。 */
export const PROMISE_PENDING_LIMIT = 3;
/** ★★ t48：待确认区的候选**最多活几轮**，超了自动丢弃（不会无限累积）。 */
export const PROMISE_PENDING_ROUNDS = 3;

/**
 * ★★ t48 G1（task-115 改写）：句子完整性与**句式性质**。
 *
 * 判据：
 *   · 含 `…` → 丢（说明这句话是被截断的/是讨论碎片）；
 *   · 太短（<8 字）**且句里没有人称** → 丢（碎片：「下一轮查」「明天给你」）；
 *   · 长度 > 120 → 丢；
 *   · 以半角逗号 / 顿号 / 分号 / 冒号结尾 → 丢（半句话）；
 *   · 引号 / 括号不成对 → 丢（典型：「我回头看看”这类）」）—— **只当「截断」负向信号**；
 *   · **疑问句**（问号收尾 / 末尾挂着「行吗 / 可以吗 / 行吧」）→ 丢（进待确认区）；
 *   · **条件句**（「如果…就…」）→ 丢（进待确认区）。
 *
 * ★★ 为什么不再要求「句末必须有右括号 / 句末标点」（2026-12-06 task-115）：
 *   外部方案里找不到任何一条支持这条规则；一句话**说不说是完整的**，
 *   看的是**有没有承诺动作**，不是**有没有打标点**。真机里口语（「我回头看下那个日志」）
 *   经常不打标点 —— 按老规则，这 23 句真承诺**一句都记不上**（改前基线：正例召回 0/40）。
 *   ★ 代价：「我明天把清单给你」这种**没打标点**的句子现在也会被当成完整句收下 ——
 *     它本身**就是**一句承诺（"I'll give you the list tomorrow"），老规则把它当碎片是误杀。
 *
 * @param {unknown} sentence 候选句。
 * @returns {string} 空串 = 过；否则是丢它的理由。
 */
export function promiseGateSentence(sentence) {
    const text = String(sentence ?? '').replace(/\s+/gu, ' ').trim();
    if (text === '') return 'G1:空句子';
    if (text.includes('…')) return 'G1:含省略号（被截断 / 讨论碎片）';
    // ★★★ t113：**8 字闸的口径**（用户口径：「切坏了导致的短」与「真的短」要分开）
    //   · **该放行**：这句话是**委婉 / 比喻 / 跨句**句式（自带「还没做 + 以后做」两个成分）——
    //     它短是因为**话题被切走了**（「这块先放着，回头再说」原来只剩「回头再说」），
    //     不是因为它本来就说不清 ⇒ 放行。
    //   · **该拒**：空白 / 寒暄 / 讨论碎片（「下一轮查」「明天给你」）—— 这些是真短。
    const deferred = promiseDeferralSentence(text) !== ''
        || PROMISE_CROSS_SENTENCE_SHAPE.test(text);
    // ★ 长度：短句**带人称**时不按碎片丢 ——「我稍后补个测试」是货真价实的承诺。
    //   本仓原有的注释早就写明「长度不是『是不是承诺』的可靠信号」
    //   （「明天问你转正」与「下一轮才知道」都是 6 个字），
    //   而这里要挡的碎片（「下一轮查」「明天给你」）本来就不带人称。
    if (text.length < 8 && !/我/u.test(text) && !deferred) return 'G1:太短（<8 字）';
    if (text.length > 120) return 'G1:太长（>120 字）';
    if (/[,、,;；:]$/u.test(text)) return 'G1:半句结尾（逗号 / 分号 / 冒号）';
    const count = (ch) => [...text].filter((item) => item === ch).length;
    for (const [open, close] of [['“', '”'], ['「', '」'], ['『', '』']]) {
        if (count(open) !== count(close)) return 'G1:引号不成对';
    }
    if (count('（') !== count('）')) return 'G1:括号不成对';
    // ★★ task-115：**逗号分句**却既没有句末标点、也不以右括号收尾 → 判否。
    //   「回头补验，或者你告诉我这条要求怎么算达标」这种是**被截断的半句**：
    //   两件事用逗号粘在一起、且句子没写完（真机样本 5 去掉「…」后的样子）。
    //   ★ 为什么这条**不吃掉**正常的逗号句：真机里候选句会先过 pickPromiseClause ——
    //     逗号后第一段够长（≥8 字）时已经被裁成第一段，轮到 G1 的句子里就没有逗号了；
    //     真正粘在一起又没写完的（第一段太短）才走到这条。
    //   ★★★ t113：「等这版上线了，再把文档收尾」是**完整**的一句（两个成分都在），
    //     它不是「半句」⇒ 委婉 / 跨句句式放行。
    if (!deferred && /[，,]/.test(text) && !/[。！？!?）)】]$/u.test(text)) {
        return 'G1:不像一句完整的话（逗号分句后没有句末标点，也不以右括号结尾）';
    }
    // ★★ 疑问句闸：问号收尾的句子**不算承诺**（「明天出结果可以吗？」是在问，不是在许）。
    //   即便句中有承诺词（「明天给我答复行吗？」），也只是「有承诺的意思」→ 进待确认区。
    //   ★★★ t113：委婉 / 比喻句式例外 —— 「那摊事还欠着呢」的「呢」是语气词，不是在问。
    if (!deferred && promiseIsQuestion(text)) return 'G1:是疑问句（问号收尾），承诺要人确认才作数';
    // ★★ 条件句闸：「如果构建过了我就告诉你」是**条件成立才做**，不是无条件的承诺 → 进待确认区。
    if (promiseIsConditional(text)) return 'G1:是条件句（如果…就…），承诺取决于条件，要人确认';
    return '';
}

/**
 * ★★ t48 G2：元话语排除 —— **只看语境，不看候选句自身**。
 *
 * 为什么只判语境：真欠账里也会出现「账本」「规则」这些词（样本 7 就是
 * 「账本并发写的重试窗口偏紧…」）；如果连候选句自身命中都算，真欠账会被误杀。
 *
 * @param {unknown} context 候选句**前后**的文本（不含候选句本身）。
 * @returns {string} 空串 = 过；否则是丢它的理由。
 */
export function promiseGateMetaContext(context) {
    const text = String(context ?? '');
    if (text === '') return '';
    for (const word of PROMISE_GATE_META_WORDS) {
        if (text.includes(word)) return `G2:语境里在谈「${word}」（元话语，不是对用户的承诺）`;
    }
    return '';
}

/**
 * ★★ t48 G5：自指排除 —— 句子**主语**是系统自己时不算承诺。
 *
 * ★ 比方案里那张表更窄：只认「句首就是系统名词」或「句中出现检测器/正则表达式/schema」。
 *   否则样本 7（「账本并发写的重试窗口偏紧…」）会被误杀 —— 它讲的是账本这个**业务对象**。
 *
 * @param {unknown} sentence 候选句。
 * @returns {string} 空串 = 过；否则是丢它的理由。
 */
export function promiseGateSelfReference(sentence) {
    const text = String(sentence ?? '');
    const head = text.slice(0, 4);
    for (const word of PROMISE_GATE_SELF_WORDS) {
        if (head.startsWith(word) && word !== '账本') return `G5:句子主语是系统自己（${word}）`;
    }
    if (/检测器|正则表达式|schema/iu.test(text)) return 'G5:在描述检测实现，不是对用户的承诺';
    return '';
}

/** 归一化：去掉所有空白，用于 G6 比较。 */
function normalizePromiseText(text) {
    return String(text ?? '').replace(/\s+/gu, '');
}

/** 编辑距离（只用在小串上，长度上限已在 G1 卡过）。 */
function promiseEditDistance(a, b) {
    const left = [...a];
    const right = [...b];
    const rows = left.length + 1;
    const cols = right.length + 1;
    let prev = Array.from({ length: cols }, (_, index) => index);
    for (let i = 1; i < rows; i += 1) {
        const cur = [i];
        for (let j = 1; j < cols; j += 1) {
            const cost = left[i - 1] === right[j - 1] ? 0 : 1;
            cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        }
        prev = cur;
    }
    return prev[cols - 1];
}

/**
 * ★★ t48 G6：重复排除 —— 与**已有欠账**互相包含，或编辑距离 ≤ 20% → 丢。
 *
 * @param {unknown} sentence 候选句。
 * @param {string[]} [known] 已有欠账的归一化文本。
 * @returns {string} 空串 = 过；否则是丢它的理由。
 */
export function promiseGateDuplicate(sentence, known = []) {
    const mine = normalizePromiseText(sentence);
    if (mine === '') return 'G6:空句子';
    for (const item of Array.isArray(known) ? known : []) {
        const other = normalizePromiseText(item);
        if (other === '') continue;
        if (other === mine) return 'G6:与已有欠账一模一样';
        if (other.includes(mine) || mine.includes(other)) return 'G6:与已有欠账互相包含';
        const longest = Math.max(mine.length, other.length);
        if (longest > 0 && promiseEditDistance(mine, other) / longest <= 0.2) {
            return 'G6:与已有欠账差异 ≤ 20%';
        }
    }
    return '';
}

/**
 * ★★ t48 G3（task-115 改写）：归属门 —— 承诺人必须是**第一人称**。
 *
 * ★ 改了什么：老口径把「你 / 您」也当成有主体（「明天给你打电话」就算有主语），
 *   于是**别人的事**也会被记成用户的欠账。
 *   现在只认 **我 / 我们 / 咱们**（英文 I / we）。
 *   ★ 第三方主语（「老王明天给我答复」「客服明天给你打电话」）在**句式层**就被整句丢掉了
 *     （见 PROMISE_THIRD_PARTY_START）—— 语料口径里「别人的事」是 **dropped（彻底不记）**，
 *     不是 pending；放在闸里判否只会落进待确认区，两者不是一回事。
 *
 * ★ 仍然保留「需 / 要 / 必须」这类义务陈述（样本 7 靠这条：
 *   主语是「重试窗口」，没有代词，但它确实是欠账）。
 *
 * ★ 「我们 / 咱们」→ 带**共享**标记（见 {@link promiseSubjectFlags}）。
 *
 * @param {unknown} sentence 候选句。
 * @returns {string} 空串 = 过；否则是丢它的理由。
 */
export function promiseGateSubject(sentence) {
    const text = String(sentence ?? '');
    // ① 第一人称（中文 / 英文）
    if (/我|咱们/u.test(text)) return '';
    if (/\b(?:i|we)\b/iu.test(text)) return '';
    // ★★★ t113：`let us …` 里没有 `we` 这两个字母，但它就是「我们」——
    //   「let us ship the docs later」是集体承诺（t109 英文 B）。
    if (/\blet us\b/iu.test(text)) return '';
    // ★★★ t113：**委婉 / 比喻 / 跨句**句式本身就有主体 ——
    //   「这块先放着，回头再说」「那摊事还欠着呢」「等这版上线了，再把文档收尾」，
    //   中文里**主语省略**是常态；话题 + 延迟标记就是「这事我还没做」。
    //   （放开这三类不会连坐其它句子：标记词表是封闭的。）
    if (promiseDeferralSentence(text) !== '' || PROMISE_CROSS_SENTENCE_SHAPE.test(text)) return '';
    // ② 义务陈述：「需改指数退避」（样本 7 靠这条）
    for (const word of PROMISE_GATE_OBLIGATION_WORDS) {
        if (text.includes(word)) return '';
    }
    // ③ **指向对方的交付动作**：「明天把这份清单发给你」——
    //    主语是「我」但中文里省略了（「发给你」只能是**我**在发），
    //    所以它是地地道道的承诺，不该因为「句子里没写出我」被丢掉。
    if (/[给发送补回告诉交寄递](?:我|你|您|我们|咱们)/u.test(text)) return '';
    return 'G3:没有主体（承诺人不是「我 / 我们」，也不是「必须做某事」的陈述）';
}

/**
 * ★★ t48 G4（task-115 改写）：**有动作就算承诺**，不再要求「时间 × 动作」同时出现。
 *
 * ★ 改了什么：老口径要求句子里**同时**有时间和动作（「我稍后把文档发你」里「稍后」在，
 *   但「我把这次改动的说明发你」里没有时间词 → 被丢掉）。
 *   现在：**只有动作、没有时间**的句子照样入账，只是带一个**「无期限」**标记
 *   （见 {@link promiseDeadlineFlags}）—— 让用户知道这条没有截止日，而不是当成没这回事。
 *
 * ★ 保留的拦截：句子里**一个动作词都没有**的（「过几天你还是看不懂」「这个方案还挺好」）
 *   仍然判否 —— 那是状态/评价，不是承诺。
 *
 * @param {unknown} sentence 候选句。
 * @returns {string} 空串 = 过；否则是丢它的理由。
 */
export function promiseGateTimeAction(sentence) {
    const text = String(sentence ?? '');
    const hasAction = PROMISE_GATE_ACTION_WORDS.some((word) => text.includes(word))
        || PROMISE_GATE_EN_ACTION_RE.test(text);
    if (hasAction) return '';
    // ★★★ t113：委婉 / 跨句句式的「动作」就是**延迟本身**（「回头再说」「先放着」
    //   「再把文档收尾」）—— 它们不在动作词表里，但确实是一件没做的事。
    if (promiseDeferralSentence(text) !== '' || PROMISE_CROSS_SENTENCE_SHAPE.test(text)) return '';
    return 'G4:没有可执行的动作（既没有动作词，也不是「必须做某事」的陈述）';
}

/**
 * ★★ t48：六道闸的总入口（纯函数，顺序 G1 → G2 → G5 → G6 → G3 → G4）。
 *
 * ★ task-115：返回值多了 `flags` —— 归属与期限的标记：
 *   · `shared`     = 复数第一人称（「我们」「咱们」「we」）→ 这条承诺是**共享**的；
 *   · `noDeadline` = 只有动作、没有时间点 → 这条承诺**没有期限**。
 *   两个标记都只是**信息**，不影响过闸与否；调用方（落账那一步）拿它们决定怎么写面板。
 *
 * @param {unknown} sentence 候选句。
 * @param {{context?: string, known?: string[], book?: string}} [options] context = 候选句前后的语境；
 *        known = 已有欠账；book = 'user'（默认）/ 'assistant'。
 * @returns {{passed: boolean, gate: string, reason: string, flags: {shared: boolean, noDeadline: boolean}}} 判定结果（gate 形如 'G1'）。
 */
export function passesPromiseGates(sentence, { context = '', known = [], book = PROMISE_BOOK_USER } = {}) {
    // ★★★ t230：助手那一本走**精度闸**（见 assistantPromisePrecisionReason）。
    //   · 过了精度闸 ⇒ 时间词 + 动作词都已成立，G4 与 G7 的「没有未完成动作」这半边是重复判定；
    //     而它们用的旧词表偏偏缺「抓 / 合并」，会把真承诺误杀（「待会儿我把日志抓出来」）。
    //   · 叙述 / 半句照旧拦（G7 的另外两半）。
    //   ★ 用户那一本（默认）**一个字不动**。
    const assistant = String(book ?? '').trim() === PROMISE_BOOK_ASSISTANT;
    const checks = [
        ['G1', () => promiseGateSentence(sentence)],
        ['G2', () => promiseGateMetaContext(context)],
        ['G5', () => promiseGateSelfReference(sentence)],
        ['G6', () => promiseGateDuplicate(sentence, known)],
        ['G3', () => promiseGateSubject(sentence)],
        ...(assistant ? [] : [['G4', () => promiseGateTimeAction(sentence)]]),
        // ★★★ t144：**G7 = 叙述 / 已完成 / 半句 / 没有未完成动作**。
        //   ★ 放在**最后**：G1/G6 那些既有的「倒在哪道闸」断言（test/promise-gate.test.mjs）
        //     一个字都不许受影响 —— 只有前六道都过了，才轮到这道兜底。
        //   ★ 它与 {@link promiseQualityReason} 同源：候选收集处已经拦过一遍，
        //     这里兜的是**直接调 passesPromiseGates / judgePromiseCapture** 的入口。
        ['G7', () => (assistant
            ? (assistantPromiseNarrativeReason(sentence) || promiseFragmentReason(sentence))
            : promiseQualityReason(sentence))],
    ];
    const flags = {
        shared: promiseSubjectFlags(sentence).shared,
        noDeadline: promiseDeadlineFlags(sentence).noDeadline,
    };
    for (const [gate, run] of checks) {
        const reason = run();
        if (reason !== '') return { passed: false, gate, reason, flags };
    }
    return { passed: true, gate: '', reason: '', flags };
}

/**
 * ★★ task-120：把规则层算出来的两个标记**变成看得见的文字**。
 *
 * ★ `shared` = 集体承诺（「我们明天把那个跑一下」）→ 标「（共享）」；
 *   `noDeadline` = 有动作、但没说什么时候做 → 标「（无期限）」。
 *   两个都有就都加（固定这个顺序，面板上一眼扫得到）。
 *
 * ★ 为什么用**文字标记**、而不是给账本加字段：
 *   账本条目会流进工具 output schema 的嵌套严格节点，新增键漏声明会让整个工具每次调用都报废；
 *   而 content 本来就是面板显示的那句话（client.js 的 debt-content 节点直接渲染它），
 *   末尾追加中文标记 = 账本结构一个字不动，面板直接看得见。
 *
 * @param {{shared?: boolean, noDeadline?: boolean}} [flags] passesPromiseGates 返回的标记。
 * @returns {string} 追加到 content 末尾的标记串（没有标记 = 空串 = content 一个字都不动）。
 */
export function promiseFlagMarkers(flags) {
    const shared = flags?.shared === true;
    const noDeadline = flags?.noDeadline === true;
    if (!shared && !noDeadline) return '';
    return `${shared ? '（共享）' : ''}${noDeadline ? '（无期限）' : ''}`;
}

/**
 * ★★ task-120：把**显示用的标记**从一句话尾巴上摘掉（只摘末尾的标记）。
 *
 * ★ 为什么必须摘：账本的 content 会**回流进去重种子**（`promiseKnownSeed` 把
 *   已有欠账的 content 并进 known，G6 拿它判重）。
 *   标记是给人看的后缀，不是承诺的一部分 —— 让它参与判重会**稀释** G6：
 *   实测「我把清单发你」vs「我把清单发你了」本该判 G6 重复，
 *   种子带上「（无期限）」后就判不出来了（差异率被标记撑到 20% 以上）。
 *   → 种子这边先摘掉标记，G6 的判定口径与加标记之前**一模一样**（不削弱任何拦截）。
 *
 * @param {unknown} text 一段文本（通常是账本里的 content 或去重种子项）。
 * @returns {string} 去掉末尾标记后的文本。
 */
export function stripPromiseFlagMarkers(text) {
    let out = String(text ?? '');
    let trimmed = true;
    while (trimmed) {
        trimmed = false;
        for (const marker of ['（共享）', '（无期限）']) {
            if (out.endsWith(marker)) {
                out = out.slice(0, out.length - marker.length);
                trimmed = true;
            }
        }
    }
    return out;
}

// ── ★★ task-137：助手那一本只记「回复正文」里的承诺 ─────────────────────────
//
// ★ 用户拍板（2026-12-06 原话）：
//   「只记承诺，但是呢，不必区分中文或者英文，因为我们这个插件也有可能有英文用户啊！
//     但是你说的思考过程不记也没有问题，只记录模型的回复的正文就好了」
//
// ⇒ ① 助手那一本**继续记**；② 但只记**模型回复正文**里的承诺；
//   ③ **思考过程不记**；④ **中英文都记**（不许按语言过滤）。
//
// ★ 真机读数（docs/measurements/2026-12-06-pending-and-promise-batch-after.md）：
//   助手本误收 4 条，逐条核对会话日志后确认**全部来自 reasoning 块**
//   （`assistant/message` 的 content 里 type='reasoning' 的那一段）。
//   本仓 src/sessionlog.js 的 textOfAssistantData() 把 reasoning 与 text 一起拼进
//   一段纯文本 ⇒ 「助手说的」那份文本里混着模型的内部推理 —— 那是模型自己想的，
//   不是给用户看的正文，不该入账。

/** 思考过程块的类型名（模型的内部推理，不是给用户看的回复正文）。 */
export const PROMISE_THINKING_BLOCK_TYPES = Object.freeze(['reasoning', 'thinking']);

/**
 * 这一个内容块是不是「思考过程」。
 *
 * @param {unknown} part `assistant/message` 的 content 块。
 * @returns {boolean}
 */
export function isThinkingContentPart(part) {
    if (typeof part === 'string') return false;
    if (!part || typeof part !== 'object') return false;
    const type = String(part.type ?? '').trim().toLowerCase();
    return PROMISE_THINKING_BLOCK_TYPES.includes(type);
}

/**
 * 只取模型**回复正文**（跳过思考过程块）。
 *
 * ★ 为什么不直接用 src/sessionlog.js 的 textOfAssistantData()：
 *   那个函数**故意**把 reasoning 与 text 一起拼（它的用途是「模型这一轮说了什么」），
 *   承诺取证要的却是「给用户看的那部分」—— 两个口径不一样，必须在这里分。
 *
 * @param {unknown} data `assistant/message` 事件的 data（`{message:{content:[…]}}`）。
 * @returns {string} 回复正文（空串 = 这一条没有正文，只有思考过程/工具调用）。
 */
export function assistantReplyBodyText(data) {
    const content = data?.message?.content;
    if (!Array.isArray(content)) return '';
    const parts = [];
    for (const part of content) {
        if (isThinkingContentPart(part)) continue;
        if (typeof part === 'string') {
            parts.push(part);
            continue;
        }
        if (part && typeof part.text === 'string') parts.push(part.text);
    }
    return parts.join('\n');
}

// ── ★★ task-137：助手在正文里**引用账本里已有欠账**的那句话，不算新的承诺 ────
//
// ★ 真机读数（docs/measurements/2026-12-06-pending-and-promise-batch-after.md，账本 d6）：
//   `我们明天把那个跑一下" already d3. And this one: "以上都不是（现状）" queue it`
//   —— 这是模型在**讨论**账本里已有的那条（d3 =「我们明天把那个跑一下」），
//   不是它自己新做的承诺。它进助手本 = 误收。
//
// ★ 判据（**自己定的口径，测试里逐条钉住**）：
//   候选句与账本里某条已有欠账的**原话或内容**在「去掉空白与标点之后」**互为子串**，
//   **且候选句严格更长**（长出来的那截是「引用」的上下文，不是这句话本身）
//   ⇒ 判定为「引用/转述已有欠账」，**不记为新的承诺**。
//   ★ 长度**相等**不算引用 —— 那是「同一句话又说了一遍」，
//     task-126 已钉住「用户说一次、助手说一次 ⇒ 两条都在（互不判重）」，不许被这里改掉。

/**
 * 把一句话归一化成「可比对的字串」：去掉所有空白与标点/符号。
 *
 * @param {unknown} text 一段文本。
 * @returns {string}
 */
export function promiseComparableText(text) {
    return String(text ?? '')
        .replace(/\s+/gu, '')
        .replace(/[\p{P}\p{S}]/gu, '');
}

/**
 * 这句候选是不是在**引用/转述**账本里已有的欠账。
 *
 * @param {unknown} sentence 候选句。
 * @param {string[]} existingTexts 账本里已有欠账的**原话 / 内容**（任一口径）。
 * @returns {boolean} true = 这是引用已有欠账，不该当成新的承诺。
 */
export function promiseQuotesExistingDebt(sentence, existingTexts) {
    const needle = promiseComparableText(sentence);
    if (needle === '') return false;
    for (const raw of Array.isArray(existingTexts) ? existingTexts : []) {
        const other = promiseComparableText(raw);
        if (other === '') continue;
        // 完全一样 ⇒ 是同一句，不是「引用」（task-126：两本互不判重，两条都要记）。
        if (needle === other) continue;
        if (needle.length > other.length && needle.includes(other)) return true;
    }
    return false;
}

/**
 * ★★ task-162：候选句是不是**举例句**（助手在正文里拿它当例子，不是真的许诺）。
 *
 * ★ 病根（用户 2026-12-06 截图实证）：
 *   面板「未完结事项」里出现一条「我们明天把那个跑一下→ 那一条带（共享）」，
 *   来源标签「机器从助手的话里抓到的承诺」——
 *   那其实是助手在**给用户的验收清单里举的例子句**
 *   （「比如说『我们明天把那个跑一下』⇒ 那一条带（共享）」），不是助手真许的承诺。
 *   助手本因此误收一条，用户看到的是一条根本不存在的欠账。
 *
 * ★ 判据（**纯字符串规则**：不调模型、不发网络、不起异步）：
 *   ① **前面紧邻**举例引导词：候选句之前紧挨着「比如说 / 比如 / 例如 / 举个例子 /
 *      比方说 / 例子 / 例 / e.g. / for example」之一（中间只隔空白与标点）。
 *   ② **整句被引号包住**，且它落在**列表项 / 示例语境**里：
 *      同一行前面有列表记号（「-」「·」「①」这类），或同一行里还有示例连接符
 *      （「⇒」「→」「例如」这类）。
 *
 * ★ 口径：候选句在原文里的**每一次出现都必须**落在举例语境里，才判「举例句」——
 *   只要有一处不是举例语境，就当它是真承诺（宁可多记一条，也不误伤真承诺）。
 *
 * ★ 只作用于**助手本**（调用方 src/index.js 里判 `book === 'assistant'`）——
 *   用户说的那句话照常入用户本（用户真说这句 = 用户真在许诺）。
 *
 * @param {unknown} sentence 候选句（已过 pickPromiseClause 的裁句）。
 * @param {unknown} sourceText 候选句所在的原文（助手这一轮的回复正文）。
 * @returns {boolean} true = 这是举例句，不该当成承诺。
 */
export function promiseIsExampleSentence(sentence, sourceText) {
    const needle = promiseComparableText(sentence);
    if (needle === '') return false;
    const text = String(sourceText ?? '');
    if (text.trim() === '') return false;
    let seen = 0;
    let allExample = true;
    // ★ 本行之前的原文（判断「前面紧邻」时要看跨行的情况：「比如：」另起一行也算）。
    let before = '';
    for (const line of text.split(/\r?\n/u)) {
        const { comparable, map } = promiseComparableIndexMap(line);
        let at = comparable.indexOf(needle);
        while (at >= 0) {
            seen += 1;
            const start = map[at];
            const end = map[at + needle.length - 1] + 1;
            if (!promiseExampleOccurrence({ line, before: before + line.slice(0, start), start, end })) {
                allExample = false;
            }
            at = comparable.indexOf(needle, at + 1);
        }
        before += `${line}\n`;
    }
    // ★ 原文里一次都没出现 ⇒ 无从判断 ⇒ 不当举例句（宁可多记一条，也不漏记真承诺）。
    if (seen === 0) return false;
    return allExample;
}

/**
 * 一行文字的「可比对字串」+ 每个可比对字符在**原文**里的位置。
 *
 * ★ 为什么要有位置：候选句是被剥过 markdown 的片段（引号、箭头都没了），
 *   要在**原文**里把它找回来、看出它被引号包没被引号包，靠的正是这层映射。
 *
 * @param {unknown} text 一行原文。
 * @returns {{comparable: string, map: number[]}} 可比对字串 + 位置表。
 */
function promiseComparableIndexMap(text) {
    const raw = String(text ?? '');
    const map = [];
    let comparable = '';
    let offset = 0;
    // ★ 按**码点**走（`for...of`），offset 记的是 UTF-16 下标 —— 和 slice 对得上。
    for (const ch of raw) {
        if (!PROMISE_COMPARABLE_SKIP.test(ch)) {
            comparable += ch;
            map.push(offset);
        }
        offset += ch.length;
    }
    return { comparable, map };
}

/** 可比对字串里**要丢掉**的字符（空白、标点、符号）—— 与 promiseComparableText 同一个口径。 */
const PROMISE_COMPARABLE_SKIP = /[\s\p{P}\p{S}]/u;

/**
 * 候选句的这一次出现，是不是落在举例语境里。
 *
 * @param {{line: string, before: string, start: number, end: number}} occurrence
 *        line = 所在行；before = 本行之前（含前面各行）的原文；start/end = 这次出现的起止。
 * @returns {boolean}
 */
function promiseExampleOccurrence({ line, before, start, end }) {
    // ① 前面**紧邻**举例引导词（只隔空白与标点也算紧邻）。
    //    ★ 英文引导词按**不区分大小写**比（"For example," 与 "for example," 一视同仁）。
    const head = before.replace(/[\s\p{P}\p{S}]+$/u, '');
    const headLower = head.toLowerCase();
    if (!head.endsWith('例外')
        && PROMISE_EXAMPLE_LEADIN_TAILS.some((one) => (
            head.endsWith(one) || headLower.endsWith(one.toLowerCase())
        ))) {
        return true;
    }
    // ② 整句被引号包住（「」『』""'' 与全角变体）。
    const beforeQuote = line.slice(0, start).replace(/\s+$/u, '');
    const afterQuote = line.slice(end).replace(/^\s+/u, '');
    const quoted = PROMISE_EXAMPLE_QUOTE_PAIRS.some(([open, close]) => (
        beforeQuote.endsWith(open) && afterQuote.startsWith(close)
    ));
    if (!quoted) return false;
    // ③ 列表项 / 示例语境：同一行前面有列表记号，或同一行里还有示例连接符。
    if (PROMISE_EXAMPLE_LIST_MARKER.test(line.slice(0, start))) return true;
    return PROMISE_EXAMPLE_CONNECTORS.some((one) => line.includes(one));
}

/** 举例引导词（候选句**前面紧邻**出现这些词 ⇒ 判举例句）。 */
export const PROMISE_EXAMPLE_LEADINS = Object.freeze([
    '比如说', '比如', '例如', '举个例子', '比方说', '例子', '例',
    'e.g.', 'for example',
]);

/** 引导词的「尾巴形态」（去掉尾部标点，才能和被剥过标点的原文对上）。 */
const PROMISE_EXAMPLE_LEADIN_TAILS = Object.freeze(
    PROMISE_EXAMPLE_LEADINS.map((one) => one.replace(/[\s\p{P}\p{S}]+$/u, '')),
);

/** 示例连接符（同一行里出现这些 ⇒ 那行是示例语境）。 */
export const PROMISE_EXAMPLE_CONNECTORS = Object.freeze([
    '⇒', '→', '例如', 'e.g.', 'for example',
]);

/** 列表记号（同一行前面有这些 ⇒ 那行是列表项）。 */
const PROMISE_EXAMPLE_LIST_MARKER = /(?:^|[\s])[-*+·•‧・▪◦]|[①-⑳]/u;

/** 引号对（候选句整句被包住 = 举例句的第一要件）。 */
const PROMISE_EXAMPLE_QUOTE_PAIRS = Object.freeze([
    ['「', '」'], ['『', '』'], ['“', '”'], ['‘', '’'], ['"', '"'], ["'", "'"],
]);

/**
 * 在已有欠账里找出「与这句候选同文本」的那一条（按 evidence 原话 / content 对）。
 *
 * ★ 用途：规则层发现「用户那句」已被**模型先记过**（source='model'）时，
 *   要在**那一条**上补标记、改来源 —— 而不是静默跳过、也不是新增第二条。
 *
 * @param {any[]} existing 账本里已有的欠账（归约后的）。
 * @param {unknown} key 候选句的判重键（去掉空白后的原话）。
 * @param {string} [book] 本子（'user' / 'assistant'）。
 * @returns {any|null} 找到的那一条（找不到 = null）。
 */
export function promiseFindSeedEntry(existing, key, book = PROMISE_BOOK_USER) {
    const list = Array.isArray(existing) ? existing : [];
    const target = String(key ?? '');
    if (target === '') return null;
    for (const debt of list) {
        if (!debt || typeof debt !== 'object') continue;
        if (promiseBookOf(debt.source) !== book) continue;
        const raw = String(debt.evidence ?? '').match(/原话：「(.+?)」/u);
        const evidence = raw ? raw[1].replace(/\s+/gu, '').trim() : '';
        const content = stripPromiseFlagMarkers(String(debt.content ?? '')).replace(/\s+/gu, '').trim();
        if (evidence === target || content === target) return debt;
    }
    return null;
}

/**
 * 把（共享）/（无期限）标记补到一句话的 content 末尾（已有的标记不重复加）。
 *
 * ★ 用途：用户那句**已被模型先记过**时，把标记补到**已有那一条**上，
 *   让面板上那条既有标记、又有正确的来源标签。
 *
 * @param {unknown} content 账本里那条的 content（可能已经带标记）。
 * @param {{shared?: boolean, noDeadline?: boolean}} [flags] passesPromiseGates 的标记。
 * @returns {string} 补好标记的 content（顺序固定：共享 → 无期限）。
 */
export function promiseContentWithFlags(content, flags) {
    const raw = String(content ?? '');
    const base = stripPromiseFlagMarkers(raw);
    const merged = {
        shared: flags?.shared === true || raw.includes('（共享）'),
        noDeadline: flags?.noDeadline === true || raw.includes('（无期限）'),
    };
    return base + promiseFlagMarkers(merged);
}

/**
 * ★★ task-126：规则层捕获一句候选句的**完整判定**（含「记到哪一本」「写什么 source」「标记加不加」）。
 *
 * ★ 为什么要把这一层抽成函数（而不是留在 src/index.js 的捕获块里）：
 *   ① **两本分开记**这件事必须有一个**可测的入口** ——
 *      评测语料要能「同一句话以两种身份喂进去，期望结果不同」，就绕不开这个函数；
 *   ② 标记只加在**用户说的**那一条上 —— 这条规则也得有个地方说了算，
 *      不然「用户那条有标记、助手那条没标记」只能靠读代码确认。
 *
 * ★ task-126：六道闸的判定条件对**用户本**一个字没动；这里只是把闸的结果 + 「谁说的」拼在一起。
 * ★★★ t230：**助手本先过精度闸**（assistantPromisePrecisionReason）—— 只影响助手那一本，
 *   用户本走原路径，行为零变化。
 *
 * @param {unknown} sentence 候选句（已过 pickPromiseClause 的裁句）。
 * @param {{context?: string, known?: string[], book?: string}} [options]
 *        context = 候选句前后语境；known = **同一本**里已有的欠账；book = 'user' | 'assistant'。
 * @returns {{passed: boolean, gate: string, reason: string, flags: {shared: boolean, noDeadline: boolean},
 *            book: string, source: string, flagMarkers: string}}
 */
export function judgePromiseCapture(sentence, { context = '', known = [], book = PROMISE_BOOK_USER } = {}) {
    const who = String(book ?? '').trim() === PROMISE_BOOK_ASSISTANT
        ? PROMISE_BOOK_ASSISTANT
        : PROMISE_BOOK_USER;
    // ★★★ t230：助手侧精度闸（候选收集处已经拦过一遍，这里兜的是直接调 judge 的入口）。
    if (who === PROMISE_BOOK_ASSISTANT) {
        const precision = assistantPromisePrecisionReason(sentence);
        if (precision !== '') {
            return {
                passed: false,
                gate: 'A1',
                reason: `A1:助手侧精度闸（${precision}）`,
                flags: {
                    shared: promiseSubjectFlags(sentence).shared,
                    noDeadline: promiseDeadlineFlags(sentence).noDeadline,
                },
                book: who,
                source: promiseSourceOfBook(who),
                flagMarkers: '',
            };
        }
    }
    const verdict = passesPromiseGates(sentence, { context, known, book: who });
    return {
        passed: verdict.passed,
        gate: verdict.gate,
        reason: verdict.reason,
        flags: verdict.flags,
        book: who,
        source: promiseSourceOfBook(who),
        // ★ 标记只加在**用户说的**那一条上（助手那条不加这两个标记）。
        flagMarkers: who === PROMISE_BOOK_USER ? promiseFlagMarkers(verdict.flags) : '',
    };
}

/**
 * ★★ t48：待确认区 → 下一轮注入的那段文字（**最多 3 条**）。
 *
 * @param {Array<{sentence?: string}>} entries 待确认区。
 * @returns {string} 空串 = 没有待确认的（不注入）。
 */
export function buildPromisePendingText(entries) {
    const list = (Array.isArray(entries) ? entries : [])
        .filter((item) => item && typeof item.sentence === 'string' && item.sentence.trim() !== '')
        .slice(0, PROMISE_PENDING_LIMIT);
    if (list.length === 0) return '';
    const lines = list.map((item) => `疑似承诺（未入账）：${item.sentence.trim()}`);
    lines.push('如属实请用 goal_note（action:"add"）记录，不实请忽略。');
    return lines.join('\n');
}

/**
 * ★★ t48：待确认区的**过期机制** —— 每过一轮 +1，超过 `PROMISE_PENDING_ROUNDS` 轮就丢。
 *
 * @param {Array<object>} entries 待确认区。
 * @param {number} [rounds] 本轮增加几轮（默认 1）。
 * @returns {Array<object>} 过滤后的待确认区（不修改入参）。
 */
export function agePromisePending(entries, rounds = 1) {
    const step = Number.isFinite(rounds) ? Math.max(0, Math.floor(rounds)) : 0;
    return (Array.isArray(entries) ? entries : [])
        .filter((item) => item && typeof item === 'object')
        .map((item) => ({ ...item, rounds: (Number(item.rounds) || 0) + step }))
        .filter((item) => item.rounds <= PROMISE_PENDING_ROUNDS);
}

/**
 * ★★ t48：往待确认区里加一条（去重 + 只留最近 N 条）。
 *
 * @param {Array<object>} entries 现有待确认区。
 * @param {string} sentence 候选句。
 * @param {{at?: number}} [options] at = 时间戳（测试可注入）。
 * @returns {Array<object>} 新的待确认区。
 */
export function pushPromisePending(entries, sentence, { at = Date.now() } = {}) {
    const text = String(sentence ?? '').trim();
    if (text === '') return Array.isArray(entries) ? entries : [];
    const list = (Array.isArray(entries) ? entries : []).filter((item) => item && typeof item === 'object');
    if (list.some((item) => String(item.sentence ?? '').trim() === text)) return list;
    const next = [...list, { sentence: text, at, rounds: 0 }];
    return next.slice(-PROMISE_PENDING_LIMIT);
}

/**
 * 把一条消息的正文取成纯文本（兼容 content 是字符串 / 数组两种形状）。
 *
 * @param {any} message 一条会话消息。
 * @returns {string} 正文（取不到返回空串）。
 */
function textOfMessage(message) {
    const content = message?.content;
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    const parts = [];
    for (const part of content) {
        if (typeof part === 'string') {
            parts.push(part);
            continue;
        }
        if (part && typeof part === 'object' && typeof part.text === 'string') {
            parts.push(part.text);
        }
    }
    return parts.join('\n');
}

export const TOOL_FAILURE_REJECTION_SIGNALS = Object.freeze([    {
        id: 'goal-contract',
        label: '目标契约未声明（插件按设计拦的）',
        patterns: [
            /\bgoal\b/i,
            /目标契约/,
            /no-contract/i,
            /还没有目标契约/,
        ],
    },
    {
        id: 'delivery-mode',
        label: '后台投递不受支持（要改用前台投递）',
        patterns: [
            /delivery_mode\s*:\s*foreground/i,
            /background_unavailable/i,
            /retry with delivery_mode/i,
            /后台投递/,
            /前台投递/,
        ],
    },
    {
        id: 'not-owner',
        label: '任务归属不符（不是你的任务 / 已被接管）',
        patterns: [
            /\bowner\b/i,
            /归属/,
            /not the owner/i,
            /stale attempt/i,
            /已被接管/,
            /before takeover/i,
            /reassign/i,
        ],
    },
    {
        id: 'not-allowed',
        label: '规则不允许（运行中的团队只允许改 pending 任务）',
        patterns: [
            /not allowed/i,
            /不允许/,
            /只能改/,
            /pending 任务/,
            /remove_task/,
            /refused/i,
        ],
    },
    {
        // ★ 2026-11-06 用户拍板：「被自身校验拒绝 ≠ 工具执行失败」。
        //   这一类全部是**宿主/插件按规则拒绝了这次调用**（参数不合法、状态不满足、
        //   依赖没完成、宿主验收闸不通过），工具本身完全正常——同一个工具换个合法
        //   参数立刻就能成功。把它们算成「工具可能坏了」会让账本里出现假欠账，
        //   而假记录比空表更糟：它让人开始怀疑每一条。
        id: 'validation-rejected',
        label: '调用被自身校验拒绝（不是工具坏了）',
        patterns: [
            /目标校验只针对已完成任务/,
            /only applies to completed tasks/i,
            /update_task rejected/i,
            /cannot be taken over yet/i,
            /unfinished dependenc/i,
            /is not a declared property/i,
            /additionalProperties/i,
            /需先.*(完成|completed)/,
            /先让它.*再判定/,
            /missing (required )?field/i,
            /validation (failed|error)/i,
            /参数(不合法|校验失败|不符合)/,
        ],
    },
]);

/**
 * 判定一次工具失败是「被拒绝」还是「真失败」。
 *
 * @param {string} message 工具返回的失败文本。
 * @returns {{kind: 'rejected'|'real', signal: string, label: string}}
 *   kind='rejected' 时 signal/label 说明是哪一条信号命中（人话，可直接显示）。
 */
export function classifyToolFailure(message) {
    const text = typeof message === 'string' ? message.trim() : '';
    if (text === '') return { kind: 'real', signal: '', label: '' };
    for (const signal of TOOL_FAILURE_REJECTION_SIGNALS) {
        if (signal.patterns.some((pattern) => pattern.test(text))) {
            return { kind: 'rejected', signal: signal.id, label: signal.label };
        }
    }
    return { kind: 'real', signal: '', label: '' };
}

/**
 * 从工具结果里取出**人话失败原因**（工具返回的 content 常常是对象，直接 String 会变成
 * 「[object Object]」—— 那样一条都判不出来）。
 *
 * @param {any} result 宿主给的工具结果（{content, isError, meta?, value}）。
 * @returns {string} 人话原因（取不到就是空串）。
 */
export function toolFailureText(result) {
    const pick = (value, depth = 0) => {
        if (depth > 4) return '';
        if (typeof value === 'string') return value.trim();
        if (typeof value === 'number' || typeof value === 'boolean') return String(value);
        if (Array.isArray(value)) {
            return value.map((item) => pick(item, depth + 1)).filter((part) => part !== '').join(' ').trim();
        }
        if (value && typeof value === 'object') {
            let sawKnownField = false;
            for (const key of ['message', 'error', 'reason', 'text', 'detail', 'details', 'content']) {
                if (Object.prototype.hasOwnProperty.call(value, key)) sawKnownField = true;
                const found = pick(value[key], depth + 1);
                if (found !== '') return found;
            }
            // ★ 空白结构化块（如 `{type:'text', text:'   '}` / `{type:'text', text:''}`）：
            //   已知文本字段全为空，或内容块带 type 却没有可用文本 ⇒ 可见正文是空串。
            //   绝不再退 JSON.stringify 把块结构壳（`{"type":"text","text":"   "}`）伪造成报错正文
            //   —— 否则 6 次无正文失败会得到同一个伪签名并被误拦。
            if (sawKnownField) return '';
            if (typeof value.type === 'string') return '';
            if (Object.keys(value).length === 0) return '';
            try {
                return JSON.stringify(value);
            } catch {
     // degrade: 读不到 ⇒ 这一格退成空串（降级）
                return '';
            }
        }
        return '';
    };
    const fromContent = pick(result?.content);
    if (fromContent !== '') return fromContent;
    return pick(result?.meta);
}

/**
 * 从**已记下的欠账证据**里把「工具名 + 失败文本」解析回来
 * （证据格式：`tools/result：<tool> 返回 isError（<message>）`）。
 *
 * @param {string} evidence 欠账的证据串。
 * @returns {{tool: string, message: string}|null}
 */
export function parseToolFailureEvidence(evidence) {
    const text = typeof evidence === 'string' ? evidence.trim() : '';
    if (!text.startsWith('tools/result：')) return null;
    const rest = text.slice('tools/result：'.length);
    // 证据格式：`tools/result：<tool> 返回 isError（<message>）`
    const marker = rest.indexOf(' 返回 isError');
    const tool = (marker >= 0 ? rest.slice(0, marker) : rest).trim();
    if (tool === '') return null;
    if (marker < 0) return { tool, message: '' };
    const tail = rest.slice(marker + ' 返回 isError'.length).trim();
    const open = tail.indexOf('（');
    const close = tail.lastIndexOf('）');
    if (open < 0) return { tool, message: tail };
    return { tool, message: (close > open ? tail.slice(open + 1, close) : tail.slice(open + 1)).trim() };
}

/**
 * 同一个工具**后来又成功调用过** → 之前那次失败不算欠账。
 *
 * @param {Array<{tool: string, at: number}>} successes 成功调用记录。
 * @param {string} tool 工具名。
 * @param {number} after 失败/欠账发生的时间（毫秒）。
 * @returns {number} 成功的时间（没有就是 0）。
 */
export function latestSuccessAfter(successes, tool, after) {
    const list = Array.isArray(successes) ? successes : [];
    const name = typeof tool === 'string' ? tool.trim() : '';
    if (name === '') return 0;
    const floor = Number(after) || 0;
    let latest = 0;
    for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        if (String(item.tool ?? '').trim() !== name) continue;
        const at = Number(item.at) || 0;
        if (at > floor && at > latest) latest = at;
    }
    return latest;
}

/**
 * ── 检索锚点（anchor）：**分维度**结构化存储 + 两阶段检索 ─────────────────────
 *
 * ★ ★ 设计依据（用户要求先调研同行做法，2026-11-05 真机第四轮）：
 *   · ES 相关性调优（BM25 多字段权重 + 业务规则复合排序）
 *   · 金山云日志池字段化查询语法（时间范围 + 字段条件）
 *   · ErrorGroup 按指纹聚合相同错误
 *   · 分面检索（facet 维度导航）
 *   · 「同一条日志，他搜十秒你搜十分钟」—— 慢的根因是**没结构化**
 *   → 核心：**不是把关键词揉成一坨文本，而是分维度存、先硬过滤再加权排序**。
 *
 * ★ 锚点里的维度：
 *   sessionId          精确会话
 *   timeFrom / timeTo  发生时间前后各约 60 秒
 *   eventTypes         事件类型（tool-call / tool-result）
 *   toolName           工具名
 *   targetHints        目标特征（命令首词 / 文件路径 / URL 的 host）
 *   errorClass         错误类别（exit-code-N / ENOENT / EACCES / timeout / other）
 *   textHints          自由文本特征词（**只存片段，不存全文**）
 *   seq                事件序号（拿不到就 0 → 用时间窗退化）
 */

/** 锚点里可能的事件类型（**白名单**）。 */
export const ANCHOR_EVENT_TYPES = Object.freeze(['tool-call', 'tool-result']);
/** 单个特征词的最长长度。 */
export const ANCHOR_KEYWORD_MAX = 40;
/** 目标特征最多几个。 */
export const ANCHOR_HINTS_MAX = 4;
/** 自由文本特征最多几个。 */
export const ANCHOR_TEXT_HINTS_MAX = 3;
/** 时间窗：发生时间前后各 60 秒。 */
export const ANCHOR_WINDOW_MS = 60 * 1000;

/**
 * 把锚点规整成固定形状（**白名单**：多一个字段都不进账本）。
 *
 * @param {any} input 原始锚点。
 * @returns {{sessionId: string, timeFrom: number, timeTo: number, eventTypes: string[], toolName: string, targetHints: string[], errorClass: string, textHints: string[], seq: number}}
 */
export function normalizeAnchor(input) {
    const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const pick = (list, max) => {
        const out = [];
        for (const item of (Array.isArray(list) ? list : [])) {
            const text = typeof item === 'string' ? item.trim() : '';
            if (text === '') continue;
            const short = text.slice(0, ANCHOR_KEYWORD_MAX);
            if (!out.includes(short)) out.push(short);
            if (out.length >= max) break;
        }
        return out;
    };
    const types = [];
    for (const item of (Array.isArray(source.eventTypes) ? source.eventTypes : [])) {
        const text = typeof item === 'string' ? item.trim() : '';
        if (text === '' || !ANCHOR_EVENT_TYPES.includes(text)) continue;
        if (!types.includes(text)) types.push(text);
    }
    const seq = Number(source.seq);
    return Object.freeze({
        sessionId: typeof source.sessionId === 'string' ? source.sessionId.trim().slice(0, 160) : '',
        timeFrom: Number.isFinite(Number(source.timeFrom)) ? Number(source.timeFrom) : 0,
        timeTo: Number.isFinite(Number(source.timeTo)) ? Number(source.timeTo) : 0,
        eventTypes: Object.freeze(types),
        toolName: typeof source.toolName === 'string' ? source.toolName.trim().slice(0, 120) : '',
        targetHints: Object.freeze(pick(source.targetHints, ANCHOR_HINTS_MAX)),
        errorClass: typeof source.errorClass === 'string' ? source.errorClass.trim().slice(0, 40) : '',
        textHints: Object.freeze(pick(source.textHints, ANCHOR_TEXT_HINTS_MAX)),
        seq: Number.isFinite(seq) && seq > 0 ? Math.floor(seq) : 0,
    });
}

/**
 * 错误类别（**确定性**：只按文本里的确定信号判，不猜）。
 *
 * @param {string} message 失败文本。
 * @returns {string} 类别（exit-code-N / ENOENT / EACCES / timeout / other）。
 */
export function classifyErrorClass(message) {
    const text = typeof message === 'string' ? message : '';
    if (text === '') return 'other';
    const code = text.match(/exit(?:ed)?(?:\s+with)?\s*code\s*(\d{1,3})/i)
        ?? text.match(/退出码\s*(\d{1,3})/);
    if (code) return `exit-code-${Number(code[1])}`;
    if (/ENOENT|no such file or directory/i.test(text)) return 'ENOENT';
    if (/EACCES|EPERM|permission denied/i.test(text)) return 'EACCES';
    if (/timed? ?out|timeout|ETIMEDOUT/i.test(text)) return 'timeout';
    return 'other';
}

/**
 * 目标特征：**命令首词 / 文件路径 / URL 的 host**（各取一小段，不存全文）。
 *
 * @param {string} message 失败文本。
 * @returns {string[]}
 */
export function extractTargetHints(message) {
    const text = typeof message === 'string' ? message : '';
    const out = [];
    const push = (value) => {
        const item = typeof value === 'string' ? value.trim() : '';
        if (item === '' || out.includes(item)) return;
        out.push(item.slice(0, ANCHOR_KEYWORD_MAX));
    };
    // ★ 先把「exit code 1:」「错误：」这类**前缀**剥掉 —— 否则命令首词会被
    //   'exit' / 'code' 抢走（那不是命令，是错误的说法）。
    const stripped = text.replace(
        /^\s*(?:exit(?:ed)?\s*(?:with\s*)?code\s*\d{1,3}|error\s*code\s*\d{1,3}|错误码?\s*\d*|失败|错误)\s*[:：]?\s*/i,
        '',
    );
    const command = /(?:^|[\s"'`>])([a-z][a-z0-9_.-]{1,20})\s+[-\w./\\:@$]/gi;
    let match = command.exec(stripped);
    while (match !== null && out.length < ANCHOR_HINTS_MAX) {
        push(match[1]);
        match = command.exec(stripped);
    }
    const file = text.match(/[A-Za-z]:[\\/][^\s"'`,;)]+|(?:\.{0,2}[\\/])[\w.-]+(?:[\\/][\w.-]+)+/);
    if (file) push(file[0]);
    const url = text.match(/\bhttps?:\/\/([^\s/"'`,;)]+)/i);
    if (url) push(url[1]);
    return out.slice(0, ANCHOR_HINTS_MAX);
}

/**
 * 自由文本特征：**只取片段，不存全文**。
 *
 * @param {string} message 失败文本。
 * @returns {string[]}
 */
export function extractTextHints(message) {
    const text = typeof message === 'string' ? message : '';
    if (text === '') return [];
    const first = text.split(/\r?\n/).map((line) => line.trim()).find((line) => line !== '') ?? '';
    const snippet = first.replace(/\s+/g, ' ').slice(0, ANCHOR_KEYWORD_MAX);
    return snippet === '' ? [] : [snippet];
}

/**
 * 建一个**分维度**的检索锚点（**纯函数**）。
 *
 * @param {{sessionId?: string, tool?: string, message?: string, at?: number, seq?: number, eventTypes?: string[]}} input
 * @returns {object} 锚点（分维度）。
 */
export function buildAnchor({ sessionId = '', tool = '', message = '', at = 0, seq = 0, eventTypes = [] } = {}) {
    const when = Number(at) || 0;
    const types = Array.isArray(eventTypes) && eventTypes.length > 0
        ? eventTypes
        : [...ANCHOR_EVENT_TYPES];
    return normalizeAnchor({
        sessionId,
        timeFrom: when > 0 ? when - ANCHOR_WINDOW_MS : 0,
        timeTo: when > 0 ? when + ANCHOR_WINDOW_MS : 0,
        eventTypes: types,
        toolName: typeof tool === 'string' ? tool.trim() : '',
        targetHints: extractTargetHints(message),
        errorClass: classifyErrorClass(message),
        textHints: extractTextHints(message),
        seq,
    });
}

/**
 * 锚点的一行人话（**给主代理看的**，面板不展示内部字段）。
 *
 * @param {any} anchor 锚点。
 * @returns {string}
 */
export function anchorSummary(anchor) {
    const a = normalizeAnchor(anchor);
    const parts = [];
    if (a.sessionId !== '') parts.push(`会话 ${a.sessionId}`);
    if (a.toolName !== '') parts.push(`工具 ${a.toolName}`);
    if (a.errorClass !== '') parts.push(`错误类别 ${a.errorClass}`);
    if (a.targetHints.length > 0) parts.push(`目标特征 ${a.targetHints.join(' / ')}`);
    if (a.textHints.length > 0) parts.push(`文本特征 ${a.textHints.join(' / ')}`);
    if (a.timeFrom > 0) parts.push(`时间窗 ${formatAnchorTime(a.timeFrom)} ~ ${formatAnchorTime(a.timeTo)}`);
    return parts.join(' · ');
}

/**
 * 一个时刻的人话表示（锚点的时间窗用）。
 *
 * @param {number} ts 时间戳。
 * @returns {string}
 */
function formatAnchorTime(ts) {
    const value = Number(ts) || 0;
    if (value <= 0) return '';
    const date = new Date(value);
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
        + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

// ── 两阶段检索（**确定性**：不调模型，同输入同输出） ───────────────────────────

/**
 * 各维度的权重（**工具名最高 → 目标特征 → 错误类别 → 自由文本**）。
 *
 * ★ 权重来自业务判断：工具名几乎不会撞（同一个工具的失败就是它），
 *   目标特征次之（路径/命令），错误类别容易撞（都是 exit-code-1），
 *   自由文本最弱（同一句话在很多事件里都出现）。
 */
export const ANCHOR_DIMENSION_WEIGHTS = Object.freeze({ tool: 8, target: 6, error: 3, text: 1 });

/** 维度的人话标签（面板上标「命中了哪些维度」用）。 */
export const ANCHOR_DIMENSION_LABELS = Object.freeze({
    tool: '工具名',
    target: '路径/命令',
    error: '错误类别',
    text: '文本特征',
});

/**
 * 第一阶段：**硬过滤**（会话 + 时间窗 + 事件类型）。
 *
 * ★ 这一步把候选从几百压到几条（**不涉及打分**，纯过滤）。
 *
 * @param {any} anchor 锚点。
 * @param {any[]} events 事件索引（每条 {at, sessionId, type, tool, summary, errorClass, targets}）。
 * @returns {any[]} 过滤后的候选。
 */
export function hardFilterAnchor(anchor, events) {
    const a = normalizeAnchor(anchor);
    const list = Array.isArray(events) ? events : [];
    const from = a.timeFrom > 0 ? a.timeFrom : Number.NEGATIVE_INFINITY;
    const to = a.timeTo > 0 ? a.timeTo : Number.POSITIVE_INFINITY;
    return list.filter((event) => {
        if (!event || typeof event !== 'object') return false;
        const at = Number(event.at) || 0;
        if (at < from || at > to) return false;
        const sessionId = typeof event.sessionId === 'string' ? event.sessionId.trim() : '';
        if (a.sessionId !== '' && sessionId !== '' && sessionId !== a.sessionId) return false;
        if (a.eventTypes.length > 0) {
            const type = typeof event.type === 'string' ? event.type.trim() : '';
            if (type !== '' && !a.eventTypes.includes(type)) return false;
        }
        return true;
    });
}

/**
 * 第二阶段的一半：**给一条候选打分**（确定性）。
 *
 * @param {any} anchor 锚点。
 * @param {any} event 候选事件。
 * @returns {{score: number, hits: string[], reason: string}}
 */
export function scoreAnchorMatch(anchor, event) {
    const a = normalizeAnchor(anchor);
    const hits = [];
    let score = 0;
    const tool = typeof event?.tool === 'string' ? event.tool.trim() : '';
    if (a.toolName !== '' && tool !== '' && tool.toLowerCase() === a.toolName.toLowerCase()) {
        hits.push('tool');
        score += ANCHOR_DIMENSION_WEIGHTS.tool;
    }
    const targets = (Array.isArray(event?.targets) ? event.targets : [])
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter((item) => item !== '');
    if (a.targetHints.some((hint) => targets.some(
        (target) => target.toLowerCase().includes(hint.toLowerCase()),
    ))) {
        hits.push('target');
        score += ANCHOR_DIMENSION_WEIGHTS.target;
    }
    const errorClass = typeof event?.errorClass === 'string' ? event.errorClass.trim() : '';
    if (a.errorClass !== '' && errorClass !== '' && errorClass === a.errorClass) {
        hits.push('error');
        score += ANCHOR_DIMENSION_WEIGHTS.error;
    }
    const summary = typeof event?.summary === 'string' ? event.summary.toLowerCase() : '';
    if (a.textHints.some((hint) => hint !== '' && summary.includes(hint.toLowerCase()))) {
        hits.push('text');
        score += ANCHOR_DIMENSION_WEIGHTS.text;
    }
    const reason = hits.length === 0
        ? '没有维度命中'
        : `命中：${hits.map((hit) => ANCHOR_DIMENSION_LABELS[hit] ?? hit).join('、')}`;
    return { score, hits, reason };
}

/**
 * 第二阶段：**加权排序**（命中维度多的排前；同分按时间新的在前）。
 *
 * ★ 第一名带 `suggested: true` —— 「建议这条」是**确定性打分的结果**，
 *   **不调用模型**（同输入同输出）；模型判断只在用户主动要求时由主代理做。
 *
 * @param {any} anchor 锚点。
 * @param {any[]} events 事件索引。
 * @returns {Array<{event: any, score: number, hits: string[], reason: string, suggested: boolean}>}
 */
export function rankAnchorMatches(anchor, events) {
    const filtered = hardFilterAnchor(anchor, events);
    const scored = filtered.map((event) => {
        const match = scoreAnchorMatch(anchor, event);
        return { event, score: match.score, hits: match.hits, reason: match.reason };
    });
    scored.sort((a, b) => (b.score - a.score)
        || (b.hits.length - a.hits.length)
        || ((Number(b.event?.at) || 0) - (Number(a.event?.at) || 0)));
    return scored.map((item, index) => ({
        ...item,
        suggested: index === 0 && item.hits.length > 0,
    }));
}

/**
 * 检查⑤：**工具坏了**（不是「这次调用失败了」）。
 *
 * ★ ★ 口径改过（2026-11-05 真机第三轮，用户原话）：
 *   「尾巴统计有问题，记录一堆工具调用失败，这些都是插件的闸拦截的，
 *     也就是合理的设计失败，其实不是尾巴」
 *   「是不是所有工具失败都值得作为尾巴记录进来，我怕到时候一两百轮的对话，
 *     这个尾巴也得上百条…清这个尾巴都清到吐都清不」
 *   → **工具失败一律不再进账本**：它改成**轮次简报**里的一行
 *     （那一行摘要的生成函数已于 2026-11-26 按用户要求删除，本条注入不再产生）。
 *   ★ 唯一仍进账本的例外：**同一个工具连续失败 ≥3 次且中间没成功过** ——
 *     这才可能是工具本身坏了（一条「工具 X 可能坏了」，带证据 + 检索锚点）。
 *
 * @param {{failures?: Array<{tool: string, at: number, message: string}>, successes?: Array<{tool: string, at: number}>, sessionId?: string}} input
 * @returns {Array<object>} 候选欠账（**一个工具最多一条**）。
 */
export const TOOL_FAILURE_BROKEN_THRESHOLD = 3;

export function checkToolFailed({ failures = [], successes = [], sessionId = '' } = {}) {
    const list = Array.isArray(failures) ? failures : [];
    /** @type {Map<string, Array<{at: number, message: string}>>} */
    const byTool = new Map();
    for (const failure of list) {
        if (!failure || typeof failure !== 'object') continue;
        const tool = typeof failure.tool === 'string' ? failure.tool.trim() : '';
        if (tool === '') continue;
        const at = Number(failure.at) || 0;
        const message = typeof failure.message === 'string' ? failure.message.trim() : '';
        const bucket = byTool.get(tool) ?? [];
        bucket.push({ at, message });
        byTool.set(tool, bucket);
    }
    const out = [];
    for (const [tool, bucket] of byTool) {
        bucket.sort((a, b) => a.at - b.at);
        // ★ 连续失败段：这个工具**成功过一次**就重新开始数（成功 = 那个工具能用）。
        let run = [];
        for (const item of bucket) {
            // ★ 2026-11-06（用户拍板）：**被自身校验拒绝 ≠ 工具执行失败**。
            //   拒绝说明工具是好的、只是这次调用不合规（参数/状态/依赖/宿主验收闸），
            //   换个合法参数立刻就能成功 —— 所以它既不进"连续失败"，也不打断计数
            //   （拒绝既不是失败也不是成功）。真机那条假欠账就是这么漏进来的。
            if (classifyToolFailure(item.message).kind === 'rejected') {
                continue;
            }
            if (latestSuccessAfter(successes, tool, item.at) > 0) {
                run = [];
                continue;
            }
            run.push(item);
        }
        if (run.length < TOOL_FAILURE_BROKEN_THRESHOLD) continue;
        const last = run[run.length - 1];
        const reason = last.message === '' ? '（没记下失败原因）' : last.message.slice(0, 160);
        out.push({
            id: 'tool-broken',
            // ★★ 2026-11-26（用户拍板）：这条**不是欠账**，是**异常提醒**。
            //   类型走 anomaly（不是四类欠账之一）→ 落账时类型留空，
            //   读取时按 check 归类回 anomaly → 不进「还有 N 条没清」、不挡收尾。
            // ★ 2026-12-04 task-25（欠账字段名统一）：欠账条目的类型字段**只有 `type`**。
            //   以前这里**同时**写了一份 `kind: ANOMALY_KIND`（同一个值、两个名字），
            //   而账本的欠账载荷白名单（src/ledger.js normalizeDebtPayload）**只放行 `type`**
            //   → 那份 `kind` 落盘时会被丢掉，谁也没读过它（纯噪音，
            //   还会让人以为「两种口径都在用」）。产出侧只写 `type`；
            //   读取侧两个名字都认（见 debtTypeOf）。
            type: ANOMALY_KIND,
            tool,
            count: run.length,
            content: `工具 ${tool} 可能坏了（连续失败 ${run.length} 次都没成功过）`,
            evidence: `tools/result：${tool} 连续失败 ${run.length} 次，最近一次：${reason}`,
            dueHint: '',
            // ★ check 沿用**老 id**：历史账本里那几条就是靠它归类的
            //   （换 id 就认不出来 —— 老记录会继续被当成欠账挡路）。
            check: TOOL_ANOMALY_CHECK_ID,
            // ★ 检索锚点：拿它能搜回当时的原文（关键词 + 时间窗）。
            anchor: buildAnchor({ sessionId, tool, message: last.message, at: last.at }),
        });
    }
    return out;
}

/**
 * 找出**按新口径不该再算欠账**的那些 `tool-failed` 欠账（一次性 settle，留痕）。
 *
 * ★ ★ 口径改过（2026-11-05 真机第三轮）：工具失败**一律不再计入欠账**
 *   → 账本里**已经记下**的 tool-failed 条目全部一次性结清（append-only，**不物理删除**），
 *     理由写清「按新口径，工具失败不再计入欠账」。
 *   ★ 例外不动：新口径下**唯一**还进账本的工具类欠账（内容里带「可能坏了」）。
 *
 * @param {any[]} existing 该会话已有的欠账（归约后的）。
 * @returns {Array<{id: string, tool: string, reason: string}>} 该清掉的那些。
 */
export const TOOL_FAILURE_POLICY_REASON = '按新口径，工具失败不再计入欠账'
    + '（改在轮次简报里点名；同一工具连续失败 3 次的那条是**异常提醒**，不是欠账）';

export function toolFailureDebtsToClear(existing) {
    return (Array.isArray(existing) ? existing : [])
        .filter((debt) => debt
            && typeof debt === 'object'
            && String(debt.check ?? '') === 'tool-failed'
            && debt.status !== 'done'
            // ★ 异常提醒不按「老口径 tool-failed」清掉 —— 它归 anomaly 组（纯提醒）。
            && !isAnomalyDebt(debt))
        .map((debt) => ({
            id: String(debt.id ?? ''),
            tool: parseToolFailureEvidence(debt.evidence)?.tool ?? '',
            reason: TOOL_FAILURE_POLICY_REASON,
        }));
}

/** 自动清账时写进账本的理由（要能解释「为什么这条不用再追」）。 */
export const TEMP_FILE_CLEARED_REASON = '这条临时文件已经删掉了（自动核对：路径不存在），尾巴收掉';

/**
 * t27（M12）：**该自动清掉的临时文件欠账** —— 文件已经不在的那些。
 *
 * 与 {@link toolFailureDebtsToClear} 同一套路：append-only，只 settle 成 done 留痕，不删历史。
 * 目的：干活写的临时脚本删掉之后，未清欠账要**跟着减少**，而不是只增不减。
 *
 * @param {any[]} existing 归约后的欠账。
 * @param {(target: string) => boolean} exists 路径还在吗（默认按 fs 判断）。
 * @returns {Array<{id: string, evidence: string, reason: string}>}
 */
export function tempFileDebtsToClear(existing, exists = defaultExists) {
    return (Array.isArray(existing) ? existing : [])
        .filter((debt) => isVanishedTempDebt(debt, exists))
        .map((debt) => ({
            id: String(debt.id ?? ''),
            evidence: String(debt.evidence ?? ''),
            reason: TEMP_FILE_CLEARED_REASON,
        }));
}

/**
 * 这条 note 是不是「临时物、而且文件已经不在了」。
 *
 * ★ 判据与 {@link isVanishedTempDebt} **同一把尺**（只是对象换了）：
 *   临时物（source='temp-artifact'）+ 路径已经不在 + 还开着。
 *
 * @param {any} note 一条 note。
 * @param {(target: string) => boolean} exists 路径还在吗。
 * @returns {boolean}
 */
function isVanishedTempNote(note, exists) {
    if (!note || typeof note !== 'object') return false;
    if (String(note.status ?? 'open') !== 'open') return false;
    if (String(note.source ?? '') !== 'temp-artifact') return false;
    const paths = Array.isArray(note?.cue?.paths) ? note.cue.paths : [];
    const target = paths.map((one) => String(one ?? '').trim()).find((one) => one !== '');
    if (!target) return false;
    if (typeof exists !== 'function') return false;
    try {
        return exists(target) !== true;
    } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        return false;
    }
}

/**
 * 找「临时物」note 里**文件已经不在了**的那些（捕获改写成 note 之后的清账口径）。
 *
 * ★ 为什么需要它（v5 / P3-3 / O2）：临时物捕获改写成 note 之后**不再落欠账**
 *   ⇒ 「文件删了自动清掉」那条老逻辑（{@link tempFileDebtsToClear}）看不到它们了
 *   ⇒ 清账改看 note：`cue.paths` 里的路径已经不在 ⇒ 这条 note 自动结掉（done，留痕）。
 *   ★ 口径与老逻辑**同一把尺**（同一个 `exists` 注入点、同一句理由）。
 *
 * @param {any[]} notes note 清单。
 * @param {(target: string) => boolean} exists 路径还在吗。
 * @returns {Array<{id: string, evidence: string, reason: string}>}
 */
export function tempFileNotesToClear(notes, exists = defaultExists) {
    return (Array.isArray(notes) ? notes : [])
        .filter((note) => isVanishedTempNote(note, exists))
        .map((note) => ({
            id: String(note.id ?? ''),
            evidence: String((Array.isArray(note?.cue?.paths) ? note.cue.paths[0] : '') ?? ''),
            reason: TEMP_FILE_CLEARED_REASON,
        }));
}

/**
 * 跑齐五个自动检查项（**每项独立**：一项挂了不影响别的项）。
 *
 * @param {{cwd?: string, writePaths?: string[], failures?: any[], run?: Function, exists?: Function, readVersion?: Function, tmpDir?: string}} input
 * @returns {Array<object>} 候选欠账清单（每条都带可核对的路径或命令）。
 */
export function runDebtAutoChecks({
    cwd = '',
    // ★★★ t2（修「假欠账」）：欠账判定用的**根**与 git 三项用的 cwd **拆成两个参数**。
    //   · 不给（null / undefined）→ 沿用 cwd（老调用方不用改签名，行为不变）；
    //   · 显式给 '' → 取不到会话工作区根 → 相对路径**一条欠账都不记**
    //     （旧口径拿 process.cwd() 兜底 = DSH profile 目录 → 假欠账的病根）。
    //   ★ git 三项仍然拿 cwd（**行为一个字没动**）—— 拆的是「判定基准」，不是 git 的工作目录。
    debtRoot = null,
    writePaths = [],
    failures = [],
    successes = [],
    sessionId = '',
    run = null,
    exists = defaultExists,
    readVersion = defaultReadVersion,
    tmpDir = os.tmpdir(),
} = {}) {
    const candidates = [];
    const push = (item) => {
        if (!item || typeof item !== 'object') return;
        // ★ 异常提醒（anomaly）也进候选 —— 它不是欠账，但**要落账**（信息不能丢：
        //   哪个工具、连续失败几次、什么时候，都得查得到）。
        const itemType = debtTypeOf(item);
        if (!isDebtKind(itemType) && !isAnomalyKind(itemType)) return;
        if (typeof item.content !== 'string' || item.content.trim() === '') return;
        if (typeof item.evidence !== 'string' || item.evidence.trim() === '') return;
        candidates.push(item);
    };
    try { push(checkGitDirty({ cwd, run })); } catch {/* degrade: 一项挂了不影响别的项 */ }
    try { push(checkGitUnpushed({ cwd, run })); } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */ }
    try { push(checkVersionBumped({ cwd, run, readVersion })); } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */ }
    try {
        for (const item of checkTempLeftover({ writePaths, exists, tmpDir })) push(item);
        // ★ M15（P0-4）：docs/ 下的**临时文档**（交接 / 问题清单 / 排查 / 诊断…）另记一条 temp-doc 欠账。
        //   ★ 不按「文件是否已存在」过滤：记账发生在**写入时**，查询时再按路径核对能不能清账。
        //   ★★ t2（修「假欠账」）：解析根 = **会话工作区**（debtRoot），**不是** git 用的 cwd。
        //      取不到根（debtRoot 明确给 ''）→ 相对路径一条都不记（宁可漏报，也不制造假账）。
        const debtBase = typeof debtRoot === 'string' ? debtRoot : cwd;
        for (const item of checkTempDoc({ writePaths, root: debtBase, exists })) push(item);
    } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */ }
    try {
        for (const item of checkToolFailed({ failures, successes, sessionId })) push(item);
    } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */ }
    return candidates;
}

/**
 * ★★ t49 B：「没对账」欠账的**稳定检查项 id**。
 *
 * 为什么需要它：这条欠账的 evidence 里嵌了「用户发话于 <ISO 时间>」——
 * 那是审计线索（必须留），但它让 `check|evidence` 这个去重键**每轮都不同**，
 * 于是 `newAutoDebts` 从结构上永远判不了重。真机实录：同一句话记了 7 条。
 *
 * 口径：**时间戳留在 evidence 里，但不参与去重键**（见 `stableAutoDebtEvidence`）。
 */
export const CONTRACT_NO_ACK_CHECK_ID = 'contract-no-ack';

/**
 * ★★ t49 B：把自动欠账的 evidence 归一化成**稳定键的一部分**。
 *
 * 做法：把 ISO 时间戳 / 时分秒替换成占位符，再压空白。这样
 *   「用户发话于 2026-11-09T04:40:13.441Z；账本里之后…」
 *   「用户发话于 2026-11-09T04:48:03.082Z；账本里之后…」
 * 得到同一个稳定串 → 去重键相同 → 判重成立。
 *
 * ★ 只用于**判重**，不改写落账的 evidence（审计线索一个字都不动）。
 *
 * @param {unknown} evidence 证据原文。
 * @returns {string} 归一化后的稳定证据。
 */
export function stableAutoDebtEvidence(evidence) {
    return String(evidence ?? '')
        // ISO 8601 时间戳（带不带 Z 都算）
        .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?Z?/gu, '<ts>')
        // 裸的时分秒（21:55 / 21:55:03）
        .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/gu, '<t>')
        .replace(/\s+/gu, ' ')
        .trim();
}

/**
 * ★★ t49 B：一条自动欠账的**稳定去重键**（check + 内容 + 归一化证据）。
 *
 * @param {any} candidate 候选 / 已有欠账。
 * @returns {string} 稳定键。
 */
export function autoDebtDedupeKey(candidate) {
    const check = String(candidate?.check ?? '').trim();
    const content = String(candidate?.content ?? '').replace(/\s+/gu, '').trim();
    const evidence = stableAutoDebtEvidence(candidate?.evidence);
    return `${check}|${content}|${evidence}`;
}

/**
 * ★★ t49 C：承诺去重（G6）的**跨轮种子** —— 从已有欠账里抽出「原话 + 内容」。
 *
 * 为什么要它：捕获时的 `known` 以前只装**当轮**刚抓到的句子，于是同一句话
 * 隔一轮又说一遍就判不了重（真机实录：同句被记 2 次）。把已有欠账的内容
 * 并进 known，G6 就能跨轮判重 —— **判定语义一个字没动，只是种子更全**。
 *
 * @param {any[]} existing 已有欠账（归约后的）。
 * @returns {string[]} 归一化后的已知文本（可直接当 `passesPromiseGates` 的 `known`）。
 */
export function promiseKnownSeed(existing) {
    const out = new Set();
    for (const debt of Array.isArray(existing) ? existing : []) {
        if (!debt || typeof debt !== 'object') continue;
        // ① 优先取 evidence 里那句**原话**（承诺欠账一定带它）
        const raw = String(debt.evidence ?? '').match(/原话：「(.+?)」/u);
        if (raw) {
            const sentence = raw[1].replace(/\s+/gu, '').trim();
            if (sentence !== '') out.add(sentence);
        }
        // ② 再把 content 也并进来（模型改写过的、以及其它类型的欠账都覆盖）
        const content = String(debt.content ?? '').replace(/\s+/gu, '').trim();
        if (content !== '') out.add(content);
    }
    return [...out];
}

/**
 * ★★ task-126：承诺去重（G6）的**跨轮种子** —— **按「谁说的」分两组**。
 *
 * ★ 为什么要分组（真机查实）：
 *   规则层以前只把助手自己说的话当用户的承诺记进账本，用户那句真承诺被**模型**先记了，
 *   规则层那条再被 G6 判重挡掉 ⇒ 同一句记两遍、标记还加到了错的条目上。
 *   用户拍板：**两本分开记、互不判重** ——
 *   所以 G6 的种子必须按本子分开：用户组只拿用户那本的种子，助手组只拿助手那本的种子，
 *   用户那句**不许**被助手那条挡掉（反之亦然）。
 *
 * ★ 分组口径与 {@link promiseBookOf} 一致：
 *   `auto-assistant`（规则层 · 助手说的）→ 助手组；
 *   其余（`auto` / `model` / `panel` / 空）→ 用户组
 *   （模型记的、面板上加的，说的都是**用户自己的承诺**，跟规则层从用户话里抓的同一本）。
 *
 * @param {any[]} existing 已有欠账（归约后的）。
 * @returns {{user: string[], assistant: string[]}} 两组归一化后的已知文本。
 */
export function promiseKnownSeedGroups(existing) {
    const groups = {
        [PROMISE_BOOK_USER]: new Set(),
        [PROMISE_BOOK_ASSISTANT]: new Set(),
    };
    for (const debt of Array.isArray(existing) ? existing : []) {
        if (!debt || typeof debt !== 'object') continue;
        const target = groups[promiseBookOf(debt.source)];
        // ① 优先取 evidence 里那句**原话**（承诺欠账一定带它）
        const raw = String(debt.evidence ?? '').match(/原话：「(.+?)」/u);
        if (raw) {
            const sentence = raw[1].replace(/\s+/gu, '').trim();
            if (sentence !== '') target.add(sentence);
        }
        // ② 再把 content 也并进来（模型改写过的、以及其它类型的欠账都覆盖）
        const content = String(debt.content ?? '').replace(/\s+/gu, '').trim();
        if (content !== '') target.add(content);
    }
    return {
        [PROMISE_BOOK_USER]: [...groups[PROMISE_BOOK_USER]],
        [PROMISE_BOOK_ASSISTANT]: [...groups[PROMISE_BOOK_ASSISTANT]],
    };
}

/**
 * 把候选欠账与已有的欠账对一遍 → **真正要新记的**那些。
 *
 * ★ 去重口径（**同一条 = 同一个 check + 同一个证据**）：
 *   候选里已经有条**未清**的欠账跟它是同一条 → 不重复记
 *   （否则每轮结束都记一遍，面板会被刷爆）。
 *
 * ★ ★ 两个坑（都是真踩过的）：
 *   ① **账本里那条欠账没有 `check`**（老账本 / 模型自己记的欠账，`check` 是空串）
 *      → 去重键 `${check}|${evidence}` 跟候选的 `git-dirty|${evidence}` **不相等**
 *      → 同一条自动欠账每轮都记一遍。修法：一条欠账的 `check` 为空时，
 *      **退化成「同证据就算同一条」**（宁可少记一条，也不刷屏）。
 *   ② 反过来：**不同 check 但证据相同**是**两条不同的欠账**
 *      （比如同一个路径既是「临时文件残留」又是「git 有未提交改动」）→ 两条都记。
 *      所以去重**不是**「一律按证据去重」，而是「check 相同才算同一条」。
 *
 * @param {any[]} candidates 候选欠账。
 * @param {any[]} existing 已有欠账（归约后的）。
 * @returns {any[]} 要新记的候选。
 */
export function newAutoDebts(candidates, existing) {
    const list = Array.isArray(candidates) ? candidates : [];
    const open = (Array.isArray(existing) ? existing : [])
        .filter((debt) => debt && debt.status !== 'done');
    // 带 check 的：精确键（check + 证据）。
    const exact = new Set();
    // 没有 check 的：只按证据判重（老账本 / 模型记的欠账）。
    const loose = new Set();
    for (const debt of open) {
        const check = String(debt.check ?? '').trim();
        // ★★ t49 B：判重用**归一化证据**（时间戳被换成占位符）—— 时间戳仍留在账本里。
        const evidence = stableAutoDebtEvidence(debt.evidence);
        if (evidence === '') continue;
        if (check === '') loose.add(evidence);
        else exact.add(`${check}|${evidence}`);
    }
    return list.filter((item) => {
        if (!item || typeof item !== 'object') return false;
        const check = String(item.check ?? '').trim();
        const evidence = stableAutoDebtEvidence(item.evidence);
        if (evidence === '') return true;
        if (check === '') {
            // 候选自己没 check → 只能按证据判重（跟任何一条同证据的都算同一条）。
            return !open.some((debt) => stableAutoDebtEvidence(debt.evidence) === evidence);
        }
        if (exact.has(`${check}|${evidence}`)) return false;
        if (loose.has(evidence)) return false;
        return true;
    });
}

/**
 * 临时文档的检查项 id（欠账类型**仍是** `temp-file`，不新造 kind）。
 */
export const TEMP_DOC_CHECK_ID = 'temp-doc';

/**
 * 「临时文档」的路径特征（小写比较，命中任一即算）。
 *
 * ★ 为什么只认这几个词：交接文档 / 问题清单 / 排查记录 / 诊断日志是**一次性产物**，
 *   用完就该删；而 `docs/plugin-market-listing.md`、`README.md` 这类是**正式文档**，
 *   记成欠账只会制造噪音（用户会关掉这个功能）。
 */
export const TEMP_DOC_PATTERNS = Object.freeze([
    'handoff',
    'issues',
    'checklist',
    'diagnos',
    'troubleshoot',
    '交接',
    '问题清单',
    '排查',
    '诊断',
]);

/**
 * 这条路径算不算「临时文档」。
 *
 * 判定两条**同时**满足才算：
 *   ① 路径里**有 `docs` 目录段**（`docs/`、`docs\\`、`…/docs/…` 都算）；
 *   ② 文件名或路径命中 {@link TEMP_DOC_PATTERNS} 之一。
 * ★ 只认 `docs` 段，是为了不误伤代码文件（`src/handoff.ts` 不记欠账）。
 *
 * ★★★ t2（修「假欠账」）：**取不到解析根时不再退回 `process.cwd()`**。
 *   旧的兜底是 DSH profile 目录（真机实测 `~/.dsh/profiles/desktop`）——
 *   相对路径 `docs/x.md` 会被解析成 `~/.dsh/profiles/desktop/docs/x.md`，
 *   账本里于是留下一条指向**从来不存在**的路径的欠账（假欠账）。
 *   现在：根为空时**只按路径本身**判特征（docs 段 + 特征词），绝不解析到 profile 目录。
 *
 * @param {unknown} target 目标路径（相对 / 绝对都行）。
 * @param {{root?: string}} [options] 相对路径的解析根（**空 = 取不到**，不退回进程目录）。
 * @returns {boolean}
 */
export function isTempDocPath(target, { root = '' } = {}) {
    const raw = typeof target === 'string' ? target.trim() : '';
    if (raw === '') return false;
    const normalized = raw.replace(/\\\\/g, '/');
    const base = typeof root === 'string' ? root.trim() : '';
    let absolute = '';
    if (path.isAbsolute(normalized) || path.isAbsolute(raw)) {
        absolute = normalized;
    } else if (base !== '') {
        try {
            absolute = path.resolve(base, normalized);
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            absolute = normalized;
        }
    } else {
        // ★★★ t2：取不到根 → **不解析**（旧口径拿 process.cwd() 兜底 = DSH profile 目录）。
        absolute = normalized;
    }
    const posix = absolute.split('\\').join('/').toLowerCase();
    // ① 必须有 docs 目录段。
    if (!posix.split('/').includes('docs')) return false;
    // ② 命中临时文档特征词。
    return TEMP_DOC_PATTERNS.some((pattern) => posix.includes(pattern.toLowerCase()));
}

/**
 * 检查⑥：本会话写过的**临时文档**（docs/ 下的一次性产物）。
 *
 * ★ 与 {@link checkTempLeftover} 的区别：这一项**不按存在性过滤** ——
 *   记账发生在「要写它」的时候（那时文件可能还没落地），
 *   能不能清账由**查询时**按路径核对（见 note 的 settleable 字段）。
 *
 * ★★★ t2（修「假欠账」）：**取不到会话工作区根时，这条欠账一条都不记**。
 *   旧口径拿 `process.cwd()` 兜底（真机 = DSH profile 目录），
 *   于是 `docs/x.md` 被解析成 `~/.dsh/profiles/desktop/docs/x.md` ——
 *   账本里留下一条指向**从来不存在**的路径的欠账（用户体感：「我没欠账它却说我欠账」）。
 *   现在：相对路径 + 取不到根 ⇒ **不落账**（宁可漏报，也不制造假账）；
 *   绝对路径照旧记账（它自己就是绝对路径，不需要根）。
 *
 * @param {{writePaths?: string[], root?: string, exists?: Function}} input
 * @returns {Array<object>} 候选欠账（一条路径一条，evidence 一律**绝对路径**）。
 */
export function checkTempDoc({ writePaths = [], root = '', exists = defaultExists } = {}) {
    const list = Array.isArray(writePaths) ? writePaths : [];
    const out = [];
    const seen = new Set();
    const base = typeof root === 'string' ? root.trim() : '';
    for (const raw of list) {
        const target = typeof raw === 'string' ? raw.trim() : '';
        if (target === '' || seen.has(target)) continue;
        if (!isTempDocPath(target, { root: base })) continue;
        const normalized = target.replace(/\\/g, '/');
        let absolute = '';
        if (path.isAbsolute(normalized) || path.isAbsolute(target)) {
            try { absolute = path.normalize(target); } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */  absolute = target; }
        } else if (base !== '') {
            try { absolute = path.resolve(base, target); } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */  absolute = target; }
        } else {
            // ★★★ t2：相对路径 + **取不到会话工作区根** → 不记这条欠账。
            //   （旧口径在这里拿 process.cwd() 兜底 = DSH profile 目录 ⇒ 假欠账。）
            continue;
        }
        seen.add(target);
        // ★ 留着活口：调用方想知道「现在还在不在」时可以直接看这个字段（默认不参与筛选）。
        let existsNow = false;
        try { existsNow = exists(absolute) === true; } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */  existsNow = false; }
        out.push({
            id: TEMP_DOC_CHECK_ID,
            type: 'temp-file',
            content: `本会话写过的临时文档还在：${absolute}`
                + '（交接 / 问题清单 / 排查记录这类一次性产物，用完请删掉再清账）',
            evidence: absolute,
            dueHint: '',
            check: TEMP_DOC_CHECK_ID,
            existsNow,
        });
    }
    return out;
}

// ── 承诺捕获的**噪声**过滤（M6 / P1-3，2026-11-09）──────────────────────────
//
// ★ 要解决的病：宿主会扫模型自己的输出、命中句式就记欠账。可是模型的输出里
//   混着**根本不是对用户说的话**的东西，于是账本里出现这类垃圾条目：
//     · `call_abc123`（工具调用编号，被句式正则切出来的碎片）
//     · `{"next": "明天我把它改掉"}`（JSON 片段：那是数据结构，不是承诺）
//     · 代码块里的注释 / 字符串（``` 围栏内是代码）
//     · 一整段 200+ 字的报告正文（超长段落里撞上一个时间词就整段被记）
//
// ★ 判据全部**客观、可复算**（不调模型、不联网），取舍方向与 PROMISE_FRAGMENT_PATTERNS 一致：
//   宁可漏抓，不要垃圾。

/**
 * 句子多长就算「超长噪声」（超过就不当承诺）。
 *
 * ★ 为什么是 120：真承诺是**一句人话**（「明天我把清单发你」11 字），
 *   而会被切成 120+ 字的，基本都是报告正文 / 说明段落被句式正则从中间切下来的。
 */
export const PROMISE_NOISE_MAX_LEN = 120;

/**
 * 工具调用编号（`call_xxx` / `tool_xxx` / `msg_xxx` …）。
 *
 * ★ 什么算「整句基本就是它」：把编号 token 挖掉之后，剩下的**实质字符**（非空白非标点）
 *   不足 6 个 —— 那这句话就是在念一个编号，不是承诺。
 */
export const PROMISE_CALLID_PATTERN = /\b(?:call|tool|msg|req|run)[_-][A-Za-z0-9_-]{3,}\b/gu;

/**
 * JSON 片段的特征：`"key":` 这种「带引号的键 + 冒号」。
 *
 * ★ 为什么不只看首尾大括号：模型常把 JSON **截一半**贴出来（`{"a":1`），
 *   首尾括号对不上，但 `"key":` 这条特征还在。
 */
export const PROMISE_JSON_KEY_PATTERN = /"[^"\n]{1,40}"\s*:/u;

/**
 * 这句话是不是**噪声**（不是承诺）。返回命中的原因，空串表示「不噪声」。
 *
 * 五类，命中任一即噪声（与检查单一一对应）：
 *   ① `callId`：整句基本就是一个调用编号；
 *   ② `json`：看起来是 JSON 片段（`"key":` 或首尾成对括号）；
 *   ③ `code`：句子里有代码围栏（``` / `~~~`）或代码残片；
 *   ④ `too-long`：长度 > {@link PROMISE_NOISE_MAX_LEN}。
 *
 * @param {unknown} text 一句话（通常是句式正则切出来的片段）。
 * @returns {string} 噪声原因（`callId` / `json` / `code` / `too-long` / 空串）。
 */
export function promiseNoiseReason(text) {
    const raw = typeof text === 'string' ? text : (text === undefined || text === null ? '' : String(text));
    const sentence = raw.replace(/\s+/gu, ' ').trim();
    if (sentence === '') return '';
    // ④ 超长（先判：几十 KB 的段落没必要再跑别的正则）。
    if (sentence.length > PROMISE_NOISE_MAX_LEN) return 'too-long';
    // ③ 代码块 / 代码残片。
    if (/```|~~~/u.test(sentence)) return 'code';
    // ② JSON：带引号的键 + 冒号，或整句就是一对括号。
    if (PROMISE_JSON_KEY_PATTERN.test(sentence)) return 'json';
    if (/^\s*[[{][\s\S]*[\]}]\s*$/u.test(sentence)) return 'json';
    // ① 调用编号：挖掉编号后剩下的实质字符太少 → 这就是在念编号。
    const withoutIds = sentence.replace(PROMISE_CALLID_PATTERN, ' ');
    if (withoutIds !== sentence) {
        const rest = withoutIds.replace(/[\s\p{P}\p{S}]/gu, '');
        if (rest.length < 6) return 'callId';
    }
    return '';
}

/**
 * 这句话是不是噪声（布尔版）。
 *
 * @param {unknown} text 一句话。
 * @returns {boolean}
 */
export function isPromiseNoise(text) {
    return promiseNoiseReason(text) !== '';
}

// ── 降级请求挂起的**可见欠账**（t20，2026-11-09）────────────────────────────
//
// ★ 语义（用户口径）：「降级需要人类许可……人类连着 N 轮没回应，就把别的目标先做完、
//   最后统一汇报」。所以兜底**不是**自动允许降级 —— 它只是停止纠缠、把这件事变成
//   面板上一条看得见的欠账，让模型去干别的活儿。
//
// ★ 为什么放在 debts.js 而不是 index.js：欠账载荷的形状（type / evidence / check）
//   是本模块的领域知识，index.js 只负责在正确的时机调用它。

/** 兜底欠账的检查项 id（面板按它显示来源）。 */
export const DOWNGRADE_PENDING_CHECK_ID = 'downgrade-pending';

/**
 * 造一条「降级请求已挂起 N 轮」的欠账载荷（type=owed）。
 *
 * @param {{sessionId?: string, rounds?: number, reasons?: string[], limit?: number, at?: number}} input
 * @returns {{id: string, type: string, content: string, evidence: string, dueHint: string, check: string, source: string, sessionId: string}}
 */
export function downgradePendingDebt({ sessionId = '', rounds = 0, reasons = [], limit = 10, at = Date.now() } = {}) {
    // ★★ t21：这个函数被 `runDebtAutoChecks` 之类的自动链路调用，**任何异常都不能抛出去** ——
    //   调用方 catch 之后往往会退化成「0 条欠账」，看起来像「检查没跑」，排查成本极高。
    //   所以这里整体兜住：算不出来就给一条最小可用的欠账，绝不让调用方拿到异常。
    try {
        const why = (Array.isArray(reasons) ? reasons : [])
            .map((item) => String(item ?? '').trim())
            .filter((item) => item !== '');
        const safeRounds = Number.isFinite(Number(rounds)) ? Math.max(0, Math.floor(Number(rounds))) : 0;
        const cap = Number.isFinite(Number(limit)) ? Math.max(1, Math.floor(Number(limit))) : 10;
        const stamp = Number.isFinite(Number(at)) ? Number(at) : Date.now();
        return {
            id: 'd' + stamp.toString(36) + '-downgrade',
            type: 'owed',
            content: '降级请求已挂起 ' + safeRounds + ' 轮未获人类回应：' + (why.join('；') || '（原因未记录）'),
            evidence: '降级永远需要人类点头；不改目标也能继续：其余里程碑照做，最后统一汇报（上限 ' + cap + ' 轮）',
            dueHint: '',
            check: DOWNGRADE_PENDING_CHECK_ID,
            source: 'system',
            sessionId: String(sessionId ?? ''),
        };
    } catch {
     // degrade: 连自己算都炸了：给一条最小欠账，保证「这件事仍然可见」，且不打断调用方。
        // 连自己算都炸了：给一条最小欠账，保证「这件事仍然可见」，且不打断调用方。
        return {
            id: 'd-downgrade',
            type: 'owed',
            content: '降级请求已挂起若干轮未获人类回应（原因未能读出）',
            evidence: '降级永远需要人类点头；不改目标也能继续做其余里程碑',
            dueHint: '',
            check: DOWNGRADE_PENDING_CHECK_ID,
            source: 'system',
            sessionId: String(sessionId ?? ''),
        };
    }
}

// ── 欠账去重（t22 / M7，2026-11-09）──────────────────────────────────────────
//
// ★ 起因：同一句承诺被捕获器连抓两次，欠账清单里出现两条同义条目，清单失去意义。
// ★ 口径：**同类型 + 归一化内容相同 + 时间窗内** 才算重复；「尾巴」另有同来源同秒特例。
// ★ 铁律：去重只决定「这次要不要新增」，**绝不修改或删除账本里已有的条目**。

/** 去重时间窗（默认 30 分钟，可用 `DSH_DEBT_DEDUPE_WINDOW_MS` 覆盖）。 */
export const DEBT_DEDUPE_WINDOW_MS = (() => {
    // ★ 注意：`Number('') === 0`，直接把空串喂给 Number 会把窗口变成 0（一条都判不重）。
    const text = String(process.env.DSH_DEBT_DEDUPE_WINDOW_MS ?? '').trim();
    const raw = text === '' ? NaN : Number(text);
    return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 30 * 60 * 1000;
})();

/**
 * 归一化欠账内容：去首尾空白、连续空白压成一个空格、统一小写、去掉句末标点。
 *
 * @param {unknown} text
 * @returns {string}
 */
export function normalizeDebtContent(text) {
    return String(text ?? '')
        .replace(/\s+/gu, ' ')
        .trim()
        .toLowerCase()
        .replace(/[。．.！!？?；;，,、：:]+$/u, '')
        .trim();
}

/** 一条账本条目 / 欠账对象里的 debt 载荷。 */
const debtOfEntry = (entry) => (entry && typeof entry === 'object' ? (entry.debt ?? entry) : null);

/**
 * 在既有条目里找「这次算重复」的那一条。
 *
 * 三条同时满足才算重复：① 同 type；② 归一化 content 相同；③ 时间差在窗口内。
 * 特例：`type === 'loose-end'` 且**同来源 + 同秒时间戳** → 直接算重复（不受窗口限制）。
 *
 * @param {Array<any>} existing 既有条目（账本条目或欠账对象混排都行）。
 * @param {{type?: string, content?: string, at?: number, source?: string}} candidate
 * @param {{windowMs?: number}} [options]
 * @returns {any|null} 命中的既有条目；没有则 null。
 */
export function findDuplicateDebt(existing, candidate = {}, { windowMs = DEBT_DEDUPE_WINDOW_MS, closedContents = null } = {}) {
    const list = Array.isArray(existing) ? existing : [];
    const type = debtTypeOf(candidate).trim();
    const content = normalizeDebtContent(candidate?.content);
    const at = Number.isFinite(Number(candidate?.at)) ? Number(candidate.at) : Date.now();
    const source = String(candidate?.source ?? '').trim();
    if (type === '' || content === '') return null;
    // ★★ 2026-11-26（施工单 ①）：**已清掉 / 已豁免的内容，不许再记一次**。
    //   原来的去重只认「同 type + 同内容 + 时间窗内」，而尾巴（loose-end）更是只认
    //   「同来源 + 同秒」——于是 `waive` 掉一条之后，下一轮、下一秒生成的同内容尾巴
    //   又算新条目（真机实测：clean 掉 4 条，紧接着又长回 3 条）。
    //   豁免只改那条记录的状态、**没有留下「这个内容以后别再记」的痕迹**，这就是根因。
    //   现在由调用方把「已终结（done/waive）的欠账内容指纹」传进来，命中就直接判重复、
    //   **不受时间窗限制**（无论隔多少轮都不重记）。
    const closed = closedContents instanceof Set
        ? closedContents
        : (Array.isArray(closedContents) ? new Set(closedContents) : null);
    if (closed && closed.has(content)) {
        return {
            kind: 'owe',
            at,
            closed: true,
            debt: {
                id: '',
                type,
                content: String(candidate?.content ?? '').trim(),
                source,
                status: 'closed',
            },
        };
    }
    const cap = Number.isFinite(Number(windowMs)) ? Math.max(0, Math.floor(Number(windowMs))) : DEBT_DEDUPE_WINDOW_MS;
    // ★★ task-126：**两本分开记 ⇒ 跨本不算重复**。
    //   用户说的那句与助手说的那句**内容一样**时，它们是两条不同的欠账
    //   （面板上标签不同：「机器从你的话里抓到的承诺」/「机器从助手的话里抓到的承诺」）。
    //   ⇒ 候选与既有条目**不在同一本**时直接跳过，不当重复。
    //   ★ 同本内照旧判重（同类型 + 归一化内容相同 + 时间窗内）—— 任何拦截都没被削弱。
    const candidateBook = promiseBookOf(source);
    for (const entry of list) {
        const debt = debtOfEntry(entry);
        if (!debt) continue;
        if (debtTypeOf(debt).trim() !== type) continue;
        if (normalizeDebtContent(debt.content) !== content) continue;
        if (promiseBookOf(String(debt.source ?? '').trim()) !== candidateBook) continue;
        const entryAt = Number.isFinite(Number(entry?.at)) ? Number(entry.at) : Number(debt.at);
        const sameSecond = Number.isFinite(entryAt) && Math.floor(entryAt / 1000) === Math.floor(at / 1000);
        if (type === 'loose-end' && sameSecond && String(debt.source ?? '').trim() === source) return entry;
        // ★ 尾巴只认「同来源 + 同秒」这一种重复；不同来源的尾巴**不许**被时间窗合并掉。
        if (type === 'loose-end') continue;
        if (!Number.isFinite(entryAt)) continue;
        if (Math.abs(at - entryAt) <= cap) return entry;
    }
    return null;
}

/**
 * 同一件事的「投影版」：从 `debts.list()` 的结果（带 status 的欠账对象）算出已终结指纹。
 *
 * ★ 为什么要两个版本：账本侧拿到的是 `owe` / `settle` 条目（{@link collectClosedDebtContents}），
 *   而 `note` 工具手里拿到的是已经投影好的欠账对象（带 status）。两边都要能挡住重生。
 *
 * @param {Array<any>} debts 欠账对象（`{id, type, content, status}`）
 * @returns {Set<string>} 归一化后的内容指纹集合
 */
export function closedDebtContentsFromDebts(debts) {
    const list = Array.isArray(debts) ? debts : [];
    const closed = new Set();
    for (const debt of list) {
        if (!debt || typeof debt !== 'object') continue;
        const status = String(debt.status ?? '').trim();
        if (status !== 'done' && status !== 'waived') continue;
        const content = normalizeDebtContent(debt.content);
        if (content !== '') closed.add(content);
    }
    return closed;
}

/**
 * 收集「已经终结（done / waive）的欠账内容指纹」。
 *
 * ★ 为什么需要它：账本里 `settle` 条目只带 `debt.id`、不带内容，而去重是按内容比。
 *   所以先建 id→content 映射（从 `owe` 条目来），再把「已完成 / 已豁免」那些 id 的内容
 *   收进一个集合，交给 {@link findDuplicateDebt} 当 `closedContents`。
 *
 * ★ 口径：`doing`（在做了）**不算终结**，还会继续挡着去重——只有 done / waive 才闭卷。
 *
 * @param {any[]} entries 账本条目（时间正序）
 * @returns {Set<string>} 归一化后的内容指纹集合
 */
export function collectClosedDebtContents(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const contentById = new Map();
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        if (String(entry.kind ?? '') !== 'owe') continue;
        const id = String(entry?.debt?.id ?? '').trim();
        if (id === '') continue;
        const content = normalizeDebtContent(entry?.debt?.content);
        if (content !== '') contentById.set(id, content);
    }
    const closed = new Set();
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        if (String(entry.kind ?? '') !== 'settle') continue;
        const action = String(entry?.debt?.action ?? 'done');
        if (action !== 'done' && action !== 'waive') continue;
        const id = String(entry?.debt?.id ?? '').trim();
        if (id === '') continue;
        const content = contentById.get(id);
        if (content) closed.add(content);
    }
    return closed;
}


/**
 * t30（M14）：**欠账生命周期**——从 `owe` / `settle` 事实条目推出迁移序列（纯函数）。
 *
 * 形如：`{debtId, from: "(none)", to: "open", action: "create", reason}`,
 *       `{debtId, from: "open", to: "done", action: "done", reason}`。
 * ★ 只投影事实，不再另写一条「debt-lifecycle」条目（避免同一事实两个源）。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @returns {{debtId: string, from: string, to: string, action: string, reason: string, at: number}[]}
 */
export function debtLifecycleTransitions(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const out = [];
    let last = new Map();
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        const kind = String(entry.kind ?? '');
        if (kind !== 'owe' && kind !== 'settle') continue;
        const id = String(entry?.debt?.id ?? '');
        const action = kind === 'owe' ? 'create' : String(entry?.debt?.action ?? 'done');
        const from = last.get(id) ?? (kind === 'owe' ? '(none)' : '(none)');
        const to = kind === 'owe' ? 'open' : (action === 'waive' ? 'waived' : action === 'reopen' ? 'open' : action === 'doing' ? 'doing' : 'done');
        out.push({
            debtId: id,
            from,
            to,
            action,
            reason: String(entry.reason ?? ''),
            at: Number(entry.at) || 0,
        });
        last.set(id, to);
    }
    return out;
}