#!/bin/bash
set -x
cd /home/fg || exit 1
rm -rf goal-board-eval
git clone --depth 1 https://github.com/Little-Mostima/dsh-goal-board goal-board-eval 2>&1 | tail -3
DEST=/home/fg/.dsh/profiles/web/node_modules/dsh-goal-board
rm -rf "$DEST"
cp -r /home/fg/goal-board-eval "$DEST"
ls -1 "$DEST"
echo "--- patch yml before ---"
cat /home/fg/.dsh/profiles/web/cordis.patch.yml
echo "--- append entry ---"
grep -q 'dsh-goal-board' /home/fg/.dsh/profiles/web/cordis.patch.yml || printf -- '- id: dsh-goal-board\n  name: dsh-goal-board\n' >> /home/fg/.dsh/profiles/web/cordis.patch.yml
tail -5 /home/fg/.dsh/profiles/web/cordis.patch.yml
