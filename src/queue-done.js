/**
 * 「未完结事项（新想法）」的**「这条后来做过了」判定**（★ 只标注，绝不销账）。
 *
 * ★★★ 红线：为什么**只标注、不销账**
 *   「这条后来做过了」是**插件自己算出来的推断**，不是账本里的事实：
 *   队列条目归谁、算不算处理过，**只有账本说了算**（`reduceQueueEntries` 是队列读侧唯一真相）。
 *   所以本文件**只把疑似已做的另列一区**，交回给用户确认：
 *   · **绝不**把队列条目写成 done / dropped（那是替用户做决定，用户没点头就不许动账本）；
 *   · **绝不**碰 `QUEUE_ALLOWED_FIELDS` / `LEDGER_KIND_EXTRA_FIELDS`（白名单一个字都不加）。
 *   判错的代价由「只是多列一区、让人确认」承担，而不是由「悄悄把条目销掉」承担。
 *
 * 判定只用**两种确定性信号**（没有相似度阈值、没有猜、没有模型参与）：
 *   · **信号 A · `near-done`**：这条挂上的那条验收**已经做完了**
 *     → 复用现成的 `doneNearItem`（rules.js）+ `findNearItem`（goal-card.js），**不重写**。
 *   · **信号 B · `title-match`**：这句话的原文与**已完成**的验收条标题 /
 *     **已勾选**的里程碑标题**互相包含**（归一化后逐字比）。
 *   两个信号都命中时**取信号 A**（near 是模型当时自己指的落点，比文字包含更直接）。
 *
 * ★ 任一条 idea **只落进一个桶**：要么 pending，要么 doneHints，不会两边都出现。
 *
 * @module queue-done
 */
import { doneNearItem } from './rules.js';
import { normalizeText } from './goal-card.js';

/**
 * 判「一样东西」的**最小长度**：1 个字不许判（太容易撞车）。
 *
 * ★ 同一把尺子用在**两边**（想法原文与要比的标题）—— 一边够长一边不够长不许配对。
 */
const MIN_MATCH_LENGTH = 2;

/**
 * 归一化到「能逐字比」的程度：**去空白 + 去标点 + 忽略大小写**。
 *
 * ★ `normalizeText`（goal-card.js）已经做了「去首尾空白 + 连续空白压成一个 + 忽略大小写」；
 *   这里**在它之上**再去掉标点与剩下的空白（任务单口径：去空白去标点），
 *   这样「登录能跑通。」与「登录能跑通」才认得出是同一件事。
 *
 * @param {any} text 任意值。
 * @returns {string} 归一化后的字符串。
 */
function normalizeForCompare(text) {
    return normalizeText(text).replace(/[\s\p{P}\p{S}]/gu, '');
}

/**
 * 一条验收算不算「已完成」（口径与面板 / `doneNearItem` **完全一致**）：
 * 整条被勾上，**或者**它下面的里程碑全做完了。
 *
 * @param {any} item 验收条目（`reduceAcceptanceState` 的 items）。
 * @returns {boolean}
 */
function isAcceptanceDone(item) {
    if (!item || typeof item !== 'object') return false;
    const milestones = Array.isArray(item.milestones) ? item.milestones : [];
    return item.checked === true
        || (milestones.length > 0 && milestones.every((one) => one?.checked === true));
}

/**
 * 收集「已经做完」的**可比标题**：已完成的验收条标题 + 已勾选的里程碑标题。
 *
 * ★ 顺序 = 验收条目顺序，条目内先「这条的标题」再「它的里程碑标题」——
 *   命中时报出来的那条就是**用户最先会认出来的那条**。
 *
 * @param {any[]} items 验收条目。
 * @returns {string[]} 原始标题（没归一化，报给用户看的是原文）。
 */
function doneTitles(items) {
    const list = Array.isArray(items) ? items : [];
    const out = [];
    for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        if (isAcceptanceDone(item)) {
            const title = String(item.title ?? '').trim();
            if (title !== '') out.push(title);
        }
        for (const one of (Array.isArray(item.milestones) ? item.milestones : [])) {
            if (one?.checked !== true) continue;
            const title = String(one.title ?? '').trim();
            if (title !== '') out.push(title);
        }
    }
    return out;
}

/**
 * 标注哪些「未完结事项」看起来**后来已经做过了**（★ **只标注**：账本一个字都不动）。
 *
 * @param {any[]} ideas `reduceGoalQueue` 的结果（队列条目）。
 * @param {any[]} [items] 验收条目（`acceptanceState.items`）。
 * @returns {{pending: any[], doneHints: any[]}}
 *   · `pending` —— 没做过的那批（**原样条目**，顺序与入参一致）；
 *   · `doneHints` —— 疑似已做的那批，每条是 `{ ...idea, hint: {reason, matched} }`
 *     （`reason` = `'near-done'` / `'title-match'`；`matched` = 命中的那条标题）。
 */
export function annotateDoneIdeas(ideas, items = []) {
    const list = Array.isArray(ideas) ? ideas : [];
    const titles = doneTitles(items);
    const pending = [];
    const doneHints = [];
    for (const idea of list) {
        const entry = idea && typeof idea === 'object' ? idea : {};
        // ── 信号 A：near 命中的那条验收**已经做完了** ──
        const nearDone = doneNearItem({ near: entry.near }, items);
        if (nearDone !== null) {
            doneHints.push({
                ...entry,
                hint: { reason: 'near-done', matched: String(nearDone.title ?? '') },
            });
            continue;
        }
        // ── 信号 B：原文与「已经做完」的标题互相包含 ──
        const text = normalizeForCompare(entry.text);
        if (text.length >= MIN_MATCH_LENGTH) {
            let matched = '';
            for (const title of titles) {
                const wanted = normalizeForCompare(title);
                if (wanted.length < MIN_MATCH_LENGTH) continue;
                if (text.includes(wanted) || wanted.includes(text)) {
                    matched = title;
                    break;
                }
            }
            if (matched !== '') {
                doneHints.push({
                    ...entry,
                    hint: { reason: 'title-match', matched },
                });
                continue;
            }
        }
        // ── 两个信号都没命中 → 留在「现在逐项裁决」那批里（**原样**，顺序不变）──
        pending.push(idea);
    }
    return { pending, doneHints };
}
