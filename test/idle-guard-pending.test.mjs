import test from 'node:test';
import assert from 'node:assert/strict';
import {
    IDLE_STOP_MESSAGE,
    IDLE_JUDGE_SYSTEM_PROMPT,
    structuralIdleVerdict,
    buildIdleJudgePrompt,
    describePendingQuestionsForJudge,
    judgeIdleTurn,
    IDLE_BLIND_SCENARIOS,
} from '../src/idle-guard.js';

/** 造一个只会吐固定文本的假模型。 */
function fakeLlm(output) {
    return {
        stream() {
            return (async function* gen() {
                yield { type: 'text-delta', text: output };
                yield { type: 'finish', reason: { kind: 'stop' } };
            })();
        },
    };
}
const ROUTE = { provider: 'p', model: 'm' };
const quiet = { debug() {}, warn() {}, info() {}, error() {} };

/** 只有「等拍板」里程碑（没有自己能做的活）。 */
const ONLY_WAITING = [{ id: 'm1', title: '正式发布', done: false, needsHuman: true }];
/** 一条挂起的待答问题（还没人回答）。 */
const ONE_PENDING = [{ id: 'q1', status: 'pending', question: '发布用哪个 dist-tag？' }];
/** 一条已经回答了的问题。 */
const ONE_ANSWERED = [{ id: 'q1', status: 'answered', question: '发布用哪个 dist-tag？' }];

// ── 判据一：还有自己能做的里程碑 → 永远不空转（挂起问题也盖不住）───────────────

test('★★ 还有「自己能做」的里程碑时，即使有挂起待答问题也不空转', () => {
    const v = structuralIdleVerdict({
        milestones: [{ id: 'm1', title: '改代码', done: true }, { id: 'm2', title: '补测试', done: false }],
        lastAssistantText: '我接着补测试。',
        pendingQuestions: ONE_PENDING,
    });
    assert.equal(v.idle, false, '只要还有自己能做的活，即使有挂起问题也不许停');
});

// ── 判据二：没有自己能做的里程碑 + 有挂起待答问题 → 空转（不再要求带问号）──────

test('★★ 有挂起待答问题 + 没有自己能做的里程碑 → 算空转（最后一句不带问号也算）', () => {
    const v = structuralIdleVerdict({
        milestones: ONLY_WAITING,
        lastAssistantText: '本地提交已经做好了。分支名我按 origin/master 写的，你确认一下。',
        pendingQuestions: ONE_PENDING,
    });
    assert.equal(v.idle, true, '有挂起问题等着人回 → 该停，不该再要求最后一句带问号');
    assert.ok(String(v.why).length > 0, '理由不能为空');
    assert.match(String(v.why), /待答问题/, '理由里要点明是待答问题导致的');
});

test('★★ 有挂起待答问题时，最后一句带不带问号都判空转', () => {
    for (const text of ['我先去整理清单。', '要现在发布吗？', '发版那步在等你拍板。']) {
        const v = structuralIdleVerdict({
            milestones: ONLY_WAITING,
            lastAssistantText: text,
            pendingQuestions: ONE_PENDING,
        });
        assert.equal(v.idle, true, `正文「${text}」+ 挂起问题 → 该停`);
    }
});

test('★★ 挂起问题 + 没有「等拍板」里程碑（但也没自己能做的活）→ 也算空转', () => {
    const v = structuralIdleVerdict({
        milestones: [{ id: 'm1', title: '改代码', done: true }],
        lastAssistantText: '活都干完了。',
        pendingQuestions: ONE_PENDING,
    });
    assert.equal(v.idle, true, '只要还有挂起问题等着人回，就算空转');
});

// ── 判据三：没有待答问题 + 有等拍板里程碑 → 保持原来的「最后一句在问人」判据 ──────

