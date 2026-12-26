/**
 * 离线回放脚本的单测（`scripts/sentinel-replay.mjs` + `scripts/accept-replay.mjs`）。
 *
 * ★ 三条硬要求（对应 t30 的验收）：
 *   ① **形状**：diff.jsonl 每条必须有 `sessionId/at/old/new/reason`；
 *   ② **只读守卫**：内容被改写要能查出来（append 不算改写，truncate/改写算）；
 *   ③ **limit / dry-run**：limit 真的截断，dry-run 真的一行都不写。
 *
 * ★ 所有用例都用**临时夹具目录**，一个字节都不碰真账本
 *   （真账本在 ~/.dsh/storages/dsh-goal-contract，是用户的历史数据）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    REPLAY_IDLE_OPTIONS,
    buildRoundsFromAudit,
    compareSnapshots,
    explainDiff,
    isOldDisabled,
    parseArgs,
    readJsonl,
    renderCategoryBar,
    replayIdleAudit,
    replayRouteGate,
    runReplay,
    sha256File,
    snapshotFiles,
    summarize,
} from '../scripts/sentinel-replay.mjs';
import {
    classifyAll,
    collectRejects,
    runAcceptReplay,
    toRejectRecord,
} from '../scripts/accept-replay.mjs';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根：本文件的临时夹具全部落进它的 os-temp，退出时统一整根回收。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/sentinel-replay.test.mjs' });

// ════════════════════════════════════════════════════════════════════════════
// 夹具
// ════════════════════════════════════════════════════════════════════════════

/** 造一个临时目录。 */
function tempDir(tag) {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'replay-' + tag + '-'));
}

/** 写一个 jsonl 文件（每行一个对象）。 */
function writeJsonl(file, rows) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, rows.map((one) => JSON.stringify(one)).join('\n') + (rows.length ? '\n' : ''), 'utf8');
}

/** 造一行 idle-audit（默认：不是空转、有进展计数器）。 */
function auditRow(over = {}) {
    return {
        at: '2026-12-03T10:00:00.000Z',
        sessionId: 's1',
        idle: false,
        why: 'debug:struct-has-own-work',
        milestones: [{ title: 'a', done: true }, { title: 'b', done: false }],
        noProgressRounds: 0,
        lastTextTail: '',
        ...over,
    };
}

/** 造一行 route-gate。 */
function routeRow(over = {}) {
    return {
        at: '2026-12-03T10:00:00.000Z',
        atMs: Date.parse('2026-12-03T10:00:00.000Z'),
        action: 'arm',
        sessionId: 's1',
        key: 'mark:id:k1',
        quote: '这句话没处理',
        reason: 'why=这一轮结束还没处理',
        ...over,
    };
}

/**
 * 造一个完整的夹具老目录（idle-audit + route-gate + ledger）。
 *
 * 三个场景分开、互不影响：
 *   · 会话 s1：8 轮都没进展 ⇒ 层4 长窗会满且燃烧率 1.0 ⇒ 新判定判 idle（用来验 idle 差异）
 *   · 会话 s2：挂起之后**有推进** ⇒ 新口径认为处理了（用来验 route 差异）
 *   · 会话 s3：挂起之后**没推进**、后来结算了 ⇒ 与老口径一致，不该出差异（对照组）
 *
 * @param {string} dir 目录。
 * @returns {string} 同一个目录。
 */
