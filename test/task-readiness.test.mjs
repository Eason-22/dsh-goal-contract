/**
 * 任务联动「已达标·待确认」—— src/task-readiness.js 纯模块测试。
 *
 * 覆盖契约 docs/requirements-reminder-bc-20261226.md §4 / §5.1：
 *   · readCaptainTeam：只读 `.agent-teams/<teamId>/team.json`，按 captainSessionId 选 createdAt 最大的有效团队；
 *     坏 JSON / 缺目录 / 超长 / 缺字段 / 坏候选全部降级不抛；不改盘；
 *   · coverageOf 绑定：m1（里程碑 id）、m1/a1（验收键）、精确里程碑标题 / 验收原文（空白规范化）、
 *     歧义不绑、未知引用忽略、父不传染子、子不传染父；
 *   · 就绪判据：绑定非空且全部 completed 且 verdict 为空或 pass（含质量任务）；failed / cancelled /
 *     needs_revision / reject / pending / in_progress 阻止；一个目标失败不污染另一个；
 *   · 已勾 / 豁免 / 结案 / 非 active / 等待态 / 无可提醒项 → 不提示；
 *   · 证据线索与可执行下一步：长度上限、字段白名单、不泄漏长输出；JSON-safe；不写账本；
 *   · normalize / empty / filter / notice 与 TASK_BINDING_GUIDANCE_TEXT。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    QUALITY_TASK_KINDS,
    TASK_BINDING_GUIDANCE_TEXT,
    TASK_READINESS_ITEM_STATES,
    TASK_READINESS_LABEL,
    TASK_READINESS_MAX_BOUND_TASKS,
    TASK_READINESS_MAX_EXCERPT_CHARS,
    TASK_READINESS_MAX_ID_CHARS,
    TASK_READINESS_MAX_ITEMS,
    TASK_READINESS_MAX_NEXT_STEP_CHARS,
    TASK_READINESS_MAX_SUBJECT_CHARS,
    TASK_READINESS_MAX_TEAM_BYTES,
    TASK_READINESS_MAX_TEAM_FILES,
    TASK_READINESS_MAX_TITLE_CHARS,
    TASK_READINESS_NOTICE_HEADLINE,
    TASK_READINESS_NOTICE_MAX_CODEPOINTS,
    TASK_READINESS_NOTICE_MAX_ITEMS,
    TASK_READINESS_STATE_DIR,
    TASK_READINESS_STATUSES,
    TASK_READINESS_TEAM_FILE,
    TASK_READINESS_VERSION,
    buildTaskReadinessNotice,
    computeTaskReadiness,
    emptyTaskReadiness,
    filterTaskReadinessByMilestoneIds,
    listPendingReadinessTargets,
    normalizeTaskReadinessPayload,
    readCaptainTeam,
} from '../src/task-readiness.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：夹具全部落进它的 os-temp，
// 正常/失败/超时都由共享守卫整根回收；本文件只做只读模块测试，夹具目录由守卫收。
createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/task-readiness.test.mjs' });

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(MODULE_DIR, '..');
const SOURCE = fs.readFileSync(path.join(REPO_ROOT, 'src', 'task-readiness.js'), 'utf8');
const ROOT = 'session-root-1';
const OTHER = 'session-other-2';
const NOW = 1_700_000_000_000;
const json = (value) => JSON.parse(JSON.stringify(value));

// ── 夹具构造 ────────────────────────────────────────────────────────────────

const leaf = (id, claim, extra = {}) => ({
    id,
    claim,
    checks: [],
    judge: 'model',
    rubric: [claim],
    done: false,
    doneAt: 0,
    evidence: '',
    attempts: 0,
    waived: false,
    ...extra,
});

const owner = (id, title, acceptance = []) => ({ id, title, trigger: '', acceptance });

const makeContract = (milestones) => ({ objective: '交付 B+C 提醒能力', allow: ['src/**'], deny: [], milestones });

const BASE_CONTRACT = makeContract([
    owner('m1', '里程碑更新提醒接入统一注入出口', [
        leaf('a1', '里程碑更新提醒'),
        leaf('a2', '已豁免的条目', { waived: true }),
        leaf('a3', '面板显示待确认徽章'),
    ]),
    owner('m2', '面板收成两列'),
    owner('m3', '文档同步', [leaf('a1', 'README 同步')]),
    owner('m4', '回归验证'),
]);

const declareEntry = (contract = BASE_CONTRACT, at = 1) => ({
    goalId: ROOT,
    revision: 1,
    at,
    kind: 'declare',
    state: 'active',
    from: null,
    to: contract,
    reason: '首次声明',
    by: 'model',
});

const acceptLeaf = (milestoneTitle, acceptanceId, claim, { checked = true, at = 2000 } = {}) => ({
    goalId: ROOT,
    revision: 1,
    at,
    kind: 'accept',
    from: BASE_CONTRACT,
    to: BASE_CONTRACT,
    reason: '验收测试记录',
    by: 'model',
    accept: {
        index: 0,
        text: milestoneTitle,
        acceptance: acceptanceId,
        acceptanceText: claim,
        milestone: acceptanceId,
        milestoneText: claim,
        checked,
        evidence: 'evidence',
        exitCode: checked ? 0 : -1,
    },
});

const acceptWhole = (milestoneTitle, { checked = true, at = 2000 } = {}) => ({
    goalId: ROOT,
    revision: 1,
    at,
    kind: 'accept',
    from: BASE_CONTRACT,
    to: BASE_CONTRACT,
    reason: '整条验收',
    by: 'model',
    accept: { index: 0, text: milestoneTitle, checked, evidence: 'e', exitCode: checked ? 0 : -1 },
});

const closedEntry = (milestoneTitle, at = 2500) => ({
    goalId: ROOT,
    revision: 1,
    at,
    kind: 'acceptance-closed',
    closed: { closedAcceptanceTitles: [milestoneTitle], reason: '随旧目标结案', at },
});

const makeTask = (id, coverageOf, extra = {}) => ({
    id,
    subject: `任务 ${id}`,
    kind: 'implementation',
    status: 'completed',
    coverageOf,
    ...extra,
});

const makeTeam = ({ id = 'team-a', captain = ROOT, createdAt = 1000, name = '测试团队', tasks = [] } = {}) => ({
    id,
    name,
    captainSessionId: captain,
    createdAt,
    tasks,
});

const foundRead = (team, overrides = {}) => ({
    ok: true,
    status: 'found',
    reason: '',
    teamId: team.id ?? 'team-a',
    captainSessionId: team.captainSessionId ?? ROOT,
    createdAt: Number.isFinite(Number(team.createdAt)) ? Number(team.createdAt) : 0,
    team,
    scanned: 1,
    skipped: 0,
    readAt: NOW,
    ...overrides,
});

const compute = ({ contract = BASE_CONTRACT, entries = [declareEntry()], tasks = [], team = makeTeam({ tasks }), now = NOW } = {}) => computeTaskReadiness({
    contract,
    entries,
    teamRead: foundRead(team),
    now,
});

const itemOf = (result, key) => result.items.find((one) => one.targetKey === key);

const assertJsonSafe = (value, label = '') => {
    const round = json(value);
    assert.deepEqual(round, value, `${label}: 必须是 JSON-safe（可 roundtrip 且无 undefined/函数/循环）`);
    const walk = (node) => {
        if (node === null || typeof node !== 'object') return;
        const proto = Object.getPrototypeOf(node);
        assert.equal(proto, Array.isArray(node) ? Array.prototype : Object.prototype, `${label}: 必须是普通对象/数组`);
        for (const [key, inner] of Object.entries(node)) {
            assert.notEqual(inner, undefined, `${label}: 字段 ${key} 不得为 undefined`);
            if (Array.isArray(inner)) {
                for (const entry of inner) walk(entry);
            } else if (inner && typeof inner === 'object') {
                walk(inner);
            } else {
                assert.notEqual(typeof inner, 'function', `${label}: 字段 ${key} 不得是函数`);
            }
        }
    };
    walk(value);
};

const workDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-task-readiness-'));

const writeRawTeam = (workspace, teamId, text) => {
    const dir = path.join(workspace, TASK_READINESS_STATE_DIR, teamId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, TASK_READINESS_TEAM_FILE), text, 'utf8');
    return dir;
};

const writeTeam = (workspace, teamId, team) => writeRawTeam(workspace, teamId, JSON.stringify(team));

const snapshotTree = (root) => {
    const out = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else out.push([path.relative(root, full).replaceAll('\\', '/'), fs.readFileSync(full, 'utf8')]);
        }
    };
    walk(root);
    return out.sort((a, b) => (a[0] < b[0] ? -1 : 1));
};

// ── 常量 / 静态边界 ─────────────────────────────────────────────────────────

test('常量与导出：标签 / 状态 / 上限 / 质量任务种类 / 绑定引导逐字', () => {
    assert.equal(TASK_READINESS_STATE_DIR, '.agent-teams');
    assert.equal(TASK_READINESS_TEAM_FILE, 'team.json');
    assert.equal(TASK_READINESS_VERSION, 1);
    assert.equal(TASK_READINESS_LABEL, '已达标·待确认');
    assert.equal(TASK_READINESS_NOTICE_HEADLINE, '【已达标·待确认】');
    assert.deepEqual([...TASK_READINESS_STATUSES], ['ready', 'pending', 'blocked', 'unbound', 'inactive', 'no-team', 'degraded', 'unavailable']);
    assert.deepEqual([...TASK_READINESS_ITEM_STATES], ['ready', 'pending', 'blocked']);
    assert.deepEqual([...QUALITY_TASK_KINDS], ['requirements', 'review', 'verification']);
    assert.equal(TASK_READINESS_MAX_TEAM_FILES, 200);
    assert.equal(TASK_READINESS_MAX_TEAM_BYTES, 4 * 1024 * 1024);
    assert.equal(TASK_READINESS_MAX_ITEMS, 50);
    assert.equal(TASK_READINESS_MAX_BOUND_TASKS, 20);
    assert.equal(TASK_READINESS_MAX_ID_CHARS, 80);
    assert.equal(TASK_READINESS_MAX_TITLE_CHARS, 120);
    assert.equal(TASK_READINESS_MAX_SUBJECT_CHARS, 80);
    assert.equal(TASK_READINESS_MAX_EXCERPT_CHARS, 160);
    assert.equal(TASK_READINESS_MAX_NEXT_STEP_CHARS, 300);
    assert.equal(TASK_READINESS_NOTICE_MAX_ITEMS, 3);
    assert.equal(TASK_READINESS_NOTICE_MAX_CODEPOINTS, 600);

    assert.equal(TASK_BINDING_GUIDANCE_TEXT.startsWith('【任务绑定引导】'), true);
    for (const token of [
        'agent_teams_create_task', 'agent_teams_edit_plan update_task', 'coverageOf',
        '"m1"', '"m1/a1"', '里程碑标题', '验收原文', 'completed', 'requirements / review / verification',
        'verdict 为空或 pass', '已达标·待确认', '不会自动勾选', 'goal_milestone(action:"accept")',
    ]) {
        assert.equal(TASK_BINDING_GUIDANCE_TEXT.includes(token), true, `绑定引导应含 ${token}`);
    }
});

test('静态边界：模块只 import rules/ledger，不含任何写盘 / 账本写 / 自动 accept / 模型调用', () => {
    const imports = [...SOURCE.matchAll(/^import\s+[^;]+from\s+'([^']+)';/gmu)].map((m) => m[1]).sort();
    assert.deepEqual(imports, ['./ledger.js', './rules.js', 'node:fs', 'node:path']);
    for (const forbidden of [
        'writeFileSync', 'appendFileSync', 'mkdirSync', 'renameSync', 'unlinkSync', 'rmSync', 'createWriteStream',
        'ledger.append', 'goal_milestone', 'fetch(', 'child_process', 'execSync', 'spawnSync',
    ]) {
        // goal_milestone 只允许出现在 nextStep / 引导文本字面量里；检测为调用形态（后面紧跟 `(` 且前面不是字符串引号内的提示）不现实 → 这里只检查危险写/执行 API。
        if (forbidden === 'goal_milestone') continue;
        assert.equal(SOURCE.includes(forbidden), false, `模块不得出现 ${forbidden}`);
    }
    assert.equal(/export\s+(async\s+)?function\s+[A-Za-z]*accept/i.test(SOURCE), false);
    assert.equal(SOURCE.includes('auxiliary-model'), false);
});

// ── readCaptainTeam ─────────────────────────────────────────────────────────

test('readCaptainTeam：入参无效 / 无工作区 / 无 .agent-teams 均降级且不抛', () => {
    for (const input of [undefined, null, {}, { sessionId: ROOT }, { workspaceRoot: '   ', sessionId: ROOT }, { workspaceRoot: 42, sessionId: ROOT }]) {
        const read = readCaptainTeam(input);
        assert.equal(read.ok, false);
        assert.equal(read.status, 'degraded');
        assert.equal(read.reason, 'invalid-input');
        assert.equal(read.team, null);
        assert.equal(read.teamId, '');
        assert.equal(read.scanned, 0);
        assertJsonSafe(read, 'invalid-input');
    }
    const missing = readCaptainTeam({ workspaceRoot: path.join(os.tmpdir(), 'definitely-not-here-dsh-task-readiness'), sessionId: ROOT, now: NOW });
    assert.equal(missing.status, 'degraded');
    assert.equal(missing.reason, 'no-workspace');
    assert.equal(missing.readAt, NOW);

    const ws = workDir();
    const relativePath = path.relative(process.cwd(), ws);
    // On Windows the checkout (D: on GitHub runners) and the temp directory
    // (C:) can be on different drives; path.relative() then returns an
    // absolute path. Fall back to a relative path that never leaves the
    // drive so the relative-root guard is exercised on every platform.
    const relativeRoot = path.isAbsolute(relativePath) ? path.join('dsh-relative-path-only', path.basename(ws)) : relativePath;
    const relative = readCaptainTeam({ workspaceRoot: relativeRoot, sessionId: ROOT, now: NOW });
    assert.equal(relative.status, 'degraded');
    assert.equal(relative.reason, 'no-workspace');

    const empty = readCaptainTeam({ workspaceRoot: ws, sessionId: ROOT, now: NOW });
    assert.equal(empty.ok, false);
    assert.equal(empty.status, 'no-team');
    assert.equal(empty.reason, 'no-state-dir');
    assert.equal(empty.team, null);
    assert.equal(empty.scanned, 0);
    assertJsonSafe(empty, 'no-state-dir');

    // `.agent-teams` 是个文件（不是目录）→ 仍按无团队降级，不抛
    const ws2 = workDir();
    fs.writeFileSync(path.join(ws2, TASK_READINESS_STATE_DIR), 'not a dir', 'utf8');
    const asFile = readCaptainTeam({ workspaceRoot: ws2, sessionId: ROOT, now: NOW });
    assert.equal(asFile.status, 'no-team');
    assert.equal(asFile.reason, 'no-state-dir');
});

test('readCaptainTeam：只读当前 captain 的 createdAt 最大有效团队；忽略 archive / 隐藏目录 / 其它 captain', () => {
    const ws = workDir();
    // 非目录条目、隐藏目录、archive、其它 captain 都不得被选中
    fs.mkdirSync(path.join(ws, TASK_READINESS_STATE_DIR), { recursive: true });
    fs.writeFileSync(path.join(ws, TASK_READINESS_STATE_DIR, 'loose-file.json'), '{}', 'utf8');
    writeTeam(ws, 'archive', makeTeam({ id: 'archive', createdAt: 999999, tasks: [makeTask('tx', ['m2'])] }));
    writeTeam(ws, '.hidden', makeTeam({ id: '.hidden', createdAt: 999999 }));
    writeTeam(ws, 'other-captain', makeTeam({ id: 'other-captain', captain: OTHER, createdAt: 999999 }));
    writeTeam(ws, 'older-mine', makeTeam({ id: 'older-mine', createdAt: 100, name: '旧团队' }));
    writeTeam(ws, 'newer-mine', makeTeam({ id: 'newer-mine', createdAt: 500, name: '新团队', tasks: [makeTask('t1', ['m2'])] }));
    writeTeam(ws, 'middle-mine', makeTeam({ id: 'middle-mine', createdAt: 300 }));
    const before = snapshotTree(ws);

    const read = readCaptainTeam({ workspaceRoot: ws, sessionId: ROOT, now: NOW });
    assert.equal(read.ok, true);
    assert.equal(read.status, 'found');
    assert.equal(read.reason, '');
    assert.equal(read.teamId, 'newer-mine');
    assert.equal(read.captainSessionId, ROOT);
    assert.equal(read.createdAt, 500);
    assert.equal(read.team.name, '新团队');
    assert.equal(read.scanned, 4, '只数 mine 的 3 个 + other-captain 的 1 个非隐藏非 archive 目录');
    assert.equal(read.skipped, 0);
    assert.equal(read.readAt, NOW);
    assertJsonSafe(read, 'found');
    assert.deepEqual(snapshotTree(ws), before, 'readCaptainTeam 不得改盘/建文件');

    // 目录里有匹配团队但 JSON 缺 captainSessionId 字符串 → 当坏候选跳过；仍可选到有效的旧团队
    writeRawTeam(ws, 'a-broken', JSON.stringify({ id: 'a-broken', createdAt: 999999, tasks: [] }));
    const read2 = readCaptainTeam({ workspaceRoot: ws, sessionId: ROOT, now: NOW });
    assert.equal(read2.status, 'found');
    assert.equal(read2.teamId, 'newer-mine');
    assert.equal(read2.skipped, 1);
    assert.equal(read2.scanned, 5);
});

test('readCaptainTeam：createdAt 并列取 teamId 字典序最大者；缺失 createdAt 按 0', () => {
    const ws = workDir();
    const a = makeTeam({ id: 'a-team', createdAt: 700 });
    const b = makeTeam({ id: 'b-team', createdAt: 700 });
    const noDate = makeTeam({ id: 'z-team' });
    delete noDate.createdAt;
    writeTeam(ws, 'a-team', a);
    writeTeam(ws, 'b-team', b);
    writeTeam(ws, 'c-team', makeTeam({ id: 'c-team', createdAt: 699 }));
    writeTeam(ws, 'z-team', noDate);
    const read = readCaptainTeam({ workspaceRoot: ws, sessionId: ROOT, now: NOW });
    assert.equal(read.teamId, 'b-team');
    assert.equal(read.createdAt, 700);
    // 把 b-team 改坏 → 选 a-team；z-team（缺失 createdAt 按 0）不会被选中
    writeRawTeam(ws, 'b-team', '{bad');
    const read2 = readCaptainTeam({ workspaceRoot: ws, sessionId: ROOT, now: NOW });
    assert.equal(read2.teamId, 'a-team');
    assert.equal(read2.skipped, 1);
    // 把 a-team/c-team 都改坏 → 只剩 z-team（createdAt 0）有效 → 选中它
    writeRawTeam(ws, 'a-team', '{bad');
    writeRawTeam(ws, 'c-team', '[]');
    const read3 = readCaptainTeam({ workspaceRoot: ws, sessionId: ROOT, now: NOW });
    assert.equal(read3.status, 'found');
    assert.equal(read3.teamId, 'z-team');
    assert.equal(read3.createdAt, 0);
    assert.equal(read3.skipped, 3);
});

test('readCaptainTeam：全部候选坏 JSON / 非对象 / 超长 / 缺文件 / createdAt 非法 → degraded(read-failed)', () => {
    const ws = workDir();
    writeRawTeam(ws, 'bad-json', '{"captainSessionId":');
    writeRawTeam(ws, 'array-root', '[]');
    writeRawTeam(ws, 'bad-created', JSON.stringify({ id: 'bad-created', captainSessionId: ROOT, createdAt: 'yesterday' }));
    writeRawTeam(ws, 'bad-captain', JSON.stringify({ id: 'bad-captain', captainSessionId: 42, createdAt: 1 }));
    // 目录存在但缺 team.json
    fs.mkdirSync(path.join(ws, TASK_READINESS_STATE_DIR, 'no-file'), { recursive: true });
    // 超长（> 4 MiB）：不解析，直接跳过
    fs.mkdirSync(path.join(ws, TASK_READINESS_STATE_DIR, 'too-big'), { recursive: true });
    fs.writeFileSync(path.join(ws, TASK_READINESS_STATE_DIR, 'too-big', TASK_READINESS_TEAM_FILE), Buffer.alloc(TASK_READINESS_MAX_TEAM_BYTES + 1, 0x20));
    const before = snapshotTree(ws);

    const read = readCaptainTeam({ workspaceRoot: ws, sessionId: ROOT, now: NOW });
    assert.equal(read.ok, false);
    assert.equal(read.status, 'degraded');
    assert.equal(read.reason, 'read-failed');
    assert.equal(read.team, null);
    assert.equal(read.scanned, 6);
    assert.equal(read.skipped, 6);
    assertJsonSafe(read, 'all-broken');
    assert.deepEqual(snapshotTree(ws), before, '坏候选也一个字节都不许被改');
});

test('readCaptainTeam：stateDir 固定为工作区内 .agent-teams（t9-F2：自定义 / 越界路径一律降级 invalid-input，不读工作区外）', () => {
    const ws = workDir();
    writeTeam(ws, 'real-team', makeTeam({ id: 'real-team', createdAt: 50 }));
    const outside = path.join(path.dirname(ws), 'outside-state-dir');
    fs.mkdirSync(path.join(outside, 'leak-team'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'leak-team', TASK_READINESS_TEAM_FILE), JSON.stringify(makeTeam({ id: 'leak-team', createdAt: 999999 })), 'utf8');
    const before = snapshotTree(ws);
    for (const stateDir of ['my-teams', '../outside-state-dir', '..\\outside-state-dir', path.join(outside), '.agent-teams/../outside-state-dir', './.agent-teams']) {
        const out = readCaptainTeam({ workspaceRoot: ws, sessionId: ROOT, stateDir, now: NOW });
        assert.equal(out.ok, false, `stateDir=${stateDir}`);
        assert.equal(out.status, 'degraded', `stateDir=${stateDir}`);
        assert.equal(out.reason, 'invalid-input', `stateDir=${stateDir}`);
        assert.equal(out.team, null, `stateDir=${stateDir} 不得读工作区外团队`);
        assert.equal(out.scanned, 0);
        assertJsonSafe(out, 'stateDir-invalid');
    }
    assert.deepEqual(snapshotTree(ws), before, '非法 stateDir 一个字节都不许读改');
    // 显式默认值（含 now 非法 → readAt 0）仍可读
    const explicit = readCaptainTeam({ workspaceRoot: ws, sessionId: ROOT, stateDir: TASK_READINESS_STATE_DIR, now: 'bad' });
    assert.equal(explicit.status, 'found');
    assert.equal(explicit.teamId, 'real-team');
    assert.equal(explicit.readAt, 0);
    const none = readCaptainTeam({ workspaceRoot: ws, sessionId: 'session-nobody', now: NOW });
    assert.equal(none.status, 'no-team');
    assert.equal(none.reason, 'no-matching-team');
});

test('readCaptainTeam：symlink / junction 目录不入选、不计 scanned（t9-F1 守卫）', (t) => {
    const ws = workDir();
    const realDir = writeTeam(ws, 'real-team', makeTeam({ id: 'real-team', createdAt: 5, tasks: [makeTask('t1', ['m2'])] }));
    const linkPath = path.join(ws, TASK_READINESS_STATE_DIR, 'link-team');
    try {
        fs.symlinkSync(realDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
        t.skip(`当前环境不允许创建 symlink/junction：${error?.code ?? error?.message ?? error}`);
        return;
    }
    const dirents = fs.readdirSync(path.join(ws, TASK_READINESS_STATE_DIR), { withFileTypes: true });
    assert.equal(dirents.filter((one) => one.isDirectory()).map((one) => one.name).join(','), 'real-team', '磁盘上真实目录只有 real-team；link-team 是链接不算目录');
    const read = readCaptainTeam({ workspaceRoot: ws, sessionId: ROOT, now: NOW });
    assert.equal(read.ok, true);
    assert.equal(read.status, 'found');
    assert.equal(read.teamId, 'real-team', '选中的必须是真目录，不跟随链接');
    assert.equal(read.scanned, 1, '链接目录不计入候选 / scanned');
    assert.equal(read.skipped, 0);
    assert.equal(read.captainSessionId, ROOT);
    assertJsonSafe(read, 'symlink');
});

// ── listPendingReadinessTargets ─────────────────────────────────────────────

test('listPendingReadinessTargets：父节点 + 未勾未豁免叶子；跳过已勾 / 豁免 / 结案；顺序稳定', () => {
    const fresh = listPendingReadinessTargets(BASE_CONTRACT, [declareEntry()]);
    assert.deepEqual(fresh.map((one) => one.targetKey), ['m1', 'm1/a1', 'm1/a3', 'm2', 'm3', 'm3/a1', 'm4']);
    assert.deepEqual(fresh[0], { targetKey: 'm1', kind: 'milestone', milestoneId: 'm1', acceptanceId: '', title: '里程碑更新提醒接入统一注入出口' });
    assert.deepEqual(fresh[1], { targetKey: 'm1/a1', kind: 'acceptance', milestoneId: 'm1', acceptanceId: 'a1', title: '里程碑更新提醒' });
    assert.equal(fresh.some((one) => one.targetKey === 'm1/a2'), false, '已豁免的叶子不算未处理');
    assert.deepEqual(fresh.find((one) => one.targetKey === 'm2'), { targetKey: 'm2', kind: 'milestone', milestoneId: 'm2', acceptanceId: '', title: '面板收成两列' });

    // 勾掉 m1/a1 → 只剩 a3；父节点仍在（还有未完成子叶）
    const afterA1 = listPendingReadinessTargets(BASE_CONTRACT, [declareEntry(), acceptLeaf('里程碑更新提醒接入统一注入出口', 'a1', '里程碑更新提醒')]);
    assert.deepEqual(afterA1.map((one) => one.targetKey), ['m1', 'm1/a3', 'm2', 'm3', 'm3/a1', 'm4']);

    // 勾掉 m1 下全部未豁免子叶 → 父节点整条完成，不再列出
    const afterAllLeaves = listPendingReadinessTargets(BASE_CONTRACT, [
        declareEntry(),
        acceptLeaf('里程碑更新提醒接入统一注入出口', 'a1', '里程碑更新提醒'),
        acceptLeaf('里程碑更新提醒接入统一注入出口', 'a3', '面板显示待确认徽章'),
    ]);
    assert.deepEqual(afterAllLeaves.map((one) => one.targetKey), ['m2', 'm3', 'm3/a1', 'm4']);

    // 整条勾选父条 → 子叶全完成
    const parentChecked = listPendingReadinessTargets(BASE_CONTRACT, [declareEntry(), acceptWhole('里程碑更新提醒接入统一注入出口')]);
    assert.deepEqual(parentChecked.map((one) => one.targetKey), ['m2', 'm3', 'm3/a1', 'm4']);

    // 只有豁免叶子的里程碑不算未处理
    const onlyWaived = makeContract([owner('w1', '只有豁免项', [leaf('a1', '豁免一', { waived: true })])]);
    assert.deepEqual(listPendingReadinessTargets(onlyWaived, [declareEntry(onlyWaived)]), []);

    // 部分豁免 + 其余全勾 → 也不算未处理
    const partial = makeContract([owner('p1', '部分豁免', [leaf('a1', '做完了'), leaf('a2', '豁免掉', { waived: true })])]);
    const partialEntries = [declareEntry(partial), acceptLeaf('部分豁免', 'a1', '做完了')];
    assert.deepEqual(listPendingReadinessTargets(partial, partialEntries), []);

    // 已结案：整条里程碑跳过
    const closed = listPendingReadinessTargets(BASE_CONTRACT, [declareEntry(), closedEntry('里程碑更新提醒接入统一注入出口')]);
    assert.deepEqual(closed.map((one) => one.targetKey), ['m2', 'm3', 'm3/a1', 'm4']);

    // 回退 id：无 id 的里程碑 / 验收条目按 m{index+1} / a{j+1}
    const noIds = {
        objective: '无 id',
        allow: [],
        deny: [],
        milestones: [
            { title: '无 id 里程碑', trigger: '', acceptance: [{ claim: '无 id 验收', done: false, waived: false }] },
        ],
    };
    const fallback = listPendingReadinessTargets(noIds, [{ kind: 'declare', revision: 1, at: 1, state: 'active', to: noIds }]);
    assert.deepEqual(fallback.map((one) => one.targetKey), ['m1', 'm1/a1']);
    for (const bad of [null, [], 'x', {}]) {
        assert.deepEqual(listPendingReadinessTargets(bad, []), []);
    }
    assert.deepEqual(listPendingReadinessTargets(BASE_CONTRACT, null), fresh, '坏 entries 当空账本，不抛');
});

// ── computeTaskReadiness：活动 / 降级 ────────────────────────────────────────

test('computeTaskReadiness：非 active / 等待态 / 无可提醒项 → inactive；坏输入不抛', () => {
    const readyTeam = makeTeam({ tasks: [makeTask('t1', ['m2'])] });
    const cases = [
        ['无账本（未 started）', []],
        ['paused', [declareEntry(), { kind: 'pause', state: 'paused', at: 5, reason: '用户暂停' }]],
        ['complete', [declareEntry(), { kind: 'complete', state: 'complete', at: 5 }]],
        ['等拍板', [declareEntry(), { kind: 'pause', state: 'paused', at: 5, reason: '等你拍板：需要确认范围' }]],
        ['等确认完成', [declareEntry(), { kind: 'complete-requested', at: 5, request: { status: 'pending', reason: 'done' } }]],
    ];
    for (const [name, entries] of cases) {
        const out = computeTaskReadiness({ contract: BASE_CONTRACT, entries, teamRead: foundRead(readyTeam), now: NOW });
        assert.equal(out.status, 'inactive', `${name} → inactive`);
        assert.deepEqual(out.items, []);
        assert.deepEqual(out.readyKeys, []);
        assert.equal(out.degraded, false);
        assertJsonSafe(out, name);
    }
    for (const input of [undefined, {}, { contract: null, entries: [declareEntry()] }, { contract: BASE_CONTRACT, entries: 'bad' }]) {
        const out = computeTaskReadiness(input);
        assert.equal(out.status, 'inactive');
    }
    // 全部已勾 → 无可提醒项
    const allDone = [
        declareEntry(),
        acceptWhole('里程碑更新提醒接入统一注入出口'),
        acceptWhole('面板收成两列'),
        acceptWhole('文档同步'),
        acceptWhole('回归验证'),
    ];
    const none = computeTaskReadiness({ contract: BASE_CONTRACT, entries: allDone, teamRead: foundRead(readyTeam), now: NOW });
    assert.equal(none.status, 'inactive');
    assert.deepEqual(none.items, []);
});

test('computeTaskReadiness：队读降级映射（null/缺 team → unavailable，no-team，degraded）与 unbound', () => {
    const active = [declareEntry()];
    const unavailable1 = computeTaskReadiness({ contract: BASE_CONTRACT, entries: active, teamRead: null, now: NOW });
    assert.equal(unavailable1.status, 'unavailable');
    assert.equal(unavailable1.degraded, true);
    const unavailable2 = computeTaskReadiness({ contract: BASE_CONTRACT, entries: active, teamRead: { status: 'found', team: null }, now: NOW });
    assert.equal(unavailable2.status, 'unavailable');
    for (const status of ['no-team', 'degraded']) {
        const out = computeTaskReadiness({ contract: BASE_CONTRACT, entries: active, teamRead: { status, team: null }, now: NOW });
        assert.equal(out.status, status);
        assert.equal(out.degraded, status === 'degraded');
        assert.deepEqual(out.items, []);
        assertJsonSafe(out, status);
    }
    const unbound = computeTaskReadiness({
        contract: BASE_CONTRACT,
        entries: active,
        teamRead: foundRead(makeTeam({ id: 'team-u', name: '空团队', createdAt: 123, tasks: [] })),
        now: NOW,
    });
    assert.equal(unbound.status, 'unbound');
    assert.equal(unbound.teamId, 'team-u');
    assert.equal(unbound.teamName, '空团队');
    assert.equal(unbound.teamCreatedAt, 123);
    assert.equal(unbound.generatedAt, NOW);
    assert.deepEqual(unbound.items, []);
    assert.deepEqual(unbound.summary, { items: 0, ready: 0, pending: 0, blocked: 0 });
    assert.deepEqual(unbound.readyKeys, []);
    assert.equal(unbound.degraded, false);
    assert.equal(unbound.truncated, false);
    assertJsonSafe(unbound, 'unbound');

    // tasks 非数组 / coverageOf 非数组 / 未知引用 / 坏任务 → 都不绑定、不抛
    const dirtyTeam = {
        ...makeTeam({ id: 'team-dirty', name: 99, createdAt: 'bad' }),
        tasks: [
            null,
            { id: 123, coverageOf: ['m2'], status: 'completed' },
            { id: 't-bad-cov', coverageOf: 'm2', status: 'completed' },
            { id: 't-unknown', coverageOf: ['不存在', 'm9/a1', '', 42, null, '  '], status: 'completed' },
            { id: '   ', coverageOf: ['m2'], status: 'completed' },
        ],
    };
    const dirty = computeTaskReadiness({
        contract: BASE_CONTRACT,
        entries: active,
        teamRead: { ok: true, status: 'found', teamId: 'team-dirty', createdAt: 0, team: dirtyTeam },
        now: NOW,
    });
    assert.equal(dirty.status, 'unbound');
    assert.equal(dirty.teamName, '');
    assert.deepEqual(dirty.items, []);
    assertJsonSafe(dirty, 'dirty');

    const noTasks = makeTeam({ id: 'team-no-tasks' });
    delete noTasks.tasks;
    const out = computeTaskReadiness({ contract: BASE_CONTRACT, entries: active, teamRead: foundRead(noTasks), now: NOW });
    assert.equal(out.status, 'unbound');
});

// ── computeTaskReadiness：绑定与就绪／阻止 ──────────────────────────────────

test('coverageOf 绑定：里程碑 id / 验收键 / 精确标题 / 精确验收原文 / 空白与 NFC 规范化；歧义不绑、父不传染子', () => {
    // 1) 里程碑 id → 只作用于父节点；m1 仍有未勾子项 a1/a3 ⇒ nodeOnly、不给完整达标标签、不给整条 accept 模板
    const byId = compute({ tasks: [makeTask('t1', ['m1'])] });
    assert.equal(byId.status, 'ready');
    assert.deepEqual(byId.items.map((one) => one.targetKey), ['m1']);
    assert.equal(byId.items[0].kind, 'milestone');
    assert.equal(byId.items[0].state, 'ready');
    assert.equal(byId.items[0].nodeOnly, true);
    assert.deepEqual(byId.items[0].pendingChildKeys, ['m1/a1', 'm1/a3']);
    assert.equal(byId.items[0].label, '', '带未勾子项的父节点不给完整「已达标·待确认」标签');
    assert.equal(byId.items[0].evidenceHints.length, 1, '节点绑定的通过记录仍作证据线索保留');
    assert.equal(byId.items[0].nextStep.includes('节点 m1 的绑定任务已通过'), true);
    assert.equal(byId.items[0].nextStep.includes(TASK_READINESS_LABEL), false, 't11-F3：父节点 canonical nextStep 不带「已达标·待确认」括号注记');
    assert.equal(byId.items[0].nextStep.includes('不要直接 accept 整个里程碑节点'), true);
    assert.equal(byId.items[0].nextStep.includes('goal_milestone(action:"accept", milestoneId:"m1"'), false, '不得给整条里程碑 accept 模板');
    assert.equal(byId.items[0].nextStep.includes('m1/a1') && byId.items[0].nextStep.includes('m1/a3'), true);
    assert.deepEqual(byId.readyKeys, ['m1'], 'state 仍 ready（planner 以 ready 状态提醒一次）');
    assert.equal(itemOf(byId, 'm1/a1'), undefined, '父级绑定不传染子验收条目');
    // 独立里程碑（无子项）仍给完整标签与原 accept 模板，nodeOnly=false / pendingChildKeys=[]
    const standalone = compute({ tasks: [makeTask('t1', ['m2'])] });
    assert.equal(standalone.items[0].nodeOnly, false);
    assert.deepEqual(standalone.items[0].pendingChildKeys, []);
    assert.equal(standalone.items[0].label, TASK_READINESS_LABEL);
    assert.equal(standalone.items[0].nextStep.includes('goal_milestone(action:"accept", milestoneId:"m2"'), true);
    // 父节点只剩一个未勾子项时 pendingChildKeys 只列剩余项
    const parentAfterA1 = compute({
        entries: [declareEntry(), acceptLeaf('里程碑更新提醒接入统一注入出口', 'a1', '里程碑更新提醒')],
        tasks: [makeTask('t1', ['m1'])],
    });
    assert.equal(parentAfterA1.items[0].nodeOnly, true);
    assert.deepEqual(parentAfterA1.items[0].pendingChildKeys, ['m1/a3']);
    assert.equal(parentAfterA1.items[0].label, '');
    // 叶子保持原样：nodeOnly=false、完整标签、带 acceptanceId 的 accept 模板
    const leafOnly = compute({ tasks: [makeTask('t1', ['m1/a1'])] });
    assert.equal(leafOnly.items[0].nodeOnly, false);
    assert.deepEqual(leafOnly.items[0].pendingChildKeys, []);
    assert.equal(leafOnly.items[0].label, TASK_READINESS_LABEL);

    // 2) 验收键 m1/a1 → 只作用于叶子
    const byKey = compute({ tasks: [makeTask('t1', ['m1/a1'])] });
    assert.deepEqual(byKey.items.map((one) => one.targetKey), ['m1/a1']);
    assert.equal(byKey.items[0].kind, 'acceptance');
    assert.equal(byKey.items[0].milestoneId, 'm1');
    assert.equal(byKey.items[0].acceptanceId, 'a1');
    assert.equal(byKey.items[0].title, '里程碑更新提醒');
    assert.equal(byKey.items[0].nextStep.includes('acceptanceId:"a1"'), true);
    assert.equal(itemOf(byKey, 'm1'), undefined, '子绑定不点亮父节点');

    // 3) 精确里程碑标题（仅首尾空白不同也算精确）
    const byTitle = compute({ tasks: [makeTask('t1', ['  面板收成两列  '])] });
    assert.deepEqual(byTitle.items.map((one) => one.targetKey), ['m2']);

    // 4) 精确验收原文（claim）
    const byClaim = compute({ tasks: [makeTask('t1', ['面板显示待确认徽章'])] });
    assert.deepEqual(byClaim.items.map((one) => one.targetKey), ['m1/a3']);
    assert.equal(byClaim.items[0].state, 'ready');

    // 5) 空白规范化：契约标题里有连续空白 / 不同换行，coverageOf 用单空格 → 精确命中
    const spaced = makeContract([
        owner('m1', '面板  收成\n两列', []),
        owner('m2', '另一个  里程碑', []),
    ]);
    const spacedEntries = [declareEntry(spaced)];
    const bySpaced = computeTaskReadiness({
        contract: spaced,
        entries: spacedEntries,
        teamRead: foundRead(makeTeam({ tasks: [makeTask('t1', ['面板 收成 两列'])] })),
        now: NOW,
    });
    assert.deepEqual(bySpaced.items.map((one) => one.targetKey), ['m1']);

    // 6) NFC 规范化：契约用分解形式（e + 组合重音），coverageOf 用预组合形式
    const nfc = makeContract([owner('m1', 'Caf\u00e9 交付', [])]);
    const nfcOut = computeTaskReadiness({
        contract: nfc,
        entries: [declareEntry(nfc)],
        teamRead: foundRead(makeTeam({ tasks: [makeTask('t1', ['Cafe\u0301 交付'])] })),
        now: NOW,
    });
    assert.deepEqual(nfcOut.items.map((one) => one.targetKey), ['m1']);

    // 7) 大小写敏感：标题 / id 不做大小写折叠
    const caseOut = compute({ tasks: [makeTask('t1', ['M2'])] });
    assert.equal(caseOut.status, 'unbound');

    // 8) 歧义：两个未处理里程碑标题相同 → 不绑任何目标
    const ambiguous = makeContract([owner('m1', '重复标题', []), owner('m2', '重复标题', [])]);
    const amb = computeTaskReadiness({
        contract: ambiguous,
        entries: [declareEntry(ambiguous)],
        teamRead: foundRead(makeTeam({ tasks: [makeTask('t1', ['重复标题'])] })),
        now: NOW,
    });
    assert.equal(amb.status, 'unbound');
    assert.deepEqual(amb.items, []);

    // 9) 父子同名也不猜：标题同时命中里程碑与验收原文 → 歧义不绑
    const dupParentChild = makeContract([owner('m1', '同名事项', [leaf('a1', '同名事项')])]);
    const dup = computeTaskReadiness({
        contract: dupParentChild,
        entries: [declareEntry(dupParentChild)],
        teamRead: foundRead(makeTeam({ tasks: [makeTask('t1', ['同名事项'])] })),
        now: NOW,
    });
    assert.equal(dup.status, 'unbound');

    // 10) 未知引用忽略，不影响同一任务里的有效引用
    const mixed = compute({ tasks: [makeTask('t1', ['别的目标', 'm2', 'm1/a1', 'm1/a1', 'm2'])] });
    assert.deepEqual(mixed.items.map((one) => one.targetKey).sort(), ['m1/a1', 'm2'].sort());
    for (const item of mixed.items) {
        assert.equal(item.tasks.length, 1, '同一任务重复引用同一目标只算一次');
    }
    // 同一目标多个任务
    const multi = compute({ tasks: [makeTask('t1', ['m2']), makeTask('t2', ['m2'])] });
    assert.equal(multi.items.length, 1);
    assert.deepEqual(multi.items[0].tasks.map((one) => one.id), ['t1', 't2']);
    assert.equal(multi.items[0].evidenceHints.length, 2);
});

test('就绪判据：completed 且 verdict 为空或 pass 才 passed；needs_revision / reject / 失败 / 取消 / 未完成阻止；质量任务标记', () => {
    const scenarios = [
        // [taskExtra, expectedOutcome, expectedReason]
        [{ status: 'completed' }, 'passed', ''],
        [{ status: 'completed', verdict: 'pass' }, 'passed', ''],
        [{ status: 'completed', verdict: '   ' }, 'passed', ''],
        [{ status: 'completed', verdict: null }, 'passed', ''],
        [{ status: 'completed', verdict: 'needs_revision' }, 'blocked', 'verdict-not-pass'],
        [{ status: 'completed', verdict: 'reject' }, 'blocked', 'verdict-not-pass'],
        [{ status: 'completed', verdict: 'other' }, 'blocked', 'verdict-not-pass'],
        [{ status: 'completed', verdict: 42 }, 'blocked', 'verdict-not-pass'],
        [{ status: 'failed', verdict: 'pass' }, 'blocked', 'task-failed'],
        [{ status: 'cancelled' }, 'blocked', 'task-cancelled'],
        [{ status: 'pending' }, 'pending', 'not-completed'],
        [{ status: 'claimed' }, 'pending', 'not-completed'],
        [{ status: 'in_progress' }, 'pending', 'not-completed'],
        [{ status: 'weird' }, 'pending', 'not-completed'],
        [{ status: '' }, 'pending', 'not-completed'],
        [{ status: 'completed', verdict: 'PASS' }, 'blocked', 'verdict-not-pass'],
    ];
    for (const [extra, outcome, reason] of scenarios) {
        const result = compute({ tasks: [makeTask('t1', ['m4'], extra)] });
        const item = itemOf(result, 'm4');
        assert.ok(item, `${JSON.stringify(extra)} 应产生 m4 项`);
        const expectedState = outcome === 'passed' ? 'ready' : (outcome === 'blocked' ? 'blocked' : 'pending');
        assert.equal(item.state, expectedState, `${JSON.stringify(extra)} → ${expectedState}`);
        assert.equal(item.tasks[0].outcome, outcome, `${JSON.stringify(extra)} outcome`);
        assert.equal(item.tasks[0].reason, reason, `${JSON.stringify(extra)} reason`);
        assert.equal(item.label, outcome === 'passed' ? TASK_READINESS_LABEL : '', `${JSON.stringify(extra)} label`);
        assert.equal(result.status, expectedState);
        if (outcome !== 'passed') {
            assert.equal(result.readyKeys.includes('m4'), false);
            assert.equal(item.evidenceHints.length, 0, '非 ready 不给证据线索');
            assert.equal(item.nextStep.includes('action:"accept"'), false);
            assert.equal(item.nextStep.includes(TASK_READINESS_LABEL), false, '阻止/待完成文案不出现达标标签');
        }
        assertJsonSafe(result, JSON.stringify(extra));
    }

    // 质量任务标记与 verdict 规则
    const quality = [
        ['requirements', 'completed', 'pass', 'passed'],
        ['requirements', 'completed', undefined, 'passed'],
        ['requirements', 'completed', 'needs_revision', 'blocked'],
        ['review', 'completed', 'pass', 'passed'],
        ['review', 'completed', '', 'passed'],
        ['review', 'completed', 'needs_revision', 'blocked'],
        ['review', 'completed', 'reject', 'blocked'],
        ['verification', 'completed', 'pass', 'passed'],
        ['verification', 'completed', undefined, 'passed'],
        ['verification', 'completed', 'needs_revision', 'blocked'],
        ['implementation', 'completed', undefined, 'passed'],
        ['repair', 'completed', 'pass', 'passed'],
        ['work', 'completed', 'reject', 'blocked'],
    ];
    for (const [kind, status, verdict, expected] of quality) {
        const extra = { kind, status };
        if (verdict !== undefined) extra.verdict = verdict;
        const result = compute({ tasks: [makeTask('t1', ['m4'], extra)] });
        const task = itemOf(result, 'm4').tasks[0];
        assert.equal(task.quality, QUALITY_TASK_KINDS.includes(kind));
        assert.equal(task.outcome, expected, `${kind}/${status}/${verdict}`);
        assert.equal(itemOf(result, 'm4').state, expected === 'passed' ? 'ready' : 'blocked');
    }
    // 任务缺省字段不崩：缺 kind / subject / status → pending；缺 id 的任务被忽略
    const sparse = compute({
        tasks: [
            { id: 't-sparse', coverageOf: ['m2'] },
            { coverageOf: ['m4'], status: 'completed' },
            makeTask('t-ok', ['m4']),
        ],
    });
    assert.equal(itemOf(sparse, 'm2').state, 'pending');
    assert.equal(itemOf(sparse, 'm2').tasks[0].kind, '');
    assert.equal(itemOf(sparse, 'm2').tasks[0].subject, '');
    assert.equal(itemOf(sparse, 'm2').tasks[0].quality, false);
    assert.deepEqual(itemOf(sparse, 'm4').tasks.map((one) => one.id), ['t-ok']);
});

test('聚合：同目标一票否决；失败任务只阻止自己的目标，不污染其它 ready；全局 status 与 readyKeys', () => {
    // 同目标 t1 passed + t2 failed → blocked
    const veto = compute({ tasks: [makeTask('t1', ['m2']), makeTask('t2', ['m2'], { status: 'failed' })] });
    assert.equal(veto.status, 'blocked');
    assert.equal(itemOf(veto, 'm2').state, 'blocked');
    assert.deepEqual(itemOf(veto, 'm2').tasks.map((one) => [one.id, one.outcome]), [['t1', 'passed'], ['t2', 'blocked']]);
    assert.equal(itemOf(veto, 'm2').evidenceHints.length, 0);

    // 同目标 passed + pending → pending
    const waiting = compute({ tasks: [makeTask('t1', ['m2']), makeTask('t2', ['m2'], { status: 'in_progress' })] });
    assert.equal(waiting.status, 'pending');
    assert.equal(itemOf(waiting, 'm2').state, 'pending');
    assert.equal(itemOf(waiting, 'm2').label, '');

    // passed + completed needs_revision → blocked
    const reviewBlocked = compute({
        tasks: [
            makeTask('t1', ['m3'], { kind: 'review', verdict: 'pass' }),
            makeTask('t2', ['m3'], { kind: 'review', verdict: 'needs_revision' }),
        ],
    });
    assert.equal(itemOf(reviewBlocked, 'm3').state, 'blocked');

    // m2 ready + m4 blocked：全局 blocked，但 m2 仍 ready 且只在 m2 给标签/线索
    const mixed = compute({
        tasks: [
            makeTask('t1', ['m2']),
            makeTask('t2', ['m4'], { kind: 'review', status: 'failed', verdict: 'needs_revision' }),
        ],
    });
    assert.equal(mixed.status, 'blocked');
    assert.deepEqual(mixed.readyKeys, ['m2']);
    assert.deepEqual(mixed.items.map((one) => [one.targetKey, one.state, one.label]), [
        ['m2', 'ready', TASK_READINESS_LABEL],
        ['m4', 'blocked', ''],
    ]);
    assert.deepEqual(mixed.summary, { items: 2, ready: 1, pending: 0, blocked: 1 });
    assert.equal(mixed.summary.ready, 1);
    assert.equal(mixed.summary.blocked, 1);
    assert.equal(mixed.summary.pending, 0);
    assert.equal(itemOf(mixed, 'm2').evidenceHints.length, 1);
    assert.equal(itemOf(mixed, 'm2').evidenceHints[0].taskId, 't1');

    // 只有 pending → 全局 pending，readyKeys 空
    const pendingOnly = compute({ tasks: [makeTask('t1', ['m3/a1'], { status: 'in_progress' })] });
    assert.equal(pendingOnly.status, 'pending');
    assert.deepEqual(pendingOnly.readyKeys, []);
    assert.deepEqual(pendingOnly.summary, { items: 1, ready: 0, pending: 1, blocked: 0 });

    // 只有 blocked → 全局 blocked
    const blockedOnly = compute({ tasks: [makeTask('t1', ['m3/a1'], { status: 'failed' })] });
    assert.equal(blockedOnly.status, 'blocked');
    assert.deepEqual(blockedOnly.readyKeys, []);
    assert.deepEqual(blockedOnly.summary, { items: 1, ready: 0, pending: 0, blocked: 1 });

    // 混合 ready + pending → 全局 ready（没有 blocked），readyKeys 只含 ready 的
    const readyAndPending = compute({ tasks: [makeTask('t1', ['m2']), makeTask('t2', ['m4'], { status: 'pending' })] });
    assert.equal(readyAndPending.status, 'ready');
    assert.deepEqual(readyAndPending.readyKeys, ['m2']);
    assert.deepEqual(readyAndPending.summary, { items: 2, ready: 1, pending: 1, blocked: 0 });
    assertJsonSafe(mixed, 'mixed');
});

test('已勾 / 豁免 / 结案 / 仍 active 的未处理目标：绑定到已处理目标的引用被忽略；其余目标不受影响', () => {
    const entries = [
        declareEntry(),
        acceptLeaf('里程碑更新提醒接入统一注入出口', 'a1', '里程碑更新提醒'),
    ];
    // m1/a1 已勾 → 即使有通过任务绑定也不出项；m1 父节点仍 pending，可被 m1 级绑定
    const out = compute({ entries, tasks: [makeTask('t1', ['m1/a1']), makeTask('t2', ['m1'])] });
    assert.deepEqual(out.items.map((one) => one.targetKey), ['m1']);
    assert.equal(itemOf(out, 'm1').state, 'ready');

    // 只绑已勾项 → unbound
    const onlyChecked = compute({ entries, tasks: [makeTask('t1', ['m1/a1'])] });
    assert.equal(onlyChecked.status, 'unbound');

    // 绑已豁免的 a2 → 忽略
    const waived = compute({ tasks: [makeTask('t1', ['m1/a2'])] });
    assert.equal(waived.status, 'unbound');

    // 独立里程碑 m2 已勾 → 忽略；m4 仍可 ready
    const doneM2 = compute({
        entries: [declareEntry(), acceptWhole('面板收成两列')],
        tasks: [makeTask('t1', ['m2']), makeTask('t2', ['m4'])],
    });
    assert.deepEqual(doneM2.items.map((one) => one.targetKey), ['m4']);
    assert.equal(doneM2.status, 'ready');

    // 已结案 m1 → 绑定 m1 / m1/a1 都被忽略，只剩 m4
    const closedOne = compute({
        entries: [declareEntry(), closedEntry('文档同步')],
        tasks: [makeTask('t1', ['m3']), makeTask('t2', ['m3/a1']), makeTask('t3', ['m4'])],
    });
    assert.deepEqual(closedOne.items.map((one) => one.targetKey), ['m4']);

    // 账本与契约一个字节都不改（compute 只读）
    const frozenEntries = json(entries);
    const frozenContract = json(BASE_CONTRACT);
    const run = computeTaskReadiness({ contract: BASE_CONTRACT, entries, teamRead: foundRead(makeTeam({ tasks: [makeTask('t1', ['m2'])] })), now: NOW });
    assert.equal(run.status, 'ready');
    assert.deepEqual(json(entries), frozenEntries);
    assert.deepEqual(json(BASE_CONTRACT), frozenContract);
});

// ── 证据线索 / 下一步 / 上限 ────────────────────────────────────────────────

test('证据线索与下一步：绑定任务通过记录、字段白名单、长度上限、不泄漏长输出；非 ready 不可执行 accept', () => {
    const longSubject = '任务主题'.repeat(60);
    const secretTail = 'SECRET-TAIL-不应出现在输出里-1234567890';
    const longOutput = `第一段  输出\n\n包含   多余空白 ${'甲'.repeat(200)} ${secretTail}`;
    const rawTask = makeTask('t2', ['m2'], {
        kind: 'implementation',
        subject: longSubject,
        verdict: 'pass',
        output: longOutput,
        acceptanceResults: [{ criterion: 'c', status: 'passed' }],
        commandsRun: [{ command: 'node --test', status: 'passed' }],
        changedPaths: ['src/task-readiness.js'],
        findings: [{ id: 'f1', note: '不应作为证据线索字段' }],
    });
    const result = compute({ tasks: [rawTask] });
    const item = itemOf(result, 'm2');
    assert.equal(item.state, 'ready');
    assert.equal(item.label, '已达标·待确认');
    assert.equal(item.tasks.length, 1);
    const hint = item.evidenceHints[0];
    assert.equal(hint.kind, 'team-task');
    assert.equal(hint.teamId, 'team-a');
    assert.equal(hint.path, '.agent-teams/team-a/team.json');
    assert.equal(hint.pointer, 'tasks[id=t2]');
    assert.equal(hint.taskId, 't2');
    assert.equal(hint.taskKind, 'implementation');
    assert.equal(hint.status, 'completed');
    assert.equal(hint.verdict, 'pass');
    assert.deepEqual(hint.fields, ['output', 'acceptanceResults', 'commandsRun', 'changedPaths']);
    assert.equal(Array.from(hint.outputExcerpt).length, TASK_READINESS_MAX_EXCERPT_CHARS);
    assert.equal(hint.outputExcerpt.includes('第一段 输出 包含 多余空白'), true, '空白被折叠');
    assert.equal(hint.outputExcerpt.endsWith('…'), true);
    assert.equal(hint.outputExcerpt.includes(secretTail), false, '长输出尾部不得泄漏');
    assert.equal(Array.from(item.tasks[0].subject).length, TASK_READINESS_MAX_SUBJECT_CHARS);
    assert.equal(item.tasks[0].subject.endsWith('…'), true);
    assert.equal(item.tasks[0].verdict, 'pass');
    assert.equal(JSON.stringify(result).includes(secretTail), false);
    assert.equal(JSON.stringify(result).includes('findings'), false);
    assert.equal(Array.from(item.nextStep).length <= TASK_READINESS_MAX_NEXT_STEP_CHARS, true);
    assert.equal(item.nextStep.includes('goal_milestone(action:"accept", milestoneId:"m2", evidence:'), true);
    assert.equal(item.nextStep.includes('t2'), true);
    assert.equal(item.nextStep.includes('仍按既有判据判定'), true);
    assertJsonSafe(result, 'evidence');

    // 验收叶子 ready 的 nextStep 带 acceptanceId
    const leafReady = compute({ tasks: [makeTask('t1', ['m1/a1'])] });
    assert.equal(itemOf(leafReady, 'm1/a1').nextStep.includes('milestoneId:"m1", acceptanceId:"a1"'), true);

    // 无 output / 空字段 → excerpt 空、fields []
    const bare = compute({ tasks: [makeTask('t1', ['m4'], { output: '   ', acceptanceResults: [], commandsRun: [], changedPaths: [] })] });
    const bareItem = itemOf(bare, 'm4');
    assert.equal(bareItem.evidenceHints[0].outputExcerpt, '');
    assert.deepEqual(bareItem.evidenceHints[0].fields, []);
    assert.equal(bareItem.nextStep.includes('t1'), true);

    // pending / blocked 的 nextStep
    const pendingItem = itemOf(compute({ tasks: [makeTask('t1', ['m2'], { status: 'in_progress' })] }), 'm2');
    assert.equal(pendingItem.nextStep, '尚未达标：等待绑定任务完成（t1）。');
    const blockedItem = itemOf(compute({ tasks: [makeTask('t1', ['m2'], { status: 'failed', verdict: 'needs_revision' })] }), 'm2');
    assert.equal(blockedItem.nextStep, '被阻止：绑定任务未通过或已失败（t1）。');

    // 多条任务 / 多目标：ready 的 nextStep 引用自己的通过任务
    const multi = compute({ tasks: [makeTask('t2', ['m1/a3']), makeTask('t1', ['m1/a3']), makeTask('t9', ['m4'], { status: 'pending' })] });
    assert.equal(itemOf(multi, 'm1/a3').nextStep.includes('t2、t1'), true);
    assert.equal(itemOf(multi, 'm1/a3').evidenceHints.map((one) => one.taskId).join(','), 't2,t1');
});

test('上限与截断：单目标 >20 任务（阻止仍可见）、>50 目标、码点安全截断', () => {
    const tasks = [];
    for (let i = 1; i <= 22; i += 1) tasks.push(makeTask(`t${String(i).padStart(2, '0')}`, ['m2']));
    const many = compute({ tasks });
    const item = itemOf(many, 'm2');
    assert.equal(item.state, 'ready', '状态按全部绑定任务算');
    assert.equal(item.tasks.length, TASK_READINESS_MAX_BOUND_TASKS);
    assert.equal(item.evidenceHints.length, TASK_READINESS_MAX_BOUND_TASKS);
    assert.equal(many.truncated, true);
    assertJsonSafe(many, 'many-tasks');

    // 第 22 个任务失败（不在 payload 前 20 条里，但仍绑定着这个目标）→ 必须 blocked，不得被截断掩盖
    const blockedTailTasks = tasks.map((one) => ({ ...one }));
    blockedTailTasks[21] = makeTask('t22', ['m2'], { status: 'failed' });
    const blockedTail = compute({ tasks: blockedTailTasks });
    assert.equal(itemOf(blockedTail, 'm2').state, 'blocked');
    assert.equal(blockedTail.status, 'blocked');

    // 52 个目标 → items 截到 50，truncated true，readyKeys 只列保留项
    const owners = [];
    const ids = [];
    for (let i = 1; i <= 52; i += 1) {
        const id = `m${i}`;
        owners.push(owner(id, `里程碑 ${i}`, []));
        ids.push(id);
    }
    const big = makeContract(owners);
    const bigOut = computeTaskReadiness({
        contract: big,
        entries: [declareEntry(big)],
        teamRead: foundRead(makeTeam({ id: 'big-team', tasks: [makeTask('t1', ids)] })),
        now: NOW,
    });
    assert.equal(bigOut.status, 'ready');
    assert.equal(bigOut.items.length, TASK_READINESS_MAX_ITEMS);
    assert.equal(bigOut.truncated, true);
    assert.equal(bigOut.summary.items, TASK_READINESS_MAX_ITEMS);
    assert.equal(bigOut.readyKeys.length, TASK_READINESS_MAX_ITEMS);
    assert.equal(bigOut.items[0].targetKey, 'm1');
    assert.equal(bigOut.items.at(-1).targetKey, 'm50');

    // emoji（代理对）截断：标题 / 输出摘录按码点，不留下半个 surrogate
    const emojiTitle = '🚀'.repeat(130);
    const emojiContract = makeContract([owner('m1', emojiTitle, [])]);
    const emojiOut = computeTaskReadiness({
        contract: emojiContract,
        entries: [declareEntry(emojiContract)],
        teamRead: foundRead(makeTeam({ tasks: [makeTask('t1', ['m1'], { output: '😀'.repeat(200) })] })),
        now: NOW,
    });
    const eItem = emojiOut.items[0];
    assert.equal(Array.from(eItem.title).length, TASK_READINESS_MAX_TITLE_CHARS);
    assert.equal(eItem.title.includes('\uFFFD'), false);
    assert.equal(Array.from(eItem.evidenceHints[0].outputExcerpt).length, TASK_READINESS_MAX_EXCERPT_CHARS);
    assert.equal(eItem.evidenceHints[0].outputExcerpt.includes('\uFFFD'), false);
    assert.equal(eItem.evidenceHints[0].outputExcerpt.endsWith('…'), true);
    // 超长 id：payload 截断但绑定用原始 id 仍命中
    const longId = `t-${'x'.repeat(120)}`;
    const longIdOut = compute({ tasks: [makeTask(longId, ['m2'])] });
    assert.equal(itemOf(longIdOut, 'm2').state, 'ready');
    assert.equal(Array.from(itemOf(longIdOut, 'm2').tasks[0].id).length, TASK_READINESS_MAX_ID_CHARS);
    assert.equal(Array.from(itemOf(longIdOut, 'm2').tasks[0].id).length <= TASK_READINESS_MAX_SUBJECT_CHARS, true);
    assertJsonSafe(bigOut, 'big');
});

// ── 归一化 / 空对象 / 过滤 / 提醒文本 ───────────────────────────────────────

test('emptyTaskReadiness：允许的降级状态、默认值、meta 裁剪；非法状态回落 unavailable', () => {
    for (const status of ['unavailable', 'inactive', 'no-team', 'degraded', 'unbound']) {
        const out = emptyTaskReadiness(status);
        assert.equal(out.status, status);
        assert.equal(out.version, 1);
        assert.deepEqual(out.items, []);
        assert.deepEqual(out.readyKeys, []);
        assert.deepEqual(out.summary, { items: 0, ready: 0, pending: 0, blocked: 0 });
        assert.equal(out.degraded, status === 'degraded' || status === 'unavailable');
        assert.equal(out.truncated, false);
        assertJsonSafe(out, status);
    }
    for (const bad of ['ready', 'pending', 'blocked', 'weird', '', null, 42]) {
        const out = emptyTaskReadiness(bad);
        assert.equal(out.status, 'unavailable');
        assert.equal(out.degraded, true);
    }
    const meta = emptyTaskReadiness('degraded', { teamId: 'x'.repeat(200), teamName: '名'.repeat(200), teamCreatedAt: 123 });
    assert.equal(Array.from(meta.teamId).length, TASK_READINESS_MAX_ID_CHARS);
    assert.equal(Array.from(meta.teamName).length, 80);
    assert.equal(meta.teamCreatedAt, 123);
    assert.equal(emptyTaskReadiness('no-team', { teamCreatedAt: 'bad' }).teamCreatedAt, 0);
    assertJsonSafe(emptyTaskReadiness(null, null), 'null-meta');
});

test('normalizeTaskReadinessPayload：幂等、坏形状降级、白名单/裁剪、标签强制、active status 重算', () => {
    const good = compute({
        tasks: [
            makeTask('t1', ['m2', 'm1/a1'], { output: '输出原文', acceptanceResults: [{ criterion: 'x' }] }),
            makeTask('t2', ['m4'], { status: 'pending' }),
        ],
    });
    assert.deepEqual(normalizeTaskReadinessPayload(good), good, '合法输出应幂等');
    assert.deepEqual(normalizeTaskReadinessPayload(json(good)), good);

    for (const bad of [null, undefined, [], 'x', 42, true, { items: 'nope' }]) {
        const out = normalizeTaskReadinessPayload(bad);
        assert.equal(out.status, 'unavailable');
        assert.deepEqual(out.items, []);
        assertJsonSafe(out, 'normalize-bad');
    }

    // 原型污染键：不读未知键，结果不带污染
    const pollutedRaw = JSON.parse('{"__proto__":{"polluted":"yes"},"constructor":{"x":1},"status":"ready","items":[]}');
    const polluted = normalizeTaskReadinessPayload(pollutedRaw);
    assert.equal({}.polluted, undefined);
    assert.equal(polluted.__proto__, Object.prototype);
    assert.equal(polluted.status, 'unbound', '伪造 ready 但没有 ready 项 → 重算为 unbound');

    const dirty = {
        status: 'ready',
        teamId: 't'.repeat(300),
        teamName: 'n'.repeat(300),
        teamCreatedAt: 'bad',
        generatedAt: -5,
        unknownField: 'drop-me',
        summary: { items: 999, ready: 999, pending: 999, blocked: 999 },
        readyKeys: ['forged'],
        degraded: 'yes',
        truncated: 'yes',
        items: [
            null,
            { targetKey: '', state: 'ready' },
            { targetKey: 'm1', state: 'weird', milestoneId: 'm1' },
            { targetKey: 'm2', state: 'ready', milestoneId: 'm2', kind: 'bogus', title: '标题'.repeat(200), label: '伪造标签', tasks: 'bad', evidenceHints: 'bad', nextStep: 'x'.repeat(500), junk: 1 },
            { targetKey: 'm3', state: 'pending', milestoneId: 'm3', label: TASK_READINESS_LABEL, tasks: [{ id: 't1', outcome: 'weird', reason: 'weird' }, { id: '' }, null], evidenceHints: [{ taskId: 'should-drop' }] },
        ],
    };
    const normalized = normalizeTaskReadinessPayload(dirty);
    assert.equal(normalized.status, 'ready');
    assert.equal(Array.from(normalized.teamId).length, TASK_READINESS_MAX_ID_CHARS);
    assert.equal(Array.from(normalized.teamName).length, 80);
    assert.equal(normalized.teamCreatedAt, 0);
    assert.equal(normalized.generatedAt, 0);
    assert.equal(normalized.degraded, false);
    assert.equal(normalized.truncated, false);
    assert.equal('unknownField' in normalized, false);
    assert.equal('junk' in normalized.items[0], false);
    assert.deepEqual(normalized.items.map((one) => [one.targetKey, one.state, one.label, one.kind]), [
        ['m2', 'ready', TASK_READINESS_LABEL, 'milestone'],
        ['m3', 'pending', '', 'milestone'],
    ]);
    assert.equal(Array.from(normalized.items[0].title).length, TASK_READINESS_MAX_TITLE_CHARS);
    assert.equal(Array.from(normalized.items[0].nextStep).length, TASK_READINESS_MAX_NEXT_STEP_CHARS);
    assert.deepEqual(normalized.items[0].tasks, []);
    assert.deepEqual(normalized.items[0].evidenceHints, []);
    assert.equal(normalized.items[1].label, '', '非 ready 的 label 强制清空');
    assert.equal(normalized.items[1].evidenceHints.length, 0, '非 ready 的线索强制清空');
    assert.equal(normalized.items[1].tasks.length, 1);
    assert.equal(normalized.items[1].tasks[0].outcome, 'pending');
    assert.equal(normalized.items[1].tasks[0].reason, 'not-completed');
    assert.deepEqual(normalized.summary, { items: 2, ready: 1, pending: 1, blocked: 0 });
    assert.deepEqual(normalized.readyKeys, ['m2']);
    assertJsonSafe(normalized, 'normalized-dirty');

    // 非活动 / 降级状态携带的 items 一律丢弃（不得凭伪造状态显示待确认）
    for (const status of ['inactive', 'no-team', 'degraded', 'unavailable']) {
        const stripped = normalizeTaskReadinessPayload({
            status,
            items: [{ targetKey: 'm1', state: 'ready', milestoneId: 'm1', label: TASK_READINESS_LABEL }],
        });
        assert.equal(stripped.status, status, status);
        assert.deepEqual(stripped.items, [], `${status} 不得携带 items`);
        assert.deepEqual(stripped.readyKeys, [], `${status} 不得有 readyKeys`);
        assert.equal(stripped.summary.ready, 0);
    }

    // 父节点形态（nodeOnly / pendingChildKeys）：允许该形态；ready 的 nodeOnly 即使伪造完整标签也强制清空
    const forgedParent = normalizeTaskReadinessPayload({
        status: 'ready',
        items: [
            { targetKey: 'm1', kind: 'milestone', state: 'ready', milestoneId: 'm1', acceptanceId: '', nodeOnly: true, pendingChildKeys: ['m1/a1', 'm1/a3', 'm1/a1', '', 42], label: TASK_READINESS_LABEL, tasks: [{ id: 't1', outcome: 'passed' }], evidenceHints: [{ taskId: 't1' }], nextStep: '节点口径' },
            { targetKey: 'm1/a1', kind: 'acceptance', state: 'ready', milestoneId: 'm1', acceptanceId: 'a1', nodeOnly: true, pendingChildKeys: ['伪造子项'], label: TASK_READINESS_LABEL, tasks: [{ id: 't1', outcome: 'passed' }] },
            { targetKey: 'm1/a3', kind: 'acceptance', state: 'ready', milestoneId: 'm1', acceptanceId: 'a3', pendingChildKeys: ['m1/a3/x'], label: TASK_READINESS_LABEL, tasks: [{ id: 't2', outcome: 'passed' }] },
            { targetKey: 'm2', kind: 'milestone', state: 'ready', milestoneId: 'm2', pendingChildKeys: [], label: TASK_READINESS_LABEL, tasks: [{ id: 't3', outcome: 'passed' }] },
            { targetKey: 'm1b', kind: 'milestone', state: 'ready', milestoneId: 'm1b', pendingChildKeys: ['m1b/a1'], tasks: [{ id: 't4', outcome: 'passed' }] },
        ],
    });
    assert.equal(forgedParent.items[0].nodeOnly, true);
    assert.deepEqual(forgedParent.items[0].pendingChildKeys, ['m1/a1', 'm1/a3']);
    assert.equal(forgedParent.items[0].label, '', 'nodeOnly+ready 强制清空完整达标标签（防伪造）');
    assert.equal(forgedParent.items[0].state, 'ready');
    assert.equal(forgedParent.items[0].evidenceHints.length, 1);
    assert.equal(forgedParent.items[1].kind, 'acceptance');
    assert.equal(forgedParent.items[1].nodeOnly, false, '验收叶子强制 nodeOnly=false');
    assert.deepEqual(forgedParent.items[1].pendingChildKeys, [], '验收叶子强制无子键');
    assert.equal(forgedParent.items[1].label, TASK_READINESS_LABEL);
    assert.equal(forgedParent.items[2].nodeOnly, false, '叶子即使带 pendingChildKeys 也不当成父节点');
    assert.equal(forgedParent.items[2].label, TASK_READINESS_LABEL);
    assert.equal(forgedParent.items[3].nodeOnly, false);
    assert.equal(forgedParent.items[3].label, TASK_READINESS_LABEL);
    assert.equal(forgedParent.items[4].nodeOnly, true, '只要带 pendingChildKeys 就按 nodeOnly 处理');
    assert.equal(forgedParent.items[4].label, '');
    assert.deepEqual(forgedParent.readyKeys, ['m1', 'm1/a1', 'm1/a3', 'm2', 'm1b']);
    assert.equal(forgedParent.summary.ready, 5);
    // 超 20 个子键截断并标记 truncated
    const manyChildren = normalizeTaskReadinessPayload({
        status: 'ready',
        items: [{ targetKey: 'm1', kind: 'milestone', state: 'ready', milestoneId: 'm1', pendingChildKeys: Array.from({ length: 25 }, (_, i) => `m1/a${i + 1}`) }],
    });
    assert.equal(manyChildren.items[0].pendingChildKeys.length, 20);
    assert.equal(manyChildren.items[0].nodeOnly, true);
    assert.equal(manyChildren.truncated, true);
    assert.equal(normalizeTaskReadinessPayload(forgedParent).items[0].label, '', '归一化幂等且不恢复伪造标签');
    assertJsonSafe(forgedParent, 'forged-parent');

    // teamId / teamName / generatedAt 正常保留；非 active 状态原样保留且 degraded 继承
    const noTeam = normalizeTaskReadinessPayload({ status: 'no-team', teamId: 'tm', teamName: ' 名字 ', generatedAt: 123, teamCreatedAt: 9, degraded: false, items: [] });
    assert.equal(noTeam.status, 'no-team');
    assert.equal(noTeam.teamId, 'tm');
    assert.equal(noTeam.teamName, '名字');
    assert.equal(noTeam.generatedAt, 123);
    assert.equal(noTeam.teamCreatedAt, 9);
    assert.equal(noTeam.degraded, false);
    const degraded = normalizeTaskReadinessPayload({ status: 'degraded' });
    assert.equal(degraded.degraded, true);
    // 超限：items >50 / tasks >20 → truncated=true
    const tooManyItems = { status: 'unbound', items: Array.from({ length: 55 }, (_, i) => ({ targetKey: `m${i}`, state: 'pending', milestoneId: `m${i}` })) };
    const clippedItems = normalizeTaskReadinessPayload(tooManyItems);
    assert.equal(clippedItems.items.length, 50);
    assert.equal(clippedItems.truncated, true);
    const tooManyTasks = { status: 'unbound', items: [{ targetKey: 'm1', state: 'pending', milestoneId: 'm1', tasks: Array.from({ length: 25 }, (_, i) => ({ id: `t${i}`, outcome: 'passed' })) }] };
    const clippedTasks = normalizeTaskReadinessPayload(tooManyTasks);
    assert.equal(clippedTasks.items[0].tasks.length, 20);
    assert.equal(clippedTasks.truncated, true);
});

test('filterTaskReadinessByMilestoneIds：按里程碑取子集、重算 counts/readyKeys/status、不修改入参', () => {
    const full = compute({
        tasks: [
            makeTask('t1', ['m2']),
            makeTask('t2', ['m4'], { status: 'pending' }),
            makeTask('t3', ['m3/a1'], { status: 'failed' }),
        ],
    });
    const before = json(full);
    assert.equal(full.status, 'blocked');
    assert.deepEqual(full.items.map((one) => one.targetKey), ['m2', 'm3/a1', 'm4']);

    const onlyM2 = filterTaskReadinessByMilestoneIds(full, ['m2']);
    assert.equal(onlyM2.status, 'ready');
    assert.deepEqual(onlyM2.items.map((one) => one.targetKey), ['m2']);
    assert.deepEqual(onlyM2.readyKeys, ['m2']);
    assert.deepEqual(onlyM2.summary, { items: 1, ready: 1, pending: 0, blocked: 0 });
    assert.equal(onlyM2.teamId, full.teamId);
    assertJsonSafe(onlyM2, 'onlyM2');

    const onlyM3 = filterTaskReadinessByMilestoneIds(full, new Set(['m3']));
    assert.equal(onlyM3.status, 'blocked');
    assert.deepEqual(onlyM3.items.map((one) => one.targetKey), ['m3/a1']);

    const onlyM4 = filterTaskReadinessByMilestoneIds(full, ['m4']);
    assert.equal(onlyM4.status, 'pending');
    assert.deepEqual(onlyM4.summary, { items: 1, ready: 0, pending: 1, blocked: 0 });

    const none = filterTaskReadinessByMilestoneIds(full, ['m1']);
    assert.equal(none.status, 'unbound');
    assert.deepEqual(none.items, []);
    assert.deepEqual(none.readyKeys, []);
    assert.deepEqual(none.summary, { items: 0, ready: 0, pending: 0, blocked: 0 });
    const emptyIds = filterTaskReadinessByMilestoneIds(full, []);
    assert.equal(emptyIds.status, 'unbound');
    assert.deepEqual(emptyIds.items, []);

    // 非 active 原样返回
    const inactive = emptyTaskReadiness('inactive');
    assert.deepEqual(filterTaskReadinessByMilestoneIds(inactive, ['m1']), inactive);
    const noTeam = emptyTaskReadiness('no-team', { teamId: 'x' });
    assert.deepEqual(filterTaskReadinessByMilestoneIds(noTeam, ['m1']), noTeam);
    // 坏输入降级；不修改入参
    assert.equal(filterTaskReadinessByMilestoneIds(null, ['m1']).status, 'unavailable');
    assert.deepEqual(json(full), before, '过滤不得修改原对象');
    assertJsonSafe(onlyM4, 'onlyM4');
});

test('buildTaskReadinessNotice：仅 ready、点名目标与任务、含下一步与不自动勾选、≤600 码点、超 3 条提示剩余', () => {
    assert.equal(buildTaskReadinessNotice(), '');
    assert.equal(buildTaskReadinessNotice({ items: [] }), '');
    assert.equal(buildTaskReadinessNotice(null), '');
    // 只有 pending / blocked → 空
    const notReady = [
        { targetKey: 'm1', title: '待完成', state: 'pending', label: '伪造', tasks: [{ id: 't1', outcome: 'pending' }] },
        { targetKey: 'm2', title: '阻止', state: 'blocked', label: TASK_READINESS_LABEL, tasks: [{ id: 't2', outcome: 'blocked' }] },
    ];
    assert.equal(buildTaskReadinessNotice({ teamId: 'team-a', items: notReady }), '');

    const one = buildTaskReadinessNotice({
        teamId: 'team-a',
        items: [{ targetKey: 'm1/a1', title: '里程碑更新提醒', state: 'ready', label: TASK_READINESS_LABEL, tasks: [{ id: 't2', outcome: 'passed' }, { id: 't4', outcome: 'passed' }] }],
    });
    assert.equal(one.startsWith(TASK_READINESS_NOTICE_HEADLINE), true);
    assert.equal(one.includes(TASK_READINESS_LABEL), true);
    assert.equal(one.includes('m1/a1'), true);
    assert.equal(one.includes('里程碑更新提醒'), true);
    assert.equal(one.includes('t2、t4'), true);
    assert.equal(one.includes('不会自动勾选'), true);
    assert.equal(one.includes('goal_milestone(action:"list")'), true);
    assert.equal(one.includes('goal_milestone(action:"accept"'), true);
    assert.equal(one.includes('仍走既有判据') || one.includes('既有验收判据'), true);
    assert.equal(Array.from(one).length <= TASK_READINESS_NOTICE_MAX_CODEPOINTS, true);
    assert.equal(one.includes('另有'), false);
    assertJsonSafe({ text: one }, 'notice-one');

    // 5 条 ready → 只列前 3，提示另有 2 条
    const many = Array.from({ length: 5 }, (_, i) => ({
        targetKey: `m${i + 1}`,
        title: `里程碑 ${i + 1}`,
        state: 'ready',
        label: TASK_READINESS_LABEL,
        tasks: [{ id: `t${i + 1}`, outcome: 'passed' }],
    }));
    const three = buildTaskReadinessNotice({ teamId: 'team-a', items: many });
    assert.equal(three.includes('m1'), true);
    assert.equal(three.includes('m3'), true);
    assert.equal(three.includes('m4'), false, '第 4 条留到下一轮（不丢事件）');
    assert.equal(three.includes('另有 2 条'), true);
    assert.equal(Array.from(three).length <= TASK_READINESS_NOTICE_MAX_CODEPOINTS, true);

    // maxItems 夹在 1..3
    const limitedOne = buildTaskReadinessNotice({ items: many }, { maxItems: 0 });
    assert.equal(limitedOne.includes('m1'), true);
    assert.equal(limitedOne.includes('m2'), false);
    const limitedAll = buildTaskReadinessNotice({ items: many }, { maxItems: 999 });
    assert.equal(limitedAll.includes('m3'), true);
    assert.equal(limitedAll.includes('m4'), false);
    const limitedBad = buildTaskReadinessNotice({ items: many }, { maxItems: 'oops' });
    assert.equal(limitedBad.includes('m3'), true);

    // 极端长标题 / 长任务 id / emoji：仍 ≤600 码点且不切坏 surrogate；所有选中目标仍在（丢标题不丢条目）
    const longItems = Array.from({ length: 5 }, (_, i) => ({
        targetKey: `m${i + 1}`,
        title: '很长的标题🚀'.repeat(50),
        state: 'ready',
        tasks: Array.from({ length: 10 }, (_, j) => ({ id: `task-${i}-${j}-${'x'.repeat(40)}`, outcome: 'passed' })),
    }));
    const longText = buildTaskReadinessNotice({ teamId: 'team-a', items: longItems });
    assert.equal(Array.from(longText).length <= TASK_READINESS_NOTICE_MAX_CODEPOINTS, true);
    assert.equal(longText.includes('\uFFFD'), false);
    assert.equal(longText.includes('m1'), true);
    assert.equal(longText.includes('m3'), true);
    assert.equal(longText.includes('另有 2 条'), true);
    assert.equal(longText.startsWith(TASK_READINESS_NOTICE_HEADLINE), true);
    assert.equal(longText.includes('已达标·待确认'), true);
    // 坏条目被跳过不抛
    const bad = buildTaskReadinessNotice({ items: [null, 42, { state: 'ready' }, { state: 'ready', targetKey: '  ' }, { state: 'ready', targetKey: 'm9', tasks: 'bad', title: 42 }] });
    assert.equal(bad.includes('m9'), true);
    assert.equal(bad.startsWith(TASK_READINESS_NOTICE_HEADLINE), true);
});

test('buildTaskReadinessNotice：父节点 nodeOnly 专用口径 —— 仅节点绑定通过（已达标·待确认），保留未勾子项与未勾 N，不称整个里程碑达标', () => {
    const parentItem = {
        targetKey: 'm1',
        kind: 'milestone',
        nodeOnly: true,
        pendingChildKeys: ['m1/a1', 'm1/a3'],
        title: '里程碑更新提醒接入统一注入出口',
        state: 'ready',
        label: '',
        tasks: [{ id: 't2', outcome: 'passed' }, { id: 't4', outcome: 'passed' }],
    };
    const pendingItems = [{ key: 'm1/a1' }, { key: 'm1/a3' }, { key: 'm2' }, { key: 'm1/a1' }, '', null];
    const text = buildTaskReadinessNotice({ teamId: 'team-a', items: [parentItem], pendingItems });
    assert.equal(text.startsWith(TASK_READINESS_NOTICE_HEADLINE), true);
    assert.equal(text.includes('节点 m1 绑定任务已通过（已达标·待确认）'), true, '必须逐字含节点专用口径');
    assert.equal(text.includes('仅指该节点'), true);
    assert.equal(text.includes('其下未勾验收子项 m1/a1、m1/a3 仍未勾'), true);
    assert.equal(text.includes('taskIds') || text.includes('t2、t4'), true);
    assert.equal(text.includes('当前目标仍有 3 项未勾项仍未勾'), true, '未勾 N 按去重后的 pendingItems 计（4 项含重复/空 → 3）');
    assert.equal(text.includes('不会自动勾选'), true);
    assert.equal(text.includes('里程碑更新提醒接入统一注入出口'), false, '父节点行不展开整条里程碑标题，避免被读成整个里程碑达标');
    assert.equal(text.includes('goal_milestone(action:"accept", milestoneId:"m1"'), false, '不得给整条父里程碑 accept 模板');
    assert.equal(Array.from(text).length <= TASK_READINESS_NOTICE_MAX_CODEPOINTS, true);
    assertJsonSafe({ text }, 'notice-parent');

    // 无 pendingItems 时仍保持节点口径（不称整个里程碑达标）；nodeOnly 但 pendingChildKeys 缺失时按通用节点措辞
    const bareParent = buildTaskReadinessNotice({ items: [{ targetKey: 'm1', kind: 'milestone', nodeOnly: true, state: 'ready', tasks: [{ id: 't1', outcome: 'passed' }] }] });
    assert.equal(bareParent.includes('节点 m1 绑定任务已通过（已达标·待确认）'), true);
    assert.equal(bareParent.includes('仅指该节点绑定'), true);
    assert.equal(bareParent.includes('其下未勾验收子项仍未勾'), true);
    assert.equal(bareParent.includes('当前目标仍有'), false, '没有未勾清单就不编造 N');

    // 只给 pendingItems 而不带 pendingChildKeys 的旧样本：也能从 pending key 前缀推出子项
    const inferred = buildTaskReadinessNotice({
        items: [{ targetKey: 'm1', kind: 'milestone', nodeOnly: true, state: 'ready', tasks: [{ id: 't1', outcome: 'passed' }] }],
        pendingItems: [{ key: 'm1/a1' }, { key: 'm1/a3' }],
    });
    assert.equal(inferred.includes('其下未勾验收子项 m1/a1、m1/a3 仍未勾'), true);
    assert.equal(inferred.includes('当前目标仍有 2 项未勾项仍未勾'), true);

    // 混合：父节点专用口径 + 叶子普通口径；父节点仍不出现整条 accept 模板
    const leaf = { targetKey: 'm1/a3', kind: 'acceptance', title: '面板显示待确认徽章', state: 'ready', label: TASK_READINESS_LABEL, tasks: [{ id: 't9', outcome: 'passed' }] };
    const mixed = buildTaskReadinessNotice({ items: [parentItem, leaf], pendingItems });
    assert.equal(mixed.includes('节点 m1 绑定任务已通过（已达标·待确认）'), true);
    assert.equal(mixed.includes('· m1/a3 面板显示待确认徽章 — 已达标·待确认（任务 t9 completed）'), true);
    assert.equal(mixed.includes('goal_milestone(action:"accept", milestoneId:"m1"'), false);
    assert.equal(Array.from(mixed).length <= TASK_READINESS_NOTICE_MAX_CODEPOINTS, true);

    // 真实 computeTaskReadiness 产出的父节点（m1 级绑定）可直接喂进 builder 得到同一口径
    const real = compute({ tasks: [makeTask('t1', ['m1'])] });
    const realItem = itemOf(real, 'm1');
    assert.equal(realItem.nodeOnly, true);
    assert.equal(realItem.label, '');
    const realPending = [{ key: 'm1/a1' }, { key: 'm1/a3' }, { key: 'm2' }, { key: 'm3/a1' }, { key: 'm4' }];
    const realText = buildTaskReadinessNotice({ teamId: real.teamId, items: [realItem], pendingItems: realPending });
    assert.equal(realText.includes('节点 m1 绑定任务已通过（已达标·待确认）'), true);
    assert.equal(realText.includes('其下未勾验收子项 m1/a1、m1/a3 仍未勾'), true);
    assert.equal(realText.includes('当前目标仍有 5 项未勾项仍未勾'), true);
    assert.equal(realText.includes('goal_milestone(action:"accept", milestoneId:"m1"'), false);
    // 父节点 pending / blocked 时也不给完整标签或 accept 模板
    const parentPending = compute({ tasks: [makeTask('t1', ['m1'], { status: 'in_progress' })] });
    assert.equal(parentPending.items[0].nodeOnly, true);
    assert.deepEqual(parentPending.items[0].pendingChildKeys, ['m1/a1', 'm1/a3']);
    assert.equal(parentPending.items[0].label, '');
    assert.equal(parentPending.items[0].nextStep.includes('action:"accept"'), false);
    assert.equal(parentPending.items[0].nextStep.includes(TASK_READINESS_LABEL), false);
    const parentBlocked = compute({ tasks: [makeTask('t1', ['m1'], { status: 'failed' })] });
    assert.equal(parentBlocked.items[0].nodeOnly, true);
    assert.equal(parentBlocked.items[0].label, '');
    assert.equal(parentBlocked.items[0].nextStep.includes('action:"accept"'), false);
    assert.equal(parentBlocked.items[0].nextStep.includes(TASK_READINESS_LABEL), false);
    // 父 + 叶子同时 ready：父 label ''，叶子 label 完整；readyKeys 仍含两者（state ready）
    const both = compute({ tasks: [makeTask('t1', ['m1']), makeTask('t2', ['m1/a1'])] });
    assert.deepEqual(both.items.map((one) => [one.targetKey, one.state, one.label]), [
        ['m1', 'ready', ''],
        ['m1/a1', 'ready', TASK_READINESS_LABEL],
    ]);
    assert.deepEqual(both.readyKeys, ['m1', 'm1/a1']);
    assert.deepEqual(both.summary, { items: 2, ready: 2, pending: 0, blocked: 0 });
});
