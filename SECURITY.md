# Security Policy

## Supported versions

| Version | Supported |
|---|---|
| `0.3.x` | Yes |
| `0.2.x` | Yes |
| `< 0.2` | No |

## Reporting a vulnerability

**Please do not report security issues in public GitHub issues.**

Use GitHub's private advisory form:

https://github.com/Eason-22/dsh-goal-contract/security/advisories/new

You should get a first reply within **7 days** — this is a personal project, not a company, so please be patient. If the issue is confirmed, a fix is released as a patch version and you are credited in the advisory unless you prefer otherwise.

## What counts as a security issue here

This plugin is a **questioner + bookkeeper, not a security boundary**. It exists to keep an AI agent's goal from drifting while nobody is watching — it cannot silently change the goal, completing a milestone needs a real command exit code, and it stops on repeated failures or loops.

That means:

- **"The model can bypass this plugin" is not a vulnerability.** It was never designed to stop a hostile agent. Reports of this kind will be closed as by-design.
- **A real vulnerability** is something like: the plugin leaks file contents it should not read, writes outside its own state directory, executes untrusted input as code, or exposes completion state that can be forged without running the acceptance command.

When in doubt, report it privately and we will figure out the classification together.

---

## 中文

### 支持哪些版本

`0.3.x` 与 `0.2.x` 支持；`0.2` 以前的版本不再维护。

### 怎么报告安全问题

**不要开公开的 GitHub issue。**

用 GitHub 的私密报告入口：

https://github.com/Eason-22/dsh-goal-contract/security/advisories/new

个人项目，**7 天内**会先给你一个回复。确认是问题的话，修完发一个补丁版本，并在安全公告里署名（你不愿意署名也可以）。

### 哪些算安全问题、哪些不算

**这个插件是质询器 + 记账员，不是安全边界。** 它管的是「AI 在没人盯着的时候别把目标偷偷改掉、别把没做的事记成做完了、打转的时候停下来」，它从来没打算拦住恶意代码。

所以：

- **「模型能绕过这个插件」不算漏洞。** 这是设计如此，报上来会按「不是问题」关闭。
- **算漏洞的是**：它读到了不该读的文件内容、写到了自己状态目录之外、把不可信输入当代码执行、或者完成状态能在没跑验收命令的情况下被伪造。

拿不准就私密报上来，一起判断。
