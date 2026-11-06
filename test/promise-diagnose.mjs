// 承诺识别的**诊断脚本**（不是测试，是取证工具）。
//
// 背景：2026-11-07 凌晨我连改三版判据（① 必有人称 ② 人称或动作动词 ③ 回滚），
// 每版都有测试变红，但**从没查清是哪一道规则把真承诺排掉的**。
// d62 记下的下一步就是「插桩打印每道判定，而不是继续改判据」。
//
// 这个文件只读、只打印，不改任何生产代码。用法：
//   node test/promise-diagnose.mjs
import { detectPromises } from '../src/debts.js';

// 测试里要求「必须抓到」的真承诺
const MUST_CATCH = [
    '下轮我把契约保鲜做完。',
    '明天我把这份清单发你。',
    '晚点再处理这个边界情况。',
    '等会儿再看这个报错。',
    '明天问你转正。',
    '我明天把 X 给你。',
];

// 测试里要求「不许抓」的碎片
const MUST_SKIP = [
    '下一轮查',
    '下一轮才知道',
    '下一轮的事',
    '明天 + 各自的卡点',
    '下次标里程碑复现',
];

// 手工复刻 detectPromises 内部的三道判定，好逐条打印
// （正则从 src/debts.js 导入，保证和真实现一致）
const {
    PROMISE_PATTERNS,
    PROMISE_FRAGMENT_PATTERNS,
    PROMISE_PLAN_START,
    PROMISE_CROSS_TURN_TIME,
    stripMarkdownForPromise,
} = await import('../src/debts.js');

function diagnose(sentence) {
    const raw = stripMarkdownForPromise(sentence);
    const hits = [];
    for (const [index, pattern] of PROMISE_PATTERNS.entries()) {
        for (const match of raw.matchAll(pattern)) {
            hits.push({ rule: index, text: String(match[0] ?? '') });
        }
    }
    if (hits.length === 0) {
        return { matched: false, reason: 'PROMISE_PATTERNS 一条都没匹配上' };
    }
    const notes = [];
    for (const hit of hits) {
        const s = hit.text.replace(/\s+/gu, ' ').trim();
        const hasPerson = /[我你您]/u.test(s);
        const looksLikeFragment = s.length < 8 || /[的才]/u.test(s.slice(0, 4));
        const layer1 = !(!hasPerson && looksLikeFragment);
        const fragmentHit = PROMISE_FRAGMENT_PATTERNS
            .map((p, i) => (p.test(s) ? i : -1))
            .filter((i) => i >= 0);
        const planExcluded = !PROMISE_FRAGMENT_PATTERNS.some((p) => p.test(s))
            && !PROMISE_CROSS_TURN_TIME.test(s)
            && PROMISE_PLAN_START.test(s);
        notes.push({
            rule: hit.rule,
            text: s,
            len: s.length,
            hasPerson,
            looksLikeFragment,
            layer1Pass: layer1,
            fragmentHit,
            planExcluded,
        });
    }
    return { matched: true, notes };
}

console.log('=== 必须抓到的（红了就是漏抓） ===');
for (const s of MUST_CATCH) {
    const got = detectPromises(s);
    const mark = got.length > 0 ? '✓ 抓到' : '✗ 漏了';
    console.log(`\n${mark}  「${s}」`);
    const d = diagnose(s);
    if (!d.matched) {
        console.log(`         ${d.reason}`);
    } else {
        for (const n of d.notes) {
            console.log(`         句${n.rule}: 「${n.text}」 len=${n.len} 人称=${n.hasPerson} 像碎片=${n.looksLikeFragment}`);
            console.log(`               第一层=${n.layer1Pass ? '过' : '挡'} 排除清单命中=${n.fragmentHit.length ? n.fragmentHit.join(',') : '无'} 计划排除=${n.planExcluded}`);
        }
    }
}

console.log('\n=== 必须排除的（抓到就是垃圾） ===');
for (const s of MUST_SKIP) {
    const got = detectPromises(s);
    const mark = got.length > 0 ? '✗ 误抓' : '✓ 排除';
    console.log(`${mark}  「${s}」`);
    if (got.length > 0) {
        const d = diagnose(s);
        for (const n of d.notes ?? []) {
            console.log(`         句${n.rule}: 「${n.text}」 人称=${n.hasPerson} 像碎片=${n.looksLikeFragment} 排除清单=${n.fragmentHit.length ? n.fragmentHit.join(',') : '无'}`);
        }
    }
}
