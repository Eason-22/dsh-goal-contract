#!/bin/bash
# 托管 web 实例体检：进程 / 端口 / token / 插件版本 / 启动失败字样。
# 只读检查，不重启、不改配置。
export PATH=/home/fg/.npm-global/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
LOG=/home/fg/dsh-web-supervisor.log

echo '=== 1. 进程 ==='
echo '--- supervisor (应为 1) ---'
pgrep -c -f '[s]upervise-web.sh'
echo '--- dsh web (应为 1) ---'
pgrep -c -f '[d]sh .*--port 5601'
pgrep -af '[d]sh .*--port 5601'

echo
echo '=== 2. 端口 5601 ==='
ss -ltnp 2>/dev/null | grep 5601 || echo '(none)'

echo
echo '=== 3. 最近一次启动块（token + 启动失败字样） ==='
# 最后一次 "dsh web: http://..." 之后的行 = 最近一次启动块
awk '/dsh web: http:\/\/127\.0\.0\.1:5601/{buf=""; n=0} {buf=buf $0 "\n"; n++} END{printf "%s", buf}' "$LOG" | tail -40

echo
echo '=== 4. 最近一次 token ==='
grep -o 'http://127\.0\.0\.1:5601/?token=[^[:space:]]*' "$LOG" | tail -1

echo
echo '=== 5. 插件版本（profile 里是软链，指向工作区源码） ==='
ls -ld /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract
readlink -f /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract
grep '"version"' /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract/package.json

echo
echo '=== 6. 宿主侧加载的 client 产物哈希 vs 工作区 dist ==='
sha256sum /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract/dist/client.js 2>/dev/null
sha256sum /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/dist/client.js 2>/dev/null
