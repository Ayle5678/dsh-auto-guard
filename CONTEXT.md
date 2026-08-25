# DSH Guard Context

DSH Guard 是 DeepSeek Harness 的一个自动审批/命令守卫插件域，负责在工具执行前对命令和敏感路径进行分层裁决，目标是让 full access 具备 LLM 安全网。

## Language

**Auto Guard 预设**:
Web 权限选择器中由 DSH Guard 提供的权限模式，组合为 `danger-full-access` + `ask`，由 LLM 裁决器代替人工完成大多数审批。预设选择是守卫的唯一启停开关：对话框权限选择器选 `auto-guard` 即启用，选其他预设即停用（`activeFor` 按预设裁决）。
_Avoid_: 全自动模式、无审批模式、设置页总开关

**静态白名单**:
由规则直接放行的无副作用命令集合，不经过 LLM，也不写入缓存。含 shell 替换（`$()`、反引号、`<()`、`>()`）或重定向操作符（`<` `>`）的命令即使命中白名单也降级走 LLM 审查（ADR-0016）；纯管道是否放行由“管道确定性放行”单独判定（ADR-0018），不再受“管道永不静态放行”一刀切约束。任何静态/复合/管道 allow 前还受 Shell 敏感路径守卫约束（ADR-0017）。通配命中（如 `git branch *`）在放行前还须过白名单守卫，命中守卫 flag 则降级 LLM（ADR-0008）。
_Avoid_: 安全命令缓存、对替换/重定向/未校验管道直接放行

**白名单守卫**:
静态白名单放行前的最后一道局部检查（ADR-0008）：仅当命令命中 `staticAllow`/`userConfirmed` 规则且未被替换/操作符降级时触发；由 `staticAllowGuards` 规则锚定通配规则，按 token 精确匹配危险 flag（`git branch -D`、`find -delete/-exec`、`fd -x` 等），命中则整条命令降级 LLM——不直接放行，也不直接拒绝。
_Avoid_: 危险 flag 硬编码、对每条命令前置扫描、子串模糊匹配

**绝对黑名单**:
由规则直接拒绝的危险命令集合，任何 LLM 结果都不能覆盖。
_Avoid_: 高危名单

**每次审查类**:
风险随目标/上下文变化、每次出现都必须重新由 LLM 审查的命令类别；LLM 判 `allow` 后写入短时会话缓存（默认 30 分钟），deny/ask 不缓存，跨会话永不缓存。
_Avoid_: 高危缓存类、每次重复烧 LLM

**可缓存类**:
低风险且形态稳定的命令类别，LLM 批准后可进入缓存并在有效期内复用。
_Avoid_: 自动放行类

**用户确认放行规则**:
用户主动声明“永远放行”的命令模式，跨 workspace、跨会话长期有效。
_Avoid_: 持久缓存、自动白名单

**LLM 裁决器**:
一次性的、无额外上下文的模型调用，输入固定提示词和命令，输出 allow/deny/ask JSON；默认使用 DSH 的 `ctx.llm` provider/model 路由（`deepseek-official / deepseek-v4-flash`，fallback `deepseek-official / deepseek-v4-flash`），目录删除复核使用 low 思考；与 DSH 会话上下文隔离。
_Avoid_: 评审模型、审批大模型、删除复核高思考

**审查端点配置（直连兼容）**:
插件支持直接配置 OpenAI 兼容 `chat/completions` 端点（`apiBase`）与 API Key（`apiKey`，secret-role 存储），解析顺序为环境变量 > 本地存储；同时保留 DSH provider 路由作为可选项。设置 UI 可修改端点/模型/Key，secret 不回显明文；通过非 secret 的 `apiKeyMasked` 显示打码值并标注已配置，清除按钮同时清除本地 Key 与打码值（ADR-0019）。
_Avoid_: 只允许 DSH Models/credentials 管理端点、拒绝用户自带 API

**File Tracker**:
检测“写入脚本后立即执行”的守卫机制，区分跨命令写后执行和同命令写后执行。
_Avoid_: 脚本监视器

