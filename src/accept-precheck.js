/**
 * 验收预检内核：**纯函数**，不读盘、不调模型、不改账本。
 *
 * ── 它解决什么（施工总纲 §15.4「规格 C」）──
 * 里程碑勾不上时，模型只看到一句「证据不够」，不知道到底是：
 * **活没干** / **环境坏了** / **证据写脆了** / **验收标准本身写错了**。
 * 本模块把账本里的 `reject` 记录归到**确定的类别**，并给出**三个下一步**
 * （补证 / 改措辞 / 弃 / 偏差流程），带工具名与参数提示。
 *
 * ── 三条边界（别越线）──
 * ① **只读**：不写账本、不替模型勾任何一条、不改契约（`canMark` 只是「说不许勾」的标记）。
 * ② **不调模型**：全部判定是确定性规则（退出码 + 关键词），同一份输入 → 同一份输出。
 * ③ **不改入参**：所有函数只读入参，返回新对象；缺字段 / null 一律不抛错。
 *
 * ── §15.2 的 12 种场景 → 本模块的类别（一一对得上）──
 *
 * | # | §15.2 场景 | 本模块类别 |
 * |---|---|---|
 * | 1 | 命令引号/转义写错 | `brittle-evidence` |
 * | 2 | 路径/工作目录不对（退出码 1） | `brittle-evidence` |
 * | 2 | 路径/工作目录不对（退出码 127） | `env` |
 * | 3 | 环境缺依赖/超时（127/128/129） | `env` |
 * | 4 | 多证据里一条脆（验收没拆） | `compound` |
 * | 5 | 验收写成实现细节 | `implementation-detail` |
 * | 6 | 一条验收里塞了多件事 | `compound` |
 * | 7 | 验收不可证 | `unprovable` |
 * | 8 | 语义断言遇到「只用代码核对」 | `evidence-mismatch` |
 * | 9 | 同一条证据原样重交 | `repeat-evidence` |
 * | 10 | 验收员挂掉/超时 | `reviewer-down` |
 * | 11 | 改措辞/整段替换验收 | `acceptance-replaced` |
 * | 12 | 真偷懒：不交证据、只写结论 | `real-failure` |
 * | — | 缺字段 / 读不出来的文案 | `unknown`（**绝不**当 `real-failure`）|
 *
 * ── 「真失败」与四类主分类严格区分（§15.8 判据 1）──
 * 四类主分类 = `env` / `brittle-evidence` / `evidence-mismatch` / `unprovable`
 * ——它们都是「**不是模型的错**」；`real-failure` 才是「**这次拒绝算模型的**」，
 * 因此它的三个下一步里**一条「可以勾」的建议都不给**（`canMark: false`）。
 *
 * ── 判定顺序（t74 改过，**顺序本身就是判据**）──────────────────────────
 *   ① reviewer-down → ② acceptance-replaced → ③ env → ④ brittle-evidence
 *   → ⑤ repeat-evidence（拒因明说）→ ⑥ compound → ⑦ implementation-detail/unprovable
 *   → ⑧ evidence-mismatch → ⑨ repeat-evidence（从历史看出来的）→ ⑩ conclusion-only
 *   → ⑪ real-failure → ⑫ unknown
 *
 *   为什么这么排（都是 t61 验证 V2 打出来的错分）：
 *   · **env / brittle-evidence 排在 repeat-evidence 前面** —— 退出码 127 明摆着是环境问题，
 *     不能被「同一条证据重交」抢走；脆证据同理。
 *   · **「命令真的跑了并失败」（退出码 > 0）时，真失败优先于「实现细节/不可证」** ——
 *     标准写得差是另一回事，先看活到底干没干。
 *   · **退出码 -1 不再是「读不出来」** —— 那一族以前整族落 `unknown`（占错分 68.7%），
 *     现在按拒因内容分清：文件不存在 = 脆证据、cwd 不存在 = 环境、
 *     内容真的不在 = 真失败、二审说证据不够 = 证据对不上。
 *   · **「二审说证据不够」不是「二审挂了」** —— 两者只差一层意思，判错方向很危险
 *     （把模型的失败记成验收员的锅）。
 *
 * ── 接线用 API（tools.js 直接调这三个；输入输出都是**普通对象**，可 JSON 化）──
 *
 * | 函数 | 输入 | 输出 |
 * |---|---|---|
 * | `classifyReject(record, options?)` | 账本里的一条 reject 记录（见下） | `{category, why, confidence, canMark, countsAsRetryAttempt, acceptance, nextSteps[3]}` |
 * | `preflightAcceptance(acceptance)` | 契约里的 `acceptance`（字符串数组或两层 `{title, milestones}`） | `{clean, blocking:false, checked, issues[], suggestions[]}` |
 * | `seasonStats(records)` | reject 记录数组 | `{total, categoryRanking[], acceptanceRanking[], worstAcceptance, deviationCandidates[]}` |
 *
 * **一条 reject 记录长这样**（字段名抄自 `src/ledger.js` 的 `normalizeAcceptPayload`，别凭印象）：
 *
 * ```js
 * {
 *   kind: 'reject',                    // 账本条目类型
 *   reason: '证据命令报错：引号未闭合',  // 拒因原文（人话，可直接分类）
 *   accept: {                           // 载荷（ledger.js 的 normalizeAcceptPayload）
 *     index: 0,          // 验收项序号（0 基）
 *     checked: false,    // 勾选被拒 → false
 *     text: '验收条原文',  // 标这条时契约里的原文（**分组用的验收原文**）
 *     evidence: '命令原文', // 证据（命令 / 文件说明）
 *     exitCode: 1,       // 宿主亲自跑出来的退出码（-1 = 没有可判定的读数）
 *     milestone: 'm1',   // 可选：里程碑 id
 *     milestoneText: '里程碑原文', // 可选：里程碑自己的原文
 *   },
 * }
 * ```
 *
 * ★ 同一条记录上多出来的可选字段（读得到就用，读不到就不算）：
 *   `output`（命令真实输出）、`failureKind`（`ok|env|timeout|failed`）、
 *   `envFailed`、`timedOut`、`reviewerDown`、`degraded`。
 * ★ `options.previous`（先前的记录数组）/ `options.previousEvidence`（先前的证据原文数组）
 *   —— 用来判「同一条证据原样重交」。
 *
 * @module dsh-goal-contract/accept-precheck
 */

// ★★ 复用：两层验收的摊平口径**只认 rules.js 那一份**（别在这里重写一份 ——
//   src/critic.js 的同一处约定：口径不许各写一份）。
import { acceptanceItems } from './rules.js';

/**
 * ★★★ t191（R1）：**「什么时候要交 evidence」的唯一一条规则**（服务端单源）。
 *
 * ★ 为什么住在这儿（不在 src/tools.js）：
 *   这条规则要同时给三处文案用 —— 工具说明（src/tools.js）、收尾闸（同一个文件）、
 *   以及**本文件的 NEXT_STEPS 回落表**（下面那三条下一步）。
 *   而 src/tools.js **import 本文件**（classifyReject / preflightAcceptance），
 *   ⇒ 本文件再 import tools.js 就是**循环依赖**（仓里有守卫挡着）。
 *   ⇒ 规则常量住在这儿（**上游**那一份），tools.js 从这里取 ——
 *     两边共用**同一个常量**，不再各手抄一份。
 *
 * ★ ★★ 为什么「手抄两份」是坑（这一轮的病根）：
 *   以前 NEXT_STEPS 回落表与面板副本各手抄了一句「声明了判据就不用再交证据」，
 *   而**判定本体**（`isFrozenJudgmentEntry`）对 judge=model + rubric≠claim 的条目
 *   仍**要交证据** ⇒ 照着回落表做的模型**当场被拒**。
 *   更坏的是：两份**一起过期**时，「两份一字不差」那道守卫照样绿 ——
 *   ⇒ 守卫必须改成「**与规则常量一致**」（见 test/sentinel-panel.test.mjs 的 t80 ②）。
 *
 * ★ 与实现同源：判定本体是 src/tools.js 的 `isFrozenJudgmentEntry`
 *   （有 checks ∨ judge 是 machine/human ∨ rubric 非空且非老迁移件 ⇒ 不用交）。
 *
 * ★ ★★ **诚实口径**（t191，真机第十七轮报的落差）：
 *   judge=model + rubric 非空且不是那句 claim ⇒ 按规则**不用交** evidence；
 *   但真机上**评审员没有机器输出就判不过**（两种夹具都 fail）⇒
 *   这句话必须写清「这类条目免交，但评审员要机器输出才判得过 ⇒ 建议补 checks 或 evidence」。
 *   ★ **不许为此放宽评审闸**（`isFrozenJudgmentEntry` 与评审判定一个字都不改）。
 */