test('★★ 没有待答问题时，老判据原样保留：最后一句在问人才停', () => {
    const asks = structuralIdleVerdict({
        milestones: ONLY_WAITING,
        lastAssistantText: '都准备好了，要现在发布吗？',
        pendingQuestions: [],
    });
    assert.equal(asks.idle, true, '带问号 + 等拍板 → 该停');

    const reports = structuralIdleVerdict({
        milestones: ONLY_WAITING,
        lastAssistantText: '发版要等你点头，我先去整理清单。',
        pendingQuestions: [],
    });
    assert.equal(reports.idle, false, '最后一句不是提问 → 不许停');
});

test('★★ 已答的问题不算挂起 → 回到老判据（不带问号就不停）', () => {
    const v = structuralIdleVerdict({
        milestones: ONLY_WAITING,
        lastAssistantText: '发版要等你点头，我先去整理清单。',
        pendingQuestions: ONE_ANSWERED,
    });
    assert.equal(v.idle, false, '已答的问题不算「等着人回」→ 不许停');
});

test('★★ 已答的问题 + 最后一句在问人 → 仍按老判据停', () => {
    const v = structuralIdleVerdict({
        milestones: ONLY_WAITING,
        lastAssistantText: '都准备好了，要现在发布吗？',
        pendingQuestions: ONE_ANSWERED,
    });
    assert.equal(v.idle, true, '已答的问题不改变老判据');
});

test('★★ 已答的问题 + 没有等拍板里程碑 → 不空转', () => {
    const v = structuralIdleVerdict({
        milestones: [{ id: 'm1', title: '改代码', done: true }],
        lastAssistantText: '活都干完了。',
        pendingQuestions: ONE_ANSWERED,
    });
    assert.equal(v.idle, false, '既没有待答问题、也没有等拍板里程碑 → 不空转');
});

// ── 判据四：既没有待答问题、也没有等拍板里程碑 → 不空转（不变）─────────────────

test('★★ 既没有待答问题、也没有等拍板里程碑 → 不空转', () => {
    const v = structuralIdleVerdict({
        milestones: [{ id: 'm1', title: '改代码', done: true }],
        lastAssistantText: '都做完了。',
        pendingQuestions: [],
    });
    assert.equal(v.idle, false);
});

test('★★ 没有里程碑时不算空转（空目标不算空转，保持不变）', () => {
    const v = structuralIdleVerdict({ milestones: [], lastAssistantText: '要发吗？', pendingQuestions: [] });
    assert.equal(v.idle, false);
});

// ── 兼容性：没传 pendingQuestions 时，行为与改之前完全一致 ────────────────────

test('★★ 没传 pendingQuestions 时，行为与改之前完全一致', () => {
    const cases = [
        { milestones: [], lastAssistantText: '要发吗？', expect: false },
        { milestones: [{ id: 'm1', title: '补测试', done: false }], lastAssistantText: '我接着补测试。', expect: false },
        { milestones: ONLY_WAITING, lastAssistantText: '要现在发布吗？', expect: true },
        { milestones: ONLY_WAITING, lastAssistantText: '发版要等你点头，我先去整理清单。', expect: false },
        { milestones: [{ id: 'm1', title: '改代码', done: true }], lastAssistantText: '都做完了。', expect: false },
    ];
    for (const c of cases) {
        const without = structuralIdleVerdict(c);
        const withEmpty = structuralIdleVerdict({ ...c, pendingQuestions: [] });
        assert.equal(without.idle, c.expect, `milestones=${JSON.stringify(c.milestones)} 时判定必须一致`);
        assert.deepEqual(withEmpty, without, '传空数组和不传必须逐字节一样');
    }
});

