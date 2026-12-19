/**
 * 暂停原生目标（disarm）—— 空转/等你拍板的**停等动作**（2026-12-19 v4）。
 *
 * ★ v4 合流后本文件只剩这一件事：
 *   · 空转不再停轮、不再发提示、不再有节奏档/「提示→升级→停止」策略；
 *   · 「等你拍板」仍要暂停原生目标（否则会话会一轮轮空跑），但不再注入那句暂停提示。
 *   旧的节奏档 / 提示升级停止策略 / 开关与节奏文件读写 / 暂停提示文案与读取，已全部删除。
 *   判定在 `src/idle-v2.js`，运行层在 `src/detect-runtime.js`。
 */

/**
 * 暂停（disarm）原生目标 —— 照抄同类插件里已验证的 `disarmGoal` 写法：
 *   · 服务从注入拿（宿主服务目录里叫 `goals`），没装/没有 disarm 方法 → 不算数；
 *   · 调用要 try/catch，并且**返回值可能是 Promise**（老版本同步返回、新版本异步）；
 *   · 任何失败都只记一条 debug，绝不抛给调用方（这一层挂在回合收尾，抛错会毁掉整轮）。
 *
 * ★ 为什么不是 `pause`：宿主 goals 服务暴露的是 `disarm(agent)`；
 *   disarm 表示「这一轮跑完就不再往下续」，正是「暂停目标等你」的语义。
 *
 * @param {{goals?: any, agent?: any, logger?: any}} input
 * @returns {Promise<{disarmed: boolean, reason: string, error?: string}>}  永不抛错
 */
export async function disarmNativeGoal({ goals, agent, logger = console } = {}) {
    if (!goals || typeof goals.disarm !== 'function') {
        return { disarmed: false, reason: 'disarm-unavailable' };
    }
    try {
        const outcome = goals.disarm(agent);
        if (outcome && typeof outcome.then === 'function') await outcome;
        return { disarmed: true, reason: 'disarmed' };
    } catch (error) {
        logger?.debug?.(`[dsh-goal-contract] 暂停原生目标失败: ${error?.message ?? error}`);
        return { disarmed: false, reason: 'disarm-failed', error: String(error?.message ?? error) };
    }
}
