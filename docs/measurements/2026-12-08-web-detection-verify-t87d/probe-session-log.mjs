// t87 attempt 4d —— 直接在 WSL 侧解 zstd 会话日志，看宿主给 tools/result 的 isError 形状。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const SID = process.argv[2] || 'session-1c959a38-96d0-4197-9f3d-8333baa56c3a';
const WS = '--home-fg-test--';
const FILE = `/home/fg/.dsh/sessions/${WS}/${SID}/session.v4.jsonl.zstd`;

// 用 node 的 zlib 之外的办法：WSL 侧有 zstd 吗？先试 python3 或 zstd 命令。
const script = `
set -e
F='${FILE}'
if command -v zstd >/dev/null 2>&1; then
  zstd -dc "$F" | head -c 400000 > /tmp/t87-log.txt
elif command -v python3 >/dev/null 2>&1; then
  python3 - "$F" <<'PY'
import sys
try:
    import zstandard as z
    d=z.ZstdDecompressor()
    with open(sys.argv[1],'rb') as f:
        data=d.stream_reader(f).read(400000)
    open('/tmp/t87-log.txt','wb').write(data)
except Exception as e:
    print('ERR', e)
PY
else
  echo 'NO_TOOL'
fi
wc -c /tmp/t87-log.txt 2>/dev/null || true
`;
execFileSync('wsl.exe', ['-d', 'Ubuntu-22.04', '--', 'bash', '-lc', script], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const raw = execFileSync('wsl.exe', ['-d', 'Ubuntu-22.04', '--', 'cat', '/tmp/t87-log.txt'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const lines = raw.split('\n').filter(Boolean);
console.log('=== 日志行数 ===', lines.length);
let shown = 0;
for (const line of lines) {
    let obj = null;
    try { obj = JSON.parse(line); } catch { continue; }
    const text = JSON.stringify(obj);
    if (!/tools\/result|"result"/i.test(text)) continue;
    if (shown++ > 6) break;
    console.log('---');
    console.log(text.slice(0, 1200));
}
