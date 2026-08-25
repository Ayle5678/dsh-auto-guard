# 计划：移植 pi-auto-guard 新功能 + DSH 设置栏配置页

日期：2026-08-23　状态：已实施（历史/学习规则相关后续见 plan-0013）

> 注意：本文中“保留 `/guard`、`/guard-set`、`/guard-examine` 命令”的决策已被 ADR-0014 推翻；DSH 最终不注册任何 slash 命令，配置全部走设置页。

## 1. 目标

把 `pi-auto-guard` 中更新的功能移植到 `dsh-auto-guard`，并在 DSH 设置栏新增 dsh-auto-guard 配置页，让用户通过设置 UI 配置当前全部用户配置。

已确认决策（用户）：

1. 移植范围 = **全部**：API Key/端点管理、配置后 ping、审查日志（audit log）、headless、status 状态展示。
2. 配置存储 = **迁移到 DSH Settings**（`~/.dsh/settings.yaml`），旧 `config.json` 一次性导入。
3. 设置入口 = **独立设置页**（`settings.section`）。
4. 设置项 = **全部用户配置**（内部路径类字段不暴露）。
5. 保留现有 `/guard`、`/guard-set` 命令，与设置 UI 写同一份配置。

## 2. 非目标

- 不实现沙箱；仍基于 `danger-full-access` + `ask`。
- 不把 DSH Models/credentials 移除；直连端点与 DSH provider 路由并存。
- 不在 DSH 命令面复刻 Pi 的弹窗向导（DSH 命令面无 popup）；密钥输入以设置 UI 为主。
- 不把 `src/client.js` 改成完整 React 工程；继续用现有 lazy-CJS + `React.createElement` 风格，控制改动面。

## 3. 配置流（目标态）

```
DSH 设置栏设置页 (settings.section)
        │  settingsScope.set/unset (revision-fenced)
        ▼
~/.dsh/settings.yaml  auto-guard namespace
        │  ctx.settings.register / installSettingsSection
        ▼
运行时 GuardConfig（resolved value）
        ▲
/guard /guard-set /guard-examine 命令（同一 settings scope）

旧 ~/.dsh/auto-guard/config.json
        └─ 首次升级时一次性导入 settings.yaml，之后仅降级回退
```

## 4. 移植/改动清单

### 4.1 类型与配置

- `src/types.ts`
  - 从 pi 版补齐：`apiBase`、`apiKeyEnv`、`apiKey`、`headlessMode`、`examineEnabled`、`auditDbPath`。
  - 保留 DSH 现有 `provider`/`fallbackProvider`/`reasoningEffort` 字段（可选路由模式）。
- `src/config.ts`
  - 新增字段到 `DEFAULT_CONFIG` 与 `CONFIG_KEYS`。
  - 新增 DSH settings 注册：`settingsNamespace('auto-guard')` + schemastery schema。
  - 新增一次性迁移函数：`migrateLegacyConfigToSettings()`，幂等，失败不阻断启动。
  - 无 settings 服务时回退读/写 `config.json`。

### 4.2 审查器直连 API + ping

- `src/llm.ts`
  - 参考 pi `DeepSeekReviewer`：支持 `apiBase` + `apiKey`/`apiKeyEnv` 直连 OpenAI 兼容 `/chat/completions`。
  - 保留或桥接现有 DSH `ctx.llm` 路由：配置了直连端点时走直连，否则走原 provider 路由。
  - 新增 `ping()`：配置后轻量连通性检查。
  - 解析顺序：环境变量 > 本地存储 Key。
- `src/index.ts`
  - `set-api` / `set-key` 成功后调用 `ping()` 并反馈结果。

### 4.3 审查日志（audit log）

- 新增 `src/audit.ts`：从 pi 移植 `AuditStore`（`node:sqlite` + WAL，best-effort）。
- `src/index.ts`
  - 新增 `/guard-examine on|off|status|clear old|clear all`。
  - 在 bash/pwsh 裁决后写审计记录；仅当 `enabled && examineEnabled`。
  - 命令落库前脱敏（`redactCommand`）。
- 测试：移植 `tests/audit.spec.ts`，补 `redactCommand` 用例。

### 4.4 DSH 设置页（客户端）

