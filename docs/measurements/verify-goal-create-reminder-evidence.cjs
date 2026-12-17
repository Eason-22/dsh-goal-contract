// 真机验收证据核对（只读本地记录/源码，退出码 0 才算通过）。
const fs = require('fs');
const path = require('path');

const base = 'C:/Users/Administrator/.dsh/storages/dsh-goal-contract';
const sessionId = 'session-c180627a-bb08-46bd-8c49-e64b9dd9eb8a';
const mode = process.argv[2] || 'm1';

function fail(message) {
    console.error('FAIL ' + message);
    process.exit(1);
}

const injectionFile = path.join(base, 'injections.jsonl');
const rows = fs.readFileSync(injectionFile, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
const reminders = rows.filter((row) => row.class === 'goal-create-reminder');

if (mode === 'm1') {
    const zlib = require('node:zlib');
    const EXPECTED = '【目标创建提醒】检测到你已经开始动手干活了，但这个会话还没有目标、里程碑及对应验收，这会导致用户无法知道你后续的工作细节和进度。请主动调用 goal_lifecycle({ action: "declare", objective: "这次要做成什么", milestones: [{ title: "做完能看见的结果" }] }) 建好目标、里程碑及对应验收。';
    if (reminders.length !== 1) fail('expected exactly 1 goal-create-reminder row, got ' + reminders.length);
    const row = reminders[0];
    if (row.injected !== true || row.chars !== 181 || row.turn !== 60 || row.sessionId !== sessionId) {
        fail('unexpected reminder row: ' + JSON.stringify(row));
    }
    console.log('audit row:', JSON.stringify(row));
    // 找到本会话真实事件日志里的写入调用与收到的注入消息，核对时序与逐字文案。
    let transcript = null;
    for (const ws of fs.readdirSync('C:/Users/Administrator/.dsh/sessions', { withFileTypes: true }).filter((d) => d.isDirectory())) {
        for (const d of fs.readdirSync(path.join('C:/Users/Administrator/.dsh/sessions', ws.name), { withFileTypes: true }).filter((x) => x.isDirectory())) {
            if (d.name.startsWith('session-c180627a')) transcript = path.join('C:/Users/Administrator/.dsh/sessions', ws.name, d.name, 'session.v4.jsonl.zstd');
        }
    }
    if (!transcript) fail('transcript not found');
    const lines = zlib.zstdDecompressSync(fs.readFileSync(transcript)).toString('utf8').split(/\r?\n/).filter(Boolean);
    let writeCall = null;
    let writeResult = null;
    let injectedEvent = null;
    let injectedText = '';
    for (const line of lines) {
        let e;
        try { e = JSON.parse(line); } catch { continue; }
        if (e.type === 'tool/call' && e.data && e.data.name === 'write' && String(e.data.arguments || '').includes('2026-12-17-goal-create-reminder-real-ui.md')) {
            if (!writeCall || e.time < writeCall.time) writeCall = e;
        }
        if (e.type === 'tool/result' && e.time <= row.at && writeCall && e.time >= writeCall.time) {
            if (!writeResult || e.time < writeResult.time) writeResult = e;
        }
        if (e.type === 'user/message' && e.data && e.data.source && e.data.source.kind === 'system' && e.time >= row.at && e.time <= row.at + 5000) {
            const text = (e.data.content || []).map((c) => c.text || '').join('');
            if (text.includes('【目标创建提醒】')) { injectedEvent = e; injectedText = text; }
        }
    }
    if (!writeCall) fail('write call for measurement doc not found');
    if (!injectedEvent) fail('injected goal-create reminder event not found after audit row');
    if (injectedText !== EXPECTED) {
        const a = Array.from(injectedText);
        const b = Array.from(EXPECTED);
        let diff = -1;
        for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) { diff = i; break; }
        fail('injected text is not verbatim; first diff=' + diff + ' actualLen=' + a.length + ' expectedLen=' + b.length);
    }
    if (!(writeCall.time <= row.at && row.at <= injectedEvent.time)) fail('timeline out of order: write=' + writeCall.time + ' audit=' + row.at + ' injected=' + injectedEvent.time);
    console.log('m1 ok rows=' + reminders.length + ' auditAt=' + row.at + ' writeAt=' + writeCall.time + ' toolResultAt=' + (writeResult ? writeResult.time : '-') + ' injectedEventAt=' + injectedEvent.time + ' deltaMs=' + (injectedEvent.time - row.at));
    console.log('injectedText length=' + Array.from(injectedText).length + ' firstDiff=' + (injectedText === EXPECTED ? -1 : 'X') + ' source.kind=' + injectedEvent.data.source.kind);
} else if (mode === 'm2' || mode === 'm2b') {
    const crypto = require('node:crypto');
    const tools = fs.readFileSync('src/tools.js', 'utf8');
    if (/Goals and milestones|GOAL_SYSTEM_PROMPT_SECTION|registerGoalSystemPromptSection/.test(tools)) fail('old system prompt references remain in src/tools.js');
    const dist = fs.readFileSync('dist/client.js', 'utf8');
    const label = '目标创建提醒';
    const hint = '你已经动手干活、这个会话却还没有目标时，提醒你创建目标、里程碑及对应验收。关掉只是不再提醒；不会自动建目标，也不会拦工具。';
    if (!dist.includes(label) || !dist.includes(hint)) fail('dist/client.js lacks goal-create-reminder toggle copy');
    const shot = 'C:/Users/Administrator/AppData/Local/Temp/ga2-ui-6.png';
    if (!fs.existsSync(shot)) fail('real UI screenshot missing: ' + shot);
    const shotBuf = fs.readFileSync(shot);
    const record = fs.readFileSync('docs/measurements/2026-12-17-goal-create-reminder-real-ui.md', 'utf8');
    if (!record.includes('目标创建提醒') || !record.includes('默认勾选') || !record.includes('ga2-ui-6.png')) fail('measurement record lacks UI observation');
    console.log('m2 ok old-system-prompt=gone label=' + label + ' dist-hint-verbatim=yes');
    console.log('screenshot ' + shot + ' bytes=' + shotBuf.length + ' sha256=' + crypto.createHash('sha256').update(shotBuf).digest('hex'));
    console.log('record:', record.split(/\r?\n/).filter((line) => /目标创建提醒|默认勾选|ga2-ui-6/.test(line)).join(' | '));
} else if (mode === 'm3' || mode === 'm3b') {
    if (reminders.length !== 1) fail('expected reminder count to stay 1, got ' + reminders.length);
    const state = JSON.parse(fs.readFileSync(path.join(base, 'goal-create-reminder.json'), 'utf8'));
    const entry = state.sessions[sessionId];
    if (!entry) fail('missing session state');
    if (entry.deliverySeen !== false || entry.evidenceAt !== 0) fail('goal-created state not cleared: ' + JSON.stringify(entry));
    const ledger = fs.readFileSync(path.join(base, 'ledger', sessionId + '.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
    const declared = ledger.find((event) => event.kind === 'declare');
    if (!declared) fail('ledger has no declare');
    if (!fs.existsSync('docs/measurements/2026-12-17-goal-create-reminder-real-ui.md')) fail('measurement record missing');
    console.log('m3 ok reminders=' + reminders.length + ' goalRows=' + JSON.stringify(reminders.map((r) => ({ at: r.at, turn: r.turn, injected: r.injected, chars: r.chars }))));
    console.log('state entry:', JSON.stringify(entry));
    console.log('ledger declare:', JSON.stringify({ revision: declared.revision, objective: declared.to.objective, milestones: (declared.to.milestones || []).map((m) => m.id + ':' + m.title) }));
    console.log('----- 验收记录原文开始 -----');
    console.log(fs.readFileSync('docs/measurements/2026-12-17-goal-create-reminder-real-ui.md', 'utf8'));
    console.log('----- 验收记录原文结束 -----');
} else {
    fail('unknown mode ' + mode);
}
