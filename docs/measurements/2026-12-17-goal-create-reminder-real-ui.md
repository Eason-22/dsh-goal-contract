# 2026-12-17 目标创建提醒真机验收记录

- 被测版本：dsh-goal-contract 0.5.3（源码工作树提交 f78bf23，主检出合并提交 3bbd7d6）
- 环境：Windows 桌面客户端 DeepSeek Harness（窗口 1920×1040），profile=desktop（`link:` 加载主检出）；Node v24.22.1
- 重载证据：`continuum_apply` 返回 `did=reload`、`replaced=["dsh-goal-contract"]`，页面无需刷新

## 已确认

1. 重载后系统消息出现：“The earlier instructions from dsh-goal-contract:goals-and-milestones no longer apply.” —— 旧系统提示段已从本会话失效。
2. 桌面窗口真实打开“目标契约”→“设置”→“插话开关（事件类）”：滚动到底可见新增“目标创建提醒”行，复选框默认勾选；说明文字为“你已经动手干活、这个会话却还没有目标时，提醒你创建目标、里程碑及对应验收。关掉只是不再提醒；不会自动建目标，也不会拦工具。”
3. 截图：`C:/Users/Administrator/AppData/Local/Temp/ga2-ui-6.png`（设置页含目标创建提醒行）。

## 真实注入

- 在仍无目标的当前主会话（session-c180627a-bb08-46bd-8c49-e64b9dd9eb8a）用 write 工具写入本验收记录后，下一个模型步实际收到完整的逐字【目标创建提醒】文案（181 码点，与用户给定版本一致）。
- injections.jsonl 实际新增一条：`{"at":1797484733312,"sessionId":"session-c180627a-bb08-46bd-8c49-e64b9dd9eb8a","turn":60,"class":"goal-create-reminder","chars":181,"reason":"已出现真实交付动作且本会话仍无目标（每个新 turn 提醒一次，直到创建目标）","injected":true}`；审计总数 449 条，其中 goal-create-reminder 1 条。
- 状态文件 goal-create-reminder.json 的本会话条目：deliverySeen=true、evidenceAt=1797484733293、lastInjectedTurnKey="turn:60"、lastInjectedAt=1797484733312；注入发生时账本 kinds 仍无 declare。

## 创建目标后停止

- 按提醒调用 `goal_lifecycle({ action: "declare", ... })`，账本新增 declare（revision 1，3 个里程碑）；之后再次读取审计与状态：injections.jsonl 仍为 449 条、goal-create-reminder 仍只有前面那 1 条，没有新增提醒注入；状态文件本会话条目 deliverySeen=false、evidenceAt=0（已有目标后清零），lastInjectedTurnKey="turn:60" 保留。
- 结论：真实无目标会话写入工作区文件后成功收到逐字目标创建提醒；创建目标后提醒停止。设置页真实界面已确认“目标创建提醒”开关存在、默认勾选且说明文字与契约一致；重载后旧系统提示段不再生效。
