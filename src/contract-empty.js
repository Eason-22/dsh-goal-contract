/**
 * 契约「是不是空的」判断 —— **叶子模块**。
 *
 * ★ 为什么单独一个文件：rules.js 与 ledger.js 互相 import 会成环，
 *   而这个判断两边都要用，所以放叶子模块（不 import 仓内任何文件）。
 *   （Contract 的形状定义在 ledger.js，这里只做「空不空」这一个纯判断。）
 *
 * @module dsh-goal-contract/contract-empty
 */

/**
 * 契约的段（**工具层参数映射 + 空契约判定**用）。
 *
 * ★ v5（0.5.0）为什么要两个验收键：
 *   `acceptance` = 0.4.0 的段名（顶层验收条目 + 其下里程碑）；
 *   `milestones` = 0.5.0 的段名（顶层里程碑 + 其下验收条目）。
 *   两个都留着 ⇒ 工具层按 CONTRACT_FIELDS 取参数时，新旧两种写法都认；
 *   契约的**真相只有一份**（`milestones[]`），`acceptance` 是派生出来的兼容投影
 *   （见 rules.js 的 `legacyAcceptanceOf`）。
 */
export const CONTRACT_FIELDS = Object.freeze(['objective', 'allow', 'deny', 'acceptance', 'milestones']);

/**
 * 契约**比较**用的段（只列一次验收段 —— 验收段按「规范形状」比，不按字段名比）。
 *
 * ★ 为什么不能直接拿 CONTRACT_FIELDS 比：`acceptance` 与 `milestones` 是同一份东西的
 *   两种投影，一起比会把「形状不同」误判成「验收变了」（空修订闸会误报）。
 */
export const CONTRACT_COMPARE_FIELDS = Object.freeze(['objective', 'allow', 'deny', 'acceptance']);

/**
 * 契约是否「什么内容都没有」。
 * @param {Contract|null} contract
 * @returns {boolean}
 */
export function contractIsEmpty(contract) {
    if (!contract) return true;
    if (String(contract.objective ?? '').trim() !== '') return false;
    return CONTRACT_FIELDS
        .filter((field) => field !== 'objective')
        .every((field) => (contract[field]?.length ?? 0) === 0);
}
