# 0012 — 支持用户自带 OpenAI 兼容端点：DSH 直连存 API Key / Base URL

日期：2026-08-23　状态：已采纳（取代 0011）

## 背景

用户需要兼容自带的 OpenAI 兼容 `chat/completions` API，而不仅是 DSH 已注册 provider 路由。Pi 版已有 `apiBase` / `apiKey` / `set-key` / `set-api` 能力；DSH 版此前因 DSH Models/credentials 管理 Key 而拒绝直连（ADR-0011）。现决定移植 Pi 的能力，并保留 DSH 设置体系。

## 决策

- 推翻 ADR-0011 的“不存 API Key / Base URL”限制：插件新增 `apiBase`、`apiKeyEnv`、`apiKey` 字段，支持直连任意 OpenAI 兼容端点。
- 解析顺序保持 Pi 惯例：**环境变量 > 本地存储 key**（`process.env[apiKeyEnv] || apiKey`）。
- API Key 属于敏感配置，在 DSH 设置 schema 中标为 secret-role；DSH 设置 wire 层不回传明文，设置 UI 只显示“是否已配置”和打码值。
- `/guard-set` 增加 `set-key` / `show-key` / `clear-key` / `set-api` / `set-api reset`；DSH 命令面无弹窗，密钥输入优先走设置 UI，命令面负责展示/清除/重载与打码回显。
- 保留 DSH provider 路由作为可选模式；配置了直连端点时审查器走直连，否则仍可回退 `ctx.llm` 路由。
- 新增配置后 ping 审查 API 的反馈，便于确认端点/Key 可用。

## 影响

- 审查器从“仅 DSH provider 路由”扩展为“直连 OpenAI 兼容端点 + 可选 DSH 路由”。
- 设置文档（`~/.dsh/settings.yaml`）会包含 secret 字段；依赖 DSH settings 的 redactSecrets 与文件权限保护。
- 需要把 `~/.dsh/auto-guard/config.json` 旧配置中的 provider/model 迁移到新字段（见 ADR-0013）。
