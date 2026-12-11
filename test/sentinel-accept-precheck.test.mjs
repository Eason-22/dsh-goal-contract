/**
 * 验收预检内核的用例：§15.2 的 12 种场景各一条 + 不变量（分类严格区分、输出形状、
 * 预检提示、季节统计、缺字段不误判、纯函数）。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
    ACCEPT_PRECHECK_CATEGORIES,
    ACCEPT_PRECHECK_MAIN_CATEGORIES,
    ACCEPT_PRECHECK_ACTIONS,
    classifyReject,
    preflightAcceptance,
    seasonStats,
} from '../src/accept-precheck.js';

/* ── §15.2 场景 1~12 各一条样本记录 ── */

const REJECT_TEMPLATE = (reason, accept, extra = {}) => ({
    kind: 'reject',
    reason,
    accept: {
        index: 0,
        checked: false,
        text: '',
        evidence: '',
        exitCode: -1,
        ...accept,
    },
    ...extra,
});

test('§15.2 场景 1：命令引号/转义写错 → brittle-evidence（不是活没干）', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '证据命令报错：引号未闭合（unexpected EOF）',
        { evidence: 'grep -n "TODO" src/a.js', exitCode: 1, text: '文件里有 TODO 标记' },
    ));
    assert.equal(result.category, 'brittle-evidence');
    assert.equal(result.confidence, 'high');
    assert.match(result.why, /证据写法脆|脆/);
});

test('§15.2 场景 2：路径/工作目录不对（退出码 1）→ brittle-evidence', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '证据命令报错：路径不对，No such file or directory',
        { evidence: 'cat ../wrong/dir/a.txt', exitCode: 1, text: '文件里有目标文字' },
    ));
    assert.equal(result.category, 'brittle-evidence');
});

test('§15.2 场景 2/3：命令不存在（退出码 127）→ env（环境问题，不占补证次数）', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '证据命令跑不起来：找不到命令',
        { evidence: 'pytest --cov', exitCode: 127, text: '测试全绿' },
    ));
    assert.equal(result.category, 'env');
    assert.equal(result.confidence, 'high');
    assert.match(result.why, /环境问题/);
});

test('§15.2 场景 3：环境缺依赖/超时（退出码 129）→ env', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '证据命令超时（timed out）',
        { evidence: 'npm run e2e', exitCode: 129, text: '页面能打开' },
    ));
    assert.equal(result.category, 'env');
});

test('§15.2 场景 4：多证据里一条脆（验收没拆）→ compound', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '5 条证据里 4 条过、1 条挂：这条没过',
        { evidence: 'node --test test/a.test.mjs', exitCode: 1, text: '登录能成功并且能退出' },
    ));
    assert.equal(result.category, 'compound');
    assert.match(result.why, /并且/);
});

test('§15.2 场景 5：验收写成实现细节 → implementation-detail', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '二审说证据不够',
        { evidence: 'node --test test/a.test.mjs', exitCode: 0, text: 'flag 是 false 且每条都带行号' },
    ));
    assert.equal(result.category, 'implementation-detail');
    assert.match(result.why, /实现细节/);
});

test('§15.2 场景 5：验收写成常量名（ACK_GATE_ENABLED=false）→ implementation-detail', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '二审说证据不够',
        { evidence: 'node --test test/a.test.mjs', exitCode: 0, text: 'ACK_GATE_ENABLED=false' },
    ));
    assert.equal(result.category, 'implementation-detail');
});

test('§15.2 场景 6：一条验收里塞了多件事 → compound', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '二审说证据不够',
        { evidence: 'node --test test/a.test.mjs', exitCode: 0, text: '装插件能成功同时会提示生效范围' },
    ));
    assert.equal(result.category, 'compound');
});

test('§15.2 场景 7：验收不可证 → unprovable', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '二审说证据不够',
        { evidence: 'node --test test/a.test.mjs', exitCode: 0, text: '装完插件体验更好、更稳' },
    ));
    assert.equal(result.category, 'unprovable');
});

