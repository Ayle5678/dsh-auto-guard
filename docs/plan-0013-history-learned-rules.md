# 计划：移植历史判断层与学习规则层到 DSH

日期：2026-08-24　状态：计划（文档已落，实施待用户触发）

## 1. 目标

把 `pi-auto-guard` 最新提交 `ba3da99`（历史判断层 + 学习规则 + 模板缓存 + 审计字段加密 + 自动分析 + risk 回填 + 统计/通知/审计来源）移植到 `dsh-auto-guard`，并按 DSH 特点适配：

- DSH 无 slash 命令，控制全部走设置 UI；
- 维护动作通过 Typert Remote 暴露为设置页按钮；
- 审计密码作为 DSH settings secret-role 字段；
- 自动分析挂 `session/created`；
- 历史层 workspace 范围照搬 PI（不按 workspace 过滤）。

## 2. 非目标

- 不新增 `/guard-examine`、`/guard-optimize` 等 slash 命令。
- 不实现完整 shell AST。
- 不把学习规则写入 `rules.json` / `defaults.json`。
- 不实现 SQLCipher / 系统钥匙串（v1 为字段级加密）。
- 不实现审计数据自动过期。
- 不改变现有精确缓存、通知路由、目录删除、文件跟踪等既有行为。

## 3. 目标配置流

```
DSH 设置栏设置页（settings.section + Typert Remote 按钮）
        │  settingsScope.set/unset（配置字段）
        │  ctx.remote.$mount + remote.autoGuard.*（操作按钮）
        ▼
~/.dsh/settings.yaml  auto-guard namespace
        │  ctx.settings.register / installGuardSettings
        ▼
运行时 GuardConfig（resolved value）
        ▲
session/created → 到期自动分析（best-effort）
```

## 4. 移植/改动清单

### 4.1 配置与状态

- `src/types.ts` / `src/config.ts`
  - 新增：`auditPassword`（secret）、`historyEnabled`、`autoAnalyzeEnabled`、`historyDays`、`historyMinTotal`、`historyMinLlm`、`learnedCacheableMinTotal`、`analyzeIntervalDays`。
  - 内部路径：`learnedRulesPath`、`learnedBackupPath`、`analyzeStatePath`。
  - 默认值照搬 PI：新开关 `false`；60 / 4 / 1 / 8 / 15。
- `src/analyze-state.ts`
  - `loadAnalyzeState` / `saveAnalyzeState` / `updateLastAnalysis` / `shouldRunAutoAnalysis`。

### 4.2 骨架与历史层

- 新增 `src/skeleton.ts`（token 级骨架）。
- 新增 `src/history.ts`（`HistoryStore`，读 `audit.db`，命中返回 `source='history'`）。
- `src/guard-service.ts` 在精确缓存之后、LLM 之前接入历史层；命中写 session cache，不写 persistent cache。

### 4.3 学习规则与模板缓存

- 新增 `src/learned-rules.ts`（生成/加载/覆盖/备份/回滚，仅生成 cacheable）。
- 新增 `src/template-cache.ts`（cacheable 模板缓存）。
- `GuardService` 加载 cacheable 模板，命中返回 `source='learned'`；不生成 learned `staticAllow`。

### 4.4 审计加密

- 新增 `src/audit-crypto.ts`（AES-256-GCM）。
- 改造 `src/audit.ts`：支持密码派生 key、字段级加密、明文旧库迁移 + 备份。
- 开启 `examineEnabled` 前必须已设置 `auditPassword`。

### 4.5 设置页与 Typert Remote

- 服务端新增 `AutoGuardRemote extends TypertRemoteService`：
  - `analyzeNow()` / `listRules()` / `rollback()` / `status()` / `clearOld()` / `clearAll()` / `stats()`
- 客户端 `src/client.js` 增加 `'remote'` inject，新增“历史与学习”分组、操作按钮、统计区。
- 参考 `dsh-cost-meter` / `dsh-at-file-local`。

### 4.6 自动分析

- `src/index.ts` 订阅 `session/created`。
- 仅当 `autoAnalyzeEnabled && examineEnabled` 时检查 `analyze-state.json` 是否到期。
- 异步执行分析并覆盖写入，完成后页面通知，不进上下文。

### 4.7 统计、通知与审计来源

- `DecisionSource` 增加 `history` / `learned`。
- `GuardService` stats 增加 history/learned 命中。
- 通知标签 `[历史]` / `[学习规则]`。
- 审计 `decision_source` 记录 `history` / `learned`。

## 5. 实施阶段

1. **基础模块**：skeleton + config/state。
   - 验证：`pnpm typecheck`；对应单测通过。
2. **审计加密**：audit-crypto + audit 改造 + 密码校验。
   - 验证：`audit-encryption.spec.ts` 通过。
3. **历史层**：history + GuardService 集成。
   - 验证：`history.spec.ts` / guard-service-history 通过。
4. **学习规则 + 模板缓存**：learned-rules + template-cache + GuardService 集成。
   - 验证：`learned-rules.spec.ts` / guard-service-learned 通过。
5. **设置页 + Typert Remote**：服务端 remote + client UI 按钮/统计。
   - 验证：手工验收设置页按钮与统计区；`pnpm typecheck`。
6. **自动分析 + 统计/通知/审计来源**：session/created、stats、标签、audit source。
   - 验证：单测 + 手工会话启动观察自动分析。
7. **测试与文档收尾**：README/CONTEXT/ADR/DESIGN 同步。
   - 验证：`pnpm test` 全绿。

## 6. 风险与待确认

- Typert Remote 依赖：需新增 `@deepseek-ai/dsh-typert-protocol`、`@deepseek-ai/dsh-typert-registry` 等 peer/dev 依赖；参考现有插件。
- 新 DSH Host 可能对 settings namespace 有 allowlist 限制；若设置页失效需在 harness 侧加 `auto-guard`。
- 历史层跨 workspace 放行风险：按用户确认照搬 PI（所有 workspace 都算），由 Shell 敏感路径守卫兜底。
- 审计加密为字段级，非绝对安全；README 需说明。

## 7. 成功标准

- 设置页出现“历史与学习”分组，能配置全部新字段、设置审计密码、执行分析/回滚/清理、查看统计。
- 历史层与学习规则在满足阈值时生效，`source` 正确，不调 LLM。
- 审计库开启密码后敏感字段无明文，旧库迁移成功。
- `session/created` 到期自动分析生效且不阻塞会话。
- `pnpm typecheck`、`pnpm test` 全部通过。
