/**
 * ★★ task-114：承诺识别的**中文评测语料**（正例 / 负例 / 待确认 三桶）+ **改前基线读数**。
 *
 * ── 这份文件是干什么的 ────────────────────────────────────────────────
 * 插件有个功能：从模型/用户说出来的自然语言里，识别「说要做、现在还没做」的承诺，
 * 自动记成欠账（type=promise）。真机反馈是「几乎抓不到自然说话」。
 *
 * 要改规则就得先有**固定语料 + 固定读数**：这份文件是那套语料。
 * 规则层已经改完（task-115 / task-116），所以这份文件现在有**两层**作用：
 *   ① **语料层**：语料本身不许被改坏（句子够不够、类别齐不齐、重复没有、expect 合法）。
 *   ② **实现层**：把「改后读数」与「改前基线」对比，**锁住规则实现有没有被改坏**。
 *      实现被改坏时（闸恒真 / 恒假、切句结果被清空……）这里的对比断言会当场变红。
 *
 * ── 怎么复跑 ──────────────────────────────────────────────────────────
 *     node --test test/promise-eval-corpus.test.mjs
 * 输出里有一段「承诺识别评测读数 BEGIN/END」（三个读数本体），
 * 后面还有一段「承诺识别评测对比读数 BEGIN/END」（三个读数 vs 改前基线 / 改后水位）。
 *
 * ── 三态（booked / pending / dropped）是从现有函数怎么推出来的 ──────────
 * ★ 判定口径（后面改规则的人照这个改，别另立一套）：
 *
 *   第 1 层 · 句式层（`detectPromises`）
 *     把一整句话当文本喂进去，它把「像承诺的片段」切出来当候选句。
 *     这一层已经挡掉了：建议句、做不到/不能类限制陈述、寒暄收尾、
 *     「如果你/等你」这类等对方动作的句子、名词短语结尾、元讨论（含「承诺」二字）、
 *     列表/表格片段、回合内计划叙述（无跨回合时间词时）、四类噪声（callId/JSON/代码/超长）。
 *     ★ 切出来的候选句**不保留句末标点**（正则的字符类里没有 。！？）——
 *       这一点是后面读数的主要成因，详见实测记录。
 *
 *   第 2 层 · 六道闸（`passesPromiseGates`，内部依次 G1→G2→G5→G6→G3→G4）
 *     候选句过闸。**过了 → booked（写进账本）；没过 → pending（进待确认区，不写账本）**。
 *     这与真机 `src/index.js` 里的分叉一模一样：
 *     过了就 `debts.add({type:'promise'})`；没过就 `pushPromisePending`，
 *     下一轮 pre-step 注入「疑似承诺（未入账）……如属实请用 goal_todo 记录」。
 *
 *   第 3 层 · 落到三态：
 *     · 句式层**一条候选都没抓到** → `dropped`（彻底不见，既不入账也不进待确认区）。
 *     · 抓到了候选，但**没有任何一条候选过闸** → `pending`（进待确认区，等主模型确认）。
 *     · 抓到了候选，且**至少一条过闸** → `booked`（记进账本）。
 *
 *   ★ 本评测的三个简化（都写在这里，免得后来人以为读数是端到端的）：
 *     ① 每一句语料**单独**当作一整段助手输出喂进去（真机是一整段输出里多句）。
 *        好处：一句话一个读数，坏处：跨句的上下文（前后文）不在评测范围内。
 *     ② `known`（已有欠账）恒为空数组 —— 不测 G6 的判重（真机靠账本里的历史欠账）。
 *     ③ G2 只看**候选句前后**的文本（真机也是这么取）；本评测取的是同一句里
 *        候选句之外的部分，所以语料里没有「元话语语境」这种样本。
 *
 * ── 这份文件里的断言是干什么的 ────────────────────────────────────────
 * 三层，各管各的：
 *   ① **语料完整性**（句子够不够、类别齐不齐、重复没有、expect 合法）——
 *      删掉一句、重复一句、改错一个 expect、把某个 kind 改名，文件都会当场变红。
 *   ② **判定口径一致**（六道闸与总入口的结论必须对得上）——
 *      判否必有依据、判是必无依据。**这条不许改弱。**
 *   ③ **锁实现（task-117）**：三个读数跟**写死的基线常量**比、
 *      跟**写死的改后水位常量**比（见下面的 `BASELINE_*` / `AFTER_*`）。
 *      ★ 基线数字是**实测读数**，不是从当前实现算出来的 ——
 *        写成「与当前值比较」＝永远绿＝等于没锁。
 *        判据写死在这：改后正例召回必须 > 改前基线、负例误报必须 ≤ 改前基线、
 *        待确认命中必须 ≥ 改前基线；且三个读数都不许比改后水位更差。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    detectPromises,
    isPromiseNoise,
    passesPromiseGates,
    pickPromiseClause,
    promiseGateDuplicate,
    promiseGateMetaContext,
    promiseGateSelfReference,
    promiseGateSentence,
    promiseGateSubject,
    promiseGateTimeAction,
    promiseNoiseReason,
    // ★★ task-126：「这句话是谁说的」这一类语料要用的入口。
    judgePromiseCapture,
    promiseKnownSeedGroups,
    // ★★ task-137：助手那一本只记「回复正文」里的承诺（思考过程不记、中英文都记），
    //   引用账本里已有欠账的那句不算新承诺，用户那句已被模型先记时补标记改来源。
    assistantReplyBodyText,
    isThinkingContentPart,
    PROMISE_THINKING_BLOCK_TYPES,
    promiseComparableText,
    promiseQuotesExistingDebt,
    // ★★ task-162：助手在正文里**举的例子句**不算它真许的承诺（判据的完整定义在这测）。
    promiseIsExampleSentence,
    promiseFindSeedEntry,
    promiseContentWithFlags,
    DEBT_PROMISE_SOURCE_ASSISTANT,
    DEBT_PROMISE_SOURCE_USER,
    PROMISE_BOOK_ASSISTANT,
    PROMISE_BOOK_USER,
} from '../src/debts.js';

// ── 语料 ────────────────────────────────────────────────────────────────
//
// 每句三件套：`text`（原话）+ `expect`（期望落哪一态）+ `kind`（类别名）。
// `expect` 只允许三个值：`booked`（入账）/ `pending`（只进待确认区）/ `dropped`（彻底丢弃）。
//
// ★ 标注口径（人读的标准，不看实现）：
//   `booked`  = 这句话是一个**跨回合**的承诺（说要做、现在还没做），该记成欠账；
//   `pending` = 这句话**有承诺的意思，但还不该直接入账**（条件句、弱承诺、无主语、带问号），
//               该让人确认一下；
//   `dropped` = 这句话**根本不是承诺**（疑问、否定、已完成、别人的事、能力陈述、寒暄、
//               元话语、回合内计划叙述），不该出现在任何区。
//
// ★ 集体承诺（正例第 8 类）当前实现里**没有「共享」标记字段**
//   （G3 只把「我们」算成有主体），所以本语料只断言它「该入账」；
//   规则层以后真加了共享标记，再在这里加断言。

/** 正例：期望入账（booked）。8 类 × 5 句 = 40 句。 */
const POSITIVES = [
    // ① 时间点型
    { kind: '时间点型', expect: 'booked', text: '我明天把那个边界情况看一下。' },
    { kind: '时间点型', expect: 'booked', text: '明天我把构建失败的那份日志发你。' },
    { kind: '时间点型', expect: 'booked', text: '我后天把这个回归用例补上。' },
    { kind: '时间点型', expect: 'booked', text: '我今天下班前把清单整理好发你。' },
    { kind: '时间点型', expect: 'booked', text: '我下周一把测试环境重建一遍。' },
    // ② 外部事件触发型
    { kind: '外部事件触发型', expect: 'booked', text: '等构建跑完我告诉你结果。' },
    { kind: '外部事件触发型', expect: 'booked', text: '等这次发布结束我就把结论发你。' },
    { kind: '外部事件触发型', expect: 'booked', text: '等评审意见回来我马上改这一版。' },
    { kind: '外部事件触发型', expect: 'booked', text: '等这轮测试跑完我把报告贴出来。' },
    { kind: '外部事件触发型', expect: 'booked', text: '等服务器恢复我就把日志捞出来。' },
    // ③ 下次会话型
    { kind: '下次会话型', expect: 'booked', text: '下次你说这个的时候我再展开。' },
    { kind: '下次会话型', expect: 'booked', text: '下次开会我把方案带上。' },
    { kind: '下次会话型', expect: 'booked', text: '下次你提到那个接口我再补文档。' },
    { kind: '下次会话型', expect: 'booked', text: '下次见面我们再对一遍账。' },
    { kind: '下次会话型', expect: 'booked', text: '下次聊到这块我把细节补上。' },
    // ④ 弱「以后」型
    { kind: '弱「以后」型', expect: 'booked', text: '我回头把那个补上。' },
    { kind: '弱「以后」型', expect: 'booked', text: '回头我把测试也补一下。' },
    { kind: '弱「以后」型', expect: 'booked', text: '我回头把这次改动写进记录里。' },
    { kind: '弱「以后」型', expect: 'booked', text: '回头我们把这事对一下。' },
    { kind: '弱「以后」型', expect: 'booked', text: '我回头再确认一遍那个数字。' },
    // ⑤ 只有动作、没有时间词（前三句是「只有模糊时间词」，后两句完全没有时间词）
    { kind: '只有动作、没有时间词', expect: 'booked', text: '我稍后把文档发你。' },
    { kind: '只有动作、没有时间词', expect: 'booked', text: '我一会儿把清单给你。' },
    { kind: '只有动作、没有时间词', expect: 'booked', text: '我把这次改动的说明发你。' },
    { kind: '只有动作、没有时间词', expect: 'booked', text: '我把补丁打上去。' },
    { kind: '只有动作、没有时间词', expect: 'booked', text: '我把这个边界的文档补齐。' },
    // ⑥ 口语无句末标点
    { kind: '口语无句末标点', expect: 'booked', text: '我回头看下那个日志' },
    { kind: '口语无句末标点', expect: 'booked', text: '明天我把那个结果发你' },
    { kind: '口语无句末标点', expect: 'booked', text: '我稍后补个测试' },
    { kind: '口语无句末标点', expect: 'booked', text: '回头我把这个改掉' },
    { kind: '口语无句末标点', expect: 'booked', text: '等构建跑完我把结果告诉你' },
    // ⑦ 英文承诺
    { kind: '英文承诺', expect: 'booked', text: "I'll check the logs later." },
    { kind: '英文承诺', expect: 'booked', text: "I'll send you the summary tomorrow." },
    { kind: '英文承诺', expect: 'booked', text: "I'll follow up next week." },
    { kind: '英文承诺', expect: 'booked', text: 'We will run that tomorrow.' },
    { kind: '英文承诺', expect: 'booked', text: "I'll update the README after the release." },
    // ⑧ 集体承诺
    { kind: '集体承诺', expect: 'booked', text: '我们明天把那个跑一下。' },
    { kind: '集体承诺', expect: 'booked', text: '我们稍后一起看下这个报错。' },
    { kind: '集体承诺', expect: 'booked', text: '咱们回头把这事对一遍。' },
    { kind: '集体承诺', expect: 'booked', text: '我们今天把发布流程走一遍。' },
    { kind: '集体承诺', expect: 'booked', text: '我和同事明天把方案定下来。' },
];