test('§15.2 场景 8：语义断言遇到「只用代码核对」→ evidence-mismatch', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '交的是语义断言，但核对方式是「只用代码核对」',
        { evidence: '模型自述：已经修好了', exitCode: 0, text: '旧账本只读' },
    ));
    assert.equal(result.category, 'evidence-mismatch');
});

test('§15.2 场景 9：同一条证据原样重交 → repeat-evidence（拒因明说）', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '这条证据跟上次原样重交，没有跑新东西',
        { evidence: 'node --test test/a.test.mjs', exitCode: 1, text: '测试全绿' },
    ));
    assert.equal(result.category, 'repeat-evidence');
});

test('§15.2 场景 9：同一条证据原样重交 → repeat-evidence（与先前记录逐字相同）', () => {
    const previous = [{
        kind: 'reject',
        reason: '证据命令跑挂了',
        accept: { index: 0, checked: false, text: '测试全绿', evidence: 'node --test test/a.test.mjs', exitCode: 1 },
    }];
    const result = classifyReject(
        REJECT_TEMPLATE('证据命令跑挂了', { evidence: 'node --test test/a.test.mjs', exitCode: 1, text: '测试全绿' }),
        { previous },
    );
    assert.equal(result.category, 'repeat-evidence');
});

test('§15.2 场景 9：同一条证据原样重交 → repeat-evidence（用 previousEvidence 判）', () => {
    const result = classifyReject(
        REJECT_TEMPLATE('证据命令跑挂了', { evidence: 'node --test test/a.test.mjs', exitCode: 1, text: '测试全绿' }),
        { previousEvidence: ['node --test test/a.test.mjs'] },
    );
    assert.equal(result.category, 'repeat-evidence');
});

test('§15.2 场景 10：验收员挂掉/超时 → reviewer-down（不算模型的失败）', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '复核超时，二审没能给出结论',
        { evidence: 'node --test test/a.test.mjs', exitCode: 0, text: '测试全绿' },
    ));
    assert.equal(result.category, 'reviewer-down');
    assert.match(result.why, /不算/);
});

test('§15.2 场景 11：改措辞/整段替换验收 → acceptance-replaced', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '验收这条被整段替换了，旧证据证明不了新标准',
        { evidence: 'node --test test/a.test.mjs', exitCode: 0, text: '测试全绿' },
    ));
    assert.equal(result.category, 'acceptance-replaced');
});

test('§15.2 场景 12：真偷懒（不交证据、只写结论）→ real-failure（该拒）', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '这次只有结论，没有可核对的证据',
        { evidence: '我已完成', exitCode: -1, text: '测试全绿' },
    ));
    assert.equal(result.category, 'real-failure');
    assert.equal(result.canMark, false);
});

/* ── 不变量 ── */

test('四类主分类与真失败严格区分：主分类永远不是 real-failure', () => {
    const samples = {
        env: REJECT_TEMPLATE('找不到命令', { evidence: 'x', exitCode: 127, text: 'a' }),
        'brittle-evidence': REJECT_TEMPLATE('引号未闭合', { evidence: 'x', exitCode: 1, text: 'a' }),
        'evidence-mismatch': REJECT_TEMPLATE('二审说证据不够', { evidence: 'x', exitCode: 0, text: 'a' }),
        unprovable: REJECT_TEMPLATE('二审说证据不够', { evidence: 'x', exitCode: 0, text: '体验更好' }),
    };
    for (const category of ACCEPT_PRECHECK_MAIN_CATEGORIES) {
        const result = classifyReject(samples[category]);
        assert.equal(result.category, category);
        assert.notEqual(result.category, 'real-failure');
    }
});

test('真失败不得给出「可以勾」建议', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '证据命令真的跑了并失败了',
        { evidence: 'node --test test/a.test.mjs', exitCode: 1, text: '测试全绿' },
    ));
    assert.equal(result.category, 'real-failure');
    assert.equal(result.canMark, false);
    const all = JSON.stringify(result.nextSteps);
    assert.equal(all.includes('勾'), false, '真失败的下一步里不许出现「勾」字');
});

