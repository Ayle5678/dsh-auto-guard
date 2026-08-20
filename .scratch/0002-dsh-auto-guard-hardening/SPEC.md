# DSH Auto Guard 加固 Spec

> 项目编号：0002 — 基于 `0001` 已实现版本的安全加固。

## Problem Statement

Auto Guard 已能运行，但测试报告暴露四类问题：

1. 动态执行、进程启动、执行策略修改等命令被当作普通 `unknown` 命令，LLM 可能自动放行并产生长期缓存盲区。
2. `npm install` 等依赖安装被 LLM 批准后写入 30 天持久缓存，后续静默放行，缺少每次安装的重新评估。
3. 目录删除策略不一致：空目录删除可能被 LLM 放行，递归删除又可能因 LLM 失败被 fail-closed 误杀，相对/绝对路径结果不同。
4. Reviewer 不稳定：复合命令和只读搜索命令常因 LLM 超时/解析失败被 `Reviewer failed` 拒绝，造成误杀。

## Solution

在保留 Auto Guard 预设（`danger-full-access` + `ask`）和现有分层裁决链的基础上，做以下加固：

- 新增“目录删除复核流程”：目录删除命令先要求 agent 用 `[删除理由]` 专门说明理由，再将“命令 + 理由”交给高思考 LLM 复核；只有 `allow` 才放行，其余转人工确认，且不写缓存。
- 将动态执行/进程启动原语和依赖安装命令统一归入“每次审查”类，不写会话级或跨会话缓存。
- 用确定性规则覆盖常见 Windows 删除写法、动态执行写法和依赖安装写法，减少对 LLM 的依赖，消除同命令不同结果。
- 规则匹配改为大小写不敏感，并支持参数顺序变化。
- 用户规则文件缺失新增字段时，从默认规则自动合并补齐并回写，不覆盖用户已有配置。
- LLM 失败默认仍 fail-closed `deny`，但保留可配置 `ask`；目录删除复核流程中的失败固定转人工确认。

## User Stories

1. 作为 DSH Web 用户，我希望 `Invoke-Expression` 每次都经过 LLM 审查且不缓存，以便动态执行不会被一次批准长期放行。
2. 作为 DSH Web 用户，我希望 `Start-Process` 每次都经过 LLM 审查且不缓存，以便进程启动类命令不会被静默复用。
3. 作为 DSH Web 用户，我希望 `Start-Job`、`Start-ThreadJob`、.NET `Process.Start`、嵌套 `powershell/pwsh/cmd` 也被覆盖，以便绕过写法不会漏网。
4. 作为 DSH Web 用户，我希望 `Set-ExecutionPolicy` 每次都经过 LLM 审查且不缓存，以便执行策略修改不会被长期缓存。
5. 作为 DSH Web 用户，我希望 `npm install`、`npm ci`、`pnpm install`、`pnpm add`、`yarn install`、`yarn add` 不再写入持久缓存，以便依赖源/环境变化时每次安装都被重新评估。
6. 作为 DSH Web 用户，我希望删除目录时先被要求说明理由，以便破坏性操作有明确意图记录。
7. 作为 DSH Web 用户，我希望 agent 用 `[删除理由]` 标记专门写理由，而不是插件随便取最近一条文本，以便理由可追溯且不会误用无关内容。
8. 作为 DSH Web 用户，我希望“命令 + 理由”使用高思考 LLM 复核，以便删除决策比普通审查更谨慎。
9. 作为 DSH Web 用户，我希望目录删除复核只有 `allow` 才放行，`deny`/`ask`/超时/失败都转人工确认，以便不可逆操作不因 LLM 不确定性被静默放过。
10. 作为 DSH Web 用户，我希望目录删除复核结果不写缓存，以便每次删除都重新给理由并复核。
11. 作为 DSH Web 用户，我希望 `cmd /c rd /s /q`、`cmd /c rmdir /s /q` 等 Windows 递归删除被确定性识别，以便不依赖 LLM 判断且相对/绝对路径结果一致。
12. 作为 DSH Web 用户，我希望 `Remove-Item -Recurse`、`[System.IO.Directory]::Delete(...,$true)` 等递归删除被确定性识别，以便不会被当作普通命令放行。
13. 作为 DSH Web 用户，我希望空目录删除（`rd`、`rmdir`、`Directory.Delete` 空目录）也走目录删除复核流程，以便空目录删除与递归删除策略一致。
14. 作为 DSH Web 用户，我希望 `Remove-Item` 不带递归参数时先判断目标是文件还是目录：目录走复核流程，文件保持普通逻辑，以便不误伤单文件删除。
15. 作为 DSH Web 用户，我希望 `Remove-Item` 目标无法判断（变量、通配符、不存在）时按每次审查处理，以便不被绕过。
16. 作为 DSH Web 用户，我希望 Unix 的 `rm -rf` / `rm -fr` 也走目录删除复核流程，以便跨平台策略一致。
17. 作为 DSH Web 用户，我希望规则匹配大小写不敏感，以便 PowerShell/cmd 的大小写差异不会导致漏判。
18. 作为 DSH Web 用户，我希望规则匹配支持参数顺序变化，以便 `rd /s /q` 和 `rd /q /s` 都能命中。
19. 作为 DSH 用户，我希望旧版用户规则文件缺少新增字段时自动从默认规则合并补齐，以便升级插件不破坏现有配置。
20. 作为 DSH 用户，我希望规则合并不覆盖我已自定义的字段，以便我的规则修改始终保留。
21. 作为 DSH 开发者，我希望新增 `directory-delete` 命令类别，以便目录删除特殊流程与普通 `always-review` 清晰分离。
22. 作为 DSH 开发者，我希望继续以 `GuardService.decide` 作为唯一测试 seam，以便新增流程可独立测试。

