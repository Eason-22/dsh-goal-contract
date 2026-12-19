/**
 * 待用户决定提醒（`goal-ask-followup`）—— **纯函数模块**
 * （零文件 IO、零本地/第三方依赖、确定性、坏输入不抛错）。
 *
 * ★ 定位（2026-12-19《提醒与双语关键词 完整实施方案》模块 4）：
 *   · 只在“模型在**最终回复**里向用户要决定、但还没把问题挂起”时管；
 *   · 与 `milestone-reminder`（更新/未过）、`pending-question`（已挂起问题的陪伴）互不替代；
 *   · 不要求目标 active；只看主会话（root）的最终可见回复正文（去 reasoning / 工具 / 注入区由接线层负责）；
 *   · 只匹配正文**末尾 500 个 Unicode 码点**内；命中后记一条待提醒（每会话只留一条，最新一次问句重置起点）；
 *   · 用户真人回复 / 模型已调用 goal_ask(action:"ask") / 当前已有待答问题 → 清掉，不注入；
 *   · 没有回复时，先到者到期：
 *       ① 紧接的下一 turn 结束（turn-stopping 时 currentTurn > askedTurn）→ 置 `dueNextStep`，
 *          下一个模型步开头（pre-step）注入；
 *       ② 提问后累计模型步达到 12（currentStep - askedStep >= 12，跨 turn 不清零，复用接线层的
 *          每会话累计模型步序号 stepSeq，不另造尺子）→ 该模型步开头到期。
 *   · 每个待提醒只到期一次（到期即把 pending 清空）；开关关闭时由接线层仍写 `injected:false, chars:0`
 *     审计，状态已清、不再重试；
 *   · 状态落盘由接线层负责，跨重启保留 `askedStep` / `askedTurn`；读状态失败 fail-open（空状态、不注入）。
 *
 * ★ 中英双语关键词：
 *   · 中文：上一轮调研得到的高精度句式族（只认请求/问句/条件承诺式，不靠单字）；
 *   · 英文：按英语习惯写的词表（词边界 `\b`、大小写不敏感），覆盖直接回话 / please+动词 /
 *     can|could|would|will you+动词 / 条件句 → I'll|we'll|proceed|go ahead / 选择问句 /
 *     should I|we…? / would you like me to…? / does that work? / click Approve & Run / approve the plan；
 *   · 反例保护：先剔除“无需回复/已收到批准/your approval was received/already confirmed/
 *     no action needed/no reply needed/for your information/fyi”等回执或非请求短语，再判请求句式；
 *     普通进度汇报里的 approved 本身不触发任何规则；
 *   · 英文规则只有人工构造的正反例单测，**没有线上英文样本，不宣称英文准确率**。
 *
 * ★ 索引接线接口（供 src/index.js 下一任务接入；本模块自己不读写文件）：
 *   状态文件：`<stateDir>/goal-ask-followup.json`，内容形状 = `normalizeGoalAskFollowupState()` 的返回：
 *     `{ version: 1, sessions: { [sessionId]: { pending, lastTriggeredAt, lastTriggeredStep, triggerCount } } }`
 *     `pending = { askedTurn, askedStep, armedAt, dueNextStep } | null`。
 *
 *   1) `agent/turn-stopping`（主会话 final reply；与里程碑更新提醒**共用同一次** finalReply 读取，各自判定）：
 *        if (goalAskFollowupMatches(replyText)) {
 *            state = recordGoalAskFollowupAsk(state, {
 *                sessionId,
 *                turn: replyTurn（优先 finalReply.turn，退回当前 turn）,
 *                step: currentStepSeq（同 milestoneEntry.stepSeq）,
 *                at: Date.now(),
 *                suppressed: goalAskCalledThisTurn || pendingQuestionExists（非主会话直接不调用本模块）,
 *            });
 *            writeStateIfChanged(state);
 *        }
 *        // 随后对同一会话调用（同一个 turn-stopping；askedTurn === 当前 turn 时不会置到期）：
 *        const endOutcome = advanceGoalAskFollowupTurnEnd(state, {
 *            sessionId, turn: replyTurnOrCurrentTurn,
 *            userReplied: false, goalAskCalled: goalAskCalledThisTurn, pendingQuestion: pendingQuestionExists,
 *        });
 *        state = endOutcome.state;
 *        // 只有后续 turn（turn > askedTurn）结束才把 pending.dueNextStep 置 true；不在此处注入。
 *
 *   2) `agent/pre-step`（每个模型步；`stepSeq` 已在同一处自增并落盘；传当前值）：
 *        const outcome = advanceGoalAskFollowupStep(state, {
 *            sessionId,
 *            step: currentStepSeq,
 *            turn: currentTurn,
 *            userReplied: 本轮 pre-step 是否检测到真人用户消息（已有 isHumanMessage 口径；卡片回答/自动结算也算）,
 *            goalAskCalled: 本 turn 是否已调用 goal_ask(action:"ask"),
 *            pendingQuestion: 当前是否已有待答问题,
 *            at: Date.now(),
 *        });
 *        state = outcome.state; // 写回状态文件（pending 变化时；跨重启保留 askedStep）
 *        if (outcome.due) {
 *            // 走统一出口 injectWithAudit(decision, { ...injectionContext, className: GOAL_ASK_FOLLOWUP_CLASS,
 *            //     text: outcome.text（逐字 127 码点）, reason: GOAL_ASK_FOLLOWUP_AUDIT_REASON });
 *            // 开关关闭时仍走统一出口写 injected:false / chars:0；pending 已由本函数清掉，不重试。
 *        }
 *        // outcome.cleared 非空（'user-replied' | 'goal-ask-called' | 'pending-question'）⇒ 本轮已清、不注入。
 *
 *   3) 其它用户回复入口（卡片回答 / 自动结算）可随时 `state = clearGoalAskFollowup(state, sessionId)`。
 *   4) 状态文件不存在 / 读失败 / 损坏：`normalizeGoalAskFollowupState(raw)` 回落空状态（fail-open）。
 *   5) 非主会话（子代理）不要调用本模块；主会话最终回复缓存读一次后同时喂里程碑与本模块，不许先到先删。
 *
 * @module dsh-goal-contract/goal-ask-followup
 */

