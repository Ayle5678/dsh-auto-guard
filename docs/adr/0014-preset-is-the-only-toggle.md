# 0014 — 删除 slash 命令面：预设选择为唯一启停开关

日期：2026-08-24　状态：已采纳（部分推翻 0013 的"保留命令"决策）

## 背景

DSH 端此前移植了 Pi 的 `/guard`、`/guard-set`、`/guard-examine` 命令面。实际使用中发现：守卫启停存在两个互不知情的开关（对话框的 `auto-guard` 权限预设 + 设置里的 `enabled` 总开关），用户选了预设但 `enabled` 未开时守卫静默不生效，也没有任何通知/审计痕迹，难以排障。用户要求：DSH 端不用任何 `/` 控制，全部控制走设置页，启停放在对话框的权限选择器按钮里。

## 决策

- **删除全部 slash 命令**：`/guard`、`/guard-set`、`/guard-examine` 不再注册；连带移除 `persist`、`reloadGuard`、`maskKey`、`hasUsableApiKey/hasDirectEndpoint` 的命令面使用等死代码。
- **`enabled` 主开关整个移除**：GuardConfig、设置 schema、迁移逻辑均不含 `enabled`；pre-execute 与 audit 记录不再检查它。守卫启停唯一由 `activeFor()` 裁决：会话权限预设为 `auto-guard` 即启用，其他预设即停用（无 permissionPresets 服务时 fail-safe 视为启用）。
- **控制面收敛为两处**：启停 = 对话框权限选择器（选 `Auto Guard` 预设）；配置 = 设置页 "DSH Auto Guard"（端点/模型/Key、通知路由、文件追踪、缓存 TTL、审查日志开关）。设置页不再显示"启用守卫"。
- 审查日志查询不再有 `/guard-examine`，直接用 sqlite3 读 `~/.dsh/auto-guard/audit.db`。
- 审查器最近一次成败仅留在进程内存，不提供命令面查看。

## 影响

- 消除了"预设已选但总开关未开"的静默失效路径；选 Auto Guard 预设即完整生效。
- 无 settings 服务的 headless 环境：预设服务缺失时 `activeFor` 返回 true，守卫始终启用（无审批 UI 时 DSH 自动把 ask 退化为拒绝兜底）。
- 失去的命令面能力：会话记忆手动写入（allow-session/deny-session）、审计日志清理、运行态重载；规则修改需重启插件进程生效。
- 旧 `config.json` / `settings.yaml` 中残留的 `enabled` 字段失效但无害，schema 解析时丢弃。
