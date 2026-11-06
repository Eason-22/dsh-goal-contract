#!/bin/bash
export PATH=/home/fg/.npm-global/bin:$PATH
echo "--- scripts present ---"
ls -1 /home/fg/*.sh 2>/dev/null || echo "NONE"
echo "--- installed plugin files ---"
ls -1 /home/fg/.dsh/profiles/web/node_modules/dsh-goal-board 2>/dev/null || echo "MISSING"
echo "--- start ---"
pkill -f 'supervise-web|supervise-web.sh' 2>/dev/null
pkill -f 'dsh web --port 5601' 2>/dev/null
sleep 1
if [ -x /home/fg/supervise-web.sh ]; then
  nohup /home/fg/supervise-web.sh >/dev/null 2>&1 &
  echo "started via supervise-web.sh"
else
  nohup dsh web --port 5601 --no-open >/home/fg/dsh-web-supervisor.log 2>&1 &
  echo "started directly"
fi
sleep 18
echo "--- log tail ---"
tail -40 /home/fg/dsh-web-supervisor.log 2>/dev/null || echo "NO-LOG"
echo "--- url ---"
grep -o 'http://127\.0\.0\.1:5601/?token=[^[:space:]]*' /home/fg/dsh-web-supervisor.log 2>/dev/null | tail -1 || echo "NO-URL"
