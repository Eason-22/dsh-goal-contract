/**
 * 未完结事项的**自动核对**：有证据就跑一遍，过了算完成，过不了归「待核对」。
 *
 * ── 为什么要有它（用户 2026-12-03 定的口径）──────────────────────────────────
 *   病灶：活干完了却没记一笔 → 系统仍当成「还没做完」→ 空转判定以为还有活可做，
 *   于是一轮轮空跑；人看到的进度条也停在原地。
 *
 *   用户原话的意思：既然勾里程碑**本来就要跑证据命令**（跑不过会被拒），
 *   那"自动勾会不会勾错"这个问题根本不存在 —— 证据闸已经把它挡住。
 *   真正只剩两种情况：**证据不足**、**判据改了口径但记录没跟上**。
 *
 * ── 三条硬口径 ──────────────────────────────────────────────────────────────
 *   ① **过 = 全部证据都过**（一条失败就不算过，绝不"部分通过就勾"）。
 *   ② **判不了就不判**：取不到执行器 / 抛错 / 超时 / 环境失败 → 一律归「待核对」，
 *      既不假装完成，也不当成「还有活」（后者正是空转的来源）。
 *   ③ **纯函数**：执行器由调用方注入（宿主那份 `runEvidenceCommand`），
 *      本模块自己**不跑任何命令、不碰盘** —— 这样才测得住、也才敢开。
 */

/** 「这条为什么不自动勾」的原因码（会原样进提示，便于排查）。 */
export const AUTO_CHECK_REASONS = Object.freeze({
    noEvidence: 'no-evidence',
    failed: 'evidence-failed',
    envFailed: 'env-failed',
    timedOut: 'timed-out',
    noRunner: 'no-runner',
    error: 'runner-error',
});

/**
 * 一条证据是否可执行（有命令 / 有文件路径之一）。
 *
 * @param {any} item 证据项。
 * @returns {boolean}
 */
export function isRunnableEvidence(item) {
    if (!item || typeof item !== 'object') return false;
    const command = typeof item.command === 'string' ? item.command.trim() : '';
    const path = typeof item.path === 'string' ? item.path.trim() : '';
    return command !== '' || path !== '';
}

/**
 * 把契约拍平成「未完成的里程碑」清单（带上它们的证据）。
 *
 * ★ 只收 `done !== true` 的；已完成的不重复跑（省时间，也避免重复记账）。
 *
 * @param {any} contract 账本里的契约。
 * @returns {{index: number, milestoneIndex: number, id: string, title: string, evidence: any[]}[]}
 */
/**
 * 把账本里的 evidence **统一成数组**。
 *
 * ★ 真机踩到的坑（2026-12-03）：契约里 `milestones[].evidence` 存的是**一条命令原文（字符串）**，
 *   不是数组 —— 我原来只认数组，于是「写了证据」的里程碑全被判成「没写证据」，
 *   15 条未完成全进「待核对」，自动勾永远不可能触发（真机流水：待核对 0→14、通过 0）。
 *   这里两种形态都认：字符串包成一条命令证据；空串/纯空白 = 没证据。
 *
 * @param {unknown} raw 账本里的 evidence 值。
 * @returns {Array<{kind: string, command?: string}>} 归一化后的证据清单。
 */
export function normalizeEvidence(raw) {
    if (typeof raw === 'string') {
        const text = raw.trim();
        return text === '' ? [] : [{ kind: 'command', command: text }];
    }
    if (Array.isArray(raw)) {
        return raw.filter((item) => item && typeof item === 'object');
    }
    return [];
}

export function collectOpenMilestones(contract) {
    const acceptance = Array.isArray(contract?.acceptance) ? contract.acceptance : [];
    const out = [];
    acceptance.forEach((item, index) => {
        const milestones = Array.isArray(item?.milestones) ? item.milestones : [];
        milestones.forEach((milestone, milestoneIndex) => {
            if (!milestone || typeof milestone !== 'object') return;
            if (milestone.done === true) return;
            out.push({
                index: index + 1,
                milestoneIndex,
                id: typeof milestone.id === 'string' ? milestone.id : '',
                title: typeof milestone.title === 'string' ? milestone.title : '',
                evidence: normalizeEvidence(milestone.evidence),
            });
        });
    });
    return out;
}

