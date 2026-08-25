# 0020 — 历史判断层与学习规则层（DSH 适配）

日期：2026-08-24　状态：已采纳（已修订：学习层仅保留 cacheable）

## 背景

DSH Auto Guard 的审计数据（`~/.dsh/auto-guard/audit.db`）显示大量命令由 LLM 放行，其中很多是只读管道或形态稳定但参数变化的复杂命令。精确缓存只能覆盖“完全相同的命令”，无法覆盖相似命令。同时 `risk=null` 占比高，若直接使用历史数据自动放行可能把未知风险当成安全。

本 ADR 是 PI `docs/adr/0020-history-learned-rule-layer.md` 的 DSH 适配版，决策主体保持一致，并按 DSH 环境调整命令面、配置存储、触发点与设置页交互。

## 决策

### 1. 运行时历史判断层（History Layer）

- 位置：现有 session/persistent 精确缓存之后、LLM 之前。
- 数据源：只读本工具自己的 `audit.db`，不跨工具读取。
- 匹配：token 级骨架 + 类型占位符；管道顺序敏感。
- 命中条件（全部满足）：
  - 60 天内总 allow ≥ 4；
  - 至少 1 条 `decision_source='llm'` 且 `reviewer_failed=0` 的真实 LLM allow；
  - 0 条真实 deny/block（`reviewer_failed=0` 且 deny/block）；
  - `risk=low`；`risk=null` 不参与；
  - 非 `alwaysReview` / `hardDeny` / `directoryDelete`；
  - 无敏感路径、命令替换、危险重定向。
- 命中行为：
  - 返回 `source='history'`；
  - 写入 session cache，同会话不再重复查询；
  - 不写 persistent cache。
- 生效条件：`examineEnabled && historyEnabled` 同时为真。
- workspace 范围：照搬 PI 默认，**不按 workspace 过滤**（所有 workspace 历史都算），由 Shell 敏感路径守卫兜底。

### 2. 离线学习规则层（Learned Rules）

- 独立文件：`~/.dsh/auto-guard/learned-rules.json`。
- 结构：
  ```json
  {
    "version": 1,
    "cacheable": []
  }
  ```
- 不写入 `rules.json` / `defaults.json`。
- 优先级（从高到低）：
  ```
  hardDeny / alwaysReview / directoryDelete
    > 用户 rules.json
    > 预设 defaults.json
    > 学习 learned-rules.json
  ```
- 学习层**不自动生成 `staticAllow` / `staticAllowGuards`**。安全只读命令由预设/用户白名单控制；学习层只生成 cacheable 模板，命中模板缓存 → `source='learned'`。

#### cacheable 生成规则（模板缓存）

- 纯确定性，不调用 LLM。
- 仅针对复杂、形态稳定、参数变化导致精确缓存失效的命令。
- 必须满足：
  - 60 天内总 allow ≥ 8、真实 LLM allow ≥ 1、无真实 deny、`risk=low`；
  - 第一个命令后有至少 2 个固定 token；
  - 骨架中至少有一个可变占位符；
  - 排除 `python <path>`、`node <path>` 这类裸命令；
  - 排除命令替换、重定向、敏感路径；
  - 任一叶子/子命令命中 `hardDeny` / `alwaysReview` / `directoryDelete` 即排除；
  - 首命令在黑名单 `NON_LEARNABLE_CACHEABLE` 中的不学：`cat`、`grep`、`rg`、`sed`、`awk`、`head`、`tail`、`sort`、`cut`、`tr`、`uniq`、`wc`、`find`、`fd`、`ls`、`pwd`、`echo`、`printf`、`stat`、`file`、`basename`、`dirname`、`realpath`、`readlink`、`which`、`type`、`command`、`date` 及对应 PowerShell 只读 cmdlet（按小写匹配，如 `Get-Content` → `get-content`）。
  - 骨架中的 `--flag=value` 内嵌占位符会转成 `*`，因此 `--days=1` / `--days=2` 可命中模板缓存。
- 生成时和加载时都对相同 pattern 去重；加载时还会过滤非对象/无 `pattern` 的脏条目，并按黑名单和排除规则再过滤。
- reason 只写历史证据：`Learned from N historical low-risk allows (M LLM): sample`。
- 启用模板缓存：LLM 放行某个匹配该 cacheable 模式的命令后，按骨架写入模板缓存；后续同类变体命中模板缓存，`source='learned'`。