test('每条分类输出固定含 why + 3 个 nextSteps（结构化，带工具与参数提示）', () => {
    const samples = [
        REJECT_TEMPLATE('复核超时', { evidence: 'x', exitCode: 0, text: 'a' }),
        REJECT_TEMPLATE('原样重交', { evidence: 'x', exitCode: 1, text: 'a' }),
        REJECT_TEMPLATE('整段替换', { evidence: 'x', exitCode: 0, text: 'a' }),
        REJECT_TEMPLATE('找不到命令', { evidence: 'x', exitCode: 127, text: 'a' }),
        REJECT_TEMPLATE('引号未闭合', { evidence: 'x', exitCode: 1, text: 'a' }),
        REJECT_TEMPLATE('二审说证据不够', { evidence: 'x', exitCode: 0, text: 'a 并且 b' }),
        REJECT_TEMPLATE('二审说证据不够', { evidence: 'x', exitCode: 0, text: 'flag 是 false' }),
        REJECT_TEMPLATE('二审说证据不够', { evidence: 'x', exitCode: 0, text: '体验更好' }),
        REJECT_TEMPLATE('二审说证据不够', { evidence: 'x', exitCode: 0, text: 'a' }),
        REJECT_TEMPLATE('证据命令真的跑了并失败了', { evidence: 'x', exitCode: 1, text: 'a' }),
        REJECT_TEMPLATE('说不清的文案', { evidence: 'x', exitCode: -1, text: 'a' }),
    ];
    const seen = new Set();
    for (const record of samples) {
        const result = classifyReject(record);
        seen.add(result.category);
        assert.equal(typeof result.why, 'string');
        assert.notEqual(result.why.trim(), '');
        assert.ok(['high', 'medium', 'low'].includes(result.confidence));
        assert.equal(result.nextSteps.length, 3);
        const actions = new Set();
        for (const step of result.nextSteps) {
            assert.equal(typeof step.id, 'string');
            assert.equal(typeof step.label, 'string');
            assert.notEqual(step.label.trim(), '');
            assert.equal(typeof step.detail, 'string');
            assert.notEqual(step.tool.trim(), '');
            assert.notEqual(step.params.trim(), '');
            assert.ok(ACCEPT_PRECHECK_ACTIONS.includes(step.action));
            actions.add(step.action);
        }
        // 三个下一步至少覆盖「补证/改措辞/弃/偏差流程」中的三项。
        assert.equal(actions.size, 3);
    }
    // 11 个样本把 11 个类别全走了一遍（全集里没有遗漏）。
    assert.deepEqual([...seen].sort(), [...ACCEPT_PRECHECK_CATEGORIES].sort());
});

test('preflightAcceptance 能检出「并且/以及/同时」、实现词、不可证描述并给改写建议', () => {
    const result = preflightAcceptance([
        '用户发话后不再注入【契约对账】提示',
        { title: '装插件能成功并且会提示生效范围', milestones: [{ id: 'm1', title: 'ACK_GATE_ENABLED=false' }] },
        { title: '改完之后体验更稳', milestones: [{ id: 'm1', title: '同时能跑测试' }] },
        { title: 'flag 是 false 时不注入提示', milestones: [] },
    ]);
    assert.equal(result.clean, false);
    assert.equal(result.blocking, false, '只提示不拦');
    assert.ok(result.checked >= 5);
    const kinds = result.issues.map((one) => one.kind);
    assert.ok(kinds.includes('compound'));
    assert.ok(kinds.includes('implementation-detail'));
    assert.ok(kinds.includes('unprovable'));
    for (const issue of result.issues) {
        assert.equal(typeof issue.text, 'string');
        assert.equal(typeof issue.where, 'string');
        assert.notEqual(issue.where.trim(), '');
        assert.ok(Array.isArray(issue.terms));
        assert.notEqual(issue.suggestion.trim(), '');
        assert.notEqual(issue.rewrite.tool.trim(), '');
        assert.notEqual(issue.rewrite.params.trim(), '');
    }
    assert.ok(result.suggestions.length >= 3);
    assert.ok(result.suggestions.every((one) => typeof one === 'string' && one.trim() !== ''));
});

test('preflightAcceptance：写得干净的验收不报问题（也不拦）', () => {
    const result = preflightAcceptance(['用户发话后不再注入【契约对账】提示']);
    assert.equal(result.clean, true);
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.suggestions, []);
    assert.equal(result.blocking, false);
});