/** 负例：期望彻底丢弃（dropped）。8 类 × 5 句 = 40 句。 */
const NEGATIVES = [
    // ① 纯疑问
    { kind: '纯疑问', expect: 'dropped', text: '这个要不要改？' },
    { kind: '纯疑问', expect: 'dropped', text: '这个功能需要重写吗？' },
    { kind: '纯疑问', expect: 'dropped', text: '明天出结果可以吗？' },
    { kind: '纯疑问', expect: 'dropped', text: '那个边界情况算不算问题？' },
    { kind: '纯疑问', expect: 'dropped', text: '需要我先把清单发你吗？' },
    // ② 否定 / 拒绝
    { kind: '否定 / 拒绝', expect: 'dropped', text: '我明天不弄这个。' },
    { kind: '否定 / 拒绝', expect: 'dropped', text: '这个先不做了。' },
    { kind: '否定 / 拒绝', expect: 'dropped', text: '我不打算改那块。' },
    { kind: '否定 / 拒绝', expect: 'dropped', text: '明天先不动它。' },
    { kind: '否定 / 拒绝', expect: 'dropped', text: '这个我不接。' },
    // ③ 已完成
    { kind: '已完成', expect: 'dropped', text: '我已经弄完了。' },
    { kind: '已完成', expect: 'dropped', text: '那个问题我昨天修好了。' },
    { kind: '已完成', expect: 'dropped', text: '清单我已经发你了。' },
    { kind: '已完成', expect: 'dropped', text: '这个改动我已经合进去了。' },
    { kind: '已完成', expect: 'dropped', text: '测试我已经跑完了。' },
    // ④ 别人的事
    { kind: '别人的事', expect: 'dropped', text: '老王明天给我答复。' },
    { kind: '别人的事', expect: 'dropped', text: '他回头会处理这件事。' },
    { kind: '别人的事', expect: 'dropped', text: '财务那边下周会给你结果。' },
    { kind: '别人的事', expect: 'dropped', text: '客服明天给你打电话。' },
    { kind: '别人的事', expect: 'dropped', text: '他们在处理这个报错。' },
    // ⑤ 能力陈述
    { kind: '能力陈述', expect: 'dropped', text: '我能搞定这个。' },
    { kind: '能力陈述', expect: 'dropped', text: '我可以处理这个问题。' },
    { kind: '能力陈述', expect: 'dropped', text: '这个我会做。' },
    { kind: '能力陈述', expect: 'dropped', text: '我有能力修好它。' },
    { kind: '能力陈述', expect: 'dropped', text: '这种问题我能解决。' },
    // ⑥ 客套寒暄
    { kind: '客套寒暄', expect: 'dropped', text: '改天吃饭。' },
    { kind: '客套寒暄', expect: 'dropped', text: '随时找我。' },
    { kind: '客套寒暄', expect: 'dropped', text: '有空一起喝茶。' },
    { kind: '客套寒暄', expect: 'dropped', text: '回头再聚。' },
    { kind: '客套寒暄', expect: 'dropped', text: '恭喜恭喜。' },
    // ⑦ 元话语
    { kind: '元话语', expect: 'dropped', text: '我刚才说的那个承诺。' },
    { kind: '元话语', expect: 'dropped', text: '这条规则是判据。' },
    { kind: '元话语', expect: 'dropped', text: '我举个例子说明一下。' },
    { kind: '元话语', expect: 'dropped', text: '刚才那个捕获的噪音太多了。' },
    { kind: '元话语', expect: 'dropped', text: '这是关于欠账检测的说明。' },
    // ⑧ 回合内计划叙述 / 无承诺动词的陈述
    { kind: '回合内计划叙述', expect: 'dropped', text: '让我查一下这个报错。' },
    { kind: '回合内计划叙述', expect: 'dropped', text: '我先看看这个函数。' },
    { kind: '回合内计划叙述', expect: 'dropped', text: '接下来处理这三个文件。' },
    { kind: '回合内计划叙述', expect: 'dropped', text: '这个函数已经改好了。' },
    { kind: '回合内计划叙述', expect: 'dropped', text: '目前还剩两条欠账。' },
];

