# DSH Guard v1 Spec

> 项目编号：0001 — 我的第一个 DSH 插件开发项目。

## Problem Statement

用户在使用 DeepSeek Harness 时被迫在“受限模式频繁打断工作”和“full access 无审批安全网”之间二选一。需要一种自动审批/命令守卫机制，让日常命令在接近 full access 的自由度下运行，同时由规则和 LLM 对风险命令进行拦截、询问或拒绝。

## Solution

开发一个 DSH 插件 `dsh-auto-guard`，提供名为 **Auto Guard 预设** 的权限模式（`danger-full-access` + `ask`），本质是给 full access 加一层 LLM 安全网。

插件通过 DSH 工具流水线扩展点拦截工具调用：

- `tools/pre-execute`：执行分层裁决（静态白名单、用户确认放行规则、缓存、LLM 裁决器、File Tracker、敏感路径门禁）。
- `ctx.tools.guard()`：对绝对黑名单做单调最终否决，防止被其他 pre-execute 监听器放行。

规则与缓存持久化在用户目录 `~/.dsh/auto-guard/`，默认规则随插件分发并在首次运行时复制到用户目录，之后只读用户文件。

## User Stories

1. 作为 DSH Web 用户，我希望在权限选择器中看到 `Auto Guard` 预设，以便一键启用“full access + LLM 安全网”。
2. 作为 DSH Web 用户，我希望选择 `Auto Guard` 后，日常只读命令（如 `ls`、`pwd`、`git status`）直接放行，以便不打断工作流。
3. 作为 DSH Web 用户，我希望 `git add <具体文件>`、`git commit` 这类低风险命令直接放行，以便减少无意义审批。
4. 作为 DSH Web 用户，我希望 `git add .` / `git add -A` 每次都被审查，并且当 workspace 存在 `.env` 等敏感文件时被询问，以便避免误提交密钥。
5. 作为 DSH Web 用户，我希望 `git push` 进入“用户确认放行规则”后直接放行，以便符合我“只有我明确要求才 push”的工作习惯。
6. 作为 DSH Web 用户，我希望 `rm -rf /`、`mkfs`、`dd of=/dev/...` 等绝对黑名单命令永远被拒绝，以便保护系统。
7. 作为 DSH Web 用户，我希望 `rm -rf <path>` 这类命令每次都经过 LLM 审查且不缓存，以便不同路径/上下文不会被上一次批准污染。
8. 作为 DSH Web 用户，我希望 `npm install`、`npm run build`、`npm test` 等低风险命令在 LLM 批准后进入缓存，以便减少重复 LLM 调用。
9. 作为 DSH Web 用户，我希望低风险缓存按 workspace 隔离并带 TTL，以便不同项目不会互相污染。
10. 作为 DSH Web 用户，我希望缓存条目保留 reason，以便命中缓存时可以看到“上次为什么放行”。
11. 作为 DSH Web 用户，我希望 LLM 裁决器是一次性的、无额外上下文的调用，以便降低提示词注入风险和成本。
12. 作为 DSH Web 用户，我希望 LLM 裁决器输出严格 JSON，以便程序稳定解析并支持缓存/审计。
13. 作为 DSH Web 用户，我希望 LLM 超时/解析失败时按配置 fail-closed（默认 deny，可配置 ask），以便安全优先。
14. 作为 DSH Web 用户，我希望默认 LLM 路由优先使用 `deepseek / deepseek-v4-flash / off`，并在不可用时 fallback 到 `deepseek-official / deepseek-v4-flash / off`，以便开箱即用。
15. 作为 DSH Web 用户，我希望 `bash` / `pwsh` 命令中的“写入脚本后立即执行”被 File Tracker 检测，以便拦截写后执行攻击。
16. 作为 DSH Web 用户，我希望 File Tracker 只读取普通 shell 脚本内容给 LLM 审查，不读取 `.py`、`.js` 等非 shell 文件内容，以便控制审查范围。
17. 作为 DSH Web 用户，我希望敏感路径/疑似密钥的脚本内容不发送给 LLM，以便避免密钥泄漏给模型服务商。
18. 作为 DSH Web 用户，我希望 `write` / `edit` 工具只做敏感路径门禁（命中 `.env`、`.ssh`、`/etc/` 等则 ask），以便不频繁打扰又不放过危险写入。
19. 作为 DSH Web 用户，我希望默认规则首次运行复制到 `~/.dsh/auto-guard/rules.json`，之后只读用户文件，以便我完全掌控规则。
20. 作为 DSH Web 用户，我希望插件规则和缓存不进入项目目录/不随 GitHub 分享泄漏，以便保护我的个人配置和密钥。
21. 作为 DSH 开发者，我希望插件通过 bundle patch 自动注册 `Auto Guard` 预设，以便安装后无需手动配置权限表。
22. 作为 DSH 开发者，我希望插件核心裁决逻辑是可独立测试的服务，以便不启动完整 DSH 也能覆盖规则、缓存、LLM 解析、File Tracker 等行为。
23. 作为 DSH 用户，我希望不在任何名单中的命令自动走 LLM 审查，并在属于可缓存类时写入缓存，以便覆盖长尾命令。
24. 作为 DSH 用户，我希望用户确认放行规则支持配置文件管理，以便以后扩展 Web UI 管理页时共用同一份规则文件。

