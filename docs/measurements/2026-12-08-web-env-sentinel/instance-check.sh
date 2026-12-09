#!/bin/bash
# t1 环境实测 —— 托管 web 实例（5601）稳定性读数。
#
# 判据：间隔 6 秒两次 pgrep 输出**完全相同** = 实例没在崩溃循环；
#       软链指向工作树；access.json 里的 pid/bootId/token 是当前这一轮的。
#
# 用法（WSL 侧）：
#   wsl.exe -d Ubuntu-22.04 -- bash /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/docs/measurements/2026-12-08-web-env-sentinel/instance-check.sh
#
# 注：进程匹配用字符类 560[1] —— 正则只匹配字面量 5601，而本脚本自己的命令行里
#     写的是 560[1]，所以 pgrep 不会把自己算进去。
echo "=== 读数 1  t=$(date -Is) ==="
pgrep -af 'dsh web --port 560[1]'
sleep 6
echo "=== 读数 2  t=$(date -Is) ==="
pgrep -af 'dsh web --port 560[1]'
echo "=== access.json（pid / bootId / token） ==="
cat /home/fg/.dsh/storages/dsh-autorestart/access.json
echo "=== readlink -f 插件软链 ==="
readlink -f /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract
echo "=== dsh 版本 ==="
/home/fg/.npm-global/bin/dsh --version