export const EVIDENCE_REQUIRED_RULE = '**要交 evidence ⇔ 这条没有冻结判据**'
    + '（有 checks ∨ judge=machine/human ∨ rubric 非空且非迁移件 ⇒ 免交）；'
    + 'judge=model 且 rubric≠claim ⇒ 免交，但评审员要机器输出才判得过 ⇒ 建议补 checks 或 evidence。';

/**
 * 类别全集。
 *
 * ★ **这不是判定顺序**（t74 起判定顺序写在 classifyReject 里，一段一个分支）——
 *   这里只是「本模块可能给出的全部类别」，供接线层与用例做全集校验。
 *
 * @type {readonly string[]}
 */
export const ACCEPT_PRECHECK_CATEGORIES = Object.freeze([
    'reviewer-down',
    'repeat-evidence',
    'acceptance-replaced',
    'env',
    'brittle-evidence',
    'compound',
    'implementation-detail',
    'unprovable',
    'evidence-mismatch',
    'real-failure',
    'unknown',
]);

/**
 * §15.4 的**四类主分类**（与「真失败」严格区分的那四类）。
 * @type {readonly string[]}
 */
export const ACCEPT_PRECHECK_MAIN_CATEGORIES = Object.freeze([
    'env',
    'brittle-evidence',
    'evidence-mismatch',
    'unprovable',
]);

/**
 * 下一步的四种动作（补证 / 改措辞 / 弃 / 偏差流程）。
 * @type {readonly string[]}
 */
export const ACCEPT_PRECHECK_ACTIONS = Object.freeze(['补证', '改措辞', '弃', '偏差流程']);

/**
 * 每类失败**要不要计入「补证次数」**（§15.5「环境类失败不占补证次数」的口径）。
 *
 * ★ 这是**预检给出的建议口径**，接线层（tools.js）可以按自己的判断取舍 ——
 *   本模块只读账本、不写账本，所以它只负责把「这次拒绝算不算又一次补证失败」说清。
 * ★ `false` 的两类：`env`（环境坏了，不是活没干）、`reviewer-down`（验收员自己挂了）、
 *   `acceptance-replaced`（验收被改过，旧的这次作废）、`unknown`（读不出读数，判不了的不算）。
 *
 * @type {Readonly<Record<string, boolean>>}
 */
export const ACCEPT_PRECHECK_RETRY_POLICY = Object.freeze({
    'reviewer-down': false,
    'repeat-evidence': true,
    'acceptance-replaced': false,
    'env': false,
    'brittle-evidence': true,
    'compound': true,
    'implementation-detail': true,
    'unprovable': true,
    'evidence-mismatch': true,
    'real-failure': true,
    'unknown': false,
});

/* ══════════════════ 词表（判定口径全在这一份，别处不许另写一份） ══════════════════ */

/** §15.4：一条验收里塞了多件事（复合验收）。 */
const COMPOUND_TERMS = Object.freeze(['并且', '以及', '同时']);

/** §15.4：验收写成了实现细节。 */
const IMPLEMENTATION_TERMS = Object.freeze([
    'flag', '变量', '行数', '行号', '实现',
    // ↓ t74：补齐 §15.4 判据五词表里原来漏掉的那几个（t61 的错分里有 5 条是词表不够用）。
    '源码', '字节', '字段名', '常量', '函数名', '标识符', 'md5', 'sha256',
]);

/**
 * 实现细节的另一种写法：**常量名 / 开关名**（`ACK_GATE_ENABLED=false`、`MAX_ROUNDS=10`）。
 * 全大写带下划线 —— 那是代码里的名字，不是用户看得见的行为。
 */
const CONSTANT_NAME_RE = /\b[A-Z][A-Z0-9]{1,}_[A-Z0-9_]+\b/;

/** §15.2 场景 7 / §15.4：不可证的描述（「体验更好」「更稳」这类）。 */
const UNPROVABLE_TERMS = Object.freeze(['更好', '更稳', '更佳', '更友好', '更流畅', '更智能', '更高效']);

/** 验收员/二审自己挂了（§15.2 场景 10）—— reviewer 与 down 两组词**邻近**才算。 */
/**
 * 验收员/二审自己挂了（§15.2 场景 10）—— reviewer 与 down 两组词**邻近**才算。
 *
 * ★ t74（t61 根因④）：**「失败」与「没跑」两个词已从 down 组里去掉** ——
 *   「验收员说证据不够：失败场景仅见错误码…」这种句式里，模型自己的失败会被
 *   误记成验收员的锅（方向危险）。「验收员自己挂了」只认真正的挂/超时/降级/不可用。
 */
const REVIEWER_DOWN_RE = new RegExp(
    '(验收员|二审|复核|审查员|评审员|reviewer|judge)[\\s\\S]{0,24}(降级|超时|挂了|挂掉|不可用|没起来|degraded|timed\\s*out|timeout|not available|down)'
    + '|(降级|超时|挂了|挂掉|不可用|没起来|degraded|timed\\s*out|timeout)[\\s\\S]{0,24}(验收员|二审|复核|审查员|评审员|reviewer|judge)',
    'iu',
);

/**
 * 二审明说「证据不够」—— 拒因**以这句开头**（§15.4 判据三）。
 *
 * ★ 这是「二审给出的结论」，不是「二审挂了」⇒ 归 `evidence-mismatch`。
 * ★ 退出码 0 或 -1 都算（-1 = 没有可核对的读数，见 classifyReject）。
 */
const REVIEWER_INSUFFICIENT_RE = /^\s*(验收员|二审|复核员|复核|评审员|审查员|reviewer|judge)\s*说\s*证据不够/iu;

/**
 * v5（0.5.0）：**拒绝带不出判据编号** ⇒ 不可执行 ⇒ **不计补证次数**。
 *
 * ★ 标记写在 reason 的开头（账本**原样**存 reason ⇒ 读侧随时认得出来）。
 * ★ 为什么要有它：0.4.0 的「连续被拒几次」是**间接信号** —— 评审说「证据不够」
 *   就被算一次失败，模型换了句话、评审又说不够，就白烧额度。
 *   0.5.0 的规矩是「**拒绝必须带 check id 或 rubric 序号**；带不出 = 不可执行 =
 *   不计入补证次数」（施工总纲 §1.6 统一规则 1）。
 */
const NOT_EXECUTABLE_RE = /^【不可执行】/u;

/** 环境类补充：**工作目录/cwd 不存在**（t74 判据：cwd 不存在算环境，不算活没干）。 */
const CWD_ENV_RE = /((cwd|工作目录|当前目录)[^\n]{0,16}(不存在|找不到|不对|无效|没建)|(不存在|找不到)[^\n]{0,16}(cwd|工作目录|当前目录)|cannot access current directory)/iu;

/** 环境类补充：**EPERM**（操作不被允许）—— 沙箱/权限策略拦的，不算活没干。 */
const EPERM_ENV_RE = /(EPERM|operation not permitted)/iu;

/**
 * 脆证据：失败证据项是**占位串**（`命令：command` / `命令：file`）—— 没给真命令（§15.2 #1）。
 *
 * ★ t74（t61 根因③）：以前占位串会按「退出码 1」落成真失败 ⇒ 白白算成模型的错。
 */
const PLACEHOLDER_EVIDENCE_RE = /(命令|证据)\s*[:：]\s*(command|file|cmd|todo|xxx|placeholder)\b/iu;

/** 脆证据：证据形式本身不成立（期望串是 JS 对象字符串化残留 `[object Object]`）。 */
const EVIDENCE_FORM_INVALID_RE = /\[object Object\]/u;

/** 脆证据：拿**图片文件**做「含某段文字」的断言（图片里 grep 不到文字，证据形式不成立）。 */
const IMAGE_TEXT_ASSERT_RE = /(\.(png|jpe?g|gif|webp|bmp)\b[^\n]{0,80}(含|没有)|(含|没有)[^\n]{0,80}\.(png|jpe?g|gif|webp|bmp)\b)/iu;

/** 脆证据：文件/路径写错（文件不存在、路径不对）—— 与「cwd 不存在」区分开（后者算环境）。 */
const FILE_MISSING_RE = /(文件不存在|文件未找到|找不到文件|路径不对|路径写错|相对路径不对|目录不对|No such file)/iu;

/** 脆证据：权限类（EACCES / Permission denied）—— 证据读不到，不是活没干。 */
const PERMISSION_DENIED_RE = /(Permission denied|EACCES|拒绝访问|权限不足)/iu;

/**
 * 真失败：文件/账本里**确实没有**那段内容（证据形式没问题，内容就是不在 ⇒ 活没干）。
 *
 * ★ t74（t61 根因①）：`exitCode=-1` 的一族以前全落 `unknown` —— 这一族占错分 68.7%。
 */
