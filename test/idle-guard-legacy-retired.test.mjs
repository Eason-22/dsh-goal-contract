/**
 * ★★★ t35：**老判定（legacy）复辟必红** —— 老引擎下架后的**存在性**判据。
 *
 * ★ 这一份只钉「老引擎**不在了**」这一件事（行为那一半在别处）：
 *   ① `src/idle-guard.js` **不再导出**老引擎那套（模型判定 / 结构判定 / 语义窗口 /
 *      代码层证据 / 盲测自检…）⇒ 谁把它加回来，这条立刻红；
 *   ② `src/` 里**活代码**（去掉注释）不再出现那些名字（注释里写「已删」是允许的 ——
 *      历史说明要能留）；
 *   ③ `src/auto-check.js`（老引擎的自动核对）**整个模块已删**；
 *   ④ 旧配置里的 `mode:'legacy'` 走**新判定默认**（没有第二档可选了）；
 *   ⑤ 留下的是**产品能力**（四档节奏 / 默认 r3-hint2-stop5 / 旧 id 别名 / 提示与拦截四条件）——
 *      它们不许跟着老引擎一起被删掉。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as guard from '../src/idle-guard.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** 老引擎那套导出（**每一个都不许再存在**）。 */
const OLD_ENGINE_EXPORTS = Object.freeze([
    // 模型判定那一路
    'judgeIdleTurn', 'buildIdleJudgePrompt', 'parseIdleJudgeOutput', 'describeMilestonesForJudge',
    'describePendingQuestionsForJudge', 'IDLE_JUDGE_SYSTEM_PROMPT', 'IDLE_JUDGE_TIMEOUT_MS',
    'IDLE_JUDGE_MAX_TOKENS', 'IDLE_FALLBACK_JUDGE_TIMEOUT_MS',
    // 结构判定那一路
    'structuralIdleVerdict', 'IDLE_NO_PROGRESS_ROUNDS_THRESHOLD',
    // 语义窗口 / 产出信号 / 代码层证据
    'readIdleWindowRounds', 'judgeIdleWindow', 'extractIdleRounds', 'idleWindowAdvance',
    'idleReadingTokens', 'idleWritePaths', 'idleWriteLanded', 'idleResultFingerprint',
    'idleErrorSignature', 'idleCodeEvidence', 'IDLE_WINDOW_ROUNDS', 'IDLE_SAME_CORE_TEXT_LIMIT',
    'IDLE_SAME_CORE_SYSTEM_PROMPT', 'buildIdleSameCorePrompt', 'parseIdleSameCoreOutput',
    'IDLE_READ_ONLY_STREAK_ROUNDS',
    // 盲测自检
    'IDLE_BLIND_SCENARIOS', 'scoreIdleBlindRow', 'formatIdleBlindTable', 'runIdleBlindSelfTest',
]);