/** 注入类名（唯一；与 INJECTION_TOGGLE_CLASSES、client 镜像同名）。 */
export const GOAL_ASK_FOLLOWUP_CLASS = 'goal-ask-followup';
/** 状态文件名（落在 <stateDir> 下）。 */
export const GOAL_ASK_FOLLOWUP_STATE_FILE = 'goal-ask-followup.json';
/** 状态文件版本。 */
export const GOAL_ASK_FOLLOWUP_STATE_VERSION = 1;
/** 提问后累计模型步到期阈值（累计、跨 turn 不清零）。 */
export const GOAL_ASK_FOLLOWUP_MAX_STEPS = 12;
/** 只匹配最终回复正文末尾这么多 Unicode 码点。 */
export const GOAL_ASK_FOLLOWUP_TAIL_CHARS = 500;
/** 状态里会话键最长保留的 UTF-16 码元数。 */
const MAX_SESSION_KEY_CHARS = 200;

/**
 * 固定注入文案（逐字，127 个 Unicode 码点；不运行时拼接 / 改写 / 加前后缀）。
 * @type {string}
 */
export const GOAL_ASK_FOLLOWUP_TEXT = '【待用户决定提醒】用户还没回复刚才需要他决定的事项，可能暂时不在电脑前。请用 goal_ask(action:"ask") 把刚才的问题挂起；挂起后正文不用再重复完整问题，只提示用户在输入框右上方的铃铛查看。没有其他事可做就停手等回复，别把目标标成完成。';

/** 统一注入出口审计用的固定原因（接线层直接传，不自造文案）。 */
export const GOAL_ASK_FOLLOWUP_AUDIT_REASON = '最终回复在等用户决定，用户尚未回复（提醒一次）';

// ─────────────────────────────────────────────────────────────────────────────
// 一、非请求 / 回执短语剔除（先剔除再判请求句式；只用于降低误报，不参与正向匹配）
// ─────────────────────────────────────────────────────────────────────────────