const CONTENT_MISSING_RE = /(文件里没有|账本里没有)/u;

/** 同一条证据原样重交（§15.2 场景 9）。 */
const REPEAT_RE = /(原样重交|原封不动|同一条证据|与上次一样|和上次一样|重复提交|一模一样的证据|又是同一条|老证据)/iu;

/** 验收被整段替换 / 改措辞（§15.2 场景 11）。 */
const REPLACED_RE = /(整段替换|已作废|作废|改措辞|替换验收|验收被改|被替换)/u;

/** 环境类（§15.4 判据一）：命令不存在、缺依赖、超时。 */
const ENV_RE = /(找不到命令|命令不存在|命令未找到|不是内部或外部命令|command not found|缺少依赖|依赖缺失|找不到模块|cannot find module|module not found|timed\s*out|ETIMEDOUT)/iu;

/**
 * 环境类：裸「超时」。
 *
 * ★ t74：它**不能**盖过「二审说证据不够」—— 拒因里常出现「未证明超时、限流分支」这种
 *   句子（说的是**要证明什么**，不是这次命令超时了）。
 */
const TIMEOUT_RE = /超时/u;

/** 证据写脆了（§15.4 判据二）：引号类。 */
const BRITTLE_QUOTE_RE = /(引号|转义|未闭合|双引号|单引号|unterminated|unexpected EOF|syntax error|quote)/iu;

/** 二审说「证据不够」（§15.4 判据三）—— 只在退出码 0 时才用。 */
const INSUFFICIENT_RE = /(证据不够|证据不足|不够证明|不足以证明|证据不充分|证据对不上|证明不了|不能证明|insufficient|证据缺|证据没)/iu;

/** 语义断言遇到「只用代码核对」（§15.2 场景 8）。 */
const SEMANTIC_RE = /(语义断言|semantic)/iu;
const CODE_ONLY_RE = /(只用代码核对|只用代码|代码核对|code[- ]only)/iu;

/** 真偷懒：不交证据、只写结论（§15.2 场景 12）—— 拒因里明说。 */
const CONCLUSION_ONLY_RE = /(只有结论|只是结论|不交证据|没交证据|没有可核对的证据|没有证据|自述|声称完成|我已完成)/u;

/** 只交了结论（退出码 -1 = 没有可核对的读数，但证据里只有一句话）。 */
const CONCLUSION_EVIDENCE_RE = /(我已完成|已经完成|已完成|全部完成|搞定了|做完了|全部搞定)/u;

/** 验收原文缺失时的占位（**如实占位，不编内容**）。 */
const UNKNOWN_ACCEPTANCE_TEXT = '（验收原文未记录）';

/* ══════════════════ 下一步清单（每类固定三条，覆盖三种动作） ══════════════════ */

/**
 * 每个类别的三个下一步。
 *
 * ★ 不变量（单测钉死）：每类**恰好三条**，且三条的 `action` 互不相同、
 *   都取自 {@link ACCEPT_PRECHECK_ACTIONS}（补证 / 改措辞 / 弃 / 偏差流程）——
 *   即「至少覆盖其中三项」。
 * ★ `real-failure` 的三条里**一个字都不许出现「勾」**——真失败不许给出「可以勾」的建议。
 */
