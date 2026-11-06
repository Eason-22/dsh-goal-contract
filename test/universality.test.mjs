/**
 * 上架通用性（契约第⑧条）的守卫测试。
 *
 * ★ 为什么要有这个文件（2026-11-06 实测发现的假测试）：
 *   原来只有一句 `assert.ok(!src.includes('agent-teams'))` —— 查的是**带连字符**的写法，
 *   而代码里真正写的是 `agent_teams`（**下划线**）。于是 rules.js 里硬编码了一整张
 *   「某家团队插件的工具名单」，测试全程绿灯。
 *
 *   这条缺口的意义：插件要上架，就不能假设用户装的是我们这套生态。
 *   判据必须**认形状**（动词_名词 的后缀），不能**认名字**（某家包的前缀）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC_DIR = new URL('../src/', import.meta.url);

/** 明令禁止出现在源码里的具体生态名（每一种写法都要查，不能只查一种）。 */
const BANNED_WORDS = Object.freeze([
    'agent-teams', 'agent_teams', 'AgentTeams', 'AgentTeam',
    'dsh-mnemon', 'dsh-secret-vault', 'dsh-autorestart', 'dsh-agent-teams',
]);

/** 读 src/ 下所有 .js 源码。 */
function readSources() {
    const files = readdirSync(SRC_DIR).filter((name) => name.endsWith('.js'));
    return files.map((name) => ({
        name,
        text: readFileSync(new URL(name, SRC_DIR), 'utf8'),
    }));
}

test('★ 通用性：src/ 里不许出现任何具体生态名（源码零耦合，上架硬要求）', () => {
    const sources = readSources();
    assert.ok(sources.length >= 5, `要真的扫到源码文件（实际 ${sources.length} 个）`);
    for (const { name, text } of sources) {
        for (const word of BANNED_WORDS) {
            assert.ok(
                !text.includes(word),
                `★ src/${name} 里出现了具体生态名「${word}」——`
                + '上架要求「认形状不认名字」：用 send_message / *_task 这类通用后缀判断，'
                + '不要写死某家插件的全名（那样换个生态就废了）',
            );
        }
    }
});

test('★ 通用性：包依赖里不许有别的插件（只能有官方基础库）', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.peerDependencies ?? {}) };
    const names = Object.keys(deps);
    // 允许的：官方基础库（@deepseek-ai/*）。其余一律视为「硬绑了某个具体插件」。
    const suspicious = names.filter((name) => !name.startsWith('@deepseek-ai/'));
    assert.deepEqual(
        suspicious,
        [],
        `★ 不许依赖别的插件（否则别人装不到就装不了本插件）：${suspicious.join('、')}`,
    );
});

test('★ 通用性：多端适配的两半都在，且入口文件真的存在', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    // ★ 实测纠正（2026-11-06）：`dsh.client` **不是路径字符串**，而是客户端声明对象
    //   （{platform, immediately, inject}）；真正的客户端入口在 exports['./client']。
    //   按「是字符串」去断言会误报，所以这里按真实约定查两件事：声明在 + 入口文件在。
    assert.ok(pkg.dsh?.client, '★ 必须有 dsh.client 声明 —— 没有它 Web 端就没有任何界面');
    assert.equal(
        typeof pkg.dsh.client.platform,
        'string',
        '★ dsh.client.platform 必须写明是哪一端（web / desktop …）',
    );
    const clientEntry = pkg.exports?.['./client'];
    assert.equal(typeof clientEntry, 'string', '★ exports["./client"] 必须指向客户端入口文件');
    assert.ok(
        existsSync(new URL(`../${clientEntry.replace(/^\.\//u, '')}`, import.meta.url)),
        `★ 客户端入口文件不存在：${clientEntry}（构建产物必须一起提交）`,
    );
    // 服务端：exports['.'] / main / 约定的 index.js ── 三者取其一，且文件要真在。
    const serverEntry = pkg.exports?.['.'] ?? pkg.main ?? './index.js';
    assert.equal(typeof serverEntry, 'string', '★ 必须有服务端入口');
    assert.ok(
        existsSync(new URL(`../${serverEntry.replace(/^\.\//u, '')}`, import.meta.url)),
        `★ 服务端入口文件不存在：${serverEntry}`,
    );
});

