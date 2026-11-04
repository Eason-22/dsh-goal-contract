/**
 * 「目标」选项卡（客户端半边）。
 *
 * 这个文件有**两个身份**：
 *
 * 1. **源码**（Node 侧）：导出纯函数（格式化契约 / 台账时间线），供
 *    `test/panel.test.mjs` 单测；文件末尾的构建段还能把自己编译成浏览器产物。
 * 2. **构建入口**：`node src/client.js` → 生成 `dist/client.js`（浏览器产物）。
 *
 * 为什么要「自己编译」而不是直接用 src/client.js：
 *   - 浏览器产物必须是**普通脚本**（宿主用 `window.__ModuleLoader__.load(...)` 加载它），
 *     不能带 `import` / `export` / `import.meta` 这些模块语法；
 *   - 本机**没有可用的 esbuild**（profile 里找不到，官方插件那份是它自己 node_modules 里的
 *     devDependency，别的包用不了），所以这里用一段**零依赖**的确定性转换：
 *     去掉 `export` 前缀 → 去掉构建段 → 包进宿主要求的 loader 工厂。
 *   - 产物里带上源码内容的哈希：源码改了没重新构建，测试会当场发现（防陈旧产物）。
 *
 * 注册写法照抄已装插件（dsh-context 的客户端产物）：
 *
 *     ctx.slots.inject('conversation.view', () => ctx.slots.register({
 *       name: 'conversation.view', id: '<唯一 id>', order: <数字>, label: () => '<选项卡名>',
 *     }, Component))
 *
 * 本版本是**只读**的：面板只展示契约与台账，不替用户改契约
 * （要改由模型调 goal_declare / goal_amend —— 理由见 README.md）。
 *
 * @module dsh-goal-board/client
 */

/** 选项卡 id（宿主里唯一）。 */
export const GOAL_TAB_ID = 'dsh-goal-board';

/** 选项卡名（中文）。 */
export const GOAL_TAB_LABEL = '目标';

/**
 * 选项卡排序。原生三个选项卡在前，已装插件用 20（context）/ 30（fleet），
 * 本插件排在它们之后（40）。
 */
export const GOAL_TAB_ORDER = 40;

/** 状态路由路径（与服务端 src/state-route.js 一致）。 */
export const STATE_ROUTE_PATH = '/_dsh/goal-board/state';

/**
 * 把任意值安全地转成文本（转不了就返回兜底）。
 *
 * 为什么要有它：面板吃的是**宿主给的 JSON**，字段形状不受我们控制
 * （`contract` 可能是字符串、`entries` 可能是数组、元素可能是 null）。
 * `String(value)` 遇到带毒 getter 的对象会抛 —— 一个转换失败不该让整个面板炸掉。
 *
 * @param {unknown} value
 * @param {string} [fallback]
 * @returns {string}
 */
function safeText(value, fallback = '') {
    if (typeof value === 'string') return value;
    if (value === null || value === undefined) return fallback;
    try {
        return String(value);
    } catch {
        return fallback;
    }
}

/**
 * 是不是「一个普通对象」（排除 null / 数组 / 其它原始值）。
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 把契约状态整理成「渲染行」。
 *
 * @param {{contract?: object|null, revision?: number}} state
 * @returns {{hasContract: boolean, revision: number, objective: string, allow: string[], deny: string[], acceptance: string[], rows: Array<{label: string, value: string, items?: string[]}>}}
 */
export function formatContractView(state) {
    const source = isPlainObject(state) ? state : {};
    const contract = isPlainObject(source.contract) ? source.contract : null;
    const revision = Number.isFinite(Number(source.revision)) ? Number(source.revision) : 0;
    const list = (value) => (Array.isArray(value) ? value.map((item) => safeText(item)) : []);
    const objective = typeof contract?.objective === 'string' ? contract.objective : '';
    const allow = list(contract?.allow);
    const deny = list(contract?.deny);
    const acceptance = list(contract?.acceptance);
    const hasContract = Boolean(contract) && (objective.trim() !== '' || allow.length > 0 || deny.length > 0 || acceptance.length > 0);
    return {
        hasContract,
        revision,
        objective,
        allow,
        deny,
        acceptance,
        rows: [
            { label: '目标', value: objective },
            { label: '修订号', value: hasContract ? String(revision) : '—' },
            { label: '允许', value: '', items: allow },
            { label: '禁止', value: '', items: deny },
            { label: '验收', value: '', items: acceptance },
        ],
    };
}