function makeFixture(dir) {
    const T0 = Date.parse('2026-12-03T10:00:00.000Z');
    const iso = (offsetMs) => new Date(T0 + offsetMs).toISOString();

    const rows = [];
    // s1：8 轮无进展
    for (let i = 0; i < 8; i += 1) {
        rows.push(auditRow({
            at: iso(i * 60_000),
            sessionId: 's1',
            idle: false,
            noProgressRounds: i,
        }));
    }
    // s2：第 2 行有推进（计数器 2→0）
    rows.push(auditRow({ at: iso(0), sessionId: 's2', noProgressRounds: 2 }));
    rows.push(auditRow({ at: iso(120_000), sessionId: 's2', noProgressRounds: 0 }));
    // s3：一直没推进
    rows.push(auditRow({ at: iso(0), sessionId: 's3', noProgressRounds: 2 }));
    rows.push(auditRow({ at: iso(120_000), sessionId: 's3', noProgressRounds: 3 }));
    writeJsonl(path.join(dir, 'idle-audit.jsonl'), rows);

    writeJsonl(path.join(dir, 'route-gate.jsonl'), [
        // ① 挂起后**有推进**（s2 在 +120s 推进，这里 +60s 挂起）⇒ 新口径 handled、老口径 dangling ⇒ **出差异**
        routeRow({
            action: 'arm', key: 'mark:id:k-progress', sessionId: 's2',
            quote: '后来其实干了的', at: iso(60_000), atMs: T0 + 60_000,
        }),
        // ② 挂起后没推进、但后来结算了 ⇒ 两边都 handled ⇒ 不出差异（对照组）
        routeRow({
            action: 'arm', key: 'mark:id:k-ok', sessionId: 's3',
            quote: '已经回写结算的那句', at: iso(60_000), atMs: T0 + 60_000,
        }),
        routeRow({ action: 'settle', key: 'mark:id:k-ok', sessionId: 's3', at: iso(180_000) }),
    ]);

    writeJsonl(path.join(dir, 'ledger', 'goal-1.jsonl'), [
        { goalId: 'goal-1', revision: 1, at: 1796000000000, kind: 'reject', reason: '多条证据里有 1 条没通过：· 命令：node x.mjs —— 退出码 1', accept: { index: 0, text: '验收一', evidence: 'node x.mjs', exitCode: 1 } },
        { goalId: 'goal-1', revision: 2, at: 1796000001000, kind: 'reject', reason: '环境问题：依赖没装', accept: { index: 1, text: '验收二', evidence: 'npm i', exitCode: 127 } },
        { goalId: 'goal-1', revision: 3, at: 1796000002000, kind: 'accept', reason: '勾上了', accept: { index: 0, text: '验收一', evidence: 'node y.mjs', exitCode: 0 } },
        { goalId: 'goal-1', revision: 4, at: 1796000003000, kind: 'reject', reason: '看不懂的拒绝原因 xyz', accept: {} },
    ]);
    return dir;
}

// ════════════════════════════════════════════════════════════════════════════
// 一、入参
// ════════════════════════════════════════════════════════════════════════════

test('入参：默认值正确，只读预览默认关', () => {
    const cfg = parseArgs([]);
    assert.equal(cfg.limit, 0, 'limit 默认 0 = 全量');
    assert.equal(cfg.dryRun, false);
    assert.ok(cfg.stateDir.includes('dsh-goal-contract'), '默认指向老账本目录');
    assert.equal(cfg.outDir, path.join('.work', 'sentinel-replay'));
});

test('入参：--limit / --dry-run / --state-dir 都能解析', () => {
    const cfg = parseArgs(['--limit', '20', '--dry-run', '--state-dir', '/tmp/x']);
    assert.equal(cfg.limit, 20);
    assert.equal(cfg.dryRun, true);
    assert.equal(cfg.stateDir, '/tmp/x');
});

test('入参：--limit 传垃圾直接报错（不静默当成 0）', () => {
    assert.throws(() => parseArgs(['--limit', 'abc']), /--limit/);
    assert.throws(() => parseArgs(['--limit', '-3']), /--limit/);
});

// ════════════════════════════════════════════════════════════════════════════
// 二、只读守卫（本单最关键的一条）
// ════════════════════════════════════════════════════════════════════════════

test('只读守卫：一个字节都没动 ⇒ same 且 ok', () => {
    const dir = tempDir('ro-same');
    const file = path.join(dir, 'a.jsonl');
    fs.writeFileSync(file, 'x\ny\n', 'utf8');
    const before = snapshotFiles([file]);
    const after = snapshotFiles([file]);
    const result = compareSnapshots(before, after);
    assert.deepEqual(result.same, [file]);
    assert.deepEqual(result.appendOnly, []);
    assert.deepEqual(result.modified, []);
    assert.equal(result.ok, true);
});

