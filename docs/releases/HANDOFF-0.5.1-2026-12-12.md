# 0.5.1 发版交接待办（2026-12-12）

## 现在到哪了
- 分支 `release/0.5.1` 已建、已提交 `docs/releases/v0.5.1.md`（提交 c7da8a0）。
- master 已包含 0.5.1 全部修复，全量测试 3378/3378 通过。
- 桌面 + 托管 web 实测都做过：页面/面板渲染通过；「我稍后把结果发你」记为未完结事项、「我已经把结果发你了」未记成承诺（两端账本都已核对）。
- **远端未动**：还没推分支、没建 PR、没建 Release。

## 按新版发版流程，剩下五步
1. `vault_apply`（dir=插件仓, repo=Eason-22/dsh-goal-contract, branch=release/0.5.1, secretName=…）绑定推送权限。
2. `vault_run` action=git-push，args 必须显式带 `secretName`、`dir`、`remote=origin`、`branch=release/0.5.1`。
3. `vault_run` action=github-pr-open（owner=Eason-22, repo=dsh-goal-contract, branch=release/0.5.1, base=master）。
4. 等 CI 绿（GitHub Actions）。
5. `vault_run` action=github-pr-merge（number=…, method=squash）→ 确认 master 上有该提交 → `vault_run` action=github-release（dir=插件仓, tag=v0.5.1, title, bodyFile=docs/releases/v0.5.1.md, prerelease=false）。

## 两个必须注意的闸
- **实测证据闸 `intake_verify`**：上面这些 vault 动作会被拦，要求提交六项真读数（真触发一次 / 版本号对得上 / 该清的清成 0 / 该写的文件读出来 / 真实输出原文 / 跨平台跑过）。提交前必须让工作区干净（`git status --porcelain` 为空），提交完到执行发版动作之间不许再写文件，否则指纹作废。
- Release 正文必须放仓库内并用 `bodyFile` 指向它（越界会被拒）。

## 发布口径
正式版（prerelease=false），npm 由 Release 触发；发完只看 Release 流水是否 success，不轮询 npm。