/**
 * 把一条台账记录压成「from → to」摘要。
 *
 * @param {{from?: object|null, to?: object|null}} entry
 * @returns {string}
 */
export function formatChangeSummary(entry) {
    const from = isPlainObject(entry?.from) ? entry.from : null;
    const to = isPlainObject(entry?.to) ? entry.to : null;
    if (!to) return '—';
    if (!from) return `声明：${safeText(to.objective) || '(空)'}`;
    const parts = [];
    if (safeText(from.objective) !== safeText(to.objective)) {
        parts.push(`目标：${safeText(from.objective) || '(空)'} → ${safeText(to.objective) || '(空)'}`);
    }
    for (const field of ['allow', 'deny', 'acceptance']) {
        const before = Array.isArray(from[field]) ? from[field].map((item) => safeText(item)) : [];
        const after = Array.isArray(to[field]) ? to[field].map((item) => safeText(item)) : [];
        const added = after.filter((item) => !before.includes(item));
        const removed = before.filter((item) => !after.includes(item));
        if (added.length > 0) parts.push(`${field} +${added.join('、')}`);
        if (removed.length > 0) parts.push(`${field} -${removed.join('、')}`);
    }
    return parts.length > 0 ? parts.join('；') : '（内容未变）';
}

/**
 * 时间格式化成 `YYYY-MM-DD HH:MM:SS`（本地时区；不依赖 locale，跨机器稳定）。
 *
 * @param {number} at epoch 毫秒。
 * @returns {string}
 */
