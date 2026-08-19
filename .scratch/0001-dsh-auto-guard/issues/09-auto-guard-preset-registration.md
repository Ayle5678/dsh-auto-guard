# 09 — Auto Guard 预设注册

**What to build:** 插件 bundle patch 自动在 Web 权限选择器加入 `Auto Guard` 预设（`danger-full-access` + `ask`），用户可选择并看到该模式。

**Blocked by:** 01 — 插件骨架与 Web profile 加载

**Status:** ready-for-agent

- [ ] Web 权限选择器中显示 `Auto Guard` 预设
- [ ] 预设组合为 `danger-full-access` + `ask`
- [ ] 选择该预设后，Guard 的裁决逻辑对当前会话生效
- [ ] 不覆盖用户已有的其他权限预设
