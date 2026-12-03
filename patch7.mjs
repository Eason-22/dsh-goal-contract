import fs from 'node:fs';
let s = fs.readFileSync('src/index.js', 'utf8');
if (!s.includes('selftest.marker')) {
    const anchor = "                    const requestPath = pathMod.join(diagnosticDir, 'idle-guard-selftest.REQUEST');";
    if (!s.includes(anchor)) throw new Error('requestPath 锚点未找到');
    const mark = (step) => `                    try { fsMod.writeFileSync(pathMod.join(diagnosticDir, 'idle-guard-selftest.marker'), '${step} ' + new Date().toISOString(), 'utf8'); } catch { /* 标记写不了就继续 */ }`;
    s = s.replace(anchor, [
        '                    const markStep = (step) => ' + mark('') .replace(/^ {20}try \{ fsMod\.writeFileSync\(pathMod\.join\(diagnosticDir, 'idle-guard-selftest\.marker'\), '/, "(() => { try { fsMod.writeFileSync(pathMod.join(diagnosticDir, 'idle-guard-selftest.marker'), '") + step + " ' + new Date().toISOString(), 'utf8'); } catch { /* 标记写不了就继续 */ } })();",
        '',
        anchor,
    ].join('\n'));
    // 在关键三处打标记
    s = s.replace("                    if (!fsMod.existsSync(requestPath)) return;", "                    markStep('A:enter');\n                    if (!fsMod.existsSync(requestPath)) return;\n                    markStep('B:found-request');");
    s = s.replace("                    fsMod.unlinkSync(requestPath);", "                    markStep('C:parsed');\n                    fsMod.unlinkSync(requestPath);\n                    markStep('D:request-deleted');");
    s = s.replace("                        void (async () => {\n                            const outPath", "                        markStep('E:timer-fired');\n                        void (async () => {\n                            const outPath");
    s = s.replace("                                const result = await runIdleBlindSelfTest({", "                                markStep('F:calling-judge');\n                                const result = await runIdleBlindSelfTest({");
    s = s.replace("                                fsMod.writeFileSync(outPath, JSON.stringify({ at: new Date().toISOString(), ok: result.ok", "                                markStep('G:got-result:' + result.reason);\n                                fsMod.writeFileSync(outPath, JSON.stringify({ at: new Date().toISOString(), ok: result.ok");
    s = s.replace("                            } catch (error) {\n                                try { fsMod.writeFileSync(outPath", "                            } catch (error) {\n                                markStep('X:threw:' + String(error?.message ?? error));\n                                try { fsMod.writeFileSync(outPath");
}
fs.writeFileSync('src/index.js', s);
console.log('标记已加');
