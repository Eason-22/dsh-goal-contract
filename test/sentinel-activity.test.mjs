/**
 * 检测内核 A · 会话活动采集（`src/activity.js`）的单测。
 *
 * 覆盖三条硬约束：
 *   ① 五类宿主事件被**归一成同一个「每回合活动」对象**；
 *   ② 活动对象**只留指纹、不落原文**；
 *   ③ **只在内存保留最近 N 轮**，过期即丢。
 *
 * ★ 为什么单独一份：活动采集是判定内核的地基 ——
 *   消息状态机（`src/message-state.js`）判「处理了没有」全靠这份活动对象，
 *   地基错了上面全错，所以它必须能被单独钉死。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    ACTIVITY_DEFAULT_MAX_TURNS,
    applyAssistantText,
    applyToolResult,
    assistantTextOf,
    createActivityCollector,
    createTurnActivity,
    fingerprintText,
    hasNoActionDeclaration,
    isErrorResult,
    isInjectedText,
    isQuestionTool,
    isTeamDispatchTool,
    isWriteTool,
    latestUserTextOf,
    resultTextOf,
    sessionIdOfPayload,
    stableErrorSignature,
    stripPunctuation,
    toolArgsOf,
    toolNameOf,
    turnIdOfPayload,
    userMessagesOf,
} from '../src/activity.js';

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** 造一个 `agent/pre-step` 负载（决策里带一条用户消息）。 */
function preStep(sessionId, quote, turn = 7) {
    return {
        sessionId,
        turn,
        decision: { messages: [{ role: 'user', content: quote }] },
    };
}

/** 造一个 `session/event` 的 assistant/message 事件。 */
function assistantEvent(text, turn = 7) {
    return {
        type: 'assistant/message',
        data: { turn, message: { content: [{ text }] } },
    };
}

test('★★ 五类宿主事件归一成同一个「每回合活动」对象', () => {
    const collector = createActivityCollector({ maxTurns: 5, now: () => 1000 });

    // ① agent/pre-step —— 开回合 + 记用户消息
    const opened = collector.onPreStep(preStep('s1', '帮我把周报发给张三'));
    assert.ok(opened, 'pre-step 必须能开出一个回合');
    assert.equal(opened.sessionId, 's1');
    assert.equal(opened.userMessages, 1);

    // ② tools/pre-execute —— 记调用开始
    assert.equal(collector.onToolPreExecute({ sessionId: 's1', name: 'ops_bash', args: { command: 'ls' } }), true);

    // ③ tools/result —— 记调用结果
    assert.equal(
        collector.onToolResult({ sessionId: 's1', name: 'ops_bash', args: { command: 'ls' } }, { content: 'a.txt', isError: false }),
        true,
    );

    // ④ session/event —— 记模型正文
    assert.equal(collector.onSessionEvent({ id: 's1' }, assistantEvent('已经发过去了')), true);

    // ⑤ agent/turn-stopping —— 收尾
    const ended = collector.onTurnStopping({ sessionId: 's1', turn: { id: '7' } });
    assert.ok(ended, 'turn-stopping 必须能收尾');
    assert.equal(ended.turnId, opened.turnId, '收尾的必须是同一个回合（同一用户回合的多个模型步共享回合号）');

    const turn = collector.getTurn('s1');
    assert.ok(turn, '回合活动必须取得到');
    assert.equal(turn.sessionId, 's1');
    assert.equal(turn.userMessages.length, 1, '用户消息要记进这一回合');
    assert.equal(turn.tools.length, 1, '工具调用要记进这一回合（pre-execute 与 result 归一到同一条）');
    assert.equal(turn.tools[0].tool, 'ops_bash');
    assert.equal(turn.tools[0].ok, true, '成功的工具调用 ok=true');
    assert.equal(turn.tools[0].errorSignature, '', '成功没有报错签名');
    assert.ok(turn.tools[0].argsFingerprint, '要有参数指纹');
    assert.ok(turn.tools[0].resultFingerprint, '要有结果指纹');
    assert.ok(turn.bodyFingerprint, '要有正文指纹');
    assert.equal(turn.bodyInjected, false);
    assert.ok(turn.endedAt !== null, '回合要被收尾');
});