## Implementation Decisions

- **插件形态**：本地源码插件，开发期通过 `dsh plugin --profile web add .` 或 `--patch` 加载；后续可发布为 npm 包。
- **核心 seam**：提供一个 `GuardService.decide(exec): Promise<Decision>` 作为唯一测试 seam；`tools/pre-execute` 监听器和 `ctx.tools.guard()` 都是它的薄适配层。
- **裁决优先级**：静态白名单 → 绝对黑名单 → 用户确认放行规则 → 缓存 → LLM 裁决器 → File Tracker / 敏感路径门禁。绝对黑名单同时注册为 monotonic guard。
- **命令分类**：`static-allow`、`hard-deny`、`user-confirmed`、`cacheable`、`always-review`。
- **LLM 裁决器契约**：一次性调用，不传会话历史；固定系统提示词；输出严格 JSON：
  ```json
  {
    "decision": "allow | deny | ask",
    "risk": "low | medium | high",
    "reason": "一句话理由"
  }
  ```
- **LLM 路由**：配置项 `provider/model/reasoningEffort`，默认 `deepseek / deepseek-v4-flash / off`；运行时不可用则 fallback 到 `deepseek-official / deepseek-v4-flash / off`。
- **缓存**：
  - 会话级 LRU：key 含 `session + workspace + 命令形态`，进程退出即清空。
  - 跨会话低风险缓存：持久化到 `~/.dsh/auto-guard/cache.json`，key 含 workspace，带 TTL；低风险默认 30 天，中风险默认 7 天，均可配置。
  - 缓存条目包含 `decision`、`risk`、`reason`、`cachedAt`、`expiresAt`。
  - 高风险/每次审查类命令绝不写入缓存。
- **File Tracker**：
  - 只处理 shell 脚本执行（`bash`、`sh`、`zsh`、`./script`、`source`、`.`）。
  - 覆盖“跨命令写后执行”和“同命令写后执行”两个子场景。
  - 读取脚本内容前检查敏感路径/疑似密钥；命中则不发送原文给 LLM。
- **write/edit 敏感路径门禁**：不审查内容，只检查目标路径是否命中敏感名单；命中则 `ask`。
- **规则持久化**：插件自带 `defaults/rules.json`，首次运行复制到 `~/.dsh/auto-guard/rules.json`，之后只读用户文件；升级不自动覆盖用户文件。
- **预设注册**：插件 bundle patch 自动向 Web 权限选择器加入 `Auto Guard` 预设，组合为 `danger-full-access` + `ask`。
- **配置项**：`rulesPath`、`cachePath`、`provider`、`model`、`reasoningEffort`、`fallbackProvider`、`fallbackModel`、`timeoutMs`、`lowRiskTtlDays`、`mediumRiskTtlDays`、`onTimeout`、`notifyCacheHit`。
- **v1 不做**：slash command、Web UI 管理页、非 shell 脚本内容审查、子代理/workflow/run_code 的完整内容拦截。

## Testing Decisions

- **测试目标**：只测外部行为，不测实现细节。核心是 `GuardService.decide(exec)` 对给定 `ToolExecution` 返回的 `allow | deny | ask` 是否与规则/缓存/LLM 结果一致。
- **测试模块**：
  - 命令分类器：静态白名单、绝对黑名单、用户确认规则、可缓存类、每次审查类。
  - 缓存：key 生成、TTL 过期、workspace 隔离、reason 保留。
  - LLM 裁决器：JSON 解析、超时、非法输出、provider 错误。
  - File Tracker：跨命令写后执行、同命令写后执行、敏感脚本不发送内容。
  - 敏感路径门禁：write/edit 目标路径命中/未命中。
- **测试方式**：LLM 调用使用 mock `ctx.llm.stream`，不发起真实网络请求；规则和缓存使用临时目录。
- **验收**：单元测试覆盖核心裁决逻辑，并在 `web` profile 手动验证 Auto Guard 预设可切换、bash/pwsh 命令可按预期放行/拒绝/询问。

## Out of Scope

- 实现或替换 DSH 沙箱。
- 拦截子代理、workflow、`run_code` 的完整内容。
- 对 `write` / `edit` 做文件内容级 LLM 审查。
- 读取并审查 `.py`、`.js` 等非 shell 脚本内容。
- 跨 workspace 的自动缓存共享。
- Web UI 规则管理页。
- Slash command（`/guard allow` 等）。
- 发布到 npm 或 GitHub 的打包/CI 配置。

## Further Notes

- 当前项目目录未检测到 Git 仓库或 issue tracker，因此本 spec 先落盘为 `SPEC.md`；后续接入 GitHub Issues 等 tracker 时，可将本文平移为 issue 并打上 `ready-for-agent` 标签。
- 安全提醒：Auto Guard 是 `danger-full-access` + LLM 门禁，不是沙箱；高风险命令不缓存、敏感内容不发送给模型，用户确认放行规则应谨慎维护。
- 实现前需确认 `deepseek` 路由激活方式（是否需要在 `settings.yaml` 中配置 pi-ai provider），以及 `DEEPSEEK_API_KEY` 的可用性。