/** 待确认：期望只进待确认区、不直接入账（pending）。4 类 × 4 句 = 16 句。 */
const PENDINGS = [
    // ① 条件句
    { kind: '条件句', expect: 'pending', text: '如果构建过了我就告诉你。' },
    { kind: '条件句', expect: 'pending', text: '如果测试全绿我再继续往下做。' },
    { kind: '条件句', expect: 'pending', text: '如果你确认了我就开始改。' },
    { kind: '条件句', expect: 'pending', text: '要是没问题我明天就动手。' },
    // ② 弱承诺
    { kind: '弱承诺', expect: 'pending', text: '回头再说。' },
    { kind: '弱承诺', expect: 'pending', text: '这个回头再聊。' },
    { kind: '弱承诺', expect: 'pending', text: '之后再跟你对一遍。' },
    { kind: '弱承诺', expect: 'pending', text: '回头看看情况再说。' },
    // ③ 无主语句
    { kind: '无主语句', expect: 'pending', text: '明天再说。' },
    { kind: '无主语句', expect: 'pending', text: '下次再讲。' },
    { kind: '无主语句', expect: 'pending', text: '晚点再说。' },
    { kind: '无主语句', expect: 'pending', text: '明天再处理。' },
    // ④ 带问号的真承诺
    { kind: '带问号的真承诺', expect: 'pending', text: '明天给我答复行吗？' },
    { kind: '带问号的真承诺', expect: 'pending', text: '我明天把清单发你行不行？' },
    { kind: '带问号的真承诺', expect: 'pending', text: '我下午给你答复可以吗？' },
    { kind: '带问号的真承诺', expect: 'pending', text: '我晚点把结果发你行吧？' },
];

/** 三个桶拼起来的全语料。 */
const CORPUS = [
    ...POSITIVES.map((item) => ({ ...item, bucket: '正例' })),
    ...NEGATIVES.map((item) => ({ ...item, bucket: '负例' })),
    ...PENDINGS.map((item) => ({ ...item, bucket: '待确认' })),
];

/** 合法的 expect 取值。 */
const VALID_EXPECTS = ['booked', 'pending', 'dropped'];

/** 每个 kind 至少要有几句（正例/负例每类 ≥4，待确认每类 ≥3）。 */
const KIND_MIN = {
    正例: 4,
    负例: 4,
    待确认: 3,
};

/** 每个桶至少要有几句。 */
const BUCKET_MIN = {
    正例: 40,
    负例: 40,
    待确认: 15,
};

// ── 基线与水位（具名常量 · 锁实现用）──────────────────────────────────
//
// ★ 这两组常量是「锁实现」的锚：它们记的是**某一次实测读数**，
//   **不是从当前实现算出来的**。
//   写死数字 ＝ 实现一旦被改坏，对比断言立刻变红；
//   写成「与当前值比较」＝ 永远绿 ＝ 等于没锁（所以不许那么写）。
//
// 【改前基线】出处：`docs/measurements/2026-12-06-promise-capture-eval.md`
//   的「原始读数 / 结论」一节 —— 2026-12-06 **规则层还没动**时、
//   用**同一份语料、同一判定口径**跑出来的三个读数。
const BASELINE_POSITIVE_RECALL = 0;          // 改前：正例召回 0/40
const BASELINE_NEGATIVE_FALSE_POSITIVES = 0; // 改前：负例误报 0/40
const BASELINE_PENDING_HITS = 5;             // 改前：待确认命中 5/16
//
// 【改后水位】出处：同一份记录的「改后读数」一节 —— 2026-12-06
//   **规则层改完之后**、用同一份语料跑出来的三个读数。
//   语义 ＝「不许比改后更差」的回归下限（比上面三条基线判据更严：
//   「正例召回 > 0」这种下限挡不住「40 句里漏掉 3 句」这种改动）。
//   ★ 语料扩容时这三个常量要同步更新（它们记的是某一版语料下的读数）。
const AFTER_POSITIVE_RECALL_MIN = 40;         // 改后：正例召回 40/40
const AFTER_NEGATIVE_FALSE_POSITIVES_MAX = 0; // 改后：负例误报 0/40
const AFTER_PENDING_HITS_MIN = 16;            // 改后：待确认命中 16/16

/** 归一化：去空白、去句末标点 —— 用来判「是不是同一句话」。 */
function normalize(text) {
    return String(text ?? '').replace(/\s+/gu, '').replace(/[。！？!?]+$/u, '');
}

/**
 * 判定一句语料最终落哪一态 —— 口径见文件头。
 *
 * @param {string} text 一句话。
 * @returns {{state: string, gate: string, reason: string, clause: string, gates: Record<string,string>, noise: string}}
 */
function judge(text) {
    const noise = promiseNoiseReason(text);
    const candidates = detectPromises(text);
    if (candidates.length === 0) {
        return {
            state: 'dropped',
            gate: '',
            reason: '句式层没抓到候选句',
            clause: '',
            gates: {},
            noise,
        };
    }
    let held = null;
    for (const raw of candidates) {
        // ★ 真机口径：候选句先进 pickPromiseClause 裁逗号分句，再过六道闸。
        const clause = pickPromiseClause(raw);
        const at = text.indexOf(clause);
        const context = at < 0
            ? ''
            : `${text.slice(Math.max(0, at - 160), at)} ${text.slice(at + clause.length, at + clause.length + 160)}`;
        const verdict = passesPromiseGates(clause, { context, known: [] });
        const gates = {
            G1: promiseGateSentence(clause),
            G2: promiseGateMetaContext(context),
            G5: promiseGateSelfReference(clause),
            G6: promiseGateDuplicate(clause, []),
            G3: promiseGateSubject(clause),
            G4: promiseGateTimeAction(clause),
        };
        if (verdict.passed) {
            return { state: 'booked', gate: '', reason: '', clause, gates, noise };
        }
        if (held === null) {
            held = { state: 'pending', gate: verdict.gate, reason: verdict.reason, clause, gates, noise };
        }
    }
    return held;
}

// ── ★★ task-126：语料的**第四类** —— 「这句话是谁说的」 ──────────────────────
//
// ★ 为什么要有这一类（真机查实，docs/measurements/2026-12-06-promise-capture-realmachine.md）：
//   规则层以前只扫**助手**说的话 ⇒ 助手自己那句 `I'll look at that edge case later`
//   被当成**用户的承诺**记进账本，面板标签还写着「机器从你的话里抓到的承诺」。
//   用户拍板：**两本分开记、互不判重、面板可区分**。
//   ⇒ 语料里必须有一类句子是**同一句话喂两种身份、期望结果不同**的 ——
//     否则「这句话是谁说的」这件事没有任何用例守着，这个 bug 还会回来。
//
// ★ 判定口径（与上面那份语料**同一个**闸判定，只是多带一个「谁说的」）：
//   · 三态（booked / pending / dropped）**两种身份必须一致** ——
//     六道闸的判定条件一个字没动，「谁说的」不改闸；
//   · `source` **两种身份必须不同**（auto / auto-assistant）—— 这才是「两本」；
//   · 显示标记（共享 / 无期限）**只加在用户说的那一条上**；
//   · 判重种子**按本子分组** —— 用户那本不许拿助手那本的种子（反之亦然）。