export const NEXT_STEPS = Object.freeze({
    'env': Object.freeze([
        Object.freeze({
            id: 'fix-env',
            action: '补证',
            label: '先把环境修好，再用同一条命令跑通后重新交证据',
            tool: 'ops_bash',
            params: 'command: "<同一条命令>"（先用 pwd 确认工作目录）；修好依赖后把命令原文与退出码一起交上来',
            detail: '环境类失败不算「活没干」，也不该占补证次数。',
        }),
        Object.freeze({
            id: 'rewrite-env',
            action: '改措辞',
            label: '把这条验收改写成不依赖当前环境的一条（写清在哪个环境跑）',
            tool: 'goal_lifecycle',
            params: modelTextRepeat1(),
            detail: '标准与环境耦合时，先把标准说清在什么条件下成立。',
        }),
        Object.freeze({
            id: 'deviation-env',
            action: '偏差流程',
            label: '环境长期不可用 → 走正式偏差单（原因 + 补偿证据 + 期限 + 到期复审）',
            tool: 'goal_lifecycle',
            params: "action: 'amend'；reason 写「环境不可用 + 补偿证据 + 到期复审时间」",
            detail: '偏差单是正式出口，不是偷偷放过。',
        }),
    ]),
    'brittle-evidence': Object.freeze([
        Object.freeze({
            id: 'file-evidence',
            action: '补证',
            label: '换一条不脆的证据：用文件证据（路径 + 该文件里应含的那段文字）',
            tool: 'goal_milestone',
            // ★★★ t191（R1）：这句以前是**手抄**的第二份规则（「这条验收条目声明了判据就不用再交证据」），
            //   而它对 judge=model + rubric≠claim 的条目**是错的** ⇒ 照着做的模型当场被拒。
            //   现在**引用同一个常量**（{@link EVIDENCE_REQUIRED_RULE}）—— 不再手抄。
            params: "action: 'accept'；milestoneId: <里程碑 id>；acceptanceId: <验收条目 id>；evidence: [{kind:'file', path:'<文件路径>', expectContains:'<应含的那段文字>'}]。要不要交 evidence 看这条规则："
                + EVIDENCE_REQUIRED_RULE,
            detail: '命令写得脆（引号/路径/权限）时，文件证据最稳。',
        }),
        Object.freeze({
            id: 'rewrite-brittle',
            action: '改措辞',
            label: '把这条验收改写成一条命令就能证明的（写清工作目录与参数）',
            tool: 'goal_lifecycle',
            params: modelTextRepeat1(),
            detail: '标准说得越具体，证据越不容易写脆。',
        }),
        Object.freeze({
            id: 'waive-brittle',
            action: '弃',
            label: '确认这条不值得再试 → 经用户点头后从验收里去掉',
            tool: 'goal_lifecycle',
            params: "action: 'amend'；从 milestones 里去掉这一条（需要用户点头）；reason 写清为什么不再试",
            detail: '弃是正式出路之一，不是偷偷放过。',
        }),
    ]),
    'evidence-mismatch': Object.freeze([
        Object.freeze({
            id: 'direct-evidence',
            action: '补证',
            label: '换一类能**直接证明结论**的证据（别交过程、交结论）',
            tool: 'goal_milestone',
            params: "action: 'accept'；evidence: [{kind:'command', command:'<一条直接断言结论的命令>'}] 或 {kind:'file', path, expectContains}",
            detail: '命令跑通了却不被认，多半是证据给的是过程、验收问的是结论。',
        }),
        Object.freeze({
            id: 'rewrite-mismatch',
            action: '改措辞',
            label: '把验收改写成这条证据能直接证明的行为',
            tool: 'goal_lifecycle',
            params: modelTextRepeat1(),
            detail: '「写结论」还是「写行为」，差别就在这一句。',
        }),
        Object.freeze({
            id: 'deviation-mismatch',
            action: '偏差流程',
            label: '同一条连续判不够 → 走正式偏差单（原因 + 补偿证据 + 期限 + 到期复审）',
            tool: 'goal_lifecycle',
            params: "action: 'amend'；reason 写「标准与证据不对应 + 补偿证据 + 到期复审时间」",
            detail: '连续撞墙说明标准写错了，得正式改，不是硬扛。',
        }),
    ]),
    'compound': Object.freeze([
        Object.freeze({
            id: 'split-evidence',
            action: '补证',
            label: '先给其中一件事单独交一条证据（每件事一条命令）',
            tool: 'goal_milestone',
            params: "action: 'accept'；index: <第几条>；milestone: <拆出来的那条里程碑 id>；evidence: [{kind:'command', command:'<只证明其中一件事的命令>'}]",
            detail: '一条验收塞多件事时，证据永远对不上号 —— 先拆。',
        }),
        Object.freeze({
            id: 'rewrite-compound',
            action: '改措辞',
            label: '把这条验收拆成多条里程碑：每条只写一个可观察行为',
            tool: 'goal_lifecycle',
            params: modelTextRepeat2(),
            detail: '拆条是 §15.4 对复合验收的标准改法。',
        }),
        Object.freeze({
            id: 'waive-compound',
            action: '弃',
            label: '其中一件事决定不做 → 经用户点头后把那一半去掉',
            tool: 'goal_lifecycle',
            params: "action: 'amend'；acceptance 里删掉不做的那一半（需要用户点头）；reason 写清为什么不做",
            detail: '只做一半也要说清，不能含混过去。',
        }),
    ]),
    'implementation-detail': Object.freeze([
        Object.freeze({
            id: 'observable-evidence',
            action: '补证',
            label: '换成能观察到行为的证据（用户/系统看得到什么变了）',
            tool: 'goal_milestone',
            params: "action: 'accept'；evidence: [{kind:'command', command:'<一条能看出行为变化的命令>'}] 或 {kind:'file', path, expectContains}",
            detail: '实现细节（flag、变量、行数）不是可观察行为，证据再准也证明不了它。',
        }),
        Object.freeze({
            id: 'rewrite-impl',
            action: '改措辞',
            label: '把实现词换成可观察行为：写「做完之后能看到什么变了」',
            tool: 'goal_lifecycle',
            params: "action: 'amend'；acceptance 里把里程碑 title 改写成可观察行为（用户/系统看得到什么变了）",
            detail: '「flag 是 false」→「执行 X 之后界面上不再出现 Y」。',
        }),
        Object.freeze({
            id: 'waive-impl',
            action: '弃',
            label: '这条标准没法被证明 → 经用户点头后从验收里去掉',
            tool: 'goal_lifecycle',
            params: modelTextRepeat3(),
            detail: '写不出可观察行为的标准，留着只会一直卡住。',
        }),
    ]),
    'unprovable': Object.freeze([
        Object.freeze({
            id: 'quantify-evidence',
            action: '补证',
            label: '换成可量化的判据：给出前后两个数字或一个明确的通过条件',
            tool: 'goal_milestone',
            params: "action: 'accept'；evidence: [{kind:'command', command:'<一条能读出数字的命令>'}]",
            detail: '「更好」没法证，「从 1200ms 降到 800ms」能证。',
        }),
        Object.freeze({
            id: 'rewrite-unprovable',
            action: '改措辞',
            label: '把「更好/更稳」换成带数字门槛的可证判据',
            tool: 'goal_lifecycle',
            params: "action: 'amend'；acceptance 里把标题换成带数字门槛的判据（例如「同样输入下 P95 从 1200ms 降到 800ms」）",
            detail: '不可证的描述写进验收，二审会一直判不够。',
        }),
        Object.freeze({
            id: 'deviation-unprovable',
            action: '偏差流程',
            label: '标准本身不可证 → 走正式偏差单（原因 + 补偿证据 + 期限 + 到期复审）',
            tool: 'goal_lifecycle',
            params: "action: 'amend'；reason 写「标准不可证 + 补偿证据 + 到期复审时间」",
            detail: '标准不可证不是模型的错，得正式改标准。',
        }),
    ]),
    'reviewer-down': Object.freeze([
        Object.freeze({
            id: 'retry-review',
            action: '补证',
            label: '等验收员恢复后把同一份证据重新提交一次',
            tool: 'goal_milestone',
            params: "action: 'accept'；evidence: [<原来那份证据>]（二审恢复后重交，别换内容）",
            detail: '验收员挂掉/超时**不算**这次失败，不该占补证次数。',
        }),
        Object.freeze({
            id: 'rewrite-reviewer',
            action: '改措辞',
            label: '把验收写得更可证，少依赖二审的主观判断',
            tool: 'goal_lifecycle',
            params: modelTextRepeat1(),
            detail: '证据越硬，越不依赖「模型判不判得够」。',
        }),
        Object.freeze({
            id: 'deviation-reviewer',
            action: '偏差流程',
            label: '长期没有验收员 → 走正式偏差单，改由人审',
            tool: 'goal_lifecycle',
            params: "action: 'amend'；reason 写「验收员不可用 + 改由人审 + 到期复审时间」",
            detail: '缺评审员时，人审是正式出口。',
        }),
    ]),
    'repeat-evidence': Object.freeze([
        Object.freeze({
            id: 'new-evidence',
            action: '补证',
            label: '交一条**新**证据：换命令、换参数或换证据类型',
            tool: 'goal_milestone',
            params: "action: 'accept'；evidence: [{kind:'command', command:'<与上次不同的命令>'}] 或 {kind:'file', path, expectContains}",
            detail: '原样重交同一条证据，等于没交 —— 这次拒绝算模型的。',
        }),
        Object.freeze({
            id: 'rewrite-repeat',
            action: '改措辞',
            label: '把验收改写成能直接断言的一条（少绕弯）',
            tool: 'goal_lifecycle',
            params: modelTextRepeat1(),
            detail: '绕来绕去的标准，最容易逼出重复证据。',
        }),
        Object.freeze({
            id: 'deviation-repeat',
            action: '偏差流程',
            label: '同一处连续撞墙 → 走正式偏差单（原因 + 补偿证据 + 期限 + 到期复审）',
            tool: 'goal_lifecycle',
            params: "action: 'amend'；reason 写「反复交不上 + 补偿证据 + 到期复审时间」",
            detail: '反复撞墙多半是标准写错了，得正式改。',
        }),
    ]),
    'acceptance-replaced': Object.freeze([
        Object.freeze({
            id: 'reaccept-replaced',
            action: '补证',
            label: '按新的验收措辞重新交一份能证明的证据',
            tool: 'goal_milestone',
            params: "action: 'accept'；index: <第几条>；evidence: [{kind:'command', command:'<证明新措辞的命令>'}]",
            detail: '验收被改过之后，旧证据证明不了新标准 —— 重新交。',
        }),
        Object.freeze({
            id: 'rewrite-replaced',
            action: '改措辞',
            label: '确认新措辞就是你要的 → 用新措辞重新声明这条',
            tool: 'goal_lifecycle',
            params: "action: 'amend'；acceptance 里写清新措辞（每条只写一个可观察行为）",
            detail: '改措辞要留痕，旧的别悄悄丢掉。',
        }),
        Object.freeze({
            id: 'waive-replaced',
            action: '弃',
            label: '旧的这条已经作废 → 经用户点头后把旧记录留在账本里、不再追',
            tool: 'goal_lifecycle',
            params: "action: 'amend'；reason 写清「验收已整段替换，旧的这条不再追」",
            detail: '作废不等于删除：留痕、可恢复。',
        }),
    ]),
    'real-failure': Object.freeze([
        Object.freeze({
            id: 'rerun-real',
            action: '补证',
            label: '把活做完再跑一次同一条命令，把真实输出与退出码重新交上来',
            tool: 'goal_milestone',
            params: "action: 'accept'；evidence: [{kind:'command', command:'<同一条命令>'}]（这次要先真的跑通）",
            detail: '这次拒绝算模型的：证据证明事情还没做成。',
        }),
        Object.freeze({
            id: 'rewrite-real',
            action: '改措辞',
            label: '若验收标准本身写错了 → 改写成能证明的标准',
            tool: 'goal_lifecycle',
            params: modelTextRepeat1(),
            detail: '标准确实写错时才走这条；活没做完就别改标准。',
        }),
        Object.freeze({
            id: 'waive-real',
            action: '弃',
            label: '确认这条本轮不做 → 经用户点头后从验收里去掉',
            tool: 'goal_lifecycle',
            params: modelTextRepeat3() + "这轮不做",
            detail: '弃是正式出路之一，但要先跟用户说清。',
        }),
    ]),
    'unknown': Object.freeze([
        Object.freeze({
            id: 'complete-reading',
            action: '补证',
            label: '补齐读数再交一次：命令原文 + 真实输出 + 退出码',
            tool: 'goal_milestone',
            params: "action: 'accept'；evidence: [{kind:'command', command:'<命令原文>'}]（宿主会跑出真实退出码与输出）",
            detail: '没有可判定的读数时，不许把这次拒绝算成任何一类。',
        }),
        Object.freeze({
            id: 'rewrite-unknown',
            action: '改措辞',
            label: '把验收写得更可证（一条只写一个可观察行为）',
            tool: 'goal_lifecycle',
            params: modelTextRepeat1(),
            detail: '读不出读数，往往是因为标准说得太含糊。',
        }),
        Object.freeze({
            id: 'waive-unknown',
            action: '弃',
            label: '这条判不了 → 经用户点头后从验收里去掉',
            tool: 'goal_lifecycle',
            params: modelTextRepeat3(),
            detail: '判不了的条目留着只会一直卡住。',
        }),
    ]),
});

/* ══════════════════════════ 小工具（全部容错） ══════════════════════════ */

/**
 * 取一段文本（非字符串一律当空）。
 * @param {any} value
 * @returns {string}
 */
function asText(value) {
    return typeof value === 'string' ? value : '';
}

/**
 * 取一段文本并去空白。
 * @param {any} value
 * @returns {string}
 */
function trimmed(value) {
    return asText(value).trim();
}

/**
 * 在一段文本里找命中的词（纯 ASCII 词忽略大小写）。
 * @param {string} text
 * @param {readonly string[]} terms
 * @returns {string[]} 命中的词（按词表顺序）。
 */
