// UI 改造的机器可验证据（goal_accept 用）。
// 用法：node plugins/dsh-goal-contract/.work/verify-ui.mjs <里程碑 id>
// 退出码 0 = 该条改动确实在位；非 0 = 不在位。
import fs from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const src = fs.readFileSync(path.join(here, '..', 'src', 'client.js'), 'utf8');
const critic = fs.readFileSync(path.join(here, '..', 'src', 'critic.js'), 'utf8');

const checks = {
    // 旧 UI 的台账卡片 / 契约详情子页签都不再渲染，只留新界面
    'ui-3': [
        ['不再渲染旧台账卡片', () => !src.includes("h('h2', { style: cardTitleStyle }, '变更台账')")],
        ['GOAL_SUB_TABS 里不再有子页签条目', () => {
            const m = src.match(/GOAL_SUB_TABS = Object\.freeze\(\[([\s\S]*?)\]\);/);
            return m !== null && !m[1].includes('label:');
        }],
        ['新台账标题在位', () => src.includes('目标和里程碑变更台账')],
    ],
    // 二审：说明文字在位（思考强度下拉本就存在，由测试钉住）
    'ui-4': [
        // 2026-11-27 修正：critic-mode-explain（顶部两段审法说明）已按 B2 决定删除
        // （设计稿没有它）。原来这里断言「必须存在」，于是必然 FAIL——那是检查器过期，
        // 不是界面缺东西。现在反过来断言「必须已删除」，与 docs/settings-ui-diff.md 第 3 节一致。
        ['顶部两段审法说明已按设计稿删除', () => !src.includes('critic-mode-explain')],
        ['说清「一个模型都不调」', () => src.includes('一个模型都不调')],
    ],
    // 抽取模型：用户原文文案 + 默认值跟随二审主模型
    'ui-5': [
        ['说明文字是用户原文', () => src.includes('抽取模型：识别对话中的承诺、尾巴等信息')],
        ['建议改小模型省钱', () => src.includes('建议配置为小模型以节省成本')],
        ['模型要求写清', () => src.includes('模型要求：')],
        ['默认值跟随主模型（critic 回落 source.provider/model）', () => {
            const m = critic.match(/resolveRouteExtractConfig[\s\S]{0,1200}/);
            return m !== null && m[0].includes('source') && m[0].includes('provider');
        }],
    ],
    // 同步按钮三态 + 读取中
    'ui-6': [
        ['未创建目标', () => src.includes('未创建目标')],
        ['已创建目标，点此开启同步', () => src.includes('已创建目标，点此开启同步')],
        ['读取中态存在', () => src.includes("'loading'") && src.includes('读取中')],
        ['no-goal 态存在', () => src.includes("'no-goal'")],
    ],
};

const id = process.argv[2];
const list = checks[id];
if (!list) {
    console.error(`未知的里程碑 id: ${id}（可用：${Object.keys(checks).join(' / ')}）`);
    process.exit(2);
}

let bad = 0;
for (const [label, fn] of list) {
    const ok = fn() === true;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
    if (!ok) bad += 1;
}
process.exit(bad === 0 ? 0 : 1);