**敏感路径门禁**:
对 write/edit 等文件工具只检查目标路径是否命中敏感名单，命中则 ask。
_Avoid_: 文件内容审查

**Shell 敏感路径守卫**:
对 shell 命令 token 匹配敏感名单（`.env`、`.ssh/`、`*.pem` 等）的检查，在静态/复合/管道放行前执行；命中则整条命令或管道降级 LLM，不直接拒绝、不写缓存（ADR-0017）。
_Avoid_: 只看文件工具、敏感路径直接放行、把降级当拒绝

**管道确定性放行**:
纯管道拆成 leaf；仅当每个 leaf 都是确定性安全（static-allow / user-confirmed / 已有缓存 allow）且无敏感路径、无替换/重定向/白名单守卫/危险模式时免 LLM 放行；任一 leaf 需要 LLM 判断则整条管道一次性送 LLM，不逐叶调用 LLM（ADR-0018，对 ADR-0016 的有条件重开）。
_Avoid_: 逐叶 LLM、不安全叶子放行、全面放开管道

**一次性授权**:
DSH 原生的 `allowed-once` 授权语义，只对当前这一次工具调用有效。
_Avoid_: 临时放行

**会话级缓存**:
key 包含 session 的 LRU 缓存，会话结束或进程重启即清空；TTL 必须生效（过期条目不命中）。
_Avoid_: 本次缓存

**Guard Memory（守卫记忆）**:
会话级裁决记忆总称（ADR-0009 / ADR-0015）：`alwaysReview` 命令被 LLM 判 allow 后写入会话缓存，TTL 30 分钟，跨会话永不缓存；LLM 的 ask 四态选择由 `ask-memory.ts` 纯逻辑承载，当前不依赖 DSH approval 四态落地。LLM deny 重复确认：首次 deny 不写自动 deny 缓存，记录 pendingDeny；同命令再次出现转 ask 给人；DSH 原生一次性审批下，allow-once/rejected 均不写记忆，下次再问。会话级 allow/deny 四态记忆（L2）暂不考虑。`reviewerFailed` 不缓存、不进 deny 重复确认。
_Avoid_: 每次重复审查、跨会话记忆 always-review、审查器故障记忆、自动 deny 缓存锁死

**跨会话缓存**:
低风险可缓存类命令的持久化缓存，按 workspace 隔离，带 TTL。
_Avoid_: 永久缓存、全局缓存

**目录删除复核流程**:
对递归删除命令的专用流程：首次拒绝后由 agent 带 `[删除理由]` 标记重试（理由由 agent 供词，不问人），LLM 以 low 思考复核一次；allow 直接执行（人不出现）；其余结果（ask/deny/审查器故障）统一弹人工确认框由人拍板是否执行；无 UI（headless）时 fail-closed 拒绝。
_Avoid_: 自动放行目录删除、人工代填删除理由、多轮复审、非 allow 自动拒绝

**删除理由标记**:
agent 在重试被拒的目录删除命令时，以 `[删除理由]` 开头的专门说明；插件只解析该标记后的内容作为理由，不取任意最近文本。
_Avoid_: 最近一条消息、自动摘要

**无 UI 兜底**:
DSH 核心在未挂载审批 UI 时，会把“需要确认（ask）”自动退化为拒绝（fail-closed）。因此 DSH 版不提供 `headlessMode` 配置；PI 版才用 `ctx.hasUI` + `headlessMode`（默认 deny）。
_Avoid_: 无 UI 自动放行、暴露无效的 headlessMode 开关

**动态执行原语**:
`Invoke-Expression`、`Start-Process`、`Start-Job`、.NET Process.Start、嵌套 `powershell/pwsh/cmd`、`Set-ExecutionPolicy` 等可执行任意代码或启动任意进程的命令族；统一按每次审查处理，不写缓存。
_Avoid_: 危险命令黑名单、可缓存类