test('只读守卫：宿主自己尾部追加 ⇒ 认作 appendOnly，不算违规', () => {
    const dir = tempDir('ro-append');
    const file = path.join(dir, 'a.jsonl');
    fs.writeFileSync(file, '第一行\n', 'utf8');
    const before = snapshotFiles([file]);
    fs.appendFileSync(file, '第二行（宿主自己写的）\n', 'utf8');
    const after = snapshotFiles([file]);
    const result = compareSnapshots(before, after);
    assert.deepEqual(result.appendOnly, [file], '只有尾部追加才算 appendOnly');
    assert.deepEqual(result.modified, [], '追加不是改写');
    assert.equal(result.ok, true, '宿主自己写不该判成我们违规');
});

test('只读守卫：内容被改写 ⇒ modified 且 ok=false', () => {
    const dir = tempDir('ro-mod');
    const file = path.join(dir, 'a.jsonl');
    fs.writeFileSync(file, '第一行\n', 'utf8');
    const before = snapshotFiles([file]);
    fs.writeFileSync(file, '被改过的第一行\n', 'utf8');   // 同长度也不算数：内容变了
    const after = snapshotFiles([file]);
    const result = compareSnapshots(before, after);
    assert.deepEqual(result.modified, [file]);
    assert.equal(result.ok, false);
});

test('只读守卫：文件被截短 ⇒ modified 且 ok=false', () => {
    const dir = tempDir('ro-trunc');
    const file = path.join(dir, 'a.jsonl');
    fs.writeFileSync(file, 'aaa\nbbb\nccc\n', 'utf8');
    const before = snapshotFiles([file]);
    fs.truncateSync(file, 4);
    const after = snapshotFiles([file]);
    const result = compareSnapshots(before, after);
    assert.deepEqual(result.modified, [file]);
    assert.equal(result.ok, false);
});

test('只读守卫：文件被删掉 ⇒ modified 且 ok=false', () => {
    const dir = tempDir('ro-del');
    const file = path.join(dir, 'a.jsonl');
    fs.writeFileSync(file, 'x\n', 'utf8');
    const before = snapshotFiles([file]);
    fs.unlinkSync(file);
    const after = snapshotFiles([file]);
    const result = compareSnapshots(before, after);
    assert.deepEqual(result.modified, [file]);
    assert.equal(result.ok, false);
});

test('sha256File：同一个文件两次一样；前缀哈希能认出「旧内容没变」', () => {
    const dir = tempDir('sha');
    const file = path.join(dir, 'a.jsonl');
    fs.writeFileSync(file, 'abc', 'utf8');
    const full = sha256File(file);
    assert.equal(sha256File(file), full);
    fs.appendFileSync(file, 'def', 'utf8');
    assert.notEqual(sha256File(file), full, '追加后整文件哈希必须变');
    assert.equal(sha256File(file, { end: 3 }), full, '前 3 字节的哈希应当不变');
});

// ════════════════════════════════════════════════════════════════════════════
// 三、推进标记还原
// ════════════════════════════════════════════════════════════════════════════

test('还原推进：noProgressRounds 变小 ⇒ 这一轮算有推进', () => {
    const rounds = buildRoundsFromAudit([
        auditRow({ at: '2026-12-03T10:00:00.000Z', noProgressRounds: 3 }),
        auditRow({ at: '2026-12-03T10:01:00.000Z', noProgressRounds: 0 }),
    ]);
    assert.equal(rounds[0].advance, false, '第一行没有参照，不算推进');
    assert.equal(rounds[1].advance, true, '3→0 说明这一轮有进展');
    assert.ok(rounds[1].why.some((why) => why.includes('noProgressRounds')));
});

test('还原推进：done 的里程碑变多 ⇒ 这一轮算有推进', () => {
    const rounds = buildRoundsFromAudit([
        auditRow({ milestones: [{ done: true }, { done: false }] }),
        auditRow({ at: '2026-12-03T10:01:00.000Z', milestones: [{ done: true }, { done: true }] }),
    ]);
    assert.equal(rounds[1].advance, true);
    assert.ok(rounds[1].why.some((why) => why.includes('done')));
});