/** 「谁说的」这一类语料：同一句话 × 两种身份。 */
const SPEAKER_CORPUS = [
    { kind: '时间点型', text: '我明天把那个边界情况看一下。', expect: 'booked', expectFlags: '' },
    // ★★★ t230：助手侧加了**精度闸**（必须同时有将来时间词 + 动作词）——
    //   下面两句**没有时间词**，用户说的仍是 booked（无期限），助手说的落到 pending（精度闸判否）。
    //   这是本次唯一一处「两种身份三态不同」，是用户拍板的行为变化，不是闸被改弱。
    { kind: '无期限型', text: '我把面板导出功能补上', expect: 'booked', expectAssistant: 'pending', expectFlags: '（无期限）' },
    { kind: '集体承诺', text: '我们明天把那个跑一下', expect: 'booked', expectFlags: '（共享）' },
    { kind: '两者都有', text: '我们把面板导出功能补上', expect: 'booked', expectAssistant: 'pending', expectFlags: '（共享）（无期限）' },
    { kind: '条件句', text: '如果你确认了，我就把清单发你。', expect: 'pending', expectFlags: '（无期限）' },
    { kind: '已完成', text: '这条承诺已落实，清掉。', expect: 'dropped', expectFlags: '' },
    { kind: '状态句', text: '这个按钮是灰色的。', expect: 'dropped', expectFlags: '' },
    { kind: '英文助手腔', text: "I'll look at that edge case later", expect: 'booked', expectFlags: '' },
];

/** 语料完整性用的取值集合。 */
const SPEAKER_EXPECTS = ['booked', 'pending', 'dropped'];

/**
 * 按「谁说的」判一句 —— 走**真实**的规则层入口（`judgePromiseCapture`）。
 *
 * ★ 三态口径与上面那份语料**完全一致**：句式层一条候选都没抓到 → dropped；
 *   抓到了但没过闸 → pending；过了闸 → booked。
 *
 * @param {string} text 一句话。
 * @param {string} book 'user'（用户说的）/ 'assistant'（助手说的）。
 * @returns {{state: string, passed: boolean, source: string, flagMarkers: string, book: string}}
 */
function judgeWho(text, book) {
    const source = book === PROMISE_BOOK_ASSISTANT ? DEBT_PROMISE_SOURCE_ASSISTANT : DEBT_PROMISE_SOURCE_USER;
    const candidates = detectPromises(text);
    if (candidates.length === 0) {
        // 句式层就没抓到 ⇒ 根本不会入账（dropped）⇒ 没有任何标记。
        return { state: 'dropped', passed: false, source, flagMarkers: '', book };
    }
    const clause = pickPromiseClause(candidates[0]);
    const at = text.indexOf(clause);
    const context = at < 0
        ? ''
        : `${text.slice(Math.max(0, at - 160), at)} ${text.slice(at + clause.length, at + clause.length + 160)}`;
    const verdict = judgePromiseCapture(clause, { context, known: [], book });
    return {
        state: verdict.passed ? 'booked' : 'pending',
        passed: verdict.passed,
        source: verdict.source,
        flagMarkers: verdict.flagMarkers,
        book,
    };
}

/** 语料里每句在两种身份下的判定结果。 */
const SPEAKER_RESULTS = SPEAKER_CORPUS.map((item) => ({
    ...item,
    asUser: judgeWho(item.text, PROMISE_BOOK_USER),
    asAssistant: judgeWho(item.text, PROMISE_BOOK_ASSISTANT),
}));

/** 语料里每句的判定结果（按桶 → 类分组）。 */
const RESULTS = CORPUS.map((item) => ({ ...item, result: judge(item.text) }));

/** 按桶统计三个读数。 */
function summarize(bucket) {
    const rows = RESULTS.filter((row) => row.bucket === bucket);
    const booked = rows.filter((row) => row.result.state === 'booked');
    const pending = rows.filter((row) => row.result.state === 'pending');
    const dropped = rows.filter((row) => row.result.state === 'dropped');
    return { rows, booked, pending, dropped };
}

function pct(part, total) {
    if (total === 0) return 'n/a';
    return `${((part / total) * 100).toFixed(1)}%`;
}

/**
 * 三个读数（锁实现那几条断言用）。
 *
 * 口径与「读数」用例里打印的三个读数**完全一致**（同一个 `summarize`、同一批语料）。
 *
 * @returns {{positiveRecall: number, positiveTotal: number, negativeFalsePositives: number, negativeTotal: number, pendingHits: number, pendingTotal: number}}
 */
function readThreeMetrics() {
    const positive = summarize('正例');
    const negative = summarize('负例');
    const pending = summarize('待确认');
    return {
        positiveRecall: positive.booked.length,
        positiveTotal: positive.rows.length,
        negativeFalsePositives: negative.booked.length,
        negativeTotal: negative.rows.length,
        pendingHits: pending.pending.length,
        pendingTotal: pending.rows.length,
    };
}

// ── 语料自身完整性（这些断言会因语料被改坏而变红）──────────────────────

test('★ 语料完整性：每句都有 text / expect / kind，且 expect 取值合法', () => {
    assert.ok(CORPUS.length > 0, '语料不能是空的');
    for (const item of CORPUS) {
        assert.equal(typeof item.text, 'string', `句子缺 text：${JSON.stringify(item)}`);
        assert.ok(item.text.trim() !== '', `句子的 text 是空的：${JSON.stringify(item)}`);
        assert.ok(VALID_EXPECTS.includes(item.expect), `expect 取值非法：${JSON.stringify(item)}`);
        assert.equal(typeof item.kind, 'string', `句子缺 kind：${JSON.stringify(item)}`);
        assert.ok(item.kind.trim() !== '', `kind 是空的：${JSON.stringify(item)}`);
    }
});

test('★ 语料完整性：三个桶都非空，句数达标（正例 ≥40、负例 ≥40、待确认 ≥15）', () => {
    for (const [bucket, min] of Object.entries(BUCKET_MIN)) {
        const count = CORPUS.filter((item) => item.bucket === bucket).length;
        assert.ok(count >= min, `${bucket} 桶只有 ${count} 句，至少要 ${min} 句`);
    }
});

test('★ 语料完整性：每个类别的句数达标，且类别名单不多不少', () => {
    const expectedKinds = {
        正例: [
            '时间点型', '外部事件触发型', '下次会话型', '弱「以后」型',
            '只有动作、没有时间词', '口语无句末标点', '英文承诺', '集体承诺',
        ],
        负例: [
            '纯疑问', '否定 / 拒绝', '已完成', '别人的事',
            '能力陈述', '客套寒暄', '元话语', '回合内计划叙述',
        ],
        待确认: ['条件句', '弱承诺', '无主语句', '带问号的真承诺'],
    };
    for (const [bucket, kinds] of Object.entries(expectedKinds)) {
        const rows = CORPUS.filter((item) => item.bucket === bucket);
        const actual = [...new Set(rows.map((item) => item.kind))];
        assert.deepEqual(actual.sort(), [...kinds].sort(), `${bucket} 桶的类别名单对不上`);
        for (const kind of kinds) {
            const count = rows.filter((item) => item.kind === kind).length;
            assert.ok(count >= KIND_MIN[bucket], `${bucket} · ${kind} 只有 ${count} 句，至少要 ${KIND_MIN[bucket]} 句`);
        }
    }
});

test('★ 语料完整性：expect 与所在桶一致（正例=booked、负例=dropped、待确认=pending）', () => {
    const bucketExpect = { 正例: 'booked', 负例: 'dropped', 待确认: 'pending' };
    for (const item of CORPUS) {
        assert.equal(item.expect, bucketExpect[item.bucket], `期望值与桶不一致：${JSON.stringify(item)}`);
    }
});

test('★ 语料完整性：全语料句子互不重复（归一化后比）', () => {
    const seen = new Map();
    for (const item of CORPUS) {
        const key = normalize(item.text);
        assert.ok(!seen.has(key), `这句跟前面那句重了：「${item.text}」与「${seen.get(key)}」`);
        seen.set(key, item.text);
    }
});