### 3. 设置页与维护动作（替代 PI `/guard-optimize`）

- DSH **不新增 slash 命令**，全部控制走设置 UI。
- 设置页新增“历史与学习”分组：
  - 开关：`historyEnabled`、`autoAnalyzeEnabled`；
  - 数值：`historyDays`、`historyMinTotal`、`historyMinLlm`、`learnedCacheableMinTotal`、`analyzeIntervalDays`；
  - 审计密码：`auditPassword`（secret-role）。
- 维护动作通过 Typert Remote 暴露：
  - `analyzeNow()`：手动分析并覆盖写入；
  - `listRules()`：列出当前学习规则；
  - `rollback()`：从 backup 恢复；
  - `status()`：开关、上次分析时间、规则数量；
  - `clearOld()` / `clearAll()`：清理审计日志；
  - `stats()`：返回统计信息。
- 参考实现：`dsh-cost-meter`、`dsh-at-file-local`。

### 4. 自动分析

- 状态文件：`~/.dsh/auto-guard/analyze-state.json`，记录 `lastAnalysisAt`。
- 手动分析和自动分析都更新 `lastAnalysisAt`。
- 自动分析触发：`session/created` 事件（与现有 `session/disposed` 配对），只做轻量时间检查；到期后异步执行分析并覆盖写入。
- 分析完成页面通知，不进模型上下文。
- 默认 `autoAnalyzeEnabled=false`，间隔 15 天。

### 5. 审计加密（Audit Encryption）

- 采用字段级 AES-GCM：
  - 加密：`command`、`command_normalized`、`reason`、`workspace`、`session_id`、`extra`；
  - 不加密：`id`、`recorded_at`、`decision_kind`、`decision_source`、`risk`、`category`、`rule_pattern`、`cached`、`reviewer_failed`、`final_action`。
- 开启 `examineEnabled` 时强制要求已设置 `auditPassword`；未设置密码不能开启。
- 密码作为 DSH settings secret-role 字段存储（`auditPassword`），不回显明文。
- 首次设置密码时迁移旧明文数据并备份原库。
- README 明确：当前为字段级加密，防止直接打开 DB 看到明文，但不是绝对安全；后续可升级 SQLCipher 或系统钥匙串。

### 6. risk 等级处理

- 历史判断与学习规则只接受 `risk=low`；`risk=null` 不参与。
- 复合命令/管道最终 allow 时，合并回填子裁决的风险等级：
  - 全部子裁决 `low` → 最终 `low`；
  - 存在 `medium`/`high` → 取最高。
- LLM 裁决器应稳定返回风险等级，减少未来 `risk=null`。

### 7. 统计、通知与审计来源

- 统计增加 `history` 与 `learned` 计数。
- 通知标签：`[历史]`、`[学习规则]`。
- 审计日志 `decision_source` 记录 `history` / `learned`。

## 影响

- 裁决链新增两层：历史判断层、学习规则层（模板缓存）；精确缓存仍优先。
- 新增文件：`src/skeleton.ts`、`src/history.ts`、`src/learned-rules.ts`、`src/template-cache.ts`、`src/audit-crypto.ts`、`src/analyze-state.ts`、`~/.dsh/auto-guard/learned-rules.json`、`learned-rules.backup.json`、`analyze-state.json`。
- `AuditStore` 增加加密/解密与迁移能力；统计字段保持明文可查询。
- `GuardService` 增加 history / template cache 依赖与判定逻辑；移除 learned staticAllow 判定。
- `src/index.ts` 新增 Typert Remote 注册与 `session/created` 自动分析触发。
- `src/client.js` 新增“历史与学习”分组、操作按钮与统计区。
- 文档：`CONTEXT.md`、`DESIGN.md`、`README.md` / `README.en.md`、`docs/plan-0013-history-learned-rules.md` 已同步。

## 与 PI 的差异

| 维度 | PI | DSH |
|---|---|---|
| 命令面 | `/guard-optimize`、`/guard-examine` slash 命令 | 无 slash；设置页 + Typert Remote 按钮 |
| 审计密码存储 | 本机加密文件 `audit-secret.json` + `.machine.key` | DSH settings secret-role 字段 `auditPassword` |
| 自动分析触发 | `session_start` | `session/created` |
| workspace 范围 | 默认不限定（所有 workspace） | 照搬 PI：不限定 |
| 统计展示 | `/guard stats` | 设置页只读统计区 / remote `stats()` |