**复合命令拆分**:
对 `;`、`&&`、`||` 组成的复合命令，先拆成子命令逐个判断；已在白名单/缓存的子命令直接过，只有未匹配的子命令才走 LLM。高风险状态改变命令（`export`/`alias`/`source`/`exec`/`trap`/`git config` 等）使整条复合命令走 LLM；低风险目录导航（`cd`/`pushd`/`popd`）仅在其余子命令全是普通白名单且无内嵌危险内容（含引号内）时免审，否则整条走 LLM。纯管道不走复合拆分，而是由“管道确定性放行”判定（ADR-0018）；带管道段的复合命令不进入纯管道叶子放行。
_Avoid_: 整串命令一刀切、把带 `;&&||` 的管道混进纯管道叶子放行、状态改变组合按单条子命令放行、低风险 cd 组合无脑整条 LLM

**状态改变命令**:
高风险：`export`、`unset`、`env`、`set`、`alias`、`umask`、`trap`、`source`、`exec`、`git config`、`npm config set` 等会改变 shell/环境/工具配置，可能劫持后续子命令；复合命令中出现时整段走 LLM。低风险：`cd`/`pushd`/`popd` 仅目录导航，可安全组合白名单只读命令免审。
_Avoid_: 把 `cd` 和高风险状态改变同等对待、引号内危险命令直接放行

**动态白名单**:
`unknown` 命令被 LLM 判为 low/medium 风险并放行后写入缓存，后续同形态命令可直接命中；`always-review` 类只进入短时会话缓存，不进入跨会话动态白名单。
_Avoid_: 所有命令都缓存、高风险缓存

**守卫统计**:
纯内存会话计数（ADR-0010）：LLM 调用次数、缓存命中次数（session/persistent 分列）、规则命中次数（按 static-allow/user-confirmed/hard-deny/directory-delete/file-tracker/sensitive-path 分层）；命中率 = 缓存命中 ÷（缓存命中 + LLM 调用）。会话开始清零，不落盘。
_Avoid_: 跨会话累计、把规则直接命中计入命中率分母

**DSH 无 slash 命令面**:
DSH 端不注册任何 `/guard`、`/guard-set`、`/guard-examine` 命令；全部控制走设置 UI，启停走权限预设选择。审查器最近一次成败仅留在进程内存，不提供命令面查看。
_Avoid_: 在 DSH 命令面塞入 Pi 的 slash 命令、把配置命令堆进长 description

**DSH 设置命名空间**:
注册在 `ctx.settings` 的 `auto-guard` 命名空间，持久化到 `~/.dsh/settings.yaml`；设置 UI 读写同一份 resolved value，旧 `~/.dsh/auto-guard/config.json` 启动时一次性迁移（旧 `enabled` 字段不再迁移/使用）。
_Avoid_: config.json 与 settings.yaml 长期双写、设置 UI 只读不改配置、残留 enabled 主开关

**设置页**:
DSH 设置栏中由 `settings.section` slot 注册的 “DSH Auto Guard” 页面，用表单编辑全部用户配置字段（含 API Key，secret 字段不回显明文）；secret 字段显示 `apiKeyMasked` 打码值与已配置状态，并提供清除入口（ADR-0019）。
_Avoid_: 手改 YAML、把设置页做成只读展示

**审查日志**:
实验性本地 SQLite 审计（`~/.dsh/auto-guard/audit.db`），默认关闭；只记录 shell 命令裁决（allow/deny/ask、来源、风险、命中规则、最终动作），命令落库前脱敏，不记录执行输出。开启/关闭在设置页；开启时必须已设置审计密码，敏感字段加密存储。查询用 sqlite3 直接读库。
_Avoid_: 记录文件操作、记录命令输出、默认开启、明文命令落库

**审计密码（Audit Password）**:
DSH settings secret-role 字段 `auditPassword`，用于派生审计库字段加密密钥；开启 `examineEnabled` 前必须已设置，设置页不回显明文。
_Avoid_: 明文密码落盘、未设密码就开启审查日志

**历史审计加密（Audit Encryption）**:
字段级 AES-GCM 加密：`command`、`command_normalized`、`reason`、`workspace`、`session_id`、`extra`；统计字段保持明文。首次设置密码时迁移旧明文数据并备份原库（ADR-0020）。README 说明当前为字段级加密，非绝对安全。
_Avoid_: 明文命令落库、密码明文存储、全库 SQLCipher 作为 v1 强制依赖

