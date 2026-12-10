# 2026-12-06 · `goal_ask` 描述结构：0.3.0 更新日志承诺的三样东西逐条在描述里（只证文案，不证行为）

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

> 本记录于 **2026-12-06** 写入。**读数是当天现读的**（描述文本取自当天源码的运行时值，测试与变异读数取自当天跑的命令）。
> ★ 本记录只覆盖**文案结构**：它证明「更新日志承诺的那几句话确实写在了 `goal_ask` 的 description 里，
> 而且有断言钉住、以后被改坏会红」。它**不证明**「模型会照做」—— 见「限制」。

## 日期

- **实测当天：2026-12-06**（本机时间）

## 版本

- 插件版本：`package.json` version **`0.3.0`**（**尚未发布**；本次实测没有发版、没有发布到 npm）
- 源码 commit：写这份记录时的仓库 HEAD **`ccb05521f3a3f763ca0da46bdad16e6e1ed1226c`**　`修复：不再往会话日志写自定义事件（会把会话写坏）`
- ★ 被核对的那句对外承诺（**未改动**，只读引用）：`CHANGELOG.md:86`
  > - **`goal_ask` 描述重写**：把「挂上之后继续做别的」写清楚，并给出三条可执行判据与正反例。
- ★ 本次新增的断言：`test/tool-descriptions.test.mjs` —— 新用例
  「goal_ask 的 description 写清「挂上之后继续做别的」，并给出三条可执行判据与正反例」
  （并把 `goal_ask` 并入同文件既有的 700 码点长度闸）。
- ★ 描述本体：`src/tools.js:9281`（`name: 'goal_ask'`）→ `src/tools.js:9282-9301`（`description`）。

## 环境

- 宿主：Windows 桌面版 DSH（用户正在用的那个，`restartMode: app`）
  —— **本次实测没有启动、没有重启、没有改动宿主**：只读源码 + 跑仓内测试。
  WSL 里 5601 那个托管实例**没有碰**。
- OS：Windows
- Node 版本：**v24.22.1**（`node -v`）
- 插件加载方式：本地工作区开发（`link:` 指向源码），未发布到 npm
- 命令通道：MSYS Bash（`ops_bash`），仓库根目录执行；传给 Node 的路径写成 `C:/Users/...`

## 测什么

覆盖 1 条对外声明（**不是**「20 条可迁声明」编号体系里的那几条 —— 这一条在 0.3.0「其它」一节，
盘点报告里没有编号，所以本记录不写 `**#N**`）：

| 对外声明原文（`CHANGELOG.md:86`） | 声明里承诺了几样 | 位置（源码） | 判定 |
|---|---|---|---|
| 「把「挂上之后继续做别的」写清楚」 | 1 样 | `src/tools.js:9298` | **有** |
| 「并给出三条可执行判据」 | 1 样（三条，①②③） | `src/tools.js:9287`（导语）/ `9288`（①）/ `9289`（②）/ `9290`（③） | **有** |
| 「与正反例」 | 1 样（正例 + 反例） | `src/tools.js:9291-9292`（反例）/ `9293`（正例） | **有** |

判据（逐条写清「预期什么、怎么算对」）：

1. **描述里确实有那三样东西** —— 断言打在**运行时真值**上
   （`buildGoalToolDefinitions()` 产出的那份 `description`，也就是宿主真正注册给模型看的那份），
   不是读源码切片。
2. **三条判据是「三条」**：带 ①②③ 三个序号、**按 ①②③ 的顺序**、**用「；」连成同一段**、
   落在「这三种情况一律用 goal_ask」导语到该句句号之间的**同一句**里
   —— 散落在描述三处不算「三条可执行判据」；多出第 4 条（④）也不算「三条」。
3. **正例与反例都在**，且**反例排在正例前面**。
4. **「挂上之后继续做别的」那句话在**。
5. **判据不许是恒真的**：变异自检 —— 把真实 description 改坏（删句 / 删判据 / 打散判据 / 删反例 /
   删正例 / 删导语 / 多塞一条④），同一套判据必须判它「红」；只有原样那份判它「绿」。
6. ★ **只钉「描述里确实写了什么」**：断言里**没有**任何一条写成「模型会照做」——
   「模型读到这三条判据之后就会改用 `goal_ask`」这件事，本仓**没有任何实测依据**
   （没有盲测、没有真机行为读数、没有对照组），写成断言就是把没有的东西写成有。

## 怎么跑的

**在仓库根目录执行（MSYS Bash）**：

```
node --test test/tool-descriptions.test.mjs
node --test test/measurements-claims.test.mjs
node docs/measurements/check-records-fields.mjs
node --test test/
```

**取描述运行时真值的那条命令**（用来贴「原始读数」里的描述全文）：