test('★★ 活动对象里不落原文（只有指纹与计数）', () => {
    const collector = createActivityCollector({ maxTurns: 5, now: () => 1000 });
    collector.onPreStep(preStep('s1', '帮我把周报发给张三'));
    collector.onToolPreExecute({ sessionId: 's1', name: 'ops_bash', args: { command: 'cat secret.txt' } });
    collector.onToolResult(
        { sessionId: 's1', name: 'ops_bash', args: { command: 'cat secret.txt' } },
        { content: '机密内容 12345', isError: false },
    );
    collector.onSessionEvent({ id: 's1' }, assistantEvent('我已经把周报发出去了，抄送张三'));

    const dumped = JSON.stringify(collector.getTurn('s1'));
    for (const secret of ['帮我把周报发给张三', 'cat secret.txt', '机密内容 12345', '我已经把周报发出去了']) {
        assert.ok(!dumped.includes(secret), `活动对象里不许出现原文：${secret}`);
    }
    // 指纹本身还要稳定：同样的输入 → 同样的指纹。
    assert.equal(fingerprintText('同样的文本', 'x'), fingerprintText('同样的文本', 'x'));
    assert.notEqual(fingerprintText('同样的文本', 'x'), fingerprintText('别的文本', 'x'));
});

test('★★ 内存只保留最近 N 轮（超出的从最旧的开始丢）', () => {
    const collector = createActivityCollector({ maxTurns: 3, now: () => 1000 });
    for (let turn = 1; turn <= 5; turn += 1) {
        collector.onPreStep(preStep('s1', `第 ${turn} 轮说的话`, turn));
        collector.onTurnStopping({ sessionId: 's1', turn: { id: String(turn) } });
    }
    const turns = collector.listTurns('s1');
    assert.equal(turns.length, 3, '只留最近 3 轮');
    assert.deepEqual(turns.map((one) => one.turnId), ['3', '4', '5'], '留下的是最近三轮');
});

test('★★ 默认保留窗口是 12 轮（长窗 8 + 升级 3 + 余量 1）', () => {
    assert.equal(ACTIVITY_DEFAULT_MAX_TURNS, 12);
    const collector = createActivityCollector({ now: () => 1 });
    assert.equal(collector.maxTurns, 12);
});

test('★★ 回合边界：同一个用户回合的多个模型步归成一份活动', () => {
    const collector = createActivityCollector({ now: () => 1000 });
    // ① 宿主给了回合号 → 直接用它（多个模型步共享一个回合）。
    const first = collector.onPreStep(preStep('s1', '第一件事', 7));
    const second = collector.onPreStep(preStep('s1', '第一件事', 7));
    assert.equal(first.turnId, second.turnId, '同一回合的多个模型步必须是同一份活动');
    assert.equal(collector.listTurns('s1').length, 1);

    // ② 宿主没给回合号 → 按「有没有新用户消息」判（否则同一句话会被记成 N 条）。
    const noTurn = createActivityCollector({ now: () => 1000 });
    const a = noTurn.onPreStep({ sessionId: 's2', decision: { messages: [{ role: 'user', content: '同一句' }] } });
    const b = noTurn.onPreStep({ sessionId: 's2', decision: { messages: [{ role: 'user', content: '同一句' }] } });
    assert.equal(a.turnId, b.turnId, '没有新用户消息 ⇒ 还是同一回合');
    const c = noTurn.onPreStep({ sessionId: 's2', decision: { messages: [{ role: 'user', content: '同一句' }, { role: 'user', content: '新的一句' }] } });
    assert.notEqual(c.turnId, a.turnId, '来了新用户消息 ⇒ 新回合');
    assert.equal(noTurn.listTurns('s2').length, 2);
});

test('★★ 本回合的用户原话：取走一次就清空（活动对象里不留原文）', () => {
    const collector = createActivityCollector({ now: () => 1000 });
    collector.onPreStep(preStep('s1', '帮我把周报发给张三', 7));
    const quotes = collector.takeTurnQuotes('s1');
    assert.deepEqual(quotes, ['帮我把周报发给张三'], '要拿到本回合新到的用户原话');
    assert.deepEqual(collector.takeTurnQuotes('s1'), [], '取走即清空（不许留着反复交出去）');
    assert.ok(!JSON.stringify(collector.getTurn('s1')).includes('帮我把周报发给张三'), '活动对象里不许留原文');
});