test('还原推进：两条证据都没有 ⇒ 不算推进', () => {
    const rounds = buildRoundsFromAudit([
        auditRow({ noProgressRounds: 2 }),
        auditRow({ at: '2026-12-03T10:01:00.000Z', noProgressRounds: 3 }),
    ]);
    assert.equal(rounds[1].advance, false, '计数器还在涨 = 继续没进展');
});

test('老引擎当时的开关状态：关闭的行能被认出来', () => {
    assert.equal(isOldDisabled({ why: '空转拦截已关掉（设置页那一行没勾）' }), true);
    assert.equal(isOldDisabled({ why: 'debug:struct-has-own-work' }), false);
});

// ════════════════════════════════════════════════════════════════════════════
// 四、差异分类
// ════════════════════════════════════════════════════════════════════════════

test('分类：老引擎关着 ⇒ old-disabled', () => {
    const r = explainDiff({ oldIdle: false, newVerdict: 'idle', layer: 4, fullWindow: true, oldDisabled: true });
    assert.equal(r.explain, 'old-disabled');
    assert.ok(r.note.length > 0);
});

test('分类：新判 waiting 而老判 idle ⇒ waiting-misread（老误报）', () => {
    const r = explainDiff({ oldIdle: true, newVerdict: 'waiting', layer: 1, fullWindow: true, oldDisabled: false });
    assert.equal(r.explain, 'waiting-misread');
});

test('分类：长窗满了的新 idle ⇒ new-stricter；没满 ⇒ data-insufficient', () => {
    assert.equal(explainDiff({ oldIdle: false, newVerdict: 'idle', layer: 4, fullWindow: true, oldDisabled: false }).explain, 'new-stricter');
    assert.equal(explainDiff({ oldIdle: false, newVerdict: 'idle', layer: 4, fullWindow: false, oldDisabled: false }).explain, 'data-insufficient');
});

test('分类：老判 idle、新没判 ⇒ new-laxer；terminal 单独一类', () => {
    assert.equal(explainDiff({ oldIdle: true, newVerdict: 'not-idle', layer: 0, fullWindow: true, oldDisabled: false }).explain, 'new-laxer');
    assert.equal(explainDiff({ oldIdle: true, newVerdict: 'terminal', layer: 2, fullWindow: true, oldDisabled: false }).explain, 'terminal');
});

// ════════════════════════════════════════════════════════════════════════════
// 五、重算 idle-audit：差异形状
// ════════════════════════════════════════════════════════════════════════════

test('重算 idle-audit：差异条目必须有 sessionId/at/old/new/reason', () => {
    const dir = makeFixture(tempDir('idle'));
    const { records } = readJsonl(path.join(dir, 'idle-audit.jsonl'));
    const result = replayIdleAudit(records);
    assert.ok(result.checked > 0, '要有重算过的行');
    assert.ok(result.diffs.length > 0, '夹具是「8 轮没进展」，应当出现差异');
    for (const one of result.diffs) {
        for (const key of ['sessionId', 'at', 'old', 'new', 'reason']) {
            assert.ok(one[key] !== undefined && one[key] !== '', '差异缺字段：' + key);
        }
        assert.ok(['idle', 'not-idle'].includes(one.old), 'old 只能是 idle/not-idle：' + one.old);
        assert.ok(one.note.length > 0, '每条差异都要有一句人话');
    }
});

