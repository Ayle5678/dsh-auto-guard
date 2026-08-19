# 08 — write/edit 敏感路径门禁

**What to build:** `write` / `edit` 工具只检查目标路径是否命中敏感名单（`.env`、`.ssh`、`/etc/` 等），命中则 ask，其他路径直接放行；不审查文件内容。

**Blocked by:** 02 — bash/pwsh 静态白名单 + 绝对黑名单门禁

**Status:** ready-for-agent

- [ ] 目标路径命中敏感名单时返回 ask
- [ ] 非敏感路径直接放行，不调用 LLM
- [ ] 不读取或审查文件内容
- [ ] 敏感路径名单可配置
- [ ] 有路径命中/未命中的测试