test('★★ 取最后一条真人用户消息（上下文里的旧消息不算新的）', () => {
    const messages = [
        { role: 'user', content: '很久以前说的' },
        { role: 'user', content: '刚刚说的' },
    ];
    assert.equal(latestUserTextOf(messages), '刚刚说的');
    assert.equal(latestUserTextOf([{ role: 'user', content: '<system-reminder>注入</system-reminder>' }]), '', '注入消息不算用户发话');
    assert.equal(latestUserTextOf([]), '');
    assert.equal(latestUserTextOf(null), '');
});

test('★★ 工具类别判定：写类 / 派活类 / 提问类', () => {
    assert.equal(isWriteTool('ops_bash'), true);
    assert.equal(isWriteTool('write'), true);
    assert.equal(isWriteTool('terminal_open'), true);
    assert.equal(isWriteTool('read_file'), false, '读文件不算写入');

    assert.equal(isTeamDispatchTool('subagent'), true);
    assert.equal(isTeamDispatchTool('team_create_task'), true);
    assert.equal(isTeamDispatchTool('team_send_message'), true);
    assert.equal(isTeamDispatchTool('some_task'), true, '凡是以 _task 结尾的建活类都算派活');
    assert.equal(isTeamDispatchTool('team_claim_task'), false, '成员自己记账不算派活');
    assert.equal(isTeamDispatchTool('team_update_task'), false);
    assert.equal(isTeamDispatchTool('team_status'), false);
    assert.equal(isTeamDispatchTool('ops_bash'), false);

    assert.equal(isQuestionTool('goal_ask'), true);
    assert.equal(isQuestionTool('ask_user_question'), true);
    assert.equal(isQuestionTool('ops_bash'), false);
});

test('★★ 源码里不许写死某家生态名（认形状不认名字）', async () => {
    const source = await import('node:fs').then((fs) => fs.readFileSync(new URL('../src/activity.js', import.meta.url), 'utf8'));
    for (const word of ['agent-teams', 'agent_teams', 'AgentTeams', 'AgentTeam']) {
        assert.ok(!source.includes(word), `不许出现具体生态名「${word}」（含注释）`);
    }
});

test('★★ 失败的工具调用：ok=false 且有报错签名（成功与否都要能判）', () => {
    const turn = createTurnActivity({ sessionId: 's1', turnId: '1', at: 1 });
    applyToolResult(turn, {
        tool: 'ops_bash',
        args: { command: 'boom' },
        isError: true,
        result: { content: '命令以退出码 1 结束', isError: true },
        at: 2,
    });
    assert.equal(turn.tools.length, 1);
    assert.equal(turn.tools[0].ok, false, '失败的调用 ok=false');
    assert.ok(turn.tools[0].errorSignature, '失败必须有报错签名');
    assert.equal(turn.tools[0].errorSignature.startsWith('e-'), true, '报错签名用 e- 前缀');
});

