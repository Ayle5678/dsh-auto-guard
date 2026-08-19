# 10 — 裁决可见性（缓存命中/LLM 决策通知）

**What to build:** 缓存命中或 LLM 自动放行/拒绝时，在会话中追加用户可见消息（含 reason），便于用户知道为什么放行/拦截；可通过配置关闭。

**Blocked by:** 05 — 会话级 LRU 缓存, 06 — 跨会话低风险缓存（TTL + workspace 隔离）

**Status:** ready-for-agent

- [ ] 缓存命中时追加用户可见消息，展示缓存的 reason
- [ ] LLM 自动放行/拒绝时追加用户可见消息，展示 risk 和 reason
- [ ] 消息可通过配置关闭
- [ ] 不把敏感脚本内容写入用户可见消息
