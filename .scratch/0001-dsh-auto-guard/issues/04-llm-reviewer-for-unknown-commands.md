# 04 — LLM 裁决器（未知命令兜底）

**What to build:** 不在任何名单中的 `bash` / `pwsh` 命令调用一次性 LLM 裁决器，输出 `allow | deny | ask` JSON；超时/解析失败按配置 fail-closed；默认路由 `deepseek / deepseek-v4-flash / off`，fallback 到 `deepseek-official / deepseek-v4-flash / off`。

**Blocked by:** 02 — bash/pwsh 静态白名单 + 绝对黑名单门禁

**Status:** ready-for-agent

- [ ] LLM 裁决器为一次性调用，不携带会话历史/工具输出/Agent 思考
- [ ] 固定提示词要求输出严格 JSON：`{"decision":"allow|deny|ask","risk":"low|medium|high","reason":"..."}`
- [ ] 超时、解析失败、provider 错误按配置 fail-closed（默认 deny，可配置 ask）
- [ ] 默认路由和 fallback 路由可配置
- [ ] mock LLM 测试覆盖 allow/deny/ask、非法输出、超时
