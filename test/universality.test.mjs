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

/**
 * ★ 白名单：只许借用的**宿主通用服务**名。
 *
 *   2026-12-05 用户拍板「方案 B」：三个官方宿主服务
 *   （`sessionProjections` / `sessionQuery` / `sessionPersistence`）也进白名单，
 *   **而且每一项都必须登记证据**（见 `SERVICE_EVIDENCE`）——
 *   新增的那条守卫测试会逐项核对：缺登记就红，并说清是哪一项、该怎么补。
 *
 *   ★ 这里的断言强度**一个字都不许放宽**：源码里出现过的服务名必须在白名单里，
 *     不许为了让测试变绿而删项或加例外。
 *
 * ★ 2026-12-05 收紧（**收紧，不是放宽**）：删掉 `agent` / `system` / `workspace` 三项。
 *   理由：宿主 0.2.2-rc.5 归档里**没有**这三个同名服务（全量扫 `super(ctx, "…")`、
 *   `reflect.provide`、`mixin` 都 0 命中；`agent` 只是宿主默认组合里一个同名 **id**，
 *   那个包注册的服务名是 `agents`），而 `src/` 当前也**没有**用到这三项。
 *   留着等于给未来的误用留后门（谁写错成 `agent` 也能通过）；
 *   删掉之后谁真用了会**当场红**、必须先登记证据。
 */
const ALLOWED_SERVICES = new Set([
    // —— 宿主核心服务（9 项，2026-11-06 起就在白名单里；2026-12-05 删掉 agent/system/workspace）——
    'agents', 'llm', 'goals', 'webServer', 'storage',
    'tools', 'events', 'loader', 'sessions',
    // —— 官方宿主服务（2026-12-05 方案 B 新增 3 项，每项都有证据登记）——
    'sessionProjections', 'sessionQuery', 'sessionPersistence',
    // —— 2026-12-15（t17）：系统提示段挂载用的官方宿主服务（证据见 SERVICE_EVIDENCE.systemPrompt）——
    'systemPrompt',
    // —— 2026-12-15（t10）：子代理树服务（「子代理还在跑」⇒ 空转判定第 1 层判等待）——
    'subagents',
]);

/**
 * ★ 白名单**证据登记表**：服务名 → 谁提供（官方包名）+ 从哪个版本起有 + 证据在哪一行。
 *
 * 字段口径：
 *   provider  —— 提供这个服务的**官方包名**（必须以 `@deepseek-ai/` 开头）。
 *   kind      —— '官方宿主服务'（方案 B 新增的 3 项）| '宿主核心服务'（原有 9 项）。
 *   since     —— 「这个服务/这个 API 形状」从**哪个官方包版本**起可用（只对方案 B 的 3 项必填）。
 *   apiSince  —— 我们**实际调用到的那个 API 形状**的起始版本（可以比 since 更晚）。
 *   evidence  —— 证据行数组，每行格式固定为「官方包名 + 文件:行号 + 原文摘录」。
 *   usedIn    —— 我们在 `src/` 里真正用到它的地方（`src/<文件>.js:<行号>`）。
 *   unused    —— true 表示这一项**当前 src/ 里没有用到**（白名单保留的历史条目）；
 *                守卫会拿扫描结果反向核对，说「没用到」却其实用到了 ⇒ 红。
 *   note      —— 口径说明（不许留空）。
 *
 * ★ 证据全部来自**宿主归档** `C:/Users/Administrator/AppData/Local/Programs/DeepSeek Harness/
 *   resources/app.asar` → `dsh/...`（宿主版本 0.2.2-rc.5），逐行读出来核过；
 *   版本相关的证据另标 `@<版本号>`（来自 `npm pack` 下来的对应版本 tarball）。
 *   调研原始报告：`.work/release-030/host-version-requirement.md`。
 */
