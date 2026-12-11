# 收口协议（谁在什么时候跑哪一条、失败了怎么办）

> 三条机制都挂在**一个入口** `scripts/close-out.mjs` 上（lock / check / baseline / scope / unlock 五步）；
> 每步的**最后一行**是「收口结论：…」，退出码 0 = 可收，1 = 拦住了，2 = 用法错。
> 三条 npm 命令（check:scope / check:lock / check:baseline）就是其中三步的快捷方式。

1. **队长派验证任务之前**：`node scripts/close-out.mjs lock --topic "第十五轮真机复验"` ⇒ 记下 HEAD + 工作区指纹 + 主题；失败就别派（没锁 = 结论无从核对）。
2. **锁没清时任何人都不许改代码**：改之前先跑 `node scripts/verify-lock.mjs write-gate`；非零 ⇒ 等窗口关。
3. **验证者交结论前必须跑它**：`npm run check:lock`（非零 = **字节失效**，窗口内仓库被动过，结论不能当通过依据）+ `npm run check:report -- docs/measurements/<报告>.md`（非零 = **报告不合格**：缺模型配置行 / 配置与实际不符 / 缺 lock 结论 / 样本没先在运行前冻结）—— **报告不合格不许结单**，逐条补完再重跑。
4. **验证窗口结束时**：`node scripts/close-out.mjs unlock` ⇒ 关窗口（不解锁 = 后面谁都不许改代码）。
5. **拍 codekg 基线之前 / 任务收口之前**：`npm run check:baseline` ⇒ 非零 = **拒绝收口**（工作区脏 / 基线指纹 ≠ HEAD）；确实该有未提交改动时加 `-- --dirty-ok` 显式放行。
6. **实现者：开工拍起点、收口按单归属** —— 开工时 `node scripts/close-out.mjs scope --snapshot-base --task <单号>`（记下 HEAD + 当时已脏的文件）；收口时 `npm run check:scope -- --scope "src/tools.js,test" --base .work/task-base.json` ⇒ 非零 = **写区越界**，任务不算完成；**不给 `--base` 会打印「无法按单归属」并按 HEAD 比全工作区**（t206 实测：并行 5 个单时误报 9 个越界，就因为这个）。
7. **越界要追认**：把 `[{file, approvedBy, why, taskId}]` 写进一个 JSON，用 `-- --waivers <file>` 带上去；没有追认记录就越界 ⇒ 非零。起点时就脏、但确实是你改的文件用 `--claim "a,b"` 显式认领（不认领就算别的单的）。
8. **队长收到「非零」时**：不许口头放行 —— 先补追认（或把越界改回写区），再重跑同一条命令。
9. **每次接完线先演练**：`npm run close-out:drill`（收口三件套）与 `npm run report:drill`（报告校验）⇒ 在临时目录里证明「越界 / 窗口内改仓 / 脏基线 / 坏报告」真的会拦（演练自己红 = 机制坏了）。