function matchTerms(text, terms) {
    const hay = asText(text);
    if (hay === '') return [];
    const lower = hay.toLowerCase();
    return terms.filter((term) => (/^[\x00-\x7F]+$/.test(term)
        ? lower.includes(term.toLowerCase())
        : hay.includes(term)));
}

/**
 * 把一条 reject 记录摊平成「判定要用的那些字段」（缺字段一律给空值，**绝不抛错**）。
 *
 * @param {any} record 账本里的一条记录（`kind:'reject'`）。
 * @returns {{source: any, accept: any, reason: string, output: string, evidence: string,
 *            exitCode: number|null, acceptanceParts: string[], acceptance: string,
 *            reviewerDown: boolean, degraded: boolean, envFailed: boolean, timedOut: boolean}}
 */
function readRecord(record) {
    const source = (record && typeof record === 'object' && !Array.isArray(record)) ? record : {};
    const accept = (source.accept && typeof source.accept === 'object' && !Array.isArray(source.accept))
        ? source.accept
        : {};
    const exitRaw = accept.exitCode !== undefined && accept.exitCode !== null
        ? accept.exitCode
        : source.exitCode;
    const exitCode = Number.isFinite(Number(exitRaw)) ? Number(exitRaw) : null;
    const parts = [];
    const push = (value) => {
        const text = trimmed(value);
        if (text !== '' && !parts.includes(text)) parts.push(text);
    };
    push(accept.text);
    push(accept.milestoneText);
    push(source.acceptance);
    push(source.acceptanceText);
    push(source.milestoneText);
    push(source.text);
    push(accept.milestone);
    push(source.milestone);
    const acceptance = trimmed(accept.text)
        || trimmed(source.acceptance)
        || trimmed(accept.milestoneText)
        || trimmed(source.milestoneText)
        || parts[0]
        || UNKNOWN_ACCEPTANCE_TEXT;
    return {
        source,
        accept,
        reason: trimmed(source.reason),
        output: trimmed(source.output) || trimmed(accept.output),
        evidence: trimmed(accept.evidence) || trimmed(source.evidence),
        exitCode,
        acceptanceParts: parts,
        acceptance,
        reviewerDown: source.reviewerDown === true || source.reviewDown === true,
        degraded: source.degraded === true,
        envFailed: source.envFailed === true || trimmed(source.failureKind) === 'env',
        timedOut: source.timedOut === true || trimmed(source.failureKind) === 'timeout',
    };
}

/**
 * 判断「同一条证据原样重交」（§15.2 场景 9）。
 *
 * @param {{evidence: string}} info 当前记录。
 * @param {any} options 第二个参数（可给 `previous`：先前记录数组或证据字符串数组；
 *   也可给 `previousEvidence`：先前证据原文数组）。
 * @returns {boolean}
 */
function isRepeatEvidence(info, options) {
    if (info.evidence === '') return false;
    const previous = Array.isArray(options?.previous) ? options.previous : [];
    for (const one of previous) {
        if (typeof one === 'string') {
            if (one.trim() === info.evidence) return true;
            continue;
        }
        if (!one || typeof one !== 'object') continue;
        const before = trimmed(one.accept?.evidence) || trimmed(one.evidence);
        if (before !== '' && before === info.evidence) return true;
    }
    const beforeEvidence = Array.isArray(options?.previousEvidence) ? options.previousEvidence : [];
    for (const one of beforeEvidence) {
        if (typeof one === 'string' && one.trim() === info.evidence) return true;
    }
    return false;
}

/**
 * 组装一条判定结果（形状固定：`category` / `why` / `confidence` / `nextSteps`）。
 *
 * @param {string} category 类别。
 * @param {string} why 人话理由（为什么判成这一类）。
 * @param {'high'|'medium'|'low'} confidence 置信度。
 * @param {string} acceptance 验收原文（分组用）。
 * @returns {{category: string, why: string, confidence: string, canMark: boolean|null,
 *            countsAsRetryAttempt: boolean, acceptance: string, nextSteps: readonly object[]}}
 */
function makeResult(category, why, confidence, acceptance) {
    return {
        category,
        why,
        confidence,
        // ★ 真失败明确不许勾；其余为 null —— 本模块只读，永不替模型勾任何一条。
        canMark: category === 'real-failure' ? false : null,
        // ★ 建议口径：这次拒绝算不算又一次「补证失败」（环境类不算，见 ACCEPT_PRECHECK_RETRY_POLICY）。
        countsAsRetryAttempt: ACCEPT_PRECHECK_RETRY_POLICY[category] !== false,
        acceptance,
        nextSteps: NEXT_STEPS[category] ?? NEXT_STEPS.unknown,
    };
}

/**
 * 判定一条 reject 记录属于哪一类失败，并给出三个下一步。
 *
 * ★ 判定**完全确定**（退出码 + 关键词），不调模型、不读盘、不改入参。
 * ★ 缺字段 / null / 读不出来的文案 → 一律落到 `unknown`，**绝不**当成 `real-failure`。
 *
 * @param {any} record 账本里的一条 reject 记录（`{kind:'reject', reason, accept:{...}}`，形状见文件头）。
 * @param {{previous?: any[], previousEvidence?: string[]}} [options 可选：先前提交过的记录
 *   或证据原文（用来判「同一条证据原样重交」）。
 * @returns {{category: string, why: string, confidence: 'high'|'medium'|'low',
 *            canMark: boolean|null, countsAsRetryAttempt: boolean,
 *            acceptance: string, nextSteps: readonly object[]}}
 */