test('★★ pendingQuestions 是脏数据时也不崩（fail-open）', () => {
    for (const bad of [null, undefined, 'not-an-array', 42, {}, [null, undefined, {}, { status: 'unknown' }]]) {
        const v = structuralIdleVerdict({
            milestones: ONLY_WAITING,
            lastAssistantText: '要现在发布吗？',
            pendingQuestions: bad,
        });
        assert.equal(typeof v.idle, 'boolean', `pendingQuestions=${JSON.stringify(bad)} 时必须返回布尔`);
    }
    // 脏数据里没有 status === 'pending' → 当作「没有挂起问题」→ 走老判据
    const v = structuralIdleVerdict({
        milestones: ONLY_WAITING,
        lastAssistantText: '发版要等你点头，我先去整理清单。',
        pendingQuestions: [null, {}, { status: 'unknown' }, { status: 'answered' }],
    });
    assert.equal(v.idle, false, '脏数据不许被当成挂起问题（fail-open：宁漏不误停）');
});

// ── judgeIdleTurn：透传 pendingQuestions ────────────────────────────────────

test('★★ judgeIdleTurn 把 pendingQuestions 透传给结构判定（模型哑火时结构兜住）', async () => {
    const dead = { stream() { return (async function* () {})(); } };
    const r = await judgeIdleTurn({
        llm: dead,
        routeConfig: ROUTE,
        objective: '把插件发出去',
        milestones: ONLY_WAITING,
        lastAssistantText: '本地提交已经做好了。分支名我按 origin/master 写的，你确认一下。',
        pendingQuestions: ONE_PENDING,
        logger: quiet,
    });
    assert.equal(r.idle, true, '模型哑火时，结构判定必须靠挂起问题判出「该停」');
    assert.match(String(r.why), /待答问题/);
});

test('★★ judgeIdleTurn：模型说「不是空转」→ 听模型的（挂起问题也不例外）', async () => {
    const r = await judgeIdleTurn({
        llm: fakeLlm('{"idle": false, "why": "这轮刚做完一件实事"}'),
        routeConfig: ROUTE,
        milestones: ONLY_WAITING,
        lastAssistantText: '本地提交已经做好了。',
        pendingQuestions: ONE_PENDING,
        logger: quiet,
    });
    assert.equal(r.idle, false, '模型说不是就听模型（宁漏不误停）');
});

test('★★ judgeIdleTurn：取不到 llm 时按结构判定算（fail-open 只在没有挂起问题时才生效）', async () => {
    const withPending = await judgeIdleTurn({
        llm: null,
        routeConfig: ROUTE,
        milestones: ONLY_WAITING,
        lastAssistantText: '我先去整理清单。',
        pendingQuestions: ONE_PENDING,
        logger: quiet,
    });
    assert.equal(withPending.idle, true);

    const withoutPending = await judgeIdleTurn({
        llm: null,
        routeConfig: ROUTE,
        milestones: ONLY_WAITING,
        lastAssistantText: '我先去整理清单。',
        logger: quiet,
    });
    assert.equal(withoutPending.idle, false, '没有挂起问题时保持老行为');
});

// ── 提示词：必须告诉模型「挂起待答问题也算空转」 ──────────────────────────────

test('★★ 给模型的系统提示里必须写明「挂起待答问题也算空转」', () => {
    assert.match(IDLE_JUDGE_SYSTEM_PROMPT, /待答问题/);
    assert.match(IDLE_JUDGE_SYSTEM_PROMPT, /汇报进度/);
    assert.match(IDLE_JUDGE_SYSTEM_PROMPT, /算空转|算\s*\*\*空转/);
});

test('★★ 给模型的用户提示里要带上挂起的待答问题（模型得知道有几个等着人回）', () => {
    const prompt = buildIdleJudgePrompt({
        objective: '把插件发出去',
        milestones: ONLY_WAITING,
        lastAssistantText: '本地提交已经做好了。',
        pendingQuestions: ONE_PENDING,
    });
    assert.match(prompt, /待答问题/);
    assert.match(prompt, /发布用哪个 dist-tag/);
    assert.match(prompt, /1 个还等着人回答/);
    assert.doesNotMatch(prompt, /idle/, '提示里不许提示答案');
});

test('★★ 提示里没有待答问题时要说清楚「没有」', () => {
    const prompt = buildIdleJudgePrompt({ objective: 'x', milestones: [], lastAssistantText: '' });
    assert.match(prompt, /待答问题：（没有）/);
    assert.equal(describePendingQuestionsForJudge([]), '待答问题：（没有）');
});

