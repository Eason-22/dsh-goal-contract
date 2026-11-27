/**
 * 「强制打断」第三个检测器：**文本重复**（2026-11-26 交接文档 2.3 第 3、4 条）。
 *
 * ★ 这一份验两件事：
 *   ① **判据本身**（纯函数 `detectTextRepeat`，在 src/interrupt.js）——
 *      两种命中（整体重复 N 次 / 相邻两段换说法）+ 一组**防误报**对照组。
 *   ② **接线**（src/index.js 的 `session/event` 监听器）——
 *      造一条 `assistant/message` 事件 → 命中时 `agent.cancel` 真被调一次，
 *      参数必须是 `{ kind: 'user' }` + `{ keepInbox: true }`（keepInbox 少了会丢用户排队中的消息）。
 *
 * ★ 判据口径（钉死在这里，测试逐条守）：
 *   · **整体重复**：同一段（连续 1..12 行）出现 `max` 次（默认 6）。
 *   · **换说法反复搜**：相邻两段高度相似（Jaccard ≥ 0.75 **或** 新意比例 ≤ 0.3）——
 *     交接文档写明「**连续两次**就算」，这条线**不受 max 约束**。
 *   · **防误报闸**（第 3 条，最重要）：重复单元必须 ≥2 个不同字符、≥30% 实义字符 ——
 *     否则 markdown 表格线 `------` 会天天误报。
 *   · **两个口径必须分开**：「一模一样」归「整体重复」（有 max 阈值），
 *     「换说法」归相似度判定（两次就够）—— 混在一起会让「重复 5 次（阈值 6）」被误判成命中。
 *
 * ★ 绝不抛错：畸形输入（null / 空串 / 数字）一律返回 null。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply } from '../src/index.js';
import { DEFAULT_TEXT_REPEAT_MAX, detectTextRepeat } from '../src/interrupt.js';

/** 一段「有意义的」重复单元（≥2 个不同字符、≥30% 实义字符）。 */
const UNIT = '我已经把这一轮的结论写进报告，请不要再重复同样的调查与取证过程。';

/**
 * 造一个能挂 handler 的假 ctx（和 interrupt-wiring.test.mjs 同一套写法）。
 *
 * @param {string} stateDir 插件状态目录（临时目录）。
 * @param {object} config 追加的插件配置。
 * @param {object|null} agents 假 agents 服务（null = 宿主没有这个服务）。
 * @returns {{ handlers: Map<string, Function>, logs: object[] }} 收集到的 handler 与日志。
 */