test('重算 idle-audit：回放参数不再覆盖已删除的层3 判据（无效 selfTalkMin 键不存在，选项为空冻结对象）', () => {
    // ★★ 2026-12-19（t24/t25）：空转内核的层3 证据式重复已整条删除；REPLAY_IDLE_OPTIONS 里
    //   原来那个用于关闭「连续自说自话」的选项已不再被内核消费 ⇒ 无效键已删除，对象保持为空。
    assert.equal(Object.isFrozen(REPLAY_IDLE_OPTIONS), true, '回放选项仍应是冻结对象');
    assert.equal(
        Object.prototype.hasOwnProperty.call(REPLAY_IDLE_OPTIONS, 'selfTalkMin'),
        false,
        '空转内核已删层3：无效的 selfTalkMin 选项必须不存在',
    );
    assert.deepEqual(Object.keys(REPLAY_IDLE_OPTIONS), [], '回放不再覆盖任何判定阈值（空对象）');
    // 造 5 轮「没有用户输入也没有正文」的行：旧层3-③ 已删除，回放不再产出「自说自话」差异。
    const rows = [];
    for (let i = 0; i < 5; i += 1) {
        rows.push(auditRow({
            at: new Date(Date.parse('2026-12-03T10:00:00.000Z') + i * 60_000).toISOString(),
            noProgressRounds: i,
        }));
    }
    const result = replayIdleAudit(rows);
    assert.equal(result.diffs.length, 0, '旧层3 已删除，5 轮不该产出「自说自话」差异');
});

test('重算 idle-audit：老引擎关掉的行不参与比较', () => {
    const rows = [];
    for (let i = 0; i < 8; i += 1) {
        rows.push(auditRow({
            at: new Date(Date.parse('2026-12-03T10:00:00.000Z') + i * 60_000).toISOString(),
            why: '空转拦截已关掉（设置页那一行没勾）',
            noProgressRounds: i,
        }));
    }
    const result = replayIdleAudit(rows);
    assert.equal(result.skippedDisabled, 8);
    assert.equal(result.diffs.length, 0, '关掉的行不该产出差异');
});

test('重算 idle-audit：--limit 真的截断（不是先算完再切）', () => {
    const dir = makeFixture(tempDir('limit'));
    const { records } = readJsonl(path.join(dir, 'idle-audit.jsonl'));
    const total = records.length;
    assert.ok(total >= 10, '夹具本身要有多行（实际 ' + total + '）');
    assert.equal(replayIdleAudit(records, { limit: 3 }).checked, 3);
    assert.equal(replayIdleAudit(records, { limit: 0 }).checked, total);
});

// ════════════════════════════════════════════════════════════════════════════
// 六、重算 route-gate
// ════════════════════════════════════════════════════════════════════════════

test('route-gate：挂起后已推进 ⇒ 差异 old=dangling / new=handled', () => {
    const dir = makeFixture(tempDir('route'));
    const { records: routes } = readJsonl(path.join(dir, 'route-gate.jsonl'));
    const { records: audits } = readJsonl(path.join(dir, 'idle-audit.jsonl'));
    const result = replayRouteGate(routes, audits);
    assert.equal(result.armed, 2, '夹具里有 2 个唯一 arm');
    assert.equal(result.settled, 1);
    assert.equal(result.unsettled, 1);
    assert.equal(result.diffs.length, 1, '只有「未结算但后来推进了」这一条算差异');
    const diff = result.diffs[0];
    assert.equal(diff.kind, 'route');
    assert.equal(diff.old, 'dangling');
    assert.equal(diff.new, 'handled');
    assert.ok(diff.sessionId && diff.at && diff.reason);
    assert.equal(diff.sessionId, 's2', '有推进的是 s2');
});

test('route-gate：同 key 重复 arm 只算一个；superseded 单独计数', () => {
    const routes = [
        routeRow({ action: 'arm', key: 'k1' }),
        routeRow({ action: 'arm', key: 'k1' }),
        routeRow({ action: 'superseded', key: 'k2' }),
    ];
    const result = replayRouteGate(routes, []);
    assert.equal(result.armed, 1, '同 key 重复 arm 只算一个');
    assert.equal(result.superseded, 1);
});

test('route-gate：--limit 截断生效', () => {
    const routes = [routeRow({ action: 'arm', key: 'a' }), routeRow({ action: 'arm', key: 'b' })];
    assert.equal(replayRouteGate(routes, [], { limit: 1 }).armed, 1);
    assert.equal(replayRouteGate(routes, [], { limit: 0 }).armed, 2);
});

