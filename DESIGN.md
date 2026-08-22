# DSH Guard 设计方案（v1）

> 本文是需求收敛后的实现方案总结。当前只落文档，不写代码、不改 DSH 配置；等用户明确指示后再开始实现。

## 1. 目标

为 DeepSeek Harness 提供一个自动审批/命令守卫插件，让用户在不切换到“裸奔 full access”的情况下获得接近 full access 的操作能力：

- 大部分日常命令由静态规则或 LLM 自动放行；
- 危险/不确定命令由 LLM 裁决，必要时转人工；
- 高危命令永远拒绝；
- 用户可主动声明“某些命令永远放行”。

## 2. 非目标（v1 不做）

- 不实现沙箱；Auto Guard 使用 DSH 原生的 `danger-full-access` + `ask`。
- 不拦截子代理、workflow、`run_code` 的完整内容；只通过统一工具流水线覆盖 shell 子调用。
- 不审查 `write` / `edit` 的完整文件内容，只做敏感路径门禁。
- 不做 Web UI 管理页（后续再加）。
- 不做 slash command（v1 只通过配置文件管理规则）。

## 3. 总体流程

```
工具调用（bash/pwsh/write/edit）
  → L0 归一化：提取命令/路径，做必要脱敏
  → L1 静态白名单：命中 → allow
  → L2 绝对黑名单：命中 → deny（guard 兜底）
  → L3 用户确认放行规则：命中 → allow
  → L4 缓存：
       ├─ 会话级 LRU（key 含 session）
       └─ 跨会话低风险缓存（key 含 workspace，带 TTL）
  → L5 LLM 裁决器：
       ├─ allow → 按命令类别决定是否写缓存
       ├─ deny → 拒绝
       └─ ask → 转人工 / 一次性授权
  → File Tracker / 敏感路径门禁穿插在对应工具上
```

## 4. 命令分类

| 类别 | 含义 | 示例 | 缓存 |
|---|---|---|---|
| 静态白名单 | 规则直接放行 | `ls`、`pwd`、`git status`、`git diff`、`git add <具体文件>`、`git commit` | 不缓存 |
| 绝对黑名单 | 规则直接拒绝 | `rm -rf /`、`mkfs`、`dd of=/dev/...`、覆盖 `/etc/passwd` | 不缓存 |
| 目录删除复核 | 要求 agent 理由 + 高思考 LLM 复核，非 allow 转人工 | `cmd /c rd`、`rmdir`、`Remove-Item -Recurse`、`Directory.Delete`、`rm -rf <path>`、`rm -fr <path>` | 不缓存 |
| 用户确认放行规则 | 用户主动声明永远放行 | `git push` | 不缓存 |
| 可缓存类 | LLM 批准后按 TTL 缓存 | `npm run build`、`npm test`、`pnpm run build`、`pnpm test` | 会话级 + 跨会话低风险缓存 |
| 每次审查类 | 每次都必须 LLM 审查 | `Invoke-Expression`、`Start-Process`、`Set-ExecutionPolicy`、`npm install`、`pnpm add`、`curl \| bash`、`bash <script>`、`git add .` / `-A` | 不缓存 |

`git add .` / `git add -A` 特殊处理：如果 workspace 存在 `.env`、`*.pem`、`*.key`、`credentials` 等敏感文件，直接 ask；否则交给 LLM。

复合命令（`;`、`&&`、`||`）会拆成子命令逐个判断：已在白名单/缓存的子命令直接过，只有未匹配的子命令才走 LLM；若出现 `export`/`umask`/`trap`/`cd`/`env`/`set`/`alias`/`git config` 等会改变后续命令运行环境的状态改变命令，则整条复合命令交给 LLM 审查；`|` 管道不拆分，按整体审查（但管道内的危险命令仍会被黑名单/目录删除/每次审查规则拦截）。

## 5. LLM 裁决器

- 一次性调用，无额外上下文，不传会话历史/工具输出/Agent 思考；目录删除复核流程除外，该流程会把 agent 用 `[删除理由]` 提供的理由一并交给高思考 LLM。
- 默认路由：`deepseek / deepseek-v4-flash / reasoningEffort: off`；不可用时 fallback 到 `deepseek-official / deepseek-v4-flash / off`。
- 固定提示词，要求输出严格 JSON：

```json
{
  "decision": "allow | deny | ask",
  "risk": "low | medium | high",
  "reason": "一句话理由"
}
```