test('★★★ t101：采集层**先归一化再哈希** —— 同一失败命令跑四次（耗时/临时路径/时间戳都不同）⇒ 稳定指纹相同', () => {
    // ★ 这条钉的是**真机症状的根因**（t87 真机复验：模型真跑了 4 次同一失败命令，层3 仍不命中）。
    //   失败命令的输出里带**运行期信息**（耗时、临时路径、时间戳）⇒ 直接哈希原文时
    //   四次指纹各不相同 ⇒ 层3 的「同一动作→同一观察/同一报错反复」永远凑不齐。
    const outputs = [
        '[exit code: 7]\nnode -e "process.exit(7)"\n耗时 1.23s\n临时文件 /tmp/tmpA1B2\n2026-12-09T01:02:03.456Z',
        '[exit code: 7]\nnode -e "process.exit(7)"\n耗时 9.87s\n临时文件 /tmp/tmpC3D4\n2026-12-09T01:02:44.001Z',
        '[exit code: 7]\nnode -e "process.exit(7)"\n耗时 0.42s\n临时文件 /tmp/tmpE5F6\n2026-12-09T01:03:02.789Z',
        '[exit code: 7]\nnode -e "process.exit(7)"\n耗时 12.5s\n临时文件 /tmp/tmpG7H8\n2026-12-09T01:03:19.010Z',
    ];
    const entries = outputs.map((content, index) => {
        const turn = createTurnActivity({ sessionId: 's1', turnId: 't' + index, at: 1 });
        applyToolResult(turn, {
            tool: 'ops_bash',
            args: { command: 'node -e "process.exit(7)"' },
            isError: true,
            result: { content, isError: true },
            at: 2,
        });
        return turn.tools[0];
    });
    // ① 稳定指纹：四次**逐字相同**。
    assert.equal(
        new Set(entries.map((one) => one.resultFingerprint)).size,
        1,
        '★ 四次的结果指纹必须相同（实际：' + JSON.stringify(entries.map((one) => one.resultFingerprint)) + '）',
    );
    assert.equal(
        new Set(entries.map((one) => one.errorSignature)).size,
        1,
        '★ 四次的报错签名必须相同（实际：' + JSON.stringify(entries.map((one) => one.errorSignature)) + '）',
    );
    // ② 反证：**原始哈希**确实各不相同 —— 不这么归一化就会散（这正是真机层3 打不中的原因）。
    assert.equal(
        new Set(outputs.map((one) => fingerprintText(one, 'r'))).size,
        4,
        '★ 直接哈希原文时四次必然不同（说明这条用例真的在钉「归一化」这件事）',
    );
    // ③ **只留指纹**：活动对象里不许出现原文（施工总纲 §6.2 的硬约束）。
    const turn = createTurnActivity({ sessionId: 's1', turnId: 'tx', at: 1 });
    applyToolResult(turn, {
        tool: 'ops_bash',
        args: { command: 'boom' },
        isError: true,
        result: { content: outputs[0], isError: true },
        at: 2,
    });
    const dumped = JSON.stringify(turn);
    assert.ok(!dumped.includes('耗时'), '★ 活动对象里不许留原文');
    assert.ok(!dumped.includes('tmpA1B2'), '★ 活动对象里不许留临时路径原文');
    assert.ok(!dumped.includes('exit code'), '★ 活动对象里不许留报错原文');
});

test('★★★ t101 反证：**不同的失败**仍要给出不同的稳定指纹（别把什么都归一成一样）', () => {
    const a = createTurnActivity({ sessionId: 's1', turnId: 'a', at: 1 });
    applyToolResult(a, {
        tool: 'ops_bash',
        args: { command: 'x' },
        isError: true,
        result: { content: '命令以退出码 1 结束：找不到文件 alpha', isError: true },
        at: 2,
    });
    const b = createTurnActivity({ sessionId: 's1', turnId: 'b', at: 1 });
    applyToolResult(b, {
        tool: 'ops_bash',
        args: { command: 'x' },
        isError: true,
        result: { content: '命令以退出码 1 结束：找不到文件 beta', isError: true },
        at: 2,
    });
    assert.notEqual(
        a.tools[0].resultFingerprint,
        b.tools[0].resultFingerprint,
        '★ 不同的报错内容 ⇒ 不同的结果指纹（别归一化过头）',
    );
});

test('★★★ 新口径（替换旧 t102）：非零退出码但 isError=false ⇒ 采集层不算失败（ok=true、errorSignature 空、算推进）', () => {
    // ★ 2026-12-19 扩大修复：dsh-ops 的契约是「退出码非 0 照样算调用成功，只把退出码报告出来」
    //   （isError:false，内容里有 [exit code: 9]）⇒ 退出码是命令结果，不是工具失败。
    //   旧 t102 曾把这里判成失败 / 算无推进，已按新契约改写。
    const turn = createTurnActivity({ sessionId: 's1', turnId: '1', at: 1 });
    const result = { content: '[exit code: 9]\n命令失败', isError: false };
    applyToolResult(turn, {
        tool: 'ops_bash',
        args: { command: 'node -e "process.exit(9)"' },
        isError: false,
        result,
        at: 2,
    });
    assert.equal(isErrorResult(result), false, '★ 唯一失败定义：isError=false 不算失败');
    assert.equal(turn.tools[0].ok, true, '★ 非零退出码 ⇒ 仍算成功（不算失败）');
    assert.equal(turn.tools[0].errorSignature, '', '★ 成功没有报错签名');
    // 算推进：这个回放轮带一个 ok=true 的工具调用 ⇒ 有进展（判定内核据此不把该轮算无进展）。

    // 命令类真实宿主形状：退出码 1 且有正常输出，isError:false。
    const command = createTurnActivity({ sessionId: 's1', turnId: '2', at: 1 });
    const hostResult = {
        isError: false,
        content: [{ type: 'text', text: 'boom\n[exit code: 1]\n' }],
        value: { stdout: { text: 'boom\n', truncated: false }, stderr: { text: '', truncated: false }, exitCode: 1 },
        meta: { opsShell: { exitCode: 1 } },
    };
    applyToolResult(command, {
        tool: 'pwsh',
        args: { command: 'Write-Output boom; exit 1' },
        isError: false,
        result: hostResult,
        at: 2,
    });
    assert.equal(command.tools[0].ok, true, '★ 退出码 1 的正常命令 ⇒ ok=true');
    assert.equal(command.tools[0].errorSignature, '', '★ 退出码 1 的正常命令 ⇒ 无报错签名');
});