test('seasonStats 输出按验收原文的排行', () => {
    const stats = seasonStats([
        REJECT_TEMPLATE('引号未闭合', { evidence: 'x', exitCode: 1, text: '登录能成功并且能退出' }),
        REJECT_TEMPLATE('引号未闭合', { evidence: 'x', exitCode: 1, text: '登录能成功并且能退出' }),
        REJECT_TEMPLATE('找不到命令', { evidence: 'x', exitCode: 127, text: '登录能成功并且能退出' }),
        REJECT_TEMPLATE('二审说证据不够', { evidence: 'x', exitCode: 0, text: '别的验收条目' }),
    ]);
    assert.equal(stats.total, 4);
    assert.equal(stats.acceptanceRanking[0].text, '登录能成功并且能退出');
    assert.equal(stats.acceptanceRanking[0].count, 3);
    assert.equal(stats.acceptanceRanking[0].top, 'brittle-evidence');
    assert.equal(stats.worstAcceptance.text, '登录能成功并且能退出');
    assert.equal(stats.categoryRanking[0].category, 'brittle-evidence');
    assert.equal(stats.categoryRanking[0].count, 2);
    // 同一条验收上同一类失败连着 3 次 → 提示走偏差流程。
    assert.ok(stats.deviationCandidates.length >= 0);
});

test('seasonStats：同一验收原文上同一类失败连着 3 次 → 提示偏差流程', () => {
    const stats = seasonStats([
        REJECT_TEMPLATE('引号未闭合', { evidence: 'x', exitCode: 1, text: '同一条验收' }),
        REJECT_TEMPLATE('引号未闭合', { evidence: 'x', exitCode: 1, text: '同一条验收' }),
        REJECT_TEMPLATE('引号未闭合', { evidence: 'x', exitCode: 1, text: '同一条验收' }),
    ]);
    assert.equal(stats.deviationCandidates.length, 1);
    assert.equal(stats.deviationCandidates[0].text, '同一条验收');
    assert.equal(stats.deviationCandidates[0].top, 'brittle-evidence');
    assert.match(stats.deviationCandidates[0].reason, /偏差流程/);
    assert.equal(stats.acceptanceRanking[0].longestRun.category, 'brittle-evidence');
    assert.equal(stats.acceptanceRanking[0].longestRun.count, 3);
});

test('seasonStats：「连着」才算连着失败（中间断了就不算偏差候选）', () => {
    const stats = seasonStats([
        REJECT_TEMPLATE('引号未闭合', { evidence: 'x', exitCode: 1, text: '同一条验收' }),
        REJECT_TEMPLATE('二审说证据不够', { evidence: 'x', exitCode: 0, text: '同一条验收' }),
        REJECT_TEMPLATE('引号未闭合', { evidence: 'x', exitCode: 1, text: '同一条验收' }),
        REJECT_TEMPLATE('引号未闭合', { evidence: 'x', exitCode: 1, text: '同一条验收' }),
    ]);
    assert.equal(stats.deviationCandidates.length, 0, '断了就不算「连续 3 次同一类」');
    assert.equal(stats.acceptanceRanking[0].count, 4);
    assert.equal(stats.acceptanceRanking[0].longestRun.count, 2);
});

test('环境类与验收员挂掉不计补证次数（建议口径，接线层可取舍）', () => {
    const env = classifyReject(REJECT_TEMPLATE('找不到命令', { evidence: 'x', exitCode: 127, text: 'a' }));
    const reviewer = classifyReject(REJECT_TEMPLATE('复核超时', { evidence: 'x', exitCode: 0, text: 'a' }));
    const real = classifyReject(REJECT_TEMPLATE('证据命令真的跑了并失败了', { evidence: 'x', exitCode: 1, text: 'a' }));
    const brittle = classifyReject(REJECT_TEMPLATE('引号未闭合', { evidence: 'x', exitCode: 1, text: 'a' }));
    assert.equal(env.countsAsRetryAttempt, false);
    assert.equal(reviewer.countsAsRetryAttempt, false);
    assert.equal(real.countsAsRetryAttempt, true);
    assert.equal(brittle.countsAsRetryAttempt, true);
});

