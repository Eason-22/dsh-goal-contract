#!/bin/bash
# Temp probe script for evaluating dsh-goal-board in the isolated WSL instance.
echo "--- 1. health ---"
curl -s -m 5 "http://127.0.0.1:5601/__dsh_autorestart/health?state=1" | head -c 300
echo
echo "--- 2. node_modules ---"
ls -1 /home/fg/.dsh/profiles/web/node_modules 2>/dev/null | head -40
echo "--- 3. goal-board installed? ---"
ls -ld /home/fg/.dsh/profiles/web/node_modules/dsh-goal-board 2>/dev/null || echo "NOT-INSTALLED"
echo "--- 4. web running? ---"
pgrep -af "dsh web" | head -5 || echo "NOT-RUNNING"
echo "--- 5. versions ---"
export PATH=/home/fg/.npm-global/bin:$PATH
node -v 2>/dev/null || echo "no-node"
npm -v 2>/dev/null || echo "no-npm"
which dsh 2>/dev/null || echo "no-dsh-cli"
echo "--- 6. patch file ---"
cat /home/fg/.dsh/profiles/web/cordis.patch.yml 2>/dev/null | head -50 || echo "NO-PATCH"
echo "--- 7. npm published? ---"
curl -s -m 8 "https://registry.npmjs.org/dsh-goal-board" | head -c 160
echo
echo "--- 8. network to github? ---"
git ls-remote https://github.com/Little-Mostima/dsh-goal-board HEAD 2>&1 | head -3
