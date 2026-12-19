# 修复前现场证据（用户桌面宿主 = 主检出 0.5.4；**不是**本轮修复后）

- 来源文件：C:\Users\Administrator\.dsh\storages\dsh-goal-contract\sentinel\audit.jsonl
- 会话：session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff（本轮 t21 所在的团队会话，桌面宿主 profile = ~/.dsh/profiles/desktop，插件链接指向主检出 plugins/dsh-goal-contract，package.json version = 0.5.4）
- 抽取规则：只取该会话的 idle 审计行（正常收尾的 layer1/waiting 行 + 被打断补记的 interrupted 行），逐行原样保留，文件：raw/pre-fix-desktop-audit-session-70bf661c.jsonl

## 正常收尾回合：layer1 / waiting / continue（子代理在跑 → 等待）
  {"at":1797635988581,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":5,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 2 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
  {"at":1797636362678,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":6,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 2 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
  {"at":1797636577854,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":7,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 3 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
  {"at":1797636690460,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":8,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 4 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
  {"at":1797636721468,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":9,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 3 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
  {"at":1797637106729,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":10,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 4 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
  {"at":1797637380108,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":12,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 2 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
  {"at":1797637517507,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":13,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 2 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
  {"at":1797637540838,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":14,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 3 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
  {"at":1797637945043,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":17,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 1 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
  {"at":1797638327856,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":20,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 1 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
  {"at":1797638850600,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":21,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 1 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
  {"at":1797639222082,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":22,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 1 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
  {"at":1797639868673,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":25,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 3 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
  {"at":1797640093656,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":26,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 3 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
  {"at":1797640395097,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":28,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 2 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}

## 被打断补记回合：layer3 / idle / hint（**误判**：子代理明明在跑，却判空转并注入空转提醒）
  {"at":1797637139487,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":11,"kind":"idle","layer":0,"verdict":"not-idle","evidence":[],"action":"continue","reason":"不是空转","interrupted":true}
  {"at":1797637542409,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":15,"kind":"idle","layer":3,"verdict":"idle","evidence":["同一动作→同一报错反复 3 次：agent_teams_status:dtbtegdybwekeoeibtby ⇒ dxbtdudueledeadwbtbxbwbw"],"action":"hint","reason":"第 1 次提示（连续判定 1 次）｜命中第 3 层｜本回合注入的是消息提醒（这一条没注入）","interrupted":true}
  {"at":1797637657191,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":16,"kind":"idle","layer":3,"verdict":"idle","evidence":["同一动作→同一报错反复 3 次：agent_teams_status:dtbtegdybwekeoeibtby ⇒ dxbtdudueledeadwbtbxbwbw"],"action":"hint","reason":"第 2 次提示（连续判定 2 次）｜命中第 3 层｜已注入","interrupted":true}
  {"at":1797638027207,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":18,"kind":"idle","layer":3,"verdict":"idle","evidence":["同一动作→同一报错反复 3 次：agent_teams_status:dtbtegdybwekeoeibtby ⇒ dxbtdudueledeadwbtbxbwbw"],"action":"hint","reason":"第 1 次提示（连续判定 1 次）｜命中第 3 层｜已注入","interrupted":true}
  {"at":1797638264231,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":19,"kind":"idle","layer":3,"verdict":"idle","evidence":["同一动作→同一报错反复 3 次：agent_teams_status:dtbtegdybwekeoeibtby ⇒ dxbtdudueledeadwbtbxbwbw"],"action":"hint","reason":"第 2 次提示（连续判定 2 次）｜命中第 3 层｜已注入","interrupted":true}
  {"at":1797639291881,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":23,"kind":"idle","layer":3,"verdict":"idle","evidence":["同一动作→同一报错反复 3 次：agent_teams_status:dtbtegdybwekeoeibtby ⇒ dxbtdudueledeadwbtbxbwbw"],"action":"hint","reason":"第 1 次提示（连续判定 1 次）｜命中第 3 层｜已注入","interrupted":true}
  {"at":1797639666346,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":24,"kind":"idle","layer":0,"verdict":"not-idle","evidence":[],"action":"continue","reason":"不是空转","interrupted":true}
  {"at":1797640103762,"sessionId":"session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff","turnNo":27,"kind":"idle","layer":0,"verdict":"not-idle","evidence":[],"action":"continue","reason":"不是空转｜本回合注入的是消息提醒（这一条没注入）","interrupted":true}
