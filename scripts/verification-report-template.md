# 验证报告模板（每一轮真机/离线验证都照这个结构写）

> ★ 机制六：**「本次模型配置」那一行缺失 ⇒ 这份报告不合格**（环境没记 ⇒ 结论无从判断能不能信）。
> ★ 那一行的内容**原样贴** `npm run check:env` 的输出（别自己转述、别省略）。

## 一、本次环境（缺一行就不合格）

- 本次模型配置：抽取 <provider>/<model>（强度 <effort>）｜评审 <provider>/<model>（强度 <effort>）
  （来源：`npm run check:env` 的输出；与环境基准不一致 ⇒ **本轮结论不可信**，不许当通过依据）
- 环境基准：`scripts/env-baseline.json`（本轮有没有改基准：没有 / 改了，原因：…）
- 验证的字节：HEAD `<sha>`｜窗口锁：`node scripts/close-out.mjs lock` 的时间 <startedAt>

## 二、验证了什么（逐条：判据 → 读数 → 结论）

1. <判据> → <读数> → <通过 / 不通过>

## 三、跑过的命令（命令原文 + 退出码 + 读数）

- `<命令>` → exit <code> → <读数>

## 四、收口检查（三条机制 + 环境）

- 写区核对：`npm run check:scope -- --scope "…"` → exit <code>
- 验证窗口：`npm run check:lock` → exit <code>（非零 = 字节失效 ⇒ 这份结论不作依据）
- 基线卫生：`npm run check:baseline` → exit <code>
- 环境一致性：`npm run check:env` → exit <code>（非零 = 环境不一致 ⇒ 本轮结论不可信）

## 五、结论

- <结论 + 适用范围（哪台机器 / 哪个 profile / 哪个模型配置下成立）>
- 没验到的（明确写出来，别让人以为全验过了）：
