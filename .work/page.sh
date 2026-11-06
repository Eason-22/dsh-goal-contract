#!/bin/bash
TOKEN=$(grep -o 'http://127\.0\.0\.1:5601/?token=[^[:space:]]*' /home/fg/dsh-web-supervisor.log | tail -1 | sed 's/.*token=//')
echo "token: ${TOKEN:0:8}..."
rm -f /home/fg/jar /tmp/page.html
curl -s -c /home/fg/jar -o /dev/null -L "http://127.0.0.1:5601/?token=$TOKEN"
curl -s -b /home/fg/jar "http://127.0.0.1:5601/" -o /tmp/page.html
echo "page bytes: $(wc -c < /tmp/page.html)"
echo "--- goal-board mentioned in page? ---"
grep -c 'goal-board' /tmp/page.html || echo 0
echo "--- script srcs ---"
grep -o 'src="[^"]*"' /tmp/page.html | head -10
echo "--- fetch each bundle and grep ---"
for s in $(grep -o 'src="[^"]*\.js"' /tmp/page.html | sed 's/src="//;s/"//' | head -8); do
  case "$s" in
    http*) u="$s" ;;
    /*) u="http://127.0.0.1:5601$s" ;;
    *) u="http://127.0.0.1:5601/$s" ;;
  esac
  n=$(curl -s -b /home/fg/jar "$u" | grep -c 'goal-board' || true)
  echo "  $s -> goal-board hits: $n"
done
echo "--- look for the plugin route ---"
curl -s -b /home/fg/jar -o /dev/null -w "  /api/dsh-goal-board/state -> %{http_code}\n" "http://127.0.0.1:5601/api/dsh-goal-board/state"