test('★ 通用性：协调工具的判定必须按后缀、不按全名', async () => {
    const { isCoordinationTool } = await import('../src/rules.js');
    // 任何一家插件的协调工具（前缀随便取）都要被认出来。
    for (const name of [
        'send_message',
        'my_team_send_message',
        'whatever_claim_task',
        'any_vendor_update_task',
        'ask_user_question',
    ]) {
        assert.equal(isCoordinationTool(name), true, `★ 「${name}」应该被认成协调工具`);
    }
    // 反过来：不像协调工具的东西不许被误判（误判=该拦的没拦）。
    for (const name of ['write', 'edit', 'pwsh', 'plugin_manager', 'read']) {
        assert.equal(isCoordinationTool(name), false, `「${name}」不该被当成协调工具`);
    }
});

test('★ 通用性：派活类工具按「动词_名词」的形状识别（不枚举生态前缀）', async () => {
    const { isMutatingAction } = await import('../src/rules.js');
    // 这些形状无论前缀是哪家，都必须算「改状态」（没有契约时该被拦）。
    for (const name of [
        'any_vendor_create_task',
        'any_vendor_reassign_task',
        'any_vendor_update_task',
        'any_vendor_add_member',
        'any_vendor_send_message',
    ]) {
        assert.equal(
            isMutatingAction({ tool: name, args: {} }),
            true,
            `★ 「${name}」必须算改状态（派活也是改东西）`,
        );
    }
});

test('★ 通用性：只用自己这道闸 —— 只借宿主的通用服务，不借别的闸插件', () => {
    // ★ 契约第⑧条第二句：「只用自己这道闸」。
    //   含义：拦截/审批逻辑必须由本插件自己实现，不能 call 别的闸插件的服务
    //   （那些插件用户不一定装，装了也可能版本不兼容）。
    //   做法：扫全部源码里 serviceOf(ctx, 'x') 与 ctx.inject(['x']) 的服务名，
    //   只允许 DSH 宿主的通用服务。
    const ALLOWED_SERVICES = new Set([
        'agents', 'agent', 'llm', 'goals', 'webServer', 'storage',
        'tools', 'events', 'loader', 'sessions', 'workspace', 'system',
    ]);
    const sources = readSources();
    const found = [];
    for (const { name, text } of sources) {
        for (const match of text.matchAll(/serviceOf\(\s*ctx\s*,\s*'([^']+)'/gu)) {
            found.push({ file: name, service: match[1] });
        }
        for (const match of text.matchAll(/ctx\.inject\(\s*\[\s*'([^']+)'/gu)) {
            found.push({ file: name, service: match[1] });
        }
    }
    assert.ok(found.length >= 3, `要真的扫到服务调用（实际 ${found.length} 处）`);
    for (const { file, service } of found) {
        assert.ok(
            ALLOWED_SERVICES.has(service),
            `★ src/${file} 借了「${service}」—— 只许用宿主通用服务，`
            + '闸必须自己这道，不许依赖别的闸插件',
        );
    }
});

test('★ 通用性：两半都能被真实加载（服务端导出 apply；客户端走 DSH 模块协议）', async () => {
    // ★ 比「入口文件存在」强一档：真的把服务端模块 import 进来，确认它导出 apply。
    const server = await import('../src/index.js');
    assert.equal(typeof server.apply, 'function', '★ 服务端必须导出 apply(ctx, config)');
    assert.equal(typeof server.default, 'undefined', '服务端不应该是 default 导出（宿主按 apply 找）');

    // 客户端是浏览器 IIFE，node 里跑不了；但它必须走 DSH 的模块加载协议，
    // 否则 Web 端根本挂不上（这就是「多端」在代码层面的判据）。
    const clientPath = new URL('../dist/client.js', import.meta.url);
    assert.ok(existsSync(clientPath), '★ 客户端产物必须一起提交（dist/client.js）');
    const clientText = readFileSync(clientPath, 'utf8');
    assert.ok(clientText.length > 5000, `★ 客户端产物不能是空壳（实际 ${clientText.length} 字节）`);
    assert.ok(
        clientText.includes('__ModuleLoader__'),
        '★ 客户端必须走 DSH 的模块加载协议（window.__ModuleLoader__.load）——否则 Web 端挂不上',
    );
});
