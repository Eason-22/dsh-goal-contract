# 参与贡献

这是个一个人的项目，但欢迎提 issue 和 PR。下面几件事先说清，能省双方很多来回。

## 先在本地跑起来

```bash
git clone https://github.com/Eason-22/dsh-goal-contract.git
cd dsh-goal-contract
npm install
npm run build:client      # 这一步不能省，有 5 个测试要读 dist/client.js
npm test
```

跑完你会看到全部用例跑完的输出（用例条数会随增删漂移，以 `node --test test/` 的实跑输出为准）。**注意：不要只看 `pass` / `fail` 那几行，要看进程退出码。**

这个项目踩过这个坑：`node --test` 会把模块顶层的错误捕获成 uncaughtException，之后照样打印 `pass N / fail 0`。所以：

```bash
node --test test/
echo "退出码: $?"    # 必须是 0
```

## 提 PR 之前

- [ ] `npm test` 退出码是 0（不是「看起来全绿」）
- [ ] 一个 PR 只做一件事。两件不相干的事分成两个 PR
- [ ] 如果你改了用户能看到的行为，同步更新 `CHANGELOG.md`
- [ ] 如果改了配置项、工具返回值或界面文字，检查 `README.md` 和 `README.en.md` 是否要跟着改

## 不接受什么

- **不要为了通过测试去改测试断言。** 如果测试挡了你的路，先说清测试错在哪，再改。改断言让它变绿，等于把守卫拆了。
- **不要顺手重构无关的代码。** 评审的人要在两百行 diff 里找你的真实改动。
- **不要提交 `node_modules/` 或构建产物。**

## 代码风格

这个仓库没有 linter，也没有格式化脚本。跟随你正在改的那个文件的现有风格就行——缩进、引号、分号都跟邻居保持一致。

## 报告问题

普通 bug 和功能建议走 [Issues](https://github.com/Eason-22/dsh-goal-contract/issues)。**安全问题不要开公开 issue**，见 [SECURITY.md](SECURITY.md)。

## 这个插件是什么、不是什么

改代码之前值得先知道：它是个**质询器 + 记账员**，**不是安全边界**。它的作用是让 AI 在被派活时别偷偷改目标、别把没做的事记成做完了，而不是拦住恶意代码。

所以「模型能绕过这个插件」本身不是 bug——它从来没打算拦。真正算 bug 的是：该拒绝的时候没拒绝、该记的没记对、规则判错了。