test('★★★ 新口径：非命令工具结果 isError=false 但正文有 `[exit code: 1]` 行 ⇒ 不算失败（只读日志场景）', () => {
    const turn = createTurnActivity({ sessionId: 's1', turnId: '1', at: 1 });
    const result = {
        isError: false,
        content: [{ type: 'text', text: 'build.log 第 12 行：\n[exit code: 1] npm test failed\n第 13 行：done' }],
    };
    applyToolResult(turn, {
        tool: 'read',
        args: { file_path: 'build.log' },
        isError: false,
        result,
        at: 2,
    });
    assert.equal(isErrorResult(result), false, '只读日志里的 [exit code: 1] 行不是这次调用失败');
    assert.equal(turn.tools[0].ok, true, '只读日志场景 ok=true');
    assert.equal(turn.tools[0].errorSignature, '', '只读日志场景没有报错签名');
});

test('★★★ 新口径：退出码 0 / 没有退出码 / 结构化退出码非 0 都按宿主报告走（isError:false ⇒ 成功）', () => {
    const ok = createTurnActivity({ sessionId: 's1', turnId: '1', at: 1 });
    applyToolResult(ok, {
        tool: 'ops_bash',
        args: { command: 'echo hi' },
        isError: false,
        result: { content: '[exit code: 0]\nhi', isError: false },
        at: 2,
    });
    assert.equal(ok.tools[0].ok, true, '★ 退出码 0 ⇒ 成功');
    assert.equal(ok.tools[0].errorSignature, '', '★ 成功没有报错签名');

    const plain = createTurnActivity({ sessionId: 's1', turnId: '2', at: 1 });
    applyToolResult(plain, {
        tool: 'ops_grep',
        args: { pattern: 'x' },
        isError: false,
        result: { content: '命中 3 处', isError: false },
        at: 2,
    });
    assert.equal(plain.tools[0].ok, true, '★ 没有退出码 ⇒ 仍算成功');
    assert.equal(plain.tools[0].errorSignature, '', '★ 成功没有报错签名');

    const structured = createTurnActivity({ sessionId: 's1', turnId: '3', at: 1 });
    applyToolResult(structured, {
        tool: 'ops_bash',
        args: { command: 'boom' },
        isError: false,
        result: {
            content: '命令输出里没有任何退出码标记',
            isError: false,
            meta: { opsShell: { exitCode: 3 } },
            value: { stdout: { text: 'boom', truncated: false }, stderr: { text: '', truncated: false }, exitCode: 3 },
        },
        at: 2,
    });
    assert.equal(structured.tools[0].ok, true, '★ meta.opsShell.exitCode / value.exitCode 非 0 也不算失败');
    assert.equal(structured.tools[0].errorSignature, '', '★ 结构化退出码非 0 不产生报错签名');
});