- 超时、解析失败、provider 错误 → 按配置 fail-closed（默认 deny；交互模式可配置为 ask）。
- 缓存命中时保留 reason，后续可展示给用户。

## 6. 缓存设计

| 缓存 | 范围 | key | TTL |
|---|---|---|---|
| 会话级 LRU | 内存 | session + workspace + 命令形态 | 会话结束即清空 |
| 跨会话低风险缓存 | 用户目录文件 | workspace + 命令形态 | 低风险 30 天 / 中风险 7 天（可配置） |

- 高风险命令绝不写入缓存；`always-review` 类命令也绝不写入缓存。
- `cacheable` 和 `unknown` 命令被 LLM 判为 low/medium 风险并放行后写入缓存（动态白名单）。
- 用户确认放行规则不是缓存，是持久规则。
- 缓存条目包含 `decision`、`risk`、`reason`、`cachedAt`、`expiresAt`。

## 7. File Tracker

只处理 shell 脚本（`bash`、`sh`、`zsh`、`./script`、`source`、`.`），不读取 `.py`、`.js` 等非 shell 文件内容。

- **跨命令写后执行**：检测到 `> script.sh` / heredoc 写入，记录路径和时间；随后短时间内执行同一路径 → ask/deny。
- **同命令写后执行**：检测到同一条命令内“写 + 执行同一路径” → ask/deny。
- LLM 审查时读取脚本内容；如果脚本路径或内容疑似敏感（`.env`、密钥等），不把原文发给 LLM，直接 ask 或只审命令字符串。

## 8. write / edit 敏感路径门禁

- 不审查文件内容。
- 目标路径命中敏感名单 → ask。
- 其他路径直接放行。

敏感名单初版：

```text
.env
.env.*
*.pem
*.key
id_rsa
id_rsa.pub
credentials
credentials.json
*.credentials
.aws/
.ssh/
.gpg/
/etc/
/var/lib/private/
```

## 9. 规则与持久化

- 插件自带 `defaults/rules.json` 作为种子。
- 首次运行复制到 `~/.dsh/auto-guard/defaults.json`，之后插件读取这份 `.dsh` 副本，不再从源码读取；用户可以直接修改这份默认白名单。
- `~/.dsh/auto-guard/rules.json` 是用户覆盖规则文件；字段缺失时从 `defaults.json` 合并补齐并回写，不覆盖已有字段。
- 用户规则文件可覆盖默认分类、白名单、黑名单、敏感路径、用户确认放行规则。
- 持久化缓存放在 `~/.dsh/auto-guard/cache.json`，按 workspace 隔离。
- `cordis.patch.yml` 只负责挂载插件和少量运行配置（路径、provider/model、TTL 等），不承载全部规则。

## 10. Auto Guard 预设

- 插件包自带 patch，自动在 Web 权限选择器中加入 `Auto Guard` 预设。
- 预设组合：`danger-full-access` + `ask`。
- 语义：full access 的安全网；LLM 裁决器是主要审批者，危险/不确定才转人工。

## 11. 配置项（初版）

```yaml
- id: dsh-auto-guard
  name: './src/index.ts'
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
    onTimeout: 'deny'        # deny | ask
    notifyCacheHit: true
    notifyLlmDecision: true
    notifyAllow: 'page'      # page | context | off
    notifyDeny: 'context'    # page | context | off
    notifyAsk: 'context'     # page | context | off
```

- 通知路由：`allow` 默认只显示在 Web 页面（log-only，不进上下文）；`deny` / `ask` 默认仍注入上下文并同时显示在页面；非 Web 环境 allow 只写日志，deny / ask 仍注入上下文。

## 12. 安全边界

- 插件不是沙箱；Auto Guard 使用 `danger-full-access`，实际文件系统不设限。
- LLM 裁决可能被提示词注入，因此高风险命令不缓存、敏感内容不发送。
- 用户确认放行规则是用户主动声明的信任边界，应谨慎添加。
- DSH Web 是否暴露 bash/pwsh/fs 工具由 agent preset 决定；Guard 只裁决已挂载的工具，不负责启用工具。

## 13. 待办 / 后续

- 实现前确认 `deepseek` 路由激活方式（是否需要 pi-ai 配置）。
- 决定是否在 Web UI 中增加规则管理页。
- 补充默认规则完整清单。
- 编写单元测试：L0/L1/L2/L3/L4/File Tracker/敏感路径门禁/LLM JSON 解析。
