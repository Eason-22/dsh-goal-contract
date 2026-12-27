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

/**
 * ★★★ 2026-12-26（B+C 任务联动，用户批准；契约 docs/requirements-reminder-bc-20261226.md §4.1/§4.5/§5.2/§5.3/§5.6）：
 *
 *   B+C 明确要求显式集成 AgentTeams：只读 `<workspace>/.agent-teams/<teamId>/team.json`，
 *   在 goal_milestone(list) / bindingGuidance / 提醒里按契约点名 AgentTeams 与 coverageOf。
 *   ⇒ 原「src 里不许出现具体生态名」守卫**保留其目的**（通用能力仍不许写死某家插件的工具名单），
 *     只对真正实现 C 的 4 个 src 文件做**文件 × 词**级窄豁免（逐条写理由 + 证据行）。
 *
 *   ★ 不放宽的地方：
 *     · 未登记的文件一律照旧扫 BANNED_WORDS（包括与集成无关的文件出现 `.agent-teams`）；
 *     · 其它生态词（dsh-mnemon / dsh-secret-vault / dsh-autorestart / dsh-agent-teams）对**任何**文件都不豁免；
 *     · 登记文件里出现未登记给它的词（例如 tools.js 里写 agent_teams）照旧红；
 *     · 登记表本身封闭核对：文件必须存在于 src/、词必须在 BANNED_WORDS 内且真的出现在该文件、
 *       理由 ≥8 字、证据行必须是 `src/<文件>.js:<行号> …` 且行号不越界（失效豁免当场红，不许静默放行）。
 *     · ★ t8（复审 F1）：证据行光「行号在范围内」不算数 —— 必须回到 src 原文，该行号上的那一行
 *       仍包含**该文件登记过的**至少一个豁免词（逐词精确大小写 includes，不折叠空格/大小写），
 *       且证据摘录本身也带着某个登记词；行号漂移或原文不再含词 ⇒ 校验报错（见下方反证用例）。
 *   ★ 扫描读数（文件数 / 格数 / 放行格数 / 违规数）全部由扫描现算，不写死。
 *
 *   豁免文件 × 词清单（4 个文件）：
 *     · src/task-readiness.js → agent-teams, agent_teams, AgentTeams, AgentTeam
 *     · src/tools.js          → agent-teams, AgentTeams, AgentTeam
 *     · src/milestone-reminder.js → AgentTeams, AgentTeam（仅 JSDoc）
 *     · src/index.js          → agent-teams（仅注释）
 */
const ECOSYSTEM_WORD_EXEMPTIONS = Object.freeze({
    'src/task-readiness.js': Object.freeze({
        words: Object.freeze(['agent-teams', 'agent_teams', 'AgentTeams', 'AgentTeam']),
        reason: 'C 任务联动唯一读盘模块：只读工作区 .agent-teams/<teamId>/team.json，coverageOf 绑定引导逐字含 AgentTeams 与 agent_teams_create_task / agent_teams_edit_plan（契约 §4.1/§4.5/§5.1.1）',
        evidence: Object.freeze([
            'src/task-readiness.js:4 * ★ 它只做一件事：读当前工作区 `.agent-teams/<teamId>/team.json`（只读），把 AgentTeams 任务的通过记录',
            "src/task-readiness.js:28 export const TASK_READINESS_STATE_DIR = '.agent-teams';",
            'src/task-readiness.js:54 export const TASK_BINDING_GUIDANCE_TEXT = ... AgentTeams ... agent_teams_create_task ... agent_teams_edit_plan ...',
            'src/task-readiness.js:561 : `.agent-teams/${tid}/${TASK_READINESS_TEAM_FILE}`,',
            'src/task-readiness.js:870 path: `.agent-teams/${teamId}/${TASK_READINESS_TEAM_FILE}`,',
        ]),
    }),
    'src/tools.js': Object.freeze({
        words: Object.freeze(['agent-teams', 'AgentTeams', 'AgentTeam']),
        reason: '工具层只读任务联动：goal_milestone(list) 任务联动块 / bindingGuidance / schema 描述按契约点名 AgentTeams、coverageOf 与 .agent-teams 证据路径（契约 §4.5/§5.3）',
        evidence: Object.freeze([
            'src/tools.js:4466 description: \'coverageOf 绑定引导…把里程碑 id（如 "m2"）、验收键（如 "m1/a1"）或精确标题写进 AgentTeams 任务的 coverageOf。\'',
            'src/tools.js:4929 const header = `任务联动（AgentTeams，团队 ${teamId}；只读，不会自动勾选；验收仍走既有判据）：`;',
            'src/tools.js:4998 description: \'只读任务联动（AgentTeams coverageOf 绑定）：ready/pending/blocked 与证据线索…\'',
            'src/tools.js:6194 // ★★★ 2026-12-26（B+C）：**只读任务联动回调**（由 index.js 注入：读契约 + 账本 + `<workspace>/.agent-teams`',
        ]),
    }),
    'src/milestone-reminder.js': Object.freeze({
        words: Object.freeze(['AgentTeams', 'AgentTeam']),
        reason: '仅模块头 JSDoc 说明提醒语义「AgentTeams 绑定任务全部通过 → 已达标·待确认」（契约 §5.2）；本模块不读团队文件、不依赖 AgentTeams，只 import rules.js / ledger.js',
        evidence: Object.freeze([
            'src/milestone-reminder.js:5 *   · 观测驱动：就绪提醒（AgentTeams 绑定任务全部通过 → 「已达标·待确认」）、',
        ]),
    }),
    'src/index.js': Object.freeze({
        words: Object.freeze(['agent-teams']),
        reason: '仅注释说明 taskReadinessOf 回调读取 <workspace>/.agent-teams/<teamId>/team.json 的只读路径（契约 §5.6）；实际读盘在 src/task-readiness.js',
        evidence: Object.freeze([
            'src/index.js:6271 // ★★ 2026-12-26（t6）：任务联动就绪回调 — 只读账本 + 只读 `.agent-teams/<teamId>/team.json`；',
        ]),
    }),
});

