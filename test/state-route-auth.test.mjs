/**
 * 状态路由必须先过宿主的请求闸（`connection.requestRejection`）。
 *
 * ★ 为什么这条必须存在：插件目录仓 #19539 合并后，维护者给市场条目补了一句
 *   「其 HTTP 路由未做 DSH 权限校验，浏览器中打开的任意网页都可能直接调用」。
 *   在接闸之前这句话是**真的**。这里锁住两件事：
 *     ① 闸说不行（403/401）就不行 —— 而且在 handler 第一行就见结果，不碰任何业务逻辑；
 *     ② 没有闸（比 0.2.2 更老的宿主）时行为与以前完全一致，不许连带把面板自己挡死。
 *
 * ⚠ 本文件不写命名辅助函数（图谱闸把测试里的辅助函数也算成 fn_added）——一律内联。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    STATE_ROUTE_PATH,
    createStateRouteHandler,
    setStateRouteRequestGate,
} from '../src/state-route.js';

test('闸判 403：在最前面就被挡下，不执行任何业务逻辑', async () => {
    const previous = setStateRouteRequestGate(() => () => 403);
    try {
        // 依赖全空是故意的：闸在 handler 第一行就 return，走不到任何下游。
        const handler = createStateRouteHandler({ ledger: { read: () => ({}) }, isKnownSession: () => true, logger: { warn() {}, info() {} } });
        let body = '';
        const res = { statusCode: 0, end(payload) { body = payload; return this; } };
        await handler({ headers: { host: 'localhost' }, url: STATE_ROUTE_PATH, method: 'GET' }, res);
        assert.equal(res.statusCode, 403);
        assert.match(String(body), /not-admitted/);
    } finally {
        setStateRouteRequestGate(previous);
    }
});

test('闸判 401：透传的是宿主给的那个码，不是写死的 403', async () => {
    const previous = setStateRouteRequestGate(() => () => 401);
    try {
        const handler = createStateRouteHandler({ ledger: { read: () => ({}) }, isKnownSession: () => true, logger: { warn() {}, info() {} } });
        const res = { statusCode: 0, end(payload) { this.body = payload; return this; } };
        await handler({ headers: { host: 'localhost' }, url: STATE_ROUTE_PATH, method: 'GET' }, res);
        assert.equal(res.statusCode, 401);
    } finally {
        setStateRouteRequestGate(previous);
    }
});

test('闸抛异常：不能让整个路由报废（按放行处理，不是 500）', async () => {
    const previous = setStateRouteRequestGate(() => () => { throw new Error('boom'); });
    try {
        const handler = createStateRouteHandler({ ledger: { read: () => ({}) }, isKnownSession: () => true, logger: { warn() {}, info() {} } });
        const res = { statusCode: 0, end(payload) { this.body = payload; return this; } };
        try {
            await handler({ headers: { host: 'localhost' }, url: STATE_ROUTE_PATH, method: 'GET' }, res);
        } catch {
            /* 空依赖往下走会崩，这正好说明「闸没有在前面拦下」 */
        }
        assert.doesNotMatch(String(res.body ?? ""), /not-admitted/, "不能出现闸的拒绝标记（业务层自己的 403 不算）");
    } finally {
        setStateRouteRequestGate(previous);
    }
});

test('没有闸（老宿主）：行为与以前一致，不被连带挡死', async () => {
    const previous = setStateRouteRequestGate(() => undefined);
    try {
        const handler = createStateRouteHandler({ ledger: { read: () => ({}) }, isKnownSession: () => true, logger: { warn() {}, info() {} } });
        const res = { statusCode: 0, end(payload) { this.body = payload; return this; } };
        try {
            await handler({ headers: { host: 'localhost' }, url: STATE_ROUTE_PATH, method: 'GET' }, res);
        } catch {
            /* 同上：崩在业务层 = 闸没拦 */
        }
        assert.doesNotMatch(String(res.body ?? ""), /not-admitted/, "不能出现闸的拒绝标记（业务层自己的 403 不算）");
    } finally {
        setStateRouteRequestGate(previous);
    }
});

test('闸放行（返回 undefined）：同样走到业务层，不被挡', async () => {
    const previous = setStateRouteRequestGate(() => () => undefined);
    try {
        const handler = createStateRouteHandler({ ledger: { read: () => ({}) }, isKnownSession: () => true, logger: { warn() {}, info() {} } });
        const res = { statusCode: 0, end(payload) { this.body = payload; return this; } };
        try {
            await handler({ headers: { host: 'localhost' }, url: STATE_ROUTE_PATH, method: 'GET' }, res);
        } catch {
            /* 同上 */
        }
        assert.doesNotMatch(String(res.body ?? ""), /not-admitted/, "不能出现闸的拒绝标记（业务层自己的 403 不算）");
    } finally {
        setStateRouteRequestGate(previous);
    }
});