export function classifyReject(record, options = {}) {
    const info = readRecord(record);
    const opts = (options && typeof options === 'object' && !Array.isArray(options)) ? options : {};
    const signal = `${info.reason}\n${info.output}`;
    const exit = info.exitCode;
    const hasExit = exit !== null && Number.isFinite(exit);
    const positiveExit = hasExit && exit >= 1;
    const zeroExit = hasExit && exit === 0;
    // ★ -1 = 宿主没给出可跑的退出码（**文件类证据没通过也是这个码**）——
    //   这一族以前整族落 `unknown`（t61 错分 68.7% 都在这里），现在按拒因内容分清。
    const noExitCode = hasExit && exit < 0;
    // ★ 口径（t74 裁决⑥ / §15.4）：命令**真的跑了并失败**时，真失败优先。
    const commandReallyFailed = positiveExit;
    // ★ 二审明说「证据不够」—— 这是二审给出的结论，不是「二审挂了」（t61 根因④）。
    const reviewerSaidInsufficient = REVIEWER_INSUFFICIENT_RE.test(info.reason);

    // ⓪ v5（0.5.0）：**拒绝带不出判据编号** ⇒ 不可执行 ⇒ **不计补证次数**。
    //   ★ 排在最前面：它是**显式标记**（reason 开头就写着），比任何关键词推断都准。
    //   ★ 归到 `unknown`（那一类的口径就是「判不了的不算补证失败」）。
    if (NOT_EXECUTABLE_RE.test(info.reason)) {
        return makeResult(
            'unknown',
            '这次拒绝**带不出 check id / rubric 序号** —— 不可执行，**不计入补证次数**（也不生成欠账）。',
            'high',
            info.acceptance,
        );
    }

    // ① 验收员/二审自己挂了 —— 这不是模型的失败（§15.2 场景 10）。
    if (info.reviewerDown || info.degraded) {
        return makeResult(
            'reviewer-down',
            modelTextRepeat4(),
            'high',
            info.acceptance,
        );
    }
    if (!reviewerSaidInsufficient && REVIEWER_DOWN_RE.test(signal)) {
        return makeResult(
            'reviewer-down',
            modelTextRepeat4(),
            'medium',
            info.acceptance,
        );
    }

    // ② 验收被整段替换 / 改措辞（§15.2 场景 11）。
    if (trimmed(info.source.kind) === 'acceptance-replaced' || REPLACED_RE.test(signal)) {
        return makeResult(
            'acceptance-replaced',
            '验收这条被改过（整段替换或改措辞），旧的证据证明不了新标准 —— 留痕、可恢复。',
            'high',
            info.acceptance,
        );
    }

    // ③ 环境类：命令不存在 / 缺依赖 / 超时 / 工作目录不存在（§15.4 判据一）。
    //    ★ 排在 repeat-evidence 与脆证据**前面**（t61 根因②）：退出码 127 明摆着是环境问题。
    if (hasExit && (exit === 127 || exit === 128 || exit === 129)) {
        return makeResult(
            'env',
            `退出码 ${exit} —— 命令没跑起来（命令不存在/缺依赖/被中止），这是**环境问题**，不是「活没干」。`,
            'high',
            info.acceptance,
        );
    }
    if (info.envFailed || info.timedOut) {
        return makeResult(
            'env',
            modelTextRepeat5(),
            'high',
            info.acceptance,
        );
    }
    if (CWD_ENV_RE.test(signal)) {
        return makeResult(
            'env',
            '证据命令没跑起来（**工作目录/cwd 不存在**）—— 这是**环境问题**，不该占补证次数。',
            'medium',
            info.acceptance,
        );
    }
    if (EPERM_ENV_RE.test(signal)) {
        return makeResult(
            'env',
            '证据命令被系统拦下（EPERM：操作不被允许）—— 这是**环境/权限问题**，不该占补证次数。',
            'medium',
            info.acceptance,
        );
    }
    if (ENV_RE.test(signal)) {
        return makeResult(
            'env',
            modelTextRepeat5(),
            'medium',
            info.acceptance,
        );
    }
    if (!reviewerSaidInsufficient && TIMEOUT_RE.test(signal)) {
        return makeResult(
            'env',
            '证据命令没跑起来（超时没跑完）—— 这是**环境问题**，不该占补证次数。',
            'medium',
            info.acceptance,
        );
    }

    // ④ 证据写脆了（§15.4 判据二）—— 同样排在 repeat-evidence 前面（t61 根因②）。
    //    ★ 这一段**不看退出码**：文件类证据没通过时退出码是 -1，脆证据照样要认出来。
    if (PLACEHOLDER_EVIDENCE_RE.test(signal)) {
        return makeResult(
            'brittle-evidence',
            '失败的证据项是**占位串**（没给一条真能跑的命令）—— **证据写法脆**，不是活没干。',
            'high',
            info.acceptance,
        );
    }
    if (EVIDENCE_FORM_INVALID_RE.test(signal)) {
        return makeResult(
            'brittle-evidence',
            '期望的证据文字是「[object Object]」（对象字符串化残留）—— **证据写法脆**，换一条能直接核对的证据。',
            'high',
            info.acceptance,
        );
    }
    if (IMAGE_TEXT_ASSERT_RE.test(signal)) {
        return makeResult(
            'brittle-evidence',
            '拿**图片文件**做「含某段文字」的断言（图片里 grep 不到文字）—— **证据写法脆**，换成读得到的文件或命令。',
            'high',
            info.acceptance,
        );
    }
    if (FILE_MISSING_RE.test(signal)) {
        return makeResult(
            'brittle-evidence',
            '证据里引用的文件/路径不存在 —— **证据写法脆**（路径写错），不是活没干。',
            'high',
            info.acceptance,
        );
    }
    if (PERMISSION_DENIED_RE.test(signal)) {
        return makeResult(
            'brittle-evidence',
            '证据文件读不到（权限被拒）—— **证据写法脆**，不是活没干。',
            'high',
            info.acceptance,
        );
    }
    if (BRITTLE_QUOTE_RE.test(signal)) {
        return makeResult(
            'brittle-evidence',
            `退出码 ${exit}，报错是引号/转义类问题 —— **证据写法脆**，不是活没干；换成 file 证据（路径 + 应含文字）更稳。`,
            'high',
            info.acceptance,
        );
    }

    // ⑤ 同一条证据原样重交（拒因明说）（§15.2 场景 9）。
    if (REPEAT_RE.test(signal)) {
        return makeResult(
            'repeat-evidence',
            modelTextRepeat6(),
            'high',
            info.acceptance,
        );
    }

    // ⑥ 验收原文塞了多件事（复合验收）（§15.4 判据四）—— 任何退出码都先看这条。
    for (const part of info.acceptanceParts) {
        const compoundHit = matchTerms(part, COMPOUND_TERMS);
        if (compoundHit.length > 0) {
            return makeResult(
                'compound',
                `验收原文「${part}」里带了「${compoundHit[0]}」—— 一条验收里塞了多件事，拆成多条里程碑各自判。`,
                'high',
                info.acceptance,
            );
        }
    }

    // ⑦ 验收原文写成实现细节 / 不可证（§15.4 判据五、§15.2 场景 7）。
    //    ★ 口径（t74 裁决⑥）：命令**真的跑了并失败**（exitCode>0）时，真失败优先 ⇒ 这一段跳过。
    if (!commandReallyFailed) {
        for (const part of info.acceptanceParts) {
            const implHit = matchTerms(part, IMPLEMENTATION_TERMS);
            const constantHit = CONSTANT_NAME_RE.exec(part);
            if (implHit.length > 0 || constantHit) {
                const implWord = implHit[0] || constantHit[0];
                return makeResult(
                    'implementation-detail',
                    `验收原文「${part}」写的是「${implWord}」这类实现细节 —— 改成用户/系统能看到的可观察行为。`,
                    'high',
                    info.acceptance,
                );
            }
            const unprovableHit = matchTerms(part, UNPROVABLE_TERMS);
            if (unprovableHit.length > 0) {
                return makeResult(
                    'unprovable',
                    `验收原文「${part}」是「${unprovableHit[0]}」这种不可证的说法 —— 换成带数字门槛的可证判据。`,
                    'high',
                    info.acceptance,
                );
            }
        }
    }

    // ⑧ 证据与结论不对应（§15.4 判据三）。
    if (SEMANTIC_RE.test(signal) && CODE_ONLY_RE.test(signal)) {
        return makeResult(
            'evidence-mismatch',
            '交的是**语义断言**，但核对方式是「只用代码核对」—— 证据类型与核对方式不匹配，换成能直接核对的证据。',
            'high',
            info.acceptance,
        );
    }
    if (zeroExit && INSUFFICIENT_RE.test(signal)) {
        return makeResult(
            'evidence-mismatch',
            '命令退出码 0（跑通了），二审仍判**证据不够**—— 交的是过程、验收问的是结论，换一类能直接证明结论的证据。',
            'high',
            info.acceptance,
        );
    }
    // ★ t74（t61 根因①）：退出码 -1（没留下可跑的读数）但二审明说证据不够 ⇒ 同样是「证据对不上」。
    if (noExitCode && reviewerSaidInsufficient) {
        return makeResult(
            'evidence-mismatch',
            '二审明说**证据不够**（这条没留下可跑的读数）—— 交的是过程、验收问的是结论，换一类能直接证明结论的证据。',
            'high',
            info.acceptance,
        );
    }

    // ⑨ 同一条证据原样重交（从历史里看出来的）—— 只在别的信号都解释不了时才用它。
    if (isRepeatEvidence(info, opts)) {
        return makeResult(
            'repeat-evidence',
            modelTextRepeat6(),
            'high',
            info.acceptance,
        );
    }

    // ⑩ 拒因明说「只有结论、没交证据」（§15.2 场景 12）—— 该拒，且是模型的错。
    if (CONCLUSION_ONLY_RE.test(signal)) {
        return makeResult(
            'real-failure',
            '拒因明说这次**没交可核对的证据**（只交了结论）—— 该拒，这次拒绝算模型的。',
            'high',
            info.acceptance,
        );
    }

    // ⑪ 真跑失败：退出码非 0 且没有环境/脆证据的信号 —— 这次拒绝算模型的。
    if (positiveExit) {
        return makeResult(
            'real-failure',
            `退出码 ${exit}：证据命令真的跑了并失败了（不是环境问题、也不是引号/路径写脆）—— 这次拒绝算模型的。`
            + (info.evidence === '' ? '（记录里只有退出码、没有证据原文，置信度降一档。）' : ''),
            info.evidence === '' ? 'medium' : 'high',
            info.acceptance,
        );
    }

    // ⑫ 文件类证据没通过（退出码 -1）：内容真的不在 ⇒ 真失败（t61 根因①）。
    if (noExitCode && CONTENT_MISSING_RE.test(signal)) {
        return makeResult(
            'real-failure',
            '文件/账本里**确实没有**要的那段内容（证据形式没问题，内容就是不在）—— 这次拒绝算模型的。',
            'high',
            info.acceptance,
        );
    }

    // ⑬ 退出码 -1（没有可核对的读数），但证据里只有一句结论 —— 还是偷懒。
    if (noExitCode && CONCLUSION_EVIDENCE_RE.test(info.evidence)) {
        return makeResult(
            'real-failure',
            '退出码 -1（没有可核对的读数），证据里只有一句结论 —— 没交能核对的证据，该拒。',
            'medium',
            info.acceptance,
        );
    }

    // ⑭ 读不出来 → unknown（**绝不**当成真失败）。
    return makeResult(
        'unknown',
        '这条记录里读不出可判定的读数'
        + (hasExit ? `（退出码 ${exit}）` : '（没有退出码）')
        + '，拒因里也没有可分类的信号 —— 不当成真失败，先补齐读数再判。',
        'low',
        info.acceptance,
    );
}

/* ══════════════════════ 可证伪预检（声明/修订时用，只提示不拦） ══════════════════════ */

