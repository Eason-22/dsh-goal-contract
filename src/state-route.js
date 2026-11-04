/**
 * 「目标」选项卡的**服务端只读状态路由**。
 *
 * 面板（客户端）要看当前会话的目标契约与变更台账，就得有一条从浏览器回到
 * 宿主的只读通道。本文件就是那条通道：
 *
 *   GET /_dsh/goal-board/state?sessionId=<会话 id>
 *   → 200 { ok, sessionId, contract, revision, entries }
 *
 * 三条硬规矩：
 *
 * 1. **只读**：这条路由只 GET、只读账本，**没有**任何写操作 —— 契约只能由
 *    模型侧的 goal_declare / goal_amend 改，用户点按钮不会改契约。
 * 2. **只认请求方自己的会话**：请求里必须带**显式的** sessionId，而且它必须是
 *    宿主认识的会话，否则一律 403。
 *    ★ 以前这里是「sessionId == 当前会话」，而「当前会话」是个**全局可变**的字段
 *      （最近一次跑工具的会话）——别的会话一跑工具它就被覆盖 → 面板可能拿到
 *      别人的数据，响应里的 sessionId 却是请求方自己的（真机实测的跨会话串数据）。
 *      现在没有全局「当前会话」这道门：身份由请求里的 sessionId 自带，
 *      宿主只负责确认「这个会话我认识」+「回的数据确实是这个会话的」。
 * 3. **不泄漏**：拒绝时不回任何契约内容，只回一个错误码；回之前还会核对
 *    返回的每一条都属于请求的这个会话（账本被写串时当场挡住）。
 *
 * 注册方式照抄工作区里已装的插件（dsh-goal-local 的 lib/routes.js）：
 * `ctx.inject(['webServer'], …)` → `webServer.register({ kind, path, handler })`，
 * handler 自己按 `url.pathname` 分派。
 *
 * @module dsh-goal-board/state-route
 */

/** 路由前缀（webServer 注册用）。 */
export const STATE_ROUTE_PREFIX = '/_dsh/goal-board';

/** 状态路由的完整路径。 */
export const STATE_ROUTE_PATH = '/_dsh/goal-board/state';

/**
 * 从请求里解析要查的会话 id（**只认查询参数里显式带来的那个**）。
 *
 * ★ 为什么不再回退到「当前会话」：
 *   「当前会话」以前是一个**全局可变**的字段（= 最近一次跑工具的那个会话）——
 *   别的会话一跑工具它就被覆盖 → 面板可能拿到**别人的**数据，而响应里的 sessionId
 *   却是请求方自己的（真机实测：本会话 id 查回来的却是另一个会话的目标契约）。
 *   现在：**没有显式 sessionId = 没有身份 = 不给数据**（403）。
 *
 * @param {URL|{searchParams?: {get: (k: string) => string|null}}} url
 * @returns {string} 会话 id（空串 = 请求里没带）。
 */
export function resolveRouteSessionId(url) {
    const fromQuery = typeof url?.searchParams?.get === 'function'
        ? url.searchParams.get('sessionId')
        : null;
    return typeof fromQuery === 'string' ? fromQuery.trim() : '';
}

/**
 * 组装状态响应体。
 *
 * @param {{sessionId: string, contract: object|null, revision: number, entries: any[]}} input
 * @returns {{ok: true, sessionId: string, contract: object|null, revision: number, entries: any[]}}
 */
export function buildStatePayload({ sessionId, contract, revision, entries } = {}) {
    return {
        ok: true,
        sessionId: typeof sessionId === 'string' ? sessionId : '',
        contract: contract ?? null,
        revision: Number.isFinite(Number(revision)) ? Number(revision) : 0,
        entries: Array.isArray(entries) ? entries : [],
    };
}

/**
 * 建一个只读状态路由的 handler（纯逻辑，容易单测）。
 *
 * @param {{ledger: any, isKnownSession?: (sessionId: string) => boolean, logger?: any}} deps
 * @returns {(req: any, res: any) => Promise<any>}
 */
