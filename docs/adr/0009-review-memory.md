# 0009 — Guard Memory（守卫记忆）：always-review 短时会话缓存与 ask 四态

> 术语说明：本文原称“审查记忆”，已由 ADR-0015 统一为 **Guard Memory（守卫记忆）**。

日期：2026-08-23　状态：已采纳

## 背景

`alwaysReview` 命令完全绕过缓存，同一会话内每次出现都烧一次 LLM；LLM 判 ask 后人工确认也不留记忆，下一次原样再问。另外会话缓存写入时算了 TTL，但读取时从不检查 `expiresAt`，也没有会话结束清理，旧会话条目可能活到 LRU 挤掉。

## 决策

1. `SessionLruCache.get()` 检查 `expiresAt`，过期视为未命中并删除。
2. 新增 `clearSession(session)`，DSH 的 `session/disposed` 事件触发清理。
3. `alwaysReview` 命令被 LLM 判 `allow` 且 `risk !== 'high'` 时写会话缓存，TTL = `alwaysReviewCacheTtlMinutes`（默认 30 分钟）；deny/ask 不写，跨会话持久缓存永不写。
4. LLM ask 的四态记忆（同意仅本次 / 本会话都同意 / 拒绝可输原因 / 本会话都拒绝可输原因）由 `ask-memory.ts` 纯逻辑承载；DSH 命令面/人工审批按平台能力适配。`file-tracker`、`sensitive-path`、`directory-delete`、`reviewerFailed`、`high` 的 ask 不可记忆。
5. 会话结束时“本会话”记忆全部清空。
