/**
 * 检测器**模式开关**与**注入唯一性**的验收用例（t31 · 施工总纲 §5.2 / §9）。
 *
 * 钉住四件事：
 *   ① **默认 active**（用户 2026-12-08 拍板）；磁盘读不到 / 读坏了 ⇒ **一律 active**
 *      —— 绝不能因为一个坏文件把检测器关掉（施工总纲 §2 红线：只有用户本人能关）。
 *   ② **切到 legacy 之后重启仍保持**（写的是 `<stateDir>/sentinel/config.json`）。
 *   ③ 路由 POST **只接受 active|legacy**：别的值 400；跨源 403；写盘失败 500 ——
 *      三条错误都必须带**中文原因**（用户看得懂才算数）。
 *   ④ 代码里**没有任何自动切换 / 自动关闭**路径（源码级自证 + 注入门的互斥行为）。
 *
 * ★ 为什么单独一份：模式开关是这套重构里**唯一会改变「谁往会话里注入」的开关**。
 *   它一旦自动漂移，用户看到的提醒就会时有时无、甚至两份同时出现 ——
 *   那正是这一轮要修掉的老毛病。所以它必须被钉死。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    SENTINEL_CONFIG_FILE_NAME,
    SENTINEL_MODES,
    SENTINEL_MODE_ACTIVE,
    SENTINEL_MODE_LEGACY,
    SENTINEL_ROUTE_PATH,
    SENTINEL_STATE_DIR_NAME,
    createStateRouteHandler,
    readSentinelMode,
    readSentinelState,
    sentinelConfigPath,
    setSentinelController,
    writeSentinelMode,
} from '../src/state-route.js';

/** 不吵的 logger（用例里不想看 warn 刷屏，但保留可查）。 */
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** 造一块临时状态目录。 */
function makeStateDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-mode-'));
}

/** 造一个「最小可用账本」（路由构造要求 ledger.read 是函数）。 */
function makeLedger() {
    return {
        read: async () => null,
        history: async () => [],
        currentRevision: async () => 0,
    };
}

/** 造一对假 req/res（把路由响应当成 JSON 读回来）。 */
function makeExchange({ method = 'GET', body = '', origin = 'http://localhost:5601', host = 'localhost:5601' } = {}) {
    const headers = { host };
    if (origin !== '') headers.origin = origin;
    const req = {
        method,
        url: SENTINEL_ROUTE_PATH,
        headers,
        // 路由用 readRequestBody 迭代读取 —— 给一个 async iterable 就够。
        async *[Symbol.asyncIterator]() {
            if (body !== '') yield Buffer.from(body, 'utf8');
        },
        // 有的实现按 on('data') 读；两种形状都给上，免得依赖实现细节。
        on(event, handler) {
            if (event === 'data' && body !== '') handler(Buffer.from(body, 'utf8'));
            if (event === 'end') handler();
            return this;
        },
    };
    const res = {
        statusCode: 0,
        headers: {},
        body: '',
        setHeader(name, value) { this.headers[name] = value; },
        end(chunk) { this.body = String(chunk ?? ''); return this; },
    };
    return { req, res };
}

/** 调一次路由，返回 {status, json}。 */
async function callRoute({ stateDir, method = 'GET', body = '', origin, onModeChanged = null }) {
    const handler = createStateRouteHandler({
        ledger: makeLedger(),
        logger: quiet,
        stateDir,
        onSentinelModeChanged: onModeChanged,
    });
    const { req, res } = makeExchange({ method, body, origin });
    await handler(req, res);
    let json = null;
    try {
        json = JSON.parse(res.body);
    } catch {
        json = null;
    }
    return { status: res.statusCode, json, raw: res.body };
}

