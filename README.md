# dsh-auto-guard

DSH 插件：给 full access 加一层 LLM 安全网的自动审批/命令守卫。

预览：`Auto Guard` 权限预设 = `danger-full-access` + `ask`，由规则、缓存与一次性 LLM 裁决器代替人工完成大多数审批。

## 功能（v1）

- `tools/pre-execute` 分层裁决：
  1. File Tracker（写后执行检测）
  2. 绝对黑名单拒绝（同时注册为 `ctx.tools.guard()` 单调否决）
  3. 目录删除复核流程
  4. 复合命令处理（`;`/`&&`/`||` 拆分子命令，状态改变命令整段 LLM，`|` 管道整体审查）
  5. 静态白名单直接放行（默认白名单 + 用户确认放行规则）
  6. 会话级 LRU 缓存 → 跨会话低风险缓存（TTL + workspace 隔离）
  7. LLM 裁决器兜底（固定提示词、严格 JSON、超时/解析失败 fail-closed、主路由 + fallback）
- `write` / `edit` 敏感路径门禁：命中 `.env`/`.ssh`/`/etc/` 等名单 → ask，不审查内容。
- 复合命令（`;`、`&&`、`||`）按子命令拆分匹配：已在白名单/缓存的子命令直接过，只有未匹配的子命令才走 LLM；若出现 `export`/`umask`/`trap`/`cd`/`git config` 等会改变后续命令运行环境的状态改变命令，则整条复合命令交给 LLM 审查；管道 `|` 不拆分、按整体审查，但管道内的危险命令仍会被黑名单/目录删除/每次审查规则拦截。
- 动态白名单：`unknown` 命令被 LLM 判为 low/medium 风险并放行后写入缓存；`always-review` 类（动态执行、依赖安装等）仍每次审查、不缓存。
- 规则与缓存持久化在 `~/.dsh/auto-guard/`：
  - `defaults.json` 是默认规则副本（首次从源码复制，之后插件读取这份 `.dsh` 副本，用户可修改）；
  - `rules.json` 是用户覆盖规则文件，字段缺失时从 `defaults.json` 合并补齐并回写，不覆盖用户已有字段。
- 裁决可见性：缓存命中 / LLM 自动决定时追加用户可见消息（可配置关闭）。

## 目录

```
src/
  index.ts           插件入口（pre-execute + guard + 通知）
  guard-service.ts   核心裁决逻辑（唯一测试 seam：GuardService.decide）
  rules.ts           规则加载/默认复制/命令分类
  cache.ts           会话 LRU + 跨会话持久缓存
  llm.ts             DshLlmReviewer（一次性调用 + fallback + 超时）
  review-parse.ts    严格 JSON 解析（无依赖）
  file-tracker.ts    跨命令/同命令写后执行检测
  sensitive-path.ts  write/edit 敏感路径匹配
  command.ts         归一化 + 参数提取
  adapter.ts         纯适配：ToolExecution → GuardRequest
  notify-text.ts     通知文案（纯函数）
defaults/rules.json  默认规则
```

## 安装到 DSH

```bash
# 在本项目目录执行，安装为本地 bundle（自动应用 cordis.patch.yml）
dsh plugin --profile web add .
```

`cordis.patch.yml` 注册：

- `dsh-auto-guard` 插件行
- 覆盖 `permission` 行，保留 `read-only` / `workspace-write` / `danger-full-access`，新增 `auto-guard` 预设

## 配置

```yaml
- id: dsh-auto-guard
  name: dsh-auto-guard
  config:
    rulesPath: '~/.dsh/auto-guard/rules.json'
    defaultRulesPath: '~/.dsh/auto-guard/defaults.json'
    cachePath: '~/.dsh/auto-guard/cache.json'
    provider: 'deepseek'
    model: 'deepseek-v4-flash'
    reasoningEffort: 'off'
    fallbackProvider: 'deepseek-official'
    fallbackModel: 'deepseek-v4-flash'
    timeoutMs: 3000
    lowRiskTtlDays: 30
    mediumRiskTtlDays: 7
    onTimeout: 'deny'          # deny | ask
    notifyCacheHit: true
    notifyLlmDecision: true
    fileTrackerDefault: 'ask'  # ask | deny
```

## 开发

```bash
pnpm install
pnpm typecheck   # tsc --noEmit
pnpm test        # vitest run
pnpm test:single tests/guard-service.spec.ts
```

## 安全边界

- 插件不是沙箱：预设为 `danger-full-access`，文件系统不受限。
- 高风险 / 每次审查类命令不写缓存；敏感脚本内容不发送给 LLM。
- 用户确认放行规则是用户主动声明的信任边界，谨慎维护。