```
node -e "
import('./src/tools.js').then(async (m) => {
  const { createLedger, memoryLedgerPort } = await import('./src/ledger.js');
  const defs = m.buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: createLedger(memoryLedgerPort()) });
  const d = defs.find(x => x.name === 'goal_ask');
  console.log('codepoints =', Array.from(d.description).length);
  console.log(d.description);
});
"
```

**变异自检**（判据 5）：本次用一个**放在仓外**的临时脚本 `mut.mjs` 跑（脚本全文见下方「证据文件」）。
它 import 仓里的 `src/tools.js` 取真实 description，把判据**逐条照抄** `test/tool-descriptions.test.mjs`
里那条新用例（同一顺序、同一判据），然后对 7 个变异体各判一次：

```
node mut.mjs
```

> ★ 为什么变异脚本放在仓外、不进版本库：本次的写区只有
> `test/tool-descriptions.test.mjs` 与 `docs/measurements/`（只新增这一份记录）；
> 变异脚本是**一次性核对工具**，它的结论已完整贴进下面「原始读数」，脚本全文也抄在记录里，别人照抄即可重跑。

## 原始读数

### 证据 ①：描述运行时真值（`node -e` 跑出来的原文）

```
codepoints = 643
★ 把问题挂起来，**不打断**这一轮（用户可能不在场，问题可以等）；用户回来答了，答案会自动回到这个会话。★ **需要用户拍板时必须用它，别在正文里干问**：用户可能不在场，问在正文里的话**永远等不到答复** —— 下一轮你只会把同一个问题原样再问一遍，一轮轮空转、白烧大量 token。★ 这三种情况**一律用 goal_ask，不许在正文里问**：① 需要用户在**两个以上选项**里选一个；② 要不要做一件**不可逆 / 对外**的事（删改已有数据、动生产环境、对外发送）；③ 方案要用户**拍板**才能开工。★ 反例：在正文里写「你选 A 还是 B？」—— 用户不在场时这句话没人接，下一轮你只会原样再问一遍。★ 正例：调 goal_ask 把 A/B 两个选项挂起来，然后**继续做别的能做的事**。★ 唯一的例外：答案必须立刻到手才能往下走（那种直接在正文里问就行）。★ 问题怎么写：写给**非技术用户**看 —— 不用术语、不用缩写、不用代码；每条问题都要说清「**为什么问**」和「**答了会发生什么**」。★ 措辞**已经写好就不要改写** —— 原样挂出去，别替用户润色。★ 挂上之后**继续做别的**：别停在等答案上。★★ T43：**用户已经在正文里回答了**你之前挂起的问题（用户可能没点卡片）⇒ 调 goal_ask（带 voidCallIds: ["<调用 id>"]、**不给 questions**）把那条**作废**，作废之后**不要再问它**。
```

### 证据 ②：更新日志那句原文（`CHANGELOG.md:86`，只读引用，未改动）

```
- **`goal_ask` 描述重写**：把「挂上之后继续做别的」写清楚，并给出三条可执行判据与正反例。
```

### 证据 ③：`node --test test/tool-descriptions.test.mjs` 的输出（原样）

```
✔ goal_contract 的 description 给出「改现有目标 vs 另起一件事」的判据，且不再点名已下线的工具 (0.7983ms)
✔ goal_item 的 evidence 参数说明给出正例与反例 (0.2281ms)
✔ goal_ask 的 description 写清「挂上之后继续做别的」，并给出三条可执行判据与正反例 (0.3316ms)
✔ 三个 description：新增段落不含威胁句式、整体不超 700 码点、既有文案仍在 (0.232ms)
ℹ tests 4
ℹ suites 0
ℹ pass 4
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 102.1229
```

### 证据 ④：变异自检的输出（原样，8 行）

```
PASS（断言没红）  原样（未变异）
FAIL（断言红了）  变异1：删掉「挂上之后继续做别的」整句  -> 丢「挂上之后继续做别的」
FAIL（断言红了）  变异2：删掉第②条判据  -> 丢第2条判据 / 判据顺序错 / 三条判据不连成一段
FAIL（断言红了）  变异3：三条判据打散到描述三处  -> 判据顺序错 / 三条判据不连成一段 / 判据句里枚举条数不是 3
FAIL（断言红了）  变异4：删掉反例  -> 丢反例
FAIL（断言红了）  变异5：判据句里多塞一条④  -> 判据句里枚举条数不是 3
FAIL（断言红了）  变异6：删掉正例  -> 丢正例 / 反例不在正例前
FAIL（断言红了）  变异7：判据导语被删  -> 丢判据导语 / 判据句里枚举条数不是 3
```

⇒ **7 个变异体全部被判红，原样那份判绿** —— 判据不是恒真。