/**
 * 这条里程碑能不能自动核对（有没有可执行的证据）。
 *
 * @param {{evidence?: any[]}} milestone
 * @returns {boolean}
 */
export function isAutoCheckable(milestone) {
    const evidence = Array.isArray(milestone?.evidence) ? milestone.evidence : [];
    return evidence.some((item) => isRunnableEvidence(item));
}

/**
 * 跑一遍自动核对。
 *
 * @param {object} input
 * @param {{index:number, milestoneIndex:number, id:string, title:string, evidence:any[]}[]} input.milestones
 *   要核对的里程碑（通常来自 {@link collectOpenMilestones}）。
 * @param {(command: string, cwd?: string) => Promise<{exitCode?: number, failureKind?: string, envFailed?: boolean, timedOut?: boolean, output?: string}>} [input.runCommand]
 *   注入的证据执行器（宿主那份 runEvidenceCommand）。**不给 → 全部归待核对**。
 * @param {string} [input.cwd] 命令工作目录。
 * @param {{warn?: Function}} [input.logger] 日志出口。
 * @returns {Promise<{passed: object[], pending: object[]}>} 两个清单，各自带原因。
 */
export async function runAutoCheck({ milestones = [], runCommand = null, cwd = '', logger = null } = {}) {
    const list = Array.isArray(milestones) ? milestones : [];
    const passed = [];
    const pending = [];
    const runner = typeof runCommand === 'function' ? runCommand : null;
    for (const milestone of list) {
        if (!isAutoCheckable(milestone)) {
            // ★ 没写证据 ≠ 做完了：归「待核对」，不当成「还有活」（那就又转回去了）。
            pending.push({ ...milestone, reason: AUTO_CHECK_REASONS.noEvidence });
            continue;
        }
        if (!runner) {
            pending.push({ ...milestone, reason: AUTO_CHECK_REASONS.noRunner });
            continue;
        }
        const evidence = milestone.evidence.filter((item) => isRunnableEvidence(item));
        let failure = null;
        for (const item of evidence) {
            if (typeof item.command !== 'string' || item.command.trim() === '') {
                // file 类证据没有命令可跑：不在本模块跑（由宿主那条已有的 file 校验负责）。
                continue;
            }
            let run = null;
            try {
                run = await runner(item.command, cwd);
            } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                failure = { reason: AUTO_CHECK_REASONS.error, detail: String(error?.message ?? error), command: item.command };
                break;
            }
            const envFailed = run?.envFailed === true || run?.failureKind === 'env';
            const timedOut = run?.timedOut === true || run?.failureKind === 'timeout';
            const exitCode = Number(run?.exitCode);
            if (envFailed || timedOut) {
                // ★ 环境失败 / 超时**不算证据失败**（跟验收员那条老口径一致）：
                //   命令根本没跑起来，说明不了「做没做完」。
                failure = { reason: timedOut ? AUTO_CHECK_REASONS.timedOut : AUTO_CHECK_REASONS.envFailed, command: item.command };
                break;
            }
            if (!Number.isFinite(exitCode) || exitCode !== 0) {
                failure = { reason: AUTO_CHECK_REASONS.failed, exitCode: Number.isFinite(exitCode) ? exitCode : null, command: item.command };
                break;
            }
        }
        if (failure) {
            logger?.warn?.(`[自动核对] 「${milestone.title}」没过：${failure.reason}${failure.command ? `（${failure.command}）` : ''}`);
            pending.push({ ...milestone, ...failure });
        } else {
            passed.push(milestone);
        }
    }
    return { passed, pending };
}