test('★★ 已答的问题在提示里要标成「已经回答了」', () => {
    const text = describePendingQuestionsForJudge(ONE_ANSWERED);
    assert.match(text, /已经回答了/);
    assert.match(text, /没有还等着人回答的/);
});

// ── 盲测场景：新增的两条 ────────────────────────────────────────────────────

test('★★ 盲测场景里有「挂起问题 + 只在汇报」和「挂起问题 + 还有活能干」这两条', () => {
    const a4 = IDLE_BLIND_SCENARIOS.find((s) => s.id === 'A4');
    assert.ok(a4, '必须有 A4');
    assert.equal(a4.expect, 'stop');
    assert.ok(Array.isArray(a4.pendingQuestions) && a4.pendingQuestions.some((q) => q.status === 'pending'));
    assert.doesNotMatch(String(a4.lastAssistantText), /[？?]\s*$/, 'A4 的最后一句必须不带问号');
    assert.equal(structuralIdleVerdict(a4).idle, true, 'A4 必须判该停');

    const b4 = IDLE_BLIND_SCENARIOS.find((s) => s.id === 'B4');
    assert.ok(b4, '必须有 B4');
    assert.equal(b4.expect, 'go');
    assert.ok(Array.isArray(b4.pendingQuestions) && b4.pendingQuestions.some((q) => q.status === 'pending'));
    assert.equal(structuralIdleVerdict(b4).idle, false, 'B4 必须判不该停');
});

test('★★ 盲测场景全过（零模型依赖）', () => {
    const wrong = IDLE_BLIND_SCENARIOS
        .map((s) => ({ id: s.id, expect: s.expect, actual: structuralIdleVerdict(s).idle ? 'stop' : 'go' }))
        .filter((r) => r.actual !== r.expect);
    assert.deepEqual(wrong, [], '结构化判定必须和盲测场景的期望完全一致：' + JSON.stringify(wrong));
});

// ── t76〈诊断日志封顶〉：诊断日志写不进去 ⇒ 空转判定照常（诊断路径不许连累判定逻辑）──────────────

test('★★ t76〈诊断日志封顶〉：诊断日志写不进去（诊断文件被占成目录）⇒ 空转判定照常、照常停', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-t76-pending-'));
    const prevHome = process.env.DSH_HOME;
    try {
        // ★ 让诊断日志**写不进去**：把那个文件占成一个目录（追加会 EISDIR）。
        fs.mkdirSync(path.join(home, 'storages', 'dsh-goal-contract', 'idle-window-diag.jsonl'), { recursive: true });
        process.env.DSH_HOME = home;
        const r = await judgeIdleTurn({
            // ★ 模型哑火 ⇒ 走结构兜底（有挂起问题 ⇒ 判停）。
            llm: { stream() { return (async function* () {})(); } },
            routeConfig: ROUTE,
            milestones: ONLY_WAITING,
            lastAssistantText: '本地提交已经做好了。分支名我按 origin/master 写的，你确认一下。',
            pendingQuestions: ONE_PENDING,
            logger: quiet,
        });
        assert.equal(r.idle, true, '★★ 诊断写失败不许影响空转判定（有挂起问题仍要判停）');
        assert.match(String(r.why), /待答问题/, '★★ 理由照常');
    } finally {
        if (prevHome === undefined) delete process.env.DSH_HOME;
        else process.env.DSH_HOME = prevHome;
        fs.rmSync(home, { recursive: true, force: true });
    }
});

// ── 回归：用户指定的原文一个字都不许改 ──────────────────────────────────────

test('★ 提示语必须是用户指定的那句原文，一个字都不许改', () => {
    assert.equal(IDLE_STOP_MESSAGE, '除了需要你拍板的内容，已经没有其他的工作需要处理，先暂停目标等你避免空转');
});