/**
 * 声明或修订验收时做一次「可证伪性预检」：检出复合验收、实现细节、不可证措辞，
 * 并给出改写建议。
 *
 * ★ **只提示不拦**：返回值里 `blocking` 恒为 `false` —— 写得不理想也照样能声明，
 *   这里只负责把「以后勾不上」的原因提前说清。
 *
 * @param {any} acceptance 契约里的 `acceptance`（扁平字符串数组，或两层 `{title, milestones}`）。
 * @returns {{clean: boolean, blocking: false, checked: number,
 *            issues: Array<{kind: string, text: string, where: string, terms: string[],
 *                           why: string, suggestion: string, rewrite: {tool: string, params: string}}>,
 *            suggestions: string[]}}
 */
export function preflightAcceptance(acceptance) {
    const items = acceptanceItems(Array.isArray(acceptance)
        ? acceptance
        : (typeof acceptance === 'string' ? [acceptance] : []));
    const issues = [];
    const suggestions = [];
    let checked = 0;

    items.forEach((item, index) => {
        const title = typeof item?.title === 'string' ? item.title : '';
        const milestones = Array.isArray(item?.milestones) ? item.milestones : [];
        const targets = [
            { text: title, where: `验收条 #${index + 1}` },
            ...milestones.map((one) => ({
                text: typeof one?.title === 'string' ? one.title : '',
                where: `验收条 #${index + 1} 里程碑 ${String(one?.id ?? '')}`,
            })),
        ];
        for (const target of targets) {
            const text = target.text;
            if (text.trim() === '') continue;
            checked += 1;
            const compoundHit = matchTerms(text, COMPOUND_TERMS);
            if (compoundHit.length > 0) {
                issues.push({
                    kind: 'compound',
                    text,
                    where: target.where,
                    terms: compoundHit,
                    why: '一条验收里塞了多件事 —— 以后会因为「证据证明不了全部」而勾不上。',
                    suggestion: `把「${text.trim()}」拆成多条里程碑：每条只写一个可观察行为（「前提 → 动作 → 可观察结果」），再分别交证据。`,
                    rewrite: {
                        tool: 'goal_lifecycle',
                        params: modelTextRepeat2(),
                    },
                });
                suggestions.push(`「${target.where}」是复合验收 —— 拆成多条里程碑（每条一个可观察行为）。`);
            }
            const implHit = matchTerms(text, IMPLEMENTATION_TERMS);
            const constantHit = CONSTANT_NAME_RE.exec(text);
            if (implHit.length > 0 || constantHit) {
                const implWord = implHit[0] || constantHit[0];
                issues.push({
                    kind: 'implementation-detail',
                    text,
                    where: target.where,
                    terms: constantHit ? [...implHit, constantHit[0]] : implHit,
                    why: '验收写成了实现细节 —— 实现对不对没人能看见，证据再准也证明不了它。',
                    suggestion: `把「${text.trim()}」里的「${implWord}」换成可观察行为：写「做完之后用户/系统能看到什么变了」。`,
                    rewrite: {
                        tool: 'goal_lifecycle',
                        params: "action: 'amend'；把里程碑 title 改写成可观察行为（用户/系统看得到什么变了）",
                    },
                });
                suggestions.push(`「${target.where}」写的是实现细节 —— 改成用户/系统能看到的可观察行为。`);
            }
            const unprovableHit = matchTerms(text, UNPROVABLE_TERMS);
            if (unprovableHit.length > 0) {
                issues.push({
                    kind: 'unprovable',
                    text,
                    where: target.where,
                    terms: unprovableHit,
                    why: '验收用了不可证的说法 —— 「更好/更稳」没法用一条命令证明，二审会一直判不够。',
                    suggestion: `把「${text.trim()}」换成带数字门槛的可证判据（例如「同样输入下 P95 从 1200ms 降到 800ms」）。`,
                    rewrite: {
                        tool: 'goal_lifecycle',
                        params: "action: 'amend'；把标题换成带数字门槛的判据（给出前后两个数字或一个明确的通过条件）",
                    },
                });
                suggestions.push(`「${target.where}」不可证 —— 换成带数字门槛的判据。`);
            }
        }
    });

    return {
        clean: issues.length === 0,
        // ★ 只提示不拦：写得不理想也照样能声明。
        blocking: false,
        checked,
        issues,
        suggestions,
    };
}

/* ══════════════════════════ 季节统计（哪类验收最容易勾不上） ══════════════════════════ */

/**
 * 算一串类别里**最长的一段连续同类**（§15.4 判据六：「连续 3 次同一类失败」）。
 *
 * @param {string[]} sequence 类别序列（按记录时间顺序）。
 * @returns {{category: string, count: number}|null}
 */
function longestRunOf(sequence) {
    let best = null;
    let current = { category: '', count: 0 };
    for (const category of sequence) {
        if (category === current.category) {
            current = { category, count: current.count + 1 };
        } else {
            current = { category, count: 1 };
        }
        if (!best || current.count > best.count) best = { category: current.category, count: current.count };
    }
    return best;
}

/**
 * 把一批 reject 记录按**验收原文**聚合，给出分类排行。
 *
 * ★ 这是 §15.4 的「季节统计」：告诉人「这类验收最容易勾不上」，以后别这么写。
 * ★ 同一验收原文下**同一类失败连着 3 次** → 提示标准可能写错了（该走偏差流程）。
 *
 * @param {any[]} records 账本里的 reject 记录数组（形状不对的条目直接跳过，不抛错）。
 * @returns {{total: number, categoryRanking: Array<{category: string, count: number, share: number}>,
 *            acceptanceRanking: Array<{text: string, count: number, top: string,
 *                                     longestRun: {category: string, count: number}|null,
 *                                     categories: Array<{category: string, count: number}>}>,
 *            worstAcceptance: {text: string, count: number, top: string}|null,
 *            deviationCandidates: Array<{text: string, count: number, top: string, reason: string}>}}
 */
export function seasonStats(records) {
    const list = Array.isArray(records) ? records : [];
    const byCategory = new Map();
    const byAcceptance = new Map();

    for (const record of list) {
        if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
        const result = classifyReject(record);
        const category = result.category;
        byCategory.set(category, (byCategory.get(category) ?? 0) + 1);
        const key = result.acceptance || UNKNOWN_ACCEPTANCE_TEXT;
        let bucket = byAcceptance.get(key);
        if (!bucket) {
            bucket = { text: key, count: 0, categories: new Map(), sequence: [] };
            byAcceptance.set(key, bucket);
        }
        bucket.count += 1;
        bucket.sequence.push(category);
        bucket.categories.set(category, (bucket.categories.get(category) ?? 0) + 1);
    }

    const total = list.filter((one) => one && typeof one === 'object' && !Array.isArray(one)).length;
    const categoryRanking = [...byCategory.entries()]
        .map(([category, count]) => ({
            category,
            count,
            share: total > 0 ? Math.round((count / total) * 1000) / 10 : 0,
        }))
        .sort((a, b) => (b.count - a.count) || a.category.localeCompare(b.category));

    const acceptanceRanking = [...byAcceptance.values()]
        .map((bucket) => {
            const categories = [...bucket.categories.entries()]
                .map(([category, count]) => ({ category, count }))
                .sort((a, b) => (b.count - a.count) || a.category.localeCompare(b.category));
            return {
                text: bucket.text,
                count: bucket.count,
                top: categories[0]?.category ?? 'unknown',
                longestRun: longestRunOf(bucket.sequence),
                categories,
            };
        })
        .sort((a, b) => (b.count - a.count) || a.text.localeCompare(b.text));

    const worstAcceptance = acceptanceRanking.length > 0
        ? { text: acceptanceRanking[0].text, count: acceptanceRanking[0].count, top: acceptanceRanking[0].top }
        : null;

    // ★ §15.4 判据六：「**连续** 3 次同一类失败 → 标准可能写错 → 走偏差流程」。
    const deviationCandidates = acceptanceRanking
        .filter((one) => (one.longestRun?.count ?? 0) >= 3)
        .map((one) => {
            const sameCount = one.categories.find((item) => item.category === one.longestRun.category)?.count ?? 0;
            return {
                text: one.text,
                count: one.count,
                top: one.longestRun.category,
                reason: `同一条验收上「${one.longestRun.category}」连着失败 ${one.longestRun.count} 次`
                    + `（同一类累计 ${sameCount} 次）—— 标准可能写错了，建议走偏差流程。`,
            };
        });

    return {
        total,
        categoryRanking,
        acceptanceRanking,
        worstAcceptance,
        deviationCandidates,
    };
}

/* ══════════════════ 模型可见文案表（t194 机制一 / 机制二 / F3） ══════════════════ */