**历史判断层（History Layer）**:
运行时在精确缓存之后、LLM 之前，查询本工具自己的审计库中 60 天内相似命令的历史 allow 记录；满足阈值（总 allow ≥ 4、真实 LLM allow ≥ 1、无真实 deny/block、`risk=low`、非 `alwaysReview`/`hardDeny`、无敏感路径/命令替换/危险重定向）时直接放行，`source='history'`，写入 session cache，不写 persistent cache。需要 `examineEnabled` 与 `historyEnabled` 同时为真；默认不按 workspace 过滤（ADR-0020）。
_Avoid_: 精确历史当缓存用、跨工具读库、用 `risk=null` 历史放行、跨 workspace 自动放行无敏感路径兜底

**学习规则（Learned Rules）**:
由审计数据离线分析生成的独立规则，存放在 `learned-rules.json`，不写入 `rules.json` / `defaults.json`；优先级最低（硬规则 > 用户规则 > 预设规则 > 学习规则）；只生成 `cacheable` 模板，不自动生成 `staticAllow`；命中 `source='learned'`（ADR-0020）。
_Avoid_: 自动学习覆盖用户/预设规则、把学习规则写进白名单、自动生成 learned staticAllow

**learned-rules.json**:
独立学习规则文件，结构为 `{ version, cacheable }`；每次手动/自动分析后全量覆盖，覆盖前保留 backup 用于回滚；加载时忽略旧文件中的 `staticAllow` / `staticAllowGuards`，过滤非对象/无 `pattern` 的脏条目，并按黑名单和排除规则再过滤。
_Avoid_: 增量追加导致旧规则长期残留、直接改用户规则文件、保留已废弃的 learned staticAllow 字段

**模板缓存（Template Cache）**:
针对 `learned-rules.json` 中 `cacheable` 规则启用：LLM 放行某个匹配该模式的命令后，按骨架写入模板缓存；后续参数变化（如 `--days 7` / `--days 8`、`--days=1` / `--days=2`）的同类命令可命中模板缓存，`source='learned'`，避免精确缓存失效。
_Avoid_: 对 `python <path>` 这类裸命令启用模板缓存、把模板缓存当静态放行

**自动分析（Auto Analysis）**:
学习规则维护的自动流程：`session/created` 时读取 `analyze-state.json`，距上次手动/自动分析 ≥ `analyzeIntervalDays`（默认 15 天）则异步分析并覆盖写入 `learned-rules.json`，完成后页面通知，不进模型上下文。默认关闭（ADR-0020）。
_Avoid_: 自动分析阻塞会话启动、自动分析结果进上下文、手动分析只 dry-run

**设置页维护动作（Typert Remote）**:
DSH 无 slash 命令；设置页通过 Typert Remote 调用服务端维护动作：`analyzeNow` / `listRules` / `rollback` / `status` / `clearOld` / `clearAll` / `stats`（ADR-0020）。
_Avoid_: 在 DSH 命令面塞入 Pi 的 slash 命令、用 settingsScope hack 触发服务端动作

**来源分类 history / learned**:
与 `llm`、`static-allow`、`cache` 同级的裁决来源分类：历史审计命中为 `history`，学习规则命中为 `learned`；两者都计入设置页统计、通知标签和审计日志 `decision_source`。
_Avoid_: 把历史/学习混入 llm 或 cache 统计

**risk 等级与历史/学习**:
历史判断和学习规则只接受 `risk=low`；`risk=null` 不参与。复合命令/管道最终 allow 时应合并回填风险等级（全部子裁决 low → low，有更高风险取最高），LLM 裁决器应稳定返回风险等级，以减少 null。
_Avoid_: 用 null 风险做自动放行、复合命令最终裁决丢失 risk

**规则合并**:
加载用户规则文件时，从 `.dsh/auto-guard/defaults.json` 读取默认规则，把用户 `rules.json` 缺失的字段自动补齐并回写，不覆盖用户已存在的字段。
_Avoid_: 覆盖用户规则、从源码读取默认规则、手动迁移
