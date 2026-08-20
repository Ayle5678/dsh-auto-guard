# DSH Guard Context

DSH Guard 是 DeepSeek Harness 的一个自动审批/命令守卫插件域，负责在工具执行前对命令和敏感路径进行分层裁决，目标是让 full access 具备 LLM 安全网。

## Language

**Auto Guard 预设**:
Web 权限选择器中由 DSH Guard 提供的权限模式，组合为 `danger-full-access` + `ask`，由 LLM 裁决器代替人工完成大多数审批。
_Avoid_: 全自动模式、无审批模式

**静态白名单**:
由规则直接放行的无副作用命令集合，不经过 LLM，也不写入缓存。
_Avoid_: 安全命令缓存

**绝对黑名单**:
由规则直接拒绝的危险命令集合，任何 LLM 结果都不能覆盖。
_Avoid_: 高危名单

**每次审查类**:
风险随目标/上下文变化、每次出现都必须重新由 LLM 审查的命令类别，不缓存。
_Avoid_: 高危缓存类

**可缓存类**:
低风险且形态稳定的命令类别，LLM 批准后可进入缓存并在有效期内复用。
_Avoid_: 自动放行类

**用户确认放行规则**:
用户主动声明“永远放行”的命令模式，跨 workspace、跨会话长期有效。
_Avoid_: 持久缓存、自动白名单

**LLM 裁决器**:
一次性的、无额外上下文的模型调用，输入固定提示词和命令，输出 allow/deny/ask JSON。
_Avoid_: 评审模型、审批大模型

**File Tracker**:
检测“写入脚本后立即执行”的守卫机制，区分跨命令写后执行和同命令写后执行。
_Avoid_: 脚本监视器

**敏感路径门禁**:
对 write/edit 等文件工具只检查目标路径是否命中敏感名单，命中则 ask。
_Avoid_: 文件内容审查

**一次性授权**:
DSH 原生的 `allowed-once` 授权语义，只对当前这一次工具调用有效。
_Avoid_: 临时放行

**会话级缓存**:
key 包含 session 的 LRU 缓存，会话结束或进程重启即清空。
_Avoid_: 本次缓存

**跨会话缓存**:
低风险可缓存类命令的持久化缓存，按 workspace 隔离，带 TTL。
_Avoid_: 永久缓存、全局缓存

**目录删除复核流程**:
对目录删除命令的专用裁决流程：先要求 agent 提供删除理由，再将“命令 + 理由”交给高思考 LLM 复核；只有 `allow` 才放行，其余转人工确认。
_Avoid_: 自动放行目录删除、删除理由缓存

**删除理由标记**:
agent 在重试被拒的目录删除命令时，以 `[删除理由]` 开头的专门说明；插件只解析该标记后的内容作为理由，不取任意最近文本。
_Avoid_: 最近一条消息、自动摘要

**高思考复核**:
仅用于目录删除复核流程的 LLM 调用模式，`reasoningEffort: high`，与普通 LLM 裁决器分离。
_Avoid_: 普通审查、默认 off 复核

**动态执行原语**:
`Invoke-Expression`、`Start-Process`、`Start-Job`、.NET Process.Start、嵌套 `powershell/pwsh/cmd`、`Set-ExecutionPolicy` 等可执行任意代码或启动任意进程的命令族；统一按每次审查处理，不写缓存。
_Avoid_: 危险命令黑名单、可缓存类

**复合命令拆分**:
对 `;`、`&&`、`||` 组成的复合命令，先拆成子命令逐个判断；已在白名单/缓存的子命令直接过，只有未匹配的子命令才走 LLM。若出现 `export`/`umask`/`trap`/`cd`/`git config` 等会改变后续命令运行环境的状态改变命令，则整条复合命令交给 LLM 审查。`|` 管道不拆分，按整体审查，但管道内的危险命令仍会被规则拦截。
_Avoid_: 整串命令一刀切、管道按子命令分别放行、状态改变组合按单条子命令放行

**状态改变命令**:
`export`、`unset`、`env`、`set`、`alias`、`umask`、`trap`、`cd`、`source`、`exec`、`git config`、`npm config set` 等会改变 shell/环境/工具配置，可能劫持后续子命令；复合命令中出现时整段走 LLM。
_Avoid_: 当作普通白名单命令、只审单个子命令

**动态白名单**:
`unknown` 命令被 LLM 判为 low/medium 风险并放行后写入缓存，后续同形态命令可直接命中；`always-review` 类不进入动态白名单。
_Avoid_: 所有命令都缓存、高风险缓存

**规则合并**:
加载用户规则文件时，从 `.dsh/auto-guard/defaults.json` 读取默认规则，把用户 `rules.json` 缺失的字段自动补齐并回写，不覆盖用户已存在的字段。
_Avoid_: 覆盖用户规则、从源码读取默认规则、手动迁移