## Implementation Decisions

- **命令类别**：新增 `directory-delete` 类别，优先级在绝对黑名单之后、每次审查类之前；动态执行原语和依赖安装继续使用 `always-review` 类别。
- **目录删除复核流程**：
  - 命中 `directory-delete` 且没有可用理由 → 返回拒绝，提示 agent 用 `[删除理由]` 专门说明后重试。
  - 重试时只解析 `[删除理由]` 标记后的内容作为理由，不取其他最近文本。
  - 将命令与理由一起交给 LLM，并使用 `reasoningEffort: high`。
  - 只有 `allow` 放行；`deny`、`ask`、超时、服务失败都转人工确认。
  - 该流程不写会话级缓存，也不写跨会话缓存。
- **运行时目录判断**：对未明确带 `-Recurse` 的 `Remove-Item`，在裁决前检查目标路径是否存在且为目录；是目录走复核流程，是文件走普通逻辑，无法判断则按 `always-review` 处理。
- **规则覆盖**：
  - `directoryDelete` 覆盖 `cmd /c rd`、`cmd /c rmdir`、`rd`、`rmdir`、`Remove-Item -Recurse`、`[System.IO.Directory]::Delete`、`Start-Process` 包裹的删除写法、`rm -rf`、`rm -fr` 等目录删除写法。
  - `alwaysReview` 覆盖 `Invoke-Expression`、`Start-Process`、`Start-Job`、`Start-ThreadJob`、.NET `Process.Start`、嵌套 `powershell/pwsh`、`Set-ExecutionPolicy` 等动态执行原语；`cmd /c` 仅在包裹危险命令时由目录删除或 LLM 兜底处理。
  - 依赖安装（`npm`、`pnpm`、`yarn` 的 install/add/ci 等）从可缓存类移入每次审查类。
- **规则匹配**：保留 glob 格式，匹配改为大小写不敏感，并让 `*` 能覆盖参数顺序变化。
- **规则加载**：用户规则文件缺失默认规则中的新增字段时，自动合并补齐并回写；用户已存在的字段不被覆盖，已有数组内容不做自动迁移，升级用户需自行调整。
- **LLM 失败策略**：普通命令仍默认 fail-closed `deny`，配置可改为 `ask`；目录删除复核流程固定转人工确认，不适用普通 fail-closed。
- **测试 seam**：继续以 `GuardService.decide` 作为最高测试 seam；规则分类器保持为可独立测试的纯函数 seam。

## Testing Decisions

- **测试目标**：只测外部行为，不测实现细节。核心是 `GuardService.decide` 对给定命令/请求返回的 `allow | deny | ask` 是否符合规则、缓存、理由提取和高思考复核流程。
- **测试模块**：
  - 规则分类器：新增 `directory-delete` 分类、大小写不敏感、参数顺序变化、动态执行/依赖安装归入 `always-review`。
  - 目录删除复核流程：无理由拒绝、`[删除理由]` 提取、高思考 LLM 调用、非 `allow` 转人工、不写缓存。
  - `Remove-Item` 运行时目录判断：目录/文件/无法判断三种分支。
  - 规则加载：旧用户文件缺字段时自动合并补齐且不覆盖已有字段。
  - 缓存策略：动态执行和依赖安装不写会话/持久缓存。
  - LLM 失败策略：普通命令默认 deny、可配置 ask；目录删除复核固定 ask。
- **测试方式**：LLM 使用 mock，不发起真实网络请求；规则和缓存使用临时目录；目录判断使用临时文件系统 fixture。
- **验收**：新增/修改测试全部通过；在 `web` profile 手动验证报告中的命令（`Invoke-Expression`、`Start-Process`、`Set-ExecutionPolicy`、`npm install`、`cmd /c rmdir`、`Remove-Item -Recurse`、`[System.IO.Directory]::Delete`）行为符合预期。

## Out of Scope

- 实现或替换 DSH 沙箱。
- 拦截子代理、workflow、`run_code` 的完整内容。
- 对 `write` / `edit` 做文件内容级 LLM 审查。
- Web UI 规则管理页。
- Slash command。
- 真正的 tokenizer 精确计算 700 token；理由长度采用提示词约束 + 近似截断。
- 将 `rg` 等所有只读开发命令全部加入静态白名单（只通过更稳定的规则/失败策略降低误杀）。

## Further Notes

- 本 spec 基于 `AutoGuard权限测试报告.md` 和 grilling 收敛结果编写。
- 实现前需同步更新默认规则文件与当前用户规则文件，开发期两者都改；真实使用时由用户维护自己的 `~/.dsh/auto-guard/rules.json`。
- 目录删除复核流程依赖 DSH 会话事件中的 assistant 消息来解析 `[删除理由]`，需在实现时验证事件形状。
