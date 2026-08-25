# DSH Guard 设计方案（v1）

> 本文是需求收敛后的实现方案总结，当前已落地为可运行插件。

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
- 不做规则管理页；设置栏配置页已实现（ADR-0013 / plan-0012），规则仍通过文件维护。
- 不提供任何 slash 命令；控制全部走设置页，启停走权限预设（ADR-0014）。
- 审查日志不记录命令执行输出，只记录裁决结果（脱敏）。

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
  → L4.5 历史/学习层（ADR-0020）：
       ├─ 模板缓存（learned cacheable 命中 → source='learned'）
       └─ 历史判断层（source='history'，仅写 session cache）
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

复合命令（`;`、`&&`、`||`）会拆成子命令逐个判断：已在白名单/缓存的子命令直接过，只有未匹配的子命令才走 LLM。状态改变命令分级处理：高风险（`export`/`alias`/`source`/`exec`/`trap`/`git config`/`npm config` 等）出现时整条复合命令交给 LLM 审查；低风险目录导航（`cd`/`pushd`/`popd`）仅当所有子命令都是普通白名单且无命令替换/管道/重定向/危险内容（含引号内）时才免审，否则整条走 LLM。纯管道（`|`）会拆成叶子做确定性安全判断：所有叶子都是白名单/用户确认且无危险 flag/敏感路径时整条直接放行；任一叶子需 LLM 判断时整条管道一次性交 LLM，不逐叶调用；管道内的危险命令仍会被黑名单/目录删除/每次审查规则拦截。

## 5. LLM 裁决器

- 一次性调用，无额外上下文，不传会话历史/工具输出/Agent 思考；目录删除复核流程除外，该流程会把 agent 用 `[删除理由]` 提供的理由一并交给高思考 LLM。
- 默认路由：`deepseek-official / deepseek-v4-flash / reasoningEffort: off`；不可用时 fallback 到 `deepseek-official / deepseek-v4-flash / off`。
- 支持直连 OpenAI 兼容端点：`apiBase` + API Key（环境变量优先，其次本地 secret 存储），设置 UI 管理，不回显明文。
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
- LLM deny 不自动写入 deny 缓存；首次 deny 记录 `pendingDeny`，同命令再次出现转 `ask` 给人确认（ADR-0015 Guard Memory）。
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
- Shell 命令在静态/复合/管道放行前也会扫描命令 token：命中敏感名单时整条降级 LLM，不直接拒绝、不写缓存，避免 `head .env`、`sort ~/.ssh/known_hosts` 被白名单直接放行。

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
- 学习规则放在 `~/.dsh/auto-guard/learned-rules.json`，分析覆盖前保留 `learned-rules.backup.json`；状态记录在 `analyze-state.json`。
- `cordis.patch.yml` 只负责挂载插件和少量运行配置（路径、provider/model、TTL 等），不承载全部规则。
- 配置以 DSH settings 命名空间 `auto-guard` 为主（`~/.dsh/settings.yaml`），旧 `~/.dsh/auto-guard/config.json` 首次启动一次性迁移；settings 服务不可用时回退 config.json。
- 实验性审查日志：`examineEnabled` 开启后，shell 命令裁决写入本地 SQLite（`audit.db`，WAL），命令落库前脱敏，用 sqlite3 查询/清理；开启前必须设置 `auditPassword`，敏感字段字段级 AES-GCM 加密（ADR-0020）。

## 9.1 DSH 设置页

- 设置栏注册 “DSH Auto Guard” `settings.section` 页面。
- 配置按大类分组、可折叠，每个字段带中文说明；API Key 使用 secret 字段，UI 不回显明文。
- 新增非 secret 的 `apiKeyMasked` 展示字段，服务端根据真实 `apiKey` 自动生成并同步；设置页显示“已配置 (打码值)”并提供“清除已配置 Key”入口，同时清除 `apiKey` 与 `apiKeyMasked`。
- 新增“历史与学习”分组：`historyEnabled`、`autoAnalyzeEnabled`、`historyDays`、`historyMinTotal`、`historyMinLlm`、`learnedCacheableMinTotal`、`analyzeIntervalDays`，以及审计密码 `auditPassword`（secret 字段）。
- 维护动作通过 Typert Remote 暴露为设置页按钮：立即分析、查看规则、回滚、状态、清理 30 天前、清空全部；另设只读统计区（LLM 调用、缓存命中、history/learned 命中、命中率）。
- 设置 UI 与 Typert Remote 读写同一份 `auto-guard` 命名空间配置/状态；DSH 不提供 slash 命令。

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
    provider: 'deepseek-official'
    model: 'deepseek-v4-flash'
    reasoningEffort: 'off'
    fallbackProvider: 'deepseek-official'
    fallbackModel: 'deepseek-v4-flash'
    timeoutMs: 15000
    lowRiskTtlDays: 30
    mediumRiskTtlDays: 7
    onTimeout: 'deny'        # deny | ask
    notifyCacheHit: true
    notifyLlmDecision: true
    notifyAllow: 'page'      # page | context | off
    notifyDeny: 'context'    # page | context | off
    notifyAsk: 'context'     # page | context | off
    fileTrackerWindowSec: 5
    sessionCacheSize: 256
    alwaysReviewCacheTtlMinutes: 30
    examineEnabled: false    # 审查日志开关
    auditPassword: ''        # 审计密码（secret-role，开启审查日志前必须设置）
    historyEnabled: false    # 运行时历史层开关
    autoAnalyzeEnabled: false # 自动分析开关
    historyDays: 60          # 历史窗口（天）
    historyMinTotal: 4       # 历史命中最少总 allow
    historyMinLlm: 1         # 历史命中最少真实 LLM allow
    learnedCacheableMinTotal: 8     # 学习 cacheable 最少总 allow
    analyzeIntervalDays: 15  # 自动分析间隔（天）
```

- 通知路由：`allow` 默认只显示在 Web 页面（log-only，不进上下文）；规则放行（白名单 / 预授权）即使配置 `notifyAllow: context` 也强制只走页面；`deny` / `ask` 默认仍注入上下文并同时显示在页面；非 Web 环境 allow 只写日志，deny / ask 仍注入上下文。

## 12. 安全边界

- 插件不是沙箱；Auto Guard 使用 `danger-full-access`，实际文件系统不设限。
- LLM 裁决可能被提示词注入，因此高风险命令不缓存、敏感内容不发送。
- 用户确认放行规则是用户主动声明的信任边界，应谨慎添加。
- DSH Web 是否暴露 bash/pwsh/fs 工具由 agent preset 决定；Guard 只裁决已挂载的工具，不负责启用工具。

## 13. 待办 / 后续

- 决定是否在 Web UI 中增加规则管理页。
- 补充默认规则完整清单。
- 根据真实 DSH 环境持续验证设置页与审查日志。
- Guard Memory L1 已实现：LLM deny 不自动写 deny 缓存，首次 deny 记录 `pendingDeny`，同命令再次出现转 `ask`。
- Guard Memory L2 暂不考虑：外部拦截机制不依赖 DSH approval 四态。