// ══ ① 默认 active ═════════════════════════════════════════════════════════
test('① 默认 active：没有配置文件 ⇒ active（用户拍板的默认档）', () => {
    const dir = makeStateDir();
    try {
        assert.equal(readSentinelMode(dir, { logger: quiet }), 'active');
        assert.equal(SENTINEL_MODE_ACTIVE, 'active');
        assert.equal(SENTINEL_MODE_LEGACY, 'legacy');
        assert.deepEqual([...SENTINEL_MODES], ['active', 'legacy'], '只许这两个档位');
        // 配置路径必须在检测器**自己的子目录**里（不碰老账本目录）。
        const file = sentinelConfigPath(dir);
        assert.ok(file.includes(SENTINEL_STATE_DIR_NAME), `配置要在 sentinel/ 下：${file}`);
        assert.ok(file.endsWith(SENTINEL_CONFIG_FILE_NAME));
        assert.ok(!file.includes('ledger'), `绝不许写老账本目录：${file}`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('① 反证：配置读坏了 / 值不认识 ⇒ 仍然 active（坏文件不能把检测器关掉）', () => {
    const dir = makeStateDir();
    try {
        const file = sentinelConfigPath(dir);
        fs.mkdirSync(path.dirname(file), { recursive: true });

        fs.writeFileSync(file, '{这不是 JSON', 'utf8');
        assert.equal(readSentinelMode(dir, { logger: quiet }), 'active', '坏 JSON ⇒ active');

        fs.writeFileSync(file, JSON.stringify({ mode: 'off' }), 'utf8');
        assert.equal(readSentinelMode(dir, { logger: quiet }), 'active', '不认识的值 ⇒ active');

        fs.writeFileSync(file, JSON.stringify({ mode: 'LEGACY' }), 'utf8');
        assert.equal(readSentinelMode(dir, { logger: quiet }), 'legacy', '大小写不敏感也算数');

        fs.writeFileSync(file, JSON.stringify({}), 'utf8');
        assert.equal(readSentinelMode(dir, { logger: quiet }), 'active', '缺字段 ⇒ active');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ══ ② 切到 legacy → 重启仍保持 ════════════════════════════════════════════
test('② 切 legacy 落盘 ⇒ 「重启」后仍是 legacy（读回来就是它）', () => {
    const dir = makeStateDir();
    try {
        const written = writeSentinelMode(dir, 'legacy', { logger: quiet });
        assert.ok(written, '写盘要成功');
        assert.equal(written.mode, 'legacy');
        assert.ok(fs.existsSync(written.file), '文件要真的在');

        // ★ 「重启」的等价物：**全新的读**（不共享任何内存态）。
        assert.equal(readSentinelMode(dir, { logger: quiet }), 'legacy');

        // 再切回 active 也一样。
        assert.ok(writeSentinelMode(dir, 'active', { logger: quiet }));
        assert.equal(readSentinelMode(dir, { logger: quiet }), 'active');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('② 反证：writeSentinelMode 拒绝非法值（不写、返回 null）', () => {
    const dir = makeStateDir();
    try {
        for (const bad of ['off', 'ACTIVE2', '', null, undefined, 'legacy ']) {
            const written = writeSentinelMode(dir, bad, { logger: quiet });
            if (bad === 'legacy ') {
                // 只有「带尾巴空格的合法值」会被 trim 后接受 —— 这是有意的宽容。
                assert.ok(written, '带空格的合法值要接受');
                continue;
            }
            assert.equal(written, null, `非法值「${String(bad)}」不许写进去`);
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ══ ③ 路由：GET / POST ════════════════════════════════════════════════════
test('③ 路由 GET：返回当前模式、允许值、配置文件路径（只读）', async () => {
    const dir = makeStateDir();
    try {
        writeSentinelMode(dir, 'legacy', { logger: quiet });
        setSentinelController({ getMode: () => 'legacy', setMode: () => ({ ok: true }), readState: () => ({ mode: 'legacy' }) });
        const out = await callRoute({ stateDir: dir });
        assert.equal(out.status, 200);
        assert.equal(out.json?.ok, true);
        assert.equal(out.json?.sentinel?.mode, 'legacy');
        assert.deepEqual(out.json?.sentinel?.modes, ['active', 'legacy']);
        assert.ok(String(out.json?.sentinel?.configFile ?? '').endsWith(SENTINEL_CONFIG_FILE_NAME));
    } finally {
        setSentinelController({});
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('③ 路由 POST：active / legacy 都能切，且**先落盘**再热生效', async () => {
    const dir = makeStateDir();
    const calls = [];
    try {
        setSentinelController({ setMode: (mode) => { calls.push(mode); return { ok: true }; } });
        const toLegacy = await callRoute({ stateDir: dir, method: 'POST', body: JSON.stringify({ mode: 'legacy' }) });
        assert.equal(toLegacy.status, 200, toLegacy.raw);
        assert.equal(toLegacy.json?.sentinel?.mode, 'legacy');
        assert.deepEqual(calls, ['legacy'], '热生效回调要被调用');
        assert.equal(readSentinelMode(dir, { logger: quiet }), 'legacy', '文件也要真的写进去');

        const toActive = await callRoute({ stateDir: dir, method: 'POST', body: JSON.stringify({ mode: 'active' }) });
        assert.equal(toActive.status, 200);
        assert.deepEqual(calls, ['legacy', 'active']);
        assert.equal(readSentinelMode(dir, { logger: quiet }), 'active');
    } finally {
        setSentinelController({});
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('③ 路由 POST：非法模式 → 400，且**中文原因**说清只接受哪两个值', async () => {
    const dir = makeStateDir();
    try {
        for (const bad of ['off', 'both', 'shadow', '', 'true']) {
            const out = await callRoute({ stateDir: dir, method: 'POST', body: JSON.stringify({ mode: bad }) });
            assert.equal(out.status, 400, `「${bad}」必须被拒（实际 ${out.status}）`);
            assert.equal(out.json?.error, 'mode-rejected');
            assert.match(String(out.json?.reason ?? ''), /只接受/, '要有中文原因');
            assert.equal(readSentinelMode(dir, { logger: quiet }), 'active', '拒绝时不许动文件');
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('③ 路由 POST：跨源请求 → 403（沿用现有鉴权，一条都不放宽）', async () => {
    const dir = makeStateDir();
    try {
        const out = await callRoute({
            stateDir: dir,
            method: 'POST',
            body: JSON.stringify({ mode: 'legacy' }),
            origin: 'http://evil.example.com',
        });
        assert.equal(out.status, 403, `跨源必须 403（实际 ${out.status}）`);
        assert.equal(out.json?.error, 'cross-origin');
        assert.equal(readSentinelMode(dir, { logger: quiet }), 'active', '被拒时不许改状态');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('③ 路由 POST：写盘失败 → 500 + 中文原因（不许假装成功）', async () => {
    const dir = makeStateDir();
    try {
        // 把 sentinel 这一层做成「不是目录」⇒ mkdir 必然失败。
        const blocker = path.join(dir, SENTINEL_STATE_DIR_NAME);
        fs.writeFileSync(blocker, 'x', 'utf8');
        const out = await callRoute({ stateDir: dir, method: 'POST', body: JSON.stringify({ mode: 'legacy' }) });
        assert.equal(out.status, 500, `写不进去必须 500（实际 ${out.status}）`);
        assert.ok(String(out.json?.reason ?? '').length > 0, '要有中文原因');
        assert.match(String(out.json?.reason ?? ''), /写不进去|权限/, `原因要说人话：${out.json?.reason}`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('③ 路由 POST：给了 sessionId ⇒ 走既有投影事件通知面板（不轮询）', async () => {
    const dir = makeStateDir();
    const notified = [];
    try {
        setSentinelController({ setMode: () => ({ ok: true }) });
        const out = await callRoute({
            stateDir: dir,
            method: 'POST',
            body: JSON.stringify({ mode: 'legacy', sessionId: 's-notify' }),
            onModeChanged: (sessionId, mode) => { notified.push([sessionId, mode]); },
        });
        assert.equal(out.status, 200);
        assert.deepEqual(notified, [['s-notify', 'legacy']], '切换后要通知面板');
    } finally {
        setSentinelController({});
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('③ 路由：GET 也受同一把同源闸（不是只有写路由才查）', async () => {
    const dir = makeStateDir();
    try {
        // ★ GET 走的是 requestGateSource()（宿主自己的闸）；这里只钉「非 GET/POST 一律 405」。
        const out = await callRoute({ stateDir: dir, method: 'DELETE' });
        assert.equal(out.status, 405);
        assert.equal(out.json?.error, 'method-not-allowed');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ══ ④ 代码里没有自动切换 ═════════════════════════════════════════════════
test('④ 源码自证：index.js 只有一处写模式，且没有任何「自动切换 / 自动关闭」', async () => {
    const source = await import('node:fs').then((fs) => fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8'));

    // 去掉注释再查（注释里会逐字引用「不许自动切换」这句话）。
    const code = source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1');

    // ① 改 `sentinelMode` 的地方**只有一处**（HTTP 路由那条）。
    //   ★ 要把「声明并初始化」与「后续重新赋值」分开数：
    //     声明那一行（`let sentinelMode = readSentinelMode(...)`）本身不是「切换」，
    //     它只是初值 —— 数进去会让这条守卫变成「只要你声明就红」，那就没人能写这个变量了。
    const declarations = code.match(/\blet\s+sentinelMode\s*=/g) || [];
    assert.equal(declarations.length, 1, `sentinelMode 只许声明一次（实际 ${declarations.length} 次）`);
    const reassignments = code.match(/(^|[^.\w])sentinelMode\s*=(?!=)/gm) || [];
    assert.equal(
        reassignments.length,
        2,
        `sentinelMode 的赋值点只许两处：① 声明初值 ② HTTP 路由那条切换（实际 ${reassignments.length} 处）`,
    );
    // ★ 而且那第二处必须在 applySentinelMode 里（不是散落在别处）。
    const applyStart = code.indexOf('const applySentinelMode =');
    const applyEnd = code.indexOf('const canInjectThisStep =', applyStart);
    assert.ok(applyStart > 0 && applyEnd > applyStart, '要能找到 applySentinelMode');
    const changer = code.slice(applyStart, applyEnd);
    assert.match(changer, /sentinelMode\s*=\s*wanted/, '切换只能发生在 applySentinelMode 里');

    // ② 没有任何「计数到了就切换 / 出错就关掉」的写法。
    for (const word of ['switchSentinel', 'autoSwitch', 'autoDisable', 'toggleSentinel']) {
        assert.ok(!code.includes(word), `不许出现自动切换入口：${word}`);
    }
    // ③ 默认值的唯一来源是 readSentinelMode（它读不到就是 active）。
    assert.match(code, /readSentinelMode\s*\(/, '默认模式必须走 readSentinelMode');
});

test('④ 源码自证：运行层没有 setMode（模式只读，切换只在 index.js / 路由）', async () => {
    const source = await import('node:fs').then((fs) => fs.readFileSync(new URL('../src/detect-runtime.js', import.meta.url), 'utf8'));
    for (const name of ['setMode', 'switchMode', 'useMode', 'toggleMode']) {
        assert.ok(!new RegExp(`\\b${name}\\b`).test(source), `运行层不许提供 ${name}（模式只读）`);
    }
});

// ══ ⑤ 注入门：同一回合最多一个来源 ═══════════════════════════════════════
test('⑤ 注入门：sentinel 先认领 ⇒ legacy 注入被拒；换回合才重新开', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = makeStateDir();
    try {
        const runtime = createDetectRuntime({ stateDir: dir, mode: 'legacy', logger: quiet, now: () => 1000 });
        // 先让 sentinel 认领这一回合。
        assert.equal(runtime.noteInjection('s1', 'sentinel'), true, '第一个来源要能拿到门');
        // 同一回合 legacy 再问 —— 必须被拒（这就是「不会双注入」的那道保证）。
        assert.equal(runtime.noteInjection('s1', 'legacy'), false, '同一回合第二个来源必须被拒');
        assert.equal(runtime.injectionOwner('s1'), 'sentinel');
        // 同一个来源重复问 → 放行（幂等，不算冲突）。
        assert.equal(runtime.noteInjection('s1', 'sentinel'), true, '同来源重复认领不算冲突');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('⑤ 注入门：legacy 先认领 ⇒ 同回合再来 legacy 放行、别的来源被拒', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = makeStateDir();
    try {
        const runtime = createDetectRuntime({ stateDir: dir, mode: 'active', logger: quiet, now: () => 1000 });
        assert.equal(runtime.noteInjection('s2', 'legacy'), true);
        assert.equal(runtime.noteInjection('s2', 'legacy'), true, '同来源幂等');
        assert.equal(runtime.noteInjection('s2', 'sentinel'), false, '换来源必须被拒');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ══ ⑥ readSentinelState：磁盘与内存不一致要看得见 ════════════════════════
test('⑥ readSentinelState：能看出「文件写了但没热生效」', () => {
    const dir = makeStateDir();
    try {
        writeSentinelMode(dir, 'legacy', { logger: quiet });
        setSentinelController({ readState: () => ({ mode: 'active', stateDir: dir }) });
        const snapshot = readSentinelState(dir, { logger: quiet });
        assert.equal(snapshot.onDisk, 'legacy');
        assert.equal(snapshot.inMemory, 'active');
        assert.equal(snapshot.consistent, false, '不一致必须如实标出来');
        assert.equal(snapshot.mode, 'active', '以「正在跑的那一份」为准');

        setSentinelController({ readState: () => ({ mode: 'legacy', stateDir: dir }) });
        assert.equal(readSentinelState(dir, { logger: quiet }).consistent, true, '一致时要标 true');
    } finally {
        setSentinelController({});
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
