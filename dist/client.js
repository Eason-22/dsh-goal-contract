/* source-sha256: 1b6ee276f8898b37 */
/* dsh-goal-contract 客户端产物（由 `node src/client.js` 从 src/client.js 生成，请勿手改） */
window.__ModuleLoader__.load({
  id: 'dsh-goal-contract',
  factory(require) {
    const React = require('react');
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
     * @module dsh-goal-contract/client
     */

    // ★★★ t191（R1）：**证据规则那一条，从服务端那一份 import 过来**（仓里**不再有第二份**）。
    //   ★ 为什么浏览器产物还能用：客户端产物是**单文件普通脚本**（构建段把 import 全剥掉），
    //     所以构建段会把这行 import **内联成字面量**（见 {@link buildClientArtifact}）——
    //     内联的值来自**服务端那一份常量**（src/accept-precheck.js 的 EVIDENCE_REQUIRED_RULE），
    //     **不是仓里手抄的第二份** ⇒ 规则一改，重建产物就跟着改，两边不可能一起过期。
    // ★★★ t194（机制一）：**回落表也一起 import**（面板那份 = 服务端那一份 NEXT_STEPS）。
    const EVIDENCE_REQUIRED_RULE = "**要交 evidence ⇔ 这条没有冻结判据**（有 checks ∨ judge=machine/human ∨ rubric 非空且非迁移件 ⇒ 免交）；judge=model 且 rubric≠claim ⇒ 免交，但评审员要机器输出才判得过 ⇒ 建议补 checks 或 evidence。";
    const NEXT_STEPS = {"env":[{"id":"fix-env","action":"补证","label":"先把环境修好，再用同一条命令跑通后重新交证据","tool":"ops_bash","params":"command: \"<同一条命令>\"（先用 pwd 确认工作目录）；修好依赖后把命令原文与退出码一起交上来","detail":"环境类失败不算「活没干」，也不该占补证次数。"},{"id":"rewrite-env","action":"改措辞","label":"把这条验收改写成不依赖当前环境的一条（写清在哪个环境跑）","tool":"goal_lifecycle","params":"action: 'amend'；milestones 里改写这一条（里程碑为父、验收条目为子；每条只写一个可观察行为）","detail":"标准与环境耦合时，先把标准说清在什么条件下成立。"},{"id":"deviation-env","action":"偏差流程","label":"环境长期不可用 → 走正式偏差单（原因 + 补偿证据 + 期限 + 到期复审）","tool":"goal_lifecycle","params":"action: 'amend'；reason 写「环境不可用 + 补偿证据 + 到期复审时间」","detail":"偏差单是正式出口，不是偷偷放过。"}],"brittle-evidence":[{"id":"file-evidence","action":"补证","label":"换一条不脆的证据：用文件证据（路径 + 该文件里应含的那段文字）","tool":"goal_milestone","params":"action: 'accept'；milestoneId: <里程碑 id>；acceptanceId: <验收条目 id>；evidence: [{kind:'file', path:'<文件路径>', expectContains:'<应含的那段文字>'}]。要不要交 evidence 看这条规则：**要交 evidence ⇔ 这条没有冻结判据**（有 checks ∨ judge=machine/human ∨ rubric 非空且非迁移件 ⇒ 免交）；judge=model 且 rubric≠claim ⇒ 免交，但评审员要机器输出才判得过 ⇒ 建议补 checks 或 evidence。","detail":"命令写得脆（引号/路径/权限）时，文件证据最稳。"},{"id":"rewrite-brittle","action":"改措辞","label":"把这条验收改写成一条命令就能证明的（写清工作目录与参数）","tool":"goal_lifecycle","params":"action: 'amend'；milestones 里改写这一条（里程碑为父、验收条目为子；每条只写一个可观察行为）","detail":"标准说得越具体，证据越不容易写脆。"},{"id":"waive-brittle","action":"弃","label":"确认这条不值得再试 → 经用户点头后从验收里去掉","tool":"goal_lifecycle","params":"action: 'amend'；从 milestones 里去掉这一条（需要用户点头）；reason 写清为什么不再试","detail":"弃是正式出路之一，不是偷偷放过。"}],"evidence-mismatch":[{"id":"direct-evidence","action":"补证","label":"换一类能**直接证明结论**的证据（别交过程、交结论）","tool":"goal_milestone","params":"action: 'accept'；evidence: [{kind:'command', command:'<一条直接断言结论的命令>'}] 或 {kind:'file', path, expectContains}","detail":"命令跑通了却不被认，多半是证据给的是过程、验收问的是结论。"},{"id":"rewrite-mismatch","action":"改措辞","label":"把验收改写成这条证据能直接证明的行为","tool":"goal_lifecycle","params":"action: 'amend'；milestones 里改写这一条（里程碑为父、验收条目为子；每条只写一个可观察行为）","detail":"「写结论」还是「写行为」，差别就在这一句。"},{"id":"deviation-mismatch","action":"偏差流程","label":"同一条连续判不够 → 走正式偏差单（原因 + 补偿证据 + 期限 + 到期复审）","tool":"goal_lifecycle","params":"action: 'amend'；reason 写「标准与证据不对应 + 补偿证据 + 到期复审时间」","detail":"连续撞墙说明标准写错了，得正式改，不是硬扛。"}],"compound":[{"id":"split-evidence","action":"补证","label":"先给其中一件事单独交一条证据（每件事一条命令）","tool":"goal_milestone","params":"action: 'accept'；index: <第几条>；milestone: <拆出来的那条里程碑 id>；evidence: [{kind:'command', command:'<只证明其中一件事的命令>'}]","detail":"一条验收塞多件事时，证据永远对不上号 —— 先拆。"},{"id":"rewrite-compound","action":"改措辞","label":"把这条验收拆成多条里程碑：每条只写一个可观察行为","tool":"goal_lifecycle","params":"action: 'amend'；milestones 里把这一条拆成 [{id:'m1', title:'…', acceptance:[{id:'a1', claim:'…'}]}, {id:'m2', title:'…', acceptance:[{id:'a1', claim:'…'}]}]","detail":"拆条是 §15.4 对复合验收的标准改法。"},{"id":"waive-compound","action":"弃","label":"其中一件事决定不做 → 经用户点头后把那一半去掉","tool":"goal_lifecycle","params":"action: 'amend'；acceptance 里删掉不做的那一半（需要用户点头）；reason 写清为什么不做","detail":"只做一半也要说清，不能含混过去。"}],"implementation-detail":[{"id":"observable-evidence","action":"补证","label":"换成能观察到行为的证据（用户/系统看得到什么变了）","tool":"goal_milestone","params":"action: 'accept'；evidence: [{kind:'command', command:'<一条能看出行为变化的命令>'}] 或 {kind:'file', path, expectContains}","detail":"实现细节（flag、变量、行数）不是可观察行为，证据再准也证明不了它。"},{"id":"rewrite-impl","action":"改措辞","label":"把实现词换成可观察行为：写「做完之后能看到什么变了」","tool":"goal_lifecycle","params":"action: 'amend'；acceptance 里把里程碑 title 改写成可观察行为（用户/系统看得到什么变了）","detail":"「flag 是 false」→「执行 X 之后界面上不再出现 Y」。"},{"id":"waive-impl","action":"弃","label":"这条标准没法被证明 → 经用户点头后从验收里去掉","tool":"goal_lifecycle","params":"action: 'amend'；从 acceptance 里去掉这一条（需要用户点头）；reason 写清为什么","detail":"写不出可观察行为的标准，留着只会一直卡住。"}],"unprovable":[{"id":"quantify-evidence","action":"补证","label":"换成可量化的判据：给出前后两个数字或一个明确的通过条件","tool":"goal_milestone","params":"action: 'accept'；evidence: [{kind:'command', command:'<一条能读出数字的命令>'}]","detail":"「更好」没法证，「从 1200ms 降到 800ms」能证。"},{"id":"rewrite-unprovable","action":"改措辞","label":"把「更好/更稳」换成带数字门槛的可证判据","tool":"goal_lifecycle","params":"action: 'amend'；acceptance 里把标题换成带数字门槛的判据（例如「同样输入下 P95 从 1200ms 降到 800ms」）","detail":"不可证的描述写进验收，二审会一直判不够。"},{"id":"deviation-unprovable","action":"偏差流程","label":"标准本身不可证 → 走正式偏差单（原因 + 补偿证据 + 期限 + 到期复审）","tool":"goal_lifecycle","params":"action: 'amend'；reason 写「标准不可证 + 补偿证据 + 到期复审时间」","detail":"标准不可证不是模型的错，得正式改标准。"}],"reviewer-down":[{"id":"retry-review","action":"补证","label":"等验收员恢复后把同一份证据重新提交一次","tool":"goal_milestone","params":"action: 'accept'；evidence: [<原来那份证据>]（二审恢复后重交，别换内容）","detail":"验收员挂掉/超时**不算**这次失败，不该占补证次数。"},{"id":"rewrite-reviewer","action":"改措辞","label":"把验收写得更可证，少依赖二审的主观判断","tool":"goal_lifecycle","params":"action: 'amend'；milestones 里改写这一条（里程碑为父、验收条目为子；每条只写一个可观察行为）","detail":"证据越硬，越不依赖「模型判不判得够」。"},{"id":"deviation-reviewer","action":"偏差流程","label":"长期没有验收员 → 走正式偏差单，改由人审","tool":"goal_lifecycle","params":"action: 'amend'；reason 写「验收员不可用 + 改由人审 + 到期复审时间」","detail":"缺评审员时，人审是正式出口。"}],"repeat-evidence":[{"id":"new-evidence","action":"补证","label":"交一条**新**证据：换命令、换参数或换证据类型","tool":"goal_milestone","params":"action: 'accept'；evidence: [{kind:'command', command:'<与上次不同的命令>'}] 或 {kind:'file', path, expectContains}","detail":"原样重交同一条证据，等于没交 —— 这次拒绝算模型的。"},{"id":"rewrite-repeat","action":"改措辞","label":"把验收改写成能直接断言的一条（少绕弯）","tool":"goal_lifecycle","params":"action: 'amend'；milestones 里改写这一条（里程碑为父、验收条目为子；每条只写一个可观察行为）","detail":"绕来绕去的标准，最容易逼出重复证据。"},{"id":"deviation-repeat","action":"偏差流程","label":"同一处连续撞墙 → 走正式偏差单（原因 + 补偿证据 + 期限 + 到期复审）","tool":"goal_lifecycle","params":"action: 'amend'；reason 写「反复交不上 + 补偿证据 + 到期复审时间」","detail":"反复撞墙多半是标准写错了，得正式改。"}],"acceptance-replaced":[{"id":"reaccept-replaced","action":"补证","label":"按新的验收措辞重新交一份能证明的证据","tool":"goal_milestone","params":"action: 'accept'；index: <第几条>；evidence: [{kind:'command', command:'<证明新措辞的命令>'}]","detail":"验收被改过之后，旧证据证明不了新标准 —— 重新交。"},{"id":"rewrite-replaced","action":"改措辞","label":"确认新措辞就是你要的 → 用新措辞重新声明这条","tool":"goal_lifecycle","params":"action: 'amend'；acceptance 里写清新措辞（每条只写一个可观察行为）","detail":"改措辞要留痕，旧的别悄悄丢掉。"},{"id":"waive-replaced","action":"弃","label":"旧的这条已经作废 → 经用户点头后把旧记录留在账本里、不再追","tool":"goal_lifecycle","params":"action: 'amend'；reason 写清「验收已整段替换，旧的这条不再追」","detail":"作废不等于删除：留痕、可恢复。"}],"real-failure":[{"id":"rerun-real","action":"补证","label":"把活做完再跑一次同一条命令，把真实输出与退出码重新交上来","tool":"goal_milestone","params":"action: 'accept'；evidence: [{kind:'command', command:'<同一条命令>'}]（这次要先真的跑通）","detail":"这次拒绝算模型的：证据证明事情还没做成。"},{"id":"rewrite-real","action":"改措辞","label":"若验收标准本身写错了 → 改写成能证明的标准","tool":"goal_lifecycle","params":"action: 'amend'；milestones 里改写这一条（里程碑为父、验收条目为子；每条只写一个可观察行为）","detail":"标准确实写错时才走这条；活没做完就别改标准。"},{"id":"waive-real","action":"弃","label":"确认这条本轮不做 → 经用户点头后从验收里去掉","tool":"goal_lifecycle","params":"action: 'amend'；从 acceptance 里去掉这一条（需要用户点头）；reason 写清为什么这轮不做","detail":"弃是正式出路之一，但要先跟用户说清。"}],"unknown":[{"id":"complete-reading","action":"补证","label":"补齐读数再交一次：命令原文 + 真实输出 + 退出码","tool":"goal_milestone","params":"action: 'accept'；evidence: [{kind:'command', command:'<命令原文>'}]（宿主会跑出真实退出码与输出）","detail":"没有可判定的读数时，不许把这次拒绝算成任何一类。"},{"id":"rewrite-unknown","action":"改措辞","label":"把验收写得更可证（一条只写一个可观察行为）","tool":"goal_lifecycle","params":"action: 'amend'；milestones 里改写这一条（里程碑为父、验收条目为子；每条只写一个可观察行为）","detail":"读不出读数，往往是因为标准说得太含糊。"},{"id":"waive-unknown","action":"弃","label":"这条判不了 → 经用户点头后从验收里去掉","tool":"goal_lifecycle","params":"action: 'amend'；从 acceptance 里去掉这一条（需要用户点头）；reason 写清为什么","detail":"判不了的条目留着只会一直卡住。"}]};
    // ★★★ t217（F1）：面板与服务端**共用**的那几句文案从 `debts.js` 拿（那是个叶子模块）——
    //   以前面板这份与服务端那份各写一份字面量，而「文案单源」守卫只扫「工具说明 + 参数树 +
    //   导出常量」⇒ 内联文案与对象文案表都不在面上 ⇒ 手抄看不见。
    //   ★ 客户端产物是单文件普通脚本，构建段会把这条 import **内联成字面量**
    //     （见 buildClientArtifact 的 `./debts.js` 内联表）；模块本身不进产物。
    const DEBT_ERROR_CONTENT_EMPTY = "欠账内容不能为空";
    const DEBT_ERROR_EVIDENCE_REQUIRED = "证据必填：写清这条欠账在哪里能核对（路径 / 命令 / 链接）";
    const DEBT_LOCK_SHELL_BYPASS_NOTE = "只有 write / edit 这类带 file_path 的工具会被拦；在 bash / pwsh 里跑脚本改文件绕得过锁（没有物理强制层）。";
    /** 选项卡 id（宿主里唯一）。 */
    const GOAL_TAB_ID = 'dsh-goal-contract';

    /** 选项卡名（中文）。 */
    const GOAL_TAB_LABEL = '目标契约';

    /**
     * 选项卡排序。原生三个选项卡在前，已装插件用 20（context）/ 30（fleet），
     * 本插件排在它们之后（40）。
     */
    const GOAL_TAB_ORDER = 40;

    /**
     * 状态路由路径（与服务端 src/state-route.js 一致）。
     *
     * ★ **不带前导斜杠**（这是修「目标」页签空白 / 按钮无法同步的关键）：
     *   桌面版渲染进程的页面协议是 `dsh-app://app/`，宿主的 webServer **只放行
     *   `/api/` 下的路径**（实测：请求 `/_dsh/…` → **403**，
     *   请求 `/api/dsh-goal-contract/state` → 通过路径闸，只是缺会话 cookie → 401）。
     *   官方插件（dsh-context）用的写法就是 `fetch(\`api/dsh-context/detail\`)` ——
     *   **相对路径、无前导斜杠**：在 `dsh-app://app/` 下解析成
     *   `dsh-app://app/api/dsh-goal-contract/state`，正好落在 `/api/` 下面。
     *   ★ 写了前导斜杠就变成绝对路径 `dsh-app://app/_dsh/…` → 403（老 bug）。
     *
     * ★ **取数方式 = POST + JSON 请求体**（2026-11-05，照抄 dsh-context）：
     *   官方插件 dsh-context 的客户端产物写的是
     *   `fetch('api/dsh-context/detail', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({ sessionId }) })`
     *   —— **相对路径 + POST + 请求体、没有查询字符串**，它在桌面版**完全正常**。
     *   我们原来用 GET + 查询串，同一条路由从桌面页面取数却是 403。
     *   唯一没验证过的差别就是这个 → 直接照抄能跑通的写法（不猜、不微调）。
     *   服务端**同时**保留 GET（托管模式 / 外部调用 / 老测试还在用），两种方式
     *   汇到**同一份**校验与返回逻辑。
     */
    const STATE_ROUTE_PATH = 'api/dsh-goal-contract/state';

    // ── 目标变更浮窗（2026-11-06 用户口径：「约 3 秒倒计时自动关、也能手动关」）──────
    /** 每个会话上一次看到的**目标修订号**（用来判断「目标被调过」）。 */
    // ★ 导出是为了让用例能**直接验「按会话隔离」这件事**——
    //   否则这条只能靠 `src.includes(...)` 字符串守卫，而字符串守卫挡不住
    //   「把 Map 换成一个全局标量但函数名不变」这种回归。
    const lastGoalRevision = new Map();

    /**
     * 面板**首屏缓存**（按会话 id 存最近一次**成功**取到的目标状态）。
     *
     * ★ 为什么要有它（用户原话：「每次点进去它都是空的，然后可能要过 2~3 秒它才会弹出内容来」）：
     *   GoalPanel 每次打开都是**全新的组件实例**，`useState(null)` ⇒ 首屏**必空白**，
     *   要等后台那次取数回来才有内容。这里把上一次成功取到的那份先放着，
     *   面板挂载时先从缓存里取 —— 第二次打开**首屏就有内容**，后台那次取数照旧跑（用来刷新）。
     *
     * ★ 边界（口径写死，别顺手扩大）：
     *   - **只缓存成功的那份**（失败分支一个字都不改：失败时不清缓存，那是另一处语义改动，另开单）；
     *   - 这里**只负责 get / set**，**不负责失效策略**（什么时候该丢弃由别的单子定）。
     */
    const goalStateCache = new Map();

    /**
     * 面板**订阅宿主投影**时收到的最新一份（按会话 id 存：`{revision, contract, entries}`）。
     *
     * ★ 为什么要有它（2026-12-05 用户报障「面板的里程碑数量跟进度条对不上」）：
     *   面板挂载时会**取一次数**（状态路由），同时它**订阅了宿主投影** ——
     *   这两条路会赛跑：投影先到（**新**数据）→ 取数的响应后到（**旧**数据）⇒
     *   **旧数据把新数据盖回去** ⇒ 面板又停在旧数字上（正是这次要修的那个病）。
     *   ⇒ 判据：**修订号更大的一份才算数**（修订号只增不减）。
     *   ★ 没有投影数据时（拿不到投影 / 投影还没推过）这张表是空的 ⇒ 行为与从前一模一样。
     *
     * ★★ 2026-12-05（T59）：这张表**必须有界** —— 从前**只 set 不 delete**，
     *   会话开得多了、每条都留着一份账本数组 ⇒ 客户端（常驻的浏览器脚本）
     *   长期驻留内存的苗头。
     *   ⇒ 淘汰口径**照抄本仓已有写法**（`src/index.js` 的 `pendingCompanionRecord` /
     *   `idleNoProgressRecord`）：**命中刷新插入顺序 + 超上限淘汰最久没动的那条**。
     */
    const goalProjectionLiveBySession = new Map();

    /** 这张表**最多留几个会话**（超出上限就淘汰最久没动的那条）。 */
    const GOAL_PROJECTION_LIVE_MAX_SESSIONS = 20;

    /**
     * 记下「投影给的这一份」（按会话 id），并让这张表**保持有界**。
     *
     * ★ 淘汰口径（照抄本仓 `src/index.js` 的 `pendingCompanionRecord`）：
     *   - 写入前**先 `delete` 再 `set`** ⇒ Map 的插入顺序 = 最近更新的顺序
     *     （`Map.set` 命中已有键**不会**挪位置 ⇒ 必须先删）。
     *   - 超出上限 ⇒ 从**最前面**（最久没动的那条）开始删。
     * ★★ **当前这条永远不删** —— 真正兜住它的是上面那句「先 delete 再 set」：
     *   写完它就被挪到**队尾**，而淘汰只从**队首**取 ⇒ 删不到它。
     *
     * @param {string} sessionId 会话 id。
     * @param {{revision: number, contract: object|null, entries: Array}} live 投影给的那一份。
     * @param {Map<string, object>} [cache] 缓存表（默认就是模块里那张；单测可传自己的）。
     * @returns {Map<string, object>} 同一张表（调用方接着用）。
     */
    function rememberGoalProjectionLive(sessionId, live, cache = goalProjectionLiveBySession) {
        const id = String(sessionId ?? '');
        if (id === '') return cache;
        // 刷新插入顺序（Map 按插入序遍历）⇒ 淘汰时先淘汰最久没动的那个。
        cache.delete(id);
        cache.set(id, live);
        while (cache.size > GOAL_PROJECTION_LIVE_MAX_SESSIONS) {
            const oldest = cache.keys().next();
            if (oldest.done === true) break;
            // ★ 兜底守卫：队首恰好是当前这条时停手（正常流程里它已在队尾、够不到这里；留着防口径变化）。
            if (oldest.value === id) break;
            cache.delete(oldest.value);
        }
        return cache;
    }

    /**
     * 「取数那份」与「投影那份」合并：**修订号更大的一份才算数**，但**逐字段判空**。
     *
     * ★ 为什么要逐字段判空（T59）：投影那份的 `contract` 可能是 `null`
     *   （`src/projection.js` 里 `contract: payload.contract ?? null`）。
     *   从前是**整份盖掉**（`contract: live.contract`）⇒ 万一出现
     *   「投影修订号更大、但视图里 contract 是 null」，面板的契约就被打成**空**
     *   ⇒ 面板显示成「没有目标」。
     *   ⇒ 口径：**逐字段判** —— 投影那份里 `contract` 不是对象就**不盖**
     *     （保留取数那份的），`entries` 不是数组同理；`revision` 照旧「更大才算数」。
     *   ★ **没有改「谁新用谁」那条口径**：还是修订号大的一份才算数。
     *
     * @param {object} baseData 面板挂载时那次**取数**拿到的数据。
     * @param {{revision: number, contract: object|null, entries: Array}|undefined} live 投影那份。
     * @returns {object} 面板要用的那一份。
     */
    function mergeGoalProjectionLive(baseData, live) {
        const base = isPlainObject(baseData) ? baseData : {};
        if (!isPlainObject(live)) return base;
        const liveRev = Number(live.revision ?? 0);
        const baseRev = Number(base.revision ?? 0);
        if (!Number.isFinite(liveRev) || !Number.isFinite(baseRev)) return base;
        // ★ 修订号**不更大** ⇒ 不用投影那份（与从前逐条相同）。
        if (liveRev <= baseRev) return base;
        const merged = { ...base };
        // ★ 逐字段判空：投影那份缺这一项 ⇒ **不盖**（保留取数那份的）。
        if (isPlainObject(live.contract)) merged.contract = live.contract;
        if (Array.isArray(live.entries)) merged.entries = live.entries;
        merged.revision = liveRev;
        return merged;
    }

    /**
     * 从状态路由回包里挑**面板状态**那几样（写完重取时**局部**并进面板状态用）。
     *
     * ★ 为什么只挑这几样、**不整份替换**：
     *   - 回包里**有**的（契约 / 账本 / 计数 / 完成度 / 修订号）⇒ **换新的**（写完要看到新值）；
     *   - 回包里**没有**的 ⇒ **保留面板手上那份**（面板状态里还有展开项、设置草稿这些
     *     面板自己的东西，整份替换会把它们连同契约一起抹掉 ⇒ 面板变成「没有目标」）。
     *   ★ 形状不对的（完成度不是对象 / 字段缺失）⇒ **不换**（宁可沿用旧的，
     *     也不要把一个空值打进状态里）。
     *
     * @param {any} data 状态路由回包里的 data。
     * @returns {object} 可以并进面板状态的那几样（没有就返回空对象）。
     */
    function pickGoalStateFields(data) {
        if (!isPlainObject(data)) return {};
        const picked = {};
        if (isPlainObject(data.contract)) picked.contract = data.contract;
        if (Array.isArray(data.entries)) picked.entries = data.entries;
        if (Number.isFinite(Number(data.revision))) picked.revision = Number(data.revision);
        if (Number.isFinite(Number(data.entryTotal))) picked.entryTotal = Number(data.entryTotal);
        if (typeof data.entriesTruncated === 'boolean') picked.entriesTruncated = data.entriesTruncated;
        const progress = readAcceptanceProgress(data.acceptanceProgress);
        if (progress !== null) picked.acceptanceProgress = progress;
        return picked;
    }

    /** 浮窗自增序号（同一个修订号只弹一次，重渲染也不会重复弹）。 */
    let goalToastSeq = 0;
    /** 浮窗自动关闭的秒数（用户拍板「约 3 秒」）。 */
    // ★ 浮窗停留秒数（用户 2026-11-06 改：3 秒太短，来不及看清 → 5 秒）。
    const GOAL_TOAST_SECONDS = 5;

    /**
     * 「这次读到的新数据要不要弹『目标已调整』」的**唯一判定**（纯函数，可单测）。
     *
     * ★ 为什么单独抽出来：判定分散在渲染里最容易写错 ——
     *   - 首次加载（prev 为 0）**不算变更**，否则每次进页面都弹一次，变成噪音；
     *   - 只比**变大**：修订号回退（理论上不该发生）不该弹「已调整」。
     *
     * @param {number} prevRevision 上一次看到的修订号（没看过就是 0）。
     * @param {number} nextRevision 这次读到的修订号。
     * @returns {boolean}
     */
    function shouldAnnounceGoalChange(prevRevision, nextRevision) {
        const prev = Number(prevRevision ?? 0);
        const next = Number(nextRevision ?? 0);
        if (!Number.isFinite(prev) || !Number.isFinite(next)) return false;
        return prev > 0 && next > prev;
    }

    /**
     * 构造「读目标状态」的 fetch 参数（**POST + JSON 请求体**）。
     *
     * ★ 为什么**不**用 GET + 查询字符串（真机实测的 403）：
     *   桌面版页面协议是 `dsh-app://app/`，相对路径 `api/dsh-goal-contract/state`
     *   解析过去正好落在宿主放行的 `/api/` 下面 —— 路径这一关本来就过；
     *   真正过不去的是「GET + 查询串」这个**请求形态**本身：
     *   同 profile 里能跑通的 dsh-context 用的正是 **POST + 请求体**。
     *   照抄它的写法（同一个形状、同一套头名），不去猜别的变体。
     *
     * ★ 请求体里**不再**带对齐读数：2026-11-05 起对齐改成**纯 CSS**（宿主 CSS 变量），
     *   客户端不再量布局 → 没有读数可带（服务端那边的 align 透传留着，老客户端不受影响）。
     *
     * @param {string} sessionId 会话 id（放在请求体里，**不进查询字符串**）。
     * @returns {{method: string, headers: Record<string, string>, body: string}} fetch 的第二参数。
     */
    function buildStateRequestInit(sessionId, entryLimit = undefined) {
        const body = { sessionId: typeof sessionId === 'string' ? sessionId : '' };
        // ★★ T4（2026-12-12）：**可选**的条数上限（0 = 全量）。
        //   不给就不带这个键 ⇒ 老服务端收到的请求体与从前**一模一样**（兼容口径）。
        const limit = normalizeClientEntryLimit(entryLimit);
        if (limit !== undefined) body.entryLimit = limit;
        return {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        };
    }

    // ── 取数仓库（per-session；同一个刷新信号只发一次请求） ──────────────────────
    //
    // ★ 为什么要有它（2026-12-12，性能清亮 T4）：
    //   「输入框上方横幅」「提问铃铛」「进度条」「打断红条」「目标面板」
    //   **各自**订阅**同一个**刷新信号、**各自**发一条 `POST api/dsh-goal-contract/state`
    //   ⇒ 同一个信号一次刷新要付**两遍**全量构建（回包 5MB 起步）。
    //   ⇒ 这里做一份**按会话**的取数仓库：在途去重 + 订阅通知（+ 首屏缓存）。
    //
    // ★ 三条口径（不许改；t12 按 §14「一个决定只有一条路」收过一次）：
    //   ① **在途去重**：同一次变化（同一个触发源 / 同一个 `refreshSeq`）只发**一条**请求；
    //      后来的人拿**同一个** Promise。
    //   ② **挂载不共享**：挂载时那次取数（没有触发源、没有刷新信号）**每次都重新发**
    //      —— 它不登记去重键。★ 旧的那条「缓存复用」分支在 t12 **删了**：所有调用点都
    //      带触发源或显式 `fresh`，那条分支**一行都执行不到**（死代码只会骗下一个读代码的人）。
    //      首屏缓存走 {@link readCachedGoalState}（面板第二次打开时用），那是另一件事。
    //   ③ **失败可重试**：失败 ⇒ 清在途标记、**保留旧数据**；下一次调用照常再发一条。
    //
    // ★ 兼容：服务端没给 `entryTotal` / `entriesTruncated`（老服务端）⇒
    //   不显示裁剪提示、不请求全量 —— 行为与从前**逐条相同**。

    /** 每个会话最新的一份（`{ result, data, failed, full, at }`）。 */
    const goalStateRecords = new Map();

    /** 这张表**最多留几个会话**（超出上限就淘汰最久没动的那条）。 */
    const GOAL_STATE_MAX_SESSIONS = 20;

    /** 每个会话的**在途**请求（`sessionId` → `去重键` → Promise）。 */
    const goalStatePending = new Map();

    /** 每个会话的订阅者（数据更新时通知；返回取消函数）。 */
    const goalStateSubscribers = new Map();

    /** 全局自增序号（用来判「这一份是不是**最新**的」）。 */
    let goalStateSeq = 0;

    /** 每个会话**最新发出**的那条请求的序号（用来判「这一份是不是**过期**的」）。 */
    const goalStateLatestSeq = new Map();

    /** 触发源（投影视图对象）→ 一个稳定的小 id（WeakMap：不留引用，不把视图钉住）。 */
    const goalStateTriggerIds = new WeakMap();
    let goalStateTriggerSeq = 0;

    /**
     * 「全量那份」瘦身时保留多少条（**回包窗口的默认值**，与服务端 `PANEL_ENTRY_LIMIT` 一致）。
     *
     * ★ 为什么要瘦身（t12 finding 9）：全量回包可能有 5000 条 × 4.5KB ≈ 22MB；
     *   客户端是**常驻的浏览器脚本**，留几份全量就是内存只涨不落。
     *   ⇒ 只有**最近 1 个会话**的全量会被留着（面板正开着的那一个），其余就地瘦回这个条数。
     */
    const PANEL_ENTRY_TAIL = 200;

    /**
     * 把一份取数结果里的 `entries` 裁到尾部 {@link PANEL_ENTRY_TAIL} 条（**浅拷贝**，不改入参）。
     *
     * @param {any} result 取数结果（`{data:{entries}}`）或载荷本身。
     * @returns {any} 瘦身后的那一份（形状不对 / 本来就不长 ⇒ 原样返回）。
     */
    function trimResultEntries(result) {
        if (!isPlainObject(result)) return result;
        const data = isPlainObject(result.data) ? result.data : null;
        if (data && Array.isArray(data.entries) && data.entries.length > PANEL_ENTRY_TAIL) {
            return { ...result, data: { ...data, entries: data.entries.slice(-PANEL_ENTRY_TAIL) } };
        }
        return result;
    }

    /**
     * 「加载全部」那条请求的**触发源**（**一个常量对象** ⇒ 键永远一样）。
     *
     * ★ 为什么用常量对象：连点两次「加载全部」⇒ 同一个触发源 ⇒ 取数仓库合成**一条**请求
     *   （不会连点就多付一遍全量）。
     */
    const GOAL_FULL_ENTRIES_TRIGGER = Object.freeze({ kind: 'full-entries' });

    /**
     * 把请求里的 `entryLimit` 归一成「回几条」（**纯函数**；非法值不抛）。
     *
     * ★ 口径（与服务端 `normalizeEntryLimit` 对齐，但**更保守**）：
     *   - **不给**（undefined / null）⇒ **不带这个键**（老服务端收到的请求体与从前一样）；
     *   - **0** ⇒ 全量；
     *   - 正整数 ⇒ 就这么多条；
     *   - 其它（负数 / 非整数 / 非数字）⇒ **不带这个键**（不许悄悄变成「全量」）。
     *
     * @param {any} value 调用方给的值。
     * @returns {number|undefined} 归一后的值（undefined = 不带这个键）。
     */
    function normalizeClientEntryLimit(value) {
        if (value === undefined || value === null) return undefined;
        if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
        if (value === 0) return 0;
        if (!Number.isInteger(value) || value < 0) return undefined;
        return value;
    }

    /**
     * 触发源 → 一个稳定的去重键（**纯函数**；不是对象 ⇒ 空串）。
     *
     * ★ 为什么用 WeakMap 换 id：直接拿视图对象当 Map 的键会在它身上挂引用
     *   （视图换了就再也回收不掉）⇒ 换成一个小 id，WeakMap 自己管生命周期。
     *
     * @param {any} trigger 触发源（一般是**同一份投影视图对象**）。
     * @returns {string} 去重键（空串 = 没有触发源）。
     */
    function goalStateTriggerKey(trigger) {
        if (!trigger || typeof trigger !== 'object') return '';
        let id = goalStateTriggerIds.get(trigger);
        if (id === undefined) {
            goalStateTriggerSeq += 1;
            id = goalStateTriggerSeq;
            goalStateTriggerIds.set(trigger, id);
        }
        return `t${id}`;
    }

    /**
     * 读**已经取到**的那一份（**纯读**；不发请求、不改缓存）。
     *
     * ★ 失败之后**照样读得到上一次那一份**（失败不许把旧数据抹掉）——
     *   但「下一次要不要重新取」由 `getGoalState` 自己判（失败 ⇒ 重新取）。
     *
     * @param {string} sessionId 会话 id。
     * @returns {any|null} 上次**成功**取到的那份结果（没有 ⇒ null）。
     */
    function readCachedGoalState(sessionId) {
        const id = typeof sessionId === 'string' ? sessionId : '';
        if (id === '') return null;
        const record = goalStateRecords.get(id);
        if (!record) return null;
        return record.result ?? null;
    }

    /**
     * 读上一次成功那份里的**验收完成度**（`acceptanceProgress`；B1）。
     *
     * ★ 谁在用：横幅（它只存 contract / entries 两样，不想再加一个 hook ——
     *   假 React 是按 hook 调用顺序喂状态的，加在中间会把后面全错位）。
     *   ⇒ 从**仓库里那份结果**读，与它自己那次请求是同一份数据。
     *
     * @param {string} sessionId 会话 id。
     * @returns {{doneItems: number, totalItems: number, doneMilestones: number, totalMilestones: number}|null}
     */
    function readCachedAcceptanceProgress(sessionId) {
        const result = readCachedGoalState(sessionId);
        return readAcceptanceProgress(isPlainObject(result?.data) ? result.data.acceptanceProgress : null);
    }

    /**
     * 「上一次那份是不是**全量**请求取回来的」（`entryLimit: 0`）。
     *
     * ★ 谁在用：台账卡那个「加载全部」入口 —— 已经是全量却**还是被裁**（会话超过服务端
     *   硬上限）⇒ 不再给「加载全部」（点了也不会有更多），改为说明「到上限了」。
     *
     * @param {string} sessionId 会话 id。
     * @returns {boolean}
     */
    function readCachedGoalStateIsFull(sessionId) {
        const id = typeof sessionId === 'string' ? sessionId : '';
        if (id === '') return false;
        return goalStateRecords.get(id)?.full === true;
    }

    /**
     * 订阅某个会话的取数结果（数据更新时通知）。
     *
     * ★ 谁在用：横幅 / 铃铛 / 进度条 / 面板 —— 它们各自的 `setState` 照旧，
     *   但**数据源是同一份**（这一份由仓库统一取、统一缓存）。
     *
     * @param {string} sessionId 会话 id。
     * @param {(result: any) => void} listener 数据更新时调用（出错就吞掉，不影响别人）。
     * @returns {() => void} 取消订阅函数。
     */
    function subscribeGoalState(sessionId, listener) {
        const id = typeof sessionId === 'string' ? sessionId : '';
        if (id === '' || typeof listener !== 'function') return () => {};
        let set = goalStateSubscribers.get(id);
        if (!set) {
            set = new Set();
            goalStateSubscribers.set(id, set);
        }
        set.add(listener);
        return () => {
            const current = goalStateSubscribers.get(id);
            if (!current) return;
            current.delete(listener);
            if (current.size === 0) goalStateSubscribers.delete(id);
        };
    }

    /**
     * 通知某些订阅者（**内部**：取数成功后调用）。
     *
     * ★ ★★ **只通知「请求发出时就已经订阅了」的那些**（快照）——
     *   后来才挂上的组件**不该**收到一份更早的请求的结果
     *   （它自己会取一次；收到旧的会把它的界面打成别处的数据）。
     *
     * @param {string} sessionId 会话 id。
     * @param {Set<Function>|null} listenersAtIssue 请求发出时的订阅者快照。
     * @returns {void}
     */
    function notifyGoalStateSubscribers(sessionId, listenersAtIssue) {
        if (!listenersAtIssue) return;
        const current = goalStateSubscribers.get(sessionId);
        if (!current) return;
        for (const listener of [...listenersAtIssue]) {
            // ★ 已经退订的（组件卸载了）⇒ 不通知。
            if (!current.has(listener)) continue;
            try {
                listener(goalStateRecords.get(sessionId)?.result ?? null);
            } catch {
                // degrade: ★ 某个订阅者出错不许影响别人（不重试、不重连）。
            }
        }
    }

    /**
     * 取一次目标状态（**按会话的取数仓库** —— 所有组件都走这一条路）。
     *
     * ★ 三件事（组件各自发请求的老毛病就治在这里）：
     *   ① **在途去重**：同一个触发源（同一个刷新信号）在途 ⇒ 只发**一条**请求，
     *      后来的人拿**同一个** Promise（不是新的一条）；
     *   ② **挂载不共享**：挂载时那次取数**每次都重新发**（不同组件之间不串数据）；
     *   ③ **失败可重试**：失败 ⇒ 清在途标记、**保留旧数据**；下一次调用照常再发一条。
     *
     * @param {string} sessionId 会话 id。
     * @param {{fresh?: boolean, refreshSeq?: number|null, trigger?: any, entryLimit?: number}} [options]
     *   - `fresh`：**连在途的那条也不复用**（写完东西要立刻重新取时用）；
     *   - `refreshSeq`：刷新信号序号（同一个序号 ⇒ 同一次变化 ⇒ 合成一条请求）；
     *   - `trigger`：触发源（一般是**同一份投影视图对象** ⇒ 同一个刷新信号）；
     *   - `entryLimit`：**0 = 全量**（不给 = 服务端默认的最近 N 条）。
     * @returns {Promise<any>} 结果（形状与 `readStateResponse` 一致；**从不 reject**）。
     */
    function getGoalState(sessionId, options = {}) {
        const id = typeof sessionId === 'string' ? sessionId : '';
        const opts = isPlainObject(options) ? options : {};
        const fresh = opts.fresh === true;
        // ★★ **null / undefined 一律当「没有序号」** —— `Number(null) === 0` 会把
        //   「没有刷新信号」错当成「序号 0」⇒ 所有挂载时的取数共用一个去重键
        //   ⇒ 后一个组件拿到**前一个组件**的那份数据（串了）。
        const seqRaw = (opts.refreshSeq === null || opts.refreshSeq === undefined)
            ? Number.NaN
            : Number(opts.refreshSeq);
        const refreshSeq = Number.isFinite(seqRaw) ? seqRaw : null;
        const entryLimit = normalizeClientEntryLimit(opts.entryLimit);
        if (id === '') {
            // ★ 没有会话 id ⇒ 请求**根本没发出去**（这本身就是最该显示出来的一条）。
            return Promise.resolve({ ok: false, status: 0, data: null, error: null, code: '', stage: 'no-session' });
        }
        // ★ 去重键：**触发源（同一个刷新信号）+ 刷新信号序号**。
        //   ★ **没有触发源时不登记任何键** —— 「挂载时取一次数」这种调用
        //     **不与别人共享请求**（各组件各取各的，与从前逐条相同）：
        //     共享只发生在「**同一次变化**」上（那是这单要治的病）。
        const triggerKey = goalStateTriggerKey(opts.trigger);
        const keys = [];
        if (triggerKey !== '') keys.push(triggerKey);
        if (refreshSeq !== null) keys.push(`seq${refreshSeq}`);
        const pendingMap = goalStatePending.get(id);
        if (pendingMap && keys.length > 0) {
            for (const key of keys) {
                const pending = pendingMap.get(key);
                // ★ 在途 ⇒ 复用那一条（**不发第二条**）。
                if (pending && !fresh) return pending;
            }
        }
        // ★★ t12（§14）：**缓存复用分支已删** —— 所有调用点都带触发源或显式 `fresh`，
        //   那条 `!fresh && keys.length === 0` 的复用分支**永远进不去**（死代码）。
        //   挂载不共享是**明说的口径**（见上面那段注释），不是靠一条走不到的分支兜着。
        //   需要「上次那份」的地方走 {@link readCachedGoalState} / {@link readCachedAcceptanceProgress}。
        // ★ 发起新的一条（**只有这一处**真的发请求）。
        //   ★ **fetch 同步发出**（不在 Promise 里延后）—— 与从前逐字相同：
        //     调用方把 fetch 换掉/换回来时，请求已经发出去了。
        let response;
        try {
            response = fetch(STATE_ROUTE_PATH, buildStateRequestInit(sessionId, entryLimit));
        } catch (error) {
            // degrade: fetch 同步抛出来（极少见）⇒ 转成一条失败的 Promise，交给失败分支统一处理。
            response = Promise.reject(error);
        }
        // ★ 序号：用来判「这一份是不是**最新**的」（旧的响应不许盖掉新的）。
        const mySeq = ++goalStateSeq;
        goalStateLatestSeq.set(sessionId, mySeq);
        // ★ 订阅者**快照**（请求发出时就在的那些）—— 只通知它们（后来挂上的自己会取一次）。
        const listenersAtIssue = new Set(goalStateSubscribers.get(sessionId) ?? []);
        const promise = Promise.resolve(response)
            .then((res) => readStateResponse(res))
            .catch((error) => ({ ok: false, status: 0, data: null, error, code: '', stage: 'request' }))
            .then((result) => {
                // ★★ **过期的那份不许落地、也不许通知**（同一会话有更新的请求在飞时，
                //   后到的旧数据会把新数据盖回去 —— 真机上「面板又停在旧数字上」的那个病）。
                const latest = Number(goalStateLatestSeq.get(sessionId) ?? 0);
                if (mySeq < latest) return result;
                if (result && result.ok === true) {
                    const prev = goalStateRecords.get(sessionId);
                    // ★ **旧响应不许盖掉新的**（同一会话有多条请求在飞时，后到的旧数据会盖回去）。
                    if (prev && Number(prev.seq ?? 0) > mySeq) return result;
                    // ★ 先删再写 ⇒ Map 的插入顺序 = 最近更新的顺序（淘汰好按它来）。
                    goalStateRecords.delete(sessionId);
                    goalStateRecords.set(sessionId, {
                        result,
                        failed: false,
                        // ★ 「这份是全量」—— 「加载全部」取回来的那份标记一下。
                        full: entryLimit === 0,
                        seq: mySeq,
                        at: Date.now(),
                    });
                    // ★ 这张表**必须有界**（照抄本仓 `goalProjectionLiveBySession` 的口径）：
                    //   会话开得多了、每条都留着一份 5MB 的回包 ⇒ 客户端长期驻留内存的苗头。
                    while (goalStateRecords.size > GOAL_STATE_MAX_SESSIONS) {
                        const oldest = goalStateRecords.keys().next();
                        if (oldest.done === true) break;
                        goalStateRecords.delete(oldest.value);
                        // ★ 序号表跟着淘汰（否则它只涨不落 —— 同样是一份长期驻留的内存）。
                        goalStateLatestSeq.delete(oldest.value);
                    }
                    // ★★ t12（finding 9）/ t14（W8b）：**全量那份不许长期驻留** —— 只留最近
                    //   1 个会话的全量 entries（面板正开着的那一个）。别的会话要是也存着全量，
                    //   就地瘦回最近 `PANEL_ENTRY_TAIL` 条。
                    //   ★ t13 复审指出的毛病（已修）：这里以前对 `other.data` 裁，而 `data` 是
                    //     一个**没人读的死字段** ⇒ 裁它等于 no-op，真正占内存的
                    //     `other.result.data.entries` 一个字节都没少。现在 `data` 字段整个删掉，
                    //     只对**唯一被读的那份** `result` 裁（浅拷贝，不动调用方手上那个对象）。
                    if (entryLimit === 0) {
                        for (const [otherId, other] of goalStateRecords) {
                            if (otherId === sessionId || other.full !== true) continue;
                            goalStateRecords.set(otherId, {
                                ...other,
                                full: false,
                                result: trimResultEntries(other.result),
                            });
                        }
                    }
                    notifyGoalStateSubscribers(sessionId, listenersAtIssue);
                } else {
                    // ★ 失败：**保留旧数据**（不许把上一次取到的那份抹掉），
                    //   但记下「这次失败」⇒ 下一次调用**照常再发一条**（可重试）。
                    //   ★ **不通知订阅者** —— 失败是「这一次没取到」，
                    //     不是「数据变了」；通知下去会把别人手上好好的界面打成空。
                    const prev = goalStateRecords.get(sessionId);
                    goalStateRecords.set(sessionId, {
                        result: prev?.result ?? result,
                        failed: true,
                        lastError: result,
                        full: prev?.full ?? false,
                        seq: mySeq,
                        at: Date.now(),
                    });
                }
                return result;
            });
        // ★ 登记在途（去重键 → 这一条），并在**结束**时清掉（结束后再来的 ⇒ 新的一条）。
        //   ★ 没有去重键（挂载时那次取数）⇒ **不登记**（不与别人共享那一条请求）。
        let map = null;
        if (keys.length > 0) {
            map = goalStatePending.get(sessionId);
            if (!map) {
                map = new Map();
                goalStatePending.set(sessionId, map);
            }
            for (const key of keys) map.set(key, promise);
        }
        const done = () => {
            if (!map) return;
            const current = goalStatePending.get(sessionId);
            if (!current) return;
            for (const key of keys) {
                if (current.get(key) === promise) current.delete(key);
            }
            if (current.size === 0) goalStatePending.delete(sessionId);
        };
        promise.then(done, done);
        return promise;
    }

    /**
     * 服务端回包条数的**硬上限**（与服务端 `state-route.js` 的 `PANEL_ENTRY_MAX_LIMIT` 一致）。
     *
     * ★ 为什么客户端也要知道：会话特别长时，**就算点了「加载全部」也还是被裁** ——
     *   这时候再给一个「加载全部」按钮就是骗人（点了不会有更多）。要知道「到上限了」。
     * ★ 单一真相：客户端产物是单文件普通脚本，不能 import 服务端模块 ⇒ 这里有一份常量，
     *   由 `test/client-fetch-dedupe.test.mjs` 断言它与服务端那份**相等**（漂了当场红）。
     */
    const PANEL_ENTRY_HARD_LIMIT = 5000;

    /**
     * 「只给了最近 N 条（共 M 条）」那句提示（**纯函数**：老服务端 ⇒ 空串）。
     *
     * ★ 兼容口径：服务端**没给** `entriesTruncated`（老服务端）⇒ 返回空串
     *   ⇒ 界面不显示提示、也不出现「加载全部」入口（行为与从前一模一样）。
     * ★★ t12（finding 8）：文案把 N 的**口径**说清楚 —— 它是**回包窗口**（服务端给了多少条），
     *   **不是**面板上可见的行数（台账还会按 `LEDGER_VISIBLE_KINDS` 再过滤一遍）。
     *   以前写「仅显示最近 N 条」会让 N 同时表示两种东西。
     *
     * @param {any} payload 状态路由的回包。
     * @param {{shown?: number|null, isFull?: boolean}} [options]
     *   `shown` = 回包里实际有多少条；`isFull` = 这份是不是 `entryLimit:0` 取回来的全量。
     * @returns {string} 提示文案（不需要提示 ⇒ 空串）。
     */
    function formatLedgerTruncationNotice(payload, options = {}) {
        if (!isPlainObject(payload)) return '';
        if (payload.entriesTruncated !== true) return '';
        const total = Number(payload.entryTotal);
        if (!Number.isFinite(total) || total <= 0) return '';
        const opts = isPlainObject(options) ? options : {};
        const raw = opts.shown === null || opts.shown === undefined
            ? (Array.isArray(payload.entries) ? payload.entries.length : 0)
            : Number(opts.shown);
        const shown = Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
        // ★ 已经是全量请求、却还是被裁 ⇒ 撞上服务端硬上限（点了也没有更多）。
        if (opts.isFull === true) {
            return `已到服务端上限：只带回 ${shown} 条（会话共 ${Math.round(total)} 条）`;
        }
        return `回包里只有最近 ${shown} 条（会话共 ${Math.round(total)} 条）`;
    }

    // ── 取数失败的诊断（把「为什么拿不到」变成**看得见的话**） ────────────────────
    //
    // ★ 为什么要有这一段（真机现象）：
    //   「目标」页签一片空白、同步按钮只写一句「无法同步」—— **原因完全不可见**。
    //   排查只能靠猜：路由通了？会话 id 拿到了？请求打到哪儿去了？返回码是几？
    //   页面协议是 Electron 的 `dsh-app://app/`，相对路径会解析到
    //   `dsh-app://app/api/...`（而不是 HTTP 服务）—— 这必须**显示出来**才能一眼看到。
    //
    // ★ 口径（缺一不可）：
    //   ① 会话 id 有没有（没有就写「没拿到会话 id」）；
    //   ② 请求发没发出去；
    //   ③ HTTP 状态码 / 错误文本 / 数据格式不对。
    //
    // ★ 文案给人看：不说堆栈、不说内部字段名。

    /**
     * 把「这次真正会请求到的地址」算出来（**只用于显示**，不改变实际请求）。
     *
     * ★ 为什么必须算出来：页面协议是 Electron 的 `dsh-app://app/`，
     *   相对路径 `api/dsh-goal-contract/state` 在渲染进程里会解析到
     *   `dsh-app://app/api/dsh-goal-contract/state` —— 这**正是**宿主 webServer
     *   放行的那条路（`/_dsh/…` 那种前缀会被协议闸 403）。
     *   把解析后的完整地址显示出来，一眼就能看出请求打到哪儿去了。
     *
     * ★ 基准地址取 **document.baseURI**（浏览器里 fetch 相对路径时用的就是它，
     *   官方插件也是这么解析 `api/…` 的）；取不到再退回 location.href。
     *   ★ 取不到任何基准（Node / 测试环境）→ 原样返回相对路径（**不猜**）。
     *
     * @param {string} [query] 查询串（带 ?）。
     * @returns {string}
     */
    function resolveStateRequestUrl(query = '') {
        const suffix = typeof query === 'string' ? query : '';
        const path = `${STATE_ROUTE_PATH}${suffix}`;
        let base = '';
        try {
            const baseURI = globalThis?.document?.baseURI;
            base = typeof baseURI === 'string' ? baseURI : '';
        } catch {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            base = '';
        }
        if (base === '') {
            try {
                const href = globalThis?.location?.href;
                base = typeof href === 'string' ? href : '';
            } catch {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                base = '';
            }
        }
        if (base === '') return path;
        try {
            return String(new URL(path, base));
        } catch {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            return path;
        }
    }

    /**
     * 从响应体里取出服务端给的**错误码**（纯函数：不碰 DOM、不发请求）。
     *
     * ★ 为什么必须显示它（真机实测的教训）：
     *   宿主在拒绝时会回 `{ ok:false, error:'<错误码>' }` —— 错误码才是**定位依据**
     *   （`session-not-current` = 宿主不认这个会话；`ledger-mismatch` = 账本串了别的会话；
     *   `session-id-required` = 没带身份；`cross-origin` = 同源校验没过）。
     *   只显示「返回 403」等于什么都没说 —— 同一个 403 有好几种原因。
     *
     * @param {any} payload 解析出来的响应体（可能不是对象、可能没有 error）。
     * @returns {string} 错误码（取不到 → 空串）。
     */
    function extractServerErrorCode(payload) {
        if (!isPlainObject(payload)) return '';
        const code = payload.error;
        if (typeof code !== 'string') return '';
        const trimmed = code.trim();
        if (trimmed === '') return '';
        return flattenText(trimmed, 80);
    }

    /**
     * 读一次状态请求的响应：把失败**分成几种**，并**带出服务端给的错误码**。
     *
     * ★ 四种结局都要能显示出来（这是「万一还不对」时的定位依据）：
     *   ① 200 + 正常 JSON → ok（拿到数据）；
     *   ② 非 200 → 状态码 + **响应体里的 error 字段**（session-not-current / ledger-mismatch …）；
     *   ③ 200 但内容不是 JSON → 'parse'；
     *   ④ 非 200 且响应体也不是 JSON → 仍然算 'status'（状态码本身已是线索）。
     *
     * ★ 关键点：**非 200 也要把响应体读出来**。以前一看到非 200 就直接放弃，
     *   服务端明明在响应体里给了错误码，却被丢掉了 —— 只剩一句「返回 403」，
     *   同一个 403 有好几种原因，根本没法定位。
     *
     * @param {any} response fetch 的响应对象。
     * @returns {Promise<{ok: boolean, status: number, data: any, error: any, code: string, stage: string}>}
     */
    function readStateResponse(response) {
        const status = Number(response?.status);
        const failed = Number.isFinite(status) && status > 0 && status !== 200;
        return Promise.resolve()
            .then(() => response.json())
            .then((data) => (failed
                ? { ok: false, status, data: null, error: null, code: extractServerErrorCode(data), stage: 'status' }
                : { ok: true, status, data, error: null, code: '', stage: '' }))
            .catch((error) => (failed
                ? { ok: false, status, data: null, error: null, code: '', stage: 'status' }
                : { ok: false, status, data: null, error, code: '', stage: 'parse' }));
    }

    /**
     * 把一次取数失败说成**一句大白话**（纯函数：不碰 DOM、不发请求）。
     *
     * ★ 文案口径：
     *   - 没会话 id → 「没拿到会话 id，没能发出请求」；
     *   - 状态码不对 → 「请求 <地址> 返回 <状态码>（<服务端错误码>）」；
     *   - 请求本身失败 → 「请求 <地址> 失败：<错误文本>」；
     *   - 内容读不出来 / 格式不对 → 各有一句。
     *
     * @param {{sessionId?: string, url?: string, status?: number, error?: any, stage?: string, code?: string}} input
     *   `code`：服务端在响应体里给的错误码（session-not-current / ledger-mismatch …）。
     * @returns {string}
     */
    function describeLoadFailure(input = {}) {
        const source = isPlainObject(input) ? input : {};
        const sessionId = typeof source.sessionId === 'string' ? source.sessionId.trim() : '';
        const url = typeof source.url === 'string' ? source.url.trim() : '';
        const stage = typeof source.stage === 'string' ? source.stage : '';
        const status = Number(source.status);
        const hasStatus = Number.isFinite(status) && status > 0;
        // ★ 服务端给的错误码（非 200 时才有意义）：拼进括号里，一眼看到是哪一种拒绝。
        const serverCode = flattenText(typeof source.code === 'string' ? source.code.trim() : '', 80);
        // 只取 message（不取堆栈），压平成一行、最多 200 字。
        const errorText = flattenText(safeText(source.error?.message ?? source.error, ''), 200);

        if (sessionId === '') {
            return '没拿到会话 id，没能发出请求，所以读不到目标（插件读不到当前会话就会这样）。';
        }
        const where = url === '' ? '目标状态接口' : url;
        if (stage === 'parse') {
            return `请求 ${where} 拿到了内容，但内容读不出来（返回的不是正常数据）。`;
        }
        if (stage === 'shape') {
            return `请求 ${where} 成功了，但回来的数据不是预期格式，看不出目标内容。`;
        }
        if (hasStatus && status !== 200) {
            const hint = status === 403
                ? '服务器拒绝了这个请求'
                : (status === 404 ? '没找到这个地址' : (status >= 500 ? '服务器自己出错了' : ''));
            // ★ 错误码 + 人话提示放**同一个括号**里：先说码（定位用），再说人话。
            const detail = [serverCode, hint].filter((part) => part !== '').join(' · ');
            return `请求 ${where} 返回 ${status}${detail === '' ? '' : `（${detail}）`}`;
        }
        if (errorText !== '') {
            return `请求 ${where} 失败：${errorText}`;
        }
        return `请求 ${where} 没拿到目标数据。`;
    }

    /**
     * 把一次取数失败拆成**几行人话**（页签的诊断块与按钮 tooltip 都用它）。
     *
     * @param {{sessionId?: string, url?: string, status?: number, error?: any, stage?: string, code?: string}} input
     * @returns {{reason: string, sessionText: string, requestText: string, urlText: string, resultText: string}}
     */
    function formatLoadFailureDetails(input = {}) {
        const source = isPlainObject(input) ? input : {};
        const sessionId = typeof source.sessionId === 'string' ? source.sessionId.trim() : '';
        const url = typeof source.url === 'string' ? source.url.trim() : '';
        const stage = typeof source.stage === 'string' ? source.stage : '';
        const status = Number(source.status);
        const hasStatus = Number.isFinite(status) && status > 0;
        const serverCode = flattenText(typeof source.code === 'string' ? source.code.trim() : '', 80);
        const errorText = flattenText(safeText(source.error?.message ?? source.error, ''), 200);
        // ★ 「结果」那一行要把**服务端错误码**带上（403 也有好几种原因，光有状态码不够定位）。
        const detail = [serverCode, errorText].filter((part) => part !== '').join(' · ');
        const resultText = hasStatus
            ? `结果：HTTP ${status}${detail === '' ? '' : `（${detail}）`}`
            : (errorText !== ''
                ? `结果：${errorText}`
                : (stage === 'parse'
                    ? '结果：返回的内容读不出来'
                    : (stage === 'shape' ? '结果：数据格式不是预期的' : '结果：没拿到目标数据')));
        return {
            reason: describeLoadFailure(source),
            sessionText: sessionId === '' ? '会话 id：没拿到' : `会话 id：${sessionId}`,
            requestText: sessionId === '' ? '请求：没发出' : '请求：已发出',
            urlText: url === '' ? '请求地址：未知' : `请求地址：${url}`,
            resultText,
        };
    }

    // ── 输入框上方的目标横幅（conversation.input.dock） ──────────────────────────
    //
    // ★ 为什么要有它（用户原话）：
    //   「我在主会话页面也能看到目标的大概以及有没有变化，而不是要切换选项卡才知道有没有变化」
    //   —— 目标概要要**不用切页签**就能看见，而且「有没有变化」要一眼看得出。
    //
    // ★ 输入框上方的目标横幅**已整条删掉**（2026-11-05 用户拍板 A）：
    //   宿主在同一位置已经有原生目标的横幅，我们那条是重复的 → 连注册带专属代码一起去掉。
    //   信息不丢：原生目标状态（phase / 已跑 N 轮）与「原生目标与看板不一致」都在「目标」页签里显示。
    //   未看计数（只服务横幅的 localStorage 逻辑）一并删除 —— 用户接受主页看不到变化数字。

    // ── 视觉层：官方 design token + 分块卡片 + 真表格台账 ─────────────────────────
    //
    // ★ 用户原话：「选项卡的UI界面太简陋了…甚至难看…你去看下别的插件或者别人是怎么做的，优化下」。
    //
    // ★ 三条铁律（这次重做的全部依据）：
    //   ① **颜色只走宿主 CSS 变量**（--dsw-alias-*）：浅色 / 深色主题自动跟随，
    //      本文件**不许**出现任何硬编码颜色（十六进制 / rgb / hsl 一律不许）。
    //   ② **字号只用阶梯里的那几档**：11 / 12 / 13 / 14（行高 16 / 18 / 20 / 22）。
    //   ③ **能写进 inline style 的就写 inline style**；只有 `:hover` 与 `:focus-visible`
    //      这类**必须靠选择器**的规则才进注入的样式表（见 GOAL_CONTRACT_CSS）。

    /**
     * 变更台账的**表格列宽**（真表格：时间 / 修订 / 为什么改 / 改成什么）。
     *
     * ★ 为什么前两列是 `minmax(<下限>, max-content)` 而不是裸 `max-content`：
     *   表头（「时间」「修订」）比数据行窄得多 —— 裸 max-content 会让**每一行各算各的**，
     *   表头与数据行的列**对不齐**（而「对齐」正是真表格最该有的东西）。
     *   给一个下限（时间 104px / 修订 76px：按 11px 字号下内容的实际宽度取值），
     *   所有行的这一列宽度就一致了 → 表头与数据**列对齐**，语义仍然是 max-content。
     * ★ 后两列用 `minmax(0, 1fr)`：长文本（目标原文几百字）在**格子内**换行，
     *   不许撑破表格；`minmax(0, …)` 保证它们能被压缩到 0（窄窗口不炸）。
     */
    const LEDGER_TABLE_TEMPLATE = 'minmax(104px, max-content) minmax(76px, max-content) minmax(0, 1fr) minmax(0, 1fr)';

    /** 变更台账的表头（四列，顺序即列顺序）。 */
    const LEDGER_TABLE_HEADERS = Object.freeze(['时间', '修订', '为什么改', '改成什么']);

    /**
     * **窄窗口**下的列模型：时间与修订合并成一列（外部输入第 6 条）。
     *
     * ★ 面板窄到 520px 以下时，四列会被挤成一条线 —— 这时把「时间 / 修订」并成一列，
     *   两列正文才有足够宽度；宽面板仍然是四列（默认）。
     */
    const LEDGER_NARROW_BREAKPOINT = 520;

    /** 窄窗口的列宽（时间+修订合并 / 为什么改 / 改成什么）。 */
    const LEDGER_TABLE_TEMPLATE_NARROW = 'minmax(132px, max-content) minmax(0, 1fr) minmax(0, 1fr)';

    /** 窄窗口的表头（三列）。 */
    const LEDGER_TABLE_HEADERS_NARROW = Object.freeze(['时间 / 修订', '为什么改', '改成什么']);

    /**
     * 按可用宽度算出台账该用哪套列（**纯函数**：好单测、不碰 DOM）。
     *
     * @param {number} width 台账容器的可用宽度（px；量不到就传 0）。
     * @returns {{narrow: boolean, template: string, headers: readonly string[]}}
     */
    function ledgerTableColumns(width) {
        const value = Number(width);
        const narrow = Number.isFinite(value) && value > 0 && value < LEDGER_NARROW_BREAKPOINT;
        return narrow
            ? { narrow: true, template: LEDGER_TABLE_TEMPLATE_NARROW, headers: LEDGER_TABLE_HEADERS_NARROW }
            : { narrow: false, template: LEDGER_TABLE_TEMPLATE, headers: LEDGER_TABLE_HEADERS };
    }

    /**
     * 页签样式表里那条 `<style>` 的标记（重复注入只留一份）。
     */
    const GOAL_CONTRACT_CSS_MARKER = 'dsh-goal-contract/panel.css';

    /**
     * 页签样式表（只有**选择器**才写得下的那几条规则）。
     *
     * ★ 为什么只有两条：卡片 / 徽标 / 表格 / 字号这些**静态**样式全部走 inline style
     *   （好单测、好断言）；inline style 唯一做不到的就是 `:hover` 与 `:focus-visible`。
     * ★ 颜色一律 `var(--dsw-alias-*)`：深色主题自动跟随。
     *
     * ★★ 第三条 `.gb-dock-row` = 同步按钮那一行的**对齐**（2026-11-05 大改）：
     *   **彻底放弃 JS 量布局**，改成宿主给的 CSS 变量（照抄同槽位参考插件
     *   `@goodandready/dsh-goal` 0.2.33 的 `.dsh-goal-dock`，逐字照搬）：
     *     - `--dsh-composer-card-max-width`  = 输入框那张卡的最大宽度；
     *     - `--dsh-composer-side-clearance`  = 两侧留白；
     *     - `--dsh-composer-dock-inset`      = dock 与卡片内边距的差；
     *   宿主把输入框的宽度**以 CSS 变量**暴露出来了 → 侧栏开合时宿主自己重算，
     *   插件一个「读元素尺寸」的代码都不用写。
     *   ★ 为什么不再用 JS 量：JS 量布局会形成**反馈环** —— 量到的宽度被写回本行的
     *     `maxWidth`，下一帧量到的又是被封顶后的自己（真机：侧栏关掉后输入框 948px，
     *     诊断里的「行」却还是上一帧的 708px，按钮因此比输入框左边缘内缩 120px）。
     *   ★ 三个变量、两个 `calc(...)`、`margin: 0 auto` **逐字照抄**参考实现，不许改写。
     */
    const GOAL_CONTRACT_CSS = `
    .gb-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
    .gb-focus:focus-visible,.gb-summary:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
    .gb-approval-option:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
    .gb-dock-row {
        box-sizing: border-box;
        width: calc(100% - var(--dsh-composer-side-clearance, 0px) * 2 - var(--dsh-composer-dock-inset, 0px) * 4);
        max-width: calc(var(--dsh-composer-card-max-width, 768px) - var(--dsh-composer-dock-inset, 0px) * 4);
        margin: 0 auto 8px auto;
        display: flex;
    }
    .gb-goal-progress{display:inline-flex;align-items:center;gap:8px;min-width:0;inline-size:100%}
    /* ★★★ task-160（2026-12-06 用户报障：桌面端那一行「闪一下就没」）：
         条形**宽度跟随**中间那一列（**不再写死 120px**）。
         ★ 用户 2026-12-06 原话：「占满中间可用空间，左右两侧给按钮/文字留位」
           ⇒ 那一段 inline-size:100%（铺满中间那一列），
             条形 inline-size:100% + flex:0 1 auto（可收缩，不硬撑），
             右边那段文字 flex:none ⇒ 条形把剩下的空间全占了 ⇒ **条形铺满、字在它右边**。
         ★ min-width 留一道下限（真机 2026-12-06：列被挤成 0 宽时条形被压成 0，
           而旁边那段文字因为 white-space:nowrap 仍然占着位 ⇒ 「只剩那些数字，条形不见了」）。
         ★ 颜色只用宿主 CSS 变量（appearance:none + ::-webkit-progress-value 走
           var(--dsw-alias-state-business-primary)）⇒ 跟宿主皮肤一致。 */
    .gb-goal-progress-bar{appearance:none;border:0 solid;overflow:clip;inline-size:100%;min-width:48px;flex:0 1 auto;block-size:6px;border-radius:99px;background:color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, var(--dsw-alias-bg-layer-2))}
    .gb-goal-progress-bar::-webkit-progress-bar{background:transparent}
    .gb-goal-progress-bar::-webkit-progress-value{background:var(--dsw-alias-state-business-primary);border-radius:99px}
    .gb-goal-progress-bar::-moz-progress-bar{background:var(--dsw-alias-state-business-primary);border-radius:99px}
    .gb-goal-progress-text{flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
    /* ★★★ --gb-drawer-space：把**宿主给的会话视口高**原样记下来（后面算抽屉能长多高要用它）。
         ★ 为什么记在这儿：宿主把这个变量写在**会话滚动区**上（dsh-client-ui-conversation 的
           seatResizeRef：scroller.style.setProperty("--dsh-conversation-viewport-height", …)），
           那一行是它的后代 ⇒ 这里继承到的就是真值。
         ★ 变量名另起一个（不跟宿主重名）⇒ 下面才能拿它去算「还剩多少可见空间」，不会自己绕自己。 */
    .gb-dock-row-v2{--gb-drawer-space:var(--dsh-conversation-viewport-height,100dvh);display:grid;grid-template-columns:minmax(0,auto) minmax(0,1fr) auto;grid-template-rows:auto auto 0px;column-gap:12px;row-gap:0;align-items:center}
    .gb-dock-row-v2 [data-role="goal-dock-row-sync"]{grid-column:1;grid-row:1;min-width:0}
    .gb-dock-row-v2 [data-role="goal-dock-row-progress"]{grid-column:2;grid-row:1;min-width:120px}
    /* ★ 铃铛那一段是 display:contents（见 createGoalDockRowEntry）⇒ 真正落在**第三列**的是
         铃铛按钮自己（pending-bell），不是外面那个壳。 */
    .gb-dock-row-v2 [data-role="pending-bell"]{grid-column:3;grid-row:1;justify-self:end}
    .gb-dock-row-v2 [data-role="goal-dock-row-sync"] > .gb-dock-row{width:auto;max-width:none;margin:0}
    /* ★★★ 抽屉（task-143 修）：跨**全部三列**、坐在**第三行（0px ⇒ 不占行高）** —— 覆盖式。
         ★★ contain:inline-size —— 抽屉那宽度 **不参与三列的尺寸计算**：
           不加这一条，跨列的抽屉会把宽度分摊给三列 ⇒ 进度条那一列被挤成 **0**、
           同步按钮变窄（真机读数：gridTemplateColumns 从 "273.734px 293.266px 89px"
           变成 "236px 0px 420px"）⇒ 那一行被挤变形、进度条条形也被压成 0 宽看不见。
         ★★★ 宽度（task-147）：**跟主会话文字那一栏同宽**，左右两侧自然留边、随主会话宽度变化。
           --dsh-chat-content-width = 宿主在会话容器上给的「主会话文字列宽」
           （dsh-client-ui-conversation：--dsh-chat-content-width:var(--dsh-chat-user-width,
             clamp(680px, 会话列宽 × .64, 920px))）
           —— 那一行的宽度本来就等于它（.gb-dock-row 的 max-width = card-max-width − dock-inset*4
           = chat-content-width），所以抽屉 width:100% 就与主会话文字左右对齐。
           ★ max-width:100% ⇒ 窄窗口里不许比那一行更宽（不许铺满会话区）。
         ★★★ 高度（task-147）：**不许顶出可见区**（顶部标题与右上角 × 必须始终看得见）。
           抽屉贴着那一行的底**往上**长 ⇒ 上限 = 「从那一行往上还剩多少可见空间」。
           宿主把两个数都写在会话滚动区上（同一个尺寸观察回调里一起写）：
             --dsh-conversation-viewport-height = 滚动区可视高（整个视口那么高）
             --dsh-composer-height            = 输入框那一块（composerSeat）的高度
           ⇒ 可用高度 = 视口高 − 输入框那一块 = 「输入框上方还剩的那一屏」。
           ★ 做法：在**抽屉自己身上**（内联 style，见 drawerStyle）把
             --dsh-conversation-viewport-height 重定义成这个值 ——
             内联的 max-height:var(--dsh-conversation-viewport-height) 于是自动变成真上限
             （那条内联字串被 test/panel-pending.test.mjs 钉死，不许改）。
           ★ 为什么算式写在内联、不写在这张样式表里：test/panel.test.mjs 钉死了
             「整张样式表里恰好两处 calc 算式」（照抄参考实现的那两处）⇒ 不许多出第三处。
             ★ 为什么不在同一层重定义（会自己绕自己）：CSS 变量在同一元素上互相引用 = 循环
             ⇒ 整条作废；所以先在那一行上用**另一个名字**把原值记下来（--gb-drawer-space），
             再在抽屉身上用它算。 */
    .gb-dock-row-v2 [data-role="pending-drawer"]{grid-column:1 / -1;grid-row:3;align-self:end;justify-self:end;z-index:20;contain:inline-size;width:var(--dsh-chat-content-width,100%);max-width:100%;max-height:var(--dsh-conversation-viewport-height,320px);animation:gbPendingDrawerIn 350ms cubic-bezier(0.16,1,0.3,1) both}
    .gb-dock-row-v2 [data-role="pending-bell"]:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
    .gb-dock-row-v2 [data-role="pending-drawer-close"]:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
    /* ★★★ task-177 + D-20261214-7572：告警条与首次引导卡共用**输入框上方那一行**的**第二行**。
         ★ 这一格（goal-dock-stack）**独占一行**：跨全部三列（grid-column:1 / -1）+ 坐在**第二行**
           ⇒ 不挤进「同步按钮 ｜ 进度条 ｜ 铃铛」那三段里（三段的宽度与布局一个字都没动）。
         ★ 第二行本来就是空的（grid-template-rows: auto auto 0px 的第二行）⇒ 白捡一行。
         ★ 里面**上下叠**（flex 列 + gap:8px）：告警条在上、首次引导卡在下。
         ★ min-width:0 ⇒ 告警条那段长文本**不许**把三列的宽度撑开
           （以前它在「进度条」那一格（1fr、min-width:120px）里 ⇒ 长文本把那一格撑成一条竖缝、
             满高，正文被挤到看不见、「知道了」也点不到 —— D-20261214-7572 的病根）。
         ★ 零定位：只用 grid 摆放，没有 fixed / absolute / sticky；也不把内容渲染到面板之外。 */
    .gb-dock-row-v2 [data-role="goal-dock-stack"]{grid-column:1 / -1;grid-row:2;display:flex;flex-direction:column;gap:8px;min-width:0;justify-self:stretch;align-self:start}
    /* ★ 引导卡自己**不再写 grid 定位**（占行是外层那一格的活）⇒ 它只是那一格里的一个普通块。
       ★ 满宽：外层 goal-dock-stack 是 **flex 列** ⇒ flex 容器默认 align-items:normal(=stretch)
         ⇒ 交叉轴（列容器的横向）**本来就自动拉满** ⇒ 引导卡不写宽度也是满宽；
         width:100% 是**显式兜底**（不依赖 stretch 那条隐式行为）。
       ★ ★★ 搬进 flex 列之前那版为什么是错的：它把**网格项**用的定位整条搬了过来 ——
         grid-column / grid-row / justify-self 在 flex 子项上全是**死代码**
         （flex 子项不吃 grid 定位、也不吃 justify-self）；
         而 align-self:start 原本是「网格里不拉高」，到了 flex 列里改口成「横向不拉满」
         ⇒ 卡片不再被拉满那一条。⇒ 现在：grid 定位全删、align-self 也不写。
       ★ margin:0 —— 这一格里的间距**统一由外层 goal-dock-stack 的 gap:8px 提供**
         （卡片自带 margin 会与 gap 叠成 16px、并在底下多出 8px 死空间）。 */
    .gb-dock-row-v2 [data-role="onboarding-card"]{width:100%;margin:0}
    @keyframes gbPendingDrawerIn{from{opacity:0;transform:translateX(100%)}to{opacity:1;transform:none}}
    /* ★ 窄屏（<34rem）时进度条原本要占第二行（整行铺开）；现在第二行留给引导卡 ⇒ 进度条挪到**第四行**
         （隐式行，高度自适应）⇒ 两块不打架。没有引导卡时第二行是空的（0 高）⇒ 视觉与从前一致。 */
    @media (max-width:34rem){.gb-dock-row-v2 [data-role="goal-dock-row-progress"]{grid-column:1 / -1;grid-row:4}}
    @media (prefers-reduced-motion:reduce){.gb-dock-row-v2 [data-role="pending-drawer"]{animation-duration:1ms}}
    /* ★ 告警条：现在只出现在 goal-dock-stack 那一格里（与首次引导卡同一格、独占一行）。
       ★ 下边距交给那一格的 gap:8px ⇒ 不许再自带 margin（否则两处间距叠成 16px）。 */
    .gb-interrupt-banner{display:flex;align-items:flex-start;gap:10px;box-sizing:border-box;width:100%;margin:0;padding:10px 12px;border:1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 30%, transparent);border-left:4px solid var(--dsw-alias-state-error-primary);border-radius:8px;background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-label-error);text-align:left}
    .gb-interrupt-banner-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px}
    .gb-interrupt-banner-title{font-size:13px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-error)}
    .gb-interrupt-banner-body{font-size:12px;line-height:18px;color:var(--dsw-alias-label-error);word-break:break-word}
    .gb-interrupt-banner-dismiss{flex:0 0 auto;cursor:pointer;font-size:12px;line-height:18px;padding:4px 10px;border-radius:6px;border:1px solid var(--dsw-alias-state-error-primary);background:transparent;color:var(--dsw-alias-label-error)}
    .gb-interrupt-banner-dismiss:hover{background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent)}
    .gb-interrupt-banner-dismiss:focus-visible{outline:2px solid var(--dsw-alias-state-error-primary);outline-offset:2px}
    `.trim();

    /**
     * 把页签样式表注入宿主页面（**幂等**：重复调用只留一份）。
     *
     * ★ 为什么自己注入 `<style>`：客户端半区只有 React.createElement，
     *   没有 UI 组件库、也没有样式组件 —— `:hover` / `:focus-visible` 这类
     *   **必须靠选择器**的规则只能靠一张样式表。
     * ★ 写法照抄官方插件 dsh-context（它在跑的）：`<style data-plugin-css="…">` 挂到
     *   document.head，并用同一个标记判重。
     *
     * @returns {boolean} 注入成功（或已存在）返回 true；没有 DOM（Node 测试环境）返回 false。
     */
    function ensureGoalContractStyles() {
        try {
            if (typeof document === 'undefined' || !document || typeof document.createElement !== 'function') return false;
            const head = document.head
                || (typeof document.getElementsByTagName === 'function' ? document.getElementsByTagName('head')[0] : null);
            if (!head || typeof head.appendChild !== 'function') return false;
            if (typeof document.querySelector === 'function'
                && document.querySelector(`style[data-plugin-css="${GOAL_CONTRACT_CSS_MARKER}"]`)) {
                return true;
            }
            const style = document.createElement('style');
            style.setAttribute('data-plugin', 'dsh-goal-contract');
            style.setAttribute('data-plugin-css', GOAL_CONTRACT_CSS_MARKER);
            style.textContent = GOAL_CONTRACT_CSS;
            head.appendChild(style);
            return true;
        } catch {
         // degrade: 注入失败不该让页签炸掉（顶多是少了 hover / 焦点描边）。
            // 注入失败不该让页签炸掉（顶多是少了 hover / 焦点描边）。
            return false;
        }
    }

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
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            return fallback;
        }
    }

    /**
     * 取 locale 文案；**取不到就用兜底文案**（永远不显示空按钮）。
     *
     * ★ 为什么必须兜底到中文常量：宿主可能没装 locale 服务，也可能漏注册这个 key；
     *   这个按钮是**会话级同步开关的主入口**，文案空了用户就不知道它是干什么的。
     * ★ 有些 locale 实现在缺 key 时会**原样把 key 吐回来** —— 那不算翻译，一样回退兜底。
     *
     * @param {any} translate locale 的 translate 函数（没有就传 null）。
     * @param {string} key locale key。
     * @param {string} fallback 兜底文案。
     * @returns {string}
     */
    function pickLocaleText(translate, key, fallback) {
        if (typeof translate !== 'function') return fallback;
        let value;
        try {
            value = translate(key);
        } catch {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            return fallback;
        }
        if (typeof value !== 'string') return fallback;
        const trimmed = value.trim();
        if (trimmed === '' || trimmed === key) return fallback;
        return trimmed;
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
     * @returns {{hasContract: boolean, revision: number, objective: string, allow: string[], deny: string[], acceptance: string[], acceptanceItems: Array<{title: string, milestones: Array<object>}>, rows: Array<{label: string, value: string, items?: string[]}>}}
     */
    function formatContractView(state) {
        const source = isPlainObject(state) ? state : {};
        const contract = isPlainObject(source.contract) ? source.contract : null;
        const revision = Number.isFinite(Number(source.revision)) ? Number(source.revision) : 0;
        const list = (value) => (Array.isArray(value) ? value.map((item) => safeText(item)) : []);
        const objective = typeof contract?.objective === 'string' ? contract.objective : '';
        const allow = list(contract?.allow);
        const deny = list(contract?.deny);
        // ★★ t83：验收可能是旧式字符串数组，也可能是「条目 + 里程碑」两层 ——
        //   统一摊平：`acceptance` 给**标题**（老视图一个字没变），
        //   `acceptanceItems` 给**两层**（渲染里程碑用）。
        const acceptanceEntries = acceptanceItems(contract?.acceptance);
        const acceptance = acceptanceEntries.map((item) => safeText(item.title));
        const hasContract = Boolean(contract) && (objective.trim() !== '' || allow.length > 0 || deny.length > 0 || acceptance.length > 0);
        // ★ 契约保鲜（第⑦条）：用户发过话但还没对账 → 契约可能过期，面板要亮红。
        //   判据来自 state.contractStale（宿主侧从账本推导，不是客户端猜的）。
        const stale = source.contractStale === 'pending';
        return {
            hasContract,
            revision,
            stale,
            objective,
            allow,
            deny,
            acceptance,
            acceptanceItems: acceptanceEntries,
            rows: [
                ...(stale ? [{ label: '⚠ 契约待对账', value: '用户发过话，但还没 amend 或 ack —— 契约可能已经过时' }] : []),
                // ★★ 2026-11-26（用户拍板）：契约卡里**不再列「目标」那一行** ——
                //   目标全文在仪表盘那处（dashboardObjective）已经有一份，这里再列一遍是重复。
                //   ★ 只删 rows 里这一项，**objective 字段一个字不动**：hasContract 判据要靠它
                //     （删掉 → hasContract=false → 面板走「没有契约」分支 → 白屏）。
                // ★★ 2026-11-26（用户拍板）：「修订号」那一行**也从 rows 里撤掉** ——
                //   修订总数在「契约详情」页顶部的徽标里已经有一份（revisionBadge），
                //   这里再列一遍是重复；用户原话：「修订号也没必要，用户不想看」。
                //   ★ 只删 rows 里这一项，**revision 字段一个字不动**：徽标还要用它。
                { label: '允许', value: '', items: allow },
                { label: '禁止', value: '', items: deny },
                { label: '里程碑 / 阶段', value: '', items: acceptance },
            ],
        };
    }

    /**
     * 时刻 → `HH:MM`（目标卡上的「自动生成于」用；坏值 → 「—」）。
     *
     * @param {number} at epoch 毫秒。
     * @returns {string}
     */
    function formatCardTime(at) {
        const stamp = Number(at);
        if (!Number.isFinite(stamp) || stamp <= 0) return '—';
        const date = new Date(stamp);
        const pad = (value) => String(value).padStart(2, '0');
        return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    /**
     * 把账本里的目标卡整理成面板能直接用的形状（**逐项严查**：形状不对就当没有卡）。
     *
     * ★ 卡片四栏：**objective / doing / done / next** —— 全部由服务端（代码）算的，
     *   模型只提供了 quote / hint / near / conf 四个字段（那句原话、它的解释、
     *   它靠近哪一条、有多确定）。objective **不是**模型给的（那是契约里的目标）。
     *
     * @param {any} card 账本里的卡片载荷。
     * @returns {object|null}
     */
    function formatGoalCard(card) {
        if (!isPlainObject(card)) return null;
        const list = (value) => (Array.isArray(value) ? value.map((one) => safeText(one)) : []);
        return {
            objective: safeText(card.objective),
            doing: list(card.doing),
            done: list(card.done),
            next: safeText(card.next),
            quote: safeText(card.quote),
            hint: safeText(card.hint),
            near: safeText(card.near),
            conf: Number.isFinite(Number(card.conf)) ? Number(card.conf) : 0,
            notes: (Array.isArray(card.notes) ? card.notes : [])
                .filter((note) => isPlainObject(note))
                .map((note) => ({
                    near: safeText(note.near),
                    title: safeText(note.title),
                    text: safeText(note.text),
                })),
            at: Number.isFinite(Number(card.at)) ? Number(card.at) : 0,
            atText: formatCardTime(card.at),
        };
    }

    /**
     * 把新想法队列整理成面板能直接用的形状（**只读**：本任务不加写接口）。
     *
     * @param {any} queue 队列条目数组。
     * @returns {Array<object>}
     */
    function formatIdeaQueue(queue) {
        const list = Array.isArray(queue) ? queue : [];
        return list
            .filter((item) => isPlainObject(item))
            .map((item) => ({
                id: safeText(item.id),
                text: safeText(item.text),
                // ★ t84 review：用户原话也带出来（队列里显示的应该是用户自己说的话）。
                quote: safeText(item.quote),
                hint: safeText(item.hint),
                near: safeText(item.near),
                conf: Number.isFinite(Number(item.conf)) ? Number(item.conf) : 0,
                status: safeText(item.status),
                source: safeText(item.source),
                at: Number.isFinite(Number(item.at)) ? Number(item.at) : 0,
            }));
    }

    // ════════════════════════════════════════════════════════════════════════════
    // ★★ 仪表盘第 2 列：欠账 + 未完结事项**合并成一列**（纯渲染层合并）
    // ════════════════════════════════════════════════════════════════════════════
    //
    // ★ 用户原话：「欠账跟未完结事项不是重复的吗？？你理一下这两者的关系，如果不重复就合并了它」。
    //   查清后的结论：两者在**账本里是两套独立系统**（kind:'owe' 与 kind:'queue'），
    //   但从**用户这一侧看是同一个问题**（「还有什么没完」）—— 分两列等于让他看两遍。
    //   用户已拍板：**合并成一列，每条带标签**。
    //
    // ★ **数据层一个字都没动**：欠账仍走 formatDebtRows(state.debts)、未完结事项仍走
    //   formatIdeaQueue(state.queue)（两个数据源各走各的）；这里只把两边的**行**合成一个数组。
    //
    // ★ 标签文案（大白话，不出现工具名 / 字段名 / 变量名）：
    //   - 欠账（我自己记下的账）→「我欠你的」
    //   - 未完结事项（用户自己说过的那句话）→「你说的待定」

    /**
     * 第 2 列的列标题（涵盖两类条目）。
     *
     * ★ 用户 2026-11-26 原话：「欠账清单跟未完结事项，你把这两个合并成一个，他们都要显示在那个『未完结事项』里面去」
     *   ⇒ 这一列就叫「未完结事项」（原来叫「还没完的事」，跟用户说的那个词对不上）。
     */
    const DASHBOARD_PENDING_TITLE = '未完结事项';
    /** 欠账条目前的标签。 */
    const DASHBOARD_DEBT_LABEL = '我欠你的';
    /** 未完结事项条目前的标签。 */
    const DASHBOARD_QUEUE_LABEL = '你说的待定';

    /**
     * 「目标执行文档」按钮上的字（面板顶栏最左边那一个）。
     *
     * ★ 用户 2026-11-26 原话：「在目标追踪界面的进行中状态栏的左侧跟目标之前…按两个按钮…点击就可以打开这个文件。」
     */
    // ★★ t43（t39 审查 F8）：旧的「目标执行文档」按钮**已撤**（正文并进执行方案那一页），
    //   常量一并删掉 —— 留着就是「界面上没有、代码里还在」的死声明面。
    //   ★ 它下面那个「还没生成」的说明文字**留着**：执行方案页仍要用它说清「为什么是空的」。
    // ★★ t43：旧的「调整记录」按钮**已撤**（台账的正式入口是卡上的「改动记录」），
    //   常量一并删掉。
    /**
     * ★★ v5（0.5.0）/ t36：顶栏「执行方案」按钮上的字。
     *
     * ★ 旧的「目标执行文档」**并进它**（执行文档与执行方案是同一件事）——
     *   顶栏只剩「执行方案」和「设置」两个按钮。
     */
    const PANEL_PLAN_BUTTON_LABEL = '执行方案';
    /** v5：改动记录浮窗的标题（台账的正式入口，不再折叠台账卡）。 */
    const PANEL_CHANGES_MODAL_TITLE = '改动记录';
    /** v5：召回记录浮窗的标题（默认收起，点开才看）。 */
    const PANEL_RECALL_MODAL_TITLE = '召回记录';
    /** v5：变更台账卡（第三张卡）的标题。 */
    const PANEL_CHANGE_LEDGER_CARD_TITLE = '目标和里程碑变更台账';

    /**
     * 判据的人话标签（judge → 界面上写什么）。
     *
     * ★ v5（0.5.0）：验收条目自带判据（claim / checks / judge / rubric），
     *   面板上要让人一眼看出「这条是机器判 / 模型判 / 还是等我拍板」。
     *
     * @param {any} judge 契约里的 judge 值。
     * @returns {string} 人话标签。
     */
    const JUDGMENT_LABELS = Object.freeze({
        machine: '机器判定',
        model: '模型复核',
        human: '等你拍板',
    });

    /**
     * 取一条判据的人话标签。
     *
     * @param {any} judge 契约里的 judge 值。
     * @returns {string} 人话标签（认不出来一律按「模型复核」——最保守的一档）。
     */
    function judgmentLabelOf(judge) {
        const key = String(judge ?? '').trim();
        return Object.hasOwn(JUDGMENT_LABELS, key) ? JUDGMENT_LABELS[key] : JUDGMENT_LABELS.model;
    }

    /**
     * 从一条拒绝理由里取出「失败的 check id」（账本里写成【check c1】）。
     *
     * @param {any} reason 拒绝理由原文。
     * @returns {string} check id（取不到就是空串）。
     */
    function failedCheckIdOfReason(reason) {
        const hit = /【check\s+([^\]】]+)】/u.exec(String(reason ?? ''));
        return hit ? String(hit[1] ?? '').trim() : '';
    }
    /**
     * 目标执行文档**还没生成**时，按钮上要说的**为什么**。
     *
     * ★ 不许让按钮「点了没反应」：要么能点开，要么说清为什么点不了。
     */
    const EXEC_DOC_MISSING_TITLE = '还没生成（模型还没用 goal_lifecycle（action:"declare"）把目标写下来）';
    /** 浮层里那个滚动区的**可视高度**（长文档滚着看，别把面板撑爆）。 */
    const DOC_OVERLAY_MAX_HEIGHT = '320px';

    /**
     * 第 2 列里**分组小标题**的样式（欠账组 / 异常提醒组共用）。
     *
     * ★ **零定位**：不碰 position / fixed / absolute（本仓硬约束：滚动靠 overflow）。
     *
     * ★ 2026-11-26：欠账组那个组标题**已删**（列标题已经是「未完结事项」）——
     *   这个样式现在给**异常提醒组**的小标题、以及调整记录那张表的三列表头用。
     */
    const DASHBOARD_GROUP_TITLE_STYLE = {
        fontSize: '12px',
        fontWeight: '600',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-tertiary)',
    };

    /*
     * ★ 2026-11-26（用户要求：「这一列别出现两处同名文字」）：
     *   这一列原来还有**第二个标题** —— 欠账组的组标题，值也是「未完结事项」，
     *   跟列标题同名 ⇒ 界面上出现两处「未完结事项」。
     *   ⇒ **已删**（连同它的渲染块）：这一列现在**只有一个标题**（就是列标题「未完结事项」）。
     *   ★ 分组本身没变：欠账 + 待定在上、异常提醒在下，异常提醒组仍有自己的小标题；
     *     每条**仍然带着自己的来源标签**（「我欠你的」/「你说的待定」），一眼看得出这条是谁的。
     */

    /**
     * 第 2 列里**异常提醒组**的小标题（在下的那一组）。
     *
     * ★ 「纯提醒，不用处理」写在标题里 —— 用户一眼就知道这组**不用管**。
     */
    const DASHBOARD_ANOMALY_GROUP_TITLE = '异常提醒（纯提醒，不用处理）';

    /**
     * 异常提醒每一条后面带的那句**小字**（说明「纯提醒、不用清账」）。
     *
     * ★ 用户原话：「这种就是纯提醒，不用处理，用户看了想处理的话自行去处理就好了」。
     */
    const DASHBOARD_ANOMALY_HINT = '纯提醒，不用清账：想处理可以自行处理，不清也不影响收尾。';
    /**
     * 第 2 列「未完结事项」的**可见条数**（= 滚动容器的**可见高度基准**）。
     *
     * ★ 2026-11-26（用户报障：「左边完成了那么多点，右边怎么就 5 条，对不上啊」）：
     *   这一列曾经**只渲染前 5 条** —— 实际有 17 条欠账时，有 12 条**用户根本看不见**。
     *   现在改成「**全量渲染 + 自己的滚动容器**」（见 dashboardPending / panel-pending-scroll）：
     *   一条都不砍；容器留 5 条那么高（= 5 × 64px = 320px，跟台账那一栏一样），多的滚着看。
     *   ★ 这个数字**留着**（不许删）：它现在是滚动容器的**高度基准**，
     *     也让后来人一眼看得出「这里曾经截断过 5 条」。
     */
    const DASHBOARD_PENDING_TOP = 5;

    /** 一条待办（欠账 / 待定）大约多高（px）—— 用来算滚动容器的可见高度。 */
    const DASHBOARD_PENDING_ROW_HEIGHT_PX = 64;

    // ════════════════════════════════════════════════════════════════════════════
    // ★★ 队列展示区：没销掉的记录（**失败要看得见**）+ 已结案的验收
    // ════════════════════════════════════════════════════════════════════════════
    //
    // ★ 用户原话（2026-11-24）：「队列里销不掉的记录，用户在界面上看不见」。
    //
    // ★ 真相（读源码才知道）：结算失败时服务端会往账本追加一条
    //   `kind='queue'` / `reason='兜底也失败：…'` 的记录
    //   （src/tools.js → settleQueueStatus → recordFailure），
    //   但 `queue` 整个 kind 被 {@link LEDGER_HIDDEN_KINDS} 藏起来
    //   （t84：目标卡与新想法队列**不是目标变更**，台账只记目标），
    //   于是「销不掉」这件事在界面上**一点痕迹都没有**。
    //
    // ★ ★★ 本区**不动 LEDGER_HIDDEN_KINDS**：失败记录同样**不是「目标变更」**，
    //   塞进变更台账 = 把「台账只记目标」这件事又破坏一次。
    //   它该出现在**队列自己的展示区**（仪表盘第 2 列「未完结事项」）。

    /** 队列结算**失败**记录的原因标记（服务端 tools.js 写死的就是这个前缀）。 */
    const QUEUE_FAILURE_REASON_MARK = '兜底也失败';
    /** 队列结算**成功**记录的原因前缀（服务端 tools.js 写死的就是这个前缀）。 */
    const QUEUE_SETTLED_REASON_PREFIX = '目标路由 ';
    /** 「有 N 条没销掉」的文案模板（{n} = 条数）。 */
    const QUEUE_FAILURE_NOTICE_TEMPLATE = '有 {n} 条没销掉';
    /** 「另有 N 条已随目标结案」的文案模板（{n} = 条数）。 */
    const ACCEPTANCE_CLOSED_NOTICE_TEMPLATE = '另有 {n} 条已随目标结案';
    /** 验收结案记录的 kind（与服务端 ledger.js 同一个名字）。 */
    const ACCEPTANCE_CLOSED_KIND = 'acceptance-closed';
    /** 验收结案的原因白名单（与服务端 ledger.js 同一个名单；名单外一律当 'explicit'）。 */
    const ACCEPTANCE_CLOSED_REASONS = Object.freeze(['goal-replaced', 'goal-completed', 'explicit']);

    /**
     * 归约「队列里没销掉的记录」（**只读**：不改账本、不改数据层）。
     *
     * ★ 口径：**每个队列条目最后一条「失败 / 成功结算」说了算**
     *   （append-only 账本的通用口径，与 accept 记录一致）：
     *   · 失败（reason 含「兜底也失败」）而**后面没有**成功结算 ⇒ 这条**没销掉**；
     *   · 后面又成功结算了 ⇒ 已经销掉了，**不算**。
     * ★ 同一条失败记了多次只算**一条**（用户看到的是「N 条没销掉」，不是「N 次失败」）。
     * ★ 归不到具体条目的失败（载荷里没有队列 id）**照样算一条** ——
     *   「说不清是哪条」不等于「没问题」；藏起来比说错更坏。
     *
     * @param {any[]} entries 账本条目（时间正序）。
     * @returns {Array<{id: string, reason: string, at: number}>} 没销掉的记录（旧的在前）。
     */
    function reduceQueueFailures(entries) {
        const list = Array.isArray(entries) ? entries : [];
        /** 每个队列条目的最后一条「失败 / 成功结算」。 */
        const lastById = new Map();
        /** 归不到具体条目的失败记录。 */
        const unattributed = [];
        for (const entry of list) {
            if (!isPlainObject(entry)) continue;
            if (String(entry.kind ?? '') !== 'queue') continue;
            const reason = safeText(entry.reason);
            const failed = reason.includes(QUEUE_FAILURE_REASON_MARK);
            const settled = reason.startsWith(QUEUE_SETTLED_REASON_PREFIX);
            // ★ 「新想法进队列」这类**不是**结算记录 → 一律不认（别把入队当成失败）。
            if (!failed && !settled) continue;
            const stamp = Number(entry.at);
            const at = Number.isFinite(stamp) ? stamp : 0;
            const id = safeText(isPlainObject(entry.queue) ? entry.queue.id : '');
            if (id === '') {
                if (failed) unattributed.push({ id: '', reason, at });
                continue;
            }
            lastById.set(id, { failed, reason, at });
        }
        const out = [];
        for (const [id, info] of lastById) {
            if (!info.failed) continue;
            out.push({ id, reason: info.reason, at: info.at });
        }
        out.push(...unattributed);
        out.sort((left, right) => left.at - right.at);
        return out;
    }

    /**
     * 「有 N 条没销掉」的提示（**没有就不出**：count=0 时 text 是空串）。
     *
     * @param {any[]} entries 账本条目（时间正序）。
     * @returns {{count: number, text: string, items: Array<{id: string, reason: string, at: number}>}}
     */
    function formatQueueFailureNotice(entries) {
        const items = reduceQueueFailures(entries);
        const count = items.length;
        return {
            count,
            items,
            text: count === 0 ? '' : QUEUE_FAILURE_NOTICE_TEMPLATE.replace('{n}', String(count)),
        };
    }

    /**
     * 归约「已随目标结案的验收」（**只读**：客户端自己算，不等服务端再算一次）。
     *
     * ★ 口径与服务端 ledger.js 的 reduceAcceptanceClosed **逐条一致**：
     *   · 只认 `kind === 'acceptance-closed'` 的条目（别的 kind 就算带了同样的字段也不认）；
     *   · 载荷读不出来（形状不对 / 一条都没说）→ 整条跳过
     *     （一条「结案了什么都没说」的记录比没有记录更坏）；
     *   · **最后一条**结案记录说了算（append-only 账本的通用口径）。
     * ★ 身份口径：**标题**（trim 后）—— 与服务端同一把尺。
     *
     * @param {any[]} entries 账本条目（时间正序）。
     * @returns {Map<string, {reason: string, at: number}>} 验收标题 → 结案信息。
     */
    function reduceClosedAcceptance(entries) {
        const out = new Map();
        for (const entry of Array.isArray(entries) ? entries : []) {
            if (!isPlainObject(entry)) continue;
            if (String(entry.kind ?? '') !== ACCEPTANCE_CLOSED_KIND) continue;
            // ★ 载荷两处都认：嵌套的 `closed`（账本归一化后的形状）与摊平的字段。
            const nested = isPlainObject(entry.closed) ? entry.closed : null;
            const rawTitles = nested !== null ? nested.closedAcceptanceTitles : entry.closedAcceptanceTitles;
            if (!Array.isArray(rawTitles)) continue;
            const titles = rawTitles
                .map((one) => safeText(one).trim())
                .filter((one) => one !== '');
            if (titles.length === 0) continue;
            const rawReason = safeText(nested !== null ? nested.reason : entry.closedReason).trim();
            const reason = ACCEPTANCE_CLOSED_REASONS.includes(rawReason) ? rawReason : 'explicit';
            const stamp = Number(entry.at);
            const payloadAt = Number(nested !== null ? nested.at : entry.at);
            const at = Number.isFinite(stamp)
                ? stamp
                : (Number.isFinite(payloadAt) ? payloadAt : 0);
            for (const title of titles) {
                out.set(title, { reason, at });
            }
        }
        return out;
    }

    /**
     * 「另有 N 条已随目标结案」的提示（**没有就不出**：count=0 时 text 是空串）。
     *
     * ★ 只数**当前契约里还在的**那几条 —— 契约后来改了标题的，那是**新条目**，
     *   不该继承旧条目的结案态（与服务端同一把尺）。
     *
     * @param {any[]} entries 账本条目（时间正序）。
     * @param {any[]} acceptanceItems 当前契约的验收条目（{title, milestones}）。
     * @returns {{count: number, text: string, titles: string[]}}
     */
    function formatClosedAcceptanceNotice(entries, acceptanceItems) {
        const closed = reduceClosedAcceptance(entries);
        if (closed.size === 0) return { count: 0, text: '', titles: [] };
        const titles = [];
        for (const item of Array.isArray(acceptanceItems) ? acceptanceItems : []) {
            const title = safeText(item?.title).trim();
            if (title === '') continue;
            if (!closed.has(title)) continue;
            titles.push(title);
        }
        const count = titles.length;
        return {
            count,
            titles,
            text: count === 0 ? '' : ACCEPTANCE_CLOSED_NOTICE_TEMPLATE.replace('{n}', String(count)),
        };
    }

    // ════════════════════════════════════════════════════════════════════════════
    // ★★ 审批卡片（越界「待你拍板」）：面板上那张卡
    // ════════════════════════════════════════════════════════════════════════════
    //
    // ★ 文案硬要求（用户是非程序员）：**不出现工具名 / 字段名 / 变量名** —— 全用大白话。
    //   四行（缺一不可）：
    //     ① 它想做什么 ② 约定为什么拦 ③ 你这轮说了什么 ④ 二审怎么看
    //
    // ★ **只有两个选项**：「加到契约，以后都允许」与「不许，让它换办法」。
    //   ★ **绝对不能有「就放过这一次」**：给了这个选项，人一旦觉得「看起来没事」就会点；
    //     点成习惯后契约就形同虚设。只有这两个，每次点击要么让契约更准、要么守住它。
    //
    // ★ 数据来自服务端给的「待拍板」条目（`state.approvalPending`）：
    //   { sessionId, tool, rule, reason, question, at }（服务端那条通道铺好的形状）。

    /** 审批卡的标题。 */
    const APPROVAL_CARD_TITLE = '待你拍板';
    /** 选项一：加进契约（以后这条都在允许范围里）。 */
    const APPROVAL_OPTION_ALLOW_LABEL = '加到契约，以后都允许';
    /** 选项二：不许（让它换办法）。 */
    const APPROVAL_OPTION_DENY_LABEL = '不许，让它换办法';
    /** 审批卡**只有**这两个选项（顺序固定；没有第三档）。 */
    const APPROVAL_OPTIONS = Object.freeze([APPROVAL_OPTION_ALLOW_LABEL, APPROVAL_OPTION_DENY_LABEL]);
    /** 选项 id：加进契约。 */
    const APPROVAL_CHOICE_ALLOW = 'add-to-contract';
    /** 选项 id：不许。 */
    const APPROVAL_CHOICE_DENY = 'not-allowed';
    /** 「拍板」写回服务端用的操作名。 */
    const APPROVAL_DECISION_OP = 'approval-allow';

    /**
     * 这次动作在**业务语言**里是什么（**不出现工具名**）。
     *
     * @param {unknown} tool 工具名。
     * @returns {string}
     */
    function approvalActionPhrase(tool) {
        const name = String(tool ?? '').trim().toLowerCase();
        if (name === '') return '动一处东西';
        if (/(^|[._-])(write|edit|patch|create|update|save|overwrite|append|rename|move|copy)([._-]|$)/u.test(name)) {
            return '改一份文件';
        }
        if (/(^|[._-])(delete|remove|unlink|rm|rmdir|purge|wipe|erase|destroy|truncate)([._-]|$)/u.test(name)) {
            return '删掉一些东西';
        }
        if (/(^|[._-])(publish|release|deploy|push)([._-]|$)/u.test(name)) {
            return '把东西发到外面去';
        }
        if (/(^|[._-])(pwsh|bash|sh|cmd|powershell|exec|run|run_command|terminal|shell|node|python)([._-]|$)/u.test(name)) {
            return '跑一条命令';
        }
        return '动一处东西';
    }

    /**
     * 约定**为什么**拦（**不出现规则名 / 字段名**）。
     *
     * @param {unknown} rule 命中的规则名。
     * @returns {string}
     */
    function approvalBlockPhrase(rule) {
        const key = String(rule ?? '').trim();
        if (key === 'no-contract') return '这个会话还没定过范围，这次要做的事没写在任何约定里';
        if (key === 'path-denied') return '这次约定里把这份划掉了，不许动';
        if (key === 'command-denied') return '这次约定里把这条命令划掉了，不许跑';
        if (key === 'native-goal-rewrite') return '改目标本身要走约定那条路，不能绕过它';
        return '这份不在这次约定的范围里';
    }

    /**
     * 这次要动的是**哪一样东西**（从待拍板条目里取；取不到就是空串）。
     *
     * ★ 先看服务端直接给的 `target` / `path`；没有再从那句中文说明里按固定说法取
     *   （服务端给的是「写操作的目标路径 X 不在允许范围」这种句子）—— 取不到就空着，
     *   **不许猜**（猜错了会把不相干的东西写进约定）。
     *
     * @param {any} pending 待拍板条目。
     * @returns {string}
     */
    function approvalTargetOf(pending) {
        const direct = safeText(pending?.target) || safeText(pending?.path);
        if (direct !== '') return direct;
        const text = `${safeText(pending?.reason)}\n${safeText(pending?.question)}`;
        const matched = text.match(/目标路径\s+(\S+)/u);
        return matched ? matched[1] : '';
    }

    /**
     * 「加到契约」要写进**允许范围**的那一条（取不到就是空串 = 不写任何东西）。
     *
     * @param {any} pending 待拍板条目。
     * @returns {string}
     */
    function approvalAllowEntryOf(pending) {
        return approvalTargetOf(pending);
    }

    /**
     * 二审怎么看（**大白话**；二审的原话留在诊断里，卡上不显示 —— 卡上不能出现术语）。
     *
     * @param {any} pending 待拍板条目。
     * @returns {string}
     */
    function approvalReviewPhrase(pending) {
        const reason = safeText(pending?.reviewReason);
        if (reason !== '' && reason.length <= 40 && !/[\\/]/.test(reason)) {
            return `二审觉得这次值得先问你一句（${reason}）`;
        }
        return '二审也拿不准 —— 看着像这轮的话还没被写进约定里，所以来问你一句';
    }

    /**
     * 把一条「待拍板」条目整理成面板那张卡（**纯函数**：四行 + 两个选项）。
     *
     * @param {any} pending 待拍板条目（没有就返回 null = 面板不显示这张卡）。
     * @returns {{title: string, lines: Array<{label: string, text: string}>, options: Array<{id: string, label: string}>, allowEntry: string, sessionId: string, at: number}|null}
     */
    function formatApprovalCard(pending) {
        if (!isPlainObject(pending)) return null;
        const target = approvalTargetOf(pending);
        const action = approvalActionPhrase(pending?.tool);
        const quote = safeText(pending?.userQuote) || safeText(pending?.quote);
        return {
            title: APPROVAL_CARD_TITLE,
            // ★ 四行，缺一不可（顺序固定）。
            lines: [
                { label: '它想做什么', text: target === '' ? action : `${action}（${target}）` },
                { label: '约定为什么拦', text: approvalBlockPhrase(pending?.rule) },
                { label: '你这轮说了什么', text: quote === '' ? '（这一轮的原话没有记下来）' : quote },
                { label: '二审怎么看', text: approvalReviewPhrase(pending) },
            ],
            // ★ **只有两个选项**（不许出现第三档）。
            options: [
                { id: APPROVAL_CHOICE_ALLOW, label: APPROVAL_OPTION_ALLOW_LABEL },
                { id: APPROVAL_CHOICE_DENY, label: APPROVAL_OPTION_DENY_LABEL },
            ],
            allowEntry: approvalAllowEntryOf(pending),
            sessionId: safeText(pending?.sessionId),
            at: Number.isFinite(Number(pending?.at)) ? Number(pending.at) : 0,
        };
    }

    /**
     * 「拍板」的写回请求（**只有两个选项**；写回服务端那条「待拍板」通道）。
     *
     * @param {string} sessionId 会话 id。
     * @param {string} choice 选项 id（`add-to-contract` / `not-allowed`）。
     * @param {string} [entry] 要加进契约允许范围的那一条（选「加到契约」时用）。
     * @returns {{method: string, headers: Record<string, string>, body: string}}
     */
    function buildApprovalDecisionRequestInit(sessionId, choice, entry = '') {
        return {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                op: APPROVAL_DECISION_OP,
                sessionId: safeText(sessionId),
                choice: String(choice ?? '').trim(),
                entry: safeText(entry),
            }),
        };
    }

    // ★★★ t159（F14，§16）：这里原来还有「允许改这一版」那条许可通道的**唯一出处**
    //   （一个纯请求构造函数，拼一个已下线的 POST body）。
    //   审查指出：面板按钮 2026-11-24 就撤了，**发送方一个都没有**，后端那条通道却原样活着，
    //   测试还钉着它 —— 等于让一条没人走的旧路替已定案的决定说话。
    //   ⇒ 本单把通道**连名字一起删**（客户端构造函数 + 服务端 op + 钉它的断言）；
    //     闸现在的放行路径只有一条：**用户在对话里发话**（`isHumanApprovalGranted`）。
    //   ★ 不许留「兼容别名 / 以后再接」的空壳：要重新接审批卡，就重新设计一条通道。

    /**
     * 把一条台账记录压成「from → to」摘要。
     *
     * @param {{from?: object|null, to?: object|null}} entry
     * @returns {string}
     */
    function formatChangeSummary(entry) {
        const from = isPlainObject(entry?.from) ? entry.from : null;
        const to = isPlainObject(entry?.to) ? entry.to : null;
        if (!to) return '—';
        if (!from) return `声明：${safeText(to.objective) || '(空)'}`;
        const parts = [];
        if (safeText(from.objective) !== safeText(to.objective)) {
            parts.push(`目标：${safeText(from.objective) || '(空)'} → ${safeText(to.objective) || '(空)'}`);
        }
        for (const field of ['allow', 'deny', 'acceptance']) {
            // ★★ t83：验收按**标题**比（两种形状比的是同一件事；直接比会把对象拼成 [object Object]）。
            const pick = (value) => (field === 'acceptance'
                ? acceptanceItems(value).map((item) => safeText(item.title))
                : (Array.isArray(value) ? value.map((item) => safeText(item)) : []));
            const before = pick(from[field]);
            const after = pick(to[field]);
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
    function formatEntryTime(at) {
        const stamp = Number(at);
        if (!Number.isFinite(stamp) || stamp <= 0) return '—';
        const date = new Date(stamp);
        const pad = (value) => String(value).padStart(2, '0');
        return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
            + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
    }

    /**
     * 时间的**短**写法（`MM-DD HH:MM`）——台账每行左上角那行小字用它。
     *
     * @param {number} at epoch 毫秒。
     * @returns {string}
     */
    function formatEntryTimeShort(at) {
        const stamp = Number(at);
        if (!Number.isFinite(stamp) || stamp <= 0) return '—';
        const date = new Date(stamp);
        const pad = (value) => String(value).padStart(2, '0');
        return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    /**
     * 取一条台账记录的**来源信息**（拿不到就标「来源未知」，**不许瞎猜**）。
     *
     * ★ 来源信息由服务端给（`state.sources`：会话 id → { role, label, parentLabel }）：
     *   - `role: 'root'`   → 主代理的记录（顶层显示，不缩进）；
     *   - `role: 'member'` → 子代理的记录（**缩进**显示，并标明「属于：<主代理名>」）；
     *   - 拿不到 / 形状不对 → `unknown`（面板显示「来源未知」）。
     *
     * @param {any} sources 服务端给的来源表。
     * @param {string} goalId 这条记录归属的会话 id。
     * @returns {{role: 'root'|'member'|'unknown', label: string, parentLabel: string}}
     */
    function sourceOf(sources, goalId) {
        const unknown = { role: 'unknown', label: '', parentLabel: '' };
        const id = typeof goalId === 'string' ? goalId.trim() : '';
        if (id === '') return unknown;
        if (!isPlainObject(sources)) return unknown;
        // ★ 键来自服务端 JSON：用 hasOwnProperty 判一次（不许 '__proto__' 之类的键蒙进来）。
        if (!Object.prototype.hasOwnProperty.call(sources, id)) return unknown;
        const raw = sources[id];
        if (!isPlainObject(raw)) return unknown;
        const role = raw.role === 'root' || raw.role === 'member' ? raw.role : 'unknown';
        return {
            role,
            label: typeof raw.label === 'string' ? raw.label : '',
            parentLabel: typeof raw.parentLabel === 'string' ? raw.parentLabel : '',
        };
    }

    /**
     * 修订号的**来源前缀**（纯函数）。
     *
     * ★ 为什么必须有它（用户真机截图里的错乱）：
     *   台账把**不同会话的修订计数器**排在同一列里 ——
     *   主代理那份账本已经改到「第 15 次」，子代理自己那份才从「第 1 次」开始。
     *   两者都渲染成裸「第 N 次」，用户自然读成「第 1 次怎么会在第 15 次上面」。
     *   加上来源前缀后是「主代理 · 第 15 次」/「子代理 ui2 · 第 1 次」——
     *   数字各自单调、来源一目了然。
     *
     * ★ 拿不到来源信息 → 「来源未知」（**不许瞎猜成主代理**）。
     * ★ 子代理的 label 为空串 → 回退成「子代理」（不写死「第 1 次」这类具体数字）。
     *
     * @param {{role?: string, label?: string}} source 来源信息（sourceOf 的结果）。
     * @returns {string} 来源前缀（不含「第 N 次」）。
     */
    function formatSourcePrefix(source) {
        const info = isPlainObject(source) ? source : {};
        const role = info.role === 'root' || info.role === 'member' ? info.role : 'unknown';
        const label = typeof info.label === 'string' ? info.label.trim() : '';
        if (role === 'root') return '主代理';
        if (role === 'member') return label === '' ? '子代理' : `子代理 ${label}`;
        return '来源未知';
    }

    /**
     * 台账的「含几个会话」说明（纯函数）。
     *
     * ★ 只有**混了多个会话**才说话：单会话时这句话是噪音。
     * ★ 统计的是**当前显示出来的行**（筛选后）—— 列表里只剩一个计数器时就不用提醒。
     *
     * @param {any[]} rows 台账行（formatTimelineRows 出来的）。
     * @returns {{count: number, mixed: boolean, text: string}}
     */
    function formatLedgerScope(rows) {
        const list = Array.isArray(rows) ? rows.filter(isPlainObject) : [];
        const keys = new Set();
        for (const row of list) {
            const id = typeof row.goalId === 'string' ? row.goalId.trim() : '';
            // 归属不明的记录（老数据没有 goalId）也算**另一个**计数器。
            keys.add(id === '' ? '（来源未知）' : id);
        }
        const count = keys.size;
        return {
            count,
            mixed: count > 1,
            text: count > 1 ? `含 ${count} 个会话的记录（修订号各会话各自计）` : '',
        };
    }

    /**
     * 台账筛选按钮的三个档（用户拍板的设计项②）。
     *
     * ★ 默认是「全部」；切换**只影响显示**，**不重新取数**（数据已经在内存里了）。
     */
    const LEDGER_FILTERS = Object.freeze([
        { id: 'all', label: '全部' },
        { id: 'root', label: '仅主代理' },
        { id: 'member', label: '仅子代理' },
    ]);

    /** 默认筛选档（用户拍板：默认「全部」）。 */
    const DEFAULT_LEDGER_FILTER = 'all';

    /**
     * 台账里**默认不显示**的记录类型（2026-11-06 用户反馈）。
     *
     * 用户原话：「目标变更台账里面有很多不需要的噪音，比如简报和开工前提醒的欠账，
     * 这些都是没必要显示在目标变更台账里面的，这里只记录目标，不然我找目标变更记录都找半天。」
     *
     * `brief` = 轮次简报 / 开工前提醒 —— 过程性记录，不是目标变更。
     *   ★ 失败简报已于 2026-11-26 按用户要求删除（src/debts.js 的 buildToolFailureBrief 已不存在），
     *   这里不再列它 —— 留着就是假话。
     * ★ 只隐藏这一类；别的 kind 一律照旧显示，避免把真正重要的记录一起藏掉。
     */
    const LEDGER_HIDDEN_KINDS = Object.freeze(new Set([
        // ★ 过程性记录：轮次简报 / 开工前提醒。
        'brief',
        // ★ 2026-11-11 新增：**目标变更被拒**的留痕（kind='deny'）。
        //   用户原话（第 304 条截图反馈）：「台账里面有很多不需要的噪音……这里只记录目标」。
        //   拒绝记录是**事后核查**用的（谁在哪一轮想改目标、被哪条规则拒了），
        //   不是「目标变更」本身，所以进账本但**不进变更台账列表**。
        'deny',
        // ★★ t84：目标卡与新想法队列**不是目标变更** —— 它们各有自己的展示区，
        //   不进变更台账列表（台账只记目标）。
        'card',
        'queue',
    ]));

    /**
     * ★★ 2026-11-25 用户口径（**改白名单**）：台账**只记录目标和里程碑的变化**。
     *
     * 用户原话：「最近做什么改成目标和里程碑变更台账，并且只记录目标和里程碑的变化，其他的不记录。」
     *
     * ★ 为什么从「黑名单」换成「白名单」：黑名单是「谁知道会冒出什么新的过程性 kind」——
     *   每加一种采集/诊断记录，就要手动补一次黑名单，漏一次就漏到用户面前（真机已踩：
     *   `ack-gate-armed` / `capture-sample` 就是这样出现在台账里的）。
     *   白名单反过来：只有**目标或里程碑真的变了**才显示，将来新增的 kind 默认不显示。
     *
     * ★★★ 2026-11-26 用户再拍板（**白名单收窄到两种**）：台账**只记目标内容的变化**。
     *   用户原话：「勾选里程碑就是把里程碑变成完成状态，这个不算变更，只有内容变了才算变更！
     *   计轮次也不用计到变更记录里面去，这个是轮次控制的事情」
     *
     * ★ 这两种为什么算「目标内容的变化」：
     *   - `declare` —— 立目标（目标内容第一次成型）
     *   - `amend`  —— 改目标（内容真的变了：改目标陈述 / 加减里程碑 / 改验收 / 改允许 / 改禁止）
     * ★ 这五种**为什么不算**（用户拍板，同上）：
     *   - `accept`           —— 勾掉一条里程碑 = **改状态**，不是改内容 ⇒ 不算变更
     *   - `round`            —— 本轮进展声明 = **轮次控制**的事 ⇒ 不记进变更记录
     *   - `complete` / `pause` —— 目标收尾 / 暂停 = **改状态** ⇒ 不算变更
     *   - `phase`            —— 目标状态本身变了（进行中 / 已完成 / 暂停）= **改状态** ⇒ 不算变更
     * ★ **口径与 src/changelog.js 的 CHANGELOG_KINDS 相同**（同一把尺子：
     *   「契约内容变成了什么样」，不是「状态变成了什么样」）。
     * ★ 不进白名单的（都是过程性/诊断记录，不是目标变化）：`brief`（简报）、`deny`（被拒留痕）、
     *   `card`、`queue`、`action`、`owe`/`settle`（欠账台账，另有展示区）、
     *   `ack-gate-*`（对账闸标记）、`capture-sample`（消息采样）、`contract`/`debt-lifecycle`（投影维）。
     */
    const LEDGER_VISIBLE_KINDS = Object.freeze(new Set([
        'declare',
        'amend',
    ]));

    /**
     * 台账排序：**最新在上**（全局按时刻倒序）。
     *
     * ★ 怎么倒的（回答「是反转数组还是按时间排序」）：
     *   **先反转数组**（同一时刻的条目按「后写的在前」），**再按时刻稳定排序（降序）**。
     *   稳定排序保证时刻相同的条目保持反转后的次序；两条路径合起来 =
     *   「最新的在最上，同一时刻里后写的也在上面」。
     *
     * @param {any[]} rows formatTimelineRows 出来的一行行。
     * @returns {any[]} 新的数组（原数组不动）。
     */
    function sortLedgerRowsNewestFirst(rows) {
        const list = Array.isArray(rows) ? [...rows] : [];
        list.reverse();
        const timeOf = (row) => {
            const at = Number(row?.at);
            return Number.isFinite(at) ? at : 0;
        };
        // Array.prototype.sort 在现代引擎里是**稳定**的 → 时刻相同的不用再排。
        return list.sort((a, b) => timeOf(b) - timeOf(a));
    }

    /**
     * 按筛选档过滤台账行（**只影响显示**，不影响数据）。
     *
     * ★ 「来源未知」的条目（拿不到归属信息）**两边都不算** ——
     *   它既不是「已知的」主代理，也不是「已知的」子代理，不许瞎归类。
     *
     * @param {any[]} rows
     * @param {string} filter 'all' | 'root' | 'member'
     * @returns {any[]}
     */
    function filterLedgerRows(rows, filter) {
        const list = Array.isArray(rows) ? rows : [];
        const id = typeof filter === 'string' ? filter : DEFAULT_LEDGER_FILTER;
        if (id === 'root') return list.filter((row) => row?.sourceRole === 'root');
        if (id === 'member') return list.filter((row) => row?.sourceRole === 'member');
        return [...list];
    }

    /** 单元格里的正文最多留多少字（超长折断，防止一句话把整列撑开）。 */
    const MAX_CELL_TEXT = 320;

    /** 折叠区里的技术原文最多留多少字（够长，但仍有个上限）。 */
    const MAX_RAW_TEXT = 4000;

    /**
     * 把任意值压成**一行纯文本**（换行压平 + 超长折断）。
     *
     * ★ 为什么必须压平（面板吃的是**模型写的**文本）：
     *   1. **换行压平**：模型写进 reason / plainReason 的文本里可能有换行；
     *      直接渲染成多行，一行文字就能伪造出「第二行表格结构」（看着像另一条记录）。
     *   2. **超长折断**：一句话几百字会把整列撑开，把版面挤乱。
     *   3. **零宽字符清掉**：不可见字符能骗过肉眼，但骗不过这里的正则。
     *   4. **纯文本**：React 把文本子节点转义，不解释 Markdown、不当 HTML。
     *
     * @param {unknown} value
     * @param {number} [maxLength]
     * @returns {string}
     */
    function flattenText(value, maxLength = MAX_CELL_TEXT) {
        const raw = safeText(value, '');
        const flat = raw
            .replace(/[\u200B-\u200D\uFEFF]/g, '')
            .replace(/\s+/g, ' ')
            .trim();
        const limit = Number.isFinite(Number(maxLength)) && Number(maxLength) > 0
            ? Math.floor(Number(maxLength))
            : MAX_CELL_TEXT;
        if (flat.length <= limit) return flat;
        return `${flat.slice(0, limit)}…`;
    }

    /**
     * 变更摘要的**大白话版**（给非程序员看）。
     *
     * ★ 为什么要单独写一份：技术版是 `allow +docs/**`、`目标：X → Y` 这种行话；
     *   面板右列要给人话时显示这一份（「允许动的范围多了：docs/**」）。
     *
     * @param {{from?: object|null, to?: object|null}} entry
     * @returns {string}
     */
    function formatPlainChangeSummary(entry) {
        const from = isPlainObject(entry?.from) ? entry.from : null;
        const to = isPlainObject(entry?.to) ? entry.to : null;
        if (!to) return '—';
        if (!from) return `目标定成了：${safeText(to.objective) || '(空)'}`;
        const parts = [];
        if (safeText(from.objective) !== safeText(to.objective)) {
            parts.push(`目标改成了：${safeText(to.objective) || '(空)'}`);
        }
        const labels = { allow: '允许动的范围', deny: '不许动的范围', acceptance: '里程碑 / 阶段' };
        for (const field of ['allow', 'deny', 'acceptance']) {
            const before = Array.isArray(from[field]) ? from[field].map((item) => safeText(item)) : [];
            const after = Array.isArray(to[field]) ? to[field].map((item) => safeText(item)) : [];
            const added = after.filter((item) => !before.includes(item));
            const removed = before.filter((item) => !after.includes(item));
            if (added.length > 0) parts.push(`${labels[field]}多了：${added.join('、')}`);
            if (removed.length > 0) parts.push(`${labels[field]}少了：${removed.join('、')}`);
        }
        return parts.length > 0 ? parts.join('；') : '内容没变';
    }

    /**
     * 把台账条目整理成**两列表格**的渲染行。
     *
     * ★ 面板的变更台账是**两列**：左「为什么改」、右「改成什么」。
     *   这一行数据就是那两列的**唯一真相**（面板不许自己再拼一遍）：
     *   - `why` / `what`：两列**默认显示**的文本；
     *   - `reason` / `change`：**技术原文**（折叠区里看，一个字都不改）。
     *
     * ★ 人话优先（用户第二条反馈）：
     *   有人话（条目自带的 `entry.plain`，或状态路由合并进来的历史人话附注）
     *   → 两列显示人话；没有 → 两列回退显示技术原文，并把 `technical` 标成 true
     *   （面板据此在旁边标注「技术原文」）。
     *
     * ★ 里程碑（kind=milestone）穿插在时间线里：左列是「干成了什么」，
     *   右列固定写「记一次进展，不改契约」，左上角标「进展」——
     *   台账从此也是**任务日记**（用户干了两天回来看进度，要看得到干了什么）。
     *
     * ★ 同意标记：目标被改过的修订条目，右上角显示徽标
     *   - 有系统证据（`entry.userApproved`）→「经用户同意」
     *   - 没有证据（`entry.missingCard`）→「未经问句卡」（可见，但语气更轻）
     *   老记录两个字段都没有 → 不显示徽标（正常）。
     *
     * @param {any[]} entries
     * @returns {Array<{
     *   time: string, timeShort: string, kind: string, revision: number, revisionLabel: string,
     *   sourcePrefix: string,
     *   reason: string, change: string, plain: string, hasPlain: boolean,
     *   why: string, what: string, technical: boolean,
     *   isMilestone: boolean, badge: string, approval: string, approvalQuestion: string
     * }>}
     */
    function formatTimelineRows(entries, sources) {
        if (!Array.isArray(entries)) return [];
        const rows = [];
        for (const entry of entries) {
            // 元素不是普通对象（null / undefined / 字符串 …）→ 直接跳过，别让它把面板带崩。
            if (!isPlainObject(entry)) continue;
            const revision = Number(entry.revision) || 0;
            const kind = safeText(entry.kind);
            const isMilestone = kind === 'milestone';
            const reason = safeText(entry.reason);
            const what = typeof entry.what === 'string' ? entry.what.trim() : '';
            const change = isMilestone
                ? '（记一次进展，不改契约）'
                : (entry.kind === 'ack' ? '（不改契约）' : formatChangeSummary(entry));
            const plain = typeof entry.plain === 'string' ? entry.plain.trim() : '';
            const hasPlain = plain !== '';
            // 「用户同意过」的系统证据（问句卡弹过 + 问题原文 + 时刻）。
            const approved = isPlainObject(entry.userApproved) ? entry.userApproved : null;
            const approvalQuestion = approved ? safeText(approved.question) : '';
            const approvalAt = Number(approved?.at);
            const hasApproval = approvalQuestion !== '' || Number.isFinite(approvalAt);
            const approval = hasApproval
                ? '经用户同意'
                : (entry.missingCard === true ? '未经问句卡' : '');
            // ★ 来源信息（主代理 / 子代理 / 拿不到）：面板据此分层显示。
            const goalId = typeof entry.goalId === 'string' ? entry.goalId.trim() : '';
            const source = sourceOf(sources, goalId);
            // ★ 修订号的来源前缀：这个「第 N 次」是**哪个会话**的计数器。
            const sourcePrefix = formatSourcePrefix(source);
            rows.push({
                time: formatEntryTime(entry.at),
                timeShort: formatEntryTimeShort(entry.at),
                // ★ 时刻（epoch 毫秒）：倒序排序按它来（不是按字符串）。
                at: Number(entry.at) || 0,
                kind,
                // ★ 归属：这条记录是哪个会话写的。
                goalId,
                sourceRole: source.role,
                sourceLabel: source.label,
                parentLabel: source.parentLabel,
                // ★ 子代理的记录 → 缩进显示，并标明「属于：<主代理名>」。
                isChild: source.role === 'member',
                revision,
                // ★ 修订号**带来源**：不同会话的计数器各数各的，裸「第 N 次」会看成顺序错乱。
                sourcePrefix,
                revisionLabel: `${sourcePrefix} · 第 ${revision} 次`,
                // 技术原文（折叠区里原样展示，一个字都不改）。
                reason,
                change,
                // 人话（模型写的那句白话；没有就是空串）。
                plain,
                hasPlain,
                // 左列「为什么改」：有人话用人话，没人话回退技术理由。
                // 里程碑的「干了什么」在 what 字段里（没人话时拿它当左列）。
                why: hasPlain
                    ? flattenText(plain)
                    : flattenText(isMilestone && what !== '' ? what : reason),
                // 右列「改成什么」：有人话用大白话版变更摘要，没人话回退技术摘要。
                what: isMilestone
                    ? flattenText('（记一次进展，不改契约）')
                    : (hasPlain ? flattenText(formatPlainChangeSummary(entry)) : flattenText(change)),
                // 两列是不是在显示技术原文（面板据此标注「技术原文」）。
                technical: !hasPlain && !isMilestone,
                // 里程碑 / 同意标记（面板据此渲染徽标）。
                isMilestone,
                badge: isMilestone ? '进展' : '',
                approval,
                approvalQuestion,
            });
        }
        return rows;
    }

    /**
     * 二审状态的只读一行（面板底部那行）。
     *
     * ★ 面板是**纯只读消费者**：它只显示宿主给的已解析状态，
     *   不提供任何可编辑控件、也不给宿主写通道。
     *
     * @param {any} critic 状态路由给的已解析二审状态。
     * @returns {{enabled: boolean, model: string, text: string}}
     */
    function formatCriticStatus(critic) {
        const source = isPlainObject(critic) ? critic : null;
        // ★ 2026-11-23 甲方案：没明确打开就是关（默认只用代码核对），与服务端口径一致。
        const enabled = source ? source.enabled === true : false;
        const model = source && typeof source.model === 'string' && source.model.trim() !== ''
            ? source.model.trim()
            : 'deepseek-flash';
        return {
            enabled,
            model,
            text: `二审复核：${enabled ? '开启' : '关闭'} · ${model}`,
        };
    }

    /**
     * 二审设置**写路由**的路径（相对路径，与服务端 src/state-route.js 一致）。
     *
     * ★ 桌面版的页面协议是 `dsh-app://app/`：相对路径（**无前导斜杠**）才落在
     *   宿主放行的 `/api/` 下面 —— 写成绝对路径会被 403（桌面版的老 bug）。
     */
    const CRITIC_CONFIG_ROUTE_PATH = 'api/dsh-goal-contract/critic-config';
    /** 轮次控制配置的**写路由**（相对路径，与服务端 src/state-route.js 一致）。 */
    const STUCK_CONFIG_ROUTE_PATH = 'api/dsh-goal-contract/stuck-config';
    /** 空转哨兵「节奏档位」的路由（读当前选中哪一档；写走 STUCK_CONFIG_ROUTE_PATH 那个 POST）。 */
    const IDLE_RHYTHM_ROUTE_PATH = 'api/dsh-goal-contract/idle-rhythm';

    /**
     * **模型清单**只读路由的路径（相对路径，与服务端一致）。
     *
     * ★ 二审模型不再**手填**：用户原话「二审模型你需要引用 DSH 的模型列表，而不是手填」。
     */
    const MODEL_CATALOG_ROUTE_PATH = 'api/dsh-goal-contract/model-catalog';

    /**
     * 清单读不到时的**提示文案**（与宿主的成员模型设置同一口径）。
     */
    const MODEL_CATALOG_EMPTY_NOTICE = '没读到 DSH 的模型清单：请在 DSH 的 llm 配置里补上至少一个 provider/model，然后刷新本页。';

    // ── 欠账清单（第四块卡片） ───────────────────────────────────────────────────
    //
    // ★ 这里的常量是**服务端 src/debts.js 的同款副本**（客户端产物是单文件，
    //   没有 import —— 构建段会把 import 全部剥掉，所以只能各留一份）。
    //   改一处就要改另一处：服务端那边是「白名单的唯一真相」，这边是「显示用的副本」。
    const DEBT_KINDS = Object.freeze(['promise', 'owed', 'loose-end', 'temp-file']);

    /** 四类欠账的中文标签。 */
    const DEBT_KIND_LABELS = Object.freeze({
        promise: '承诺',
        owed: '欠交付',
        'loose-end': '尾巴',
        'temp-file': '临时文件',
    });

    /** 五个自动检查项的中文名（服务端 src/debts.js 的同款副本）。 */
    const DEBT_CHECK_LABELS = Object.freeze({
        'git-dirty': 'git 有未提交改动',
        'git-unpushed': '已提交未 push',
        'version-bumped': '版本变了但没发版记录',
        'temp-leftover': '本会话写过的临时路径仍存在',
        'tool-failed': '最近有失败的工具调用',
        'tool-failed-broken': '这个工具可能坏了',
    });

    /**
     * 规则层**从用户自己的话里抓到的承诺**，它的来源标签（服务端 src/debts.js 的同款副本）。
     *
     * ★ 这一条是机器**从用户自己的话里抓到的承诺**。
     *   混成「机器自动发现」会让人以为这是查出来的客观事实，看不出「这是你自己说过的那句话」。
     * ★ 面板上那句来源标签是**客户端自己算的**（服务端 src/debts.js 的 debtSourceLabel
     *   全仓零调用点），所以这份副本**必须**与服务端那份逐字一致 —— 改一处就要改另一处。
     */
    const DEBT_PROMISE_AUTO_LABEL = '机器从你的话里抓到的承诺';

    /**
     * ★★ task-126：规则层从**助手自己的话**里抓到的承诺，它的来源标签
     *   （服务端 src/debts.js 的同款副本）。
     *
     * ★ 为什么单开一条：用户承诺与助手说的话是**两本**（用户拍板 B）——
     *   助手自己那句 `I'll look at that edge case later` 以前被当成「从你的话里抓到的承诺」，
     *   用户在面板上分不出哪句是自己的、哪句是助手自己说的。
     * ★ 与服务端那份**逐字一致** —— 改一处就要改另一处。
     */
    const DEBT_PROMISE_ASSISTANT_LABEL = '机器从助手的话里抓到的承诺';

    /** 每条欠账的**来源标签**（模型记的 / 面板加的）。 */
    const DEBT_SOURCE_LABELS = Object.freeze({
        model: '我记的',
        panel: '我加的',
    });

    /**
     * ★★ task-132：队列条目（面板「未完结事项」里**「你说的待定」**那些）的**来源标签**。
     *
     * ★ 为什么要补这一份：队列行以前**压根没有** sourceLabel 字段，而渲染处的判断是
     *   `one.sourceLabel === ''` —— `undefined === ''` 是 **false** ⇒ **照样渲染**
     *   ⇒ 每条队列行下面多出一个 `children: [null]` 的**空 span**：
     *   用户在面板上**一个字都看不见**（用户拍板：「那几行要能看见来源标签」）。
     *
     * ★ **只在这里算**（**视图层**字段）—— 账本条目**一个字都不动**（不许新增账本键）。
     *
     * ★ 口径（跟欠账那一本对齐，别混用）：
     *   - `auto` / `capture` —— 系统兜底记下的（模型没处理那句话 / 捕获提醒没被裁决）：
     *     队列里留着**用户原话** ⇒ 这条待定是**机器从你的话里**抓到的。
     *   - `model` / `panel` —— 直接复用 {@link DEBT_SOURCE_LABELS}（同一套口径，不另起一份）。
     *   - 路由标签（`detail_tweak` / `unclear` / `low_conf` / `unmatched` / `new_milestone`，
     *     见 src/goal-card.js 的 CARD_ROUTE_KINDS）—— **模型**把这句话路由成了待定。
     *   - 认不出的来源 ⇒ **空字符串** ⇒ 面板上**不画**那个节点（不许画空标签）。
     */
    const QUEUE_SOURCE_LABELS = Object.freeze({
        auto: '机器从你的话里抓到的待定',
        capture: '机器从你的话里抓到的待定',
        model: DEBT_SOURCE_LABELS.model,
        panel: DEBT_SOURCE_LABELS.panel,
        detail_tweak: '模型路由记下的待定',
        unclear: '模型路由记下的待定',
        low_conf: '模型路由记下的待定',
        unmatched: '模型路由记下的待定',
        new_milestone: '模型路由记下的待定',
    });

    /**
     * 一条队列条目的**来源标签**。
     *
     * ★ 没有来源（或来源认不出）⇒ **undefined**（**不是空串**）：
     *   「压根没有这个标签」与「标签是空的」是两件事 —— 渲染处要能分辨，
     *   判据是「**有非空文字才渲染**」，不是「字段在不在」。
     *   （正因为队列行以前**压根没有**这个字段，渲染处才用 `=== ''` 去判 ——
     *     `undefined === ''` 是 false ⇒ 照样渲染出一个 `children: [null]` 的**空 span**。）
     *
     * @param {any} source 队列条目的 `source`（路由标签 / 触发来源）。
     * @returns {string|undefined} 来源标签；没有 ⇒ undefined。
     */
    function queueSourceLabel(source) {
        const key = safeText(source);
        if (key === '') return undefined;
        return QUEUE_SOURCE_LABELS[key] ?? undefined;
    }

    // ── 异常提醒（服务端 src/debts.js 的同款副本） ─────────────────────────────
    //
    // ★ 「工具可能坏了」这类记录**不是欠账**，是**异常提醒**（用户原话：
    //   「这种就是纯提醒，不用处理，用户看了想处理的话自行去处理就好了」）。
    //   它与服务端 src/debts.js 的 ANOMALY_KIND / isAnomalyDebt / splitDebts 同款 ——
    //   **服务端那边是唯一真相**，这边是显示用的副本。
    //   ★ 为什么不能直接 import：客户端产物是**单文件普通脚本**（构建段会把
    //   import 全部剥掉，带 import 直接构建失败）—— 与 DEBT_KINDS 同一个套路。
    //   ★ 改一处就要改另一处。

    /** 异常提醒的**类型值**（与四类欠账并列，但不是欠账）。 */
    const ANOMALY_KIND = 'anomaly';

    /** 异常提醒的默认 check id（模型自己记的提醒用它）。 */
    const ANOMALY_CHECK_ID = 'tool-anomaly';

    /** 自动检查项产出的「这个工具可能坏了」那条的 check id（**沿用老 id**）。 */
    const TOOL_ANOMALY_CHECK_ID = 'tool-failed-broken';

    /**
     * 这条记录是不是**异常提醒**（不是欠账）。
     *
     * 判据三条（任一命中即是，与服务端 src/debts.js 的 isAnomalyDebt 同款）：
     *   ① 类型就是 `anomaly`；
     *   ② `check` 是提醒 id（`tool-anomaly` / `tool-failed-broken`）；
     *   ③ **历史口径**：内容带「可能坏了」且类型是欠账类型（loose-end）或空。
     *
     * @param {any} debt 欠账 / 提醒记录。
     * @returns {boolean}
     */
    function isAnomalyDebt(debt) {
        if (!debt || typeof debt !== 'object') return false;
        const type = String(debt.type ?? '').trim();
        if (type === ANOMALY_KIND) return true;
        const check = String(debt.check ?? '').trim();
        if (check === TOOL_ANOMALY_CHECK_ID || check === ANOMALY_CHECK_ID) return true;
        // ★ 2026-11-28：文本重复被拦下的那条。**必须与服务端 src/debts.js 的
        //   TEXT_REPEAT_ANOMALY_CHECK_ID 同步**（本文件自己写着「改一处就要改另一处」）。
        //   当前运行时前端拿到的是归约后的 type='anomaly'，走上面第一条就命中；
        //   这里补登记是为了「前端将来直接读原始账本条目」时不会漏判。
        if (check === 'text-repeat-interrupted') return true;
        const content = String(debt.content ?? '');
        return content.includes('可能坏了') && (type === '' || type === 'loose-end');
    }

    /**
     * 把清单分成两组：真欠账 + 异常提醒（面板第 2 列分组显示用）。
     *
     * ★ 已完结的（status === 'done'）两组都不进。
     *
     * @param {any[]} debts 归约后的清单（含欠账 + 异常提醒）。
     * @returns {{debts: any[], anomalies: any[]}}
     */
    function splitDebts(debts) {
        const list = Array.isArray(debts) ? debts : [];
        const owed = [];
        const anomalies = [];
        for (const debt of list) {
            if (!isPlainObject(debt)) continue;
            if (debt.status === 'done') continue;
            if (isAnomalyDebt(debt)) anomalies.push(debt);
            else owed.push(debt);
        }
        return { debts: owed, anomalies };
    }

    /**
     * 「未完结事项」这一列的**欠账条数** —— 「还有 N 条没清」的那个 N。
     *
     * ★ **异常提醒不计入**（用户原话：「这种就是纯提醒，不用处理」）：
     *   那是提醒，不是欠账 —— 混进去会让人以为欠得更多。
     * ★ 口径与面板渲染的欠账组**完全一致**（同一套过滤，见 {@link formatDebtRows}）。
     *
     * @param {any[]} debts 归约后的清单（含欠账 + 异常提醒）。
     * @returns {number}
     */
    function countPendingDebts(debts) {
        const split = splitDebts(debts);
        let count = 0;
        for (const debt of split.debts) {
            const id = safeText(debt.id);
            const type = safeText(debt.type);
            if (id === '' || !DEBT_KINDS.includes(type)) continue;
            count += 1;
        }
        return count;
    }

    /**
     * 异常提醒的**一行摘要**（面板分组显示用；**不走** formatDebtRows ——
     * 那套是四类欠账的行，异常提醒的类型不在那四类里）。
     *
     * @param {any[]} debts 异常提醒清单（会自己筛掉不是异常提醒的）。
     * @param {number} [now] 当前时刻。
     * @returns {{id: string, at: number, age: number, ageText: string, content: string, check: string}[]}
     */
    function formatAnomalyRows(debts, now = Date.now()) {
        const list = Array.isArray(debts) ? debts : [];
        const current = Number.isFinite(Number(now)) ? Number(now) : Date.now();
        const rows = [];
        for (const debt of list) {
            if (!isPlainObject(debt)) continue;
            if (!isAnomalyDebt(debt)) continue;
            const id = safeText(debt.id);
            if (id === '') continue;
            if (debt.status === 'done') continue;
            const at = Number(debt.at) || 0;
            const age = at > 0 ? Math.max(0, current - at) : 0;
            rows.push({
                id,
                at,
                age,
                ageText: formatDebtAge(age),
                content: safeText(debt.content),
                check: safeText(debt.check),
            });
        }
        // ★ 最新的在上面（与欠账组一个方向）。
        rows.sort((left, right) => (right.at - left.at));
        return rows;
    }

    /**
     * 欠账路由的路径（相对路径，与服务端 src/state-route.js 一致）。
     *
     * ★ GET → 读所有会话的欠账（左侧栏那页）；POST → 勾掉一条 / 新增一条。
     */
    const DEBTS_ROUTE_PATH = 'api/dsh-goal-contract/debts';

    // ── 强制打断的常驻告警条（task-18） ─────────────────────────────────────────
    //
    // ★ 用户拍板（2026-12-02，原话）：「用方案B」= **常驻红色状态条，不自动消失，
    //   点「知道了」才关**；「强制打断不能跟轮次控制一样用注入来提示，注入我一般看不到」。
    // ★ 三种强制打断的 check id（服务端 src/debts.js 写进账本的那三条）：
    //   'text-repeat-interrupted'（文本重复）/ 'tool-fail-interrupted'（工具连续失败）/
    //   'loop-interrupted'（原地打转）。
    // ★ 这份实现是**前端副本**：客户端产物是**单文件普通脚本**（构建段会把 import 全剥掉，
    //   带 import 直接构建失败）—— 与 DEBT_KINDS 同一个套路。**改一处就要改另一处**。

    /** 三种「强制打断」的 check id（与 src/debts.js 的三个常量同值）。 */
    const INTERRUPT_CHECK_IDS = Object.freeze([
        'text-repeat-interrupted',
        'tool-fail-interrupted',
        'loop-interrupted',
        // ★★ task-176：空转拦截（空转哨兵）的打断记录 —— 服务端那张单约定用这个 check id。
        //   ★ 加进来**只是让红条认得它**（检测器照旧在服务端跑，客户端一个字都不改判定）。
        'idle-interrupted',
    ]);

    /**
     * 三种强制打断的**标题**（前端硬编码，不依赖服务端的 AUTO_CHECK_LABELS）。
     *
     * ★ 正文**直接用服务端写好的 `content`**（服务端已按用户拍板的文案写好，
     *   前端不重写一遍 —— 两边各写一份文案必然漂）。
     */
    const INTERRUPT_TITLES = Object.freeze({
        'text-repeat-interrupted': '⚠️ 已强制打断：输出连续重复',
        'tool-fail-interrupted': '⚠️ 已强制打断：同一个工具连续失败',
        'loop-interrupted': '⚠️ 已强制打断：原地打转',
        // ★★ task-176：空转拦截的打断记录（与服务端那条单的 check id 一一对应）。
        'idle-interrupted': '⚠️ 已强制打断：连续空转没有进展',
    });

    /**
     * 「知道了」记在 localStorage 的 key（存的是 **id 数组**）。
     *
     * ★ 只记 id，**不按 check 类型永久屏蔽** —— 否则以后再被拦就不提示了。
     */
    const INTERRUPT_DISMISSED_KEY = 'dsh-goal-contract.interrupt-dismissed';

    /**
     * 「知道了」**没记住**时显示的那句话（task-6）。
     *
     * ★ 写 localStorage 失败（无痕模式 / 存储被禁）时，**红条不许装作关掉了**：
     *   这句话告诉用户「这次没存上，下次可能还会出现」——不许静默吞掉失败。
     */
    const INTERRUPT_DISMISS_FAILED_TEXT = '这条没记住（浏览器没存上），下次可能还会出现';

    /**
     * 红条正文里那句「还有 N 条同类提醒，点一次一起关掉」。
     *
     * ★ 存在的意义：让用户知道**点一次就全关**，而不是「我明明点了怎么还在」。
     *
     * @param {number} count 除眼前这条之外、还没处理的提醒条数。
     * @returns {string} N>0 时是那句话；N<=0 时是空串（不显示）。
     */
    function interruptBatchHintText(count) {
        const n = Number(count);
        if (!Number.isFinite(n) || n <= 0) return '';
        return `还有 ${Math.floor(n)} 条同类提醒，点一次一起关掉`;
    }

    /**
     * 两条打断记录哪条**更新**（先比 `at`，`at` 相同再比 `id`）。
     *
     * @param {any} candidate 候选那条。
     * @param {any} current 手里那条。
     * @returns {boolean} 候选更新返回 true。
     */
    function isNewerInterrupt(candidate, current) {
        const candidateAt = Number(candidate?.at);
        const currentAt = Number(current?.at);
        const a = Number.isFinite(candidateAt) ? candidateAt : 0;
        const b = Number.isFinite(currentAt) ? currentAt : 0;
        if (a !== b) return a > b;
        return safeText(candidate?.id) > safeText(current?.id);
    }

    /**
     * 从清单里挑出**要显示的那条强制打断**（**纯函数**，验收直接调它测）。
     *
     * 口径（四条，逐条钉死）：
     *   ① 只看 `check` 是三种强制打断之一、且 `status !== 'done'` 的记录；
     *   ② **同一种 check 只留最新一条**（按 `at` 取最新；`at` 相同按 `id` 取大）；
     *   ③ 过滤掉 `dismissedIds` 里已经点掉「知道了」的 id；
     *   ④ 三种里再取**最新**的那一条返回（没有就返回 null）。
     *
     * ★ ② 与 ③ 的**先后顺序**是钉死的：先按 check 各留一条**最新**的，再把被点掉的
     *   那条**整条去掉**（不是"去掉之后再看这条 check 的上一条"）——
     *   否则用户点了「知道了」、同一种 check 的**上一条**又冒出来（用户看到的是
     *   "我明明点了知道了，怎么还在"）。实测：2 条同 check、点掉较新的那条 ⇒ 返回 null。
     *
     * ★ **不许抛错**：畸形输入（null / 非数组 / 元素是怪东西）一律返回 null。
     *
     * @param {any[]} debts 欠账 / 异常提醒清单（元素形如 `{id, check, content, at, status}`）。
     * @param {any[]} [dismissedIds] 已经点掉「知道了」的 id 列表。
     * @returns {{id: string, check: string, content: string, at: number} | null}
     */
    function pickInterruptBanner(debts, dismissedIds) {
        try {
            const dismissed = dismissedIdSet(dismissedIds);
            let best = null;
            for (const record of latestInterruptByCheck(debts).values()) {
                // ★ 被点掉「知道了」的那条**整条去掉**（这一步在"同 check 只留最新"之后 ——
                //   否则点掉最新的，同一种 check 的上一条又会冒出来）。
                if (dismissed.has(safeText(record.id).trim())) continue;
                if (!best || isNewerInterrupt(record, best)) best = record;
            }
            if (!best) return null;
            return {
                id: safeText(best.id).trim(),
                check: safeText(best.check).trim(),
                content: safeText(best.content),
                at: Number(best.at) || 0,
            };
        } catch {
         // degrade: 畸形输入不许把整条状态条炸掉 —— 没有就当没有。
            // 畸形输入不许把整条状态条炸掉 —— 没有就当没有。
            return null;
        }
    }

    /**
     * 按 check 分组，每种 check 只留**最新**一条（**内部共用**，纯函数）。
     *
     * ★ 口径与 `pickInterruptBanner` 里那段**逐字一致**（抽出来是为了让
     *   「红条显示哪一条」与「「知道了」一次关掉哪一批」**永远用同一套分组**，
     *   不会各写一遍然后漂掉）。
     *
     * @param {any[]} records 打断记录清单。
     * @returns {Map<string, any>} check → 那条最新的记录。
     */
    function latestInterruptByCheck(records) {
        /** @type {Map<string, any>} */
        const latestByCheck = new Map();
        const list = Array.isArray(records) ? records : [];
        for (const record of list) {
            if (!isPlainObject(record)) continue;
            const check = safeText(record.check).trim();
            if (!INTERRUPT_CHECK_IDS.includes(check)) continue;
            if (safeText(record.status).trim() === 'done') continue;
            const id = safeText(record.id).trim();
            if (id === '') continue;
            const current = latestByCheck.get(check);
            if (!current || isNewerInterrupt(record, current)) latestByCheck.set(check, record);
        }
        return latestByCheck;
    }

    /**
     * 把「已经点掉「知道了」的那些 id」变成一个查得到的集合（**内部共用**，纯函数）。
     *
     * @param {any[]} [dismissedIds] 已经点掉「知道了」的 id 列表。
     * @returns {Set<string>}
     */
    function dismissedIdSet(dismissedIds) {
        const dismissed = new Set();
        const rawDismissed = Array.isArray(dismissedIds) ? dismissedIds : [];
        for (const one of rawDismissed) {
            const id = safeText(one).trim();
            if (id !== '') dismissed.add(id);
        }
        return dismissed;
    }

    /**
     * 当前这一批**还没处理**的强制打断（**纯函数**，验收直接调它测）。
     *
     * ★ 用户口径（task-6）：点一次「知道了」＝ **把当前这一批未处理的打断一次清掉**。
     *   以前只记**眼前这一条** ⇒ 点掉它，队列里下一条立刻顶上（用户体感「点了又弹」）。
     *
     * ★ 口径与 `pickInterruptBanner` **完全一致**（同一套分组 + 同一套过滤），只是：
     *   红条**只显示一条**（`pickInterruptBanner`），「知道了」**一次关掉整批**（这里）。
     * ⇒ 这批 id 全部写进 dismissed 之后，`pickInterruptBanner` 必定返回 null。
     *
     * @param {any[]} debts 欠账 / 异常提醒清单。
     * @param {any[]} [dismissedIds] 已经点掉「知道了」的 id 列表。
     * @returns {any[]} 还没处理的那几条（每种 check 至多一条；顺序 = 清单里首次出现的顺序）。
     */
    function pickPendingInterrupts(debts, dismissedIds) {
        try {
            const dismissed = dismissedIdSet(dismissedIds);
            const out = [];
            for (const record of latestInterruptByCheck(debts).values()) {
                if (dismissed.has(safeText(record.id).trim())) continue;
                out.push(record);
            }
            return out;
        } catch {
         // degrade: 畸形输入不许把整条状态条炸掉 —— 没有就当没有。
            // 畸形输入不许把整条状态条炸掉 —— 没有就当没有。
            return [];
        }
    }

    /**
     * 从服务端载荷里捞出「可能是强制打断」的记录（**纯函数**）。
     *
     * ★ 两个来源合并（同一件事的两个面）：
     *   ① `payload.debts` —— 归约后的清单（**欠账路由与 state 路由用的是同一个 builder**）；
     *   ② `payload.entries` —— 账本**原始条目**（`kind:'owe'` 的那些）。
     * ★ 为什么要有 ②（2026-12-02 实测读数）：服务端 `buildDebtsPayload` 按 `DEBT_KINDS`
     *   过滤，而打断记录的 `type` 是 `'anomaly'`（**不在**那四类里）⇒ 它**今天不会**
     *   出现在 `debts` 里（实测：2 条进去、0 条出来）；但它**一定**在账本条目里
     *   （`debt.check` + `debt.content` 都在）。服务端把 builder 放行 anomaly 之后，
     *   ① 就够了 —— ② 是**兜底**，让这条状态条在服务端改好之前也能用。
     *
     * @param {any} payload 服务端载荷（state 路由 / 欠账路由的返回体）。
     * @returns {Array<{id: string, check: string, content: string, at: number, status: string}>}
     */
    function collectInterruptRecords(payload) {
        const out = [];
        const seen = new Set();
        const push = (record) => {
            const id = safeText(record?.id).trim();
            if (id === '' || seen.has(id)) return;
            seen.add(id);
            out.push({
                id,
                check: safeText(record?.check).trim(),
                content: safeText(record?.content),
                at: Number(record?.at) || 0,
                status: safeText(record?.status).trim(),
                sessionId: safeText(record?.sessionId).trim(),
            });
        };
        try {
            const source = isPlainObject(payload) ? payload : {};
            const debts = Array.isArray(source.debts) ? source.debts : [];
            for (const one of debts) {
                if (!isPlainObject(one)) continue;
                push(one);
            }
            const entries = Array.isArray(source.entries) ? source.entries : [];
            for (const entry of entries) {
                if (!isPlainObject(entry)) continue;
                if (safeText(entry.kind).trim() !== 'owe') continue;
                const debt = isPlainObject(entry.debt) ? entry.debt : null;
                if (!debt) continue;
                push({
                    id: debt.id,
                    check: debt.check,
                    content: debt.content,
                    at: entry.at,
                    status: debt.status,
                    // ★★★ task-176：归属（会话 id）**不许再写成空串**。
                    //   状态路由的 `entries` 里含**相关会话（子代理）**的条目（各自带自己的 goalId），
                    //   写成空串 ⇒ 「这条属于哪一场」判不出来 ⇒ 子代理的打断会串到用户那条红条上。
                    //   ⇒ 这里如实写条目自己的归属；过滤交给 interruptRecordsForSession。
                    sessionId: safeText(entry.goalId).trim(),
                });
            }
        } catch {
         // degrade: 载荷形状怪不该让状态条炸掉 —— 没有就当没有。
            // 载荷形状怪不该让状态条炸掉 —— 没有就当没有。
        }
        return out;
    }

    /**
     * 只留**当前会话自己**的打断记录（**纯函数**，验收直接调它测）。
     *
     * ★★★ task-176（用户口径：「子代理被打断只通知主代理，不弹前端」）：
     *   状态路由的 `entries` 里**含相关会话（子代理）的条目**（各自带自己的 goalId），
     *   而 `debts` 那条路（跨会话清单）每条也带自己的 `sessionId`。
     *   ⇒ 两条路都**按归属过滤**：归属是空串（老数据、判不出归属）⇒ 照旧显示；
     *     归属是别的会话 ⇒ **丢掉**（那是子代理的打断，不该弹到用户这条红条上）。
     *   ★ 判不出当前会话 id（空串）⇒ **一条都不丢**（不许在读不到身份时把告警吞掉）。
     *
     * @param {any[]} records 打断记录清单（元素形如 `{id, check, content, at, status, sessionId}`）。
     * @param {string} sessionId 当前会话 id。
     * @returns {any[]} 留下来的那些（顺序不变）。
     */
    function interruptRecordsForSession(records, sessionId) {
        const list = Array.isArray(records) ? records : [];
        const wanted = safeText(sessionId).trim();
        if (wanted === '') return [...list];
        const out = [];
        for (const one of list) {
            if (!isPlainObject(one)) continue;
            const owner = safeText(one.sessionId).trim();
            if (owner !== '' && owner !== wanted) continue;
            out.push(one);
        }
        return out;
    }

    // ── 首次引导（浮窗）+ 设置页那几条状态提示（task-176）──────────────────────
    //
    // ★ 判据**全部**来自状态路由的载荷（`payload.onboarding` / `payload.criticUnreviewed`）——
    //   投影那条路**故意不带**这两个键（服务端 src/state-route.js 的注释写明了）。
    // ★ 这一段全是**纯函数 + 一层薄壳**：判定与文案都在纯函数里（好单测），
    //   组件只负责把结果画出来。

    /**
     * 首次引导「已看过」的写入路由（**相对路径**，与服务端 src/state-route.js 一致）。
     *
     * ★ **不带 sessionId** —— 这份状态是**机器级**的（看过一次就永远不再弹）。
     */
    const ONBOARDING_ROUTE_PATH = 'api/dsh-goal-contract/onboarding';

    /** 引导浮窗的标题（用户 2026-12-07 逐字定稿，一个字不许改）。 */
    const ONBOARDING_TITLE = '抽取模型现在用的是你的主模型';
    /** 引导浮窗的正文（一段；用户 2026-12-07 逐字定稿，一个字不许改）。 */
    const ONBOARDING_BODY = '「抽取模型」是插件每轮都要调一次的小模型，负责把你说的话归到目标上。现在它用的是你的主模型 —— 又慢又贵。建议换成一个小模型（比如硅基流动的 Qwen3-8B），又快又准且免费。';
    /**
     * 引导浮窗**唯一**那个按钮的文案（用户 2026-12-07 逐字定稿）。
     *
     * ★ 用户拍板：卡片上**只留一个按钮**（旧的两个已删），而且**不做任何跳转** ——
     *   把「在哪儿、怎么走」用文字写清楚就行。
     *   这个按钮只做两件事：写「已看过」＋收起这张卡。
     */
    const ONBOARDING_ACK_LABEL = '我知道了';

    /**
     * 「怎么改」那三步（用户 2026-12-07 逐字定稿；每一步单独一行，界面名加粗）。
     *
     * ★ `bold` 里放的是**界面名连同它的引号**（「目标追踪」这样）—— 渲染时整段加粗；
     *   句子里其余的字（点会话上方的 / 页签 / 按钮 / …）一个字都不加粗。
     */
    const ONBOARDING_STEPS = Object.freeze([
        Object.freeze({
            text: '点会话上方的「目标契约」页签',
            bold: Object.freeze(['「目标契约」']),
        }),
        Object.freeze({
            text: '点面板右上角的「设置」按钮',
            bold: Object.freeze(['「设置」']),
        }),
        Object.freeze({
            text: '找到第二张卡「抽取模型」，选好服务商和模型后，点那张卡下面的「保存」',
            bold: Object.freeze(['「抽取模型」', '「保存」']),
        }),
    ]);

    /**
     * 把一步拆成「哪些字加粗」的若干段（**纯函数**，好单测）。
     *
     * @param {{text?: string, bold?: string[]}} step ONBOARDING_STEPS 里的一项。
     * @returns {{text: string, bold: boolean}[]}
     */
    function onboardingStepSegments(step) {
        const text = typeof step?.text === 'string' ? step.text : '';
        const bolds = Array.isArray(step?.bold)
            ? step.bold.filter((one) => typeof one === 'string' && one !== '')
            : [];
        const out = [];
        let rest = text;
        let guard = 0;
        while (rest !== '' && guard < 64) {
            guard += 1;
            let bestIndex = -1;
            let best = '';
            for (const one of bolds) {
                const at = rest.indexOf(one);
                if (at >= 0 && (bestIndex < 0 || at < bestIndex)) {
                    bestIndex = at;
                    best = one;
                }
            }
            if (bestIndex < 0) {
                out.push({ text: rest, bold: false });
                break;
            }
            if (bestIndex > 0) out.push({ text: rest.slice(0, bestIndex), bold: false });
            out.push({ text: best, bold: true });
            rest = rest.slice(bestIndex + best.length);
        }
        return out;
    }

    /**
     * 「写已看过」的请求（**不带 sessionId**）。
     *
     * @returns {{method: string, headers: Record<string, string>, body: string}}
     */
    function buildOnboardingSeenRequestInit() {
        return {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
        };
    }

    /**
     * 服务端说「该不该弹引导」吗（**纯函数**）。
     *
     * @param {any} onboarding 状态路由载荷里的 `onboarding` 键。
     * @returns {boolean}
     */
    function shouldShowOnboarding(onboarding) {
        return isPlainObject(onboarding) && onboarding.shouldShow === true;
    }

    /**
     * 本次运行里「已经看过」的标记（模块级，和 `pendingDrawerOpen` 同一个套路）。
     *
     * ★ 为什么要有它：服务端那份 `onboarding.json` 是**落盘**的（看过就永远不弹），
     *   但用户刚点完按钮、服务端还没写成功的那一小会儿里，重新取数会又弹一次 ⇒
     *   本地先记一笔，直接不再弹（**宁可少弹一次，也不许反复骚扰用户**）。
     */
    let onboardingSeenLocally = false;

    /**
     * 本次运行里是不是已经看过引导（**纯函数**）。
     * @returns {boolean}
     */
    function isOnboardingSeenLocally() {
        return onboardingSeenLocally === true;
    }

    /**
     * 记一笔「用户已经看过引导」（点任一按钮都调它）。
     */
    function markOnboardingSeenLocally() {
        onboardingSeenLocally = true;
    }

    /**
     * 把「这次运行里已经看过」的标记清掉（**给测试用**）。
     */
    function resetOnboardingSeenLocally() {
        onboardingSeenLocally = false;
    }

    /**
     * 引导浮窗**该不该出现**（服务端判据 + 本地「看过」标记）。
     *
     * @param {any} onboarding 状态路由载荷里的 `onboarding` 键。
     * @returns {boolean}
     */
    function shouldShowOnboardingCard(onboarding) {
        if (onboardingSeenLocally) return false;
        return shouldShowOnboarding(onboarding);
    }

    /**
     * 抽取模型**是不是还跟着二审主模型**（= 用户从没单独配过它）。
     *
     * ★ 口径与服务端那道判据一致（服务端 src/index.js 的 `onboardingState` 回调）：
     *   `critic-config.json` 里**没有** `routeExtract` ⇒ 抽取模型没被单独配过。
     * ★ 读不到二审状态（`critic` 不是对象）⇒ **不提示**（不知道就别乱说）。
     *
     * @param {any} critic 状态路由给的**原始** `critic` 载荷。
     * @returns {boolean}
     */
    function routeExtractFollowsCritic(critic) {
        if (!isPlainObject(critic)) return false;
        const route = isPlainObject(critic.routeExtract) ? critic.routeExtract : null;
        if (route === null) return true;
        const provider = typeof route.provider === 'string' ? route.provider.trim() : '';
        return provider === '';
    }

    /**
     * 二审「最近一次为什么没评审」的四个原因 → **人话**。
     *
     * ★ 四个取值与服务端 `normalizeCriticUnreviewedPayload` 完全一致：
     *   `disabled` / `unavailable` / `timeout` / `invalid-output`；审过了就是 null。
     */
    const CRITIC_UNREVIEWED_REASONS = Object.freeze({
        'disabled': '二审是关着的（审法选的是「只用代码核对」）',
        'unavailable': '评审用的模型调不起来（模型不可用）',
        'timeout': '评审超时了（这一轮没等它返回）',
        'invalid-output': '模型返回的不是合法 JSON，没法当评审结果用',
    });

    /**
     * 二审「最近一次没有评审」那句提示（**纯函数**；没有未评审 ⇒ 返回空串）。
     *
     * @param {any} reason 载荷里的 `criticUnreviewed.reason`。
     * @returns {string}
     */
    function formatCriticUnreviewedNote(reason) {
        const key = typeof reason === 'string' ? reason.trim() : '';
        if (key === '') return '';
        const text = CRITIC_UNREVIEWED_REASONS[key];
        if (typeof text !== 'string' || text === '') return '';
        return `最近一次没有评审：${text}`;
    }

    /**
     * 读载荷里的 `criticUnreviewed`（形状不可信 ⇒ 逐个字段检查）。
     *
     * @param {any} payload 状态路由的载荷。
     * @returns {string} 那句提示（没有 ⇒ 空串）。
     */
    function criticUnreviewedNoteOf(payload) {
        const source = isPlainObject(payload) ? payload : null;
        if (source === null) return '';
        const box = isPlainObject(source.criticUnreviewed) ? source.criticUnreviewed : null;
        if (box === null) return '';
        return formatCriticUnreviewedNote(box.reason);
    }

    /**
     * 读载荷里的 `onboarding`（形状不可信 ⇒ 逐个字段检查）。
     *
     * @param {any} payload 状态路由的载荷。
     * @returns {{shouldShow: boolean, seen: boolean, seenAt: number}}
     */
    function onboardingStateOf(payload) {
        const source = isPlainObject(payload) ? payload : null;
        const box = source !== null && isPlainObject(source.onboarding) ? source.onboarding : null;
        if (box === null) return { shouldShow: false, seen: false, seenAt: 0 };
        const seenAt = Number(box.seenAt);
        return {
            shouldShow: box.shouldShow === true,
            seen: box.seen === true,
            seenAt: Number.isFinite(seenAt) && seenAt > 0 ? seenAt : 0,
        };
    }

    /**
     * 读「已经点掉「知道了」的那些 id」（**只记 id**，不按 check 类型屏蔽）。
     *
     * ★ 全程 try/catch：无痕模式 / 隐私模式下 localStorage 会抛（取不到就当没点过）。
     *
     * @returns {string[]}
     */
    function readDismissedInterruptIds() {
        try {
            if (typeof localStorage === 'undefined' || !localStorage) return [];
            const raw = localStorage.getItem(INTERRUPT_DISMISSED_KEY);
            if (typeof raw !== 'string' || raw.trim() === '') return [];
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) return [];
            const out = [];
            for (const one of parsed) {
                const id = safeText(one).trim();
                if (id !== '' && !out.includes(id)) out.push(id);
            }
            return out;
        } catch {
         // degrade: 读不到 ⇒ 这一格退成空数组（降级）
            return [];
        }
    }

    /**
     * 把**一批**打断记成「用户知道了」（**一次**写 localStorage；返回写完之后的那份列表）。
     *
     * ★ 用户口径（task-6）：点一次「知道了」＝ **把当前这一批未处理的打断一次清掉**。
     *   以前只记**眼前这一条** ⇒ 点掉它，队列里下一条立刻顶上（用户体感「点了又弹」）。
     *
     * ★ 写失败**如实反映**：返回的是**真的写进去之后**的那份列表。
     *   调用方拿它跟要写的 id 对账 —— 对不上就说明**没记住**（红条不许装作关掉了）。
     *   （原来那版 catch 之后 `readDismissedInterruptIds()` 重读一遍，值是一样的，
     *     但语义含糊：看不出「到底写没写进去」。现在返回的就是「写进去之后」那份。）
     *
     * @param {any[]} ids 要记的那些 id（空 / 非法值会被跳过）。
     * @returns {string[]} 写完之后的那份列表（写失败就返回**没写进去**的那份）。
     */
    function dismissInterruptIds(ids) {
        const current = readDismissedInterruptIds();
        const targets = [];
        for (const one of Array.isArray(ids) ? ids : []) {
            const id = safeText(one).trim();
            if (id !== '' && !targets.includes(id)) targets.push(id);
        }
        if (targets.length === 0) return current;
        const next = [...current];
        for (const id of targets) {
            if (!next.includes(id)) next.push(id);
        }
        // 全都已经在里面了 ⇒ 不用写（写了也是白写）。
        if (next.length === current.length) return current;
        try {
            if (typeof localStorage === 'undefined' || !localStorage) return current;
            localStorage.setItem(INTERRUPT_DISMISSED_KEY, JSON.stringify(next));
            return next;
        } catch {
         // degrade: 写不进去（无痕模式 / 存储被禁）⇒ 如实返回**没写进去**的那份，
            // 写不进去（无痕模式 / 存储被禁）⇒ 如实返回**没写进去**的那份，
            //   让调用方能告诉用户「这次没记住」（不许装作成功）。
            return current;
        }
    }

    /**
     * 把一条打断记成「用户知道了」（写 localStorage；返回写完之后的那份列表）。
     *
     * ★ 只记 id —— 下次**同一条**不再出现，但**以后**再被拦（同 check、不同 id）照样提示。
     *
     * @param {any} id 那条打断的 id。
     * @returns {string[]} 写完之后的那份列表（写失败就返回原来那份）。
     */
    function dismissInterruptId(id) {
        const target = safeText(id).trim();
        if (target === '') return readDismissedInterruptIds();
        return dismissInterruptIds([target]);
    }

    /** 欠了多久开始**标黄**（24 小时）。 */
    const DEBT_AGE_WARN_MS = 24 * 60 * 60 * 1000;

    /** 欠了多久开始**标红**（72 小时）。 */
    const DEBT_AGE_ERROR_MS = 72 * 60 * 60 * 1000;

    /**
     * 把「欠了多久」说成人话（小时 / 天）。
     *
     * @param {number} ms 毫秒。
     * @returns {string}
     */
    function formatDebtAge(ms) {
        const value = Number(ms);
        if (!Number.isFinite(value) || value <= 0) return '刚刚';
        const minutes = Math.floor(value / 60000);
        if (minutes < 60) return `${Math.max(1, minutes)} 分钟`;
        const hours = Math.floor(minutes / 60);
        if (hours < 24) return `${hours} 小时`;
        const days = Math.floor(hours / 24);
        return `${days} 天`;
    }

    /**
     * 把欠账清单整理成面板能显示的行（**纯函数**，好单测）。
     *
     * ★ 两条口径：
     *   ① **已完结 / 已豁免的不显示**（status === 'done' 的直接跳过 —— 它们各自有分区）；
     *   ② 每行算出「欠了多久」与**严重度**（超 24h → warn 标黄，超 72h → error 标红）。
     *
     * @param {any[]} debts 服务端给的欠账清单。
     * @param {number} [now] 当前时刻。
     * @returns {Array<object>}
     */
    /**
     * ★★ t51：欠账评分（**面板侧**，与 `src/debts.js` 的 `debtScore` 同一套公式）。
     *
     * 为什么要有一份本地实现：`client.js` 是**独立打包**的前端模块（不 import 服务端代码），
     * 所以公式在这里复刻一份；`test/debt-priority.test.mjs` 里有一条**双实现一致性用例**
     * 逐条比两边的分数，改一处忘了另一处会当场变红。
     *
     *   score = base + min(ageDays, 14) * 0.5 + min(hits - 1, 3) * 1.5
     *         + (check ? 2 : 0) + (open 且 evidence 为空 ? 1 : 0)
     */
    const DEBT_PRIORITY_BASE = Object.freeze({
        owed: 5,
        promise: 4,
        'loose-end': 3,
        'temp-file': 2,
    });
    const DEBT_PRIORITY_BASE_FALLBACK = 3;
    const DEBT_PRIORITY_DAY_MS = 24 * 60 * 60 * 1000;

    /**
     * ★★ t51：算一条（已格式化的）欠账的分。
     *
     * @param {object} row `formatDebtRows` 产出的行。
     * @param {number} [now] 当前时间。
     * @param {number} [sameContentCount] 同一内容出现次数（默认 1）。
     * @returns {number} 分数。
     */
    function debtScoreOf(row, now = Date.now(), sameContentCount = 1) {
        const type = safeText(row?.type);
        const base = Number.isFinite(DEBT_PRIORITY_BASE[type]) ? DEBT_PRIORITY_BASE[type] : DEBT_PRIORITY_BASE_FALLBACK;
        const at = Number(row?.at) || 0;
        const current = Number.isFinite(Number(now)) ? Number(now) : Date.now();
        const ageDays = at > 0 && current > at ? (current - at) / DEBT_PRIORITY_DAY_MS : 0;
        const agePart = Math.min(Math.max(ageDays, 0), 14) * 0.5;
        const count = Number(sameContentCount);
        const hits = Math.max(0, (Number.isFinite(count) && count > 0 ? count : 1) - 1);
        const hitsPart = Math.min(hits, 3) * 1.5;
        const checkPart = safeText(row?.check) !== '' ? 2 : 0;
        const barePart = (row?.status ?? 'open') === 'open' && safeText(row?.evidence) === '' ? 1 : 0;
        return base + agePart + hitsPart + checkPart + barePart;
    }

    /**
     * ★★ t51：分 → 档位（**恰好等于阈值进高一档**：10 → P0，5 → P1）。
     *
     * @param {number} score 分数。
     * @returns {'P0'|'P1'|'P2'} 档位。
     */
    function debtPriorityOf(score) {
        const value = Number(score);
        const safe = Number.isFinite(value) ? value : 0;
        if (safe >= 10) return 'P0';
        if (safe >= 5) return 'P1';
        return 'P2';
    }

    /**
     * ★★ t51：把分数格式化成徽章上的小数（一位小数，去掉多余的 `.0`）。
     *
     * @param {number} score 分数。
     * @returns {string} 例：`12.5` / `8`。
     */
    function formatDebtScore(score) {
        const value = Number(score);
        if (!Number.isFinite(value)) return '0';
        const rounded = Math.round(value * 10) / 10;
        return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
    }

    /** ★★ t51：P0 徽章配色（全部用现有 theme token，深浅色都能看）。 */
    const DEBT_PRIORITY_BADGE_STYLE = Object.freeze({
        P0: { color: 'var(--dsw-alias-state-error-primary)' },
        P1: { color: 'var(--dsw-alias-state-warn-primary)' },
        P2: { color: 'var(--dsw-alias-label-tertiary)' },
    });

    /**
     * ★★ t52：写锁区块（谁持有哪把锁 / 谁在排队）。
     *
     * ★ 局限**必须在面板上如实写**：只有 `write` / `edit` 这类带 `file_path` 的工具会被拦；
     *   在 `bash` / `pwsh` 里跑脚本改文件绕得过锁 —— 没有物理强制层，不许假装覆盖了。
     *
     * @param {any} React React（真宿主或测试用的假 React）。
     * @param {{holds?: object[], pending?: object[], note?: string}} props 面板数据。
     * @returns {any} 元素；没有锁也没有排队时返回 null（不占地方）。
     */
    function createDebtLockSection(React, props = {}) {
        const h = React.createElement;
        const holds = Array.isArray(props.holds) ? props.holds : [];
        const pending = Array.isArray(props.pending) ? props.pending : [];
        if (holds.length === 0 && pending.length === 0) return null;
        const note = typeof props.note === 'string' && props.note !== ''
            ? props.note
            : DEBT_LOCK_SHELL_BYPASS_NOTE;
        const rowStyle = {
            display: 'flex',
            flexWrap: 'wrap',
            gap: '6px',
            alignItems: 'baseline',
            fontSize: '12px',
            lineHeight: '18px',
            color: 'var(--dsw-alias-label-secondary)',
        };
        return h('div', {
            'data-role': 'debt-locks',
            style: {
                marginTop: '4px',
                paddingTop: '8px',
                borderTop: '1px solid var(--dsw-alias-border-l1)',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
                minWidth: '0',
            },
        },
            h('div', { 'data-role': 'debt-locks-title', style: { fontSize: '12px', fontWeight: '600', color: 'var(--dsw-alias-label-primary)' } },
                `写锁：${holds.length} 个持有中${pending.length === 0 ? '' : ` · ${pending.length} 个排队`}`),
            ...holds.map((hold) => h('div', {
                key: `h-${hold.key ?? hold.taskId}`,
                'data-role': 'debt-lock-hold',
                'data-task': hold.taskId,
                style: rowStyle,
            },
                h('span', { style: { color: 'var(--dsw-alias-label-primary)' } },
                    `${hold.member || '成员'} · 会话 ${hold.sessionId} · 任务 ${hold.taskId}`),
                h('span', { 'data-role': 'debt-lock-scope' },
                    `锁范围：${Array.isArray(hold.scope) && hold.scope.length > 0 ? hold.scope.join('、') : '（空）'}`))),
            ...pending.map((entry) => h('div', {
                key: `p-${entry.sessionId}-${entry.taskId}-${entry.path}`,
                'data-role': 'debt-lock-pending',
                style: rowStyle,
            }, h('span', null,
                `排队中：${entry.member || '成员'} · 任务 ${entry.taskId} 等 ${entry.path}（持有者任务 ${entry.holderTaskId}）`))),
            h('div', { 'data-role': 'debt-locks-note', style: rowStyle }, note));
    }

    function formatDebtRows(debts, now = Date.now()) {
        const list = Array.isArray(debts) ? debts : [];
        const current = Number.isFinite(Number(now)) ? Number(now) : Date.now();
        const rows = [];
        for (const debt of list) {
            if (!isPlainObject(debt)) continue;
            const id = safeText(debt.id);
            const type = safeText(debt.type);
            if (id === '' || !DEBT_KINDS.includes(type)) continue;
            const status = debt.status === 'done' ? 'done' : (debt.status === 'doing' ? 'doing' : 'open');
            // ★ 已完结 / 已豁免的不显示（它们各自有分区：见 formatClosedDebtRows / formatWaivedDebtRows）。
            if (status === 'done') continue;
            const at = Number(debt.at) || 0;
            const age = at > 0 ? Math.max(0, current - at) : 0;
            const severity = age > DEBT_AGE_ERROR_MS
                ? 'error'
                : (age > DEBT_AGE_WARN_MS ? 'warn' : 'normal');
            const source = safeText(debt.source);
            const check = safeText(debt.check);
            rows.push({
                id,
                type,
                typeLabel: DEBT_KIND_LABELS[type] ?? '欠账',
                content: safeText(debt.content),
                evidence: safeText(debt.evidence),
                dueHint: safeText(debt.dueHint),
                sessionId: safeText(debt.sessionId),
                status,
                at,
                age,
                ageText: formatDebtAge(age),
                severity,
                timeText: formatEntryTime(at),
                source,
                check,
                // ★ 来源标签（这条是「机器自动发现的」还是「我记的 / 我加的」）。
                //   `auto` + **有 check** ⇒ 五项自动检查之一 → 那项检查的中文名；
                //   `auto` + **无 check** + 类型是承诺 ⇒ 规则层从**用户**的话里抓到的承诺
                //     （DEBT_PROMISE_AUTO_LABEL，与服务端 src/debts.js 的 debtSourceLabel 同口径）；
                //   `auto` + **无 check** + 不是承诺 ⇒ 「机器自动发现」（轮次控制类自动项等）。
                // ★★ task-126：`auto-assistant` = 规则层从**助手自己的话**里抓到的承诺
                //   → 单独一本、单独一句标签（用户能一眼分出哪句是自己的、哪句是助手说的）。
                sourceLabel: source === 'auto'
                    ? (check === '' && type === 'promise'
                        ? DEBT_PROMISE_AUTO_LABEL
                        : (DEBT_CHECK_LABELS[check] ?? '机器自动发现'))
                    : (source === 'auto-assistant'
                        ? (check === '' && type === 'promise'
                            ? DEBT_PROMISE_ASSISTANT_LABEL
                            : (DEBT_CHECK_LABELS[check] ?? '机器自动发现'))
                        : (DEBT_SOURCE_LABELS[source] ?? '')),
            });
        }
        // ★★ t51：算出分数与档位，并**只在这里按轻重排序**（已完结 / 已豁免 走别的函数，不受影响）。
        //   同分时 `at` 更新的排前面。
        for (const row of rows) {
            row.score = debtScoreOf(row, current);
            row.priority = debtPriorityOf(row.score);
        }
        rows.sort((left, right) => (right.score - left.score)
            || ((Number(right.at) || 0) - (Number(left.at) || 0)));
        return rows;
    }

    /**
     * 「定位」路由（**只读**）：给某条欠账找当时的上下文。
     *
     * ★ 服务端做两阶段检索（硬过滤 + 加权排序，**确定性、零模型调用**），
     *   面板只负责把候选显示出来 —— **不展示锚点的内部字段**（用户只看按钮与结果）。
     */
    const LOCATE_ROUTE_PATH = '/api/dsh-goal-contract/locate';

    /**
     * 客户端上下文（**只在点击时**用它惰性取服务）。
     *
     * ★ 为什么**不**把 uiWorkspace 写进 inject：Cordis 的 inject 是**硬依赖声明** ——
     *   声明了却拿不到，插件不会 activate（页签直接消失，用户看不到面板）。
     *   官方 dsh-context 也是**按需读**的：`try { ctx.get('uiWorkspace')… } catch {}`。
     */
    /**
     * 「找不到当时的原文」时**唯一**能说的那句话。
     *
     * ★ **界面不许说一句自己做不到的话**：说了「下面是原文」就必须真的有原文；
     *   没有就直说没有（并告诉用户去哪儿看证据）。
     */
    const NO_ORIGIN_MESSAGE = '这条欠账没有留下检索线索，找不到当时的原文 —— 你可以在「未完结事项」里看它的证据那一行';

    /**
     * 把时间戳写成「第 N 轮 · 2026-11-06 07:23」里的那一段（给不出就返回空串）。
     *
     * @param {unknown} value 毫秒时间戳。
     * @returns {string}
     */
    function formatMomentText(value) {
        const ts = Number(value);
        if (!Number.isFinite(ts) || ts <= 0) return '';
        const date = new Date(ts);
        if (Number.isNaN(date.getTime())) return '';
        const pad = (n) => String(n).padStart(2, '0');
        return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
            + `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    /**
     * 把任意形状的 acceptance 摊平成「验收条目 + 其下里程碑」两层（**读侧口径**）。
     *
     * ★ 为什么客户端要自己摊平一份：服务端给的契约可能是**旧账本**（`string[]`），
     *   也可能是**新契约**（`{title, milestones}` 对象数组）—— 两种都得读得出来。
     *   ★ 口径与服务端 rules.js 的同名函数**逐字一致**（客户端不能 import 服务端模块：
     *     产物是浏览器里的普通脚本，不许有模块语法）。
     *
     * @param {any} acceptance 契约里的 acceptance（两种形状都吃）。
     * @returns {Array<{title: string, milestones: Array<{id: string, title: string, evidence: string, done: boolean, doneAt: number}>}>}
     */
    function acceptanceItems(acceptance) {
        if (!Array.isArray(acceptance)) return [];
        return acceptance.map((raw) => {
            if (typeof raw === 'string') return { title: raw, milestones: [] };
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
                return { title: String(raw ?? ''), milestones: [] };
            }
            const title = typeof raw.title === 'string' ? raw.title : '';
            const list = Array.isArray(raw.milestones) ? raw.milestones : [];
            const milestones = list.map((one, index) => {
                const id = typeof one?.id === 'string' && one.id.trim() !== ''
                    ? one.id.trim()
                    : `m${index + 1}`;
                return {
                    id,
                    title: typeof one?.title === 'string' && one.title.trim() !== '' ? one.title.trim() : id,
                    evidence: typeof one?.evidence === 'string' ? one.evidence : '',
                    done: one?.done === true,
                    doneAt: Number.isFinite(Number(one?.doneAt)) ? Number(one.doneAt) : 0,
                };
            });
            return { title, milestones };
        });
    }
    /**
     * 自动子项 id 的前缀（**纯文字验收条目**才有）。
     *
     * @type {string}
     */
    const AUTO_ACCEPTANCE_ITEM_ID_PREFIX = 'auto-';

    /**
     * 按标题派生一个**稳定、可复算**的自动子项 id。
     *
     * ★ 为什么按标题派生（而不是按序号）：
     *   序号会随修订漂移（中间插一条，后面全位移）；标题是这条验收的**身份**。
     *   同标题两次解析必得同一个 id（可复算）；标题真变了 id 就跟着变
     *   （与 P0-3a「文本真变了就不许继承旧 ✅」同一条口径）。
     *
     * ★ 零依赖、纯 JS（浏览器那份副本逐字照抄它 → 不许用 node:crypto）。
     *
     * @param {string} title 验收条目的标题。
     * @returns {string} 形如 auto-<16 位十六进制> 的 id。
     */
    function deriveAcceptanceItemId(title) {
        const text = typeof title === 'string' ? title : '';
        // FNV-1a（32 位，两个不同种子）→ 16 位十六进制：够短、够稳、零依赖。
        const fnv = (seed) => {
            let hash = seed >>> 0;
            for (let index = 0; index < text.length; index += 1) {
                hash ^= text.charCodeAt(index);
                hash = Math.imul(hash, 0x01000193) >>> 0;
            }
            return hash.toString(16).padStart(8, '0');
        };
        return AUTO_ACCEPTANCE_ITEM_ID_PREFIX + fnv(0x811c9dc5) + fnv(0x9dc5811c);
    }

    /**
     * 一条验收条目的「自动子项」（**只给没有自己里程碑的条目**）。
     *
     * ★ 有自己里程碑的条目**一律不给** —— 老形状（{title, milestones}）的行为
     *   必须一字不变（那是 t83 以来一整串用例钉着的口径）。
     *
     * @param {{title?: string, milestones?: any[]}} item 验收条目。
     * @returns {{id: string, title: string}|null} 自动子项；该条目有自己的里程碑时返回 null。
     */
    function autoAcceptanceItemOf(item) {
        const title = typeof item?.title === 'string' ? item.title : '';
        if (title === '') return null;
        const list = Array.isArray(item?.milestones) ? item.milestones : [];
        if (list.length > 0) return null;
        return { id: deriveAcceptanceItemId(title), title };
    }


    /**
     * 归约「验收条件」的勾选态（**append-only**：最后一条 `accept` 记录说了算）。
     *
     * ★ 客户端自己归约一遍：账本条目本来就在状态里，不必等服务端再算一次。
     *
     * ★ 2026-11-09 修 P0-3a（与 ledger.js 同一处修复，两端必须一致）：
     *   原来只按 index 匹配 → amend 换掉文本后，旧 ✅ 会按序号长到新条目上。
     *   现在必须 `accept.text` 与当前验收条件逐字一致才算；空 text 也**不认**。
     *
     * ★★ t83：验收是「条目 + 里程碑」两层 —— 这里额外归约**里程碑级**的勾选态
     *   （里程碑的**身份是 id**：序号会随插入位移，标题会被改写）。
     *
     * ★★ t3（2026-11-11 真机修）：契约里写的 `milestones[].done` 现在**真的生效** ——
     *   它是**声明的初始状态**（以前没人读 → 能写、写了无效、还不提示），
     *   账本里的 accept 记录**覆盖**它（包括 checked:false 的撤销）。
     *   ★ 因此这里**所有契约条目都初始化**（不只「有 accept 记录的」那些）：
     *     没勾过的条目也得有里程碑状态，契约里写的 done 才落得到面板上。
     *   ★ 口径与服务端 reduceAcceptanceState **逐条一致**（同一个数字）。
     *
     * ★★★ t19（F-P）：accept 记录按**验收条文本**匹配（**文本即身份**）——
     *   与服务端 ledger.js 的 reduceAcceptanceChecks **同一套规则**。
     *   ★ 以前客户端按**位置**匹配（current[index] === accept.text）→ amend 在中间插入一条后，
     *     后面所有条目位置全错位 → 勾选被挤掉，**两端算出的 done 数对不上**。
     *
     * @param {any[]} entries 账本条目（时间正序）。
     * @param {any} [acceptance] 当前契约的验收条件（旧式字符串数组 / 两层对象数组都吃）。
     * @returns {Map<number, {checked: boolean, text: string, milestones: Array<{id: string, title: string, checked: boolean, evidence: string}>}>}
     */
    function reduceAcceptanceChecks(entries, acceptance = null) {
        const items = acceptanceItems(acceptance);
        const current = acceptance === null ? null : items.map((item) => item.title);
        const result = new Map();
        // ★★ t3：**所有契约条目都初始化**（不只「有 accept 记录的那些」）。
        //   为什么必须：契约里写的 `milestones[].done` 是**声明的初始状态** ——
        //   而「从没勾过的条目」原本连一条里程碑记录都不在 map 里，
        //   面板上那些里程碑永远显示未勾，写在契约里的 done 完全不显示
        //   （能写、写了无效、还不提示 —— 真机踩过的坑）。
        if (current !== null) {
            for (let index = 0; index < current.length; index += 1) {
                result.set(index, { checked: false, text: current[index] });
            }
        }
        // ★★★ t19（F-P）：**文本即身份** —— 与服务端 ledger.js 的 reduceAcceptanceChecks
        //   **同一套匹配规则**（两端必须逐字对齐，否则同一份数据算出两个 done 数）。
        //   ① 文本 → 「当前契约里还没被占用的出现序号」队列（重复文本按出现顺序一一对应）；
        //   ② accept 记录按**文本**取队列里的下一个位置（序号只用来消歧同文本多次出现）；
        //   ③ 队列空了（同文本记录比契约里的出现次数还多）→ 落到该文本**上一次命中的位置**
        //      （这样「先勾后取消」仍成立：最后一条说了算，而不是把取消记录丢掉）；
        //   ④ 文本在当前契约里根本不存在 → 丢弃（旧 ✅ 绝不跟到新文本上）。
        //   ★ 为什么以前按**位置**匹配是错的：accept 记录里的 index 是**标的那一版契约里的位置**，
        //     amend 在中间插入一条后，后面所有条目的位置都移位了 → 勾选全被挤掉，
        //     面板（客户端）与服务端算出的 done 数对不上。
        const slots = new Map();
        const lastSlot = new Map();
        if (current !== null) {
            for (let index = 0; index < current.length; index += 1) {
                const text = current[index];
                if (text === '') continue;
                const queue = slots.get(text);
                if (queue) queue.push(index);
                else slots.set(text, [index]);
            }
        }
        // ★ 里程碑级勾选态：条目序号 → 里程碑 id → 状态。
        const milestoneChecks = new Map();
        for (const entry of Array.isArray(entries) ? entries : []) {
            if (!entry || typeof entry !== 'object') continue;
            if (entry.kind !== 'accept') continue;
            const info = entry.accept;
            if (!info || typeof info !== 'object') continue;
            const text = typeof info.text === 'string' ? info.text : '';
            let index;
            if (current === null) {
                // 老调用方（没给当前契约）：保持旧行为，只按 index 落，不做文本校验。
                index = Number(info.index);
                if (!Number.isFinite(index) || index < 0) continue;
            } else {
                if (text === '') continue;
                const queue = slots.get(text);
                if (Array.isArray(queue) && queue.length > 0) {
                    index = queue.shift();
                    lastSlot.set(text, index);
                } else if (lastSlot.has(text)) {
                    index = lastSlot.get(text);
                } else {
                    // 文本在当前契约里根本不存在 → 丢弃（旧 ✅ 不跟到新文本上）。
                    continue;
                }
            }
            // ★★ t83：里程碑级记录（带 milestone id）**不点亮整条验收**。
            const milestoneId = String(info.milestone ?? '').trim();
            if (milestoneId === '') {
                result.set(index, { checked: info.checked === true, text });
                continue;
            }
            if (!result.has(index)) result.set(index, { checked: false, text });
            if (current === null) continue;
            const hit = (items[index]?.milestones ?? []).find((one) => one.id === milestoneId);
            if (!hit) continue;
            const bucket = milestoneChecks.get(index) ?? new Map();
            bucket.set(milestoneId, {
                checked: info.checked === true,
                evidence: typeof info.evidence === 'string' ? info.evidence : '',
            });
            milestoneChecks.set(index, bucket);
        }
        // 里程碑状态挂回每个条目（**条目勾上了 → 它的里程碑全算完成**）。
        for (const [index, value] of result) {
            const own = milestoneChecks.get(index);
            value.milestones = (items[index]?.milestones ?? []).map((one) => {
                const found = own?.get(one.id);
                return {
                    id: one.id,
                    title: one.title,
                    // ★★ t3：契约里写的 `milestones[].done` 是**声明的初始状态**
                    //   （以前没人读它 → 写了完全无效）。这里当「初始勾上」用；
                    //   **有 accept 记录时以记录为准** —— 包括 checked:false 的撤销，
                    //   不能被契约里的初始值盖回去。
                    checked: value.checked === true
                        || (found ? found.checked === true : one.done === true),
                    evidence: found?.evidence ?? '',
                };
            });
        }
        return result;
    }

    /**
     * 验收两层的完成度视图（**勾选态与所有计数数字的唯一真相源**）。
     *
     * ★★★ 为什么要有它（2026-11-26 用户报障：「我看里面我数起来只有 6 个，
     *   但是下面的数字又有 7 个，不管你是不是漏加里程碑了」）：
     *   修之前**同一件事有三套算法**，各算各的：
     *   ① 面板上的**树**（那些勾）：`reduceAcceptanceChecks` 的结果 —— 完成态来自
     *      **账本里的 accept 事件**（append-only，只追加、不会被重置）；
     *   ② 面板树底下的**「已完成 N/M」**：分子来自 ①，分母来自**契约快照**的标题条数；
     *   ③ 输入框上方那条的**「N/M 项 · K/L 点」**：在 dock 组件里**又抄了一遍** ①② 的算术；
     *   而 ③ 读的是**它自己那份 state**（每 2.5 秒轮询一次 → 活数据），
     *   ① ② 读的是**面板自己那份 state**（只在挂载时取一次 → 契约一改树就停在旧版）。
     *   ⇒ **契约一改（加一条验收），上面那棵树说 6、下面那个数说 7。**
     *   现在**只剩这一套算法**：树上的每一个勾、树底下的计数、dock 的双读数，
     *   全部由本函数算出来 —— 同一份数据、同一套判定。
     *
     * ★ **完成态的唯一真相 = 账本里的 accept 事件**（append-only，只追加、不会被重置）：
     *   契约快照里的 `milestones[].done` 只是**声明的初始状态** —— `goal_amend` 换整份
     *   acceptance 数组时它会被冲掉（真机实测：账本 `session-04f194ae-…` 里 amend rev=5
     *   之后快照只剩 2/19，而账本事件归约出来是 14/19 —— 差 10 个）。
     *   所以：**有 accept 事件以事件为准；没有事件才回落到快照的 done**（兜底：
     *   历史账本里可能有从没落过事件的声明态）。
     *
     * @param {any} contract 契约（取它的 acceptance；两种形状都吃）。
     * @param {any[]} entries 账本条目（时间正序）。
     * @returns {{rows: Array<{index: number, title: string, checked: boolean, children: Array<{id: string, title: string, auto: boolean, checked: boolean}>}>, doneItems: number, totalItems: number, doneMilestones: number, totalMilestones: number}}
     */
    function formatAcceptanceProgressView(contract, entries = []) {
        const source = isPlainObject(contract) ? contract : null;
        const items = acceptanceItems(source ? source.acceptance : null);
        const checks = reduceAcceptanceChecks(Array.isArray(entries) ? entries : [], items);
        const rows = items.map((item, index) => {
            const found = checks.get(index);
            const list = found?.milestones ?? [];
            // 父项：整条被勾上 **或** 它下面的里程碑全做完（与 isAcceptanceDone 同一把尺）。
            const checked = found?.checked === true
                || (list.length > 0 && list.every((one) => one.checked === true));
            // 没有自己里程碑的条目 → 自动包一个可勾的子项（验收点；id 按标题派生）。
            const auto = autoAcceptanceItemOf(item);
            const children = item.milestones.length > 0
                ? item.milestones.map((one) => ({
                    id: one.id,
                    title: one.title,
                    auto: false,
                    checked: list.find((m) => m.id === one.id)?.checked === true,
                }))
                : (auto === null ? [] : [{ id: auto.id, title: auto.title, auto: true, checked }]);
            return { index, title: item.title, checked, children };
        });
        return {
            rows,
            doneItems: rows.filter((row) => row.checked).length,
            totalItems: rows.length,
            // 点数**只数真里程碑**（自动子项是「验收点」的显示层，不算里程碑点位）。
            doneMilestones: rows.reduce((sum, row) => sum + row.children.filter((one) => one.auto !== true && one.checked).length, 0),
            totalMilestones: rows.reduce((sum, row) => sum + row.children.filter((one) => one.auto !== true).length, 0),
        };
    }

    /**
     * 验收的**四个读数**（面板与进度条的**唯一真相源**）。
     *
     * ★★★ 为什么要有它（2026-12-05 用户报障：「目标追踪界面的里程碑数量跟那个验收点，
     *   跟会话上方的进度条数量和验收点对应不上！」）：
     *   修之前**同一件事有两把尺**：
     *   ① 面板仪表盘的「已完成 N / M 条验收条目」用 `activeAcceptance`（**剔除已结案**）；
     *   ② 面板树底下的「已完成 N/M」「K/L 点」与进度条的「N/M 项 · K/L 点」
     *      用 `formatAcceptanceProgressView` 的**全量**结果（**不剔除**已结案）；
     *   ⇒ 面板自己内部的「条数」与「点数」都不是同一把尺，
     *     面板与进度条之间更不可能对得上。
     *   现在**只剩这一套算法**：四个数都由本函数算出来 —— 同一份数据、同一把尺。
     *
     * ★ **已结案的验收条目整条剔除**（口径 = `formatClosedAcceptanceNotice` 的 titles，
     *   与服务端 `reduceAcceptanceState`、面板原来的 `activeAcceptance` **同一把尺**）：
     *   「条数」只数没被剔除的条目；「点数」只数这些条目下面的**真里程碑**
     *   （自动包出来的「验收点」子项不算点位 —— 与既有口径一致）。
     *   ★ 没结案时本函数与 `formatAcceptanceProgressView` **逐条相同**。
     *
     * ★ 顺带把 `rows` 也带出来（**已剔除已结案条目的那些行**）：
     *   进度条的**条宽**按「每条验收等权」算，要用同一批行 ——
     *   免得那边再抄一遍剔除逻辑（抄一遍就又是两套尺）。
     *
     * @param {any} contract 契约（取它的 acceptance；两种形状都吃）。
     * @param {any[]} entries 账本条目（时间正序）。
     * @returns {{doneItems: number, totalItems: number, doneMilestones: number, totalMilestones: number, rows: Array<any>}}
     */
    /**
     * 读服务端下发的**验收完成度**（`acceptanceProgress`；B1）。
     *
     * ★★ 为什么它优先于本地归约（t8 审查 B1，真回归）：
     *   回包 `entries` 被裁成**最近 200 条**（T1/T3）⇒ 长会话里**早期的 `kind==='accept'`
     *   记录被裁掉** ⇒ 本地归约会少算（12/12 显示成 11/12）。
     *   服务端那份是**按全量 entries** 算的（`buildAcceptanceProgress`），所以有它就用它。
     * ★ 兼容：字段缺失 / 形状不对（老服务端 / 老投影）⇒ 返回 null ⇒ 调用方退回本地归约。
     *
     * @param {any} value 载荷里的 `acceptanceProgress`。
     * @returns {{doneItems: number, totalItems: number, doneMilestones: number, totalMilestones: number}|null}
     */
    function readAcceptanceProgress(value) {
        if (!isPlainObject(value)) return null;
        const num = (raw) => (Number.isFinite(Number(raw)) && Number(raw) >= 0 ? Number(raw) : null);
        const doneItems = num(value.doneItems);
        const totalItems = num(value.totalItems);
        const doneMilestones = num(value.doneMilestones);
        const totalMilestones = num(value.totalMilestones);
        if (doneItems === null || totalItems === null
            || doneMilestones === null || totalMilestones === null) return null;
        // ★★ t15 复审 W10c：`rows` **字段在不在**与「数组空不空」不是一回事 ——
        //   新服务端在「契约里没有验收条」时也会发 `rows: []`（这是**权威答复**：没有要画的树）；
        //   老服务端根本没有这个字段。用 `hasRows` 区分，避免把「权威的空」当成「老服务端」
        //   去补拉一次 5MB 全量。
        const hasRows = Array.isArray(value.rows);
        return {
            doneItems,
            totalItems,
            doneMilestones,
            totalMilestones,
            // ★★ t14（B2）：**逐条勾选态**（面板树用；老服务端没有 ⇒ null ⇒ 退回本地归约）。
            rows: hasRows ? value.rows.filter((one) => isPlainObject(one)) : null,
            hasRows,
        };
    }

    /**
     * 用服务端下发的**逐条勾选态**覆盖客户端那棵树的勾选（**B2**）。
     *
     * ★★ 为什么必须覆盖（t13 复审 blocker B2，真回归）：
     *   只修合计数字时，面板树仍然拿**截断后**的 entries 归约 ⇒
     *   真机现象「上面的数字 12/12、树上勾选 0」—— 数字对了、树还是错的。
     *   ⇒ 服务端把逐条勾选态一起下发（`acceptanceProgress.rows`，几十条、很小），
     *     这里**按契约下标逐位对齐**覆盖，不再依赖 entries。
     *
     * ★ 对齐口径（两端口径**逐位一致**，不许另算）：
     *   - `row.index` = 契约里验收条的下标（0 基）；
     *   - `children[at]` = 该条下面**真里程碑**的下标（0 基，按契约顺序）；
     *   - 客户端的 `auto` 子项（纯文字验收条自动包出来的「验收点」）服务端没有对应物
     *     ⇒ **跟着父项走**（父项勾上它就勾上）—— 与本地归约的口径一致。
     *
     * @param {Array<any>} rows 客户端 `formatAcceptanceProgressView` 算出的行。
     * @param {Array<any>} serverRows 服务端 `acceptanceProgress.rows`。
     * @returns {Array<any>} 覆盖后的行（没有服务端那份 ⇒ 原样返回）。
     */
    function applyServerAcceptanceRows(rows, serverRows) {
        const local = Array.isArray(rows) ? rows : [];
        const remote = Array.isArray(serverRows) ? serverRows : [];
        if (remote.length === 0) return local;
        const byIndex = new Map();
        for (const one of remote) {
            if (!isPlainObject(one)) continue;
            const index = Number(one.index);
            if (!Number.isFinite(index)) continue;
            byIndex.set(index, one);
        }
        if (byIndex.size === 0) return local;
        return local.map((row) => {
            const hit = byIndex.get(Number(row?.index));
            if (!hit) return row;
            const checked = hit.checked === true;
            // ★★ t15 复审 B2b：`explicit` = 父项自己那条 accept 记录的**显式**勾选态。
            //   `checked` 是聚合态（显式 **或** 里程碑全做完），**不能**拿去翻转写回 ——
            //   否则「只是里程碑全做完」时点一下会写出反直觉的取消记录。
            //   老服务端没有这个字段 ⇒ 保持 undefined ⇒ 写回退回本地归约（与从前一致）。
            const explicit = typeof hit.explicit === 'boolean' ? hit.explicit : undefined;
            const serverChildren = Array.isArray(hit.children) ? hit.children : [];
            const children = (Array.isArray(row?.children) ? row.children : []).map((child, at) => {
                // ★ auto 子项跟着父项（服务端没有对应物）。
                if (child?.auto === true) return { ...child, checked };
                const childHit = serverChildren[at];
                return isPlainObject(childHit) ? { ...child, checked: childHit.checked === true } : child;
            });
            return explicit === undefined
                ? { ...row, checked, children }
                : { ...row, checked, explicit, children };
        });
    }

    function formatAcceptanceCounts(contract, entries = [], acceptanceProgress = null) {
        const list = Array.isArray(entries) ? entries : [];
        const fromServer = readAcceptanceProgress(acceptanceProgress);
        // ★ 勾选态与「有没有里程碑」：与面板那棵树**同一个函数**（不另发明判定）。
        // ★★ t14（B2）：有服务端逐条勾选态 ⇒ 用它在本地那棵树上**覆盖勾选**
        //   （只换显示态，行/序号仍是契约那份 ⇒ 写回按 row.index 不受影响）。
        const progress = formatAcceptanceProgressView(contract, list);
        const rowsWithServer = applyServerAcceptanceRows(progress.rows, fromServer?.rows);
        // ★ 「哪几条已结案」：与面板仪表盘、服务端**同一把尺**（formatClosedAcceptanceNotice）。
        const items = acceptanceItems(isPlainObject(contract) ? contract.acceptance : null);
        const closed = new Set(formatClosedAcceptanceNotice(list, items).titles);
        // ★★ t14（B2）：服务端 rows 里带 `closed` ⇒ 也按它剔（否则「服务端说没结案、本地说结案」
        //   会让树少一行、计数多一条 —— 两把尺）。两边都算「结案」才剔，口径取**并集**。
        const closedFromServer = new Set();
        if (fromServer) {
            // ★ rows 可能是 null（老服务端没有这个字段）⇒ 当成空集，不要 for-of null。
            for (const one of (fromServer.rows ?? [])) {
                if (one?.closed !== true) continue;
                const row = rowsWithServer.find((candidate) => candidate.index === Number(one.index));
                const title = safeText(row?.title).trim();
                if (title !== '') closedFromServer.add(title);
            }
        }
        const rows = rowsWithServer.filter((row) => {
            const title = safeText(row?.title).trim();
            return closed.has(title) !== true && closedFromServer.has(title) !== true;
        });
        return {
            doneItems: fromServer ? fromServer.doneItems : rows.filter((row) => row.checked === true).length,
            totalItems: fromServer ? fromServer.totalItems : rows.length,
            // 点数**只数真里程碑**（自动子项是「验收点」的显示层，不算里程碑点位）。
            // ★★ 服务端那份点级口径与这里**同一把尺**（`reduceAcceptanceState` 只数契约里
            //   声明的里程碑，客户端的 `auto` 子项在契约里根本不存在）。
            doneMilestones: fromServer
                ? fromServer.doneMilestones
                : rows.reduce((sum, row) => sum + row.children.filter((one) => one.auto !== true && one.checked).length, 0),
            totalMilestones: fromServer
                ? fromServer.totalMilestones
                : rows.reduce((sum, row) => sum + row.children.filter((one) => one.auto !== true).length, 0),
            rows,
        };
    }

    /**
     * 把账本条目整理成「**已完成的目标**」列表（按目标分组）。
     *
     * ★ 每条给出三样：目标一句话 / 完成时间 / 结案理由；
     *   **缺字段就空着**（面板渲染时给「—」——**绝不许露出 undefined**）。
     * ★ 「同一目标内已完成的条目」标成 done → 界面给它们加删除线。
     *
     * @param {any[]} entries 账本条目（时间正序）。
     * @returns {Array<{goalId: string, objective: string, completedAtText: string, reason: string, items: Array<{text: string, done: boolean}>}>}
     */
    function buildCompletedGoals(entries) {
        const list = Array.isArray(entries) ? entries : [];
        const groups = new Map();
        for (const entry of list) {
            if (!entry || typeof entry !== 'object') continue;
            const goalId = typeof entry.goalId === 'string' ? entry.goalId.trim() : '';
            if (!groups.has(goalId)) {
                groups.set(goalId, {
                    goalId,
                    objective: '',
                    completedAtText: '',
                    reason: '',
                    completed: false,
                    items: [],
                });
            }
            const group = groups.get(goalId);
            const kind = String(entry.kind ?? '');
            if (kind === 'declare' || kind === 'amend') {
                const objective = typeof entry.to?.objective === 'string' ? entry.to.objective.trim() : '';
                if (objective !== '') group.objective = objective;
                continue;
            }
            if (kind === 'complete') {
                const at = Number(entry.at);
                group.completed = true;
                group.completedAtText = Number.isFinite(at) && at > 0 ? formatMomentText(at) : '';
                group.reason = typeof entry.reason === 'string' ? entry.reason.trim() : '';
                group.items.push({
                    text: group.reason !== '' ? group.reason : '目标已结案',
                    done: true,
                });
                continue;
            }
            // ★★★ 0.5.3（第二块）：**恢复**（kind='restart'）⇒ 这个目标又开工了 ⇒
            //   它**不再算「已完成」**（那一区只留还关着的目标 —— 恢复了还挂在「已完成」里是错的）。
            if (kind === 'restart') {
                group.completed = false;
                group.completedAtText = '';
                group.reason = '';
                continue;
            }
            group.items.push({
                text: typeof entry.reason === 'string' ? entry.reason.trim() : '',
                done: false,
            });
        }
        return [...groups.values()].filter((group) => group.completed);
    }

    /**
     * 「已完成的目标」折叠区**默认收起**（用户要的：列表太长，先收起来）。
     *
     * ★ 为什么放在**模块级**而不是 useState：面板重新取数会重挂载，
     *   折叠状态必须**留在本次会话里**（不闪回）—— 模块级开关天然做到 ✓。
     * ★ 也不能用 useState 插在面板的 hook 中间：面板的假 React 按**调用顺序**喂状态，
     *   中间插一个会把后面所有状态错位（真机上表现为「面板全乱」）。
     */
    let completedGoalsOpen = false;

    let clientContext = null;

    /**
     * 记下客户端上下文（registerGoalContract 时调用；**不碰服务本身**）。
     *
     * @param {any} ctx 客户端上下文。
     */
    function registerWorkspaceService(ctx) {
        clientContext = ctx ?? null;
    }

    /**
     * 真的打开一场会话（**真跳**：宿主把对话切到那一场）。
     *
     * ★ **惰性取服务**：点的时候才 `ctx.get('uiWorkspace')`，并把「拿不到」接住 ——
     *   拿不到就返回 false，界面**如实说**「跳不过去」，绝不假装跳过了。
     *
     * @param {string} sessionId 会话 id。
     * @returns {boolean} 有没有跳成（false = 宿主没这个服务 / 不认这个会话）。
     */
    function openSessionById(sessionId) {
        const id = safeText(sessionId);
        if (id === '') return false;
        if (!clientContext || typeof clientContext.get !== 'function') return false;
        try {
            const service = clientContext.get('uiWorkspace');
            // 有的宿主给的是 ref（{value}）—— 两种都认。
            const target = service && typeof service.openSession !== 'function' && service.value
                && typeof service.value.openSession === 'function'
                ? service.value
                : service;
            if (!target || typeof target.openSession !== 'function') return false;
            target.openSession(id);
            return true;
        } catch {
         // degrade: 读不到 ⇒ 这一格退成 false（降级）
            return false;
        }
    }

    /** 命中维度的中文标签（服务端给的是维度 id，这里翻成给人看的话）。 */
    const LOCATE_HIT_LABELS = Object.freeze({
        tool: '工具名',
        target: '路径/命令',
        error: '错误类别',
        text: '文本特征',
    });

    /**
     * 把锚点写成**一行检索线索**（给主代理看的；面板不展示内部字段）。
     *
     * ★ 能力边界（**如实说**）：宿主没有「滚到某条事件」的接口 ——
     *   所以这里给的是「会话 + 关键词 + 时间窗」，由人或模型去搜回当时的原文。
     *
     * @param {any} anchor 锚点（分维度）。
     * @returns {string} 空串 = 这条欠账没有锚点。
     */
    function formatAnchorLine(anchor) {
        const source = isPlainObject(anchor) ? anchor : {};
        const keywords = (Array.isArray(source.keywords) ? source.keywords : [])
            .map((item) => safeText(item))
            .filter((item) => item !== '');
        const sessionId = safeText(source.sessionId);
        const from = Number(source.timeFrom) || 0;
        const to = Number(source.timeTo) || 0;
        const parts = [];
        if (sessionId !== '') parts.push(`会话 ${sessionId}`);
        if (keywords.length > 0) parts.push(`关键词 ${keywords.join(' / ')}`);
        if (from > 0) parts.push(`时间窗 ${formatEntryTime(from)} ~ ${formatEntryTime(to)}`);
        return parts.join(' · ');
    }

    /**
     * 构造「写欠账」的 fetch 参数（**POST + JSON 请求体**）。
     *
     * ★ 与读状态那条路由**同一套写法**（相对路径 + POST + 请求体）：
     *   桌面版页面协议是 `dsh-app://app/`，相对路径才落在宿主放行的 `/api/` 下面。
     *
     * @param {string} sessionId 会话 id。
     * @param {object} action 动作（`{op:'add', …}` 或 `{op:'settle', id, how}`）。
     * @returns {{method: string, headers: Record<string, string>, body: string}}
     */
    function buildDebtWriteRequestInit(sessionId, action) {
        const body = {
            sessionId: typeof sessionId === 'string' ? sessionId : '',
            ...(isPlainObject(action) ? action : {}),
        };
        return {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        };
    }

    // ── 欠账面板的共享件（页签版 / 左侧栏版共用同一份实现） ──────────────────────
    //
    // ★ 为什么要抽成共享件（不是复制两份）：
    //   「写回 / 新增表单 / 不追究控件 / 已豁免分区 / 已豁免那一列的形状」这五样
    //   在页签版与左侧栏版里**一模一样** —— 复制一份就意味着以后只改一处，
    //   两边行为分叉，而分叉的那一边正是用户点的那个（真机踩过）。
    //
    // ★ 写回的**唯一出口**是 {@link postDebtWrite}：
    //   新增 / 勾掉 / 豁免 / 撤销豁免都走它 —— 它**永远返回一句中文原因**
    //   （失败时 reason 非空），调用方必须把它显示出来（**不许静默无反应**）。

    /**
     * 欠账写回失败时服务端给的**错误码 → 中文**（服务端给的是码，界面要给话）。
     *
     * ★ 为什么要有这张表：服务端拒收时回的是 `{ok:false, error:'<码>'}`，
     *   码是给定位用的（例如 `session-not-current` = 宿主不认这个会话）；
     *   直接把英文码甩到界面上，用户只看到一句看不懂的话。
     *
     * ★ 表里没有的码 → 原样带回来（服务端有时直接给一句中文，
     *   例如「这条欠账的临时文件还在：tmp/x.log」—— 那句话比任何翻译都准）。
     */
    const DEBT_ERROR_TEXT = Object.freeze({
        'invalid-session-id': '会话 id 不合法（插件读不到当前会话）',
        'session-not-current': '宿主不认识这个会话了（它可能已经结束）',
        'cross-origin': '请求不是同源的，被宿主拒绝了',
        'invalid-op': '这个动作不认（只支持新增与清账）',
        'unexpected-fields': '请求字段不对，服务端拒收了',
        'invalid-type': '欠账类型不对',
        // ★★ t217（F1）：这两句与服务端的抛错文案**共用同一个常量**（以前两处各写一份字面量）。
        'invalid-content': DEBT_ERROR_CONTENT_EMPTY,
        'evidence-required': DEBT_ERROR_EVIDENCE_REQUIRED,
        'invalid-debt-id': '这条欠账的 id 不对',
        'invalid-how': '清账动作不认（只支持清掉 / 撤销 / 豁免）',
        'method-not-allowed': '这个接口不收这种请求',
        'body-too-large': '内容太长了',
        'invalid-json': '请求格式不对',
        'empty-body': '请求是空的',
        'not-an-object': '请求格式不对',
        'bad-request': '请求格式不对',
        'debts-unavailable': '服务端现在写不了欠账',
        'write-failed': '服务端写欠账时出错了',
        'ledger-unavailable': '服务端读不到账本',
    });

    /**
     * 把一次写回失败说成一句**中文**（纯函数：不碰 DOM、不发请求）。
     *
     * @param {any} code 服务端给的错误码（或它直接给的中文句子）。
     * @param {string} [fallback] 服务端什么都没给时的兜底文案。
     * @returns {string}
     */
    function describeDebtError(code, fallback = '写入失败（服务端拒绝了）') {
        const text = typeof code === 'string' ? code.trim() : '';
        if (text === '') return fallback;
        if (Object.prototype.hasOwnProperty.call(DEBT_ERROR_TEXT, text)) return DEBT_ERROR_TEXT[text];
        // 服务端有时直接给一句中文 → 原样带回来（比任何翻译都准）。
        return text;
    }

    /**
     * 写回一条欠账（**唯一**的写回出口：新增 / 勾掉 / 豁免 / 撤销豁免）。
     *
     * ★ 契约（调用方必须照这个用）：
     *   - 返回 `{ok:true, reason:''}` 或 `{ok:false, reason:'<一句中文>'}`；
     *   - **失败时 reason 一定非空** —— 调用方必须把它显示在那一行上
     *     （静默无反应是最糟的一种失败：用户点了没反应，只能猜）。
     *   - 没有会话 id → **一个请求都不许发**（写给谁都不知道）。
     *
     * @param {string} sessionId 写给哪场会话（**那一行自己的**会话）。
     * @param {object} action 动作（`{op:'add', …}` 或 `{op:'settle', id, how, why?}`）。
     * @returns {Promise<{ok: boolean, reason: string}>}
     */
    async function postDebtWrite(sessionId, action) {
        const id = typeof sessionId === 'string' ? sessionId.trim() : '';
        if (id === '') {
            return { ok: false, reason: '这个会话没有 id，写不了欠账（插件读不到当前会话）' };
        }
        try {
            const response = await fetch(
                DEBTS_ROUTE_PATH,
                buildDebtWriteRequestInit(id, action),
            );
            if (!response || response.ok !== true) {
                // ★ 服务端给了原因就用它（「这条欠账的临时文件还在…」），
                //   英文码翻成中文，别把码甩给用户。
                let reason = '写入失败（服务端拒绝了）';
                try {
                    const data = await response?.json?.();
                    const fromServer = safeText(data?.error ?? '');
                    if (fromServer !== '') reason = describeDebtError(fromServer, reason);
                } catch {
         // degrade: 响应体不是 JSON（代理错误页等）→ 保留通用文案。
                    // 响应体不是 JSON（代理错误页等）→ 保留通用文案。
                }
                return { ok: false, reason };
            }
            return { ok: true, reason: '' };
        } catch (error) {
            return { ok: false, reason: `写入失败：${safeText(error?.message ?? error)}` };
        }
    }

    /**
     * 把「已豁免」那一列整理成面板能显示的行（**纯函数**：形状不可信就跳过那一条）。
     *
     * ★ 要带 `sessionId`：撤销豁免要**写回它自己那场会话**（不许写到当前会话去）。
     *
     * @param {any[]} items 服务端给的已豁免清单。
     * @returns {Array<{id: string, sessionId: string, typeLabel: string, content: string, evidence: string, waivedBy: string, waivePending: boolean, waivedAtText: string, waiveReason: string}>}
     */
    function formatWaivedDebtRows(items) {
        const list = Array.isArray(items) ? items : [];
        const out = [];
        for (const item of list) {
            if (!isPlainObject(item)) continue;
            const id = safeText(item.id);
            if (id === '') continue;
            out.push({
                id,
                sessionId: safeText(item.sessionId),
                // ★ 类型名：认 `type`（四类白名单）；只有 `typeLabel` 时**沿用**它
                //   （别处已经算好的中文标签不必再翻一遍）。
                typeLabel: DEBT_KIND_LABELS[safeText(item.type)] ?? (safeText(item.typeLabel) || '欠账'),
                content: safeText(item.content),
                evidence: safeText(item.evidence),
                waivedBy: safeText(item.waivedBy),
                // ★ 模型自己豁免的 → 待用户确认（不与用户豁免混在一起）。
                waivePending: item.waivePending === true,
                waivedAtText: safeText(item.waivedAtText),
                // ★ 理由**可以为空**（用户没写就是没写 —— 不编一句假理由）。
                waiveReason: safeText(item.waiveReason),
            });
        }
        return out;
    }

    // ── 共享件用到的样式（颜色全走宿主 token；字号 11/12/13/14，行高 16/18/20） ──

    /** 欠账类型胶囊。 */
    const DEBT_CHIP_STYLE = {
        boxSizing: 'border-box',
        display: 'inline-block',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: '999px',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-secondary)',
        padding: '1px 8px',
        fontSize: '11px',
        fontWeight: '500',
        lineHeight: '16px',
        whiteSpace: 'nowrap',
    };

    /**
     * 仪表盘第 2 列的**标签块**（欠账 / 未完结事项 各一个）。
     *
     * ★ 用户要求：「小圆角块 + 不同底色，**不加图标**」——
     *   图标会增加理解成本（用户得先猜图标的意思），标签直接写字更省事。
     * ★ 两个标签**只差底色**（外形一样）—— 差别靠颜色，不靠形状。
     * ★ 窄列里放不下时**只做视觉截断**（ellipsis），文字本身**一个字都不许剪**
     *   （DOM 里留的仍是完整文案，读屏 / 复制 / 查找都拿得到全文）。
     */
    const DASHBOARD_TAG_BASE_STYLE = {
        boxSizing: 'border-box',
        display: 'inline-block',
        alignSelf: 'flex-start',
        minWidth: 0,
        maxWidth: '100%',
        padding: '0 6px',
        borderRadius: '4px',
        fontSize: '11px',
        fontWeight: '500',
        lineHeight: '16px',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
    };

    /** 欠账的标签（「我欠你的」）—— 暖色底。 */
    const DASHBOARD_DEBT_TAG_STYLE = {
        ...DASHBOARD_TAG_BASE_STYLE,
        border: '1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 36%, transparent)',
        background: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 16%, transparent)',
        color: 'var(--dsw-alias-label-primary)',
    };

    /** 未完结事项的标签（「你说的待定」）—— 冷色底。 */
    const DASHBOARD_QUEUE_TAG_STYLE = {
        ...DASHBOARD_TAG_BASE_STYLE,
        border: '1px solid color-mix(in srgb, var(--dsw-alias-state-business-primary) 36%, transparent)',
        background: 'color-mix(in srgb, var(--dsw-alias-state-business-primary) 16%, transparent)',
        color: 'var(--dsw-alias-label-primary)',
    };

    /** 欠账面板里的输入框。 */
    const DEBT_INPUT_STYLE = {
        flex: '1 1 160px',
        minWidth: '0',
        padding: '3px 8px',
        borderRadius: 'var(--dsw-radius-md)',
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        fontFamily: 'inherit',
        fontSize: '12px',
        lineHeight: '18px',
    };

    /** 欠账面板里的主按钮（新增 / 保存）。 */
    const DEBT_BUTTON_STYLE = {
        padding: '3px 12px',
        borderRadius: 'var(--dsw-radius-md)',
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: '12px',
        lineHeight: '18px',
        cursor: 'pointer',
    };

    /** 欠账面板里的小按钮（不追究了 / 撤销豁免）。 */
    const DEBT_SMALL_BUTTON_STYLE = {
        padding: '1px 6px',
        borderRadius: 'var(--dsw-radius-md)',
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-secondary)',
        fontSize: '11px',
        lineHeight: '16px',
        cursor: 'pointer',
    };

    /**
     * 仪表盘顶栏「当前目标」那行的**字号**（task-25 第 5 条）。
     *
     * ★ 用户原话：「右侧的状态栏几个按钮字体大点…跟目标字体一样大就行。」
     *   ⇒ 右侧那几个按钮的字号**直接取这个值**，不许另造一个「差不多的」字号
     *     （另造就会出现「按钮比目标小一号」的老毛病）。
     */
    const DASHBOARD_OBJECTIVE_FONT_SIZE = '14px';

    /** 欠账的一行（勾选框 + 控件 + 内容 + 时间 + 证据）。 */
    const DEBT_ROW_STYLE = {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        flexWrap: 'wrap',
        minWidth: '0',
        padding: '6px 0',
        borderBottom: '1px solid var(--dsw-alias-border-l1)',
    };

    /** 欠账面板里的说明文字。 */
    const DEBT_NOTE_STYLE = {
        margin: 0,
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-tertiary)',
    };

    /** 行内失败原因（跟在那一行的末尾）。 */
    const DEBT_ERROR_STYLE = {
        flex: '1 1 100%',
        minWidth: '0',
        color: 'var(--dsw-alias-state-error-primary)',
        fontSize: '12px',
        lineHeight: '18px',
        overflowWrap: 'anywhere',
    };

    // ── 表格（用户拍板：清单要**带表头**的表格，每一列是什么意思一眼就知道） ──
    //
    // ★ 「事项」列用 `minmax(0, 1fr)`：长路径在格子里换行，
    //   **不会把表格撑到要横向滚动**（用户原话：「不然每一列是什么意思都要想一下」）。
    // ★ 行首那个**结清勾选框**不属于 5 列（它是最常用的动作，单独占一格）。

    /** 未完结表格的列宽模板（勾选 / 类型 / 事项 / 产生时间 / 操作）。 */
    const OPEN_TABLE_TEMPLATE = '28px 132px minmax(0, 1fr) 128px 84px';

    /** 已完结表格的列宽模板（结清时间 / 类型 / 事项 / 谁结清的 / 理由 / 重开）。 */
    const CLOSED_TABLE_TEMPLATE = '128px 96px minmax(0, 1.4fr) 84px minmax(0, 1fr) 64px';

    /** 表格表头单元格（11px 灰字，与宿主其它表格一致）。 */
    const DEBT_TABLE_HEAD_CELL = {
        minWidth: '0',
        padding: '0 8px 6px 0',
        borderBottom: '1px solid var(--dsw-alias-border-l1)',
        color: 'var(--dsw-alias-label-tertiary)',
        fontSize: '11px',
        fontWeight: '500',
        lineHeight: '16px',
        textAlign: 'left',
        whiteSpace: 'nowrap',
    };

    /** 表格正文单元格。 */
    const DEBT_TABLE_CELL = {
        minWidth: '0',
        padding: '6px 8px 6px 0',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: '13px',
        lineHeight: '20px',
        overflowWrap: 'anywhere',
    };

    /** 「事项」格里的灰色小字（证据 / 来源）。 */
    const DEBT_TABLE_SUBTEXT = {
        color: 'var(--dsw-alias-label-tertiary)',
        fontSize: '11px',
        lineHeight: '16px',
        overflowWrap: 'anywhere',
        marginTop: '2px',
    };

    /**
     * 「新增一条」表单（**共享件**）：类型 / 内容 / 证据 / 什么时候还 / 挂到哪场会话 / 新增。
     *
     * ★ 证据**必填**：没填就不许发出去（服务端也拒收）。
     * ★ 「挂到哪场会话」只在**确实有得选**时才渲染（只有一场会话时给一个没用的下拉是噪音）。
     *
     * @param {any} React 宿主的 React。
     * @param {{draft?: object, onDraftChange?: Function, onSubmit?: Function, sessionOptions?: Array<{id: string, label?: string}>, sessionId?: string, onSessionChange?: Function}} input
     * @returns {any} React 元素（data-role = 'debt-add'）。
     */
    function createDebtAddForm(React, input = {}) {
        const h = React.createElement;
        const source = isPlainObject(input) ? input : {};
        const raw = isPlainObject(source.draft) ? source.draft : {};
        const draft = {
            type: safeText(raw.type) || 'promise',
            content: safeText(raw.content),
            evidence: safeText(raw.evidence),
            dueHint: safeText(raw.dueHint),
        };
        const change = (patch) => {
            if (typeof source.onDraftChange === 'function') source.onDraftChange({ ...draft, ...patch });
        };
        const options = (Array.isArray(source.sessionOptions) ? source.sessionOptions : [])
            .filter((item) => isPlainObject(item) && safeText(item.id) !== '');
        const selected = safeText(source.sessionId);
        return h('div', {
            'data-role': 'debt-add',
            style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', minWidth: '0' },
        },
            h('select', {
                'data-role': 'debt-add-type',
                className: 'gb-focus',
                value: draft.type,
                onChange: (event) => change({ type: safeText(event?.target?.value) }),
                style: { ...DEBT_INPUT_STYLE, flex: '0 0 96px' },
            },
                ...DEBT_KINDS.map((kind) => h('option', { key: kind, value: kind }, DEBT_KIND_LABELS[kind] ?? kind))),
            h('input', {
                'data-role': 'debt-add-content',
                className: 'gb-focus',
                placeholder: '欠的是什么',
                value: draft.content,
                onChange: (event) => change({ content: safeText(event?.target?.value) }),
                style: { ...DEBT_INPUT_STYLE, flex: '2 1 200px' },
            }),
            h('input', {
                'data-role': 'debt-add-evidence',
                className: 'gb-focus',
                placeholder: '证据（路径 / 命令 / 链接）',
                value: draft.evidence,
                onChange: (event) => change({ evidence: safeText(event?.target?.value) }),
                style: { ...DEBT_INPUT_STYLE, flex: '2 1 200px' },
            }),
            h('input', {
                'data-role': 'debt-add-due',
                className: 'gb-focus',
                placeholder: '什么时候还（可选）',
                value: draft.dueHint,
                onChange: (event) => change({ dueHint: safeText(event?.target?.value) }),
                style: { ...DEBT_INPUT_STYLE, flex: '1 1 120px' },
            }),
            // 「挂到哪场会话」：**有得选**时才渲染（只有一场时给个没用的下拉是噪音）。
            options.length > 1
                ? h('select', {
                    'data-role': 'debt-add-session',
                    className: 'gb-focus',
                    value: selected,
                    onChange: (event) => {
                        if (typeof source.onSessionChange === 'function') {
                            source.onSessionChange(safeText(event?.target?.value));
                        }
                    },
                    style: { ...DEBT_INPUT_STYLE, flex: '1 1 160px' },
                },
                    ...options.map((item) => h('option', {
                        key: safeText(item.id),
                        value: safeText(item.id),
                    }, safeText(item.label) || safeText(item.id))))
                : null,
            h('button', {
                'data-role': 'debt-add-submit',
                type: 'button',
                className: 'gb-focus',
                onClick: () => {
                    if (typeof source.onSubmit === 'function') source.onSubmit();
                },
                style: DEBT_BUTTON_STYLE,
            }, '新增'));
    }

    /**
     * 每行的「不追究」控件（**共享件**）：理由输入框 + 「不追究了」按钮。
     *
     * ★ 为什么单独抽出来（真机教训）：
     *   「不追究了」点了没反应过一次 —— 断点查下来是**理由值没进闭包**
     *   （输入框是受控的，闭包里那一帧的 `reason` 可能是旧的）。
     *   所以这里给调用方留了一个 `readReason`：它可以在点击那一刻读到**实时**的值
     *   （调用方用 ref 同步记一份），不再依赖闭包。
     *
     * ★ 失败**不许静默**：回调抛错或返回 rejected 的 promise，都要交给 `onError`
     *   显示出来（否则又变成「点了没反应」）。
     *
     * @param {any} React 宿主的 React。
     * @param {{reason?: string, onReasonChange?: Function, onWaive?: Function, readReason?: Function, onError?: Function, ariaLabel?: string}} input
     * @returns {any[]} 两个元素：[理由输入框, 「不追究了」按钮]。
     */
    function createDebtWaiveControls(React, input = {}) {
        const h = React.createElement;
        const source = isPlainObject(input) ? input : {};
        const reason = safeText(source.reason);
        const currentReason = () => {
            // ★ 优先读**实时值**（调用方给的 ref）；读不到才回退到闭包里的这一帧。
            if (typeof source.readReason === 'function') {
                try {
                    return safeText(source.readReason());
                } catch {
         // degrade: 读不到就用闭包里的值（总比抛出去好）。
                    // 读不到就用闭包里的值（总比抛出去好）。
                }
            }
            return reason;
        };
        const report = (error) => {
            if (typeof source.onError === 'function') {
                source.onError(`不追究失败：${safeText(error?.message ?? error)}`);
            }
        };
        const input$ = h('input', {
            'data-role': 'debt-waive-reason',
            className: 'gb-focus',
            type: 'text',
            placeholder: '不追究的理由（可留空）',
            value: reason,
            onChange: (event) => {
                if (typeof source.onReasonChange === 'function') {
                    source.onReasonChange(safeText(event?.target?.value));
                }
            },
            style: { ...DEBT_INPUT_STYLE, flex: '1 1 140px' },
        });
        const button = h('button', {
            'data-role': 'debt-waive',
            type: 'button',
            className: 'gb-focus',
            'aria-label': safeText(source.ariaLabel) === '' ? '不追究这条欠账' : safeText(source.ariaLabel),
            onClick: () => {
                // ★ 三层兜底：回调同步抛错 / 回调返回 rejected promise —— 都要看得见。
                let result;
                try {
                    result = typeof source.onWaive === 'function' ? source.onWaive(currentReason()) : undefined;
                } catch (error) {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    report(error);
                    return;
                }
                if (result && typeof result.then === 'function') {
                    result.then(null, (error) => { report(error); });
                }
            },
            style: DEBT_SMALL_BUTTON_STYLE,
        }, '不追究了');
        return [input$, button];
    }

    /**
     * 「已豁免」分区（**共享件**）：谁豁免的 / 什么时候 / 为什么 + 「撤销豁免」。
     *
     * ★ 没有已豁免的 → 返回 null（**不渲染空分区**）。
     * ★ 豁免 ≠ 删除：账本里那条记录一直在，撤销（reopen）能回到未清，
     *   重新参与完成 / 归档的拦截。
     *
     * @param {any} React 宿主的 React。
     * @param {{items?: any[], open?: boolean, onToggle?: Function, onReopen?: Function, onError?: Function}} input
     * @returns {any|null} React 元素（data-role = 'debt-waived'）或 null。
     */
    function createDebtWaivedList(React, input = {}) {
        const h = React.createElement;
        const source = isPlainObject(input) ? input : {};
        const rows = formatWaivedDebtRows(source.items);
        if (rows.length === 0) return null;
        // ★★ t45（用户原话：「你单列也可以，但是你要跟那个已完结一样把它折叠起来，
        //   你全部放在外面的话，对我来说噪音很大！」）：
        //   与「已完结」（createDebtClosedList）**同一套做法** —— 开关由父组件持有
        //   （useState 默认 false），这里只按 `open` 决定渲不渲染明细，不另造一套机制。
        //   收起时只留一个按钮，按钮上写着条数（不删信息）；点开才渲染明细那几行。
        const open = source.open === true;
        // ★★ 2026-11-06 改（用户原话：「这些我不看就要一直挂着吗？能不能直接通过，就留记录」）：
        //   模型自动豁免的**不需要用户确认** —— 以前标签写「待你确认」却没有确认按钮，
        //   等于把条目标成永远等你，你不点就永远挂着。
        //   现在：标题给出「其中 N 条为模型自动豁免，已通过」，明细留在已完结区可翻。
        const autoWaivedCount = rows.filter((row) => row.waivePending === true).length;
        // ★ 2026-11-06：**模型自动豁免的排在最前面**。
        //   这个函数是普通函数（createDebtWaivedList(React, {...}) 直接调用，不是组件），
        //   挂不了 useState，做不了可点的交互式筛选；但「一进来先看到模型放行了哪几条」
        //   就是用户要的筛选效果 —— 不用点按钮，标题下面第一屏就是那几条。
        rows.sort((a, b) => Number(b.waivePending === true) - Number(a.waivePending === true));
        const waivedTitle = autoWaivedCount > 0
            ? `已豁免 ${rows.length} 条（其中 ${autoWaivedCount} 条为模型自动豁免，已通过，不需要你确认；都留痕、可撤销）`
            : `已豁免 ${rows.length} 条（不算未清，但都留痕；可以撤销）`;
        const report = (error) => {
            if (typeof source.onError === 'function') {
                source.onError(`撤销豁免失败：${safeText(error?.message ?? error)}`);
            }
        };
        return h('div', {
            'data-role': 'debt-waived',
            // ★ t47（用户真机截图：「已豁免在白框内，并且他们的括号位置不一样。要跟已完结完全一样」）：
            //   外层容器**逐项照抄** createDebtClosedList 的样式 —— 无卡片背景 / 无卡片边框 / 无内边距，
            //   只在顶部有一条分隔线。改之前这里是「白底圆角卡片」（margin + padding + border + background），
            //   放在已完结旁边一眼就能看出不是一个东西。
            style: {
                marginTop: '4px',
                paddingTop: '8px',
                borderTop: '1px solid var(--dsw-alias-border-l1)',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
                minWidth: '0',
            },
        },
            h('div', {
                style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: '0' },
            },
                h('button', {
                    'data-role': 'debt-waived-toggle',
                    type: 'button',
                    className: 'gb-focus',
                    'aria-expanded': open ? 'true' : 'false',
                    onClick: () => {
                        if (typeof source.onToggle === 'function') source.onToggle();
                    },
                    style: {
                        padding: '3px 12px',
                        borderRadius: '999px',
                        border: '1px solid var(--dsw-alias-border-l2)',
                        background: 'transparent',
                        color: 'var(--dsw-alias-label-secondary)',
                        fontSize: '12px',
                        fontWeight: '500',
                        lineHeight: '18px',
                        cursor: 'pointer',
                    },
                }, open ? `收起已豁免（${rows.length} 条）` : `已豁免（${rows.length} 条，可展开）`)),
            open
                ? h('div', { style: { fontWeight: '500', fontSize: '12px', lineHeight: '18px', marginTop: '6px' } }, waivedTitle)
                : null,
            // ★ t45：收起时**不渲染明细**（与「已完结」一致：open 才渲表格）；点开后四个字段原样都在。
            ...(open ? rows.map((item) => h('div', {
                key: item.id,
                'data-role': 'debt-waived-row',
                style: {
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    flexWrap: 'wrap',
                    minWidth: '0',
                    padding: '4px 0',
                },
            },
                h('span', { style: DEBT_CHIP_STYLE }, item.typeLabel ?? '欠账'),
                // ★ 谁豁免的：模型豁免的**标成「待你确认」**。
                h('span', {
                    'data-role': 'debt-waived-by',
                    style: {
                        color: item.waivePending
                            ? 'var(--dsw-alias-state-warn-primary)'
                            : 'var(--dsw-alias-label-secondary)',
                        fontSize: '11px',
                        lineHeight: '16px',
                        fontWeight: '500',
                        whiteSpace: 'nowrap',
                    },
                }, item.waivePending ? '模型自动豁免（已通过）' : '你豁免的'),
                h('span', {
                    'data-role': 'debt-waived-content',
                    style: {
                        flex: '1 1 160px',
                        minWidth: '0',
                        color: 'var(--dsw-alias-label-primary)',
                        fontSize: '12px',
                        lineHeight: '18px',
                        overflowWrap: 'anywhere',
                    },
                }, item.content),
                // ★ 为什么（**可以为空** —— 没写就是没写，不编一句假理由）。
                h('span', {
                    'data-role': 'debt-waived-reason',
                    style: {
                        flex: '1 1 160px',
                        minWidth: '0',
                        color: 'var(--dsw-alias-label-tertiary)',
                        fontSize: '12px',
                        lineHeight: '18px',
                        overflowWrap: 'anywhere',
                    },
                }, item.waiveReason === '' ? '（没写理由）' : `理由：${item.waiveReason}`),
                item.waivedAtText === ''
                    ? null
                    : h('span', {
                        'data-role': 'debt-waived-at',
                        style: {
                            color: 'var(--dsw-alias-label-tertiary)',
                            fontSize: '12px',
                            lineHeight: '18px',
                            whiteSpace: 'nowrap',
                        },
                    }, `豁免于 ${item.waivedAtText}前`),
                h('button', {
                    'data-role': 'debt-reopen',
                    type: 'button',
                    className: 'gb-focus',
                    'aria-label': `撤销豁免：${item.content}`,
                    onClick: () => {
                        let result;
                        try {
                            result = typeof source.onReopen === 'function' ? source.onReopen(item) : undefined;
                        } catch (error) {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            report(error);
                            return;
                        }
                        if (result && typeof result.then === 'function') {
                            result.then(null, (error) => { report(error); });
                        }
                    },
                    style: DEBT_SMALL_BUTTON_STYLE,
                }, '撤销豁免'))) : []));
    }

    /**
     * 把清单摊平成**可选项**（与宿主的成员模型设置同一套算法）。
     *
     * ★ 每一项 = 一个「服务商 / 模型」组合 + 这个模型支持的**思考强度**。
     *
     * @param {any} catalog 服务端给的清单（{providers:[…]}）。
     * @returns {Array<{provider: string, model: string, label: string, efforts: string[], defaultEffort?: string}>}
     */
    function modelOptionsOf(catalog) {
        const options = [];
        const providers = catalog && typeof catalog === 'object' && Array.isArray(catalog.providers)
            ? catalog.providers
            : [];
        for (const provider of providers) {
            if (!provider || typeof provider !== 'object') continue;
            const providerId = typeof provider.id === 'string' ? provider.id : '';
            if (providerId === '') continue;
            for (const model of Array.isArray(provider.models) ? provider.models : []) {
                if (!model || typeof model !== 'object') continue;
                const modelId = typeof model.id === 'string' ? model.id : '';
                if (modelId === '') continue;
                const efforts = (Array.isArray(model.efforts) ? model.efforts : [])
                    .map((effort) => (typeof effort === 'string' ? effort : (effort?.id ?? '')))
                    .filter((effort) => effort !== '');
                const modelName = typeof model.name === 'string' && model.name !== '' ? model.name : modelId;
                // ★ 宿主没给默认强度、但这个模型**有**强度 → 默认取**第一项**，
                //   并标出「这是推断的」（外部输入第 4 条）。
                const explicitDefault = typeof model.defaultEffort === 'string' && model.defaultEffort !== ''
                    ? model.defaultEffort
                    : '';
                const defaultEffort = explicitDefault !== '' ? explicitDefault : (efforts[0] ?? '');
                options.push({
                    provider: providerId,
                    model: modelId,
                    label: `${providerId} / ${modelName}`,
                    efforts,
                    ...(defaultEffort === ''
                        ? {}
                        : { defaultEffort, ...(explicitDefault === '' ? { defaultEffortInferred: true } : {}) }),
                });
            }
        }
        return options;
    }

    /**
     * 这个模型支持哪些**思考强度**（空数组 = 不支持）。
     *
     * @param {Array<object>} options modelOptionsOf 的结果。
     * @param {string} provider
     * @param {string} model
     * @returns {string[]}
     */
    function effortsOf(options, provider, model) {
        const list = Array.isArray(options) ? options : [];
        const found = list.find((option) => option.provider === provider && option.model === model);
        return found ? [...found.efforts] : [];
    }

    /**
     * 把一个强度**夹到**当前模型支持的范围内（与宿主的成员模型设置同一套算法）。
     *
     * ★ 换模型后旧强度可能**不再存在** → 不许带过去：先落默认强度，再退成「用模型默认」。
     *
     * @param {Array<object>} options
     * @param {string} provider
     * @param {string} model
     * @param {string} effort
     * @returns {string} 合法强度（空串 = 用模型自己的默认）。
     */
    function clampEffort(options, provider, model, effort) {
        // ★ 空串 = 「用模型自己的默认强度」→ **保持空**（下拉里的「默认」那一项）。
        if (typeof effort !== 'string' || effort === '') return '';
        const list = Array.isArray(options) ? options : [];
        const option = list.find((entry) => entry.provider === provider && entry.model === model);
        if (option === undefined) return '';
        if (option.efforts.includes(effort)) return effort;
        if (typeof option.defaultEffort === 'string' && option.efforts.includes(option.defaultEffort)) {
            return option.defaultEffort;
        }
        return '';
    }

    /**
     * 构造「写二审配置」的 fetch 参数（POST + JSON 请求体）。
     *
     * ★ 请求体字段：`provider` / `model` / `reasoningEffort` / `fallback` / `rounds`
     *   —— 服务端严查，**白名单外**的字段一律拒绝。
     * ★★ t23：还有 `routeExtract`（路由抽取那一路，**独立**于二审那组）。
     *   **只在调用方给了它的时候才带上**（没给就不发这个键）——
     *   否则老调用（旧签名 / 只改二审那组）的请求体会多出一个键。
     *
     * @param {object|string} config 配置对象（或旧的模型名字符串）。
     * @param {number} [rounds] 复核轮数（只在传旧签名时用）。
     * @returns {{method: string, headers: Record<string, string>, body: string}}
     */
    /**
     * 二审「复核轮数」的默认兜底值（前端拿不到轮数时用它）。
     *
     * ★ 与服务端 `src/critic.js` 的 `CRITIC_DEFAULT_ROUNDS` 是同一个值（面板是**独立打包**的
     *   单文件、没有 import —— 只能各留一份；`test/panel.test.mjs` 有双实现一致性用例钉住它）。
     * ★★ 2026-12-04：二审**节流已下线**（用户拍板「去掉冷静期」）⇒ 这个数**不参与任何判定**，
     *   面板上的「轮数」输入框也删了。这里留着只是为了老配置 / 老断言读出来不报错。
     */
    const CRITIC_CONFIG_DEFAULT_ROUNDS = 10;

    /**
     * 二审「单次超时」的默认兜底值（毫秒）—— **120 秒**。
     *
     * ★ 与服务端 `src/critic.js` 的 `CRITIC_DEFAULT_TIMEOUT_MS` 是同一个值（面板是**独立打包**的
     *   单文件、没有 import —— 只能各留一份）。
     * ★★ 2026-12-04（用户拍板）：120 秒 —— 用户原话「有个别模型会特别啰嗦，70 秒都不够它思考」。
     */
    const CRITIC_CONFIG_DEFAULT_TIMEOUT_MS = 120000;

    /**
     * 二审「单次超时」的上限（毫秒）—— 10 分钟。
     *
     * ★ 与服务端 `src/critic.js` 的 `CRITIC_TIMEOUT_MAX_MS` 是同一个值（同上：只能各留一份）。
     * ★ 再大没有意义 —— 单次调用挂住那么久只会把整条会话卡死。
     */
    const CRITIC_CONFIG_MAX_TIMEOUT_MS = 600000;

    /**
     * 二审设置保存失败时**服务端会回的错误码** → 中文说法。
     *
     * ★★ t28（用户报障：「二审模型我想修改来着，点了保存提示服务的拒绝了」）：
     *   服务端明明回了 `invalid-rounds` / `unexpected-fields` / `write-failed` 这些**能定位的码**，
     *   面板却一律显示同一句「服务端拒绝了」→ 用户没法判断是自己填错还是服务端坏了。
     *   ★ 复用欠账那套中文映射（`DEBT_ERROR_TEXT`）+ 补上二审专属的码。
     */
    const CRITIC_CONFIG_ERROR_TEXT = Object.freeze({
        ...DEBT_ERROR_TEXT,
        'invalid-rounds': '复核轮数不对（要 1 以上的整数）',
        'invalid-timeout': '复核超时不对（要 1 秒到 10 分钟之间的秒数）',
        'invalid-model': '模型名不合法',
        'invalid-enabled': '开关的值不对',
        'missing-fields': '请求少了必填字段（模型名或复核轮数）',
        'invalid-params': '参数不合法（模型名或复核轮数不对）',
        'critic-config-rejected': '服务端不认这次修改',
        'critic-config-unavailable': '服务端现在写不了二审设置',
    });

    /**
     * 把服务端返回的错误码变成**给用户看的一句话**（纯函数，好单测）。
     *
     * @param {string} code 服务端返回的 `error` / `code`（空串 = 没拿到）。
     * @returns {string} 一句话（**带错误码** —— 报障时能直接定位）。
     */
    function criticSaveErrorText(code) {
        const key = typeof code === 'string' ? code.trim() : '';
        if (key === '') return '保存失败（服务端拒绝了，但没说是为什么）';
        const text = CRITIC_CONFIG_ERROR_TEXT[key];
        if (text === undefined) return `保存失败：${key}（服务端拒收了，原因不明）`;
        return `保存失败：${text}（${key}）`;
    }

    function buildCriticConfigRequestInit(config, rounds) {
        const source = config && typeof config === 'object' && !Array.isArray(config)
            ? config
            : { model: config, rounds };
        const text = (value) => (typeof value === 'string' ? value.trim() : '');
        // ★★ t28（用户报障「点了保存提示服务的拒绝了」的**真因之一**）：
        //   原来写 `rounds: Number(source.rounds ?? rounds)` —— 两边都取不到时 = **NaN**，
        //   而 `JSON.stringify({rounds: NaN})` 会变成 **`{"rounds":null}`** →
        //   服务端 `parseCriticConfigRequestBody` 判 `invalid-rounds` **400 拒收**。
        //   ★ 现在**永远发一个合法的正整数**（取不到就用默认值）→ 不再发 null / NaN / 0。
        const roundsRaw = Number(source.rounds ?? rounds);
        const roundsValue = Number.isFinite(roundsRaw) && Math.floor(roundsRaw) === roundsRaw && roundsRaw > 0
            ? roundsRaw
            : CRITIC_CONFIG_DEFAULT_ROUNDS;
        // ★ 二审的**单次超时**（毫秒）—— 面板上那个「超时」输入框（2026-12-04 加）。
        //   ★ 「有值才带」：老调用方没给这个键 ⇒ **请求体形状一个字不变**（服务端沿用现值）。
        //   ★ 不合法（不是正数 / 超过上限）⇒ 不带这个键（宁可沿用现值，也不发一个会被服务端拒的值）。
        const timeoutRaw = Number(source.timeoutMs);
        const timeoutMsValue = Number.isFinite(timeoutRaw) && timeoutRaw > 0 && timeoutRaw <= CRITIC_CONFIG_MAX_TIMEOUT_MS
            ? Math.floor(timeoutRaw)
            : null;
        const fallback = source.fallback && typeof source.fallback === 'object' && !Array.isArray(source.fallback)
            ? {
                provider: text(source.fallback.provider),
                model: text(source.fallback.model),
                reasoningEffort: text(source.fallback.reasoningEffort),
            }
            : null;
        // ★★ t23：路由抽取那一路（服务商 / 模型两件套）。
        // ★★ 2026-11-26：路由抽取那一路的**思考强度**（面板第四个下拉）。
        //   ★ 只有**调用方真的给了这个键**才发出去 ——
        //     老调用方没给 → 请求体形状一个字不变（服务端白名单外的字段一律拒收）。
        const routeEffortRaw = source.routeExtract && typeof source.routeExtract === 'object' && !Array.isArray(source.routeExtract)
            ? source.routeExtract.reasoningEffort
            : undefined;
        const routeExtract = source.routeExtract && typeof source.routeExtract === 'object' && !Array.isArray(source.routeExtract)
            ? {
                provider: text(source.routeExtract.provider),
                model: text(source.routeExtract.model),
                // ★ 空串也发出去：服务端据此判定「用户选的是默认」→ 回到模型默认。
                ...(routeEffortRaw === undefined ? {} : { reasoningEffort: text(routeEffortRaw) }),
            }
            : null;
        return {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                provider: text(source.provider),
                model: text(source.model),
                reasoningEffort: text(source.reasoningEffort),
                ...(fallback === null ? {} : { fallback }),
                rounds: roundsValue,
                // ★ 二审的单次超时（毫秒）：「有值才带」（老调用方不带 ⇒ 形状不变）。
                ...(timeoutMsValue === null ? {} : { timeoutMs: timeoutMsValue }),
                // ★★★ task-7（用户报障「只有代码判断那个地方打不了✓」的**真因**）：
                //   设置页里「审法」那个二选一控件（两个选项按钮）的点击回调
                //   把 enabled 交给 submitCritic，但**这个请求体构造器把 enabled 白名单掉了**
                //   —— 服务端压根没收到这个字段 ⇒ 按旧值存 ⇒ 回包里的 enabled 还是旧值
                //   ⇒ 面板把受控复选框重画回未勾（✓ 一闪就没了 = 「打不了✓」）。
                //   服务端白名单里**有** enabled（src/state-route.js 的 allowed 列表），
                //   这里也得带上。★「有值才带」：调用方没给 enabled 时**不发**这个键
                //   （老行为一个字不变 —— 服务端沿用当前值）。
                ...(typeof source.enabled === 'boolean' ? { enabled: source.enabled } : {}),
                ...(routeExtract === null ? {} : { routeExtract }),
            }),
        };
    }

    /**
     * 路由抽取（目标卡抽取）的**默认**服务商 / 模型。
     *
     * ★ 与服务端 `src/goal-card.js` 的 `CARD_DEFAULT_PROVIDER` / `CARD_DEFAULT_MODEL`
     *   是同一份真相（面板是**独立打包**的单文件，没有 import —— 只能各留一份；
     *   改一处就要改另一处，`test/panel.test.mjs` 里有双实现一致性用例钉住它）。
     * ★★★ 2026-11-25（task-25 第 4 条）改口径：**默认跟随二审主模型** ——
     *   用户原话：「改成默认值是主模型（你带代码的默认就行，不要动我现在的）」。
     *   这两个常量现在只是**最后一道兜底**（二审主模型与 profile 的 card 配置都没值时才用）：
     *   **DSH 已配置的硅基流动免费模型** `siliconflow` / `Qwen/Qwen3-8B`
     *   （实测 83% 准确 / 827ms，见 README「模型选型」一节）。
     *   ★ **不迁移、不覆盖**用户已保存的 `critic-config.json` 里的 `routeExtract`。
     */
    const ROUTE_EXTRACT_DEFAULT_PROVIDER = 'siliconflow';
    const ROUTE_EXTRACT_DEFAULT_MODEL = 'Qwen/Qwen3-8B';

    /**
     * 路由抽取模型的**两个来源**（面板下拉）。
     *
     * ★ 契约第 10 条 m2：模型后端定稿为两种 —— `dsh-builtin`（含 siliconflow 免费模型）/
     *   `local-model`（本地权重，数据不出机器）。
     *   · `dsh-builtin` → 从 **DSH 的模型清单**里选（选项来自清单，**不硬编码**）；
     *   · `local-model` → 清单里没有的本地权重 → **手填**服务商与模型名。
     */
    const ROUTE_EXTRACT_SOURCES = Object.freeze([
        { id: 'dsh-builtin', label: 'DSH 已配置模型' },
        { id: 'local-model', label: '自定义服务商' },
    ]);

    /**
     * 路由抽取那一路的**来源**（纯函数，好单测）。
     *
     * ★ 口径：**不另存一份真相** —— 按当前选中的 provider+model 推：
     *   在 DSH 的模型清单里 → `dsh-builtin`；不在 → `local-model`。
     * ★ 清单读不到（空清单）→ 一律按 `dsh-builtin`（那时下拉是禁用的，
     *   猜「本地模型」只会让用户以为自己的模型不见了）。
     *
     * @param {{provider?: string, model?: string}} route 当前选中的服务商与模型。
     * @param {Array<object>} options modelOptionsOf 的结果。
     * @returns {string} 'dsh-builtin' | 'local-model'
     */
    function routeExtractSourceOf(route, options) {
        const list = Array.isArray(options) ? options : [];
        const provider = typeof route?.provider === 'string' ? route.provider.trim() : '';
        const model = typeof route?.model === 'string' ? route.model.trim() : '';
        if (list.length === 0) return 'dsh-builtin';
        if (provider === '' || model === '') return 'dsh-builtin';
        const found = list.find((option) => option.provider === provider && option.model === model);
        return found === undefined ? 'local-model' : 'dsh-builtin';
    }

    /**
     * 一条「模型路线」的**可选项**（纯数据：服务商 / 模型 / 思考强度）。
     *
     * ★ 为什么强度是**这个模型自己的**：清单里每个模型各自带 `efforts` ——
     *   换个模型强度就不一样，所以强度下拉必须跟着 provider+model 走。
     * ★ 该模型**没有**强度选项时，下拉**整个不渲染**（不给无效选项）。
     *
     * ★★ 2026-11-26（设置页拆三张卡）：原来这个函数是 `createGoalPanel` 里的**局部** const，
     *   只有「二审」那张大卡用得到；现在「抽取模型」卡（模块级的独立工厂）也要用同一套算法，
     *   所以提到**模块级**（两边共用一份真相 —— 两张卡的「换服务商 → 模型跟着换」必须一样）。
     *
     * @param {{provider: string, model: string}} route 当前选中的服务商与模型。
     * @param {Array<object>} options modelOptionsOf 的结果。
     * @returns {{providerIds: string[], modelIds: string[], efforts: string[]}}
     */
    function routeChoices(route, options) {
        const list = Array.isArray(options) ? options : [];
        const current = route && typeof route === 'object' ? route : { provider: '', model: '' };
        const providerIds = [];
        for (const option of list) {
            if (option.provider !== '' && !providerIds.includes(option.provider)) providerIds.push(option.provider);
        }
        const modelIds = [];
        for (const option of list) {
            if (option.provider !== current.provider) continue;
            if (option.model !== '' && !modelIds.includes(option.model)) modelIds.push(option.model);
        }
        return { providerIds, modelIds, efforts: effortsOf(list, current.provider, current.model) };
    }

    /**
     * 二审设置**卡片**的模型（页签顶部那张常驻卡片，默认展开）。
     *
     * ★ 读不到二审状态（critic 服务不可用 / 配置读不出来）→ `available=false`，
     *   卡片显示「未启用 / 读不到」—— **不空白、不崩**（用户外部输入第 5 条）。
     *
     * @param {any} critic 状态路由给的已解析二审状态。
     * @returns {{available: boolean, enabled: boolean, provider: string, model: string, reasoningEffort: string, fallback: {provider: string, model: string, reasoningEffort: string}, rounds: number, routeExtract: {provider: string, model: string}, statusText: string}}
     */
    function formatCriticCard(critic) {
        const source = isPlainObject(critic) ? critic : null;
        if (!source) {
            return {
                available: false,
                enabled: false,
                provider: '',
                model: '',
                reasoningEffort: '',
                fallback: { provider: '', model: '', reasoningEffort: '' },
                rounds: 0,
                // ★ 二审的**单次超时**（毫秒）—— 面板上那个「超时」输入框的当前值。
                //   读不到状态 ⇒ 0（= 没有可显示的值，控件会显示默认值 120000）。
                timeoutMs: 0,
                // ★★ t23：路由抽取那一路**独立**（读不到时也给出默认，别让人以为没配）。
                routeExtract: {
                    provider: ROUTE_EXTRACT_DEFAULT_PROVIDER,
                    model: ROUTE_EXTRACT_DEFAULT_MODEL,
                },
                statusText: '未启用 / 读不到',
            };
        }
        // ★ 2026-11-23 甲方案：默认**不调模型**。客户端也必须是「没明确打开就当关」，
        //   否则界面上会显示「审法：加上大模型复核」而服务端其实没调 —— 两边说法打架。
        const enabled = source.enabled === true;
        const model = typeof source.model === 'string' ? source.model.trim() : '';
        const provider = typeof source.provider === 'string' ? source.provider.trim() : '';
        const reasoningEffort = typeof source.reasoningEffort === 'string' ? source.reasoningEffort.trim() : '';
        const rounds = Number(source.rounds);
        const whole = Number.isFinite(rounds) && rounds > 0 ? Math.floor(rounds) : 0;
        // ★ 二审的**单次超时**（毫秒）：服务端给的原值（2026-12-04 加的设置项）。
        //   读不到 / 不合法 ⇒ 回落默认 120 秒（别给用户看一个 0）。
        const timeoutRaw = Number(source.timeoutMs);
        const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0 && timeoutRaw <= CRITIC_CONFIG_MAX_TIMEOUT_MS
            ? Math.floor(timeoutRaw)
            : CRITIC_CONFIG_DEFAULT_TIMEOUT_MS;
        const fallbackSource = isPlainObject(source.fallback) ? source.fallback : {};
        // ★★ t23：路由抽取（目标卡抽取）那一路 —— **独立于**二审那组。
        const routeSource = isPlainObject(source.routeExtract) ? source.routeExtract : {};
        const routeProvider = typeof routeSource.provider === 'string' ? routeSource.provider.trim() : '';
        const routeModel = typeof routeSource.model === 'string' ? routeSource.model.trim() : '';
        // ★★ 2026-11-25（task-25 第 4 条）：服务端没给（老配置 / 没配过）→ **跟随二审主模型**
        //   （用户原话：「改成默认值是主模型」）；二审主模型自己也没值才回落到常量。
        const routeExtract = {
            provider: routeProvider !== '' ? routeProvider : (provider !== '' ? provider : ROUTE_EXTRACT_DEFAULT_PROVIDER),
            model: routeModel !== '' ? routeModel : (model !== '' ? model : ROUTE_EXTRACT_DEFAULT_MODEL),
        };
        // ★★ 2026-11-26：抽取模型那一路的**思考强度**（面板第四个下拉）。
        //   ★ 空串**不写进这个键** —— 服务端没给就一个键都不多（老断言的形状一个字不变）。
        const routeEffort = typeof routeSource.reasoningEffort === 'string' ? routeSource.reasoningEffort.trim() : '';
        if (routeEffort !== '') routeExtract.reasoningEffort = routeEffort;
        return {
            available: true,
            enabled,
            provider: provider !== '' ? provider : 'deepseek-account',
            model: model !== '' ? model : 'deepseek-flash',
            reasoningEffort,
            fallback: {
                provider: typeof fallbackSource.provider === 'string' ? fallbackSource.provider.trim() : '',
                model: typeof fallbackSource.model === 'string' ? fallbackSource.model.trim() : '',
                reasoningEffort: typeof fallbackSource.reasoningEffort === 'string'
                    ? fallbackSource.reasoningEffort.trim()
                    : '',
            },
            rounds: whole > 0 ? whole : 10,
            // ★ 二审的**单次超时**（毫秒）—— 面板上那个「超时」输入框的当前值。
            timeoutMs,
            routeExtract,
            statusText: enabled ? '开启' : '关闭',
        };
    }

    // ── 看板目标状态（进行中 / 已完成 / 已暂停） ─────────────────────────────────

    /**
     * ★★★ 0.5.3（第二块）：面板上那句「**等你确认完成**」。
     *
     * ★ 为什么要有：0.5.3 起模型调 complete 只是**申请完成** ⇒ 目标状态**仍是「进行中」**，
     *   但它在**等你点头**（自动续跑已经暂停了）。面板只显示「进行中」的话，
     *   用户看到的与实际发生的**对不上**（看着还在跑，其实停着等他）⇒ 要有一句人话。
     *
     * ★ 判据（**读账本里那一条**，不另算一套）：最新一条 `complete-requested`
     *   的 `request.status === 'pending'` ⇒ 还在等（返回提示语）；
     *   否则（declined / 没有申请）⇒ 空串（不显示）。
     *   ★ 权威是**账本条目本身**（面板只是读者）—— 与 ledger.js 的 completionRequestOf 同一把尺。
     */
    const COMPLETION_PENDING_HINT = '等你确认完成';

    /**
     * 这个目标**是不是在等你确认完成**（面板上要显示的那句人话；没有就返回空串）。
     *
     * @param {any[]} entries 账本条目（时间正序）。
     * @returns {string} 提示语或空串。
     */
    function completionPendingHintOf(entries) {
        const list = Array.isArray(entries) ? entries : [];
        for (let i = list.length - 1; i >= 0; i -= 1) {
            const entry = list[i];
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
            const kind = String(entry.kind ?? '');
            // ★★★ 0.5.3 第三轮（· F-B）：**与权威读侧 ledger.js 的 completionRequestOf 同一把尺** ——
            //   遇到 `complete`（已确认完成）或 `restart`（已恢复）⇒ **立刻不显示**
            //   （再往前翻到更早那条 pending 就会在「已完成 / 已恢复」的目标上挂着「等你确认完成」）。
            if (kind === 'complete' || kind === 'restart') return '';
            if (kind !== 'complete-requested') continue;
            const request = entry.request && typeof entry.request === 'object' && !Array.isArray(entry.request)
                ? entry.request
                : null;
            return String(request?.status ?? '') === 'pending' ? COMPLETION_PENDING_HINT : '';
        }
        return '';
    }

    /**
     * 目标状态的**唯一真相**：状态 → 中文文案 + 宿主配色变量。
     *
     * ★ 为什么用 CSS 变量而不是硬编码颜色：宿主有明暗两套主题，
     *   硬编码颜色在暗色主题下会瞎（面板里已经有一条「不许硬编码颜色」的用例）。
     * ★ 三个状态对应三个语义色：进行中 = business（常态）/ 已完成 = success / 已暂停 = warn。
     */
    const GOAL_STATUS_BADGES = Object.freeze({
        active: {
            state: 'active',
            text: '进行中',
            color: 'var(--dsw-alias-state-business-primary)',
        },
        complete: {
            state: 'complete',
            text: '已完成',
            color: 'var(--dsw-alias-state-success-primary)',
        },
        paused: {
            state: 'paused',
            text: '已暂停',
            color: 'var(--dsw-alias-state-warn-primary)',
        },
        // ★★ 2026-11-25（用户报障：session-0f49fc3a「又完全没建目标和里程碑」）：
        //   「还没有目标」是一个**真实存在的状态**，不是「状态不认识」。
        //   以前它被下面的兜底吞成了 active ⇒ 面板显示「进行中」，用户以为建好了。
        //   配色用中性灰（不是 business 蓝）：它既不是「在推进」，也不是「出了事」。
        none: {
            state: 'none',
            text: '还没建目标',
            color: 'var(--dsw-alias-label-secondary)',
        },
    });

    /**
     * 把服务端给的**目标状态**整理成面板能直接用的东西（字段不可信 → 逐个检查）。
     *
     * ★ 没有状态 / 状态不认识 → 按「进行中」处理（面板照常显示，不空白、不崩）。
     * ★★ 例外（2026-11-25）：`none`（服务端明确说「还没有目标」）**必须原样透传**，
     *   绝不能被上面那条兜底吞成「进行中」——否则整条修复在客户端就被抵消掉了。
     *
     * @param {any} goalStatus 状态路由给的 goalStatus。
     * @returns {{state: string, text: string, color: string, at: number|null, reason: string, by: string, source: string, completedAtText: string}}
     */
    function formatGoalStatus(goalStatus) {
        const source = isPlainObject(goalStatus) ? goalStatus : null;
        const state = source && GOAL_STATUS_BADGES[source.state] ? source.state : 'active';
        const badge = GOAL_STATUS_BADGES[state];
        const at = source && source.at !== null && source.at !== undefined && Number.isFinite(Number(source.at))
            ? Number(source.at)
            : null;
        const reason = typeof source?.reason === 'string' ? source.reason : '';
        const by = typeof source?.by === 'string' && source.by !== '' ? source.by : 'unknown';
        const origin = typeof source?.source === 'string' && source.source !== '' ? source.source : 'ledger';
        return {
            state,
            text: badge.text,
            color: badge.color,
            at,
            reason,
            by,
            // 「ledger」= 看板自己记的；「native」= 原生目标那边反过来的（账本没被改写）。
            source: origin,
            completedAtText: at !== null ? formatEntryTime(at) : '',
        };
    }

    // ── 原生目标（DSH goals 服务）状态 ───────────────────────────────────────────

    /**
     * 把原生目标的当前状态整理成**可显示**的一行（字段不可信 → 逐个类型检查）。
     *
     * ★ 没有 goals 服务 / 没有原生目标 → `hasState=false` → 面板**整段不渲染**
     *   （不是显示空值、也不是显示「—」）。
     *
     * @param {any} nativeGoal 状态路由给的 nativeGoal。
     * @returns {{hasState: boolean, mismatch: boolean, phase: string, roundsStarted: number, activation: string, text: string, boardObjective: string, nativeObjective: string}}
     */
    function formatNativeGoalStatus(nativeGoal) {
        const source = isPlainObject(nativeGoal) ? nativeGoal : null;
        if (!source) {
            return {
                hasState: false,
                mismatch: false,
                phase: '',
                roundsStarted: 0,
                activation: '',
                text: '',
                boardObjective: '',
                nativeObjective: '',
            };
        }
        const phase = typeof source.phase === 'string' ? source.phase : '';
        const roundsStarted = Number.isFinite(Number(source.roundsStarted)) ? Number(source.roundsStarted) : 0;
        const activation = typeof source.activation === 'string' ? source.activation : '';
        const mismatch = source.mismatch === true;
        const parts = [];
        if (phase !== '') parts.push(phase);
        if (roundsStarted > 0) parts.push(`已跑 ${roundsStarted} 轮`);
        return {
            hasState: phase !== '' || roundsStarted > 0 || activation !== '',
            mismatch,
            phase,
            roundsStarted,
            activation,
            // 折叠行那一行：例如「引擎 active · 已跑 3 轮」。
            text: parts.length > 0 ? `引擎 ${parts.join(' · ')}` : '',
            boardObjective: typeof source.boardObjective === 'string' ? source.boardObjective : '',
            nativeObjective: typeof source.nativeObjective === 'string' ? source.nativeObjective : '',
        };
    }

    /**
     * 「同步目标」按钮所在的插槽：**输入框上方的整宽条目区**（`conversation.input.dock`）。
     *
     * ★ 为什么在 dock 而不是 input.left（用户拍板）：
     *   浮动/portal 那套方案被否了（「你这个浮动的太不稳定了」），改为**原生布局槽位**：
     *   在六个候选里用户选了「原生目标横幅正上方」—— 原生目标横幅（同插槽 id=goal、order=10）
     *   就在这个槽里，我们的按钮取 **order=9**，正好落在它**正上方**、紧贴着。
     */
    const GOAL_SYNC_SLOT = 'conversation.input.dock';

    /** 「同步目标」按钮在插槽里的 id。 */
    const GOAL_SYNC_BUTTON_ID = 'dsh-goal-contract-sync';

    /**
     * 会话级开关的写入路由（服务端同源才收）。
     *
     * ★ 同样**不带前导斜杠**：写路由也是 `/api/` 下的路径，
     *   否则桌面版会被协议闸 403（跟读路由同一个坑）。
     */
    const NATIVE_SYNC_ROUTE_PATH = 'api/dsh-goal-contract/native-sync';

    /**
     * 四态的**唯一真相**：稳定标识 + 图标名 + 中文兜底文案 + aria 状态语义。
     *
     * ★ 为什么把「图标名」也放进数据里（而不是写在渲染代码里）：
     *   渲染层只按 `icon` 画图、测试只按 `icon` / `state` 断言 ——
     *   谁都不用靠颜色猜状态（明暗主题下颜色还会变）。
     */
    const SYNC_BUTTON_STATES = {
        idle: {
            state: 'idle',
            icon: 'sync',
            // ★★ 2026-11-25（task-25 第 6 条）：文案按**三态**说人话 ——
            //   「已创建目标，点此开启同步」比「追踪目标设为本会话目标」短，也说清了现在能点什么。
            //   （用户原话：「已创建目标，点击同步触发目标推进」——太长，这里取更短的一句。）
            text: '已创建目标，点此开启同步',
            aria: '本会话已创建目标，点此开启同步（把目标同步到 DSH 原生目标）',
            localeKey: 'sync.goal',
        },
        // ★★ 2026-11-25（task-25 第 6 条）第三态：**本会话还没有目标 / 里程碑**。
        //   用户原话：「在创建目标和里程碑前，这个『追踪目标为本会话目标』按钮改成『未创建目标』。」
        //   ★ 这一态**不许假装能同步**：点了要引导去建目标（见按钮的 onClick 与旁边的引导语）。
        'no-goal': {
            state: 'no-goal',
            icon: 'warn',
            text: '未创建目标',
            aria: '本会话还没有目标或里程碑，先在「目标契约」里声明目标，再回来开启同步',
            localeKey: 'sync.nogoal',
        },
        synced: {
            state: 'synced',
            icon: 'check',
            text: '已同步',
            aria: '本会话的目标已同步到 DSH 原生目标',
            localeKey: 'sync.done',
        },
        // ★★ 2026-11-25（用户报障「『无法同步』一闪而过」）：第 0 态 —— **还没读到状态**。
        //   首帧渲染 / 请求还在路上时 state 还是 null，原来会被判成 unavailable ⇒ 闪一下「无法同步」。
        //   「不知道」和「宿主不支持」是两件事，必须分开显示。
        //   ★ 中性色、不可点：这只是一个短暂的过渡态。
        loading: {
            state: 'loading',
            icon: 'sync',
            text: '读取中…',
            aria: '正在读取本会话的同步状态，请稍候',
            localeKey: 'sync.loading',
        },
        unavailable: {
            state: 'unavailable',
            icon: 'warn',
            text: '无法同步',
            aria: '宿主没有 goals 服务，没法把目标同步到 DSH 原生目标',
            localeKey: 'sync.unavailable',
        },
        // ★ 第四态：**开关还开着，但 DSH 原生目标已经不在了**（被标成完成、或被外部删掉）。
        //   这时按钮不能继续写「已同步」——用户要看见的是「目标没了」，好去把它补回来。
        //   ★ 注意：补回来要**连点两下**（第一下 toggle 只是关开关，第二下才真重建）⇒ 文案不许说「点一下补回来」。
        //   图标复用 'warn'（与 unavailable 同一个警告三角：两者都是「有 trouble」）。
        lost: {
            state: 'lost',
            icon: 'warn',
            text: '同步丢了',
            aria: '开关还开着，但 DSH 原生目标已经不在了（可能被标成完成、或被外部删掉），要连点两下才能重新同步补回来',
            localeKey: 'sync.lost',
        },
        // ★ 2026-11-23 用户报障「目标一完成了，按钮还显示同步丢了」：
        //   目标的**生命周期**（在推进 / 已完成 / 被暂停）必须能表达出来，
        //   不能只表达「链接还在不在」。
        done: {
            state: 'done',
            icon: 'check',
            text: '已完成',
            aria: '本会话的目标已经完成（原生目标也收尾了），不需要再同步',
            localeKey: 'sync.finished',
        },
        // ★★★ 0.5.3 真机修复（t24）：**申请完成、等你确认**（账本里有一条待你点头的完成申请）。
        //   这时目标仍是「进行中」、自动续跑暂停：既不是「已完成」（你还没点确认），也不是「推进中」
        //   （它停着等你）⇒ 单独一态。文案与面板那句「等你确认完成」是同一个词（同一个口径）。
        awaiting: {
            state: 'awaiting',
            icon: 'sync',
            text: '等你确认完成',
            aria: '目标在等你确认完成：你点了确认才会真的结案；等你确认期间自动续跑已暂停',
            localeKey: 'sync.awaiting',
        },
        paused: {
            state: 'paused',
            icon: 'warn',
            text: '同步已暂停',
            // ★ t24：暂停也可能来自**账本侧**（等你拍板的 pause）—— 不只原生目标暂停/阻塞。
            aria: '目标已暂停（等你拍板，或原生目标被暂停/阻塞了），同步没结束，恢复目标后会继续',
            localeKey: 'sync.paused',
        },
    };

    /**
     * 按钮旁**常驻**的说明行（11px 灰字；不依赖 tooltip）。
     *
     * ★ 为什么要有它（用户三轮反馈里最实在的一条）：
     *   「同步目标」这四个字看不出**同步什么、同步到哪**；改成
     *   「追踪目标设为本会话目标」之后，主谓宾清楚了，但**副作用**还是没人知道 ——
     *   点下去之后 DSH 底部的「进行中目标」会跟着变，这正是用户最想确认的那件事。
     *   tooltip 要悬停才看得到，用户点完就走了 → 说明行必须**一直都在**。
     *
     * ★ 文案逐字固定（测试按字断言）：写错一个字就是假红/假绿。
     */
    const SYNC_BUTTON_HINT = '打开后，底部的『进行中目标』会跟随目标契约内动态更新的目标，并自动继续往下推进。每次更新目标会有弹窗提醒';

    /**
     * 「本会话还没有目标」时的**引导语**（task-25 第 6 条）。
     *
     * ★ 用户原话：「在创建目标和里程碑前，这个『追踪目标为本会话目标』按钮改成『未创建目标』。」
     *   这一态**不许假装能同步**：按钮写「未创建目标」，旁边这句话说清下一步该干什么。
     */
    const SYNC_NO_GOAL_HINT = '本会话还没有目标：先在「目标契约」页签里声明目标和里程碑，再回来点这个按钮开启同步。';

    /**
     * 「数据源不可用」提示（拿不到宿主投影 `goalContract` 时显示）。
     *
     * ★ 为什么要有这句：客户端改成**订阅投影**（不轮询）之后，
     *   拿不到投影 = 拿不到实时数据 —— 界面必须**如实说**，不能让用户以为数据是新鲜的。
     *   ★ 降级时 console **只 warn 一次**（模块级布尔量当闸），不刷屏、不重试。
     */
    const PROJECTION_UNAVAILABLE_HINT = '数据源不可用：拿不到宿主的目标投影，不会自动刷新（也不轮询）——重新打开会话或稍后再看。';

    /**
     * 同步结果**原因码** → 人话（服务端也会给一份 `syncMessage`，这里是兜底）。
     *
     * ★ 服务端给的那份优先（`syncMessage`）；这份表是「服务端没给」时的兜底，
     *   两边口径一致（同一批原因码）。
     */
    const SYNC_REASON_TEXT = Object.freeze({
        'no-contract': '还没声明目标，无法同步',
        'empty-objective': '目标内容是空的，无法同步',
        'not-root-agent': '子代理会话不建原生目标',
        'same-objective': '原生目标已经是这个目标了',
        'disabled': '同步开关已关闭',
        'switch-off': '已关闭同步',
        'sync-unavailable': '原生目标同步通道不可用',
        'no-native-goal': '原生目标不存在',
        'native-goal-complete': '原生目标已完成，已重新建一个',
        'native-goal-stopped': '原生目标已暂停或阻塞，已更新并恢复',
        'objective-changed': '目标文本变了，已更新原生目标',
    });

    /**
     * 「同步目标」写路由回的真实结果 → 按钮该怎么显示（**纯函数**）。
     *
     * ★ 这就是用户真机反馈那条的修复点：
     *   「我点了同步目标，它就直接显示已同步，它不会挂一个 DSH 原生的目标横幅出来」
     *   —— 以前按钮只看**开关**，开关一开就写「已同步」，哪怕原生目标根本没建起来。
     *   现在按钮看**这次同步的真实结果**：
     *     - created / edited / edited-resumed → 成功（「已同步」由四态那一套给）；
     *     - skipped / degraded → **显示原因**（不许假称已同步）；
     *     - disabled（关开关）→ 不是失败，按开关的四态走；
     *     - 原生目标**已经在**（nativeGoal 存在）→ 横幅就挂着，
     *       不用失败理由盖掉「已同步」。
     *
     * @param {any} outcome 写路由回的结果（{status, reason, message}）。
     * @param {boolean} [nativeGoalPresent] 原生目标**现在存在**吗（存在 → 横幅已挂）。
     * @returns {{text: string, detail: string, tooltip: string}|null} null = 不用覆盖四态。
     */
    function formatSyncOutcome(outcome, nativeGoalPresent = false) {
        if (!isPlainObject(outcome)) return null;
        const raw = String(outcome.status ?? '').trim();
        if (raw === '') return null;
        // 关开关不是失败（按四态走：开关关 → 「同步目标」）。
        if (raw === 'disabled' || raw === 'switch-off') return null;
        // 成功 → 不用失败理由覆盖（「已同步」由四态那一套给）。
        if (raw === 'created' || raw === 'edited' || raw === 'edited-resumed') return null;
        // 原生目标已经在 → 横幅就挂着，不该说「没同步」。
        if (nativeGoalPresent === true) return null;
        // ★ 认不出的状态 → 按**降级**处理（与服务端 describeNativeSyncOutcome 同一口径）：
        //   绝不许把看不懂的结果默默当成「已同步」。
        const status = ['skipped', 'degraded'].includes(raw) ? raw : 'degraded';
        const reason = String(outcome.reason ?? '').trim();
        const message = typeof outcome.message === 'string' ? outcome.message.trim() : '';
        const fallback = SYNC_REASON_TEXT[reason]
            ?? (status === 'degraded' ? '原生目标联动降级' : '未同步到原生目标');
        const text = message !== '' ? message : fallback;
        const detail = reason !== '' ? `${text}（${reason}）` : text;
        return {
            text,
            detail,
            tooltip: `${text} · 同步开关已写入，但原生目标没有真的建起来`
                + ' · 关掉只停止后续同步，不会删除已建好的原生目标',
        };
    }

    /**
     * 把会话级同步开关整理成按钮的四态。
     *
     * ★ 四态口径：
     *   - 不可用（宿主没有 goals 服务 / 刚才那次写入失败）→ 「无法同步」＋警告图标；
     *   - 已开 → 「已同步」＋对勾图标；
     *   - 没开 → 「同步目标」＋循环/同步图标；
     *   - **开着但原生目标已经不在** → 「同步丢了」＋警告图标（判定见下面的 `syncKnown`）。
     * ★ ★ 但**光看开关不够**：开关开着不代表原生目标真建起来了。
     *   所以第 5 个参数把**这次同步的真实结果**带进来：
     *   失败（skipped / degraded）→ 显示**真实原因**，绝不显示「已同步」。
     * ★ tooltip 都要说清**为什么**，尤其要说清「关掉只停止后续同步，不删除已建的目标」。
     * ★ 图标与文案**同一份数据**出（`icon` / `text` / `state`）：切状态时不会只变一半。
     *
     * @param {any} nativeSync 状态路由给的 nativeSync。
     * @param {boolean} [failed] 刚才那一次写入是不是失败了（失败 → 显示「无法同步」，但状态保留）。
     * @param {any} [translate] locale 的 translate 函数（没有 → 用中文兜底文案）。
     * @param {any} [loadFailure] 取数失败的诊断（会话 id / 请求地址 / 状态码或错误文本 /
     *   **服务端给的错误码**）。
     *   给了 → tooltip 与 aria-label 都要说清**为什么读不到**（不再只有一句「宿主没有 goals 服务」），
     *   并且**带上服务端错误码**（403 也有好几种原因，光有状态码没法定位）。
     * @param {any} [sync] 同步现场（{ outcome, nativeGoal, entries, contractCompleted, contractPending }）：
     *   `outcome` = 这次同步的真实结果（写路由回的，或状态里带的 lastSync）；
     *   `nativeGoal` = 原生目标当前状态（存在 → 横幅已经挂着）；
     *   `entries` = 账本条目（状态载荷里的 `entries`）—— 用来认「申请完成、等你确认」
     *   （pending 的完成申请；读法与面板那句「等你确认完成」同一把尺 completionPendingHintOf，
     *   与 ledger.completionRequestOf 同口径：遇 complete / restart 立刻不算 pending）。
     *   `contractCompleted` = **契约侧的验收是不是全勾完了**（{@link formatContractCompletion}）。
     *   ★★★ 0.5.3 真机修复（t24）：**它不再单独算「已完成」** —— 0.5.3 起完成要用户确认：
     *   验收全勾完只是「活干完了」，还要模型申请完成、你点确认（账本写 complete）。
     *   ⇒ 只有 `nativeSync.goalState`（服务端按全量账本 reduceGoalState 归约）是 `complete` 时
     *   按钮才写「已完成」；`contractCompleted` 仅在**账本状态未知**（老调用方没传 goalState）时兜底。
     *   `contractPending` = 账本说 complete、可当前契约还有没勾完的验收（收尾后又追加了里程碑）⇒
     *   不算完成（task-16 的「phase 是历史、契约是现在」防线保留）。
     *   ★ 这个参数**可以不传**（老调用方）：不传 = 不知道原生目标还在不在，
     *     只能按开关判定，**绝不会被误判成「同步丢了」**；
     *     传了才按 `hasOwnProperty('nativeGoal')` 作数：键在且值是对象 = 原生目标在，
     *     键在但值为 null = 原生目标没了 → 「同步丢了」。
     * @returns {{available: boolean, enabled: boolean, failed: boolean, problem: boolean, state: string, icon: string, text: string, tooltip: string, ariaLabel: string}}
     *   state ∈ loading | unavailable | no-goal | idle | done | awaiting | paused | lost | synced。
     */
    function formatSyncButtonState(nativeSync, failed = false, translate = null, loadFailure = null, sync = null, hasGoal = null) {
        const source = isPlainObject(nativeSync) ? nativeSync : null;
        // ★★ 2026-11-25（用户报障「无法同步一闪而过」）：**「还没读到」≠「宿主不支持」。**
        //   原来 source 为 null（首帧 / 请求还在路上）时 available 直接是 false
        //   ⇒ 面板一闪「无法同步」，数据到了才恢复。改成三态：
        //     · source 为 null      → **不知道**（下面显示「读取中…」，不下判断）
        //     · available === false → 宿主确实没有 goals 服务（这才是「无法同步」）
        const sourceReady = source !== null;
        const available = sourceReady ? source.available !== false : true;
        const enabled = source ? source.enabled === true : false;
        const broken = failed === true;
        const syncInfo = isPlainObject(sync) ? sync : null;
        // ★ 原生目标**读回来的那份**现在在不在（在 → 横幅已经挂着，任何失败理由都不该盖掉「已同步」）。
        const nativeGoalPresent = syncInfo ? isPlainObject(syncInfo.nativeGoal) : false;
        // ★ 这次同步的**真实结果**：优先用刚写回来的，没有就用状态里带的最后一次结果。
        const outcome = syncInfo && isPlainObject(syncInfo.outcome)
            ? syncInfo.outcome
            : (source && isPlainObject(source.lastSync) ? source.lastSync : null);
        // ★★★ 2026-11-26（用户报障「本会话从未开启原生目标同步，按钮却写『同步丢了』」）：
        //   **这次同步刚成功** ⇒ DSH 原生目标**已经建好了**（服务端刚建/刚改完就回了 created/edited）。
        //   客户端手里那份读数（`sync.nativeGoal`）还是**旧的 null** ——
        //   横幅那处的 nativeGoal 只在挂载时取一次，开关写成功之后**没有重新读回**。
        //   ⇒ 此刻的 null 是**过期读数**，**不是「目标没了」**：
        //   把它当「没了」，就会把「刚同步成功」误报成「同步丢了」——
        //   用户看到的就是「同步根本没开起来，却被说成『丢了』」。
        //   ★ 「不知道」≠「过期」≠「没了」—— 这三个必须分开（这里踩过第三次）。
        const syncSucceeded = outcome !== null
            && ['created', 'edited', 'edited-resumed'].includes(String(outcome.status ?? '').trim());
        // ★ 原生目标**还活着**（读回时在，或者刚被这次同步建好）。
        const nativeGoalAlive = nativeGoalPresent || syncSucceeded;
        // ★ 失败 → 用**真实原因**覆盖四态（不许假称「已同步」）。
        const problem = formatSyncOutcome(outcome, nativeGoalAlive);
        // ★ 「原生目标还在不在」**只有调用方真的带了这个字段才作数**：
        //   `sync` 参数有两个调用点 —— 横幅那处带 `{ outcome, nativeGoal }`，
        //   面板那处（`formatSyncButtonState(state?.nativeSync)`）**根本不传 sync**。
        //   所以必须用 `hasOwnProperty` 判「键在不在」，
        //   绝不能只看 `syncInfo !== null`（那会把「只知道开关开着」的调用误判成「同步丢了」）。
        const syncKnown = syncInfo !== null && Object.prototype.hasOwnProperty.call(syncInfo, 'nativeGoal');
        // ★★★ 2026-11-26（用户报障「本会话从未开启原生目标同步，按钮却写『同步丢了』」）：
        //   **「丢了」有两个前提**，缺一不可：
        //     ① **开关还开着**（`enabled`）—— 开关没开时，原生目标不在只是「还没同步过」，
        //        写成「同步丢了」是**莫须有的指控**（用户原话：我从来没开过同步）；
        //     ② **原生目标确实不在**（`syncKnown` 且读回时不是对象、也不是刚被这次同步建好）。
        //   ★★ 前提①写进判据**本身**（而不是只靠外层那层三元挡一下）：
        //   tooltip / aria / 将来任何新增读数都直接读 nativeGoalLost ——
        //   前提漏在别处，就会再冒出同一个假报。
        const nativeGoalLost = enabled && syncKnown && !nativeGoalAlive;
        // ★★ 2026-11-23（用户报障）：**目标走到哪一步**也要参与判定，不能只看链接在不在。
        //   目标正常完成 → 原生目标可能被收走 → 以前一律显示「同步丢了」，把正常完成说成故障。
        const goalStateRaw = String(
            (syncInfo && syncInfo.goalState !== undefined ? syncInfo.goalState : '')
            || (source && source.goalState !== undefined ? source.goalState : '')
            || '',
        ).trim().toLowerCase();
        // ★★★ 0.5.3 真机修复（t24）· **一个决定一条路**：按钮的「目标走到哪一步」= **账本权威读侧**。
        //
        // ★ 真机报障（2026-12-16）：用户点确认 → 目标「已完成」→ 模型调 restart ⇒ 账本里
        //   `restart` state=active、已打勾的验收 13/13 一条不丢；可进度条左侧这个按钮
        //   还挂着绿色「✓ 已完成」。
        //   ★ 根因：`finished = goalDone || nativeDone || contractCompleted` —— 后两项都在
        //     **绕过账本**猜「完成了」：
        //       · contractCompleted（「所有验收条都勾完了」）—— restart 后勾选一条不丢 ⇒ 它恒为 true
        //         ⇒ 不管账本写 active，按钮都说已完成；**申请完成、等你确认**那会儿（账本还是
        //         active、自动续跑暂停）同样被它说成已完成；
        //       · nativeDone（原生目标 phase=complete）—— 原生侧收尾了、账本却还是 active
        //         （比如 restart 时没重同步成 / 别处把原生目标结了）⇒ 同样按「已完成」显示。
        //   ⇒ 现在：
        //     · **已完成 ⇔ 账本归约状态是 complete**（`nativeSync.goalState` 由服务端按全量账本
        //       `reduceGoalState` 算出 —— restart / amend / declined 之后它就是 active；
        //       见 ledger.js 的 `reduceGoalState` / `waitingHumanOf` / `completionRequestOf`）；
        //     · 原生目标 / 「验收全勾完」**都不能再把 active 改写成已完成** ——
        //       0.5.3 起真正完成要用户确认（账本写 complete），那之前的任何状态都还是「进行中」；
        //     · 账本状态**未知**（调用方没传 goalState）⇒ **不判「已完成」**（t32 中-3：删掉「退回旧口径看
        //       nativeDone / contractCompleted」的静默双轨兜底 —— 漏传 goalState 只会保守地不显示完成，
        //       不会再冒称已完成；由 synced/lost 等其它态表达）。
        //   ★ contractPending：账本说 complete、可契约里还有没勾完的验收（收尾后又追加了里程碑）——
        //     此时不算「已完成」（task-16 那道「phase 是历史、契约是现在」的防线保留）。
        const contractPending = syncInfo !== null && syncInfo.contractPending === true;
        const ledgerComplete = goalStateRaw === 'complete' || goalStateRaw === 'completed';
        const ledgerPaused = goalStateRaw === 'paused';
        const ledgerKnown = ledgerComplete || ledgerPaused || goalStateRaw === 'active';
        const goalDone = !contractPending && ledgerComplete;
        const nativeStateRaw = nativeGoalPresent
            ? String(syncInfo.nativeGoal.state ?? syncInfo.nativeGoal.status ?? '').trim().toLowerCase()
            : '';
        const nativeDone = nativeStateRaw === 'complete' || nativeStateRaw === 'completed';
        const nativePaused = nativeStateRaw === 'paused' || nativeStateRaw === 'blocked';
        // ★★ task-16 的「契约全做完」与 2026-11-23 的「原生目标收尾」都**不再是「已完成」的判据**：
        //   · 账本状态已知 ⇒ **只认账本**（上面 ledgerComplete）；
        //   · 账本状态未知（调用方没传 goalState）⇒ **不判已完成**（t32 中-3：去掉了
        //     「看 nativeDone / contractCompleted 旧口径」的兜底 —— 之前它是静默双轨，漏传就回到 t24 判错的老路）。
        const finished = ledgerKnown && goalDone;
        // ★★★ t24：**申请完成、等你确认**（pending_confirmation）—— 账本里有一条待你点头的完成申请。
        //   这时目标是「进行中」+ 自动续跑暂停（账本 waitingHumanOf.waiting=true）：
        //   既不是已完成（还没点确认），也不是推进中（停着等你）⇒ 单独一态「等你确认完成」。
        //   ★ 读法与面板那句「等你确认完成」**同一份**：completionPendingHintOf(entries)
        //     （客户端与 ledger.completionRequestOf 同口径的扫描：遇 complete / restart 立刻不算 pending）。
        //   ★ entries 由调用方从状态载荷带进来（`state.entries` / 横幅取数那份）——
        //     页面刷新后照样从账本重放，不依赖任何内存态。
        // ★★★ t32 中-4：**服务端全量权威标志优先** —— `completionPending` 由服务端按**全量账本**算好下发
        //   （buildStatePayload 的 completionPending，来自 allEntries；不受回包只留最近 200 条的裁剪影响）。
        //   只有老服务端没带这个布尔标志时，才退回扫调用方给的 entries（同一把尺 completionPendingHintOf）。
        const completionEntries = syncInfo !== null && Array.isArray(syncInfo.entries) ? syncInfo.entries : null;
        const completionPendingFlag = syncInfo !== null && typeof syncInfo.completionPending === 'boolean'
            ? syncInfo.completionPending
            : null;
        const awaitingConfirmation = !finished && (completionPendingFlag !== null
            ? completionPendingFlag
            : (completionEntries !== null && completionPendingHintOf(completionEntries) !== ''));
        // ★★★ t24：**原生目标已收尾、账本却说目标还在进行中**（错位：restart 没重同步成 / 别处把原生目标结了）。
        //   这时同步那条线其实已经走不动了（原生目标不会再往前推）—— 不能再说「已同步」，更不是「已完成」；
        //   如实报「同步丢了」（提示里本来就写着「可能被标成完成」—— 点两下重新同步把它补回来）。
        const nativeGoalSpent = enabled && syncKnown && nativeDone && !finished;
        const syncBroken = nativeGoalLost || nativeGoalSpent;
        // ★★ 2026-11-24（用户报障）：「已同步」之后目标**一次都没跑过**，界面却写「推进中」。
        //   真机读数：nativeGoal = { phase: 'active', activation: 'armed', roundsStarted: 0 }
        //   —— `resume()` 只是把引信重新装好（解除暂停），**不会打出第一轮**；
        //   真正跑轮的是宿主自己的 round driver，它没被触发过，所以 roundsStarted 一直是 0。
        //   ★ 判据取 `roundsStarted === 0`：目标在、没完成、却一轮没跑 = **还没真正启动**。
        //     此时说「推进中」是假话（用户在等，机器没动）。
        //   ★★ 「不知道」≠「是 0」—— 和上面 nativeGoalPresent 同一个教训（这里踩过第二次）：
        //     少数字段的调用方（老测试夹具 `{ nativeGoal: { id: 'x' } }`）根本不会带这个键，
        //     直接当 0 会把「已同步」误降成「待启动」。所以必须用 hasOwnProperty 判**键在不在**。
        const nativeRoundsKnown = nativeGoalPresent
            && Object.prototype.hasOwnProperty.call(syncInfo.nativeGoal, 'roundsStarted');
        const nativeRoundsStarted = nativeRoundsKnown
            ? (Number.isFinite(Number(syncInfo.nativeGoal.roundsStarted))
                ? Number(syncInfo.nativeGoal.roundsStarted)
                : 0)
            : 0;
        const nativeNotStarted = nativeRoundsKnown && nativeRoundsStarted === 0;
        // ★ 目标在推进（用户要看见「推进中」，不是干巴巴一句「已同步」）。
        // ★★ 第二道防线（2026-11-23 用户报障）：**目标已经完成时一律不许写「推进中」**
        //   （goalDone / nativeDone 任一为真都不许）—— 将来谁改了状态机，
        //   也不会又冒出「已完成 · 推进中」。
        // ★★ 第三道防线（2026-11-24 用户报障）：**一轮都没跑过时也不许写「推进中」**
        //   ——「连上了」和「在走」是两件事，混在一句话里就是假话。
        const running = !goalDone && !nativeDone && !nativeNotStarted
            && (goalStateRaw === 'active' || nativeStateRaw === 'active');
        // ★★ 2026-11-25（task-25 第 6 条）：**本会话还没有目标**是一态独立的事 ——
        //   `hasGoal === false` = 确知没有目标/里程碑 ⇒ 按钮写「未创建目标」（不许假装能同步）。
        //   `hasGoal === null`  = **还不知道**（还没取到数 / 取数失败）⇒ 保持老口径，不乱说话。
        const noGoal = hasGoal === false;
        // ★★★ 0.5.3 真机修复（t24）：**判定顺序**（开关开着时）——
        //   已完成（账本说 complete）→ 等你确认完成（有 pending 的完成申请 / 账本挂起等你）→
        //   已暂停（等你拍板 / 原生暂停）→ 同步丢了（原生不在了 / 原生完成但账本说还在跑）→ 已同步。
        //   · 「等你确认完成」必须排在「已完成」之前不可能同时成立（finished 要求账本 complete，
        //     awaitingConfirmation 要求 completionPendingHintOf 非空 —— 后者见 complete/restart 立刻为空）；
        //   · 已暂停：账本 paused（等你拍板那条 pause）或原生 paused/blocked。
        const state = (!sourceReady && !broken)
            ? 'loading'
            : (problem
                ? 'unavailable'
                : ((!available || broken)
                    ? 'unavailable'
                    : (!enabled
                        ? (noGoal ? 'no-goal' : 'idle')
                        : (finished
                            ? 'done'
                            : (awaitingConfirmation
                                ? 'awaiting'
                                : ((ledgerPaused || nativePaused)
                                    ? 'paused'
                                    : (syncBroken ? 'lost' : 'synced')))))));
        const preset = SYNC_BUTTON_STATES[state];
        // ★ 文案走 locale；**缺翻译就用中文兜底**（按钮永远不显示空文案）。
        // ★★ 2026-11-24：「已同步」有两层意思，必须分开说 ——
        //   跑过轮次 → 「已同步 · 推进中」；一轮没跑 → 「已同步 · 待启动」。
        //   后者是**如实描述**：目标挂上去了、连上了，但机器还没动。
        // ★★★ t24：restart 之后账本 active、勾选全在，可原生目标还没重新跑起来（roundsStarted=0 /
        //   nativeNotStarted）⇒ 文案是「已同步 · 待启动」—— 不是「已完成」，也不是「推进中」。
        const text = problem
            ? problem.text
            : (state === 'synced' && running
                ? '已同步 · 推进中'
                : (state === 'synced' && nativeNotStarted
                    ? '已同步 · 待启动'
                    : pickLocaleText(translate, preset.localeKey, preset.text)));
        // ★ 取数失败的诊断（读不到状态 → 原因必须**看得见**）。
        const detail = isPlainObject(loadFailure) ? formatLoadFailureDetails(loadFailure) : null;
        const failureReason = detail ? detail.reason : '';
        // ★ 目标已完成 / 等你确认 / 已暂停 / 未创建目标：tooltip 用该状态自己的说明，不许落回「同步丢了」那套话术。
        const tooltip = (state === 'done' || state === 'awaiting' || state === 'paused' || state === 'no-goal') ? preset.aria : (problem
            ? problem.tooltip
            : (failureReason !== ''
                ? `没读到宿主的目标状态：${failureReason} · ${detail.sessionText} · ${detail.requestText}`
                    + ' · 关掉只停止后续同步，不会删除已建好的原生目标'
                : (broken
                    ? '刚才那次同步写入失败了，再点一次重试；关掉只停止后续同步，不会删除已建好的原生目标'
                    : (!available
                        ? '宿主没有 goals 服务，这个会话没法把目标同步到 DSH 原生目标；关掉只停止后续同步，不会删除已建好的原生目标'
                        : (enabled
                            ? (syncBroken
                                ? '开关还开着，但 DSH 原生目标已经不在了（可能被标成完成、或被外部删掉）。点一下会先关掉同步开关，再点一下才会重新同步、把原生目标补回来：关掉只停止后续同步，不会删除已建好的原生目标'
                                : '本会话的目标已同步到 DSH 原生目标（替换+联动一起生效）。再点一次可关闭：关掉只停止后续同步，不会删除已建好的原生目标')
                            : '点一下，本会话的目标才会同步到 DSH 原生目标（默认不同步）。关闭只停止后续同步，不会删除已建好的原生目标')))));
        return {
            available,
            enabled,
            failed: broken,
            // ★ 「这次没同步成」——渲染层据此上警告色（但**不禁用按钮**：还能再点一次重试）。
            problem: problem !== null,
            state: preset.state,
            icon: preset.icon,
            text,
            tooltip,
            // ★ aria-label 必须**随四态变化**：屏幕阅读器读到的是它，不是可见文字。
            ariaLabel: problem
                ? `${text}：${problem.detail}`
                : (failureReason !== '' ? `${text}：${failureReason}` : `${text}：${preset.aria}`),
        };
    }

    // ── 「同步目标」按钮的横向对齐（按输入框**宽度**同宽 + 水平居中） ──────────────
    //
    // ★ 用户实测（两张截图对照）：没开右侧**边栏面板**的会话里，按钮在正文
    //   **左边一大截**；开着面板的会话里，按钮在正文**右边**。同一插件、同一台机器。
    //
    // ★ 根因是**做法**（不是参数）：旧做法量的是「输入框左边缘 − 本行左边缘」，
    //   把这个差值当本行 paddingLeft。而输入框卡片在内容列里是**居中收窄**的、
    //   dock 那一行却是**整列通宽** —— 这个差值**随「面板开合 / 窗口宽度 / 祖先层级」变**，
    //   量不到就**静默退回 8px**。于是同一个插件在不同会话里位置就飘，界面上还看不出降级了。
    //
    // ★ 现在的做法（**确定性**）：
    //   1. 量输入框编辑器的**宽度**（不是左边缘）；
    //   2. 本行设 `maxWidth = min(输入框宽度, 本行容器宽度)` + `margin: 0 auto`（水平居中）；
    //   3. 于是**按钮左边缘 = 本行左边缘 = 输入框左边缘** ——
    //      与祖先层级、右侧面板开合、窗口宽度都**无关**；容器再窄也不会溢出（取 min）。
    //
    // ★ 失败**必须可见**：量不到输入框 / 宽度异常 → 界面写明「对齐未生效：<原因>」，
    //   **不许静默退回默认值**（这一条是本单的核心：静默降级正是当初漂移查不出来的原因）。
    //
    // ★ 全程**静态布局**：只用内联 style —— 不 portal、不做固定/绝对定位、
    //   也不往全局 CSS 里写东西（那是全局副作用，会影响别的插件）。
    //   ⚠ 这里的措辞刻意不写出「定位方式 + fixed/absolute」那种字面量组合 —— 注释会进产物，// ── 「同步目标」按钮那一行的横向对齐（**纯 CSS**，不量布局） ───────────────────
    //
    // ★ 用户实测（两张截图对照）：没开右侧**边栏面板**的会话里，按钮在正文
    //   **左边一大截**；开着面板的会话里，按钮在正文**右边**。同一插件、同一台机器。
    //
    // ★ 根因是**做法**（不是参数）：凡是「用 JS 量布局」的做法都会踩到**反馈环** ——
    //   量到的宽度被写回本行的 maxWidth，下一帧量到的又是**被封顶后的自己**。
    //   （真机：侧栏关掉后输入框 948px，诊断里的「行」却还是上一帧的 708px，
    //     按钮因此比输入框左边缘往里缩了 (948-708)/2 = 120px。）
    //
    // ★ 现在的做法（**零 JS 测量，确定性**）：
    //   宿主把输入框那张卡的宽度**以 CSS 变量**暴露出来了
    //   （`--dsh-composer-card-max-width` / `--dsh-composer-side-clearance` /
    //   `--dsh-composer-dock-inset`），侧栏开合时**宿主自己**重算 ——
    //   插件只要照抄同槽位参考插件（`@goodandready/dsh-goal` 0.2.33 的 `.dsh-goal-dock`）
    //   的那段 CSS：width / max-width 两个 calc(...) + margin: 0 auto，
    //   那一行就与输入框卡片**同宽居中** → **按钮左边缘 = 输入框左边缘**，
    //   与祖先层级、面板开合、窗口宽度都**无关**。
    //   ★ 规则写在注入的样式表里（`GOAL_CONTRACT_CSS` 的 `.gb-dock-row`）；
    //     插件里**不再有任何读元素尺寸 / 监听尺寸变化的代码**（测量时代的产物全删了）。
    //
    // ★ 全程**静态布局**：不 portal、不做固定/绝对定位。
    //   ⚠ 这里的措辞刻意不写出「定位方式 + fixed/absolute」那种字面量组合 —— 注释会进产物，
    //     产物级用例按字面量断言「产物里不许出现固定/绝对定位」，注释写一样就自己撞自己。

    /** 同步按钮那一行的类名（对齐规则在注入的样式表里，见 GOAL_CONTRACT_CSS）。 */
    const DOCK_ROW_CLASS = 'gb-dock-row';
    /**
     * 画「同步目标」按钮的状态图标（四态共用三张 SVG，**内联**，纯 React 元素）。
     *
     * ★ 为什么内联而不是引官方图标包（这是查过之后的结论，不是偷懒）：
     *   官方包 `@deepseek-ai/dsh-client-ui-primitives` **确实有**现成的三态图标：
     *   `IconRefreshOutlineRegular`（同步）、`IconCheckOutlineRegular`（对勾）、
     *   `IconWarningOutlineRegular`（警告），它的 `IconProps` 里也写明「color rides currentColor」。
     *   但本插件的客户端产物是一个**自包含**的普通脚本（宿主按 `window.__ModuleLoader__.load(...)` 加载），
     *   产物里的 `require()` 只能拿到宿主模块表里已注册的东西（见 test/client-boot.test.mjs 的假 require：
     *   只认 'react'，多要一个当场就炸）；而那个官方包在本插件里**不是可解析的依赖**
     *   （它只作为别的插件的传递依赖存在于 profile 的 pnpm store 里；本插件的 package.json 没声明它，
     *   而 package.json 又不在本次可改范围）—— 所以这里按官方同一套画法内联三个 SVG：
     *   16 的 viewBox、currentColor 描边、1.5 线宽、aria-hidden。
     *
     * @param {any} h React.createElement。
     * @param {string} icon 'sync' | 'check' | 'warn'。
     * @returns {any} React 元素。
     */
    function createSyncIcon(h, icon) {
        const base = {
            viewBox: '0 0 16 16',
            width: 14,
            height: 14,
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.5,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            // ★ 图标本身对屏幕阅读器**不可见**（状态语义由按钮的 aria-label 承担）。
            'aria-hidden': 'true',
            // ★ 稳定标识：测试按它断言四态，不靠颜色。
            'data-icon': icon,
            style: { display: 'block', flex: '0 0 auto' },
        };
        if (icon === 'check') {
            // 对勾：原来的「已同步 ✓」里的符号语义改由 SVG 表达（文字里不再放符号）。
            return h('svg', base, h('path', { d: 'M3 8.5l3.2 3.2L13 5' }));
        }
        if (icon === 'warn') {
            // 警告：三角 + 感叹号。
            return h('svg', base,
                h('path', { d: 'M8 2.5L14 13H2z' }),
                h('path', { d: 'M8 6.5v3' }),
                h('path', { d: 'M8 11.2v.1' }));
        }
        // 同步：带箭头的圆弧（循环语义）。
        return h('svg', base,
            h('path', { d: 'M13.5 8a5.5 5.5 0 1 1-1.6-3.9' }),
            h('path', { d: 'M13.5 2.5v3h-3' }));
    }

    // ── 事件驱动：订阅宿主投影 `goalContract`（**不轮询**） ─────────────────────
    //
    // ★ 为什么是订阅而不是轮询（用户原话：「事件驱动，不是轮询」）：
    //   以前输入框上方那条横幅、输入框下方那条进度条、那条强制打断告警条，
    //   **三处**都用定时器整屏轮询状态路由 —— 取数失败时无限刷屏，把 DSH 拖死。
    //   现在三处都改成订阅宿主的 `goalContract` 投影：宿主推事件才更新，
    //   **客户端一个轮询定时器都不留**。
    //
    // ★ 契约（与服务端 src/projection.js 是同一份，两边必须一致）：
    //   - 投影 key = 'goalContract'
    //   - 视图形状 = 与 `buildStatePayload()` 一致：
    //     sessionId / contract / revision / entries / nativeGoal / nativeSync / goalStatus / sources / align
    //
    // ★ 降级（拿不到 session.projections 时）：
    //   - 不报错、不刷屏；console **只 warn 一次**（模块级布尔量当闸）；
    //   - 界面显示「数据源不可用」；
    //   - **不重试、不重连**：数据没了就是没了，等下一次事件。

    /** 宿主投影 key（与服务端 src/projection.js 一致）。 */
    const GOAL_CONTRACT_PROJECTION_KEY = 'goalContract';

    /** 「降级只 warn 一次」的闸（模块级布尔量）。 */
    let goalContractProjectionWarned = false;

    /**
     * 降级提示：**只 warn 一次**（不许每次渲染都打 —— 刷屏会把 DSH 拖死）。
     *
     * @param {any} reason 原因（进 console 当上下文）。
     * @returns {boolean} 这次是不是**第一次** warn（第一次 → true）。
     */
    function warnGoalContractProjectionUnavailable(reason) {
        if (goalContractProjectionWarned) return false;
        goalContractProjectionWarned = true;
        try {
            console.warn(
                '[dsh-goal-contract] goalContract 投影不可用：已降级为「数据源不可用」，'
                + '不轮询、不重试（等下一次事件）。',
                reason ?? '',
            );
        } catch {
         // degrade: console 不可用也不该把界面炸掉。
            // console 不可用也不该把界面炸掉。
        }
        return true;
    }

    /**
     * 把「只 warn 一次」的闸复位（**只给测试用**；生产代码不调用）。
     *
     * @returns {void}
     */
    function resetGoalContractProjectionWarning() {
        goalContractProjectionWarned = false;
    }

    /**
     * 找宿主那张投影脸：`session.projections.faceOf('goalContract')`。
     *
     * ★ 两条路（谁先谁后都行）：
     *   ① `props.session.projections.faceOf(key)` —— 宿主把会话对象塞进 props 时；
     *   ② `ctx.sessions.binding(sessionId).session.projections.faceOf(key)` ——
     *      官方插件（@deepseek-ai/dsh-client-ui-goal）就是这么拿的：
     *      `sessions.binding(sessionId)?.session.projections.faceOf('goal')`。
     *   ★ 取 sessions 服务走 `ctx.get('sessions')`（**惰性**取值）：没声明 inject 时
     *     直接读 `ctx.sessions` 会**当场抛**（官方 reflect.js：`cannot get property "..." without inject`），
     *     所以两条路都包在 try/catch 里，拿到哪条用哪条，都拿不到就降级。
     *
     * @param {any} ctx 插件上下文（可以没有）。
     * @param {any} props 宿主给的 props（可以没有）。
     * @param {string} sessionId 会话 id。
     * @returns {any} 投影脸（拿不到 → null）。
     */
    function resolveGoalContractFace(ctx, props, sessionId) {
        // ① props 里直接带会话对象。
        try {
            const projections = props?.session?.projections;
            if (projections && typeof projections.faceOf === 'function') {
                const face = projections.faceOf(GOAL_CONTRACT_PROJECTION_KEY);
                if (face) return face;
            }
        } catch {
         // degrade: props 形状怪不该让界面炸掉 —— 换下一条路。
            // props 形状怪不该让界面炸掉 —— 换下一条路。
        }
        // ② 走 sessions 服务取本会话的 session 对象。
        const sessions = resolveSessionsService(ctx);
        if (!sessions || typeof sessions.binding !== 'function') return null;
        try {
            const binding = sessionId === '' ? undefined : sessions.binding(sessionId);
            const projections = binding?.session?.projections;
            if (projections && typeof projections.faceOf === 'function') {
                const face = projections.faceOf(GOAL_CONTRACT_PROJECTION_KEY);
                if (face) return face;
            }
        } catch {
         // degrade: 取不到就降级（不报错、不刷屏）。
            // 取不到就降级（不报错、不刷屏）。
        }
        return null;
    }

    /**
     * 惰性取宿主的 sessions 服务（`ctx.get('sessions')` 优先，其次 `ctx.sessions`）。
     *
     * @param {any} ctx 插件上下文。
     * @returns {any} sessions 服务（拿不到 → null）。
     */
    function resolveSessionsService(ctx) {
        try {
            if (typeof ctx?.get === 'function') {
                const service = ctx.get('sessions');
                if (service) return service;
            }
        } catch {
         // degrade: 没这个服务就试下一条路。
            // 没这个服务就试下一条路。
        }
        try {
            const service = ctx?.sessions;
            if (service) return service;
        } catch {
         // degrade: 没声明 inject 时读 ctx.sessions 会抛 —— 接住就是「没有这个服务」。
            // 没声明 inject 时读 ctx.sessions 会抛 —— 接住就是「没有这个服务」。
        }
        return null;
    }

    // ── 刷新信号 `refreshSeq`（2026-12-06，task-3）────────────────────────────────
    //
    // ★ 为什么要有它（背景已核实，不再论证）：
    //   插件**不再往会话日志写自定义事件**（宿主规则：事件类型不在宿主已知清单里
    //   ⇒ 整份日志拒绝解释）⇒ 投影那份 `{revision, contract, entries}`
    //   在新会话里**恒为空**（`payload` 为 null）⇒ 面板**拿不到数据**。
    //   ⇒ 面板改成：**看见宿主投影里的「刷新信号」变了 ⇒ 走状态路由重新取一次数**。
    //
    // ★ 口径（一条都不许改）：
    //   - 视图带 `refreshSeq`（计数；宿主已知事件一命中就 +1，服务端 src/projection.js）；
    //   - **变了** ⇒ 走**现有那条**状态路由（`STATE_ROUTE_PATH`）重新取一次数；
    //   - **没变** ⇒ 不取（不许每次通知都打一次网络）；
    //   - 视图里**没有**这个字段（老投影 / 老日志）⇒ 不判、不取（降级照旧）。
    //
    // ★ **不许任何定时器**：事件驱动，不是轮询。

    /**
     * 从视图里读「刷新信号」`refreshSeq`（**纯函数**，不碰 DOM、不发请求）。
     *
     * @param {any} view 投影视图（可能不是对象、可能没有这个字段）。
     * @returns {number|null} 计数（视图里没有 / 不像数字 ⇒ null）。
     */
    function readRefreshSeq(view) {
        if (!isPlainObject(view)) return null;
        const raw = view.refreshSeq;
        if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
        return raw;
    }

    /**
     * 「刷新信号变了没有」——**唯一判定**（纯函数，可单测）。
     *
     * ★ 口径：
     *   - 上一次**没有**基线（null / undefined）⇒ **不判**
     *     （第一次只记基线：挂载时已经取过一次数了，不许再取一次）；
     *   - 这一次**没有**信号（null / undefined）⇒ **不判**（老投影没有这个字段）；
     *   - 两个都是数字 ⇒ **不等就是变了**。
     *
     * @param {number|null|undefined} prevRefreshSeq 上一次收到的。
     * @param {number|null|undefined} nextRefreshSeq 这一次收到的。
     * @returns {boolean} 这次要不要重新取数。
     */
    function shouldRefetchOnRefreshSeq(prevRefreshSeq, nextRefreshSeq) {
        if (prevRefreshSeq === null || prevRefreshSeq === undefined) return false;
        if (nextRefreshSeq === null || nextRefreshSeq === undefined) return false;
        const prev = Number(prevRefreshSeq);
        const next = Number(nextRefreshSeq);
        if (!Number.isFinite(prev) || !Number.isFinite(next)) return false;
        return next !== prev;
    }

    /**
     * 建一个「刷新信号观察器」：**每个订阅一份**（不共用 ⇒ 组件之间不会互相吃掉信号）。
     *
     * ★ 用法：把新视图喂进去 ⇒ 返回「这次要不要重新取数」；变了就调 `onRefresh()`（**只调一次**）。
     * ★ **不建任何定时器**（事件驱动，不是轮询）；回调出错就吞掉（不重试、不重连）。
     *
     * @param {() => void} [onRefresh] 判定为「变了」时的回调（不传就只判定、不回调）。
     * @returns {(view: any) => boolean} 观察器。
     */
    function createRefreshSignalWatcher(onRefresh = null) {
        let last = null;
        let seen = false;
        return (view) => {
            const next = readRefreshSeq(view);
            // 视图里没有这个字段 ⇒ 不判（老投影 / 老日志）。
            if (next === null) return false;
            // 第一次只记基线（挂载时已经取过一次数 ⇒ 不许再取一次）。
            if (!seen) {
                seen = true;
                last = next;
                return false;
            }
            // 没变 ⇒ 不取数。
            if (next === last) return false;
            last = next;
            if (typeof onRefresh === 'function') {
                try {
                    // ★★ T4：把**序号**和**触发源（这份视图）**一起递给回调 ——
                    //   取数仓库靠它们判断「这是同一次变化」⇒ 同一个信号只发一条请求。
                    onRefresh(next, view);
                } catch {
         // degrade: ★ 回调出错就吞掉（不重试、不重连 —— 等下一次事件）。
                    // ★ 回调出错就吞掉（不重试、不重连 —— 等下一次事件）。
                }
            }
            return true;
        };
    }

    /**
     * 订阅 `goalContract` 投影（**事件驱动**：宿主推事件才更新，客户端不轮询）。
     *
     * ★ 宿主的 face 有两个入口：`getSnapshot()`（当前视图）与 `subscribe(listener)`（订阅，返回取消函数）。
     *   官方插件读法是「订阅里不带参数、自己去 getSnapshot() 取」，
     *   所以这里**两种都认**：回调带了视图就用它，没带就自己去取一次快照。
     *
     * ★★ **宿主那张脸的真实契约**（`@deepseek-ai/dsh-api-session-controller` 的
     *   `ProjectionValueStore.channel()`，源码原文）：
     *   ```ts
     *   face: {
     *     getSnapshot: () => this.rows.get(key)?.value,
     *     subscribe: listener => notifier.subscribe(listener),
     *   }
     *   ```
     *   而 `Notifier.subscribe(listener: () => void)` —— 监听器**签名就是零参数**：
     *   宿主推的是「**变了，去取**」的通知，**不带视图**。
     *   ⇒ 收到通知时**必须**自己再 `getSnapshot()` 取一次；
     *     取到的**还是同一个引用** ⇒ 视图没变 ⇒ 不必再渲染（这才是「避免重复渲染」的本意）。
     *
     * ★★★ 2026-12-06（task-100，真机根因）：这里原来写的是 `if (received) return;`
     *   ——「已经收到过一次就别再取快照」。**那等于把订阅变成一次性订阅**：
     *   宿主的每一次通知都是**零参数**推送 ⇒ 第一次交付之后，
     *   **后面每一次更新都被这一句吞掉**（`received` 已是 true ⇒ 直接 return）。
     *   ⇒ 已挂载的面板 / 进度条 / 提问入口**永远收不到更新**：
     *     真机现象「面板不刷新就不变、刷新一下就对了」——
     *     事件、账本、投影数据全对，**只有「不刷新时收不到」这一环断了**。
     *   ⇒ 现在改成：**每次通知都重新取快照**；
     *     **只有取到的是同一个引用**（视图真没变）才跳过渲染。
     *
     * ★ **不许有任何重试**：回调里出错就 try/catch 吞掉 —— 数据没了就是没了，等下一次事件。
     *
     * @param {any} face 投影脸（`session.projections.faceOf('goalContract')`）。
     * @param {(view: any) => void} onView 收到新视图时调用。
     * @param {(seq: number, view: any) => void} [onRefresh] 「刷新信号变了」时的回调
     *   （**重新取数**走它；不给就只交付视图）。
     *   ★★ T4：回调会收到**序号 + 触发源（那份视图）** —— 取数仓库靠它们
     *   把「同一个刷新信号」合成**一条**请求（横幅 / 铃铛 / 面板各回一份数 ⇒ 只付一遍）。
     * @returns {() => void} 取消订阅函数（拿不到 face → 空操作函数）。
     */
    function subscribeGoalContractFace(face, onView, onRefresh = null) {
        if (!face || typeof face.subscribe !== 'function') return () => {};
        let cancelled = false;
        // ★ 上一次**交付出去**的那一份视图（按引用比）。
        //   宿主的脸在视图没变时给的是**同一个引用** ⇒ 引用相同 = 没变 = 不必再渲染。
        let lastDelivered = null;
        let delivered = false;
        // ★★ 刷新信号观察器（**每个订阅一份**，不共用 ⇒ 组件之间不会互相吃掉信号）：
        //   视图里的 `refreshSeq` 变了 ⇒ 提醒调用方「该重新取一次数了」。
        //   ★ **不建任何定时器**（事件驱动，不是轮询）；**不重试、不重连**。
        const watchRefresh = createRefreshSignalWatcher((seq, view) => {
            if (cancelled) return;
            // ★★ T4：把**序号 + 触发源（这份视图）**一起递给调用方 ——
            //   取数仓库靠它们把「同一个刷新信号」合成**一条**请求。
            if (typeof onRefresh === 'function') onRefresh(seq, view);
        });
        const emit = (view) => {
            if (cancelled) return;
            let data = view;
            if (data === undefined || data === null) {
                // ★ 宿主推的是**零参数通知** ⇒ 这里**必须**自己去取当前视图。
                //   （取失败不重试 —— 等下一次通知。）
                try {
                    data = typeof face.getSnapshot === 'function' ? face.getSnapshot() : null;
                } catch {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    data = null;
                }
            }
            if (data === undefined || data === null) return;
            // ★ 视图没变（**同一个引用**）⇒ 不重复渲染。
            //   ⚠ **不是**「收到过一次就不管了」—— 那样会把后续每一次更新都吞掉
            //   （真机根因，见上面的说明）。
            if (delivered && data === lastDelivered) return;
            delivered = true;
            lastDelivered = data;
            // ★ 先看**刷新信号**（`refreshSeq` 变了 ⇒ 该重新取一次数了），再把视图交给回调。
            //   ★ 视图里**可能没有** contract / entries（新会话的投影那份就是空的）
            //     ⇒ 调用方不许把「视图里没有」当成「没有目标」（那是取数那份的事）。
            watchRefresh(data);
            try {
                onView(data);
            } catch {
         // degrade: ★ 回调出错就吞掉：**不重试、不重连**（等下一次事件）。
                // ★ 回调出错就吞掉：**不重试、不重连**（等下一次事件）。
            }
        };
        let dispose = null;
        try {
            dispose = face.subscribe(emit);
        } catch {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            return () => {};
        }
        // ★ 订阅**不保证**立刻推一次 ⇒ 主动取一次当前快照（**一次性**，不是轮询）。
        emit(undefined);
        return () => {
            cancelled = true;
            if (typeof dispose === 'function') {
                try {
                    dispose();
                } catch {
         // degrade: 取消订阅失败也不该炸（组件已经卸载了）。
                    // 取消订阅失败也不该炸（组件已经卸载了）。
                }
            }
        };
    }

    /**
     * 输入框上方那一行里的「同步目标」按钮（**会话级开关**）。
     *
     * ★ 位置：**注册在 `conversation.input.dock`、order=9**（原生目标横幅 goal(10) 的正上方）。
     *   纯原生布局，不做任何浮动 / portal / 固定定位。
     *   （曾经试过「锚点 + portal 到 body + 浮动定位」，用户明确否掉了 ——
     *     「你这个浮动的太不稳定了」—— 已整体回退。）
     *
     * ★ 形态：一列里**靠左**的一个小胶囊（不是整行通栏）：
     *   行容器 display:flex / flex-direction:column / align-items:flex-start，
     *   右侧留空，不挤压原生横幅；行本身**不**加整宽背景/边框（避免变成突兀的横条）。
     *   ★ 行的**宽度**跟着输入框走（maxWidth + 水平居中）—— 按钮左边缘因此恒等于输入框左边缘。
     *
     * ★ 四态 = **图标 + 文字**：未同步「同步目标」+循环图标 / 已同步「已同步」+对勾图标 /
     *   不可用「无法同步」+警告图标 / 同步丢了「同步丢了」+警告图标；
     *   按钮高度仍是 26px（加图标不撑高行）。
     * ★ 按钮里**没有** input/textarea（就是个 button）。
     * ★ 点击 → 写路由（POST，同源）→ 成功就地更新（不整页刷新）；失败显示「无法同步」并保留原状态。
     *
     * @param {any} React 宿主的 React。
     * @param {any} [translate] locale 的 translate 函数（没有 → 按钮文案用中文兜底）。
     * @param {any} [ctx] 插件上下文（取宿主的 `sessions` 服务用；没有 → 降级为「数据源不可用」）。
     * @returns {Function} 组件。
     */
    function createGoalSyncButton(React, translate = null, ctx = null) {
        const h = React.createElement;
        const { useEffect, useState } = React;
        // ★ 样式表（焦点描边、dock 行对齐等）在浏览器里注入；Node 测试环境没有 document → 自动跳过。
        ensureGoalContractStyles();

        /**
         * 行容器的**底子**：一列、靠左；不加整宽背景/边框。
         *
         * ★ **宽度与居中不在内联 style 里** —— 走注入样式表里的 `.gb-dock-row`
         *   （宿主给的 CSS 变量算宽度，见 GOAL_CONTRACT_CSS）：内联 style 会盖掉类名，
         *   所以这里**不许**再写 width / max-width / margin。
         * ★ 右边距 / 上边距沿用旧值（8px / 2px），行高不受影响。
         */
        const baseRowStyle = {
            display: 'flex',
            // ★ 一列：按钮独占一行（不挤在按钮右边）。
            flexDirection: 'column',
            justifyContent: 'flex-start',
            alignItems: 'flex-start',
            paddingRight: 8,
            paddingTop: 2,
            paddingBottom: 0,
        };
        const buttonStyle = {
            display: 'inline-flex',
            alignItems: 'center',
            // ★ 图标与文字的间距 5px（4–6px 区间内）；加图标**不撑高**按钮（高度仍 26px）。
            gap: '5px',
            flex: '0 0 auto',
            // ★ 高度用 minHeight（不是 height）：按钮文案有 11 个字，
            //   窄窗口（面板 < 320px）下文字要能**换行**、按钮跟着长高，
            //   但**不许**把行撑破（fixed height + 换行 = 文字溢出按钮）。
            minHeight: '26px',
            // ★ 不许比所在行宽（换行时按可用宽度折行，不横向溢出）。
            maxWidth: '100%',
            padding: '0 8px',
            borderRadius: '13px',
            // ★ 颜色全部走宿主 token（深色主题自动跟随）。
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-label-secondary)',
            fontSize: '12px',
            lineHeight: '18px',
            // ★ 窄窗口下允许换行（nowrap 会在窄面板里横向撑破）。
            whiteSpace: 'normal',
            cursor: 'pointer',
        };
        // ★ 说明行的样式：11px 灰字（走宿主 token，深浅主题自动跟随）。
        //   常驻显示 → 它自己也要能换行，窄面板下不许把行撑破。
        const hintStyle = {
            fontSize: '11px',
            lineHeight: '16px',
            color: 'var(--dsw-alias-label-tertiary)',
            whiteSpace: 'normal',
            wordBreak: 'break-word',
            maxWidth: '100%',
            marginTop: '2px',
        };
        const onStyle = {
            ...buttonStyle,
            color: 'var(--dsw-alias-state-success-primary)',
            borderColor: 'var(--dsw-alias-state-success-primary)',
        };
        const offStyle = {
            ...buttonStyle,
            color: 'var(--dsw-alias-state-warn-primary)',
            borderColor: 'var(--dsw-alias-state-warn-primary)',
        };

        // ★★ 「上次看到的契约修订号」**必须按会话各记各的**。
        //   2026-11-06 用户实测反馈：「目标变更的浮窗是全局通报的，所有会话都会收到，
        //   这样会误导人的，根本就不知道哪个会话变了，改成只出现在变更会话的里面显示」。
        //   病根：原先是**一个模块级变量**，所有会话的同步按钮共用同一个值 ——
        //   谁轮询谁就覆盖它，session A 改目标会让 session B 也判定「变大了」而弹窗。
        //   现在用 Map 按 sessionId 隔离：只有**真的变了**的那个会话会弹。
        let goalRevisionBySession = new Map();
        // ★★ 2026-11-22：每个会话「已经看到过的最后一条 reject」的指纹。
        //   用户口径：里程碑被退回是变化，要让他**看得见**，但不要弹卡、不要来烦他。
        //   所以这里只驱动那条 5 秒自动关的浮窗（与「目标已调整」共用同一个 goalToast）。
        //   ★ 按 sessionId 隔离（照抄上面修订号那段的教训：模块级单变量会串会话）。
        let goalRejectSeenBySession = new Map();
        function GoalSyncButton(props) {
            let sessionId = '';
            try {
                sessionId = resolveSessionId(props);
            } catch {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                sessionId = '';
            }
            // ★ 记住「本会话的 id」：composer.dock 那个槽，宿主渲染时**不传**会话 id
            //   （源码：`renderSlot("conversation.composer.dock", {})` —— 空对象），
            //   而状态路由必须要会话 id 才给得出契约。
            //   同一屏里 input.dock（本按钮）在 composer.dock **之前**渲染 ⇒ 记在这里，
            //   进度条那边就能拿到同一个会话的 id。
            rememberGoalSessionId(sessionId);
            const [nativeSync, setNativeSync] = useState(null);
            const [failed, setFailed] = useState(false);
            const [busy, setBusy] = useState(false);
            // ★ 取数失败的诊断（会话 id 有无 / 请求地址 / 状态码或错误文本）——
            //   失败时 tooltip 要说清**为什么**，不能只剩一句「无法同步」。
            const [loadFailure, setLoadFailure] = useState(null);
            // ★ 这次同步的**真实结果**（写路由回的 status / reason / message）。
            //   没有它，按钮就只知道「开关开着」→ 会假称「已同步」（真机反馈的那一条）。
            const [syncOutcome, setSyncOutcome] = useState(null);
            // ★ 原生目标**现在在不在**（在 → 横幅已经挂着，不该用失败理由盖掉「已同步」）。
            const [nativeGoal, setNativeGoal] = useState(null);
            // ★★ 2026-11-06（用户纠正过位置）：「目标已调整」浮窗挂在**输入框上方这条目标横幅**上，
            //   不是目标契约卡片里。数据不用跨组件传 —— 本组件本来就在请求同一个状态路由，
            //   响应里就有 revision；记住上次看到的修订号，变大就弹。
            const [goalToast, setGoalToast] = useState(null);
            // ★ 当前目标契约（里程碑清单的来源）—— 与主面板同一份数据。
            const [contract, setContract] = useState(null);
            // ★ 账本条目（里程碑「已完成」靠它判定）—— 与主面板同一份数据。
            const [ledgerEntries, setLedgerEntries] = useState([]);
            // ★★★ t32 中-4：服务端按**全量账本**算的「申请完成、等你确认」权威标志（不受 entries 裁剪影响）。
            //   布尔 = 服务端给了权威值；null = 老服务端没这个字段 ⇒ 才退回扫 entries。
            const [completionPending, setCompletionPending] = useState(null);
            // ★ 投影不可用（拿不到 `session.projections`）⇒ 界面显示「数据源不可用」。
            //   降级时**只 warn 一次**（模块级布尔量当闸），不刷屏、不重试。
            const [projectionUnavailable, setProjectionUnavailable] = useState(false);

            // ★★ T4（2026-12-12）：把「这一份取数结果」落到界面状态里（**一个地方**）。
            //   横幅自己取的那份、别的组件取到的那份（取数仓库的通知）**都走这里**
            //   ⇒ 各组件各自 setState，但**数据源是同一份**。
            const applyGoalState = (result, isCancelled = () => false) => {
                if (isCancelled()) return result;
                if (!result || result.ok !== true) {
                    setNativeSync(null);
                    setLoadFailure({
                        sessionId,
                        url: resolveStateRequestUrl(),
                        status: result?.status ?? 0,
                        error: result?.error ?? null,
                        code: result?.code ?? '',
                        stage: result?.stage ?? 'request',
                    });
                    return result;
                }
                setNativeSync(isPlainObject(result.data?.nativeSync) ? result.data.nativeSync : null);
                setNativeGoal(isPlainObject(result.data?.nativeGoal) ? result.data.nativeGoal : null);
                // ★ 契约 + 账本条目：进度条按**面板同一口径**算里程碑完成度。
                setContract(isPlainObject(result.data?.contract) ? result.data.contract : null);
                setLedgerEntries(Array.isArray(result.data?.entries) ? result.data.entries : []);
                setCompletionPending(typeof result.data?.completionPending === 'boolean' ? result.data.completionPending : null);
                // ★ 修订号变大 = **本会话**目标被调整过 → 弹浮窗（就在这条横幅旁边）。
                //   按 sessionId 各记各的：别的会话改目标，本会话不该弹。
                //   只有「本会话之前见过一个非 0 修订号」时才算「变大」，否则首次加载就误弹。
                const rev = Number(result.data?.revision ?? 0);
                if (Number.isFinite(rev) && rev > 0) {
                    // ★ 2026-11-11 停用：**浮窗只由主面板那一套渲染**（它有 seq 防重复，
                    //   且文案要带「调成什么了」）。这里以前也 setGoalToast —— 真机上同一次
                    //   调整会**弹两个浮窗**，两套文案还不一样（一套「见目标追踪选项卡」、
                    //   一套「修订 N」），秒数一个读常量一个写死 3。
                    //   现在只记账（记住本会话看到过的修订号），不再弹。
                    goalRevisionBySession.set(sessionId, rev);
                }
                setFailed(false);
                setLoadFailure(null);
                return result;
            };
            // ★★ 2026-12-06（task-3）：取数**只有这一条路**（状态路由 STATE_ROUTE_PATH）——
            //   挂载时取一次；收到宿主投影的「刷新信号」（`refreshSeq` 变了）时**再取一次**。
            //   ★ **不轮询、不建任何定时器**（事件驱动，不是轮询）。
            //   ★ `isCancelled` 是「这一拍还活着吗」的闸（组件卸载后不许再写状态）。
            // ★★ 2026-12-12（T4）：取数走**按会话的取数仓库**（`getGoalState`）——
            //   横幅 / 铃铛 / 进度条 / 面板**共用同一份**数据；
            //   同一个刷新信号（同一个 `refreshSeq` + 同一份视图）⇒ 只发**一条**请求。
            const loadGoalState = (isCancelled = () => false, refreshSeq = null, trigger = null) => getGoalState(
                sessionId,
                { refreshSeq, trigger },
            ).then((result) => applyGoalState(result, isCancelled));

            useEffect(() => {
                let cancelled = false;
                if (sessionId === '') {
                    setNativeSync(null);
                    // 没会话 id → 请求**根本没发出去**（这本身就是最该显示出来的一条）。
                    setLoadFailure({ sessionId: '', url: '', status: 0, error: null, code: '', stage: 'no-session' });
                    return () => { cancelled = true; };
                }
                loadGoalState(() => cancelled);
                // ★★ T4：订阅取数仓库 —— 别的组件（铃铛 / 面板）取到的那份，
                //   这条横幅**也用同一份数据**（不必自己再发一条请求）。
                //   ★ 仓库只通知「**请求发出时就已经订阅了**」的那些订阅者
                //   （后来才挂上的组件自己会取一次，不会拿到更早的那份）。
                const unsubscribeStore = subscribeGoalState(sessionId, (result) => {
                    if (cancelled) return;
                    applyGoalState(result, () => cancelled);
                });
                return () => { cancelled = true; unsubscribeStore(); };
            }, [sessionId]);

            // ★ 浮窗倒计时：3 秒自动关；点「关闭」立刻关（把 goalToast 置空）。
            //   每次 left 变化都会重跑这个效果，所以一秒一秒地走，走到 0 自己消失。
            useEffect(() => {
                if (!goalToast) return undefined;
                const timer = setTimeout(() => {
                    setGoalToast((prev) => {
                        if (!prev) return null;
                        if (Number(prev.left ?? 0) <= 1) return null;
                        return { ...prev, left: Number(prev.left) - 1 };
                    });
                }, 1000);
                return () => clearTimeout(timer);
            }, [goalToast]);

            // ★★ 事件驱动：订阅宿主投影 `goalContract`（**不轮询**）。
            //   为什么需要它：上面那次取数只在挂载时跑，目标在会话中途被改是看不到的。
            //   ★ 以前这里是「每 2.5 秒轮询一次状态路由」—— 取数失败时无限刷屏、把 DSH 拖死；
            //     用户明确要求：「事件驱动，不是轮询」⇒ 现在订阅宿主投影：
            //     宿主推事件才更新，客户端**不留任何轮询定时器**。
            useEffect(() => {
                if (sessionId === '') return undefined;
                let cancelled = false;
                const face = resolveGoalContractFace(ctx, props, sessionId);
                if (!face) {
                    // ★ 降级：不报错、不刷屏（console 只 warn 一次），界面显示「数据源不可用」。
                    //   ★ 不重试、不重连：拿不到就是拿不到，等下一次事件。
                    warnGoalContractProjectionUnavailable(
                        `session.projections.faceOf("${GOAL_CONTRACT_PROJECTION_KEY}") 取不到（会话 ${sessionId}）`,
                    );
                    setProjectionUnavailable(true);
                    return undefined;
                }
                setProjectionUnavailable(false);
                const applyView = (view) => {
                    if (cancelled) return;
                    // ★ 把这次**收到**的那份存进首屏缓存（按会话 id 存）。
                    //   为什么后台也要写：目标契约面板可能**从没打开过**，
                    //   但横幅一直挂着 —— 写进缓存后，面板打开时
                    //   `useState(goalStateCache.get(sessionId) ?? null)` 直接拿到最新的一份 ⇒ 首屏就有内容。
                    //   ★ 合并写（不是覆盖）：视图只带投影那几个键，
                    //     面板自己取过的那份（debts / rounds / card …）不能被抹掉。
                    const cached = goalStateCache.get(sessionId);
                    goalStateCache.set(
                        sessionId,
                        isPlainObject(cached) ? { ...cached, ...view } : { ...view },
                    );
                    const rev = Number(view?.revision ?? 0);
                    if (Number.isFinite(rev) && rev > 0) {
                        // ★ 只记账，不弹窗（浮窗统一由主面板渲染，见上面那段注释）。
                        goalRevisionBySession.set(sessionId, rev);
                    }
                    // ★ 投影也要刷新契约 + 账本条目 —— 不然进度条会停在旧数据上。
                    //   ★★ 2026-12-06（task-3）：**逐字段判空** ——
                    //     视图里**没有**这一项 ⇒ **不盖**（保留取数那份的）。
                    //     （新会话的投影那份是空的：插件不再往会话写自定义事件 ⇒ payload 为 null。）
                    //     盖下去会把刚取到的契约/账本打成空 ⇒ 界面显示成「没有目标」。
                    if (isPlainObject(view?.contract)) setContract(view.contract);
                    if (Array.isArray(view?.entries)) setLedgerEntries(view.entries);
                    if (typeof view?.completionPending === 'boolean') setCompletionPending(view.completionPending);
                    // ★★ 2026-11-22：里程碑证据被退回 → 弹一条**非阻断**浮窗（5 秒自动关）。
                    //   用户原话：「不要卡死，他也不要来烦我，我这边只要有浮窗提醒我有变化就可以了」。
                    //   ★ 首次只记基线、不弹（否则一进会话就弹历史记录）；
                    //     之后只有指纹变化才弹，且按会话隔离。
                    const polledEntries = Array.isArray(view?.entries) ? view.entries : [];
                    const rejectEntries = polledEntries.filter((one) => one && one.kind === 'reject');
                    const lastReject = rejectEntries.length > 0 ? rejectEntries[rejectEntries.length - 1] : null;
                    if (lastReject) {
                        const rejectSig = `${Number(lastReject.at ?? 0)}:${String(lastReject.accept?.index ?? '')}:${String(lastReject.accept?.milestone ?? '')}`;
                        const seenReject = goalRejectSeenBySession.get(sessionId);
                        if (seenReject === undefined) {
                            goalRejectSeenBySession.set(sessionId, rejectSig);
                        } else if (seenReject !== rejectSig) {
                            goalRejectSeenBySession.set(sessionId, rejectSig);
                            const rejectTitle = String(
                                lastReject.accept?.milestoneText ?? lastReject.accept?.text ?? '',
                            ).trim();
                            const shortTitle = rejectTitle.length > 24
                                ? `${rejectTitle.slice(0, 24)}…`
                                : rejectTitle;
                            setGoalToast({
                                text: `里程碑「${shortTitle}」被退回，模型会自己换证据继续 —— 你不用管`,
                                left: 5,
                            });
                        }
                    }
                };
                const unsubscribe = subscribeGoalContractFace(face, applyView, (seq, view) => {
                    // ★ 收到**刷新信号**（`refreshSeq` 变了）⇒ 走**同一条**状态路由重新取一次数。
                    //   ★ 不轮询、不建任何定时器；取数失败也不重试（等下一次事件）。
                    // ★★ T4：把**序号 + 那份视图**递给取数仓库 ⇒ 同一个信号只发一条请求
                    //   （横幅 / 铃铛 / 进度条 / 面板**共用**这一条）。
                    loadGoalState(() => cancelled, seq, view);
                });
                return () => { cancelled = true; unsubscribe(); };
            }, [sessionId]);

            // ★ 第 4 个参数：取数失败的诊断 → tooltip/aria-label 里带上**原因**。
            // ★ 第 5 个参数：这次同步的**真实结果**（outcome）+ 原生目标在不在（nativeGoal）
            //   —— 按钮据此显示真实结果，**不许**只凭开关就写「已同步」。
            // ★★ task-16（2026-11-24 用户报障）：再加一条「**契约是不是全做完了**」
            //   （contractCompleted）—— 真机：7 条验收 / 18 个里程碑全勾完了，
            //   按钮还写「已同步 · 推进中」（phase 判据与「做没做完」脱钩，
            //   详见 formatContractCompletion 的注释）。
            // ★★ t12（B1）：服务端按**全量** entries 算的验收完成度（回包被裁也不会少算）。
            //   ★ 从**仓库**读（横幅不再多挂一个 hook —— 假 React 按 hook 顺序喂状态）。
            const acceptanceProgress = readCachedAcceptanceProgress(sessionId);
            const contractCompletion = formatContractCompletion(contract, ledgerEntries, acceptanceProgress);
            // ★★ 2026-11-25（task-25 第 6 条）：本会话**有没有目标**（三态的第一判据）。
            //   ★ `null` = **还不知道**（还没取到数 / 取数失败）⇒ 不乱说话，按老口径走。
            //     判据用「读到过状态」当闸：`nativeSync` 只在**成功取到数**时才是对象。
            const contractObjectiveText = typeof contract?.objective === 'string' ? contract.objective.trim() : '';
            const hasGoal = nativeSync === null
                ? null
                : (contract !== null && (contractObjectiveText !== '' || acceptanceItems(contract?.acceptance).length > 0));
            // ★★★ 2026-11-26（用户报障「本会话从未开启原生目标同步，按钮却写『同步丢了』」）：
            //   `nativeGoal` 是**挂载时取的那一份**，开关写成功之后**没有重新读回**；
            //   所以「刚同步成功」时它还是 null —— 那是**过期读数**，不是「原生目标没了」。
            //   判定器（formatSyncButtonState）已经把「这次同步刚成功」算进「原生目标还活着」，
            //   所以这里**不需要**把 nativeGoal 假装成对象（那会伪造状态字段）。
            // ★★★ 0.5.3 真机修复（t24）：把**账本条目**也递给判定器 —— 它据此认出
            //   「申请完成、等你确认」（pending 的完成申请，自动续跑暂停），与面板那句
            //   「等你确认完成」同一把尺（completionPendingHintOf）。账本状态 goalState 本来就由
            //   服务端按**全量账本**归约后下发（nativeSync.goalState），「已完成 ⇔ 账本 complete」。
            //   ★ 对「目标已同步」那几态（synced）**照旧用这里的契约完成度 / 原生状态**：
            //     contractCompleted 只在**账本状态未知**时才算「已完成」的兜底（老调用方）。
            const view = formatSyncButtonState(nativeSync, failed, translate, loadFailure, {
                outcome: syncOutcome,
                nativeGoal,
                entries: ledgerEntries,
                // ★★★ t32 中-4：服务端全量权威标志（有它就不扫可能被裁剪的 entries）。
                ...(typeof completionPending === 'boolean' ? { completionPending } : {}),
                contractCompleted: contractCompletion.completed,
                // ★★ 2026-11-25（用户报障）：**当前契约还有没做完的验收**。
                //   用来压住「历史 phase 说完成」那种过判 —— 用户 goal_amend 换了一整套新
                //   验收条之后，账本里最后一条 phase 事件仍是旧的 complete，
                //   于是 0/3 的新目标也被显示成「已完成」。判据见 formatSyncButtonState。
                contractPending: contractCompletion.total > 0 && !contractCompletion.completed,
            }, hasGoal);

            const toggle = () => {
                if (sessionId === '' || busy) return;
                // ★★ 2026-11-25（task-25 第 6 条）：**没有目标**时不许假装能同步 ——
                //   点了只给一句引导（去「目标追踪」建目标），**不写同步路由**。
                if (view.state === 'no-goal') {
                    setGoalToast({ text: SYNC_NO_GOAL_HINT, left: 5 });
                    return;
                }
                setBusy(true);
                const next = !view.enabled;
                fetch(NATIVE_SYNC_ROUTE_PATH, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ sessionId, enabled: next }),
                })
                    .then((response) => response.json().then((data) => ({ ok: response.ok, data })))
                    .then(({ ok, data }) => {
                        if (!ok) {
                            setFailed(true);
                            return;
                        }
                        setFailed(false);
                        // 写成功 → 就地更新（不整页刷新）。
                        setNativeSync(isPlainObject(data?.nativeSync) ? data.nativeSync : null);
                        // ★ 服务端回的真实结果：建成了？跳过了？降级了？为什么？
                        //   拿到什么显示什么 —— 建不成就显示原因，**不许假称已同步**。
                        setSyncOutcome(typeof data?.syncStatus === 'string'
                            ? {
                                status: data.syncStatus,
                                reason: String(data.syncReason ?? ''),
                                message: String(data.syncMessage ?? ''),
                            }
                            : null);
                    })
                    .catch(() => {
                        setFailed(true);
                    })
                    .finally(() => { setBusy(false); });
            };

            // ★ 「这次没同步成」和「同步丢了」也用警告色（但**不禁用按钮**：还能再点）。
            //   ★ lost 走警告色而不是「已同步」的绿色：开关还开着但原生目标已经不在，
            //     按钮再绿就是在骗人（绿色 = 「一切正常」）。
            const style = !view.available || view.failed || view.problem || view.state === 'lost'
                ? offStyle
                : (view.enabled ? onStyle : buttonStyle);
            // ★ 行内容器：宽度与居中**全在样式表里**（`.gb-dock-row`，宿主 CSS 变量算宽度）
            //   —— 内联 style 只留与对齐无关的排版（内联会盖掉类名，所以不许写 width/margin）。
            //   按钮因此**恒在**输入框卡片的左边缘：面板开合、窗口宽度、祖先层级都不影响。
            const rowStyle = { ...baseRowStyle };
            // ★ 里程碑完成度（口径与主面板**完全一致**，见 src/client.js:6849-6858）：
            //   契约里的验收条目 + 账本里的里程碑勾选 → done / total。
            // ★★★ 2026-12-05：四个读数**同一个真相源**（formatAcceptanceCounts）：
            //   面板的「已完成 N/M 条」「K/L 点」与这条的「N/M 项 · K/L 点」**都调它** ——
            //   同一份数据、同一把尺（已结案的验收条目两边都不计）⇒ 四个数必然相等。
            //   ★ 以前这里用的是 `formatAcceptanceProgressView` 的**全量**结果，
            //     面板仪表盘用的却是**剔除已结案**的那把尺 ⇒ 两边各说各话。
            const acceptanceCounts = formatAcceptanceCounts(contract, ledgerEntries ?? [], acceptanceProgress);
            const acceptanceDone = acceptanceCounts.doneItems;
            const acceptanceTotal = acceptanceCounts.totalItems;
            // ★★ 双读数（用户 2026-11-15 拍板口径 C）：**条目级 + 点级**两个都显示。
            //   点级口径与服务端 src/ledger.js 的 reduceAcceptanceState **逐条一致**
            //   （同一条归约：里程碑勾选态 = 条目勾上了 || 里程碑自己勾上了 ||
            //     契约里声明的初始 done；有账本记录时以记录为准）。
            //   ★ 客户端产物是**浏览器普通脚本**（不许有模块语法）⇒ 这里照抄同一判据本地数一遍，
            //     不另发明统计法（数出来的数与服务端同一个数）。
            // ★ 点数也来自**同一个真相源**（原来这里自己又抄了一遍算术）。
            const milestoneTotal = acceptanceCounts.totalMilestones;
            const milestoneDone = acceptanceCounts.doneMilestones;
            // ★ 条宽（task-25 改口径）：**每条验收等权**（一条验收 = 一份权重），
            //   条内再按它自己的子里程碑细分：
            //     整条已勾 → 该条算 1；否则按该条自己里程碑的完成比例；该条没有里程碑 → 0。
            //   ★ 为什么不能「所有子里程碑平铺成一个池子」（旧口径 milestoneDone/milestoneTotal）：
            //     整条勾上 ⇒ 它的里程碑**全部**算完成（reduceAcceptanceChecks 的归约），
            //     于是「6 条验收做完 3 条、且这 3 条都挂了里程碑」会算成 6/6 = 100%
            //     （用户 2026-11-15 真机反馈：明明只做完一半，条却拉满了）。
            const entryProgress = acceptanceTotal === 0
                ? 0
                : Math.round((acceptanceDone / acceptanceTotal) * 100);
            // ★ 条宽用的行也来自**同一个真相源**（已剔除已结案的那些行）——
            //   条宽与四个读数说的是同一批验收条，不许两批。
            const perEntryValues = acceptanceCounts.rows.map((row) => {
                if (row.checked) return 1;
                const children = row.children.filter((one) => one.auto !== true);
                if (children.length === 0) return 0;
                return children.filter((one) => one.checked === true).length / children.length;
            });
            const weightedDone = perEntryValues.reduce((sum, one) => sum + one, 0);
            // ★ milestoneProgress 是**条宽与三个 aria 的唯一来源**（不许各算各的 ——
            //   否则会出现「条宽 50%、aria 却说 100%」这种自相矛盾）。
            const milestoneProgress = acceptanceTotal === 0
                ? entryProgress
                : Math.round((weightedDone / acceptanceTotal) * 100);
            // ★ 文案：双读数 `1/3 项 · 2/6 点`；
            //   **没有点位时不写「· 0/0 点」**（0/0 无意义，还会被误读成 0%）。
            // ★★★ task-16 事实记录（2026-11-24 用户截图：
            //   「✅ 已同步 · 推进中            7/7 项 · 18/18 点」）：
            //   **这一行上的两半都是本插件画的** ——
            //     · 左边「✅ 已同步 · 推进中」= 同步按钮**自己的文案**
            //       （formatSyncButtonState 里的 '已同步 · 推进中'；左边那个 ✓ 是按钮的
            //        'check' 图标，createSyncIcon 画的）；
            //     · 右边「7/7 项 · 18/18 点」= 这段双读数（就是下面这个 progressText）。
            //   DSH 原生横幅**不可能**产生这两句文案（它不知道本插件的同步开关，
            //   更不知道「验收条目 / 里程碑」这两个概念）⇒ 不是「原生横幅嵌了我们的数字」。
            //   ★ 而 composer.dock 上那条**独立进度条**（task-15 的 m2）现在**照常画**：
            //     原生横幅在不在**不影响**它（用户 2026-12-06 拍板：原生横幅是纯文字，
            //     不是进度条 ⇒ 两者同时出现在一个屏幕上是正常的）。
            const progressText = milestoneTotal === 0
                ? `${acceptanceDone}/${acceptanceTotal} 项`
                : `${acceptanceDone}/${acceptanceTotal} 项 · ${milestoneDone}/${milestoneTotal} 点`;
            // ★ 右侧插槽：同步**还没开** → 常驻说明文字；同步**开了** → 里程碑完成度进度条。
            //   （进度条样式参考费用插件 dsh-cost-meter 的进度条；不放定位属性 —— 本仓测试禁止 fixed/absolute。）
            // ★★ 2026-11-25（task-25 第 6 条）：右侧那一格按**三态**给内容 ——
            //   ① 没有目标 → 一句引导（去「目标追踪」建目标）；② 有目标、同步还没开 → 进度条；
            //   ③ 同步已开 → 进度条（**复用仓里已有的那一个**，不新造）。
            const rightSlot = view.state === 'no-goal'
                ? h('div', {
                    style: { ...hintStyle, flex: '1 1 auto', minWidth: 0, marginTop: 0 },
                    'data-role': 'sync-hint',
                }, SYNC_NO_GOAL_HINT)
                : (view.enabled !== true && hasGoal !== true
                    ? h('div', {
                        style: { ...hintStyle, flex: '1 1 auto', minWidth: 0, marginTop: 0 },
                        'data-role': 'sync-hint',
                    }, SYNC_BUTTON_HINT)
                    : h('div', {
                        style: { display: 'flex', alignItems: 'center', gap: '8px', flex: '1 1 auto', minWidth: 0 },
                        'data-role': 'milestone-progress-slot',
                    },
                    h('div', {
                        'data-role': 'milestone-progress',
                        role: 'progressbar',
                        'aria-label': progressText,
                        'aria-valuemin': 0,
                        'aria-valuemax': 100,
                        'aria-valuenow': milestoneProgress,
                        'aria-valuetext': progressText,
                        style: {
                            // ★ 右侧拉满（用户 2026-11-15 真机反馈：「右侧拉长到整条横幅的尽头」）
                            //   —— 去掉 minWidth 下限、宽度交给父槽，条子铺到横幅末尾。
                            flex: '1 1 auto',
                            minWidth: 0,
                            width: '100%',
                            height: '6px',
                            borderRadius: '99px',
                            background: 'color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, var(--dsw-alias-bg-layer-2))',
                            overflow: 'hidden',
                        },
                    }, h('span', {
                        'data-role': 'milestone-progress-fill',
                        style: {
                            display: 'block',
                            height: '100%',
                            width: `${milestoneProgress}%`,
                            background: 'var(--dsw-alias-state-business-primary)',
                            borderRadius: 'inherit',
                        },
                    })),
                    h('span', {
                        'data-role': 'milestone-progress-text',
                        style: {
                            fontSize: '11px',
                            color: 'var(--dsw-alias-label-tertiary)',
                            flex: '0 0 auto',
                            whiteSpace: 'nowrap',
                        },
                    }, progressText)));
            return h('div', {
                style: rowStyle,
                className: DOCK_ROW_CLASS,
                // ★ 机器可读的对齐方式（真机排查用；纯 CSS，不靠量）。
                'data-align': 'css',
            },
                // ★★★ 撑满整行（task-20 真机反馈「右边一大片留白没有意义」）：
                //   这一行是 **dock 行**（列容器，alignItems:'flex-start'）的直接子项 ——
                //   不拉伸就只按内容宽排，行内自由空间 = 0，里面槽的 flex:'1 1 auto'
                //   无处可长，进度条永远只是一小截（复核打回的第 5 条）。
                //   alignSelf:'stretch' 让这一行占满横幅宽度 —— dock 行的宽度由 .gb-dock-row
                //   的 calc() 给定（definite 宽度），stretch 能解析出整行宽度。
                //   ★ dock 行容器**自己**的宽度仍然由样式表决定，这里不碰它的 width/margin。
                h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, alignSelf: 'stretch' } },
                    h('button', {
                        type: 'button',
                        // ★ 焦点描边（:focus-visible）走注入的样式表。
                        className: 'gb-focus',
                        style,
                        title: view.tooltip,
                        // ★ aria-label 随四态变化（含当前状态语义）；图标的语义不重复读给屏幕阅读器。
                        'aria-label': view.ariaLabel,
                        'aria-pressed': view.enabled ? 'true' : 'false',
                        'aria-disabled': (!view.available || busy) ? 'true' : 'false',
                        // ★ 稳定的四态标识（测试与 DOM 都靠它认状态，不靠颜色）。
                        'data-state': view.state,
                        disabled: !view.available || busy,
                        onClick: toggle,
                    },
                    createSyncIcon(h, view.icon),
                    // ★ 文字可换行：11 个字的按钮在窄面板（< 320px）下不许横向撑破。
                    h('span', {
                        style: {
                            whiteSpace: 'normal',
                            wordBreak: 'break-word',
                            minWidth: 0,
                            textAlign: 'left',
                        },
                    }, view.text)),
                    // ★ 右侧插槽：同步**还没开** → 常驻说明文字（11px 灰字，不依赖 tooltip ——
                    //   tooltip 要悬停才看得到，用户点完按钮就走了，说明必须一直在）；
                    //   同步**开了** → 那句说明讲的是「同步之前」的事，对用户已无用 → 换成
                    //   「里程碑完成度」进度条（样式参考费用插件 dsh-cost-meter 的进度条）。
                    rightSlot,
                // ★ 降级提示：拿不到宿主投影 `goalContract` ⇒ 界面显示「数据源不可用」。
                //   （不报错、不刷屏；console 只 warn 一次 —— 见 warnGoalContractProjectionUnavailable。）
                projectionUnavailable ? h('div', {
                    'data-role': 'projection-unavailable',
                    role: 'status',
                    style: { ...hintStyle, width: '100%', marginTop: '2px' },
                }, PROJECTION_UNAVAILABLE_HINT) : null,
                // ★★「目标已调整」浮窗：贴在**输入框上方这条目标横幅**旁边（用户纠正过的位置），
                //   3 秒倒计时自动关，也能点「关闭」立刻关。不放定位属性（本仓测试禁止 fixed/absolute）。
                goalToast ? h('div', {
                    'data-role': 'goal-toast',
                    role: 'status',
                    'aria-live': 'polite',
                    style: {
                        // ★ 尺寸照抄同一行里的同步按钮（minHeight 26px / padding 0 8px / 圆角 13px / 12px 字），
                        //   宽度用 100% —— 它已经是 dock 行的直接子元素，所以和上面两行**同宽**。
                        display: 'inline-flex',
                        alignItems: 'center',
                        // ★ 不用 space-between：空间不够时它会把三块都挤扁。
                        //   改成「文字可缩、倒计时与按钮不许缩」的分配（见下面各子元素）。
                        gap: '8px',
                        width: '100%',
                        boxSizing: 'border-box',
                        minHeight: '26px',
                        padding: '0 8px',
                        marginTop: '4px',
                        borderRadius: '13px',
                        // ★ 浅绿：成功色 14% 混透明（深色主题自动跟着变浅/变深），不用写死颜色。
                        background: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent)',
                        border: '1px solid var(--dsw-alias-state-success-primary)',
                        color: 'var(--dsw-alias-label-primary)',
                        fontSize: '12px',
                        lineHeight: '18px',
                        maxWidth: '100%',
                        // ★ 整条不许换行：换行会把「关闭」挤成上下两个字、还顶出框外。
                        whiteSpace: 'nowrap',
                    },
                },
                    // ★ 唯一可压缩的一块：空间不够时先缩这段文字（省略号收尾），按钮永远完整。
                    h('span', {
                        'data-role': 'goal-toast-text',
                        style: {
                            flex: '1 1 auto',
                            minWidth: 0,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                        },
                    }, safeText(goalToast.text)),
                    // ★ 倒计时：固定宽度、不许缩、不许折行。
                    h('span', {
                        'data-role': 'goal-toast-countdown',
                        style: {
                            flex: '0 0 auto',
                            opacity: 0.85,
                            whiteSpace: 'nowrap',
                        },
                    }, `${goalToast.left} 秒后关闭`),
                    // ★ 关闭按钮：固定宽度、不许缩、**不许折行**（上一版就是因为折行才竖排的）。
                    h('button', {
                        type: 'button',
                        'data-role': 'goal-toast-close',
                        className: 'gb-focus',
                        onClick: () => setGoalToast(null),
                        style: {
                            flex: '0 0 auto',
                            whiteSpace: 'nowrap',
                            wordBreak: 'keep-all',
                            padding: '2px 8px',
                            borderRadius: 'var(--dsw-radius-md)',
                            border: '1px solid var(--dsw-alias-border-l2)',
                            background: 'var(--dsw-alias-bg-layer-2)',
                            color: 'var(--dsw-alias-label-primary)',
                            fontSize: '12px',
                            lineHeight: '18px',
                            cursor: 'pointer',
                        },
                    }, '关闭')) : null));
        }

        // 兜底：渲染出任何异常都不把原始错误抛给宿主。
        const FallbackButton = ({ message }) => h('button', {
            type: 'button',
            style: offStyle,
            title: `同步目标按钮渲染失败：${message}`,
            'aria-label': `同步目标按钮渲染失败：${message}`,
            'data-state': 'unavailable',
            disabled: true,
        }, createSyncIcon(h, 'warn'), h('span', { style: { whiteSpace: 'nowrap' } }, '无法同步'));

        return function GoalSyncButtonWithFallback(props) {
            try {
                return h(GoalSyncButton, props);
            } catch (error) {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                return h(FallbackButton, { message: safeText(error?.message ?? error) });
            }
        };
    }

    /**
     * 最近一次见到的**会话 id**（模块级）。
     *
     * ★ 为什么需要它：`conversation.composer.dock` 这个槽，宿主渲染时**不传**会话 id
     *   （宿主源码：`renderSlot("conversation.composer.dock", {})` —— 空对象），
     *   而状态路由必须要会话 id 才给得出契约。
     *   同一屏里 `conversation.input.dock`（同步按钮）在 composer.dock **之前**渲染，
     *   按钮那边拿得到会话 id ⇒ 记在这里，进度条那边就用得上。
     */
    let latestGoalSessionId = '';

    /**
     * 记住最近一次见到的会话 id（空串不算）。
     *
     * @param {string} sessionId 会话 id。
     */
    function rememberGoalSessionId(sessionId) {
        const id = typeof sessionId === 'string' ? sessionId.trim() : '';
        if (id === '') return;
        latestGoalSessionId = id;
    }

    /**
     * 解析进度条该用哪个会话：先看宿主给的 props，再看模块级记着的那个。
     *
     * @param {any} props 宿主给的 props（composer.dock 那边通常是空对象）。
     * @returns {string} 会话 id（取不到返回空串）。
     */
    function resolveGoalProgressSessionId(props) {
        try {
            const direct = resolveSessionId(props);
            if (direct !== '') return direct;
        } catch {
         // degrade: props 形状怪不该让进度条炸掉 —— 取不到就回落到模块级记着的那个。
            // props 形状怪不该让进度条炸掉 —— 取不到就回落到模块级记着的那个。
        }
        return latestGoalSessionId;
    }

    /**
     * 算「插件自己的进度」：**有契约 + 有可数的验收**就算。
     *
     * ★ 口径（用户 2026-12-06 拍板）：
     *   「原生横幅又不是进度条，何来两个进度提示的说法？？？原生横幅是纯文字啊。
     *     并且不是始终画，而是有目标和里程碑的时候才画，没有的时候不画」
     *   ⇒ ① 有契约（objective 非空）+ 有可数的验收 → **画**（`2/3 已完成`）；
     *   ② 宿主原生目标横幅**在不在**与这条进度**无关**（横幅是纯文字，不是进度条）；
     *   ③ 没有契约 / objective 为空 / 一条验收都没有 → **不画**（不许出现「0/0」这种怪东西）。
     *
     * ★ 进度口径（**每条验收等权**，与面板 / 同步按钮那条进度条完全一致）：
     *   契约里每条验收 —— 有 milestones 的按**里程碑数**算（done 的计入），
     *   没有 milestones 的按 **1 条**算（该条 done 才 +1）。
     *   ★ 「done」的来源：账本里的勾选记录（真实发生过的），
     *     契约里声明的初始 done 也算（reduceAcceptanceChecks 已经把两者合并了），
     *     没有账本记录时回落到契约自己声明的 done。
     *
     * @param {any} contract 插件自己的目标契约（state.contract）。
     * @param {any} nativeGoal 原生目标（state.nativeGoal）：**不再影响**这条进度画不画
     *                         （参数保留只为调用点签名不变；原生横幅在时照常画）。
     * @param {any[]} [entries] 账本条目（state.entries）：里程碑勾选态的来源。
     * @returns {{done: number, total: number, percent: number, text: string} | null}
     */
    function formatContractProgress(contract, nativeGoal, entries = [], acceptanceProgress = null) {
        // ★ 没有契约 ⇒ 不画（用户明确保留的旧规矩，这条不许动）。
        const source = isPlainObject(contract) ? contract : null;
        if (!source) return null;
        const objective = typeof source.objective === 'string' ? source.objective.trim() : '';
        if (objective === '') return null;
        // ★★ t12（B1）：有服务端按**全量**算好的那份 ⇒ 用它（回包被裁时本地会少算）。
        // ★★★ t14（B4）：**条目级**（doneItems/totalItems）—— 与面板 / 横幅的「N/M 项」同一把尺。
        //   ★ 以前这里按「点级优先」算，而点级只数**挂了里程碑的条目**，
        //     纯文字验收条在分母里**整个消失** ⇒ 混合契约（1 条带里程碑 + 1 条纯文字）
        //     进度条显示 0/1、面板却说 0/2（同一个界面两个数）。
        //   ⇒ 现在统一用条目级：混合契约 1/2 就是 1/2（纯文字条也算一条）。
        const fromServer = readAcceptanceProgress(acceptanceProgress);
        if (fromServer) {
            const done = fromServer.doneItems;
            const total = fromServer.totalItems;
            if (total === 0) return null;
            return {
                done,
                total,
                percent: Math.round((done / total) * 100),
                text: `${done}/${total} 已完成`,
            };
        }
        const raw = Array.isArray(source.acceptance) ? source.acceptance : [];
        // ★ 用面板**同一套**归约（reduceAcceptanceChecks）：账本记录优先，
        //   契约里声明的初始 done 作为回落 —— 两端算出来的数必须是同一个。
        const items = acceptanceItems(raw);
        const checks = reduceAcceptanceChecks(Array.isArray(entries) ? entries : [], raw);
        let done = 0;
        let total = 0;
        for (let index = 0; index < items.length; index += 1) {
            const milestones = items[index].milestones;
            const found = checks.get(index);
            if (milestones.length > 0) {
                total += milestones.length;
                const list = found?.milestones ?? [];
                done += list.filter((one) => one.checked === true).length;
            } else {
                total += 1;
                const declared = raw[index]?.done === true;
                done += (found?.checked === true || declared) ? 1 : 0;
            }
        }
        // 一条验收都没有 → 没有进度可言（不许出现「0/0」）。
        if (total === 0) return null;
        return {
            done,
            total,
            percent: Math.round((done / total) * 100),
            text: `${done}/${total} 已完成`,
        };
    }

    /**
     * 算「契约是不是**全部做完**」（**纯函数**：客户端自己归约账本，不必等服务端再算一次）。
     *
     * ★★★ task-16（2026-11-24 用户报障）：「7 条验收 / 18 个里程碑全做完，
     *   输入框上方还写『已同步 · 推进中』」—— 根因就在这里：
     *   按钮的「推进中 / 已完成」判据**只看 phase**（账本 phase + 原生目标 phase），
     *   而 phase 与「里程碑做没做完」**完全脱钩**：
     *     · 账本 phase 只认 declare / amend / complete / pause 四种条目
     *       （ledger.reduceGoalState / rules.phaseOfEntries）；
     *     · 原生目标的 phase 由宿主管，而本插件的闸**不许**模型自行标完成
     *       （rules.js 的 nativeGoalSetsComplete → 拒绝）⇒ 它一直是 'active'。
     *   所以「全做完」这件事必须**从契约这一侧**单独判一次。
     *
     * ★ 口径与**服务端 ledger.goalCompletion 的 ②**逐字一致
     *   （那边是「全仓唯一的判据」：① phase 是 complete ② 所有验收条都勾完了）：
     *   · 一条验收算「已完成」= 整条被勾上，**或者**它下面的里程碑全做完；
     *   · **没有里程碑的验收条**（纯文字验收）算不算完成，看它自己有没有被勾上 ——
     *     判据**不许只判里程碑**（7 条验收里有的没有里程碑，只判里程碑会漏掉它们）。
     *
     * @param {any} contract 插件自己的目标契约（state.contract）。
     * @param {any[]} [entries] 账本条目（state.entries）：勾选态的来源。
     * @returns {{completed: boolean, done: number, total: number, milestoneDone: number, milestoneTotal: number}}
     */
    function formatContractCompletion(contract, entries = [], acceptanceProgress = null) {
        const source = isPlainObject(contract) ? contract : null;
        const empty = { completed: false, done: 0, total: 0, milestoneDone: 0, milestoneTotal: 0 };
        if (!source) return empty;
        // ★★ t12（B1）：服务端按**全量** entries 算好的那份**优先** ——
        //   回包条数被裁（只发最近 200 条）时，本地归约会**漏掉早期的 accept 记录**
        //   （真机：12/12 翻成 11/12）。字段缺失（老服务端）⇒ 退回本地归约，行为不变。
        const fromServer = readAcceptanceProgress(acceptanceProgress);
        if (fromServer) {
            return {
                completed: fromServer.totalItems > 0 && fromServer.doneItems >= fromServer.totalItems,
                done: fromServer.doneItems,
                total: fromServer.totalItems,
                milestoneDone: fromServer.doneMilestones,
                milestoneTotal: fromServer.totalMilestones,
            };
        }
        // ★ 与面板那棵树**同一个真相源**（原来这里自己又抄了一遍算术，两处会漂）。
        const view = formatAcceptanceProgressView(source, Array.isArray(entries) ? entries : []);
        return {
            completed: view.totalItems > 0 && view.doneItems >= view.totalItems,
            done: view.doneItems,
            total: view.totalItems,
            milestoneDone: view.doneMilestones,
            milestoneTotal: view.totalMilestones,
        };
    }

    /**
     * 建「进度条」组件（注册在 `conversation.composer.dock`）。
     *
     * ★ 画不画由 formatContractProgress 决定（没有契约 / objective 为空 / 没有可数的验收
     *   → 整体不渲染；**宿主原生目标横幅在不在不影响** —— 横幅是纯文字，不是进度条）。
     * ★ 数据源：同一个状态路由（STATE_ROUTE_PATH）—— 契约 + 原生目标都在那份载荷里。
     * ★ 轮询：每 2.5 秒取一次（与同步按钮同一节奏），目标一变进度就跟着变。
     *
     * @param {any} React 宿主的 React。
     * @param {any} [ctx] 插件上下文（取宿主的 `sessions` 服务用；没有 → 降级为「数据源不可用」）。
     * @returns {Function} 组件。
     */
    function createGoalProgressEntry(React, ctx = null) {
        const h = React.createElement;
        const { useEffect, useState } = React;
        ensureGoalContractStyles();

        function GoalProgressEntry(props) {
            // ★ 状态里**连会话 id 一起存**：会话切换时（宿主换 props），
            //   旧会话的数据不许留在新会话的屏幕上 ⇒ 渲染前要比对会话 id。
            const [state, setState] = useState(null);
            // ★ 当前这一拍该用哪个会话（会话切换后立刻就是新的那个）。
            //   ★ **提到 useEffect 外面**：订阅的依赖数组里只能放**原始值** ——
            //     会话 id 正好是字符串 ⇒ 切会话时依赖变了 ⇒ 旧订阅退订、新订阅建立。
            //     （以前依赖数组写死 `[]` ⇒ 切了会话还盯着挂载时那个会话的投影。）
            //   ⚠ 依赖数组里**不许**放每次渲染都新建的对象 —— 那会变成每次渲染都重订阅。
            //   （解析口径不变：宿主渲染 composer.dock 时不传 id，得靠 input.dock 那边同步按钮记下的那个。）
            const sessionId = resolveGoalProgressSessionId(props);
            useEffect(() => {
                let cancelled = false;
                // ★ 这一拍最新的那一份（effect 闭包里维护 ⇒ 合并时不依赖假 React 的函数式 setState）。
                let latest = null;
                const applyState = (next) => {
                    latest = next;
                    setState(next);
                };
                // ★★ 2026-12-06（task-3）：取数**只有这一条路**（状态路由 STATE_ROUTE_PATH）——
                //   挂载时取一次；收到宿主投影的「刷新信号」（`refreshSeq` 变了）时**再取一次**。
                //   ★ **不轮询、不建任何定时器**（事件驱动，不是轮询）。
                // ★★ 2026-12-12（T4）：走**按会话的取数仓库** ⇒ 与横幅 / 铃铛 / 面板**共用同一份**。
                const loadGoalProgress = (refreshSeq = null, trigger = null) => {
                    if (sessionId === '') return;
                    getGoalState(sessionId, { refreshSeq, trigger })
                        .then((result) => {
                            if (cancelled || !result || !result.ok) return;
                            // ★★★ task-160：**逐字段判空 ⇒ 没有就不盖**（跟下面投影那条路**同一个口径**）。
                            //   以前这里是「整份替换」：刷新信号触发的重取那一拍要是没取到契约
                            //   （暂时取不到 / 回空）⇒ 契约被清成 null ⇒ formatContractProgress 返回 null
                            //   ⇒ **整段进度（条形 + 右侧文字）直接不渲染** ⇒ 用户看到的「闪一下就没」。
                            //   ★ 现在没有的不盖 ⇒ 已经渲染出来的那一份**保持不变**。
                            const base = isPlainObject(latest) ? latest : null;
                            const data = isPlainObject(result.data) ? result.data : {};
                            applyState({
                                sessionId,
                                contract: isPlainObject(data.contract) ? data.contract : (base?.contract ?? null),
                                nativeGoal: isPlainObject(data.nativeGoal) ? data.nativeGoal : (base?.nativeGoal ?? null),
                                entries: Array.isArray(data.entries)
                                    ? data.entries
                                    : (Array.isArray(base?.entries) ? base.entries : []),
                                // ★★ t12（B1）：验收完成度用**服务端按全量算的那份**
                                //   （回包被裁时本地会少算）—— 没有就不盖（保留上一份）。
                                acceptanceProgress: readAcceptanceProgress(data.acceptanceProgress)
                                    ?? (base?.acceptanceProgress ?? null),
                                // ★★ t12（W6）：`entries` 被换掉时必须**一起**换这两个数 ——
                                //   否则「entries 是新窗口、entryTotal/Truncated 是旧的」⇒ 提示自相矛盾。
                                entryTotal: Number.isFinite(Number(data.entryTotal))
                                    ? Number(data.entryTotal)
                                    : (base?.entryTotal ?? null),
                                entriesTruncated: typeof data.entriesTruncated === 'boolean'
                                    ? data.entriesTruncated
                                    : (base?.entriesTruncated ?? null),
                            });
                        });
                };
                // ★ 挂载时取一次数（**一次性**，不是轮询）：拿不到就当没有，不重试。
                loadGoalProgress();
                // ★★ 事件驱动：订阅宿主投影 `goalContract`（**不轮询**）。
                //   以前这里是「每 2.5 秒轮询一次状态路由」—— 用户明确要求事件驱动。
                const face = resolveGoalContractFace(ctx, props, sessionId);
                if (!face) {
                    // ★ 降级：不报错、不刷屏（console 只 warn 一次）。
                    warnGoalContractProjectionUnavailable(
                        `session.projections.faceOf("${GOAL_CONTRACT_PROJECTION_KEY}") 取不到（会话 ${sessionId}）`,
                    );
                    return () => { cancelled = true; };
                }
                const unsubscribe = subscribeGoalContractFace(face, (view) => {
                    if (cancelled) return;
                    // ★★ 2026-12-06（task-3）：**逐字段判空** ——
                    //   视图里没有这一项 ⇒ **不盖**（保留取数那份的）。
                    //   （新会话的投影那份是空的：插件不再往会话写自定义事件 ⇒ payload 为 null。）
                    //   盖下去会把刚取到的契约/账本打成空 ⇒ 进度条直接不渲染。
                    const base = isPlainObject(latest) ? latest : null;
                    const next = {
                        sessionId,
                        contract: base?.contract ?? null,
                        nativeGoal: base?.nativeGoal ?? null,
                        entries: Array.isArray(base?.entries) ? base.entries : [],
                        acceptanceProgress: base?.acceptanceProgress ?? null,
                        entryTotal: base?.entryTotal ?? null,
                        entriesTruncated: base?.entriesTruncated ?? null,
                    };
                    if (isPlainObject(view?.contract)) next.contract = view.contract;
                    if (isPlainObject(view?.nativeGoal)) next.nativeGoal = view.nativeGoal;
                    if (Array.isArray(view?.entries)) next.entries = view.entries;
                    // ★★ t12（W6）：投影那份要是也带这两个字段，**跟 entries 一起换**
                    //   （只换 entries 不换计数 ⇒ 裁剪提示会说别的窗口的数字）。
                    if (Number.isFinite(Number(view?.entryTotal))) next.entryTotal = Number(view.entryTotal);
                    if (typeof view?.entriesTruncated === 'boolean') next.entriesTruncated = view.entriesTruncated;
                    // ★★ t12（B1）：验收完成度同理（投影那份由同一个 helper 下发）。
                    if (isPlainObject(view?.acceptanceProgress)) {
                        next.acceptanceProgress = readAcceptanceProgress(view.acceptanceProgress);
                    }
                    applyState(next);
                }, (seq, view) => {
                    // ★ 收到**刷新信号**（`refreshSeq` 变了）⇒ 走**同一条**状态路由重新取一次数。
                    //   ★ 不轮询、不建任何定时器；取数失败也不重试（等下一次事件）。
                    // ★★ T4：同一个刷新信号 ⇒ 与横幅 / 铃铛 / 面板**共用一条**请求。
                    loadGoalProgress(seq, view);
                });
                return () => { cancelled = true; unsubscribe(); };
            }, [sessionId]);
            // ★ 会话对不上（数据还是上一个会话的）→ 这一拍**不渲染**（宁可空着也不显示别的会话的进度）。
            //   ★ 这条**是设计，不改**（task-160 明确要求保留）。
            if (state === null || state.sessionId !== sessionId) return null;
            // ★★★ task-160：进度段的可见性**不许由「这一次取到了什么」决定** ——
            //   「保持上一次的值」这件事做在**数据层**（取数那条路**逐字段判空 ⇒ 没有就不盖**，
            //   跟投影那条路同一个口径）⇒ 契约/账本一旦拿到就不会被一次抖动清空
            //   ⇒ formatContractProgress 一直算得出 ⇒ **整段进度不会「闪一下就没」**。
            //   ★ 这里保持原样：算不出（没有契约 / objective 为空 / 没有可数的验收）⇒ 不渲染。
            //   ★ 原生横幅**在不在**不再影响这条进度（用户 2026-12-06 拍板：原生横幅是
            //     纯文字，不是进度条 ⇒ 两个东西同时在是正常的，不互相藏）。
            const progress = formatContractProgress(
                state.contract,
                state.nativeGoal,
                state.entries,
                state.acceptanceProgress,
            );
            if (!progress) return null;
            // ★ 条形是**原生 `<progress>`**：它自带 role=progressbar + 无障碍数值
            //   （真机 2026-12-06：另一个会话里这条条形在桌面端**是能看见的** ⇒
            //   「条形不占位」不是病根，病根是**整段进度被卸载**）。
            //   ★ 这里把无障碍数值**显式**写出来（屏幕阅读器读得出的那三个数）。
            //   ★ 文案是**兄弟节点**（在条形的**右侧**），不塞进 <progress> 里
            //     （浏览器会忽略 <progress> 里面的文字）。
            return h('div', {
                className: 'gb-goal-progress',
                'data-role': 'goal-progress',
            },
                h('progress', {
                    className: 'gb-goal-progress-bar',
                    'data-role': 'goal-progress-bar',
                    value: progress.done,
                    max: progress.total,
                    role: 'progressbar',
                    'aria-label': progress.text,
                    'aria-valuemin': 0,
                    'aria-valuemax': progress.total,
                    'aria-valuenow': progress.done,
                    'aria-valuetext': progress.text,
                }),
                h('span', {
                    className: 'gb-goal-progress-text',
                    'data-role': 'goal-progress-text',
                }, progress.text));
        }

        // 兜底：渲染出任何异常都不把原始错误抛给宿主（这一条只是装饰，不该炸掉整条 dock）。
        const FallbackEntry = () => null;

        return function GoalProgressEntryWithFallback(props) {
            try {
                return h(GoalProgressEntry, props);
            } catch {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                return h(FallbackEntry, {});
            }
        };
    }

    /**
     * 建「**强制打断**常驻告警条」组件（task-18）。
     *
     * ★ 与那个 5 秒浮窗 `goalToast` **完全不同的两件事**：
     *   - `goalToast` 是**提醒**（过一会儿自己消失）；
     *   - 这一条是**状态**（**常驻**，不自动消失，用户点「知道了」才关）。
     * ★ 没有打断记录时**整体不渲染**（返回 null ⇒ 不占位置、不留空白）。
     * ★ 「知道了」写 localStorage（**只记 id**）⇒ 刷新后不再出现；
     *   但**只记住这一条** —— 以后再被拦（哪怕同一种 check、不同 id）照样会提示。
     * ★ 数据源：挂载时取一次数（欠账路由 + 状态路由），之后靠**宿主投影** `goalContract`
     *   推事件更新（**不轮询** —— 以前这里是每 2.5 秒轮询一次）。
     *
     * @param {any} React 宿主的 React。
     * @param {any} [ctx] 插件上下文（取宿主的 `sessions` 服务用；没有 → 降级为「数据源不可用」）。
     * @returns {Function} 组件。
     */
    function createInterruptBanner(React, ctx = null) {
        const h = React.createElement;
        const { useEffect, useState } = React;
        ensureGoalContractStyles();
        // ★ 跨会话的欠账清单（**一次取到**的那份）：按会话 id 存
        //   （照抄同步按钮那段的教训：模块级单变量会串会话）。
        let interruptDebtsBySession = new Map();

        function InterruptBanner(props) {
            // ★ 状态里**连会话 id 一起存**（照进度条的口径）：切会话时旧会话的告警
            //   不许留在新会话的屏幕上 ⇒ 渲染前要比对会话 id。
            const [state, setState] = useState(null);
            // ★ 当前这一拍该用哪个会话（**字符串**，原始值 ⇒ 能进 useEffect 的依赖数组）。
            //   ★ **提到 useEffect 外面**：切会话时依赖变了 ⇒ 旧订阅退订、新订阅建立
            //     （以前依赖数组写死 `[]` ⇒ 切了会话还盯着挂载时那个会话的投影）。
            //   ⚠ 依赖数组里**不许**放每次渲染都新建的对象 —— 那会变成每次渲染都重订阅。
            const sessionId = resolveGoalProgressSessionId(props);
            useEffect(() => {
                let cancelled = false;
                // ★ 两个来源合成一条告警：**跨会话清单** + **本会话账本**。
                const applyRecords = (crossSessionDebts, sessionRecords) => {
                    if (cancelled) return;
                    const records = [];
                    // ① 的清单是**跨会话**的 ⇒ 只留本会话那几条
                    //    （别把别的会话的打断显示到这儿 —— 打断是"这一场的事"）。
                    records.push(...interruptRecordsForSession(crossSessionDebts, sessionId));
                    // ② 状态路由那份**也**按归属过滤一遍（task-176）：
                    //    它的 `entries` 里含**相关会话（子代理）**的条目（各自带自己的 goalId），
                    //    不按 goalId 过滤 ⇒ 子代理的打断会串到用户这条红条上。
                    //    ★ 用户口径：子代理被打断只通知主代理，不弹前端。
                    records.push(...interruptRecordsForSession(sessionRecords, sessionId));
                    // ★ 状态里**连会话 id 一起存**（照进度条的口径）：渲染前能判
                    //   「这条告警是不是本会话的」⇒ 切会话时旧会话的告警不会留在新会话屏幕上。
                    // ★★ task-6：**连「这一批还没处理的全部 id」一起存** ——
                    //   「知道了」要一次关掉**整批**（以前只记眼前这一条 ⇒ 点掉它，
                    //   队列里下一条立刻顶上 ⇒ 用户体感「点了又弹」）。
                    const dismissed = readDismissedInterruptIds();
                    const picked = pickInterruptBanner(records, dismissed);
                    if (!picked) {
                        setState(null);
                        return;
                    }
                    const pendingIds = [];
                    for (const one of pickPendingInterrupts(records, dismissed)) {
                        const id = safeText(one?.id).trim();
                        if (id !== '' && !pendingIds.includes(id)) pendingIds.push(id);
                    }
                    setState({ sessionId, record: picked, pendingIds, dismissError: '' });
                };
                // ★★ 2026-12-06（task-3）：取数**只有这一条路**（欠账路由 + 状态路由）——
                //   挂载时取一次；收到宿主投影的「刷新信号」（`refreshSeq` 变了）时**再取一次**。
                //   ★ **不轮询、不建任何定时器**（事件驱动，不是轮询）。
                const loadInterruptRecords = (refreshSeq = null, trigger = null) => {
                    if (sessionId === '') return;
                    // ★ ① 欠账路由（**任务单指定的数据源**）：`debts` 数组里带那三条记录。
                    const debtsReq = fetch(DEBTS_ROUTE_PATH, {
                        method: 'GET',
                        headers: { 'content-type': 'application/json' },
                    })
                        .then((response) => (response && response.ok === true ? response.json() : null))
                        .catch(() => null);
                    // ★ ② 状态路由（**本会话**）：它的 `debts` 键与 ① 出自**同一个** builder；
                    //    它的 `entries` 里带着账本**原始条目**（`debt.check` / `debt.content`）——
                    //    服务端 builder 把 type='anomaly' 过滤掉之前，那三条只能从这里取到。
                    // ★★ T4：走**按会话的取数仓库** ⇒ 与横幅 / 铃铛 / 面板**共用同一份**。
                    const stateReq = getGoalState(sessionId, { refreshSeq, trigger })
                        .then((result) => (result && result.ok === true ? result : null));
                    Promise.all([debtsReq, stateReq]).then(([debtsData, stateResult]) => {
                        if (cancelled) return;
                        const crossSessionDebts = collectInterruptRecords(debtsData);
                        interruptDebtsBySession.set(sessionId, crossSessionDebts);
                        const sessionRecords = stateResult && stateResult.ok === true
                            ? collectInterruptRecords(stateResult.data)
                            : [];
                        applyRecords(crossSessionDebts, sessionRecords);
                    });
                };
                // ★ 挂载时取一次数（**一次性**，不是轮询）：拿不到就当没有，不重试。
                loadInterruptRecords();
                // ★★ 事件驱动：订阅宿主投影 `goalContract`（**不轮询**）。
                //   以前这里是「每 2.5 秒轮询一次」—— 用户明确要求事件驱动。
                const face = resolveGoalContractFace(ctx, props, sessionId);
                if (!face) {
                    // ★ 降级：不报错、不刷屏（console 只 warn 一次）。
                    warnGoalContractProjectionUnavailable(
                        `session.projections.faceOf("${GOAL_CONTRACT_PROJECTION_KEY}") 取不到（会话 ${sessionId}）`,
                    );
                    return () => { cancelled = true; };
                }
                const unsubscribe = subscribeGoalContractFace(face, (view) => {
                    // ★★ 2026-12-06（task-3）：视图里**没有** debts / entries ⇒ **不盖**
                    //   （保留取数那份的）——新会话的投影那份是空的
                    //   （插件不再往会话写自定义事件 ⇒ payload 为 null），
                    //   盖下去会把刚取到的打断记录清空 ⇒ 告警条凭空消失。
                    const source = isPlainObject(view) ? view : {};
                    const hasInfo = Array.isArray(source.debts) || Array.isArray(source.entries);
                    if (!hasInfo) return;
                    const crossSessionDebts = interruptDebtsBySession.get(sessionId) ?? [];
                    applyRecords(crossSessionDebts, collectInterruptRecords(view));
                }, (seq, view) => {
                    // ★ 收到**刷新信号**（`refreshSeq` 变了）⇒ 走**同一条**取数路径重新取一次。
                    //   ★ 不轮询、不建任何定时器；取数失败也不重试（等下一次事件）。
                    // ★★ T4：同一个刷新信号 ⇒ 与横幅 / 铃铛 / 面板**共用一条**请求。
                    loadInterruptRecords(seq, view);
                });
                return () => { cancelled = true; unsubscribe(); };
            }, [sessionId]);

            // ★ 没有打断记录 ⇒ **整体不渲染**（不占位置、不留空白）。
            // ★ 会话闸（照进度条的口径）：数据还是上一个会话的 ⇒ 这一拍**不渲染**
            //   （宁可空着，也不把别的会话的打断显示到这一场）。
            if (!state || state.sessionId !== sessionId) return null;
            const record = state.record;
            const title = INTERRUPT_TITLES[record.check] ?? '⚠️ 已强制打断';
            // ★★ task-6：这一批**还没处理的全部 id**（红条只显示一条，但「知道了」一次关掉整批）。
            const pendingIds = Array.isArray(state.pendingIds)
                ? state.pendingIds.filter((one) => safeText(one).trim() !== '')
                : [];
            const extraCount = pendingIds.length > 1 ? pendingIds.length - 1 : 0;
            const dismissError = safeText(state.dismissError).trim();
            const onDismiss = () => {
                // ★ 要写的是**这一批**（不是只有眼前这条）。
                const ids = pendingIds.length > 0 ? [...pendingIds] : [safeText(record.id).trim()];
                const after = dismissInterruptIds(ids);
                // ★ 写失败**不许装作成功**：写进去之后那份里没有这些 id ⇒ **没记住** ⇒
                //   红条**不许消失**，并把「没记住」显示出来（用户能看见为什么还在）。
                const missing = ids.filter((one) => !after.includes(one));
                if (missing.length > 0) {
                    setState({
                        sessionId,
                        record,
                        pendingIds: ids,
                        dismissError: INTERRUPT_DISMISS_FAILED_TEXT,
                    });
                    return;
                }
                setState(null);
            };
            // ★ 红条正文下面那两行小字（**有才显示**）：
            //   ① 「还有 N 条同类提醒，点一次一起关掉」——让用户知道点一次就全关；
            //   ② 「这条没记住（浏览器没存上）」——写失败时如实说，不许装作成功。
            const hintTexts = [];
            const batchHint = interruptBatchHintText(extraCount);
            if (batchHint !== '') hintTexts.push(batchHint);
            if (dismissError !== '') hintTexts.push(dismissError);
            const hintNodes = hintTexts.map((one, index) => h('div', {
                // ★ 复用 body 那套字号（12px/18px）——**不动样式表**（那份有别的用例钉死）。
                className: 'gb-interrupt-banner-body gb-interrupt-banner-hint',
                'data-role': 'interrupt-banner-hint',
                key: `interrupt-banner-hint-${index}`,
            }, one));
            const dismissTitle = extraCount > 0
                ? `知道了（连同另外 ${extraCount} 条一起关掉；以后再被拦照样会提示）`
                : '知道了（这一条不再提示；以后再被拦照样会提示）';
            return h('div', {
                className: 'gb-interrupt-banner',
                'data-role': 'interrupt-banner',
                // ★ role=alert：屏幕阅读器读得出这是「出事了」（纯 div + inline style，没引新 API）。
                role: 'alert',
            },
                h('div', {
                    className: 'gb-interrupt-banner-main',
                    'data-role': 'interrupt-banner-main',
                },
                    h('div', {
                        className: 'gb-interrupt-banner-title',
                        'data-role': 'interrupt-banner-title',
                    }, title),
                    h('div', {
                        className: 'gb-interrupt-banner-body',
                        'data-role': 'interrupt-banner-body',
                    }, record.content),
                    ...hintNodes),
                h('button', {
                    type: 'button',
                    className: 'gb-interrupt-banner-dismiss',
                    'data-role': 'interrupt-banner-dismiss',
                    onClick: onDismiss,
                    title: dismissTitle,
                    'aria-label': `知道了：${title}`,
                }, '知道了'));
        }

        // 兜底：渲染出任何异常都不把原始错误抛给宿主（这条是告警，不该把整条 dock 炸掉）。
        const FallbackBanner = () => null;

        return function InterruptBannerWithFallback(props) {
            try {
                return h(InterruptBanner, props);
            } catch {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                return h(FallbackBanner, {});
            }
        };
    }

    /**
     * 建 composer.dock 那一条（**告警条 + 进度条**）。
     *
     * ★ 为什么合在**一个**组件里（而不是再注册一条插槽条目）：
     *   ① 同一个插槽里再注册一条 = 宿主那边多一个条目（按 order 排两行），
     *      而且**注册条数**有既有用例钉死（页签 + 同步按钮 + 进度条 = 3 条）；
     *   ② 一条里渲染两个子组件 = 告警条与进度条**上下排**（同一个 dock 行里）：
     *      告警在上（更靠近眼睛），进度在下 —— 告警是「出事」，进度是「常态」。
     * ★ 两个子组件各自独立：告警条没有记录时返回 null，进度条没有进度时也返回 null
     *   ⇒ 那一整条都可能是空的（宿主那边就当没有内容）。
     *
     * @param {any} React 宿主的 React。
     * @param {any} [ctx] 插件上下文（取宿主的 `sessions` 服务用；没有 → 降级为「数据源不可用」）。
     * @returns {Function} 组件。
     */
    // ── T9：待答问题清单（输入框上方的入口 + 一列可滚动的答题卡） ───────────────────
    //
    // ★ 用户 2026-12-04 拍板的 A 方案：
    //   输入框上方出现「查看待你回答的模型提问（还有 N 个）」→ 点开是一列卡片 → **每个提问一个框**，可以滚动逐条答。
    //
    // ★ 四条硬约束（改的时候别踩）：
    //   ① **不弹浮窗、不自动展开**：用户睡了不该被弹醒 —— 清单只在他自己点开之后才出现；
    //   ② **零定位**：不用浮动 / 绝对定位那一套（用户原话：「你这个浮动的太不稳定了」），
    //      滚动靠 `maxHeight` + `overflow: auto`（本仓定位属性只剩页签栏那一处 sticky）；
    //   ③ **颜色一律走宿主 CSS 变量**（`var(--dsw-alias-*)`）：不许硬编码颜色；
    //      字号只用 11 / 12 / 13 / 14 四档，行高只用 16 / 18 / 20 三档；
    //   ④ **不碰官方提问服务**：不注册 pendingInteraction、不认 `ask_user_question` 的任何事件 ——
    //      这一条界面只认**本插件自己的** `goal_ask` 提问（投影派生出来的那份清单）。
    //
    // ★ 数据源：宿主投影 `goalContract`（**事件驱动**：宿主推事件才更新，不轮询、不重试）。
    //   视图形状（与服务端 src/projection.js 的 pendingSummaryOf 一致）：
    //     · **没有待答问题时视图就是原来的 payload**（没有 `pendingCount` / `pending` 两个键）；
    //     · 有待答问题时多两个键：`pendingCount`（数字）与 `pending`（数组，每条
    //       `{ callId, status:'pending'|'answered', title, questions:[...] }`）。

    /** 待答问题入口挂的插槽（输入框上方那一行 = 与同步按钮同一个槽）。 */
    const GOAL_PENDING_SLOT = 'conversation.input.dock';

    /** 待答问题入口的条目 id。 */
    const GOAL_PENDING_ENTRY_ID = 'dsh-goal-contract-pending';

    /** 待答问题入口的 order（8 = 排在同步按钮 order=9 的上面）。 */
    const GOAL_PENDING_ENTRY_ORDER = 8;
    /** 提交答案用的 op（与服务端 src/state-route.js 的 GOAL_ASK_ANSWER_OP 逐字一致）。 */
    const GOAL_ASK_ANSWER_OP = 'goal-ask-answer';

    /**
     * 抽屉高度上限（2026-12-06 task-147 改口径：**不再是整个会话视口高**）。
     *
     * ★ 用户原话：「高度太高了，最上方看不到，且收起按钮也看不到了！」
     * ★ 现在这一串是 `var(--dsh-conversation-viewport-height)` —— 但**在抽屉自己身上**
     *   这个变量已经被重定义成「还剩多少可见空间」（见 drawerStyle 里那个内联自定义属性：
     *   它把这个变量重定义成 calc(会话视口高 − 输入框那一块)）。
     *   ⇒ 内联这串字不用改，写出来的上限就是「输入框上方还剩的那一屏」⇒ 顶部与右上角 × 始终看得见。
     * ★ 为什么上限不直接写算式：内联这串字被 test/panel-pending.test.mjs 钉死
     *   （'var(--dsh-conversation-viewport-height)'），那个文件不在本单的写区里。
     * ★ 为什么算式不写进注入样式表：test/panel.test.mjs 钉死了「整张样式表里恰好两处 calc()」。
     * ★ 为什么不用写死像素：窗口高度、输入框高度、hero/普通两种形态都在变 ⇒ 只能算，不能写死。
     */
    const PENDING_LIST_MAX_HEIGHT = 'var(--dsh-conversation-viewport-height)';

    /** 一行三段（同步按钮 ｜ 进度条 ｜ 铃铛）挂的槽位（输入框正上方那一行）。 */
    const GOAL_DOCK_ROW_SLOT = 'conversation.input.dock';

    /** 一行三段的条目 id。 */
    const GOAL_DOCK_ROW_ENTRY_ID = 'dsh-goal-contract-dock-row';

    /**
     * 一行三段的 order（**9**）。
     *
     * ★ 宿主原生目标横幅挂的是同一个槽位、order=10
     *   （app.asar:dsh/node_modules/@deepseek-ai/dsh-client-ui-goal/src/client/index.ts:102-105）
     *   ⇒ 9 排在它**正上方**：三段一行在上、原生横幅一行在下
     *   （2026-12-06 用户原话「把我们的这一行放到原生的 Dsh 目标的上方，就是对调一下位置」）。
     *
     * ★ 宿主到底怎么排（app.asar:dsh/node_modules/@deepseek-ai/dsh-client-ui-renderer/src/client/scoped-slots.tsx:1481-1498）：
     *   list 槽的条目按 `order` **升序**排（`rows.sort((a, b) => a.order - b.order)`，缺省 0），
     *   同值时保持注册顺序（Array.prototype.sort 稳定）⇒ 必须取一个**没被占用**的整数值。
     * ★ 这个槽上已被占用的 order（读到的真值；**只记形状、不点名具体插件** ——
     *   上架硬要求：src/ 里不许出现任何具体生态名，认形状不认名字）：
     *   0=todo（宿主 TodoDock）、5=费用条（另一个工作区插件的 qstrip）、5=工作树（另一个工作区插件的子面板）、
     *   8=审批条（另一个工作区插件的审批入口 —— **这个位置已经被别人占了**）、
     *   10=goal（宿主原生目标横幅）、20=queue（宿主 QueueDock）
     *   ⇒ **9 是空位**：只有本行与原生横幅互换了先后，其它条目的相对次序一个字都不变。
     *   ★ 选 9 的**唯一依据**就是「8 已被占用」这一条 ⇒ 这条事实必须留着（只是不许点名是谁占的）。
     */
    const GOAL_DOCK_ROW_ENTRY_ORDER = 9;

    /** 铃铛按钮的 DOM id（抽屉关闭后焦点回到它）。 */
    const PENDING_BELL_ELEMENT_ID = 'dsh-goal-contract-pending-bell';

    /** 铃铛可点区域（px）：**不小于 44×44**（可触达尺寸）。 */
    const PENDING_BELL_HIT_SIZE = 44;

    /**
     * 抽屉宽度（2026-12-06 task-147：**跟随主会话文字宽度**，不再写死 420px）。
     *
     * ★ 用户原话：「宽度可以拉宽，准确说是跟随主会话宽度但不要完全覆盖，留左右两侧，
     *   也就是跟主会话文字的宽度一样且随之变化！」
     * ★ 「主会话文字宽度」由什么决定（宿主给的变量，查得到）：
     *   `--dsh-chat-content-width` —— 宿主写在**会话容器**上（dsh-client-ui-conversation：
     *   `--dsh-chat-content-width:var(--dsh-chat-user-width,
     *     clamp(680px, calc(var(--dsh-conversation-column-width,0px) * .64), 920px))`）；
     *   而 `--dsh-conversation-column-width` 是宿主按**会话列的实际宽度**实时写进去的
     *   （`target.style.setProperty("--dsh-conversation-column-width", `${column}px`)`）
     *   ⇒ 窗口拉宽/变窄、侧栏开合，它都跟着变 ⇒ 抽屉也跟着变。
     * ★ 为什么这一行（dock 行）本来就等于主会话文字列宽：
     *   `.gb-dock-row` 的 max-width = calc(var(--dsh-composer-card-max-width) − dock-inset*4)
     *   = calc(chat-content-width + 32 − 32) = chat-content-width。
     * ⇒ 抽屉宽度用 100%（= 那一行 = 主会话文字列）就与主会话文字左右对齐、两侧自然留边。
     * ★ 回落：宿主哪天没有这个变量 ⇒ 100%（仍是那一行的宽度 ⇒ 仍然左右对齐）。
     */
    const PENDING_DRAWER_WIDTH = 'var(--dsh-chat-content-width, 100%)';

    /**
     * 提交按钮**左边**那句说明。
     *
     * ★ 用户 2026-12-06 原话：「这个提交按钮你得搞清楚它是提交全部还是提交当前问题，
     *   按照设计应该是提交当前问题才对，你可以在旁边稍微提交按钮的左边注释一下，
     *   写清楚这个按钮只是提交当前问题」。
     */
    const PENDING_SUBMIT_HINT = '只提交当前这一条提问，其余仍留在铃铛里';

    // ★★ task-176：铃铛**首次出现**时给的一句说明（**只出现一次**）。
    //   ★ 文案说清「这个铃铛是干什么的」：模型挂起的问题在这里，点开回答。
    const PENDING_BELL_HINT = '模型挂起的问题在这里，点开回答';
    /** 「铃铛说明已看过」的标记（localStorage 的 key；取不到就靠模块级标记兜底）。 */
    const PENDING_BELL_HINT_KEY = 'dsh-goal-contract.bell-hint-seen';
    /** 模块级：本次运行里铃铛说明已经显示过了（localStorage 取不到时的兜底）。 */
    let pendingBellHintShown = false;

    /**
     * 铃铛说明**是不是已经看过**（纯读，不写）。
     *
     * ★ 两层：localStorage（跨重启）+ 模块级标记（本次运行）。
     *   localStorage 取不到（无痕模式）⇒ 当作没看过（宁可多说一句，不许用户一头雾水）。
     *
     * @returns {boolean}
     */
    function isPendingBellHintSeen() {
        if (pendingBellHintShown) return true;
        try {
            if (typeof localStorage === 'undefined' || !localStorage) return false;
            return localStorage.getItem(PENDING_BELL_HINT_KEY) === '1';
        } catch {
         // degrade: 读不到 ⇒ 这一格退成 false（降级）
            return false;
        }
    }

    /**
     * 记一笔「铃铛说明看过了」（写 localStorage；写不进去就只靠模块级标记）。
     */
    function markPendingBellHintSeen() {
        pendingBellHintShown = true;
        try {
            if (typeof localStorage === 'undefined' || !localStorage) return;
            localStorage.setItem(PENDING_BELL_HINT_KEY, '1');
        } catch {
         // degrade: 存不了（无痕模式）就只在本次运行里算看过 —— 不许抛错。
            // 存不了（无痕模式）就只在本次运行里算看过 —— 不许抛错。
        }
    }

    /**
     * 把「铃铛说明看过了」的标记清掉（**给测试用**）。
     */
    function resetPendingBellHintSeen() {
        pendingBellHintShown = false;
    }

    /**
     * 建「铃铛首次出现」那一句说明的组件（**独立组件**：它自己的钩子自己挂）。
     *
     * ★ 为什么放在**输入框上方那一行的中间那一列**（而不是铃铛自己里面）：
     *   铃铛在第三列（窄），那句话太长会挤扁那一行 ⇒ 放中间那一列（宽），
     *   用户一眼能看到「那个铃铛是干什么的」。
     * ★ **只出现一次**：看过之后（点「知道了」或读过一次 localStorage）就再也不出现。
     * ★ **不挡干活**：一行普通文字 + 一个「知道了」按钮，不抢焦点、不拦任何操作。
     *
     * @param {any} React 宿主的 React。
     * @returns {Function} 组件。
     */
    function createPendingBellHint(React) {
        const h = React.createElement;
        const { useState } = React;
        const wrapStyle = {
            boxSizing: 'border-box',
            width: '100%',
            minWidth: '0',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            flexWrap: 'wrap',
            padding: '2px 0',
        };
        const textStyle = {
            fontSize: '12px',
            lineHeight: '18px',
            color: 'var(--dsw-alias-label-tertiary)',
        };
        const buttonStyle = {
            flex: '0 0 auto',
            minHeight: '22px',
            padding: '0 8px',
            borderRadius: '11px',
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-label-secondary)',
            fontSize: '11px',
            lineHeight: '16px',
            cursor: 'pointer',
        };

        function PendingBellHint() {
            // ★ 初值 = 「还没看过」；看完就把它关掉（本地 state + 落盘标记）。
            const [open, setOpen] = useState(!isPendingBellHintSeen());
            if (open) markPendingBellHintSeen();
            if (!open) return null;
            return h('div', {
                'data-role': 'pending-bell-hint',
                style: wrapStyle,
            },
                h('span', { style: textStyle }, PENDING_BELL_HINT),
                h('button', {
                    type: 'button',
                    className: 'gb-focus',
                    'data-role': 'pending-bell-hint-dismiss',
                    onClick: () => setOpen(false),
                    style: buttonStyle,
                }, '知道了'));
        }

        return PendingBellHint;
    }

    /**
     * 抽屉左目录里**当前选中**的那一条（模块级）。
     *
     * ★ 为什么放模块级而不是 useState：**不许新增 hook 调用**
     *   （客户端是「假 React」，hooks 靠调用顺序喂状态）⇒ 只能复用已有的状态槽。
     *   这里用模块级记住选择，再用 drafts 的「同值新对象」触发一次重渲染。
     */
    const pendingSelection = { callId: '' };

    /** 抽屉当前是否打开（模块级：Esc 监听器注册在 effect 里，闭包拿不到最新的 open）。 */
    const pendingDrawerOpen = { value: false };

    // ── T28：真机诊断探针（临时、只读） ─────────────────────────────────────────
    //
    // ★ 为什么要有这一段（2026-12-04 真机 bug）：
    //   「待答问题清单」入口在真机上**从来不显示**，已连修四轮（①挂载时主动取数
    //   ②服务端状态路由返回待答问题 ③会话 id 回落 ④空数组不再当「取到了」）——
    //   四轮都只靠单测绿收口，**从没拿到渲染进程里的真实读数**
    //   （外部 HTTP 请求被登录令牌挡 401 / 页面脚本通道被安全策略挡 / 截图与放大只能看像素、
    //     看不到组件状态）。主代理已用真实数据跑通判定链（投影算得出 3 条 → hasPendingQuestionsInfo
    //   = true → entries.length = 3 → 文案「查看待你回答的模型提问（还有 3 个）」），**逻辑全对**但界面上没有那个控件
    //   ⇒ 逻辑与显示之间有一道看不见的墙 ⇒ 这一段**只读**：把那道墙两边的读数打出来。
    //
    // ★ 三条硬约束（改这一段的时候别踩）：
    //   ① **不改任何行为**：只读已有对象，不发请求、不改状态、不改渲染输出；
    //   ② **失败不影响功能**：整段包 try/catch（探针炸了不许连累取数与界面）；
    //   ③ **限频**：同一 sessionId 的同一 step 只打一次（读数变了才算新的一条）⇒ 不刷屏。
    //
    // ★ **临时**：拿到读数后由主代理决定保留还是删掉。
    // ★ 探针一律用 **console.warn**（不用 log 那一档 —— 宿主可能把它过滤掉）。

    /** 探针日志前缀（便于 grep）。 */
    const PENDING_PROBE_PREFIX = '[dsh-goal-contract][PENDING-PROBE]';

    /** 探针打过的读数（`sessionId → step → 已打过的读数指纹`）。 */
    const pendingProbeSeen = new Map();

    /**
     * 打一行探针读数（**限频 + 绝不抛**）。
     *
     * ★ 限频口径：指纹 = 这一步**读数内容的 JSON** ⇒
     *   - 同一个会话、同一步、读数一模一样 ⇒ **不再打**（不刷屏）；
     *   - 读数变了（判定翻转、取数回来了）⇒ 再打一条新的（能看出变化过程）。
     *
     * @param {string} step 这一步叫什么（mount / load / judge / register）。
     * @param {string} sessionId 会话 id（注册那一步还没有会话，用空串）。
     * @param {any} readings 这一步的读数（普通对象）。
     * @returns {boolean} 这次是不是真打出来了（被限频挡掉 → false）。
     */
    function probePendingReadings(step, sessionId, readings) {
        try {
            // ★★ 2026-12-09：默认闭嘴（与主分支一致；用户报障：打开 DevTools 满屏黄条）。
            //   要调试时才显式打开：`globalThis.__DSH_GOAL_CONTRACT_PROBE__ = true` 再刷新页面。
            if (globalThis.__DSH_GOAL_CONTRACT_PROBE__ !== true) return false;
            const key = typeof sessionId === 'string' ? sessionId : '';
            const name = typeof step === 'string' && step !== '' ? step : 'unknown';
            const payload = isPlainObject(readings) ? readings : {};
            const fingerprint = safeText(JSON.stringify(payload), '');
            const bucket = pendingProbeSeen.get(key) ?? new Map();
            if (bucket.get(name) === fingerprint) return false;
            console.warn(
                PENDING_PROBE_PREFIX + ' ' + JSON.stringify({ step: name, sessionId: key, ...payload }),
            );
            bucket.set(name, fingerprint);
            pendingProbeSeen.set(key, bucket);
            return true;
        } catch {
         // degrade: 探针坏了不许影响功能（连界面都不许）。
            // 探针坏了不许影响功能（连界面都不许）。
            return false;
        }
    }

    /**
     * 把投影视图里的「待答问题清单」读成界面要用的形状（**纯函数**：好单测）。
     *
     * ★ 视图形状（与服务端 src/projection.js 的 pendingSummaryOf 一致）：
     *   - **没有待答问题时视图就是原来的 payload**（没有 `pendingCount` / `pending` 两个键）
     *     ⇒ 消费方必须写 `view.pendingCount ?? 0`（这里就是这么写的）；
     *   - 有待答问题时多两个键：`pendingCount`（数字）与 `pending`（数组）。
     *
     * ★ 数字口径：`count` = **还没答的**条数（「查看待你回答的模型提问（还有 N 个）」里的那个 N）。
     *   投影给的 `pendingCount` 数的是**全部**条目（含已答的）—— 直接拿它当 N 的话，
     *   答完一条那个数字也不会变小 ⇒ 用户看到的读数会骗人。
     *   `total` 才是投影给的那个总数（留在这儿备查，界面上不显示）。
     *
     * ★★★ T58a（2026-12-05 真机 bug）：**计数与渲染必须同源**。
     *   返回三份清单，用途各不相同：
     *     · `entries` —— **全量**（含 `answered` / `voided`）；提交时按 `callId` 找得到那条，
     *       所以它**必须**留着全部条目。
     *     · `unanswered` —— **还没答的那份**（`status` 既不是 `answered` 也不是 `voided`）；
     *       ★ **它就是界面要画出来的那份** ⇒ 浮窗里只会有还没答的问题。
     *     · `count` —— `unanswered.length`（**不是**另算一遍）⇒ 入口那句「查看待你回答的模型提问（还有 N 个）」
     *       与实际画出来的卡片数**永远是同一个数**。
     *   以前是 `count` 过滤了、`entries` 没过滤 ⇒ 两套口径各算各的
     *   ⇒ 已答 / 已作废的问题仍然被画成一张可编辑的待答卡（用户报的现象）。
     *
     * ★ `multiSelect` 两个拼法都认：`multiSelect`（投影文档里的写法）与
     *   `multi_select`（`goal_ask` 工具 schema 里的真名，src/tools.js）——
     *   投影是把题目**原样**抄进摘要的，所以真机上来的多半是下划线那个。
     *
     * @param {any} view 投影视图（可以没有 `pending` / `pendingCount` 两个键）。
     * @param {any} [sent] 本地「已提交」记录（`{ [callId]: 答案 }`）——
     *   ★ T58c：**提交成功的那次已经了结** ⇒ 不算「还在等」⇒ 不进 `unanswered`。
     * @returns {{count: number, total: number, entries: Array<{callId: string, status: string, title: string, questions: any[]}>, unanswered: Array<{callId: string, status: string, title: string, questions: any[]}>}}
     */
    function formatPendingQuestionsView(view, sent = {}) {
        const source = isPlainObject(view) ? view : {};
        const list = Array.isArray(source.pending) ? source.pending : [];
        const entries = [];
        for (const item of list) {
            if (!isPlainObject(item)) continue;
            const questions = Array.isArray(item.questions) ? item.questions : [];
            entries.push({
                callId: String(item.callId ?? ''),
                status: String(item.status ?? 'pending'),
                title: String(item.title ?? ''),
                questions: questions.map((one) => ({
                    id: String(one?.id ?? ''),
                    // ★ 问题原文**一字不改**（不改写、不截断、不补标点）。
                    question: typeof one?.question === 'string' ? one.question : '',
                    detail: typeof one?.detail === 'string' ? one.detail : '',
                    header: typeof one?.header === 'string' ? one.header : '',
                    multiSelect: one?.multiSelect === true || one?.multi_select === true,
                    options: Array.isArray(one?.options)
                        ? one.options.map((opt) => ({
                            label: typeof opt?.label === 'string' ? opt.label : '',
                            description: typeof opt?.description === 'string' ? opt.description : '',
                        }))
                        : [],
                })),
            });
        }
        const declared = Number(source.pendingCount ?? 0);
        const total = Number.isFinite(declared) && declared > 0 ? declared : entries.length;
        // ★★★ T43：算了结的口径 = `answered`（已答）**或** `voided`（已作废）。
        //   作废 = 用户在正文里回答了、或者模型自己撤了那条挂起的问题 ⇒ 不该再算「还在等」。
        // ★★★ T58a：**过滤只做一次**，过滤结果同时喂给「计数」和「渲染」——
        //   `unanswered` = 还没答的那份（界面要画的就是它）；
        //   `count` = `unanswered.length`（**不是**另算一遍）⇒ 两边永远同一个数。
        // ★★★ T58c：**本地刚提交成功的那次也算「了结」**（不等后台把状态推成 `answered`）——
        //   用户在浮窗里点「提交」成功 ⇒ 那张卡**立刻**从浮窗里消失 ⇒
        //   `sent` 里有的 callId 也不进 `unanswered`。
        //   ★ 过滤**仍然只在这一个地方**做 ⇒ 入口那句「查看待你回答的模型提问（还有 N 个）」也跟着少 1，
        //     与实际画出来的卡片数**仍然同源**（T58a 的口径不许被破坏）。
        const sentMap = isPlainObject(sent) ? sent : {};
        const unanswered = entries.filter((entry) => entry.status !== 'answered'
            && entry.status !== 'voided'
            && !Object.hasOwn(sentMap, entry.callId));
        const count = unanswered.length;
        return { count, total, entries, unanswered };
    }

    /**
     * 入口按钮**折叠态**的文案（**中文兜底**；英文界面走 locale 键 `pending.open`）。
     *
     * ★ 文案是用户 2026-12-05 拍板的：「查看待你回答的模型提问（还有 N 个）」——
     *   **保留未答条数**（条数是最有用的信息，删掉反而要用户点开才知道有几条）。
     * ★ `%%COUNT%%` 是**我们自己**的占位符（不是宿主那套 `{param}` 语法）——
     *   宿主那边就算做参数插值也碰不到它 ⇒ 条数由 `formatPendingEntryLabel` 自己填。
     */
    const PENDING_ENTRY_OPEN_LABEL = '查看待你回答的模型提问（还有 %%COUNT%% 个）';

    /**
     * 入口按钮**展开态**的文案（**中文兜底**；英文界面走 locale 键 `pending.close`）。
     *
     * ★ 用户 2026-12-05 拍板的：「关闭提问窗口」（这时清单已经摊开，条数不用再说一遍）。
     */
    const PENDING_ENTRY_CLOSE_LABEL = '关闭提问窗口';

    /** 没有未答问题时的兜底文案（按钮那时候本来就不渲染 —— 纯函数的边角口径）。 */
    const PENDING_ENTRY_EMPTY_LABEL = '待答问题（已全部回答）';

    /**
     * 取一条 locale 文案（**取不到就用中文兜底**）。
     *
     * ★ 为什么必须这么兜底：宿主的 translate 在三种情况下给不了词条 ——
     *   ① 压根没装 locale 服务；② 键没注册；③ **把键名原样吐回来**。
     *   第三种最坑：按钮上会写着「pending.open」，比中文兜底还难看。
     *   ⇒ 一律按「拿不到就当没有」处理，回落中文常量。
     *
     * @param {any} translate locale 的 translate 函数（可以没有）。
     * @param {string} key 词条键。
     * @param {string} fallback 中文兜底。
     * @returns {string}
     */
    function readPendingLocaleText(translate, key, fallback) {
        if (typeof translate !== 'function') return fallback;
        let value = '';
        try {
            value = translate(key);
        } catch {
         // degrade: locale 服务抽风也不许连累界面。
            // locale 服务抽风也不许连累界面。
            return fallback;
        }
        if (typeof value !== 'string') return fallback;
        const text = value.trim();
        if (text === '' || text === key) return fallback;
        return value;
    }

    /**
     * 入口按钮的文案（**纯函数**）。
     *
     * ★ 两种形态（用户 2026-12-05 拍板）：
     *   ① 折叠态（没点开）：「查看待你回答的模型提问（还有 N 个）」
     *      —— **带未答条数**（条数是最有用的信息，删掉要用户点开才知道有几条）；
     *   ② 展开态（点开了）：「关闭提问窗口」。
     *
     * ★ 英文界面**不许留中文**：走 locale 键（`pending.open` / `pending.close`），
     *   拿不到才回落中文常量（回落的是中文，**不是**键名）。
     *
     * @param {number} count 还没答的条数。
     * @param {{open?: boolean, translate?: Function}} [options] 展开态与 locale 的 translate。
     * @returns {string}
     */
    function formatPendingEntryLabel(count, options = {}) {
        const opts = isPlainObject(options) ? options : {};
        const open = opts.open === true;
        const translate = typeof opts.translate === 'function' ? opts.translate : null;
        const value = Number(count);
        if (open) {
            // ★ 展开态：按钮变成「关闭提问窗口」（清单已经摊开，条数不用再说一遍）。
            return readPendingLocaleText(translate, 'pending.close', PENDING_ENTRY_CLOSE_LABEL);
        }
        if (!Number.isFinite(value) || value <= 0) {
            // ★ 没有未答问题 ⇒ 按钮本来就不渲染（这里只是纯函数的边角口径）。
            return readPendingLocaleText(translate, 'pending.empty', PENDING_ENTRY_EMPTY_LABEL);
        }
        const template = readPendingLocaleText(translate, 'pending.open', PENDING_ENTRY_OPEN_LABEL);
        return template.replace(/%%COUNT%%/g, String(value));
    }

    /**
     * 把「用户填的东西」拼成服务端要的答案数组（**纯函数**：好单测）。
     *
     * ★ 形状（服务端 src/state-route.js 的 GOAL_ASK_ANSWER_OP 认的）：
     *   `[{ id, selected: [...], custom? }]` —— **每道题一条**（顺序跟题目一致）。
     *   - 单选：`selected` 里放**一个**选项标签；多选：放**多个**；
     *   - 备注进 `custom`（官方答题卡也有这个字段 —— 别的插件删掉它，
     *     用户就只能「取消」或者「选最接近的那个」）；
     *   - 没答的题：`selected` 给空数组、**不带** `custom`。
     *
     * @param {any[]} questions 那次提问的题目数组。
     * @param {any} answers 用户填的内容（`{ [题目id]: { selected: [...], custom: '' } }`）。
     * @returns {Array<{id: string, selected: string[], custom?: string}>}
     */
    function buildPendingAnswers(questions, answers) {
        const list = Array.isArray(questions) ? questions : [];
        const given = isPlainObject(answers) ? answers : {};
        return list.map((one) => {
            const id = String(one?.id ?? '');
            const mine = isPlainObject(given[id]) ? given[id] : {};
            const selected = Array.isArray(mine.selected)
                ? mine.selected.filter((x) => typeof x === 'string' && x !== '')
                : [];
            const custom = typeof mine.custom === 'string' ? mine.custom.trim() : '';
            const item = { id, selected };
            if (custom !== '') item.custom = custom;
            return item;
        });
    }

    /**
     * 把服务端回的响应体读成「成功 / 失败 + 中文原因」（**纯函数**）。
     *
     * ★ 服务端回两种：成功 `{ ok: true }`；失败 `{ ok: false, error: '<中文原因>' }`。
     *   失败时**原样显示**那个中文原因（用户要知道自己填的哪里不对），不许换成英文或代号。
     *
     * @param {any} payload 响应体（解析失败 → null）。
     * @returns {{ok: boolean, error: string}}
     */
    function readPendingAnswerOutcome(payload) {
        if (!isPlainObject(payload)) return { ok: false, error: '服务端没有回内容' };
        if (payload.ok === true) return { ok: true, error: '' };
        const reason = typeof payload.error === 'string' ? payload.error.trim() : '';
        return { ok: false, error: reason === '' ? '服务端拒绝了这次提交' : reason };
    }

    /**
     * 一份视图里**有没有待答问题的信息**（`pendingCount` / `pending` 两个键）。
     *
     * ★ 为什么单独一个判据：投影视图**没有待答问题时就是原来的 payload**
     *   （那两个键压根不存在）—— 所以「视图里没有这两个键」= 「这份数据说不了待答的事」。
     * ★ 数字必须**真的是数字**才认（`Number(null)` 是 0，`Number(undefined)` 是 NaN ——
     *   都不能当成「有待答信息」）。
     *
     * ★★★ 2026-12-04 真机 bug：**空数组被当成「取到了」⇒ 兜底路「假成功」**。
     *   以前这个判据是「`pending` 是数组就 true」—— **空数组也 true**。
     *   而状态路由在服务端**读不到**待答问题时回的正是 `{pendingCount: 0, pending: []}`
     *   （服务端投影句柄是**异步**注册的，注册完成前 `readPendingEntries` 直接返回 `[]`）
     *   ⇒ 客户端把这份**空**数据当成「取到了待答问题」写进 state，两处坏处叠在一起：
     *     · 渲染出口 `pending.unanswered.length === 0` ⇒ 一个字都不渲染；
     *     · 更狠的是 `applyView` 的守卫「已经有**带待答信息**的视图了 → 不覆盖」被这份
     *       空数据满足了 ⇒ 之后订阅推来的**真视图**被挡掉 ⇒ 入口永远不出现
     *       ⇒ **假成功**：既不再走别的路，也不会重取（`useEffect` 依赖只有 `[sessionId]`）。
     *   ⇒ 现在只有**真有待答条目**才算「说得了待答的事」：
     *     · `pending` 是数组 ⇒ **以它为准**：长度 > 0 才算（空数组 = 没有待答条目）。
     *     * 没有 `pending` 键 ⇒ 才看 `pendingCount`：必须是**有限的正数**
     *       （0 / 负数 / NaN / 非数字都不算）。
     *   ★ 为什么 `pending` 数组在场时**以它为准**（不看计数）：
     *     真机上「渲染画得出来」只认 `pending` 数组（`formatPendingQuestionsView` 的 entries
     *     就是从它来的）。万一来份自相矛盾的数据（`pendingCount: 2` 但 `pending: []`），
     *     按数组算 ⇒ 这份数据**画不出任何卡片** ⇒ 就该判「说不了待答的事」
     *     ⇒ 兜底路继续走、订阅推来的真视图也**不会**被这份空数据挡住（同一个假成功坑）。
     *
     * @param {any} view 投影视图 / 状态路由载荷。
     * @returns {boolean}
     */
    function hasPendingQuestionsInfo(view) {
        if (!isPlainObject(view)) return false;
        // ★ `pending` 是数组 ⇒ 必须**真的有条目**（长度 > 0）才算「说得了待答的事」。
        //   （**空数组不算** —— 它是「服务端读不到待答问题」时回的那个形状。）
        if (Array.isArray(view.pending) && view.pending.length > 0) return true;
        // ★ 没有真条目 ⇒ 才看 `pendingCount`：必须是**有限的正数**
        //   （0 / 负数 / NaN / 非数字都不算「有待答信息」）。
        return typeof view.pendingCount === 'number'
            && Number.isFinite(view.pendingCount)
            && view.pendingCount > 0;
    }

    /**
     * 投影视图里「待答清单」的**稳定指纹**（**纯函数**：好单测）。
     *
     * ★ 用途（task-127）：判断投影那份的待答清单**变没变**。
     *   投影那份**不直接上屏**（它没合并「待答结算」⇒ 画出来就是旧问题）⇒
     *   它只当**信号**：清单变了 ⇒ 走状态路由重新取一次数（那份才是权威）。
     * ★ 只看 `callId` + `status`：题目正文改了不算「变了」（重画一遍不值当）。
     * ★ 空串 = 那份视图里**没有**待答条目（第一次拿到时用它当基线）。
     *
     * @param {any} view 投影视图（可以没有 `pending` 数组）。
     * @returns {string} 指纹。
     */
    function pendingListKeyOf(view) {
        const list = isPlainObject(view) && Array.isArray(view.pending) ? view.pending : [];
        const parts = [];
        for (const one of list) {
            if (!isPlainObject(one)) continue;
            parts.push(`${String(one.callId ?? '')}:${String(one.status ?? 'pending')}`);
        }
        return parts.join('|');
    }

    /**
     * 读投影脸的当前快照（**只读、绝不抛**）。
     *
     * ★ 快照**只是诊断读数 + 「变了没有」的基线**（task-127）：
     *   它**不再**是浮窗的数据源（那份没合并「待答结算」⇒ 画出来就是旧问题）。
     *
     * @param {any} face 投影脸（可以没有 `getSnapshot`，也可以没有）。
     * @returns {any} 快照（取不到 → null）。
     */
    function readFaceSnapshot(face) {
        try {
            if (face && typeof face.getSnapshot === 'function') {
                const value = face.getSnapshot();
                if (value !== undefined && value !== null) return value;
            }
        } catch {
         // degrade: 取快照失败不算错 —— 走下一条路。
            // 取快照失败不算错 —— 走下一条路。
        }
        return null;
    }

    /**
     * 挂载时**主动取一次**当前视图（**不许只等推送**）。
     *
     * ★★ 为什么必须有这一步（真机现象：重启 DSH 后调 goal_ask，输入框上方没有「查看待你回答的模型提问（还有 N 个）」）：
     *   `PendingQuestionsEntry` 的 `state` **只在投影订阅的回调里**被赋值，
     *   而渲染出口是 `if (state === null || state.sessionId !== sessionId) return null;`
     *   —— `state` 为 null 就**整块不渲染**。
     *   `subscribeGoalContractFace` 末尾虽然会主动 `emit(undefined)` 想取一次快照，
     *   但它**依赖 `face.getSnapshot` 存在**：真实宿主里取不到当前视图时，
     *   `emit` 因 `data === null` 直接 return ⇒ 回调永远不来 ⇒ `state` 永远停在 null
     *   ⇒ 入口永远不显示。
     *   ⇒ 订阅**不保证**推一次当前值，必须**自己先取一次**。
     *
     * ★★ task-127（2026-12-06）：**只有一条路** —— 状态路由。
     *   ① ~~`face.getSnapshot()`：宿主给了快照就直接用（零网络、零延迟）~~ ⇒ **删掉了**。
     *      投影那份（快照）**没有**合并「待答结算」（用户在正文里答的、模型作废的，
     *      在投影里都还是「待答」）⇒ 拿它当数据 ⇒ **浮窗先闪一遍已经答过/作废掉的旧问题**。
     *      ⇒ 快照现在**只当诊断读数**（喂给 probe），**绝不**当数据源返回。
     *   ② **状态路由**（**唯一权威**）：`POST STATE_ROUTE_PATH` + `buildStateRequestInit(sessionId)`
     *      （照抄同步按钮 `createGoalSyncButton` 的取数写法，响应也用 `readStateResponse` 读），
     *      从返回载荷里读 `pendingCount` / `pending`（**待答结算已经合并在里面**）。
     *
     * ★ 状态路由取不到 → 返回 null ⇒ 调用方**保持不渲染**（不渲染空壳、不报错刷屏）。
     * ★ 失败一律吞掉：取数失败不该让这条 dock 炸掉（也不重试、不轮询）。
     *
     * @param {string} sessionId 会话 id。
     * @param {any} [face] 投影脸（**只用于诊断读数**：快照那份**不再**当数据源）。
     * @param {Function} [probe] **可选的只读探针**（T28，临时）：取数途中把读数递给调用方。
     *   ★ 不给（默认 `null`）⇒ 一行探针代码都不执行 ⇒ 行为与以前**逐字一样**；
     *   ★ 给了也只是**旁听**：探针抛错被吞掉，取数结果一字不变。
     * @param {{refreshSeq?: number|null, trigger?: any}} [options] **可选**：
     *   `refreshSeq` = 刷新信号序号、`trigger` = 触发源（同一份投影视图）
     *   ⇒ 同一个信号只发**一条**请求（T4：取数仓库靠它们去重）。
     * @returns {Promise<any|null>} 视图（取不到 → null）。
     */
    function loadPendingQuestionsView(sessionId, face, probe = null, options = {}) {
        const opts = isPlainObject(options) ? options : {};
        // ★ 探针（临时、只读）：把取数途中的读数递给调用方。
        //   `probe` 不给 ⇒ 这一句就是空转 ⇒ **行为一字不变**。
        const report = (readings) => {
            if (typeof probe !== 'function') return;
            try {
                probe(readings);
            } catch {
         // degrade: 探针坏了不许影响取数。
                // 探针坏了不许影响取数。
            }
        };
        // ① 快照（**只读、不当数据源**：读它只是为了诊断读数 + 「变了没有」的基线）。
        const snapshot = readFaceSnapshot(face);
        report({
            snapshotPresent: snapshot !== null,
            snapshotHasPendingInfo: hasPendingQuestionsInfo(snapshot),
        });
        // ★★ task-127：**不再**「快照里有待答信息就直接用快照」。
        //   投影那份（快照）**没有**合并「待答结算」（用户在正文里答的、模型作废的，
        //   在投影里都还是「待答」）⇒ 拿它当数据 ⇒ 浮窗先闪一遍旧问题。
        //   ⇒ 快照只当**诊断读数**（上面那行 report），**绝不**当数据源返回。
        const id = typeof sessionId === 'string' ? sessionId : '';
        if (id === '') {
            report({ routeSkipped: 'empty-session-id' });
            // ★ 没有会话 id ⇒ 状态路由问不了 ⇒ **不渲染**（宁可不画，也不画旧问题）。
            return Promise.resolve(null);
        }
        // ② 状态路由（**唯一权威**：待答结算已经合并在里面了 —— 与服务端 src/state-route.js 的只读状态路由同一个口）。
        // ★★ T4：走**按会话的取数仓库** ⇒ 横幅 / 进度条 / 面板**共用同一份**；
        //   同一个刷新信号（同一个 `refreshSeq` + 同一份视图）⇒ 只发**一条**请求。
        return Promise.resolve()
            .then(() => getGoalState(id, {
                refreshSeq: opts.refreshSeq ?? null,
                trigger: opts.trigger ?? null,
            }))
            .then((result) => {
                report({ httpStatus: Number(result?.status) || null });
                const data = isPlainObject(result?.data) ? result.data : null;
                report({
                    routeOk: result?.ok === true,
                    routeStatus: Number(result?.status) || null,
                    payloadPendingCount: data && typeof data.pendingCount === 'number' ? data.pendingCount : null,
                    payloadPendingLength: Array.isArray(data?.pending) ? data.pending.length : null,
                });
                if (!result || result.ok !== true) return null;
                // ★ 载荷里没有待答信息 ⇒ 这条路也说不了待答的事（当没取到）。
                if (!hasPendingQuestionsInfo(data)) return null;
                return data;
            })
            .catch(() => null);
    }

    /**
     * 建「待答问题清单」组件（注册在 `conversation.input.dock`，order=8）。
     *
     * ★ 三件事：
     *   ① 入口：没有待答问题 → **什么都不渲染**；有 → 「查看待你回答的模型提问（还有 N 个）」（点开 / 收起）；
     *   ② 清单区：一列卡片（每张卡 = 一次提问 = 一个 callId），可滚动逐条答；
     *   ③ 提交：POST 状态路由的 goal-ask-answer，成功 ⇒ 那张卡立刻从浮窗里消失（不等后台同步），
     *      失败显示服务端给的**中文原因**并保留已填内容。
     *
     * ★ 已答 / 已作废 / 刚提交成功的那张卡都不再渲染（浮窗里只剩还没答的）。
     *
     * @param {any} React 宿主提供的 React。
     * @param {any} [translate] locale 的 translate 函数（没有 → 按钮文案用中文兜底）。
     * @param {any} [ctx] 插件上下文（取宿主的 `sessions` 服务用；没有 → 降级为「数据源不可用」）。
     * @returns {Function} 组件。
     */
    function createPendingQuestionsEntry(React, translate = null, ctx = null) {
        const h = React.createElement;
        const { useEffect, useState } = React;
        ensureGoalContractStyles();

        const rowStyle = {
            display: 'flex',
            // ★ 一列：入口在上、清单在下（不挤在按钮右边）。
            flexDirection: 'column',
            justifyContent: 'flex-start',
            alignItems: 'flex-start',
            paddingRight: 8,
            paddingTop: 2,
            paddingBottom: 0,
        };
        const toggleStyle = {
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            flex: '0 0 auto',
            minHeight: '26px',
            maxWidth: '100%',
            padding: '0 8px',
            borderRadius: '13px',
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-label-secondary)',
            fontSize: '12px',
            lineHeight: '18px',
            whiteSpace: 'normal',
            cursor: 'pointer',
        };
        const cardStyle = {
            boxSizing: 'border-box',
            width: '100%',
            minWidth: '0',
            border: '1px solid var(--dsw-alias-border-l2)',
            borderRadius: '10px',
            background: 'var(--dsw-alias-bg-module-platform)',
            padding: '10px 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
        };
        const cardTitleStyle = {
            fontSize: '12px',
            lineHeight: '18px',
            fontWeight: '600',
            color: 'var(--dsw-alias-label-secondary)',
            wordBreak: 'break-word',
        };
        const questionStyle = {
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
            minWidth: '0',
        };
        const questionTextStyle = {
            fontSize: '13px',
            lineHeight: '20px',
            color: 'var(--dsw-alias-label-primary)',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
        };
        const detailStyle = {
            fontSize: '12px',
            lineHeight: '18px',
            color: 'var(--dsw-alias-label-tertiary)',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
        };
        const optionStyle = {
            display: 'flex',
            alignItems: 'flex-start',
            gap: '6px',
            fontSize: '12px',
            lineHeight: '18px',
            color: 'var(--dsw-alias-label-secondary)',
            minWidth: '0',
        };
        const optionLabelStyle = {
            whiteSpace: 'normal',
            wordBreak: 'break-word',
            minWidth: '0',
        };
        const noteStyle = {
            boxSizing: 'border-box',
            width: '100%',
            minWidth: '0',
            resize: 'vertical',
            border: '1px solid var(--dsw-alias-border-l2)',
            borderRadius: '6px',
            background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-label-primary)',
            fontSize: '12px',
            lineHeight: '18px',
            padding: '6px 8px',
        };
        const submitStyle = {
            alignSelf: 'flex-start',
            minHeight: '26px',
            padding: '0 10px',
            borderRadius: '13px',
            border: '1px solid var(--dsw-alias-state-business-primary)',
            background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-state-business-primary)',
            fontSize: '12px',
            lineHeight: '18px',
            cursor: 'pointer',
        };
        const errorStyle = {
            fontSize: '12px',
            lineHeight: '18px',
            color: 'var(--dsw-alias-label-error)',
            wordBreak: 'break-word',
        };
        // ★ 2026-12-06（task-128）：铃铛（44×44 热区 + 26px 小药丸）。
        const bellHitStyle = {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            minWidth: PENDING_BELL_HIT_SIZE + 'px',
            minHeight: PENDING_BELL_HIT_SIZE + 'px',
            padding: '0',
            border: '0',
            background: 'transparent',
            cursor: 'pointer',
        };
        const bellPillBase = {
            display: 'inline-flex',
            alignItems: 'center',
            gap: '5px',
            height: '26px',
            padding: '0 8px',
            borderRadius: '13px',
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-label-tertiary)',
            fontSize: '12px',
            lineHeight: '1',
            whiteSpace: 'nowrap',
        };
        // ★ 有待答问题 ⇒ 黄色（宿主语义色一系）；没有 ⇒ 灰色。
        const bellPillOnStyle = {
            ...bellPillBase,
            borderColor: 'var(--dsw-alias-state-warn-primary)',
            color: 'var(--dsw-alias-state-warn-primary)',
        };
        const bellBadgeStyle = {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            minWidth: '16px',
            height: '16px',
            padding: '0 4px',
            borderRadius: '8px',
            background: 'var(--dsw-alias-state-warn-primary)',
            color: 'var(--dsw-alias-bg-layer-1)',
            fontSize: '10px',
            fontWeight: '700',
            lineHeight: '1',
        };
        const bellWordStyle = { fontWeight: '500' };
        const bellIconStyle = { display: 'inline-flex', alignItems: 'center' };
        // ★ 抽屉（覆盖式：Grid 摆位，不用 position）。
        //   宽度 = 主会话文字那一栏的宽度（var(--dsh-chat-content-width)，随主会话宽度变化），
        //   上限 100%（不许比那一行更宽 ⇒ 左右留边、不铺满会话区）。
        //   高度上限 = PENDING_LIST_MAX_HEIGHT；它在抽屉身上被重新定义成「还剩多少可见空间」
        //   （见注入样式表那条 .gb-dock-row-v2 [data-role="pending-drawer"] 规则）。
        const drawerStyle = {
            boxSizing: 'border-box',
            width: PENDING_DRAWER_WIDTH,
            maxWidth: '100%',
            maxHeight: PENDING_LIST_MAX_HEIGHT,
            // ★★★ 高度上限的**真值**：在这个元素身上把「会话视口高」重定义成
            //   「会话视口高 − 输入框那一块」＝ 从那一行往上还剩的可见空间。
            //   ⇒ 上面那行 maxHeight 用的正是这个变量名，所以写出来的上限就是真上限，
            //      顶部标题与右上角 × 始终在可见区内（内容超出时在抽屉内部滚）。
            //   ★ --gb-drawer-space 是**上一行**（.gb-dock-row-v2）记下来的宿主原值
            //     （见注入样式表）—— 同一元素上互相引用会绕成死循环，所以分两层记。
            '--dsh-conversation-viewport-height': 'calc(var(--gb-drawer-space) - var(--dsh-composer-height,152px))',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            border: '1px solid var(--dsw-alias-border-l2)',
            borderRadius: '12px',
            background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-label-primary)',
        };
        const drawerHeadStyle = {
            flex: '0 0 auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            padding: '8px 10px',
            borderBottom: '1px solid var(--dsw-alias-border-l1)',
            background: 'var(--dsw-alias-bg-layer-2)',
        };
        const drawerTitleStyle = { margin: '0', fontSize: '13px', fontWeight: '600' };
        const drawerCloseStyle = {
            width: '28px',
            height: '28px',
            padding: '0',
            lineHeight: '1',
            border: '1px solid transparent',
            borderRadius: '6px',
            background: 'transparent',
            color: 'var(--dsw-alias-label-secondary)',
            fontSize: '16px',
            cursor: 'pointer',
        };
        const drawerBodyStyle = {
            flex: '1 1 auto',
            minHeight: '0',
            display: 'grid',
            gridTemplateColumns: '152px minmax(0, 1fr)',
        };
        const drawerListStyle = {
            borderRight: '1px solid var(--dsw-alias-border-l1)',
            background: 'var(--dsw-alias-bg-layer-2)',
            overflowY: 'auto',
            padding: '6px',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
        };
        const drawerItemStyle = {
            display: 'flex',
            flexDirection: 'column',
            gap: '2px',
            textAlign: 'left',
            cursor: 'pointer',
            padding: '6px',
            borderRadius: '6px',
            border: '1px solid var(--dsw-alias-border-l1)',
            background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-label-secondary)',
            fontSize: '12px',
        };
        const drawerDetailStyle = { minWidth: '0', overflowY: 'auto', padding: '10px' };
        const drawerEmptyStyle = { margin: '0', fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' };
        const drawerFootStyle = {
            flex: '0 0 auto',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            padding: '8px 10px',
            borderTop: '1px solid var(--dsw-alias-border-l1)',
            background: 'var(--dsw-alias-bg-layer-2)',
        };
        // ★ 提交按钮**左边**那句话（次要文字样式，不抢按钮）。
        const submitHintStyle = {
            margin: '0',
            marginRight: 'auto',
            fontSize: '11px',
            lineHeight: '16px',
            color: 'var(--dsw-alias-label-tertiary)',
        };

        function PendingQuestionsEntry(props) {
            // ★ 会话 id：**先看宿主给的 props，再回落模块级记着的那个**
            //   （与进度条 `resolveGoalProgressSessionId` 同一套解析）。
            //   为什么必须回落：宿主渲染这个槽时**不传**会话 id
            //   （源码：`renderSlot("conversation.composer.dock", {})` —— 空对象），
            //   而状态路由必须要会话 id 才给得出契约 ⇒ 只看 props 永远是空串
            //   ⇒ 取数请求发不出去、投影面 `faceOf('')` 也解析不到
            //   ⇒ 两条取数路都断 ⇒ state 永远 null ⇒ 整块不渲染（真机：入口从来不显示）。
            const sessionId = resolveGoalProgressSessionId(props);
            // ★ 顺手记住它（与同步按钮 `GoalSyncButton` 同一手）：
            //   同一屏里**后渲染**的条目（进度条等）也能拿到同一个会话 id。
            rememberGoalSessionId(sessionId);
            // ★ 钩子顺序**不许改**（用例按顺序喂状态）：
            //   state / open / drafts / errors / sent / busy
            const [state, setState] = useState(null);
            const [open, setOpen] = useState(false);
            // 用户填的内容：`{ [callId]: { [题目id]: { selected: [...], custom: '' } } }`。
            const [drafts, setDrafts] = useState({});
            // 每张卡的失败原因（服务端给的中文原因）。
            const [errors, setErrors] = useState({});
            // 本地记住的「已提交」（★ T58c：提交成功后**那张卡立刻从浮窗里消失**，
            //   这份记录就是「它已经了结」的凭据 —— 过滤时用它把那张卡剔掉）。
            const [sent, setSent] = useState({});
            // 正在提交的那张卡（空串 = 没在提交）。
            const [busy, setBusy] = useState('');

            useEffect(() => {
                let cancelled = false;
                // ★ 取数序号（**只增不减**）：更新的那次取数回来得更晚时，旧的那份不许盖回去。
                let loadSeq = 0;
                // ★ 2026-12-06（task-128）：**Esc 关抽屉**。
                //   抽屉是**非模态**的（点外面不关，免得丢备注）⇒ 宿主不会替我们处理 Esc，
                //   所以自己接一个 keydown；关掉后**焦点回到铃铛**。
                const onKeyDown = (event) => {
                    if (!pendingDrawerOpen.value) return;
                    if (event?.key !== 'Escape') return;
                    if (typeof event?.preventDefault === 'function') event.preventDefault();
                    closeDrawer();
                };
                if (typeof document !== 'undefined' && document && typeof document.addEventListener === 'function') {
                    document.addEventListener('keydown', onKeyDown);
                }
                const removeKeyDown = () => {
                    try {
                        if (typeof document !== 'undefined' && document && typeof document.removeEventListener === 'function') {
                            document.removeEventListener('keydown', onKeyDown);
                        }
                    } catch {
         // degrade: 卸不掉监听也不影响功能。
                        // 卸不掉监听也不影响功能。
                    }
                };
                // ★ 把一份视图写进状态（会话对不上就换掉 —— 见下面的 guard）。
                // ★★ task-127：上屏的**只有状态路由那份**（它合并了「待答结算」）。
                //   投影那份（订阅推来的 / 快照）**绝不**直接上屏 ⇒ 不会闪旧问题。
                //   口径（**逐字段判空**）：
                //     · 这份**有**待答信息 ⇒ **生效**（它是最新取回来的那份）；
                //     · 这份**没有**待答信息 ⇒ **不盖**（取数失败 / 服务端说不了
                //       待答的事 ⇒ 保留手上那份 ⇒ 不把界面打成空、也不抛错）。
                const applyView = (view) => {
                    if (cancelled) return;
                    if (view === null || view === undefined) return;
                    // ★★★ task-143：这份视图里**一条待答都不剩** ⇒ 抽屉**收起**
                    //   （否则用户答完最后一条，铃铛还停在「关闭提问窗口」、aria-expanded 仍是 true）。
                    //   ★ 复位在这里做（取数回调里，不是在渲染里）⇒ 内部状态也跟着回来，
                    //     以后再来新问题**不会自己弹开**。
                    if (hasPendingQuestionsInfo(view)
                        && formatPendingQuestionsView(view, sent).unanswered.length === 0) {
                        pendingDrawerOpen.value = false;
                        setOpen(false);
                    }
                    setState((prev) => {
                        if (!hasPendingQuestionsInfo(view)) return prev;
                        return { sessionId, view };
                    });
                };
                // ★ 事件驱动：订阅宿主投影 `goalContract`（**不轮询、不重试**）。
                const face = resolveGoalContractFace(ctx, props, sessionId);
                // ★★★ T28 探针（临时、只读）：**挂载时的读数** ——
                //   ① 会话 id 解析：props 里有没有 session 对象 / session.id 是什么 / 最终 sessionId；
                //   ② 投影面：face 拿没拿到 / 有没有 getSnapshot / subscribe。
                //   ★ 能进到这一行就说明**组件真的被宿主渲染了**；
                //     这一行压根没出现 ⇒ 是**注册/挂载**的问题（宿主没调那个插槽的回调）。
                probePendingReadings('mount', sessionId, {
                    hasSessionProp: props?.session !== undefined && props?.session !== null,
                    sessionPropIsObject: isPlainObject(props?.session),
                    sessionPropId: safeText(props?.session?.id ?? '', ''),
                    propsSessionId: safeText(props?.sessionId ?? '', ''),
                    sessionIdIsEmpty: sessionId === '',
                    hasFace: face !== null && face !== undefined,
                    faceHasGetSnapshot: typeof face?.getSnapshot === 'function',
                    faceHasSubscribe: typeof face?.subscribe === 'function',
                });
                // ★ 探针（临时、只读）：取数途中的读数**攒起来**，取数回来后**一行**打出去
                //   （快照有没有 / 状态路由的 http 状态 / 载荷里的 pendingCount 与 pending 长度）。
                const loadReadings = {};
                const loadProbe = (readings) => {
                    if (!isPlainObject(readings)) return;
                    Object.assign(loadReadings, readings);
                };
                const emitLoadReadings = (view) => {
                    const loaded = isPlainObject(view) ? view : null;
                    probePendingReadings('load', sessionId, {
                        ...loadReadings,
                        viewIsNull: loaded === null,
                        viewHasPendingInfo: hasPendingQuestionsInfo(loaded),
                        viewPendingCount: loaded && typeof loaded.pendingCount === 'number' ? loaded.pendingCount : null,
                        viewPendingLength: Array.isArray(loaded?.pending) ? loaded.pending.length : null,
                    });
                };
                // ★★ task-127：取数**只有这一条路**（状态路由 STATE_ROUTE_PATH）。
                //   投影那份（快照 / 订阅推来的）**没有**合并「待答结算」
                //   （用户在正文里答的、模型作废的，在投影里都还是「待答」）
                //   ⇒ 拿它当数据 ⇒ 浮窗先闪一遍旧问题
                //   ⇒ 投影那份**只当信号**（见下面的 onProjectionView），上屏的永远是状态路由那份。
                //   ★ 不轮询、不建任何定时器；取数失败也不重试（等下一次事件）。
                //   ★ `loadSeq`：**更新的那次取数回来得更晚时，旧的那份不许盖回去**。
                const loadPending = (refreshSeq = null, trigger = null) => {
                    const seq = ++loadSeq;
                    loadPendingQuestionsView(sessionId, face, loadProbe, { refreshSeq, trigger })
                        .then((view) => {
                            // ★ 已经有更新的那次取数了 ⇒ 这份旧的**丢掉**（不许盖回去）。
                            if (seq !== loadSeq) return;
                            try { emitLoadReadings(view); } catch {/* degrade: 探针坏了不许影响取数 */ }
                            applyView(view);
                        });
                };
                // ★★★ 挂载时**主动取一次**（不许只等推送 —— 真机根因）：
                //   订阅**不保证**推一次当前值；真实宿主里取不到当前视图时订阅回调永远不来 ——
                //   而 `state` 只在回调里被赋值 ⇒ 入口永远不显示（「查看待你回答的模型提问（还有 N 个）」不出现）。
                //   自己先取一次：快照 → 状态路由兜底（两条路都在 loadPendingQuestionsView 里）；
                //   两条都取不到 ⇒ 保持不渲染（不渲染空壳、不报错刷屏）。
                if (!face) {
                    warnGoalContractProjectionUnavailable(
                        `session.projections.faceOf("${GOAL_CONTRACT_PROJECTION_KEY}") 取不到（会话 ${sessionId}）`,
                    );
                    loadPending();
                    return () => { cancelled = true; removeKeyDown(); };
                }
                // ★★ task-127：投影推来的那份**不直接上屏** ——
                //   它**没有**合并「待答结算」（用户在正文里答的、模型作废的，
                //   在投影里都还是「待答」）⇒ 拿它画出来 = 首屏闪一遍旧问题。
                //   ⇒ 它只当「待答清单**变了**」的**信号**：变了 ⇒ 走状态路由重新取一次数。
                //   ★ 基线 = **挂载时**那份快照的清单指纹（**不是**「第一次推来的」——
                //     真机上有时挂载那一刻**还拿不到**投影视图 ⇒ 那时基线就是「空的」，
                //     后来真视图来了 ⇒ 算「变了」⇒ 重新取数；否则那次真视图会被当成基线吃掉）。
                let lastProjectionPendingKey = pendingListKeyOf(readFaceSnapshot(face));
                const onProjectionView = (view) => {
                    const key = pendingListKeyOf(view);
                    const previous = lastProjectionPendingKey;
                    lastProjectionPendingKey = key;
                    if (key === previous) return;
                    // ★★ T4：把**这份视图**当触发源 ⇒ 与横幅 / 面板对**同一次变化**
                    //   只发一条请求（各自 setState，数据源是同一份）。
                    loadPending(readRefreshSeq(view), view);
                };
                // ★★ 第 3 个参数 = **刷新信号**回调 ——
                //   `refreshSeq` 变了 ⇒ 走**现有那条**状态路由重新取一次数
                //   （用户答复提问后待答清单要跟着变：已答 / 已作废的不许还显示成待答）。
                const unsubscribe = subscribeGoalContractFace(face, onProjectionView, (seq, view) => {
                    loadPending(seq, view);
                });
                loadPending();
                return () => { cancelled = true; unsubscribe(); removeKeyDown(); };
            }, [sessionId]);

            // ★★★ T28 探针（临时、只读）：**每次渲染后**报一次「最终判定」——
            //   state 是什么 / hasPendingQuestionsInfo 的结果 /
            //   formatPendingQuestionsView 算出的 entries.length / unanswered.length 与 count。
            //   ★ **无依赖**的 effect：读数变了才再打一条（限频在 probePendingReadings 里）⇒ 不刷屏。
            //   ★ 整段包 try/catch：探针炸了不许影响界面。
            useEffect(() => {
                try {
                    const current = isPlainObject(state) ? state : null;
                    const view = current ? current.view : null;
                    const pending = formatPendingQuestionsView(view, sent);
                    probePendingReadings('judge', sessionId, {
                        stateIsNull: current === null,
                        stateSessionId: safeText(current?.sessionId ?? '', ''),
                        stateHasView: isPlainObject(view),
                        hasPendingInfo: hasPendingQuestionsInfo(view),
                        entriesLength: pending.entries.length,
                        // ★ T58a：还没答的条数 = 真正会画出来的卡片数（`count` 与它同源）。
                        unansweredLength: pending.unanswered.length,
                        count: pending.count,
                        total: pending.total,
                        wouldRender: pending.unanswered.length > 0,
                    });
                } catch {
         // degrade: 探针坏了不许影响界面。
                    // 探针坏了不许影响界面。
                }
            });

            /** 勾 / 取消一个选项。 */
            const toggleOption = (callId, question, label) => {
                setDrafts((prev) => {
                    const base = isPlainObject(prev) ? prev : {};
                    const card = isPlainObject(base[callId]) ? base[callId] : {};
                    const current = isPlainObject(card[question.id]) ? card[question.id] : { selected: [], custom: '' };
                    const selected = Array.isArray(current.selected) ? current.selected.slice() : [];
                    const has = selected.includes(label);
                    if (question.multiSelect) {
                        if (has) selected.splice(selected.indexOf(label), 1);
                        else selected.push(label);
                    } else {
                        selected.length = 0;
                        if (!has) selected.push(label);
                    }
                    return { ...base, [callId]: { ...card, [question.id]: { ...current, selected } } };
                });
            };

            /** 写备注（官方答题卡的 `custom` 字段 —— **必须留**）。 */
            const setNote = (callId, questionId, text) => {
                setDrafts((prev) => {
                    const base = isPlainObject(prev) ? prev : {};
                    const card = isPlainObject(base[callId]) ? base[callId] : {};
                    const current = isPlainObject(card[questionId]) ? card[questionId] : { selected: [], custom: '' };
                    return {
                        ...base,
                        [callId]: { ...card, [questionId]: { ...current, custom: String(text ?? '') } },
                    };
                });
            };

            /** 提交一张卡的答案。 */
            const submit = (callId) => {
                // ★★★ T58c：只认**还在浮窗里**的那次（`unanswered` = 没答、没作废、本地也没提交成功）。
                //   已经了结的那次（投影说已答 / 已作废 / 本地刚提交成功）**根本不在浮窗里**
                //   ⇒ 不许再提交（也不许改）—— 这一句替代了以前的 `answeredOf` 判断。
                const pending = formatPendingQuestionsView(state?.view, sent);
                const entry = pending.unanswered.find((one) => one.callId === callId);
                if (!entry || busy === callId) return;
                const answers = buildPendingAnswers(entry.questions, (isPlainObject(drafts) ? drafts : {})[callId]);
                setBusy(callId);
                setErrors((prev) => {
                    const base = isPlainObject(prev) ? prev : {};
                    const next = { ...base };
                    delete next[callId];
                    return next;
                });
                const body = {
                    op: GOAL_ASK_ANSWER_OP,
                    sessionId,
                    callId,
                    answers,
                };
                fetch(STATE_ROUTE_PATH, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify(body),
                })
                    .then((response) => Promise.resolve(typeof response?.json === 'function' ? response.json() : null)
                        .catch(() => null))
                    .then((payload) => {
                        const outcome = readPendingAnswerOutcome(payload);
                        if (!outcome.ok) {
                            // ★ 失败：**显示服务端给的中文原因**，已填的内容**保留**（不清空）。
                            setErrors((prev) => ({ ...(isPlainObject(prev) ? prev : {}), [callId]: outcome.error }));
                            return;
                        }
                        // ★ 成功：就地记下「这次提交过了」⇒ 那张卡**立刻**从浮窗里消失
                        //   （★ T58c：不等后台把状态推成 `answered`；过滤时 `sent` 里有它就不画了）。
                        setSent((prev) => ({
                            ...(isPlainObject(prev) ? prev : {}),
                            [callId]: (isPlainObject(drafts) ? drafts : {})[callId] ?? {},
                        }));
                        // ★★★ task-143：提交掉**最后一条** ⇒ 抽屉**收起**（铃铛回到收起态）。
                        //   （以前：卡片消失了，铃铛的 aria-label 还停在「关闭提问窗口」、aria-expanded 仍 true。）
                        const remaining = pending.unanswered.filter((one) => one.callId !== callId).length;
                        if (remaining === 0) {
                            pendingDrawerOpen.value = false;
                            setOpen(false);
                        }
                    })
                    .catch((error) => {
                        setErrors((prev) => ({
                            ...(isPlainObject(prev) ? prev : {}),
                            [callId]: '提交失败：' + safeText(error?.message ?? error, ''),
                        }));
                    })
                    .finally(() => { setBusy(''); });
            };

            // ★ 2026-12-06（task-128）：铃铛**永远在**（没有待答问题时是灰的，也不消失）
            //   ⇒ 这里**不再**早退；会话对不上 / 没数据 ⇒ 计数按 0 算（灰色铃铛、0 条不显示数字）。
            const pending = formatPendingQuestionsView(
                (state && state.sessionId === sessionId) ? state.view : null,
                sent,
            );
            // ★★★ T58a：口径 = **还没答的**（`answered` 已答 / `voided` 已作废都不算）。
            // ★★★ T58c：**本地刚提交成功的那次也不算**（不等后台把状态推成 `answered`）
            //   ⇒ 用户点「提交」成功 ⇒ 那条**立刻**从抽屉目录里消失。

            const errorMap = isPlainObject(errors) ? errors : {};
            const draftMap = isPlainObject(drafts) ? drafts : {};

            // ★★★ T58a/T58c：**只画还没答、也没提交成功的那几张卡**
            //   （已答 / 已作废 / 本地刚提交成功的卡片都不再出现在浮窗里）。
            const cards = pending.unanswered.map((entry) => {
                const cardDraft = isPlainObject(draftMap[entry.callId]) ? draftMap[entry.callId] : {};
                return h('div', {
                    key: `pending-card-${entry.callId}`,
                    'data-role': 'pending-questions-card',
                    'data-call-id': entry.callId,
                    // ★ T58c：画出来的卡**一定**是「还没答、也没提交成功」的
                    //   （已答 / 已作废 / 本地刚提交成功的都被过滤掉了）⇒ 这一列恒为 'pending'。
                    'data-status': 'pending',
                    style: cardStyle,
                },
                    entry.title !== ''
                        ? h('div', { 'data-role': 'pending-card-title', style: cardTitleStyle }, entry.title)
                        : null,
                    ...entry.questions.map((question) => {
                        const mine = isPlainObject(cardDraft[question.id]) ? cardDraft[question.id] : { selected: [], custom: '' };
                        const selected = Array.isArray(mine.selected) ? mine.selected : [];
                        const custom = typeof mine.custom === 'string' ? mine.custom : '';
                        return h('div', {
                            key: `pending-question-${entry.callId}-${question.id}`,
                            'data-role': 'pending-question',
                            'data-question-id': question.id,
                            style: questionStyle,
                        },
                            h('div', { 'data-role': 'pending-question-text', style: questionTextStyle }, question.question),
                            question.detail !== ''
                                ? h('div', { 'data-role': 'pending-question-detail', style: detailStyle }, question.detail)
                                : null,
                            ...question.options.map((option) => h('label', {
                                key: `pending-option-${entry.callId}-${question.id}-${option.label}`,
                                'data-role': 'pending-option-row',
                                style: optionStyle,
                            },
                                h('input', {
                                    type: question.multiSelect ? 'checkbox' : 'radio',
                                    name: `pending-${entry.callId}-${question.id}`,
                                    checked: selected.includes(option.label),
                                    onChange: () => toggleOption(entry.callId, question, option.label),
                                    'data-role': 'pending-option',
                                    'data-question-id': question.id,
                                    'data-option-label': option.label,
                                }),
                                h('span', { style: optionLabelStyle },
                                    option.label,
                                    option.description !== ''
                                        ? h('span', { style: detailStyle }, `　${option.description}`)
                                        : null))),
                            // ★ 备注框**必须留**（官方答题卡有 `custom` 字段，别的插件删过它）。
                            h('textarea', {
                                'data-role': 'pending-question-note',
                                'data-question-id': question.id,
                                value: custom,
                                rows: 2,
                                placeholder: '备注（可选）：再补充一句',
                                onChange: (event) => setNote(entry.callId, question.id, event?.target?.value ?? ''),
                                style: noteStyle,
                            }));
                    }),
                    errorMap[entry.callId]
                        ? h('div', { 'data-role': 'pending-error', role: 'alert', style: errorStyle }, errorMap[entry.callId])
                        : null);
            });

            /** 焦点回到铃铛（抽屉关掉之后）。 */
            const focusBell = () => {
                try {
                    if (typeof document === 'undefined' || !document) return;
                    if (typeof document.getElementById !== 'function') return;
                    const el = document.getElementById(PENDING_BELL_ELEMENT_ID);
                    if (el && typeof el.focus === 'function') el.focus();
                } catch {
         // degrade: 焦点回不去不影响功能（抽屉照样关）。
                    // 焦点回不去不影响功能（抽屉照样关）。
                }
            };

            /** 关抽屉（Esc / ×）：关完**焦点回到铃铛**。 */
            const closeDrawer = () => {
                pendingDrawerOpen.value = false;
                setOpen(false);
                focusBell();
            };

            /** 选目录里的某一条（只换右边的详情，不动其它待答提问）。 */
            const selectEntry = (callId) => {
                pendingSelection.callId = callId;
                // 用 drafts 的「同值新对象」触发一次重渲染（**不新增 hook**）。
                setDrafts((prev) => ({ ...(isPlainObject(prev) ? prev : {}) }));
            };

            // ★ 2026-12-06（task-128）：**铃铛 + 右侧覆盖式抽屉**。
            //   ① 铃铛**永远在**（没有待答问题时是灰的，也不消失；0 条不显示数字）；
            //   ② 点铃铛 ⇒ 抽屉从右缘滑出（420px，左目录 + 右详情）；
            //   ③ 抽屉底部那个「提交」**只提交当前选中的这一条提问**，
            //      按钮**左边**有一句说明（用户原话：「写清楚这个按钮只是提交当前问题」）。
            // ★★★ task-143：抽屉「开着」这件事由 **open 这个状态**说了算；
            //   待答清单一空，组件就把 open **复位成 false**（见 applyView 与提交成功那两处）
            //   ⇒ 铃铛自动回到收起态（aria-expanded 回 "false"、aria-label 回到收起那一侧）。
            //   ★ 这一句是**状态复位**，不是渲染里派生 —— 不新增任何 hook 调用
            //     （客户端是「假 React」，hooks 靠调用顺序喂状态）。
            pendingDrawerOpen.value = open;
            const bellCount = pending.count;
            const bellLabel = formatPendingEntryLabel(bellCount, { open, translate });
            const selectedEntry = pending.unanswered.find((one) => one.callId === pendingSelection.callId)
                ?? pending.unanswered[0]
                ?? null;
            const selectedCallId = selectedEntry ? selectedEntry.callId : '';
            const selectedCard = selectedEntry
                ? cards.find((card) => card && card.props && card.props['data-call-id'] === selectedCallId) ?? null
                : null;

            return h('div', {
                'data-role': 'pending-questions',
                style: { display: 'contents' },
            },
                h('button', {
                    type: 'button',
                    id: PENDING_BELL_ELEMENT_ID,
                    className: 'gb-focus',
                    'data-role': 'pending-bell',
                    'data-count': String(bellCount),
                    'data-state': bellCount > 0 ? 'pending' : 'empty',
                    'aria-expanded': open ? 'true' : 'false',
                    'aria-label': bellLabel,
                    title: bellLabel,
                    style: bellHitStyle,
                    onClick: () => {
                        // ★ 没有待答问题 ⇒ 点它只是**复位**（不弹一个空抽屉）。
                        const next = pending.unanswered.length > 0 ? !open : false;
                        pendingDrawerOpen.value = next;
                        setOpen(next);
                    },
                },
                    h('span', {
                        'data-role': 'pending-bell-pill',
                        'data-state': bellCount > 0 ? 'pending' : 'empty',
                        style: bellCount > 0 ? bellPillOnStyle : bellPillBase,
                    },
                        h('span', { 'data-role': 'pending-bell-icon', 'aria-hidden': 'true', style: bellIconStyle },
                            h('svg', {
                                width: 13,
                                height: 13,
                                viewBox: '0 0 16 16',
                                fill: 'none',
                                stroke: 'currentColor',
                                strokeWidth: 1.4,
                                strokeLinecap: 'round',
                                strokeLinejoin: 'round',
                            },
                                h('path', { d: 'M8 2.2a3.9 3.9 0 0 0-3.9 3.9v2.4L3 11.2h10l-1.1-2.7V6.1A3.9 3.9 0 0 0 8 2.2Z' }),
                                h('path', { d: 'M6.6 13.1a1.6 1.6 0 0 0 2.8 0' }))),
                        h('span', { 'data-role': 'pending-bell-word', style: bellWordStyle }, readPendingLocaleText(translate, 'pending.word', '提问')),
                        bellCount > 0
                            ? h('span', { 'data-role': 'pending-bell-badge', style: bellBadgeStyle }, String(bellCount))
                            : null)),
                // ★ **点开才出现**（不自动弹、不弹浮窗）。
                //   ★★ task-143：待答清单空了就**不画**抽屉；组件同时把 open 复位成 false
                //     （见 applyView 与提交成功那两处）⇒ 铃铛也回到收起态。
                open && pending.unanswered.length > 0
                    ? h('div', {
                        'data-role': 'pending-drawer',
                        role: 'dialog',
                        'aria-label': '待答问题',
                        style: drawerStyle,
                    },
                        h('div', { 'data-role': 'pending-drawer-head', style: drawerHeadStyle },
                            h('span', { 'data-role': 'pending-drawer-title', style: drawerTitleStyle }, '待答问题'),
                            h('button', {
                                type: 'button',
                                className: 'gb-focus',
                                'data-role': 'pending-drawer-close',
                                'aria-label': PENDING_ENTRY_CLOSE_LABEL,
                                title: PENDING_ENTRY_CLOSE_LABEL,
                                style: drawerCloseStyle,
                                onClick: () => closeDrawer(),
                            }, '×')),
                        h('div', { 'data-role': 'pending-drawer-body', style: drawerBodyStyle },
                            h('nav', { 'data-role': 'pending-drawer-list', 'aria-label': '待答问题目录', style: drawerListStyle },
                                ...pending.unanswered.map((entry) => h('button', {
                                    type: 'button',
                                    className: 'gb-focus',
                                    'data-role': 'pending-drawer-item',
                                    'data-call-id': entry.callId,
                                    'aria-current': entry.callId === selectedCallId ? 'true' : 'false',
                                    style: drawerItemStyle,
                                    onClick: () => selectEntry(entry.callId),
                                }, entry.title !== '' ? entry.title : (entry.questions[0]?.question ?? '未命名提问')))),
                            h('section', { 'data-role': 'pending-drawer-detail', style: drawerDetailStyle },
                                selectedCard
                                    ? selectedCard
                                    : h('p', { 'data-role': 'pending-drawer-empty', style: drawerEmptyStyle }, '没有待回答的问题了。'))),
                        h('div', { 'data-role': 'pending-drawer-foot', style: drawerFootStyle },
                            h('span', { 'data-role': 'pending-submit-hint', style: submitHintStyle }, PENDING_SUBMIT_HINT),
                            h('button', {
                                type: 'button',
                                className: 'gb-focus',
                                'data-role': 'pending-submit',
                                'data-call-id': selectedCallId,
                                style: submitStyle,
                                disabled: !selectedEntry || busy === selectedCallId,
                                onClick: () => submit(selectedCallId),
                            }, busy === selectedCallId ? '提交中…' : '提交')))
                    : null);
        }


        // 兜底：渲染出任何异常都不把原始错误抛给宿主（这条只是入口，不该炸掉整条 dock）。
        const FallbackEntry = () => null;

        return function PendingQuestionsEntryWithFallback(props) {
            try {
                return h(PendingQuestionsEntry, props);
            } catch {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                return h(FallbackEntry, {});
            }
        };
    }

    /**
     * 建「首次引导」那张卡在**输入框上方那一行**里的入口（task-177）。
     *
     * ★ 用户拍板（2026-12-07）：引导浮窗**只放输入框上方**（新用户不会主动去开「目标追踪」面板）
     *   ⇒ 这张卡**从面板里搬到了 dock 行**（面板里那块已删）。
     * ★ 数据源：状态路由（`STATE_ROUTE_PATH`）载荷里的 `onboarding` ——
     *   投影那条路**故意不带**这个键（服务端注释写明了）。
     * ★ ★★ task-178：卡片上**不做任何跳转**（用户拍板：「按钮就留一个我知道了就可以了」）
     *   ⇒ 这里**没有**「打开设置 / 高亮那张卡 / 人话路径提示」那一整套，
     *     只负责把卡片挂到那一行（取数 + 显示）。
     * ★ **不挡干活**：只是那一行里的一块普通内容（文档流里）——
     *   不抢焦点（没有 autoFocus）、不拦键盘、不 preventDefault、不阻塞输入框。
     * ★ 零定位：不用 fixed / absolute / sticky，也不把内容渲染到面板之外（脱离文档流那一套一律不许）。
     *
     * @param {any} React 宿主提供的 React。
     * @returns {Function} 组件。
     */
    function createOnboardingDockEntry(React) {
        const h = React.createElement;
        const { useEffect, useState } = React;
        const Card = createOnboardingCard(React);
        const Fragment = React.Fragment ?? null;

        function OnboardingDockEntry(props) {
            const safeProps = (props && typeof props === 'object') ? props : {};
            const sessionId = resolveSessionId(safeProps);
            const [onboarding, setOnboarding] = useState(null);

            useEffect(() => {
                if (sessionId === '') return undefined;
                let cancelled = false;
                // ★ 取数**只有这一条路**（状态路由）：不轮询、不建定时器、取不到不重试。
                // ★★ T4：走**按会话的取数仓库** ⇒ 与横幅 / 铃铛 / 面板**共用同一份**。
                getGoalState(sessionId)
                    .then((result) => {
                        if (cancelled) return;
                        if (!result || result.ok !== true) return;
                        const data = result.data;
                        setOnboarding(isPlainObject(data) && isPlainObject(data.onboarding) ? data.onboarding : null);
                    });
                return () => { cancelled = true; };
            }, [sessionId]);

            const card = h(Card, { onboarding });
            if (Fragment) return h(Fragment, null, card);
            // 没有 Fragment（老 React / 假 React）⇒ 退回归数组（React 16+ 支持）。
            return [card];
        }

        return OnboardingDockEntry;
    }

    /**
     * 建「铃铛那一段」的内容（**铃铛 + 首次引导卡**）（task-177）。
     *
     * ★ 为什么这一段要放两样东西：
     *   「铃铛」那一段是 **display:contents**（见 createGoalDockRowEntry）⇒ 它的子节点
     *   **直接**成为那一行三列网格的子项 ⇒ 引导卡放进来就能**独占一行**
     *   （跨全部三列、坐第二行），**不挤进**「同步按钮 ｜ 进度条 ｜ 铃铛」那三段里
     *   （那三段的宽度与布局一个字都没动）。
     * ★ 组件名里带 PendingQuestions：铃铛仍是这一段的主角（既有的结构断言认这个名字）。
     *
     * @param {any} React 宿主提供的 React。
     * @param {Function|null} translate locale 的 translate 函数。
     * @param {any} ctx 插件上下文。
     * @returns {Function} 组件。
     */
    function createBellColumnEntry(React, translate = null, ctx = null) {
        const h = React.createElement;
        const Fragment = React.Fragment ?? null;
        const Bell = createPendingQuestionsEntry(React, translate, ctx);
        const Onboarding = createOnboardingDockEntry(React);
        // ★★★ 2026-12-14（D-20261214-7572）：告警条**必须**和首次引导卡并排放在**同一格**里。
        //   以前它在 createGoalDockEntry 里（那个组件被当成 Middle 放进「进度条」那一格）⇒
        //   长文本把那一格撑成一条竖缝、满高，正文被挤到看不见、「知道了」也点不到。
        //   ⇒ 现在和引导卡一样，走 display:contents 包装成为网格直接子项，
        //     再包进这一个 `goal-dock-stack`（grid-column:1/-1 + grid-row:2 ⇒ 独占一行）。
        const Banner = createInterruptBanner(React, ctx);

        /** 告警条 + 首次引导卡：**同一格里上下叠**（都是满宽，各自是普通块）。 */
        function DockStack(props) {
            const safeProps = (props && typeof props === 'object') ? props : {};
            return h('div', { 'data-role': 'goal-dock-stack' },
                h(Banner, { ...safeProps, key: 'banner' }),
                h(Onboarding, { ...safeProps, key: 'onboarding' }));
        }

        function PendingQuestionsBellColumn(props) {
            const safeProps = (props && typeof props === 'object') ? props : {};
            const children = [
                h(Bell, { ...safeProps, key: 'bell' }),
                h(DockStack, { ...safeProps, key: 'stack' }),
            ];
            if (Fragment) return h(Fragment, null, ...children);
            return children;
        }

        return PendingQuestionsBellColumn;
    }

    /**
     * 输入框正上方那一行：**同步按钮 ｜ 进度条 ｜ 铃铛**（2026-12-06 用户点头的预览）。
     *
     * ★ 为什么是**一个**条目（不是三个条目）：
     *   宿主那个槽（conversation.input.dock）是 **list 语义**——条目**全宽、纵向堆叠**
     *   （app.asar:.../client-ui-conversation/src/client/skeleton/ConversationContent.tsx:169
     *     渲染进 composerStack，而 composerStack 是 `display:flex; flex-direction:column`
     *     ——ConversationRoot.module.css:419-427）。
     *   ⇒ 三个条目挂进去只会变成**三行**，做不出「一行三段」。
     *   ⇒ 要一行三段，只能由插件自己画**一个容器**，把三样东西放进同一行里。
     *
     * ★ 进度条：从 composer.dock **搬进**这一行（与同步按钮、铃铛同行）。
     *   进度条与宿主原生目标横幅**不互斥**（用户 2026-12-06 拍板：原生横幅是纯文字，
     *   不是进度条 ⇒ 两者同时出现是正常的）。
     */
    function createGoalDockRowEntry(React, translate = null, ctx = null) {
        const h = React.createElement;
        ensureGoalContractStyles();
        // ★★★ 2026-12-06 真机事故（装上插件后宿主几乎动不了，用户只能把插件关掉）：
        //   子组件**必须只建一次**。原来在渲染函数里每次都调工厂 ⇒ 每次渲染都造出**新的组件函数**
        //   ⇒ React 认为这三个子组件的「类型」变了 ⇒ 每次渲染都**卸载再重挂载**
        //   ⇒ 挂载 effect 反复跑（订阅投影 + POST 状态路由取数）⇒ 渲染进程被拖垮
        //   （控制台里 PENDING-PROBE 的 mount / judge / load 对同几个会话 id 刷屏）。
        //   ★ 但注册时不能建（宿主给的 React 替身可能没有 useState）⇒ **首次渲染时建一次并缓存**。
        //   ★ 缓存变量在闭包里，跨渲染保持同一个函数对象 ⇒ 组件身份稳定 ⇒ 不会重挂载。
        let children = null; // null = 还没建；false = 建失败（这一拍不渲染）
        return function GoalDockRowEntry(props) {
            const safeProps = (props && typeof props === 'object') ? props : {};
            if (children === null) {
                try {
                    children = {
                        SyncButton: createGoalSyncButton(React, translate, ctx),
                        Middle: createGoalDockEntry(React, ctx),
                        // ★ task-177 + D-20261214-7572：这一段现在是「铃铛 + 告警条/引导卡那一格」
                        //   （见 createBellColumnEntry）。那一格**独占一行**（跨全部三列、坐第二行）
                        //   ⇒ 告警条与引导卡都不挤进「同步按钮 ｜ 进度条」那三段里。
                        Bell: createBellColumnEntry(React, translate, ctx),
                    };
                } catch {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    children = false;
                }
            }
            if (!children) return null;
            const { SyncButton, Middle, Bell } = children;
            try {
                return h('div', {
                    className: DOCK_ROW_CLASS + ' gb-dock-row-v2',
                    'data-role': 'goal-dock-row',
                    'data-align': 'css',
                },
                    h('div', { 'data-role': 'goal-dock-row-sync' }, h(SyncButton, { ...safeProps, key: 'sync' })),
                    h('div', { 'data-role': 'goal-dock-row-progress' }, h(Middle, { ...safeProps, key: 'middle' })),
                    // ★★★ task-143：这一段是 **display:contents** —— 铃铛按钮与那个抽屉
                    //   **直接**成为那一行三列网格（.gb-dock-row-v2）的子项。
                    //   ★ 为什么以前会被挤：这一段以前是个普通 block 盒子 ⇒ 抽屉落在它**里面**
                    //     （不是网格项）⇒ 抽屉那 420px 变成第三列的 max-content 宽度
                    //     ⇒ 网格重排成 "236px 0px 420px"（进度条那一列 0 宽、同步按钮变窄）。
                    //   ★ display:contents 让这一段**不生成盒子** ⇒ 它的两个子节点直接进网格。
                    h('div', {
                        'data-role': 'goal-dock-row-bell',
                        style: { display: 'contents' },
                    }, h(Bell, { ...safeProps, key: 'bell' })));
            } catch {
         // degrade: 读不到 ⇒ 这一格退成空值（降级）
                return null;
            }
        };
    }

    function createGoalDockEntry(React, ctx = null) {
        const h = React.createElement;
        // ★★★ 2026-12-14（D-20261214-7572）：**告警条不再在这里渲染**。
        //   这个组件是「进度条」那一格的内容（被当成 Middle 放进 data-role=goal-dock-row-progress），
        //   以前把告警条也放进来 ⇒ 告警条和进度条挤在同一格（1fr、min-width:120px）里，
        //   长文本把那一格撑成一条竖缝、满高，正文被挤到看不见、「知道了」按钮也点不到。
        //   ⇒ 现在它搬去 createBellColumnEntry 的 DockStack：与首次引导卡同一格、独占一行。
        const Progress = createGoalProgressEntry(React, ctx);
        // ★★ task-176：铃铛**首次出现**时给的一句说明（**只出现一次**）。
        //   ★ 放在**中间这一列**（宽）而不是铃铛那一列（窄）⇒ 长句不会挤扁那一行。
        const BellHint = createPendingBellHint(React);
        const Fragment = React.Fragment ?? null;
        return function GoalDockEntry(props) {
            const safeProps = (props && typeof props === 'object') ? props : {};
            const children = [
                h(Progress, { ...safeProps, key: 'goal-progress' }),
                h(BellHint, { ...safeProps, key: 'pending-bell-hint' }),
            ];
            if (Fragment) return h(Fragment, null, ...children);
            // 没有 Fragment（老 React / 假 React）⇒ 退回归数组（React 16+ 支持）。
            return children;
        };
    }

    /**
     * 草稿态（还没有契约）：给出建议目标 + 「让模型确认」的提示。
     *
     * @param {{sessionId?: string, suggestion?: string}} input
     * @returns {{sessionId: string, suggestion: string, title: string, hint: string}}
     */
    function formatDraftView({ sessionId, suggestion } = {}) {
        const text = typeof suggestion === 'string' ? suggestion.trim() : '';
        return {
            sessionId: typeof sessionId === 'string' ? sessionId : '',
            suggestion: text,
            title: '这个会话还没有目标契约',
            hint: '本版本只读：面板不会替你改契约。让模型调用 goal_lifecycle（action:"declare"）把下面这条建议确认为目标契约'
                + '（要改范围就让模型调 goal_lifecycle（action:"amend"）并写清理由）。',
        };
    }

    /**
     * 从选项卡 props 里找出当前会话 id（不同版本的宿主字段名不一样，能取到几个算几个）。
     *
     * @param {any} props
     * @returns {string}
     */
    function resolveSessionId(props) {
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
    function resolveSuggestion(props) {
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
         // degrade: 取建议失败（props 形状怪）不该让面板炸掉 —— 没有建议就是没有建议。
            // 取建议失败（props 形状怪）不该让面板炸掉 —— 没有建议就是没有建议。
        }
        return '';
    }

    // ── 左侧栏常驻入口（**已删**：2026-11-05 用户拍板） ─────────────────────────
    //
    // ★ 以前这里注册**两处**：`sidebar.panellist`（图标条目，id=dsh-goal-contract-debts）
    //   与 keyed 的 `main`（正文，key=dsh-goal-contract-debts）。
    //   现在**两处都删了**：欠账清单收进「目标追踪」页签内的子页签，
    //   左侧栏不再有「欠账清单」这个条目（顶层只有一个「目标追踪」页签）。
    //   ★ 组件本身（createDebtBoardPanel）**保留**（用例锁着它的行为），
    //     只是**不再注册**到任何插槽 —— 全局视野改由页签里的
    //     「其他会话的欠账」折叠区承担。

    /** 欠账清单这一页的名字（左侧栏入口已删；留着给文案与历史记录用）。 */
    const SIDEBAR_PANEL_LABEL = '未完结事项';

    /**
     * ★★★ t80：「轮次」区（面板）。
     *
     * 数据来自既有 state 路由的 `rounds`（**不新增工具名**）：{ total, streak, rounds[] }。
     * 样式照抄仓库里债务区/里程碑区的白卡片写法（同样的 theme token，不硬编码颜色）。
     *
     * @param {*} React hyperscript 工厂。
     * @param {{state?: object, rounds?: object}|null} props 面板 props（宽进：拿不到就空态）。
     */
    function createRoundSection(React, props) {
        const h = React.createElement;
        const source = props && typeof props === 'object' ? props : {};
        const payload = source.rounds && typeof source.rounds === 'object'
            ? source.rounds
            : ((source.state && typeof source.state === 'object' && source.state.rounds) || {});
        const rows = Array.isArray(payload.rounds) ? payload.rounds : [];
        const streak = Number.isFinite(Number(payload.streak)) ? Number(payload.streak) : 0;
        const card = {
            boxSizing: 'border-box',
            border: '1px solid var(--dsw-alias-border-l2)',
            borderRadius: '10px',
            background: 'var(--dsw-alias-bg-module-platform)',
            padding: '12px 14px',
            minWidth: '0',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
        };
        const title = {
            margin: 0,
            fontSize: '14px',
            fontWeight: '500',
            lineHeight: '20px',
            color: 'var(--dsw-alias-label-primary)',
        };
        const note = {
            margin: 0,
            fontSize: '12px',
            lineHeight: '18px',
            color: 'var(--dsw-alias-label-tertiary)',
        };
        const rowStyle = {
            display: 'flex',
            flexDirection: 'column',
            gap: '2px',
            padding: '6px 0',
            borderTop: '1px solid var(--dsw-alias-border-l1)',
            fontSize: '12px',
            lineHeight: '18px',
            color: 'var(--dsw-alias-label-secondary)',
        };
        const warnStyle = { color: 'var(--dsw-alias-label-error)', fontWeight: '600' };
        return h('div', { className: 'gb-card', 'data-role': 'round-board-card', style: card },
            h('h2', { style: title }, '轮次'),
            h('p', { style: note, 'data-role': 'round-board-summary' },
                streak > 0 ? `当前连续未进展 ${streak} 轮` : '当前没有连续未进展的轮次'),
            rows.length === 0
                ? h('div', { style: note, 'data-role': 'round-board-empty' },
                    '还没有轮次记录：轮次由动作账本自动归约（动过工具就会记一条），不用模型上报。')
                : h('div', { 'data-role': 'round-board-list', style: { display: 'flex', flexDirection: 'column', minWidth: '0' } },
                    ...rows.map((row, index) => h('div', {
                        key: `round-${index}`,
                        'data-role': 'round-board-row',
                        style: rowStyle,
                    },
                        h('span', { 'data-role': 'round-board-intent' },
                            `第 ${rows.length - index} 轮 · ${String(row?.intent ?? '').trim() || '（没写意图）'}`),
                        h('span', { 'data-role': 'round-board-outcome' },
                            `判定：${String(row?.outcome ?? '').trim() || '（未知）'}`
                            + `　实际计：${String(row?.effectiveOutcome ?? '').trim() || '（未知）'}`,
                            row?.suspicious === true ? h('span', { style: warnStyle }, '　⚠ 可疑') : null),
                        row?.suspicious === true
                            ? h('span', { style: note }, '声称有进展但没找到证据，已按「没进展」计。')
                            : null,
                        String(row?.blocker ?? '').trim() !== ''
                            ? h('span', { style: note }, `卡点：${String(row.blocker).trim()}`)
                            : null))));
    }

    /**
     * 建「欠账清单」**跨会话**那一页（**全局视图**：所有会话的未清欠账）。
     *
     * ★ 2026-11-05：左侧栏那条入口**已删**（用户拍板：欠账清单进「目标追踪」页签的
     *   子页签，不再占左侧栏一个位置）。这个组件**保留**（还有用例锁着它的行为），
     *   但**不再注册**到任何插槽 —— 全局视野改由页签里的「其他会话的欠账」折叠区承担。
     *
     * ★ 能力与页签版**完全一致**（共用共享件：postDebtWrite / createDebtAddForm /
     *   createDebtWaiveControls / createDebtWaivedList）—— 两边不会分叉。
     *
     * ★ 写回**按那一行自己的会话**发（不猜是哪场会话）：跨会话的这一页尤其重要 ——
     *   把 A 会话的欠账写到 B 会话去，就是把账记错地方。
     *
     * @param {any} React 宿主提供的 React。
     * @returns {(props: any) => any} 页面组件。
     */
    function createDebtBoardPanel(React) {
        const h = React.createElement;
        const { useEffect, useState } = React;
        const pageStyle = {
            boxSizing: 'border-box',
            width: '100%',
            minWidth: '0',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
            padding: '14px 14px 28px',
            fontFamily: 'var(--dsw-font-family)',
            fontSize: '13px',
            lineHeight: '20px',
            color: 'var(--dsw-alias-label-primary)',
        };
        const cardStyle = {
            boxSizing: 'border-box',
            border: '1px solid var(--dsw-alias-border-l2)',
            borderRadius: '10px',
            background: 'var(--dsw-alias-bg-module-platform)',
            padding: '12px 14px',
            minWidth: '0',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
        };
        const titleStyle = {
            margin: 0,
            fontSize: '14px',
            fontWeight: '500',
            lineHeight: '20px',
            color: 'var(--dsw-alias-label-primary)',
        };
        const noteStyle = {
            margin: 0,
            fontSize: '12px',
            lineHeight: '18px',
            color: 'var(--dsw-alias-label-tertiary)',
        };
        const emptyStyle = {
            border: '1px dashed var(--dsw-alias-border-l1)',
            borderRadius: '12px',
            padding: '32px 16px',
            textAlign: 'center',
            color: 'var(--dsw-alias-label-tertiary)',
            fontSize: '13px',
            lineHeight: '20px',
        };

        function DebtBoard(props) {
            const currentSession = typeof props?.sessionId === 'string' ? props.sessionId : '';
            // ★ 钩子顺序**不要改**（用例按顺序喂状态）：
            //   rows / waivedRows / notice / tick / settlingKey / rowErrors / waiveReasons / draft / targetSession
            const [rows, setRows] = useState([]);
            const [waivedRows, setWaivedRows] = useState([]);
            const [notice, setNotice] = useState('');
            const [tick, setTick] = useState(0);
            const [settlingKey, setSettlingKey] = useState('');
            const [rowErrors, setRowErrors] = useState({});
            const [waiveReasons, setWaiveReasons] = useState({});
            const [draft, setDraft] = useState({ type: 'promise', content: '', evidence: '', dueHint: '' });
            const [targetSession, setTargetSession] = useState('');
            // ★ 理由的**实时副本**（ref）：点「不追究了」那一刻读到的一定是用户刚输入的那句。
            const reasonsRef = typeof React.useRef === 'function' ? React.useRef({}) : { current: {} };

            /**
             * 一行的**键**（会话 + id）：跨会话时两条欠账可能同 id。
             * @param {object} row 那一行。
             * @returns {string}
             */
            const rowKeyOf = (row) => `${safeText(row?.sessionId)}|${safeText(row?.id)}`;
            /**
             * 某一行当前的失败原因（没有就是空串）。
             * @param {string} key 行的键。
             * @returns {string}
             */
            const rowErrorOf = (key) => (typeof rowErrors[key] === 'string' ? rowErrors[key] : '');

            useEffect(() => {
                let cancelled = false;
                fetch(DEBTS_ROUTE_PATH, { method: 'GET', headers: { 'content-type': 'application/json' } })
                    .then((response) => (response && response.ok === true ? response.json() : { ok: false }))
                    .then((data) => {
                        if (cancelled) return;
                        if (data?.ok !== true) {
                            setNotice('读不到未完结事项（服务端没返回数据）');
                            return;
                        }
                        setRows(formatDebtRows(Array.isArray(data?.debts) ? data.debts : []));
                        setWaivedRows(formatWaivedDebtRows(Array.isArray(data?.waived) ? data.waived : []));
                    })
                    .catch((error) => {
                        if (cancelled) return;
                        setNotice(`读不到未完结事项：${safeText(error?.message ?? error)}`);
                    });
                return () => { cancelled = true; };
            }, [tick]);

            /**
             * 写欠账（**唯一出口**）：失败一定带一句中文原因（显示在那一行上）。
             * @param {string} target 写给哪场会话。
             * @param {object} action 动作。
             * @param {string} rowKey 出错时要写到哪一行。
             * @returns {Promise<{ok: boolean, reason: string}>}
             */
            const writeDebt = async (target, action, rowKey = '') => {
                const result = await postDebtWrite(target, action);
                if (!result.ok) {
                    setNotice(result.reason);
                    if (rowKey !== '') {
                        setRowErrors((prev) => ({ ...prev, [rowKey]: result.reason }));
                    }
                    return result;
                }
                setNotice(action?.op === 'add' ? '已记一条欠账' : '已完结');
                setTick((value) => value + 1);
                return result;
            };
            /**
             * 勾掉一条欠账（写回**那一行自己的**会话）。
             * @param {object} row 那一行。
             * @returns {Promise<void>}
             */
            const settle = async (row) => {
                const key = rowKeyOf(row);
                setSettlingKey(key);
                setRowErrors((prev) => ({ ...prev, [key]: '' }));
                await writeDebt(safeText(row?.sessionId), { op: 'settle', id: safeText(row?.id), how: 'done' }, key);
                setSettlingKey('');
            };
            /**
             * 豁免一条欠账（理由用用户自己写的那句，可以为空）。
             * @param {object} row 那一行。
             * @param {string} reason 理由。
             * @returns {Promise<void>}
             */
            const waive = async (row, reason) => {
                const key = rowKeyOf(row);
                setRowErrors((prev) => ({ ...prev, [key]: '' }));
                await writeDebt(safeText(row?.sessionId), {
                    op: 'settle',
                    id: safeText(row?.id),
                    how: 'waive',
                    why: typeof reason === 'string' ? reason.trim() : '',
                }, key);
            };
            /**
             * 撤销豁免（写回**那一行自己的**会话）。
             * @param {object} item 已豁免的那一条。
             * @returns {Promise<void>}
             */
            const reopen = async (item) => {
                const key = rowKeyOf(item);
                setSettlingKey(key);
                setRowErrors((prev) => ({ ...prev, [key]: '' }));
                await writeDebt(safeText(item?.sessionId), {
                    op: 'settle',
                    id: safeText(item?.id),
                    how: 'reopen',
                }, key);
                setSettlingKey('');
            };
            /**
             * 新增一条欠账（证据必填；挂到选中的那场会话，默认当前会话）。
             * @returns {Promise<void>}
             */
            const add = async () => {
                if (draft.content.trim() === '' || draft.evidence.trim() === '') {
                    setNotice('内容与证据都要填（证据 = 在哪里能核对）');
                    return;
                }
                const target = targetSession.trim() !== '' ? targetSession.trim() : currentSession;
                const result = await writeDebt(target, {
                    op: 'add',
                    type: draft.type,
                    content: draft.content.trim(),
                    evidence: draft.evidence.trim(),
                    dueHint: draft.dueHint.trim(),
                });
                if (result.ok) setDraft({ type: draft.type, content: '', evidence: '', dueHint: '' });
            };
            /**
             * 读这一行**当前**的理由（实时副本优先；没有就用状态里那一份）。
             * @param {string} key 行的键。
             * @returns {string}
             */
            const readReasonOf = (key) => {
                const live = reasonsRef.current?.[key];
                if (typeof live === 'string') return live;
                const fromState = waiveReasons[key];
                return typeof fromState === 'string' ? fromState : '';
            };
            /**
             * 记下用户刚输入的理由（状态 + 实时副本）。
             * @param {string} key 行的键。
             * @param {string} value 理由。
             */
            const rememberReason = (key, value) => {
                reasonsRef.current = { ...reasonsRef.current, [key]: value };
                setWaiveReasons((prev) => ({ ...prev, [key]: value }));
            };

            // ★ 新增一条可以挂到哪场会话：当前会话 + 清单里出现过的那些。
            const sessionOptions = [];
            const seenSessions = new Set();
            const pushSession = (id, label) => {
                const key = safeText(id);
                if (key === '' || seenSessions.has(key)) return;
                seenSessions.add(key);
                sessionOptions.push({ id: key, label: safeText(label) || key });
            };
            pushSession(currentSession, '本会话');
            for (const row of rows) pushSession(safeText(row?.sessionId), `会话 ${safeText(row?.sessionId)}`);

            return h('div', { className: 'gb-page', 'data-role': 'debt-board', style: pageStyle },
                // ★★★ t80：轮次区放在这一页顶部（同一套卡片语言；数据来自 state 路由的 rounds）。
                //   `typeof` 守卫：这个页面在有些装配路径上拿不到 props/React，拿不到就返回 null，
                //   绝不让「轮次」区把整页渲染搞崩。
                typeof React !== 'undefined'
                    ? createRoundSection(React, typeof props !== 'undefined' ? props : {})
                    : null,
                h('div', { 'data-role': 'debt-board-card', className: 'gb-card', style: cardStyle },
                    h('h2', { style: titleStyle }, '未完结事项（一览）'),
                    h('p', { style: noteStyle },
                        '所有会话的未清欠账（已完结的不显示）· 欠了超过 24 小时标黄、超过 72 小时标红'),
                    rows.length === 0
                        ? h('div', { style: emptyStyle }, '现在没有未清的欠账。')
                        : h('div', {
                            'data-role': 'debt-board-list',
                            style: { display: 'flex', flexDirection: 'column', minWidth: '0' },
                        },
                            ...rows.map((row) => {
                                const key = rowKeyOf(row);
                                const [reasonInput, waiveButton] = createDebtWaiveControls(React, {
                                    reason: typeof waiveReasons[key] === 'string' ? waiveReasons[key] : '',
                                    onReasonChange: (value) => { rememberReason(key, value); },
                                    readReason: () => readReasonOf(key),
                                    onWaive: (reason) => waive(row, reason),
                                    onError: (message) => {
                                        setNotice(message);
                                        setRowErrors((prev) => ({ ...prev, [key]: message }));
                                    },
                                    ariaLabel: `不追究这条欠账：${safeText(row.content)}`,
                                });
                                return h('div', {
                                    key,
                                    'data-role': 'debt-board-row',
                                    className: 'gb-row',
                                    style: DEBT_ROW_STYLE,
                                },
                                    h('input', {
                                        'data-role': 'debt-board-settle',
                                        type: 'checkbox',
                                        // ★ 受控：只有**写回期间**才是勾上的 → 失败自动弹回原状。
                                        checked: settlingKey === key,
                                        'aria-label': `结清这条欠账（可撤销）：${safeText(row.content)}`,
                                        onChange: () => { void settle(row); },
                                        style: { margin: '0', accentColor: 'var(--dsw-alias-state-success-primary)' },
                                    }),
                                    h('span', { style: DEBT_CHIP_STYLE }, row.typeLabel),
                                    h('span', {
                                        'data-role': 'debt-board-session',
                                        style: {
                                            color: 'var(--dsw-alias-label-tertiary)',
                                            fontSize: '11px',
                                            lineHeight: '16px',
                                            whiteSpace: 'nowrap',
                                        },
                                    }, `会话 ${safeText(row.sessionId)}`),
                                    reasonInput,
                                    waiveButton,
                                    h('span', {
                                        style: {
                                            flex: '1 1 200px',
                                            minWidth: '0',
                                            color: 'var(--dsw-alias-label-primary)',
                                            fontSize: '13px',
                                            lineHeight: '20px',
                                            overflowWrap: 'anywhere',
                                        },
                                    }, row.content),
                                    h('span', {
                                        style: {
                                            color: row.severity === 'error'
                                                ? 'var(--dsw-alias-state-error-primary)'
                                                : (row.severity === 'warn'
                                                    ? 'var(--dsw-alias-state-warn-primary)'
                                                    : 'var(--dsw-alias-label-secondary)'),
                                            fontSize: '12px',
                                            fontWeight: '500',
                                            lineHeight: '18px',
                                            whiteSpace: 'nowrap',
                                        },
                                    }, `已欠 ${row.ageText}`),
                                    h('span', {
                                        style: {
                                            flex: '1 1 160px',
                                            minWidth: '0',
                                            color: 'var(--dsw-alias-label-tertiary)',
                                            fontSize: '12px',
                                            lineHeight: '18px',
                                            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                                            overflowWrap: 'anywhere',
                                        },
                                    }, row.evidence),
                                    // ★ 失败原因**就地**显示在那一行（不弹窗、不改行布局）。
                                    rowErrorOf(key) === ''
                                        ? null
                                        : h('span', {
                                            'data-role': 'debt-board-row-error',
                                            style: DEBT_ERROR_STYLE,
                                        }, `清不掉：${rowErrorOf(key)}`));
                            })),
                    // ── 已豁免的欠账（谁豁免的 / 什么时候 / 为什么 + 撤销豁免）────────
                    //   ★ t45：这一页**就是**「欠账清单」子页签（用户专门点进来就是要看清单），
                    //     所以这里**固定摊开**（open: true）—— 折叠是给「目标面板里那张卡片」用的
                    //     （那里的已豁免是旁注噪音）。卡片侧见 createDebtCardSection 的 waivedOpen。
                    createDebtWaivedList(React, {
                        items: waivedRows,
                        open: true,
                        onReopen: (item) => reopen(item),
                        onError: (message) => setNotice(message),
                    }),
                    // ── 新增一条欠账（**证据必填**；可选挂到哪场会话） ────────────────
                    createDebtAddForm(React, {
                        draft,
                        onDraftChange: (next) => setDraft(next),
                        onSubmit: () => { void add(); },
                        sessionOptions,
                        sessionId: targetSession !== '' ? targetSession : currentSession,
                        onSessionChange: (value) => setTargetSession(value),
                    }),
                    h('div', { style: noteStyle },
                        '证据必填：写清这条欠账在哪里能核对。临时文件类的欠账要确认真删掉了才能勾。'),
                    notice !== ''
                        ? h('div', { 'data-role': 'debt-board-notice', style: noteStyle }, notice)
                        : null));
        }

        return DebtBoard;
    }

    // ── 勾选 = 结清（GitHub Issues 的 Closed 模型） ──────────────────────────────
    //
    // ★ 用户真机反馈（2026-11-05）：「每一个清单前面的打勾是直接清理掉的意思，
    //   我以为是勾选的批量操作，然后勾了就直接清理掉找不回来了」——
    //   勾 = **结清**（不是「勾掉就没了」）：结清后条目进「已完结」区，
    //   可搜、可重开，并且刚勾完还有 **5 秒撤销**（误触能还原）。
    //
    // ★ KDE 人机界面指南说得对：复选框是**选择**语义，不该直接执行动作 ——
    //   所以面板上把「勾 = 结清」写清楚，消掉「勾选是批量选择」的歧义。

    /** 撤销条在屏幕上停留多久（毫秒）：5 秒。 */
    const UNDO_WINDOW_MS = 5000;

    /** 「全部不追究」批量豁免写进账本的理由（**留痕**：谁 / 什么时候 / 为什么）。 */
    const BULK_WAIVE_REASON = '用户在面板上点「全部不追究」确认（批量豁免）';

    /** 谁结清的：账本条目上的 `by`（用户 / 模型 / 自动）→ 中文。 */
    const DEBT_SETTLED_BY_LABELS = Object.freeze({
        user: '用户',
        model: '模型',
        auto: '自动',
    });

    /**
     * 一次写回之后的**回执文案**（按动作给话，别一律说「已清账」）。
     *
     * @param {object} action 写回动作。
     * @returns {string}
     */
    function debtActionNotice(action) {
        const how = safeText(action?.how);
        if (action?.op === 'add') return '已记一条欠账';
        if (how === 'reopen') return '已重开（回到未清）';
        if (how === 'waive') return '已不追究（进已豁免）';
        if (how === 'doing') return '已标记为在做';
        return '已结清（进已完结）';
    }

    /**
     * 把「已完结」的欠账整理成面板能显示的行（**纯函数**：好单测）。
     *
     * ★ 只收**结清**的（`settleHow === 'done'`）：**豁免**的另有一区（「已豁免」）——
     *   两件事分开，用户一眼知道「这条是干完了」还是「这条我认了」。
     *
     * ★ 排序：**后结清的排最前面**（按结清时间倒序）—— 用户明确要求的
     *   （参考 GitHub Issues：最近关闭的排最前）。
     *
     * @param {any[]} debts 服务端给的欠账清单（含已结清的）。
     * @returns {Array<object>}
     */
    function formatClosedDebtRows(debts) {
        const list = Array.isArray(debts) ? debts : [];
        const rows = [];
        for (const debt of list) {
            if (!isPlainObject(debt)) continue;
            const id = safeText(debt.id);
            if (id === '') continue;
            if (safeText(debt.status) !== 'done') continue;
            // ★ 豁免的（waive）不进「已完结」——它有自己的分区（要留痕、可撤销）。
            if (safeText(debt.settleHow) !== 'done') continue;
            const settledAt = Number(debt.settledAt) || 0;
            const settledBy = safeText(debt.settledBy);
            rows.push({
                id,
                sessionId: safeText(debt.sessionId),
                type: safeText(debt.type),
                typeLabel: DEBT_KIND_LABELS[safeText(debt.type)] ?? '欠账',
                content: safeText(debt.content),
                evidence: safeText(debt.evidence),
                settledAt,
                settledAtText: formatEntryTime(settledAt),
                settledBy,
                settledByLabel: DEBT_SETTLED_BY_LABELS[settledBy] ?? '未知',
                reason: safeText(debt.settleReason),
            });
        }
        // ★ 后结清的排最前面（同一时刻按 id 倒序兜底，保证顺序是确定的）。
        rows.sort((a, b) => (b.settledAt - a.settledAt) || (b.id < a.id ? -1 : (b.id > a.id ? 1 : 0)));
        return rows;
    }

    /**
     * 按关键词筛「已完结」的那些（**大小写不敏感**，搜内容 / 证据 / 原因）。
     *
     * @param {any[]} rows formatClosedDebtRows 的结果。
     * @param {string} keyword 关键词（空串 = 全列）。
     * @returns {any[]}
     */
    function filterClosedDebtRows(rows, keyword) {
        const list = Array.isArray(rows) ? rows : [];
        const text = typeof keyword === 'string' ? keyword.trim().toLowerCase() : '';
        if (text === '') return [...list];
        return list.filter((row) => [row?.content, row?.evidence, row?.reason].some((field) => (
            safeText(field).toLowerCase().includes(text)
        )));
    }

    /**
     * 建「已完结」分区（**共享件**）：折叠头（带条数）+ 搜索框 + **带表头的表格** + 「重开」。
     *
     * ★ 表头 6 列：**结清时间 / 类型 / 事项 / 谁结清的 / 理由 / 重开**
     *   （用户拍板：已完结也要表格化 —— 「不然每一列是什么意思都要想一下」）。
     * ★ 「事项」格：主文本 + 下面一行灰色小字写证据（长路径换行，不撑宽表格）。
     * ★ 排序：后结清的排最前（按结清时间倒序）。
     * ★ 搜索无结果 → **明确空态**（不许空白一片让人以为坏了）。
     *
     * @param {any} React 宿主的 React。
     * @param {{rows?: any[], keyword?: string, currentSessionId?: string, open?: boolean, onToggle?: Function, onKeywordChange?: Function, onReopen?: Function, onError?: Function}} input
     * @returns {any|null} React 元素（data-role = 'debt-closed'）或 null（没有已完结的）。
     */
    function createDebtClosedList(React, input = {}) {
        const h = React.createElement;
        const source = isPlainObject(input) ? input : {};
        const rows = Array.isArray(source.rows) ? source.rows : [];
        if (rows.length === 0) return null;
        const keyword = safeText(source.keyword);
        const open = source.open === true;
        const currentSessionId = safeText(source.currentSessionId);
        const visible = filterClosedDebtRows(rows, keyword);
        const report = (error) => {
            if (typeof source.onError === 'function') {
                source.onError(`重开失败：${safeText(error?.message ?? error)}`);
            }
        };
        return h('div', {
            'data-role': 'debt-closed',
            style: {
                marginTop: '4px',
                paddingTop: '8px',
                borderTop: '1px solid var(--dsw-alias-border-l1)',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
                minWidth: '0',
            },
        },
            h('div', {
                style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: '0' },
            },
                h('button', {
                    'data-role': 'debt-closed-toggle',
                    type: 'button',
                    className: 'gb-focus',
                    'aria-expanded': open ? 'true' : 'false',
                    onClick: () => {
                        if (typeof source.onToggle === 'function') source.onToggle();
                    },
                    style: {
                        padding: '3px 12px',
                        borderRadius: '999px',
                        border: '1px solid var(--dsw-alias-border-l2)',
                        background: 'transparent',
                        color: 'var(--dsw-alias-label-secondary)',
                        fontSize: '12px',
                        fontWeight: '500',
                        lineHeight: '18px',
                        cursor: 'pointer',
                    },
                }, open ? `收起已完结（${rows.length} 条）` : `已完结（${rows.length} 条，可展开）`),
                open
                    ? h('input', {
                        'data-role': 'debt-closed-search',
                        className: 'gb-focus',
                        type: 'text',
                        placeholder: '搜索已完结的事项（内容 / 证据 / 理由）',
                        value: keyword,
                        onChange: (event) => {
                            if (typeof source.onKeywordChange === 'function') {
                                source.onKeywordChange(safeText(event?.target?.value));
                            }
                        },
                        style: { ...DEBT_INPUT_STYLE, flex: '1 1 200px' },
                    })
                    : null),
            open
                ? (visible.length === 0
                    ? h('div', {
                        'data-role': 'debt-closed-empty',
                        style: { ...DEBT_NOTE_STYLE },
                    }, keyword === '' ? '还没有已完结的事项。' : `没有匹配「${keyword}」的已完结欠账。`)
                    : h('div', {
                        'data-role': 'debt-closed-list',
                        style: { display: 'flex', flexDirection: 'column', minWidth: '0' },
                    },
                        // ── 表头（6 列） ──────────────────────────────────────────────
                        h('div', {
                            'data-role': 'debt-closed-head',
                            role: 'row',
                            style: {
                                display: 'grid',
                                gridTemplateColumns: CLOSED_TABLE_TEMPLATE,
                                columnGap: '8px',
                                minWidth: '0',
                            },
                        },
                            h('div', { role: 'columnheader', style: DEBT_TABLE_HEAD_CELL }, '结清时间'),
                            h('div', { role: 'columnheader', style: DEBT_TABLE_HEAD_CELL }, '类型'),
                            h('div', { role: 'columnheader', style: DEBT_TABLE_HEAD_CELL }, '事项'),
                            h('div', { role: 'columnheader', style: DEBT_TABLE_HEAD_CELL }, '谁结清的'),
                            h('div', { role: 'columnheader', style: DEBT_TABLE_HEAD_CELL }, '理由'),
                            h('div', { role: 'columnheader', style: DEBT_TABLE_HEAD_CELL }, '重开')),
                        // ── 表体 ─────────────────────────────────────────────────────
                        ...visible.map((row) => h('div', {
                            key: row.id,
                            'data-role': 'debt-closed-row',
                            role: 'row',
                            className: 'gb-row',
                            style: {
                                display: 'grid',
                                gridTemplateColumns: CLOSED_TABLE_TEMPLATE,
                                columnGap: '8px',
                                alignItems: 'start',
                                minWidth: '0',
                                borderBottom: '1px solid var(--dsw-alias-border-l1)',
                            },
                        },
                            h('div', { role: 'cell', 'data-role': 'debt-closed-at', style: DEBT_TABLE_CELL }, row.settledAtText),
                            h('div', { role: 'cell', 'data-role': 'debt-closed-type', style: DEBT_TABLE_CELL },
                                h('span', { style: DEBT_CHIP_STYLE }, row.typeLabel)),
                            h('div', { role: 'cell', 'data-role': 'debt-closed-content', style: DEBT_TABLE_CELL },
                                // ★ 别的会话结清的 → 标明属于哪场会话（别混在本会话里）。
                                (currentSessionId !== '' && safeText(row.sessionId) !== '' && safeText(row.sessionId) !== currentSessionId)
                                    ? h('div', { 'data-role': 'debt-closed-session', style: DEBT_TABLE_SUBTEXT }, `会话 ${safeText(row.sessionId)}`)
                                    : null,
                                h('div', { style: { textDecoration: 'line-through', color: 'var(--dsw-alias-label-tertiary)' } }, row.content),
                                h('div', { 'data-role': 'debt-closed-evidence', style: DEBT_TABLE_SUBTEXT }, row.evidence)),
                            h('div', { role: 'cell', 'data-role': 'debt-closed-by', style: { ...DEBT_TABLE_CELL, fontSize: '12px', lineHeight: '20px' } }, `${row.settledByLabel}结清`),
                            h('div', { role: 'cell', 'data-role': 'debt-closed-reason', style: { ...DEBT_TABLE_CELL, fontSize: '12px', lineHeight: '20px', color: 'var(--dsw-alias-label-secondary)' } }, row.reason === '' ? '（没写理由）' : row.reason),
                            h('div', { role: 'cell', style: DEBT_TABLE_CELL },
                                h('button', {
                                    'data-role': 'debt-closed-reopen',
                                    type: 'button',
                                    className: 'gb-focus',
                                    'aria-label': `恢复这条欠账（重开）：${row.content}`,
                                    title: '恢复这条欠账（写 reopen，账本里不删历史）',
                                    onClick: () => {
                                        let result;
                                        try {
                                            result = typeof source.onReopen === 'function' ? source.onReopen(row) : undefined;
                                        } catch (error) {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                                            report(error);
                                            return;
                                        }
                                        if (result && typeof result.then === 'function') {
                                            result.then(null, (error) => { report(error); });
                                        }
                                    },
                                    style: DEBT_SMALL_BUTTON_STYLE,
                                }, '重开'))))))
                : null);
    }

    /**
     * 建「不追究」的**小窗**（**共享件**）：写理由（可留空）→ 确认才写回；取消一条不动。
     *
     * ★ 用户拍板：操作列只有一个「不追究」按钮，**点了弹小窗写理由** ——
     *   表格里**不再有**内联的理由输入框（每行一个输入框把表格搞得很难看）。
     * ★ 小窗放在卡片顶部（**确认层**，不是浮层）：不用绝对定位，窄面板也不会跑偏。
     *
     * @param {any} React 宿主的 React。
     * @param {{row?: object|null, reason?: string, onReasonChange?: Function, onCancel?: Function, onConfirm?: Function, busy?: boolean}} input
     * @returns {any|null} React 元素（data-role = 'debt-waive-dialog'）或 null（没有目标）。
     */
    function createDebtWaiveDialog(React, input = {}) {
        const h = React.createElement;
        const source = isPlainObject(input) ? input : {};
        const row = isPlainObject(source.row) ? source.row : null;
        if (row === null) return null;
        const reason = safeText(source.reason);
        const busy = source.busy === true;
        return h('div', {
            'data-role': 'debt-waive-dialog',
            role: 'dialog',
            'aria-label': '不追究这条事项',
            style: {
                padding: '10px',
                borderRadius: 'var(--dsw-radius-md)',
                border: '1px solid var(--dsw-alias-border-l2)',
                background: 'var(--dsw-alias-bg-layer-1)',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
                minWidth: '0',
            },
        },
            h('div', {
                'data-role': 'debt-waive-dialog-title',
                style: {
                    color: 'var(--dsw-alias-label-primary)',
                    fontSize: '13px',
                    fontWeight: '500',
                    lineHeight: '20px',
                },
            }, '不追究这条事项'),
            h('div', { style: { ...DEBT_NOTE_STYLE } }, `「${safeText(row.content)}」`),
            h('div', { style: { ...DEBT_NOTE_STYLE } }, '写清为什么（可以留空）；确认后这条进「已豁免」，随时能撤销。'),
            h('input', {
                'data-role': 'debt-waive-reason',
                className: 'gb-focus',
                type: 'text',
                placeholder: '不追究的理由（可留空）',
                value: reason,
                onChange: (event) => {
                    if (typeof source.onReasonChange === 'function') {
                        source.onReasonChange(safeText(event?.target?.value));
                    }
                },
                style: { ...DEBT_INPUT_STYLE, flex: 'none', width: '100%' },
            }),
            h('div', {
                style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' },
            },
                h('button', {
                    'data-role': 'debt-waive-confirm',
                    type: 'button',
                    className: 'gb-focus',
                    disabled: busy,
                    onClick: () => {
                        if (typeof source.onConfirm === 'function') source.onConfirm(reason);
                    },
                    style: DEBT_BUTTON_STYLE,
                }, '确认不追究'),
                h('button', {
                    'data-role': 'debt-waive-cancel',
                    type: 'button',
                    className: 'gb-focus',
                    disabled: busy,
                    onClick: () => {
                        if (typeof source.onCancel === 'function') source.onCancel();
                    },
                    style: DEBT_BUTTON_STYLE,
                }, '取消'),
                busy
                    ? h('span', { style: { ...DEBT_NOTE_STYLE } }, '正在写回…')
                    : null));
    }

    /**
     * 建顶部那条「撤销」提示条（**共享件**）：刚结清 1 条，5 秒内能撤销。
     *
     * ★ 为什么要有：勾选 = 结清是**立即生效**的动作，误触必须有反悔机会
     *   （待办应用缺「撤销」被当 bug 报）。
     *
     * @param {any} React 宿主的 React。
     * @param {{text?: string, onUndo?: Function, onDismiss?: Function}} input
     * @returns {any|null} React 元素（data-role = 'debt-undo'）或 null（没有可撤销的）。
     */
    function createDebtUndoBar(React, input = {}) {
        const h = React.createElement;
        const source = isPlainObject(input) ? input : {};
        const text = safeText(source.text);
        if (text === '') return null;
        return h('div', {
            'data-role': 'debt-undo',
            style: {
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                flexWrap: 'wrap',
                minWidth: '0',
                padding: '6px 10px',
                borderRadius: 'var(--dsw-radius-md)',
                border: '1px solid var(--dsw-alias-state-success-primary)',
                background: 'var(--dsw-alias-bg-layer-1)',
            },
        },
            h('span', {
                'data-role': 'debt-undo-text',
                style: {
                    flex: '1 1 160px',
                    minWidth: '0',
                    color: 'var(--dsw-alias-label-primary)',
                    fontSize: '12px',
                    lineHeight: '18px',
                    overflowWrap: 'anywhere',
                },
            }, `${text}（5 秒内可撤销）`),
            h('button', {
                'data-role': 'debt-undo-button',
                type: 'button',
                className: 'gb-focus',
                onClick: () => {
                    if (typeof source.onUndo === 'function') source.onUndo();
                },
                style: DEBT_SMALL_BUTTON_STYLE,
            }, '撤销'),
            h('button', {
                'data-role': 'debt-undo-dismiss',
                type: 'button',
                className: 'gb-focus',
                onClick: () => {
                    if (typeof source.onDismiss === 'function') source.onDismiss();
                },
                style: DEBT_SMALL_BUTTON_STYLE,
            }, '知道了'));
    }

    /**
     * 建「全部不追究」的**二次确认层**（**共享件**）。
     *
     * ★ 为什么要二次确认（用户明确要求）：一次动 N 条账，是**不可逆的批量动作**
     *   —— 不确认就执行，误点一次就等于把一堆欠账全豁免了。
     *   确认层必须写清：**将动几条** + **前几条是什么** + 危险色确认 + 取消。
     *
     * @param {any} React 宿主的 React。
     * @param {{count?: number, rows?: any[], onCancel?: Function, onConfirm?: Function}} input
     * @returns {any} React 元素（data-role = 'debt-bulk-confirm'）。
     */
    function createDebtBulkWaiveConfirm(React, input = {}) {
        const h = React.createElement;
        const source = isPlainObject(input) ? input : {};
        const rows = Array.isArray(source.rows) ? source.rows : [];
        const count = Number.isFinite(Number(source.count)) ? Number(source.count) : rows.length;
        const preview = rows.slice(0, 3);
        return h('div', {
            'data-role': 'debt-bulk-confirm',
            style: {
                padding: '10px',
                borderRadius: 'var(--dsw-radius-md)',
                border: '1px solid var(--dsw-alias-state-error-primary)',
                background: 'var(--dsw-alias-bg-layer-1)',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
                minWidth: '0',
            },
        },
            h('div', {
                'data-role': 'debt-bulk-title',
                style: {
                    color: 'var(--dsw-alias-state-error-primary)',
                    fontSize: '13px',
                    fontWeight: '500',
                    lineHeight: '20px',
                },
            }, `将把 ${count} 条全部标记为不追究`),
            h('div', { style: { ...DEBT_NOTE_STYLE } },
                '这些欠账会离开未清清单（账本里留痕：谁、什么时候、为什么），之后仍可撤销。'),
            ...preview.map((row, index) => h('div', {
                key: safeText(row?.id) || String(index),
                'data-role': 'debt-bulk-item',
                style: {
                    color: 'var(--dsw-alias-label-secondary)',
                    fontSize: '12px',
                    lineHeight: '18px',
                    overflowWrap: 'anywhere',
                },
            }, `${index + 1}. ${safeText(row?.content)}`)),
            count > preview.length
                ? h('div', { style: { ...DEBT_NOTE_STYLE } }, `…… 还有 ${count - preview.length} 条`)
                : null,
            h('div', {
                style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '2px' },
            },
                h('button', {
                    'data-role': 'debt-bulk-cancel',
                    type: 'button',
                    className: 'gb-focus',
                    onClick: () => {
                        if (typeof source.onCancel === 'function') source.onCancel();
                    },
                    style: DEBT_BUTTON_STYLE,
                }, '取消'),
                h('button', {
                    'data-role': 'debt-bulk-confirm-submit',
                    type: 'button',
                    className: 'gb-focus',
                    onClick: () => {
                        if (typeof source.onConfirm === 'function') source.onConfirm();
                    },
                    style: {
                        ...DEBT_BUTTON_STYLE,
                        borderColor: 'var(--dsw-alias-state-error-primary)',
                        color: 'var(--dsw-alias-state-error-primary)',
                    },
                }, '确认全部不追究')));
    }

    /**
     * 建「本会话未完结事项」卡片组件（**独立组件**：自己的钩子自己挂）。
     *
     * ★ 为什么要独立成一个组件：主面板的钩子是**按顺序**被单测里的假 React 喂状态的
     *   （多挂一个就全错位）—— 所以这个卡片的状态全部挂在**自己**身上，
     *   主面板一个钩子都不多挂。
     *
     * ★★ 用户真机反馈后定的形态（2026-11-05）：
     *   ① 「欠账清单」这个名字容易跟 API 账单混 → 改名「**本会话未完结事项**」；
     *   ② 「格式有点乱，每一列是什么意思都要想一下」→ 未完结清单改成**带表头的表格**
     *      （5 列：类型 / 事项 / 产生时间 / 已欠多久 / 操作；行首保留结清勾选框）；
     *   ③ 「勾了直接清理掉找不回来，误触没有反悔机会」→ 勾 = **结清**，进「已完结」
     *      （可搜可重开）+ 5 秒撤销条；
     *   ④ 「不追究」改成**点按钮弹小窗写理由**（表格里不再有内联理由输入框）。
     *
     * ★★★ 真机教训（「不追究了」点了没反应）：根因是**写回用错了会话 id** ——
     *   面板拿到的欠账行里 `sessionId` 可能是**空串**，写回函数提前 return →
     *   **一个请求都没发出去**，界面既没报错也没变化。两道防线：① 取不到就**回落到
     *   本会话**；② 任何一步失败 → **把中文原因显示在那一行上**（不许静默无反应）。
     *
     * @param {any} React 宿主提供的 React。
     * @returns {(props: {debts?: any[], waived?: any[], blocks?: any[], sessionId?: string, onChanged?: () => void}) => any} 组件。
     */
    function createDebtCardSection(React) {
        const h = React.createElement;
        const { useEffect, useState } = React;
        const cardStyle = {
            boxSizing: 'border-box',
            border: '1px solid var(--dsw-alias-border-l2)',
            borderRadius: '10px',
            background: 'var(--dsw-alias-bg-module-platform)',
            padding: '12px 14px',
            minWidth: '0',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
        };
        const titleStyle = {
            margin: 0,
            fontSize: '14px',
            fontWeight: '500',
            lineHeight: '20px',
            color: 'var(--dsw-alias-label-primary)',
        };
        const descStyle = {
            margin: '2px 0 0',
            fontSize: '12px',
            lineHeight: '18px',
            color: 'var(--dsw-alias-label-tertiary)',
        };
        const emptyStyle = {
            border: '1px dashed var(--dsw-alias-border-l1)',
            borderRadius: '12px',
            padding: '32px 16px',
            textAlign: 'center',
            color: 'var(--dsw-alias-label-tertiary)',
            fontSize: '13px',
            lineHeight: '20px',
        };
        const severityColor = (severity) => {
            if (severity === 'error') return 'var(--dsw-alias-state-error-primary)';
            if (severity === 'warn') return 'var(--dsw-alias-state-warn-primary)';
            return 'var(--dsw-alias-label-secondary)';
        };

        /**
         * 本会话未完结事项（面板「本会话未完结事项」子页的正文）。
         *
         * @param {{debts?: any[], waived?: any[], blocks?: any[], sessionId?: string, onChanged?: () => void}} props
         * @returns {any} React 元素。
         */
        function DebtCardSection(props) {
            const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : '';
            const onChanged = typeof props?.onChanged === 'function' ? props.onChanged : () => {};
            const [draft, setDraft] = useState({ type: 'promise', content: '', evidence: '', dueHint: '' });
            // ★ 回执（成功绿字 / 失败红字）与行内失败原因**分开**：失败那句还会写到行上。
            const [notice, setNotice] = useState({ text: '', failed: false });
            // ★ 正在写回的那一条（勾选框只在写回期间是勾上的 —— 失败就自动弹回去）。
            const [settlingKey, setSettlingKey] = useState('');
            // ★ 每一行自己的失败原因（就地显示，不只堆在卡片底部）。
            const [rowErrors, setRowErrors] = useState({});
            // ★ 新增一条挂到哪场会话（默认：本会话）。
            const [targetSession, setTargetSession] = useState('');
            // ★ 别的会话的欠账（**折叠**在底部；默认只列本会话的）。
            //   存**原始清单**（未清 + 已完结都留着）：结清掉的那些也要能在「已完结」里找到
            //   —— 「勾了就找不回来了」正是用户最不能接受的那件事。
            const [otherAll, setOtherAll] = useState([]);
            const [otherOpen, setOtherOpen] = useState(false);
            const [otherError, setOtherError] = useState('');
            // ★ 写回之后重新拉一次全局清单（别会话的那部分也跟着刷新）。
            const [reloadTick, setReloadTick] = useState(0);
            // ★ 「已完结」区：默认折叠 + 搜索词。
            const [closedOpen, setClosedOpen] = useState(false);
            // ★ t45：「已豁免」区与「已完结」**同一套折叠开关**（用户原话：「你要跟那个已完结
            //   一样把它折叠起来，你全部放在外面的话，对我来说噪音很大！」）——默认收起。
            const [waivedOpen, setWaivedOpen] = useState(false);
            const [closedKeyword, setClosedKeyword] = useState('');
            // ★ 5 秒撤销条（刚结清的那一条；null = 没有可撤销的）。
            const [undo, setUndo] = useState(null);
            // ★ 「不追究」**小窗**：正在处理哪一条 + 用户写的理由。
            const [waiveTarget, setWaiveTarget] = useState(null);
            const [waiveReason, setWaiveReason] = useState('');
            // ★ 「定位」：正在定位哪一条 + 检索结果（**确定性打分**，服务端算好）。
            const [locateKey, setLocateKey] = useState('');
            const [locateState, setLocateState] = useState({ status: 'idle', candidates: [], message: '' });
            // ★ 「全部不追究」的二次确认层（true = 确认层开着）。
            const [bulkConfirm, setBulkConfirm] = useState(false);

            /**
             * 这一行属于哪场会话（**写回用**）。
             *
             * ★ 载荷里没带 `sessionId` 时**回落到本会话**：页签里列的就是本会话的欠账，
             *   写给本会话才对（拿到空串 → 写回提前 return → 点了没反应）。
             *
             * @param {object} row 那一行。
             * @returns {string}
             */
            const sessionOf = (row) => {
                const own = safeText(row?.sessionId);
                return own !== '' ? own : sessionId;
            };
            /**
             * 一行的**键**（会话 + id）：别的会话可能有一条同 id 的欠账，不能只看 id。
             * @param {object} row 那一行。
             * @returns {string}
             */
            const rowKeyOf = (row) => `${sessionOf(row)}|${safeText(row?.id)}`;
            /**
             * 某一行当前的失败原因（没有就是空串）。
             * @param {string} key 行的键。
             * @returns {string}
             */
            const rowErrorOf = (key) => (typeof rowErrors[key] === 'string' ? rowErrors[key] : '');

            /**
             * 写欠账（**唯一出口**：postDebtWrite；失败一定带一句中文原因）。
             *
             * @param {string} target 写给哪场会话。
             * @param {object} action 动作。
             * @param {string} rowKey 出错时要写到哪一行（空串 = 只写回执）。
             * @returns {Promise<{ok: boolean, reason: string}>}
             */
            const writeDebt = async (target, action, rowKey = '') => {
                const result = await postDebtWrite(target, action);
                if (!result.ok) {
                    // ★ 失败**必须看得见**：回执上写一句，那一行上也写一句。
                    setNotice({ text: result.reason, failed: true });
                    if (rowKey !== '') {
                        setRowErrors((prev) => ({ ...prev, [rowKey]: result.reason }));
                    }
                    return result;
                }
                setNotice({ text: debtActionNotice(action), failed: false });
                // ★ 写回之后把**全局清单**也重拉一次（别会话的那部分跟着刷新）。
                setReloadTick((value) => value + 1);
                onChanged();
                return result;
            };
            /**
             * 结清一条欠账（**勾选 = 结清**）。
             *
             * ★ 结清后它进「已完结」（不是消失）；顶部还有 5 秒撤销条（误触能还原）。
             *
             * @param {object} row 那一行。
             * @returns {Promise<void>}
             */
            const settleDebt = async (row) => {
                const key = rowKeyOf(row);
                setSettlingKey(key);
                setRowErrors((prev) => ({ ...prev, [key]: '' }));
                const result = await writeDebt(sessionOf(row), {
                    op: 'settle',
                    id: safeText(row.id),
                    how: 'done',
                }, key);
                setSettlingKey('');
                if (result.ok) {
                    // ★ 5 秒撤销条：写回成功才给（失败时行内已经有原因了）。
                    setUndo({
                        id: safeText(row.id),
                        sessionId: sessionOf(row),
                        label: safeText(row.content),
                    });
                }
            };
            /**
             * 撤销刚才那次结清（写 reopen → 那条回到未清）。
             * @returns {Promise<void>}
             */
            const undoSettle = async () => {
                const target = undo;
                if (!target) return;
                const result = await postDebtWrite(target.sessionId, {
                    op: 'settle',
                    id: target.id,
                    how: 'reopen',
                });
                if (!result.ok) {
                    setNotice({ text: result.reason, failed: true });
                    setRowErrors((prev) => ({
                        ...prev,
                        [`${target.sessionId}|${target.id}`]: result.reason,
                    }));
                    return;
                }
                setUndo(null);
                setNotice({ text: '已撤销结清，那条回到未清', failed: false });
                onChanged();
            };
            /**
             * 重开一条已完结的欠账（写 reopen —— **不删历史**）。
             * @param {object} row 已完结的那一条。
             * @returns {Promise<void>}
             */
            const reopenClosed = async (row) => {
                const key = `${safeText(row?.sessionId)}|${safeText(row?.id)}`;
                setRowErrors((prev) => ({ ...prev, [key]: '' }));
                const target = safeText(row?.sessionId) !== '' ? safeText(row.sessionId) : sessionId;
                await writeDebt(target, { op: 'settle', id: safeText(row?.id), how: 'reopen' }, key);
            };
            /**
             * 「不追究」小窗：打开（带那条事项）。
             * @param {object} row 那一行。
             */
            const openWaiveDialog = (row) => {
                setWaiveTarget(row);
                setWaiveReason('');
            };
            /**
             * 「定位」：找这条欠账当时的上下文（**只读**；服务端做两阶段检索）。
             *
             * ★ 命中 1 条 → 直接展示那一条；命中多条 → 弹列表让用户选。
             * ★ 「建议这条」是**确定性打分**的结果（服务端算好，**零模型调用**）。
             *
             * @param {object} row 那一行。
             * @returns {Promise<void>}
             */
            /**
             * 「展开原文」：**就地展开**（**不切页签、不切会话**），再点一次**收起**。
             *
             * ★ 用户口径：点了不会跳，就不叫「跳转」；命名要说「会看到什么」。
             *
             * @param {number} index 候选序号。
             */
            const toggleCandidate = (index) => {
                setLocateState((prev) => ({
                    ...prev,
                    expandedIndex: prev.expandedIndex === index ? -1 : index,
                }));
            };
            const locateDebt = async (row) => {
                const key = rowKeyOf(row);
                setLocateKey(key);
                setLocateState({ status: 'loading', candidates: [], message: '', expandedIndex: -1 });
                try {
                    // ★ POST + JSON 请求体（本仓统一写法，**不用查询字符串**）。
                    const response = await fetch(LOCATE_ROUTE_PATH, {
                        method: 'POST',
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({
                            sessionId: sessionOf(row),
                            debtId: safeText(row.id),
                        }),
                    });
                    const data = await response.json();
                    const candidates = Array.isArray(data?.candidates) ? data.candidates : [];
                    if (!response.ok || data?.ok !== true) {
                        setLocateState({
                            status: 'error',
                            candidates,
                            message: NO_ORIGIN_MESSAGE,
                            expandedIndex: -1,
                        });
                        return;
                    }
                    if (candidates.length === 0) {
                        setLocateState({
                            status: 'done',
                            candidates,
                            message: NO_ORIGIN_MESSAGE,
                            expandedIndex: -1,
                        });
                        return;
                    }
                    // ★ 命中 1 条 → **直接跳**并把那条原文展开（不用用户再点）。
                    // ★ 命中 1 条 → **就地展开**（不用用户再点）；多条 → 出列表让用户挑一条。
                    setLocateState({
                        status: 'done',
                        candidates,
                        message: '',
                        expandedIndex: candidates.length === 1 ? 0 : -1,
                    });
                } catch (error) {
                    setLocateState({
                        status: 'error',
                        candidates: [],
                        message: `展开失败：${safeText(error?.message ?? error)}`,
                        expandedIndex: -1,
                    });
                }
            };
            /**
             * 展开某一条候选（**就地展开**：不切会话、不切页签）。
             *
             * @param {object} candidate 命中的那条。
             * @param {object} row 那一行。
             * @param {number} index 候选序号。
             */
            const jumpToCandidate = (candidate, row, index) => {
                toggleCandidate(index);
            };
            /**
             * 「不追究」小窗：关掉（一条都不写）。
             */
            const closeWaiveDialog = () => {
                setWaiveTarget(null);
                setWaiveReason('');
            };
            /**
             * 「不追究」小窗：确认（写 waive；理由可以留空）。
             * @param {string} reason 用户写的理由。
             * @returns {Promise<void>}
             */
            const confirmWaive = async (reason) => {
                const row = waiveTarget;
                if (!row) return;
                const key = rowKeyOf(row);
                setRowErrors((prev) => ({ ...prev, [key]: '' }));
                await writeDebt(sessionOf(row), {
                    op: 'settle',
                    id: safeText(row.id),
                    how: 'waive',
                    why: typeof reason === 'string' ? reason.trim() : '',
                }, key);
                closeWaiveDialog();
            };
            /**
             * 撤销豁免（how=reopen）—— **豁免不等于删除**：这条回到未清。
             * @param {object} item 已豁免的那一条。
             * @returns {Promise<void>}
             */
            const reopenDebt = async (item) => {
                const key = `${safeText(item?.sessionId)}|${safeText(item?.id)}`;
                setSettlingKey(key);
                setRowErrors((prev) => ({ ...prev, [key]: '' }));
                const target = safeText(item?.sessionId) !== '' ? safeText(item.sessionId) : sessionId;
                await writeDebt(target, { op: 'settle', id: safeText(item?.id), how: 'reopen' }, key);
                setSettlingKey('');
            };
            /**
             * 「全部不追究」：把**本会话未清**的每一条都写一条 waive 记录。
             *
             * ★ 每条都**留痕**（谁 / 什么时候 / 为什么）—— 账本 append-only，不删历史。
             * ★ 一条失败不算整体失败：成功的照旧生效，失败的那几条行内给原因。
             *
             * @returns {Promise<void>}
             */
            const bulkWaive = async () => {
                const list = openRows;
                setBulkConfirm(false);
                let ok = 0;
                for (const row of list) {
                    const key = rowKeyOf(row);
                    const result = await postDebtWrite(sessionOf(row), {
                        op: 'settle',
                        id: safeText(row.id),
                        how: 'waive',
                        why: BULK_WAIVE_REASON,
                    });
                    if (result.ok) {
                        ok += 1;
                        continue;
                    }
                    setRowErrors((prev) => ({ ...prev, [key]: result.reason }));
                }
                setNotice({
                    text: ok === list.length
                        ? `已把 ${ok} 条全部标记为不追究`
                        : `已标记 ${ok} 条不追究，${list.length - ok} 条没成功（原因在那一行上）`,
                    failed: ok !== list.length,
                });
                onChanged();
            };
            /**
             * 新增一条欠账（**证据必填**：没填就不发出去）。
             * @returns {Promise<void>}
             */
            const addDebt = async () => {
                if (draft.content.trim() === '' || draft.evidence.trim() === '') {
                    setNotice({ text: '内容与证据都要填（证据 = 在哪里能核对）', failed: true });
                    return;
                }
                const target = targetSession.trim() !== '' ? targetSession.trim() : sessionId;
                const result = await writeDebt(target, {
                    op: 'add',
                    type: draft.type,
                    content: draft.content.trim(),
                    evidence: draft.evidence.trim(),
                    dueHint: draft.dueHint.trim(),
                });
                if (result.ok) setDraft({ type: draft.type, content: '', evidence: '', dueHint: '' });
            };

            // ★ 5 秒后撤销条自动消失（误触的反悔窗口就这 5 秒）。
            useEffect(() => {
                if (undo === null) return undefined;
                const timer = setTimeout(() => { setUndo(null); }, UNDO_WINDOW_MS);
                // Node 里不 unref 会吊住事件循环（单测跑完走不掉）—— 有就 unref。
                if (timer && typeof timer.unref === 'function') timer.unref();
                return () => { clearTimeout(timer); };
            }, [undo]);

            // ★ 读**别的会话**的欠账（折叠区用）：默认只列本会话的，展开才看别的。
            useEffect(() => {
                let cancelled = false;
                fetch(DEBTS_ROUTE_PATH, { method: 'GET', headers: { 'content-type': 'application/json' } })
                    .then((response) => (response && response.ok === true ? response.json() : { ok: false }))
                    .then((data) => {
                        if (cancelled) return;
                        if (data?.ok !== true) {
                            setOtherError('读不到别的会话的欠账（服务端没返回数据）');
                            return;
                        }
                        const all = Array.isArray(data?.debts) ? data.debts : [];
                        const others = all.filter((item) => {
                            const sid = safeText(item?.sessionId);
                            return sid !== '' && sid !== sessionId;
                        });
                        setOtherAll(others);
                    })
                    .catch((error) => {
                        if (cancelled) return;
                        setOtherError(`读不到别的会话的欠账：${safeText(error?.message ?? error)}`);
                    });
                return () => { cancelled = true; };
            }, [sessionId, reloadTick]);

            const openRows = formatDebtRows(props?.debts);
            // ★ 别的会话的：未清的（列在折叠区里）+ **已完结的**（也进「已完结」区 ——
            //   在哪儿结清的，就能在哪儿找回来）。
            const otherRows = formatDebtRows(otherAll);
            const otherClosedRows = formatClosedDebtRows(otherAll);
            // ★ 「已完结」的那些（**后结清的排最前面**）。
            const closedRows = [...formatClosedDebtRows(props?.debts), ...otherClosedRows]
                .sort((a, b) => (b.settledAt - a.settledAt) || (b.id < a.id ? -1 : (b.id > a.id ? 1 : 0)));
            // ★ 被豁免的欠账（**单列可见**：谁豁免的 / 什么时候 / 为什么）。
            const waivedRows = formatWaivedDebtRows(props?.waived);
            // ★ 「两个出口被拦」的留痕（归档被拦 / 标完成被拒）→ 卡片顶部一条状态条。
            const blocks = Array.isArray(props?.blocks) ? props.blocks : [];
            // ★ 新增一条可以挂到哪场会话：默认本会话，别的是**别的会话欠着的**那些。
            const sessionOptions = [];
            const seenSessions = new Set();
            const pushSession = (id, label) => {
                const key = safeText(id);
                if (key === '' || seenSessions.has(key)) return;
                seenSessions.add(key);
                sessionOptions.push({ id: key, label: safeText(label) || key });
            };
            pushSession(sessionId, '本会话');
            for (const row of otherRows) pushSession(safeText(row?.sessionId), `会话 ${safeText(row?.sessionId)}`);

            /**
             * 未完结表格的**表头**（5 列 + 行首那个勾选框的位置）。
             * @returns {any} React 元素。
             */
            const openTableHead = h('div', {
                'data-role': 'debt-table-head',
                role: 'row',
                style: {
                    display: 'grid',
                    gridTemplateColumns: OPEN_TABLE_TEMPLATE,
                    columnGap: '8px',
                    minWidth: '0',
                },
            },
                h('div', { role: 'columnheader', style: DEBT_TABLE_HEAD_CELL }, ''),
                h('div', { role: 'columnheader', 'data-role': 'debt-th-type', style: DEBT_TABLE_HEAD_CELL }, '类型'),
                h('div', { role: 'columnheader', 'data-role': 'debt-th-item', style: DEBT_TABLE_HEAD_CELL }, '事项'),
                h('div', { role: 'columnheader', 'data-role': 'debt-th-created', style: DEBT_TABLE_HEAD_CELL }, '产生时间'),
                h('div', { role: 'columnheader', 'data-role': 'debt-th-actions', style: DEBT_TABLE_HEAD_CELL }, '操作'));

            /**
             * 未完结表格的**一行**（行首勾选框 + 5 列）。
             *
             * @param {object} row 那一行。
             * @param {boolean} foreign 这一行是不是**别的会话**的。
             * @returns {any} React 元素。
             */
            const renderRow = (row, foreign = false) => {
                const key = rowKeyOf(row);
                const priority = safeText(row?.priority) || 'P2';
                return h('div', {
                    key,
                    'data-role': 'debt-row',
                    'data-priority': priority,
                    role: 'row',
                    className: 'gb-row',
                    style: {
                        display: 'grid',
                        gridTemplateColumns: OPEN_TABLE_TEMPLATE,
                        columnGap: '8px',
                        alignItems: 'start',
                        minWidth: '0',
                        borderBottom: '1px solid var(--dsw-alias-border-l1)',
                        // ★★ t51：P0 必须**一眼能认出来**（不只是文字）——
                        //   左侧一条主题色的竖线 + 浅浅一层底色，深浅色主题都用 token，不硬编码颜色。
                        borderLeft: priority === 'P0'
                            ? '3px solid var(--dsw-alias-state-error-primary)'
                            : '3px solid transparent',
                        background: priority === 'P0'
                            ? 'var(--dsw-alias-bg-layer-1)'
                            : 'transparent',
                    },
                },
                    // ── 行首：结清勾选框（**不属于那 5 列** —— 它是最常用的动作） ──────
                    h('div', { role: 'cell', style: { minWidth: '0', padding: '6px 0' } },
                        h('input', {
                            'data-role': 'debt-settle',
                            type: 'checkbox',
                            // ★ 受控：只有**写回期间**才是勾上的 → 失败自动弹回原状。
                            checked: settlingKey === key,
                            // ★ 文案去歧义：勾 = **结清**（不是「勾掉就没了」）。
                            'aria-label': `结清这条欠账（可撤销）：${safeText(row.content)}`,
                            title: '勾选 = 结清（可撤销）：结清后进「已完结」，5 秒内还能撤销',
                            onChange: () => { void settleDebt(row); },
                            style: { margin: '0', accentColor: 'var(--dsw-alias-state-success-primary)' },
                        })),
                    // ── 类型（下面挂来源标签） ─────────────────────────────────────────
                    h('div', { role: 'cell', 'data-role': 'debt-type', style: DEBT_TABLE_CELL },
                        h('span', { style: DEBT_CHIP_STYLE }, row.typeLabel),
                        row.sourceLabel === ''
                            ? null
                            : h('div', { 'data-role': 'debt-source', style: DEBT_TABLE_SUBTEXT }, row.sourceLabel)),
                    // ── 事项（主文本 + 下面一行灰色小字写证据） ─────────────────────────
                    //   ★ **不显示锚点的内部字段**（会话 / 关键词 / 时间窗）：那是主代理
                    //     检索用的，用户只看「跳转原文」按钮与结果 —— 显示出来既啰嗦，
                    //     又会在锚点为空时露出 "检索线索：undefined"。
                    h('div', { role: 'cell', 'data-role': 'debt-item', style: DEBT_TABLE_CELL },
                        // ★★ t51：轻重徽章（例：`P0 · 12.5`）—— 排在前面的就是最该先处理的。
                        h('span', {
                            'data-role': 'debt-priority',
                            'data-priority': safeText(row?.priority) || 'P2',
                            title: '轻重（分数越高越该先处理）：' + (safeText(row?.priority) || 'P2'),
                            style: {
                                display: 'inline-block',
                                marginRight: '6px',
                                padding: '0 6px',
                                borderRadius: '999px',
                                border: '1px solid var(--dsw-alias-border-l2)',
                                fontSize: '11px',
                                lineHeight: '16px',
                                fontWeight: '600',
                                whiteSpace: 'nowrap',
                                ...(DEBT_PRIORITY_BADGE_STYLE[safeText(row?.priority) || 'P2']
                                    ?? DEBT_PRIORITY_BADGE_STYLE.P2),
                            },
                        }, `${safeText(row?.priority) || 'P2'} · ${formatDebtScore(row?.score)}`),
                        foreign
                            ? h('div', { 'data-role': 'debt-foreign-session', style: DEBT_TABLE_SUBTEXT }, `会话 ${safeText(row.sessionId)}`)
                            : null,
                        h('div', { 'data-role': 'debt-content' }, row.content),
                        h('div', { 'data-role': 'debt-evidence', style: DEBT_TABLE_SUBTEXT }, row.evidence)),
                    // ── 产生时间 ─────────────────────────────────────────────────────
                    h('div', {
                        role: 'cell',
                        'data-role': 'debt-time',
                        style: { ...DEBT_TABLE_CELL, fontSize: '12px', whiteSpace: 'nowrap' },
                    }, row.timeText),
                    // ── 操作：「不追究」（弹小窗写理由） + 「定位」（找当时的上下文） ─────
                    h('div', {
                        role: 'cell',
                        'data-role': 'debt-actions',
                        style: { ...DEBT_TABLE_CELL, display: 'flex', gap: '4px', flexWrap: 'wrap' },
                    },
                        h('button', {
                            'data-role': 'debt-waive',
                            type: 'button',
                            className: 'gb-focus',
                            'aria-label': `不追究这条欠账：${safeText(row.content)}`,
                            onClick: () => { openWaiveDialog(row); },
                            style: DEBT_SMALL_BUTTON_STYLE,
                        }, '不追究'),
                        h('button', {
                            'data-role': 'debt-jump',
                            type: 'button',
                            className: 'gb-focus',
                            'aria-label': `展开原文：就地展开这条欠账当时的那段原文：${safeText(row.content)}`,
                            title: '就地展开这条欠账当时的那段原文（不切会话、不切页签；服务端按锚点检索：硬过滤 + 加权排序，零模型调用）',
                            onClick: () => { void locateDebt(row); },
                            style: DEBT_SMALL_BUTTON_STYLE,
                        }, '展开原文')),
                    // ── 行内失败原因（跟在行末，不改行布局） ──────────────────────────
                    rowErrorOf(key) === ''
                        ? null
                        : h('div', {
                            'data-role': 'debt-row-error',
                            style: { ...DEBT_ERROR_STYLE, gridColumn: '1 / -1' },
                        }, `清不掉：${rowErrorOf(key)}`),
                    // ── 「跳转原文」的结果：**候选**（时间 + 摘要 + 命中维度；第一条是「建议」） ──
                    //   ★ 面板**不展示锚点的内部字段** —— 用户只看按钮与结果。
                    locateKey === key && locateState.status !== 'idle'
                        ? h('div', {
                            'data-role': 'debt-jump-result',
                            style: {
                                ...DEBT_TABLE_SUBTEXT,
                                gridColumn: '1 / -1',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '4px',
                                marginTop: '4px',
                            },
                        },
                            locateState.status === 'loading'
                                ? h('div', { 'data-role': 'debt-jump-loading' }, '正在找当时的原文…')
                                : null,
                            locateState.message !== ''
                                ? h('div', { 'data-role': 'debt-jump-empty' }, locateState.message)
                                : null,
                            ...locateState.candidates.map((candidate, index) => {
                                const expanded = locateState.expandedIndex === index;
                                return h('div', {
                                    key: `candidate-${index}`,
                                    'data-role': 'debt-jump-candidate',
                                    style: {
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: '2px',
                                        padding: '4px 6px',
                                        borderRadius: 'var(--dsw-radius-md)',
                                        border: '1px solid var(--dsw-alias-border-l1)',
                                        background: 'var(--dsw-alias-bg-layer-1)',
                                        color: 'var(--dsw-alias-label-secondary)',
                                        fontSize: '12px',
                                        lineHeight: '18px',
                                    },
                                },
                                    h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } },
                                        h('span', { 'data-role': 'debt-jump-title', style: { color: 'var(--dsw-alias-label-primary)' } },
                                            `第 ${safeText(candidate?.seq)} 轮${formatMomentText(candidate?.at) !== '' ? ` · ${formatMomentText(candidate?.at)}` : ''}`),
                                        safeText(candidate?.sessionId) !== '' && safeText(candidate?.sessionId) !== safeText(sessionOf(row))
                                            ? h('span', { 'data-role': 'debt-jump-foreign' }, `这条发生在会话 ${safeText(candidate?.sessionId)}`)
                                            : null,
                                        candidate.suggested === true
                                            ? h('span', {
                                                'data-role': 'debt-jump-suggested',
                                                style: {
                                                    padding: '0 6px',
                                                    borderRadius: '999px',
                                                    border: '1px solid var(--dsw-alias-state-business-primary)',
                                                    color: 'var(--dsw-alias-state-business-primary)',
                                                    fontSize: '11px',
                                                    lineHeight: '16px',
                                                },
                                            }, '建议这条')
                                            : null,
                                        ...(Array.isArray(candidate.hits) ? candidate.hits : []).map((hit) => h('span', {
                                            key: `hit-${hit}`,
                                            'data-role': 'debt-jump-hit',
                                            style: {
                                                padding: '0 6px',
                                                borderRadius: '999px',
                                                border: '1px solid var(--dsw-alias-border-l2)',
                                                fontSize: '11px',
                                                lineHeight: '16px',
                                            },
                                        }, LOCATE_HIT_LABELS[hit] ?? hit)),
                                        h('button', {
                                            'data-role': 'debt-jump-one',
                                            type: 'button',
                                            className: 'gb-focus',
                                            'aria-label': `展开原文：就地展开这条：${safeText(candidate.summary)}`,
                                            onClick: () => { jumpToCandidate(candidate, row, index); },
                                            style: DEBT_SMALL_BUTTON_STYLE,
                                        }, expanded ? '收起' : '展开原文')),
                                    candidate.suggested === true && safeText(candidate.reason) !== ''
                                        ? h('div', { 'data-role': 'debt-jump-reason' }, `建议理由：${safeText(candidate.reason)}`)
                                        : null,
                                    expanded
                                        ? h('div', {
                                            'data-role': 'debt-jump-opened',
                                            style: { color: 'var(--dsw-alias-label-primary)' },
                                        }, safeText(candidate.summary) !== ''
                                            // ★ 有原文才说「原文」；没有就直说没有（不许说「下面是原文」）。
                                            ? safeText(candidate.summary)
                                            : NO_ORIGIN_MESSAGE)
                                        : null);
                            }))
                        : null);
            };

            return h('div', {
                'data-role': 'debt-card',
                className: 'gb-card',
                style: cardStyle,
            },
                // ── 标题行：写清「勾选 = 结清（可撤销）」，旁边是「全部不追究」 ──────────
                h('div', {
                    'data-role': 'debt-card-head',
                    style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: '0' },
                },
                    h('h2', { style: { ...titleStyle, marginRight: 'auto' } }, '本会话未完结事项'),
                    h('button', {
                        'data-role': 'debt-bulk-waive',
                        type: 'button',
                        className: 'gb-focus',
                        disabled: openRows.length === 0,
                        title: '把本会话所有未完结的事项都标记为不追究（会再问一次）',
                        onClick: () => { setBulkConfirm(true); },
                        style: {
                            padding: '2px 10px',
                            borderRadius: '999px',
                            border: '1px solid var(--dsw-alias-state-warn-primary)',
                            background: 'transparent',
                            color: 'var(--dsw-alias-state-warn-primary)',
                            fontSize: '11px',
                            fontWeight: '500',
                            lineHeight: '16px',
                            cursor: openRows.length === 0 ? 'default' : 'pointer',
                        },
                    }, `全部不追究（${openRows.length} 条）`)),
                h('p', { style: descStyle },
                    '勾选 = 结清（可撤销）：结清的条目进「已完结」，可以重开；'
                    + '欠了超过 24 小时标黄、超过 72 小时标红'),
                // ── 5 秒撤销条（刚结清的那一条；误触能一键还原） ─────────────────────
                createDebtUndoBar(React, {
                    text: undo === null ? '' : `已结清 1 条：${undo.label}`,
                    onUndo: () => { void undoSettle(); },
                    onDismiss: () => { setUndo(null); },
                }),
                // ── 「不追究」小窗（写理由 → 确认才写回；取消一条不动） ─────────────────
                createDebtWaiveDialog(React, {
                    row: waiveTarget,
                    reason: waiveReason,
                    onReasonChange: (value) => { setWaiveReason(value); },
                    onCancel: () => { closeWaiveDialog(); },
                    onConfirm: (reason) => { void confirmWaive(reason); },
                }),
                // ── 「全部不追究」二次确认层（**确认才执行**） ─────────────────────────
                bulkConfirm
                    ? createDebtBulkWaiveConfirm(React, {
                        count: openRows.length,
                        rows: openRows,
                        onCancel: () => { setBulkConfirm(false); },
                        onConfirm: () => { void bulkWaive(); },
                    })
                    : null,
                // ★ 「刚才为什么没关掉」：归档被拦 / 标完成被拒 → 卡片顶部一条状态条。
                ...blocks.map((block) => h('div', {
                    key: block.kind,
                    'data-role': `debt-block-${block.kind}`,
                    style: {
                        margin: '0 0 8px',
                        padding: '8px 10px',
                        borderRadius: 'var(--dsw-radius-md)',
                        border: '1px solid var(--dsw-alias-state-warn-primary)',
                        background: 'var(--dsw-alias-bg-layer-1)',
                        color: 'var(--dsw-alias-label-primary)',
                        fontSize: '12px',
                        lineHeight: '18px',
                    },
                },
                    h('div', { style: { fontWeight: '500' } },
                        block.kind === 'archive-blocked'
                            ? `刚才归档被拦：还有 ${block.count} 条未清欠账`
                            : `刚才标完成被拒：还有 ${block.count} 条未清欠账`),
                    ...(Array.isArray(block.items) ? block.items : []).map((item) => h('div', {
                        key: item.id || item.label,
                        'data-role': 'debt-block-item',
                        style: {
                            color: 'var(--dsw-alias-label-secondary)',
                            fontSize: '12px',
                            lineHeight: '18px',
                            overflowWrap: 'anywhere',
                        },
                    }, `· ${item.label}`)))),
                // ── 未完结表格（表头 5 列 + 行首勾选框） ────────────────────────────────
                openRows.length === 0
                    ? h('div', { style: emptyStyle }, '本会话没有未完结的事项。')
                    : h('div', {
                        'data-role': 'debt-list',
                        style: { display: 'flex', flexDirection: 'column', minWidth: '0' },
                    },
                        openTableHead,
                        ...openRows.map((row) => renderRow(row, false))),
                // ── 「已完结」区（**结清过的**：可展开、可搜、可重开） ──────────────────
                createDebtClosedList(React, {
                    rows: closedRows,
                    keyword: closedKeyword,
                    currentSessionId: sessionId,
                    open: closedOpen,
                    onToggle: () => { setClosedOpen((value) => value === true ? false : true); },
                    onKeywordChange: (value) => { setClosedKeyword(value); },
                    onReopen: (row) => { void reopenClosed(row); },
                    onError: (message) => { setNotice({ text: message, failed: true }); },
                }),
                // ── 被豁免的欠账（**单列可见**：谁豁免的 / 什么时候 / 为什么）────────
                //   ★ 豁免 ≠ 删除：账本里那条记录一直在这，这里能撤销（reopen），
                //     撤销后它回到未清，重新参与完成 / 归档的拦截。
                createDebtWaivedList(React, {
                    items: waivedRows,
                    // ★ t45：与「已完结」同一套折叠（默认收起，点按钮才展开明细）。
                    open: waivedOpen,
                    onToggle: () => { setWaivedOpen((value) => value === true ? false : true); },
                    onReopen: (item) => reopenDebt(item),
                    onError: (message) => { setNotice({ text: message, failed: true }); },
                }),
                // ── 新增一条欠账 ────────────────────────────────────────────────────
                createDebtAddForm(React, {
                    draft,
                    onDraftChange: (next) => setDraft(next),
                    onSubmit: () => { void addDebt(); },
                    sessionOptions,
                    sessionId: targetSession !== '' ? targetSession : sessionId,
                    onSessionChange: (value) => setTargetSession(value),
                }),
                h('div', { style: DEBT_NOTE_STYLE },
                    '证据必填：写清这条欠账在哪里能核对。临时文件类的欠账要确认真删掉了才能勾。'),
                // ── 别的会话的（**折叠**在底部；默认只列本会话的） ──────────────────────
                h('div', {
                    'data-role': 'debt-other',
                    style: {
                        marginTop: '4px',
                        paddingTop: '8px',
                        borderTop: '1px solid var(--dsw-alias-border-l1)',
                    },
                },
                    h('button', {
                        'data-role': 'debt-other-toggle',
                        type: 'button',
                        className: 'gb-focus',
                        'aria-expanded': otherOpen ? 'true' : 'false',
                        onClick: () => setOtherOpen((value) => value === true ? false : true),
                        style: {
                            padding: '2px 10px',
                            borderRadius: '999px',
                            border: '1px solid var(--dsw-alias-border-l2)',
                            background: 'transparent',
                            color: 'var(--dsw-alias-label-secondary)',
                            fontSize: '11px',
                            fontWeight: '500',
                            lineHeight: '16px',
                            cursor: 'pointer',
                        },
                    }, otherOpen ? '收起其他会话的未完结事项' : `其他会话的未完结事项（${otherRows.length}）`),
                    otherError !== ''
                        ? h('div', { style: { ...DEBT_NOTE_STYLE, marginTop: '6px' } }, otherError)
                        : null,
                    otherOpen
                        ? (otherRows.length === 0
                            ? h('div', { style: { ...DEBT_NOTE_STYLE, marginTop: '6px' } }, '别的会话没有未完结的事项。')
                            : h('div', {
                                'data-role': 'debt-other-list',
                                style: { display: 'flex', flexDirection: 'column', minWidth: '0', marginTop: '4px' },
                            },
                                openTableHead,
                                ...otherRows.map((row) => renderRow(row, true))))
                        : null),
                notice.text !== ''
                    ? h('div', {
                        'data-role': 'debt-notice',
                        style: {
                            ...DEBT_NOTE_STYLE,
                            color: notice.failed
                                ? 'var(--dsw-alias-state-error-primary)'
                                : 'var(--dsw-alias-state-success-primary)',
                        },
                    }, notice.text)
                    : null);
        }

        return DebtCardSection;
    }

    // ── 「目标追踪」页签里的两个子页签（目标契约 / 欠账清单） ──────────────────────
    //
    // ★ 为什么要子页签（用户拍板）：欠账清单以前占左侧栏一个位置，又在页签里占一块 ——
    //   两处入口、两套界面。现在**收进页签内部**：顶层只有一个「目标追踪」页签，
    //   它里面并排放两个子页签。
    //
    // ★ **不新增顶层页签**：conversation.view 的注册与 order 一律不动（那是宿主的入口）。

    /**
     * 两个子页签（id / 中文名；顺序即显示顺序）。
     *
     * ★ 「欠账清单」这个名字容易被当成 API 账单（用户原话）→ 改名「**本会话未完结事项**」。
     */
    const GOAL_SUB_TABS = Object.freeze([
        // ★★ 2026-11-25（task-25 第 2 条）：旧 UI 的子页签**整个撤掉** ——
        //   用户原话：「旧UI界面的台账和目标契约几个字都去掉，只保留新的UI界面。」
        //   剩下的只有**新 UI 那一套**（顶部通栏 + 三列仪表盘）⇒ 这个数组现在是**空的**。
        //   ★ 空数组时 `createGoalTabs` **直接渲染 children**（不造一条空按钮行 ——
        //     空 tabbar 看着像「坏了一半的界面」，比没有更糟）。
        //   ★ 历史：2026-11-23 撤掉「本会话未完结事项」子页签；2026-11-24 把「设置」改成弹层；
        //     2026-11-25 撤掉最后一个子页签「契约详情」（旧 UI 的台账页）。
    ]);

    /**
     * 建「目标追踪」页签里的**子页签容器**（**独立组件**：自己的钩子自己挂）。
     *
     * ★ 为什么要独立成一个组件：主面板的钩子是**按顺序**被单测里的假 React 喂状态的
     *   （多挂一个就全错位）—— 子页签的状态挂在自己身上，主面板一个钩子都不多挂。
     *
     * ★ 两个子页签的**正文由调用方以 children 传进来**（第一个 = 目标契约，
     *   第二个 = 欠账清单）：容器只管「显示哪一个」。
     *
     * @param {any} React 宿主提供的 React。
     * @returns {(props: any) => any} 组件。
     */
    function createGoalTabs(React) {
        const h = React.createElement;
        // ★ 只用 useState / useEffect：单测里的假 React 有这两个（没有 useRef）——
        //   多解构一个不存在的钩子会在真机上直接 undefined 崩掉。
        const { useEffect, useState } = React;

        /**
         * 把**宿主那层**的滚动容器拉回顶部。
         *
         * ★ 2026-11-07 用户第二次报障：「目标追踪选项卡点进去的时候显示依旧不是顶端啊？
         *   前面总有一部份没显示，要自己上滑才能看到」。
         *   上一次（11-06）只把页签栏做成 sticky，解决了「按钮被滚出去」；
         *   但**内容本身**仍停在上次的滚动位置 —— 滚动发生在宿主那一层，不是本插件。
         *   所以从本节点往上找**第一个真的能滚**的祖先，把它的 scrollTop 归零。
         *
         * @param {any} node 起点（页签容器 / 别处的祖先）。
         * @returns {boolean} 找到并归零了没有（找不到不抛错）。
         */
        const resetHostScroll = (node) => {
            let el = node;
            while (el) {
                if (typeof el.scrollHeight === 'number'
                    && typeof el.clientHeight === 'number'
                    && el.scrollHeight > el.clientHeight + 1) {
                    el.scrollTop = 0;
                    return true;
                }
                el = el.parentElement;
            }
            return false;
        };

        function GoalTabs(props) {
            const [active, setActive] = useState('contract');
            const pages = Array.isArray(props?.children)
                ? props.children
                : (props?.children === undefined ? [] : [props.children]);
            // ★ 按 id 查索引（原来写死 `active === 'debts' ? pages[1] : pages[0]`，
            //   加第三个子页签后那种写法会把「设置」永远渲染成「目标契约」）。
            const activeIndex = Math.max(0, GOAL_SUB_TABS.findIndex((tab) => tab.id === active));
            const current = pages[activeIndex] ?? null;
            // ★ 点进「目标追踪」（本组件重新挂载）时，把宿主那层滚动位置归零 ——
            //   否则内容停在上次的位置，用户要自己上滑才看得到开头。
            //   用 useEffect 而不是 useRef：假 React 没有 useRef。
            useEffect(() => {
                if (typeof document === 'undefined' || !document.querySelectorAll) return;
                for (const root of document.querySelectorAll('[data-role="goal-page-root"]')) {
                    resetHostScroll(root.parentElement ?? root);
                }
            }, []);
            // ★★ 2026-11-25（task-25 第 2 条）：**没有子页签**时（GOAL_SUB_TABS 是空数组）
            //   **直接渲染 children** —— 不造一条空按钮行。
            //   （旧 UI 的「契约详情」页连同台账卡片一起撤了，界面上只剩新 UI 那一套。）
            if (GOAL_SUB_TABS.length === 0) {
                return h('div', {
                    'data-role': 'goal-tabs',
                    style: { display: 'flex', flexDirection: 'column', gap: '12px', minWidth: '0' },
                }, ...pages);
            }
            return h('div', {
                'data-role': 'goal-tabs',
                style: { display: 'flex', flexDirection: 'column', gap: '12px', minWidth: '0' },
            },
                h('div', {
                    'data-role': 'goal-tabbar',
                    role: 'tablist',
                    'aria-label': '目标契约',
                    style: {
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        flexWrap: 'wrap',
                        minWidth: '0',
                        // ★ 2026-11-06 用户报障：「点进目标追踪后不是顶端，看不到这两个切换按钮」。
                        //   根因：滚动发生在宿主那一层，本插件没有自己的滚动容器 —— 往下滚就把
                        //   这一行顶出去了。用 sticky 把它钉在滚动容器顶部：**滚动时始终可见**，
                        //   既不用去猜宿主的容器、也不引入 fixed/absolute（本仓有测试禁止那两种）。
                        position: 'sticky',
                        top: '0',
                        zIndex: '2',
                        paddingTop: '2px',
                        paddingBottom: '6px',
                        background: 'var(--dsw-alias-bg-layer-1)',
                    },
                },
                    ...GOAL_SUB_TABS.map((tab) => h('button', {
                        key: tab.id,
                        'data-role': 'goal-tab',
                        'data-tab': tab.id,
                        type: 'button',
                        className: 'gb-focus',
                        role: 'tab',
                        'aria-selected': active === tab.id ? 'true' : 'false',
                        onClick: (event) => {
                            setActive(tab.id);
                            // ★ 切子页签也回顶：两页内容高度不同，停在上次的位置会「看不见开头」。
                            resetHostScroll(event?.currentTarget ?? null);
                        },
                        style: {
                            // ★ 用户原话：「这两个选项太小了，颜色也不明显，容易看不到」
                            //   → 字号 14px + 选中态**主色下划线** + 明显底色 + 加粗；
                            //     未选中态也保持**可读对比度**（不发灰）。
                            padding: '6px 16px',
                            borderRadius: '8px',
                            border: '1px solid var(--dsw-alias-border-l2)',
                            borderBottom: `2px solid ${active === tab.id
                                ? 'var(--dsw-alias-state-business-primary)'
                                : 'transparent'}`,
                            background: active === tab.id
                                ? 'var(--dsw-alias-bg-layer-2)'
                                : 'transparent',
                            color: active === tab.id
                                ? 'var(--dsw-alias-label-primary)'
                                : 'var(--dsw-alias-label-secondary)',
                            fontSize: '14px',
                            fontWeight: '500',
                            lineHeight: '20px',
                            cursor: 'pointer',
                        },
                    }, tab.label))),
                h('div', {
                    'data-role': 'goal-tabpage',
                    'data-tab': active,
                    style: { display: 'flex', flexDirection: 'column', gap: '12px', minWidth: '0' },
                }, current));
        }
        return GoalTabs;
    }

    /**
     * 「抽取模型」配置卡（设置页里的**第二张**独立卡）。
     *
     * ★★ 2026-11-26（设置页重设计 · A 方案）：原来「二审设置」是**一张大卡**，
     *   里面塞着两组互不相干的东西（二审那组 + 路由抽取这一路）。
     *   用户原话：「那个我看 UI 界面还是旧的呀」→ 按 A 方案改成**纵向堆叠的独立卡**：
     *     ① 二审       —— data-role='critic-card'（renderCriticCard）
     *     ② 抽取模型   —— data-role='route-extract-card'（**本卡**）
     *     ③ 轮次控制   —— data-role='stuck-card'（createStuckCardSection，另一张）
     *   （「强制打断」「安全闸」两张既有卡在它们下面 —— 本次不动。）
     *
     * ★ 为什么做成**独立函数**（与 createStuckCardSection 同一个套路）：
     *   主面板的钩子是**按顺序**被单测里的假 React 喂状态的（多挂一个就全错位）。
     *   本卡**自己没有状态**（草稿在主面板的 `criticDraft` 里）→ **一个钩子都没有**，
     *   所以主面板**一个钩子都不多挂**；本卡也可以被**直接调用**渲染
     *   （假 React 渲染出来的那棵树里带着这张卡的内容 —— 单测查得到）。
     *
     * ★ 本卡**只写自己那一路**（routeExtract）—— 服务端对没传的字段是「沿用现值」，
     *   所以改这张卡**不会动到**二审那组字段（两张卡互不影响）。
     *
     * ★★ **不许新增没有后端支撑的控件**：服务端写 routeExtract 只认
     *   `provider` / `model` 两个字段（见 buildCriticConfigRequestInit），
     *   所以本卡**没有**「思考强度」下拉 —— 加了就是点了没反应的假控件。
     *
     * @param {any} React 宿主模块表提供的 React。
     * @returns {any} 卡片组件。
     */
    function createRouteExtractCardSection(React) {
        const h = React.createElement;

        // 卡片外壳（与「二审」那张卡同一套配色）。
        const cardStyle = {
            boxSizing: 'border-box',
            border: '1px solid var(--dsw-alias-border-l2)',
            borderRadius: '10px',
            background: 'var(--dsw-alias-bg-module-platform)',
            padding: '12px 14px',
            minWidth: '0',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
        };
        // 卡片标题（14px / 500）。
        const cardTitleStyle = {
            margin: 0,
            fontSize: '14px',
            fontWeight: '500',
            lineHeight: '20px',
            color: 'var(--dsw-alias-label-primary)',
        };
        // 说明 / 次要文字。
        const noteStyle = {
            margin: 0,
            fontSize: '12px',
            lineHeight: '18px',
            color: 'var(--dsw-alias-label-tertiary)',
        };
        // 字段名（12px / 三级色）。
        const fieldLabelStyle = {
            color: 'var(--dsw-alias-label-tertiary)',
            fontSize: '12px',
            lineHeight: '18px',
        };
        // 下拉框 / 文本框的统一样式（颜色全走宿主变量）。
        const controlStyle = {
            // ★ 2026-11-26：四个下拉**等宽**（用户确认过的细节）——
            //   `flex: '1 1 0'` + `minWidth: '0'` = 一行里**平分**宽度（不是按内容长短）。
            //   ★ **不许用定位写法**（本仓硬约束：排版只靠 flex，不靠定位）。
            flex: '1 1 0',
            minWidth: '0',
            padding: '3px 8px',
            borderRadius: 'var(--dsw-radius-md)',
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-label-primary)',
            fontFamily: 'inherit',
            fontSize: '12px',
            lineHeight: '18px',
        };
        // 「保存」按钮。
        const saveButtonStyle = {
            padding: '3px 12px',
            borderRadius: 'var(--dsw-radius-md)',
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-label-primary)',
            fontSize: '12px',
            lineHeight: '18px',
            cursor: 'pointer',
        };

        /**
         * @param {object} props { critic, input, catalog, onRouteExtract, onSave, saveText }。
         * @returns {any} React 元素。
         */
        function RouteExtractCard(props) {
            const critic = props?.critic && typeof props.critic === 'object' ? props.critic : null;
            const available = critic !== null && critic.available === true;
            const catalog = props?.catalog && typeof props.catalog === 'object' ? props.catalog : null;
            const catalogOptions = Array.isArray(catalog?.options) ? catalog.options : [];
            // ★ 清单读不到 → 输入禁用（卡片里另有提示，不静默空白）。
            const catalogUnavailable = catalog === null || catalog.unavailable !== false;
            const notice = typeof catalog?.notice === 'string' ? catalog.notice : MODEL_CATALOG_EMPTY_NOTICE;
            const disabled = !available || catalogUnavailable;
            const input = props?.input && typeof props.input === 'object' ? props.input : {};
            const draft = input.routeExtract && typeof input.routeExtract === 'object' ? input.routeExtract : {};
            // ★★★ t23：路由抽取（目标卡抽取）那一路 —— **独立于**二审那组。
            const routeExtract = {
                provider: typeof draft.provider === 'string' ? draft.provider : '',
                model: typeof draft.model === 'string' ? draft.model : '',
                source: typeof draft.source === 'string' ? draft.source : '',
                // ★★ 2026-11-26：思考强度（**第四个下拉**）—— 与二审那组同一套口径。
                reasoningEffort: typeof draft.reasoningEffort === 'string' ? draft.reasoningEffort : '',
            };
            // 来源由「当前选中的 provider+model 在不在清单里」推导（不另存一份真相）。
            const routeExtractSource = routeExtract.source !== ''
                ? routeExtract.source
                : routeExtractSourceOf(routeExtract, catalogOptions);
            const routeExtractLocal = routeExtractSource === 'local-model';
            const routeExtractChoices = routeChoices(routeExtract, catalogOptions);
            // ★★★ 2026-11-26 用户报障：「抽取模型思考强度，那个是**点不了的**是默认」。
            //   病根：下拉在「这个模型没有强度档」时被**整条禁用** → 灰框 + 只剩「默认」一项，
            //   **一个字都不解释为什么** → 用户以为「默认就是不能用」（其实可能只是这模型没档位）。
            //   ⇒ 三种情况分开说清楚（**不许再拿灰框糊弄人**）：
            //     ① 模型还没选（服务商/模型有一个是空）→ 灰框 + 「先选服务商和模型」；
            //     ② 模型选了，但**该模型没有档位** → **不灰**（只留「默认」一项）
            //        +「这个模型不支持设置思考强度」；
            //     ③ 模型清单里**没有这个组合**（数据缺失）→ 按 ② 处理（同一句人话），
            //        ★ 真相**可能是模型清单还没拉到 / 清单源缺 efforts**（清单里根本没这一项）。
            //   ★ 强度档是**每个模型自己**的（清单里每个模型各自带 efforts）→ 换个模型强度就不一样。
            const effortLevels = routeExtractChoices.efforts;
            const effortModelChosen = routeExtract.provider !== '' && routeExtract.model !== '';
            // 这个 provider+model 在清单里吗？（不在 = 情况③：清单缺这个组合）。
            const effortInCatalog = catalogOptions.some(
                (option) => option.provider === routeExtract.provider && option.model === routeExtract.model,
            );
            // 清单**读到了**吗？（loaded=false = 还在读 → 这时候说「模型不支持」是冤枉它）。
            const effortCatalogLoaded = catalog !== null && catalog.loaded === true;
            // 下拉要不要灰 + 要不要写一行说明（**三种情况各说各的**）。
            let effortDisabled = disabled;
            let effortNote = '';
            if (!effortModelChosen) {
                // ① 还没选模型 → 灰框（本来就没东西可选），但**说清楚**为什么灰。
                effortDisabled = true;
                effortNote = '先选服务商和模型';
            } else if (effortLevels.length > 0) {
                // 有档位 → 一切正常，不用多嘴。
                effortNote = '';
            } else if (!effortCatalogLoaded) {
                // 清单还在读 → 说「正在读取…」（**不许**提前断言模型不支持）。
                effortDisabled = true;
                effortNote = '正在读取模型清单…';
            } else if (catalogUnavailable) {
                // 清单读不到 → 卡片上方**已经有**「没读到 DSH 的模型清单：…」的提示，
                //   这里**不再重复断言**「模型不支持」（我们根本没读到清单，不知道）。
                effortDisabled = true;
                effortNote = '';
            } else if (effortInCatalog) {
                // ② 清单里有这个模型、但它自己**没有档位** → **不灰**（灰框 = 假控件），换一句人话。
                effortNote = '这个模型不支持设置思考强度';
            } else {
                // ③ 清单里**没有这个组合**（数据缺失）→ 按 ② 处理（**不灰** + 同一句人话），
                //   后面多半句把真相说出来：**可能是模型清单还没拉到 / 清单源缺 efforts**
                //   （清单里根本没这一项 → DSH 无从知道它有哪些强度档）。
                effortNote = '这个模型不支持设置思考强度（模型清单里没有它的档位）';
            }
            // ★★ 当前选中的服务商 / 模型**一定**在选项里 ——
            //   清单里没有它时，下拉会**显示第一项**，用户一保存就把模型悄悄换掉了
            //   （静默改配置是最坏的一种 bug）。
            const routeProviderIds = routeExtractChoices.providerIds.includes(routeExtract.provider)
                ? routeExtractChoices.providerIds
                : (routeExtract.provider === ''
                    ? routeExtractChoices.providerIds
                    : [routeExtract.provider, ...routeExtractChoices.providerIds]);
            const routeModelIds = routeExtractChoices.modelIds.includes(routeExtract.model)
                ? routeExtractChoices.modelIds
                : (routeExtract.model === ''
                    ? routeExtractChoices.modelIds
                    : [routeExtract.model, ...routeExtractChoices.modelIds]);
            const onRouteExtract = typeof props?.onRouteExtract === 'function' ? props.onRouteExtract : () => {};
            const onSave = typeof props?.onSave === 'function' ? props.onSave : () => {};
            const saveText = typeof props?.saveText === 'string' ? props.saveText : '';
            // ★ 换服务商 → 模型跟着换成这个服务商的第一个（清单里没这个服务商就不换）。
            const pickRouteExtractProvider = (provider) => {
                const first = catalogOptions.find((option) => option.provider === provider);
                const model = first ? first.model : routeExtract.model;
                // ★ 换服务商 → 模型跟着换 → 强度也得**夹回这个模型合法的档**
                //   （强度是每个模型自己的 —— 不夹就会存下一个无效值）。
                return {
                    provider,
                    model,
                    reasoningEffort: clampEffort(catalogOptions, provider, model, routeExtract.reasoningEffort),
                };
            };
            return h('div', {
                'data-role': 'route-extract-card',
                style: cardStyle,
            },
                // ★★ task-176：抽取模型**还没单独配过**（仍跟着二审主模型）⇒ 卡上方给一句。
                //   ★ 判据由外层算好传进来（routeExtractFollowsCritic）—— 本卡只负责显示。
                props?.followsCritic === true
                    ? h('div', {
                        'data-role': 'route-extract-follows-banner',
                        style: {
                            fontSize: '12px',
                            lineHeight: '18px',
                            color: 'var(--dsw-alias-state-warn-primary)',
                        },
                    }, '抽取模型还没单独配过 —— 现在跟着二审的主模型跑，又慢又贵。建议换一个小模型。')
                    : null,
                // ★ 2026-11-27（按设计稿 :270）：标签**在标题里面** ——
                //   设计稿是 `<h3>抽取模型 <span class="tag teal">独立功能</span></h3>`。
                h('h2', {
                    style: {
                        ...cardTitleStyle,
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        flexWrap: 'wrap',
                    },
                },
                    '抽取模型',
                    h('span', {
                        'data-role': 'route-extract-tag',
                        style: {
                            fontSize: '11px',
                            lineHeight: '16px',
                            padding: '1px 6px',
                            borderRadius: '999px',
                            border: '1px solid var(--dsw-alias-border-l2)',
                            background: 'var(--dsw-alias-bg-layer-1)',
                            color: 'var(--dsw-alias-label-tertiary)',
                        },
                    }, '独立功能')),
                // ★ 2026-11-27（按设计稿 :271）：卡片开头补一句**说明**
                //   （原来那句「独立功能，不判断不拦不参与验收」在标题下面单独一行 →
                //    设计稿里「独立功能」是标题里的标签，说明句是 cap 的一部分）。
                h('div', {
                    'data-role': 'route-extract-cap',
                    style: { ...noteStyle },
                }, '抽取模型今天负责四件事：把用户这一轮的话归到某条验收条上（自动目标卡）、判断用户这句话是不是在回答某条挂起的问题、判断这条发言算不算「没达到预期」（轮次控制的软提示）、判断这一轮是不是空转（空转哨兵）。承诺与尾巴的自动记账是纯代码，不走这个模型；验收与审批的二审复核走的是「二审」那一组模型。'),
                // ── 路由抽取模型：目标卡抽取那一路（**独立于**二审那组） ────────────
                //   来源二选一：DSH 已配置模型（从**清单**里选）/ 本地模型（清单里没有 → 手填）。
                //   ★ 选项**来自清单**（routeChoices + catalogOptions），**绝不硬编码**。
                h('div', {
                    'data-role': 'route-extract-row',
                    style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '0' },
                },
                    // ★ 2026-11-27（按设计稿 :273）：这一组的分组标签是「来源」
                    //   （原来写的是「路由抽取模型」—— 设计稿里没有那一行）。
                    h('span', { style: { ...fieldLabelStyle, flex: 'none' } }, '来源'),
                    h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', minWidth: '0', flexWrap: 'wrap' } },
                        h('select', {
                            'data-role': 'route-extract-source',
                            className: 'gb-focus',
                            value: routeExtractSource,
                            disabled,
                            onChange: (event) => onRouteExtract({ source: event.target.value }),
                            style: controlStyle,
                        },
                            ...ROUTE_EXTRACT_SOURCES.map((source) => h('option', { key: source.id, value: source.id }, source.label))),
                        // 「DSH 已配置模型」→ 下拉（选项来自清单）；「本地模型」→ 手填。
                        routeExtractLocal
                            ? h('input', {
                                'data-role': 'route-extract-provider',
                                className: 'gb-focus',
                                value: routeExtract.provider,
                                disabled,
                                onChange: (event) => onRouteExtract({ provider: event.target.value }),
                                style: controlStyle,
                            })
                            : h('select', {
                                'data-role': 'route-extract-provider',
                                className: 'gb-focus',
                                value: routeExtract.provider,
                                disabled,
                                onChange: (event) => onRouteExtract(pickRouteExtractProvider(event.target.value)),
                                style: controlStyle,
                            },
                                ...routeProviderIds.map((id) => h('option', { key: id, value: id }, id))),
                        routeExtractLocal
                            ? h('input', {
                                'data-role': 'route-extract-model',
                                className: 'gb-focus',
                                value: routeExtract.model,
                                disabled,
                                onChange: (event) => onRouteExtract({ model: event.target.value }),
                                style: controlStyle,
                            })
                            : h('select', {
                                'data-role': 'route-extract-model',
                                className: 'gb-focus',
                                value: routeExtract.model,
                                disabled,
                                // ★ 换模型 → 强度夹回这个模型合法的档（强度是每个模型自己的）。
                                onChange: (event) => onRouteExtract({
                                    model: event.target.value,
                                    reasoningEffort: clampEffort(catalogOptions, routeExtract.provider, event.target.value, routeExtract.reasoningEffort),
                                }),
                                style: controlStyle,
                            },
                                ...routeModelIds.map((id) => h('option', { key: id, value: id }, id))),
                        // ★★ 2026-11-26：思考强度（**第四个下拉**）——
                        //   强度是**这个模型自己**的（清单里每个模型各自带 efforts），
                        //   换个模型强度就不一样 → 选项跟着 provider+model 走（routeChoices 已算好）。
                        //   ★ 该模型没有强度档时只剩「默认」一档（不给无效选项），但下拉**照样在**
                        //   （用户确认过的原型：来源 / 服务商 / 模型 / 思考强度 四个下拉）。
                        //   ★★ 2026-11-26（用户报障「点不了的是默认」）：**不再按「没有档位」整条禁用** ——
                        //     灰框 + 一个字都不解释 = 假控件（用户以为「默认就是不能用」）。
                        //     现在只有「模型还没选全」（①）才灰，其余情况靠**旁边那行说明**讲清楚。
                        h('select', {
                            'data-role': 'route-extract-effort',
                            className: 'gb-focus',
                            value: routeExtractChoices.efforts.includes(routeExtract.reasoningEffort)
                                ? routeExtract.reasoningEffort
                                : '',
                            disabled: effortDisabled,
                            onChange: (event) => onRouteExtract({ reasoningEffort: event.target.value }),
                            style: controlStyle,
                        },
                            h('option', { key: '__default', value: '' }, '默认'),
                            ...routeExtractChoices.efforts.map((effort) => h('option', { key: effort, value: effort }, effort)))),
                    // ★ 2026-11-27（按设计稿 :280）：四个下拉下面补一行**小字**说明
                    //   （设计稿 :280 的 `来源 · 服务商 · 模型 · 思考强度`）。
                    h('div', {
                        'data-role': 'route-extract-hint',
                        style: {
                            fontSize: '11px',
                            lineHeight: '16px',
                            color: 'var(--dsw-alias-label-tertiary)',
                        },
                    }, '来源 · 服务商 · 模型 · 思考强度'),
                    // ★★ task-176：选了「自定义服务商」⇒ 说清还差什么（不然用户填完才发现调不通）。
                    routeExtractLocal
                        ? h('div', {
                            'data-role': 'route-extract-local-hint',
                            style: {
                                fontSize: '11px',
                                lineHeight: '16px',
                                color: 'var(--dsw-alias-label-tertiary)',
                            },
                        }, '还需要宿主里有这个服务商的凭据，否则调用会失败')
                        : null,
                    // ★★★ 2026-11-26：下拉**为什么不能点**（或**为什么只有「默认」**）→ **写出来**。
                    //   灰框不解释 = 假控件（用户原话：「那个是点不了的，是默认」—— 他以为坏了）。
                    //   三种情况各有一句人话（推导见上面 effortNote）：
                    //     ① 没选模型 →「先选服务商和模型」；
                    //     ② 模型没档位 →「这个模型不支持设置思考强度」；
                    //     ③ 清单里没这个组合 → 同 ②（真相：清单还没拉到 / 清单源缺 efforts）；
                    //     清单还在读 →「正在读取模型清单…」。
                    //   ★ 这行**紧挨着**下拉那一行（下面就是那段「抽取模型：…」长说明）。
                    effortNote === ''
                        ? null
                        : // ★★ 2026-11-25（task-25 第 4 条）：说明**逐字**换成用户给的那句
                    //   （「模型要求」依据 README「模型选型」一节的实测结论，不另编）。
                    //   ★★ 2026-11-26（拆卡）：这段说明**一个字都不许删或压缩**
                    //   （用户原话：「模型部分的文字说明你不要漏了，都是重要信息」）——
                    //   整段**原样搬**到这张新卡里。
                    h('div', { style: noteStyle },
                        '抽取模型：把用户这一轮的话归到某条验收条上（自动目标卡），并判断「这句话是不是在回答某条挂起的问题」「这条发言算不算没达到预期」「这一轮是不是空转」；承诺与尾巴的自动记账是纯代码，不走这个模型。它默认为主模型，建议配置为小模型以节省成本，比如硅基流动免费模型 siliconflow / Qwen3-8B 等，模型要求：能稳定输出规定 JSON、响应快、优先非推理模型（推理模型也能用，但要把思考强度关掉，否则慢一个数量级）。')),
                // ★ 保存：这张卡改的值也走**同一个**「写二审配置」接口
                //   （routeExtract 与二审那组在同一个配置文件里，服务端对没传的字段沿用现值）。
                //   没有它 → 用户在这张卡里改了模型却找不到地方保存（那就等于没改）。
                h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', minWidth: '0' } },
                    h('button', {
                        'data-role': 'route-extract-save',
                        type: 'button',
                        className: 'gb-focus',
                        disabled: !available,
                        onClick: onSave,
                        style: saveButtonStyle,
                    }, '保存'),
                    // ★★ task-181：这张卡与二审那张卡**共用同一份保存提示状态** ⇒ 颜色口径保持一致
                    //   （成功 ⇒ 宿主成功色，失败 ⇒ 宿主警告色；判法在渲染这一行，不塞进 noteStyle）。
                    saveText !== ''
                        ? h('span', {
                            style: {
                                ...noteStyle,
                                color: String(saveText).startsWith('已保存')
                                    ? 'var(--dsw-alias-state-success-primary)'
                                    : (String(saveText).startsWith('保存失败')
                                        ? 'var(--dsw-alias-state-warn-primary)'
                                        : noteStyle.color),
                            },
                        }, saveText)
                        : null));
        }

        return RouteExtractCard;
    }

    /**
     * 「强制打断」的三个检测器（**展示用清单**：顺序 / 标签 / 说明 / 下拉范围 / 默认次数）。
     *
     * ★ `max` = **默认次数**（与服务端 `interrupt.<kind>.max` 同一个意思：几次算命中）；
     *   `min` / `limit` = **下拉可选范围**（设计稿 :311 / :315 / :319：3~10 / 1~6 / 3~10）。
     *   `desc` = 那一行下面的小字说明（设计稿 :310 / :314 / :318）。
     *
     * ★ 口径与 src/stuck.js 的 `INTERRUPT_KINDS` **完全一致**（同一把尺子：
     *   工具连续失败 → 循环检测 → 文本重复；默认 6 / 3 / 6 —— 2026-11-26 用户拍板「A：三检测器全开」）。
     *
     * ★ 为什么这里**再写一份**而不是直接 import：
     *   客户端产物是**普通脚本**（宿主用 `window.__ModuleLoader__.load(...)` 加载），
     *   **不能带 import / export**（本文件末尾的构建段会直接拒绝带模块语法的源码）。
     *   服务端那一份（src/state-route.js）是**直接 import src/stuck.js 的真清单** ——
     *   两边靠这份注释对齐；以后加第四种检测器，两处各改一行即可。
     *
     * ★ 行是**遍历**这张清单生成的（不手写三段）：加一种检测器只改这张表。
     */
    /**
     * 空转哨兵「节奏档位」的选项（设置页那个下拉框）。
     *
     * ★ 文案由用户 2026-12-06 逐字定稿；**服务端那一份在 src/idle-guard.js 的 IDLE_RHYTHM_PROFILES**
     *   —— 那才是唯一出处（哨兵就是按那张表跑的）。
     * ★ 为什么这里再写一份（跟 STUCK_INTERRUPT_KINDS 同一个套路）：
     *   客户端产物是**普通脚本**（宿主用 `window.__ModuleLoader__.load(...)` 加载），
     *   **不能带 import / export**（本文件末尾的构建段会直接拒绝带模块语法的源码）。
     *   两边靠这份注释对齐；**test/lane-settings-cards.test.mjs 有一条断言**
     *   钉住「客户端这份与服务端那份逐字相同」（漂了就红）。
     *
     * ★ stops = 这一档**拦不拦**：界面靠它让徽章/小字说实话（「会停」↔「只提醒，不停下」）。
     */
    const IDLE_RHYTHM_OPTIONS = Object.freeze([
        // ★★ 2026-12-15 用户拍板：第一个档位改成「第3轮提示，第4轮拦截」
        //   （服务端那一份在 src/idle-guard.js 的 IDLE_RHYTHM_PROFILES —— 那是唯一出处；
        //   两份必须**逐字相同**，test/lane-settings-cards.test.mjs 有一条断言钉着）。
        Object.freeze({ id: 'r3-hint1-stop4', label: '第3轮提示，第4轮拦截', stops: true }),
        Object.freeze({ id: 'r3-hint2-stop5', label: '第3/4轮提示，第5轮拦截', stops: true }),
        Object.freeze({ id: 'r4-hint2-stop6', label: '第4/5轮提示，第6轮拦截', stops: true }),
        Object.freeze({ id: 'r3-hint-every-no-stop', label: '第3轮起每轮提示，不拦截', stops: false }),
    ]);

    /** 默认档（用户拍板的那一档）：第3/4轮提示，第5轮拦截。 */
    const IDLE_DEFAULT_RHYTHM_ID = 'r3-hint2-stop5';

    const STUCK_INTERRUPT_KINDS = Object.freeze([
        Object.freeze({
            kind: 'toolFail',
            label: '工具连续失败',
            desc: '同一个工具原地报错，连续出现这么多次',
            min: 3,
            limit: 10,
            max: 6,
        }),
        Object.freeze({
            kind: 'loop',
            label: '循环检测',
            desc: '「调用 + 结果」连续没新东西，或来回摆动（A→B→A→B）',
            min: 1,
            limit: 6,
            max: 3,
        }),
        Object.freeze({
            kind: 'textRepeat',
            // ★★ t37：名字里带上「（检测）」—— 这一行是**检测**（几次算重复），
            //   「要不要提醒」是设置页「插话开关」那张卡里的**提醒开关**（另一个键）。
            //   两件事都叫「文本重复」⇒ 用户以为关了这行的勾选框就少一句提醒 ⇒ 那是同键两义，必须写清。
            label: '文本重复（检测）',
            desc: '输出按固定周期／固定块重复，或换说法反复搜同一件事（这里是检测：几次算重复；要不要提醒，看设置页「插话开关」那张卡）',
            // ★★★ 2026-11-28（用户拍板）：文本重复的次数下拉改成 **5 个固定档位**
            //   —— 15 / 30 / 50 / 75 / 100（用户原话「文本重复下拉框改成用15/30/50/75/100这4个」，
            //   说「4 个」却列了 5 个值，**按列出的 5 个做**）。
            //   ★ 为什么不跟设计稿（.work/settings-redesign-full.html:319 写的是 3~10）：
            //     设计稿那版是「连续区间」，但服务端真实跑的是 30（MAX_TEXT_REPEAT_THRESHOLD），
            //     界面按 3~10 夹取 → 显示的是一个「夹取后卡住的旧值」，
            //     真实生效值既显示不出、也选不成。**别再照设计稿改回 3~10。**
            //   ★ `options`（离散档位）与 `min/limit`（连续区间）是两套表达：
            //     有 `options` 时下拉/夹取一律用它；没有的检测器仍走旧的 min..limit
            //     （工具连续失败 3~10 / 循环检测 1~6 —— **不许动**）。
            options: [15, 30, 50, 75, 100],
            // ★ 默认值必须是 options 里的一档（服务端 DEFAULT_STUCK_CONFIG.interrupt.textRepeat.max 同为 30）。
            max: 30,
        }),
    ]);

    /**
     * 某个检测器的「可选次数」列表（字符串形式）。
     *
     * ★ 两套表达（2026-11-28 引入 `options` 之后）：
     *   · 有 `options`（离散档位，如文本重复 15/30/50/75/100）→ **直接用它**；
     *   · 没有 `options`（工具连续失败 / 循环检测）→ 走旧的连续区间 `min..limit`。
     *
     * ★ 为什么不把另外两个也改成 options：用户只指定了「文本重复」这一档
     *   （禁令：toolFail / loop 的范围与默认值不许动）。
     *
     * @param {{ min?: number, limit?: number, options?: number[] }} one STUCK_INTERRUPT_KINDS 里的一项。
     * @returns {string[]} 可选次数（字符串，便于直接塞进 <option value>）。
     */
    function stuckInterruptOptionValues(one) {
        if (Array.isArray(one?.options) && one.options.length > 0) {
            return one.options.map((value) => String(value));
        }
        const min = Number(one?.min);
        const limit = Number(one?.limit);
        if (!Number.isFinite(min) || !Number.isFinite(limit) || limit < min) return [];
        return Array.from({ length: limit - min + 1 }, (_, index) => String(min + index));
    }

    /**
     * 这个次数对这个检测器**合不合法**（在可选集合内）。
     *
     * ★ 夹取用（同步回填 / 保存落盘都走它）：合法 → 用它；不合法 → 回落默认值。
     *   这正是 2026-11-28 那个 bug 的形状 —— 真实值 30 落在旧区间 3~10 之外，
     *   被当成「非法」悄悄夹掉，界面显示的于是个不相干的旧值。
     *
     * @param {{ min?: number, limit?: number, options?: number[] }} one STUCK_INTERRUPT_KINDS 里的一项。
     * @param {unknown} value 待判的次数（数字或数字字符串）。
     * @returns {boolean} 合法返回 true。
     */
    function stuckInterruptAcceptsMax(one, value) {
        const numeric = Number(value);
        if (!Number.isInteger(numeric)) return false;
        return stuckInterruptOptionValues(one).includes(String(numeric));
    }

    /**
     * 「轮次控制」配置卡（设置页三张卡里的第三张）。
     *
     * ★ 2026-11-07 用户报障：「10的配置页没有做好啊，我在目标最终里面没有看到啊」。
     *   根因：`stuck` 只在插件的 Config schema 里声明过（宿主设置页能渲染），
     *   **本插件自己的面板里一行 UI 都没有** —— 用户在插件里改不到这两个参数。
     *
     * ★★ 2026-11-27（按设计稿收敛 · A 方案纵向堆叠）：本卡现在是**两个 zone** ——
     *   zone 1「软提示」= 只加一句提醒（**不拦**任何动作）；
     *   zone 2「强制打断」= 命中后这一轮直接停下（**会停**）——
     *     三个检测器（工具连续失败 / 循环检测 / 文本重复），
     *     行是**遍历** STUCK_INTERRUPT_KINDS 生成的（加一种只改那张表）。
     *   ★ 原来那张**独立的**「强制打断」卡与「安全闸」卡**整张删掉**了（设计稿里没有）。
     *
     * ★ 为什么做成**独立组件**：主面板的钩子是**按顺序**被单测里的假 React 喂状态的
     *   （多挂一个就全错位）。自己的钩子挂自己身上，主面板一个都不多挂。
     *
     * @param {any} React 宿主模块表提供的 React。
     * @returns {any} 卡片组件。
     */
    function createStuckCardSection(React) {
        const h = React.createElement;
        // ★ 只用 useState / useEffect：假 React 有这两个（没有 useRef）。
        const { useEffect, useState } = React;

        /**
         * 「强制打断」里**一行**的统一渲染（勾选框 + 名称 + 一行说明 + 右侧下拉框）。
         *
         * ★ 三个检测器（工具连续失败 / 循环检测 / 文本重复）与「空转拦截」**共用这一套**：
         *   各写各的 ⇒ 格式必然走样（用户 2026-12-06 原话：「怎么格式跟别的完全不一样啊，要一样才行」）。
         * ★ 行里**没有**边框卡片、没有徽章、没有多余的标题行 —— 与那三项逐字一致。
         *
         * @param {{key: string, rowRole: string, label: string, desc: string,
         *          checkbox?: any, select: any, dimmed?: boolean}} spec 这一行的零件。
         * @returns {any} React 元素。
         */
        function renderInterruptRow(spec) {
            return h('div', {
                key: spec.key,
                'data-role': spec.rowRole,
                style: {
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    flexWrap: 'wrap',
                    opacity: spec.dimmed === true ? '0.5' : '1',
                },
            },
                h('label', {
                    style: {
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: '6px',
                        flex: '1 1 240px',
                        minWidth: '0',
                        cursor: 'pointer',
                    },
                },
                    // ★ 勾选框（**只给有真开关的行** —— 不许画点了没用的假勾选框）。
                    spec.checkbox ?? null,
                    h('span', {
                        style: {
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '2px',
                            minWidth: '0',
                        },
                    },
                        h('span', {
                            style: {
                                fontSize: '13px',
                                fontWeight: '500',
                                lineHeight: '20px',
                                color: 'var(--dsw-alias-label-primary)',
                            },
                        }, spec.label),
                        h('span', {
                            style: {
                                fontSize: '11px',
                                lineHeight: '16px',
                                color: 'var(--dsw-alias-label-tertiary)',
                            },
                        }, spec.desc))),
                spec.select);
        }

        /**
         * @param {{stuck?: {threshold?: number, action?: string}}} props 当前配置（服务端给的）。
         * @returns {any} React 元素。
         */
        function StuckCard(props) {
            const current = props?.stuck && typeof props.stuck === 'object' ? props.stuck : null;
            // ★ 2026-11-07 用户拍板：跨轮默认 **3**（原来 2 太敏感 —— 子代理内部跑 2 个 turn 很常见）。
            //
            // ★★ 2026-11-26（设置页重设计 · A 方案）：设置页从「一坨卡片」改成**三张独立功能卡**。
            //   本卡（轮次控制）管**跨轮**那一档（enabled / threshold / action）；
            //   ★ 2026-11-27（按设计稿）：「强制打断」那一档**收进本卡的第二个 zone**
            //     （三个检测器），不再是一张独立的卡。
            //
            // ★ 本卡的开关用**自己的 state 键**（turnEnabled）：设置页三张卡各用各的键，互不共用
            //   （这也是「三张卡互相独立」在源码级的凭据，见 test/lane-settings-cards.test.mjs）。
            const [turnEnabled, setTurnEnabled] = useState(true);
            // ★ 2026-11-27（按设计稿 B2）：原来这里还有 turnThreshold / turnAction 两个 state
            //   —— 它们服务的「连续几轮算拦截」「拦截后做什么」两个控件已按设计稿删除，
            //   而后端对 threshold / action 零引用（那两个机制已废弃）。留下 state 只会让
            //   后来人以为这功能还在，所以连声明一并清掉。
            const [turnSaveText, setTurnSaveText] = useState('');
            // ★★ 2026-11-26：轮次控制 · 软提示的阈值（**只提醒，不拦**）。
            //   ★ 挂在**本卡自己**身上（不占主面板的钩子位 —— 那些是按顺序被单测喂状态的）。
            const [shortfallThreshold, setShortfallThreshold] = useState('3');
            // ★★ 2026-11-27（按设计稿收敛）：本卡现在有**两个 zone** ——
            //   zone 1「软提示」（上面那行，只提醒不拦）
            //   zone 2「强制打断」（**会停**：命中后这一轮直接停下）
            //   强制打断的三个检测器（工具连续失败 / 循环检测 / 文本重复）各管各的
            //   「开不开 + 几次算命中」，行是**遍历** STUCK_INTERRUPT_KINDS 生成的。
            //   ★ zone 总开关（interruptEnabled）是**这一块的开关**：
            //   关掉时三个检测器一律按「关」落盘（服务端只有 per-kind 的 enabled，
            //   没有 zone 级开关 —— 这一层由本卡兜住）。
            const [interruptEnabled, setInterruptEnabled] = useState(true);
            const [interruptKinds, setInterruptKinds] = useState(
                STUCK_INTERRUPT_KINDS.reduce((acc, one) => {
                    acc[one.kind] = { enabled: true, max: String(one.max) };
                    return acc;
                }, {}),
            );
            // ★ 空转哨兵的「节奏档位」（设置页那个下拉框）。
            //   默认 = 用户拍板的那一档（第3/4轮提示，第5轮拦截）。
            const [idleRhythm, setIdleRhythm] = useState(IDLE_DEFAULT_RHYTHM_ID);
            // ★ 空转拦截「自己的开关」（设置页那一行的勾选框）。
            //   **默认勾上** = 现在的行为，一个字没变（只有用户本人能关）。
            const [idleEnabled, setIdleOn] = useState(true);
            // ★ 读回当前生效的档位（服务端那份文件）。
            //   ★ 读不到 ⇒ **保持默认档**（fail-open：面板照样能用，不挡用户）。
            useEffect(() => {
                let cancelled = false;
                (async () => {
                    try {
                        const response = await fetch(IDLE_RHYTHM_ROUTE_PATH, { method: 'GET' });
                        if (!response || response.ok !== true) return;
                        const payload = await response.json();
                        if (cancelled) return;
                        // ★ 空转拦截「自己的开关」：服务端回的那个才是**真正生效**的值（默认开）。
                        if (typeof payload?.enabled === 'boolean') setIdleOn(payload.enabled);
                        const id = typeof payload?.rhythm === 'string' ? payload.rhythm : '';
                        if (id === '') return;
                        if (IDLE_RHYTHM_OPTIONS.some((one) => one.id === id)) setIdleRhythm(id);
                    } catch {
         // degrade: ★ 读不到 ⇒ 保持默认档（不抛、不挡界面）。
                        // ★ 读不到 ⇒ 保持默认档（不抛、不挡界面）。
                    }
                })();
                return () => { cancelled = true; };
            }, []);

            useEffect(() => {
                if (!current) return;
                setTurnEnabled(current.enabled !== false);
                // ★ 2026-11-27（B2）：原来这里还回填 threshold / action 两个 state，
                //   它们对应的控件已删、后端也不再消费，故一并去掉（连同下面依赖数组两项）。
                // ★★ 2026-11-26：软提示阈值（服务端给的就是**生效值**；读不到 → 保持默认 3）。
                //   ★ 2026-11-27：范围收到 **1~5**（设计稿 :301 的下拉就是 1~5）。
                const shortfallRaw = Number(current.shortfallThreshold);
                if (Number.isInteger(shortfallRaw) && shortfallRaw >= 1 && shortfallRaw <= 5) {
                    setShortfallThreshold(String(shortfallRaw));
                }
                // ★★ 2026-11-27：强制打断的三个检测器（服务端给的就是**生效值**）。
                //   读法与写回完全对称：`{interrupt:{toolFail:{enabled,max}, ...}}`。
                const rawInterrupt = current.interrupt && typeof current.interrupt === 'object'
                    ? current.interrupt
                    : null;
                if (rawInterrupt !== null) {
                    // zone 总开关：**有任意一个检测器开着**就算这一块开着
                    //   （服务端只有 per-kind 的 enabled，没有 zone 级开关 —— 这层由本卡兜住）。
                    let anyEnabled = false;
                    for (const one of STUCK_INTERRUPT_KINDS) {
                        const raw = rawInterrupt[one.kind];
                        if (raw && typeof raw === 'object' && raw.enabled !== false) anyEnabled = true;
                    }
                    setInterruptEnabled(anyEnabled);
                    setInterruptKinds((prev) => {
                        const next = { ...prev };
                        let changed = false;
                        for (const one of STUCK_INTERRUPT_KINDS) {
                            const raw = rawInterrupt[one.kind];
                            if (!raw || typeof raw !== 'object') continue;
                            const entry = { ...(next[one.kind] ?? {}) };
                            if (typeof raw.enabled === 'boolean' && entry.enabled !== raw.enabled) {
                                entry.enabled = raw.enabled;
                                changed = true;
                            }
                            const max = Number(raw.max);
                            // ★ 合法判定走 stuckInterruptAcceptsMax：有 options（离散档位）按 options，
                            //   没有的仍按旧的 min..limit 区间（toolFail / loop 行为不变）。
                            if (stuckInterruptAcceptsMax(one, max)
                                && entry.max !== String(max)) {
                                entry.max = String(max);
                                changed = true;
                            }
                            next[one.kind] = entry;
                        }
                        return changed ? next : prev;
                    });
                }
            }, [
                current?.enabled,
                current?.shortfallThreshold,
                current?.interrupt,
            ]);

            // ★★ 2026-11-26（设置页三张卡）：本卡**只写自己那几个字段**
            //   （enabled / threshold / action / shortfall）—— 服务端对没传的字段是「沿用现值」，
            //   所以改这张卡**不会动到**别的卡的字段（各卡互不影响）。
            const save = async () => {
                // ★ 2026-11-27（B2）：原来这里先校验 turnThreshold（1~10），
                //   那个下拉已按设计稿删除、值恒为默认，校验永远走不到，故去掉。
                // ★★ 2026-11-26：软提示阈值（**只提醒，不拦**）—— 要是 1~5 的整数（设计稿 :301）。
                const shortfallValue = Number(shortfallThreshold);
                if (!Number.isInteger(shortfallValue) || shortfallValue < 1 || shortfallValue > 5) {
                    setTurnSaveText('软提示的次数要选 1~5 之间');
                    return;
                }
                // ★★ 2026-11-27：强制打断的三个检测器 → 一并写进 `interrupt`
                //   （服务端 updateStuckConfig / readStuckOverride / writeStuckOverride 三层都认它）。
                //   ★ zone 总开关关掉时，三个检测器一律按「关」落盘（服务端没有 zone 级开关）。
                const interruptPayload = {};
                for (const one of STUCK_INTERRUPT_KINDS) {
                    const entry = interruptKinds[one.kind] ?? {};
                    const max = Number(entry.max);
                    interruptPayload[one.kind] = {
                        enabled: interruptEnabled && entry.enabled !== false,
                        // ★ 合法判定走 stuckInterruptAcceptsMax（有 options 判 options，没有的按 min..limit）。
                        max: stuckInterruptAcceptsMax(one, max) ? max : one.max,
                    };
                }
                setTurnSaveText('保存中…');
                try {
                    const response = await fetch(STUCK_CONFIG_ROUTE_PATH, {
                        method: 'POST',
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({
                            enabled: turnEnabled,
                            // ★ 2026-11-27（B2）：threshold / action 两个字段不再提交 ——
                            //   它们对应的控件已按设计稿删除，服务端也不消费这两个值。
                            // ★ 软提示阈值 → 存进 `shortfall.threshold`（与服务端配置 schema 同一形状）。
                            shortfall: { threshold: shortfallValue },
                            // ★ 强制打断的三个检测器（形状与服务端配置 schema 一致）。
                            interrupt: interruptPayload,
                            // ★ 空转哨兵的节奏档位（服务端写进空转哨兵自己的文件 ⇒ 哨兵下一轮就用新的）。
                            idleRhythm,
                            // ★ 空转拦截「自己的开关」：**总闸 AND 自己**（两层都要开才生效）。
                            //   总闸（强制打断）关掉 ⇒ 这一项也不生效（与另外三项同一口径）。
                            idleEnabled: interruptEnabled && idleEnabled,
                        }),
                    });
                    if (!response || response.ok !== true) {
                        setTurnSaveText('保存失败（服务端拒绝了，多半是值不合法）');
                        return;
                    }
                    // ★ 回读服务端确认的档位（拿它更新界面 ⇒ 显示的就是**真的生效**的那一档）。
                    try {
                        const payload = await response.json();
                        const saved = typeof payload?.idleRhythm === 'string' ? payload.idleRhythm : '';
                        if (saved !== '' && IDLE_RHYTHM_OPTIONS.some((one) => one.id === saved)) {
                            setIdleRhythm(saved);
                        }
                    } catch {
         // degrade: ★ 回读失败不影响「已经保存成功」这件事（文件已经写进去了）。
                        // ★ 回读失败不影响「已经保存成功」这件事（文件已经写进去了）。
                    }
                    setTurnSaveText('已保存，下一轮就按新参数判断');
                } catch (error) {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    setTurnSaveText(`保存失败：${String(error?.message ?? error).slice(0, 80)}`);
                }
            };

            const labelStyle = {
                fontSize: '12px',
                lineHeight: '18px',
                color: 'var(--dsw-alias-label-secondary)',
            };
            const inputStyle = {
                boxSizing: 'border-box',
                padding: '6px 10px',
                borderRadius: '8px',
                border: '1px solid var(--dsw-alias-border-l2)',
                background: 'var(--dsw-alias-bg-layer-1)',
                color: 'var(--dsw-alias-label-primary)',
                fontSize: '13px',
                lineHeight: '18px',
            };
            // ★ 2026-11-26：这张卡上的**三个下拉等宽**（用户确认过的细节）——
            //   「连续几轮算拦截」/「软提示阈值」/「拦截后做什么」共用同一个固定宽度。
            //   ★ **不许用定位写法**（本仓硬约束：排版只靠 flex，不靠定位）。
            const selectWidth = '160px';

            return h('div', {
                'data-role': 'stuck-card',
                style: {
                    boxSizing: 'border-box',
                    border: '1px solid var(--dsw-alias-border-l2)',
                    borderRadius: '10px',
                    background: 'var(--dsw-alias-bg-module-platform)',
                    padding: '14px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                    minWidth: '0',
                },
            },
                // ★ 2026-11-07 用户要求：「这两个功能的开关要位置保持一致，都放在功能名字的右侧」
                //   +「是否开启的这个状态就没必要留了，因为我看开关就知道了」。
                //   → 标题与开关同一行（开关靠右），**不再显示「开启/关闭」字样**（勾选框本身看得懂）。
                // ★★ 2026-11-26（设置页三张卡 · A 方案）：开关就放在卡片标题右侧，
                //   「启用」两个字去掉（原型已确认的细节①）。
                h('div', {
                    style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: '0' },
                },
                    h('h2', {
                        style: {
                            margin: '0',
                            fontSize: '14px',
                            fontWeight: '600',
                            lineHeight: '20px',
                            color: 'var(--dsw-alias-label-primary)',
                        },
                    }, '轮次控制'),
                    h('label', {
                        style: {
                            marginLeft: 'auto',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '6px',
                            cursor: 'pointer',
                            fontSize: '12px',
                            color: 'var(--dsw-alias-label-secondary)',
                            userSelect: 'none',
                        },
                    },
                        h('input', {
                            id: 'gb-stuck-enabled',
                            'data-role': 'stuck-enabled',
                            type: 'checkbox',
                            checked: turnEnabled,
                            onChange: (event) => setTurnEnabled(event?.target?.checked === true),
                        }))),
                // ★★ task-176：空转拦截**被关掉**时，在卡片顶部挂一句（别让用户以为它还在跑）。
                //   ★ 判据 = 这一项**自己**的开关（`idleEnabled`），不是那个总闸。
                idleEnabled
                    ? null
                    : h('div', {
                        'data-role': 'stuck-idle-disabled-note',
                        style: {
                            fontSize: '12px',
                            lineHeight: '18px',
                            color: 'var(--dsw-alias-state-warn-primary)',
                        },
                    }, '空转拦截当前是关的'),
                h('div', { style: labelStyle },
                    '同一个问题反复没进展就触发「拦截」。'),
                // ── zone 1 · 软提示（**只提醒，不拦**）──────────────────────────────
                //   ★ 2026-11-27（按设计稿 :296-303）：分区标题**自己一行**
                //     （「软提示」+「不拦」），下面一行副标题，再下面才是数据行 + 说明。
                //   ★ 与上面的「拦截」是**两件事**（交接文档：「轮次控制跟强制打断是 2 个功能」）：
                //     拦截 = 真的停下来；软提示 = 只提醒一句，**不拦**。
                h('div', {
                    'data-role': 'stuck-shortfall-zone-title',
                    style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: '0' },
                },
                    h('span', {
                        style: { ...labelStyle, fontWeight: '600', color: 'var(--dsw-alias-label-primary)' },
                    }, '软提示'),
                    // ★ 明确标「不拦」—— 用户一眼能分清「提醒」与「拦截」。
                    h('span', {
                        'data-role': 'stuck-shortfall-badge',
                        style: {
                            fontSize: '11px',
                            lineHeight: '16px',
                            padding: '1px 6px',
                            borderRadius: '999px',
                            border: '1px solid var(--dsw-alias-border-l2)',
                            background: 'var(--dsw-alias-bg-layer-1)',
                            color: 'var(--dsw-alias-label-tertiary)',
                        },
                    }, '不拦')),
                h('div', {
                    'data-role': 'stuck-shortfall-subtitle',
                    style: { ...labelStyle },
                }, '只加一句提醒，不阻止任何动作'),
                h('div', {
                    'data-role': 'stuck-shortfall-row',
                    style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
                },
                    h('div', {
                        style: {
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '2px',
                            flex: '1 1 auto',
                            minWidth: '0',
                        },
                    },
                        h('label', { style: labelStyle, for: 'gb-stuck-shortfall-threshold' }, '用户驳回几次后提醒'),
                        h('span', {
                            'data-role': 'stuck-shortfall-hint',
                            style: {
                                fontSize: '12px',
                                lineHeight: '18px',
                                color: 'var(--dsw-alias-label-tertiary)',
                            },
                        }, '由抽取模型判断，不靠关键词')),
                    h('select', {
                        id: 'gb-stuck-shortfall-threshold',
                        'data-role': 'stuck-shortfall-threshold',
                        value: shortfallThreshold,
                        onChange: (event) => setShortfallThreshold(String(event?.target?.value ?? '')),
                        style: { ...inputStyle, width: selectWidth },
                    },
                        ...Array.from({ length: 5 }, (_, index) => String(index + 1)).map((value) =>
                            h('option', { key: value, value }, `${value} 次`)))),
                h('div', {
                    'data-role': 'stuck-shortfall-note',
                    style: {
                        fontSize: '11px',
                        lineHeight: '16px',
                        color: 'var(--dsw-alias-label-tertiary)',
                    },
                }, '只是提示，不拦任何动作。每次用户发话，先用「抽取模型」判断这条是不是在表达不满／驳回——比关键词准（「还是老样子」这种没关键词的也认得出），代价是每次多一次小模型调用。达到次数后只在对话里加一句提醒。'),
                // ★ 2026-11-27（按设计稿 B2）：原来这里还有「连续几轮算拦截」下拉和
                //   「拦截后做什么」三选一 —— 那两个机制已废弃（后端对 threshold/action
                //   零引用），连同标签、外壳 div 一并删净，不留悬空小标题。
                // ★ 2026-11-07 用户原话：「这个有点太长了，看能不能把细节显示在下方，
                //   就是3个选项的直接都解释下，也就是框内就写调研后执行」。
                //   → 下拉里只留短标签，三个选项的细节统一列在下面。
                // ── zone 2 · 强制打断（**会停**：命中后这一轮直接停下）────────────────
                //   ★ 2026-11-27（按设计稿 :307-320）：这一块**原来是一张独立的卡**
                //     （已删），现在收进「轮次控制」卡里当第二个 zone。
                //   ★ 三个检测器（工具连续失败 / 循环检测 / 文本重复）的行是**遍历**
                //     STUCK_INTERRUPT_KINDS 生成的 —— 以后加第四种检测器只改那张表。
                //     三个检测器的标识分别是：
                //       stuck-interrupt-toolFail-enabled / -max
                //       stuck-interrupt-loop-enabled / -max
                //       stuck-interrupt-textRepeat-enabled / -max
                h('div', {
                    'data-role': 'stuck-interrupt-zone-title',
                    style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: '0' },
                },
                    h('span', {
                        style: { ...labelStyle, fontWeight: '600', color: 'var(--dsw-alias-label-primary)' },
                    }, '强制打断'),
                    // ★ 明确标「会停」—— 用户一眼能分清「只提醒」与「真的停下」。
                    h('span', {
                        'data-role': 'stuck-interrupt-badge',
                        style: {
                            fontSize: '11px',
                            lineHeight: '16px',
                            padding: '1px 6px',
                            borderRadius: '999px',
                            border: '1px solid var(--dsw-alias-border-l2)',
                            background: 'var(--dsw-alias-bg-layer-1)',
                            color: 'var(--dsw-alias-label-tertiary)',
                        },
                    }, '会停'),
                    h('label', {
                        style: {
                            marginLeft: 'auto',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '6px',
                            cursor: 'pointer',
                            fontSize: '12px',
                            color: 'var(--dsw-alias-label-secondary)',
                            userSelect: 'none',
                        },
                    },
                        h('input', {
                            id: 'gb-stuck-interrupt-enabled',
                            'data-role': 'stuck-interrupt-enabled',
                            type: 'checkbox',
                            checked: interruptEnabled,
                            onChange: (event) => setInterruptEnabled(event?.target?.checked === true),
                        }),
                        // ★★ task-176：这个复选框原来**一个字都没有** ⇒ 用户看不出它管什么。
                        //   补一行小字（总闸关掉 ⇒ 下面四项全部不生效）。
                        h('span', {
                            'data-role': 'stuck-interrupt-master-hint',
                            style: {
                                fontSize: '11px',
                                lineHeight: '16px',
                                color: 'var(--dsw-alias-label-tertiary)',
                            },
                        }, '总闸：关掉后下面四项全部不生效'))),
                h('div', {
                    'data-role': 'stuck-interrupt-subtitle',
                    style: { ...labelStyle },
                }, '命中后这一轮直接停下，不是提醒'),
                // ★★★ 2026-12-06（用户验收不通过 ⇒ 这一项改成与另外三项**完全一样**的行）：
                //   原来它是**带边框的卡片**（自己的标题 + 「会停」徽章 + 自己的小字 + 单独一行的标签），
                //   与同组另外三项格式完全不一样（用户原话：「怎么格式跟别的完全不一样啊，要一样才行」）。
                //   现在它就是**第四行**（见下面 renderInterruptRow）：勾选框 + 名称「空转拦截」
                //   + **一行**说明 + 右侧下拉框，同组、受同一个总闸控制。
                //   ★ 档位选项与默认档**一个字都没动**（2026-12-06 用户拍板的那一档）。
                // ── 三个检测器（勾选框 + 次数下拉）──────────────────────────────────
                ...STUCK_INTERRUPT_KINDS.map((one) => {
                    const entry = interruptKinds[one.kind] ?? {};
                    const kindEnabled = entry.enabled !== false;
                    return renderInterruptRow({
                        key: one.kind,
                        rowRole: `stuck-interrupt-${one.kind}-row`,
                        label: one.label,
                        desc: one.desc,
                        dimmed: !interruptEnabled,
                        checkbox: h('input', {
                            'data-role': `stuck-interrupt-${one.kind}-enabled`,
                            type: 'checkbox',
                            checked: kindEnabled,
                            disabled: !interruptEnabled,
                            onChange: (event) => setInterruptKinds((prev) => ({
                                ...prev,
                                [one.kind]: {
                                    ...(prev[one.kind] ?? {}),
                                    enabled: event?.target?.checked === true,
                                },
                            })),
                        }),
                        select: h('select', {
                            'data-role': `stuck-interrupt-${one.kind}-max`,
                            value: String(entry.max ?? one.max),
                            // ★ 没勾选时次数下拉置灰（与总开关关掉时其它行变淡同一套路）。
                            disabled: !interruptEnabled || !kindEnabled,
                            onChange: (event) => setInterruptKinds((prev) => ({
                                ...prev,
                                [one.kind]: {
                                    ...(prev[one.kind] ?? {}),
                                    max: String(event?.target?.value ?? ''),
                                },
                            })),
                            style: { ...inputStyle, width: '110px' },
                        },
                            // ★ 下拉的档位来源：有 options（离散档位）直接用它，
                            //   没有的仍按旧的 min..limit 连续生成（toolFail / loop 不变）。
                            ...stuckInterruptOptionValues(one)
                                .map((value) => h('option', { key: value, value }, `${value} 次`))),
                        });
                }),
                // ── 空转拦截（**第四行**：与上面三项同一套行结构、同一组、受同一个总闸控制）──
                //   ★ 名称：用户 2026-12-06 拍板「叫空转拦截吧」（设置页里**只**改这一项的显示名）。
                //   ★ 勾选框绑的是**真开关**（哨兵自己那份配置里的 enabled ⇒ 下一轮真读到）。
                renderInterruptRow({
                    key: 'idle',
                    rowRole: 'stuck-interrupt-idle-row',
                    label: '空转拦截',
                    desc: '拦截越早越省 token 但越容易误拦，越晚越少误拦但空转多烧 token，需权衡。第二轮会固定有一个发 ask 卡的提示。',
                    dimmed: !interruptEnabled,
                    checkbox: h('input', {
                        'data-role': 'stuck-interrupt-idle-enabled',
                        type: 'checkbox',
                        checked: idleEnabled,
                        // ★ 总闸关掉时这一行**不能**单独改（与另外三项同一套路）。
                        disabled: !interruptEnabled,
                        onChange: (event) => setIdleOn(event?.target?.checked === true),
                    }),
                    select: h('select', {
                        id: 'gb-stuck-idle-rhythm',
                        'data-role': 'stuck-idle-rhythm',
                        value: idleRhythm,
                        // ★ 没勾选时（或总闸关掉时）下拉置灰 —— 与另外三项同一套路。
                        disabled: !interruptEnabled || !idleEnabled,
                        onChange: (event) => setIdleRhythm(String(event?.target?.value ?? '')),
                        style: { ...inputStyle, width: '220px' },
                    },
                        // ★ 选项文案按轮次写清楚（服务端那份是唯一出处，这里是手写副本）。
                        ...IDLE_RHYTHM_OPTIONS.map((one) =>
                            h('option', { key: one.id, value: one.id }, one.label))),
                    }),
                h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
                    h('button', {
                        type: 'button',
                        className: 'gb-focus',
                        'data-role': 'stuck-save',
                        onClick: save,
                        style: {
                            padding: '6px 16px',
                            borderRadius: '8px',
                            border: '1px solid var(--dsw-alias-border-l2)',
                            background: 'var(--dsw-alias-bg-layer-2)',
                            color: 'var(--dsw-alias-label-primary)',
                            fontSize: '13px',
                            lineHeight: '18px',
                            cursor: 'pointer',
                        },
                    }, '保存'),
                    turnSaveText === '' ? null : h('span', { 'data-role': 'stuck-save-text', style: labelStyle }, turnSaveText)));
        }

        return StuckCard;
    }


    /**
     * 建「首次引导」那张卡（**独立组件**：它自己的钩子自己挂）。
     *
     * ★ 用户拍板（2026-12-07）：「卡片上直接把『在哪儿、怎么走』写清楚就行」
     *   ⇒ 这张卡上**一个按钮**（「我知道了」）＋ **三步有序列表**（步骤里的界面名加粗）。
     * ★ **不做任何跳转**：不打开面板、不打开设置弹层、不高亮任何东西、不发任何事件。
     *   「我知道了」只做两件事：写「已看过」（POST onboarding）＋收起这张卡。
     * ★ **不挡干活**：它只是那一行里的一张**普通卡片**（在文档流里）——
     *   不阻塞输入、不抢焦点（没有 autoFocus）、不拦任何操作（没有全局事件监听）。
     * ★ 判据全部来自**状态路由**的载荷（`payload.onboarding`）——
     *   投影那条路**故意不带**这个键（服务端注释写明了）。
     *
     * @param {any} React 宿主的 React。
     * @returns {Function} 组件。
     */
    function createOnboardingCard(React) {
        const h = React.createElement;
        const { useState } = React;
        const cardStyle = {
            boxSizing: 'border-box',
            border: '1px solid var(--dsw-alias-border-l2)',
            borderRadius: '10px',
            background: 'var(--dsw-alias-bg-module-platform)',
            padding: '12px 14px',
            minWidth: '0',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
        };
        const titleStyle = {
            margin: 0,
            fontSize: '14px',
            fontWeight: '500',
            lineHeight: '20px',
            color: 'var(--dsw-alias-label-primary)',
        };
        const bodyStyle = {
            margin: 0,
            fontSize: '12px',
            lineHeight: '18px',
            color: 'var(--dsw-alias-label-secondary)',
        };
        // ★ 三步用**有序列表**渲染（每步一行，不塞成一整段）。
        const stepsStyle = {
            boxSizing: 'border-box',
            margin: 0,
            paddingLeft: '18px',
            minWidth: '0',
            fontSize: '12px',
            lineHeight: '18px',
            color: 'var(--dsw-alias-label-secondary)',
        };
        const stepStyle = {
            margin: '0 0 4px 0',
            minWidth: '0',
        };
        // ★ 界面名加粗，句子里其余的字不加粗。
        const strongStyle = {
            fontWeight: '600',
        };
        const buttonStyle = {
            padding: '4px 12px',
            borderRadius: '8px',
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-label-primary)',
            fontSize: '12px',
            lineHeight: '18px',
            cursor: 'pointer',
        };

        function OnboardingCard(props) {
            const onboarding = props?.onboarding;
            const [busy, setBusy] = useState(null);
            // ★ 服务端说该弹 **且** 本次运行里还没看过 ⇒ 才渲染。
            if (!shouldShowOnboardingCard(onboarding)) return null;
            /** 写「已看过」；写不进去也不许挡住用户。 */
            const markSeen = () => {
                markOnboardingSeenLocally();
                try {
                    const result = fetch(ONBOARDING_ROUTE_PATH, buildOnboardingSeenRequestInit());
                    if (result && typeof result.catch === 'function') result.catch(() => null);
                } catch {
         // degrade: 取不到 fetch（老宿主 / 无痕模式）⇒ 本地标记已经生效，不再弹。
                    // 取不到 fetch（老宿主 / 无痕模式）⇒ 本地标记已经生效，不再弹。
                }
            };
            // ★ 「我知道了」＝写「已看过」＋收起这张卡。
            //   **不做任何跳转**（用户 2026-12-07 拍板）：不打开面板、不高亮、不发事件。
            const ack = () => {
                markSeen();
                setBusy('ack');
            };
            return h('div', {
                'data-role': 'onboarding-card',
                style: cardStyle,
            },
                h('h2', { style: titleStyle }, ONBOARDING_TITLE),
                h('p', { style: bodyStyle }, ONBOARDING_BODY),
                h('ol', { 'data-role': 'onboarding-steps', style: stepsStyle },
                    ...ONBOARDING_STEPS.map((step, index) => h('li', {
                        key: `onboarding-step-${index}`,
                        'data-role': 'onboarding-step',
                        style: stepStyle,
                    }, ...onboardingStepSegments(step).map((segment) => (segment.bold
                        ? h('strong', { style: strongStyle }, segment.text)
                        : segment.text))))),
                h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', minWidth: '0' } },
                    h('button', {
                        type: 'button',
                        className: 'gb-focus',
                        'data-role': 'onboarding-ack',
                        disabled: busy !== null,
                        onClick: ack,
                        style: buttonStyle,
                    }, ONBOARDING_ACK_LABEL)));
        }

        return OnboardingCard;
    }

    /**
     * 建面板组件（React 由宿主模块表提供，不额外安装）。
     *
     * @param {any} React
     * @returns {(props: any) => any} 面板组件
     */
    /**
     * 「允许改这一版」被服务端拒了 → 一句**人话**（别把 error code 直接甩给用户）。
     *
     * ★ 服务端返回的是机器码（expired / no-pending / not-ready…），用户看到
     *   「点头没存上：expired」只会更困惑 —— 这里翻成他能行动的句子。
     *
     * @param {any} code 服务端给的 error / message。
     * @returns {string} 人话。
     */
    function describeGoalChangeError(code) {
        const raw = safeText(code ?? '');
        if (raw === '' || raw === 'not-ready') return '服务端还没准备好（稍后再点一次）';
        if (raw === 'expired') return '这张待确认的变更已经过期了（超过 10 分钟）—— 让模型再发起一次';
        if (raw === 'no-pending') return '现在没有待确认的目标变更';
        return raw;
    }

    /** ★ 队列里「用户原话」的显示上限（码点数）—— 用户说队列条目是「几百字的作文，看不懂」。 */
    const QUEUE_QUOTE_MAX_CHARS = 50;
    /** 队列里「模型解释」的显示上限（码点数）。 */
    const QUEUE_TEXT_MAX_CHARS = 40;
    /** 队列里「靠近」的显示上限（码点数）。 */
    const QUEUE_NEAR_MAX_CHARS = 24;

    /**
     * ★ 显示层截断：把队列里那一大段话砍到能一眼扫完的长度。
     *
     * **只动显示**：数据层（queue / ledger）一个字都不改。
     * 按**码点**算（不是 UTF-16 单元）→ emoji 不会被砍成半个。
     * 没超长就**原样返回**（不 trim、不加省略号）；超长才截断并在末尾加「…」。
     *
     * @param {any} text 原始文字。
     * @param {number} max 最多留多少个码点（<= 0 / 非数字 / 非有限数都当无效）。
     * @returns {string} 截断后的文字。
     */
    function truncateQueueField(text, max) {
        if (typeof text !== 'string' || text === '') return '';
        if (typeof max !== 'number' || !Number.isFinite(max) || max <= 0) return '';
        const chars = Array.from(text);
        if (chars.length <= max) return text;
        return `${chars.slice(0, max).join('')}…`;
    }

    /**
     * 「目标追踪」面板的**错误边界**（class 组件 —— 函数组件没有接住渲染异常的能力）。
     *
     * ★★★ 为什么必须有（2026-11-26 用户报障：「目标追踪」页**面板主体整块空白**，
     *   但底部 dock 的「已同步·推进中」「4/9 项·19/27 点」还在）：
     *   面板吃的是**宿主给的 JSON**，字段形状不受我们控制；渲染途中任何一处抛错，
     *   React 会把**整棵子树**拆掉 —— 用户看到的是一片空白，日志里也只有一行天书。
     *   ★ 原来那圈 `try { return GoalPanel(props) } catch { ... }` **接不住真正的病因**：
     *     它只包住 `GoalPanel(props)` **这一次函数调用**；而子组件
     *     （StuckCard / HardInterruptCard / SafetyGateCard / GoalTabs）的渲染、
     *     以及 useEffect 里的异常，都发生在这次调用**之外** —— 全部漏网。
     *   ⇒ 这里用**真正的错误边界**（getDerivedStateFromError + componentDidCatch）
     *     把整棵面板包起来：出错时渲染一块**看得见**的提示
     *     （一句人话 + 错误摘要前 200 字 + 一个「复制错误」按钮），
     *     下次再坏，用户一眼就能把错误原文发给模型。
     *
     * @param {any} React 宿主给的 React。
     * @returns {any|null} 错误边界组件；宿主 React 没有 Component 时返回 null
     *   （退回 createGoalPanel 里那段 try/catch —— 单测用的假 React 就是这种）。
     */
    function createGoalErrorBoundary(React) {
        const Base = React?.Component;
        if (typeof Base !== 'function') return null;
        const h = React.createElement;
        class GoalPanelErrorBoundary extends Base {
            constructor(props) {
                super(props);
                this.state = { error: null };
            }
            /** React 的错误边界入口：出错时把异常收进 state（渲染换成错误提示）。 */
            static getDerivedStateFromError(error) {
                return { error: error instanceof Error ? error : new Error(String(error)) };
            }
            /** 出错时留一份日志（**不是**只 console.error 就完事 —— 界面上还有提示在下面）。 */
            componentDidCatch(error, info) {
                console.error('[dsh-goal-contract] 面板渲染出错:', error, info?.componentStack ?? '');
            }
            render() {
                const error = this.state?.error ?? null;
                if (error === null) return this.props?.children ?? null;
                // ★ 错误摘要：只给前 200 字（太长会把版面撑爆，也不好复制）。
                const summary = String(error?.message ?? error).slice(0, 200);
                const copyText = `面板渲染出错：${summary}\n${String(error?.stack ?? '')}`;
                return h('div', {
                    className: 'gb-page',
                    'data-role': 'panel-render-error',
                    style: { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: '0' },
                },
                    h('h2', {
                        'data-role': 'panel-render-error-title',
                        style: {
                            margin: 0,
                            fontSize: '14px',
                            fontWeight: '600',
                            lineHeight: '20px',
                            color: 'var(--dsw-alias-state-error-primary)',
                        },
                    }, '面板渲染出错'),
                    h('div', {
                        'data-role': 'panel-render-error-summary',
                        style: {
                            fontSize: '12px',
                            lineHeight: '18px',
                            color: 'var(--dsw-alias-label-primary)',
                            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                            wordBreak: 'break-all',
                        },
                    }, summary),
                    h('button', {
                        'data-role': 'panel-render-error-copy',
                        type: 'button',
                        className: 'gb-focus',
                        onClick: () => {
                            // ★ 复制失败也不能再炸一次（否则错误提示自己也会崩 → 又白屏）。
                            try {
                                const clipboard = globalThis?.navigator?.clipboard;
                                if (clipboard && typeof clipboard.writeText === 'function') {
                                    clipboard.writeText(copyText);
                                }
                            } catch {
         // degrade: 复制不了就算了（提示还在屏幕上）。
                                // 复制不了就算了（提示还在屏幕上）。
                            }
                        },
                        style: {
                            alignSelf: 'flex-start',
                            minHeight: '28px',
                            padding: '4px 10px',
                            fontSize: '12px',
                            borderRadius: '8px',
                            border: '1px solid var(--dsw-alias-border-l2)',
                            background: 'var(--dsw-alias-bg-layer-2)',
                            color: 'var(--dsw-alias-label-primary)',
                        },
                    }, '复制错误'));
            }
        }
        return GoalPanelErrorBoundary;
    }

    function createGoalPanel(React) {
        const h = React.createElement;
        const { useEffect, useState } = React;
        // ★★ t12（finding 10）：**面板暂不本地化** —— 这一整块（汗签 / 卡片标题 / 按钮 /
        //   下面那两句台账提示「回包里只有最近 N 条…」「已到服务端上限…」）都是**中文字面量**，
        //   不走宿主的 `translate`（宿主 locale 字典里没有本插件的键）。
        //   ⇒ 将来要做 i18n 时，**先给这些字面量补键**（`translate('...')` + locale 词条），
        //     再改这里的调用；在那之前**不要**只在个别位置换成 translate ——
        //     一半本地化一半硬编码比全硬编码更难维护。    // ★ 样式表（行 hover / 焦点描边）在浏览器里注入；Node 测试环境没有 document → 自动跳过。
        ensureGoalContractStyles();
        // ★ 欠账清单卡片（**独立组件**：它自己的钩子自己挂，主面板不多挂一个）。
        // ★ 子页签容器（**独立组件**：切页签的状态挂在自己身上，主面板不多挂一个）。
        const GoalTabs = createGoalTabs(React);
        // ★ 轮次控制卡片（**独立组件**：输入框状态挂在自己身上，主面板不多挂一个）。
        const StuckCard = createStuckCardSection(React);
        // ★★ t56：设置页「检测器」卡（**独立组件**：自己的钩子自己挂，不占主面板的钩子位）。
        const SentinelModeCard = createSentinelModeCard(React);
        // ★★ t56：正式偏差单那块（**独立组件**：展开状态挂在自己身上）。
        const DeviationList = createDeviationList(React);
        // ★★ 2026-11-26（设置页拆三张卡 · A 方案）：抽取模型卡 —— **独立组件**
        //   （它自己一个钩子都没有：草稿在主面板的 criticDraft 里 → 主面板不多挂一个）。
        const RouteExtractCard = createRouteExtractCardSection(React);
        // ★★ task-177：首次引导那张卡**从面板搬走了**（搬到**输入框上方那一行**）——
        //   用户拍板的理由：新用户不会主动来开「目标追踪」面板 ⇒ 引导得放在他天天看得到的地方。
        //   ★ 卡片组件本身还在（createOnboardingCard），只是**不再由面板渲染**。
        // ★★ task-178：面板这边**也不再保留**任何「把用户带到设置里去」的动作 ——
        //   引导卡上只留一个按钮，它不跳转。
        // ★★ 2026-11-27（按设计稿收敛）：设置页只剩**三张卡** ——
        //   二审 → 抽取模型 → 轮次控制（设计稿 A 方案 · 纵向堆叠）。
        //   ★ 原来那两张独立的「强制打断」卡与「安全闸」卡**整张删掉**了：
        //     「强制打断」收进「轮次控制」卡里当第二个 zone（三个检测器在那儿）；
        //     「安全闸」设计稿里根本没有（服务端也还没有它的判定与落盘通道）。
        // ── 视觉常量（全部走宿主 CSS 变量；深浅色主题自动跟随） ───────────────────
        //
        // ★ 容器：整页留白 + 12px 卡片间距（三块内容之间不再糊成一片）。
        const pageStyle = {
            boxSizing: 'border-box',
            width: '100%',
            minWidth: '0',
            // ★ UI-2（2026-11-26）：面板宽度封顶 —— 面板再宽也挤不窄会话正文
            //   （那会把正文挤成一竖排）。
            //   ★★ **不许**加 position：本仓铁律是 `src/client.js` 里零定位
            //     （fixed / absolute / relative 一律不许；钉在 test/panel.test.mjs:4004
            //     与 test/goal-sync-progress.test.mjs:474 两条既有断言里）。
            //     零定位 ⇒ 面板内的一切都在文档流里，结构上压不到会话正文。
            maxWidth: '100%',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
            padding: '14px 14px 28px',
            fontFamily: 'var(--dsw-font-family)',
            fontSize: '13px',
            lineHeight: '20px',
            color: 'var(--dsw-alias-label-primary)',
        };
        // ★ 卡片：官方写法（border 1px solid border-l2 / radius 10px / bg-module-platform）。
        const cardStyle = {
            boxSizing: 'border-box',
            border: '1px solid var(--dsw-alias-border-l2)',
            borderRadius: '10px',
            background: 'var(--dsw-alias-bg-module-platform)',
            padding: '12px 14px',
            minWidth: '0',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
        };
        // 板块标题（14px / 500）与说明（12px / 三级色）。
        const cardTitleStyle = {
            margin: 0,
            fontSize: '14px',
            fontWeight: '500',
            lineHeight: '20px',
            color: 'var(--dsw-alias-label-primary)',
        };
        const cardDescStyle = {
            margin: '2px 0 0',
            fontSize: '12px',
            lineHeight: '18px',
            color: 'var(--dsw-alias-label-tertiary)',
        };
        // 说明 / 次要文字。
        const noteStyle = {
            margin: 0,
            fontSize: '12px',
            lineHeight: '18px',
            color: 'var(--dsw-alias-label-tertiary)',
        };
        // 胶囊徽标（顶部状态行 / 台账标记 / 契约里的路径条目）。
        const badgeStyle = {
            boxSizing: 'border-box',
            display: 'inline-block',
            border: '1px solid var(--dsw-alias-border-l2)',
            borderRadius: '999px',
            background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-label-secondary)',
            padding: '1px 8px',
            fontSize: '11px',
            fontWeight: '500',
            lineHeight: '16px',
            whiteSpace: 'nowrap',
        };
        // 路径 / 列表条目：胶囊但**允许换行**（路径可能很长）。
        const chipStyle = {
            ...badgeStyle,
            whiteSpace: 'normal',
            maxWidth: '100%',
            overflowWrap: 'anywhere',
        };
        // 字段行：label 固定 64px，value 占剩下的、13px、长文本自己换行。
        const fieldLabelStyle = {
            flex: '0 0 64px',
            width: '64px',
            color: 'var(--dsw-alias-label-tertiary)',
            fontSize: '12px',
            lineHeight: '18px',
        };
        const fieldValueStyle = {
            flex: '1 1 auto',
            minWidth: '0',
            color: 'var(--dsw-alias-label-primary)',
            fontSize: '13px',
            lineHeight: '20px',
            overflowWrap: 'anywhere',
        };
        // 空状态：虚线框 + 居中 + 上下 32px 留白。
        const emptyStyle = {
            border: '1px dashed var(--dsw-alias-border-l1)',
            borderRadius: '12px',
            padding: '32px 16px',
            textAlign: 'center',
            color: 'var(--dsw-alias-label-tertiary)',
            fontSize: '13px',
            lineHeight: '20px',
        };
        // ── 台账表格（真表格：表头行 + 对齐的列 + 行分隔线 + 行 hover） ──────────
        const tableWrapStyle = { overflowX: 'auto', minWidth: '0', maxWidth: '100%' };
        const tableStyle = { minWidth: '0' };
        const tableHeadCellStyle = {
            minWidth: '0',
            padding: '0 0 6px',
            borderBottom: '1px solid var(--dsw-alias-border-l1)',
            color: 'var(--dsw-alias-label-tertiary)',
            fontSize: '11px',
            fontWeight: '500',
            lineHeight: '16px',
            textAlign: 'left',
        };
        const tableCellStyle = {
            minWidth: '0',
            padding: '8px 0',
            color: 'var(--dsw-alias-label-primary)',
            fontSize: '13px',
            lineHeight: '20px',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            overflowWrap: 'anywhere',
        };
        // 数字列（时间 / 修订）：等宽数字，列与列对齐。
        const tableNumCellStyle = { ...tableCellStyle, fontVariantNumeric: 'tabular-nums' };
        // 折叠区里的技术原文（一个字段一行，行内自己换行）。
        const rawLine = {
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            overflowWrap: 'anywhere',
            fontSize: '12px',
            lineHeight: '18px',
            color: 'var(--dsw-alias-label-secondary)',
        };

        /**
         * 台账的**一行**：左上角小字（时间 + 第几次 + 人话版/技术原文）
         * ＋ 两列主体（左「为什么改」右「改成什么」）＋ 折叠的技术原文。
         *
         * @param {any} row formatTimelineRows 出来的一行。
         * @param {number} index 行号（React key 用）。
         * @returns {any} React 元素。
         */
        const renderLedgerRow = (row, index, isLast, narrow, template) => {
            // ★ 一行就是**一行的网格**：四列（时间 / 修订 / 为什么改 / 改成什么）
            //   ＋ 下面横跨整行的一条标记行（类型 / 进展 / 同意标记 / 属于：xxx）。
            //   ★ 行本身就是 grid 容器 → 表头与每一行用**同一个列宽模板** → 列天然对齐。
            const cells = narrow
                ? [
                    h('div', { role: 'cell', key: 'time', style: tableNumCellStyle },
                        `${row.timeShort} · ${row.revisionLabel}`),
                    h('div', { role: 'cell', key: 'why', style: tableCellStyle }, row.why),
                    h('div', { role: 'cell', key: 'what', style: tableCellStyle }, row.what),
                ]
                : [
                    h('div', { role: 'cell', key: 'time', style: tableNumCellStyle }, row.timeShort),
                    h('div', { role: 'cell', key: 'revision', style: tableNumCellStyle }, row.revisionLabel),
                    h('div', { role: 'cell', key: 'why', style: tableCellStyle }, row.why),
                    h('div', { role: 'cell', key: 'what', style: tableCellStyle }, row.what),
                ];
            const meta = h('div', {
                role: 'none',
                style: {
                    gridColumn: '1 / -1',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    flexWrap: 'wrap',
                    paddingTop: '2px',
                },
            },
                h('span', { style: chipStyle }, row.kind),
                // 里程碑标「进展」（台账也是任务日记）。
                row.badge !== ''
                    ? h('span', { style: chipStyle }, row.badge)
                    : null,
                // 「经用户同意」/「未经问句卡」徽标（只标不拦，口头同意也合法）。
                row.approval !== ''
                    ? h('span', {
                        style: {
                            ...chipStyle,
                            color: row.approval === '经用户同意'
                                ? 'var(--dsw-alias-state-success-primary)'
                                : 'var(--dsw-alias-label-tertiary)',
                        },
                    }, row.approval)
                    : null,
                h('span', { style: chipStyle }, row.hasPlain ? '人话版' : '技术原文'),
                // ★ 子代理的记录：标明「属于：<主代理名>」（父级回指）。
                //   拿不到归属 → 标「来源未知」（**不许瞎猜**）。
                row.isChild
                    ? h('span', { style: chipStyle },
                        `属于：${row.parentLabel !== '' ? row.parentLabel : '来源未知'}`)
                    : null,
                // ★ 既不是已知主代理也不是已知子代理 → 标「来源未知」。
                row.sourceRole === 'unknown'
                    ? h('span', { style: chipStyle }, '来源未知')
                    : null);
            const raw = h('div', { style: { marginTop: '4px' } },
                h('div', { style: rawLine }, `时间：${row.time}`),
                h('div', { style: rawLine }, `类型：${row.kind}`),
                h('div', { style: rawLine }, `修订号：${row.revision}`),
                h('div', { style: rawLine }, `原始理由：${flattenText(row.reason, MAX_RAW_TEXT)}`),
                h('div', { style: rawLine }, `原始变更：${flattenText(row.change, MAX_RAW_TEXT)}`));
            // details/summary：默认**折叠**（不占版面），点「展开原始记录」看得到完整技术原文。
            const details = h('details', { role: 'none', style: { gridColumn: '1 / -1', marginTop: '2px' } },
                h('summary', {
                    className: 'gb-summary',
                    style: {
                        cursor: 'pointer',
                        color: 'var(--dsw-alias-label-tertiary)',
                        fontSize: '12px',
                        lineHeight: '18px',
                    },
                }, '展开原始记录'),
                raw);
            return h('div', {
                key: `row-${row.revision}-${index}`,
                role: 'row',
                className: 'gb-row',
                'data-role': row.isChild ? 'ledger-row-child' : 'ledger-row',
                style: {
                    display: 'grid',
                    gridTemplateColumns: template,
                    alignItems: 'start',
                    columnGap: '10px',
                    minWidth: '0',
                    paddingBottom: '8px',
                    // ★ 行分隔线；**最后一行没有底边**。
                    borderBottom: isLast ? 'none' : '1px solid var(--dsw-alias-border-l1)',
                    // ★ 子代理的记录**缩进**显示（分层：主代理在顶层，子代理缩进在它下面）——
                    //   Linear / GitHub / Jira 都是这么分组的（缩进 + 父级回指）。
                    ...(row.isChild
                        ? {
                            marginLeft: '18px',
                            paddingLeft: '10px',
                            borderLeft: '1px solid var(--dsw-alias-border-l2)',
                        }
                        : {}),
                },
            }, ...cells, meta, details);
        };

        /** 下拉框的统一样式（颜色全走宿主变量）。 */
        const criticSelectStyle = {
            // ★ 2026-11-26：三个下拉**等宽**（服务商 / 模型 / 思考强度 ——
            //   `flex: '1 1 0'` = 一行里**平分**宽度；不许用定位写法）。
            flex: '1 1 0',
            minWidth: '0',
            padding: '3px 8px',
            borderRadius: 'var(--dsw-radius-md)',
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-label-primary)',
            fontFamily: 'inherit',
            fontSize: '12px',
            lineHeight: '18px',
        };

        /** 文本输入框的统一样式（与下拉框同一套配色）。 */
        const criticInputStyle = {
            flex: '1 1 auto',
            minWidth: '0',
            padding: '3px 8px',
            borderRadius: 'var(--dsw-radius-md)',
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-label-primary)',
            fontFamily: 'inherit',
            fontSize: '12px',
            lineHeight: '18px',
        };

        /**
         * 二审设置**卡片**（页签**顶部**常驻、**默认展开**）。
         *
         * ★ 用户原话：「你藏到最底下根本就很难找到」—— 二审设置从页签最底部
         *   挪到了**最上面**。卡片里能看到并改**服务商 / 模型 / 思考强度**与**兜底**。
         * ★ 读不到二审状态 → 显示「未启用 / 读不到」，输入框禁用（不空白、不崩）。
         * ★ 读不到**模型清单** → 卡片内写明提示 + 输入禁用（不许静默空白）。
         *
         * @param {object} critic formatCriticCard 的结果。
         * @param {object} input 输入框里的值（路线三件套 + 兜底 + 超时）。
         * @param {boolean} open 卡片是不是展开着。
         * @param {string} saveText 保存结果文案（空串 = 还没保存过）。
         * @param {Function} onToggle 点标题 → 收起 / 展开。
         * @param {Function} onRoute 改主路线。
         * @param {Function} onFallbackRoute 改兜底路线。
         * @param {Function} onTimeout 改单次超时（输入框给的是**秒**，落盘存**毫秒**）。
         * @param {Function} onSave 点「保存」。
         * @param {object} catalog 模型清单状态（{options, unavailable, notice}）。
         * @returns {any} React 元素。
         */
        const renderCriticCard = (critic, input, open, saveText, onToggle, onRoute, onFallbackRoute, onTimeout, onEnabled, onSave, catalog, unreviewedNote = '') => {
            const catalogOptions = Array.isArray(catalog?.options) ? catalog.options : [];
            // ★ 清单读不到 → 输入禁用（卡片里另有提示，不静默空白）。
            const criticDisabled = !critic.available || catalog.unavailable === true;
            // ★★ task-182（用户报障「点一下就自动保存」）：「怎么审」那二选一**跟本地草稿走** ——
            //   点选项只改草稿（不发请求），点这张卡的「保存」才落盘。
            //   草稿里有 enabled 就用草稿的；草稿里没有（老草稿 / 还没改过）才用服务端给的值。
            const criticEnabled = typeof input?.enabled === 'boolean' ? input.enabled : (critic.enabled === true);
            // ★ 草稿与服务端给的值不一致 ⇒ 改了还没保存 ⇒ 卡片里给一句人话
            //   （别让用户以为已经生效了 —— 以前点一下就直接写盘，连这句提示都没有）。
            const criticEnabledDirty = criticEnabled !== (critic.enabled === true);
            const primaryChoices = routeChoices({ provider: input.provider, model: input.model }, catalogOptions);
            const fallbackChoices = routeChoices({ provider: input.fallback.provider, model: input.fallback.model }, catalogOptions);
            // ★ 换服务商 → 模型跟着换成这个服务商的第一个；旧强度夹回合法值。
            const pickProvider = (route, provider) => {
                const first = catalogOptions.find((option) => option.provider === provider);
                const model = first ? first.model : '';
                return {
                    provider,
                    model,
                    reasoningEffort: clampEffort(catalogOptions, provider, model, route.reasoningEffort),
                };
            };
            const pickModel = (route, model) => ({
                model,
                reasoningEffort: clampEffort(catalogOptions, route.provider, model, route.reasoningEffort),
            });
            // ★ 2026-11-24（用户拍板）：审法从「一个勾选框」改成**两个并列选项**（二选一）。
            //   样式按 frontend-design 规范来：
            //   · 选项块是「卡片」（圆角 + 描边 + 底色），不是裸文字 —— 一眼能看出可点。
            //   · 选中态**不只靠颜色**：加粗 + 2px 主色描边 + 实心圆点 + 「当前使用」文字标签
            //     （颜色之外还有形状与文字两重线索，色觉障碍与灰度打印都读得出）。
            //   · 窄屏不挤压：flex 容器 + flexWrap + 每项 flex: '1 1 200px' + minWidth: 0
            //     （**不写死像素宽**，也不用 JS 量窗口宽度 —— 本仓测试禁止那两种）。
            const criticModeOptionStyle = {
                boxSizing: 'border-box',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-start',
                gap: '4px',
                flex: '1 1 200px',
                minWidth: '0',
                padding: '10px 12px',
                borderRadius: '10px',
                border: '1px solid var(--dsw-alias-border-l2)',
                background: 'var(--dsw-alias-bg-layer-1)',
                color: 'var(--dsw-alias-label-primary)',
                fontFamily: 'inherit',
                textAlign: 'left',
                cursor: 'pointer',
            };
            // 选中态：描边加粗成主色 + 底色抬一层 + 字重更重。
            const criticModeOptionSelectedStyle = {
                border: '2px solid var(--dsw-alias-state-business-primary)',
                background: 'var(--dsw-alias-bg-layer-2)',
            };
            // 圆点：选中 = 实心，未选中 = 空心环（形状差异，不只是颜色差异）。
            const criticModeDotStyle = {
                display: 'inline-block',
                flex: 'none',
                width: '10px',
                height: '10px',
                borderRadius: '50%',
                border: '1px solid var(--dsw-alias-border-l2)',
            };
            const criticModeDotSelectedStyle = {
                border: '2px solid var(--dsw-alias-state-business-primary)',
                background: 'var(--dsw-alias-state-business-primary)',
            };
            // 选中的那一项带一句「当前使用」—— 文字线索，读屏与灰度都读得出。
            const criticModeCurrentStyle = {
                display: 'inline-block',
                flex: 'none',
                border: '1px solid var(--dsw-alias-border-l2)',
                borderRadius: '999px',
                background: 'var(--dsw-alias-bg-module-platform)',
                color: 'var(--dsw-alias-label-secondary)',
                padding: '0 6px',
                fontSize: '11px',
                fontWeight: '500',
                lineHeight: '16px',
                whiteSpace: 'nowrap',
            };
            const criticModeOptionDescStyle = {
                margin: 0,
                fontSize: '12px',
                lineHeight: '18px',
                color: 'var(--dsw-alias-label-tertiary)',
            };
            return h('div', {
            'data-role': 'critic-card',
            className: 'gb-card',
            style: cardStyle,
        },
            // ★★ task-176：二审当前是「只用代码核对」⇒ 卡上方给一句
            //   （用户以为开着大模型复核，其实是关的 —— 别让他以为审过了）。
            //   ★ 读不到二审状态（available=false）⇒ **不提示**（不知道就别乱说）。
            critic.available === true && critic.enabled !== true
                ? h('div', {
                    'data-role': 'critic-code-only-banner',
                    style: {
                        fontSize: '12px',
                        lineHeight: '18px',
                        color: 'var(--dsw-alias-state-warn-primary)',
                    },
                }, '二审当前是「只用代码核对」：验收只看命令退出码、文件内容与账本记录，一个模型都不调。')
                : null,
            // ★★ task-176：最近一次**没有评审**（读 `payload.criticUnreviewed.reason`）⇒ 说清为什么。
            //   四个原因各配一句人话（见 formatCriticUnreviewedNote）。
            unreviewedNote === ''
                ? null
                : h('div', {
                    'data-role': 'critic-unreviewed-note',
                    style: {
                        fontSize: '12px',
                        lineHeight: '18px',
                        color: 'var(--dsw-alias-label-tertiary)',
                    },
                }, unreviewedNote),
            // ★★ 2026-11-25（task-25 第 3 条）：卡片**顶部**写清「用不用模型判断」的区别 ——
            //   用户原话：「然后默认就是不用模型判断，并且用文字说明写清楚用不用模型判断的区别。」
            //   ★ 两段**都**写出来（不是只写当前那一档）—— 用户要能在**切换前**看清代价。
            //   ★ 默认仍是「只用代码核对」（critic.enabled 默认 false），这里**没有**改默认。
            h('div', {
                'data-role': 'critic-card-title',
                style: {
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    cursor: 'pointer',
                    minWidth: '0',
                },
            },
                // ★ 2026-11-27（按设计稿 :228）：标签**在标题里面** ——
                //   设计稿是 `<h3>二审 <span class="tag gray">只记录、不拦截</span></h3>`。
                h('h2', {
                    style: {
                        ...cardTitleStyle,
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        flexWrap: 'wrap',
                    },
                },
                    '二审',
                    h('span', {
                        'data-role': 'critic-card-tag',
                        style: { ...badgeStyle },
                    }, '只记录、不拦截')),
                // ★ 2026-11-27（按用户「设置页内容以 html 为准」+ 设计稿 A 方案 :230）：
                //   标题下面那句副标题 html 里有、代码里一直没有 —— 补上。
                //   文案逐字照抄设计稿，不自己改写。
                h('p', {
                    'data-role': 'critic-card-subtitle',
                    style: {
                        margin: '2px 0 10px',
                        fontSize: '12px',
                        lineHeight: '1.6',
                        color: 'var(--fg-muted)',
                    },
                }, '对账、验收、越界检查。给漂移软信号做一次模型复核，复核结论不拦任何动作。'),
                // ★ 2026-11-24（用户拍板）：审法**不再用勾选框**（那个「✓ 打不上」的
                //   老控件整个删掉）→ 改成下面「审法」组里的**两个并列选项**。
                //   这里只留一行**当前状态**（卡片收起时也看得见现在是哪一档）。
                h('div', {
                    style: {
                        marginLeft: 'auto',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        flexWrap: 'wrap',
                        minWidth: '0',
                    },
                },
                    // ★ 2026-11-07 用户要求：「是否开启的这个状态就没必要留了，因为我看开关就知道了」。
                    //   → 正常情况下**不显示**状态文字（上面的审法徽标本身就是状态）。
                    //   只有**读不到二审配置**时才显示一句原因 —— 那时两个选项都是灰的，
                    //   不给原因用户只会以为坏了。
                    critic.available === false
                        ? h('span', { style: { ...badgeStyle } }, critic.statusText)
                        : null),
                // ★ 收起 / 展开：**真按钮**（键盘可达 + 有 :focus-visible 描边）。
                ),
            // ★ 2026-11-27（按设计稿 :228）：「只记录、不拦截」这个标签**搬进标题里**了
            //   （原来它在标题下面单独一行 → 与设计稿的「位置不对」）。
            //   ★ 卡片末尾那句完整说明（「二审只记录、不拦截：它给漂移软信号做一次模型复核，
            //     复核结论不拦任何动作。」）**一个字都没删**，还在原处。
            open
                ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
                    // ── 审法：两个并列选项（二选一），**不是勾选框** ──────────────────
                    //   ★ 2026-11-24（用户拍板）：「我想勾选那个，只有代码判断那个地方打不了✓」
                    //   → 追问后用户选「不要勾选框，改成两个选项二选一」。
                    //   为什么这样更好：勾选框表达的是「额外开一个功能」，用户分不清
                    //   「不勾 = 不调模型」和「勾了 = 多一个可选功能」；二选一表达的是
                    //   **两种做法**，跟用户脑子里的模型一致（"我用哪种审法"）。
                    //
                    //   ★ 无障碍：容器 role="radiogroup"，每项 role="radio" + aria-checked
                    //     （读屏能念出「已选中/未选中」）+ 键盘左右键切换 + 选中项可 Tab 到达。
                    //     视觉上选中态**不只靠颜色**：还有实心圆点 + 加粗 + 「当前使用」标签。
                    h('div', {
                        style: {
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '6px',
                            minWidth: '0',
                        },
                    },
                        // ★ 2026-11-27（按设计稿 :231）：这一组前面的**行标签**是「怎么审」。
                        h('span', {
                            'data-role': 'critic-mode-row-label',
                            style: {
                                fontSize: '12px',
                                fontWeight: '500',
                                lineHeight: '18px',
                                color: 'var(--dsw-alias-label-secondary)',
                            },
                        }, '怎么审'),
                        // ★ 「审法」这个分组标题**降级为只对读屏可见**（视觉上不再出现这一行）——
                        //   设计稿里这一组前面是「怎么审」那行标签，**没有**「审法」这一行。
                        //   ★ 元素留着（不删）：既有单测 test/panel.test.mjs:3907-3923 逐字断言
                        //     它存在、逐字是「审法」、且排在两个选项上面 —— 删掉就要改那条断言。
                        //   ★ 只对读屏可见的写法**不用定位**（本仓铁律：src/client.js 里零定位）。
                        h('span', {
                            'data-role': 'critic-mode-group-title',
                            style: {
                                width: '1px',
                                height: '1px',
                                margin: '-1px',
                                padding: '0',
                                overflow: 'hidden',
                                clip: 'rect(0 0 0 0)',
                                whiteSpace: 'nowrap',
                                border: '0',
                            },
                        }, '审法'),
                        h('div', {
                            'data-role': 'critic-mode-group',
                            role: 'radiogroup',
                            'aria-label': '审法（二选一）',
                            style: {
                                display: 'flex',
                                gap: '8px',
                                flexWrap: 'wrap',
                                alignItems: 'stretch',
                                minWidth: '0',
                            },
                        },
                            ...[
                                {
                                    value: false,
                                    title: '只用代码核对',
                                    desc: '验收只看命令退出码、文件里有没有这段字、账本记录，一个模型都不调。',
                                },
                                {
                                    value: true,
                                    title: '加上大模型复核',
                                    // ★ 2026-11-27（按用户「设置页内容以 html 为准」+ 设计稿 A 方案 :253）：
                                    //   原来这里是简略版，html 是完整版 —— 少了「更准，但」和「还会产生模型调用费用」
                                    //   这两句正是让用户能判断「值不值得开」的关键，照 html 原文补齐。
                                    desc: '机器核对完，再让大模型判一次语义。更准，但每次验收会多花几十秒。每次大约 1,100–1,800 token（按模型定价折算），不再是个黑盒。',
                                },
                            ].map((option) => {
                                // ★★ task-182：选中态跟**本地草稿**走（点一下只是改了草稿，还没落盘）。
                                const selected = (criticEnabled === true) === option.value;
                                return h('button', {
                                    key: `critic-mode-${option.value ? 'model' : 'code'}`,
                                    'data-role': 'critic-mode-option',
                                    'data-value': option.value ? 'true' : 'false',
                                    type: 'button',
                                    role: 'radio',
                                    'aria-checked': selected ? 'true' : 'false',
                                    className: 'gb-focus',
                                    disabled: criticDisabled,
                                    onClick: () => { onEnabled(option.value); },
                                    // ★ 键盘：左右 / 上下方向键在两个选项间移动并选中
                                    //   （radiogroup 的标准交互；Tab 一次进出整组）。
                                    onKeyDown: (event) => {
                                        const key = String(event?.key ?? '');
                                        if (key !== 'ArrowLeft' && key !== 'ArrowRight'
                                            && key !== 'ArrowUp' && key !== 'ArrowDown') return;
                                        event?.preventDefault?.();
                                        const other = option.value === true ? false : true;
                                        onEnabled(other);
                                    },
                                    style: {
                                        ...criticModeOptionStyle,
                                        ...(selected ? criticModeOptionSelectedStyle : {}),
                                        ...(criticDisabled ? { cursor: 'not-allowed', opacity: '0.6' } : {}),
                                    },
                                },
                                    h('span', {
                                        style: {
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '6px',
                                            flexWrap: 'wrap',
                                            minWidth: '0',
                                        },
                                    },
                                        h('span', {
                                            'aria-hidden': 'true',
                                            style: {
                                                ...criticModeDotStyle,
                                                ...(selected ? criticModeDotSelectedStyle : {}),
                                            },
                                        }),
                                        h('span', {
                                            style: {
                                                fontSize: '13px',
                                                fontWeight: selected ? '600' : '500',
                                                lineHeight: '20px',
                                                color: 'var(--dsw-alias-label-primary)',
                                            },
                                        }, option.title),
                                        selected
                                            ? h('span', { style: { ...criticModeCurrentStyle } }, '当前使用')
                                            : null),
                                    h('span', { style: { ...criticModeOptionDescStyle } }, option.desc));
                            })),
                        // ★★ task-182（用户报障「点一下就自动保存」）：审法**改了还没保存**时给一句人话 ——
                        //   现在点选项只改本地草稿，要落盘得点下面的「保存」按钮。
                        //   不说这一句 ⇒ 用户以为已经生效了（以前点一下就直接写盘）。
                        criticEnabledDirty
                            ? h('div', {
                                'data-role': 'critic-mode-dirty-hint',
                                style: {
                                    fontSize: '11px',
                                    lineHeight: '16px',
                                    color: 'var(--dsw-alias-state-warn-primary)',
                                },
                            }, '审法改了还没保存 —— 点下面的「保存」才生效。')
                            : null),
                    // ★ 2026-11-23 甲方案：把「这一档到底意味着什么」写在选项**下面**。
                    //   只给一个开关，用户没法判断关掉会失去什么，于是宁可一直开着 ——
                    //   那正好违背这次改动的初衷。
                    // ── 主模型：服务商 / 模型 / 思考强度（三件套） ──────────────────
                    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '0' } },
                        h('span', { style: { ...fieldLabelStyle, flex: 'none' } }, '主模型'),
                        h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', minWidth: '0', flexWrap: 'wrap' } },
                            h('select', {
                                'data-role': 'critic-provider',
                                className: 'gb-focus',
                                value: input.provider,
                                disabled: criticDisabled,
                                onChange: (event) => onRoute(pickProvider(input, event.target.value)),
                                style: criticSelectStyle,
                            },
                                ...primaryChoices.providerIds.map((id) => h('option', { key: id, value: id }, id))),
                            h('select', {
                                'data-role': 'critic-model',
                                className: 'gb-focus',
                                value: input.model,
                                disabled: criticDisabled,
                                onChange: (event) => onRoute(pickModel(input, event.target.value)),
                                style: criticSelectStyle,
                            },
                                ...primaryChoices.modelIds.map((id) => h('option', { key: id, value: id }, id))),
                            // ★★ 2026-11-28（task-44）：该模型不支持思考强度时**这一格仍然渲染** ——
                            //   原来直接返回 null（整格消失），下面小字却还写着「服务商 · 模型 · 思考强度」，
                            //   说三个实际只有两个 ⇒ 用户以为少了一个控件（用户原话：「少了一个」）。
                            //   现在改成**禁用**的占位下拉：只有一项占位 option（不给无效选项），
                            //   并在小字里写明原因 —— 不许静默消失。
                            h('select', {
                                'data-role': 'critic-effort',
                                className: 'gb-focus',
                                value: primaryChoices.efforts.length > 0
                                    ? (primaryChoices.efforts.includes(input.reasoningEffort) ? input.reasoningEffort : '')
                                    : '',
                                disabled: criticDisabled || primaryChoices.efforts.length === 0,
                                onChange: (event) => onRoute({ reasoningEffort: event.target.value }),
                                style: criticSelectStyle,
                            },
                                primaryChoices.efforts.length > 0
                                    ? h('option', { key: '__default', value: '' }, '默认')
                                    : h('option', { key: '__unsupported', value: '' }, '（当前模型不支持）'),
                                ...primaryChoices.efforts.map((effort) => h('option', { key: effort, value: effort }, effort))))),
                    // ★ 2026-11-27（按设计稿 :249）：三个下拉下面补一行**小字**说明
                    //   （设计稿 :249 的 `服务商 · 模型 · 思考强度`）。
                    // ★★ 2026-11-28（task-44）：模型不支持思考强度时**改写小字** ——
                    //   小字说三个、实际只有两个 ⇒ 用户以为少了一个控件。
                    h('div', {
                        'data-role': 'critic-primary-hint',
                        style: {
                            fontSize: '11px',
                            lineHeight: '16px',
                            color: 'var(--dsw-alias-label-tertiary)',
                        },
                    }, primaryChoices.efforts.length > 0
                        ? '服务商 · 模型 · 思考强度'
                        : '服务商 · 模型（当前模型不支持思考强度）'),
                    // ── 兜底模型：同一套三件套（可留空 = 不启用兜底） ────────────────
                    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '0' } },
                        h('span', { style: { ...fieldLabelStyle, flex: 'none' } }, '兜底模型'),
                        h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', minWidth: '0', flexWrap: 'wrap' } },
                            h('select', {
                                'data-role': 'critic-fallback-provider',
                                className: 'gb-focus',
                                value: input.fallback.provider,
                                disabled: criticDisabled,
                                onChange: (event) => onFallbackRoute(pickProvider(input.fallback, event.target.value)),
                                style: criticSelectStyle,
                            },
                                h('option', { key: '__empty', value: '' }, '不启用'),
                                ...fallbackChoices.providerIds.map((id) => h('option', { key: id, value: id }, id))),
                            h('select', {
                                'data-role': 'critic-fallback-model',
                                className: 'gb-focus',
                                value: input.fallback.model,
                                disabled: criticDisabled,
                                onChange: (event) => onFallbackRoute(pickModel(input.fallback, event.target.value)),
                                style: criticSelectStyle,
                            },
                                h('option', { key: '__empty', value: '' }, '（不选）'),
                                ...fallbackChoices.modelIds.map((id) => h('option', { key: id, value: id }, id))),
                            // ★★ 2026-11-28（task-44）：同主模型 —— 该兜底模型不支持思考强度时
                            //   **这一格仍然渲染**（禁用 + 只有一项占位 option），不许静默消失。
                            h('select', {
                                'data-role': 'critic-fallback-effort',
                                className: 'gb-focus',
                                value: fallbackChoices.efforts.length > 0
                                    ? (fallbackChoices.efforts.includes(input.fallback.reasoningEffort)
                                        ? input.fallback.reasoningEffort
                                        : '')
                                    : '',
                                disabled: criticDisabled || fallbackChoices.efforts.length === 0,
                                onChange: (event) => onFallbackRoute({ reasoningEffort: event.target.value }),
                                style: criticSelectStyle,
                            },
                                fallbackChoices.efforts.length > 0
                                    ? h('option', { key: '__default', value: '' }, '默认')
                                    : h('option', { key: '__unsupported', value: '' }, '（当前模型不支持）'),
                                ...fallbackChoices.efforts.map((effort) => h('option', { key: effort, value: effort }, effort))))),
                    // ★ 2026-11-27（按设计稿 :257）：兜底模型下面补一行**小字**说明。
                    // ★★ 2026-11-28（task-44）：同主模型 —— 不支持时改写小字说明原因。
                    h('div', {
                        'data-role': 'critic-fallback-hint',
                        style: {
                            fontSize: '11px',
                            lineHeight: '16px',
                            color: 'var(--dsw-alias-label-tertiary)',
                        },
                    }, fallbackChoices.efforts.length > 0
                        ? '主模型不可用时顶上。也是服务商 · 模型 · 思考强度'
                        : '主模型不可用时顶上。也是服务商 · 模型（当前模型不支持思考强度）'),
                    h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', minWidth: '0', flexWrap: 'wrap' } },
                        // ★★ 2026-12-04（用户拍板「去掉冷静期」）：**「轮数」输入框删掉了** ——
                        //   二审节流已下线，这个数**不参与任何判定**，留着只会让人以为改它有用
                        //   （用户原话：「二审下面保存按钮怎么有一个轮次10是什么东西？？？多余的吧？」）。
                        //   这里换成**「超时」输入框**：二审单次调模型最多等多久（用户要 120 秒）。
                        h('span', { style: fieldLabelStyle }, '超时'),
                        h('input', {
                            'data-role': 'critic-timeout',
                            className: 'gb-focus',
                            // ★ 单位是**秒**（用户看得懂的单位；存的是毫秒，保存时换算）。
                            type: 'number',
                            min: '1',
                            max: String(Math.floor(CRITIC_CONFIG_MAX_TIMEOUT_MS / 1000)),
                            value: String(Math.max(1, Math.round(
                                Number(input.timeoutMs ?? CRITIC_CONFIG_DEFAULT_TIMEOUT_MS) / 1000,
                            ))),
                            // ★ 与原来那个「轮数」框同一口径：「只用代码核对」时**置灰** + 旁边写明原因
                            //   （不调模型 ⇒ 超时是死参数；但**不删**它 —— 切到大模型复核时它就有用了）。
                            disabled: !critic.available || !critic.enabled,
                            onChange: onTimeout,
                            style: {
                                width: '72px',
                                padding: '3px 8px',
                                borderRadius: 'var(--dsw-radius-md)',
                                border: '1px solid var(--dsw-alias-border-l2)',
                                background: 'var(--dsw-alias-bg-layer-1)',
                                color: 'var(--dsw-alias-label-primary)',
                                fontFamily: 'inherit',
                                fontSize: '12px',
                                lineHeight: '18px',
                            },
                        }),
                        h('span', {
                            'data-role': 'critic-timeout-unit',
                            style: {
                                fontSize: '11px',
                                lineHeight: '16px',
                                color: 'var(--dsw-alias-label-tertiary)',
                            },
                        }, '秒（单次复核最多等多久）'),
                        // ★★ 2026-11-28（task-44）：只在「只用代码核对」时出现的灰字说明
                        //   （控件在但不能用 → 必须交代为什么）。
                        // ★★ task-182：跟**草稿**走（用户选了「加上大模型复核」但还没保存时，
                        //   也要告诉他这个超时框现在是有用的）。
                        !criticEnabled
                            ? h('span', {
                                'data-role': 'critic-timeout-hint',
                                style: {
                                    fontSize: '11px',
                                    lineHeight: '16px',
                                    color: 'var(--dsw-alias-label-tertiary)',
                                },
                            }, '（仅『加上大模型复核』时生效）')
                            : null,
                        h('button', {
                            'data-role': 'critic-save',
                            type: 'button',
                            className: 'gb-focus',
                            disabled: !critic.available,
                            onClick: onSave,
                            style: {
                                padding: '3px 12px',
                                borderRadius: 'var(--dsw-radius-md)',
                                border: '1px solid var(--dsw-alias-border-l2)',
                                background: 'var(--dsw-alias-bg-layer-1)',
                                color: 'var(--dsw-alias-label-primary)',
                                fontSize: '12px',
                                lineHeight: '18px',
                                cursor: 'pointer',
                            },
                        }, '保存'),
                        // ★★ task-181：保存结果**按前缀分颜色** —— 成功（以「已保存」开头）⇒ 宿主成功色（绿），
                        //   失败（以「保存失败」开头）⇒ 宿主警告色；其余（空串 / 老文案）⇒ 原来的灰。
                        //   ★ 只在这一行判 —— 不塞进 noteStyle（那个常量别处也在用）。
                        saveText !== ''
                            ? h('span', {
                                style: {
                                    ...noteStyle,
                                    color: String(saveText).startsWith('已保存')
                                        ? 'var(--dsw-alias-state-success-primary)'
                                        : (String(saveText).startsWith('保存失败')
                                            ? 'var(--dsw-alias-state-warn-primary)'
                                            : noteStyle.color),
                                },
                            }, saveText)
                            : null),
                    h('div', { style: noteStyle },
                        '二审只记录、不拦截：它给漂移软信号做一次模型复核，复核结论不拦任何动作。'))
                : null);
        };

        function GoalPanel(props) {
            // 会话 id 的解析也包一层：props 形状怪不该让面板炸掉
            // （钩子必须照常跑完 —— 少一个钩子会引出另一个更抓狂的 React 报错）。
            let sessionId = '';
            try {
                sessionId = resolveSessionId(props);
            } catch {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                sessionId = '';
            }
            // ★ 首屏先从缓存里取（同一个会话上一次成功取到的那份）—— 第二次打开**首屏就有内容**，
            //   不用等后台那次取数（用户原话：「每次点进去它都是空的，然后可能要过 2~3 秒它才会弹出内容来」）。
            //   ★ **只改初值表达式，不新增钩子**：假 React 的第 1 个 useState 才拿得到预设状态，
            //   后面新挂的 hook 一律接在它后面（插到中间会打乱前面 hook 的顺序 —— 踩过的坑）。
            //   ★ 缓存里没有（第一次打开）就是 null —— 与从前一模一样。
            // ★★ T4：取数仓库里那份（**别的组件**取到的同一份）也算首屏缓存 ——
            //   横幅 / 铃铛先取到过 ⇒ 面板打开时**首屏就有内容**（不必等自己那次取数）。
            const [state, setState] = useState(
                readCachedGoalState(sessionId)?.data ?? goalStateCache.get(sessionId) ?? null,
            );
            // ★ 取数失败的诊断（对象：会话 id / 请求地址 / 状态码或错误文本）。
            //   没有失败时是 null —— **诊断只在失败时出现**，取到数据时界面与从前一字不差。
            const [failure, setFailure] = useState(null);
            // ★ 台账筛选档（用户拍板的设计项②）：默认「全部」。
            //   ★ 切换**只影响显示**（数据已经在内存里）—— **不会重新取数**。
            const [ledgerFilter, setLedgerFilter] = useState(DEFAULT_LEDGER_FILTER);
            // ★ 二审设置卡片默认**展开**（用户原话：「你藏到最底下根本就很难找到」）。
            const [criticOpen, setCriticOpen] = useState(true);
            // 二审输入框里的草稿（null = 还没改过 → 用服务端给的值）。
            const [criticDraft, setCriticDraft] = useState(null);
            // 保存二审设置的结果（空串 = 还没保存过）。
            const [criticSave, setCriticSave] = useState('');
            // ★ 模型清单（打开卡片时拉一次）。
            //   loaded=false → 还没拉；unavailable=true → 读不到（提示 + 输入禁用）。
            const [catalog, setCatalog] = useState({
                loaded: false,
                options: [],
                unavailable: true,
                notice: MODEL_CATALOG_EMPTY_NOTICE,
            });
            // ★ 台账容器的可用宽度（0 = 还没量到）：窄窗口时把「时间 / 修订」并成一列
            //   （外部输入第 6 条：四列要能压缩，必要时合并）。
            //   ★ 这个 useState 排在**倒数第二个**：假 React 的第 1 个 useState 才拿得到预设状态，
            //     后面新挂的 hook 一律接在它**后面**（插到中间会打乱前面 hook 的顺序 —— 踩过的坑）。
            const [tableWidth, setTableWidth] = useState(0);
            /**
             * 台账容器的 ref（给下面那个「量宽度 → 决定四列还是三列」的 effect 用）。
             *
             * ★★ 2026-11-26 用户报障「目标追踪面板整块空白」的真凶就是这个：
             *   上面那个 effect 里写了 `tableRef.current`，但**这个 ref 从来没声明过**，
             *   于是 `ReferenceError: tableRef is not defined` → 整个面板崩 → 一片空白。
             *   ★ 为什么单测没抓到：假 React 里 `useEffect` 是空实现，effect 根本不跑；
             *     真 React 里 effect 在挂载后跑，一跑就抛。**假 React 抓不到 effect 里的异常。**
             *   （错误边界也是这一轮才装上的，之前崩了就是纯白屏，界面上什么都看不到。）
             *
             * ★ **必须写防御式**：假 React（单测）可能没有 `useRef`，直接调会二次崩。
             * ★ 位置：紧跟 `tableWidth` 之后 —— 上面那条注释写了「后面新挂的 hook 一律接在它后面」，
             *   插到中间会打乱前面 useState 的索引（踩过的坑）。
             */
            const tableRef = typeof React.useRef === 'function' ? React.useRef(null) : { current: null };
            // ★★ 「目标执行文档 / 调整记录」两个按钮的**浮层开关**（'' = 都关着）。
            //   ★ **初值不许是 false**：测试 harness 有个钝器启发式 ——「初值是 false 的钩子会被喂成 true」
            //     （那是给「设置弹层开着吗」用的）。再挂一个初值是 false 的钩子，那几个 harness 会静默变成
            //     「浮层已经开着」—— 看着像功能坏了。所以这里用 null 当初值，再用字符串判定派生。
            //   ★ 位置：`tableWidth` 那个 useState 之后（上面那条注释写了「后面新挂的 hook 一律接在它后面」）。
            const [docOverlayRaw, setDocOverlay] = useState(null);
            // ★★ v5（0.5.0）/ t36：浮窗现在有五种（execdoc / changelog 是老口径的遗留入口，
            //   plan / changes / recall 是 v5 的三个新浮窗）。
            //   ★ **初值仍是 null**（不是 false）—— 测试 harness 的钝器启发式会把 false 喂成 true。
            const docOverlay = docOverlayRaw === 'execdoc'
                ? 'execdoc'
                : (docOverlayRaw === 'changelog'
                    ? 'changelog'
                    : (docOverlayRaw === 'plan'
                        ? 'plan'
                        : (docOverlayRaw === 'changes'
                            ? 'changes'
                            : (docOverlayRaw === 'recall' ? 'recall' : ''))));
            // 「复制路径」的可见反馈（空串 = 不显示；复制失败也要**说一句话**，不许静默）。
            const [copyHintRaw, setCopyHint] = useState(null);
            const copyHint = typeof copyHintRaw === 'string' ? copyHintRaw : '';
            // ★★ 「目标执行文档」的数据源（**服务端下发的** —— 面板跑在浏览器里，读不了磁盘）。
            //   形状不对 / 老服务端没有这个字段 → 一律按「没有文档」处理（按钮置灰 + 说清为什么）。
            const execDocInfo = isPlainObject(state?.execDoc) ? state.execDoc : null;
            const execDocExists = execDocInfo !== null && execDocInfo.exists === true;
            const execDocContent = typeof execDocInfo?.content === 'string' ? execDocInfo.content : '';
            const execDocPath = typeof execDocInfo?.path === 'string' ? execDocInfo.path : '';
            /**
             * 复制一个绝对路径到剪贴板（**浏览器里读不了磁盘**，只能靠剪贴板）。
             *
             * ★ 复制成功 / 失败**都要有一句人话**（用户最烦「点了没反应」）。
             * @param {string} text 要复制的文本。
             */
            const copyPathToClipboard = (text) => {
                const value = typeof text === 'string' ? text : '';
                if (value === '') {
                    setCopyHint('没有路径可复制');
                    return;
                }
                try {
                    const nav = typeof navigator !== 'undefined' ? navigator : null;
                    const clip = nav && nav.clipboard && typeof nav.clipboard.writeText === 'function'
                        ? nav.clipboard
                        : null;
                    if (clip) {
                        const result = clip.writeText(value);
                        if (result && typeof result.then === 'function') {
                            result
                                .then(() => { setCopyHint('路径已复制'); })
                                .catch(() => { setCopyHint('复制没成功，请手动选中路径复制'); });
                            return;
                        }
                        setCopyHint('路径已复制');
                        return;
                    }
                } catch {
         // degrade: 复制不了就如实说 —— 不能静默（也不许把异常穿出去把面板搞崩）
                    /* 复制不了就如实说 —— 不能静默（也不许把异常穿出去把面板搞崩） */
                }
                setCopyHint('复制没成功，请手动选中路径复制');
            };
            // ★★ 「允许 / 禁止」两行的路径清单**默认收起来**（动辄几十条路径，占满一屏）。
            //   折叠状态是这个组件里的**局部 state**：不写契约、不落盘，
            //   也不改 formatContractView 的返回值（数据层一个字都不动）。
            //   ★ 挂在**最后**：假 React 按**调用顺序**喂状态，插到中间会打乱前面 hook 的顺序。
            const [expandedPathsRaw, setExpandedPaths] = useState({});
            // ★ 有些假 React 只喂了固定几个状态（多出来的那个是 undefined）→ 这里兜住，别炸。
            const expandedPaths = expandedPathsRaw ?? {};
            // ★★ 2026-11-24：「设置」不再是子页签，改成**弹层**（settingsOpen 为真时整页换成设置内容）。
            //   ★ **挂在最后**：假 React 按**调用顺序**喂状态，插到中间会打乱前面 hook 的顺序（踩过的坑）。
            const [settingsOpenRaw, setSettingsOpen] = useState(false);
            // 有些假 React 只喂了固定几个状态（多出来的那个是 undefined）→ 这里兜住，别炸。
            const settingsOpen = settingsOpenRaw === true;
            // ★★ task-178：首次引导那张卡**不做任何跳转**（用户拍板：只留一个「我知道了」）
            //   ⇒ 面板这边**不再有**给引导卡带路的那个动作；
            //     引导卡与面板之间那个模块级桥接（挂「带路动作」的那套）也一并删了。
            // ★★ 2026-11-24：同步按钮的「忙 / 失败」可见反馈（用户原话：「点了没反应」——
            //   原来只发请求 + 改 aria-label，屏幕上什么都不变）。
            //   ★ **初值不许是 false**：测试 harness 有个钝器启发式 —— 初值是 false 的钩子会被喂成 true
            //     （那是给「设置弹层开着吗」用的）。再挂一个初值是 false 的钩子，那 6 个 harness 会静默变成
            //     「同步中…」+ 禁用，看着像功能坏了。所以这里用 null 当初值，再用 === true 派生
            //     （与上面 settingsOpenRaw 同一套路）。
            //   ★ 挂在**最后**：假 React 按**调用顺序**喂状态，插到中间会打乱前面 hook 的顺序（踩过的坑）。
            const [syncBusyRaw, setSyncBusy] = useState(null);
            const [syncErrorRaw, setSyncError] = useState(null);
            // 派生值：只有明确是 true 才算忙 / 有错（undefined 不许当成忙）。
            const syncBusy = syncBusyRaw === true;
            const syncError = typeof syncErrorRaw === 'string' && syncErrorRaw !== '' ? syncErrorRaw : null;
            // ★★ task-182：抽取模型卡**自己的**保存提示（空串 = 还没保存过）。
            //   ★ 以前它跟二审那张卡**共用一份** `criticSave` ⇒ 改抽取模型也亮「二审已打开…」。
            //   ★ **挂在最后**：假 React 按**调用顺序**喂状态，插到中间会打乱前面 hook 的顺序（踩过的坑）。
            const [routeSave, setRouteSave] = useState('');
            /**
             * 把一次取数结果**落到状态里**（读路径与「写完再取一次」共用这一份）。
             *
             * @param {any} result readStateResponse 的结果。
             * @param {string} displayUrl 显示用的请求地址。
             */
            /**
             * 浮窗倒计时：每秒把 `left` 减一，到 0 自动关。
             *
             * ★ 为什么不用 `useEffect`：本面板的 React 是**按调用顺序**喂状态的假实现，
             *   多挂一个 hook 会打乱顺序（踩过的坑）。这里用 `setTimeout` + `setState` 自己做，
             *   不依赖任何 hook。
             * ★ 每条浮窗带 `seq`：新一轮弹窗会把旧的那条顶掉，旧计时器发现 seq 对不上就自己停，
             *   不会把新弹窗误关。
             */
            const scheduleGoalToastCountdown = () => {
                const tick = () => {
                    let stillMine = false;
                    let next = null;
                    setState((prev) => {
                        const toast = prev?.goalToast;
                        if (!toast) return prev ?? {};
                        if (toast.seq !== goalToastSeq) return prev; // 被新的顶掉了 → 不动
                        const left = Number(toast.left ?? 0) - 1;
                        if (left <= 0) {
                            return { ...prev, goalToast: null };
                        }
                        next = { ...toast, left };
                        stillMine = true;
                        return { ...prev, goalToast: next };
                    });
                    if (stillMine && next) {
                        setTimeout(tick, 1000);
                    }
                };
                setTimeout(tick, 1000);
            };
            /** 手动关掉浮窗（用户点「关闭」）。 */
            const dismissGoalToast = () => {
                goalToastSeq += 1; // 让在途的计时器失效
                setState((prev) => (prev ? { ...prev, goalToast: null } : prev ?? {}));
            };
            const applyResult = (result, displayUrl) => {
                if (!result || result.ok !== true) {
                    setState(null);
                    setFailure({
                        sessionId,
                        url: displayUrl,
                        status: result?.status ?? 0,
                        error: result?.error ?? null,
                        code: result?.code ?? '',
                        stage: result?.stage ?? 'request',
                    });
                    return;
                }
                if (!isPlainObject(result.data)) {
                    setState(null);
                    setFailure({
                        sessionId,
                        url: displayUrl,
                        status: result.status,
                        error: null,
                        code: '',
                        stage: 'shape',
                    });
                    return;
                }
                // ★ 目标变更浮窗（2026-11-06 用户口径）：
                //   「目标调整成功后前端出现『目标已调整』浮窗，约 3 秒倒计时自动关、也能手动关。」
                //   判定口径：**修订号变大**才算「调整成功」（不看谁改的、也不看是不是自己改的）。
                //   ★ 第一次读到（prevRev 为 0）不算变更 —— 那是进页面时的初次加载，弹窗会变成噪音。
                const prevRev = Number(lastGoalRevision.get(sessionId) ?? 0);
                const nextRev = Number(result.data?.revision ?? 0);
                const goalChanged = shouldAnnounceGoalChange(prevRev, nextRev);
                lastGoalRevision.set(sessionId, nextRev);
                // ★★★ 2026-12-05：投影比这次取数**更新**（修订号更大）⇒ 用投影那份。
                //   两条路会赛跑（挂载时取数 vs 订阅投影）：投影先到、取数响应后到 ⇒
                //   **旧数据会把新数据盖回去** ⇒ 面板又停在旧数字上（用户报障的那个病）。
                //   判据：**修订号更大的一份才算数**（修订号只增不减）。
                //   ★ 没有投影数据时（拿不到投影 / 投影还没推过）⇒ 下面这个就是空的
                //     ⇒ 行为与从前**逐条相同**。
                const live = goalProjectionLiveBySession.get(sessionId);
                // ★ 投影那份**只按修订号**跟取数那份比大小（口径一个字没改：修订号大的一份才算数）；
                //   但**盖的时候逐字段判空** —— 投影那份 `contract` 是 null 时
                //   **不许**把面板的契约打成空（那样面板会显示成「没有目标」）—— T59。
                const freshData = mergeGoalProjectionLive(result.data, live);
                // ★ 把这次**成功**取到的那份存进首屏缓存（按会话 id 存）。
                //   下次打开面板时 `useState(goalStateCache.get(sessionId) ?? null)` 直接拿到它 ⇒ 首屏就有内容。
                //   ★ 只在成功分支写：失败分支一个字都不动（失败时不清缓存 = 另一处语义改动，另开单）。
                goalStateCache.set(sessionId, freshData);
                // ★ 文案要带上「调成什么了」那句话（验收要求「目标已调整：<一句话>」）。
                //   取不到 objective（只改了验收条件 / 老账本没这个字段）就如实说「已更新」，
                //   **不许**编一句话出来。
                const objectiveText = typeof result.data?.contract?.objective === 'string'
                    ? result.data.contract.objective.trim()
                    : '';
                const goalSummary = objectiveText === ''
                    ? '（目标已更新）'
                    : (objectiveText.length > 40 ? `${objectiveText.slice(0, 40)}…` : objectiveText);
                const toastText = `目标已调整：${goalSummary}`;
                setState((prev) => ({
                    ...freshData,
                    // 没变更就沿用手上还没消失的那个（别把用户正要关的窗重置掉）。
                    goalToast: goalChanged
                        // ★ 秒数**只认常量**（GOAL_TOAST_SECONDS）：这里写死过 3，与横幅那套的 5
                        //   互相矛盾，真机上看起来像两个不同的功能。口径以常量那行注释为准。
                        ? { text: toastText, left: GOAL_TOAST_SECONDS, seq: ++goalToastSeq }
                        : (prev?.goalToast ?? null),
                }));
                if (goalChanged) scheduleGoalToastCountdown();
                setFailure(null);
            };
            /**
             * 重新取一次状态（写完欠账后调用）。
             *
             * ★ 为什么不用 useState 记「刷新序号」：那会给面板**多挂一个钩子**，
             *   而单测里的假 React 是**按调用顺序**给状态的（多一个就全错位）。
             *   直接重新取一次更直白，也不占钩子。
             *
             * @returns {Promise<void>}
             */
                const reloadState = async (refreshSeq = null, trigger = null, fresh = false) => {
                    if (sessionId === '') return;
                    const displayUrl = resolveStateRequestUrl();
                    // ★ 写完东西要立刻重新取 ⇒ **连在途的那条也不复用**（fresh）。
                    //   刷新信号那条路（带了序号 / 视图）⇒ 不 fresh（要跟别人共用同一条请求）。
                    const useFresh = fresh || (refreshSeq === null && trigger === null);
                    try {
                        // ★★ T4：走**按会话的取数仓库** ⇒ 与横幅 / 铃铛 / 进度条**共用同一份**。
                        //   `fresh` = 写完东西要立刻重新取 ⇒ **连在途的那条也不复用**。
                        const result = await getGoalState(sessionId, { fresh: useFresh, refreshSeq, trigger });
                        applyResult(result, displayUrl);
                        // ★★ t14（B2）：**老服务端**（`acceptanceProgress.rows` 缺）且回包被裁时
                        //   才补取全量 —— 新服务端下发了逐条勾选态，树不再依赖 entries，
                        //   不该为一个合计数字再拉一遍 5MB。
                        maybeFetchFullForTree(result);
                    } catch (error) {
                        applyResult(
                            { ok: false, status: 0, data: null, error, code: '', stage: 'request' },
                            displayUrl,
                        );
                    }
                };
            /**
             * 面板树**只在必要时**补取全量（t14 / B2）。
             *
             * ★★ 判据（三件事同时成立）：
             *   ① 回包被裁（`entriesTruncated === true`）；
             *   ② **服务端没有下发逐条勾选态字段**（`acceptanceProgress.hasRows !== true` ⇒ 老服务端）；
             *      ★ W10c：`rows: []` 是**权威答复**（契约里没有验收条）——不能当成「老服务端」，
             *        否则这类会话每次刷新都白拉一遍 5MB。
             *   ③ 还没取过全量。
             * ⇒ 才发一条 `{entryLimit: 0}`（用同一个常量触发源去重）。
             * ★ 新服务端有 rows 字段 ⇒ 树直接用服务端勾选态渲染 ⇒ **不补取**（省一次 5MB）。
             * ★ W10d：老服务端本来就不裁剪（`entriesTruncated` 不存在）⇒ 条件 ① 直接挡掉，
             *   不会「每次刷新都付全量」；只有「会裁剪但没 rows」的过渡版服务端才会补取一次，
             *   取完由 `readCachedGoalStateIsFull` 挡住后续重复拉取。
             *
             * @param {any} result 刚拿到的取数结果。
             * @returns {void}
             */
            const maybeFetchFullForTree = (result) => {
                if (sessionId === '') return;
                if (!isPlainObject(result?.data)) return;
                if (result.data.entriesTruncated !== true) return;
                const progress = readAcceptanceProgress(result.data.acceptanceProgress);
                // ★ 有逐条勾选态字段（哪怕是空数组）⇒ 树不依赖 entries ⇒ 不补取（t14 的关键收益）。
                if (progress?.hasRows === true) return;
                if (readCachedGoalStateIsFull(sessionId)) return;
                void loadAllEntries();
            };
            /**
             * 「加载全部」：把台账的**全量条目**取回来（服务端默认只回最近 N 条）。
             *
             * ★ 请求体带 `entryLimit: 0`（= 全量）—— 这是服务端约定的口径（T4）。
             * ★ 取回来的那份**进取数仓库**（标记 full）⇒ 别的组件看到的也是同一份全量。
             * ★ 触发源用**同一个常量对象** ⇒ 连点两次也只发一条请求（不会连点就多付一遍）。
             *
             * @returns {Promise<void>}
             */
            const loadAllEntries = async () => {
                if (sessionId === '') return;
                const displayUrl = resolveStateRequestUrl();
                try {
                    const result = await getGoalState(sessionId, {
                        entryLimit: 0,
                        trigger: GOAL_FULL_ENTRIES_TRIGGER,
                    });
                    applyResult(result, displayUrl);
                } catch (error) {
                    applyResult(
                        { ok: false, status: 0, data: null, error, code: '', stage: 'request' },
                        displayUrl,
                    );
                }
            };

            useEffect(() => {
                let cancelled = false;
                if (sessionId === '') {
                    setState(null);
                    // 没有会话 id → 请求**根本没发出去**（这本身就是最该显示出来的一条）。
                    setFailure({ sessionId: '', url: '', status: 0, error: null, code: '', stage: 'no-session' });
                    return () => { cancelled = true; };
                }
                // ★ 取数：**POST + JSON 请求体**（照抄 dsh-context 的写法）——
                //   没有查询字符串；会话 id 放在请求体里。
                //   显示用的**实际请求地址**（相对路径在 dsh-app://app/ 下会解析到自定义协议上）。
                const displayUrl = resolveStateRequestUrl();
                // ★★ T4：走**按会话的取数仓库** ⇒ 与横幅 / 铃铛 / 进度条**共用同一份**。
                getGoalState(sessionId)
                    .then((result) => {
                        if (cancelled) return;
                        applyResult(result, displayUrl);
                        // ★★★ t14（B2）：**只有老服务端**（没下发逐条勾选态）才补取全量 ——
                        //   新服务端有 `acceptanceProgress.rows` 时，树直接用服务端的勾选态渲染，
                        //   不再为一个合计数字拉一遍 5MB。判据集中在 `maybeFetchFullForTree`。
                        maybeFetchFullForTree(result);
                    });
                return () => { cancelled = true; };
            }, [sessionId]);

            // ★ 量一次台账容器的宽度 → 决定台账用四列还是三列（窄窗口合并「时间 / 修订」）。
            //   - 没有 DOM（测试环境 / SSR）→ 跳过，宽度保持 0 → 默认四列（不合并）；
            //   - 只**读**容器的可用宽度（clientWidth），**不写回**被量的那个元素
            //     → 不会形成「量到自己 → 写回去 → 再量到自己」的反馈环（对齐那边栽在这上面）；
            //   - 窗口尺寸变了（缩放）→ resize 时重算。
            useEffect(() => {
                if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
                const node = tableRef.current;
                if (!node) return undefined;
                const measure = () => {
                    const raw = Number(node.clientWidth);
                    const width = Number.isFinite(raw) && raw > 0 ? raw : 0;
                    setTableWidth((current) => (current === width ? current : width));
                };
                measure();
                window.addEventListener('resize', measure);
                return () => window.removeEventListener('resize', measure);
            }, []);

            // ★★★ 「设置」弹层里的**模型清单**：**打开设置时拉一次**（不要每次渲染都拉）。
            //   ★★ 2026-11-26 用户报障「设置页还没修好，模型相关的估计还是坏的」的根因：
            //     `setCatalog` **从来没被调用过** → 初始状态硬编码 `unavailable: true`
            //     → 主模型 / 兜底模型 / 思考强度三个下拉**永远禁用** + 永远显示「没读到 DSH 的模型清单」。
            //     服务端是好的（`GET api/dsh-goal-contract/model-catalog` 返回 {ok:true,providers:[…]}）——
            //     **设置页从来没去拉过**才是病根。
            //   ★ **有数据就必须是 `unavailable: false`**（否则下拉永远是禁用的，看着像功能坏了）。
            //   ★ **失败也要说清为什么**（notice 里带真实错误）—— 只写「读不到」下次又查不出原因。
            //   ★ **绝不能让面板崩**：整个 effect 全包 try/catch
            //     （本仓刚因为 effect 里抛错把整块面板搞成白屏过 —— 假 React 抓不到 effect 里的异常）。
            useEffect(() => {
                if (settingsOpen !== true) return undefined;
                let cancelled = false;
                const done = (next) => {
                    if (cancelled) return;
                    setCatalog(next);
                };
                const failed = (error) => {
                    done({
                        loaded: true,
                        options: [],
                        unavailable: true,
                        notice: `没读到 DSH 的模型清单：${safeText(error?.message ?? error)}`,
                    });
                };
                try {
                    fetch(MODEL_CATALOG_ROUTE_PATH, {
                        method: 'GET',
                        headers: { 'content-type': 'application/json' },
                    })
                        .then((response) => {
                            if (!response || response.ok !== true) {
                                const status = Number(response?.status ?? 0);
                                throw new Error(`服务端回了 HTTP ${status}`);
                            }
                            return response.json();
                        })
                        .then((payload) => {
                            const options = modelOptionsOf(payload);
                            done({
                                loaded: true,
                                options,
                                // ★ 关键：**有数据就必须是 false**（否则三个下拉永远是禁用的）。
                                unavailable: options.length === 0,
                                notice: options.length === 0 ? MODEL_CATALOG_EMPTY_NOTICE : '',
                            });
                        })
                        .catch(failed);
                } catch (error) {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    failed(error);
                }
                return () => { cancelled = true; };
            }, [settingsOpen]);

            // ★★★ 2026-12-05（用户报障「面板的里程碑数量跟进度条对不上」）：
            //   ★★ 面板以前**只在挂载时取一次数**（上面那个 effect）—— 目标在会话中途被改
            //     （删一条里程碑、勾一个验收点、目标被结案）面板就**停在旧数据**上，
            //     而输入框上方那条进度条是**订阅宿主投影**的 ⇒ 两边各说各话。
            //     （用户截图：面板「已完成 28/32」「46/57 点」 vs 进度条「24/29 项 · 33/33 点」。）
            //   ★ 现在面板也**订阅同一张投影**（事件驱动、**不轮询、不重试、不加任何定时器**）：
            //     契约/账本一变，面板就地更新 —— **不重开面板就同步**。
            //   ★ 写法照抄同步按钮那一段（`resolveGoalContractFace` + `subscribeGoalContractFace`）。
            //   ★ **不许在已有钩子中间插新钩子**（假 React 按**调用顺序**喂状态，
            //     插到中间会把后面所有状态错位 —— 踩过的坑）⇒ 这个 effect **追加在所有现有钩子之后**。
            //   ★ 拿不到投影就**保持现状**（不报错、不刷屏、不轮询；console 只 warn 一次）。
            useEffect(() => {
                if (sessionId === '') return undefined;
                let cancelled = false;
                let face = null;
                try {
                    face = resolveGoalContractFace(clientContext, props, sessionId);
                } catch {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    face = null;
                }
                if (!face) {
                    // ★ 降级：拿不到投影 ⇒ **保持现状**（面板继续用挂载时取到的那份）。
                    //   不报错、不刷屏（console 只 warn 一次）、不轮询、不重试。
                    warnGoalContractProjectionUnavailable(
                        `session.projections.faceOf("${GOAL_CONTRACT_PROJECTION_KEY}") 取不到（会话 ${sessionId}）`,
                    );
                    return undefined;
                }
                const applyView = (view) => {
                    if (cancelled) return;
                    if (!isPlainObject(view)) return;
                    const rev = Number(view.revision ?? 0);
                    // ★ 记下「投影给的这一份」（按会话 id）——
                    //   挂载时那次取数的响应后到时，要靠它判断「哪一份更新」（修订号更大才算数）。
                    // ★ 写进这张表时**顺手让它保持有界**（T59：从前只 set 不 delete ⇒ 内存只涨）。
                    //   口径照抄本仓已有写法：超上限淘汰**最久没动**的那条，**当前这条永不删**。
                    rememberGoalProjectionLive(sessionId, {
                        revision: Number.isFinite(rev) ? rev : 0,
                        contract: isPlainObject(view.contract) ? view.contract : null,
                        entries: Array.isArray(view.entries) ? view.entries : [],
                    });
                    // ★ **只更新契约 / 账本 / 修订号**（面板自己取过的那份 debts / queue / card … 不动）。
                    setState((prev) => {
                        const next = isPlainObject(prev) ? { ...prev } : {};
                        if (isPlainObject(view.contract)) next.contract = view.contract;
                        if (Array.isArray(view.entries)) next.entries = view.entries;
                        if (Number.isFinite(rev)) next.revision = rev;
                        // ★★★ t14（W6b）：**与进度条同一口径**同步这三个字段 ——
                        //   只换 `entries` 不换计数/完成度 ⇒ 「entries 是新窗口、提示是旧窗口」
                        //   那种自相矛盾（t12 在进度条上修过一次，面板这份是同一条毛病的另一半）。
                        //   ★ **视图带才换、没带保留**（不编造）。
                        if (Number.isFinite(Number(view.entryTotal))) next.entryTotal = Number(view.entryTotal);
                        if (typeof view.entriesTruncated === 'boolean') next.entriesTruncated = view.entriesTruncated;
                        if (isPlainObject(view.acceptanceProgress)) {
                            next.acceptanceProgress = readAcceptanceProgress(view.acceptanceProgress);
                        }
                        return next;
                    });
                };
                const unsubscribe = subscribeGoalContractFace(face, applyView, (seq, view) => {
                    // ★★ 2026-12-06（task-3）：收到**刷新信号**（`refreshSeq` 变了）⇒
                    //   走**现有那条**状态路由取数路径（`reloadState`）重新取一次数。
                    //   ★ 不轮询、不建任何定时器；取数失败也不重试（等下一次事件）。
                    //   ★ 取数回来后按**现有合并规则**更新界面
                    //     （applyResult → mergeGoalProjectionLive：修订号大的一份才算数）。
                    // ★★ T4：把**序号 + 那份视图**递进去 ⇒ 同一个信号只发一条请求。
                    reloadState(seq, view);
                });
                return () => { cancelled = true; unsubscribe(); };
            }, [sessionId]);

            // ★★ v5（0.5.0）/ t37：设置页那两张开关卡（插话开关 / 安全拦截）的**草稿**。
            //   ★ 这个钩子**追加在所有现有钩子之后**（假 React 按**调用顺序**喂状态 ——
            //     插到中间会把后面所有状态错位，踩过的坑）。
            //   ★ 草稿只存「**与已存值不同**的那些键」⇒ 服务端那份晚到也能自动显示最新已存值。
            //   ★ `busy` = 正在保存哪张卡；`texts` = 每张卡各自的提示（已保存 / 失败原因）。
            const [toggleUi, setToggleUi] = useState({ draft: {}, busy: '', texts: {} });

            // ★ 这一份**容错**：假 React 的单测有时按**固定长度**喂状态（喂不到的那几格是 undefined）
            //   ⇒ 这里不许直接摸 `toggleUi.xxx`（会炸）。
            const toggleUiSafe = isPlainObject(toggleUi) ? toggleUi : {};
            const toggleDraft = isPlainObject(toggleUiSafe.draft) ? toggleUiSafe.draft : {};
            const toggleBusy = String(toggleUiSafe.busy ?? '');
            const toggleTexts = isPlainObject(toggleUiSafe.texts) ? toggleUiSafe.texts : {};

            // ★ 勾一个开关：**只改草稿**，不发请求（跟二审那张卡一个套路：改完点「保存」才落盘）。
            const setInjectionToggle = (key, value) => {
                setToggleUi((prev) => {
                    const base = isPlainObject(prev) ? prev : {};
                    const draft = isPlainObject(base.draft) ? base.draft : {};
                    return { ...base, draft: { ...draft, [key]: value === true } };
                });
            };

            // ★ 保存某一张卡的开关 —— **走现有那条按类开关的写回通道**（POST injection-toggles）。
            //   ★ 服务端回的是**整张表**（它写完盘又从文件里读了一遍）⇒ 界面显示的就是存下来的那份。
            const saveInjectionToggles = async (cardId) => {
                const card = INJECTION_TOGGLE_CARDS.find((one) => one.id === cardId);
                if (!card) return;
                const saved = isPlainObject(state?.injectionToggles) ? state.injectionToggles : {};
                const changed = {};
                let count = 0;
                for (const row of card.rows) {
                    const next = injectionToggleValue(saved, toggleDraft, row.key);
                    const current = saved[row.key] === undefined ? true : saved[row.key] !== false;
                    if (next === current) continue;
                    changed[row.key] = next;
                    count += 1;
                }
                if (count === 0) {
                    setToggleUi((prev) => {
                        const base = isPlainObject(prev) ? prev : {};
                        const texts = isPlainObject(base.texts) ? base.texts : {};
                        return { ...base, texts: { ...texts, [cardId]: '没有改动（不用保存）' } };
                    });
                    return;
                }
                setToggleUi((prev) => {
                    const base = isPlainObject(prev) ? prev : {};
                    const texts = isPlainObject(base.texts) ? base.texts : {};
                    return { ...base, busy: cardId, texts: { ...texts, [cardId]: '保存中…' } };
                });
                try {
                    const response = await fetch(
                        INJECTION_TOGGLES_ROUTE_PATH,
                        buildInjectionTogglesRequestInit(changed),
                    );
                    const payload = response && typeof response.json === 'function' ? await response.json() : null;
                    if (!response || response.ok !== true) {
                        const code = String(payload?.error ?? '').trim();
                        setToggleUi((prev) => {
                            const base = isPlainObject(prev) ? prev : {};
                            const texts = isPlainObject(base.texts) ? base.texts : {};
                            return {
                                ...base,
                                busy: '',
                                texts: { ...texts, [cardId]: describeInjectionTogglesError(code, payload?.reason) },
                            };
                        });
                        return;
                    }
                    // ★★ 写完的真相 = 服务端回的那张表（它刚从文件里读回来）：
                    //   面板把它写进 state ⇒ 界面上显示的就是**存下来的**那份（刷新也不丢）。
                    const table = isPlainObject(payload?.injectionToggles) ? payload.injectionToggles : {};
                    setState((prev) => (isPlainObject(prev) ? { ...prev, injectionToggles: { ...table } } : prev));
                    // ★ 草稿里已经落盘的那些键**清掉** ⇒ 界面回到「以服务端存的那份为准」。
                    setToggleUi((prev) => {
                        const base = isPlainObject(prev) ? prev : {};
                        const draft = isPlainObject(base.draft) ? base.draft : {};
                        const next = { ...draft };
                        for (const key of Object.keys(changed)) delete next[key];
                        const texts = isPlainObject(base.texts) ? base.texts : {};
                        return { ...base, busy: '', draft: next, texts: { ...texts, [cardId]: '已保存' } };
                    });
                } catch {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    setToggleUi((prev) => {
                        const base = isPlainObject(prev) ? prev : {};
                        const texts = isPlainObject(base.texts) ? base.texts : {};
                        return { ...base, busy: '', texts: { ...texts, [cardId]: describeInjectionTogglesError('network') } };
                    });
                }
            };

            // 渲染体单独抽出来：GoalPanel 整体包 try/catch 时，它就是那个「被包的核」。
            // 钩子（useState / useEffect）**留在 GoalPanel 里**，不放进这个函数。
            const renderPanel = (props, sessionId, state, failure) => {
                const contractView = formatContractView(state ?? {});
                // ★★ t3（审批卡片）：越界「待你拍板」—— 面板据此显示那张卡（**只有两个选项**）。
                const approvalCard = formatApprovalCard(state?.approvalPending);
                // ★★ t84：未完结事项（新想法）（**只读展示**：本任务不加写接口）。
                const ideaQueue = formatIdeaQueue(state?.queue);
                // ★ 「已完成的目标」：按目标分组（默认折叠，展开才看细节）。
                const completedGoalGroups = buildCompletedGoals(state?.entries ?? []);
                // ★ 验收条件的勾选态（append-only：最后一条 accept 记录说了算）。
                //   ★ 2026-11-09 P0-3a：先捞「当前验收项文本」，再归约 ——
                //     归约必须拿到当前文本才能做比对，否则 amend 后旧 ✅ 会按序号长到新条目上。
                // ★★ t83：验收是「条目 + 里程碑」两层 —— 渲染用两层视图（标题行 + 子里程碑）。
                const acceptanceEntries = Array.isArray(contractView.acceptanceItems) ? contractView.acceptanceItems : [];
                // ★★ 队列展示区：没销掉的记录（用户原话「队列里销不掉的记录，用户在界面上看不见」）。
                //   ★ **只读**：从账本条目自己算，不另取数、不另发请求。
                //   ★ 台账那边**一个字都没动**（LEDGER_HIDDEN_KINDS 原样）——
                //     失败记录不是「目标变更」，它该出现在**队列自己的展示区**。
                const queueFailureNotice = formatQueueFailureNotice(state?.entries ?? []);
                // ★★ 已结案的验收（与服务端 reduceAcceptanceState 同一把尺）：
                //   已结案的条目**不再计入「进行中」**，另用一句话说清「另有 N 条已随目标结案」。
                const closedAcceptanceNotice = formatClosedAcceptanceNotice(
                    state?.entries ?? [],
                    acceptanceEntries,
                );
                const acceptanceChecks = reduceAcceptanceChecks(state?.entries ?? [], acceptanceEntries);
                // ★★ t56：**勾不上诊断**（被拒的验收条目 → 徽标 + 为什么 + 三个下一步）。
                //   数据源是账本里那些 `kind='reject'` 的记录（拒因 + 退出码 + 验收原文）——
                //   **只读**，不另取数、不另发请求。
                const rejectDiagnoses = reduceRejectDiagnoses(state?.entries ?? [], acceptanceEntries);
                // ★★ t56：**正式偏差单**（补证锁死时的正式出口）—— 与欠账/待定**同一列**。
                const dashboardDeviations = reduceDeviationRows(state?.entries ?? [], { now: Date.now() });
                // ★★★ 唯一真相源（2026-11-26 用户报障「数出来 6、数字说 7」的修法）：
                //   树上的每一个勾、树底下的计数、输入框上方那条的「N/M 项 · K/L 点」
                //   全部由这一个函数算出来 —— 同一份数据、同一套判定。
                // ★★★ 2026-12-05（用户报障「面板的里程碑数量与进度条对不上」）：
                //   面板与进度条的**四个读数**全部来自这一个函数（formatAcceptanceCounts）——
                //   同一把尺（已结案的验收条目**两边都不计**）⇒ 四个数必然相等。
                //   ★ 修之前面板自己内部就有两把尺：「条数」用 activeAcceptance（剔已结案）、
                //     「点数」用 formatAcceptanceProgressView 的**全量**（不剔已结案）。
                // ★★ 2026-12-05（task-53）：**树也只画这个函数给的 rows**（已剔已结案）——
                //   「树上画出来的」与「读出来的数」永远是同一批（每行仍带**契约里的原始 index**）。
                const acceptanceCounts = formatAcceptanceCounts(
                    state?.contract ?? null,
                    state?.entries ?? [],
                    state?.acceptanceProgress,
                );
                // ★ 已结案的条目**不计入「已完成」**（没结案时与从前**逐条相同**）。
                const acceptanceDone = acceptanceCounts.doneItems;
                /**
                 * 勾上 / 取消勾一个验收条件（**只往账本追加一条记录**，绝不改历史）。
                 *
                 * ★★ 2026-11-09（修「勾了刷新又变回未勾」）：请求体里的 `text` **只是诊断线索**，
                 *   **不是权威** —— 服务端（state-route 的 handleAcceptanceWrite）一律按账本里的
                 *   **当前契约 acceptance[index]** 取原文写入，客户端传什么都不采信。
                 *   原因：读侧归约（reduceAcceptanceChecks）要求 `accept.text` 与当前契约
                 *   **逐字一致**才算已勾选；而这里手里的 text 是**渲染那一刻**的文本，可能差一个
                 *   空格 / 标点，也可能是 amend 之前的旧版本 —— 按它写回就会「写进去了却归约不上」。
                 *   ★ 所以别在这里「修」文本一致性：真相在服务端，客户端只负责表达「第几条、勾没勾」。
                 *   （传 text 仍有用：两边不一致时服务端会记一条 debug 日志，便于诊断契约漂移。）
                 *
                 * @param {number} index 验收项序号。
                 * @param {string} text 那条验收条件（仅诊断用，服务端不采信）。
                 * @param {boolean} checked 勾没勾。
                 * @returns {Promise<void>}
                 */
                const toggleAcceptance = async (index, text, checked, milestoneId = '') => {
                    try {
                        const response = await fetch(STATE_ROUTE_PATH, {
                            method: 'POST',
                            headers: { 'content-type': 'application/json' },
                            body: JSON.stringify({
                                op: 'acceptance',
                                sessionId,
                                index,
                                text,
                                checked,
                                // ★★ t83：勾**某一个里程碑**时带上它的 id（服务端按契约核对）。
                                ...(milestoneId === '' ? {} : { milestone: milestoneId }),
                            }),
                        });
                        const data = await response.json();
                        if (!response.ok || data?.ok !== true) {
                            setState((prev) => ({
                                ...(prev ?? {}),
                                acceptanceError: `勾选没存上：${safeText(data?.message ?? data?.error ?? '服务端拒绝了')}`,
                            }));
                            return;
                        }
                        setState((prev) => ({
                            ...(prev ?? {}),
                            acceptanceError: '',
                            // 本地先记上（账本条目追加进去）—— 刷新后会从账本读回来（append-only）。
                            entries: [...(prev?.entries ?? []), data.entry],
                        }));
                        // ★★ t21：写成功后**立刻重新取一次**（fresh）——
                        //   从前写完**只**把新条目塞进本地 entries（不重取）⇒ 面板读数 / 勾选态
                        //   停在旧值（早期 accept 还在 200 条窗口外 ⇒ 本地归约也算不出来）
                        //   ⇒ 用户看到的是「点了没反应」，**必须刷新页面**才变（报障的那个病）。
                        //   ★ 走 getGoalState（fresh ⇒ 连在途那条也不复用）⇒ **只发一条**读请求，
                        //     取数仓库（横幅 / 进度条 / 面板共用那一份）也跟着更新。
                        //   ★ 服务端那份完成度是按**全量** entries 算的 ⇒ 唯一的真相源
                        //     （本地归约看不到被裁掉的早期 accept ⇒ 算不出真值）。
                        //   ★ **局部**并进面板状态（不整份替换）—— 回包里没给的字段留着面板那份。
                        const refreshed = await getGoalState(sessionId, { fresh: true });
                        if (refreshed?.ok === true && isPlainObject(refreshed.data)) {
                            setState((prev) => ({ ...(prev ?? {}), ...pickGoalStateFields(refreshed.data) }));
                        }
                    } catch (error) {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        setState((prev) => ({
                            ...(prev ?? {}),
                            acceptanceError: `勾选没存上：${safeText(error?.message ?? error)}`,
                        }));
                    }
                };
                /**
                 * 在审批卡上拍板（**只有两个选项**：加进契约 / 不许）。
                 *
                 * ★ ★ 绝不给「就放过这一次」这一档：给了它，人一旦觉得「看起来没事」就会点，
                 *   点成习惯后契约就形同虚设。只有这两个，每次点击要么让契约更准、要么守住它。
                 *
                 * @param {string} choice 选项 id（`add-to-contract` / `not-allowed`）。
                 * @returns {Promise<void>}
                 */
                const decideApproval = async (choice) => {
                    try {
                        const response = await fetch(STATE_ROUTE_PATH, buildApprovalDecisionRequestInit(
                            sessionId,
                            choice,
                            approvalCard?.allowEntry ?? '',
                        ));
                        const data = await response.json();
                        if (!response.ok || data?.ok !== true) {
                            setState((prev) => ({
                                ...(prev ?? {}),
                                approvalError: `拍板没存上：${safeText(data?.message ?? data?.error ?? '服务端拒绝了')}`,
                            }));
                            return;
                        }
                        setState((prev) => ({ ...(prev ?? {}), approvalError: '' }));
                        // ★ 重新取一次状态（待拍板那张卡已被服务端吃掉 → 面板上的卡片消失）。
                        await reloadState();
                    } catch (error) {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        setState((prev) => ({
                            ...(prev ?? {}),
                            approvalError: `拍板没存上：${safeText(error?.message ?? error)}`,
                        }));
                    }
                };
                // ★ 台账三步走：① 整理成行（带来源信息）→ ② **倒序**（最新在上）
                //   → ③ 按筛选档过滤（只影响显示，不重新取数）。
                // ★★ 2026-11-06 用户反馈：台账里混进了大量**简报 / 开工前提醒**（kind=brief），
                //   真正的目标修订被淹掉，翻半天找不到。台账只放「目标变更」：
                //   brief 这类过程性记录不属于变更，默认整档隐藏。
                // ★★ 2026-11-25 用户口径：台账**只记录目标和里程碑的变化**（白名单）。
                //   原话：「最近做什么改成目标和里程碑变更台账，并且只记录目标和里程碑的变化，其他的不记录。」
                //   ★ 黑名单（旧做法）漏掉的 `ack-gate-armed` / `capture-sample` / `action` 曾直接显示在台账里，
                //     用户看到的是「11-25 13:43 · 技术原文」这种他根本不该看的东西。
                //     白名单从根上解决：不在名单里 = 一律不显示，将来新增的 kind 也默认不显示。
                const ledgerEntries = (state?.entries ?? []).filter(
                    (entry) => LEDGER_VISIBLE_KINDS.has(String(entry?.kind ?? '')),
                );
                const timeline = sortLedgerRowsNewestFirst(
                    formatTimelineRows(ledgerEntries, state?.sources),
                );
                const visibleRows = filterLedgerRows(timeline, ledgerFilter);
                // ★★ t12：**裁剪提示** —— 服务端只回最近 N 条时告诉用户一共多少条。
                //   ★ 老服务端（没有 `entriesTruncated`）⇒ 空串 ⇒ 界面与从前**一模一样**。
                //   ★ N 是**回包窗口**（不是台账可见行数：台账还会按白名单再过滤一遍）。
                //   ★ 已经是全量请求却还被裁 ⇒ 撞上服务端硬上限，文案与按钮都会变。
                // ★★ t12（finding 11）：是不是「已经全量、还被裁」（撞服务端硬上限）。
                const ledgerIsAtHardLimit = Array.isArray(state?.entries)
                    && state.entries.length >= PANEL_ENTRY_HARD_LIMIT;
                const ledgerTruncationNotice = formatLedgerTruncationNotice(state, {
                    shown: Array.isArray(state?.entries) ? state.entries.length : 0,
                    isFull: readCachedGoalStateIsFull(sessionId) || ledgerIsAtHardLimit,
                });
                // ★ 台账里混了几个会话的记录（混了才提醒，单会话不显示这行）。
                const scope = formatLedgerScope(visibleRows);
                // 二审设置（**顶部常驻卡片**，默认展开）。
                const critic = formatCriticCard(state?.critic);
                // ★★ task-176：设置页那几条状态提示的判据（**全部**来自状态路由的载荷）。
                //   ① 抽取模型**还没单独配过**（仍跟着二审主模型）⇒ 那张卡上方给一句。
                const routeExtractFollows = routeExtractFollowsCritic(state?.critic);
                //   ② 二审「最近一次没有评审」⇒ 二审那张卡上给一句人话（四个原因各一句）。
                const unreviewedNote = criticUnreviewedNoteOf(state);
                // ★★ task-178：引导卡上那个跳转按钮**已经删了** ⇒ 也不再有「给那张卡加一句高亮」这档事。
                // 二审输入框里的草稿值（没改过就用服务端给的值）。
                const criticInput = criticDraft ?? {
                    provider: critic.provider,
                    model: critic.model,
                    reasoningEffort: critic.reasoningEffort,
                    fallback: { ...critic.fallback },
                    // ★★ task-182：草稿里**带上审法**（enabled）——
                    //   ① 卡片上「怎么审」那二选一跟草稿走（点一下只改草稿，没保存前不发请求）；
                    //   ② 点「保存」时请求体里带上它（服务端白名单里有 enabled）⇒ 存的与显示的同一个值。
                    enabled: critic.enabled,
                    // ★ `rounds`（二审节流）**已下线**（2026-12-04「去掉冷静期」）：判定不看它，
                    //   面板上那个输入框也删了。**这里还带着它**是因为服务端的写接口要求
                    //   请求体里必须有 `rounds`（少一个键 ⇒ 400 拒收）—— 带着当前值原样发过去即可。
                    rounds: critic.rounds,
                    // ★ 二审的**单次超时**（毫秒）—— 面板上那个「超时」输入框。
                    timeoutMs: critic.timeoutMs,
                    // ★★ t23：路由抽取（目标卡抽取）那一路 —— **独立**的一组。
                    routeExtract: { ...critic.routeExtract },
                };
                // ★★ t23：改「路由抽取模型」那一路（来源 / 服务商 / 模型）。
                //   ★ 只动 routeExtract 这一组，**不碰**二审那组（两组互不影响）。
                const updateRouteExtract = (patch) => {
                    setCriticDraft({
                        ...criticInput,
                        routeExtract: { ...criticInput.routeExtract, ...patch },
                    });
                };
                // ★ 二审输入框的三个动作（改路线 / 改轮数 / 保存）。
                const updateCriticRoute = (patch) => {
                    setCriticDraft({ ...criticInput, ...patch });
                };
                const updateCriticFallback = (patch) => {
                    setCriticDraft({ ...criticInput, fallback: { ...criticInput.fallback, ...patch } });
                };
                const updateCriticModel = (event) => {
                    const value = safeText(event?.target?.value ?? '');
                    setCriticDraft({ ...criticInput, model: value });
                };
                // ★★ task-182（用户报障「审法点一下就自动保存」）：点「怎么审」的选项**只改本地草稿** ——
                //   **不发请求**（以前点一下就直接写盘，用户还没看清就存了）。
                //   要落盘得点这张卡的「保存」按钮（保存时请求体带上草稿里的 enabled）。
                const updateCriticEnabled = (value) => {
                    setCriticDraft({ ...criticInput, enabled: value === true });
                };
                // ★★ 2026-12-04：改「单次超时」—— 输入框给的是**秒**，存的是**毫秒**。
                //   ★ 旧的那个「轮数」输入框与它的 `onRounds` **已删**（二审节流下线，
                //     轮数不再参与任何判定 ⇒ 留着只会让人以为改它有用）。
                const updateCriticTimeout = (event) => {
                    const seconds = Number(event?.target?.value ?? 0);
                    const ms = Math.round(seconds * 1000);
                    setCriticDraft({
                        ...criticInput,
                        timeoutMs: Number.isFinite(ms) && ms > 0 && ms <= CRITIC_CONFIG_MAX_TIMEOUT_MS
                            ? ms
                            : CRITIC_CONFIG_DEFAULT_TIMEOUT_MS,
                    });
                };
                const toggleCritic = () => setCriticOpen((value) => value === true ? false : true);
                // ★★ task-182：保存二审设置。
                //   · `channel` = 'critic'（二审那张卡）/ 'route'（抽取模型那张卡）——
                //     提示状态与提示文案**按卡片分开**（以前两张卡共用一份 ⇒ 改抽取模型也亮「二审已打开…」）。
                //   · 审法（enabled）以**服务端回包**为准 ⇒ 界面显示的与服务端存的同一个值（不回退）。
                const saveCriticConfig = async (config, channel = 'critic') => {
                    const setSaveText = channel === 'route' ? setRouteSave : setCriticSave;
                    try {
                        const response = await fetch(
                            CRITIC_CONFIG_ROUTE_PATH,
                            buildCriticConfigRequestInit(config),
                        );
                        if (!response || response.ok !== true) {
                            // ★★ t28：把服务端回的**错误码**读出来（别再一律显示「服务端拒绝了」）。
                            let code = '';
                            try {
                                const body = await response.json();
                                code = String(body?.error ?? body?.code ?? '').trim();
                            } catch {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                                code = '';
                            }
                            setSaveText(criticSaveErrorText(code));
                            return;
                        }
                        // ★★ t32：保存成功后**把服务端存好的值写回本地 state**（失败路径不走这里 ✓）。
                        //   服务端回的是 `{ ok: true, critic: { ...next } }` —— 那一组才是真相。
                        let saved = null;
                        try {
                            const body = await response.json();
                            // ★ 服务端回 `{ ok: true, critic: { ...next } }`；也有老服务端直接回那一组值的 —— 两种都认。
                            saved = isPlainObject(body?.critic)
                                ? body.critic
                                : (isPlainObject(body) && Object.prototype.hasOwnProperty.call(body, 'enabled') ? body : null);
                        } catch {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            saved = null;
                        }
                        // ★★ task-181（用户报障「保存了看着像没反应」）：成功提示**说清现在是什么档位**。
                        //   ★ 这句**必须等 saved 解析完再写**（写在解析前 ⇒ 拿不到 enabled，只能说「已保存」）。
                        //   · enabled === true  → 二审开着（每次验收多调一次模型复核）
                        //   · enabled === false → 二审关着（只用代码核对，不调模型）
                        //   · 拿不到 enabled（老服务端 / 形状变了）⇒ 退化成一句「已保存」（**不许空白**）。
                        const savedEnabled = saved === null
                            ? null
                            : (saved.enabled === true ? true : (saved.enabled === false ? false : null));
                        // ★★ task-182：抽取模型卡**说自己的话**（不许亮二审那句）。
                        if (channel === 'route') {
                            const route = isPlainObject(saved?.routeExtract)
                                ? saved.routeExtract
                                : (isPlainObject(config?.routeExtract) ? config.routeExtract : null);
                            const routeProvider = typeof route?.provider === 'string' ? route.provider.trim() : '';
                            const routeModel = typeof route?.model === 'string' ? route.model.trim() : '';
                            const routeName = routeProvider === ''
                                ? routeModel
                                : (routeModel === '' ? routeProvider : `${routeProvider}/${routeModel}`);
                            setSaveText(routeName === '' ? '已保存：抽取模型' : `已保存：抽取模型改为 ${routeName}`);
                        } else {
                            setSaveText(savedEnabled === true
                                ? '已保存：二审已打开，每次验收会多调一次模型复核'
                                : (savedEnabled === false
                                    ? '已保存：二审已关掉，只用代码核对，不调模型'
                                    : '已保存'));
                        }
                        if (saved !== null) {
                            setState((prev) => (prev && typeof prev === 'object'
                                ? {
                                    ...prev,
                                    critic: {
                                        ...(isPlainObject(prev.critic) ? prev.critic : {}),
                                        ...saved,
                                    },
                                }
                                : (prev ?? {})));
                            // ★★ task-182（用户报障「保存后界面回退显示旧的审法」）：
                            //   界面显示的审法必须与服务端回包（body.critic.enabled）**一致**。
                            //   · 回包带 enabled ⇒ 以它为准（上面那次合并 + 下面那次草稿回写都是它）。
                            //   · 回包**没带** enabled ⇒ 不知道服务端存成什么样 ⇒ 老实重新拉一次 state
                            //     （别停在旧值上 —— 那正是「磁盘是新的、界面显示旧的」那个病）。
                            if (savedEnabled === null) {
                                await reloadState();
                            }
                        } else {
                            // ★ 响应里没带新值（老服务端 / 形状变了）→ 老实重新拉一次 state（面板已有这条路径）。
                            await reloadState();
                        }
                        // ★★ task-182：保存成功后**草稿回写服务端存好的那份** ——
                        //   · 审法（enabled）以服务端为准 ⇒ 界面显示的与服务端存的**同一个值**（不回退）。
                        //   · **另一张卡**的草稿原样留着 ⇒ 两张卡互不影响（以前是整个草稿一起清掉）。
                        setCriticDraft((prev) => {
                            if (!isPlainObject(prev)) return null;
                            const next = { ...prev };
                            if (channel === 'route') {
                                // ★ 抽取模型卡保存 ⇒ **只**换掉抽取模型那一组；二审那组的草稿原样留着。
                                const route = isPlainObject(saved?.routeExtract) ? saved.routeExtract : null;
                                if (route !== null) {
                                    next.routeExtract = {
                                        ...(isPlainObject(next.routeExtract) ? next.routeExtract : {}),
                                        ...route,
                                    };
                                }
                                return next;
                            }
                            // ★ 二审卡保存 ⇒ 二审那一组换成服务端存好的那份。
                            if (isPlainObject(saved)) {
                                if (typeof saved.provider === 'string') next.provider = saved.provider;
                                if (typeof saved.model === 'string') next.model = saved.model;
                                if (typeof saved.reasoningEffort === 'string') next.reasoningEffort = saved.reasoningEffort;
                                if (isPlainObject(saved.fallback)) next.fallback = { ...saved.fallback };
                                if (Number.isFinite(Number(saved.rounds))) next.rounds = Number(saved.rounds);
                                if (Number.isFinite(Number(saved.timeoutMs))) next.timeoutMs = Number(saved.timeoutMs);
                            }
                            if (typeof saved?.enabled === 'boolean') next.enabled = saved.enabled;
                            else next.enabled = undefined;
                            return next;
                        });
                    } catch (error) {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        setSaveText(`保存失败：${safeText(error?.message ?? error)}`);
                    }
                };

                // ★ 2026-11-07：接收可选 patch（二审「总开关」用它只改 enabled，不动其它字段）。
                const submitCritic = (patch) => saveCriticConfig(
                    patch && typeof patch === 'object' ? { ...criticInput, ...patch } : criticInput,
                );
                // ★★ task-182：抽取模型卡的保存 —— **只写它自己那一路**（routeExtract），
                //   提示也走它自己的（routeSave），不再借用二审那张卡的状态与文案。
                //   ★ 刻意**不带 enabled**（审法）：审法归二审那张卡的「保存」管，两张卡互不越界。
                const saveRouteExtract = () => saveCriticConfig({
                    provider: critic.provider,
                    model: critic.model,
                    reasoningEffort: critic.reasoningEffort,
                    fallback: { ...critic.fallback },
                    rounds: critic.rounds,
                    timeoutMs: critic.timeoutMs,
                    routeExtract: criticInput.routeExtract,
                }, 'route');
                // 原生目标（DSH goals 服务）状态：没有就整段不渲染。
                const native = formatNativeGoalStatus(state?.nativeGoal);
                // ★ 看板目标状态（进行中 / 已完成 / 已暂停）：账本归约 + 原生侧反向同步。
                const goalStatus = formatGoalStatus(state?.goalStatus);
                // 会话级同步开关（按钮四态 + 页签里那一句说明）。
                // ★ 面板也要能说真话（t3）：开关开着、但 DSH 原生目标已经不在了 ⇒ 第四态「同步丢了」。
                //   第 5 个参数（同步现场）**只在「确实知道原生目标在不在」时才传**：
                //   · state 为 null（首屏还没取到数）⇒ **不传**。此时若传 `{ nativeGoal: undefined }`，
                //     键仍在、值为 undefined ⇒ 判定器会判成「同步丢了」= 假报（不知道 ≠ 没了）。
                //   · state 在、但没有 nativeGoal 这个键 ⇒ 同样不传（键不在 = 不知道）。
                //   · state 在、nativeGoal 键在（服务端：有值给对象、没有给 null）⇒ 传，判定器据此算第四态。
                const syncNativeGoalKnown = state
                    && Object.prototype.hasOwnProperty.call(state, 'nativeGoal')
                    && (state.nativeGoal === null || isPlainObject(state.nativeGoal));
                // ★★★ 0.5.3 真机修复（t24）：面板的徽标与按钮**用同一个判定器、同一份输入**——
                //   把账本条目（state.entries）也递进去，判定器据此认出「申请完成、等你确认」；
                //   「已完成」只认账本归约状态（nativeSync.goalState）。面板与输入框左侧那颗按钮
                //   从此不会一个说「已完成」一个说「进行中」。
                const sync = formatSyncButtonState(
                    state?.nativeSync,
                    false,
                    null,
                    null,
                    {
                        ...(syncNativeGoalKnown ? { nativeGoal: state.nativeGoal } : {}),
                        ...(Array.isArray(state?.entries) ? { entries: state.entries } : {}),
                        // ★★★ t32 中-4：服务端全量权威标志（有它就不扫可能被裁剪的 entries）。
                        ...(typeof state?.completionPending === 'boolean' ? { completionPending: state.completionPending } : {}),
                    },
                );

                // ★★ 2026-11-24：取数失败**不再抢整页**（老式的「失败卡」整块撤了 ——
                //   它就是用户说的「旧界面」那一套：一张卡片把整页顶掉）。
                //   诊断改成**仪表盘上方的一行小字**（panel-load-error）：
                //   说清三件事：① 会话 id 有没有 ② 请求发没发出去 ③ 状态码/错误文本。
                //   ★ 诊断内容一个字没少（还是 formatLoadFailureDetails 算出来的），
                //   只是不再画成「整页失败卡」。
                const loadFailureDetail = failure !== null ? formatLoadFailureDetails(failure) : null;

                // ★ 台账的**列模型**：宽 → 四列（时间 / 修订 / 为什么改 / 改成什么）；
                //   窄 → 「时间 / 修订」并成一列（外部输入第 6 条：四列要能压缩）。
                const columns = ledgerTableColumns(tableWidth);
                // 没有契约 → 草稿态（**空状态**：虚线框，不是一行光秃秃的文字）。
                const draft = contractView.hasContract
                    ? null
                    : formatDraftView({ sessionId, suggestion: resolveSuggestion(props) });

                // ── ① 顶部状态徽标行（**不是卡片**：就一行胶囊） ─────────────────────────
                //   一眼看清：修订了几次 / 二审开没开 / 同步了没有 / 引擎什么状态。
                //
                // ★★ 2026-11-24 用户报障：「你现在是新旧两套 UI 界面了」。
                //   这一整排**不再渲染**：顶部通栏（三列仪表盘）已经是主视图，
                //   老徽标行叠在它上面 = 用户说的「两套 UI」。
                //   ★ **变量的定义保留**（产物里要有这一行，client-boot 的断言靠它），
                //     只是**不再挂到渲染树上**。
                const statusBlock = h('div', {
                    'data-role': 'status-badges',
                    style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '0' },
                },
                    h('div', {
                        className: 'gb-badges',
                        style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', minWidth: '0' },
                    },
                        // ★ 2026-11-23 用户反馈「新旧两套 UI」：目标状态（进行中/已完成/已暂停）
                        //   已经由顶部通栏的状态点 + 文字承载（`.panel-dashboard-status`），
                        //   这里原来是同一句话的第二份（徽章「已完成」+ 上方状态点），故摘掉这一枚。
                        //   ★ 2026-11-24：剩下三枚（修订次数 / 二审开关 / 引擎状态）随整排一起撤。
                        h('span', { key: 'revision', style: badgeStyle },
                            contractView.revision > 0 ? `修订 ${contractView.revision} 次` : '未声明目标'),
                        h('span', {
                            key: 'critic',
                            style: {
                                ...badgeStyle,
                                color: critic.available && critic.enabled
                                    ? 'var(--dsw-alias-state-success-primary)'
                                    : 'var(--dsw-alias-label-tertiary)',
                            },
                        }, critic.available ? `二审${critic.enabled ? '开启' : '关闭'}` : '二审未启用'),
                        native.hasState
                            ? h('span', { key: 'engine', style: badgeStyle }, native.text)
                            : null));
                // ★ 同步徽标（第四态「同步丢了」）**单独抽出来** —— 它不是老徽标行的一部分：
                //   输入框左侧的同步按钮上本来就是警告三角（图形那一半），
                //   这里保留的是**文字**那一半（已同步 / 未同步 / 同步丢了 / 无法同步）。
                //   2026-11-24 起它挪到「契约详情」页顶部（不再占主视图的一行）。
                // ★★★ 0.5.3 真机修复（t24）：面板这枚徽标的**文案与配色**也改成跟按钮同一套状态值
                //   （以前只认 synced / lost / unavailable 三种，其余全写成「未同步」——
                //    于是「已完成 / 等你确认完成 / 同步已暂停」在面板上全被说成「未同步」，
                //    而且 done 还是绿色成功色 ⇒ 与输入框左侧按钮两套说法）。
                const syncBadgeText = sync.state === 'synced'
                    ? '已同步'
                    : (sync.state === 'done'
                        ? '已完成'
                        : (sync.state === 'awaiting'
                            ? '等你确认完成'
                            : (sync.state === 'paused'
                                ? '同步已暂停'
                                : (sync.state === 'lost'
                                    ? '同步丢了'
                                    : (sync.state === 'unavailable' ? '无法同步' : '未同步')))));
                const syncBadgeWarn = sync.state === 'lost' || sync.state === 'awaiting' || sync.state === 'paused';
                const syncBadge = h('span', {
                    key: 'sync',
                    style: {
                        ...badgeStyle,
                        // ★ 第四态「同步丢了」/ 等你确认 / 已暂停 走**警告色** —— 不许再是绿的「已同步」
                        //   （按钮那处早就是警告三角了，面板这处不能两套说法）。
                        color: syncBadgeWarn
                            ? 'var(--dsw-alias-state-warn-primary)'
                            : (sync.enabled
                                ? 'var(--dsw-alias-state-success-primary)'
                                : 'var(--dsw-alias-label-tertiary)'),
                    },
                }, syncBadgeText);
                // ★ 会话级同步开关：这一段**始终**显示（哪怕还没建过原生目标），
                //   并写清「关掉只停止后续同步，不删除已建好的原生目标」。
                const syncNote = h('div', { 'data-role': 'sync-note', style: noteStyle },
                    '同步目标：',
                    sync.available
                        ? (sync.state === 'lost'
                            ? '本会话已开启同步开关，但 DSH 原生目标已经不在了（可能被标成完成、或被外部删掉），面板写的是「同步丢了」。要补回来得连点两下输入框左侧的同步按钮（第一下只关开关，第二下才重建）。'
                            : (sync.enabled
                                ? '本会话已开启：目标会同步到 DSH 原生目标（替换+联动一起生效）。'
                                : '本会话未开启：点输入框左侧的「追踪目标设为本会话目标」按钮才会同步。'))
                        : '宿主没有 goals 服务，这个会话没法同步到原生目标。',
                    ' 关掉同步只停止后续同步，不会删除或暂停已建好的原生目标。');
                // ★★ 2026-11-24：契约的**总修订次数**（老徽标行整排撤出渲染树以后，
                //   这个总数一度整份文件里都没有 —— 只剩一处死在 statusBlock 里的引用）。
                //   ★ 放在「契约详情」页顶部、跟同步徽标**同一行**（同一套胶囊样式，不新造样式、不另起一行）。
                //   ★ `contractView.revision` 是**数字**（formatContractView 里 Number.isFinite 兜过，取不到就是 0）。
                const revisionBadge = h('span', {
                    key: 'revision-total',
                    'data-role': 'revision-badge',
                    style: { ...badgeStyle },
                }, `修订 ${contractView.revision} 次`);

                // ── ③ 目标契约卡片 ───────────────────────────────────────────────
                // ══════════════ v5（0.5.0）/ t36：里程碑为父、验收条目为子 ══════════════
                //
                // ★ **真相 = state.contract.milestones**（里程碑是父，每条下面挂着它的验收条目）；
                //   老契约没有这个字段 ⇒ 下面的判断全部走老路（渲染一个字都不变）。
                // ★ 每条验收条目要让人一眼看出：**判据是机器判 / 模型判 / 等我拍板**、
                //   **哪条 check 没过**、**试了几次**。
                const v5Milestones = Array.isArray(state?.contract?.milestones) ? state.contract.milestones : [];
                // ★ 失败的 check id：账本里的 reject 记录写着「【check c1】」⇒ 读出来按验收条目归位。
                const v5FailedChecks = (() => {
                    const map = new Map();
                    for (const one of (Array.isArray(state?.entries) ? state.entries : [])) {
                        if (String(one?.kind ?? '') !== 'reject') continue;
                        const acceptanceId = String(one?.accept?.acceptance ?? '').trim();
                        const checkId = failedCheckIdOfReason(one?.reason ?? '');
                        if (acceptanceId !== '' && checkId !== '') map.set(acceptanceId, checkId);
                    }
                    return map;
                })();
                const contractCard = h('div', {
                    'data-role': 'contract-card',
                    className: 'gb-card',
                    style: cardStyle,
                },
                    // ★ 目标变更提示条（用户口径：「约 3 秒倒计时自动关、也能手动关」）：
                    //   ★ 遵守本仓「视觉契约」：**不做脱离文档流的定位、不写裸色值**——
                    //     颜色全部走宿主 CSS 变量（`--dsw-alias-*`），布局走正常文档流。
                    //     所以它是「目标契约」卡顶部的一条横幅，不是浮在屏幕角落的窗。
                    state?.goalToast
                        ? h('div', {
                            'data-role': 'goal-toast',
                            role: 'status',
                            'aria-live': 'polite',
                            style: {
                                display: 'flex',
                                alignItems: 'center',
                                gap: '10px',
                                padding: '8px 10px',
                                marginBottom: '8px',
                                border: '1px solid var(--dsw-alias-state-success-primary)',
                                borderRadius: 'var(--dsw-radius-md)',
                                background: 'var(--dsw-alias-bg-layer-2)',
                                color: 'var(--dsw-alias-label-primary)',
                                fontSize: '13px',
                            },
                        },
                            h('span', { 'data-role': 'goal-toast-text' }, safeText(state.goalToast.text)),
                            h('span', {
                                'data-role': 'goal-toast-countdown',
                                style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' },
                            }, `${Number(state.goalToast.left ?? GOAL_TOAST_SECONDS)} 秒后自动关闭`),
                            h('button', {
                                'data-role': 'goal-toast-close',
                                type: 'button',
                                onClick: () => { dismissGoalToast(); },
                                style: {
                                    marginLeft: 'auto',
                                    background: 'transparent',
                                    border: 'none',
                                    color: 'var(--dsw-alias-label-secondary)',
                                    cursor: 'pointer',
                                    fontSize: '13px',
                                    padding: '0 2px',
                                },
                            }, '关闭'))
                        : null,
                    // ★★ 2026-11-26（用户拍板）：这张卡**只留里程碑条目列表** ——
                    //   旧版本残留的小标题、只读说明、修订号那一行全部撤掉
                    //   （用户原话：「这些是旧版本残留的文字」「用户不想看」）。
                    //   ★ hasContract 判据一个字没动（删了 → 面板走「没有契约」分支 → 白屏）。
                    //   ★ 目标全文由仪表盘顶栏那一处承担，这里不重复渲染。
                    contractView.hasContract
                        ? contractView.rows.map((row) => {
                            // ★ 这一行是不是「路径清单」行（允许 / 禁止）：items 非空、且不是里程碑那一行
                            //   （里程碑 / 阶段 走下面那条验收勾选分支，不归这里管）。
                            // ★★ 2026-11-24：「允许 / 禁止」两行是**路径清单**（contract-paths-* 全族）。
                            //   契约卡搬进仪表盘列后，那一列只讲「目标 + 里程碑」——
                            //   路径清单整块撤掉（用户口径：「旧界面那些一起去掉」）。
                            const isPathList = Array.isArray(row.items)
                                && row.label !== '里程碑 / 阶段';
                            // ★ 路径清单行（允许 / 禁止）**整行不渲染**了（见上面的说明）。
                            if (isPathList) return null;
                            return h('div', {
                                key: row.label,
                                style: { display: 'flex', gap: '8px', alignItems: 'baseline', minWidth: '0' },
                            },
                                // ★ 路径清单行**默认收起**：收起时只留一行摘要（标签并进摘要里，
                                //   免得界面上出现两个「允许」）。
                                // ★★ 2026-11-26（用户拍板）：「里程碑 / 阶段」那一行**不渲染行标签** ——
                                //   用户原话：「里程碑/阶段这几个字都不用，因为这一整个框就全部是里程碑的信息」。
                                //   ★ label 的**字面值一个字都不改** —— 上面两处判断（区分路径清单行 / 验收行）靠它。
                                row.label !== '里程碑 / 阶段'
                                    ? h('span', { style: fieldLabelStyle }, row.label)
                                    : null,
                            row.label === '里程碑 / 阶段' && Array.isArray(row.items) && row.items.length > 0
                                // ★ 验收条件：**可勾选**（勾上 → 删除线 + 变灰），带进度与结案提示。
                                ? h('div', {
                                    'data-role': 'acceptance-list',
                                    style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '0' },
                                },
                                    // ★★★ 2026-12-05（task-53）：树上只画**没被剔掉**的行 ——
                                    //   用 formatAcceptanceCounts 的 rows（它已剔除已结案的验收条目）。
                                    //   ★ 这样「树上画出来的」与「读出来的数」永远是同一批（用户原话：
                                    //     「我数起来只有 6 个，但是下面的数字又有 7 个」）。
                                    //   ★★ 写回仍按 **row.index**（契约里的**原始序号**）——
                                    //     服务端按契约顺序认 index；剔行**只影响显示**，
                                    //     绝不许改变每行携带的 index（否则勾错条目）。
                                    acceptanceCounts.rows.map((row) => {
                                        const found = acceptanceChecks.get(row.index);
                                        // ★★★ 勾选态来自**唯一真相源**（formatAcceptanceProgressView）：
                                        //   树上的每一个勾、树底下的计数、输入框上方那条的
                                        //   「N/M 项 · K/L 点」全部由它算出来（同一份数据、同一套判定）。
                                        //   ★ 原来这里是就地重算一遍（两套算法 → 树与数字会各说各话）。
                                        const progressRow = row;
                                        const subItems = progressRow?.children ?? [];
                                        // ★★ 2026-11-12（用户反馈：「汇总说全完、框却空着」）：
                                        //   父项的勾选态与**进度汇总用同一口径**（整条勾了 **或**
                                        //   里程碑全做完）→ 子项全勾时父项也显示勾上。
                                        //   ★ 只改**显示层**：账本里**不伪造**任何记录
                                        //     （点父项时写回的仍是父项自己那条 accept 记录）。
                                        const checked = progressRow?.checked === true;
                                        // ★★ t15 复审 B2b：写回翻转用**服务端下发的显式态**（rows.explicit）——
                                        //   早期 accept 被裁掉时，`found` 是 undefined，用它判断会
                                        //   「点了永远写 checked=true、取消不掉」。
                                        //   老服务端没有 explicit 字段 ⇒ 退回本地归约（与从前一致）。
                                        const currentExplicit = progressRow && typeof progressRow.explicit === 'boolean'
                                            ? progressRow.explicit
                                            : found?.checked === true;
                                        return h('div', {
                                            key: `acc-${row.index}`,
                                            'data-role': 'acceptance-item',
                                            style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '0' },
                                        },
                                            h('label', {
                                                'data-role': 'acceptance-item-row',
                                                style: { display: 'flex', gap: '6px', alignItems: 'flex-start', cursor: 'pointer' },
                                            },
                                            h('input', {
                                                type: 'checkbox',
                                                checked,
                                                'data-role': 'acceptance-check',
                                                // ★ 称呼（用户原话：「父项在 ui 界面要叫『里程碑/阶段』，
                                                //   子项叫验收点没问题」）：父项 = 里程碑 / 阶段，子项 = 验收点。
                                                'aria-label': `里程碑 / 阶段：${row.title}`,
                                                // ★ 写回时按**父项自己那条记录**翻转（不按显示态翻转）：
                                                //   否则「只是里程碑全做完」时点一下会写出反直觉的取消记录。
                                                onChange: () => { void toggleAcceptance(row.index, row.title, !currentExplicit); },
                                            }),
                                            h('span', {
                                                'data-role': 'acceptance-item-text',
                                                style: checked
                                                    ? { textDecoration: 'line-through', color: 'var(--dsw-alias-label-secondary)' }
                                                    : undefined,
                                            }, row.title)),
                                            // ★★ t83：**里程碑子项**（两层渲染 —— 条目下面挂着它的里程碑）。
                                            subItems.length > 0
                                                ? h('div', {
                                                    'data-role': 'acceptance-milestones',
                                                    style: {
                                                        display: 'flex',
                                                        flexDirection: 'column',
                                                        gap: '2px',
                                                        paddingLeft: '18px',
                                                        minWidth: '0',
                                                    },
                                                }, subItems.map((one, mIndex) => {
                                                    const isAuto = one.auto === true;
                                                    // ★ 勾选态也来自同一个真相源（不再就地重算一遍）。
                                                    const mChecked = one.checked === true;
                                                    return h('label', {
                                                        key: `acc-${row.index}-m-${mIndex}`,
                                                        'data-role': 'acceptance-milestone',
                                                        style: { display: 'flex', gap: '6px', alignItems: 'flex-start', cursor: 'pointer' },
                                                    },
                                                        h('input', {
                                                            type: 'checkbox',
                                                            checked: mChecked,
                                                            'data-role': isAuto ? 'acceptance-auto-check' : 'acceptance-milestone-check',
                                                            // ★ 称呼（2026-11-12）：子项叫「验收点」。
                                                            'aria-label': `验收点：${one.title}`,
                                                            'data-auto-id': isAuto ? one.id : '',
                                                            onChange: () => { void toggleAcceptance(row.index, row.title, !mChecked, isAuto ? '' : one.id); },
                                                        }),
                                                        h('span', {
                                                            'data-role': isAuto ? 'acceptance-auto-text' : 'acceptance-milestone-text',
                                                            style: mChecked
                                                                ? { textDecoration: 'line-through', color: 'var(--dsw-alias-label-secondary)' }
                                                                : undefined,
                                                        }, one.title),
                                                        // ★★ v5（0.5.0）/ t36：**判据细节**（判法 / 失败的 check / 试了几次）。
                                                        //   数据来自**规范形状**（state.contract.milestones）——
                                                        //   老契约没有这个字段 ⇒ 这一行**一个节点都不加**
                                                        //   （老契约的渲染与改动前逐字相同）。
                                                        (() => {
                                                            const v5Entry = Array.isArray(v5Milestones[row.index]?.acceptance)
                                                                ? v5Milestones[row.index].acceptance[mIndex]
                                                                : null;
                                                            if (!v5Entry || typeof v5Entry !== 'object') return null;
                                                            const judgeText = judgmentLabelOf(v5Entry.judge);
                                                            const attempts = Number(v5Entry.attempts ?? 0);
                                                            const failedCheck = v5FailedChecks.get(String(v5Entry.id ?? '').trim()) ?? '';
                                                            return h('span', {
                                                                'data-role': 'acceptance-item-judgment',
                                                                style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' },
                                                            }, `${judgeText}`
                                                                + (attempts > 0 ? ` · 试了 ${attempts} 次` : '')
                                                                + (failedCheck === '' ? '' : ` · 没过的是 check ${failedCheck}`));
                                                        })());
                                                }))
                                                : null);
                                    }),
                                    // ★ 计数**覆盖树上画出来的每一条**（同一个真相源算的）：
                                    //   分子 = 树上打勾的父项个数，分母 = 树上的条目总数。
                                    // ★★★ 2026-12-05：读数来自 formatAcceptanceCounts ——
                                    //   与输入框上方那条进度条**同一个函数、同一把尺** ⇒ 两个数必然相等。
                                    h('div', {
                                        'data-role': 'acceptance-progress',
                                        style: { color: 'var(--dsh-alias-label-secondary)' },
                                    }, `已完成 ${acceptanceCounts.doneItems}/${acceptanceCounts.totalItems}`),
                                    // ★★ v5（0.5.0）/ t36：进度**拆成两个读数**（里程碑一套、验收条目一套）。
                                    //   ★ 上面那两行**一个字都不改**（老用例逐字断言它们）——
                                    //     新读数另起两行，data-role 也另起（不与老读数混）。
                                    // ★★★ t116 / F3：**老契约不许显示「里程碑 0/0」**。
                                    //   为什么 0/0 是误导：老契约（0.4.0 那批）根本没有「里程碑」这一层 ——
                                    //   它的验收条目就是点位（`acceptance: ['一句话验收', …]`，没有 milestones[]）。
                                    //   于是点位总数确实是 0，但把它印成「0/0」会被读成「一个都没做完」，
                                    //   而事实是「这个概念在老契约上不成立」。
                                    //   ★ 为什么不选「按派生投影给真实值」：派生投影只能从**已经拆过里程碑**的
                                    //     契约里投影；老契约没有可派生的源，硬造一个数就是编数据。
                                    //   ⇒ 如实说不适用，真实进度看紧挨着的「验收 N/M」那一行。
                                    h('div', {
                                        'data-role': 'acceptance-milestone-progress-v5',
                                        style: { color: 'var(--dsh-alias-label-secondary)' },
                                    }, acceptanceCounts.totalMilestones === 0
                                        ? '里程碑：不适用（老契约没有拆里程碑，进度看下面的「验收」）'
                                        : `里程碑 ${acceptanceCounts.doneMilestones}/${acceptanceCounts.totalMilestones}`),
                                    h('div', {
                                        'data-role': 'acceptance-item-progress-v5',
                                        style: { color: 'var(--dsh-alias-label-secondary)' },
                                    }, `验收 ${acceptanceCounts.doneItems}/${acceptanceCounts.totalItems}`),
                                    // ★ 点位读数（树上那些缩进的里程碑勾）—— 与输入框上方那条同源。
                                    acceptanceCounts.totalMilestones > 0
                                        ? h('div', {
                                            'data-role': 'acceptance-point-progress',
                                            style: { color: 'var(--dsh-alias-label-secondary)' },
                                        }, `${acceptanceCounts.doneMilestones}/${acceptanceCounts.totalMilestones} 点`)
                                        : null,
                                    acceptanceCounts.doneItems === acceptanceCounts.totalItems
                                        ? h('div', { 'data-role': 'acceptance-done' }, '全部里程碑 / 阶段已完成，可以结案了')
                                        : h('div', {
                                            'data-role': 'acceptance-pending',
                                            style: { color: 'var(--dsh-alias-label-secondary)' },
                                        }, `还差 ${acceptanceCounts.totalItems - acceptanceCounts.doneItems} 个里程碑 / 阶段没勾`),
                                    // ★★ t30：目标做完了又来新工作的**两个出口**，面板这一侧给用户看的大白话：
                                    //   ① 旧功能又坏了 → 在面板上取消勾选那一条，它就回到「没做完」；
                                    //   ② 要加新的活儿 → 让模型新增一条里程碑。
                                    //   ★ 只在「全部做完」时出现（做完才是「要不要重开」的场合）。
                                    acceptanceDone === row.items.length
                                        ? h('div', {
                                            'data-role': 'acceptance-reopen-hint',
                                            style: { color: 'var(--dsw-alias-label-secondary)' },
                                        }, '旧功能又坏了？在面板上取消勾选那一条，它就回到「没做完」；要加新的活儿，让模型新增一条里程碑。')
                                        : null,
                                    safeText(state?.acceptanceError) !== ''
                                        ? h('div', { 'data-role': 'acceptance-error' }, safeText(state?.acceptanceError))
                                        : null)
                                : h('span', { style: fieldValueStyle }, row.value || '—'));
                        })
                        // ★ 空状态：虚线框 + 居中 + 上下 32px 留白（不是一行光秃秃的文字）。
                        // ★★ 2026-11-24：取数失败时**不许**画这个空态 —— 那个空态说的是
                        //   「这个会话还没有目标契约」，而真实情况是「**没读到**」（两回事）。
                        //   失败的原因在仪表盘上方那行诊断小字里（panel-load-error）。
                        : (loadFailureDetail !== null ? null : h('div', { style: emptyStyle },
                            h('div', {
                                style: {
                                    fontSize: '13px',
                                    lineHeight: '20px',
                                    color: 'var(--dsw-alias-label-primary)',
                                },
                            }, draft.title),
                            draft.suggestion !== ''
                                ? h('div', { style: { marginTop: '4px' } }, `建议目标：${draft.suggestion}`)
                                : null,
                            h('div', { style: { marginTop: '4px' } }, draft.hint))));


                // ── A 仪表盘（顶部通栏 + 三列；窄屏自动塌成一列） ─────────────────
                //   ★ 用户 2026-11-23 拍板的 A 仪表盘版式：顶部一条（目标一句话 +
                //     状态点 + 进度 + 同步/设置），下面三列（接下来做什么 / 未完结事项 /
                //     最近改了什么）。
                //   ★ **不删任何现有卡片**：仪表盘是**加在上面**的一层；二审设置、路由抽取、
                //     待拍板、验收清单、台账、欠账清单**全部照旧**在下面三个子页签里。
                //   ★ 窄屏塌一列**不许**用 JS 读窗口宽度（会形成反馈环）：
                //     三列用 CSS grid 的 repeat(auto-fit, minmax(240px, 1fr)) 自适应。
                const dashboardObjective = safeText(contractView.objective);
                // ★★ 2026-11-25（task-25 第 5 条）：目标那行**不再截断** ——
                //   用户原话：「不要隐藏后面的内容，不够长就换行。」
                //   （原来的 dashboardObjectiveShort —— 截到 59 字加省略号 —— 整个撤掉。）
                const dashboardDone = acceptanceDone;
                // ★ 与树底下那个「已完成 N/M」**同一个数**（同一个真相源 formatAcceptanceCounts）。
                const dashboardTotal = acceptanceCounts.totalItems;
                // ★ 状态点：**不能只靠颜色** —— 点 + 文字 + aria-label / title 三样都有。
                const dashboardStatusColor = goalStatus.state === 'complete'
                    ? 'var(--dsw-alias-label-tertiary)'
                    : (goalStatus.state === 'paused'
                        ? 'var(--dsw-alias-state-warn-primary)'
                        : (goalStatus.state === 'blocked'
                            ? 'var(--dsw-alias-state-error-primary)'
                            : 'var(--dsw-alias-state-success-primary)'));
                const dashboardStatusText = goalStatus.text;
                // ★★★ 0.5.3（第二块）：**「等你确认完成」**那一句（模型申请了收尾、等你点头）。
                //   ★ 判据读账本里最新那条完成申请（面板只是读者，权威在账本条目上）。
                //   ★★★ t32 中-4：优先用服务端按**全量账本**下发的 completionPending 权威标志
                //     （entries 只留最近 200 条时也不会漏掉「停着等你」）；老服务端没带才退回扫 entries。
                const dashboardCompletionHint = typeof state?.completionPending === 'boolean'
                    ? (state.completionPending ? COMPLETION_PENDING_HINT : '')
                    : completionPendingHintOf(Array.isArray(state?.entries) ? state.entries : []);
                // ★ 三列的数据**全部取自已有状态**（不另取数、不另发请求）。
                //   ★ 已结案的验收**不在待办里**（formatAcceptanceCounts 已把它们剔出去）。
                // ★★ UI-3（2026-11-26，用户报障：「验收条在卡片里正确显示了一遍，卡片外又整段
                //   重播了一遍纯文本」）：这一列原来叫「接下来做什么」，会把没做完的验收条 +
                //   它下面的里程碑**再渲染一遍纯文本**。但 2026-11-24 契约卡（contract-card）
                //   已经搬进这一列 —— 它把**每一条**验收条和它下面的里程碑都渲染了一遍（带勾选框、
                //   带进度）。两处画的是**同一份数据** ⇒ 卡片外那份是重播，撤掉。
                //   ★ **只留「还差几条没勾」这个数字**（下面的空态一句话），条目本身不再重播。
                // ★ 验收待办数（**验收条**的口径 —— 与下面的欠账数不是一回事，名字也不一样）。
                //   以前这个数叫 dashboardPendingCount，现在那个名字归「欠账条数」了
                //   （见下面 dashboardPendingCount 的注释）—— 口径变了，名字跟着改，别混淆。
                const dashboardAcceptanceTodoCount = acceptanceCounts.totalItems - acceptanceCounts.doneItems;
                // ★★ 2026-11-24（task-8）：第 2 列把「欠账」与「未完结事项」**合并成一列**。
                //   ★ **数据层一个字都没动**：欠账仍走 formatDebtRows(state.debts)、未完结事项仍走
                //     formatIdeaQueue(state.queue)（两个数据源各走各的）；这里只把两边的**行**
                //     合成一个数组再渲染 —— 纯渲染层合并。
                //   ★ 排序：**统一按时间倒序**（at 大的在前）；同一时刻的欠账排在待定前面。
                //   ★ 每条前面挂一个标签（我欠你的 / 你说的待定）—— 一眼看出这条是谁的。
                const dashboardPendingNow = Date.now();
                // ★★ 2026-11-26（异常提醒分组）：清单先按「真欠账 / 异常提醒」**分两组**。
                //   异常提醒（工具可能坏了那类）**不是欠账** —— 用户原话：
                //   「这种就是纯提醒，不用处理，用户看了想处理的话自行去处理就好了」。
                //   ⇒ 它单独一组显示，且**不参与「还有 N 条没清」的计数**。
                const dashboardDebtSplit = splitDebts(state?.debts);
                const dashboardAnomalyRows = formatAnomalyRows(dashboardDebtSplit.anomalies, dashboardPendingNow);
                // ★ 「还有 N 条没清」的那个 N：**只数真欠账**（异常提醒不计入）。
                const dashboardPendingCount = countPendingDebts(state?.debts);
                const dashboardPending = [
                    ...formatDebtRows(dashboardDebtSplit.debts, dashboardPendingNow).map((row) => ({
                        key: `debt-${row.id}`,
                        kind: 'debt',
                        at: Number(row.at) || 0,
                        label: DASHBOARD_DEBT_LABEL,
                        text: safeText(row.content),
                        sub: `${row.typeLabel}${row.ageText !== '' ? ` · ${row.ageText}` : ''}`,
                        // ★★ task-126：来源标签（这条是「从你的话里抓到的」还是「从助手的话里抓到的」）。
                        //   ★ 以前**算了但没渲染** —— 用户在面板上看不出两本的区别（真机读数：
                        //     `titleAttrs` 为空、`ariaLabels` 里也只有里程碑/验收点）。
                        sourceLabel: safeText(row.sourceLabel),
                    })),
                    ...ideaQueue.map((item) => ({
                        key: `queue-${item.id}`,
                        kind: 'queue',
                        at: Number(item.at) || 0,
                        label: DASHBOARD_QUEUE_LABEL,
                        // ★ 未完结事项显示**用户原话**（没有原话才退回条目正文）。
                        text: safeText(item.quote !== '' ? item.quote : item.text),
                        sub: formatDebtAge(item.at > 0 ? Math.max(0, dashboardPendingNow - item.at) : 0),
                        // ★★ task-132：队列行的**来源标签**（**视图层**字段，账本一个字都不动）。
                        //   以前队列行**压根没有**这个字段 ⇒ 渲染处判 `=== ''` 拦不住 `undefined`
                        //   ⇒ 每条队列行下面多一个 `children: [null]` 的**空 span**（界面上一个字都没有）。
                        sourceLabel: queueSourceLabel(item.source),
                    })),
                ].sort((left, right) => (right.at - left.at)
                    || (left.kind === right.kind ? 0 : (left.kind === 'debt' ? -1 : 1)));
                // ★★ 2026-11-26（用户报障：「左边完成了那么多点，右边怎么就 5 条，对不上啊」）：
                //   第 2 列「未完结事项」**全量渲染** —— 实际有 17 条欠账时，原来有 12 条**用户根本看不见**。
                //   ★ 曾经的 bug：这里有一刀「只取前 5 条」（那个上限就是 DASHBOARD_PENDING_TOP）。
                //     现在**一条都不砍**：欠账 + 待定有多少条就渲染多少条。
                //   ★ **不许让卡片无限长把页面撑爆** → 渲染时套**自己的滚动容器**
                //     （overflowY: auto + maxHeight = 5 条那么高），30 条也是 30 条（滚着看）。
                //   ★ **不许新增定位**：本仓硬约束 —— 全仓只有 2026-11-06 那处 sticky 页签栏。
                //   ★ DASHBOARD_PENDING_TOP **留着**（当滚动容器的可见高度基准，见上面的常量注释）。
                // ★★ 2026-11-26（用户报障：「左边完成了那么多点，右边怎么就 5 条，对不上啊」）：
                //   台账（目标和里程碑变更台账）**全部渲染** ——
                //   左边打几个勾，右边就该有对应几条记录。
                //   ★ 曾经的 bug：这里有一刀「只取前 5 条」，把记录硬砍成 5 条，用户看到的是「对不上」。
                //     现在**一条都不砍**：visibleRows 有几条就渲染几条（30 条就是 30 条）。
                //   ★ 排序**不用动**：上游 visibleRows 已经过 sortLedgerRowsNewestFirst（最新在上），
                //     所以新记录本来就在上面（台账先看到最近发生了什么）—— 不需要 reverse。
                //   ★ **不许让卡片无限长把页面撑爆** → 渲染时套**自己的滚动容器**
                //     （overflowY: auto + maxHeight 320px），像其它长列表那样滚着看。
                //   ★ **不许新增定位**：本仓硬约束 —— 全仓只有 2026-11-06 那处 sticky 页签栏。
                const dashboardRecent = visibleRows;
                // ★ 台账筛选按钮（三个档：全部 / 仅主代理 / 仅子代理）——
                //   ★ 档位**取自 LEDGER_FILTERS 常量**（唯一真相，这里绝不另写一份档位表）。
                //   ★ 点击只改显示（数据已经在内存里）—— 不重新取数、不重新落盘。
                //   ★ 选中态一眼看得出：加粗 + 底色 + 主色边框。
                //   ★ 用循环而不是 map：面板里少一层回调就少一处会坏的地方。
                const ledgerFilterChips = [];
                for (const one of LEDGER_FILTERS) {
                    const picked = ledgerFilter === one.id;
                    ledgerFilterChips.push(h('button', {
                        key: `ledger-filter-${one.id}`,
                        // ★ 取证用的稳定标识：`ledger-filter-all` / `ledger-filter-root` / `ledger-filter-member`。
                        'data-role': `ledger-filter-${one.id}`,
                        type: 'button',
                        className: 'gb-focus',
                        'aria-pressed': picked ? 'true' : 'false',
                        onClick: () => { setLedgerFilter(one.id); },
                        style: {
                            padding: '4px 10px',
                            borderRadius: '8px',
                            border: picked
                                ? '1px solid var(--dsw-alias-state-business-primary)'
                                : '1px solid var(--dsw-alias-border-l2)',
                            background: picked
                                ? 'var(--dsw-alias-bg-layer-2)'
                                : 'transparent',
                            color: picked
                                ? 'var(--dsw-alias-label-primary)'
                                : 'var(--dsw-alias-label-secondary)',
                            fontSize: '13px',
                            fontWeight: picked ? '600' : '400',
                            lineHeight: '18px',
                            cursor: 'pointer',
                        },
                    }, one.label));
                }
                // ══════════════ v5（0.5.0）/ t36：执行方案 / 改动记录 / 召回记录 三个浮窗 ══════════════
                //
                // ★ **数据全部来自服务端下发的 state**（面板跑在浏览器里，读不了磁盘）：
                //   方案 = state.contract.plan；未完结事项 = state.entries 里的 note 事件；
                //   变更台账 = state.entries 里的 declare / amend；召回记录 = state.recalls；
                //   下一步 = state.card.next。
                //   ★ **服务端返回形状一个字都不改**（本单只读，不加字段、不改字段）。
                const v5Plan = isPlainObject(state?.contract?.plan) ? state.contract.plan : null;
                const v5PlanScope = isPlainObject(v5Plan?.scope) ? v5Plan.scope : null;
                const v5PlanWorkItems = Array.isArray(v5Plan?.workItems) ? v5Plan.workItems : [];
                const v5PlanConstraints = Array.isArray(v5Plan?.constraints) ? v5Plan.constraints : [];
                const v5PlanDecisions = Array.isArray(v5Plan?.decisions) ? v5Plan.decisions : [];
                const v5PlanChangelog = Array.isArray(v5Plan?.changelog) ? v5Plan.changelog : [];
                // ★★ t43（t39 审查 F2/F9）：**未完结事项 = note 事件**（未结的才进列）。
                //   ★ 每条带：id（[n01] 那种要显示出来）、正文、**中文状态**（未结 / 已销掉）、
                //     线索（cue 是**对象** {milestone,paths,keywords,at} —— 直接渲染会变成
                //     '[object Object]'，必须在这儿拆成人话）、已召回次数、来源。
                const v5NoteRows = (Array.isArray(state?.entries) ? state.entries : [])
                    .filter((one) => String(one?.kind ?? '') === 'note')
                    .map((one) => {
                        const note = isPlainObject(one?.note) ? one.note : {};
                        const cue = isPlainObject(note.cue) ? note.cue : {};
                        // ★ 线索拆人话：关键词优先（用户原话里的词最像线索），再退到里程碑 / 路径 / 到点。
                        const cueText = [
                            ...(Array.isArray(cue.keywords) ? cue.keywords.map((one2) => safeText(one2)).filter((one2) => one2 !== '') : []),
                            ...(typeof cue.milestone === 'string' && cue.milestone.trim() !== '' ? [cue.milestone.trim()] : []),
                            ...(Array.isArray(cue.paths) ? cue.paths.map((one2) => safeText(one2)).filter((one2) => one2 !== '') : []),
                            ...(typeof cue.at === 'string' && cue.at.trim() !== '' ? [cue.at.trim()] : []),
                        ].join('、');
                        const status = String(note.status ?? 'open');
                        return {
                            id: String(note.id ?? ''),
                            text: String(note.text ?? ''),
                            status,
                            // ★ 中文状态（面板不写 open/done 这种机器词）。
                            statusText: status === 'open' ? '未结' : '已销掉',
                            source: String(note.source ?? ''),
                            cueText,
                            // ★ 已召回次数 = 账本里这条 note 的 surfaced 事件数（唯一真相在账本）。
                            surfacedCount: Array.isArray(note.surfaced) ? note.surfaced.length : 0,
                            at: Number(one.at) || 0,
                        };
                    });
                // ★ 未结的那些（进「未完结事项」列与执行方案页）。
                const v5Notes = v5NoteRows.filter((one) => one.status === 'open');
                // ★★ t43（t39 审查 F5）：**改动记录直接复用变更台账卡那份行数据** ——
                //   台账卡渲染的就是 `visibleRows`（timeShort / revisionLabel / 来源 / 描述都在里面），
                //   这里再自己从 state.entries 取 kind/reason 就是**第二套口径**（两边会各说各话）。
                const v5Changes = Array.isArray(visibleRows) ? visibleRows : [];
                // ★ 召回记录（服务端 buildRecallsPayload 的**真形状**：{at, cue, noteId, text, turn}）。
                const v5Recalls = Array.isArray(state?.recalls) ? state.recalls : [];
                const v5NextStep = safeText(state?.card?.next ?? '');
                // ★★ t43（t39 审查 F3）：**读真字段** —— 以前读 title/milestone/detail 三个
                //   **服务端根本不发的字段** ⇒ 每条都退化成「（按线索召回）」+ 空描述。
                const v5RecallRows = v5Recalls.map((one) => {
                    const row = isPlainObject(one) ? one : {};
                    return {
                        at: Number(row.at) || 0,
                        cue: safeText(row.cue),
                        noteId: safeText(row.noteId),
                        text: safeText(row.text),
                        turn: Number(row.turn) || 0,
                    };
                });

                // ══════════════ v5（0.5.0）/ t36：执行方案 / 改动记录 / 召回记录 三个页面 ══════════════
                //
                // ★ **条件渲染换页**，不是浮层：本仓的硬约束是「src/client.js 里不许出现定位」
                //   （test/goal-sync-progress.test.mjs 的源码级守卫）⇒ 「浮窗」按**整页替换**做
                //   （设置页已经是这个做法，这里是同一套）。
                // ★ 数据全部来自服务端下发的 state（面板在浏览器里读不了磁盘）：
                //   方案 = state.contract.plan；未完结事项 = state.entries 里的 note 事件；
                //   变更台账 = state.entries 里的 declare / amend；召回记录 = state.recalls；
                //   下一步 = state.card.next。**服务端返回形状一个字都不改**（本单只读）。
                /* PANEL-OVERLAY:BEGIN */
                // ══════════════════════════════════════════════════════════════════
                // ★★ t43（用户拍板选①）：**真叠层浮窗** —— 全仓**唯一**允许用定位的地方。
                //
                //   为什么单独圈出来：面板整体那条「不许定位」的约束仍然有效（它保护的是
                //   「面板不脱离文档流、窄屏不被挤爆」）。用户拍板要按预览做叠层浮窗 ⇒ 只给
                //   **这一段**受控豁免。两条守卫（test/goal-sync-progress.test.mjs、
                //   test/panel.test.mjs）的判据因此改成：
                //     ① 把 BEGIN/END 之间这段**抠掉**之后，src/client.js 其余部分**一个定位都不许有**；
                //     ② 这一段里**必须真的有** position: 'fixed'（否则豁免是空豁免）。
                //   ⇒ 谁想在别处偷偷加定位，照样会被抓住；谁想把这个浮层改成不定位，也会被抓住。
                // ══════════════════════════════════════════════════════════════════
                // ★★ t50（t44 复审 L3）：**观感对齐已批准的 v5-preview** —— 与预览的
                //   `.modal` 逐条对应：暗色半透明遮罩（预览里那个 32% 的暗色）、**顶部对齐**、
                //   遮罩层自己滚（卡片不再各自滚）。
                //   ★ 颜色不写死：用宿主 token + color-mix 算出同一个值
                //     （--dsw-alias-label-primary 就是那个近黑的标签色，
                //      32% 透明度 ⇒ 视觉上等于预览那个半透明暗色）。本仓视觉契约要求颜色走变量。
                const PANEL_OVERLAY_BACKDROP_STYLE = {
                    position: 'fixed',
                    inset: '0',
                    zIndex: 1000,
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'center',
                    padding: '40px 16px',
                    overflowY: 'auto',
                    background: 'color-mix(in srgb, var(--dsw-alias-label-primary) 32%, transparent)',
                    boxSizing: 'border-box',
                };
                // ★★ t50：卡片与预览的 `.modal-card` 逐条对应 ——
                //   560px 宽（窄屏 maxWidth:100% 自适应）、白底（bg-layer-1）、细边框、
                //   12px 圆角、**带阴影**（同样用 color-mix 从宿主 token 算，不写死颜色）。
                const PANEL_OVERLAY_CARD_STYLE = {
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                    minWidth: '0',
                    width: '560px',
                    maxWidth: '100%',
                    padding: '14px 16px 16px',
                    borderRadius: '12px',
                    border: '1px solid var(--dsw-alias-border-l2)',
                    background: 'var(--dsw-alias-bg-layer-1)',
                    boxShadow: '0 12px 32px color-mix(in srgb, var(--dsw-alias-label-primary) 18%, transparent)',
                    boxSizing: 'border-box',
                };
                /**
                 * 叠层浮窗（**只有这一段**允许定位）。
                 *
                 * @param {object} options
                 * @param {boolean} options.open 开没开（false ⇒ 返回 null，一个节点都不渲染）
                 * @param {string} options.title 标题
                 * @param {string} options.overlay 哪个浮窗（plan / changes / recall，落 data-overlay）
                 * @param {string} options.pageRole 内容区的 data-role
                 * @param {() => void} options.onClose 关闭
                 * @param {any} options.children 内容
                 * @returns {any|null}
                 */
                const panelOverlay = ({ open, title, overlay, pageRole, onClose, children }) => {
                    if (open !== true) return null;
                    return h('div', {
                        'data-role': 'panel-overlay',
                        'data-overlay': overlay,
                        // ★ 无障碍：对话框语义 + 模态标记（预览里也是 role="dialog"）。
                        role: 'dialog',
                        'aria-modal': 'true',
                        'aria-label': title,
                        style: PANEL_OVERLAY_BACKDROP_STYLE,
                        // ★ 点遮罩关闭（点卡片里面不关 —— 由卡片自己吞掉冒泡）。
                        onClick: (event) => {
                            if (event && event.target === event.currentTarget) onClose();
                        },
                    },
                        h('div', {
                            'data-role': 'panel-overlay-card',
                            style: PANEL_OVERLAY_CARD_STYLE,
                            onClick: (event) => {
                                if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
                            },
                        },
                            h('div', {
                                'data-role': 'panel-overlay-head',
                                style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: '0' },
                            },
                                h('h2', {
                                    'data-role': 'panel-overlay-title',
                                    style: { margin: 0, fontSize: '14px', fontWeight: '600', lineHeight: '20px', color: 'var(--dsw-alias-label-primary)' },
                                }, title),
                                h('button', {
                                    'data-role': 'panel-overlay-close',
                                    type: 'button',
                                    className: 'gb-focus',
                                    'aria-label': '关闭',
                                    onClick: onClose,
                                    style: { ...DEBT_SMALL_BUTTON_STYLE, marginLeft: 'auto' },
                                }, '关闭')),
                            // ★ 内容体自己带 data-role（pageRole 只做断言锚点，不再重复挂一层，
                            //   否则同一个 data-role 会出现两个节点）。
                            h('div', { 'data-role': 'panel-overlay-body', 'data-page': pageRole, style: { display: 'flex', flexDirection: 'column', gap: '12px', minWidth: '0' } },
                                children)));
                };
                /* PANEL-OVERLAY:END */
                const v5PlanBody = h('div', {
                    'data-role': 'goal-page-plan',
                    style: { display: 'flex', flexDirection: 'column', gap: '12px', minWidth: '0' },
                },
                    h('div', {
                        'data-role': 'panel-plan-plan',
                        style: { display: 'flex', flexDirection: 'column', gap: '4px' },
                    },
                        h('div', { style: { fontSize: '13px', fontWeight: '600' } }, '执行方案'),
                        v5Plan === null
                            ? h('div', { 'data-role': 'panel-plan-empty', style: { color: 'var(--dsw-alias-label-secondary)' } }, '这个目标还没有执行方案')
                            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                                h('div', { 'data-role': 'panel-plan-version' }, `方案 v${Number(v5Plan.version ?? 0)}`),
                                // ★★ t43（t39 审查 F4）：预览的十段要与实现**逐段对得上** ——
                                //   补「目标」「背景」两行，并把「范围」拆回预览的两行（允许范围 / 不许动）。
                                h('div', { 'data-role': 'panel-plan-objective' }, `目标：${safeText(v5Plan.objective) || '（没写）'}`),
                                h('div', { 'data-role': 'panel-plan-background' }, `背景：${safeText(v5Plan.background) || '（没写）'}`),
                                h('div', { 'data-role': 'panel-plan-workitems' }, `工作项：${v5PlanWorkItems.length ? v5PlanWorkItems.map((one) => String(one?.title ?? one?.id ?? '')).join(' · ') : '（还没有）'}`),
                                h('div', { 'data-role': 'panel-plan-scope-in' }, `允许范围：${v5PlanScope && Array.isArray(v5PlanScope.in) && v5PlanScope.in.length > 0 ? v5PlanScope.in.join('、') : '（空）'}`),
                                h('div', { 'data-role': 'panel-plan-scope-out' }, `不许动：${v5PlanScope && Array.isArray(v5PlanScope.out) && v5PlanScope.out.length > 0 ? v5PlanScope.out.join('、') : '（空）'}`),
                                h('div', { 'data-role': 'panel-plan-constraints' }, `关键约束：${v5PlanConstraints.length ? v5PlanConstraints.map((one) => String(one ?? '')).join('；') : '（无）'}`),
                                h('div', { 'data-role': 'panel-plan-decisions' }, `已定方案：${v5PlanDecisions.length ? v5PlanDecisions.map((one) => String(one?.decision ?? one?.title ?? '')).join('；') : '（无）'}`),
                                h('div', { 'data-role': 'panel-plan-changelog' }, `改动记录：${v5PlanChangelog.length ? String(v5PlanChangelog.length) + ' 条' : '（无）'}`))),
                    h('div', {
                        'data-role': 'panel-plan-notes',
                        style: { display: 'flex', flexDirection: 'column', gap: '4px' },
                    },
                        h('div', { style: { fontSize: '13px', fontWeight: '600' } }, '未完结事项'),
                        v5Notes.length === 0
                            ? h('div', { 'data-role': 'panel-plan-notes-empty', style: { color: 'var(--dsw-alias-label-secondary)' } }, '没有未结事项')
                            : v5Notes.map((one) => h('div', {
                                key: `plan-note-${one.id}`,
                                'data-role': 'panel-plan-note',
                                style: { display: 'flex', flexDirection: 'column', gap: '2px' },
                            },
                                // ★★ t43（t39 审查 F9）：**id 要显示出来**（[n01] …），状态翻成中文。
                                h('span', {}, `${one.id === '' ? '' : `[${one.id}] `}${one.text}`),
                                h('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' } }, `状态：${one.statusText}`)))),
                    h('div', {
                        'data-role': 'panel-plan-next',
                        style: { display: 'flex', flexDirection: 'column', gap: '2px' },
                    },
                        h('div', { style: { fontSize: '13px', fontWeight: '600' } }, '下一步'),
                        h('div', {}, v5NextStep === '' ? '（没有下一步的读数）' : v5NextStep)),
                    execDocContent === ''
                        ? null
                        : h('div', {
                            'data-role': 'panel-plan-execdoc',
                            style: { display: 'flex', flexDirection: 'column', gap: '4px' },
                        },
                            h('div', { style: { fontSize: '13px', fontWeight: '600' } }, '目标执行文档'),
                            h('div', { style: { whiteSpace: 'pre-wrap' } }, execDocContent)));
                const v5ChangesBody = h('div', {
                    'data-role': 'goal-page-changes',
                    style: { display: 'flex', flexDirection: 'column', gap: '12px', minWidth: '0' },
                },
                    h('div', {
                        'data-role': 'panel-changes-body',
                        style: { display: 'flex', flexDirection: 'column', gap: '6px' },
                    },
                        v5Changes.length === 0
                            ? h('div', { 'data-role': 'panel-changes-empty', style: { color: 'var(--dsw-alias-label-secondary)' } }, '还没有变更记录')
                            // ★★ t43（t39 审查 F5）：**直接用台账卡那份行**（visibleRows）——
                            //   时间（timeShort）/ 修订号（revisionLabel）/ 来源（sourceLabel）/ 描述（why / what）。
                            : v5Changes.map((one, index) => h('div', {
                                key: `changes-${index}`,
                                'data-role': 'panel-change-item',
                                style: { display: 'flex', flexDirection: 'column', gap: '2px' },
                            },
                                h('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' } }, `${safeText(one?.timeShort)} · ${safeText(one?.revisionLabel)}${safeText(one?.sourceLabel) === '' ? '' : ` · ${safeText(one.sourceLabel)}`}`),
                                h('span', {}, safeText(one?.why) === '' ? safeText(one?.reason) : safeText(one.why)),
                                safeText(one?.what) === ''
                                    ? null
                                    : h('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' } }, safeText(one.what))))));
                const v5RecallBody = h('div', {
                    'data-role': 'goal-page-recall',
                    style: { display: 'flex', flexDirection: 'column', gap: '12px', minWidth: '0' },
                },
                    h('div', {
                        'data-role': 'panel-recall-body',
                        style: { display: 'flex', flexDirection: 'column', gap: '6px' },
                    },
                        v5RecallRows.length === 0
                            ? h('div', { 'data-role': 'panel-recall-empty', style: { color: 'var(--dsw-alias-label-secondary)' } }, '还没有召回记录')
                            // ★★ t43（t39 审查 F3）：**读服务端真字段**（cue / turn / text / at）。
                            //   标题行 = 「线索… · 第 N 轮」；正文 = text；时间 = at。
                            : v5RecallRows.map((one, index) => h('div', {
                                key: `recall-${index}`,
                                'data-role': 'panel-recall-item',
                                style: { display: 'flex', flexDirection: 'column', gap: '2px' },
                            },
                                h('span', { style: { fontWeight: '500' } }, `线索「${one.cue === '' ? '（未记线索）' : one.cue}」${one.turn > 0 ? ` · 第 ${one.turn} 轮` : ''}`),
                                h('span', {}, one.text === '' ? '（这条召回没有正文）' : one.text),
                                h('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' } }, `${one.noteId === '' ? '' : `[${one.noteId}] `}${one.at > 0 ? formatEntryTimeShort(one.at) : ''}`)))));
                // ★★ t43（用户拍板选①）：三个入口都是**真叠层浮窗**（role=dialog / 关闭 / 点遮罩关）。
                //   ★ 默认**都收起**（docOverlay 为空 ⇒ panelOverlay 返回 null，一个节点都不渲染）。
                const v5PlanModal = panelOverlay({
                    open: docOverlay === 'plan',
                    title: PANEL_PLAN_BUTTON_LABEL,
                    overlay: 'plan',
                    pageRole: 'goal-page-plan',
                    onClose: () => { setDocOverlay(null); },
                    children: v5PlanBody,
                });
                const v5ChangesModal = panelOverlay({
                    open: docOverlay === 'changes',
                    title: PANEL_CHANGES_MODAL_TITLE,
                    overlay: 'changes',
                    pageRole: 'goal-page-changes',
                    onClose: () => { setDocOverlay(null); },
                    children: v5ChangesBody,
                });
                const v5RecallModal = panelOverlay({
                    open: docOverlay === 'recall',
                    title: PANEL_RECALL_MODAL_TITLE,
                    overlay: 'recall',
                    pageRole: 'goal-page-recall',
                    onClose: () => { setDocOverlay(null); },
                    children: v5RecallBody,
                });

                const dashboard = h('div', {
                    'data-role': 'panel-dashboard',
                    style: { display: 'flex', flexDirection: 'column', gap: '12px', minWidth: '0' },
                },
                    // ① 顶部通栏：目标一句话 + 状态点 + 进度 + 两个现有入口。
                    h('div', {
                        'data-role': 'panel-dashboard-bar',
                        style: {
                            display: 'flex',
                            alignItems: 'center',
                            gap: '10px',
                            flexWrap: 'wrap',
                            minWidth: '0',
                            padding: '10px 12px',
                            border: '1px solid var(--dsw-alias-border-l2)',
                            borderRadius: '10px',
                            background: 'var(--dsw-alias-bg-module-platform)',
                        },
                    },
                        // ★★★ 「目标执行文档」「调整记录」两个按钮（用户 2026-11-26 原话：
                        //   「在目标追踪界面的进行中状态栏的左侧跟目标之前…按两个按钮…点击就可以打开这个文件」）。
                        //   ★ 位置：**顶栏最左边** —— 也就是「当前目标」文本**之前**、状态标签（进行中）**左侧**。
                        //   ★ 文档还没生成时**按钮置灰**并说清为什么（不许「点了没反应」）。
                        // ★★ v5（0.5.0）/ t36：顶栏**只留「执行方案」和「设置」**——
                        //   ① 「目标执行文档」与「执行方案」是同一件事 ⇒ 合并进执行方案浮窗；
                        //   ② 「调整记录」与里程碑卡右侧的「改动记录」重复 ⇒ 那个才是台账的正式入口。
                        //   （「设置」按钮在后面那一行，位置没动。）
                        h('button', {
                            'data-role': 'panel-plan-btn',
                            type: 'button',
                            className: 'gb-focus',
                            'aria-label': '打开执行方案',
                            title: '打开执行方案（方案 / 未完结事项 / 下一步）',
                            onClick: () => { setDocOverlay(docOverlay === 'plan' ? null : 'plan'); },
                            style: { ...DEBT_SMALL_BUTTON_STYLE, fontSize: DASHBOARD_OBJECTIVE_FONT_SIZE },
                        }, PANEL_PLAN_BUTTON_LABEL),

                        // 目标一句话（★ 2026-11-25 task-25 第 5 条：**不截断**，不够长就换行；
                        //   前面加「当前目标：」前缀标签，同一行）。
                        h('div', {
                            'data-role': 'panel-dashboard-objective',
                            title: dashboardObjective,
                            style: {
                                flex: '1 1 220px',
                                minWidth: '0',
                                // ★ 不许截断：去掉 overflow:hidden / textOverflow:ellipsis / whiteSpace:nowrap
                                overflowWrap: 'anywhere',
                                wordBreak: 'break-word',
                                fontSize: DASHBOARD_OBJECTIVE_FONT_SIZE,
                                fontWeight: '500',
                                lineHeight: '20px',
                                color: 'var(--dsw-alias-label-primary)',
                            },
                        },
                            h('span', {
                                'data-role': 'panel-dashboard-objective-label',
                                style: {
                                    color: 'var(--dsw-alias-label-secondary)',
                                    marginRight: '4px',
                                },
                            }, '当前目标：'),
                            h('span', {
                                'data-role': 'panel-dashboard-objective-text',
                                style: { color: 'var(--dsw-alias-label-primary)' },
                            }, dashboardObjective !== '' ? dashboardObjective : '还没有目标一句话')),
                        // 状态点（点 + 文字 + aria-label / title）。
                        h('span', {
                            'data-role': 'panel-dashboard-status',
                            'aria-label': `目标状态：${dashboardStatusText}`,
                            title: `目标状态：${dashboardStatusText}`,
                            style: {
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '6px',
                                flex: '0 0 auto',
                                fontSize: '12px',
                                lineHeight: '18px',
                                color: 'var(--dsw-alias-label-secondary)',
                            },
                        },
                            h('span', {
                                'data-role': 'panel-dashboard-status-dot',
                                'aria-hidden': 'true',
                                style: {
                                    display: 'inline-block',
                                    width: '10px',
                                    height: '10px',
                                    borderRadius: '50%',
                                    background: dashboardStatusColor,
                                },
                            }),
                            h('span', { 'data-role': 'panel-dashboard-status-text' }, dashboardStatusText),
                            // ★★★ 0.5.3（第二块）：「**等你确认完成**」——状态还是「进行中」，
                            //   但模型在**等你点头**（自动续跑已暂停）⇒ 面板要有一句人话，
                            //   不然用户看到的与实际发生的对不上。
                            ...(dashboardCompletionHint === ''
                                ? []
                                : [h('span', {
                                    'data-role': 'panel-dashboard-completion-hint',
                                    title: '模型已申请收尾，等你确认后才真的完成（自动续跑已暂停）',
                                    style: {
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '4px',
                                        flex: '0 0 auto',
                                        fontSize: '12px',
                                        lineHeight: '18px',
                                        color: 'var(--dsw-alias-state-warn-primary)',
                                    },
                                }, dashboardCompletionHint)])),
                        // 进度（3/5 条）。
                        h('span', {
                            'data-role': 'panel-dashboard-progress',
                            title: `已完成 ${dashboardDone} / ${dashboardTotal} 条验收条目`,
                            style: { ...badgeStyle },
                        }, `${dashboardDone}/${dashboardTotal} 条`),
                        // ★★ 已结案的验收：在**目标自己的展示区**（顶栏）标一句，
                        //   说清「另有 N 条已随目标结案」—— 不然进度条会让人以为还在进行中。
                        //   ★ 没有已结案的条目时**一个节点都不加**（展开数组而不是三元）。
                        ...(closedAcceptanceNotice.count > 0
                            ? [h('span', {
                                'data-role': 'panel-acceptance-closed-notice',
                                title: closedAcceptanceNotice.titles.join('\n'),
                                style: {
                                    ...cardDescStyle,
                                    margin: '0',
                                    color: 'var(--dsw-alias-label-tertiary)',
                                },
                            }, closedAcceptanceNotice.text)]
                            : []),
                        // ★★ 2026-11-25（task-25 第 5 条）：仪表盘顶栏的「同步」按钮**撤掉** ——
                        //   用户原话：「另外去掉这里的同步按钮，主会话有就行。」
                        //   （同步开关在**输入框上方那一条**里还有一份 —— 那才是主入口。）
                        //   ★ 同步**状态**（徽标 / 提示行）仍在面板里，只是不再能在这里点。
                        // 「设置」：开**设置弹层**（不是子页签）。
                        //   ★ 2026-11-24：原来这里是 document.querySelector 去 DOM 里找另一个按钮再点它 ——
                        //     那个按钮常常还没挂上/已经被换掉，点不到 = 真机「点了看着没反应」。
                        //     现在直接切本组件的 state，不绕 DOM。
                        h('button', {
                            'data-role': 'panel-dashboard-settings',
                            type: 'button',
                            className: 'gb-focus',
                            'aria-label': '打开设置（二审与轮次控制）',
                            onClick: () => { setSettingsOpen(true); },
                            // ★ 2026-11-25（task-25 第 5 条）：字号与「当前目标」正文**同一个值**
                            //   （用户原话：「右侧的状态栏几个按钮字体大点…跟目标字体一样大就行」）。
                            style: { ...DEBT_SMALL_BUTTON_STYLE, fontSize: DASHBOARD_OBJECTIVE_FONT_SIZE },
                        }, '设置')),
                    // ② 三列（窄屏自动塌成一列：CSS grid auto-fit，不用 JS 量宽度）。
                    h('div', {
                        'data-role': 'panel-dashboard-cols',
                        style: {
                            display: 'grid',
                            gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                            gap: '12px',
                            alignItems: 'start',
                            minWidth: '0',
                        },
                    },
                        // 2.1 接下来做什么（没做完的验收条目 + 它的里程碑）。
                        h('div', {
                            'data-role': 'panel-col-next',
                            className: 'gb-card',
                            style: cardStyle,
                        },
                            h('div', {
                                style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
                            },
                                h('h3', { 'data-role': 'panel-col-next-title', style: cardTitleStyle }, '目标里程碑详情'),
                                // ★★ t43（t39 审查 F7）：**与预览对齐** —— 预览里「改动记录」挂的是
                                //   **目标里程碑详情卡的标题**（addTitleLink(nextTitle, '改动记录')），
                                //   不是台账卡的标题。点开是「改动记录」那一页（不折叠台账卡）。
                                h('button', {
                                    'data-role': 'panel-changes-btn',
                                    type: 'button',
                                    className: 'gb-focus',
                                    'aria-label': '打开改动记录',
                                    title: '打开改动记录（改了哪些 / 为什么 / 变成什么样）',
                                    onClick: () => { setDocOverlay(docOverlay === 'changes' ? null : 'changes'); },
                                    style: { ...DEBT_SMALL_BUTTON_STYLE },
                                }, PANEL_CHANGES_MODAL_TITLE)),
                            // ★ 契约卡（目标原文 + 里程碑 + 勾选状态）搬到这里了
                            //   （用户原话：「那个目标契约界面…挪到仪表盘…就叫目标里程碑详情」）。
                            //   ★ data-role 不变（还是 contract-card）—— 它的测试还能用。
                            contractCard,
                            // ★ 2026-11-23 用户报障：「新的 UI 界面怎么都没数据」。
                            //   真相：这个会话 5 条验收**全部做完了**，所以待办本来就是空的；
                            //   但原来空态一律写「还没有验收条目」——把「都做完了」说成了「什么都没有」。
                            //   现在按实际情况分开说：没声明过验收 / 已经全做完 / 还有 N 条没做。
                            // ★★ UI-3（2026-11-26）：这一列**不再重播验收条 + 里程碑** ——
                            //   上面那张契约卡已经把每一条验收条和它下面的里程碑渲染过一遍了
                            //   （用户报障：「卡片内显示一遍，卡片外又整段重播了一遍纯文本」）。
                            //   ★ **只保留空态那句话**（它的职责是分清「没声明过验收 / 都做完了」）；
                            //     有待办时这里什么都不画 —— 条目在契约卡里。
                            // ★ 这里用的是**验收条**的待办数（dashboardAcceptanceTodoCount）——
                            //   「未完结事项」那一列的欠账条数是另一个数（dashboardPendingCount）。
                            // ★★ t56：勾不上诊断（**没有拒绝就一个节点都不加** —— 空区块一条都不画）。
                            ...(rejectDiagnoses.length === 0
                                ? []
                                : [createRejectDiagnosisSection(React, { diagnoses: rejectDiagnoses })]),
                            dashboardAcceptanceTodoCount === 0
                                ? h('div', { 'data-role': 'panel-next-empty', style: noteStyle },
                                    dashboardTotal === 0
                                        ? '这个会话还没有验收条目'
                                        : `验收都做完了（${dashboardDone}/${dashboardTotal} 条），当前没有待办`)
                                : null),
                        // 2.2 未完结事项（欠账 + 待定**混排成一列**，每条带标签）。
                        h('div', {
                            'data-role': 'panel-col-debts',
                            className: 'gb-card',
                            style: cardStyle,
                        },
                            h('div', {
                                style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
                            },
                                h('h3', { 'data-role': 'panel-col-debts-title', style: cardTitleStyle }, DASHBOARD_PENDING_TITLE),
                                // ★★ v5（0.5.0）/ t36：「召回记录」**开浮窗**（默认收起 —— 不点开就一条都不渲染）。
                                h('button', {
                                    'data-role': 'panel-recall-btn',
                                    type: 'button',
                                    className: 'gb-focus',
                                    'aria-label': '打开召回记录',
                                    title: '打开召回记录（按线索唤回过哪些事）',
                                    onClick: () => { setDocOverlay(docOverlay === 'recall' ? null : 'recall'); },
                                    style: { ...DEBT_SMALL_BUTTON_STYLE },
                                }, PANEL_RECALL_MODAL_TITLE)),
                            // ★★ 队列展示区：有**没销掉的记录**时必须一眼看见
                            //   （用户原话：「队列里销不掉的记录，用户在界面上看不见」）。
                            //   ★ **用展开数组而不是三元**：没有失败记录时这一列的 children
                            //     与改动前**逐字节相同**（回归保护，见 test/queue-failure-visible.test.mjs）。
                            ...(queueFailureNotice.count > 0
                                ? [h('div', {
                                    'data-role': 'panel-queue-failure-notice',
                                    title: queueFailureNotice.items.map((one) => one.reason).join('\n'),
                                    style: {
                                        ...cardDescStyle,
                                        color: 'var(--dsw-alias-state-error-primary)',
                                        fontWeight: '500',
                                    },
                                }, queueFailureNotice.text)]
                                : []),
                            // ★★ t56：**正式偏差单**（补证锁死时的正式出口）——
                            //   与欠账/待定**同一列**（用户原话：这一列就是「未完结事项」）。
                            //   ★ 没有偏差单时**一个节点都不加**（展开数组而不是三元）——
                            //     这一列的 children 必须与改动前逐字节相同
                            //     （回归保护见 test/queue-failure-visible.test.mjs）。
                            ...(dashboardDeviations.length === 0
                                ? []
                                : [h(DeviationList, { deviations: dashboardDeviations })]),
                            // ★★ t43：**note（备忘）也是这一列的内容** —— 空态判据必须把它算进去，
                            //   否则「只有备忘」时这一列显示「暂时没有」、note 一行都渲染不出来。
                            dashboardPending.length === 0 && dashboardAnomalyRows.length === 0 && v5Notes.length === 0
                                ? h('div', { 'data-role': 'panel-debts-empty', style: noteStyle }, '暂时没有')
                                // ★★ 2026-11-26：第 2 列**全量渲染**，但套**自己的滚动容器** ——
                                //   「一条都不砍」+「卡片不被撑爆」两件事同时成立（跟台账那一栏一套做法）。
                                //   ★ maxHeight = 5 条那么高（5 × 64px = 320px）：一眼能看 5 条，
                                //     多的**滚着看**（不是砍掉，也不是 30 条平铺出去把页面撑爆）。
                                // ★★ 2026-11-26（异常提醒分组）：这一列现在分**两组** ——
                                //   ① 欠账组（在上）：真欠账 + 用户说的待定；
                                //   ② 异常提醒组（在下）：纯提醒，不用处理。
                                //   ★ 2026-11-26（用户原话：「欠账清单跟未完结事项，你把这两个合并成一个，
                                //     他们都要显示在那个『未完结事项』里面去」）：① 那一组的组标题
                                //     现在就叫「未完结事项」（原来叫「我欠你的（欠账）」，只说了欠账）。
                                //   ★ 两组**共用这一个滚动容器**（不许新增第二个滚动容器）。
                                //   ★ 某组为空时**不画那个小标题**（不许出现空标题）。
                                : h('div', {
                                    'data-role': 'panel-pending-scroll',
                                    style: {
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: '8px',
                                        minWidth: '0',
                                        maxHeight: `${DASHBOARD_PENDING_TOP * DASHBOARD_PENDING_ROW_HEIGHT_PX}px`,
                                        overflowY: 'auto',
                                    },
                                },
                                    // ① 欠账组的小标题（**在上**）—— ★ 2026-11-26：这一组的组标题
                                    //   现在叫「未完结事项」（欠账 + 待定合成一组，每条仍带自己的来源标签）。
                                    //   ★ 2026-11-26（用户要求：「这一列别出现两处同名文字」）：那个组标题**已删** ——
                                    //     列标题本身就是「未完结事项」，再画一遍就是界面上两处同名文字。
                                    //     条目照排在这一组里（分组不变，只是不再重复写一遍标题）。
                                    ...dashboardPending.map((one) => h('div', {
                                        key: `dash-pending-${one.key}`,
                                        'data-role': one.kind === 'debt' ? 'panel-debt-item' : 'panel-queue-item',
                                        'data-kind': one.kind,
                                        style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '0' },
                                    },
                                        h('span', {
                                            'data-role': 'panel-pending-label',
                                            style: one.kind === 'debt'
                                                ? DASHBOARD_DEBT_TAG_STYLE
                                                : DASHBOARD_QUEUE_TAG_STYLE,
                                        }, one.label),
                                        h('span', { style: { color: 'var(--dsw-alias-label-primary)' } }, one.text),
                                        h('span', { style: DEBT_TABLE_SUBTEXT }, one.sub),
                                        // ★★ task-126：**来源标签真的渲染出来**（以前算了没挂 —— 用户看不出来）。
                                        //   「机器从你的话里抓到的承诺」/「机器从助手的话里抓到的承诺」/
                                        //   「我记的」/「我加的」—— 一眼分出这条是谁说的。
                                        // ★★ task-132：**有非空文字才渲染**（原来判的是 `=== ''`）——
                                        //   `undefined === ''` 是 **false** ⇒ 没有标签的行也照样渲染出一个
                                        //   `children: [null]` 的**空 span**（界面上一个字都没有，只多一截空白）。
                                        (typeof one.sourceLabel === 'string' && one.sourceLabel !== '')
                                            ? h('span', {
                                                'data-role': 'debt-source',
                                                style: DEBT_TABLE_SUBTEXT,
                                            }, one.sourceLabel)
                                            : null)),
                                    // ★★ t43（t39 审查 F2）：**note（备忘）也进这一列** ——
                                    //   与欠账 / 待定**同列**、不新增第四张卡；标签「备忘 · 未结」，
                                    //   带线索 / 已召回次数 / 来源；正文前面显示 [n01] 那种 id。
                                    ...v5Notes.map((one) => h('div', {
                                        key: `dash-pending-note-${one.id}`,
                                        'data-role': 'panel-note-item',
                                        'data-kind': 'note',
                                        style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '0' },
                                    },
                                        h('span', { 'data-role': 'panel-note-label', style: DASHBOARD_QUEUE_TAG_STYLE }, '备忘 · 未结'),
                                        h('span', { style: { color: 'var(--dsw-alias-label-primary)' } }, `${one.id === '' ? '' : `[${one.id}] `}${one.text}`),
                                        h('span', { 'data-role': 'panel-note-cue', style: DEBT_TABLE_SUBTEXT }, `线索：${one.cueText === '' ? '（未记线索）' : one.cueText}${one.surfacedCount > 0 ? ` · 已召回 ${one.surfacedCount} 次` : ' · 还没召回过'}`),
                                        one.source === ''
                                            ? null
                                            : h('span', { 'data-role': 'panel-note-source', style: DEBT_TABLE_SUBTEXT }, `来源：${one.source}`))),
                                    // ② 异常提醒组的小标题（**在下**）+ 每条提醒 + 一句「纯提醒」小字。
                                    dashboardAnomalyRows.length === 0
                                        ? null
                                        : h('div', {
                                            key: 'dash-pending-group-anomaly',
                                            'data-role': 'panel-pending-anomaly-title',
                                            style: DASHBOARD_GROUP_TITLE_STYLE,
                                        }, DASHBOARD_ANOMALY_GROUP_TITLE),
                                    ...dashboardAnomalyRows.map((one) => h('div', {
                                        key: `dash-pending-anomaly-${one.id}`,
                                        'data-role': 'panel-anomaly-item',
                                        'data-kind': 'anomaly',
                                        style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '0' },
                                    },
                                        h('span', { style: { color: 'var(--dsw-alias-label-primary)' } }, one.content),
                                        // ★ 每条后面那一句小字：这是**纯提醒**，不用清账（用户原话）。
                                        h('span', {
                                            'data-role': 'panel-anomaly-hint',
                                            style: DEBT_TABLE_SUBTEXT,
                                        }, DASHBOARD_ANOMALY_HINT))))),
                        // 2.3 最近改了什么（最近几条账本记录：时间 + 一句话）。
                        h('div', {
                            'data-role': 'panel-col-recent',
                            className: 'gb-card',
                            style: cardStyle,
                        },
                            // ★★ 2026-11-25 用户口径：这栏改名叫「目标和里程碑变更台账」，
                            //   并且**只记目标内容的变更**（过滤已由 LEDGER_VISIBLE_KINDS 收紧）。
                            //   原话：「最近做什么改成目标和里程碑变更台账，并且只记录目标和里程碑的变化，其他的不记录。」
                            h('h3', { 'data-role': 'panel-col-recent-title', style: cardTitleStyle }, PANEL_CHANGE_LEDGER_CARD_TITLE),
                            // ★ 台账筛选按钮：三个档（全部 / 仅主代理 / 仅子代理），紧跟在标题下面。
                            //   ★ 档位来自 LEDGER_FILTERS 常量；点击只改显示，不重新取数。
                            h('div', {
                                'data-role': 'ledger-filter-chips',
                                role: 'group',
                                'aria-label': '台账筛选',
                                style: {
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '6px',
                                    flexWrap: 'wrap',
                                    minWidth: '0',
                                },
                            }, ...ledgerFilterChips),
                            // ★★ T4（2026-12-12）：**只给了最近 N 条**时告诉用户一共多少条，
                            //   并给一个「加载全部」入口（发 `{ sessionId, entryLimit: 0 }` 取全量）。
                            //   ★ 老服务端（没有 `entriesTruncated`）⇒ 这整块**不渲染**（行为与从前一样）。
                            ledgerTruncationNotice === ''
                                ? null
                                : h('div', {
                                    'data-role': 'ledger-truncation',
                                    style: {
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '8px',
                                        flexWrap: 'wrap',
                                        minWidth: '0',
                                        color: 'var(--dsw-alias-label-tertiary)',
                                        fontSize: '12px',
                                        lineHeight: '18px',
                                    },
                                },
                                h('span', { 'data-role': 'ledger-truncation-text' }, ledgerTruncationNotice),
                                // ★★ t12（finding 11）：**已经是全量却还被裁**（会话超过服务端
                                //   硬上限）⇒ 不再给「加载全部」（点了也不会有更多，那是骗人）。
                                ledgerIsAtHardLimit
                                    ? null
                                    : h('button', {
                                        'data-role': 'ledger-load-all',
                                        type: 'button',
                                        className: 'gb-focus',
                                        onClick: () => { loadAllEntries(); },
                                        style: {
                                            padding: '2px 8px',
                                            borderRadius: '8px',
                                            border: '1px solid var(--dsw-alias-border-l2)',
                                            background: 'transparent',
                                            color: 'var(--dsw-alias-label-secondary)',
                                            fontSize: '12px',
                                            lineHeight: '18px',
                                            cursor: 'pointer',
                                        },
                                    }, '加载全部')),
                            dashboardRecent.length === 0
                                ? h('div', { 'data-role': 'panel-recent-empty', style: noteStyle }, '还没有变更记录')
                                // ★★ 2026-11-26：台账**全部渲染**，但套**自己的滚动容器** ——
                                //   「记录一条都不砍」+「卡片不被撑爆」两件事同时成立。
                                //   ★ overflowY: auto + maxHeight 320px（**不新增定位**：本仓只有
                                //     2026-11-06 那处 sticky 页签栏 —— 滚动靠 overflow，不靠 fixed/absolute）。
                                //   ★ 30 条也是 30 条（滚着看），不是「只给 5 条」；也**不加「显示更多」按钮**
                                //     （多一个交互就多一处会坏的）。
                                : h('div', {
                                    'data-role': 'panel-recent-scroll',
                                    // ★★ 2026-11-26：把 ref 真正挂上去 —— 上面那个「量宽度」的 effect
                                    //   靠它拿 DOM。不挂的话 `tableRef.current` 永远是 null，
                                    //   effect 会走 `if (!node) return` 提前退出（不崩，但宽度永远 0
                                    //   ⇒ 台账永远按四列排，窄窗口不合并「时间/修订」）。
                                    ref: tableRef,
                                    style: {
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: '8px',
                                        minWidth: '0',
                                        maxHeight: '320px',
                                        overflowY: 'auto',
                                    },
                                }, dashboardRecent.map((row, index) => h('div', {
                                    key: `dash-recent-${index}`,
                                    'data-role': 'panel-recent-item',
                                    style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '0' },
                                },
                                    h('span', { style: DEBT_TABLE_SUBTEXT }, `${row.timeShort} · ${row.revisionLabel}`),
                                    h('span', { style: { color: 'var(--dsw-alias-label-primary)' } }, row.why !== '' ? row.why : (row.what !== '' ? row.what : row.change))))))));
                // ★ 整页：**只有三列仪表盘**（主视图）。
                //   ★★ 2026-11-25（task-25 第 2 条）：旧 UI 的「契约详情」页（台账卡片）**整个撤掉** ——
                //     用户原话：「旧UI界面的台账和目标契约几个字都去掉，只保留新的UI界面。」
                //   ★ 顶层仍然只有**一个**页签（「目标追踪」），**不新增顶层页签**
                //     （conversation.view 的注册与 order 一律不动）。
                //   ★ `data-role="goal-page-root"` 是给 GoalTabs 里的滚动复位找锚点用的。
                //   ★★ 2026-11-24：「设置」改成**弹层** —— settingsOpen 为真时**整页**被换成
                //     「顶栏（← 返回 + 设置）+ 设置内容」。**不新增 fixed/absolute 定位**
                //     （本仓有测试禁止那两种），靠条件渲染实现「盖住整页」的观感。
                // ★ 清单状态**逐项检查**（外部输入，形状不可信 → 不许面板崩）。
                //   「二审」那张卡与「抽取模型」那张卡**共用**这一份（同一个清单，别造两份）。
                const catalogState = isPlainObject(catalog)
                    ? {
                        loaded: catalog.loaded === true,
                        options: Array.isArray(catalog.options) ? catalog.options : [],
                        unavailable: catalog.unavailable !== false,
                        notice: typeof catalog.notice === 'string' ? catalog.notice : MODEL_CATALOG_EMPTY_NOTICE,
                    }
                    : {
                        loaded: false,
                        options: [],
                        unavailable: true,
                        notice: MODEL_CATALOG_EMPTY_NOTICE,
                    };
                const settingsContent = h('div', {
                    'data-role': 'goal-page-settings',
                    style: { display: 'flex', flexDirection: 'column', gap: '12px', minWidth: '0' },
                },
                    // ★ 2026-11-07 用户原话：「10的配置页没有做好啊，我在目标最终里面没有看到啊，
                    //   要不你把二审模型和这个轮次的配置也放到同一个页面吧，就跟目标契约平级」。
                    //   → 二审（模型 + 轮次）与轮次控制（阈值 + 动作）都在这一块。
                    // ★★ 2026-11-24：弹层**关着**时不要白造二审卡片（它是一整棵元素树，
                    //   每次渲染都白造一次 —— 用户看不见，纯浪费）。
                    //   ★ `renderCriticCard` 内部**没有 hooks**（纯函数，只造元素）→ 放进条件分支安全。
                    //   ★ `StuckCard` **有 hooks**（useState / useEffect）→ 它的元素**留在原地**，
                    //     不挪进条件分支（本仓规矩：带 hooks 的组件不许挪进条件分支）。
                    settingsOpen
                        ? renderCriticCard(
                            critic, criticInput, criticOpen, criticSave,
                            toggleCritic, updateCriticRoute, updateCriticFallback,
                            updateCriticTimeout,
                            // ★★ task-182：审法（怎么审）**只改本地草稿**（不发请求）——
                            //   要落盘得点下面这张卡的「保存」按钮（保存时请求体带上草稿里的 enabled）。
                            updateCriticEnabled,
                            submitCritic,
                            // ★ 清单状态（外部输入，形状不可信 → 不许面板崩；见上面的 catalogState）。
                            catalogState,
                            // ★★ task-176：二审「最近一次没有评审」那句人话（空串 = 审过了，不显示）。
                            unreviewedNote,
                        )
                        : null,
                    // ★★ 2026-11-26（设置页拆三张卡 · A 方案）：「抽取模型」是**第二张独立卡**
                    //   （原来它挤在「二审设置」那张大卡里面 —— 现在两张卡各管各的）。
                    //   ★ 本卡**一个钩子都没有** → 可以**直接调用**渲染（不必 h(组件)）：
                    //     假 React 渲染出来的那棵树里也带着这张卡的内容（单测查得到）。
                    settingsOpen
                        ? RouteExtractCard({
                            critic,
                            input: criticInput,
                            catalog: catalogState,
                            // ★★ t23：路由抽取（目标卡抽取）那一路的改动回调（只动这一组）。
                            onRouteExtract: updateRouteExtract,
                            // ★★ task-182：抽取模型卡**自己保存、自己提示** ——
                            //   以前它借用二审那张卡的保存函数与提示状态 ⇒ 改抽取模型亮的是「二审已打开…」。
                            onSave: saveRouteExtract,
                            saveText: routeSave,
                            // ★★ task-176：抽取模型**还没单独配过** ⇒ 卡上方给一句。
                            followsCritic: routeExtractFollows,
                        })
                        : null,
                    // ★★ 2026-11-27（按设计稿收敛 · A 方案纵向堆叠）：设置页**三张卡** ——
                    //   二审 → 抽取模型 → 轮次控制（设计稿 .work/settings-redesign-full.html:227-321）。
                    //   ★ 「强制打断」不再是一张独立卡：它是「轮次控制」卡里的**第二个 zone**
                    //     （三个检测器都在那儿）；「安全闸」卡整张删掉（设计稿里没有它）。
                    //   ★ 「轮次控制」卡带钩子 → 元素**留在原地**（不挪进 settingsOpen 的条件分支）。
                    h(StuckCard, { stuck: state?.stuck ?? null }),
                    // ★★ t56：设置页**第四张卡「检测器」**——
                    //   **只有用户能关**（没有自动切换路径）：读一次当前模式（GET 那条路由），
                    //   用户点了才 POST 写模式；写失败显示**中文原因**，模式保持原样。
                    h(SentinelModeCard, { sessionId: state?.sessionId ?? '' }),
                    // ★★ v5（0.5.0）/ t37：设置页**新增两张全宽卡**（插话开关 / 安全拦截）。
                    //   ★ 位置：现有三张卡（抽取模型 / 轮次控制 / 检测器）**之后** ——
                    //     样稿（docs/ui-preview/v5-preview.html）就是「现有设置在前、新开关在后」。
                    //   ★ 这两张卡**各有自己的「保存」**：保存只写这张卡里的那几类
                    //     （走现有那条按类开关的写回通道：POST injection-toggles）。
                    settingsOpen
                        ? renderInjectionToggleCards({
                            h,
                            toggles: state?.injectionToggles ?? null,
                            draft: toggleDraft,
                            onToggle: setInjectionToggle,
                            onSave: saveInjectionToggles,
                            busy: toggleBusy,
                            texts: toggleTexts,
                        })
                        : null,
                    // ★★ t45（t40 审查 F3）：设置页**底部**补上样稿里那一句（≤80 字，不是噪音）——
                    //   「检测器只有你能关，模型侧没有开关」。检测器卡里也有一句（同一件事，
                    //   样稿就是两处都有）⇒ 用户滚到底也能看到同一句口径。
                    settingsOpen
                        ? h('div', {
                            'data-role': 'settings-detector-note',
                            style: {
                                fontSize: '11px',
                                lineHeight: '16px',
                                color: 'var(--dsw-alias-label-tertiary)',
                            },
                        }, SETTINGS_DETECTOR_NOTE)
                        : null);
                return h('div', {
                    className: 'gb-page',
                    'data-role': 'goal-page-root',
                    style: pageStyle,
                },
                    settingsOpen
                        ? h('div', {
                            'data-role': 'settings-overlay',
                            style: { display: 'flex', flexDirection: 'column', gap: '16px', minWidth: '0' },
                        },
                            // ── 页头（frontend-design：页面标题 / 返回 / 一句说明分三层） ──
                            h('div', {
                                'data-role': 'settings-bar',
                                style: {
                                    display: 'flex',
                                    alignItems: 'flex-start',
                                    gap: '12px',
                                    flexWrap: 'wrap',
                                    minWidth: '0',
                                    padding: '14px 16px',
                                    border: '1px solid var(--dsw-alias-border-l2)',
                                    borderRadius: '12px',
                                    background: 'var(--dsw-alias-bg-module-platform)',
                                },
                            },
                                h('button', {
                                    'data-role': 'settings-back',
                                    type: 'button',
                                    className: 'gb-focus',
                                    'aria-label': '返回目标面板',
                                    onClick: () => { setSettingsOpen(false); },
                                    style: {
                                        ...DEBT_SMALL_BUTTON_STYLE,
                                        // ★ 触摸目标够大（frontend-design：可点区域 ≥ 44px 高）。
                                        minHeight: '28px',
                                        flex: 'none',
                                    },
                                }, '← 返回'),
                                // ★ 页标题用真正的标题元素（h2）+ 一句说明（frontend-design 的标题层次）。
                                h('div', {
                                    style: {
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: '2px',
                                        minWidth: '0',
                                        flex: '1 1 200px',
                                    },
                                },
                                    h('h2', {
                                        'data-role': 'settings-title',
                                        style: {
                                            margin: 0,
                                            fontSize: '14px',
                                            fontWeight: '600',
                                            lineHeight: '20px',
                                            color: 'var(--dsw-alias-label-primary)',
                                        },
                                    }, '设置'),
                                    h('span', {
                                        'data-role': 'settings-desc',
                                        style: {
                                            fontSize: '12px',
                                            lineHeight: '18px',
                                            color: 'var(--dsw-alias-label-tertiary)',
                                        },
                                    }, '二审用哪种审法、用哪个模型，以及轮次控制。改完点各卡片里的「保存」。'))),
                            settingsContent)
                        : h('div', {
                            'data-role': 'goal-page-main',
                            style: { display: 'flex', flexDirection: 'column', gap: '12px', minWidth: '0' },
                        },
                            // ★★ 2026-11-24：取数失败的诊断**不再抢整页**（老式「失败卡」撤了），
                            //   改成仪表盘上方的一行小字 —— 诊断还在，但不是一整页旧界面。
                            loadFailureDetail !== null
                                ? h('div', {
                                    'data-role': 'panel-load-error',
                                    style: {
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: '2px',
                                        color: 'var(--dsw-alias-state-error-primary)',
                                        fontSize: '12px',
                                    },
                                },
                                    h('span', {}, `没读到目标状态：${loadFailureDetail.reason}`),
                                    h('span', {}, loadFailureDetail.sessionText),
                                    h('span', {}, loadFailureDetail.requestText),
                                    h('span', {
                                        style: {
                                            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                                            wordBreak: 'break-all',
                                        },
                                    }, loadFailureDetail.urlText),
                                    h('span', {}, loadFailureDetail.resultText))
                                : null,
                            // ★★ task-177：首次引导卡**从这里搬走了**（搬到**输入框上方那一行**）——
                            //   用户拍板：新用户不会主动来开「目标追踪」面板 ⇒ 引导得放在他天天看得到的地方。
                            //   ★ 面板里**不再渲染**这张卡（判据与文案一个字没改：判据仍是
                            //     `onboarding.shouldShow` + 本地「已看过」标记）。
                            dashboard,
                            // ★★ v5（0.5.0）/ t36 + t43：三个**叠层浮窗**（执行方案 / 改动记录 / 召回记录）。
                            //   ★ 挂在仪表盘之后（DOM 里在后 ⇒ 盖在上面），默认**都收起**。
                            v5PlanModal,
                            v5ChangesModal,
                            v5RecallModal,
                            h(GoalTabs, null,
                                h('div', {
                                    'data-role': 'goal-page-contract',
                                    style: { display: 'flex', flexDirection: 'column', gap: '12px', minWidth: '0' },
                                },
                                    // ★ 同步状态（第四态「同步丢了」）的**文字**那一半在这里；
                                    //   图形那一半（警告三角）在输入框左侧的同步按钮上。
                                    h('div', {
                                        'data-role': 'panel-sync-status',
                                        style: {
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '6px',
                                            flexWrap: 'wrap',
                                            minWidth: '0',
                                        },
                                    }, syncBadge, revisionBadge),
                                    syncNote))));
            };

            return renderPanel(props, sessionId, state, failure);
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
        const FallbackPanel = ({ message }) => h('div', { className: 'gb-page', style: pageStyle },
            h('div', { className: 'gb-card', style: cardStyle },
                h('h2', {
                    style: { ...cardTitleStyle, color: 'var(--dsw-alias-state-error-primary)' },
                }, `面板渲染失败：${message}`),
                h('div', { style: noteStyle }, '把这条消息发给模型即可定位。')));

        // ★★ 真 React（带 Component）→ 整棵面板挂到**错误边界**下面：
        //   子组件渲染抛的错、useEffect 里抛的错，边界都接得住
        //   （上面那个 try/catch 只包住 GoalPanel(props) 这一次调用 → 子组件与 effect 全漏网）。
        //   假 React（单测用的）没有 Component → 退回 try/catch 兜底（老口径一个字没改）。
        const ErrorBoundary = createGoalErrorBoundary(React);

        return function GoalPanelWithFallback(props) {
            if (ErrorBoundary !== null) {
                return h(ErrorBoundary, null, h(GoalPanel, props));
            }
            try {
                return GoalPanel(props);
            } catch (error) {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                return h(FallbackPanel, { message: safeText(error?.message ?? error) });
            }
        };
    }

    /**
     * 建「输入框上方的目标横幅」组件（React 由宿主模块表提供，不额外安装）。
     *
     * ★ 四态（都有用例钉住）：
     *   ① 无会话 id / 取数失败 / 没有目标 → **什么都不渲染**（不显示空条、不报错）；
     *   ② 折叠态：一行 —— 「目标」标签 + 目标摘要（单行省略）+「已改 N 次」
     *      + 有未看时的「N 处未看」+ 展开指示；
     *   ③ 展开态：完整目标文本 + 最近 3 条变更（两列）+「完整记录见「目标」页签」；
     *   ④ 纯只读：横幅里**没有**任何编辑 / 声明 / 写入入口。
     *
     * @param {any} React
     * @returns {(props: any) => any} 横幅组件
     */
    function registerGoalContract(ctx, React) {
        const slots = ctx?.slots;
        if (!slots || typeof slots.inject !== 'function' || typeof slots.register !== 'function') {
            return false;
        }
        // ★ 登记宿主的 uiWorkspace（「跳转原文」要靠它真的打开那场会话）。
        registerWorkspaceService(ctx);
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
                zh: {
                    'tab.goal': GOAL_TAB_LABEL,
                    // ★ 同步按钮的四态文案（缺翻译时按钮回退中文常量，不会是空按钮）。
                    'sync.goal': '已创建目标，点此开启同步',
                    'sync.nogoal': '未创建目标',
                    'sync.done': '已同步',
                    'sync.loading': '读取中…',
                    // ★ 目标生命周期（用户报障：完成不该显示成「同步丢了」）。
                    'sync.finished': '已完成',
                    'sync.paused': '同步已暂停',
                    'sync.unavailable': '无法同步',
                    'sync.lost': '同步丢了',
                    // ★ 待答问题入口的按钮文案（用户 2026-12-05 拍板）。
                    //   `%%COUNT%%` 是**我们自己的**占位符（不是宿主那套 `{param}` 语法）——
                    //   宿主那边就算做参数插值也碰不到它 ⇒ 条数由 formatPendingEntryLabel 自己填。
                    'pending.open': '查看待你回答的模型提问（还有 %%COUNT%% 个）',
                    'pending.close': '关闭提问窗口',
                    'pending.empty': '待答问题（已全部回答）',
                    'pending.word': '提问',
                },
                en: {
                    'tab.goal': 'Goal Contract',
                    'sync.goal': 'Goal created - click to enable sync',
                    'sync.nogoal': 'No goal yet',
                    'sync.done': 'Synced',
                    'sync.loading': 'Loading…',
                    'sync.finished': 'Completed',
                    'sync.paused': 'Sync paused',
                    'sync.unavailable': 'Cannot Sync',
                    'sync.lost': 'Sync Lost',
                    // ★ 待答问题入口的按钮文案（英文界面**不许留中文**）。
                    'pending.open': 'View model questions awaiting your answer (%%COUNT%% pending)',
                    'pending.close': 'Close question window',
                    'pending.empty': 'All pending questions answered',
                    'pending.word': 'Ask',
                },
            });
        } catch {
         // degrade: 没有 locale 服务也不影响（下面有兜底文案）
            // 没有 locale 服务也不影响（下面有兜底文案）
        }
        slots.inject('conversation.view', () => slots.register({
            name: 'conversation.view',
            id: GOAL_TAB_ID,
            order: GOAL_TAB_ORDER,
            locale: GOAL_TAB_ID,
            label: () => (translate ? (translate('tab.goal') || GOAL_TAB_LABEL) : GOAL_TAB_LABEL),
        }, createGoalPanel(React)));

        // ★ 输入框正上方那一行：**同步按钮 ｜ 进度条 ｜ 铃铛**（2026-12-06 用户点头的预览）。
        //   ★ 三样东西由**本插件自己渲染成一个条目**（一个容器、一行三段）——
        //     宿主那个槽是 list 语义：条目全宽、纵向堆叠 ⇒ 三个条目只会变成三行。
        //   ★ order=9 ⇒ 排在宿主原生目标横幅（conversation.input.dock、order=10）**正上方**
        //     （2026-12-06 用户要求「对调位置」：三段一行在上、原生横幅在下）。
        //   ★ 整段包 try/catch：这一行挂不上**不许**连累页签。
        try {
            slots.inject(GOAL_DOCK_ROW_SLOT, () => slots.register({
                name: GOAL_DOCK_ROW_SLOT,
                id: GOAL_DOCK_ROW_ENTRY_ID,
                order: GOAL_DOCK_ROW_ENTRY_ORDER,
                locale: GOAL_TAB_ID,
                label: () => (translate ? (translate('tab.goal') || GOAL_TAB_LABEL) : GOAL_TAB_LABEL),
            }, createGoalDockRowEntry(React, translate, ctx)));
        } catch (error) {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            console.warn('[dsh-goal-contract] 输入框上方那一行挂载失败（页签不受影响）:', error?.message ?? error);
        }
        // ★ 左侧栏那条「欠账清单」入口**已删**（2026-11-05 用户拍板）：
        //   以前注册两处 —— `sidebar.panellist`（图标条目，id=dsh-goal-contract-debts）
        //   与 keyed 的 `main`（正文，key=dsh-goal-contract-debts）。
        //   现在欠账清单在**「目标追踪」页签内部**（子页签「欠账清单」），
        //   左侧栏不再有它 —— 顶层只剩一个「目标追踪」页签。
        //   ★ **不再注册** `sidebar.panellist` / `main`（留着就还是一个左侧栏条目）。
        //   ★ 跨会话的全局视野改由页签里的「其他会话的欠账」折叠区承担。


        return true;
    }

    /* ══════════════ t56：勾不上诊断 + 检测器开关 + 偏差单展示 ══════════════ */

    /**
     * 分类 → 面板上的**中文徽标**（人看的那一层）。
     *
     * ★ key 与服务端 `src/accept-precheck.js` 的类别**同名**（英文 key 一字不差）——
     *   服务端那份是**给模型的权威诊断**，这里只是**给人看的徽标**。
     * ★ 七种说法对应施工总纲 §15.4 的口径：环境 / 证据太脆 / 证据与结论不对应 /
     *   验收写太硬 / 真没干完 / 二审没评审 / 原样重交。
     */
    const REJECT_BADGE_BY_CATEGORY = Object.freeze({
        env: '环境失败',
        'brittle-evidence': '证据太脆',
        'evidence-mismatch': '证据与结论不对应',
        compound: '验收写太硬',
        'implementation-detail': '验收写太硬',
        unprovable: '验收写太硬',
        'real-failure': '真没干完',
        'reviewer-down': '二审没评审',
        'repeat-evidence': '原样重交',
        'acceptance-replaced': '验收被改过',
        unknown: '读不出来',
    });

    /** 一句话「为什么」（面板上每个徽标后面跟的那一句）。 */
    const REJECT_WHY_BY_CATEGORY = Object.freeze({
        env: '命令没跑起来（环境问题），不是活没干。',
        'brittle-evidence': '证据写法脆（路径/引号/占位串），换一条能核对的证据。',
        'evidence-mismatch': '交上去的证据没对上这条要的结论。',
        compound: '一条验收里塞了多件事，拆成多条里程碑各自判。',
        'implementation-detail': '验收写成了实现细节，改成看得见的行为。',
        unprovable: '验收的说法不可证，换成带数字门槛的判据。',
        'real-failure': '证据命令真的跑了并失败了 —— 这次算没干完。',
        'reviewer-down': '二审自己没给出结论，不算你的锅。',
        'repeat-evidence': '这条证据跟上次原样重交了，得交一条新的。',
        'acceptance-replaced': '这条验收被改过了，旧的证据证明不了新标准。',
        unknown: '读不出可判定的读数，先把证据补齐。',
    });

    /**
     * 每类失败 → **三个下一步**。
     *
     * ★ **与服务端 `src/accept-precheck.js` 的 NEXT_STEPS 逐条对齐**（t80 判据②）：
     *   id / action / label / tool / params / detail **一字不改**（这张表是用 classifyReject
     *   逐类取出来生成的，不手打）。
     * ★ 每条既是 **`[动作, 一句话]`**（旧读法：`r[0]` = 动作，旧的核对脚本按这个读），
     *   又挂着**带字段名的对象**（id / action / label / tool / params / detail）——
     *   两边都读得懂，不用维护两份。
     * ★ 这张表只是**过渡期的回落表**：服务端一旦把 diagnosis 写进账本那条 reject 记录，
     *   面板就直接用服务端的（见 formatRejectDiagnosis）——那时这张表就用不上了
     *   （t80 判据③的长期方向）。
     * ★ 每类**恰好三条**，三条的动作互不相同（补证 / 改措辞 / 弃 / 偏差流程 里挑三个）。
     * ★ 真失败（`real-failure`）的三条里**一个字都不许出现「勾」** —— 真失败不许放行。
     */
    /**
     * ★★★ t191（R1）：**证据规则那一条 = 服务端那一份**（仓里**只有一份**）。
     *
     * ★ 本文件的顶部有一行 `import { EVIDENCE_REQUIRED_RULE } from './accept-precheck.js';`
     *   ⇒ 这里的值**直接来自服务端那一份常量**，不是手抄的第二份。
     *   ★ 浏览器产物是**单文件普通脚本**（构建段把 import 全剥掉）⇒ 构建段会把这行 import
     *     **内联成服务端那一份的值**（见 {@link buildClientArtifact}）——
     *     产物里的文字也永远来自**唯一那一份** ⇒ 两边不可能一起过期。
     *
     * @type {string}
     */

    const REJECT_NEXT_STEPS_BY_CATEGORY = Object.freeze({ ...NEXT_STEPS });

    /**
     * 徽标文案（读不到类别时给「读不出来」，**不猜**）。
     *
     * @param {any} category 类别。
     * @returns {string} 中文徽标。
     */
    function formatRejectBadge(category) {
        const key = String(category ?? '').trim();
        return REJECT_BADGE_BY_CATEGORY[key] ?? REJECT_BADGE_BY_CATEGORY.unknown;
    }

    /**
     * 面板侧的**徽标级**分类（**只给人看**，不是给模型的权威诊断）。
     *
     * ★ 权威分类是服务端 `classifyReject()`（它还给出置信度与更细的下一步）；
     *   面板这一份只从**账本里那条 reject 记录**（拒因 + 退出码 + 验收原文）取徽标。
     * ★ 判定顺序与服务端**逐条对齐**（口径写在服务端那份里）：
     *   二审挂了 → 验收被改过 → 环境 → 证据脆 → 原样重交 → 标准写得不对 → 证据对不上 → 真没干完。
     * ★ **服务端已经在记录里给了分类时直接用**（将来账本里带上 diagnosis 就自动生效）。
     *
     * @param {any} entry 账本里的一条记录（`kind:'reject'`）。
     * @param {string} [acceptanceText] 这条验收的原文（父条 + 子里程碑）。
     * @returns {string} 类别。
     */
    function classifyRejectForBadge(entry, acceptanceText = '') {
        const given = String(entry?.diagnosis?.category ?? entry?.accept?.diagnosis?.category ?? '').trim();
        if (given !== '') return given;
        const reason = String(entry?.reason ?? '');
        const accept = entry?.accept && typeof entry.accept === 'object' ? entry.accept : {};
        const exit = Number(accept.exitCode);
        const hasExit = Number.isFinite(exit);
        const signal = `${reason}\n${String(entry?.output ?? '')}`;
        const text = String(acceptanceText ?? '');
        if (hasExit && (exit === 127 || exit === 128 || exit === 129)) return 'env';
        if (/(复核|验收员|二审|评审员)[^\n]{0,12}(超时|挂了|挂掉|不可用|降级|degraded)/iu.test(signal)) return 'reviewer-down';
        if (/(整段替换|验收被改|改措辞|已作废)/u.test(signal)) return 'acceptance-replaced';
        if (/(找不到命令|命令不存在|不是内部或外部命令|command not found|缺少依赖|找不到模块|cannot find module|超时|cannot access current directory|EPERM)/iu.test(signal)) return 'env';
        if (/(引号|转义|未闭合|路径不对|路径写错|目录不对|文件不存在|找不到文件|No such file|Permission denied|拒绝访问|命令\s*[:：]\s*(command|file)\b)/iu.test(signal)) return 'brittle-evidence';
        if (/(原样重交|原封不动|重复提交|与上次完全相同|同一条证据再次|一模一样的证据)/u.test(signal)) return 'repeat-evidence';
        if (/(并且|以及|同时)/u.test(text)) return 'compound';
        if (/(flag|变量|行数|行号|实现|源码|字节|字段名|常量|函数名|标识符)/iu.test(text)) return 'implementation-detail';
        if (/(更好|更稳|更佳|更友好|更流畅|更智能|更高效)/u.test(text)) return 'unprovable';
        if (/^\s*(验收员|二审|复核员|复核|评审员|审查员)\s*说\s*证据不够/u.test(reason)) return 'evidence-mismatch';
        // ★ t80 判据：**读不出可判定的信号 ⇒ 落 'unknown'**（徽标「读不出来」）——
        //   **绝不当成真失败**（与服务端最后一档同一口径）。
        //   只有「命令真的跑了并失败（退出码 > 0）」才落真失败（服务端 ⑪ 一档）。
        return hasExit && exit >= 1 ? 'real-failure' : 'unknown';
    }

    /**
     * 一条 reject 记录的**面板诊断**（徽标 + 为什么 + 三个下一步）。
     *
     * ★ **优先用服务端给的 diagnosis**（t80 判据①）：账本那条 reject 记录里带
     *   `diagnosis` 时，**分类 / 为什么 / 三个下一步（带 tool、params、detail）全用服务端的**
     *   —— 服务端那份才是权威口径，面板不再自己拼。
     * ★ 服务端没给（现在 diagnosis 只在工具返回值里、还没写进账本）⇒ 回落本地表
     *   （那张表与服务端 NEXT_STEPS 逐条对齐，见 REJECT_NEXT_STEPS_BY_CATEGORY）。
     * ★ 真失败（`real-failure`）的 `canMark` 恒为 `false`，且三个下一步里**没有「勾」字**。
     *
     * @param {any} entry 账本里的一条 reject 记录。
     * @param {string} [acceptanceText] 这条验收的原文。
     * @returns {{category: string, badge: string, why: string, canMark: boolean|null,
     *            nextSteps: Array<{id: string, action: string, label: string,
     *                             tool: string, params: string, detail: string}>}} 诊断。
     */
    function formatRejectDiagnosis(entry, acceptanceText = '') {
        const category = classifyRejectForBadge(entry, acceptanceText);
        // ★ 服务端给的 diagnosis（账本记录里带了就用它 —— 权威口径）。
        const server = entry?.diagnosis && typeof entry.diagnosis === 'object' && !Array.isArray(entry.diagnosis)
            ? entry.diagnosis
            : null;
        const serverSteps = Array.isArray(server?.nextSteps)
            ? server.nextSteps.filter((one) => one && typeof one === 'object' && !Array.isArray(one))
            : [];
        const spec = REJECT_NEXT_STEPS_BY_CATEGORY[category] ?? REJECT_NEXT_STEPS_BY_CATEGORY.unknown;
        const nextSteps = serverSteps.length > 0
            ? serverSteps.map((one) => ({
                id: String(one.id ?? ''),
                action: String(one.action ?? ''),
                label: String(one.label ?? ''),
                tool: String(one.tool ?? ''),
                params: String(one.params ?? ''),
                detail: String(one.detail ?? ''),
            }))
            : spec.map((one) => ({
                id: String(one.id ?? ''),
                action: String(one.action ?? ''),
                label: String(one.label ?? ''),
                tool: String(one.tool ?? ''),
                params: String(one.params ?? ''),
                detail: String(one.detail ?? ''),
            }));
        const serverWhy = String(server?.why ?? '').trim();
        // ★ canMark：**永远不给「可以勾」** —— 服务端说 false 就是 false，其余一律 null。
        const canMark = server?.canMark === false
            ? false
            : (category === 'real-failure' ? false : null);
        return {
            category,
            badge: formatRejectBadge(category),
            why: serverWhy !== '' ? serverWhy : (REJECT_WHY_BY_CATEGORY[category] ?? REJECT_WHY_BY_CATEGORY.unknown),
            canMark,
            nextSteps,
        };
    }

    /**
     * 归约「哪些验收条目被拒了 + 各自什么毛病」（面板侧读，**只读**）。
     *
     * ★ 按**验收条原文**匹配（与服务端 reduceAcceptanceChecks 同一套规则：文本即身份）。
     * ★ 只保留**最后一次**拒绝（append-only：最后一条说了算）。
     *
     * @param {any[]} entries 账本条目（时间正序）。
     * @param {any} [acceptanceItems] 当前契约的验收条目（`{title, milestones}` 两层）。
     * @returns {Array<{text: string, milestone: string, badge: string, category: string,
     *                  why: string, canMark: boolean|null, nextSteps: object[]}>} 诊断列表。
     */
    function reduceRejectDiagnoses(entries, acceptanceItems = null) {
        const items = Array.isArray(acceptanceItems) ? acceptanceItems : null;
        const titles = items === null ? null : items.map((one) => safeText(one?.title));
        if (titles !== null) {
            const known = new Set(titles.filter((one) => one !== ''));
            for (const entry of Array.isArray(entries) ? entries : []) {
                if (!entry || typeof entry !== 'object') continue;
                if (String(entry.kind ?? '') !== 'reject') continue;
                const accept = entry.accept && typeof entry.accept === 'object' ? entry.accept : {};
                const text = safeText(accept.text);
                if (text === '' || !known.has(text)) continue;
            }
        }
        const byKey = new Map();
        for (const entry of Array.isArray(entries) ? entries : []) {
            if (!entry || typeof entry !== 'object') continue;
            if (String(entry.kind ?? '') !== 'reject') continue;
            const accept = entry.accept && typeof entry.accept === 'object' ? entry.accept : {};
            const text = safeText(accept.text);
            if (text === '') continue;
            if (titles !== null && !titles.includes(text)) continue;
            const milestone = safeText(accept.milestone);
            const milestoneText = safeText(accept.milestoneText);
            const key = milestone === '' ? text : `${text}｜${milestone}`;
            byKey.set(key, { entry, text, milestone, milestoneText });
        }
        const out = [];
        for (const [key, one] of byKey.entries()) {
            const full = one.milestoneText === '' ? one.text : `${one.text} ｜ ${one.milestoneText}`;
            const diagnosis = formatRejectDiagnosis(one.entry, full);
            out.push({
                key,
                text: one.text,
                milestone: one.milestone,
                milestoneText: one.milestoneText,
                category: diagnosis.category,
                badge: diagnosis.badge,
                why: diagnosis.why,
                canMark: diagnosis.canMark,
                nextSteps: diagnosis.nextSteps,
            });
        }
        return out;
    }

    /**
     * 「勾不上诊断」那块（**没有拒绝就不渲染** —— 空区块一条都不画）。
     *
     * @param {any} React 假/真 React。
     * @param {{diagnoses?: any[]}} [input] 诊断列表。
     * @returns {any} 元素（没有诊断时是 null）。
     */
    function createRejectDiagnosisSection(React, input = {}) {
        const h = React.createElement;
        const diagnoses = Array.isArray(input?.diagnoses) ? input.diagnoses : [];
        if (diagnoses.length === 0) return null;
        return h('div', {
            'data-role': 'panel-reject-diagnosis',
            className: 'gb-card',
            style: {
                boxSizing: 'border-box',
                border: '1px solid var(--dsw-alias-border-l2)',
                borderRadius: '10px',
                background: 'var(--dsw-alias-bg-module-platform)',
                padding: '12px 14px',
                minWidth: '0',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
            },
        },
            h('h3', { 'data-role': 'panel-reject-diagnosis-title', style: { margin: '0', fontSize: '13px' } }, '勾不上诊断'),
            ...diagnoses.map((one) => h('div', {
                key: one.key ?? one.text,
                'data-role': 'panel-diagnosis-item',
                'data-category': one.category,
                style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '0' },
            },
                h('div', { style: { display: 'flex', gap: '6px', alignItems: 'baseline', flexWrap: 'wrap', minWidth: '0' } },
                    h('span', {
                        'data-role': 'panel-diagnosis-badge',
                        style: {
                            border: '1px solid var(--dsw-alias-border-l2)',
                            borderRadius: '999px',
                            padding: '0 8px',
                            fontSize: '12px',
                            lineHeight: '18px',
                            color: 'var(--dsw-alias-label-primary)',
                        },
                    }, one.badge),
                    h('span', {
                        'data-role': 'panel-diagnosis-text',
                        style: { color: 'var(--dsw-alias-label-primary)', minWidth: '0' },
                    }, one.text),
                    one.milestoneText === ''
                        ? null
                        : h('span', {
                            'data-role': 'panel-diagnosis-milestone',
                            style: { color: 'var(--dsw-alias-label-tertiary)', minWidth: '0' },
                        }, one.milestoneText)),
                h('span', {
                    'data-role': 'panel-diagnosis-why',
                    style: { color: 'var(--dsw-alias-label-secondary)', minWidth: '0' },
                }, one.why),
                h('ul', {
                    'data-role': 'panel-diagnosis-steps',
                    style: { margin: '0', paddingLeft: '16px', display: 'flex', flexDirection: 'column', gap: '2px' },
                }, ...one.nextSteps.map((step) => h('li', {
                    'data-role': 'panel-diagnosis-step',
                    'data-action': step.action,
                    'data-step-id': step.id,
                    title: step.detail,
                    style: { color: 'var(--dsw-alias-label-secondary)', minWidth: '0' },
                },
                    h('span', { 'data-role': 'panel-diagnosis-step-label' }, `${step.action}：${step.label}`),
                    h('span', {
                        'data-role': 'panel-diagnosis-step-tool',
                        style: { color: 'var(--dsw-alias-label-tertiary)', marginLeft: '6px' },
                    }, `${step.tool} ｜ ${step.params}`)))))));
    }

    /* ── 检测器开关（设置页那张卡） ─────────────────────────────────── */

    /** 检测模式路由（相对路径，与服务端 src/state-route.js 一致；**不带前导斜杠**）。 */
    const SENTINEL_MODE_ROUTE = 'api/dsh-goal-contract/sentinel';

    /** 两档模式的中文名。 */
    const SENTINEL_MODE_LABELS = Object.freeze({ active: '新判定', legacy: '老判定' });

    /** 两档模式的口径说明（卡上给用户看的那一句）。 */
    const SENTINEL_MODE_HINTS = Object.freeze({
        active: '新判定：消息处理与空转按新规则判；勾不上会给出诊断与三个下一步。',
        legacy: '老判定：回到旧规则（消息处理与空转的旧口径），只保留老提示。',
    });

    /**
     * 模式 → 给用户看的说法（读不到 / 不认识的值一律当 `active`）。
     *
     * @param {any} mode 服务端给的模式。
     * @returns {{mode: string, label: string, hint: string}} 说法。
     */
    function describeSentinelMode(mode) {
        const key = String(mode ?? '').trim().toLowerCase();
        const normalized = key === 'legacy' ? 'legacy' : 'active';
        return {
            mode: normalized,
            label: SENTINEL_MODE_LABELS[normalized],
            hint: SENTINEL_MODE_HINTS[normalized],
        };
    }

    /**
     * 切模式的请求初始化（**POST + JSON**，与服务端那条路由一致）。
     *
     * @param {any} mode 要切的模式（`active` / `legacy`）。
     * @param {string} [sessionId] 会话 id（有就带上，服务端好发投影事件）。
     * @returns {{method: string, headers: object, body: string}} 请求初始化。
     */
    function buildSentinelModeRequestInit(mode, sessionId = '') {
        const target = String(mode ?? '').trim().toLowerCase() === 'legacy' ? 'legacy' : 'active';
        const session = String(sessionId ?? '').trim();
        return {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(session === '' ? { mode: target } : { mode: target, sessionId: session }),
        };
    }

    /** 服务端失败码 → 中文原因（面板上要显示的那一句）。 */
    const SENTINEL_ERROR_REASONS = Object.freeze({
        'method-not-allowed': '服务端不接受这个请求方式（这次没切）',
        'cross-origin': '这次切换被拦下了（不是同一个页面发出来的）',
        'invalid-json': '发给服务端的内容格式不对（这次没切）',
        'mode-rejected': '只接受「新判定 / 老判定」两档',
        'sentinel-config-write-failed': '检测模式写不进去（状态目录不可写）—— 这次切换没有生效',
        'sentinel-unavailable': '服务端现在读不到检测模式',
        network: '连不上服务端（这次没切）',
    });

    /**
     * 失败码 → 中文原因（认不出来就说「这次没切」，**不猜**）。
     *
     * @param {any} code 服务端给的 `error`。
     * @param {string} [fallback] 服务端自己给的中文原因（有就优先用它）。
     * @returns {string} 中文原因。
     */
    function describeSentinelError(code, fallback = '') {
        const reason = String(fallback ?? '').trim();
        if (reason !== '') return reason;
        const key = String(code ?? '').trim();
        return SENTINEL_ERROR_REASONS[key] ?? '这次没切（服务端没给出原因）';
    }

    /**
     * 设置页「检测器」那张卡（**独立组件**：自己的钩子自己挂）。
     *
     * ★ **只有用户能关**：卡上没有任何自动切换 —— 读一次当前模式（GET），
     *   用户点了才 POST 写模式；写失败显示**中文原因**，模式保持原样。
     *
     * @param {any} React 假/真 React。
     * @returns {any} 组件。
     */
    function createSentinelModeCard(React) {
        const h = React.createElement;
        const { useEffect, useState } = React;
        function SentinelModeCard(props) {
            const sessionId = String(props?.sessionId ?? '');
            const [mode, setMode] = useState('active');
            const [known, setKnown] = useState(false);
            const [busy, setBusy] = useState(false);
            const [error, setError] = useState('');
            useEffect(() => {
                let cancelled = false;
                (async () => {
                    try {
                        const response = await fetch(SENTINEL_MODE_ROUTE, { method: 'GET' });
                        if (!response || response.ok !== true) return;
                        const payload = await response.json();
                        if (cancelled) return;
                        const described = describeSentinelMode(payload?.sentinel?.mode);
                        setMode(described.mode);
                        setKnown(true);
                    } catch {
         // degrade: ★ 读不到 ⇒ 保持默认档（fail-open：面板照样能用，不挡用户）。
                        // ★ 读不到 ⇒ 保持默认档（fail-open：面板照样能用，不挡用户）。
                    }
                })();
                return () => { cancelled = true; };
            }, []);
            const switchTo = async (next) => {
                if (busy) return;
                setBusy(true);
                setError('');
                try {
                    const response = await fetch(SENTINEL_MODE_ROUTE, buildSentinelModeRequestInit(next, sessionId));
                    const payload = response && typeof response.json === 'function' ? await response.json() : null;
                    if (!response || response.ok !== true) {
                        setError(describeSentinelError(payload?.error, payload?.reason));
                        return;
                    }
                    const described = describeSentinelMode(payload?.sentinel?.mode);
                    setMode(described.mode);
                    setKnown(true);
                } catch {
         // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    setError(describeSentinelError('network'));
                } finally {
                    setBusy(false);
                }
            };
            const described = describeSentinelMode(mode);
            return h('div', {
                'data-role': 'sentinel-card',
                className: 'gb-card',
                style: {
                    boxSizing: 'border-box',
                    border: '1px solid var(--dsw-alias-border-l2)',
                    borderRadius: '10px',
                    background: 'var(--dsw-alias-bg-module-platform)',
                    padding: '12px 14px',
                    minWidth: '0',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                },
            },
                h('h3', { 'data-role': 'sentinel-card-title', style: { margin: '0', fontSize: '13px' } }, '检测器'),
                h('div', { 'data-role': 'sentinel-card-mode', style: { color: 'var(--dsw-alias-label-primary)' } },
                    `当前模式：${described.label}${known ? '' : '（还没读到，按新判定处理）'}`),
                h('div', {
                    'data-role': 'sentinel-card-hint',
                    style: { color: 'var(--dsw-alias-label-secondary)' },
                }, described.hint),
                h('div', { 'data-role': 'sentinel-card-actions', style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
                    h('button', {
                        'data-role': 'sentinel-card-switch',
                        'data-mode': described.mode === 'active' ? 'legacy' : 'active',
                        type: 'button',
                        disabled: busy,
                        onClick: () => switchTo(described.mode === 'active' ? 'legacy' : 'active'),
                        style: {
                            border: '1px solid var(--dsw-alias-border-l2)',
                            borderRadius: '8px',
                            padding: '4px 10px',
                            background: 'var(--dsw-alias-bg-module-platform)',
                            color: 'var(--dsw-alias-label-primary)',
                            cursor: busy ? 'default' : 'pointer',
                        },
                    }, described.mode === 'active' ? '切到老判定' : '切到新判定')),
                // ★★ v5（0.5.0）/ t37：检测器这张卡**只说明「只有你能关」**——
                //   轮次控制 / 自动续跑 / 空转拦截是**用户**的开关，**模型侧没有开关**。
                //   ★ 这里**不许**出现任何勾选框（模型能拨的开关一个都不许有）。
                h('div', {
                    'data-role': 'sentinel-card-note',
                    style: {
                        fontSize: '12px',
                        lineHeight: '18px',
                        color: 'var(--dsw-alias-label-tertiary)',
                    },
                }, '轮次控制 / 自动续跑 / 空转拦截：只有你能关，模型侧没有开关。'),
                error === ''
                    ? null
                    : h('div', {
                        'data-role': 'sentinel-card-error',
                        style: { color: 'var(--dsw-alias-state-error-primary)' },
                    }, error));
        }
        return SentinelModeCard;
    }

    /* ── v5（0.5.0）/ t37：设置页的两张开关卡（插话开关 / 安全拦截） ───────────────── */

    /**
     * 按类开关的**写回路由**（客户端这一份）。
     *
     * ★ 服务端那一份在 `src/state-route.js`（`INJECTION_TOGGLES_ROUTE_PATH`，**带**前导斜杠）。
     *   客户端这份**不带**前导斜杠 —— 跟同文件其它路由一个写法（面板可能挂在 `dsh-app://app/` 下，
     *   相对路径才不会被解析到自定义协议外面去）。
     *
     * @type {string}
     */
    const INJECTION_TOGGLES_ROUTE_PATH = 'api/dsh-goal-contract/injection-toggles';

    /**
     * 按类开关的**类名清单**（客户端这一份）。
     *
     * ★ 与服务端 `src/rules.js` 的 `INJECTION_TOGGLE_CLASSES` **逐字相同** ——
     *   客户端产物是普通脚本（不能 import 仓内文件），所以这里照抄一份；
     *   `test/client-settings-toggles.test.mjs` 有一条守卫钉住「两份逐字相同」（漂了就红）。
     * ★ 清单里的每一类都**真的接在生产注入点上**（不许出现死开关）。
     *
     * @type {ReadonlyArray<string>}
     */
    const INJECTION_TOGGLE_KEYS = Object.freeze([
        'repeat-correction',
        'repeat-soft',
        'idle-guard',
        'round-control',
        'subagent-interrupt',
        'session-status-line',
        'recall',
        'closing-list',
        'detector-notice',
        'unhandled-message',
        'task-notice',
        'pending-question',
    ]);

    /**
     * 设置页那两张开关卡的**内容清单**（事件类 / 安全提醒类）。
     *
     * ★ 口径（施工总纲 §5.5 + 用户已批准的 v5-preview 样稿）：
     *   · **插话开关（事件类）** —— 管「机器什么时候会往对话里插话」；
     *     关掉只是少插话，**不影响判定**。
     *   · **安全提醒（这两项只影响提醒）** —— 按类开关**只管注入（提醒）**：
     *     真门点是 `src/index.js` 里那几处 `className: 'idle-guard'` / `'round-control'`
     *     （**都在 `injectWithAudit` 上**）；**判定与停轮不查开关**
     *     （`disarmNativeGoal` 那两处不查）⇒ 关掉只是**少那句提醒**，
     *     **卡住照样会被拦下来**。
     *     ★ 所以这里**不许**写「关掉就没有拦截」「关掉后卡住不再自动拦」这类**假话**
     *     （t40 审查 F1：那句与同一张卡里另一句互斥）—— 一张卡里只留**一句**真话。
     * ★ 每一类一个开关、**独立管**（关掉哪一类就只少哪一类）。
     * ★ 页面上**只出现人话名**（代码类名只在注入审计那一页的小字里出现）。
     * ★ ★★ **开关表里的每一类都要出现在这两张卡上**（总纲 §5.5「设置页给每一类一个开关」）：
     *   少一类 ⇒ 审计日志里那一类用户就关不掉。
     *
     * @type {ReadonlyArray<{id: string, title: string, note: string, footNote?: string, rows: ReadonlyArray<{key: string, label: string, hint: string}>}>}
     */
    const INJECTION_TOGGLE_CARDS = Object.freeze([
        Object.freeze({
            id: 'event',
            title: '插话开关（事件类）',
            note: '管的是「机器什么时候会往对话里插话」。关掉只是少插话，不影响判定；每一类独立管。这些开关只有你能改，模型侧没有开关。',
            rows: Object.freeze([
                Object.freeze({
                    key: 'session-status-line',
                    label: '会话开始状态行',
                    hint: '开会话时插一行：目标、进度、下一步。关掉就没有那一行。',
                }),
                Object.freeze({
                    key: 'recall',
                    label: '备忘召回',
                    hint: '说到关键词时把相关备忘带出来。关掉就不再带（收尾清单不受它影响）。',
                }),
                Object.freeze({
                    key: 'closing-list',
                    label: '收尾清单',
                    hint: '收尾时列一遍清单和没销的备忘。关掉就没有那一段。',
                }),
                Object.freeze({
                    key: 'repeat-correction',
                    label: '文本重复纠偏（提醒）',
                    hint: '同一段话重复时提醒一次。关掉只是不提醒；「强制打断」里的检测照旧按它自己的次数走。',
                }),
                Object.freeze({
                    key: 'repeat-soft',
                    label: '文本重复软提醒',
                    hint: '重复但还不算严重时轻提醒一句。关掉就没有这一句。',
                }),
                Object.freeze({
                    key: 'subagent-interrupt',
                    label: '子代理被打断提示',
                    hint: '子代理被打断时告诉你一声。关掉就不告诉你。',
                }),
                Object.freeze({
                    key: 'unhandled-message',
                    label: '未处理消息提醒',
                    hint: '你这一轮没处理用户说的话时提醒你。关掉就不提醒。',
                }),
                Object.freeze({
                    key: 'detector-notice',
                    label: '检测器提醒',
                    hint: '检测器发现空转之类的情况时提醒你。关掉就不提醒。',
                }),
                Object.freeze({
                    key: 'task-notice',
                    label: '任务通知',
                    hint: '写锁释放等任务状态变化的通知。关掉就不通知。',
                }),
                Object.freeze({
                    key: 'pending-question',
                    label: '待答问题陪伴提醒',
                    hint: '有挂起的问题等你回答时提醒你。关掉就不提醒。',
                }),
            ]),
        }),
        Object.freeze({
            id: 'safety',
            // ★★★ t45（t40 审查 F1/F2 返修）：标题与说明改成**与实际两行一致**的真话。
            //   真门点（src/index.js）：`className: 'idle-guard'` / `'round-control'`
            //   **只在 `injectWithAudit` 里**（注入点）；`disarmNativeGoal` 那两处**不查开关**
            //   ⇒ 这两个开关**只管提醒**，管不了「拦不拦」「停不停」。
            //   ★ 所以标题**不叫「安全拦截」**（那会让人以为关掉就没人拦了），
            //   说明里也**不许**再出现「关掉就没有的那份保护」这句假话。
            title: '安全提醒（这两项只影响提醒）',
            note: '这两项只管「要不要提醒」：关掉只是少那句提醒，判定与停轮照旧 —— 卡住照样会被拦下来。',
            rows: Object.freeze([
                Object.freeze({
                    key: 'idle-guard',
                    label: '空转暂停提示',
                    hint: '关掉只是不再提醒；空转的判定与停轮照旧，卡住照样会被拦下来。',
                }),
                Object.freeze({
                    key: 'round-control',
                    label: '轮次控制提醒',
                    hint: '关掉只是不再提醒；轮次控制的判定照旧。',
                }),
            ]),
            // ★ 那三道硬闸（路径越界拦截 / 危险命令拦截 / 契约闸）**不是注入**，
            //   也不在按类开关那张表里 ⇒ **不给它们做假开关**（总纲：给不存在的类别一个开关是骗人）。
            //   这里只把名字写清楚，让用户知道「这三道闸不归上面这两项管」。
            footNote: '路径越界拦截 / 危险命令拦截 / 契约闸：固定闸，不提供开关（模型侧也没有开关）—— 不归上面这两项管。',
        }),
    ]);

    /**
     * 设置页**底部**那一句（与样稿逐字一致）：检测器只有用户能关，模型侧没有开关。
     *
     * ★ 为什么页面底部也有一句（检测器卡里已经有一句）：样稿
     *   （docs/ui-preview/v5-preview.html）**两处都有**（卡内一句 + 页面底部一句）
     *   ⇒ 这里照抄样稿，用户滚到底也能看到同一句。
     * ★ **≤80 字**（总纲 §5.3 的既定口径）⇒ 不是噪音。
     *
     * @type {string}
     */
    const SETTINGS_DETECTOR_NOTE = '检测器（轮次控制 / 自动续跑 / 空转拦截）只有你能关；模型侧没有开关。';

    /**
     * 某个类现在**开着没有**（读侧容错：形状不对 ⇒ 按默认「开着」）。
     *
     * ★ 草稿里**优先**于已存的值（草稿 = 用户勾了还没点保存的那几项）。
     *
     * @param {any} toggles 已存的那张表（`state.injectionToggles`）。
     * @param {any} draft 草稿（只存「与已存值不同」的那些键）。
     * @param {string} key 类名。
     * @returns {boolean} 开着 = true。
     */
    function injectionToggleValue(toggles, draft, key) {
        const name = String(key ?? '').trim();
        if (name === '') return true;
        const draftTable = draft && typeof draft === 'object' && !Array.isArray(draft) ? draft : {};
        if (Object.prototype.hasOwnProperty.call(draftTable, name)) return draftTable[name] === true;
        const table = toggles && typeof toggles === 'object' && !Array.isArray(toggles) ? toggles : {};
        const value = table[name];
        if (value === undefined) return true;
        return value !== false;
    }

    /**
     * 写回请求的初始化（**POST + JSON**，与服务端那条路由一致）。
     *
     * ★ 请求体形状：`{"toggles":{"<类名>": false}}` —— 服务端只认开关表里的类名。
     *
     * @param {Record<string, boolean>} toggles 要写的那几类。
     * @returns {{method: string, headers: object, body: string}} 请求初始化。
     */
    function buildInjectionTogglesRequestInit(toggles) {
        const table = toggles && typeof toggles === 'object' && !Array.isArray(toggles) ? toggles : {};
        const out = {};
        for (const key of INJECTION_TOGGLE_KEYS) {
            if (!Object.prototype.hasOwnProperty.call(table, key)) continue;
            out[key] = table[key] === true;
        }
        return {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ toggles: out }),
        };
    }

    /** 服务端失败码 → 中文原因（面板上要显示的那一句）。 */
    const INJECTION_TOGGLES_ERROR_TEXT = Object.freeze({
        'method-not-allowed': '服务端不接受这个请求方式（这次没保存）',
        'cross-origin': '这次保存被拦下了（不是同一个页面发出来的）',
        'invalid-json': '发给服务端的内容格式不对（这次没保存）',
        'no-known-injection-class': '请求里的开关名服务端不认（这次没保存）',
        'injection-toggles-write-failed': '开关写不进去（状态目录不可写）—— 这次没有生效',
        network: '连不上服务端（这次没保存）',
    });

    /**
     * 失败码 → 中文原因（认不出来就说「这次没保存」，**不猜**）。
     *
     * @param {any} code 服务端给的 `error`。
     * @param {string} [fallback] 服务端自己给的中文原因（有就优先用它）。
     * @returns {string} 中文原因。
     */
    function describeInjectionTogglesError(code, fallback = '') {
        const reason = String(fallback ?? '').trim();
        if (reason !== '') return reason;
        const key = String(code ?? '').trim();
        return INJECTION_TOGGLES_ERROR_TEXT[key] ?? '这次没保存（服务端没给出原因）';
    }

    /**
     * 设置页那两张开关卡（**纯函数**：不挂钩子 ⇒ 主面板不多挂一个钩子）。
     *
     * ★ 两张卡都是**全宽**（设置页本来就是单列纵排 ⇒ 每张卡占满整行）。
     * ★ 每张卡**各有自己的「保存」**（保存只写这张卡里的那几类）。
     *
     * @param {{h: Function, toggles?: any, draft?: any, onToggle?: Function, onSave?: Function, busy?: string, texts?: any}} input
     * @returns {any[]} 两张卡（数组）。
     */
    function renderInjectionToggleCards(input) {
        const h = input?.h;
        if (typeof h !== 'function') return [];
        const toggles = input?.toggles ?? null;
        const draft = input?.draft ?? {};
        const onToggle = typeof input?.onToggle === 'function' ? input.onToggle : () => {};
        const onSave = typeof input?.onSave === 'function' ? input.onSave : () => {};
        const busy = String(input?.busy ?? '');
        const texts = input?.texts && typeof input.texts === 'object' && !Array.isArray(input.texts) ? input.texts : {};
        const cardStyle = {
            boxSizing: 'border-box',
            // ★ 全宽（设置页是单列纵排 ⇒ 每张卡占满整行；不许写死像素宽）。
            width: '100%',
            border: '1px solid var(--dsw-alias-border-l2)',
            borderRadius: '10px',
            background: 'var(--dsw-alias-bg-module-platform)',
            padding: '14px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
            minWidth: '0',
        };
        const rowStyle = {
            display: 'flex',
            alignItems: 'flex-start',
            gap: '8px',
            flexWrap: 'wrap',
            minWidth: '0',
            cursor: 'pointer',
        };
        return INJECTION_TOGGLE_CARDS.map((card) => h('div', {
            'data-role': `injection-toggle-card-${card.id}`,
            className: 'gb-card',
            style: cardStyle,
        },
            h('h2', {
                style: {
                    margin: '0',
                    fontSize: '14px',
                    fontWeight: '600',
                    lineHeight: '20px',
                    color: 'var(--dsw-alias-label-primary)',
                },
            }, card.title),
            h('div', {
                'data-role': `injection-toggle-card-note-${card.id}`,
                style: {
                    fontSize: '12px',
                    lineHeight: '18px',
                    color: 'var(--dsw-alias-label-secondary)',
                },
            }, card.note),
            ...card.rows.map((row) => h('label', {
                'data-role': `injection-toggle-row-${row.key}`,
                style: rowStyle,
            },
                h('input', {
                    'data-role': `injection-toggle-${row.key}`,
                    type: 'checkbox',
                    checked: injectionToggleValue(toggles, draft, row.key),
                    onChange: (event) => onToggle(row.key, event?.target?.checked === true),
                }),
                h('span', {
                    style: {
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '2px',
                        flex: '1 1 240px',
                        minWidth: '0',
                    },
                },
                    h('span', {
                        style: {
                            fontSize: '13px',
                            fontWeight: '500',
                            lineHeight: '20px',
                            color: 'var(--dsw-alias-label-primary)',
                        },
                    }, row.label),
                    h('span', {
                        style: {
                            fontSize: '11px',
                            lineHeight: '16px',
                            color: 'var(--dsw-alias-label-tertiary)',
                        },
                    }, row.hint)))),
            card.footNote
                ? h('div', {
                    'data-role': `injection-toggle-card-foot-${card.id}`,
                    style: {
                        fontSize: '11px',
                        lineHeight: '16px',
                        color: 'var(--dsw-alias-label-tertiary)',
                    },
                }, card.footNote)
                : null,
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
                h('button', {
                    type: 'button',
                    className: 'gb-focus',
                    'data-role': `injection-toggle-save-${card.id}`,
                    disabled: busy === card.id,
                    onClick: () => onSave(card.id),
                    style: {
                        padding: '6px 16px',
                        borderRadius: '8px',
                        border: '1px solid var(--dsw-alias-border-l2)',
                        background: 'var(--dsw-alias-bg-layer-2)',
                        color: 'var(--dsw-alias-label-primary)',
                        fontSize: '13px',
                        lineHeight: '18px',
                        cursor: 'pointer',
                    },
                }, '保存'),
                String(texts?.[card.id] ?? '') === ''
                    ? null
                    : h('span', {
                        'data-role': `injection-toggle-save-text-${card.id}`,
                        style: {
                            fontSize: '12px',
                            lineHeight: '18px',
                            color: 'var(--dsw-alias-label-secondary)',
                        },
                    }, String(texts[card.id])))));
    }

    /* ── 正式偏差单（未完结事项区） ─────────────────────────────────── */

    /** 偏差单状态 → 中文名。 */
    const DEVIATION_STATUS_LABELS = Object.freeze({ open: '待复审', reviewed: '已复审', closed: '已结案' });

    /**
     * 归约账本里的**正式偏差单**（读侧，纯函数）。
     *
     * ★ 账本事件 `kind='deviation'`，载荷在 `entry.deviation`
     *   （reason / compensation / dueAt / status / createdAt —— 服务端 ledger.js 的形状）。
     * ★ **到期复审**要看得见 ⇒ 给了 `now` 才算 overdue（不给一律 false，不可瞎判）。
     *
     * @param {any[]} entries 账本条目（时间正序）。
     * @param {{now?: number}} [options] `now` 给了才算 overdue。
     * @returns {Array<{reason: string, compensation: string, dueAt: number, dueText: string,
     *                  status: string, statusLabel: string, overdue: boolean, createdAt: number}>} 偏差单列表。
     */
    function reduceDeviationRows(entries, options = {}) {
        const now = Number(options?.now);
        const hasNow = Number.isFinite(now) && now > 0;
        const out = [];
        for (const entry of Array.isArray(entries) ? entries : []) {
            if (!entry || typeof entry !== 'object') continue;
            if (String(entry.kind ?? '') !== 'deviation') continue;
            const payload = entry.deviation && typeof entry.deviation === 'object' ? entry.deviation : null;
            if (!payload) continue;
            const reason = String(payload.reason ?? '').trim();
            if (reason === '') continue;
            const statusKey = String(payload.status ?? 'open');
            const status = DEVIATION_STATUS_LABELS[statusKey] ? statusKey : 'open';
            const dueAt = Number(payload.dueAt);
            const due = Number.isFinite(dueAt) && dueAt > 0 ? dueAt : 0;
            const createdAt = Number(payload.createdAt);
            out.push({
                reason,
                compensation: String(payload.compensation ?? ''),
                dueAt: due,
                dueText: due === 0 ? '没写期限' : formatCardTime(due),
                status,
                statusLabel: DEVIATION_STATUS_LABELS[status],
                overdue: hasNow && status === 'open' && due > 0 && due < now,
                createdAt: Number.isFinite(createdAt) && createdAt > 0 ? createdAt : Number(entry.at ?? 0) || 0,
            });
        }
        return out;
    }

    /**
     * 「正式偏差单」那块（**独立组件**：展开状态挂在自己身上，不占主面板的钩子位）。
     *
     * @param {any} React 假/真 React。
     * @param {{deviations?: any[]}} [input] 偏差单列表。
     * @returns {any} 组件。
     */
    function createDeviationList(React, input = {}) {
        const h = React.createElement;
        const { useState } = React;
        function DeviationList(props) {
            const rows = Array.isArray(props?.deviations) ? props.deviations : [];
            const [expanded, setExpanded] = useState('');
            if (rows.length === 0) return null;
            return h('div', {
                'data-role': 'panel-deviation-group',
                style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '0' },
            },
                h('div', {
                    'data-role': 'panel-deviation-title',
                    style: { color: 'var(--dsw-alias-label-tertiary)', fontSize: '12px' },
                }, `正式偏差单（${rows.length} 张）`),
                ...rows.map((one, index) => {
                    const key = `${one.createdAt}-${index}`;
                    const open = expanded === key;
                    return h('div', {
                        key,
                        'data-role': 'panel-deviation-item',
                        'data-status': one.status,
                        'data-overdue': one.overdue ? 'true' : 'false',
                        style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '0' },
                    },
                        h('div', { style: { display: 'flex', gap: '6px', alignItems: 'baseline', minWidth: '0' } },
                            h('button', {
                                'data-role': 'panel-deviation-toggle',
                                type: 'button',
                                onClick: () => { setExpanded(open ? '' : key); },
                                style: {
                                    border: '1px solid var(--dsw-alias-border-l2)',
                                    borderRadius: '6px',
                                    padding: '0 6px',
                                    background: 'var(--dsw-alias-bg-module-platform)',
                                    color: 'var(--dsw-alias-label-primary)',
                                    cursor: 'pointer',
                                },
                            }, open ? '收起' : '展开'),
                            h('span', {
                                'data-role': 'panel-deviation-reason',
                                style: { color: 'var(--dsw-alias-label-primary)', minWidth: '0' },
                            }, one.reason),
                            h('span', {
                                'data-role': 'panel-deviation-status',
                                style: {
                                    color: one.overdue
                                        ? 'var(--dsw-alias-state-error-primary)'
                                        : 'var(--dsw-alias-label-tertiary)',
                                },
                            }, one.overdue ? `${one.statusLabel}（已到期）` : one.statusLabel)),
                        open
                            ? h('div', {
                                'data-role': 'panel-deviation-detail',
                                style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '0' },
                            },
                                h('span', {
                                    'data-role': 'panel-deviation-compensation',
                                    style: { color: 'var(--dsw-alias-label-secondary)' },
                                }, `补偿证据：${one.compensation === '' ? '（没写）' : one.compensation}`),
                                h('span', {
                                    'data-role': 'panel-deviation-due',
                                    style: { color: 'var(--dsw-alias-label-secondary)' },
                                }, `期限：${one.dueText}`))
                            : null);
                }));
        }
        return DeviationList;
    }



    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        registerGoalContract(ctx, React);
      },
    };
  },
});
