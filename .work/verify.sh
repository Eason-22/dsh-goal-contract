#!/bin/bash
echo "--- url (latest) ---"
grep -o 'http://127\.0\.0\.1:5601/?token=[^[:space:]]*' /home/fg/dsh-web-supervisor.log | tail -1
echo "--- does log mention goal-board? ---"
grep -i -n 'goal-board\|goal_board' /home/fg/dsh-web-supervisor.log | tail -10 || echo "NO-MENTION"
echo "--- any plugin load errors? ---"
grep -i -n 'error\|failed\|did not activate\|cannot find' /home/fg/dsh-web-supervisor.log | tail -15 || echo "NO-ERRORS"
echo "--- web process ---"
pgrep -af 'dsh web' | head -3
echo "--- port listening ---"
ss -ltnp 2>/dev/null | grep 5601 || echo "NO-LISTEN"
echo "--- profile package.json validity ---"
node -e "try{JSON.parse(require('fs').readFileSync('/home/fg/.dsh/profiles/web/package.json','utf8'));console.log('package.json OK')}catch(e){console.log('package.json BROKEN: '+e.message)}"
echo "--- cordis.patch.yml tail ---"
tail -8 /home/fg/.dsh/profiles/web/cordis.patch.yml
