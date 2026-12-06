# 2026-12-05 · 审计流水补字段：六个新字段在真机审计行里逐个可数（`pendingQuestions` 等）

> 本记录于 **2026-12-05** 写入。**读数是当天现读的**（真机审计流水文件 `idle-audit.jsonl` 当时的状态），
> 不是从别处搬来的历史数字。
> 原始数据源：本机 DSH 存储目录 `C:/Users/Administrator/.dsh/storages/dsh-goal-contract/idle-audit.jsonl`。

## 日期
- **实测当天：2026-12-05**（本机时间；审计流水首行时间戳 `2026-12-03T11:50:49.349Z` ⇒ 末行 `2026-12-05T14:04:43.131Z`）

## 版本
- 插件版本：`package.json` version **`0.3.0`**（**尚未发布**；npm 上最新仍是 0.2.11）
- 源码 commit：写这份记录时的仓库 HEAD **`01984927577e8f83515459a58af5638b9358d28c`**　`fix: 面板投影缓存有界 + 投影盖回取数逐字段判空`
- 这六个字段是 **0.3.0** 那一批补进去的（审计流水里 0.3.0 之前写的行没有这些字段 —— 见「限制」）

## 环境
- 宿主：Windows 桌面版 DSH（用户正在用的那个，`restartMode: app`）
- OS：Windows
- Node 版本：**v24.22.1**（`node -v`）
- 插件加载方式：本地工作区开发（`link:` 指向源码），未发布到 npm
- 审计流水文件（本机 DSH 存储目录，**append-only，还在长**）：
  `C:/Users/Administrator/.dsh/storages/dsh-goal-contract/idle-audit.jsonl`（每行一个 JSON 对象）

## 测什么
本记录覆盖 1 条对外声明（编号取自盘点报告 `.work/release-030/claims-data-inventory.md`）：

| 编号 | 对外声明原文 | 位置（CHANGELOG） |
|---|---|---|
| **#28** | 「- **审计流水补字段**：`sameCore` / `advR2` / `advR3` / `windowTurns` / `pendingQuestions` / `windowWhy`，真机能复核判定过程（以前只记结论，无法事后核对）。」 | `CHANGELOG.md:52-53` |

判据：
1. 六个新字段 **`sameCore` / `advR2` / `advR3` / `windowTurns` / `pendingQuestions` / `windowWhy`** 在**真实的审计行**里都能读到（不是只在代码里定义了）。
2. 每个字段的出现行数能数出来。
3. 末行能看到这些字段的**实际键名**。

## 怎么跑的
**本次实测用的 node 脚本（可直接照跑，MSYS Bash 里在仓库根执行）**：

```
node -e "
const fs=require('fs');
const p='C:/Users/Administrator/.dsh/storages/dsh-goal-contract/idle-audit.jsonl';
const raw=fs.readFileSync(p,'utf8');
const lines=raw.split('\n').filter(l=>l.trim());
const fields=['pendingQuestions','sameCore','advR2','advR3','windowTurns','windowWhy'];
console.log('total lines =',lines.length);
for(const f of fields){
  let n=0; for(const l of lines){ let o; try{o=JSON.parse(l)}catch(e){continue}; if(o && Object.prototype.hasOwnProperty.call(o,f)) n++; }
  console.log(f+' => '+n+' / '+lines.length);
}
const last=JSON.parse(lines[lines.length-1]);
console.log('last keys: '+Object.keys(last).join(','));
console.log('first at: '+(JSON.parse(lines[0]).at||'')+'  last at: '+(last.at||''));
"
```

**仓内已有的断言**（盘点报告 `.work/release-030/claims-data-inventory.md` 记录）：
`test/idle-guard.test.mjs:500-503/550/563/576/830/852`（覆盖 `sameCore`/`advR2`/`advR3`/`windowTurns`/`windowWhy`）。

## 原始读数
### 证据 ①：本次实测的命令输出（**原样贴出**）