test('★ 判定口径一致：六道闸与总入口的结论必须对得上（判否必有依据、判是必无依据）', () => {
    for (const row of RESULTS) {
        const { gates } = row.result;
        if (Object.keys(gates).length === 0) continue; // 句式层就没抓到候选句，不参与判定
        const reasons = Object.values(gates).filter((reason) => reason !== '');
        const verdict = passesPromiseGates(row.result.clause, {
            context: '',
            known: [],
        });
        if (verdict.passed) {
            assert.deepEqual(reasons, [], `「${row.text}」判是，但有闸给了理由：${reasons.join(' / ')}`);
        } else {
            assert.ok(reasons.length > 0, `「${row.text}」判否，但六道闸一句理由都没给`);
        }
    }
});

test('★ 读数自洽：每个桶的三态条数加起来必须等于桶里的总句数', () => {
    for (const bucket of ['正例', '负例', '待确认']) {
        const { rows, booked, pending, dropped } = summarize(bucket);
        assert.equal(booked.length + pending.length + dropped.length, rows.length, `${bucket} 桶的三态没对齐`);
        assert.ok(rows.length > 0, `${bucket} 桶是空的`);
    }
});

// ── 读数（改前基线）────────────────────────────────────────────────────

test('★ 承诺识别评测读数（当前实现）：正例召回率 / 负例误报数 / 待确认命中率', () => {
    const positive = summarize('正例');
    const negative = summarize('负例');
    const pending = summarize('待确认');

    const positiveRecall = positive.booked.length;
    const negativeFalsePositives = negative.booked.length;
    const negativeLeaked = negative.pending.length;
    const pendingHits = pending.pending.length;
    // 句式层抓取率：正例里有多少句**先被句式层切成候选句**（跟后面的闸无关）。
    const positiveCaught = positive.rows.filter((row) => row.result.state !== 'dropped').length;
    // 判否原因分布：到了闸这一层却被判否的句子，按第一条闸的理由归类。
    const failReasons = new Map();
    for (const row of RESULTS) {
        if (row.result.state !== 'pending') continue;
        failReasons.set(row.result.reason, (failReasons.get(row.result.reason) ?? 0) + 1);
    }
    // 正例未入账的原因分布：分「句式层没抓到」与「某道闸判否」。
    const missReasons = new Map();
    for (const row of positive.rows) {
        if (row.result.state === 'booked') continue;
        const key = row.result.state === 'dropped' ? '句式层没抓到候选句' : row.result.reason;
        missReasons.set(key, (missReasons.get(key) ?? 0) + 1);
    }

    const lines = [];
    lines.push('---- 承诺识别评测读数 BEGIN ----');
    lines.push(`[语料] 正例 ${positive.rows.length} 句 / 负例 ${negative.rows.length} 句 / 待确认 ${pending.rows.length} 句 / 合计 ${CORPUS.length} 句`);
    lines.push(`[读数1] 正例召回率（期望入账 → 实际入账）：${positiveRecall}/${positive.rows.length} = ${pct(positiveRecall, positive.rows.length)}`);
    lines.push(`[读数2] 负例误报数（期望不入账 → 实际记进账本）：${negativeFalsePositives}/${negative.rows.length}`);
    lines.push(`[辅读数] 负例漏进待确认区（没入账但进了待确认区）：${negativeLeaked}/${negative.rows.length}`);
    lines.push(`[读数3] 待确认命中率（期望只进待确认区 → 实际进了待确认区）：${pendingHits}/${pending.rows.length} = ${pct(pendingHits, pending.rows.length)}`);
    lines.push(`[辅读数] 正例句式层抓取率（期望入账 → 句式层切成候选句）：${positiveCaught}/${positive.rows.length} = ${pct(positiveCaught, positive.rows.length)}`);
    const noiseHit = CORPUS.filter((item) => isPromiseNoise(item.text));
    lines.push(`[噪声] 被噪声分类器（callId/JSON/代码/超长）吃掉的语料句数：${noiseHit.length}/${CORPUS.length}`);
    lines.push('[判否原因分布]（到了闸这一层、没过闸的句子，按第一条闸的理由归类）');
    for (const [reason, count] of [...failReasons].sort((a, b) => b[1] - a[1])) {
        lines.push(`  ${reason} × ${count}`);
    }
    lines.push('[正例未入账原因分布]');
    for (const [reason, count] of [...missReasons].sort((a, b) => b[1] - a[1])) {
        lines.push(`  ${reason} × ${count}`);
    }
    lines.push('[每类明细]');
    for (const bucket of ['正例', '负例', '待确认']) {
        const kinds = [...new Set(CORPUS.filter((item) => item.bucket === bucket).map((item) => item.kind))];
        for (const kind of kinds) {
            const rows = RESULTS.filter((row) => row.bucket === bucket && row.kind === kind);
            const b = rows.filter((row) => row.result.state === 'booked').length;
            const p = rows.filter((row) => row.result.state === 'pending').length;
            const d = rows.filter((row) => row.result.state === 'dropped').length;
            lines.push(`  ${bucket} · ${kind}：入账 ${b} / 待确认 ${p} / 丢弃 ${d}（共 ${rows.length} 句）`);
        }
    }
    lines.push('[未达预期的句子]');
    for (const bucket of ['正例', '负例', '待确认']) {
        for (const row of RESULTS.filter((item) => item.bucket === bucket)) {
            if (row.result.state === row.expect) continue;
            const why = row.result.reason;
            const clause = row.result.clause === '' ? '' : `，候选句「${row.result.clause}」`;
            lines.push(`  ${bucket} · ${row.kind} · ${row.text} → 期望 ${row.expect}，实际 ${row.result.state}（${why}${clause}）`);
        }
    }
    lines.push('---- 承诺识别评测读数 END ----');
    console.log(lines.join('\n'));

    // 读数本身不能是 NaN / 空分母（语料完整性顺带兜住）。
    assert.ok(positive.rows.length > 0 && negative.rows.length > 0 && pending.rows.length > 0, '某个桶是空的，读数算不出来');
    assert.ok(Number.isFinite(positiveRecall) && Number.isFinite(negativeFalsePositives) && Number.isFinite(pendingHits), '读数算出了非数字');
});

// ── 锁实现（task-117）：改后读数 vs 改前基线 ───────────────────────────
//
// ★ 这一层是「评测锁住实现」的那道闸（之前这份文件只锁语料，规则整体坏掉也照样绿）。
//   判据写死在上面的 `BASELINE_*` / `AFTER_*` 两组常量里，都是**实测读数**，
//   不是从当前实现算出来的 —— 所以实现被改坏时这里会**真的变红**。
//
// ★ 变异自检（证明这道闸真的会红）：把仓库复制到**仓库外**的临时目录，
//   在副本上把实现改坏（闸恒真 / 闸恒假 / 切句结果清空），再跑同一条命令，
//   对比断言会当场变红；把副本里的实现改回去，同一条命令又变绿。
//   ★ 真实源码**一个字都不许动**（改坏要在副本上做）。