### 证据 ⑤：另外三条命令的输出（原样）

`node --test test/measurements-claims.test.mjs`：

```
  README.md：收 26 句读数句，26 句有出处 / 0 句没出处
  README.en.md：收 20 句读数句，20 句有出处 / 0 句没出处
  CHANGELOG.md：收 84 句读数句，84 句有出处 / 0 句没出处
  自检：当前 130 句读数句，130 句有出处 / 0 句没出处（(c) 不看这个数字 —— 判据恒不恒真靠下面的变异自检证明）
✔ ★ 读数句守卫：README.md 里带读数的句子必须能对上一份 docs/measurements/ 记录 (3.7451ms)
✔ ★ 读数句守卫：README.en.md 里带读数的句子必须能对上一份 docs/measurements/ 记录 (1.9197ms)
✔ ★ 读数句守卫：CHANGELOG.md 里带读数的句子必须能对上一份 docs/measurements/ 记录 (5.5827ms)
✔ ★ 读数句守卫 · 判据自检：判据没写窄、也没写成恒真 (6.5873ms)
ℹ tests 4
ℹ suites 0
ℹ pass 4
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 99.5812
```

`node docs/measurements/check-records-fields.mjs`（节选：首行、**本记录那一行**、末行）：

```
docs/measurements/ 下待检记录 35 份（README.md 是模板本身，不检）

=== 一、字段检查 ===
  ...
  OK   2026-12-06-goal-ask-description-structure.md  (9/9 字段齐)
  ...
=== 二、20 条声明编号 -> 归属记录 ===
  ...
=== 三、限定原文检查 ===
  OK   #22  「不是已证实的结论」出现在：2026-12-04-body-card-not-rendered.md
  OK   #18  「不是通用指标」出现在：2026-12-03-ledger-shard-scan.md

全部通过：35 份记录字段齐，20 条声明都有归属，2 条限定原文都在。
```

（退出码 **0**。）

`node --test test/`（整仓）：

```
ℹ tests 2395
ℹ suites 0
ℹ pass 2395
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 40986.3343
```

（退出码 **0**；**fail 0**。）

## 结论

- **通过**：`CHANGELOG.md:86` 那句「`goal_ask` 描述重写」承诺的三样东西 —— **「挂上之后继续做别的」、
  **三条可执行判据**、**正反例** —— **全部确实写在 `goal_ask` 的 description 里**
  （证据 ① 的原文 + 证据 ③ 的用例通过）。
- 而且这三样**不是靠人眼看的**：现在有断言钉住（`test/tool-descriptions.test.mjs` 新用例），
  以后谁把描述改坏（删句 / 删判据 / 打散判据 / 删正例 / 删反例 / 多塞一条④），
  **那条用例会红**（证据 ④ 的 7 个变异体全部判红）。
- ★ 口径**只到「文案结构」为止**：「描述里写了三条判据与正反例」这件事有据；
  「模型读到之后会照做」这件事**本记录不背书、也证明不了**（见「限制」）。

## 证据文件

- **断言本体（入库）**：`test/tool-descriptions.test.mjs`
  —— 新用例「goal_ask 的 description 写清「挂上之后继续做别的」，并给出三条可执行判据与正反例」。
