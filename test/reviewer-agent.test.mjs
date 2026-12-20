/**
 * t4：固定具名验收员子代理控制器（src/reviewer-agent.js）单测。
 *
 * 全部用假 subagents / agentPresets / 事件总线驱动，不调用真实模型、不读写工作树外状态。
 * 覆盖：首次创建（spawn / reviewer / lead / caller / 零工具预设）、连续复用同一 child、
 * 插件重载冷恢复、冷恢复失败不换人、服务缺失/创建失败/结果未完成如实降级、外部取消、
 * 身份持久化失败与损坏记录、并发排队、零工具隔离（预设挂原生工具注册表 allow:[] + restrict({allow:[]})
 * + tools.getAll(agent) 可见集合为空的 fail-closed 核验）、runId 关联（陈旧/迟到
 * subagent/end 不被下一轮认领）、coldRestore 三态（冷恢复/驻留复用/未知）、
 * 面向 I4 的运行期事实（REVIEWER_AGENT_WIRING_NOTES）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import * as reviewerAgent from '../src/reviewer-agent.js';

const {
    createReviewerAgentController,
    createMemoryReviewerStore,
    reviewerStoreKey,
    REVIEWER_AGENT_NAME,
    REVIEWER_AGENT_LABEL,
    REVIEWER_PRESET_ID,
    REVIEWER_PROVIDER_NAME,
    REVIEWER_STORE_PREFIX,
    REVIEWER_AGENT_WIRING_NOTES,
} = reviewerAgent;

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };

/**
 * 按宿主 0.3.0-rc.4 的公开契约伪造 subagents / agentPresets / 事件总线。
 * 重点复刻：
 *  - startActivation 会先创建 child Agent（触发串行 agent/created），再发布 subagent/start，
 *    返回 { childId, name, messageId, result, dispose }；首轮结果经 result 回到调用方。
 *  - sendMessage 对冷目标会新建同 childId 的 Agent 实例（再次触发 agent/created，source=resume）、
 *    发布 subagent/start，返回收件箱 messageId；本轮终态通过 subagent/end 发出。
 *  - agent/created 监听器抛错 ⇒ 创建失败（与宿主一致）。
 */
