# 准入闸的一行代码，如何让整个面板 400（2026-11-29）

## 症状

接入 `requestRejection` 准入闸后，真宿主上 `/api/dsh-goal-contract/*` 全部返回 **HTTP 400 + 空体**，
面板提示「没读到目标状态」。而回退到不带闸的版本立刻恢复正常（200/403 带 JSON）。
同期 `dsh-market` 一直 200，宿主本身没问题。

**复现 2 次，回退 2 次恢复，因果明确。**

## 走过的弯路（都错了）

| 假设 | 为什么错 |
|---|---|
| 路由没注册上 | 宿主对**未注册**路径回 **404**，不是 400 |
| `ctx.inject` 回调没执行 | 回调确实执行了；注册也成功了 |
| TDZ（`let` 未初始化） | `let` 在模块顶层 1092 行，调用在 3322 行，模块求值时早已初始化 |
| 诊断脚本把文件写坏了 | 第二次复现时完全没写脚本，纯 `git checkout` + commit |

**隔离测试之所以复现不出**：假 ctx 是普通对象（无代理陷阱），`tctx.connection` 就是 `undefined`，
`?.` 正常短路；而另一个测试直接用 `setStateRouteRequestGate(() => () => 403)` 完全绕开 connection 查找。
⇒ 那一行被零个测试执行过，1821 个测试全绿也漏掉它。

## 真正的根因

```js
// ❌ 错
const connection = tctx?.connection ?? ctx?.get?.('connection');
```

`connection` 由兄弟插件 `dsh-client-connection` 在它自己的 fiber 上 provide，
不在本插件的 fiber 祖先链里。cordis 的上下文是 Proxy，访问未声明的注入会直接抛错：

```
cannot get property "connection" without inject
```

两个 JS 语义细节让这个错误更难发现：

1. `?.` 只防 base 为 null/undefined，防不住属性 getter 内部抛错
2. `??` 会让左操作数先求值 —— 左边一抛，右边 `ctx?.get?.(...)` 根本没机会执行

抛错发生在 handler 里（请求期），宿主 webserver 把它兜底成：

```js
// dsh-host-webserver
res.writeHead(400); res.end();   // handler reject → 400 空体
// 未命中路由才是 404
```

## 正确写法

```js
// ✅ 对：只用 ctx.get（dshmarket/src/index.ts:205 的官方写法），且外层必须 try/catch
setStateRouteRequestGate(() => {
    try {
        const connection = ctx?.get?.('connection');
        const gate = connection?.requestRejection;
        if (typeof gate !== 'function') return undefined;
        return (request) => {
            try {
                const code = gate.call(connection, request);
                return typeof code === 'number' ? code : undefined;
            } catch { return undefined; }
        };
    } catch {
        return undefined;   // 拿不到闸就放行，与无闸版行为一致
    }
});
```

## 闸生效后的预期行为（别误判成「坏了」）

`requestRejection` 的判定链（`@deepseek-ai/dsh-client-connection/lib/index.js:742`）：

```js
admit(request) {
    if (!this.isTrusted(request)) return { rejection: 403 };       // Host/Origin 围栏
    if (this.browserAuth.isAuthenticated(request, secure)) return { peer: this.browserPeer };  // 浏览器 cookie
    const id = this.browserAuth.authenticateApi(request, secure);  // API token
    return record === void 0 ? { rejection: 401 } : { peer: record.peer };
}
```

所以：
- 浏览器请求（带 cookie）→ 通过
- curl 裸调（无 cookie 无 token）→ **401 `{"ok":false,"error":"not-admitted"}`** ← 这是正常的
- 跨站请求（Host/Origin 不对）→ 403

**验证时不要拿 curl 裸调当判据** —— 它必然 401，与「面板是否正常」无关。

## 防复发

`test/state-route-gate-ctx.test.mjs`（新增，4 条）：
- `ctx` 的 `get` 抛错 → 不许抛、register 仍被调用
- `tctx` 上定义 throwing getter 的 `connection` → 不许碰它、不许抛
- 对照组：闸仍拦得住（403 `not-admitted`）、闸抛错按放行

这 4 条在修复前是红的（红在 `state-route.js:3323:70` 与 `:3323:44`），修复后全绿。

## 一句话教训

> cordis 上下文是 Proxy：访问「没在你 inject 里声明」的服务会抛错，`?.` 和 `??` 都兜不住。
> 取服务只用 `ctx.get(name)`，且在请求期代码里必须再包一层 try/catch —— 一个未捕获的异常等于整个面板 400。
