# 06 — 跨会话低风险缓存（TTL + workspace 隔离）

**What to build:** 低风险可缓存类命令的批准结果持久化到用户缓存文件，按 workspace 隔离，低风险 30 天 / 中风险 7 天 TTL；缓存条目保留 reason。

**Blocked by:** 05 — 会话级 LRU 缓存

**Status:** ready-for-agent

- [ ] 低风险可缓存类命令（如 `npm install`、`npm run build`、`npm test`）批准后写入持久化缓存
- [ ] 缓存 key 包含 workspace，不同 workspace 不共享
- [ ] TTL 按风险等级可配置，默认低风险 30 天、中风险 7 天
- [ ] 缓存条目包含 decision、risk、reason、cachedAt、expiresAt
- [ ] 过期条目不再命中，并可被清理
- [ ] 有 TTL、workspace 隔离、reason 保留的测试