/**
 * 校验豁免登记表本身（封闭核对；不改任何源码）。
 *
 * @param {Map<string, string>} sourcesByName 文件名 → 源码全文。
 * @param {typeof ECOSYSTEM_WORD_EXEMPTIONS} [registry] 登记表（默认就是正本；反证用例可传入内存变异体，不改正本）。
 * @returns {string[]} 问题清单（空 = 登记表干净）。
 */
function validateEcosystemExemptions(sourcesByName, registry = ECOSYSTEM_WORD_EXEMPTIONS) {
    const problems = [];
    for (const [file, entry] of Object.entries(registry)) {
        const name = file.startsWith('src/') ? file.slice(4) : '';
        const text = sourcesByName.get(name);
        if (!text) {
            problems.push(`${file} 不在 src/ 源码里（失效豁免，应删）`);
            continue;
        }
        if (!Array.isArray(entry.words) || entry.words.length === 0) {
            problems.push(`${file} 没有登记任何豁免词（不许整文件放行）`);
        }
        for (const word of entry.words ?? []) {
            if (!BANNED_WORDS.includes(word)) {
                problems.push(`${file} 登记了不在 BANNED_WORDS 里的词「${word}」`);
            } else if (!text.includes(word)) {
                problems.push(`${file} 登记豁免词「${word}」但该文件里已不出现（失效豁免，应删）`);
            }
        }
        if (typeof entry.reason !== 'string' || entry.reason.trim().length < 8) {
            problems.push(`${file} 没写清豁免理由（≥8 字）`);
        }
        const sourceLines = text.split('\n');
        const total = sourceLines.length;
        const registeredWords = Array.isArray(entry.words) ? entry.words : [];
        if (!Array.isArray(entry.evidence) || entry.evidence.length === 0) {
            problems.push(`${file} 没登记证据行（src/<文件>.js:<行号> 原文摘录）`);
        } else {
            for (const line of entry.evidence) {
                const m = typeof line === 'string' ? line.match(/^src\/([\w.-]+\.js):(\d+)\s/u) : null;
                if (!m) {
                    problems.push(`${file} 的证据行格式应为 src/<文件>.js:<行号> 原文摘录：${JSON.stringify(line)}`);
                    continue;
                }
                if (`src/${m[1]}` !== file) problems.push(`${file} 的证据行指向了别的文件：${JSON.stringify(line)}`);
                const no = Number(m[2]);
                if (no < 1 || no > total) {
                    problems.push(`${file} 的证据行号越界（该文件 ${total} 行）：${JSON.stringify(line)}`);
                    continue;
                }
                // ★ t8（复审 F1）：回到登记行号的原文核对（只读；不改源码）。
                //   口径：该行原文必须包含**该文件登记的**至少一个豁免词 —— 逐词精确大小写 includes，
                //   不折叠大小写/空格（登记词本身不含空白），避免把别的词或普通文字当作豁免依据。
                const actualLine = sourceLines[no - 1] ?? '';
                const excerpt = line.slice(m[0].length);
                if (!registeredWords.some((word) => actualLine.includes(word))) {
                    problems.push(
                        `${file} 的证据行原文不含任何登记豁免词（行号可能已漂移，或该行已不再提及豁免词；`
                        + `登记词：${JSON.stringify(registeredWords)}）：${JSON.stringify(line)}`,
                    );
                } else if (!registeredWords.some((word) => excerpt.includes(word))) {
                    // 证据摘录本身也必须带着某个登记词（不能只写个行号、摘录里却把词丢了）。
                    problems.push(`${file} 的证据摘录里不含任何登记豁免词：${JSON.stringify(line)}`);
                }
            }
        }
    }
    return problems;
}