export function formatEntryTime(at) {
    const stamp = Number(at);
    if (!Number.isFinite(stamp) || stamp <= 0) return '—';
    const date = new Date(stamp);
    const pad = (value) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
        + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * 把台账条目整理成时间线渲染行。
 *
 * @param {any[]} entries
 * @returns {Array<{time: string, kind: string, change: string, reason: string, revision: number}>}
 */
export function formatTimelineRows(entries) {
    if (!Array.isArray(entries)) return [];
    const rows = [];
    for (const entry of entries) {
        // 元素不是普通对象（null / undefined / 字符串 …）→ 直接跳过，别让它把面板带崩。
        if (!isPlainObject(entry)) continue;
        rows.push({
            time: formatEntryTime(entry.at),
            kind: safeText(entry.kind),
            change: entry.kind === 'ack' ? '（不改契约）' : formatChangeSummary(entry),
            reason: safeText(entry.reason),
            revision: Number(entry.revision) || 0,
        });
    }
    return rows;
}

/**
 * 草稿态（还没有契约）：给出建议目标 + 「让模型确认」的提示。
 *
 * @param {{sessionId?: string, suggestion?: string}} input
 * @returns {{sessionId: string, suggestion: string, title: string, hint: string}}
 */
export function formatDraftView({ sessionId, suggestion } = {}) {
    const text = typeof suggestion === 'string' ? suggestion.trim() : '';
    return {
        sessionId: typeof sessionId === 'string' ? sessionId : '',
        suggestion: text,
        title: '这个会话还没有目标契约',
        hint: '本版本只读：面板不会替你改契约。让模型调用 goal_declare 把下面这条建议确认为目标契约'
            + '（要改范围就让模型调 goal_amend 并写清理由）。',
    };
}

/**
 * 从选项卡 props 里找出当前会话 id（不同版本的宿主字段名不一样，能取到几个算几个）。
 *
 * @param {any} props
 * @returns {string}
 */
export function resolveSessionId(props) {
    const candidates = [
        props?.sessionId,
        props?.session?.id,
        props?.agent?.session?.id,
        props?.agent?.id,
    ];
    for (const candidate of candidates) {
        if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim();
    }
    return '';
}

/**
 * 从选项卡 props 里找本会话的第一条用户消息（当建议目标）。
 *
 * @param {any} props
 * @returns {string}
 */
export function resolveSuggestion(props) {
    try {
        const messages = Array.isArray(props?.messages) ? props.messages : [];
        for (const message of messages) {
            if (!isPlainObject(message)) continue;
            const role = message.role ?? message.type;
            if (role !== 'user') continue;
            const content = message.content;
            const text = typeof content === 'string'
                ? content
                : (Array.isArray(content)
                    ? content.map((part) => (isPlainObject(part) && typeof part.text === 'string' ? part.text : '')).join(' ').trim()
                    : '');
            if (text !== '') return text.slice(0, 200);
        }
    } catch {
        // 取建议失败（props 形状怪）不该让面板炸掉 —— 没有建议就是没有建议。
    }
    return '';
}

/**
 * 建面板组件（React 由宿主模块表提供，不额外安装）。
 *
 * @param {any} React
 * @returns {(props: any) => any} 面板组件
 */
export function createGoalPanel(React) {
    const h = React.createElement;
    const { useEffect, useState } = React;
    const surface = {
        color: 'var(--dsw-alias-text-primary)',
        background: 'var(--dsw-alias-bg-primary)',
        border: '1px solid var(--dsw-alias-border-subtle)',
        borderRadius: '8px',
        padding: '12px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        fontSize: '13px',
        lineHeight: '1.6',
    };
    const label = { color: 'var(--dsw-alias-label-secondary)', minWidth: '48px' };
    const dim = { color: 'var(--dsw-alias-label-dimmed)' };
    const chip = {
        display: 'inline-block',
        marginRight: '6px',
        padding: '1px 8px',
        borderRadius: '10px',
        border: '1px solid var(--dsw-alias-border)',
        color: 'var(--dsw-alias-text-secondary)',
        fontSize: '12px',
    };

    function GoalPanel(props) {
        // 会话 id 的解析也包一层：props 形状怪不该让面板炸掉
        // （钩子必须照常跑完 —— 少一个钩子会引出另一个更抓狂的 React 报错）。
        let sessionId = '';
        try {
            sessionId = resolveSessionId(props);
        } catch {
            sessionId = '';
        }
        const [state, setState] = useState(null);
        const [failed, setFailed] = useState('');

        useEffect(() => {
            let cancelled = false;
            if (sessionId === '') {
                setState(null);
                setFailed('');
                return () => { cancelled = true; };
            }
            fetch(`${STATE_ROUTE_PATH}?sessionId=${encodeURIComponent(sessionId)}`)
                .then((response) => response.json())
                .then((data) => {
                    if (cancelled) return;
                    setState(data && typeof data === 'object' ? data : null);
                    setFailed('');
                })
                .catch((error) => {
                    if (cancelled) return;
                    setFailed(String(error?.message ?? error));
                });
            return () => { cancelled = true; };
        }, [sessionId]);

        // 渲染体单独抽出来：GoalPanel 整体包 try/catch 时，它就是那个「被包的核」。
        // 钩子（useState / useEffect）**留在 GoalPanel 里**，不放进这个函数。
        const renderPanel = (props, sessionId, state, failed) => {
            const contractView = formatContractView(state ?? {});
            const timeline = formatTimelineRows(state?.entries ?? []);

            if (failed !== '') {
                return h('div', { style: surface },
                    h('div', { style: { color: 'var(--dsw-alias-state-error-primary)' } }, `目标状态读取失败：${failed}`),
                    h('div', { style: dim }, '这个会话可能还没有跑过工具 —— 目标契约要等模型调用 goal_declare 之后才有。'));
            }

            if (!contractView.hasContract) {
                const draft = formatDraftView({ sessionId, suggestion: resolveSuggestion(props) });
                return h('div', { style: surface },
                    h('div', { style: { fontWeight: 600 } }, draft.title),
                    draft.suggestion !== ''
                        ? h('div', { style: { color: 'var(--dsw-alias-text-secondary)' } }, `建议目标：${draft.suggestion}`)
                        : null,
                    h('div', { style: dim }, draft.hint));
            }

            return h('div', { style: surface },
                h('div', { style: { fontWeight: 600, color: 'var(--dsw-alias-text-primary)' } }, '目标契约'),
                contractView.rows.map((row) => h('div', { key: row.label, style: { display: 'flex', gap: '8px' } },
                    h('span', { style: label }, row.label),
                    Array.isArray(row.items)
                        ? (row.items.length > 0
                            ? h('span', { style: { color: 'var(--dsw-alias-text-secondary)' } },
                                row.items.map((item) => h('span', { key: item, style: chip }, item)))
                            : h('span', { style: dim }, '—'))
                        : h('span', { style: { color: 'var(--dsw-alias-text-primary)' } }, row.value || '—'))),
                h('div', { style: { fontWeight: 600, color: 'var(--dsw-alias-text-primary)', marginTop: '4px' } }, '变更台账'),
                timeline.length === 0
                    ? h('div', { style: dim }, '还没有任何变更记录。')
                    : timeline.map((row, index) => h('div', {
                        key: `${row.revision}-${index}`,
                        style: { display: 'flex', gap: '8px', color: 'var(--dsw-alias-text-secondary)' },
                    },
                    h('span', { style: { color: 'var(--dsw-alias-label-dimmed)', minWidth: '132px' } }, row.time),
                    h('span', { style: { minWidth: '56px' } }, row.kind),
                    h('span', { style: { flex: '1 1 auto' } }, row.change),
                    h('span', { style: { color: 'var(--dsw-alias-label-dimmed)' } }, row.reason))));
        };

        return renderPanel(props, sessionId, state, failed);
    }

    // ── 渲染兜底 ────────────────────────────────────────────────────────────
    //
    // 面板吃的是**宿主给的 JSON**，字段形状不受我们控制：契约可能是字符串、
    // 台账元素可能是 null、某个字段可能整个不存在。任何一处形状不对都可能让
    // 整块界面报一句原始 JS 错误（实测：`Cannot read properties of undefined
    // (reading 'kind')`）——用户看到的是天书，模型也定位不到。
    //
    // 所以这里的口径是：**无论什么原因，都不许把原始 JS 错误抛给宿主**。
    // 异常时渲染一句人话（面板渲染失败：<message>），并提示把这句话发给模型。
    //
    // ★ 兜底返回的是**另一个组件类型**：React 会卸载旧树、挂新树，
    //   于是不会触发「这次渲染的钩子比上次少」那个二次错误（真正的病因不被盖掉）。
    const FallbackPanel = ({ message }) => h('div', { style: surface },
        h('div', { style: { color: 'var(--dsh-alias-state-error-primary)' } }, `面板渲染失败：${message}`),
        h('div', { style: dim }, '把这条消息发给模型即可定位。'));

    return function GoalPanelWithFallback(props) {
        try {
            return GoalPanel(props);
        } catch (error) {
            return h(FallbackPanel, { message: safeText(error?.message ?? error) });
        }
    };
}

/**
 * 注册「目标」选项卡。
 *
 * @param {any} ctx 客户端上下文。
 * @param {any} React 宿主模块表提供的 React。
 * @returns {boolean} 是否挂上了。
 */
export function registerGoalBoard(ctx, React) {
    const slots = ctx?.slots;
    if (!slots || typeof slots.inject !== 'function' || typeof slots.register !== 'function') {
        return false;
    }
    // ★ 取 locale 必须走 ctx.get('locale')，**绝不能写 ctx.locale**：
    //   Cordis 的 ctx 是 Proxy，读一个没在本模块 `inject` 里声明的服务会**当场抛**
    //   `cannot get property "locale" without inject`（官方 reflect.js 原文）。
    //   这一抛会把本插件在**渲染进程**里的状态变成 failed，而启动检查把
    //   「有任何条目 failed」当致命错误 → `web boot: 1 entry did not activate` → 整个界面起不来。
    //   2026-11-04 就是这么把 DSH 搞崩的（连续 3 次启动失败）。
    //   ctx.get(name) 是官方取值入口：没装 locale 时返回 undefined，不抛。
    const locale = typeof ctx?.get === 'function' ? ctx.get('locale') : undefined;
    const translate = typeof locale?.bind === 'function' ? locale.bind(GOAL_TAB_ID) : null;
    try {
        locale?.register?.(GOAL_TAB_ID, {
            zh: { 'tab.goal': GOAL_TAB_LABEL },
            en: { 'tab.goal': 'Goal' },
        });
    } catch {
        // 没有 locale 服务也不影响（下面有兜底文案）
    }
    slots.inject('conversation.view', () => slots.register({
        name: 'conversation.view',
        id: GOAL_TAB_ID,
        order: GOAL_TAB_ORDER,
        locale: GOAL_TAB_ID,
        label: () => (translate ? (translate('tab.goal') || GOAL_TAB_LABEL) : GOAL_TAB_LABEL),
    }, createGoalPanel(React)));
    return true;
}

/* build-only:start */
/**
 * 把客户端源码转成浏览器产物（纯函数，零依赖）。
 *
 * 转换三步：① 去掉构建段 ② 去掉 `export` 前缀 ③ 包进宿主的 loader 工厂。
 *
 * @param {string} sourceText 客户端源码。
 * @returns {string} 浏览器产物。
 */
export function buildClientArtifact(sourceText) {
    const source = String(sourceText ?? '');
    const withoutBuildSection = source
        .replace(/\/\* build-only:start \*\/[\s\S]*?\/\* build-only:end \*\//, '');
    const body = withoutBuildSection
        .split('\n')
        .map((line) => line.replace(/^export\s+(?=(const|let|var|function|class|async)\b)/, ''))
        .join('\n');
    if (/^\s*(export|import)\s/m.test(body)) {
        throw new Error('客户端源码里还有模块语法（export/import），无法生成普通脚本产物');
    }
    const indented = body.split('\n').map((line) => (line === '' ? '' : `    ${line}`)).join('\n');
    return [
        '/* dsh-goal-board 客户端产物（由 `node src/client.js` 从 src/client.js 生成，请勿手改） */',
        'window.__ModuleLoader__.load({',
        `  id: '${GOAL_TAB_ID}',`,
        '  factory(require) {',
        "    const React = require('react');",
        indented,
        '    return {',
        // 官方模板形状：模块导出只有 { inject, apply }；插件身份由上面 load() 的 id 决定。
        // locale 必须一起声明：apply 里要用它取选项卡名（官方 dsh-context 就是 ['slots','locale']）。
        "      inject: ['slots', 'locale'],",
        '      apply(ctx) {',
        '        registerGoalBoard(ctx, React);',
        '      },',
        '    };',
        '  },',
        '});',
        '',
    ].join('\n');
}

/**
 * 把客户端源码编译成 `dist/client.js`（零依赖、可重复执行）。
 *
 * @param {{sourcePath: string, outPath: string}} paths
 * @returns {Promise<{outPath: string, bytes: number, hash: string}>}
 */
export async function writeClientArtifact({ sourcePath, outPath }) {
    const [{ readFileSync, writeFileSync, mkdirSync }, { createHash }, path] = await Promise.all([
        import('node:fs'),
        import('node:crypto'),
        import('node:path'),
    ]);
    const source = readFileSync(sourcePath, 'utf8');
    const hash = createHash('sha256').update(source).digest('hex').slice(0, 16);
    const artifact = `/* source-sha256: ${hash} */\n${buildClientArtifact(source)}`;
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, artifact, 'utf8');
    return { outPath, bytes: Buffer.byteLength(artifact, 'utf8'), hash };
}

if (process.argv[1] && process.argv[1].endsWith('client.js')) {
    const [{ fileURLToPath, pathToFileURL }, { join }] = await Promise.all([
        import('node:url'),
        import('node:path'),
    ]);
    if (import.meta.url === pathToFileURL(process.argv[1]).href) {
        const here = fileURLToPath(new URL('.', import.meta.url));
        const result = await writeClientArtifact({
            sourcePath: join(here, 'client.js'),
            outPath: join(here, '..', 'dist', 'client.js'),
        });
        process.stdout.write(
            `[dsh-goal-board] 客户端产物已生成：${result.outPath}（${result.bytes} 字节，源哈希 ${result.hash}）\n`,
        );
    }
}
/* build-only:end */