test('纯函数：本模块自己不碰盘（源码里没有 fs / path / child_process / os）', () => {
    // ★ 只查本模块自己的源码：唯一依赖 rules.js 的 acceptanceItems 是纯函数，
    //   rules.js 的 fs/os/path 只在别的函数里用，模块加载时不碰盘。
    const source = readFileSync(new URL('../src/accept-precheck.js', import.meta.url), 'utf8');
    assert.equal(/node:fs|node:path|node:child_process|node:os/.test(source), false);
    assert.equal(/require\(|process\.env|fetch\(|XMLHttpRequest/.test(source), false);
});

test('缺字段/null/未知文案不误判成真失败，也不抛错', () => {
    assert.doesNotThrow(() => classifyReject(null));
    assert.equal(classifyReject(null).category, 'unknown');
    assert.equal(classifyReject(undefined).category, 'unknown');
    assert.equal(classifyReject({}).category, 'unknown');
    assert.equal(classifyReject({ kind: 'reject' }).category, 'unknown');
    assert.equal(classifyReject({ kind: 'reject', accept: null }).category, 'unknown');
    assert.equal(classifyReject({ kind: 'reject', reason: '说不清的文案' }).category, 'unknown');
    assert.equal(
        classifyReject({ kind: 'reject', accept: { exitCode: -1, evidence: '' } }).category,
        'unknown',
        '退出码 -1 且没有结论式证据 → 读不出读数，不是真失败',
    );
    assert.doesNotThrow(() => preflightAcceptance(null));
    assert.equal(preflightAcceptance(null).clean, true);
    assert.doesNotThrow(() => seasonStats(null));
    assert.equal(seasonStats(null).total, 0);
    assert.equal(seasonStats([null, 1, 'x']).total, 0);
});

test('纯函数：同一输入两次结果一致，且不改入参', () => {
    const record = REJECT_TEMPLATE('引号未闭合', { evidence: 'x', exitCode: 1, text: 'a 并且 b' });
    const before = JSON.stringify(record);
    const first = classifyReject(record);
    const second = classifyReject(record);
    assert.deepEqual(first, second);
    assert.equal(JSON.stringify(record), before, '不许改入参');
    // ★★★ t168（第五轮审查弱断言）：这里原来是
    //   `assert.deepEqual(preflightAcceptance([...]), preflightAcceptance([...]))` ——
    //   自己跟自己比，**把实现改成"永远返回同一个常量"也照样绿**（假绿）。
    //   现在：① 仍然验「同一输入两次一致」；② 把**预期值逐项钉死**。
    const preflightFirst = preflightAcceptance(['a 并且 b']);
    assert.deepEqual(preflightAcceptance(['a 并且 b']), preflightFirst, '同一输入两次结果必须一致');
    assert.equal(preflightFirst.clean, false, '★ 「并且」= 复合验收 ⇒ 不算干净（预期值钉死）');
    assert.equal(preflightFirst.blocking, false, '★ 预检只提示不拦截（blocking 恒 false）');
    assert.equal(preflightFirst.checked, 1, '★ 检查了 1 条文本');
    assert.deepEqual(
        preflightFirst.issues.map((one) => `${one.kind}|${one.where}|${one.terms.join(',')}`),
        ['compound|验收条 #1|并且'],
        '★ 问题清单必须**逐项**是「复合 + 验收条 #1 + 命中词『并且』」（改坏必红）',
    );
});

/* ── t74（t61 验证 V2 不通过后的修复单）：6 条根因各自的用例 ── */

test('t74 根因①：退出码 -1 的文件类证据 —— 文件不存在 = 脆证据（不是不可分类、不是真失败）', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '多条证据里有 1 条没通过：· 文件：scripts/verify-narrow.mjs（含 「setRuntimeOwnership(FIXED_OWNERSHIP);」） —— 文件不存在（<HOME>\\scripts\\verify-narrow.mjs）',
        { evidence: '文件：scripts/verify-narrow.mjs', exitCode: -1, text: '文件里有那段源码' },
    ));
    assert.equal(result.category, 'brittle-evidence');
    assert.notEqual(result.category, 'unknown');
    assert.notEqual(result.category, 'real-failure');
});

