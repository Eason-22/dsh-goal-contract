/**
 * t5：固定具名验收员子代理接入里程碑验收路径的**集成测试**（假宿主，不调任何真实模型）。
 *
 * 走的都是生产路径：apply(ctx, { stateDir, critic }) 挂载插件 → 注册的 goal_lifecycle / goal_milestone 工具 →
 * index.js 的 reviewEvidence → critic.js 的 reviewMilestoneEvidence → reviewer-agent 控制器 →
 * 假 subagents / agentPresets / events（与 reviewer-agent.test.mjs 同一套宿主契约形状）。
 *
 * 钉住：
 *   ① 首次 accept：新建名为 reviewer 的子代理（零工具预设 + restrict({allow:[]})），
 *      用 critic 配置的 provider/model 路由（agentOptions），身份写入 stateDir/reviewer-agent.json；
 *   ② 第二次 accept：发消息给同一个 childId（不再新起 reviewer）；
 *   ③ 卸载 + 重新 apply（模拟插件重载）：按持久化身份先找/冷恢复同一个 child，不新建顶替；
 *   ④ 冻结 rubric 路径（judge=model）同样走这个固定 reviewer，并复用同一个 child；
 *   ⑤ 子代理服务缺失 / startActivation 失败 / 冷恢复失败 / 返回非法结果 / stopReason=error /
 *      用户取消 ⇒ degraded（未评审）+ 原有欠账，绝不退到裸 llm.stream，绝不换人顶替；
 *   ⑥ critic.enabled=false ⇒ 只用代码核对（不碰子代理、不碰 llm）；
 *   ⑦ 子代理调用方（member）也挂到树根 lead 下，每个父会话只有一个固定身份；
 *   ⑧ createReviewerAgentFileStore 的读写 / 损坏 / 无 stateDir 行为。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    apply,
    createReviewerAgentFileStore,
    REVIEWER_AGENT_STATE_FILE,
} from '../src/index.js';
import {
    REVIEWER_AGENT_LABEL,
    REVIEWER_PRESET_ID,
    REVIEWER_PROVIDER_NAME,
    reviewerStoreKey,
} from '../src/reviewer-agent.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/reviewer-agent-integration.test.mjs' });

const makeTempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-reviewer-int-'));

function createHost(options = {}) {
    const state = {
        startCalls: [],
        sendCalls: [],
        restrictCalls: [],
        getAllCalls: [],
        interruptCalls: [],
        disposed: [],
        registeredPresets: new Map(),
        presetRegistrations: 0,
        liveAgents: new Map(),
        catalog: new Map(),
        runByChild: new Map(),
        turns: [],
        responses: [],
        nextId: 1,
        auto: options.auto !== false,
        disableSubagents: false,
        disableAgentPresets: false,
        disableAgents: false,
        startActivationError: null,
        sendMessageError: null,
        llmStreamCalls: 0,
        lead: null,
    };
    let activeListeners = new Map();

    function emit(name, payload) {
        for (const handler of [...(activeListeners.get(name) ?? [])]) handler(payload);
    }

    function buildAgent(childId, header, fallbackParent) {
        let restriction = null;
        const baseTools = ['read_file', 'write_file', 'run_command'];
        const tools = {
            restrict(filter) {
                restriction = filter;
                state.restrictCalls.push({ childId, filter });
                return () => { restriction = null; };
            },
            getAll() {
                state.getAllCalls.push({ childId });
                const allow = restriction && Array.isArray(restriction.allow) ? new Set(restriction.allow) : null;
                return baseTools
                    .filter((name) => allow === null || allow.has(name))
                    .map((name) => ({ name }));
            },
        };
        return {
            id: childId,
            session: { header: { ...header } },
            ctx: { tools, get(name) { return name === 'tools' ? tools : undefined; } },
            root: state.lead ?? fallbackParent,
        };
    }

    function createFreshChild(spec, childId) {
        const header = {
            id: childId,
            parentSession: spec.parent.id,
            origin: 'subagent',
            agentPreset: spec.agentPreset,
        };
        state.catalog.set(childId, header);
        const agent = buildAgent(childId, header, spec.parent);
        state.liveAgents.set(childId, agent);
        try {
            emit('agent/created', { agent, source: 'startup' });
        } catch (error) {
            state.liveAgents.delete(childId);
            state.catalog.delete(childId);
            throw error;
        }
        return agent;
    }

    function resumeChild(childId, fallbackParent) {
        const header = state.catalog.get(childId);
        if (!header) {
            throw Object.assign(new Error(`subagent "${childId}" has no continuation state and cannot be resumed`), { code: 'NOT_RESUMABLE' });
        }
        const agent = buildAgent(childId, { ...header }, fallbackParent);
        state.liveAgents.set(childId, agent);
        try {
            emit('agent/created', { agent, source: 'resume' });
        } catch (error) {
            state.liveAgents.delete(childId);
            throw error;
        }
        return agent;
    }

    function completeTurn(entry, override = {}) {
        const index = state.turns.indexOf(entry);
        if (index >= 0) state.turns.splice(index, 1);
        const reply = { ...(state.responses.shift() ?? {}), ...override };
        const text = typeof reply.text === 'string' ? reply.text : '';
        const stopReason = typeof reply.stopReason === 'string' ? reply.stopReason : 'completed';
        if (entry.kind === 'create') {
            state.liveAgents.delete(entry.childId);
            entry.deferred.resolve({
                output: text === '' ? [] : [{ type: 'text', text }],
                stopReason,
                ...(typeof reply.diagnostic === 'string' ? { diagnostic: reply.diagnostic } : {}),
            });
            return;
        }
        state.liveAgents.delete(entry.childId);
        emit('subagent/end', {
            runId: entry.runId,
            provider: 'spawn',
            parentSessionId: entry.parentSessionId,
            id: entry.childId,
            local: true,
            stopReason,
            ...(text === '' ? {} : { lastAssistantMessage: [{ type: 'text', text }] }),
        });
    }

    function scheduleAuto(entry, override) {
        if (!state.auto) return;
        queueMicrotask(() => {
            if (state.turns.includes(entry)) completeTurn(entry, override);
        });
    }

    const agentPresets = {
        async register(definition) {
            if (state.registeredPresets.has(definition.id)) {
                throw new Error(`Duplicate agent preset: ${definition.id}`);
            }
            state.presetRegistrations += 1;
            state.registeredPresets.set(definition.id, JSON.parse(JSON.stringify(definition)));
            let active = true;
            return async () => {
                if (!active) return;
                active = false;
                state.registeredPresets.delete(definition.id);
            };
        },
        presetForSession(session) {
            return session?.header?.agentPreset ?? null;
        },
    };

    const providerInfo = {
        name: 'spawn',
        continuable: true,
        inheritsParentContext: false,
        capabilities: { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true },
    };

    const subagents = {
        rootOf(agent) {
            return agent.root ?? agent;
        },
        getProvider(name) {
            return providerInfo.name === name ? providerInfo : undefined;
        },
        async startActivation(spec) {
            state.startCalls.push(spec);
            if (state.startActivationError) throw state.startActivationError;
            if (spec.provider !== providerInfo.name) {
                throw Object.assign(new Error(`no subagent provider registered for "${spec.provider}"`), { code: 'NO_PROVIDER' });
            }
            const childId = `child-${state.nextId++}`;
            createFreshChild(spec, childId);
            const runId = `run-${state.nextId++}`;
            state.runByChild.set(childId, runId);
            emit('subagent/start', {
                runId, provider: spec.provider, parentSessionId: spec.parent.id, id: childId, local: true,
            });
            const deferred = Promise.withResolvers();
            const entry = {
                kind: 'create', childId, parentSessionId: spec.parent.id, runId, spec, deferred,
            };
            state.turns.push(entry);
            scheduleAuto(entry);
            return {
                childId,
                name: spec.name ?? childId,
                messageId: `msg-${state.nextId++}`,
                result: deferred.promise,
                dispose: async () => { state.disposed.push({ childId, how: 'activation.dispose' }); },
            };
        },
        async sendMessage(sender, targetId, content, sendOptions) {
            state.sendCalls.push({ sender, targetId, content, signal: sendOptions?.signal });
            if (state.sendMessageError) throw state.sendMessageError;
            const header = state.catalog.get(targetId);
            if (!header) {
                throw Object.assign(new Error(`subagent "${targetId}" is unavailable`), { code: 'NOT_RESUMABLE' });
            }
            let runId;
            if (state.liveAgents.get(targetId)) {
                runId = state.runByChild.get(targetId) ?? `run-${state.nextId++}`;
                state.runByChild.set(targetId, runId);
            } else {
                resumeChild(targetId, sender);
                runId = `run-${state.nextId++}`;
                state.runByChild.set(targetId, runId);
                emit('subagent/start', {
                    runId, provider: 'spawn', parentSessionId: header.parentSession, id: targetId, local: true,
                });
            }
            const entry = {
                kind: 'send', childId: targetId, parentSessionId: header.parentSession, runId, content,
            };
            state.turns.push(entry);
            scheduleAuto(entry);
            return `msg-${state.nextId++}`;
        },
        interrupt(childId, authority) {
            state.interruptCalls.push({ childId, authority });
        },
    };

    const getService = (name) => {
        if (name === 'subagents') return state.disableSubagents ? undefined : subagents;
        if (name === 'agentPresets') return state.disableAgentPresets ? undefined : agentPresets;
        if (name === 'agents') {
            if (state.disableAgents) return undefined;
            return { get(id) { return state.liveAgents.get(id) ?? undefined; } };
        }
        if (name === 'llm') {
            return {
                stream() {
                    state.llmStreamCalls += 1;
                    throw new Error('集成测试：里程碑验收员不应调用裸 llm.stream');
                },
            };
        }
        return undefined;
    };

    function makeLead(id) {
        const lead = {
            id,
            session: { id, header: { id } },
            ctx: { get() { return undefined; } },
            root: null,
        };
        lead.root = lead;
        state.lead = lead;
        return lead;
    }

    function makeMember(id, root) {
        return {
            id,
            session: { id, header: { id, parentSession: root.id, origin: 'subagent' } },
            ctx: { get() { return undefined; } },
            root,
        };
    }

    function queueReply(text, extra = {}) {
        state.responses.push({ text, ...extra });
    }

    function mount({ dir, criticEnabled = true, critic = {} } = {}) {
        const listeners = new Map();
        const effects = [];
        const tools = new Map();
        const logs = [];
        const push = (...args) => logs.push(args.map((one) => String(one)).join(' '));
        const logger = { info: push, warn: push, error: push, debug: push };
        const ctxOn = (name, handler) => {
            if (!listeners.has(name)) listeners.set(name, new Set());
            listeners.get(name).add(handler);
            return () => { listeners.get(name)?.delete(handler); };
        };
        const registerEffect = (callback) => {
            const cleanup = callback();
            if (typeof cleanup === 'function') effects.push(cleanup);
            return cleanup;
        };
        activeListeners = listeners;
        const ctx = {
            logger,
            provide: () => {},
            reflect: { get: (name) => getService(name) },
            get: (name) => getService(name),
            on: ctxOn,
            effect: registerEffect,
            inject(_deps, cb) {
                const tctx = {
                    tools: {
                        register(definition) {
                            if (definition && typeof definition.name === 'string') tools.set(definition.name, definition);
                            return () => {};
                        },
                        guard: () => () => {},
                    },
                    effect: registerEffect,
                    get: (name) => getService(name),
                };
                return cb(tctx);
            },
        };
        const criticConfig = {
            enabled: criticEnabled,
            provider: critic.provider ?? 'deepseek-account',
            model: critic.model ?? 'deepseek-flash',
            ...(critic.reasoningEffort !== undefined ? { reasoningEffort: critic.reasoningEffort } : {}),
        };
        const service = apply(ctx, { stateDir: dir, critic: criticConfig });
        return {
            ctx,
            service,
            tools,
            logs,
            listeners,
            effects,
            logText: () => logs.join('\n'),
            unload: async () => {
                for (const cleanup of effects.splice(0)) {
                    try { await cleanup(); } catch (error) { void error; }
                }
                listeners.clear();
            },
        };
    }

    return { state, subagents, agentPresets, makeLead, makeMember, queueReply, mount, emit };
}

function readReviewerRecord(dir, parentSessionId) {
    const file = path.join(dir, REVIEWER_AGENT_STATE_FILE);
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed?.reviewers?.[reviewerStoreKey(parentSessionId)] ?? null;
}

async function waitForTurn(host) {
    for (let i = 0; i < 800 && host.state.turns.length === 0; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.ok(host.state.turns.length > 0, '假宿主：没有等到验收员回合');
    return host.state.turns[0];
}

const PASS_REPLY = '{"verdict":"pass","reason":"证据直接支持这条结论"}';
const SIMPLE_EVIDENCE = 'node --version';

test('★ 首次创建 → 第二次复用同一 child → 卸载重载后冷恢复同一个 reviewer（标准证据路径）', async () => {
    const dir = makeTempDir();
    try {
        const host = createHost();
        const lead = host.makeLead('lead-std');
        const init = { dir, criticEnabled: true, critic: { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'low' } };
        const api1 = host.mount(init);
        const declared = await api1.tools.get('goal_lifecycle').execute({
            action: 'declare', objective: '固定验收员集成（标准路径）', acceptance: ['甲', '乙', '丙'],
        }, { agent: lead });
        assert.equal(declared.ok, true, `声明必须成功：${declared.message}`);

        // ── 第一次：创建固定具名 reviewer 子代理 ──
        host.queueReply(PASS_REPLY);
        const first = await api1.tools.get('goal_milestone').execute({
            action: 'accept', index: 1, evidence: SIMPLE_EVIDENCE,
        }, { agent: lead });
        assert.equal(first.ok, true, `第一次验收应通过：${first.message}`);
        assert.equal(host.state.startCalls.length, 1, '第一次应恰好创建一个 reviewer 子代理');
        const created = host.state.startCalls[0];
        assert.equal(created.name, 'reviewer', '固定名称必须是 reviewer');
        assert.equal(created.label, REVIEWER_AGENT_LABEL);
        assert.equal(created.provider, REVIEWER_PROVIDER_NAME);
        assert.equal(created.parent, lead, 'reviewer 挂在调用方会话树根 lead 下');
        assert.equal(created.delivery, 'caller', '首轮结果只回调用方（delivery=caller）');
        assert.equal(created.agentPreset, REVIEWER_PRESET_ID, '创建时指定专用零工具预设');
        assert.deepEqual(created.agentOptions, {
            provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'low',
        }, '★ reviewer 沿用 critic 配置的 provider/model/思考强度 路由');
        assert.equal('maxTokens' in created.agentOptions, false, '★ 不传 maxTokens（验收员不设输出上限）');
        assert.equal('maxTokens' in created, false, '★ startActivation 请求本身不传 maxTokens');
        assert.equal('timeoutMs' in created, false, '★ 不传 timeoutMs / budgetMs（不设自动超时/预算）');
        assert.equal(created.prompt.length, 1, 'prompt 以单条文本块送入');
        const firstPrompt = String(created.prompt[0]?.text ?? '');
        assert.match(firstPrompt, /你是「里程碑验收员」/u, '★ 系统提示词（验收员人格）随 prompt 全文送入');
        assert.match(firstPrompt, /这条验收条目的原文：甲/u, '★ 用户提示词（本条里程碑原文）在 prompt 里');
        assert.match(firstPrompt, /node --version/u, '★ 证据命令在 prompt 里');
        assert.match(firstPrompt, /v\d+/u, '★ 命令真实输出全文在 prompt 里');

        // 零工具隔离：专用预设挂原生注册表 allow=[]（挡住 CUA 后注入）+ 运行时 restrict({allow:[]}) + getAll 复核为空。
        const presetDef = host.state.registeredPresets.get(REVIEWER_PRESET_ID);
        assert.ok(presetDef, '应注册零工具验收员预设');
        assert.deepEqual(presetDef.plugins, [
            { id: 'tool-registry-native', name: '@deepseek-ai/dsh-tool-registry-native', config: { allow: [] } },
        ], '★ 预设必须用原生注册表的空 allow 名单（plugins:[] 在真机会被 CUA 注入 cua_run_code）');
        assert.deepEqual(host.state.restrictCalls[0], { childId: 'child-1', filter: { allow: [] } }, '★ 运行时 restrict({allow:[]})');
        assert.ok(host.state.getAllCalls.length >= 1, '★ 控制器真的做了 getAll 可见工具复核');
        assert.equal(host.state.catalog.get('child-1').agentPreset, REVIEWER_PRESET_ID);
        assert.equal(host.state.llmStreamCalls, 0, '★ 全程没有回退到裸 llm.stream');

        // 持久化身份（stateDir/reviewer-agent.json，无 BOM）：name/childId/模型路由。
        const file = path.join(dir, REVIEWER_AGENT_STATE_FILE);
        assert.equal(fs.existsSync(file), true, '应写入 stateDir 下的身份文件');
        const raw = fs.readFileSync(file, 'utf8');
        assert.notEqual(raw.charCodeAt(0), 0xFEFF, '身份文件不许带 BOM');
        const record = readReviewerRecord(dir, 'lead-std');
        assert.equal(record.childId, 'child-1');
        assert.equal(record.name, 'reviewer');
        assert.equal(record.label, REVIEWER_AGENT_LABEL);
        assert.equal(record.provider, REVIEWER_PROVIDER_NAME);
        assert.equal(record.presetId, REVIEWER_PRESET_ID);
        assert.ok(api1.logText().includes('childId=child-1'), '日志应显示固定 reviewer 的 childId');
        assert.match(api1.logText(), /reviewer/u, '日志应显示固定名称 reviewer');
        assert.match(api1.logText(), /首次创建/u, '日志应标出首次创建');

        // ── 第二次：发消息给同一个 child，不再新起 reviewer ──
        host.queueReply('{"verdict":"pass","reason":"第二条也够"}');
        const second = await api1.tools.get('goal_milestone').execute({
            action: 'accept', index: 2, evidence: SIMPLE_EVIDENCE,
        }, { agent: lead });
        assert.equal(second.ok, true, `第二次验收应通过：${second.message}`);
        assert.equal(host.state.startCalls.length, 1, '★ 第二次验收不得再创建 reviewer');
        assert.equal(host.state.sendCalls.length, 1, '第二次应走 sendMessage 复用同一 child');
        assert.equal(host.state.sendCalls[0].targetId, 'child-1', '★ 发消息给同一个 childId');
        assert.equal(host.state.sendCalls[0].sender, lead);
        const secondPrompt = String(host.state.sendCalls[0].content?.[0]?.text ?? '');
        assert.match(secondPrompt, /你是「里程碑验收员」/u);
        assert.match(secondPrompt, /这条验收条目的原文：乙/u, '第二轮 prompt 是新的那条里程碑');
        assert.equal(api1.logText().split('childId=child-1').length - 1 >= 2, true, '两轮日志都是同一个 childId');
        assert.equal(readReviewerRecord(dir, 'lead-std').childId, 'child-1', '持久化身份仍是同一个 child');

        // ── 卸载（清理 effect）→ 重新 apply（模拟插件重载）→ 冷恢复同一个 child ──
        await api1.unload();
        assert.equal(host.state.registeredPresets.size, 0, '卸载时应注销零工具预设');
        const api2 = host.mount(init);
        host.queueReply('{"verdict":"pass","reason":"重载后还是同一个人"}');
        const third = await api2.tools.get('goal_milestone').execute({
            action: 'accept', index: 3, evidence: SIMPLE_EVIDENCE,
        }, { agent: lead });
        assert.equal(third.ok, true, `重载后的验收应通过：${third.message}`);
        assert.equal(host.state.presetRegistrations, 2, '重载后应重新注册同名零工具预设（旧预设已在卸载时注销）');
        assert.equal(host.state.startCalls.length, 1, '★ 重载后不得新起 reviewer（不能因为内存丢了就换人）');
        assert.equal(host.state.sendCalls.length, 2, '重载后应按持久化身份发消息给原 child');
        assert.equal(host.state.sendCalls[1].targetId, 'child-1', '★ 重载后冷恢复的是同一个 childId');
        assert.match(api2.logText(), /childId=child-1/u, '重载后的日志显示同一个 childId');
        assert.match(api2.logText(), /冷恢复/u, '重载后的日志标出冷恢复');
        assert.equal(readReviewerRecord(dir, 'lead-std').childId, 'child-1', '持久化身份未被改写');
        assert.equal(host.state.llmStreamCalls, 0, '★ 全程没有裸 llm.stream 调用');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ 冻结 rubric 路径（judge=model）同样经固定 reviewer 子代理，并复用同一个 child', async () => {
    const dir = makeTempDir();
    try {
        const host = createHost();
        const lead = host.makeLead('lead-rubric');
        const api = host.mount({ dir, criticEnabled: true, critic: { provider: 'deepseek-account', model: 'deepseek-flash' } });
        const declared = await api.tools.get('goal_lifecycle').execute({
            action: 'declare',
            objective: '固定验收员集成（rubric 路径）',
            milestones: [{
                id: 'm1',
                title: '导出按钮能出文件',
                acceptance: [{
                    id: 'a1',
                    claim: '点导出能出文件',
                    judge: 'model',
                    rubric: ['命令输出能证明导出成功', '输出里有可用路径'],
                    checks: [{ id: 'c1', kind: 'command', command: 'node --version' }],
                }],
            }],
        }, { agent: lead });
        assert.equal(declared.ok, true, `声明必须成功：${declared.message}`);

        host.queueReply('{"verdict":"fail","failed":[2],"reason":"没看到导出路径"}');
        const first = await api.tools.get('goal_milestone').execute({
            action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: '我提交的证据原文：导出了 out.csv',
        }, { agent: lead });
        assert.equal(first.ok, false, 'rubric 评审说不过 ⇒ 不算完成');
        assert.deepEqual(first.rubricFailed, [2], '应带回不过的 rubric 序号');
        assert.equal(host.state.startCalls.length, 1, '冻结 rubric 路径首次也应创建固定 reviewer');
        assert.equal(host.state.startCalls[0].name, 'reviewer');
        assert.deepEqual(host.state.startCalls[0].agentOptions, {
            provider: 'deepseek-account', model: 'deepseek-flash',
        });
        const rubricPrompt = String(host.state.startCalls[0].prompt?.[0]?.text ?? '');
        assert.match(rubricPrompt, /判据（\*\*声明时冻结/u, '★ 冻结 rubric 判据进入 reviewer prompt');
        assert.match(rubricPrompt, /命令输出能证明导出成功/u);
        assert.match(rubricPrompt, /机器检查的真实输出/u, '★ 机器检查输出全文进入 prompt');
        assert.match(rubricPrompt, /我提交的证据原文：导出了 out\.csv/u, '★ 提交的证据原文进入 prompt');

        host.queueReply('{"verdict":"pass","failed":[],"reason":"两条判据都有支持"}');
        const second = await api.tools.get('goal_milestone').execute({
            action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: '第二轮证据：路径 /tmp/out.csv',
        }, { agent: lead });
        assert.equal(second.ok, true, `第二轮 rubric 通过应记完成：${second.message}`);
        assert.equal(host.state.startCalls.length, 1, '★ rubric 第二轮复用同一 reviewer，不再新建');
        assert.equal(host.state.sendCalls.length, 1, 'rubric 第二轮应发消息给同一个 child');
        assert.equal(host.state.sendCalls[0].targetId, 'child-1');
        const secondPrompt = String(host.state.sendCalls[0].content?.[0]?.text ?? '');
        assert.match(secondPrompt, /前几次评审记录/u, '★ 第二轮 rubric 历史（全量）进入 prompt');
        assert.match(secondPrompt, /【rubric 2】/u, '★ 历史理由带 rubric 序号进入 prompt');
        assert.match(secondPrompt, /我提交的证据原文：导出了 out\.csv/u, '★ 历史里的当时证据原文进入 prompt');
        assert.equal(host.state.llmStreamCalls, 0, '★ rubric 路径也没有裸 llm.stream');
        assert.equal(readReviewerRecord(dir, 'lead-rubric').childId, 'child-1');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ 子代理服务缺失：未评审 + 原有欠账，不新建、不回退裸 llm.stream', async () => {
    const dir = makeTempDir();
    try {
        const host = createHost();
        host.state.disableSubagents = true;
        const lead = host.makeLead('lead-no-subagents');
        const api = host.mount({ dir, criticEnabled: true });
        await api.tools.get('goal_lifecycle').execute({ action: 'declare', objective: '服务缺失', acceptance: ['跑通测试'] }, { agent: lead });
        const result = await api.tools.get('goal_milestone').execute({ action: 'accept', index: 1, evidence: SIMPLE_EVIDENCE }, { agent: lead });
        assert.equal(result.ok, false, '★ 子代理服务缺失 ⇒ 不算完成');
        assert.equal(result.reviewerDown, true, '★ 按未评审记欠账');
        assert.match(String(result.message), /不算完成/u);
        assert.match(String(result.message), /未评审|没有经过有效评审/u);
        assert.equal(host.state.startCalls.length, 0);
        assert.equal(host.state.sendCalls.length, 0);
        assert.equal(host.state.llmStreamCalls, 0, '★ 绝不静默回退到裸 llm.stream');
        const listed = await api.tools.get('goal_note').execute({ action: 'list' }, { agent: lead });
        assert.equal(listed.debts.length, 1, '应记一条未评审欠账');
        const history = await api.service.ledger.history('lead-no-subagents');
        assert.equal(history.filter((one) => one.kind === 'accept').length, 0, '账本里没有完成记录');
        assert.equal(readReviewerRecord(dir, 'lead-no-subagents'), null, '没有创建任何 reviewer 身份');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ startActivation 创建失败：未评审 + 欠账，不换人顶替、不回退裸 llm.stream', async () => {
    const dir = makeTempDir();
    try {
        const host = createHost();
        host.state.startActivationError = new Error('宿主拒绝启动子代理（spawn denied）');
        const lead = host.makeLead('lead-create-fail');
        const api = host.mount({ dir, criticEnabled: true });
        await api.tools.get('goal_lifecycle').execute({ action: 'declare', objective: '创建失败', acceptance: ['跑通测试'] }, { agent: lead });
        const result = await api.tools.get('goal_milestone').execute({ action: 'accept', index: 1, evidence: SIMPLE_EVIDENCE }, { agent: lead });
        assert.equal(result.ok, false);
        assert.equal(result.reviewerDown, true);
        assert.match(String(result.message), /没有经过有效评审|未评审/u);
        assert.ok(String(result.message).includes('spawn denied') || api.logText().includes('spawn denied'), '失败原因要说出来');
        assert.equal(host.state.startCalls.length, 1, '尝试创建过一次');
        assert.equal(host.state.sendCalls.length, 0, '没有可复用的身份，不发消息');
        assert.equal(host.state.llmStreamCalls, 0, '★ 绝不改用裸 llm.stream');
        assert.equal(readReviewerRecord(dir, 'lead-create-fail'), null, '创建失败不应落一个假身份');
        const listed = await api.tools.get('goal_note').execute({ action: 'list' }, { agent: lead });
        assert.equal(listed.debts.length, 1, '应记一条未评审欠账');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ 冷恢复失败：不新建第二个 reviewer、不换模型；返回明确未评审 + 欠账，身份仍指向原 child', async () => {
    const dir = makeTempDir();
    try {
        const host = createHost();
        const lead = host.makeLead('lead-cold-fail');
        const init = { dir, criticEnabled: true };
        const api1 = host.mount(init);
        await api1.tools.get('goal_lifecycle').execute({ action: 'declare', objective: '冷恢复失败', acceptance: ['甲', '乙'] }, { agent: lead });
        host.queueReply(PASS_REPLY);
        const first = await api1.tools.get('goal_milestone').execute({ action: 'accept', index: 1, evidence: SIMPLE_EVIDENCE }, { agent: lead });
        assert.equal(first.ok, true, first.message);
        assert.equal(readReviewerRecord(dir, 'lead-cold-fail').childId, 'child-1');
        await api1.unload();

        host.state.sendMessageError = Object.assign(
            new Error('subagent "child-1" has no continuation state and cannot be resumed'),
            { code: 'NOT_RESUMABLE' },
        );
        const api2 = host.mount(init);
        host.queueReply(PASS_REPLY); // 不应被消费（没有新建 reviewer）
        const second = await api2.tools.get('goal_milestone').execute({ action: 'accept', index: 2, evidence: SIMPLE_EVIDENCE }, { agent: lead });
        assert.equal(second.ok, false, '★ 冷恢复失败 ⇒ 不算完成');
        assert.equal(second.reviewerDown, true, '★ 记未评审欠账');
        assert.match(String(second.message), /不算完成/u);
        assert.match(String(second.message), /不会新建第二个 reviewer|未评审/u);
        assert.equal(host.state.startCalls.length, 1, '★ 绝不悄悄新建第二个 reviewer 顶替');
        assert.equal(host.state.sendCalls.length, 1, '只对原 childId 尝试过一次冷恢复');
        assert.equal(host.state.sendCalls[0].targetId, 'child-1');
        assert.equal(host.state.responses.length, 1, '没有新 reviewer 消费那份回复');
        assert.equal(readReviewerRecord(dir, 'lead-cold-fail').childId, 'child-1', '持久化映射没有被重置或换人');
        assert.match(api2.logText(), /childId=child-1/u, '日志显示不可恢复的是哪一个固定 reviewer');
        assert.match(api2.logText(), /冷恢复/u);
        assert.equal(host.state.llmStreamCalls, 0, '★ 绝不静默回退裸 llm.stream / 不换模型');
        const listed = await api2.tools.get('goal_note').execute({ action: 'list' }, { agent: lead });
        assert.equal(listed.debts.length, 1, '应记一条未评审欠账');
        const history = await api2.service.ledger.history('lead-cold-fail');
        assert.equal(history.filter((one) => one.kind === 'accept').length, 1, '只有第一次算完成');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ 子代理返回非法结果 / stopReason=error：未评审 + 欠账；恢复后同一份证据仍交给同一个 child', async () => {
    const dir = makeTempDir();
    try {
        const host = createHost();
        const lead = host.makeLead('lead-invalid');
        const api = host.mount({ dir, criticEnabled: true });
        await api.tools.get('goal_lifecycle').execute({ action: 'declare', objective: '非法结果', acceptance: ['甲', '乙'] }, { agent: lead });

        host.queueReply('这不是合法 JSON');
        const bad = await api.tools.get('goal_milestone').execute({ action: 'accept', index: 1, evidence: SIMPLE_EVIDENCE }, { agent: lead });
        assert.equal(bad.ok, false, '★ 非 JSON ⇒ 不算完成');
        assert.equal(bad.reviewerDown, true);
        assert.match(String(bad.message), /不是合法 JSON/u);
        assert.equal(host.state.startCalls.length, 1, '首次创建');
        assert.equal(readReviewerRecord(dir, 'lead-invalid').childId, 'child-1', '身份已落盘（下一轮仍找同一个人）');
        assert.equal(host.state.llmStreamCalls, 0);

        // 同一份证据原样再交：未评审≠被拒，应发给同一个 child-1（sendMessage），不新建。
        host.queueReply(PASS_REPLY);
        const recovered = await api.tools.get('goal_milestone').execute({ action: 'accept', index: 1, evidence: SIMPLE_EVIDENCE }, { agent: lead });
        assert.equal(recovered.ok, true, `验收员恢复后同一份证据应能通过：${recovered.message}`);
        assert.equal(host.state.startCalls.length, 1, '★ 恢复后仍用同一个 reviewer');
        assert.equal(host.state.sendCalls.length, 1);
        assert.equal(host.state.sendCalls[0].targetId, 'child-1');

        // 第二条里程碑：子代理回合 stopReason=error ⇒ 未评审；仍复用同一 child。
        host.queueReply('', { stopReason: 'error' });
        const errored = await api.tools.get('goal_milestone').execute({ action: 'accept', index: 2, evidence: SIMPLE_EVIDENCE }, { agent: lead });
        assert.equal(errored.ok, false);
        assert.equal(errored.reviewerDown, true);
        assert.match(String(errored.message), /未评审|没有经过有效评审/u);
        assert.ok(String(errored.message).includes('stopReason=error') || api.logText().includes('stopReason=error'), '原因要说是子代理未正常完成');
        assert.equal(host.state.startCalls.length, 1);
        assert.equal(host.state.sendCalls.length, 2);
        assert.equal(host.state.sendCalls[1].targetId, 'child-1');
        assert.equal(host.state.llmStreamCalls, 0, '★ 失败也不回退裸 llm.stream');
        const listed = await api.tools.get('goal_note').execute({ action: 'list' }, { agent: lead });
        assert.equal(listed.debts.length >= 1, true, '未评审应记欠账');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ 用户取消（exec.signal）：原样透传给固定验收员；取消 ⇒ 未评审 + 欠账，不算通过', async () => {
    const dir = makeTempDir();
    try {
        const host = createHost({ auto: false });
        const lead = host.makeLead('lead-cancel');
        const api = host.mount({ dir, criticEnabled: true });
        await api.tools.get('goal_lifecycle').execute({ action: 'declare', objective: '取消', acceptance: ['跑通测试'] }, { agent: lead });
        const ac = new AbortController();
        const startedAt = Date.now();
        const pending = api.tools.get('goal_milestone').execute(
            { action: 'accept', index: 1, evidence: SIMPLE_EVIDENCE },
            { agent: lead, signal: ac.signal },
        );
        await waitForTurn(host);
        assert.equal(host.state.startCalls.length, 1);
        assert.equal(host.state.startCalls[0].signal, ac.signal, '★ exec.signal 原样透传给固定验收员的创建请求');
        assert.equal(readReviewerRecord(dir, 'lead-cancel').childId, 'child-1', '拿到 childId 即落盘（取消后下一次仍找同一个人）');
        ac.abort();
        const result = await pending;
        const elapsed = Date.now() - startedAt;
        assert.equal(result.ok, false, '★★ 被用户取消 ⇒ 不算完成');
        assert.equal(result.reviewerDown, true, '★ 按未评审记欠账');
        assert.match(String(result.message), /取消/u, `回执要说清是取消（实际：${result.message}）`);
        assert.ok(elapsed < 3000, `★ 取消及时结束（实测 ${elapsed}ms）`);
        assert.equal(host.state.llmStreamCalls, 0, '★ 取消后也不回退裸 llm.stream');
        const history = await api.service.ledger.history('lead-cancel');
        assert.equal(history.filter((one) => one.kind === 'accept').length, 0, '账本里没有完成记录');
        const listed = await api.tools.get('goal_note').execute({ action: 'list' }, { agent: lead });
        assert.equal(listed.debts.length, 1, '应记一条未评审欠账');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ critic.enabled=false：只用代码核对，不触碰固定验收员子代理、也不调 llm', async () => {
    const dir = makeTempDir();
    try {
        const host = createHost();
        const lead = host.makeLead('lead-disabled');
        const api = host.mount({ dir, criticEnabled: false });
        await api.tools.get('goal_lifecycle').execute({ action: 'declare', objective: '关二审', acceptance: ['跑通测试'] }, { agent: lead });
        const result = await api.tools.get('goal_milestone').execute({ action: 'accept', index: 1, evidence: SIMPLE_EVIDENCE }, { agent: lead });
        assert.equal(result.ok, true, `critic 关闭时纯代码证据应直接通过：${result.message}`);
        assert.match(String(result.message), /只用代码核对通过/u, '★ 原「只用代码核对」语义不变');
        assert.equal(host.state.startCalls.length, 0, '★ 关二审不创建 reviewer 子代理');
        assert.equal(host.state.sendCalls.length, 0);
        assert.equal(host.state.llmStreamCalls, 0, '★ 关二审不调任何模型');
        assert.equal(host.state.registeredPresets.size, 0, '关二审不应注册验收员预设');
        assert.equal(readReviewerRecord(dir, 'lead-disabled'), null, '不写 reviewer 身份');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ 子代理调用方（member）发起验收：固定 reviewer 仍挂在树根 lead 下（每个父会话只有一个身份）', async () => {
    const dir = makeTempDir();
    try {
        const host = createHost();
        const lead = host.makeLead('lead-root');
        const member = host.makeMember('member-1', lead);
        const api = host.mount({ dir, criticEnabled: true });
        await api.tools.get('goal_lifecycle').execute({ action: 'declare', objective: '子代理调用验收', acceptance: ['跑通测试'] }, { agent: member });
        host.queueReply(PASS_REPLY);
        const result = await api.tools.get('goal_milestone').execute({ action: 'accept', index: 1, evidence: SIMPLE_EVIDENCE }, { agent: member });
        assert.equal(result.ok, true, result.message);
        assert.equal(host.state.startCalls.length, 1);
        assert.equal(host.state.startCalls[0].parent, lead, '★ reviewer 挂在树根 lead 下（不是 member 下）');
        assert.equal(readReviewerRecord(dir, 'lead-root').childId, 'child-1', '身份按树根父会话 id 持久化');
        assert.equal(readReviewerRecord(dir, 'member-1'), null, '不按子代理 id 另存一份身份');

        // 同一树根下的另一次验收（member 再次发起）→ 仍发给同一个 child。
        host.queueReply(PASS_REPLY);
        const second = await api.tools.get('goal_milestone').execute({ action: 'accept', index: 1, evidence: SIMPLE_EVIDENCE }, { agent: member });
        assert.equal(second.ok, true, second.message);
        assert.equal(host.state.startCalls.length, 1);
        assert.equal(host.state.sendCalls.length, 1);
        assert.equal(host.state.sendCalls[0].targetId, 'child-1');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ createReviewerAgentFileStore：读写 / 删除 / 损坏文件抛错 / 未配置 stateDir 不落盘', () => {
    const dir = makeTempDir();
    try {
        const store = createReviewerAgentFileStore(dir, { logger: { warn() {} } });
        assert.equal(store.load('p1'), null, '没有记录时 load 返回 null');
        const record = {
            parentSessionId: 'p1', childId: 'child-9', name: 'reviewer', label: REVIEWER_AGENT_LABEL,
            provider: REVIEWER_PROVIDER_NAME, presetId: REVIEWER_PRESET_ID, createdAt: '2026-12-20T00:00:00.000Z',
        };
        store.save('p1', record);
        assert.deepEqual(store.load('p1'), record, 'save 后 load 读回同一份身份');
        assert.equal(store.load('p2'), null, '别的父会话互不串');
        const file = path.join(dir, REVIEWER_AGENT_STATE_FILE);
        const raw = fs.readFileSync(file, 'utf8');
        assert.notEqual(raw.charCodeAt(0), 0xFEFF, '写出的 JSON 无 BOM');
        assert.equal(JSON.parse(raw).version, 1);
        store.save('p1', { ...record, childId: 'child-10' });
        assert.equal(store.load('p1').childId, 'child-10', '覆盖写保持单条');
        store.delete('p1');
        assert.equal(store.load('p1'), null, 'delete 后读不到');

        fs.writeFileSync(file, '{ 坏掉的 JSON', 'utf8');
        assert.throws(() => store.load('p1'), /验收员身份状态文件 JSON 解析失败|JSON/u, '★ 损坏文件必须抛错（不能当成「没有记录」去新建顶替）');
        fs.writeFileSync(file, JSON.stringify({ version: 1, reviewers: [] }), 'utf8');
        assert.throws(() => store.load('p1'), /reviewers 字段形状不对/u, '形状不对必须抛错');

        const noDir = createReviewerAgentFileStore('', { logger: { warn() {} } });
        assert.equal(noDir.load('p1'), null);
        assert.throws(() => noDir.save('p1', record), /未配置 stateDir/u, '没有 stateDir 时 save 必须失败（控制器会如实未评审）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