/**
 * ★★★ t194（机制一）：**模型可见文案的唯一出处** ——
 *   工具说明 / 参数说明 / 示例 / nextStep 模板 / 拒绝文案 / 预检建议 / 面板回落表
 *   全部从这里取（**生成**或**引用**）—— 同一句话在仓里只允许有一份。
 *
 * ★ 为什么住在这儿（不在 src/tools.js）：
 *   这些文字要同时给**服务端工具**与**浏览器面板**用，而 src/client.js 的
 *   import 由构建段内联（浏览器产物是单文件普通脚本）⇒ 面板那份也是**同一份值**。
 *   而本文件不 import 那两个 ⇒ 没有循环依赖（与 EVIDENCE_REQUIRED_RULE 同理）。
 *
 * ★ **一份**的价值（第十二轮审查 F1/F2 的病根）：
 *   面板与服务端各手抄一份回落表 ⇒ 两份**一起过期**时「两份一字不差」那道守卫照样绿；
 *   而模型照着面板那份写出来的调用**当场被拒**（说明与实现不符）。
 *   ⇒ 现在：面板那份直接 import 服务端这一份（构建期内联）⇒ 不可能一起过期。
 */
export const MODEL_TEXT = Object.freeze({
    /**
     * 证据槽位（模型照抄时把它换成**一条真证据**）。
     * ★ 这是**一份常量**：占位符识别只认这份常量表里的形态（F3）——
     *   以前用「尖括号里带中文」那种启发式 ⇒ 正当命令里的 <你好> 也被说成占位符（理由指错方向）。
     */
    evidenceSlot: '<一条宿主能自己核对的断言>',
    /**
     * 可照抄示例（机制二）：每一项都是**真的工具参数**，不是伪代码 ——
     *   用例可以直接把它调给工具跑一遍（照抄即用 ⇒ 不许有跑不通的示例）。
     * ★ expectReject 的是**反例**（模型容易写错的形状）——
     *   机制用例要求它**当场被拒**（不许静默丢字段：机制三）。
     */
    examples: Object.freeze([
        Object.freeze({
            id: 'v5-milestones',
            title: 'v5 唯一写法：里程碑为父、验收条目为子',
            tool: 'goal_lifecycle',
            expectReject: false,
            args: Object.freeze({
                action: 'declare',
                objective: '示例：照抄这份就能判成',
                milestones: Object.freeze([
                    Object.freeze({
                        id: 'm1',
                        title: '里程碑：照抄示例能判成',
                        acceptance: Object.freeze([
                            Object.freeze({
                                id: 'a1',
                                claim: '照抄这个示例能判成',
                                judge: 'machine',
                                checks: Object.freeze([
                                    Object.freeze({
                                        id: 'c1',
                                        kind: 'command',
                                        command: 'node --version',
                                        expect: Object.freeze({ exit: 0 }),
                                    }),
                                ]),
                            }),
                        ]),
                    }),
                ]),
            }),
        }),
        Object.freeze({
            id: 'milestone-level-judge',
            title: '反例：判据挂在里程碑层（判据该挂在验收条目层）',
            tool: 'goal_lifecycle',
            expectReject: true,
            args: Object.freeze({
                action: 'declare',
                objective: '反例：判据挂在里程碑层',
                milestones: Object.freeze([
                    Object.freeze({
                        id: 'm1',
                        title: '里程碑：可观察的行为',
                        judge: 'machine',
                        checks: Object.freeze([
                            Object.freeze({
                                id: 'c1',
                                kind: 'command',
                                command: 'node --version',
                                expect: Object.freeze({ exit: 0 }),
                            }),
                        ]),
                    }),
                ]),
            }),
        }),
    ]),
});

/**
 * ★★★ t194（F3）：**占位符只认「单一常量」的形态** ——
 *   槽位常量 + **从回落表里扫出来的**那些尖括号片段（一份出处：回落表本身）。
 *   ★ 不再用「尖括号里带中文」那种启发式（第十二轮审查 F3：
 *     正当命令里的 <你好> 曾被说成占位符 ⇒ 理由指错方向）。
 */
export const EVIDENCE_SLOT = MODEL_TEXT.evidenceSlot;

/** 插件发出的全部占位符（**只有这些**才算占位符）。 */
export const EVIDENCE_SLOT_TOKENS = Object.freeze([
    EVIDENCE_SLOT,
    ...Object.values(NEXT_STEPS)
        .flat()
        .flatMap((one) => [one?.label, one?.params, one?.detail]
            .map((text) => String(text ?? '').match(/<[^<>]*>/g) ?? [])
            .flat()),
]);

/**
 * ★★★ t194（机制二）：**示例文本从文案表里取**（不许再手写一份）。
 *
 * ★ 为什么：以前参数说明里那份「可照抄」示例是**手打的伪代码**，而真正能跑的形状
 *   住在别处 ⇒ 两份各写一份、一起过期（第十二轮审查 F1：照抄错的那条 declare 报 ok，
 *   可契约里 judge/checks 被静默丢掉）。⇒ 现在：**示例只有一份**，文案与用例都从它取。
 *
 * @param {string} id 示例 id（见 MODEL_TEXT.examples）。
 * @param {string} [field] 取哪一段（默认整个 args）。
 * @returns {string} 该示例的 JSON 文本（找不到 = 空串）。
 */
export function copyableExampleText(id, field = 'args') {
    const one = MODEL_TEXT.examples.find((x) => x.id === id);
    if (one === undefined) return '';
    const value = one[field] ?? one.args;
    try {
        return JSON.stringify(value);
    } catch {
        // degrade: 读不到 ⇒ 这一格退成空串（降级）
        return '';
    }
}

/**
 * ★★★ t194（机制一）：**这句只许有一份**（原来在回落表里手抄了 7 次）。
 *
 * ★ 为什么用**函数声明**而不是 const：函数声明会提升 ⇒ 可以放在回落表**后面** ⇒
 *   回落表那几百行**不搬家**（整体挪动会被图谱判成大规模改动）。
 */
function modelTextRepeat1() {
    return "action: 'amend'；milestones 里改写这一条（里程碑为父、验收条目为子；每条只写一个可观察行为）";
}

/**
 * ★★★ t194（机制一）：**这句只许有一份**（原来在回落表里手抄了 2 次）。
 *
 * ★ 为什么用**函数声明**而不是 const：函数声明会提升 ⇒ 可以放在回落表**后面** ⇒
 *   回落表那几百行**不搬家**（整体挪动会被图谱判成大规模改动）。
 */
function modelTextRepeat2() {
    return "action: 'amend'；milestones 里把这一条拆成 [{id:'m1', title:'…', acceptance:[{id:'a1', claim:'…'}]}, {id:'m2', title:'…', acceptance:[{id:'a1', claim:'…'}]}]";
}

/**
 * ★★★ t194（机制一）：**这句只许有一份**（原来在回落表里手抄了 2 次）。
 *
 * ★ 为什么用**函数声明**而不是 const：函数声明会提升 ⇒ 可以放在回落表**后面** ⇒
 *   回落表那几百行**不搬家**（整体挪动会被图谱判成大规模改动）。
 */
function modelTextRepeat3() {
    return "action: 'amend'；从 acceptance 里去掉这一条（需要用户点头）；reason 写清为什么";
}

/**
 * ★★★ t194（机制一）：**这句只许有一份**（原来在回落表里手抄了 2 次）。
 *
 * ★ 为什么用**函数声明**而不是 const：函数声明会提升 ⇒ 可以放在回落表**后面** ⇒
 *   回落表那几百行**不搬家**（整体挪动会被图谱判成大规模改动）。
 */
function modelTextRepeat4() {
    return "验收员（二审）自己挂了/超时了 —— 这条拒绝**不算**模型的失败，也不该占补证次数。";
}

/**
 * ★★★ t194（机制一）：**这句只许有一份**（原来在回落表里手抄了 2 次）。
 *
 * ★ 为什么用**函数声明**而不是 const：函数声明会提升 ⇒ 可以放在回落表**后面** ⇒
 *   回落表那几百行**不搬家**（整体挪动会被图谱判成大规模改动）。
 */
function modelTextRepeat5() {
    return "证据命令没跑起来（命令不存在 / 缺依赖 / 超时）—— 这是**环境问题**，不该占补证次数。";
}

/**
 * ★★★ t194（机制一）：**这句只许有一份**（原来在回落表里手抄了 2 次）。
 *
 * ★ 为什么用**函数声明**而不是 const：函数声明会提升 ⇒ 可以放在回落表**后面** ⇒
 *   回落表那几百行**不搬家**（整体挪动会被图谱判成大规模改动）。
 */
function modelTextRepeat6() {
    return "这条证据跟上一次**原样重交**（没跑新东西）—— 该拒，得交一条新证据。";
}