/** 去掉注释（只看**活代码**）。 */
function stripComments(source) {
    return source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

test('★ t35：老引擎那套导出**一个都不许再存在**（复辟必红）', () => {
    for (const name of OLD_ENGINE_EXPORTS) {
        assert.equal(
            Object.prototype.hasOwnProperty.call(guard, name),
            false,
            `★★ 老引擎导出「${name}」不许再存在（老判定已下架）`,
        );
    }
});

test('★ t35：src/ 的**活代码**里不再有老引擎那些名字（注释里写「已删」允许）', () => {
    const files = [
        'src/idle-guard.js',
        'src/index.js',
        'src/detect-runtime.js',
        'src/state-route.js',
        'src/client.js',
        'src/idle-v2.js',
    ];
    for (const rel of files) {
        const code = stripComments(read(rel));
        for (const name of OLD_ENGINE_EXPORTS) {
            assert.equal(
                code.includes(name),
                false,
                `★★ ${rel} 的活代码里不许再出现「${name}」`,
            );
        }
    }
});

test('★ t35：老引擎的自动核对模块（src/auto-check.js）**整个已删**', () => {
    assert.equal(
        fs.existsSync(path.join(ROOT, 'src', 'auto-check.js')),
        false,
        '★★ src/auto-check.js 只服务老引擎 ⇒ 老判定下架后它整个模块都该删',
    );
    assert.equal(
        fs.existsSync(path.join(ROOT, 'test', 'auto-check.test.mjs')),
        false,
        '★★ 它的用例也一起删（跑不到的死用例 = 假绿灯）',
    );
});

test('★ t35：老判定**没有第二档可选**了 —— 旧 mode 值（legacy/active）都走新判定默认', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t35-legacy-'));
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    try {
        for (const [index, mode] of ['legacy', 'active', 'LEGACY', '乱写的'].entries()) {
            const runtime = createDetectRuntime({
                stateDir: dir,
                logger,
                now: () => 1_700_000_000_000,
                mode,
            });
            runtime.onUserMessage({
                sessionId: 's1',
                turn: 1,
                // ★ 每轮换一句（消息状态有 30 分钟去重 ⇒ 同一句只会提醒一次）。
                decision: { messages: [{ role: 'user', content: `帮我把第 ${index} 份周报发给张三` }] },
            });
            const decision = runtime.onTurnEnd({ sessionId: 's1', turn: { id: '1' } });
            assert.equal(decision.injected, true, `★★ mode=「${mode}」也照样走新判定（没有第二档）`);
            assert.equal('mode' in decision, false, '★★ 判定结果里不再有 mode 字段');
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ t35：留下的是**产品能力**（不许跟着老引擎一起被删）：四档 / 默认档 / 旧 id 别名 / 暂停动作', () => {
    // ① 四档节奏 + 默认档（用户 2026-12-06 拍板的那一档）。
    assert.equal(guard.IDLE_RHYTHM_PROFILES.length, 4, '★ 四档节奏还在');
    assert.equal(guard.IDLE_DEFAULT_RHYTHM_ID, 'r3-hint2-stop5', '★ 默认档仍是 r3-hint2-stop5');
    assert.equal(guard.idleRhythmProfileById('r3-hint2-stop5').id, 'r3-hint2-stop5');
    // ② 旧 id 别名（改名过的那一档，读回来不落错档）。
    assert.equal(guard.IDLE_RHYTHM_ID_ALIASES['r2-hint2-stop4'], 'r3-hint1-stop4', '★ 旧 id 别名合规保留');
    assert.equal(guard.normalizeIdleRhythm('r2-hint2-stop4').id, 'r3-hint1-stop4');
    // ③ 认不出来的旧值 ⇒ 落默认档（不崩、不瞎猜一档）。
    assert.equal(guard.normalizeIdleRhythm('认不出来的旧档位').id, 'r3-hint2-stop5');
    // ④ 暂停动作与提示原文还在（等你拍板 / 空转拦截都要用）。
    assert.equal(typeof guard.disarmNativeGoal, 'function', '★ 暂停原生目标的动作还在');
    assert.equal(typeof guard.takeIdleNotice, 'function', '★「下一轮开头念的那句」还在');
    assert.ok(guard.IDLE_STOP_MESSAGE.length > 0, '★ 空转暂停提示的原文还在');
    // ⑤ 策略层（四条件：stop 开着 / 提示用完 / 判定被确认 / 代码层有证据）还在。
    assert.equal(typeof guard.decideIdleAction, 'function', '★ 策略层还在');
    const state = guard.createIdlePolicyState();
    const decision = guard.decideIdleAction({
        verdict: { idle: true, confirmation: 'structural', codeEvidence: { hasEvidence: true } },
        state,
        stopEnabled: true,
        rhythm: 'r3-hint2-stop5',
    });
    assert.equal(decision.action, 'hint', '★ 第一次命中给提示（还没到拦截那一步）');
});
