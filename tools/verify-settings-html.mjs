// 设置页与 HTML 设计稿一致的机器可验证据（目标第 15 条的 goal_accept 用）。
//
// 为什么单独写脚本、而不是在 evidence 里塞一段 node -e：
//   ① goal_accept 的 evidence 命令不许出现 ; | & > < 这些 shell 元字符，node -e 里必然有分号；
//   ② 目标契约要求「核对命令可重跑」，脚本本身就是那条命令，谁都能再跑一次。
//
// 准绳 = docs/settings-redesign-full.html 的 A 方案那一段（第 222–325 行，id="a"「纵向堆叠」）。
//   ★ 该 html 里画了四个方案（D 三栏 / A 纵向堆叠 / B 两栏+通栏 / C 左侧目录），
//     内容一样只是排布不同。用户选的是 A，所以只有 A 段算数 —— 其余三段不参与比对。
//
// 用法：node plugins/dsh-goal-contract/tools/verify-settings-html.mjs <a|b|c>
//   退出码 0 = 该项通过；非 0 = 不通过（并把不符合的逐条打印出来）。

import fs from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const root = path.join(here, '..');
const clientPath = path.join(root, 'src', 'client.js');
const diffPath = path.join(root, 'docs', 'settings-ui-diff.md');
const htmlPath = path.join(root, 'docs', 'settings-redesign-full.html');

function readClient() {
    return fs.readFileSync(clientPath, 'utf8');
}

/** 设计稿 A 方案里**没有**、代码里也必须没有的标识（都是当初多出来后被删掉的）。 */
const MUST_BE_GONE = [
    'critic-mode-explain',
    'critic-mode-label',
    'critic-toggle',
    'critic-mode-note',
    'critic-catalog-notice',
    'stuck-action-help',
    'stuck-hard-card',
    'safety-gate-card',
];

/** 设计稿 A 方案里**有**、代码里必须也在的文案（逐字取自 html 第 222–325 行）。 */
const MUST_EXIST = [
    // 二审卡
    '只记录、不拦截',
    '对账、验收、越界检查',
    '给漂移软信号做一次模型复核',
    '怎么审',
    '只用代码核对',
    '一个模型都不调',
    '加上大模型复核',
    '更准，但',
    '还会产生模型调用费用',
    '主模型',
    '兜底模型',
    '主模型不可用时顶上',
    '轮数',
    '保存',
    // 抽取模型卡
    '独立功能',
    '识别对话中的承诺、尾巴等信息',
    '轮次控制里判断',
    '来源',
    'DSH 已配置模型',
    '自定义服务商',
    '建议配置为小模型以节省成本',
    '模型要求：',
    '能稳定输出规定 JSON',
    // 轮次控制卡
    '软提示',
    '只加一句提醒，不阻止任何动作',
    '用户驳回几次后提醒',
    '由抽取模型判断，不靠关键词',
    '只是提示，不拦任何动作',
    '强制打断',
    '命中后这一轮直接停下',
    '工具连续失败',
    '同一个工具原地报错',
    '循环检测',
    '来回摆动',
    '文本重复',
    '输出按固定周期',
];

const checks = {
    // html 里没有的元素 → 代码里 grep 命中必须为 0
    a() {
        const src = readClient();
        const still = MUST_BE_GONE.filter((k) => src.includes(k));
        if (still.length > 0) {
            console.error('[html-a] 这些设计稿里没有的东西还在代码里：', still.join(', '));
            return 1;
        }
        console.log(`[html-a] PASS：${MUST_BE_GONE.length} 个设计稿没有的标识，代码里全为 0 命中`);
        return 0;
    },
    // html 里有的文案 → 代码里必须逐条存在
    b() {
        const src = readClient();
        const missing = MUST_EXIST.filter((k) => !src.includes(k));
        if (missing.length > 0) {
            console.error('[html-b] 这些设计稿里有的文案，代码里缺：', missing.join(' / '));
            return 1;
        }
        console.log(`[html-b] PASS：${MUST_EXIST.length} 条设计稿文案，代码里逐条命中`);
        return 0;
    },
    // 核对命令与真实输出必须归档、且准绳写清是 A 方案那一段
    c() {
        if (!fs.existsSync(diffPath)) {
            console.error('[html-c] docs/settings-ui-diff.md 不存在');
            return 1;
        }
        const doc = fs.readFileSync(diffPath, 'utf8');
        const need = [
            '以 HTML 为准的逐条核对',
            '第 222–325 行',
            '纵向堆叠',
            'verify-settings-html.mjs',
        ];
        const missing = need.filter((k) => !doc.includes(k));
        if (missing.length > 0) {
            console.error('[html-c] 文档缺这些内容：', missing.join(' / '));
            return 1;
        }
        if (!fs.existsSync(htmlPath)) {
            console.error('[html-c] 准绳文件 .work/settings-redesign-full.html 不存在');
            return 1;
        }
        console.log('[html-c] PASS：第 4 节在、准绳范围写清、可重跑命令已归档');
        return 0;
    },
};

const which = String(process.argv[2] ?? '').trim();
const fn = checks[which];
if (typeof fn !== 'function') {
    console.error(`用法：node verify-settings-html.mjs <${Object.keys(checks).join('|')}>`);
    process.exit(2);
}
process.exit(fn());
