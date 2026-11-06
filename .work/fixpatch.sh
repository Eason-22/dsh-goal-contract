#!/bin/bash
F=/home/fg/.dsh/profiles/web/cordis.patch.yml
# remove the wrong 2-line entry I appended
grep -v '^- id: dsh-goal-board$' "$F" | grep -v '^  name: dsh-goal-board$' > "$F.tmp"
# drop any trailing blank lines, then append the correct insert form
sed -e :a -e '/^\n*$/{$d;N;ba' -e '}' "$F.tmp" > "$F"
rm -f "$F.tmp"
printf -- '- insert:\n    - id: dsh-goal-board\n      name: dsh-goal-board\n' >> "$F"
echo "--- patch file now ---"
cat "$F"
echo "--- restart instance ---"
export PATH=/home/fg/.npm-global/bin:$PATH
pkill -f 'supervise-web.sh' 2>/dev/null
pkill -f 'dsh web --port 5601' 2>/dev/null
sleep 2
nohup /home/fg/supervise-web.sh >/dev/null 2>&1 &
sleep 20
echo "--- log tail ---"
tail -25 /home/fg/dsh-web-supervisor.log
echo "--- url ---"
grep -o 'http://127\.0\.0\.1:5601/?token=[^[:space:]]*' /home/fg/dsh-web-supervisor.log | tail -1