test('★★★ 新口径对照：真正宿主失败（isError:true 或有有效 error）仍算失败、ok=false、有归一化报错签名', () => {
    const turn = createTurnActivity({ sessionId: 's1', turnId: '1', at: 1 });
    const result = {
        isError: true,
        content: [{ type: 'text', text: 'Error: write failed at 2026-12-19T01:02:03Z, took 45ms, tmp /tmp/tmpA1B2/x.txt' }],
    };
    applyToolResult(turn, {
        tool: 'write',
        args: { file_path: 'x.txt' },
        isError: true,
        result,
        at: 2,
    });
    assert.equal(turn.tools[0].ok, false, 'isError:true ⇒ ok=false');
    assert.ok(turn.tools[0].errorSignature, '失败必须有报错签名');
    assert.equal(turn.tools[0].errorSignature.startsWith('e-'), true, '报错签名用 e- 前缀');

    // 归一化：同一个错的时间 / 临时路径 / 耗时不同 ⇒ 仍得到同一个 e- 签名；不同错 ⇒ 不同签名。
    const sigA = stableErrorSignature('Error: write failed at 2026-12-19T01:02:03Z, took 45ms, tmp /tmp/tmpA1B2/x.txt');
    const sigB = stableErrorSignature('Error: write failed at 2026-12-19T09:55:10Z, took 987ms, tmp /tmp/tmpC3D4/x.txt');
    const sigC = stableErrorSignature('EACCES: permission denied, open "C:/secret.txt"');
    assert.equal(sigA, sigB, '易变信息不同的同一个错 ⇒ 同一个稳定报错签名');
    assert.notEqual(sigA, sigC, '不同的错 ⇒ 不同签名（别归一化过头）');

    // 兼容形状：isError 缺失但 error 是非空有效对象 ⇒ 仍算失败。
    const legacy = createTurnActivity({ sessionId: 's1', turnId: '2', at: 1 });
    applyToolResult(legacy, {
        tool: 'pwsh',
        args: { command: 'x' },
        isError: false,
        result: { error: { message: 'EACCES: permission denied' } },
        at: 2,
    });
    assert.equal(legacy.tools[0].ok, false, 'isError 缺失 + 有效 error 对象 ⇒ 仍算失败');
    assert.equal(legacy.tools[0].errorSignature.startsWith('e-'), true);

    // 反证：空 / 无效 error 字段（空串、空白、false、0、空对象）不算失败。
    for (const empty of ['', '   ', false, 0, {}, { message: '' }, null, undefined]) {
        const t = createTurnActivity({ sessionId: 's1', turnId: 'e', at: 1 });
        const r = { error: empty };
        applyToolResult(t, { tool: 'pwsh', args: { command: 'x' }, isError: false, result: r, at: 2 });
        assert.equal(isErrorResult(r), false, `空 / 无效 error 不算失败：${JSON.stringify(empty)}`);
        assert.equal(t.tools[0].ok, true, `空 / 无效 error 仍算成功：${JSON.stringify(empty)}`);
        assert.equal(t.tools[0].errorSignature, '', `空 / 无效 error 没有报错签名：${JSON.stringify(empty)}`);
    }
});

test('★★★ t102：args 指纹**键序无关** —— 同内容不同键序算同一个动作', () => {
    // ★ 真机症状（t87 attempt 4）：第 1 次调用是 {"description","command"}、
    //   后 3 次是 {"command","description"} ⇒ 以前 JSON.stringify 出来的指纹不同
    //   ⇒ 判定内核看到的「同一动作」根本对不上 ⇒ 层3 不命中。
    // ★ 口径与参照方 OpenHands Stuck Detector 对齐（动作 = 工具名 + 动作内容，ID/指标不算）。
    const a = createTurnActivity({ sessionId: 's1', turnId: 'a', at: 1 });
    applyToolResult(a, {
        tool: 'ops_bash',
        args: { description: '跑一下', command: 'node -e "process.exit(9)"' },
        isError: true,
        result: { content: '[exit code: 9]\nboom', isError: true },
        at: 2,
    });
    const b = createTurnActivity({ sessionId: 's1', turnId: 'b', at: 1 });
    applyToolResult(b, {
        tool: 'ops_bash',
        args: { command: 'node -e "process.exit(9)"', description: '跑一下' },
        isError: true,
        result: { content: '[exit code: 9]\nboom', isError: true },
        at: 2,
    });
    assert.equal(
        a.tools[0].argsFingerprint,
        b.tools[0].argsFingerprint,
        '★ 同内容不同键序 ⇒ 同一个动作（args 指纹必须逐字相同）',
    );
    // 反证：内容真的不同 ⇒ 指纹不同（别把什么都归一成一样）。
    const c = createTurnActivity({ sessionId: 's1', turnId: 'c', at: 1 });
    applyToolResult(c, {
        tool: 'ops_bash',
        args: { command: '别的命令', description: '跑一下' },
        isError: true,
        result: { content: '[exit code: 9]\nboom', isError: true },
        at: 2,
    });
    assert.notEqual(a.tools[0].argsFingerprint, c.tools[0].argsFingerprint, '★ 内容不同 ⇒ 指纹不同');
});