- **被测描述（入库）**：`src/tools.js:9281-9301`。
- **对外承诺原文（入库，未改动）**：`CHANGELOG.md:86`。
- **本记录（入库）**：`docs/measurements/2026-12-06-goal-ask-description-structure.md`。
- **变异自检脚本（未入库）**：本次跑的是临时目录下的 `mut.mjs`（仓外，**未进版本库**）。
  脚本全文抄在这里，别人照抄即可重跑：

  ```js
  // 变异自检：把真实 description 改坏，看新断言会不会红。
  // ★ judge() 与 test/tool-descriptions.test.mjs 里那条用例的判据**逐条一致**（同顺序、同判据）。
  import { pathToFileURL } from 'node:url';
  const repo = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract';
  const imp = (p) => import(pathToFileURL(p).href);
  const { buildGoalToolDefinitions } = await imp(repo + '/src/tools.js');
  const { createLedger, memoryLedgerPort } = await imp(repo + '/src/ledger.js');
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: createLedger(memoryLedgerPort()) });
  const real = defs.find(d => d.name === 'goal_ask').description;

  const CRITERIA = [
    '① 需要用户在**两个以上选项**里选一个',
    '② 要不要做一件**不可逆 / 对外**的事（删改已有数据、动生产环境、对外发送）',
    '③ 方案要用户**拍板**才能开工',
  ];
  const LEAD = '★ 这三种情况**一律用 goal_ask，不许在正文里问**';
  const ANTI = '★ 反例：在正文里写「你选 A 还是 B？」';
  const PRO = '★ 正例：调 goal_ask 把 A/B 两个选项挂起来，然后**继续做别的能做的事**。';

  function judge(text) {
    const fails = [];
    const leadAt = text.indexOf(LEAD);
    if (leadAt < 0) fails.push('丢判据导语');
    const at = CRITERIA.map(c => text.indexOf(c));
    CRITERIA.forEach((c,i)=>{ if(at[i]<0) fails.push(`丢第${i+1}条判据`); });
    if (!(at[0]<at[1]&&at[1]<at[2])) fails.push('判据顺序错');
    const block = text.slice(at[0], at[2]+CRITERIA[2].length);
    if (block !== `${CRITERIA[0]}；${CRITERIA[1]}；${CRITERIA[2]}`) fails.push('三条判据不连成一段');
    const regionEnd = text.indexOf('。', at[2]+CRITERIA[2].length);
    if (regionEnd <= 0) { fails.push('判据句没收尾'); return fails; }
    const region = text.slice(leadAt, regionEnd+1);
    if ((region.match(/[①②③④⑤]/g)||[]).length !== 3) fails.push('判据句里枚举条数不是 3');
    if (!text.includes('★ 挂上之后**继续做别的**：别停在等答案上。')) fails.push('丢「挂上之后继续做别的」');
    if (!text.includes(ANTI)) fails.push('丢反例');
    if (!text.includes(PRO)) fails.push('丢正例');
    if (text.indexOf(ANTI) >= text.indexOf(PRO)) fails.push('反例不在正例前');
    return fails;
  }

  const MUTANTS = {
    '原样（未变异）': real,
    '变异1：删掉「挂上之后继续做别的」整句': real.replace('★ 挂上之后**继续做别的**：别停在等答案上。',''),
    '变异2：删掉第②条判据': real.replace(CRITERIA[1], '② （空）'),
    '变异3：三条判据打散到描述三处': real.replace(/①([^；]*)；②([^；]*)；③([^。]*)。/, '③$3。①$1 ②$2'),
    '变异4：删掉反例': real.replace(ANTI, '（反例被删）'),
    '变异5：判据句里多塞一条④': real.replace('③ 方案要用户**拍板**才能开工。', '③ 方案要用户**拍板**才能开工；④ 多出来的一条。'),
    '变异6：删掉正例': real.replace(PRO, '（正例被删）'),
    '变异7：判据导语被删': real.replace(LEAD, '（导语被删）'),
  };
  for (const [name, text] of Object.entries(MUTANTS)) {
    const f = judge(text);
    console.log(`${f.length === 0 ? 'PASS（断言没红）' : 'FAIL（断言红了）'}  ${name}` + (f.length ? `  -> ${f.join(' / ')}` : ''));
  }
  ```

- **没有截图、没有导出文件留档** —— 原始读数是当场跑命令打出来的。

## 限制

- ★★ **本记录只证明「文案结构」，不证明「模型会照做」。**
  「模型读到这三条判据之后就会改用 `goal_ask`、不再在正文里干问」—— 这件事本仓**没有任何实测依据**：
  没有盲测、没有真机行为读数、没有对照组。**本记录与新增断言都不对这句话背书。**
  要对外宣称「模型会照做」，得先有一份带读数的实测记录；到那天为止，
  `CHANGELOG.md:86` 那句只能按「**文案已重写**」来读，不能按「行为已改变」来读。
- ★ 本次**没有真机验证**：没启动宿主、没重启 DSH、没改用户正在用的桌面版 DSH、
  没动 WSL 里 5601 那个托管实例。**测的是「仓库里这份源码产出出的 description」**，
  不是「某台真机上宿主实际注册给模型的那一份」。
- ★ 描述文本的**长度会随文案改写变化**：本次读数是 **643 码点**，同文件既有的长度闸上限是 **700 码点**。
  描述再长就会把那条闸顶红 —— 这不是本次新增的判据，是既有闸顺带把 `goal_ask` 纳入了检查范围。
- ★ 断言钉的是**运行时真值**（`buildGoalToolDefinitions()` 产出的 description），
  不是 `src/tools.js` 的源码切片：以后只是把同一句话挪到另一条拼接行上，断言**不会**红
  —— 这是**故意**的（运行时值不变 = 模型看到的东西没变 = 契约没被破坏）。
  代价是：改文案**措辞**（哪怕意思没变）会让用例红，那是**真的红了**，需要连带改更新日志那句话。
- 本次**只读** `src/**`、`CHANGELOG.md`、`locale/**`、其它测试文件；**没有改**它们
  （本单写区只有 `test/tool-descriptions.test.mjs` 与本记录）。
- 本次**没有 git commit**（工作区里那条改动仍未提交，与本仓其它未提交改动混在一起）。
