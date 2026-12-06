#!/bin/bash
# 拉起 WSL 托管 web 实例（dsh web --port 5601），幂等。
# 角色对应 systemd：supervise-web.sh 是守护循环，dsh web 退出后 2 秒重拉。
# 不动用户桌面版 DSH（不同 profile / 端口 / 状态目录）。
export PATH=/home/fg/.npm-global/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin

if pgrep -f '[s]upervise-web.sh' >/dev/null 2>&1; then
  echo '[instance-up] supervisor 已在跑，只报告状态'
else
  cd ~ || exit 1
  setsid nohup ~/supervise-web.sh >/dev/null 2>&1 </dev/null &
  sleep 3
  echo '[instance-up] 已拉起 supervisor'
fi

sleep 6
echo '[instance-up] --- supervisor ---'
pgrep -af '[s]upervise-web.sh'
echo '[instance-up] --- dsh web ---'
pgrep -af '[d]sh .*--port 5601'
echo '[instance-up] --- listening 5601 ---'
ss -ltnp 2>/dev/null | grep 5601 || echo '(none)'
echo '[instance-up] --- 最近一次 token ---'
grep -o 'http://127\.0\.0\.1:5601/?token=[^[:space:]]*' /home/fg/dsh-web-supervisor.log | tail -1