const SERVICE_EVIDENCE = Object.freeze({
    // ============================================================
    // 方案 B 新增的 3 项：官方宿主服务（每一项都带起始版本 + 证据行）
    // ============================================================

    // ============================================================
    // 2026-12-15（t10）：子代理树服务
    //   —— 用来判「这个会话名下还有没有子代理在跑」（在跑 ⇒ 不判空转）。
    // ============================================================

    subagents: {
        provider: '@deepseek-ai/dsh-subagent',
        kind: '官方宿主服务',
        since: '0.3.0-rc.2',
        apiSince: '0.3.0-rc.2',
        evidence: [
            '@deepseek-ai/dsh-subagent src/index.ts:213  super(ctx, \'subagents\');',
            '@deepseek-ai/dsh-subagent src/index.ts:307  rootOf(caller: Agent): Agent {',
            '@deepseek-ai/dsh-subagent src/index.ts:465  listDescendants(rootSessionId: SessionId, signal?: AbortSignal): Promise<SubagentDescendantListEntry[]> {',
            '@deepseek-ai/dsh-tool-subagent-control src/list-agents.ts:23  return agents.get(id)?.status === \'running\' ? \'running\' : \'inactive\'',
            '@deepseek-ai/dsh-tool-subagent-control src/list-agents.ts:98  const entries = await ctx.subagents.listDescendants(root.id, exec.signal)',
        ],
        usedIn: 'src/index.js:5853',
        note: '子代理树服务（宿主归档里的 @deepseek-ai/dsh-subagent 0.3.0-rc.2）：'
            + 'rootOf(agent) 取所在树的根、listDescendants(root.id, signal) 递归列出整棵树的条目'
            + '（含 diagnostic 行 = 读不到的分支）。'
            + '「成员还在跑」用的是 agents 服务的**实时 status**（官方 list_agents 同一把尺子：status === \'running\'）。'
            + '★ 我们只用它判「这一轮要不要算等待」，不改任何子代理的调度。',
    },

    sessionProjections: {
        provider: '@deepseek-ai/dsh-session-projection',
        kind: '官方宿主服务',
        since: '0.0.1-rc.1',
        apiSince: '0.1.1-rc.1',
        evidence: [
            '@deepseek-ai/dsh-session-projection lib/index.js:66  super(ctx, "sessionProjections");',
            '@deepseek-ai/dsh-session-projection@0.0.1-rc.1 lib/index.js:58  register(definition) {',
            '@deepseek-ai/dsh-base cordis.patch.yml:172  - id: session-projection',
            '@deepseek-ai/dsh-base cordis.patch.yml:173    name: \'@deepseek-ai/dsh-session-projection\'',
        ],
        usedIn: 'src/projection.js:1101',
        note: '服务自 0.0.1-rc.1 起提供（register(definition) 在该版本 lib/index.js:58）；'
            + '我们实际用的 stateSchema / wire.viewSchema 形状自 0.1.1-rc.1 起（0.1.0-rc.8 里还没有 stateSchema）。'
            + '宿主默认组合确实挂了它（dsh-base/cordis.patch.yml:172-173）。'
            + '★ 注意：dsh-working-directory 只是**消费方**（把它列进自己的 static inject），不是提供方。',
    },

    sessionQuery: {
        provider: '@deepseek-ai/dsh-session-query',
        kind: '官方宿主服务',
        since: '0.0.1-rc.1',
        apiSince: '0.0.1-rc.1',
        evidence: [
            '@deepseek-ai/dsh-session-query lib/index.js:1084  super(ctx, "sessionQuery");',
            '@deepseek-ai/dsh-session-query@0.0.1-rc.1 lib/index.js:791  super(ctx, "sessionQuery");',
            '@deepseek-ai/dsh-session-query@0.0.1-rc.1 lib/index.js:812  async readSession(sessionId) {',
            '@deepseek-ai/dsh-base cordis.patch.yml:157  - id: session-query-sqlite',
            '@deepseek-ai/dsh-base cordis.patch.yml:158    name: \'@deepseek-ai/dsh-session-query-sqlite\'',
        ],
        usedIn: 'src/sessionlog.js:402',
        note: '服务与 readSession 同在 0.0.1-rc.1（该版本 lib/index.js:791 声明、:812 readSession）；'
            + '宿主默认组合用 @deepseek-ai/dsh-session-query-sqlite 挂载 ctx.sessionQuery'
            + '（dsh-base/cordis.patch.yml:157-158，:149-156 原文说明 openAt: never 也保持 ctx.sessionQuery 挂载）。',
    },

    sessionPersistence: {
        provider: '@deepseek-ai/dsh-session-persistence',
        kind: '官方宿主服务',
        since: '0.0.1-rc.1',
        apiSince: '0.1.3-alpha.2',
        evidence: [
            '@deepseek-ai/dsh-session-persistence lib/index.js:265  super(ctx, "sessionPersistence");',
            '@deepseek-ai/dsh-session-persistence@0.0.1-rc.1 lib/index.js:1288  super(ctx, "sessionPersistence");',
            '@deepseek-ai/dsh-session-persistence-jsonl lib/index.js:2488  async open(id, access, options) {',
            '@deepseek-ai/dsh-base cordis.patch.yml:138  - id: session-persistence-jsonl',
            '@deepseek-ai/dsh-base cordis.patch.yml:139    name: \'@deepseek-ai/dsh-session-persistence-jsonl\'',
        ],
        usedIn: 'src/sessionlog.js:420',
        note: '服务定义自 0.0.1-rc.1（该版本 lib/index.js:1288）；'
            + '我们用的 open(id, access) 句柄 API 在**后端包** @deepseek-ai/dsh-session-persistence-jsonl 里，'
            + '首次出现于 0.1.3-alpha.2（0.1.2-rc.1 里没有）。宿主默认组合挂了 jsonl 后端'
            + '（dsh-base/cordis.patch.yml:138-139）。',
    },

    // ★★ 2026-12-15（t17）：系统提示段「Goals and milestones」挂载用的官方宿主服务。
    systemPrompt: {
        provider: '@deepseek-ai/dsh-system-prompt',
        kind: '官方宿主服务',
        since: '0.2.2-rc.5',
        evidence: [
            '@deepseek-ai/dsh-system-prompt src/index.ts:485 section(section: PromptSection): () => void（返回 disposer）',
            '@deepseek-ai/dsh-system-prompt src/index.ts:669 text 可以是函数/字符串，assemble() 每次重新求值',
            '@deepseek-ai/dsh-system-prompt src/index.ts:53 PromptSection = { name, order, text, interpolate }',
        ],
        usedIn: 'src/tools.js:12874',
        note: '官方宿主服务：DSH 系统提示段（每轮 assemble 都在场）。我们用它挂「Goals and milestones」这一段'
            + '（registerGoalSystemPromptSection；宿主没有该服务时只 warn，不连累工具）。',
    },

    // ============================================================
    // 宿主核心服务（9 项；2026-12-05 已删掉 agent / system / workspace 三项及其登记）
    // ============================================================

    agents: {
        provider: '@deepseek-ai/dsh-agent',
        kind: '宿主核心服务',
        evidence: [
            '@deepseek-ai/dsh-agent lib/index.js:450  super(ctx, "agents");',
            '@deepseek-ai/dsh-base cordis.patch.yml:82  - id: agent',
            '@deepseek-ai/dsh-base cordis.patch.yml:83    name: \'@deepseek-ai/dsh-agent\'',
        ],
        usedIn: 'src/index.js:6117',
        note: '宿主核心服务：会话表（agents）。',
    },

    llm: {
        provider: '@deepseek-ai/dsh-llm',
        kind: '宿主核心服务',
        evidence: [
            '@deepseek-ai/dsh-llm lib/index.js:1922  super(ctx, "llm");',
            '@deepseek-ai/dsh-base cordis.patch.yml:34  - id: llm',
        ],
        usedIn: 'src/index.js:5861',
        note: '宿主核心服务：模型调用（llm）。',
    },

    goals: {
        provider: '@deepseek-ai/dsh-goal',
        kind: '宿主核心服务',
        evidence: [
            '@deepseek-ai/dsh-goal lib/index.js:594  super(ctx, "goals");',
            '@deepseek-ai/dsh-base cordis.patch.yml:327  - id: goal',
        ],
        usedIn: 'src/index.js:6938',
        note: '宿主核心服务：目标服务（goals）。',
    },

    webServer: {
        provider: '@deepseek-ai/dsh-host-webserver',
        kind: '宿主核心服务',
        evidence: [
            '@deepseek-ai/dsh-host-webserver lib/index.js:335  super(ctx, "webServer");',
        ],
        usedIn: 'src/state-route.js:3524',
        note: '宿主核心服务：HTTP 路由注册（webServer）。',
    },

    storage: {
        provider: '@deepseek-ai/dsh-storage',
        kind: '宿主核心服务',
        evidence: [
            '@deepseek-ai/dsh-storage lib/index.js:109  super(ctx, "storage");',
            '@deepseek-ai/dsh-base cordis.patch.yml:179  - id: storage',
        ],
        usedIn: 'src/ledger.js:2450',
        note: '宿主核心服务：KV 存储（storage）。',
    },

    tools: {
        provider: '@deepseek-ai/dsh-tools',
        kind: '宿主核心服务',
        evidence: [
            '@deepseek-ai/dsh-tools lib/index.js:417  super(ctx, "tools");',
        ],
        usedIn: 'src/index.js:9384',
        note: '宿主核心服务：工具注册表（tools）。',
    },

    events: {
        provider: '@deepseek-ai/cordis',
        kind: '宿主核心服务',
        evidence: [
            '@deepseek-ai/cordis lib/index.js:1329  this.mixin("events", [',
        ],
        unused: true,
        note: '宿主核心服务：事件总线（events）。'
            + '由 Cordis 核心在 Context 上 mixin 提供（不是独立插件包）。'
            + 'src/ 里当前没有用到 `events` 这一项（守卫会反向核对）。',
    },

    loader: {
        provider: '@deepseek-ai/cordis-plugin-loader',
        kind: '宿主核心服务',
        evidence: [
            '@deepseek-ai/cordis-plugin-loader lib/index.js:739  ctx.reflect.provide("loader", this, this[Service.check]);',
        ],
        unused: true,
        note: '宿主核心服务：插件加载器（loader）。'
            + 'src/ 里当前没有用到 `loader` 这一项（守卫会反向核对）。',
    },

    sessions: {
        provider: '@deepseek-ai/dsh-session',
        kind: '宿主核心服务',
        evidence: [
            '@deepseek-ai/dsh-session lib/index.js:1820  super(ctx, "sessions");',
            '@deepseek-ai/dsh-base cordis.patch.yml:40  - id: session',
        ],
        usedIn: 'src/sessionlog.js:293',
        note: '宿主核心服务：会话服务（sessions），用于取 live 会话对象。',
    },

});