/**
 * 按「文件 × 词」扫生态名（纯函数：同一份实现给主守卫与反证用例共用）。
 *
 * @param {Array<{name: string, text: string}>} sources src/ 文件清单（name 为相对 src/ 的文件名）。
 * @returns {{cells: number, exempted: Array<{file: string, word: string, occurrences: number}>, violations: Array<{file: string, word: string, occurrences: number}>}}
 */
function scanEcosystemWords(sources) {
    const exempted = [];
    const violations = [];
    let cells = 0;
    for (const { name, text } of sources) {
        const file = `src/${name}`;
        const allowed = new Set(ECOSYSTEM_WORD_EXEMPTIONS[file]?.words ?? []);
        for (const word of BANNED_WORDS) {
            cells += 1;
            if (!text.includes(word)) continue;
            const occurrences = text.split(word).length - 1;
            if (allowed.has(word)) exempted.push({ file, word, occurrences });
            else violations.push({ file, word, occurrences });
        }
    }
    return { cells, exempted, violations };
}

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
        usedIn: 'src/index.js:5529',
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
        usedIn: 'src/projection.js:1512',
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
        usedIn: 'src/sessionlog.js:530',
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
        usedIn: 'src/sessionlog.js:548',
        note: '服务定义自 0.0.1-rc.1（该版本 lib/index.js:1288）；'
            + '我们用的 open(id, access) 句柄 API 在**后端包** @deepseek-ai/dsh-session-persistence-jsonl 里，'
            + '首次出现于 0.1.3-alpha.2（0.1.2-rc.1 里没有）。宿主默认组合挂了 jsonl 后端'
            + '（dsh-base/cordis.patch.yml:138-139）。',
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
        usedIn: 'src/index.js:5553',
        note: '宿主核心服务：会话表（agents）。',
    },

    llm: {
        provider: '@deepseek-ai/dsh-llm',
        kind: '宿主核心服务',
        evidence: [
            '@deepseek-ai/dsh-llm lib/index.js:1922  super(ctx, "llm");',
            '@deepseek-ai/dsh-base cordis.patch.yml:34  - id: llm',
        ],
        usedIn: 'src/index.js:8343',
        note: '宿主核心服务：模型调用（llm）。',
    },

    goals: {
        provider: '@deepseek-ai/dsh-goal',
        kind: '宿主核心服务',
        evidence: [
            '@deepseek-ai/dsh-goal lib/index.js:594  super(ctx, "goals");',
            '@deepseek-ai/dsh-base cordis.patch.yml:327  - id: goal',
        ],
        usedIn: 'src/index.js:9492',
        note: '宿主核心服务：目标服务（goals）。',
    },

    webServer: {
        provider: '@deepseek-ai/dsh-host-webserver',
        kind: '宿主核心服务',
        evidence: [
            '@deepseek-ai/dsh-host-webserver lib/index.js:335  super(ctx, "webServer");',
        ],
        usedIn: 'src/state-route.js:4761',
        note: '宿主核心服务：HTTP 路由注册（webServer）。',
    },

    storage: {
        provider: '@deepseek-ai/dsh-storage',
        kind: '宿主核心服务',
        evidence: [
            '@deepseek-ai/dsh-storage lib/index.js:109  super(ctx, "storage");',
            '@deepseek-ai/dsh-base cordis.patch.yml:179  - id: storage',
        ],
        usedIn: 'src/ledger.js:3526',
        note: '宿主核心服务：KV 存储（storage）。',
    },

    tools: {
        provider: '@deepseek-ai/dsh-tools',
        kind: '宿主核心服务',
        evidence: [
            '@deepseek-ai/dsh-tools lib/index.js:417  super(ctx, "tools");',
        ],
        usedIn: 'src/index.js:11060',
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
        usedIn: 'src/sessionlog.js:304',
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

test('★ 通用性：src/ 里不许出现任何具体生态名（只对 C 集成的 4 个文件×词窄豁免，上架硬要求）', () => {
    const sources = readSources();
    assert.ok(sources.length >= 5, `要真的扫到源码文件（实际 ${sources.length} 个）`);
    // ① 豁免登记表自身必须干净：文件存在、词在 BANNED_WORDS 且真出现、有理由、有合法证据行（失效即红）。
    const problems = validateEcosystemExemptions(new Map(sources.map(({ name, text }) => [name, text])));
    assert.deepEqual(problems, [], `★ 生态词豁免登记表不干净（${problems.length} 条）：\n  - ${problems.join('\n  - ')}`);
    // ② 逐文件 × 逐词扫描：登记过的「文件 × 词」放行并计入读数；其余任何命中都是违规。
    const scan = scanEcosystemWords(sources);
    assert.deepEqual(
        scan.violations.map((one) => `${one.file}:${one.word}`),
        [],
        `★ src/ 里出现了未登记的生态词（白名单外一律红）：\n`
        + scan.violations.map((one) => `  ${one.file} → 「${one.word}」×${one.occurrences}`).join('\n')
        + '\n（上架要求「认形状不认名字」；C 任务联动的明确集成点须在 ECOSYSTEM_WORD_EXEMPTIONS 里按 文件×词 登记理由+证据；'
        + '其它生态词 / 其它文件不豁免）',
    );
    // ③ 读数如实：豁免格数来自真实扫描（每个登记词都必须在文件里真的出现，validate 已逐条核对）。
    assert.ok(scan.exempted.length > 0, '豁免读数必须来自真实扫描（登记词确实出现在登记文件里）');
    assert.equal(
        new Set(scan.exempted.map((one) => one.file)).size,
        Object.keys(ECOSYSTEM_WORD_EXEMPTIONS).length,
        '每个登记文件都必须至少有一格真实命中（否则就是整文件空登记）',
    );
    console.log(
        `  ✔ 通用性·生态词读数：扫 ${sources.length} 个 src 文件 × ${BANNED_WORDS.length} 个生态词 = ${scan.cells} 格；`
        + `豁免 ${scan.exempted.length} 格（${Object.keys(ECOSYSTEM_WORD_EXEMPTIONS).length} 个登记文件：${Object.keys(ECOSYSTEM_WORD_EXEMPTIONS).map((one) => one.slice(4)).join(' / ')}）；`
        + `白名单外违规 ${scan.violations.length} 格`,
    );
});

test('★ 通用性反证：C 的生态词豁免是窄的 —— 非集成文件 / 未登记给该文件的词 / 其它生态词照旧红', () => {
    // 正例：登记文件 × 登记词 → 放行，且确实计入豁免读数（不是恒过）。
    const positive = scanEcosystemWords([{ name: 'task-readiness.js', text: "const dir = '.agent-teams'; // AgentTeams" }]);
    assert.deepEqual(positive.violations, [], '★ 登记文件 + 登记词应放行');
    assert.ok(positive.exempted.length > 0, '★ 正例必须真的走豁免分支（exempted 计数 > 0）');
    assert.ok(positive.exempted.some((one) => one.file === 'src/task-readiness.js' && one.word === 'agent-teams'));
    // ① 非集成文件（rules.js）写 agent-teams ⇒ 照旧失败（原守卫核心不许松动）。
    const nonIntegration = scanEcosystemWords([{ name: 'rules.js', text: "const x = 'agent-teams';" }]);
    assert.deepEqual(
        nonIntegration.violations.map((one) => `${one.file}:${one.word}`),
        ['src/rules.js:agent-teams'],
        '★ 非集成 src 文件塞 agent-teams 必须仍被报违规',
    );
    assert.deepEqual(nonIntegration.exempted, [], '★ 非集成文件不享受任何豁免');
    // ② 登记文件里出现**未登记给该文件**的词（tools.js 只登记了带连字符/AgentTeams，没登记 agent_teams）⇒ 失败。
    const wrongWord = scanEcosystemWords([{ name: 'tools.js', text: "const x = 'agent_teams';" }]);
    assert.deepEqual(
        wrongWord.violations.map((one) => `${one.file}:${one.word}`),
        ['src/tools.js:agent_teams'],
        '★ 豁免按 文件×词 精确生效：tools.js 里写 agent_teams 照旧红',
    );
    // ③ 登记文件里出现其它生态词（dsh-mnemon …）⇒ 任何文件都不豁免。
    const otherEcosystem = scanEcosystemWords([
        { name: 'task-readiness.js', text: "const a = '.agent-teams'; const b = 'dsh-mnemon'; // AgentTeams" },
        { name: 'index.js', text: "const c = 'dsh-secret-vault'; const d = '.agent-teams';" },
    ]);
    assert.deepEqual(
        otherEcosystem.violations.map((one) => `${one.file}:${one.word}`).sort(),
        ['src/index.js:dsh-secret-vault', 'src/task-readiness.js:dsh-mnemon'],
        '★ 其它生态词在登记文件里也照旧红（豁免只列了 C 的 AgentTeams 词）',
    );
    // ④ 换一个没登记的文件名 / 子目录文件，同样的词照样红（按文件×词登记，不按词全局放行）。
    const renamed = scanEcosystemWords([{ name: 'not-integration.js', text: "const dir = '.agent-teams'; // AgentTeams" }]);
    assert.deepEqual(
        renamed.violations.map((one) => one.word).sort(),
        ['AgentTeam', 'AgentTeams', 'agent-teams'],
        '★ 未登记文件里的同一批词全部违规',
    );
    const nested = scanEcosystemWords([{ name: 'upstream/task-readiness.js', text: "const dir = '.agent-teams';" }]);
    assert.deepEqual(nested.violations.map((one) => one.word), ['agent-teams'], '★ 登记只认精确的 src/<文件>，子目录同名文件不沾光');
    // ⑤ 登记表校验必须能抓出失效豁免（登记的词不再出现 / 登记文件不存在）—— 不许静默失效或整文件放行。
    const staleProblems = validateEcosystemExemptions(new Map([
        ['task-readiness.js', '// 这个文件里已经没有任何被豁免的生态词了'],
        ['tools.js', '// 同样没有'],
        ['milestone-reminder.js', '// 同样没有'],
        ['index.js', '// 同样没有'],
    ]));
    assert.ok(staleProblems.length >= 4, '★ 每个登记文件的豁免词都不再出现时必须逐文件报问题（失效豁免要删）');
    assert.ok(staleProblems.some((line) => line.includes('src/task-readiness.js')), '★ 问题必须点名失效的登记文件');
});

test('★ 通用性反证（t8/F1）：证据行号漂移或原文不再含登记豁免词 ⇒ validateEcosystemExemptions 必须报错', () => {
    const sourcesByName = new Map(readSources().map(({ name, text }) => [name, text]));
    // 正例：当前真实源码 + 当前登记表 ⇒ 必须干净（否则主守卫也会红）。
    assert.deepEqual(validateEcosystemExemptions(sourcesByName), [], '★ 正例：登记表与真实源码对齐时校验必须无问题');

    const toolsEntry = ECOSYSTEM_WORD_EXEMPTIONS['src/tools.js'];
    const toolsText = sourcesByName.get('tools.js');
    const toolsLines = toolsText.split('\n');
    const toolsWords = toolsEntry.words;
    const firstEvidence = toolsEntry.evidence[0];
    const firstNo = Number(firstEvidence.match(/^src\/tools\.js:(\d+)\s/u)[1]);
    assert.ok(toolsWords.some((word) => (toolsLines[firstNo - 1] ?? '').includes(word)),
        '★ 正例前提：tools.js 第一条证据登记的行号，其原文确实含登记豁免词');

    // 反证 ①（行号漂移）：只改登记行号 —— 把它指到 tools.js 里一条不含任何登记豁免词的普通行（摘录原样保留）。
    const cleanLineNo = toolsLines.findIndex((one) => !toolsWords.some((word) => one.includes(word))) + 1;
    assert.ok(cleanLineNo >= 1 && cleanLineNo !== firstNo, '★ 要能在 tools.js 里找到另一条不含任何登记豁免词的行来做反证');
    const driftedEntry = {
        ...toolsEntry,
        evidence: [
            firstEvidence.replace(/^src\/tools\.js:(\d+)/u, `src/tools.js:${cleanLineNo}`),
            ...toolsEntry.evidence.slice(1),
        ],
    };
    const driftProblems = validateEcosystemExemptions(sourcesByName, {
        ...ECOSYSTEM_WORD_EXEMPTIONS,
        'src/tools.js': driftedEntry,
    });
    assert.equal(driftProblems.length, 1,
        `★ 行号漂到不含登记词的第 ${cleanLineNo} 行后必须且只该报 1 条问题（实际：${JSON.stringify(driftProblems)}）`);
    assert.ok(driftProblems[0].includes('src/tools.js') && driftProblems[0].includes('证据行原文不含任何登记豁免词'),
        `★ 行号漂移的问题必须点名 tools.js 且说明原文不含登记词（实际：${driftProblems[0]}）`);

    // 反证 ②（词换错）：把 tools.js 的登记词换成同一批里仅剩带连字符的 agent-teams（原文别处仍有它 ⇒ 文件级检查过），
    //   但前几条证据所在行写的是 AgentTeams / AgentTeam ⇒ 证据行核对必须逐条报错（大小写不折叠）。
    const wrongWordEntry = { ...toolsEntry, words: Object.freeze(['agent-teams']) };
    const wrongWordProblems = validateEcosystemExemptions(sourcesByName, {
        ...ECOSYSTEM_WORD_EXEMPTIONS,
        'src/tools.js': wrongWordEntry,
    });
    const expectedWrongWordCount = toolsEntry.evidence.filter((line) => {
        const mm = line.match(/^src\/tools\.js:(\d+)\s/u);
        return mm && !(toolsLines[Number(mm[1]) - 1] ?? '').includes('agent-teams');
    }).length;
    assert.ok(expectedWrongWordCount >= 1, '★ 反证前提：tools.js 至少有 1 条证据行只写了不含 agent-teams 的登记词');
    assert.equal(wrongWordProblems.length, expectedWrongWordCount,
        `★ 登记词换成 agent-teams 后，每条原文不含该词的证据都要报错（预期 ${expectedWrongWordCount}，实际：${JSON.stringify(wrongWordProblems)}）`);
    assert.ok(wrongWordProblems.every((one) => one.includes('src/tools.js') && one.includes('证据行原文不含任何登记豁免词')),
        `★ 词换错的问题必须全部点名 tools.js 证据行原文不含登记豁免词（实际：${JSON.stringify(wrongWordProblems)}）`);

    // 反证 ③（原文改写）：登记表不动，把真实源码副本里第一条证据所在行改成不含豁免词的普通注释 ⇒ 默认登记表校验必须红。
    const mutatedLines = [...toolsLines];
    mutatedLines[firstNo - 1] = '// 变异：这一行已被改写，不再提及任何登记豁免词';
    const mutatedSources = new Map(sourcesByName);
    mutatedSources.set('tools.js', mutatedLines.join('\n'));
    const rewrittenProblems = validateEcosystemExemptions(mutatedSources);
    assert.equal(rewrittenProblems.length, 1,
        `★ 原文不再含登记词后必须且只该报 1 条问题（实际：${JSON.stringify(rewrittenProblems)}）`);
    assert.ok(rewrittenProblems[0].includes('src/tools.js') && rewrittenProblems[0].includes('证据行原文不含任何登记豁免词'),
        `★ 原文改写后的问题必须点名 tools.js 证据行（实际：${rewrittenProblems[0]}）`);
    console.log(
        `  ✔ t8/F1 反证读数：正例问题 ${validateEcosystemExemptions(sourcesByName).length} 条；`
        + `行号漂移（${firstNo}→${cleanLineNo}）${driftProblems.length} 条；`
        + `词换错（tools.js→只认 agent-teams）${wrongWordProblems.length}/${expectedWrongWordCount} 条；`
        + `原文改写后 ${rewrittenProblems.length} 条`,
    );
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