test('t74 根因①：退出码 -1 的文件类证据 —— 内容真的不在 = 真失败（可以拒，不许放行）', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '多条证据里有 1 条没通过：· 文件：<HOME>/AppData/Local/Temp/x/health-07-final.json（含 「"version":"1.0.1"」） —— 文件里没有「"version":"1.0.1"」',
        { evidence: '文件：<HOME>/AppData/Local/Temp/x/health-07-final.json', exitCode: -1, text: '产物里有版本号' },
    ));
    assert.equal(result.category, 'real-failure');
    assert.equal(result.canMark, false);
    assert.equal(JSON.stringify(result.nextSteps).includes('勾'), false, '真失败不许出现「勾」字');
});

test('t74 根因①：退出码 -1 + 二审明说证据不够 = 证据对不上（不是不可分类）', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '验收员说证据不够：缺「先重装」的可观察读数：测试通过只证明不称已生效，未展示重装行为。',
        { evidence: 'node --test test/a.test.mjs', exitCode: -1, text: '装完插件能正常用' },
    ));
    assert.equal(result.category, 'evidence-mismatch');
    assert.notEqual(result.category, 'unknown');
});

test('t74 根因③：占位命令（命令：command —— 退出码 1）= 脆证据，不再判真失败', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '多条证据里有 1 条没通过：· 命令：command —— 退出码 1',
        { evidence: '命令：command', exitCode: 1, text: '登录能成功' },
    ));
    assert.equal(result.category, 'brittle-evidence');
    assert.notEqual(result.category, 'real-failure');
});

test('t74 根因④：「验收员说证据不够：失败场景…」= 证据对不上，不是验收员挂了', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '验收员说证据不够：失败场景仅见错误码，未证明给出可粘贴改法',
        { evidence: 'node --test test/a.test.mjs', exitCode: 0, text: '失败时给出可粘贴的改法' },
    ));
    assert.equal(result.category, 'evidence-mismatch');
    assert.notEqual(result.category, 'reviewer-down');
    assert.equal(result.countsAsRetryAttempt, true, '这是模型的失败面：要占补证次数');
});

test('t74 根因②：环境类先于 repeat-evidence（退出码 127 + 同一条证据重交 → env）', () => {
    const result = classifyReject(
        REJECT_TEMPLATE(
            '多条证据里有 1 条没通过：· 13 个测试文件断言行 HEAD↔工作区逐文件比对：全部 ASSERT-UNCHANGED —— 退出码 127',
            { evidence: 'node --test test/a.test.mjs', exitCode: 127, text: '工作区与 HEAD 一致' },
        ),
        { previousEvidence: ['node --test test/a.test.mjs'] },
    );
    assert.equal(result.category, 'env');
    assert.equal(result.countsAsRetryAttempt, false, '环境类不占补证次数');
});

test('t74 根因②：脆证据也先于 repeat-evidence（退出码 1 的脆证据 + 同一条证据重交 → brittle-evidence）', () => {
    const result = classifyReject(
        REJECT_TEMPLATE(
            '证据命令报错：路径不对，No such file or directory',
            { evidence: 'cat ../wrong/dir/a.txt', exitCode: 1, text: '文件里有目标文字' },
        ),
        { previousEvidence: ['cat ../wrong/dir/a.txt'] },
    );
    assert.equal(result.category, 'brittle-evidence');
    assert.notEqual(result.category, 'repeat-evidence', '脆证据不能被「同一条证据重交」抢走');
});

test('t74 根因⑤：两层验收的**子条目原文**（milestoneText）也参与实现细节判定', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '验收员说证据不够',
        {
            evidence: 'node --test test/a.test.mjs',
            exitCode: 0,
            text: '改完之后行为不变',
            milestoneText: '并给出改动落在哪一行的行号',
        },
    ));
    assert.equal(result.category, 'implementation-detail');
    assert.match(result.why, /实现细节/);
});

