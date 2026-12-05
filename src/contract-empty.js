/**
 * 契约「是不是空的」判断 —— **叶子模块**。
 *
 * ★ 为什么单独一个文件：rules.js 与 ledger.js 互相 import 会成环，
 *   而这个判断两边都要用，所以放叶子模块（不 import 仓内任何文件）。
 *   （Contract 的形状定义在 ledger.js，这里只做「空不空」这一个纯判断。）
 *
 * @module dsh-goal-contract/contract-empty
 */

/** 契约的四段。 */
export const CONTRACT_FIELDS = Object.freeze(['objective', 'allow', 'deny', 'acceptance']);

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