test('★★★ t102：args 指纹**忽略 ID**（≥10 位数字：时间戳/uuid/hash），小数字仍算不同', () => {
    // ★ 口径与参照方 OpenHands 对齐（动作比较**忽略 ID/指标**），
    //   并且**与本仓老轮次控制 `src/interrupt.js` 的 `normalizeVolatile` 同一把尺**
    //   （连续 ≥10 位的纯数字串 → <num>）。
    const withId = (id) => {
        const turn = createTurnActivity({ sessionId: 's1', turnId: 'x' + id, at: 1 });
        applyToolResult(turn, {
            tool: 'ops_bash',
            args: { command: 'tail -f /var/log/app.log', runId: id },
            isError: true,
            result: { content: '[exit code: 9]\nboom', isError: true },
            at: 2,
        });
        return turn.tools[0].argsFingerprint;
    };
    assert.equal(
        withId('1767220000123'),
        withId('1767220000999'),
        '★ 13 位的时间戳/id 不该让两次调用看起来是不同动作',
    );
    // ★ 小数字**仍然算不同动作**（`sleep 1` 与 `sleep 2` 不是同一个动作 —— 少判，不误判）。
    const small = (n) => {
        const turn = createTurnActivity({ sessionId: 's1', turnId: 's' + n, at: 1 });
        applyToolResult(turn, {
            tool: 'ops_bash',
            args: { command: 'sleep ' + n },
            isError: true,
            result: { content: '[exit code: 9]\nboom', isError: true },
            at: 2,
        });
        return turn.tools[0].argsFingerprint;
    };
    assert.notEqual(small(1), small(2), '★ 小数字仍算不同动作（别把所有数字都抹平）');
});

test('★★ 注入的正文不算「模型回答」（注入标记只认一份名单）', () => {
    const turn = createTurnActivity({ sessionId: 's1', turnId: '1', at: 1 });
    applyAssistantText(turn, { text: '<system-reminder>这是宿主注入的</system-reminder>', at: 2 });
    assert.equal(turn.bodyInjected, true, '注入的正文要标出来');
    assert.ok(turn.bodyFingerprint, '照样留指纹');
    assert.equal(isInjectedText('<goal_round 3>'), true);
    assert.equal(isInjectedText('这是我自己说的话'), false);
});

test('★★ 「明确无需处理」在采集时就地判定（原文过了这一刻就没了）', () => {
    const turn = createTurnActivity({ sessionId: 's1', turnId: '1', at: 1 });
    applyAssistantText(turn, { text: '这条是信息类通知，不需要改目标。', at: 2 });
    assert.equal(turn.bodyNoAction, true, '声明了就不用处理');

    const asked = createTurnActivity({ sessionId: 's1', turnId: '2', at: 1 });
    applyAssistantText(asked, { text: '要不要改目标？', at: 2 });
    assert.equal(asked.bodyNoAction, false, '在问用户就不是「无需处理」（反问与免回答互斥）');

    assert.equal(hasNoActionDeclaration('这句只是通知，不用改目标'), true);
    assert.equal(hasNoActionDeclaration('我这就改'), false);
});

test('★★ 「明确无需处理」英文短语：大小写不敏感、词边界、有问号仍不算无需处理', () => {
    for (const yes of [
        'No action needed.',
        'No action is needed.',
        'NOTHING TO DO here.',
        'No changes needed.',
        'No changes are needed for the export report.',
        'no change required',
        'No further action required.',
        'For your information, the export report is ready.',
        'FYI: export report updated.',
        'Just an FYI.',
        'No follow-up needed.',
        'No follow up needed.',
        'No response needed.',
        'This is informational only.',
        'Not actionable.',
    ]) {
        assert.equal(hasNoActionDeclaration(yes), true, `★ 英文无需处理应命中：${yes}`);
    }
    for (const no of [
        'No action needed?',
        'FYI, is the export report ready?',
        'FYI, could you check the export report?',
        'No changes needed. Are you sure?',
        'Nothing to do with the export report.',
        'The export report needs fixes.',
        'No action neededness.',
        'No changes neededness.',
    ]) {
        assert.equal(hasNoActionDeclaration(no), false, `★ 英文反例/问句不许命中：${no}`);
    }
    // 采集时就地判定也认英文。
    const turn = createTurnActivity({ sessionId: 's1', turnId: '3', at: 1 });
    applyAssistantText(turn, { text: 'FYI: no action needed for the export report.', at: 2 });
    assert.equal(turn.bodyNoAction, true, '英文「无需处理」在采集时也要记成 bodyNoAction');
    const asked = createTurnActivity({ sessionId: 's1', turnId: '4', at: 1 });
    applyAssistantText(asked, { text: 'FYI, do you want me to change the target?', at: 2 });
    assert.equal(asked.bodyNoAction, false, '英文问句不算无需处理');
});