// ════════════════════════════════════════════════════════════════════════════
// 七、汇总
// ════════════════════════════════════════════════════════════════════════════

test('汇总：可解释比例不把 data-insufficient 算进分子', () => {
    const summary = summarize({
        idleDiffs: [
            { explain: 'new-stricter', progressEvidence: 'counter+milestone' },
            { explain: 'data-insufficient', progressEvidence: 'milestone-only' },
        ],
        routeDiffs: [{ explain: 'continuation-evidence' }],
        idleResult: { checked: 10, skippedDisabled: 2 },
        routeResult: { armed: 3, settled: 1, unsettled: 2, superseded: 0 },
    });
    assert.equal(summary.totalDiffs, 3);
    assert.equal(summary.explainable, 2, 'data-insufficient 不算可解释');
    assert.equal(summary.explainableRatio, Number((2 / 3).toFixed(4)));
    assert.equal(summary.progressEvidence['counter+milestone'], 1);
    assert.equal(summary.progressEvidence['milestone-only'], 1);
});

test('条形：边界值不越界', () => {
    assert.equal(renderCategoryBar(0, 10).length, 24);
    assert.equal(renderCategoryBar(10, 10).length, 24);
    assert.equal(renderCategoryBar(10, 0).length, 24, 'total=0 时不许炸');
});

// ════════════════════════════════════════════════════════════════════════════
// 八、端到端：dry-run 一行不写；正常跑只写 outDir
// ════════════════════════════════════════════════════════════════════════════

test('端到端：--dry-run 不创建任何输出文件', () => {
    const stateDir = makeFixture(tempDir('e2e-state'));
    const outDir = path.join(tempDir('e2e-out'), 'replay');
    const result = runReplay(['--state-dir', stateDir, '--out-dir', outDir, '--limit', '20', '--dry-run']);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.wrote, [], 'dry-run 不许写文件');
    assert.equal(fs.existsSync(outDir), false, 'dry-run 连目录都不该建');
    assert.ok(result.summary.totalDiffs >= 1, 'dry-run 也要把读数算出来');
});

test('端到端：正常跑只写 outDir 里的 diff.jsonl 与 summary.md', () => {
    const stateDir = makeFixture(tempDir('e2e2-state'));
    const outDir = path.join(tempDir('e2e2-out'), 'replay');
    const result = runReplay(['--state-dir', stateDir, '--out-dir', outDir]);
    assert.equal(result.exitCode, 0);
    const names = fs.readdirSync(outDir).sort();
    assert.deepEqual(names, ['diff.jsonl', 'summary.md'], '只许这两个文件：' + names.join(','));
    // diff.jsonl 每行都能解析
    const lines = fs.readFileSync(path.join(outDir, 'diff.jsonl'), 'utf8').split('\n').filter(Boolean);
    assert.ok(lines.length >= 1);
    for (const line of lines) assert.doesNotThrow(() => JSON.parse(line));
    // summary.md 必须给出条数与比例、只读证明
    const md = fs.readFileSync(path.join(outDir, 'summary.md'), 'utf8');
    assert.ok(md.includes('差异总条数'), 'summary 要给条数');
    assert.ok(md.includes('可解释比例'), 'summary 要给可解释比例');
    assert.ok(md.includes('只读证明'), 'summary 要写只读证明');
    // 老目录一个字节没变
    assert.equal(result.readOnly.ok, true);
});

test('端到端：stateDir 里没有 idle-audit 也不崩（返回 0 条）', () => {
    const stateDir = tempDir('empty-state');
    const outDir = path.join(tempDir('empty-out'), 'replay');
    const result = runReplay(['--state-dir', stateDir, '--out-dir', outDir, '--dry-run']);
    assert.equal(result.exitCode, 0);
    assert.equal(result.summary.checked, 0);
    assert.equal(result.summary.totalDiffs, 0);
});

// ════════════════════════════════════════════════════════════════════════════
// 九、验收回放：reject 分类
// ════════════════════════════════════════════════════════════════════════════