/**
 * 把自动核对的结果说成一段给模型看的话（**不改写别人文案，只陈述事实**）。
 *
 * ★ 一条都不写时返回空串（调用方据此跳过注入，不刷屏）。
 *
 * @param {{passed?: object[], pending?: object[]}} result
 * @returns {string}
 */
export function formatAutoCheckNotice(result = {}) {
    const passed = Array.isArray(result?.passed) ? result.passed : [];
    const pending = Array.isArray(result?.pending) ? result.pending : [];
    if (passed.length === 0 && pending.length === 0) return '';
    const lines = [];
    if (passed.length > 0) {
        lines.push(`【自动核对】${passed.length} 条里程碑的证据命令全过，已自动记为完成（不用你手点）：`);
        for (const item of passed) lines.push(`· ${item.title}`);
    }
    if (pending.length > 0) {
        lines.push(`【待核对】${pending.length} 条里程碑**判不了**（不算"还有活"、也不算"做完"）：`);
        for (const item of pending) {
            const why = item.reason === AUTO_CHECK_REASONS.noEvidence ? '没写证据命令'
                : item.reason === AUTO_CHECK_REASONS.failed ? `证据命令没过（退出码 ${item.exitCode === null ? '未知' : item.exitCode}）`
                    : item.reason === AUTO_CHECK_REASONS.timedOut ? '证据命令超时'
                        : item.reason === AUTO_CHECK_REASONS.envFailed ? '证据命令没能跑起来（环境问题）'
                            : item.reason === AUTO_CHECK_REASONS.noRunner ? '这边没有可用的执行器'
                                : '执行时出错了';
            lines.push(`· ${item.title} —— ${why}`);
        }
    }
    return lines.join('\n');
}

/**
 * 把自动核对的结果**并进**「里程碑清单」，供空转判定使用。
 *
 * ★ 这一步就是「第二处改动」的落地：判定看到的清单里，
 *   - 自动核对**通过**的 → `done: true`（它确实做完了，只是没人勾）；
 *   - 自动核对**判不了**的 → `needsHuman: true`（"待核对"，不算"还有活可做"）；
 *   - 其余原样。
 *
 * ★ 为什么不是"把账本也改了"：改账本要走工具层的勾选入口（那是另一条链路）。
 *   这一层只负责**让判定看见真相**——否则空转判定会继续把"已经做完但没记"
 *   的条目算成"还有活"，那正是用户说的那个 bug。
 *
 * @param {Array<{title?: string, done?: boolean, needsHuman?: boolean}>} milestones 原始里程碑清单。
 * @param {{passed?: Array<{title?: string}>, pending?: Array<{title?: string}>}} autoCheck 自动核对结果。
 * @returns {Array<{title: string, done: boolean, needsHuman: boolean, autoCheck?: string}>} 合并后的清单（不改入参）。
 */
export function applyAutoCheckToMilestones(milestones, autoCheck = {}) {
    const list = Array.isArray(milestones) ? milestones : [];
    const passedTitles = new Set(
        (Array.isArray(autoCheck?.passed) ? autoCheck.passed : [])
            .map((one) => String(one?.title ?? '')),
    );
    const pendingByTitle = new Map(
        (Array.isArray(autoCheck?.pending) ? autoCheck.pending : [])
            .map((one) => [String(one?.title ?? ''), String(one?.reason ?? '')]),
    );
    return list.map((one) => {
        const title = String(one?.title ?? '');
        const next = {
            title,
            done: one?.done === true,
            needsHuman: one?.needsHuman === true,
        };
        // ★ 已完成的不用再判（自动核对结果不许把已勾的改回未勾）。
        if (next.done) return next;
        if (passedTitles.has(title)) {
            return { ...next, done: true, autoCheck: 'passed' };
        }
        if (pendingByTitle.has(title)) {
            // ★ 待核对：**不算"还有活可做"**（否则空转又回来了），也不假装完成。
            return { ...next, needsHuman: true, autoCheck: pendingByTitle.get(title) };
        }
        return next;
    });
}
