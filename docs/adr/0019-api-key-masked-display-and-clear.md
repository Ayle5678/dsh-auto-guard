# 0019 — API Key 打码展示与清除

日期：2026-08-24　状态：已采纳

## 背景

DSH 设置服务对 `role('secret')` 字段做结构化脱敏：浏览器端 `settingsScope` 快照中不会包含 `apiKey` 明文，也不会暴露底层 `secrets` 槽位。当前设置页只能通过 `snapshot.value.apiKey` 判断是否已配置，因此该值永远是 `undefined`，保存 Key 后 UI 仍显示“未配置”，也没有任何打码值可展示。

## 决策

- 在 `auto-guard` 设置 schema 中新增**非 secret** 字段 `apiKeyMasked`，仅用于 UI 展示，不作为认证输入。
- 由**服务端**（`config.ts` / `installGuardSettings`）根据真实 `apiKey` 自动计算并写回 `apiKeyMasked`；客户端只读该字段。
- 打码格式：`前5位 + ***** + 后3位`，例如 `sk-123*****321`；长度不足以安全打码时显示 `已配置` 或 `****`。
- 设置页 API Key 行显示“已配置 + 打码值”；未配置时显示“未配置”。
- 新增“清除已配置 Key”入口：同时清除 `apiKey` 与 `apiKeyMasked`（`scope.unset`），使字段重新继承默认空值。
- “已配置”状态只针对本地存储的 `apiKey`；环境变量（`apiKeyEnv`）是否配置仍由该字段的提示表达，不并入本地 Key 状态。

## 影响

- 保存 Key 后设置页能持久显示“已配置 (sk-123*****321)”，不再出现“保存后消失”。
- 浏览器端仍拿不到明文 Key；即使 `apiKeyMasked` 被泄露，也无法还原完整密钥。
- 服务端同步保证手改 `settings.yaml` 后打码值仍与真实 Key 一致。
- 清除入口让用户无需手改 YAML 即可解除本地 Key。