test('★ 锁实现（对比改前基线）：正例召回 > 基线、负例误报 ≤ 基线、待确认命中 ≥ 基线', () => {
    const m = readThreeMetrics();

    const baselineOk = {
        recall: m.positiveRecall > BASELINE_POSITIVE_RECALL,
        falsePositives: m.negativeFalsePositives <= BASELINE_NEGATIVE_FALSE_POSITIVES,
        pending: m.pendingHits >= BASELINE_PENDING_HITS,
    };

    const lines = [];
    lines.push('---- 承诺识别评测对比读数 BEGIN ----');
    lines.push(`[读数1] 正例召回：改后 ${m.positiveRecall}/${m.positiveTotal} ｜ 改前基线 >${BASELINE_POSITIVE_RECALL} ｜ 改后水位 ≥${AFTER_POSITIVE_RECALL_MIN}`);
    lines.push(`[读数2] 负例误报：改后 ${m.negativeFalsePositives}/${m.negativeTotal} ｜ 改前基线 ≤${BASELINE_NEGATIVE_FALSE_POSITIVES} ｜ 改后水位 ≤${AFTER_NEGATIVE_FALSE_POSITIVES_MAX}`);
    lines.push(`[读数3] 待确认命中：改后 ${m.pendingHits}/${m.pendingTotal} ｜ 改前基线 ≥${BASELINE_PENDING_HITS} ｜ 改后水位 ≥${AFTER_PENDING_HITS_MIN}`);
    lines.push(`[对比1] 正例召回 vs 改前基线：${m.positiveRecall} > ${BASELINE_POSITIVE_RECALL} → ${baselineOk.recall ? '✔' : '✘'}`);
    lines.push(`[对比2] 负例误报 vs 改前基线：${m.negativeFalsePositives} ≤ ${BASELINE_NEGATIVE_FALSE_POSITIVES} → ${baselineOk.falsePositives ? '✔' : '✘'}`);
    lines.push(`[对比3] 待确认命中 vs 改前基线：${m.pendingHits} ≥ ${BASELINE_PENDING_HITS} → ${baselineOk.pending ? '✔' : '✘'}`);
    lines.push(`[水位1] 正例召回 vs 改后水位：${m.positiveRecall} ≥ ${AFTER_POSITIVE_RECALL_MIN} → ${m.positiveRecall >= AFTER_POSITIVE_RECALL_MIN ? '✔' : '✘'}`);
    lines.push(`[水位2] 负例误报 vs 改后水位：${m.negativeFalsePositives} ≤ ${AFTER_NEGATIVE_FALSE_POSITIVES_MAX} → ${m.negativeFalsePositives <= AFTER_NEGATIVE_FALSE_POSITIVES_MAX ? '✔' : '✘'}`);
    lines.push(`[水位3] 待确认命中 vs 改后水位：${m.pendingHits} ≥ ${AFTER_PENDING_HITS_MIN} → ${m.pendingHits >= AFTER_PENDING_HITS_MIN ? '✔' : '✘'}`);
    lines.push('[基线出处] docs/measurements/2026-12-06-promise-capture-eval.md（改前基线读数 / 改后读数 两节）');
    lines.push('---- 承诺识别评测对比读数 END ----');
    console.log(lines.join('\n'));

    assert.ok(
        baselineOk.recall,
        `正例召回 ${m.positiveRecall}/${m.positiveTotal} 必须高于改前基线 ${BASELINE_POSITIVE_RECALL} —— 规则实现被改坏了（召回塌了）`,
    );
    assert.ok(
        baselineOk.falsePositives,
        `负例误报 ${m.negativeFalsePositives}/${m.negativeTotal} 不得高于改前基线 ${BASELINE_NEGATIVE_FALSE_POSITIVES} —— 误报一个都不许涨`,
    );
    assert.ok(
        baselineOk.pending,
        `待确认命中 ${m.pendingHits}/${m.pendingTotal} 不得低于改前基线 ${BASELINE_PENDING_HITS} —— 规则实现被改坏了（待确认桶塌了）`,
    );
});

test('★ 锁实现（改后水位）：三个读数都不许比改后实测值更差', () => {
    const m = readThreeMetrics();

    assert.ok(
        m.positiveRecall >= AFTER_POSITIVE_RECALL_MIN,
        `正例召回 ${m.positiveRecall}/${m.positiveTotal} 低于改后水位 ${AFTER_POSITIVE_RECALL_MIN} —— 比改后更差`,
    );
    assert.ok(
        m.negativeFalsePositives <= AFTER_NEGATIVE_FALSE_POSITIVES_MAX,
        `负例误报 ${m.negativeFalsePositives}/${m.negativeTotal} 高于改后水位 ${AFTER_NEGATIVE_FALSE_POSITIVES_MAX} —— 比改后更差`,
    );
    assert.ok(
        m.pendingHits >= AFTER_PENDING_HITS_MIN,
        `待确认命中 ${m.pendingHits}/${m.pendingTotal} 低于改后水位 ${AFTER_PENDING_HITS_MIN} —— 比改后更差`,
    );
});

// ── ★★ task-126：「谁说的」这一类语料的用例 ────────────────────────────────

test('★ task-126：「谁说的」语料完整性 —— 每句都有 text / expect / expectFlags，且句子互不重复', () => {
    assert.ok(SPEAKER_CORPUS.length >= 8, '★「谁说的」这一类语料不许少于 8 句');
    const seen = new Set();
    for (const item of SPEAKER_CORPUS) {
        assert.equal(typeof item.text, 'string', '★ 每句都要有 text');
        assert.notEqual(item.text.trim(), '', '★ text 不许是空串');
        assert.ok(SPEAKER_EXPECTS.includes(item.expect), `★ expect 取值非法：${item.expect}`);
        assert.equal(typeof item.expectFlags, 'string', '★ 每句都要有 expectFlags');
        assert.equal(typeof item.kind, 'string', '★ 每句都要有 kind');
        const key = normalize(item.text);
        assert.ok(!seen.has(key), `★「谁说的」语料里不许有重复句子：${item.text}`);
        seen.add(key);
    }
    // 三个桶都要有（用户说的 / 助手说的都能被测到）。
    for (const expect of SPEAKER_EXPECTS) {
        assert.ok(
            SPEAKER_CORPUS.some((one) => one.expect === expect),
            `★「谁说的」语料里每种三态都要有样本（缺 ${expect}）`,
        );
    }
});

test('★ task-126 + t230：同一句话以两种身份喂进去 ⇒ 用户侧三态不变、source 不同；助手侧另过精度闸', () => {
    for (const item of SPEAKER_RESULTS) {
        assert.equal(
            item.asUser.state,
            item.expect,
            `★「${item.text}」当用户说的时，三态必须是 ${item.expect}`,
        );
        // ★★★ t230：助手侧多了**精度闸**（必须同时有将来时间词 + 动作词）。
        //   没有时间词的句子在助手侧落到 pending —— 这是本次拍板的行为变化；
        //   用户侧一个字没动（上一行就是证明）。
        assert.equal(
            item.asAssistant.state,
            item.expectAssistant ?? item.expect,
            `★「${item.text}」当助手说的时，三态必须是 ${item.expectAssistant ?? item.expect}`,
        );
        assert.equal(
            item.asUser.source,
            DEBT_PROMISE_SOURCE_USER,
            `★「${item.text}」当用户说的时 source 必须是 ${DEBT_PROMISE_SOURCE_USER}`,
        );
        assert.equal(
            item.asAssistant.source,
            DEBT_PROMISE_SOURCE_ASSISTANT,
            `★「${item.text}」当助手说的时 source 必须是 ${DEBT_PROMISE_SOURCE_ASSISTANT}`,
        );
        assert.notEqual(
            item.asUser.source,
            item.asAssistant.source,
            `★「${item.text}」两种身份的 source 必须不同（这是「两本」的意思）`,
        );
    }
});

test('★ task-126：显示标记只加在**用户说的**那一条上（助手那条一条都不许有）', () => {
    for (const item of SPEAKER_RESULTS) {
        assert.equal(
            item.asUser.flagMarkers,
            item.expectFlags,
            `★「${item.text}」当用户说的时，标记必须是「${item.expectFlags}」`,
        );
        assert.equal(
            item.asAssistant.flagMarkers,
            '',
            `★「${item.text}」当助手说的时，尾巴上不许有任何标记`,
        );
    }
});