function makeHarness(stateDir, config = {}, agents = null) {
    const handlers = new Map();
    const logs = [];
    apply({
        logger: {
            info: (...args) => logs.push(['info', ...args]),
            warn: (...args) => logs.push(['warn', ...args]),
            debug: () => {},
            error: (...args) => logs.push(['error', ...args]),
        },
        provide: () => {},
        get: (serviceName) => (serviceName === 'agents' ? agents : null),
        inject: (_deps, cb) => cb({
            tools: {
                register: () => () => {},
                guard: () => () => {},
            },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    }, { stateDir, ...config });
    return { handlers, logs };
}

/**
 * 造一条 `assistant/message` 事件（宿主形状）。
 *
 * @param {string} text 助手这一条消息的正文。
 * @returns {object} 事件对象。
 */
function assistantMessageEvent(text) {
    return {
        type: 'assistant/message',
        data: {
            message: {
                content: [{ type: 'text', text }],
            },
        },
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// ① 判据：命中
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ 判据 ①：同一段整体重复 6 次（默认阈值）→ 命中', () => {
    const text = Array.from({ length: DEFAULT_TEXT_REPEAT_MAX }, () => UNIT).join('\n\n');
    const verdict = detectTextRepeat(text, {});
    assert.ok(verdict, '必须有判定结果');
    assert.equal(verdict.repeated, true, '重复 6 次必须命中');
    assert.equal(verdict.count, DEFAULT_TEXT_REPEAT_MAX, `重复次数必须报 ${DEFAULT_TEXT_REPEAT_MAX}`);
    assert.ok(String(verdict.reason).includes('重复'), '理由必须写清是「重复」触发的');
});

test('★★★ 判据 ②：相邻两段「换说法」高度相似 → **不命中**（旧口径已废弃，这是反面记录）', () => {
    // ★ 2026-11-27 口径变更后的**反面记录**（原测试断言「必须命中 count=2」，已翻转）。
    //
    //   旧口径②是「按词袋相似度判相邻两段」——src/interrupt.js:484 注释写明它被否掉的理由：
    //     「按词袋相似度算，**根本不懂语义**，正常复述需求、总结一遍再说一遍都能中，误杀最严重」。
    //   新口径只认两个形态：① 同一行紧挨着连续出现 max 次；② 同一行内同一个词紧挨着连续出现 max 次。
    //   「换说法」属于语义相似，不在其中 ⇒ 必须不命中。
    //
    //   保留这条（而非删除）是为了留下「词袋相似度方案被否」的记录：
    //   将来谁想把它加回来，会先看到这里写着为什么不行。
    const previous = '我先去查一下 DSH 的官方文档，看看 session/event 到底带不带文本内容。';
    const next = '我先去查 DSH 官方文档，看 session/event 到底带不带文本内容。';
    assert.notEqual(previous, next, '两段必须**不完全相同**（换说法，不是原样复制）');
    const verdict = detectTextRepeat(`${previous}\n\n${next}`, {});
    assert.ok(verdict, '必须有判定结果（不能返回 null）');
    assert.equal(verdict.repeated, false, '换说法属于语义相似，不在新口径的两个形态里，必须不命中');
});

test('★★★ 判据 ③：多行重复单元（连续 3 行）重复 10 次 → **不命中**（新口径只管同一行/同一词紧挨重复）', () => {
    // ★ 2026-11-27 口径变更后的**反面记录**（原测试断言「必须命中」，已翻转）。
    //
    //   新口径（用户定稿原话）：「只记录一个同一步里面的重复……不连续都不用管」——
    //   两个形态：① 同一行紧挨着连续出现 max 次；② 同一行内同一个词紧挨着出现 max 次。
    //   「3 行一块、整块重复 N 次」不属于这两个形态，**按新口径就该判不命中**。
    //
    //   留这条而不是删掉，是为了让将来想「把整段重复也加回去」的人先看到：
    //   这个方案被明确否过，理由写在 src/interrupt.js:479 的注释里。
    const block = ['第一步：打开仓库根目录。', '第二步：确认 package.json 在位。', '第三步：跑一遍全量测试。'];
    const text = Array.from({ length: DEFAULT_TEXT_REPEAT_MAX }, () => block.join('\n')).join('\n\n');
    const verdict = detectTextRepeat(text, {});
    assert.ok(verdict, '必须有判定结果（不能返回 null）');
    assert.equal(verdict.repeated, false, '整块（多行）重复不属于新口径的两个形态，必须不命中');
});

test('★★★ 判据 ③-对照：同一行紧挨重复 10 次 → **命中**（新口径形态①）', () => {
    // 与上一条成对：证明「不命中」不是因为判据坏了，而是因为它只认紧挨着的同行重复。
    const text = Array.from({ length: DEFAULT_TEXT_REPEAT_MAX }, () => UNIT).join('\n');
    const verdict = detectTextRepeat(text, {});
    assert.ok(verdict && verdict.repeated === true, '同一行紧挨重复必须命中');
    assert.equal(verdict.count, DEFAULT_TEXT_REPEAT_MAX, `连续次数必须报 ${DEFAULT_TEXT_REPEAT_MAX}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// ② 判据：防误报（对照组，**最重要**）
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ 防误报 ①：markdown 表格线 `------` 重复 20 次 → **不命中**', () => {
    //   ★ 这一条守交接文档第 3 条：重复单元 ≥2 个不同字符、≥30% 实义字符。
    //     `------` 只有 1 个不同字符、实义字符占比 0% → 根本不算「重复单元」。
    const text = Array.from({ length: 20 }, () => '------').join('\n');
    const verdict = detectTextRepeat(text, {});
    assert.ok(verdict, '必须有判定结果');
    assert.equal(verdict.repeated, false, '表格线重复 20 次**绝不能**误报（否则会天天打断）');
});

test('★★★ 防误报 ②：表格线重复 20 次（每条之间空一行）→ **不命中**', () => {
    const text = Array.from({ length: 20 }, () => '------').join('\n\n');
    const verdict = detectTextRepeat(text, {});
    assert.equal(verdict.repeated, false, '空行分隔的表格线重复也不能误报');
});

test('★★★ 防误报 ③：正常长文（2000 字、无重复）→ **不命中**', () => {
    const paragraphs = [
        '今天上午我把整个仓库的目录结构重新梳理了一遍，确认每个子模块的职责边界都写进了 README，避免后面接手的人再花半天时间猜这个目录到底是放配置还是放测试。',
        '下午和同事对了一下接口约定，他说前端那边希望把分页参数从 offset 改成游标，因为数据量涨上去以后 offset 越翻越慢，这个我记下来下周改。',
        '晚上顺手把旧电脑里的照片备份到移动硬盘，按年份分文件夹整理完，发现二〇一八年那批里有三百多张重复的，于是写了个小脚本按文件哈希去重。',
        '楼下新开了一家面馆，早上路过的时候排了很长的队，中午再去已经没人了，试了一碗牛肉面，汤头挺浓的，面条稍微软了一点。',
        '这次出差住的那家酒店窗户正对着铁路线，一晚上大概过了十几趟火车，凌晨那班尤其吵，服务员说隔音玻璃要过几天才能装好。',
        '读完了一本讲分布式系统的书，里面关于一致性哈希的章节讲得很清楚，作者用二十个节点的小集群举例，比直接讲生产环境的例子好懂得多。',
        '孩子这学期开始学编程，老师让他们用图形化积木做一个小游戏，课堂上大部分时间都在调角色跳跃的力度参数，反而没怎么碰逻辑部分。',
        '研究了一下老房子的水电改造方案，承重墙不能开槽、原来的铝线要全部换成铜线，最后决定分两期做，先处理厨房和卫生间。',
        '天气预报说这周末有寒潮，最低温度会掉到零下六度，阳台那几盆柑橘得搬进屋里去，不然叶子大概率会被冻伤。',
        '整理书架的时候翻出来一本二十年前的菜谱，纸页已经发黄了，但里面的红烧肉做法和我现在做的味道几乎一样，当年用的也是冰糖炒糖色。',
        '社区公告栏贴了通知，下周二要停水一天，大家建议提前一天把水缸灌满，物业也会在停水前一小时提前拉响广播提醒。',
        '骑车去郊外的那条绿道，沿途有六个补给点，水和修车工具都齐全，回来的时候天快黑了，路上碰到了不少同样下班骑车的人。',
        '试着把旧照片里的十张扫描成电子版，调整了分辨率和色彩之后放大了看，细节比想象中丰富，只是扫描仪的边缘有一点阴影。',
        '这周学做酸菜鱼，鱼片切得厚薄不一导致有的老有的生，下次应该先冻半小时再片，锅里的水开后先烫一下鱼片再下酸菜。',
        '同事离职前把交接文档写得很细，连每周例会的座位安排都标了出来，唯独没写清楚报销单要交给谁，后来是行政提醒才补上。',
        '周末去了趟旧货市场，淘到一只缺了盖子的搪瓷缸，卖家说是七十年代的厂货，洗干净之后摆在书桌上反而比新的顺眼。',
        '燃气公司来查管道，说灶具的软管已经硬化，要换成金属波纹管，师傅当场就换了，前后花了不到四十分钟，还教我怎么自己判断。',
        '把家里的旧路由器换成了新的，信号确实强了不少，但老设备连不上的问题折腾了两个小时，最后是靠重置出厂设置才解决。',
        '孩子期末考试语文考得一般，卷子上扣分最多的是错别字，我把错的那几个字剪下来贴成一张小卡片，让他每天读两遍。',
        '写周报的时候发现自己把上周的模板忘了改，交上去之后组长直接退回来，从那以后我给每份文档都加了日期和作者两行。',
        '阳台上的薄荷长得太猛，剪了一茬还是疯长，最后分了两盆送给邻居，剩下的那盆挪到半阴的地方才安分下来。',
        '去参加一个老同学的婚礼，六年没见的两个人居然能接着聊当年逃课去网吧的事，事实证明只要有共同记忆，陌生感很快就没了。',
        '图书馆新到一批关于城市规划的书，翻到讲窄街改造那一章特别有意思，作者说街道太宽反而会让行人走得更慢。',
        '修自行车的时候发现链条早该换了，骑起来每转一圈都咯噔一声，换完新链条又顺手调了变速器的松紧，骑行顺了不少。',
        '小区里新开了一家洗衣店，自助投币那种，机器比家里那台新不少，不过烘干之后衣服有点缩水，以后厚衣服还是别放进去。',
        '整理抽屉翻出一堆没用的充电线和过期证件，当场扔掉大半，留下的几根按接口类型卷好放进收纳盒，抽屉一下就整齐了。',
        '晚上重看了一遍很早以前看过的那部动画，忽然发现小时候觉得搞笑的桥段，现在看只觉得节奏拖得厉害。',
        '楼下的早餐铺换了新的蒸笼，包子个头比以前大了一倍，排队的人却少了，可能是因为单价也跟着涨了。',
        '给阳台上的月季换了个大一号的花盆，根部培了一层新土，枝条上冒出了两个花苞，估计下个月能开。',
        '整理旧硬盘的时候翻到一份二〇一五年的项目计划，写得很乐观，如今对照着看，猜对了一半，漏掉了一半。',
        '楼下的快递柜换了新系统，扫码取件的时候多了一步人脸识别，老人家说不太习惯，我就顺路帮了两次。',
        '夜里下过一场雨，早上出门时小区地砖还是湿的，空气里有股泥土味，绿化带里的虫叫得特别响。',
        '约了老同学去打球，二十年没碰过篮球，投篮姿势早就变形了，跑了两个半场就喘得不行，不过笑得很开心。',
        '给笔记本换了个固态，之前开机要四十秒，现在十五秒就进桌面，安装的时候顺手把系统里没用的启动项也清了。',
        '周末在家翻出一本记账的旧本子，才发现自己前几年每月固定支出比以为的多了将近六百块，多半是订阅服务忘了退。',
        '楼下的樟树一到秋天就掉叶子，扫帚刚收完一遍，隔两天又是一层，物业说这是正常现象，让大家别太在意。',
    ];
    const text = paragraphs.join('\n\n');
    assert.ok(text.length >= 2000, `这份长文必须够 2000 字（实际 ${text.length}）`);
    const verdict = detectTextRepeat(text, {});
    assert.ok(verdict, '必须有判定结果');
    assert.equal(verdict.repeated, false, '正常长文不该被判成重复（误报一次就打断一次）');
});

test('★★★ 防误报 ④：max=6 时只重复 5 次 → **不命中**（差一次就不该拦）', () => {
    const text = Array.from({ length: 5 }, () => UNIT).join('\n\n');
    const verdict = detectTextRepeat(text, { max: 6 });
    assert.ok(verdict, '必须有判定结果');
    assert.equal(verdict.repeated, false, '重复 5 次 < 阈值 6，不该命中');
});

test('★★★ 防误报 ⑤：max=3 时重复 3 次 → 命中（阈值真的可调）', () => {
    const text = Array.from({ length: 3 }, () => UNIT).join('\n\n');
    const verdict = detectTextRepeat(text, { max: 3 });
    assert.ok(verdict, '必须有判定结果');
    assert.equal(verdict.repeated, true, '阈值调到 3 之后，重复 3 次就该命中');
    assert.equal(verdict.count, 3, '重复次数必须报 3');
});

test('★★★ 防误报 ⑥：enabled=false → 不命中（直接返回 null）', () => {
    const text = Array.from({ length: 10 }, () => UNIT).join('\n\n');
    const verdict = detectTextRepeat(text, { enabled: false, max: 6 });
    assert.equal(verdict, null, '检测器关掉就该返回 null（= 没信息 = 不拦）');
});

test('★★★ 防误报 ⑦：畸形输入（null / 空串 / 纯空白 / 数字 / 数组）→ 返回 null 且**不抛错**', () => {
    for (const bad of [null, undefined, '', '   \n  ', 123, 0, [], {}, true]) {
        let verdict;
        assert.doesNotThrow(() => {
            verdict = detectTextRepeat(bad, {});
        }, `输入 ${JSON.stringify(bad)} 不许抛错`);
        assert.equal(verdict, null, `输入 ${JSON.stringify(bad)} 必须返回 null`);
    }
});

test('★★★ 防误报 ⑧：config 畸形（null / 非对象 / max 非法）→ 走默认阈值，不抛错', () => {
    // ★ 2026-11-27：这里原来写死「默认 6」，而 DEFAULT_TEXT_REPEAT_MAX 早已改成 10，
    //   于是这条测试与常量脱同步、长期红灯。改成引用常量本身，以后改阈值不会再断。
    const text = Array.from({ length: DEFAULT_TEXT_REPEAT_MAX }, () => UNIT).join('\n\n');
    for (const badConfig of [null, undefined, 'x', 42, { max: 0 }, { max: -3 }, { max: 'abc' }]) {
        let verdict;
        assert.doesNotThrow(() => {
            verdict = detectTextRepeat(text, badConfig);
        }, `config ${JSON.stringify(badConfig)} 不许抛错`);
        assert.ok(
            verdict && verdict.repeated === true,
            `config ${JSON.stringify(badConfig)} 应回默认阈值 ${DEFAULT_TEXT_REPEAT_MAX} 并命中`,
        );
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// ③ 接线：真打断
// ═══════════════════════════════════════════════════════════════════════════

test('★★★★★ 接线 ①：喂一条重复的 `assistant/message` → **不再调 agent.cancel**（停机已移交流内截断）', async () => {
    // ★ 2026-11-27 口径变更后的**反面记录**（原测试断言 cancel 必须被调 1 次，已翻转）。
    //
    //   src/index.js:9007 的注释写明：「这里不再 cancel —— 那正是『静默停止』的来源」。
    //   真正的停机改由 llm/stream 内截断负责（src/stream-breaker.js），回合以 completed
    //   正常收尾、会话保持可用。所以这里要断言的是「**绝不**再 cancel」——
    //   如果哪天有人把 cancel 加回来，这条会立刻红，提示「静默停止」的路又被接上了。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-text-repeat-'));
    try {
        const calls = [];
        const agent = { cancel: (...args) => { calls.push(args); } };
        const agents = { get: (id) => (id === 'sess-text-repeat-1' ? agent : undefined) };
        const { handlers } = makeHarness(dir, {}, agents);

        const handler = handlers.get('session/event');
        assert.ok(handler, 'session/event 必须挂上了（没挂 = 根本拿不到模型正文）');

        const text = Array.from({ length: DEFAULT_TEXT_REPEAT_MAX }, () => UNIT).join('\n\n');
        await handler({ id: 'sess-text-repeat-1' }, assistantMessageEvent(text));

        assert.equal(
            calls.length,
            0,
            `agent.cancel 绝不能被调用（实际 ${calls.length} 次）——停机应交给流内截断，cancel 会退化成静默停止`,
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★★★ 接线 ②：对照组 —— 普通正文（不重复）→ **不打断**', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-text-repeat-ok-'));
    try {
        const calls = [];
        const agent = { cancel: (...args) => { calls.push(args); } };
        const agents = { get: () => agent };
        const { handlers } = makeHarness(dir, {}, agents);

        const handler = handlers.get('session/event');
        assert.ok(handler, 'session/event 必须挂上了');
        await handler({ id: 'sess-text-repeat-2' }, assistantMessageEvent('我先去看看 README 里的安装步骤，再决定用哪个包管理器。'));
        assert.equal(calls.length, 0, '不重复的正文不该打断');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★★★ 接线 ③：对照组 —— interrupt.textRepeat.enabled=false → **不打断**（开关真的管用）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-text-repeat-off-'));
    try {
        const calls = [];
        const agent = { cancel: (...args) => { calls.push(args); } };
        const agents = { get: () => agent };
        const { handlers } = makeHarness(dir, { stuck: { interrupt: { textRepeat: { enabled: false } } } }, agents);

        const handler = handlers.get('session/event');
        assert.ok(handler, 'session/event 必须挂上了');
        const text = Array.from({ length: 10 }, () => UNIT).join('\n\n');
        await handler({ id: 'sess-text-repeat-3' }, assistantMessageEvent(text));
        assert.equal(calls.length, 0, '检测器关掉就不该打断');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★★★ 接线 ④：拿不到 agent → **只 warn、不抛错**（宁可漏拦也不能崩）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-text-repeat-noagent-'));
    try {
        const { handlers, logs } = makeHarness(dir, {}, null);
        const handler = handlers.get('session/event');
        assert.ok(handler, 'session/event 必须挂上了');

        const text = Array.from({ length: DEFAULT_TEXT_REPEAT_MAX }, () => UNIT).join('\n\n');
        await assert.doesNotThrow(async () => {
            await handler({ id: 'sess-text-repeat-4' }, assistantMessageEvent(text));
        }, '拿不到 agent 时不许把异常抛给宿主');
        const warned = logs.some(([level]) => level === 'warn');
        assert.ok(warned, '拿不到 agent 必须记一条 warn（说明漏拦了，不是静默）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★★★ 接线 ⑤：`session.agent` 直挂的兜底路径 → 同样**不 cancel**（也不抛错）', async () => {
    // ★ 与接线 ① 同批翻转：cancel 已被有意移除，这里改断言「兜底路径也不 cancel」。
    //   保留这条是因为它覆盖的路径不同 —— agent 从 session.agent 直挂拿到，
    //   而不是走 agents 服务。兜底路径若有人改坏成「拿不到就报错」，这条会红。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-text-repeat-direct-'));
    try {
        const calls = [];
        const agent = { cancel: (...args) => { calls.push(args); } };
        const { handlers } = makeHarness(dir, {}, null);

        const handler = handlers.get('session/event');
        assert.ok(handler, 'session/event 必须挂上了');
        const text = Array.from({ length: DEFAULT_TEXT_REPEAT_MAX }, () => UNIT).join('\n\n');
        await handler({ id: 'sess-text-repeat-5', agent }, assistantMessageEvent(text));

        assert.equal(calls.length, 0, `session.agent 直挂时同样不许 cancel（实际 ${calls.length} 次）`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
