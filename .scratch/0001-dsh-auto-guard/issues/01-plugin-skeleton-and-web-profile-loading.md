# 01 — 插件骨架与 Web profile 加载

**What to build:** `dsh-auto-guard` 插件能在 `web` profile 中加载，`tools/pre-execute` 监听器和 `ctx.tools.guard()` 已挂载但默认全部放行；有最小测试框架。

**Blocked by:** None — can start immediately.

**Status:** ready-for-agent

- [ ] 插件在 `web` profile 中可加载，启动无报错
- [ ] 存在 `tools/pre-execute` 监听器，对所有工具默认放行
- [ ] 存在 `ctx.tools.guard()` 注册，默认不拒绝任何调用
- [ ] 有最小测试框架，可运行一个空测试
