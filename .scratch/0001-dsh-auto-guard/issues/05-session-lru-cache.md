# 05 — 会话级 LRU 缓存

**What to build:** LLM 的 allow/deny 结果按 `session + workspace + 命令形态` 写入内存 LRU；命中直接复用 decision + reason，不重复调 LLM；会话结束即清空。

**Blocked by:** 04 — LLM 裁决器（未知命令兜底）

**Status:** ready-for-agent

- [ ] 缓存 key 包含 session、workspace 和命令形态
- [ ] 缓存命中时直接返回 decision + reason，不调用 LLM
- [ ] 高风险/每次审查类命令不写入缓存
- [ ] LRU 有容量上限和淘汰策略
- [ ] 会话结束或插件卸载时缓存清空
- [ ] 有缓存命中、淘汰、不缓存高风险命令的测试
