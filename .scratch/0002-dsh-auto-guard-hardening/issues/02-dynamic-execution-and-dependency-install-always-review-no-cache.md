# 02 — 动态执行与依赖安装改为每次审查且不缓存

**What to build:** `Invoke-Expression`、`Start-Process`、`Start-Job`、`Start-ThreadJob`、.NET `Process.Start`、嵌套 `powershell/pwsh/cmd`、`Set-ExecutionPolicy`，以及 `npm`/`pnpm`/`yarn` 的 install/add/ci 等命令被归类为每次审查；每次执行都重新 LLM 审查，不写会话级或跨会话缓存。

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] 动态执行原语命令被归类为 `always-review`
- [ ] 依赖安装命令从可缓存类移入 `always-review`
- [ ] 动态执行和依赖安装命令不会写入会话级缓存
- [ ] 动态执行和依赖安装命令不会写入跨会话持久缓存
- [ ] 相关单元测试通过
