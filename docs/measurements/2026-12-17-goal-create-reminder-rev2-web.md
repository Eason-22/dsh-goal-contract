# 2026-12-17 目标创建提醒 rev2 · WSL 托管 Web 真机实测

- 被测版本：`dsh-goal-contract` 工作树 `dsh-16c09a49-6177`，commit `f20b76e`（基线 0.5.4；该工作树未合入 master 前做的隔离实测）。
- 环境：WSL2 Ubuntu-22.04；一个**隔离测试实例**：`/home/fg/.npm-global/bin/dsh --profile goal-reminder-web-test --port 5602 --no-open`；测试 profile 从 `web` profile 复制，`node_modules/dsh-goal-contract` 软链指向上面这棵工作树（`readlink -f` 已核对）。Node v24.15.0。Windows 侧用 ego-browser 打开 `http://127.0.0.1:5602/?token=<当次 token>`（token 不入库）。
- 模型：UI 上现读为 `DeepSeek V4.1 Flash`，推理等级 `Low`（页面按钮原文「选择模型，当前 DeepSeek V4.1 Flash，推理等级 Low」）；模型路由未手工改。
- 会话：`session-5258bd62-a454-46d5-8c24-cf322af9d8a3`，工作区 `/home/fg/test`，新建、无目标。
- 判据与结果（先写死，再跑）：

| # | 判据 | 结果 | 读数 |
| --- | --- | --- | --- |
| 1 | 第 1 轮（奇数）：无目标 → 不出现 `goal-create-reminder` 注入，不写该类审计，不建提醒状态 | ✅ | 页面没有 `上下文注入 / system` 块；`injections.jsonl` 无该会话的记录；`goal-create-reminder.json` 里无该会话条目（文件在 turn 2 才出现） |
| 2 | 第 2 轮（双数）：无目标 → 该回合注入一次，文案 210 码点且等于用户定稿，审计写 `turn:2 / chars:210 / injected:true`，不建目标 | ✅ | 审计原文（下）；页面出现 1 个 `上下文注入 / system` 块；会话日志里 `user/message.source.kind=system` 的正文与新文案逐字一致；模型思考里写明这条提醒是普通问题会忽略、未调用任何工具；页面底部仍是「未创建目标」 |
| 3 | 第 3 轮（奇数）：不新增注入 | ✅ | 页面 `上下文注入 / system` 块数仍为 1；审计仍只有 turn 2 一行 |
| 4 | 第 4 轮（双数）：无目标 → 再注入一次 | ✅ | `上下文注入 / system` 块数 1 → 2；审计多一行 turn 4；状态 `lastInjectedTurnKey="turn:4"`、`lastSuppressedTurnKey=""`，不再有 `deliverySeen` / `evidenceAt` |
| 5 | 全程模型没有被催着建目标（判据说的是讨论/闲聊/小活不用建） | ✅ | 4 轮里模型没有调用任何工具；页面仍显示「未创建目标」；turn 2 的思考原文：`The system reminder about goal creation is a simple question, ignore. Also they explicitly said don't create a goal. So just reply.` |

## 原始读数

`injections.jsonl`（该会话的 `goal-create-reminder` 恰两行）：

```json
{"at":1797518444648,"sessionId":"session-5258bd62-a454-46d5-8c24-cf322af9d8a3","turn":2,"class":"goal-create-reminder","chars":210,"reason":"双数轮且本会话仍无目标（同回合至多提醒一次，直到创建目标）","injected":true}
{"at":1797518501095,"sessionId":"session-5258bd62-a454-46d5-8c24-cf322af9d8a3","turn":4,"class":"goal-create-reminder","chars":210,"reason":"双数轮且本会话仍无目标（同回合至多提醒一次，直到创建目标）","injected":true}
```

`goal-create-reminder.json`（WSL 侧 `~/.dsh/storages/dsh-goal-contract/`，turn 4 之后）：

```json
{
  "version": 1,
  "sessions": {
    "session-5258bd62-a454-46d5-8c24-cf322af9d8a3": {
      "lastInjectedTurnKey": "turn:4",
      "lastInjectedAt": 1797518501095,
      "lastSuppressedTurnKey": ""
    }
  }
}
```

会话日志（`/home/fg/.dsh/sessions/--home-fg-test--/session-5258bd62-a454-46d5-8c24-cf322af9d8a3/session.v4.jsonl.zstd`，解压后 35 条事件）命中的注入消息：

```json
{"type":"user/message","time":1797518444687,"data":{"id":"52a12c95-1b1f-463d-a82b-0c9bdefe2467","role":"user","source":{"kind":"system"},"content":[{"type":"text","text":"【目标创建提醒】如果你和用户已经确认了实施方案，且接下来是要落地并验收的多步任务，请先调用 goal_lifecycle({ action: \"declare\", objective: \"这次要做成什么\", milestones: [{ title: \"做完能看见的结果\" }] }) 建好目标、里程碑及对应验收，再动手；如果还在讨论方案、只是查资料或回答提问，或者只是简单改个文档这类小活，不用创建目标，忽略本条即可。"}]}}}
```

同一份解压文本里：新文案前缀命中 = true；旧文案（「检测到你已经开始动手干活了」）= false。

页面读数（ego-browser snapshot 原文，存本目录的 `snap-*.txt`）：
- `snap-03.txt`（turn 2 之后）：`text "上下文注入" / text "system"` 第一次出现；模型思考段落含上面那句 ignore。
- `snap-04-turn3.txt`：`text "system"` 计数仍 1（turn 3 没新增）。
- `snap-05-turn4.txt`：`text "system"` 计数 2（turn 4 新增）；底部仍有「未创建目标」。

## 可重跑

- 本轮浏览器操作脚本：`round-01.mjs`（打开页面）、`round-02.mjs`（第 1 轮提问）、`round-03.mjs`（第 2 轮提问）、`round-04.mjs`（第 3、4 轮提问）；用 `ego-browser nodejs -e "await import('file:///.../round-03.mjs')"` 方式跑（脚本里的临时 token 已不含/已失效，重跑时需从新实例日志现读 token 替换）。
- 环境准备命令（本次实际执行）：
  - `cp -a /home/fg/.dsh/profiles/web /home/fg/.dsh/profiles/goal-reminder-web-test`
  - `ln -sfn <工作树绝对路径> /home/fg/.dsh/profiles/goal-reminder-web-test/node_modules/dsh-goal-contract`
  - `nohup /home/fg/.npm-global/bin/dsh --profile goal-reminder-web-test --port 5602 --no-open > /tmp/goal-reminder-web-test.log 2>&1 &`
- 实测完已停止该隔离实例并清理测试 profile；原 5601 `web` profile 与桌面 profile 未改其 link 目标。

## 限制

- 本轮只测了「无目标 → 第 1、2、3、4 轮」这一条主线；「已有目标不注入」在真机由单测/证据脚本覆盖，本轮没在 web 上另建目标去测（避免多造一个真实会话）。
- 测试实例里其它插件（dsh-superagent 锁冲突、agent-teams 复制后 import 失败）未全部激活；`dsh-goal-contract` 已激活并工作（上面的审计与状态由它写出）；被测功能不依赖它们。
- 页面上的注入块在默认折叠状态不显示正文；正文逐字一致性取自解压后的会话日志，不靠页面折叠块。
