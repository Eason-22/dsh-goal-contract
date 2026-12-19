/**
 * 回归：准入闸取 connection 的那一步**不许把整个请求打死**。
 *
 * ★ 真实故障（真机，宿主 webserver 上表现为 HTTP 400 + 空体）：
 *   `src/state-route.js` 里那段闸源体写的是
 *       const connection = tctx?.connection ?? ctx?.get?.('connection');
 *   - `tctx.connection` 在宿主的 cordis 代理上**抛错**：`connection` 是兄弟插件
 *     `dsh-client-connection` 在**它自己的 fiber** 上 provide 的，不在本插件的祖先链里；
 *   - `?.` 兜不住「属性 getter 内部抛错」；
 *   - `??` 让左操作数先求值 —— 左边一抛，右边根本没跑到。
 *   于是闸源体每次请求都炸，宿主把 handler 抛错兜底成 400 + 空体。
 *
 * ★ 这份用例钉住四件事（两条红的 + 两条对照组）：
 *   ① `ctx.get` 抛错 → 请求不许挂掉，拿不到闸就放行（与「没有闸的老宿主」完全一致）；
 *   ② `tctx.connection` 是抛错 getter → **根本不许去碰它**（碰了就是每次请求 400）；
 *   ③ 对照组：`ctx.get` 能拿到 connection 时，闸**必须还拦得住**（不许改成永远放行）；
 *   ④ 对照组：闸自己抛错时按放行处理，不许冒到请求上。
 *
 * ⚠ 本文件不写命名辅助函数（图谱闸把测试里的辅助函数也算成 fn_added）——一律内联。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    STUCK_CONFIG_ROUTE_PATH,
    registerStateRoute,
    setStateRouteRequestGate,
} from '../src/state-route.js';

test('★ ctx.get 抛错：请求不许挂掉（拿不到闸就放行），路由也照常注册', async () => {
    const routes = [];
    const ctx = {
        inject: (_deps, callback) => callback({
            webServer: { register: (route) => { routes.push(route); return () => {}; } },
            effect: () => {},
        }),
        // 宿主的 get 可能自己抛（代理还没就绪 / 服务被卸载）——请求期绝不能被它带崩。
        get() { throw new Error('ctx.get boom'); },
    };

    let registered;
    let registerThrew = null;
    try {
        registered = registerStateRoute(ctx, {
            ledger: { read: () => ({}) },
            isKnownSession: () => true,
            logger: { warn() {}, info() {} },
        });
    } catch (error) {
        registerThrew = error;
    }

    try {
        assert.equal(registerThrew, null, `注册阶段不许抛：${registerThrew?.message ?? ''}`);
        assert.equal(registered, true, '注册必须成功');
        assert.equal(routes.length, 1, 'register 必须被调用（路由照常挂上）');

        const res = { statusCode: 0, body: '', end(payload) { this.body = payload; return this; } };
        let requestThrew = null;
        try {
            await routes[0].handler({
                method: 'GET',
                url: STUCK_CONFIG_ROUTE_PATH,
                // 跨源头是故意的：闸放行后由同源校验自己拒（403 cross-origin），
                // 于是「闸没拦（not-admitted）」与「业务层拒（cross-origin）」能分开看。
                headers: { host: 'localhost', origin: 'http://evil.example' },
            }, res);
        } catch (error) {
            requestThrew = error;
        }
        assert.equal(
            requestThrew,
            null,
            `请求期不许抛（真宿主会把它兜成 400 + 空体）：${requestThrew?.message ?? ''}`,
        );
        assert.doesNotMatch(
            String(res.body),
            /not-admitted/,
            '拿不到闸 = 放行，不许出现闸的拒绝标记',
        );
    } finally {
        setStateRouteRequestGate(() => undefined);
    }
});

test('★ tctx.connection 是抛错 getter：闸源体根本不许去碰它', async () => {
    const routes = [];
    let touched = 0;
    const tctx = {
        webServer: { register: (route) => { routes.push(route); return () => {}; } },
        effect: () => {},
    };
    // 宿主 cordis 代理上的真实形状：取一个没 inject 的属性就抛。
    Object.defineProperty(tctx, 'connection', {
        get() {
            touched += 1;
            throw new Error('cannot get property "connection" without inject');
        },
    });
    const ctx = {
        inject: (_deps, callback) => callback(tctx),
        get: () => undefined,
    };

    let registered;
    let registerThrew = null;
    try {
        registered = registerStateRoute(ctx, {
            ledger: { read: () => ({}) },
            isKnownSession: () => true,
            logger: { warn() {}, info() {} },
        });
    } catch (error) {
        registerThrew = error;
    }

    try {
        assert.equal(registerThrew, null, `注册阶段不许抛：${registerThrew?.message ?? ''}`);
        assert.equal(registered, true, '注册必须成功');
        assert.equal(routes.length, 1, 'register 必须被调用（路由照常挂上）');

        const res = { statusCode: 0, body: '', end(payload) { this.body = payload; return this; } };
        let requestThrew = null;
        try {
            await routes[0].handler({
                method: 'GET',
                url: STUCK_CONFIG_ROUTE_PATH,
                headers: { host: 'localhost', origin: 'http://evil.example' },
            }, res);
        } catch (error) {
            requestThrew = error;
        }
        assert.equal(
            requestThrew,
            null,
            `请求期不许抛（碰了 tctx.connection 就是每次请求 400 空体）：${requestThrew?.message ?? ''}`,
        );
        assert.equal(touched, 0, '闸源体不许读 tctx.connection（那个 getter 一读就抛）');
        assert.doesNotMatch(
            String(res.body),
            /not-admitted/,
            '拿不到闸 = 放行，不许出现闸的拒绝标记',
        );
    } finally {
        setStateRouteRequestGate(() => undefined);
    }
});

test('★ 对照组：ctx.get 能拿到 connection 时，闸必须还拦得住（不许改成永远放行）', async () => {
    const routes = [];
    const ctx = {
        inject: (_deps, callback) => callback({
            webServer: { register: (route) => { routes.push(route); return () => {}; } },
            effect: () => {},
        }),
        get: (name) => (name === 'connection' ? { requestRejection: () => 403 } : undefined),
    };

    try {
        registerStateRoute(ctx, {
            ledger: { read: () => ({}) },
            isKnownSession: () => true,
            logger: { warn() {}, info() {} },
        });
        assert.equal(routes.length, 1, 'register 必须被调用');

        const res = { statusCode: 0, body: '', end(payload) { this.body = payload; return this; } };
        await routes[0].handler({
            method: 'GET',
            url: STUCK_CONFIG_ROUTE_PATH,
            headers: { host: 'localhost', origin: 'http://evil.example' },
        }, res);

        assert.equal(res.statusCode, 403, '闸说不行就不行');
        assert.match(String(res.body), /not-admitted/, '必须是闸的拒绝标记（不是业务层的 cross-origin）');
    } finally {
        setStateRouteRequestGate(() => undefined);
    }
});

test('★ 对照组：闸自己抛错时按放行处理，不许冒到请求上', async () => {
    const routes = [];
    const ctx = {
        inject: (_deps, callback) => callback({
            webServer: { register: (route) => { routes.push(route); return () => {}; } },
            effect: () => {},
        }),
        get: (name) => (
            name === 'connection'
                ? { requestRejection: () => { throw new Error('gate boom'); } }
                : undefined
        ),
    };

    try {
        registerStateRoute(ctx, {
            ledger: { read: () => ({}) },
            isKnownSession: () => true,
            logger: { warn() {}, info() {} },
        });
        assert.equal(routes.length, 1, 'register 必须被调用');

        const res = { statusCode: 0, body: '', end(payload) { this.body = payload; return this; } };
        let requestThrew = null;
        try {
            await routes[0].handler({
                method: 'GET',
                url: STUCK_CONFIG_ROUTE_PATH,
                headers: { host: 'localhost', origin: 'http://evil.example' },
            }, res);
        } catch (error) {
            requestThrew = error;
        }
        assert.equal(
            requestThrew,
            null,
            `闸抛错不许冒到请求上：${requestThrew?.message ?? ''}`,
        );
        assert.doesNotMatch(
            String(res.body),
            /not-admitted/,
            '闸自己坏了 = 放行，不许出现闸的拒绝标记',
        );
    } finally {
        setStateRouteRequestGate(() => undefined);
    }
});