test('★★ 形状不认识的事件不许抛（宁可漏，不弄崩回合）', () => {
    const collector = createActivityCollector({ now: () => 1 });
    assert.equal(collector.onPreStep(null), null);
    assert.equal(collector.onPreStep({}), null);
    assert.equal(collector.onToolPreExecute(null), false);
    assert.equal(collector.onToolResult({}, {}), false);
    assert.equal(collector.onSessionEvent(null, null), false);
    assert.equal(collector.onSessionEvent({}, { type: 'other' }), false);
    assert.equal(collector.onTurnStopping(null), null);
    assert.deepEqual(collector.listTurns('nope'), []);
    assert.equal(collector.getTurn('nope'), null);
});

test('★★ 取值助手：会话 id / 回合 id / 工具名 / 参数 / 结果文本', () => {
    assert.equal(sessionIdOfPayload({ sessionId: 's1' }), 's1');
    assert.equal(sessionIdOfPayload({ agent: { session: { id: 's2' } } }), 's2');
    assert.equal(sessionIdOfPayload({ session: { id: 's3' } }), 's3');
    assert.equal(sessionIdOfPayload({}), '');

    assert.equal(turnIdOfPayload({ turn: 7 }), '7');
    assert.equal(turnIdOfPayload({ turn: { id: 'x' } }), 'x');
    assert.equal(turnIdOfPayload({}), '');

    assert.equal(toolNameOf({ name: 'ops_bash' }), 'ops_bash');
    assert.equal(toolNameOf({ tool: 'goal_ask' }), 'goal_ask');
    assert.equal(toolNameOf(null), '');

    assert.deepEqual(toolArgsOf({ args: { a: 1 } }), { a: 1 });
    assert.deepEqual(toolArgsOf({ arguments: '{"b":2}' }), { b: 2 });
    assert.deepEqual(toolArgsOf({ args: '不是 JSON' }), {}, '解析不了的参数按空对象（不猜）');

    assert.equal(resultTextOf({ content: 'hi' }), 'hi');
    assert.equal(resultTextOf({ content: [{ text: 'a' }, 'b'] }), 'a b');
    assert.equal(resultTextOf(null), '');
    assert.equal(isErrorResult({ isError: true }), true);
    assert.equal(isErrorResult({ content: 'error: boom' }), false, '结果里贴了报错字样不算失败');

    assert.equal(assistantTextOf({ message: { content: [{ text: '正文' }] } }), '正文');
    assert.equal(userMessagesOf({ decision: { messages: [{ role: 'user', content: '在' }] } }).length, 1);
    assert.equal(userMessagesOf({ decision: { messages: [{ role: 'assistant', content: '不在' }] } }).length, 0);
});

test('★★ 去标点：纯符号与单字都归零（供纯应答豁免用）', () => {
    assert.equal(stripPunctuation('好的。'), '好的');
    assert.equal(stripPunctuation('好 👌'), '好');
    assert.equal(stripPunctuation('。。。'), '');
    assert.equal(stripPunctuation('  '), '');
});

test('★★ 采集器不写盘（纯内存模块，零 fs 依赖）', async () => {
    const source = await import('node:fs').then((fs) => fs.readFileSync(new URL('../src/activity.js', import.meta.url), 'utf8'));
    // ★ 只查**真的 import**（注释里提到「不 import node:fs」不算数）。
    assert.ok(!/from\s+'node:fs'/.test(source), '活动采集不许 import 磁盘');
    assert.ok(!/require\('node:fs'\)/.test(source), '活动采集不许 require 磁盘');
    assert.ok(!/from\s+'node:path'/.test(source), '活动采集不许 import 路径库');
    assert.ok(!/from '\.\/ledger\.js'/.test(source), '不许 import 老账本');
    // 顺带确认：采集器用起来不需要 logger（没有日志依赖）。
    const collector = createActivityCollector({ now: () => 1 });
    collector.onPreStep(preStep('s1', '在', 1));
    assert.ok(collector.getTurn('s1'));
    assert.ok(quiet);
});