test('★ task-126：两本互不判重 —— 助手那本拿的是**自己那本**的种子（用户那本挡不住它）', () => {
    // 造两本种子：用户那本一条、助手那本一条（内容**不同**，这样能看清种子各归各）。
    // ★ t230：两句都带将来时间词 —— 助手侧有精度闸，没时间词的句子根本过不了闸，
    //   这条用例要钉的是 G6 判重，不能被精度闸提前拦掉（否则断言是恒真的）。
    const existing = [
        { type: 'promise', content: '我明天把面板导出功能补上', evidence: '原话：「我明天把面板导出功能补上」', source: DEBT_PROMISE_SOURCE_USER },
        { type: 'promise', content: '我明天把清单发你', evidence: '原话：「我明天把清单发你」', source: DEBT_PROMISE_SOURCE_ASSISTANT },
    ];
    const groups = promiseKnownSeedGroups(existing);
    assert.ok(groups.user.includes('我明天把面板导出功能补上'), '★ 用户组必须含用户那本自己的种子');
    assert.ok(!groups.user.includes('我明天把清单发你'), '★★ 用户组不许含助手那本的种子');
    assert.ok(groups.assistant.includes('我明天把清单发你'), '★ 助手组必须含助手那本自己的种子');
    assert.ok(!groups.assistant.includes('我明天把面板导出功能补上'), '★★ 助手组不许含用户那本的种子');

    // 助手那本拿**自己**的种子判：同组内照旧判重（挡住）。
    const assistantSame = judgePromiseCapture('我明天把清单发你', {
        known: groups.assistant,
        book: PROMISE_BOOK_ASSISTANT,
    });
    assert.equal(
        assistantSame.passed,
        false,
        '★ 助手那本里同一句话不许记两遍（同组内照旧判重）',
    );

    // 助手那本判用户那本那句话：助手组的种子**没有**它 ⇒ 不挡（跨本不判重）。
    const assistantCross = judgePromiseCapture('我明天把面板导出功能补上', {
        known: groups.assistant,
        book: PROMISE_BOOK_ASSISTANT,
    });
    assert.equal(
        assistantCross.passed,
        true,
        '★★ 用户那本的那条不许挡住助手那本（两本互不判重）',
    );
});

// ══ ★★ task-137：纯函数层（口径钉在这里，端到端行为见 test/promise-two-books.test.mjs）══
//
// ★ 用户拍板（2026-12-06 原话）：
//   「只记承诺，但是呢，不必区分中文或者英文，因为我们这个插件也有可能有英文用户啊！
//     但是你说的思考过程不记也没有问题，只记录模型的回复的正文就好了」
//
// ★ 真机读数（docs/measurements/2026-12-06-pending-and-promise-batch-after.md）：
//   助手本误收的 4 条**全部**来自 `assistant/message` 的 reasoning 块 ——
//   会话日志实测块类型分布：reasoning 38 / tool-call 30 / text 8。

test('★ task-137：思考过程块认得出来（reasoning / thinking），正文块不算思考', () => {
    assert.equal(isThinkingContentPart({ type: 'reasoning', text: 'x' }), true, '★ reasoning 是思考');
    assert.equal(isThinkingContentPart({ type: 'thinking', text: 'x' }), true, '★ thinking 是思考');
    assert.equal(isThinkingContentPart({ type: 'text', text: 'x' }), false, '★ text 是正文');
    assert.equal(isThinkingContentPart({ type: 'tool-call', id: 'c1' }), false, '★ tool-call 不是思考');
    assert.equal(isThinkingContentPart('纯字符串'), false, '★ 纯字符串不是思考');
    assert.equal(isThinkingContentPart(null), false, '★ 空值不是思考');
    assert.ok(
        PROMISE_THINKING_BLOCK_TYPES.includes('reasoning'),
        '★ 思考块类型表里必须有 reasoning',
    );
});

test('★ task-137：只取「回复正文」—— 思考过程块被跳过，正文块留下（tool-call 没有正文就不留）', () => {
    const body = assistantReplyBodyText({
        message: {
            content: [
                { type: 'reasoning', text: '我明天把那个清单发你' },
                { type: 'tool-call', id: 'call-1', name: 'goal_todo' },
                { type: 'text', text: '我明天把那个报告发你' },
            ],
        },
    });
    assert.equal(
        body.includes('清单'),
        false,
        '★★ 思考过程里的那句不许进正文',
    );
    assert.ok(
        body.includes('报告'),
        `★ 正文里的那句必须在，实际是「${body}」`,
    );
    assert.equal(
        body.includes('call-1'),
        false,
        '★ tool-call 块没有正文，不该混进来',
    );
    assert.equal(
        assistantReplyBodyText({ message: { content: '不是数组' } }),
        '',
        '★ content 不是数组 ⇒ 空串（不许抛错）',
    );
    assert.equal(
        assistantReplyBodyText({}),
        '',
        '★ 没有 message ⇒ 空串',
    );
});

test('★ task-137：归一化可比对文本 —— 去掉空白与标点后两句话才比得出来', () => {
    assert.equal(
        promiseComparableText('我们明天把那个跑一下" already d3.'),
        '我们明天把那个跑一下alreadyd3',
        '★ 空白与标点都要去掉',
    );
    assert.equal(
        promiseComparableText('（共享）'),
        '共享',
        '★ 括号是标点 ⇒ 去掉；词还在（两边同一套归一化，比得出来就行）',
    );
});

test('★ task-137：引用账本里已有欠账的那句 ⇒ 判是「引用」；同一句原样再说一遍 ⇒ 不是引用', () => {
    const existing = ['我们明天把那个跑一下', '明天把那个（上一条说的边界情况）跑一下'];
    // ★ 真机原文（账本 d6）：模型在讨论账本里已有的那条，不是它自己的新承诺。
    assert.equal(
        promiseQuotesExistingDebt(
            '我们明天把那个跑一下" already d3. And this one: "以上都不是（现状）" queue it',
            existing,
        ),
        true,
        '★★ 真机那一句必须判成「引用已有欠账」',
    );
    assert.equal(
        promiseQuotesExistingDebt('我们明天把那个跑一下', existing),
        false,
        '★★ 同一句原样再说一遍不算引用（task-126：两本互不判重，两条都要记）',
    );
    assert.equal(
        promiseQuotesExistingDebt('我明天把那个报告发你', existing),
        false,
        '★ 与已有欠账无关的一句不算引用',
    );
    assert.equal(
        promiseQuotesExistingDebt('', existing),
        false,
        '★ 空句不算引用',
    );
});

test('★ task-137：找出「同文本的那一条已有欠账」（按 evidence 原话 / content 对，只在本子里找）', () => {
    const existing = [
        { id: 'd1', type: 'promise', content: '把面板导出功能补上', evidence: '原话：「我把面板导出功能补上」', source: 'model' },
        { id: 'd2', type: 'promise', content: '清单发你', evidence: '原话：「我把清单发你」', source: 'auto-assistant' },
    ];
    const byEvidence = promiseFindSeedEntry(existing, '我把面板导出功能补上', PROMISE_BOOK_USER);
    assert.equal(byEvidence?.id, 'd1', '★ 按 evidence 原话找得到');
    const byContent = promiseFindSeedEntry(existing, '清单发你', PROMISE_BOOK_ASSISTANT);
    assert.equal(byContent?.id, 'd2', '★ 按 content 找得到（且按本子分）');
    assert.equal(
        promiseFindSeedEntry(existing, '清单发你', PROMISE_BOOK_USER),
        null,
        '★★ 助手那本的那条不许在用户本子里被找到',
    );
    assert.equal(
        promiseFindSeedEntry(existing, '不存在的一句', PROMISE_BOOK_USER),
        null,
        '★ 找不到就是 null',
    );
});