```
total lines = 907
pendingQuestions => 425 / 907
sameCore => 425 / 907
advR2 => 425 / 907
advR3 => 425 / 907
windowTurns => 425 / 907
windowWhy => 425 / 907
last keys: at,sessionId,idle,noProgressRounds,sameCore,advR2,advR3,windowTurns,pendingQuestions,windowWhy,windowReadReason,windowSource,windowDegraded,idleConfirmation,idleEvidence,autoCheck,why,milestones,lastTextTail
first at: 2026-12-03T11:50:49.349Z  last at: 2026-12-05T14:04:43.131Z
```

⇒ **六个新字段全部在真实审计行里**，每个字段都出现在 **425** 行里（总行数 **907**）。

### 证据 ②：盘点报告 2026-12-05 早些时候读到的那一份（同一条命令、几十分钟前）

```
pendingQuestions => 418 / 900
sameCore        => 418 / 900
advR2           => 418 / 900
advR3           => 418 / 900
windowTurns     => 418 / 900
windowWhy       => 418 / 900
末行 keys：at,sessionId,idle,noProgressRounds,sameCore,advR2,advR3,windowTurns,
            pendingQuestions,windowWhy,windowReadReason,windowSource,windowDegraded,
            idleConfirmation,idleEvidence,autoCheck,why,milestones,lastTextTail
```

（来源：`.work/release-030/claims-data-inventory.md`，**未入库**。这一份与证据 ① 是**同一个文件在不同时刻的两次读数**：900 → 907 行、418 → 425 行。）

### 证据 ③：#28 声明原文（CHANGELOG）

> - **审计流水补字段**：`sameCore` / `advR2` / `advR3` / `windowTurns` / `pendingQuestions` / `windowWhy`，真机能复核判定过程（以前只记结论，无法事后核对）。

## 结论
- **#28 通过**：**六个新字段全部出现在真实的审计行里**（证据 ①：每个 425 / 907 行），末行的键名里六个都在（证据 ① 的 `last keys` 一行）⇒ 「真机能复核判定过程」这句话**有真机数据支撑**。
- 特别地：**`pendingQuestions` 在仓内 `test/` 下当时没有正向断言**（盘点报告原话），但**真机数据里它确实在** —— 这正是这条声明最好的证据。

## 证据文件
- **原始数据源**：`C:/Users/Administrator/.dsh/storages/dsh-goal-contract/idle-audit.jsonl`（**未入库**；本机 DSH 存储目录，不进版本库、不进 npm 包，append-only 一直在长）。
- **盘点报告**：`.work/release-030/claims-data-inventory.md`（**未入库**，只做定位与另一时刻的读数）。
- 本记录：**入库**（`docs/measurements/2026-12-05-audit-stream-fields.md`）。
- **没有截图、没有导出文件留档** —— 原始读数是当场数出来的。

## 限制
- **★ 425 / 907 不是「覆盖率指标」，是「这些字段从哪一行开始才有」。** 前 **482** 行（`907 - 425`）是 0.3.0 之前写的，**没有**这些字段 —— 这也解释了为什么不是 907/907。**这六行的分母不能被当成「字段覆盖率」对外宣传。**
- **★ 文件一直在长，这个数每次读都不一样**（900 → 907 / 418 → 425，证据 ①②）。**任何对外材料引用这个数都必须带时间戳**（至少到分钟）。
- **`pendingQuestions` 在仓内 `test/` 下没有正向断言**（只有 `sameCore`/`advR2`/`advR3`/`windowTurns`/`windowWhy` 被 `test/idle-guard.test.mjs` 覆盖）—— 真机数据有，自动化断言还缺。
- 本次实测**只读不写**本机 DSH 存储目录（只 `readFileSync` + 计数，**没有写入、没有删除**）。
- 本次实测**没有跑 `test/`**，只做了字段计数；仓内断言的通过与否**本记录不背书**。
- 审计流水是**本机**数据：别的用户装了插件后行数与字段分布会完全不同（取决于他们跑过多少轮）。**这不是通用指标。**
