# 0015 — Guard Memory（守卫记忆）：deny 重复确认

日期：2026-08-24　状态：已采纳（L1 已实现；L2 暂不考虑）

## 背景

当前 cacheable/unknown 命令被 LLM 判 `deny` 后会写入会话缓存，同一会话内再次遇到相同命令直接命中 deny 缓存，人没有机会 override；`reviewerFailed` 的 deny 也会被缓存，LLM 恢复后仍被旧缓存卡死。

旧称“审查记忆”只覆盖 ask 四态，无法表达 deny 重复确认这一完整能力。本 ADR 定义 deny 重复确认的 L1 行为；会话级 allow/deny 四态记忆（L2）暂不纳入，因为当前是 DSH 之外的拦截机制，不依赖 DSH approval 四态。

## 决策

### 1. 术语统一

- 所有会话级裁决记忆统一命名为 **Guard Memory（守卫记忆）**，替代旧称“审查记忆”。
- 当前范围：
  - ask 四态记忆（ADR-0009）；
  - deny 重复确认（本文）。
- L2（会话级 allow/deny 记忆）暂不考虑。

### 2. 落地范围（仅 L1）

- LLM 判 `deny`（`source === 'llm'`）后**不再自动写入 deny 会话缓存**。
- 首次 deny：正常拒绝，并在 GuardService 内记录一个 `pendingDeny`（按 `session|workspace|command`）。
- 同命令再次出现且存在 `pendingDeny`：
  - 转 `ask` 给人确认，不再自动 deny，也不再重新调 LLM；
  - 提示语说明“LLM 已拒绝过此命令，是否仍要执行”。
- DSH 原生 approval 只支持一次性结果时：
  - `allowed-once` → 执行一次，不写会话记忆，`pendingDeny` 保留，下次再问；
  - `rejected` / `cancelled` / `unavailable` → 本次不执行，不写会话记忆，`pendingDeny` 保留，下次再问。
- `reviewerFailed` 不缓存、不进 deny 重复确认流程；仍按 fail-closed deny/ask 处理。

### 3. 排除项

以下 deny 不进入 Guard Memory 流程：

- `hard-deny`（绝对黑名单，规则直接拒绝，不可被人工/LLM 覆盖）；
- `directory-delete`（走专用删除复核流程）；
- `file-tracker` / `sensitive-path`（各自专用 ask/deny）；
- `reviewerFailed`（审查器故障不是真实 LLM 裁决）。

### 4. 与 ADR-0009 的关系

ADR-0009 继续有效，其“审查记忆”术语并入 Guard Memory。ask 四态仍按现有能力适配；L2 暂不考虑，不承诺会话级 allow/deny 四态记忆。

## 影响

- 已实现：
  - `guard-service.ts`：移除 cacheable/unknown 的自动 deny 会话缓存；新增 `pendingDeny` 状态与 `ask` 转换；
  - 复合命令中子命令的 `pendingDeny` 会让整条命令转 `ask`；
  - `clearSessionCache` 同时清理 `pendingDeny` 与会话缓存。
- `ask-memory.ts` 保留既有四态 ask 逻辑；不新增 deny-session / allow-session 落地。
- 文档：CONTEXT、README、DESIGN 统一使用 Guard Memory 术语，并明确 L2 暂不考虑。
