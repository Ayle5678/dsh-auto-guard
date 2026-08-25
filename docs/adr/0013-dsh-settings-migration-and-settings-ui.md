# 0013 — 配置迁入 DSH Settings 并增加设置页

日期：2026-08-23　状态：已采纳（其中"保留 slash 命令"一条被 0014 推翻）

## 背景

当前 dsh-auto-guard 的运行时配置在 `~/.dsh/auto-guard/config.json`，没有设置 UI。DSH 提供 `ctx.settings` 设置服务（持久化到 `~/.dsh/settings.yaml`）和 `settings.section` 设置页 slot。用户要求在 DSH 设置栏中直接配置 dsh-auto-guard。

## 决策

- 注册 `auto-guard` 设置命名空间，schema 覆盖全部用户配置字段（enabled、直连端点/模型/Key、timeout、TTL、通知路由、file tracker、cache 大小、审查日志开关等）；内部路径类字段（rulesPath/defaultRulesPath/cachePath/auditDbPath）保留默认值，不放进设置 UI。
- **一次性迁移**：升级后首次启动时，若 `auto-guard` 命名空间尚无用户覆盖且旧 `config.json` 存在，则把旧值导入 `settings.yaml` 并标记迁移完成；之后 `settings.yaml` 为唯一配置来源，旧 `config.json` 仅作无 settings 服务时的降级回退。
- 运行时通过 `installSettingsSection`（或等价 wiring）读取 resolved value；slash 命令和设置 UI 写同一份 settings scope。
- 客户端新增 `settings.section` 页面（id `dsh-auto-guard`），用表单编辑配置；secret 字段不回显明文，仅显示已配置状态与打码值，保存走 revision-fenced `settingsScope.set/unset`。打码值通过非 secret 的 `apiKeyMasked` 字段展示，清除入口见 ADR-0019。
- 保留 `/guard`、`/guard-set`、`/guard-examine` 命令；命令与 UI 共用同一配置源。_（0014 推翻：命令全部删除，启停走权限预设，配置走设置页）_

## 影响

- 配置主存储从插件私有 `config.json` 变为 DSH 平台 `settings.yaml`，符合 DSH 平台惯例。
- 旧用户升级时自动迁移一次，无需手改文件。
- 设置 UI 依赖 DSH 设置服务存在；无 settings 服务的环境继续使用 `config.json` 降级。