- `src/client.js`
  - 在现有 `ctx.slots.inject('conversation.chat.commandview', ...)` 旁新增：
    ```
    ctx.slots.inject('settings.section', () => ctx.slots.register(
      { name: 'settings.section', id: 'dsh-auto-guard', order: 80, label: 'DSH Auto Guard' },
      DshAutoGuardSettingsSection
    ))
    ```
  - 组件用 `React.createElement` 实现简单表单，绑定 `ctx.settingsScope.bind({ namespace: 'auto-guard' })`。
  - secret 字段（`apiKey`）不回显明文：只显示“已配置/未配置”和打码值；保存走 `set`。
  - `exports.inject` 从 `['slots']` 扩展为 `['slots', 'settingsScope']`（按 DSH client 实际 inject 面确认）。
- 服务器侧 `src/index.ts` 或独立 `src/settings.ts` 注册 namespace。

### 4.5 命令面适配

- `/guard-set`
  - `reload`：保留。
  - `set-api <url> <model>` / `set-api reset`：适配 DSH 命令面（无弹窗），URL/model 可走参数；Key 通过设置 UI。
  - `set-key` / `show-key` / `clear-key`：实现 show/clear；set-key 引导到设置 UI（或按 DSH 命令面能力决定是否允许参数）。
- `/guard` status：扩展显示直连端点、模型、Key 打码状态、审查器最近结果。
- `/guard-examine`：新增。

### 4.6 status bar / headless 适配

- DSH 未发现插件 status bar slot；**不硬移植**。状态展示通过 `/guard status`、通知与设置页现状体现；若实现时发现 DSH 有等价 API 再加。
- `headlessMode` 字段移植；DSH 无 UI 环境按该字段 fail-closed/allow（与 Pi 语义一致）。

## 5. 实施阶段

1. **配置基座**：types/config/schema/migration/settings wiring。
   - 验证：`pnpm typecheck` 通过；`config.spec.ts` 覆盖迁移与 settings fallback。
2. **直连审查器**：llm.ts + ping + set-api 命令。
   - 验证：`llm.spec.ts` 通过；mock fetch 覆盖 primary/fallback/ping。
3. **审查日志**：audit.ts + `/guard-examine` + 记录挂接。
   - 验证：`audit.spec.ts` 通过；`guard-test` 手工开/关/clear。
4. **设置 UI**：client.js settings.section + settingsScope 绑定。
   - 验证：DSH 设置栏出现 “DSH Auto Guard” 页；改字段后 `settings.yaml` 更新；secret 不回显。
5. **命令与状态收尾**：`/guard-set`、`/guard status`、headless。
   - 验证：命令与 UI 改同一配置；重启后值保持。
6. **测试与文档**：补/更新测试、README、CONTEXT/ADR。
   - 验证：`pnpm test` 全绿。

## 6. 风险与待确认

- DSH 命令面无 popup：`set-key` 的输入路径需要确认是否允许命令参数；倾向设置 UI 为主。
- DSH 是否提供插件 status bar：未找到，计划先跳过，待实现时再确认。
- `node:sqlite` 在 DSH 运行时的 Node 版本是否可用（Pi 版已验证 Node ≥22.5；DSH 需确认）。
- DSH settings secret-role 的 redact 边界：API Key 必须走 `role('secret')`，设置 UI 不得收到明文。
- 迁移幂等：需要标记（如 settings 内 `migratedFromConfigJson: true`），避免重复导入覆盖用户后续修改。
- `@deepseek-ai/dsh-settings` / `@deepseek-ai/schemastery` 类型来源：当前项目零依赖，需确认是加到 devDependencies 还是直接消费 DSH 全局类型。

## 7. 成功标准

- 设置栏出现独立 dsh-auto-guard 配置页，能读写全部用户配置。
- 旧 `config.json` 用户升级后自动迁移到 `settings.yaml`，不丢配置。
- `/guard`、`/guard-set`、`/guard-examine` 与设置 UI 共用同一配置源。
- 支持用户自带 OpenAI 兼容端点/Key，配置后 ping 有反馈。
- 审查日志默认关闭，开启后只记录脱敏 shell 裁决。
- `pnpm typecheck`、`pnpm test` 全部通过。