/**
 * 扫出 src/ 里所有「借用宿主服务」的地方。
 * 扫的是源码**原文**（含注释）——口径与原有那条断言完全一致，不许放宽。
 */
function scanServiceUsages() {
    const found = [];
    for (const { name, text } of readSources()) {
        for (const match of text.matchAll(/serviceOf\(\s*ctx\s*,\s*'([^']+)'/gu)) {
            found.push({ file: name, service: match[1] });
        }
        for (const match of text.matchAll(/ctx\.inject\(\s*\[\s*'([^']+)'/gu)) {
            found.push({ file: name, service: match[1] });
        }
    }
    return found;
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
    //   ★ 白名单见文件顶部的 ALLOWED_SERVICES（9 项宿主核心服务 + 3 项官方宿主服务）；
    //     每一项的证据见 SERVICE_EVIDENCE，由下面那条守卫测试逐项核对。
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

test('★ 通用性：白名单每一项都必须登记证据（提供方官方包名 + 文件:行号）', () => {
    // ★ 为什么要有这条（2026-12-05 用户拍板方案 B）：
    //   白名单是「许借用宿主服务」的唯一凭据。只列名字不登记证据，
    //   就等于「谁都能往白名单里塞一个名字，闸就敢依赖它」——
    //   上架后换个宿主版本，那个服务可能根本不存在（或者形状变了）。
    //   所以：**白名单里的每一项都必须登记「谁提供 + 哪个版本 + 证据在哪一行」**，
    //   缺登记就红，并说清是哪一项、该怎么补。
    const problems = [];

    for (const service of ALLOWED_SERVICES) {
        const entry = SERVICE_EVIDENCE[service];
        if (!entry) {
            problems.push(
                `「${service}」没有证据登记 —— 补法：在 SERVICE_EVIDENCE 里加一条 `
                + '{ provider: \'@deepseek-ai/<官方包名>\', kind, since, evidence: [\'<官方包名> <文件>:<行号> <原文>\'], '
                + 'usedIn: \'src/<文件>.js:<行号>\' 或 unused: true, note: \'…\' }',
            );
            continue;
        }

        // ① 官方包名必须以 @deepseek-ai/ 开头（不许写某个具体生态的插件名）。
        if (typeof entry.provider !== 'string' || !entry.provider.startsWith('@deepseek-ai/')) {
            problems.push(
                `「${service}」的 provider 不是官方包名（${JSON.stringify(entry.provider)}）—— `
                + '必须写成 @deepseek-ai/<官方包名>',
            );
        }

        // ② 证据行必须非空，且每行都要「官方包名 + 文件:行号」。
        if (!Array.isArray(entry.evidence) || entry.evidence.length === 0) {
            problems.push(`「${service}」没有证据行 —— 补法：evidence 至少写一行「<官方包名> <文件>:<行号> <原文摘录>」`);
        } else {
            for (const line of entry.evidence) {
                if (typeof line !== 'string' || !line.includes('@deepseek-ai/')) {
                    problems.push(`「${service}」的证据行没有官方包名：${JSON.stringify(line)}`);
                    continue;
                }
                if (!/[^\s:]+:\d+/u.test(line)) {
                    problems.push(`「${service}」的证据行没有「文件:行号」：${JSON.stringify(line)}`);
                }
            }
        }

        // ③ 官方宿主服务（方案 B 的 3 项）必须写清起始版本。
        if (entry.kind === '官方宿主服务') {
            if (typeof entry.since !== 'string' || !/^\d+\.\d+\.\d+/u.test(entry.since)) {
                problems.push(`「${service}」是官方宿主服务，必须写清 since（起始版本，形如 0.0.1-rc.1），当前：${JSON.stringify(entry.since)}`);
            }
        }

        // ④ 口径说明不许留空。
        if (typeof entry.note !== 'string' || entry.note.trim() === '') {
            problems.push(`「${service}」的 note 是空的 —— 补法：写清这一项是什么服务、我们在哪儿用它`);
        }

        // ⑤ 「我们在 src/ 里用它的位置」：要么给真实位置，要么显式声明当前没用。
        //    行号是快照：守卫按「文件存在 + 文件里能搜到该服务名」核对，
        //    这样别人并行改 src/ 导致行号漂移时不会把测试打红。
        if (entry.unused === true) {
            const used = scanServiceUsages().filter((hit) => hit.service === service);
            if (used.length > 0) {
                problems.push(
                    `「${service}」登记成「当前 src/ 未使用」，但扫描到 ${used.length} 处使用`
                    + `（例如 src/${used[0].file}）—— 改法：把 unused 去掉并填上真实的 usedIn`,
                );
            }
        } else if (typeof entry.usedIn !== 'string' || !/^src\/[\w.-]+\.js:\d+$/u.test(entry.usedIn)) {
            problems.push(
                `「${service}」没有 usedIn —— 补法：写成 src/<文件>.js:<行号>（我们在 src/ 里用它的地方），`
                + '当前 src/ 确实没用到就写 unused: true',
            );
        } else {
            const [file, lineText] = entry.usedIn.split(':');
            const line = Number(lineText);
            const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
            const total = text.split('\n').length;
            if (line < 1 || line > total) {
                problems.push(`「${service}」的 usedIn 行号越界：${entry.usedIn}（该文件只有 ${total} 行）`);
            }
            if (!text.includes(service)) {
                problems.push(`「${service}」的 usedIn 指向的 ${file} 里搜不到这个服务名 —— 改法：填真实使用位置`);
            }
        }
    }

    assert.deepEqual(
        problems,
        [],
        `★ 白名单的证据登记不完整（${problems.length} 条）：\n  - ${problems.join('\n  - ')}`,
    );

    // ★ 这三项必须是「登记了证据的」，不许出现「在白名单里但没登记」的情况。
    for (const service of ['sessionProjections', 'sessionQuery', 'sessionPersistence']) {
        assert.ok(
            ALLOWED_SERVICES.has(service) && Boolean(SERVICE_EVIDENCE[service]),
            `★ 「${service}」必须在白名单里且有证据登记`,
        );
    }
});

test('★ 通用性：证据登记表里不许留白名单之外的孤儿条目', () => {
    // ★ 为什么要有第三条守卫（2026-12-05 补机制缺口）：
    //   前面两条守卫各管一个**方向**：
    //     ①「src/ 里出现过的服务」必须在白名单里 —— 防借别人家的闸；
    //     ②「白名单里的每一项」都必须登记证据 —— 防白名单空口许愿。
    //   **漏掉的是第三个方向**：证据登记表里**多出来**的条目
    //   （白名单已经收紧删掉了，登记还留着）—— 没有任何检查会发现它。
    //   2026-12-05 收紧白名单（删掉 agent / system / workspace）时，
    //   就是靠**人工扫**才确认登记也删干净的；下一次收紧还会漏。
    //   所以这里做**双向**核对：两张表必须逐项对齐，多一个少一个都红。
    const orphans = [];
    const missing = [];

    // 方向一：登记表里有、白名单里没有 ⇒ **孤儿登记**（白名单已收紧、登记没跟上）。
    for (const service of Object.keys(SERVICE_EVIDENCE)) {
        if (!ALLOWED_SERVICES.has(service)) {
            orphans.push(
                `「${service}」在 SERVICE_EVIDENCE 里登记了，但不在 ALLOWED_SERVICES 白名单里（孤儿登记）—— `
                + '两条修法二选一：'
                + '① 补进白名单并登记证据：把「' + service + '」加进 ALLOWED_SERVICES，'
                + '并把这一条的登记补全（provider / evidence / usedIn 或 unused / note）；'
                + '② 从登记表里删掉：如果它已经不该被借用了，就把 SERVICE_EVIDENCE 里「' + service + '」这一项删干净',
            );
        }
    }

    // 方向二：白名单里有、登记表里没有 ⇒ **缺登记**（上一条守卫也兜底，这里一并点名，双向对齐）。
    for (const service of ALLOWED_SERVICES) {
        if (!Object.prototype.hasOwnProperty.call(SERVICE_EVIDENCE, service)) {
            missing.push(
                `「${service}」在 ALLOWED_SERVICES 白名单里，但 SERVICE_EVIDENCE 里没有登记 —— `
                + '补法：在 SERVICE_EVIDENCE 里加一条「' + service + '」的登记',
            );
        }
    }

    assert.deepEqual(
        orphans,
        [],
        `★ 证据登记表里有白名单之外的孤儿条目（${orphans.length} 条）：\n  - ${orphans.join('\n  - ')}`,
    );
    assert.deepEqual(
        missing,
        [],
        `★ 白名单里有没登记证据的项（${missing.length} 条）：\n  - ${missing.join('\n  - ')}`,
    );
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