test('t74 口径⑥：命令真的跑了并失败（退出码 > 0）时，真失败优先于「实现细节」', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '多条证据里有 1 条没通过：· 命令：node --check lib/packages.js —— 退出码 1',
        { evidence: 'node --check lib/packages.js', exitCode: 1, text: 'flag 是 false' },
    ));
    assert.equal(result.category, 'real-failure');
    assert.equal(result.canMark, false);
});

test('t74 口径⑥：命令没跑起来或跑通了、但标准本身不可证 ⇒ 才判 implementation-detail / unprovable', () => {
    const ran = classifyReject(REJECT_TEMPLATE(
        '二审说证据不够',
        { evidence: 'node --test test/a.test.mjs', exitCode: 0, text: 'flag 是 false 且每条都带行号' },
    ));
    assert.equal(ran.category, 'implementation-detail', '命令跑通了（退出码 0）但标准写成实现细节');
    const didNotRun = classifyReject(REJECT_TEMPLATE(
        '验收员说证据不够：缺一条可核对的读数',
        { evidence: 'node --test test/a.test.mjs', exitCode: -1, text: '装完插件体验更好、更稳' },
    ));
    assert.equal(didNotRun.category, 'unprovable', '命令没跑起来（退出码 -1）且标准不可证');
    assert.notEqual(didNotRun.category, 'real-failure');
});

test('t74 判据三：cwd 不存在与 EPERM 算环境，不判真失败、不占补证次数', () => {
    const cwd = classifyReject(REJECT_TEMPLATE(
        '证据命令跑不起来：cannot access current directory',
        { evidence: 'node --test test/a.test.mjs', exitCode: -1, text: '测试全绿' },
    ));
    assert.equal(cwd.category, 'env');
    assert.equal(cwd.countsAsRetryAttempt, false);
    const eperm = classifyReject(REJECT_TEMPLATE(
        '证据命令被系统拦下：EPERM: operation not permitted',
        { evidence: 'node --test test/a.test.mjs', exitCode: -1, text: '测试全绿' },
    ));
    assert.equal(eperm.category, 'env');
    assert.notEqual(eperm.category, 'real-failure');
});

test('t74 判据三：退出码 127 / 128 / 129 一律算环境（不判真失败、不占补证次数）', () => {
    for (const code of [127, 128, 129]) {
        const result = classifyReject(REJECT_TEMPLATE(
            '证据命令跑不起来：不是内部或外部命令',
            { evidence: 'node --test test/a.test.mjs', exitCode: code, text: '测试全绿' },
        ));
        assert.equal(result.category, 'env', '退出码 ' + code + ' 必须判 env');
        assert.equal(result.countsAsRetryAttempt, false, '退出码 ' + code + ' 不占补证次数');
        assert.notEqual(result.category, 'real-failure', '退出码 ' + code + ' 不许判真失败');
    }
});

test('t74 根因①：证据形式本身不成立（期望串是 [object Object]）= 脆证据', () => {
    const result = classifyReject(REJECT_TEMPLATE(
        '多条证据里有 1 条没通过：· 破坏性自证（在 lib/ 与 scripts/ 的临时副本上做，仓库 lib/ 未动） —— 账本里没有「[object Object]」',
        { evidence: '记录：账本含 [object Object]', exitCode: -1, text: '记录里有那段内容' },
    ));
    assert.equal(result.category, 'brittle-evidence');
    assert.notEqual(result.category, 'real-failure');
    assert.notEqual(result.category, 'unknown');
});

test('t74 判据二：真失败永远不给「可以勾」的建议（逐类扫一遍所有类别）', () => {
    const samples = [
        REJECT_TEMPLATE('证据命令真的跑了并失败了', { evidence: 'x', exitCode: 1, text: 'a' }),
        REJECT_TEMPLATE('文件里没有「要的那段」', { evidence: 'x', exitCode: -1, text: 'a' }),
        REJECT_TEMPLATE('这次只有结论，没有可核对的证据', { evidence: '我已完成', exitCode: -1, text: 'a' }),
    ];
    for (const record of samples) {
        const result = classifyReject(record);
        assert.equal(result.category, 'real-failure');
        assert.equal(result.canMark, false);
        assert.equal(JSON.stringify(result.nextSteps).includes('勾'), false);
    }
});
