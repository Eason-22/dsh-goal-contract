#!/bin/bash
TOKEN=$(grep -o 'http://127\.0\.0\.1:5601/?token=[^[:space:]]*' /home/fg/dsh-web-supervisor.log | tail -1 | sed 's/.*token=//')
rm -f /home/fg/jar
curl -s -c /home/fg/jar -o /dev/null -L "http://127.0.0.1:5601/?token=$TOKEN"
curl -s -b /home/fg/jar "http://127.0.0.1:5601/" -o /tmp/page.html
echo "=== context around goal-board (300 chars) ==="
grep -o '.\{150\}goal-board.\{150\}' /tmp/page.html | head -3
echo
echo "=== does the profile bundle list include it? ==="
node -e "const p=require('/home/fg/.dsh/profiles/web/package.json'); const b=(p.dsh&&p.dsh.profile&&p.dsh.profile.bundles)||[]; console.log('bundles count:', b.length); console.log(JSON.stringify(b.filter(x=>String(x).includes('goal')), null, 2));"
echo "=== supervisor log: any goal-board line after insert? ==="
grep -i 'goal' /home/fg/dsh-web-supervisor.log | tail -5 || echo "none"
