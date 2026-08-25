# 0011 — DSH 审查路由适配：不直接存 API Key / Base URL

日期：2026-08-23　状态：已被 0012 取代

## 背景

Pi 版 0.1.2 提供 `/guard-set set-api` 向导，可把审查器切换为任意 OpenAI 兼容 `chat/completions` 端点并本地存储 API Key。DSH 的 `ctx.llm` 通过已注册 provider 路由管理模型调用，API Key/端点由 DSH 自身 Models/credentials 配置管理。

## 决策

- 本插件不直接存储 API Key / Base URL，不实现 `set-key` / `show-key` / `clear-key`。
- `/guard-set set-api <provider> [model]` 切换 `ctx.llm` 的 provider/model 路由；`/guard-set set-api reset` 恢复默认 `deepseek / deepseek-v4-flash`。
- 运行时配置持久化在 `~/.dsh/auto-guard/config.json`（不含密钥）。
- 若要接自定义 OpenAI 兼容端点，请在 DSH 的 Models/credentials 中配置对应 provider，再用 `/guard-set set-api` 选择该 provider。