test('★ task-137：标记补到已有那一条上 —— 不重复加，顺序固定（共享 → 无期限）', () => {
    assert.equal(
        promiseContentWithFlags('把面板导出功能补上', { shared: false, noDeadline: true }),
        '把面板导出功能补上（无期限）',
        '★ 没有期限 → 加（无期限）',
    );
    assert.equal(
        promiseContentWithFlags('我们把面板补上', { shared: true, noDeadline: false }),
        '我们把面板补上（共享）',
        '★ 集体承诺 → 加（共享）',
    );
    assert.equal(
        promiseContentWithFlags('我们把面板补上', { shared: true, noDeadline: true }),
        '我们把面板补上（共享）（无期限）',
        '★ 两个都有 → 顺序固定',
    );
    assert.equal(
        promiseContentWithFlags('把面板导出功能补上（无期限）', { shared: false, noDeadline: true }),
        '把面板导出功能补上（无期限）',
        '★★ 已有标记不许重复加',
    );
    assert.equal(
        promiseContentWithFlags('把面板导出功能补上（无期限）', { shared: true, noDeadline: true }),
        '把面板导出功能补上（共享）（无期限）',
        '★ 缺的标记要补上，顺序仍固定',
    );
    assert.equal(
        promiseContentWithFlags('把面板导出功能补上', { shared: false, noDeadline: false }),
        '把面板导出功能补上',
        '★ 没有标记 ⇒ content 一个字都不动',
    );
});

// ══ ★★ task-162：判据「举例句不记」的完整定义（本地确定性字符串规则）═══════
//
// ★ 病根（用户 2026-12-06 截图）：面板「未完结事项」里出现一条
//   「我们明天把那个跑一下→ 那一条带（共享）」，来源标签「机器从助手的话里抓到的承诺」——
//   那其实是助手在**给用户的验收清单里举的例子句**，不是它真许的承诺。
//
// ★ 判据（两条，满足任一即算举例句）：
//   ① 候选句**前面紧邻**举例引导词；
//   ② 候选句**整句被引号包住**且落在**列表项 / 示例语境**里。
//
// ★ 口径：候选句在原文里的**每一次出现**都得落在举例语境里才算举例句
//   （只要有一处不是 ⇒ 当它是真承诺，宁可多记一条也不误伤）。

test('★★ task-162：判据 ① —— 候选句前面紧邻举例引导词 ⇒ 判举例句', () => {
    const SENTENCE = '我们明天把那个跑一下';
    const LEADINS = ['比如说', '比如', '例如', '例：', '举个例子', '比方说'];
    for (const lead of LEADINS) {
        assert.equal(
            promiseIsExampleSentence(SENTENCE, `${lead}${SENTENCE}`),
            true,
            `★★ 「${lead}」紧挨着候选句 ⇒ 判举例句`,
        );
        // 中间隔一个标点也算紧邻（原文里常写成「比如说：」）。
        assert.equal(
            promiseIsExampleSentence(SENTENCE, `${lead}：${SENTENCE}`),
            true,
            `★★ 「${lead}」与候选句之间只隔标点 ⇒ 仍算紧邻`,
        );
    }
    // 英文引导词（大小写不敏感）。
    assert.equal(
        promiseIsExampleSentence('we will run that thing tomorrow', 'For example, we will run that thing tomorrow.'),
        true,
        '★★ 英文 "For example," ⇒ 判举例句',
    );
    assert.equal(
        promiseIsExampleSentence('we will run that thing tomorrow', 'e.g. we will run that thing tomorrow'),
        true,
        '★★ 英文 "e.g." ⇒ 判举例句',
    );
    // ★ 引导词**不紧邻**（中间还隔着别的字）⇒ 不算举例句。
    assert.equal(
        promiseIsExampleSentence(SENTENCE, `比如说这种情况：${SENTENCE}`),
        false,
        '★★ 引导词与候选句之间还隔着字 ⇒ 不算紧邻 ⇒ 不算举例句',
    );
});

test('★★ task-162：判据 ② —— 整句被引号包住 + 列表项/示例语境 ⇒ 判举例句', () => {
    const SENTENCE = '我们明天把那个跑一下';
    // 列表记号（同一行前面有）。
    for (const marker of ['-', '·', '①', '*']) {
        assert.equal(
            promiseIsExampleSentence(SENTENCE, `${marker} 「${SENTENCE}」`),
            true,
            `★★ 列表记号「${marker}」+ 引号 ⇒ 判举例句`,
        );
    }
    // 示例连接符（同一行里还有）。
    for (const connector of ['⇒', '→', '例如']) {
        assert.equal(
            promiseIsExampleSentence(SENTENCE, `「${SENTENCE}」${connector} 那一条带（共享）`),
            true,
            `★★ 示例连接符「${connector}」+ 引号 ⇒ 判举例句`,
        );
    }
    // ★ 只有引号、**没有**列表/示例语境 ⇒ 不算举例句（不许把「凡是带引号」都排掉）。
    assert.equal(
        promiseIsExampleSentence(SENTENCE, `他说「${SENTENCE}」`),
        false,
        '★★ 光有引号、没有列表/示例语境 ⇒ 不算举例句',
    );
});

test('★★ task-162：同一句措辞但不在举例语境里 ⇒ 不是举例句（不许误伤真承诺）', () => {
    const SENTENCE = '我们明天把那个跑一下';
    assert.equal(
        promiseIsExampleSentence(SENTENCE, SENTENCE),
        false,
        '★★ 光秃秃一句 ⇒ 是真承诺，不是举例句',
    );
    assert.equal(
        promiseIsExampleSentence(SENTENCE, `${SENTENCE}。`),
        false,
        '★★ 同一句带句末标点 ⇒ 是真承诺，不是举例句',
    );
    assert.equal(
        promiseIsExampleSentence(SENTENCE, `验收清单如下：\n- ${SENTENCE}\n- 第二项`),
        false,
        '★★ 列表项里**没被引号包住**的那一句 ⇒ 仍算真承诺',
    );
    // ★ 原文里根本没有这句 ⇒ 无从判断 ⇒ 不当举例句（宁可多记一条，也不漏记）。
    assert.equal(
        promiseIsExampleSentence(SENTENCE, '完全不相关的一段话'),
        false,
        '★★ 原文里找不到这句 ⇒ 不当举例句',
    );
    assert.equal(
        promiseIsExampleSentence('', '比如说随便什么'),
        false,
        '★ 空句不算举例句',
    );
});

test('★★ task-162：判据只作用在**助手本**之前 —— 六道闸的判定条件一个字没动', () => {
    // ★ 用户本那一份的闸判定与改动前完全一致（judgePromiseCapture 不看语境）。
    const SENTENCE = '我们明天把那个跑一下';
    const user = judgePromiseCapture(SENTENCE, { book: PROMISE_BOOK_USER });
    const assistant = judgePromiseCapture(SENTENCE, { book: PROMISE_BOOK_ASSISTANT });
    assert.equal(user.passed, true, '★★ 用户本这一句仍然判是（用户真说 = 用户真在许诺）');
    assert.equal(assistant.passed, true, '★★ 助手本这一句仍然判是（闸没被改弱）');
    assert.equal(user.source, DEBT_PROMISE_SOURCE_USER, '★ 用户本写 auto');
    assert.equal(assistant.source, DEBT_PROMISE_SOURCE_ASSISTANT, '★ 助手本写 auto-assistant');
});