const NON_REQUEST_PATTERNS = Object.freeze([
    // ── 中文：无需回复 / 已收到批准一类的“回执” ──
    /(?:不用|无需|不需要|不必|请勿)(?:再)?(?:回复|回我|回一句|回一下|答复|确认|批准|拍板|决定)/gu,
    /(?:已|已经)(?:收到|确认|批准|同意)(?:你的|您的)?(?:批准|确认|回复|同意)?/gu,
    // ── 英文：回执 / 已确认 / 无需操作 / 仅供参考 ──
    /\byour\s+(?:approval|confirmation|decision|reply|response|feedback|input|sign-?off|go-?ahead)\s+(?:was|has\s+been|is|were|had\s+been)\s+(?:already\s+)?(?:received|confirmed|recorded|approved|noted|given|accepted|granted|completed|done)\b/gi,
    /\b(?:i|we)\s+(?:have\s+|'ve\s+)?already\s+(?:confirmed|approved|decided|reviewed|resolved|handled|done|completed|received|merged|shipped|deployed)\b/gi,
    /\b(?:already|previously)\s+(?:confirmed|approved|decided|reviewed|resolved|handled|merged|received|completed)\b/gi,
    /\bno\s+(?:action|reply|response|decision|confirmation|input|further\s+action|follow-?up)\s*(?:is\s+|are\s+)?(?:needed|required|necessary)?\b/gi,
    /\bno\s+need\s+(?:for\s+you\s+)?to\s+(?:reply|respond|confirm|approve|decide|choose|let\s+me\s+know|tell\s+me|get\s+back\s+to\s+me|do\s+anything|take\s+any\s+action)\b/gi,
    /\b(?:don'?t|do\s+not|needn'?t)\s+(?:reply|respond|confirm|approve|decide|let\s+me\s+know|tell\s+me|get\s+back\s+to\s+me)\b/gi,
    /\byou\s+(?:don'?t|do\s+not|needn'?t)\s+(?:need\s+to\s+)?(?:reply|respond|confirm|approve|let\s+me\s+know|tell\s+me|get\s+back\s+to\s+me)\b/gi,
    /\byou\s+(?:don'?t|do\s+not)\s+need\s+to\s+do\s+anything\b/gi,
    /\bfor\s+your\s+information\b/gi,
    /\bfyi\b/gi,
    /\bjust\s+(?:so\s+you\s+know|a\s+heads-?up|to\s+inform\s+you|to\s+let\s+you\s+know)\b/gi,
    /\byou\s+(?:can|may)\s+(?:ignore|skip|disregard)\s+(?:this|it)\b/gi,
]);

// ─────────────────────────────────────────────────────────────────────────────
// 二、中文高精度句式族（上一轮 172 条调研：32/32 正例命中、0/140 负例误报）
// ─────────────────────────────────────────────────────────────────────────────

const CN_PATTERNS = Object.freeze([
    // 直接回话：你回/您回、回我一句/回我一下（“回头/回忆/回滚/回归/回写/回的”等不算）
    /(?:你|您)回(?!头|忆|顾|避|收|滚|退|归|家|写|调|填|报|到|去|应|的)/u,
    /回(?:我)?(?:一句|一下)/u,
    /(?:请|麻烦)(?:你|您)?(?:先|再|直接|抽空)?(?:回我|回复|回一句|回一下|回个话|回个信|答复)/u,
    // 请/麻烦 + 请求动作
    /(?:请|麻烦)(?:你|您)?(?:先|再|直接|帮我|帮忙|务必|尽快|抽空|顺手|一并|现在|马上)?(?:拍板|确认|批准|审核|回复|选|选择|告诉我|说一声|决定|定夺|看|过目|核对|检查|答复)/u,
    // 请到 / 请在 … 审核批准 / 看一眼 / 点…
    /(?:请|麻烦)(?:你|您)?(?:先|再|直接|帮我|帮忙)?(?:到|在)[^。！？!?\n]{0,50}?(?:审核|批准|拍板|确认|看一眼|看一下|看下|点|过目|决定|选)/u,
    // 等你回复 / 等你点头 …（“等你拍板/等你确认”常出现在状态名里，不单独认）
    /等(?:你|您)(?:回复|回一句|回一下|回个话|答复|批准)/u,
    // 你认可 / 你点头 … 我就
    /(?:你|您)(?:认可|点头)(?:[^。！？!?\n]{0,24}?(?:的话|吗|[?？])|[，,]\s*我(?:就|再|会))/u,
    // 你确认按… / 你确认一下 / 你确认吗
    /(?:你|您)确认(?:按|一下|是否|要不要|吗|[?？]|[，,]\s*我(?:就|再|会))/u,
    // 你希望选 … 还是 …？
    /(?:你|您)希望(?:选|用|要|采用|走|按)[^。！？!?\n]{0,40}?(?:还是|[?？]|吗)/u,
    // 你只需要 … 点…
    /(?:你|您)只需要[^。！？!?\n]{0,60}?(?:点|点击|按|确认|批准|回复|选|回)/u,
    // 你选 … 后/的话，我就…（排除“你选的”这种过去式）
    /(?:你|您)选(?:择)?(?!的)[^。！？!?\n]{0,40}?(?:后|的话)[，,]?\s*我(?:就|会|再|来)/u,
    // 如果 … 一致/认可/同意/没问题/没意见 … 我就 / 请 / 回我一句
    /(?:如果|要是|若)[^。！？!?\n]{0,40}?(?:一致|认可|同意|没问题|没意见)[^。！？!?\n]{0,20}?我(?:就|会|再)/u,
    /(?:如果|要是|若)[^。！？!?\n]{0,40}?(?:一致|认可|同意|没问题|没意见)[，,]?\s*(?:请|回我|回一句|告诉我|说一声|直接|就)/u,
    // 就按 … 吗？
    /就按[^。！？!?\n]{0,30}?(?:吗|行吗|可以吗|如何|怎么样)[?？]?/u,
    // 你看行不行 / 你看怎么样（“你可以看看合不合意”不算）
    /(?:你|您)看(?:看)?(?:行不行|行吗|可以吗|如何|怎么样|合不合适|对不对|是否(?:可以|可行|合适)|有没有问题)/u,
    // 你希望选 1 还是 2？ / 你想用 A 还是 B？
    /(?:你|您)(?:想|要|希望|倾向|打算|选)(?:选|用|要|采用|走)?[^。！？!?\n]{0,30}?还是[^。！？!?\n]{0,20}?[?？]/u,
    // 审批按钮句：必须有“请 / 你只需要 / 等你 / 需要你”这类请求上文，汇报里的“点批准执行”不算
    /(?:请|麻烦|你只需要|您只需要|需要你|需要您|等你|等您)[^。！？!?\n]{0,60}?(?:点|点击)[^。！？!?\n]{0,24}?(?:批准并运行|确认并启动|Approve\s*(?:&|and)\s*Run|批准执行|批准|确认)/iu,
]);

// ─────────────────────────────────────────────────────────────────────────────
// 三、英文词表（词边界 + 大小写不敏感；按英语表达习惯，不做中文式逐字翻译）
// ─────────────────────────────────────────────────────────────────────────────

const EN_PATTERNS = Object.freeze([
    // ── 直接回话：reply / respond / let me know / tell me / get back to me / say the word / your call / up to you ──
    /\b(?:please|kindly|just)\s+(?:reply|respond)\b/i,
    /\b(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:reply|respond)\b/i,
    /\breply\s+(?:to\s+(?:me|this|us)\b|with\s+(?:your|a|yes|no|"|'|“|`)|["'“`])/i,
    /\brespond\s+(?:to\s+(?:me|this|us)\b|with\s+(?:your|a|yes|no|"|'|“|`)|["'“`])/i,
    /\b(?:reply|respond)\s+by\s+(?:replying|confirming|telling|choosing|approving|saying|emailing|filling)\b/i,
    // “let me know”只认明确要选择 / 确认 / 是否推进的补语；纯 “let me know if you need anything else /
    // if you want the details / if you want me to run the extra tests” 这类客套收尾不单独触发（t9 F1）。
    /\blet\s+me\s+know\b[^.!?\n]{0,80}?(?:\bwhich\b|\bwhat\s+you\s+(?:decide|prefer|choose|pick|think|want\s+to\s+do)\b|\bhow\s+you(?:\s+would|'d)?\s+(?:like|want)\s+to\s+proceed\b|\byour\s+(?:decision|choice|preference|answer|approval|confirmation|go-?ahead|sign-?off)\b|\bwhether\s+(?:to\b|we\s+should\b|i\s+should\b|you\s+(?:agree|approve|confirm|prefer|choose|want\s+to|should)\b)|\bif\s+(?:you(?:\s+would|'d)?\s*(?:agree|approve|confirm|sign\s+off|prefer|have\s+a\s+preference|like\s+(?:me\s+to\s+)?(?:proceed|go\s+ahead|start|continue|ship|publish|release|merge|deploy)|want\s+to\s+(?:proceed|go\s+ahead|start|continue|ship|publish|release|merge|deploy|wait|hold(?:\s+off)?|pause|stop)|want\s+me\s+to\s+(?:proceed|go\s+ahead|start|continue|ship|publish|release|merge|deploy|approve|confirm|sign\s+off|choose|pick|select|wait|hold(?:\s+off)?|pause|stop))\b|you(?:'re|\s+are)\s+(?:okay|ok|happy|fine|comfortable)\s+with\b|you\s+should\s+(?:choose|pick|select|proceed|go\s+ahead|ship|publish|release|merge|deploy|wait|hold(?:\s+off)?|stop)\b)|\bare\s+you\s+(?:okay|ok|happy|fine|comfortable)\s+with\b|\bshould\s+(?:i|we)\b)/i,
    // 中英混排：let me know + 中文选择/确认问法（如 “let me know 是否发布”）。
    /\blet\s+me\s+know\b[^。！？!?\n]{0,40}?(?:是否|要不要|选哪|选\s*[A-Za-z0-9]|用哪|按哪|哪个|行不行|可以吗|可不可以|吗[?？]?)/i,
    /(?:^[^\w\n]{0,4}|[,;:]\s*)(?:please\s+|just\s+|kindly\s+|then\s+|so\s+)?tell me\b/i,
    /\b(?:can|could|would|will)\s+you\s+(?:please\s+)?tell me\b/i,
    /\bget back to me\b/i,
    /\bsay the word\b/i,
    /\byour call\b(?!\s+(?:was|is|has|had|got|gets)\b)/i,
    /\bup to you\b(?!\s+(?:was|is|has|had|got|gets)\b)/i,
    /\bplease advise\b/i,
    /\b(?:awaiting|waiting\s+(?:on|for))\s+your\s+(?:reply|response|confirmation|approval|decision|input|feedback|go-?ahead|sign-?off|answer|choice)\b/i,
    /\b(?:i'?ll|we'?ll|i\s+will|we\s+will)\s+(?:be\s+)?wait(?:ing)?\s+for\s+your\s+(?:reply|response|confirmation|approval|decision|input|feedback|go-?ahead|answer)\b/i,
    // ── 请求式：please + 动词；can/could/would/will you + 动词；I/we need|would like + your … ──
    /\b(?:please|kindly)\s+(?:also\s+|just\s+|first\s+|go\s+ahead\s+and\s+)?(?:confirm|approve|review|decide|choose|pick|reply|respond|select|advise|weigh\s+in(?:\s+on)?|sign\s+off(?:\s+on)?|double[-\s]?check|take\s+a\s+look(?:\s+at)?|have\s+a\s+look(?:\s+at)?|look\s+(?:over|at|into)|green-?light|authori[sz]e|accept|acknowledge|tell\s+me|check|give\s+(?:me\s+)?(?:your|the)\s+(?:thoughts|feedback|take|opinion)(?:\s+on)?)\b/i,
    /\b(?:can|could|would|will)\s+you\s+(?:please\s+|kindly\s+)?(?:confirm|approve|review|decide|choose|pick|reply|respond|select|advise|weigh\s+in(?:\s+on)?|sign\s+off(?:\s+on)?|double[-\s]?check|take\s+a\s+look(?:\s+at)?|have\s+a\s+look(?:\s+at)?|look\s+(?:over|at|into)|authori[sz]e|tell\s+me|go\s+ahead|give\s+(?:me\s+)?(?:your|the)\s+(?:go-?ahead|approval|green\s*light|answer|decision|ok|okay|thoughts|feedback|take|opinion)(?:\s+on)?)\b/i,
    /\b(?:i|we)\s+(?:need|require|want)\s+(?:you\s+to\s+)?(?:(?:confirm|approve|review|decide|choose|pick|reply|respond|sign\s+off(?:\s+on)?|double[-\s]?check|take\s+a\s+look(?:\s+at)?|have\s+a\s+look(?:\s+at)?|look\s+(?:over|at|into)|weigh\s+in(?:\s+on)?|advise|tell\s+me)\b|your\s+(?:approval|confirmation|decision|input|feedback|sign-?off|go-?ahead|review|reply|response|thoughts|take)\b)/i,
    /\b(?:i|we)(?:'d|\s+would)\s+(?:like|appreciate|love|want)\s+(?:you\s+to\s+)?(?:(?:confirm|approve|review|decide|choose|pick|reply|respond|sign\s+off(?:\s+on)?|double[-\s]?check|take\s+a\s+look(?:\s+at)?|have\s+a\s+look(?:\s+at)?|look\s+(?:over|at|into)|weigh\s+in(?:\s+on)?|advise|tell\s+me)\b|your\s+(?:approval|confirmation|decision|input|feedback|sign-?off|go-?ahead|review|reply|response|thoughts|take)\b)/i,
    /\b(?:would\s+you\s+mind|do\s+you\s+want\s+to)\s+(?:confirm|confirming|approve|approving|review|reviewing|decide|deciding|choose|choosing|pick|picking|reply|replying|respond|responding|double[-\s]?check|double[-\s]?checking|take\s+a\s+look|taking\s+a\s+look|have\s+a\s+look|having\s+a\s+look|look\s+(?:over|at|into)|looking\s+(?:over|at|into)|weigh\s+in|weighing\s+in|advise|advising|sign\s+off|signing\s+off)\b/i,
    /\b(?:if\s+you\s+(?:could|can|would)|when\s+you\s+(?:can|could|get\s+a\s+chance))\s+(?:please\s+)?(?:confirm|approve|review|decide|choose|pick|reply|respond|double[-\s]?check|take\s+a\s+look(?:\s+at)?|have\s+a\s+look(?:\s+at)?|look\s+(?:over|at|into)|weigh\s+in(?:\s+on)?|sign\s+off(?:\s+on)?|advise|check|give\s+(?:me\s+)?your\s+(?:thoughts|feedback|take|opinion))\b/i,
    // ── 条件式：if you agree/approve/are happy/are okay … → I'll/we'll/proceed/go ahead/start ──
    /\bif\s+you(?:\s+agree|\s+approve|\s+confirm|\s+sign\s+off|(?:'re|\s+are)\s+(?:happy|okay|ok|comfortable|fine|good|satisfied|on\s+board|in\s+agreement))\b[^.!?\n]{0,100}?\b(?:i'?ll|i\s+will|we'?ll|we\s+will|i\s+can|we\s+can|i'?m\s+going\s+to|we'?re\s+going\s+to|proceed|go\s+ahead|start|continue|begin|move\s+forward|implement|ship|publish|merge|run|do\s+it)\b/i,
    /\bif\s+(?:that|this|it|all|everything|the\s+(?:plan|proposal|approach|change|option|timeline|scope|result)|option\s*[a-z0-9]+)\s+(?:works|looks\s+good|looks\s+ok(?:ay)?|is\s+okay|is\s+ok|is\s+fine|is\s+acceptable|sounds\s+good|suits\s+you|is\s+good\s+(?:for\s+you|with\s+you)|is\s+alright|all\s+right|good)\b[^.!?\n]{0,100}?\b(?:i'?ll|i\s+will|we'?ll|we\s+will|i\s+can|we\s+can|i'?m\s+going\s+to|we'?re\s+going\s+to|proceed|go\s+ahead|start|continue|begin|move\s+forward|implement|ship|publish|merge|run|do\s+it)\b/i,
    // ── 选择 / 问句：A or B? / option 1 or 2? / which … do you want? / should I|we …? / would you like me to …? / does that work? ──
    /\b(?:option|choice)\s*[a-z0-9]+\s+or\s+(?:option\s*)?[a-z0-9]+\s*\?/i,
    /(?:^|[\s(])(?:[a-z])\s+or\s+[a-z]\s*\?/i,
    /(?:`[^`]+`|"[^"]+"|'[^']+'|「[^」]+」|“[^”]+”)\s+or\s+(?:`[^`]+`|"[^"]+"|'[^']+'|「[^」]+」|“[^”]+”)\s*\?/i,
    /\bwhich\b[^.!?\n]{0,60}?\b(?:do\s+you\s+want|do\s+you\s+prefer|would\s+you\s+prefer|should\s+(?:i|we)|would\s+you\s+like)\b[^.!?\n]{0,40}?\?/i,
    /\b(?:shall|should)\s+(?:i|we)\b[^.!?\n]{0,100}?\?/i,
    /\bwould\s+you\s+like\s+me\s+to\b[^.!?\n]{0,100}?\?/i,
    /\b(?:do\s+you\s+want\s+me\s+to|would\s+you\s+prefer)\b[^.!?\n]{0,100}?\?/i,
    /\bdoes\s+(?:that|this|it)\s+work(?:\s+for\s+you)?\s*\?/i,
    /\bwould\s+(?:that|this|it)\s+work(?:\s+for\s+you)?\s*\?/i,
    /\bhow\s+does\s+(?:that|this)\s+sound\s*\?/i,
    /\bdoes\s+(?:that|this)\s+sound\s+(?:good|ok|okay|fine|right|reasonable)\s*\?/i,
    /\bis\s+(?:that|this)\s+(?:okay|ok|fine|acceptable|good)\s*(?:with\s+you|for\s+you)?\s*\?/i,
    /\bworks\s+for\s+you\s*\?/i,
    /\bare\s+you\s+(?:okay|ok|happy|fine|comfortable|good)\s+(?:with|about)\b[^.!?\n]{0,60}?\?/i,
    /\bdo\s+you\s+(?:approve|agree|confirm|consent|accept)\b[^.!?\n]{0,60}?\?/i,
    // ── 审批按钮：click/press/tap Approve(& Run)（句首祈使或请求上文）；approve the plan（句首祈使或 please/can you…）──
    /(?:^[^\w\n]{0,4}|[,;:]\s*|(?:please\s+|kindly\s+|just\s+|simply\s+|then\s+|now\s+|you\s+can\s+|you\s+could\s+|you\s+should\s+|you'?ll\s+need\s+to\s+|you\s+need\s+to\s+|go\s+ahead\s+and\s+|once\s+you\s+|when\s+you\s+))(?:click|press|hit|tap)\s+(?:on\s+)?(?:the\s+)?[^\w\s]{0,4}\s*Approve\b/i,
    /(?:^[^\w\n]{0,4}|[,;:]\s*)(?:please\s+|kindly\s+|just\s+|go\s+ahead\s+and\s+)?approve\s+(?:the|this)\s+(?:plan|proposal|pr|pull\s+request|merge|change|approach|scope)\b(?!\s+(?:button|link|status|page|flow|step|option|control|action|dialog|modal|endpoint|api|ui)\b)/i,
    /\b(?:please|kindly|can\s+you|could\s+you|would\s+you|will\s+you|you\s+need\s+to|you'?ll\s+need\s+to|i\s+need\s+you\s+to|we\s+need\s+you\s+to|go\s+ahead\s+and)\s+approve\s+(?:the|this)\b/i,
]);

function withGlobalFlag(pattern) {
    return new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
}

const CN_MATCHERS = Object.freeze(CN_PATTERNS.map(withGlobalFlag));
const EN_MATCHERS = Object.freeze(EN_PATTERNS.map(withGlobalFlag));

/** 切句（保留句末标点）并带上句子在本窗口内的起始下标（UTF-16）。 */
function sentencesOf(text) {
    const out = [];
    const re = /[^.!?。！？\n]+[.!?。！？]?/gu;
    let match;
    while ((match = re.exec(text)) !== null) {
        const raw = match[0];
        const sentence = raw.trim();
        if (sentence === '') continue;
        const leading = raw.length - raw.trimStart().length;
        out.push({ text: sentence, start: match.index + leading });
    }
    return out;
}

/** 任意一个句式命中，且命中起点不早于 minStart（保证整个命中都在末尾 500 码点内）。 */
function anyPatternMatches(sentence, matchers, minStart) {
    for (const re of matchers) {
        re.lastIndex = 0;
        let match;
        while ((match = re.exec(sentence)) !== null) {
            if (match.index >= minStart) return true;
            if (match[0].length === 0) re.lastIndex += 1;
        }
    }
    return false;
}

/** 把末尾窗口切成 { prefix（窗口前一个码点，用于词边界判断）, tail（末尾 500 码点） }；坏输入返回 null。 */
function tailWindowPartsOf(text) {
    if (typeof text !== 'string' || text === '') return null;
    const cps = Array.from(text);
    if (cps.length <= GOAL_ASK_FOLLOWUP_TAIL_CHARS) return { prefix: '', tail: text };
    const prefix = cps[cps.length - GOAL_ASK_FOLLOWUP_TAIL_CHARS - 1] ?? '';
    const tail = cps.slice(-GOAL_ASK_FOLLOWUP_TAIL_CHARS).join('');
    return { prefix, tail };
}

/**
 * 取最终回复正文的“待用户决定”判定窗口（末尾 500 个 Unicode 码点；非字符串 / 空串 → ''）。
 * 只用于诊断与测试；判定本身见 `goalAskFollowupMatches`。
 *
 * @param {any} text 最终可见回复正文。
 * @returns {string}
 */
export function goalAskFollowupTailOf(text) {
    try {
        const parts = tailWindowPartsOf(text);
        return parts ? parts.tail : '';
    } catch {
        // degrade: 坏输入降级为空串，不抛错
        return '';
    }
}

/**
 * 最终可见回复正文是否在“向用户要决定”（中文高精度句式族 + 英文词表；只看末尾 500 个 Unicode 码点）。
 *
 * 判定流程（确定性、纯函数）：
 *   ① 取末尾 500 码点窗口（连同窗口前 1 个码点作为词边界上下文）；
 *   ② 先剔除“无需回复 / 已收到批准 / your approval was received / already confirmed / no action needed /
 *      no reply needed / for your information / fyi”等回执或非请求短语；
 *   ③ 按句末标点 / 换行切句；任一中文或英文句式在窗口内命中（且整个命中不早于窗口起点）→ true；
 *   ④ 任何异常 / 非字符串 / 空串 → false。
 *
 * 说明：英文规则为人工构造的正反例单测覆盖，没有线上英文样本，不宣称英文准确率。
 *
 * @param {any} replyText 助手给用户看的最终回复正文（接线层需已去掉 reasoning / 工具 / 注入区）。
 * @returns {boolean}
 */
export function goalAskFollowupMatches(replyText) {
    try {
        const parts = tailWindowPartsOf(replyText);
        if (parts === null) return false;
        let cleanTail = parts.tail;
        for (const re of NON_REQUEST_PATTERNS) cleanTail = cleanTail.replace(re, ' ');
        if (cleanTail.trim() === '') return false;
        const joined = parts.prefix + cleanTail;
        const minStart = parts.prefix.length;
        for (const sentence of sentencesOf(joined)) {
            if (sentence.start + sentence.text.length <= minStart) continue;
            const minInSentence = Math.max(0, minStart - sentence.start);
            if (anyPatternMatches(sentence.text, CN_MATCHERS, minInSentence)) return true;
            if (anyPatternMatches(sentence.text, EN_MATCHERS, minInSentence)) return true;
        }
        return false;
    } catch {
        // degrade: 坏输入降级为“未命中”，不抛错
        return false;
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 四、状态归一化 / 推进（纯函数：不修改入参，返回新状态）
// ─────────────────────────────────────────────────────────────────────────────

function nonNegativeIntOf(raw) {
    let value = raw;
    if (typeof value === 'string' && value.trim() !== '') value = Number(value);
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
    if (!Number.isSafeInteger(value)) return null;
    return value === 0 ? 0 : value;
}

function nonNegativeNumberOf(raw) {
    let value = raw;
    if (typeof value === 'string' && value.trim() !== '') value = Number(value);
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
    return value === 0 ? 0 : value;
}

function sessionKeyOf(raw) {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (trimmed === '') return '';
    return trimmed.slice(0, MAX_SESSION_KEY_CHARS);
}

function ensureSessionEntry(state, key) {
    if (!Object.prototype.hasOwnProperty.call(state.sessions, key)) {
        Object.defineProperty(state.sessions, key, {
            value: { pending: null, lastTriggeredAt: 0, lastTriggeredStep: 0, triggerCount: 0 },
            enumerable: true,
            writable: true,
            configurable: true,
        });
    }
    return state.sessions[key];
}

function clearedReasonOf(input) {
    if (input.userReplied === true) return 'user-replied';
    if (input.goalAskCalled === true) return 'goal-ask-called';
    if (input.pendingQuestion === true) return 'pending-question';
    return '';
}

/**
 * 规整落盘状态（坏形状回落 `{version:1, sessions:{}}`；只保留白名单键；跳过原型键；不改入参；不抛错）。
 *
 * 每个会话只保留：
 *   · `pending`：`null` 或 `{ askedTurn, askedStep, armedAt, dueNextStep }`（`askedStep` 缺失/非法 → 视为没有待提醒）；
 *   · `lastTriggeredAt` / `lastTriggeredStep` / `triggerCount`：只增诊断字段（到期即记，无论开关是否实际注入）。
 * 空会话条目（无待提醒且无触发记录）不保留。
 *
 * @param {any} raw 读盘解析后的对象（或任意坏输入）。
 * @returns {{version:number, sessions: Record<string, {pending: {askedTurn:number,askedStep:number,armedAt:number,dueNextStep:boolean}|null, lastTriggeredAt:number, lastTriggeredStep:number, triggerCount:number}>}}
 */
export function normalizeGoalAskFollowupState(raw) {
    const empty = () => ({ version: GOAL_ASK_FOLLOWUP_STATE_VERSION, sessions: {} });
    try {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return empty();
        const source = raw.sessions;
        if (!source || typeof source !== 'object' || Array.isArray(source)) return empty();
        const sessions = {};
        for (const sessionId of Object.keys(source)) {
            if (sessionId === '' || sessionId === '__proto__' || sessionId === 'constructor' || sessionId === 'prototype') continue;
            const key = sessionId.slice(0, MAX_SESSION_KEY_CHARS);
            if (key === '') continue;
            const value = source[sessionId];
            if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
            let pending = null;
            const pendingRaw = value.pending;
            if (pendingRaw && typeof pendingRaw === 'object' && !Array.isArray(pendingRaw)) {
                const askedStep = nonNegativeIntOf(pendingRaw.askedStep);
                if (askedStep !== null) {
                    pending = {
                        askedTurn: nonNegativeIntOf(pendingRaw.askedTurn) ?? 0,
                        askedStep,
                        armedAt: nonNegativeNumberOf(pendingRaw.armedAt),
                        dueNextStep: pendingRaw.dueNextStep === true,
                    };
                }
            }
            const entry = {
                pending,
                lastTriggeredAt: nonNegativeNumberOf(value.lastTriggeredAt),
                lastTriggeredStep: nonNegativeIntOf(value.lastTriggeredStep) ?? 0,
                triggerCount: nonNegativeIntOf(value.triggerCount) ?? 0,
            };
            if (entry.pending === null
                && entry.lastTriggeredAt === 0
                && entry.lastTriggeredStep === 0
                && entry.triggerCount === 0) {
                continue;
            }
            Object.defineProperty(sessions, key, {
                value: entry,
                enumerable: true,
                writable: true,
                configurable: true,
            });
        }
        return { version: GOAL_ASK_FOLLOWUP_STATE_VERSION, sessions };
    } catch {
        // degrade: 坏状态形状降级为空状态，不抛错
        return empty();
    }
}

/**
 * 读某会话当前待提醒（返回副本；没有 / 坏输入 → null）。不修改入参。
 *
 * @param {any} state 状态对象（任意形状）。
 * @param {any} sessionId 会话 id。
 * @returns {{askedTurn:number, askedStep:number, armedAt:number, dueNextStep:boolean}|null}
 */
export function goalAskFollowupPendingOf(state, sessionId) {
    try {
        const normalized = normalizeGoalAskFollowupState(state);
        const key = sessionKeyOf(sessionId);
        if (key === '' || !Object.prototype.hasOwnProperty.call(normalized.sessions, key)) return null;
        const pending = normalized.sessions[key].pending;
        return pending ? { ...pending } : null;
    } catch {
        // degrade: 坏输入降级为没有待提醒，不抛错
        return null;
    }
}

/**
 * 记录一次“最终回复在向用户要决定”（记一条待提醒；同一会话只留一条，新问句把起点重置为最新一次）。
 *
 * @param {any} state 状态对象。
 * @param {{sessionId?: any, turn?: any, step?: any, at?: any, suppressed?: any, goalAskCalled?: any, pendingQuestion?: any}} [input]
 *   · sessionId 必填（非空字符串）；turn 为提问所在 turn（非负整数，缺失记 0 → 只走 12 步路径）；
 *   · step 为提问时的累计模型步序号（非负整数；缺失/非法 → 不挂新待提醒）；
 *   · at 为 armedAt 时间戳（可缺省 0）；
 *   · suppressed / goalAskCalled / pendingQuestion 任一为 true（本 turn 已调用 goal_ask、已有待答问题等）
 *     → 不挂新的，并清掉该会话旧的待提醒。
 * @returns {any} 新状态（不改入参；坏输入不抛错）。
 */
export function recordGoalAskFollowupAsk(state, input = {}) {
    const normalized = normalizeGoalAskFollowupState(state);
    try {
        if (!input || typeof input !== 'object' || Array.isArray(input)) return normalized;
        const sessionId = sessionKeyOf(input.sessionId);
        if (sessionId === '') return normalized;
        const suppressed = input.suppressed === true || input.goalAskCalled === true || input.pendingQuestion === true;
        if (suppressed) {
            if (Object.prototype.hasOwnProperty.call(normalized.sessions, sessionId)) {
                normalized.sessions[sessionId].pending = null;
                return normalizeGoalAskFollowupState(normalized);
            }
            return normalized;
        }
        const askedStep = nonNegativeIntOf(input.step);
        if (askedStep === null) return normalized;
        const entry = ensureSessionEntry(normalized, sessionId);
        entry.pending = {
            askedTurn: nonNegativeIntOf(input.turn) ?? 0,
            askedStep,
            armedAt: nonNegativeNumberOf(input.at),
            dueNextStep: false,
        };
        return normalizeGoalAskFollowupState(normalized);
    } catch {
        // degrade: 坏输入保持原状态（已归一化），不抛错
        return normalized;
    }
}

/**
 * 清掉某会话的待提醒（用户回复 / 已挂起 / 人工取消等）；其它会话不动；不改入参；不抛错。
 *
 * @param {any} state 状态对象。
 * @param {any} sessionId 会话 id。
 * @returns {any} 新状态。
 */
export function clearGoalAskFollowup(state, sessionId) {
    const normalized = normalizeGoalAskFollowupState(state);
    try {
        const key = sessionKeyOf(sessionId);
        if (key === '' || !Object.prototype.hasOwnProperty.call(normalized.sessions, key)) return normalized;
        if (normalized.sessions[key].pending === null) return normalized;
        normalized.sessions[key].pending = null;
        return normalizeGoalAskFollowupState(normalized);
    } catch {
        // degrade: 坏输入保持原状态（已归一化），不抛错
        return normalized;
    }
}

/**
 * `agent/pre-step` 推进：先处理清除条件，再判是否到期（先到者：`dueNextStep` 或累计模型步差 ≥ 12）。
 * 到期即把待提醒清空（同一待提醒只到期一次）并返回逐字文案；是否需要实际注入由接线层按开关决定
 * （开关关闭时仍写审计，且状态已清、不重试）。
 *
 * @param {any} state 状态对象。
 * @param {{sessionId?: any, step?: any, turn?: any, userReplied?: any, goalAskCalled?: any, pendingQuestion?: any, at?: any}} [input]
 *   · step 为当前累计模型步序号（与记录时的 step 同一把尺，取自会话 stepSeq）；
 *   · userReplied / goalAskCalled / pendingQuestion 任一为 true → 清待提醒、不注入；
 *   · step 非法或早于 askedStep（晚到 / 重启序号错乱）→ 不触发、不清、不抛错。
 * @returns {{state: any, due: boolean, text: string, cleared: ''|'user-replied'|'goal-ask-called'|'pending-question'}}
 */
export function advanceGoalAskFollowupStep(state, input = {}) {
    const normalized = normalizeGoalAskFollowupState(state);
    const inactive = { state: normalized, due: false, text: '', cleared: '' };
    try {
        if (!input || typeof input !== 'object' || Array.isArray(input)) return inactive;
        const sessionId = sessionKeyOf(input.sessionId);
        if (sessionId === '' || !Object.prototype.hasOwnProperty.call(normalized.sessions, sessionId)) return inactive;
        const entry = normalized.sessions[sessionId];
        const pending = entry.pending;
        if (!pending) return inactive;
        const clearedReason = clearedReasonOf(input);
        if (clearedReason !== '') {
            entry.pending = null;
            return { state: normalizeGoalAskFollowupState(normalized), due: false, text: '', cleared: clearedReason };
        }
        const currentStep = nonNegativeIntOf(input.step);
        if (currentStep === null || currentStep < pending.askedStep) return inactive;
        const dueByTurn = pending.dueNextStep === true;
        const dueBySteps = (currentStep - pending.askedStep) >= GOAL_ASK_FOLLOWUP_MAX_STEPS;
        if (!dueByTurn && !dueBySteps) return inactive;
        entry.pending = null;
        entry.lastTriggeredAt = nonNegativeNumberOf(input.at) || entry.lastTriggeredAt;
        entry.lastTriggeredStep = currentStep;
        entry.triggerCount += 1;
        return {
            state: normalizeGoalAskFollowupState(normalized),
            due: true,
            text: GOAL_ASK_FOLLOWUP_TEXT,
            cleared: '',
        };
    } catch {
        // degrade: 坏输入不触发、不抛错
        return inactive;
    }
}

/**
 * `agent/turn-stopping` 推进：提问后的**下一 turn 结束**（currentTurn > askedTurn）时把 `dueNextStep`
 * 置 true —— 下一个模型步开头由 `advanceGoalAskFollowupStep` 到期并注入一次；本函数从不直接注入。
 *
 * 同一 turn（currentTurn === askedTurn）的回合结束不会置到期；`askedTurn` 未知（0）或 turn 非法时不置到期
 * （仍可靠累计 12 个模型步到期）。userReplied / goalAskCalled / pendingQuestion 任一为 true → 清待提醒。
 *
 * @param {any} state 状态对象。
 * @param {{sessionId?: any, turn?: any, userReplied?: any, goalAskCalled?: any, pendingQuestion?: any}} [input]
 * @returns {{state: any, due: false, text: '', cleared: ''|'user-replied'|'goal-ask-called'|'pending-question'}}
 */
export function advanceGoalAskFollowupTurnEnd(state, input = {}) {
    const normalized = normalizeGoalAskFollowupState(state);
    const inactive = { state: normalized, due: false, text: '', cleared: '' };
    try {
        if (!input || typeof input !== 'object' || Array.isArray(input)) return inactive;
        const sessionId = sessionKeyOf(input.sessionId);
        if (sessionId === '' || !Object.prototype.hasOwnProperty.call(normalized.sessions, sessionId)) return inactive;
        const entry = normalized.sessions[sessionId];
        const pending = entry.pending;
        if (!pending) return inactive;
        const clearedReason = clearedReasonOf(input);
        if (clearedReason !== '') {
            entry.pending = null;
            return { state: normalizeGoalAskFollowupState(normalized), due: false, text: '', cleared: clearedReason };
        }
        const currentTurn = nonNegativeIntOf(input.turn);
        if (currentTurn === null || currentTurn <= 0) return inactive;
        if (!(pending.askedTurn > 0 && currentTurn > pending.askedTurn)) return inactive;
        if (pending.dueNextStep === true) return inactive;
        pending.dueNextStep = true;
        return { state: normalizeGoalAskFollowupState(normalized), due: false, text: '', cleared: '' };
    } catch {
        // degrade: 坏输入不置到期、不抛错
        return inactive;
    }
}