test('reject 提取：只认 kind=reject，字段抄平到分类器要的形状', () => {
    assert.equal(toRejectRecord({ kind: 'accept' }), null, 'accept 不算 reject');
    assert.equal(toRejectRecord(null), null);
    const rec = toRejectRecord({
        goalId: 'g1',
        at: 123,
        revision: 2,
        kind: 'reject',
        reason: '退出码 1',
        accept: { index: 0, text: '验收', evidence: 'node x', exitCode: 1 },
    });
    assert.equal(rec.kind, 'reject');
    assert.equal(rec.reason, '退出码 1');
    assert.equal(rec.accept.exitCode, 1);
    assert.equal(rec._goalId, 'g1');
});

test('reject 收集：只数 reject，跳过其它 kind', () => {
    const dir = makeFixture(tempDir('collect'));
    const result = collectRejects(path.join(dir, 'ledger'));
    assert.equal(result.records.length, 3, '夹具 4 行里 3 行是 reject');
    assert.equal(result.files, 1);
    assert.equal(result.totalLedgerRows, 4);
    assert.equal(result.badLines, 0);
});

test('reject 收集：--limit 生效', () => {
    const dir = makeFixture(tempDir('collect-limit'));
    assert.equal(collectRejects(path.join(dir, 'ledger'), { limit: 2 }).records.length, 2);
});

test('reject 分类：给出分类、置信度、是否占补证次数、三条建议', () => {
    const dir = makeFixture(tempDir('classify'));
    const collected = collectRejects(path.join(dir, 'ledger'));
    const classified = classifyAll(collected.records);
    assert.equal(classified.items.length, 3);
    for (const item of classified.items) {
        assert.ok(item.category.length > 0, '每条都要有分类');
        assert.ok(['high', 'medium', 'low'].includes(item.confidence), '置信度只能是三档：' + item.confidence);
        assert.equal(typeof item.countsAsRetryAttempt, 'boolean');
        assert.ok(item.why.length > 0, '每条分类都要有一句为什么');
        assert.ok(Array.isArray(item.nextSteps), '要给建议');
    }
    // 不可分类的要单独列出来（夹具第 4 行是 {} 空 accept）
    assert.ok(classified.unclassified.length >= 1, '空 accept 应当落 unknown 并进不可分类清单');
    const unknownItem = classified.items.find((one) => one.category === 'unknown');
    assert.ok(unknownItem, '空 accept 必须是 unknown');
});

test('reject 分类：空账本不崩，四类主分类全为 0', () => {
    const classified = classifyAll([]);
    assert.equal(classified.items.length, 0);
    assert.deepEqual(Object.values(classified.mainCategoryCounts), [0, 0, 0, 0]);
    assert.deepEqual(classified.unclassified, []);
});

test('端到端：accept-replay --dry-run 不写盘；正常跑只写两个文件', () => {
    const stateDir = makeFixture(tempDir('accept-e2e'));
    const dryOut = path.join(tempDir('accept-dry'), 'replay');
    const dry = runAcceptReplay(['--state-dir', stateDir, '--out-dir', dryOut, '--dry-run']);
    assert.equal(dry.exitCode, 0);
    assert.deepEqual(dry.wrote, []);
    assert.equal(fs.existsSync(dryOut), false);

    const outDir = path.join(tempDir('accept-out'), 'replay');
    const result = runAcceptReplay(['--state-dir', stateDir, '--out-dir', outDir]);
    assert.equal(result.exitCode, 0);
    const names = fs.readdirSync(outDir).sort();
    assert.deepEqual(names, ['accept-summary.md', 'accept.jsonl'], '只许这两个文件：' + names.join(','));
    const md = fs.readFileSync(path.join(outDir, 'accept-summary.md'), 'utf8');
    assert.ok(md.includes('四类主分类分布'), '要给四类分布');
    assert.ok(md.includes('不可分类清单'), '要给不可分类清单');
    assert.ok(md.includes('只读证明'), '要写只读证明');
    assert.equal(result.summary.readOnlyOk, true);
});