export function createStateRouteHandler({ ledger, isKnownSession, logger = console } = {}) {
    if (!ledger || typeof ledger.read !== 'function') {
        throw new Error('状态路由需要一个账本（ledger）');
    }
    return async (req, res) => {
        const host = req?.headers?.host || 'localhost';
        let url;
        try {
            url = new URL(req?.url ?? '/', `http://${host}`);
        } catch {
            res.statusCode = 400;
            return res.end(JSON.stringify({ ok: false, error: 'bad-request' }));
        }
        const pathname = url.pathname.replace(/\/+$/, '') || '/';
        if (pathname !== STATE_ROUTE_PATH) {
            res.statusCode = 404;
            return res.end(JSON.stringify({ ok: false, error: 'not-found' }));
        }
        const method = String(req?.method ?? 'GET').toUpperCase();
        if (method !== 'GET') {
            res.statusCode = 405;
            return res.end(JSON.stringify({ ok: false, error: 'method-not-allowed' }));
        }

        // ★ 只认请求里**显式带来**的 sessionId：没有身份 = 不给数据。
        const wanted = resolveRouteSessionId(url);
        if (wanted === '') {
            logger?.debug?.('[dsh-goal-board] 状态路由拒绝：请求里没有 sessionId');
            res.statusCode = 403;
            return res.end(JSON.stringify({ ok: false, error: 'session-id-required' }));
        }
        // 宿主不认识这个会话 → 不给数据（也不回任何契约内容）。
        if (typeof isKnownSession === 'function' && !isKnownSession(wanted)) {
            logger?.debug?.(`[dsh-goal-board] 状态路由拒绝：宿主没见过的会话 ${wanted}`);
            res.statusCode = 403;
            return res.end(JSON.stringify({
                ok: false,
                error: 'session-not-current',
                sessionId: wanted,
            }));
        }

        try {
            const contract = await ledger.read(wanted);
            const entries = await ledger.history(wanted);
            const revision = await ledger.currentRevision(wanted);
            // ★ 同源校验：返回的每一条都必须属于请求的这个会话。
            //   账本被写串时（并发写的中间态、文件被改坏），这里当场挡住，
            //   **不回任何契约内容** —— 宁可 403，也不能把别的会话的目标送出去。
            const foreign = entries.filter((entry) => {
                const owner = typeof entry?.goalId === 'string' ? entry.goalId.trim() : '';
                return owner !== '' && owner !== wanted;
            });
            if (foreign.length > 0) {
                logger?.warn?.(
                    `[dsh-goal-board] 状态路由拒绝：账本里混进了别的会话的条目（${foreign.length} 条），`
                    + '已按串数据处理（不返回任何契约内容）',
                );
                res.statusCode = 403;
                return res.end(JSON.stringify({
                    ok: false,
                    error: 'ledger-mismatch',
                    sessionId: wanted,
                }));
            }
            res.statusCode = 200;
            return res.end(JSON.stringify(buildStatePayload({
                sessionId: wanted,
                contract,
                revision,
                entries,
            })));
        } catch (error) {
            logger?.warn?.(`[dsh-goal-board] 状态路由读取账本失败: ${error?.message ?? error}`);
            res.statusCode = 500;
            return res.end(JSON.stringify({ ok: false, error: 'ledger-unavailable' }));
        }
    };
}

/**
 * 把状态路由挂到宿主的 webServer 上。
 *
 * ★ 必须**等 webServer 就绪再注册**（`ctx.inject(['webServer'], …)`）：
 *   插件挂载那一刻 webServer 往往还没起来。早期版本在 `apply` 里**同步**取
 *   `serviceOf(ctx, 'webServer')`，取不到就 warn 并放弃 → 路由**从未注册**，
 *   面板去取状态时拿到 404（实测：`GET /_dsh/goal-board/state` → status 404、
 *   content-type 空、body 空 —— 「目标」页签读不到数据）。
 *   改成 inject 之后：webServer 什么时候就绪，路由就什么时候挂上；
 *   一直没就绪（无头模式）也只是**不挂这条路由**，插件的其它能力照常工作。
 *
 * 注入回调体整体包 try/catch：注入回调一旦抛穿，会把宿主那一整个 fiber 拖垮
 * （真机实测症状：fiberPhase=failed、工具没进工具表）。失败只写诊断 + 一行 warn。
 *
 * @param {any} ctx 宿主上下文。
 * @param {{ledger: any, isKnownSession?: (sessionId: string) => boolean, logger?: any}} deps
 * @returns {boolean} 是否**排上了**注册（真正挂上与否取决于 webServer 何时就绪）。
 */
export function registerStateRoute(ctx, { ledger, isKnownSession, logger = console } = {}) {
    const handler = createStateRouteHandler({ ledger, isKnownSession, logger });
    const inject = ctx?.inject;
    if (typeof inject !== 'function') {
        logger?.warn?.('[dsh-goal-board] 宿主上下文没有 inject，目标状态路由未排上（面板会提示不可用）');
        return false;
    }
    try {
        inject.call(ctx, ['webServer'], (tctx) => {
            try {
                const server = tctx?.webServer;
                if (!server || typeof server.register !== 'function') {
                    logger?.warn?.('[dsh-goal-board] 宿主没有 webServer，目标状态路由未挂上（面板会提示不可用）');
                    return;
                }
                const unregister = server.register({
                    kind: 'prefix',
                    path: STATE_ROUTE_PREFIX,
                    handler,
                });
                if (typeof unregister === 'function' && typeof tctx?.effect === 'function') {
                    tctx.effect(() => () => {
                        try { unregister(); } catch { /* 注销失败不影响卸载 */ }
                    }, 'dsh-goal-board: state route');
                }
                logger?.info?.('[dsh-goal-board] 目标状态路由已挂上（webServer 就绪）');
            } catch (error) {
                logger?.warn?.(`[dsh-goal-board] 目标状态路由注册失败: ${error?.message ?? error}`);
            }
        });
        return true;
    } catch (error) {
        logger?.warn?.(`[dsh-goal-board] 目标状态路由排注册失败: ${error?.message ?? error}`);
        return false;
    }
}