function createFakeHost(options = {}) {
    const state = {
        startCalls: [],
        sendCalls: [],
        interruptCalls: [],
        restrictCalls: [],
        disposed: [],
        createdAgents: [],
        liveAgents: new Map(),
        runByChild: new Map(),
        catalog: new Map(),
        registeredPresets: new Map(),
        presetRegistrations: 0,
        turns: [],
        responses: [],
        auto: options.auto !== false,
        nextId: 1,
        sendMessageError: null,
        startActivationError: null,
        registerError: null,
        restrictShouldThrow: false,
        leakVisibleTool: false,
        stripPresetFromChild: false,
        stripPresetOnResume: false,
        legacyTools: false,
        disableSubagents: false,
        disableAgentPresets: false,
        disableAgents: false,
        llmCalls: 0,
        effects: [],
        providerInfo: {
            name: 'spawn',
            continuable: true,
            inheritsParentContext: false,
            capabilities: { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true },
        },
        lead: null,
    };
    const listeners = new Map();

    function on(name, handler) {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name).add(handler);
        return () => { listeners.get(name)?.delete(handler); };
    }

    function emit(name, payload) {
        for (const handler of [...(listeners.get(name) ?? [])]) handler(payload);
    }

    function listenerCount(name) {
        return listeners.get(name)?.size ?? 0;
    }

    function buildAgent(childId, header, fallbackParent) {
        let restriction = null;
        const baseTools = ['read_file', 'write_file', 'run_command'];
        const visible = () => {
            if (state.leakVisibleTool) return [{ name: 'leaked_tool' }];
            const allow = restriction && Array.isArray(restriction.allow) ? new Set(restriction.allow) : null;
            return baseTools
                .filter((name) => allow === null || allow.has(name))
                .map((name) => ({ name }));
        };
        const tools = {
            restrict(filter) {
                if (state.restrictShouldThrow) throw new Error('tools.restrict unavailable');
                restriction = filter;
                state.restrictCalls.push({ childId, filter, agentPreset: header.agentPreset });
                return () => { restriction = null; };
            },
            // 新版宿主 dsh-tools：tools.getAll(agent)；
            // 旧版宿主（0.2.2-rc.2）：tools.definitions(agent)。两者都返回 model-visible 定义。
            ...(state.legacyTools ? { definitions: visible } : { getAll: visible }),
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
            agentPreset: state.stripPresetFromChild ? undefined : spec.agentPreset,
        };
        state.catalog.set(childId, header);
        state.createdAgents.push(childId);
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
        const stored = state.catalog.get(childId);
        if (!stored) {
            throw Object.assign(new Error(`subagent "${childId}" has no continuation state and cannot be resumed`), { code: 'NOT_RESUMABLE' });
        }
        const header = state.stripPresetOnResume ? { ...stored, agentPreset: undefined } : { ...stored };
        state.createdAgents.push(childId);
        const agent = buildAgent(childId, header, fallbackParent);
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
            // 宿主在 activation 自然结算时先释放 Agent 实例，再交付结果。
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

    function scheduleAuto(entry) {
        if (!state.auto) return;
        queueMicrotask(() => {
            if (state.turns.includes(entry)) completeTurn(entry);
        });
    }

    const agentPresets = {
        async register(definition) {
            if (state.registerError) throw state.registerError;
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

    const subagents = {
        rootOf(agent) {
            return agent.root ?? agent;
        },
        getProvider(name) {
            return state.providerInfo && state.providerInfo.name === name ? state.providerInfo : undefined;
        },
        async startActivation(spec) {
            state.startCalls.push(spec);
            if (state.startActivationError) throw state.startActivationError;
            if (spec.provider !== state.providerInfo?.name) {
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
                // 驻留复用：活实例仍在跑，沿用同一 activation 的 runId，不触发 agent/created 与新 start。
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

    const ctx = {
        get(name) {
            if (name === 'subagents') return state.disableSubagents ? undefined : subagents;
            if (name === 'agentPresets') return state.disableAgentPresets ? undefined : agentPresets;
            if (name === 'agents') {
                if (state.disableAgents) return undefined;
                return { get(id) { return state.liveAgents.get(id) ?? undefined; } };
            }
            if (name === 'llm') {
                return {
                    stream() {
                        state.llmCalls += 1;
                        throw new Error('控制器不应直调 llm.stream');
                    },
                };
            }
            if (name === 'tools' && state.legacyTools) return { definitions() { return []; } };
            return undefined;
        },
        on,
        effect(callback) {
            const cleanup = callback();
            if (typeof cleanup === 'function') {
                state.effects.push(cleanup);
                return cleanup;
            }
            return () => {};
        },
    };

    function makeLead(id = 'lead-session') {
        const lead = {
            id,
            session: { header: { id } },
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
            session: { header: { id, parentSession: root.id, origin: 'subagent' } },
            ctx: { get() { return undefined; } },
            root,
        };
    }

    function queueResponse(text, extra = {}) {
        state.responses.push({ text, ...extra });
    }

    async function waitForTurn() {
        for (let i = 0; i < 200 && state.turns.length === 0; i += 1) {
            await new Promise((resolve) => setImmediate(resolve));
        }
        assert.ok(state.turns.length > 0, 'fake host: 没有等到验收员回合');
        return state.turns[0];
    }

    function completeNext(override = {}) {
        assert.ok(state.turns.length > 0, 'fake host: 当前没有待完成的验收员回合');
        completeTurn(state.turns[0], override);
    }

    return {
        state, ctx, subagents, agentPresets, listeners,
        on, emit, listenerCount, makeLead, makeMember, queueResponse, waitForTurn, completeNext,
    };
}

function makeController(host, store, extra = {}) {
    return createReviewerAgentController({
        ctx: host.ctx,
        store,
        logger: silentLogger,
        ...extra,
    });
}

test('模块零静态依赖、导出齐全，且不内置任何自动超时', () => {
    const source = fs.readFileSync(new URL('../src/reviewer-agent.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /^\s*import\s/mu, '模块不许有任何 import（零静态依赖，只用注入的 ctx/service）');
    assert.doesNotMatch(source, /\brequire\s*\(/u, '模块不许 require 任何包');
    assert.doesNotMatch(source, /\bsetTimeout\s*\(/u, '不许用 setTimeout 自动掐断验收员');
    assert.doesNotMatch(source, /\bsetInterval\s*\(/u, '不许用 setInterval 做超时/轮询');
    assert.doesNotMatch(source, /AbortSignal\.timeout/u, '不许用 AbortSignal.timeout 设自动超时');
    assert.equal(typeof createReviewerAgentController, 'function');
    assert.equal(typeof createMemoryReviewerStore, 'function');
    assert.equal(typeof reviewerStoreKey, 'function');
    assert.equal(REVIEWER_AGENT_NAME, 'reviewer');
    assert.equal(REVIEWER_AGENT_LABEL, '里程碑验收员');
    assert.equal(REVIEWER_PROVIDER_NAME, 'spawn');
    assert.equal(REVIEWER_PRESET_ID, 'dsh-goal-contract-reviewer');
    assert.equal(reviewerStoreKey('s1'), `${REVIEWER_STORE_PREFIX}s1`);
});

test('第一次审核：用 startActivation 创建固定 reviewer（spawn / parent=lead / delivery=caller / 零工具预设）', async () => {
    const host = createFakeHost();
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-first');
    const ac = new AbortController();
    host.queueResponse('{"verdict":"pass","reason":"证据足够"}');
    const controller = makeController(host, store);

    const result = await controller.review({ parent: lead, prompt: 'SYS\n\nUSER', signal: ac.signal });

    assert.equal(result.ok, true);
    assert.equal(result.degraded, false);
    assert.equal(result.aborted, false);
    assert.equal(result.text, '{"verdict":"pass","reason":"证据足够"}');
    assert.equal(result.stopReason, 'completed');
    assert.equal(result.error, null);
    assert.equal(result.transport, 'create');
    assert.equal(typeof result.messageId, 'string');

    assert.equal(result.identity.parentSessionId, 'lead-first');
    assert.equal(result.identity.childId, 'child-1');
    assert.equal(result.identity.name, 'reviewer');
    assert.equal(result.identity.label, '里程碑验收员');
    assert.equal(result.identity.provider, 'spawn');
    assert.equal(result.identity.presetId, REVIEWER_PRESET_ID);
    assert.equal(result.identity.created, true);
    assert.equal(result.identity.reused, false);
    assert.equal(result.identity.coldRestore, false);
    assert.equal(result.identity.persisted, true);

    assert.equal(host.state.startCalls.length, 1);
    const spec = host.state.startCalls[0];
    assert.equal(spec.provider, 'spawn', 'provider 必须是宿主已注册的 spawn');
    assert.equal(spec.name, 'reviewer', '名字必须是 reviewer');
    assert.equal(spec.label, '里程碑验收员', '标签要清晰');
    assert.equal(spec.parent, lead, 'parent 必须是活着的 lead Agent');
    assert.equal(spec.delivery, 'caller', '首轮用 caller 投递，结果只回调用方');
    assert.equal(spec.agentPreset, REVIEWER_PRESET_ID, '必须挂独立零工具预设');
    assert.equal(spec.signal, ac.signal, '外部取消信号必须原样透传');
    assert.deepEqual(spec.prompt, [{ type: 'text', text: 'SYS\n\nUSER' }]);
    assert.equal(host.state.sendCalls.length, 0);
    assert.equal(host.state.llmCalls, 0, '不允许任何裸模型调用');

    // 零工具预设：必须挂宿主原生工具注册表且 allow=[]；不能只写 plugins:[] ——
    // 2026-12-20 真机实测：空预设仍被宿主 CUA 注入 cua_run_code，模型可见工具不为零。
    const definition = host.state.registeredPresets.get(REVIEWER_PRESET_ID);
    assert.ok(definition, '必须注册专用零工具预设');
    assert.deepEqual(definition.plugins, [
        { id: 'tool-registry-native', name: '@deepseek-ai/dsh-tool-registry-native', config: { allow: [] } },
    ], '预设必须用原生工具注册表的空 allow 名单封死模型可见工具（挡住 CUA 后注入的 cua_run_code）');
    // 运行时掩码：agent/created 时对 reviewer 子代理 restrict({ allow: [] })；创建期间即生效。
    assert.equal(host.state.restrictCalls.length, 1);
    assert.deepEqual(host.state.restrictCalls[0], {
        childId: 'child-1',
        filter: { allow: [] },
        agentPreset: REVIEWER_PRESET_ID,
    });

    // 身份立即落存储。
    const saved = store.load('lead-first');
    assert.equal(saved.parentSessionId, 'lead-first');
    assert.equal(saved.childId, 'child-1');
    assert.equal(saved.name, 'reviewer');
    assert.equal(saved.label, '里程碑验收员');
    assert.equal(saved.provider, 'spawn');
    assert.equal(saved.presetId, REVIEWER_PRESET_ID);

    await controller.dispose();
    assert.equal(host.state.registeredPresets.has(REVIEWER_PRESET_ID), false, 'dispose 要注销自己注册的预设');
    assert.equal(host.listenerCount('agent/created'), 0, 'dispose 要解绑零工具守卫');
    assert.equal(store.load('lead-first').childId, 'child-1', 'dispose 不删持久化身份');
});

test('连续两次审核复用同一个 child / reviewer（第二次走 sendMessage，不再 startActivation）', async () => {
    const host = createFakeHost();
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-reuse');
    host.queueResponse('第一轮结论');
    host.queueResponse('第二轮结论');
    const controller = makeController(host, store);

    const first = await controller.review({ parent: lead, prompt: '第一轮' });
    const second = await controller.review({ parent: lead, prompt: '第二轮' });

    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(first.text, '第一轮结论');
    assert.equal(second.text, '第二轮结论');
    assert.equal(host.state.startCalls.length, 1, '只创建一次 reviewer');
    assert.equal(host.state.sendCalls.length, 1, '第二次必须复用同一 child 发消息');
    const send = host.state.sendCalls[0];
    assert.equal(send.sender, lead);
    assert.equal(send.targetId, first.identity.childId);
    assert.deepEqual(send.content, [{ type: 'text', text: '第二轮' }]);
    assert.equal(typeof send.signal?.addEventListener, 'function', 'sendMessage 也要带取消信号');
    assert.equal(host.state.llmCalls, 0);

    assert.equal(second.transport, 'send');
    assert.equal(second.stopReason, 'completed');
    assert.equal(second.identity.childId, first.identity.childId, '两次必须是同一个 childId');
    assert.equal(second.identity.name, 'reviewer');
    assert.equal(second.identity.parentSessionId, 'lead-reuse');
    assert.equal(second.identity.created, false);
    assert.equal(second.identity.reused, true);
    assert.equal(second.identity.coldRestore, true);
    assert.equal(second.identity.persisted, true);

    // sendMessage 冷恢复的同一 childId 新实例，也必须重新套零工具掩码。
    assert.equal(host.state.restrictCalls.length, 2);
    assert.deepEqual(host.state.restrictCalls.map((one) => one.childId), ['child-1', 'child-1']);
    assert.equal(host.state.createdAgents.length, 2, '同一 childId 的两次实例化（首次创建 + 冷恢复）');
    assert.equal(host.state.createdAgents[0], host.state.createdAgents[1]);
    assert.equal(host.state.presetRegistrations, 1, '同一控制器内不重复注册预设');
    assert.equal(store.load('lead-reuse').childId, 'child-1');

    await controller.dispose();
});

test('调用方是子代理时仍按 lead 父会话固定顶层 reviewer（后续从 lead 调用也复用同一人）', async () => {
    const host = createFakeHost();
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-root');
    const member = host.makeMember('mate-1', lead);
    host.queueResponse('one');
    host.queueResponse('two');
    const controller = makeController(host, store);

    const first = await controller.review({ parent: member, prompt: 'p1' });
    assert.equal(first.ok, true);
    assert.equal(host.state.startCalls.length, 1);
    assert.equal(host.state.startCalls[0].parent, lead, '即使调用方是子代理，reviewer 也挂在 lead 下');
    assert.equal(first.identity.parentSessionId, 'lead-root');
    assert.equal(first.identity.name, 'reviewer');
    assert.equal(first.identity.childId, 'child-1');

    const second = await controller.review({ parent: lead, prompt: 'p2' });
    assert.equal(second.ok, true);
    assert.equal(host.state.startCalls.length, 1, '不能因为换了调用方就新建第二个 reviewer');
    assert.equal(host.state.sendCalls.length, 1);
    assert.equal(host.state.sendCalls[0].sender, lead);
    assert.equal(host.state.sendCalls[0].targetId, 'child-1');
    assert.equal(second.identity.childId, 'child-1');
    assert.equal(store.load('lead-root').childId, 'child-1');

    await controller.dispose();
});

test('插件重载：新控制器按持久化身份冷恢复同一个 reviewer，不新建第二个', async () => {
    const host = createFakeHost();
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-restart');
    host.queueResponse('before');
    host.queueResponse('after');
    const firstController = makeController(host, store);
    const first = await firstController.review({ parent: lead, prompt: '第一轮' });
    assert.equal(first.ok, true);
    await firstController.dispose();
    assert.equal(host.state.registeredPresets.has(REVIEWER_PRESET_ID), false);
    assert.equal(host.listenerCount('agent/created'), 0);

    const secondController = makeController(host, store);
    const second = await secondController.review({ parent: lead, prompt: '重载后' });

    assert.equal(second.ok, true);
    assert.equal(second.text, 'after');
    assert.equal(host.state.startCalls.length, 1, '重载后不许新建 reviewer');
    assert.equal(host.state.sendCalls.length, 1);
    assert.equal(host.state.sendCalls[0].targetId, first.identity.childId);
    assert.equal(second.identity.childId, first.identity.childId);
    assert.equal(second.identity.name, 'reviewer');
    assert.equal(second.identity.created, false);
    assert.equal(second.identity.reused, true);
    assert.equal(second.identity.coldRestore, true);
    assert.equal(host.state.registeredPresets.has(REVIEWER_PRESET_ID), true, '重载后先重新注册同名零工具预设');
    assert.equal(host.state.restrictCalls.length, 2, '冷恢复实例重新套零工具掩码');
    assert.equal(host.state.restrictCalls[1].childId, first.identity.childId);
    assert.equal(host.state.llmCalls, 0);

    await secondController.dispose();
});

test('冷恢复失败：如实 degraded、保留原 childId、不新建顶替、不直调 llm；恢复后仍是同一人', async () => {
    const host = createFakeHost();
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-cold-fail');
    host.queueResponse('first');
    const firstController = makeController(host, store);
    const first = await firstController.review({ parent: lead, prompt: '第一轮' });
    await firstController.dispose();

    const secondController = makeController(host, store);
    host.state.sendMessageError = Object.assign(new Error('subagent "child-1" is unavailable'), { code: 'NOT_RESUMABLE' });
    const failed = await secondController.review({ parent: lead, prompt: '重载 1' });

    assert.equal(failed.ok, false);
    assert.equal(failed.degraded, true);
    assert.match(failed.error, /冷恢复\/继续验收员子代理失败/u);
    assert.match(failed.error, /unavailable/u);
    assert.equal(failed.text, '');
    assert.equal(failed.identity.childId, first.identity.childId);
    assert.equal(failed.identity.name, 'reviewer');
    assert.equal(failed.identity.created, false);
    assert.equal(failed.identity.reused, true);
    assert.equal(failed.identity.coldRestore, true);
    assert.equal(host.state.startCalls.length, 1, '冷恢复失败绝不能新建第二个 reviewer 顶替');
    assert.equal(host.state.sendCalls.length, 1);
    assert.equal(host.state.sendCalls[0].targetId, first.identity.childId);
    assert.equal(host.state.llmCalls, 0, '不能偷偷改走裸模型');
    assert.equal(store.load('lead-cold-fail').childId, first.identity.childId);

    host.state.sendMessageError = null;
    host.queueResponse('recovered');
    const recovered = await secondController.review({ parent: lead, prompt: '重载 2' });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.text, 'recovered');
    assert.equal(recovered.identity.childId, first.identity.childId);
    assert.equal(host.state.startCalls.length, 1);
    assert.equal(host.state.sendCalls.length, 2);
    assert.equal(host.state.sendCalls[1].targetId, first.identity.childId);

    await secondController.dispose();
});

test('宿主 subagents 服务缺失：明确 degraded，不调用 llm，也不新建/发送任何东西', async () => {
    const host = createFakeHost();
    host.state.disableSubagents = true;
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-no-service');
    const controller = makeController(host, store);

    const result = await controller.review({ parent: lead, prompt: 'x' });

    assert.equal(result.ok, false);
    assert.equal(result.degraded, true);
    assert.match(result.error, /subagents 服务不可用/u);
    assert.equal(result.identity, null);
    assert.equal(result.text, '');
    assert.equal(result.stopReason, null);
    assert.equal(result.transport, null);
    assert.equal(host.state.startCalls.length, 0);
    assert.equal(host.state.sendCalls.length, 0);
    assert.equal(host.state.llmCalls, 0);

    await controller.dispose();
});

test('服务缺失但已有持久身份：degraded 仍带回原 childId / name 供显示，不换人', async () => {
    const host = createFakeHost();
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-known');
    store.save('lead-known', {
        parentSessionId: 'lead-known',
        childId: 'child-fixed',
        name: 'reviewer',
        label: '里程碑验收员',
        provider: 'spawn',
        presetId: REVIEWER_PRESET_ID,
        createdAt: '2026-12-20T00:00:00.000Z',
    });
    host.state.disableSubagents = true;
    const controller = makeController(host, store);

    const result = await controller.review({ parent: lead, prompt: 'x' });

    assert.equal(result.ok, false);
    assert.equal(result.degraded, true);
    assert.match(result.error, /subagents 服务不可用/u);
    assert.equal(result.identity.childId, 'child-fixed');
    assert.equal(result.identity.name, 'reviewer');
    assert.equal(result.identity.reused, true);
    assert.equal(result.identity.coldRestore, true);
    assert.equal(host.state.startCalls.length, 0);
    assert.equal(host.state.sendCalls.length, 0);
    assert.equal(host.state.llmCalls, 0);

    await controller.dispose();
});

test('零工具隔离缺一不可：缺 agentPresets / provider 不支持独立预设 / 缺事件接口 / restrict 失败都 degraded 且不跑带工具的验收员', async () => {
    // a) 没有 agentPresets 服务 → 无法注册零工具预设 → 不创建。
    {
        const host = createFakeHost();
        host.state.disableAgentPresets = true;
        const store = createMemoryReviewerStore();
        const lead = host.makeLead('lead-no-presets');
        const controller = makeController(host, store);
        const result = await controller.review({ parent: lead, prompt: 'x' });
        assert.equal(result.ok, false);
        assert.equal(result.degraded, true);
        assert.match(result.error, /agentPresets 服务不可用/u);
        assert.equal(host.state.startCalls.length, 0);
        assert.equal(host.state.llmCalls, 0);
        assert.equal(store.load('lead-no-presets'), null);
        await controller.dispose();
    }
    // b) provider 不支持独立 agentPreset → 不能隔离成零工具 → 不创建。
    {
        const host = createFakeHost();
        host.state.providerInfo.capabilities.agentPreset = false;
        const store = createMemoryReviewerStore();
        const lead = host.makeLead('lead-no-cap');
        const controller = makeController(host, store);
        const result = await controller.review({ parent: lead, prompt: 'x' });
        assert.equal(result.ok, false);
        assert.equal(result.degraded, true);
        assert.match(result.error, /不支持独立预设/u);
        assert.equal(host.state.startCalls.length, 0);
        assert.equal(host.state.llmCalls, 0);
        await controller.dispose();
    }
    // c) 宿主事件接口不可用 → 不能挂零工具守卫 → 不创建。
    {
        const host = createFakeHost();
        const store = createMemoryReviewerStore();
        const lead = host.makeLead('lead-no-events');
        const controller = createReviewerAgentController({
            ctx: { get: host.ctx.get.bind(host.ctx) },
            store,
            logger: silentLogger,
        });
        const result = await controller.review({ parent: lead, prompt: 'x' });
        assert.equal(result.ok, false);
        assert.equal(result.degraded, true);
        assert.match(result.error, /事件接口不可用/u);
        assert.equal(host.state.startCalls.length, 0);
        assert.equal(host.state.llmCalls, 0);
        await controller.dispose();
    }
    // d) 运行时 tools.restrict 抛错 → agent/created 监听器抛错 ⇒ 宿主创建失败 ⇒ 如实降级。
    {
        const host = createFakeHost();
        host.state.restrictShouldThrow = true;
        const store = createMemoryReviewerStore();
        const lead = host.makeLead('lead-restrict-fail');
        const controller = makeController(host, store);
        const result = await controller.review({ parent: lead, prompt: 'x' });
        assert.equal(result.ok, false);
        assert.equal(result.degraded, true);
        assert.match(result.error, /启动验收员子代理失败/u);
        assert.match(result.error, /tools\.restrict unavailable/u);
        assert.equal(host.state.startCalls.length, 1, '创建被拒绝（不留下带工具的 reviewer）');
        assert.equal(host.state.sendCalls.length, 0);
        assert.equal(host.state.llmCalls, 0);
        assert.equal(store.load('lead-restrict-fail'), null);
        assert.equal(host.state.catalog.size, 0, 'fake host 中失败的子代理未进入目录');
        await controller.dispose();
    }
});

test('首次创建失败：如实 degraded，不重试新 agent、不直调 llm', async () => {
    const host = createFakeHost();
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-create-fail');
    host.state.startActivationError = Object.assign(new Error('subagent limit reached (active child limit: 8)'), { code: 'ACTIVATION_LIMIT_REACHED' });
    const controller = makeController(host, store);

    const first = await controller.review({ parent: lead, prompt: 'x' });
    assert.equal(first.ok, false);
    assert.equal(first.degraded, true);
    assert.match(first.error, /启动验收员子代理失败/u);
    assert.match(first.error, /limit reached/u);
    assert.equal(first.identity, null);
    assert.equal(first.text, '');
    assert.equal(host.state.startCalls.length, 1);
    assert.equal(host.state.sendCalls.length, 0);
    assert.equal(host.state.llmCalls, 0);
    assert.equal(store.load('lead-create-fail'), null);

    const second = await controller.review({ parent: lead, prompt: 'x' });
    assert.equal(second.ok, false);
    assert.equal(second.degraded, true);
    assert.equal(host.state.startCalls.length, 2);
    assert.equal(host.state.llmCalls, 0, '绝不偷偷改走裸模型');
    assert.equal(store.load('lead-create-fail'), null);

    await controller.dispose();
});

test('结果非 completed（max-tokens / error）如实 degraded 并保留部分文本；下一轮仍复用同一 child', async () => {
    const host = createFakeHost();
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-incomplete');
    host.queueResponse('{"verdict":"pass"', { stopReason: 'max-tokens' });
    host.queueResponse('{"verdict":"pass","reason":"ok"}');
    host.queueResponse('半截输出', { stopReason: 'error', diagnostic: 'Subagent failure (code: RATE_LIMIT)' });
    const controller = makeController(host, store);

    const first = await controller.review({ parent: lead, prompt: 'p1' });
    assert.equal(first.ok, false);
    assert.equal(first.degraded, true);
    assert.equal(first.stopReason, 'max-tokens');
    assert.equal(first.text, '{"verdict":"pass"', '部分输出要带回，供上层摘录，但不能当有效结论');
    assert.match(first.error, /max-tokens/u);
    assert.equal(first.identity.childId, 'child-1');
    assert.equal(first.identity.created, true);
    assert.equal(first.identity.persisted, true);
    assert.equal(host.state.startCalls.length, 1);
    assert.equal(host.state.llmCalls, 0);

    const second = await controller.review({ parent: lead, prompt: 'p2' });
    assert.equal(second.ok, true);
    assert.equal(second.text, '{"verdict":"pass","reason":"ok"}');
    assert.equal(second.identity.childId, 'child-1');
    assert.equal(second.identity.reused, true);
    assert.equal(second.identity.created, false);
    assert.equal(host.state.startCalls.length, 1, '第一轮失败也不新建第二个 reviewer');
    assert.equal(host.state.sendCalls.length, 1);
    assert.equal(host.state.sendCalls[0].targetId, 'child-1');

    const third = await controller.review({ parent: lead, prompt: 'p3' });
    assert.equal(third.ok, false);
    assert.equal(third.degraded, true);
    assert.equal(third.stopReason, 'error');
    assert.equal(third.text, '半截输出');
    assert.equal(third.identity.childId, 'child-1');
    assert.equal(host.state.startCalls.length, 1);
    assert.equal(host.state.sendCalls.length, 2);
    assert.equal(host.state.llmCalls, 0);

    await controller.dispose();
});

test('外部取消（创建等待中）：signal 透传、dispose activation、返回 aborted，不换人', async () => {
    const host = createFakeHost();
    host.state.auto = false;
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-abort-create');
    const ac = new AbortController();
    host.queueResponse('late');
    const controller = makeController(host, store);

    const pending = controller.review({ parent: lead, prompt: 'x', signal: ac.signal });
    await host.waitForTurn();
    ac.abort();
    const result = await pending;
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(result.ok, false);
    assert.equal(result.degraded, true);
    assert.equal(result.aborted, true);
    assert.equal(result.stopReason, 'aborted');
    assert.match(result.error, /取消/u);
    assert.equal(result.identity.childId, 'child-1');
    assert.equal(result.identity.created, true);
    assert.equal(host.state.startCalls[0].signal, ac.signal);
    assert.deepEqual(host.state.disposed, [{ childId: 'child-1', how: 'activation.dispose' }]);
    assert.equal(host.state.llmCalls, 0);
    assert.equal(store.load('lead-abort-create').childId, 'child-1', '取消前已落身份，之后仍是同一 reviewer');

    host.completeNext({ text: 'late' });
    await controller.dispose();
});

test('外部取消（复用发送后）：interrupt 同一 child（ancestor=lead），不换人', async () => {
    const host = createFakeHost();
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-abort-send');
    host.queueResponse('first');
    const controller = makeController(host, store);
    const first = await controller.review({ parent: lead, prompt: 'p1' });
    assert.equal(first.ok, true);

    host.state.auto = false;
    const ac = new AbortController();
    const pending = controller.review({ parent: lead, prompt: 'p2', signal: ac.signal });
    await host.waitForTurn();
    ac.abort();
    const result = await pending;

    assert.equal(result.ok, false);
    assert.equal(result.degraded, true);
    assert.equal(result.aborted, true);
    assert.equal(result.stopReason, 'aborted');
    assert.match(result.error, /取消/u);
    assert.equal(result.identity.childId, 'child-1');
    assert.equal(result.identity.reused, true);
    assert.equal(result.identity.coldRestore, true);
    assert.equal(host.state.interruptCalls.length, 1);
    assert.equal(host.state.interruptCalls[0].childId, 'child-1');
    assert.deepEqual(host.state.interruptCalls[0].authority, { kind: 'ancestor', agent: lead });
    assert.equal(host.state.startCalls.length, 1);
    assert.equal(host.state.sendCalls.length, 1);
    assert.equal(host.state.llmCalls, 0);

    host.completeNext({ text: 'late' });
    await controller.dispose();
});

test('身份持久化失败：本轮如实 degraded（保留文本），后续重试保存并复用同一 child', async () => {
    const host = createFakeHost();
    const lead = host.makeLead('lead-save');
    const inner = createMemoryReviewerStore();
    let failSave = true;
    const store = {
        load: (id) => inner.load(id),
        save: (id, record) => {
            if (failSave) throw new Error('disk full');
            inner.save(id, record);
        },
    };
    host.queueResponse('first');
    host.queueResponse('second');
    const controller = makeController(host, store);

    const first = await controller.review({ parent: lead, prompt: 'p1' });
    assert.equal(first.ok, false);
    assert.equal(first.degraded, true);
    assert.equal(first.text, 'first');
    assert.equal(first.stopReason, 'completed');
    assert.match(first.error, /未能写入持久化存储/u);
    assert.match(first.error, /disk full/u);
    assert.equal(first.identity.childId, 'child-1');
    assert.equal(first.identity.created, true);
    assert.equal(first.identity.persisted, false);
    assert.equal(inner.load('lead-save'), null);
    assert.equal(host.state.startCalls.length, 1);

    failSave = false;
    const second = await controller.review({ parent: lead, prompt: 'p2' });
    assert.equal(second.ok, true);
    assert.equal(second.text, 'second');
    assert.equal(second.identity.childId, 'child-1');
    assert.equal(second.identity.reused, true);
    assert.equal(second.identity.persisted, true);
    assert.equal(host.state.startCalls.length, 1, '不能因上次没存成就新建 reviewer');
    assert.equal(host.state.sendCalls.length, 1);
    assert.equal(host.state.sendCalls[0].targetId, 'child-1');
    assert.equal(inner.load('lead-save').childId, 'child-1');
    assert.equal(host.state.llmCalls, 0);

    await controller.dispose();
});

test('身份存储损坏 / 读取失败：如实 degraded，不新建顶替', async () => {
    // 损坏记录（缺 childId）
    {
        const host = createFakeHost();
        const store = createMemoryReviewerStore();
        const lead = host.makeLead('lead-bad-record');
        store.save('lead-bad-record', { parentSessionId: 'lead-bad-record', childId: '', name: 'reviewer' });
        const controller = makeController(host, store);
        const result = await controller.review({ parent: lead, prompt: 'x' });
        assert.equal(result.ok, false);
        assert.equal(result.degraded, true);
        assert.match(result.error, /缺少 childId/u);
        assert.equal(host.state.startCalls.length, 0, '记录损坏也不能新建第二个 reviewer');
        assert.equal(host.state.sendCalls.length, 0);
        assert.equal(host.state.llmCalls, 0);
        await controller.dispose();
    }
    // 名称不符（不是 reviewer）
    {
        const host = createFakeHost();
        const store = createMemoryReviewerStore();
        const lead = host.makeLead('lead-wrong-name');
        store.save('lead-wrong-name', { parentSessionId: 'lead-wrong-name', childId: 'child-x', name: 'someone-else' });
        const controller = makeController(host, store);
        const result = await controller.review({ parent: lead, prompt: 'x' });
        assert.equal(result.ok, false);
        assert.equal(result.degraded, true);
        assert.match(result.error, /不是固定具名/u);
        assert.equal(host.state.startCalls.length, 0);
        assert.equal(host.state.sendCalls.length, 0);
        await controller.dispose();
    }
    // load 抛错
    {
        const host = createFakeHost();
        const lead = host.makeLead('lead-load-fail');
        const store = {
            load() { throw new Error('disk read failed'); },
            save() {},
        };
        const controller = makeController(host, store);
        const result = await controller.review({ parent: lead, prompt: 'x' });
        assert.equal(result.ok, false);
        assert.equal(result.degraded, true);
        assert.match(result.error, /读取验收员身份存储失败/u);
        assert.match(result.error, /disk read failed/u);
        assert.equal(host.state.startCalls.length, 0);
        assert.equal(host.state.sendCalls.length, 0);
        assert.equal(host.state.llmCalls, 0);
        await controller.dispose();
    }
});

test('输入校验、预先取消、dispose 后行为', async () => {
    const host = createFakeHost();
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-input');
    const controller = makeController(host, store);

    const empty = await controller.review({ parent: lead, prompt: '   ' });
    assert.equal(empty.ok, false);
    assert.equal(empty.degraded, true);
    assert.match(empty.error, /输入为空/u);

    const noParent = await controller.review({ prompt: 'x' });
    assert.equal(noParent.ok, false);
    assert.equal(noParent.degraded, true);
    assert.match(noParent.error, /parent/u);

    const ac = new AbortController();
    ac.abort();
    const preAborted = await controller.review({ parent: lead, prompt: 'x', signal: ac.signal });
    assert.equal(preAborted.ok, false);
    assert.equal(preAborted.aborted, true);
    assert.match(preAborted.error, /取消/u);

    assert.equal(host.state.startCalls.length, 0);
    assert.equal(host.state.llmCalls, 0);

    await controller.dispose();
    await controller.dispose();
    const after = await controller.review({ parent: lead, prompt: 'x' });
    assert.equal(after.ok, false);
    assert.equal(after.degraded, true);
    assert.match(after.error, /已释放/u);
    assert.equal(host.state.startCalls.length, 0);
});

test('并发两次调用按父会话串行：仍只创建一个 reviewer，第二次发给同一 child', async () => {
    const host = createFakeHost();
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-queue');
    host.queueResponse('one');
    host.queueResponse('two');
    const controller = makeController(host, store);

    const [first, second] = await Promise.all([
        controller.review({ parent: lead, prompt: 'p1' }),
        controller.review({ parent: lead, prompt: 'p2' }),
    ]);

    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(host.state.startCalls.length, 1, '并发调用也不能创建第二个 reviewer');
    assert.equal(host.state.sendCalls.length, 1);
    assert.equal(host.state.sendCalls[0].targetId, first.identity.childId);
    assert.equal(second.identity.childId, first.identity.childId);
    assert.equal(second.identity.reused, true);
    assert.equal(host.state.llmCalls, 0);

    await controller.dispose();
});

test('ctx.effect 自动清理：插件卸载漏了显式 dispose 也会解绑守卫并注销预设', async () => {
    const host = createFakeHost();
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-effect');
    host.queueResponse('ok');
    const controller = makeController(host, store);
    const result = await controller.review({ parent: lead, prompt: 'x' });
    assert.equal(result.ok, true);
    assert.equal(host.state.effects.length, 1, '控制器应在宿主 ctx.effect 上挂一层自动清理');
    assert.equal(host.listenerCount('agent/created'), 1);
    assert.equal(host.state.registeredPresets.has(REVIEWER_PRESET_ID), true);

    await host.state.effects[0]();

    assert.equal(host.listenerCount('agent/created'), 0);
    assert.equal(host.state.registeredPresets.has(REVIEWER_PRESET_ID), false);
    const after = await controller.review({ parent: lead, prompt: 'x' });
    assert.equal(after.ok, false);
    assert.match(after.error, /已释放/u);
    assert.equal(host.state.startCalls.length, 1);
    assert.equal(host.state.sendCalls.length, 0);
});

test('部署方自备零工具预设时：registerPreset:false 不注册预设，仍传自定义 presetId 并套零工具掩码', async () => {
    const host = createFakeHost();
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-host-preset');
    host.queueResponse('ok');
    const controller = makeController(host, store, {
        registerPreset: false,
        presetId: 'host-reviewer-preset',
    });

    const result = await controller.review({ parent: lead, prompt: 'x' });

    assert.equal(result.ok, true);
    assert.equal(result.identity.presetId, 'host-reviewer-preset');
    assert.equal(host.state.startCalls[0].agentPreset, 'host-reviewer-preset');
    assert.equal(host.state.presetRegistrations, 0, '不注册自己的预设');
    assert.equal(host.state.registeredPresets.size, 0);
    assert.equal(host.state.restrictCalls.length, 1);
    assert.equal(host.state.restrictCalls[0].agentPreset, 'host-reviewer-preset');
    await controller.dispose();
});

test('runId 关联：上一轮 aborted 的迟到 subagent/end（陈旧事件）不会被下一轮认领', async () => {
    const host = createFakeHost();
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-runid');
    host.queueResponse('first');
    const controller = makeController(host, store);
    const first = await controller.review({ parent: lead, prompt: 'p1' });
    assert.equal(first.ok, true);

    // 第二轮：不自动完成，拿到本轮 runId 后由用户取消（此时宿主尚未结算本轮 activation）。
    host.state.auto = false;
    const ac = new AbortController();
    const pending = controller.review({ parent: lead, prompt: 'p2', signal: ac.signal });
    const turn2 = await host.waitForTurn();
    assert.equal(turn2.kind, 'send');
    const staleRunId = turn2.runId;
    ac.abort();
    const aborted = await pending;
    assert.equal(aborted.ok, false);
    assert.equal(aborted.aborted, true);
    assert.equal(aborted.identity.coldRestore, true);
    // 清掉 pending turn 并模拟宿主释放实例后，上一轮才以 aborted 结算 —— 发出陈旧 subagent/end。
    host.state.turns.splice(host.state.turns.indexOf(turn2), 1);
    host.state.liveAgents.delete('child-1');
    host.emit('subagent/end', {
        runId: staleRunId,
        provider: 'spawn',
        parentSessionId: lead.id,
        id: 'child-1',
        local: true,
        stopReason: 'aborted',
        lastAssistantMessage: [{ type: 'text', text: 'STALE-OLD-1' }],
    });

    // 第三轮：新的一轮。宿主为新 activation 发出新 runId 的 subagent/start。
    host.queueResponse('FRESH');
    const thirdPending = controller.review({ parent: lead, prompt: 'p3' });
    const turn3 = await host.waitForTurn();
    assert.equal(turn3.kind, 'send');
    assert.notEqual(turn3.runId, staleRunId, '新一轮必须是新的 runId 令牌');

    // 新一轮 start 之后又收到陈旧的 end（同 child、同父会话、旧 runId）：不得提前结算本轮。
    let settledEarly = false;
    thirdPending.then(() => { settledEarly = true; });
    host.emit('subagent/end', {
        runId: staleRunId,
        provider: 'spawn',
        parentSessionId: lead.id,
        id: 'child-1',
        local: true,
        stopReason: 'aborted',
        lastAssistantMessage: [{ type: 'text', text: 'STALE-OLD-2' }],
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settledEarly, false, '陈旧 subagent/end 不能结算下一轮');
    assert.equal(host.state.turns.length, 1, '第三轮仍在等待自己的末态');

    host.completeNext({ text: 'FRESH-RESULT' });
    const third = await thirdPending;
    assert.equal(third.ok, true);
    assert.equal(third.degraded, false);
    assert.equal(third.text, 'FRESH-RESULT', '只能取本轮 runId 的 assistant 文本，不能取陈旧事件结果');
    assert.equal(third.stopReason, 'completed');
    assert.equal(third.identity.childId, 'child-1');
    assert.equal(host.state.startCalls.length, 1);
    assert.equal(host.state.sendCalls.length, 2);
    assert.equal(host.state.llmCalls, 0);

    await controller.dispose();
});

test('零工具隔离 fail-closed：识别不出 reviewer 时，创建后显式核验失败 → dispose + degraded（不落身份、不跑模型）', async () => {
    const host = createFakeHost();
    host.state.stripPresetFromChild = true; // 模拟 agent/created 里认不出专用预设的子代理
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-unrecognized');
    const controller = makeController(host, store);

    const result = await controller.review({ parent: lead, prompt: 'x' });
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(result.ok, false);
    assert.equal(result.degraded, true);
    assert.match(result.error, /零工具隔离核验失败/u);
    assert.match(result.error, /无法识别该子代理为专用零工具预设/u);
    assert.equal(result.identity, null);
    assert.equal(host.state.startCalls.length, 1);
    assert.equal(host.state.sendCalls.length, 0);
    assert.equal(host.state.llmCalls, 0);
    assert.equal(host.state.restrictCalls.length, 0, '认不出就不会被 restrict —— 所以必须核验并拒绝');
    assert.ok(host.state.disposed.some((one) => one.childId === 'child-1'), '核验不过要释放刚创建的子代理');
    assert.equal(store.load('lead-unrecognized'), null, '隔离未证明的 reviewer 不写持久身份');
    await controller.dispose();
});

test('零工具隔离 fail-closed：restrict 后可见工具集合非空 → agent/created 抛错让宿主创建失败并降级', async () => {
    const host = createFakeHost();
    host.state.leakVisibleTool = true; // 模拟掩码后仍有可见工具（宿主全局/自身注册泄漏）
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-leak');
    const controller = makeController(host, store);

    const result = await controller.review({ parent: lead, prompt: 'x' });

    assert.equal(result.ok, false);
    assert.equal(result.degraded, true);
    assert.match(result.error, /启动验收员子代理失败/u);
    assert.match(result.error, /零工具隔离核验失败/u);
    assert.match(result.error, /leaked_tool/u);
    assert.equal(result.identity, null);
    assert.equal(host.state.startCalls.length, 1, '尝试创建但被宿主拒绝');
    assert.equal(host.state.sendCalls.length, 0);
    assert.equal(host.state.llmCalls, 0);
    assert.equal(host.state.catalog.size, 0, '失败的子代理未进入目录（不留可复用实例）');
    assert.equal(store.load('lead-leak'), null);
    await controller.dispose();
});

test('零工具隔离 fail-closed：冷恢复后认不出 reviewer → 核验失败即 interrupt + degraded，不采用本轮输出', async () => {
    const host = createFakeHost();
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-resume-unrecognized');
    host.queueResponse('first');
    const controller = makeController(host, store);
    const first = await controller.review({ parent: lead, prompt: 'p1' });
    assert.equal(first.ok, true);

    host.state.stripPresetOnResume = true;
    host.queueResponse('SHOULD-NOT-BE-USED');
    const second = await controller.review({ parent: lead, prompt: 'p2' });

    assert.equal(second.ok, false);
    assert.equal(second.degraded, true);
    assert.match(second.error, /零工具隔离核验失败/u);
    assert.match(second.error, /拒绝采用本轮输出/u);
    assert.match(second.error, /无法识别该子代理为专用零工具预设/u);
    assert.equal(second.text, '');
    assert.equal(second.identity.childId, 'child-1');
    assert.equal(second.identity.reused, true);
    assert.equal(host.state.startCalls.length, 1, '隔离核验失败也不新建第二个 reviewer');
    assert.equal(host.state.sendCalls.length, 1);
    assert.equal(host.state.llmCalls, 0);
    assert.equal(host.state.interruptCalls.length, 1);
    assert.equal(host.state.interruptCalls[0].childId, 'child-1');
    assert.deepEqual(host.state.interruptCalls[0].authority, { kind: 'ancestor', agent: lead });

    await controller.dispose();
});

test('coldRestore 如实三态：驻留复用为 false（无新 start，沿用活跃 runId），冷恢复为 true，拿不到 agents 服务为 null', async () => {
    // ① 驻留复用：该 child 仍有活实例 → sendMessage 不触发新 start，watcher 用最近 runId 作种子。
    {
        const host = createFakeHost();
        const store = createMemoryReviewerStore();
        const lead = host.makeLead('lead-resident');
        host.queueResponse('first');
        host.queueResponse('second');
        const controller = makeController(host, store);
        const first = await controller.review({ parent: lead, prompt: 'p1' });
        assert.equal(first.ok, true);
        assert.equal(first.identity.coldRestore, false, '首次创建不是冷恢复');
        host.state.liveAgents.set('child-1', { id: 'child-1' }); // 模拟仍有驻留活实例

        const second = await controller.review({ parent: lead, prompt: 'p2' });
        assert.equal(second.ok, true);
        assert.equal(second.text, 'second');
        assert.equal(second.identity.reused, true);
        assert.equal(second.identity.created, false);
        assert.equal(second.identity.coldRestore, false, '发送前有活实例 ⇒ 驻留复用，不应谎报冷恢复');
        assert.equal(host.state.startCalls.length, 1);
        assert.equal(host.state.sendCalls.length, 1);
        assert.equal(host.state.createdAgents.length, 1, '驻留复用不新建 Agent 实例');
        await controller.dispose();
    }
    // ② 冷恢复：发送前无活实例 → 宿主冷恢复并发新 start → coldRestore true（既有路径也在别处断言）。
    {
        const host = createFakeHost();
        const store = createMemoryReviewerStore();
        const lead = host.makeLead('lead-cold');
        host.queueResponse('first');
        host.queueResponse('second');
        const controller = makeController(host, store);
        await controller.review({ parent: lead, prompt: 'p1' });
        const second = await controller.review({ parent: lead, prompt: 'p2' });
        assert.equal(second.ok, true);
        assert.equal(second.identity.coldRestore, true);
        assert.equal(host.state.createdAgents.length, 2, '冷恢复新建同 childId 的 Agent 实例');
        await controller.dispose();
    }
    // ③ 拿不到 agents 服务：无法判定 → null；watcher 只认新 start（仍能正常完成）。
    {
        const host = createFakeHost();
        host.state.disableAgents = true;
        const store = createMemoryReviewerStore();
        const lead = host.makeLead('lead-unknown-residency');
        host.queueResponse('first');
        host.queueResponse('second');
        const controller = makeController(host, store);
        await controller.review({ parent: lead, prompt: 'p1' });
        const second = await controller.review({ parent: lead, prompt: 'p2' });
        assert.equal(second.ok, true);
        assert.equal(second.text, 'second');
        assert.equal(second.identity.coldRestore, null, '无法判定驻留/冷恢复时必须给 null，不得猜');
        assert.equal(second.identity.reused, true);
        await controller.dispose();
    }
});

test('驻留复用但新控制器没见过本轮 runId（回合中重载）：fail-closed 不发送、不猜，稍后冷恢复可重试', async () => {
    const host = createFakeHost();
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-reload-resident');
    host.queueResponse('first');
    const firstController = makeController(host, store);
    const first = await firstController.review({ parent: lead, prompt: 'p1' });
    assert.equal(first.ok, true);
    await firstController.dispose();
    host.state.liveAgents.set('child-1', { id: 'child-1' }); // 模拟旧回合仍驻留

    const secondController = makeController(host, store);
    const blocked = await secondController.review({ parent: lead, prompt: 'p2' });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.degraded, true);
    assert.match(blocked.error, /没有观察到它的本轮 runId/u);
    assert.match(blocked.error, /不会新建顶替/u);
    assert.equal(blocked.identity.childId, 'child-1');
    assert.equal(blocked.identity.coldRestore, false, '确实仍有活实例（驻留）');
    assert.equal(blocked.identity.reused, true);
    assert.equal(host.state.startCalls.length, 1);
    assert.equal(host.state.sendCalls.length, 0, '没有 runId 令牌就不发送');
    assert.equal(host.state.llmCalls, 0);

    // 旧回合结束（实例释放）后重试：冷恢复新 start → 正常完成，仍是同一 childId。
    host.state.liveAgents.delete('child-1');
    host.queueResponse('second');
    const retried = await secondController.review({ parent: lead, prompt: 'p2-retry' });
    assert.equal(retried.ok, true);
    assert.equal(retried.text, 'second');
    assert.equal(retried.identity.childId, 'child-1');
    assert.equal(retried.identity.coldRestore, true);
    assert.equal(host.state.startCalls.length, 1);
    assert.equal(host.state.sendCalls.length, 1);
    await secondController.dispose();
});

test('旧版宿主兼容（0.2.2-rc.2 托管 web 同代）：definitions 核验、prepareContinuable、预设不引用缺失的原生注册表包', async () => {
    const host = createFakeHost();
    host.state.legacyTools = true;
    // 旧版 spawn provider：没有 continuable 字段，但有 prepareContinuable() 方法。
    host.state.providerInfo = {
        name: 'spawn',
        capabilities: { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true },
        inheritsParentContext: false,
        prepareContinuable() { return Promise.resolve({}); },
    };
    const store = createMemoryReviewerStore();
    const lead = host.makeLead('lead-legacy');
    host.queueResponse('{"verdict":"pass","reason":"旧宿主真机同代兼容"}');
    const controller = makeController(host, store);
    const result = await controller.review({ parent: lead, prompt: 'legacy host' });
    assert.equal(result.ok, true, `旧宿主应能完成评审：${result.error}`);
    assert.equal(result.degraded, false);
    assert.equal(result.transport, 'create');
    assert.equal(result.identity.childId, 'child-1');
    const definition = host.state.registeredPresets.get(REVIEWER_PRESET_ID);
    assert.ok(definition);
    assert.deepEqual(definition.plugins, [], '旧宿主没有 dsh-tool-registry-native：预设必须 plugins:[]，挂不存在的包会让预设 broken');
    assert.equal(host.state.restrictCalls.length, 1);
    assert.deepEqual(host.state.restrictCalls[0].filter, { allow: [] });
    assert.equal(host.state.llmCalls, 0);
    await controller.dispose();
});

test('面向 I4 的运行期事实：写进导出常量 REVIEWER_AGENT_WIRING_NOTES 与文件头（不只在内部注释）', () => {
    assert.ok(Object.isFrozen(REVIEWER_AGENT_WIRING_NOTES), '接线说明应是冻结常量');
    const notes = REVIEWER_AGENT_WIRING_NOTES.join('\n');
    assert.match(notes, /每轮一条 lead 完成通知/u);
    assert.match(notes, /首轮 delivery=caller 不发通知/u);
    assert.match(notes, /宿主默认 delivery=parent/u);
    assert.match(notes, /公开 API 无法抑制/u);
    assert.match(notes, /长时间挂起/u);
    assert.match(notes, /只能靠用户取消/u);
    assert.match(notes, /没有自动超时/u);
    assert.match(notes, /exec\.signal/u);
    assert.match(notes, /没有自愈\/换人路径|不可恢复/u);
    assert.match(notes, /reviewer-down:/u);
    assert.match(notes, /不要自动重置\/删除持久化映射/u);

    const source = fs.readFileSync(new URL('../src/reviewer-agent.js', import.meta.url), 'utf8');
    assert.match(source, /真机实测记录/u, '文件头必须保留真机实测记录与边界');
    assert.match(source, /cua_run_code/u, '文件头必须写明 CUA 注入 cua_run_code 的真机教训');
    assert.match(source, /原生工具注册表/u, '文件头必须写明原生工具注册表 allow:[] 的隔离依据');
    assert.match(source, /仍未在真机覆盖的失败路径/u, '文件头必须如实标出真机未覆盖的失败路径');
    assert.match(source, /固定具名没有自愈路径/u);
    assert.match(source, /持续 degraded|持续\*\*持续|持续/u);
    assert.match(source, /I4 应把 error 与\s*\*?\s*identity\.childId\/name/u);
    assert.match(source, /REVIEWER_AGENT_WIRING_NOTES/u);
});
