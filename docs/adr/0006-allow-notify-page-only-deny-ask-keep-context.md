# 放行通知只进页面；deny/ask 保留注入上下文

Auto Guard 的裁决通知目前统一通过 `agent.inject()` 写入 `user/message`，会进入 LLM 上下文。高频的放行通知（缓存命中、LLM 自动放行等）对模型决策帮助很小，却持续占用上下文并增加 token 成本；deny/ask 低频，且让 agent 知道“此路不通 / 正在等待人工”能减少错误重试。

我们决定：

- **allow 通知只显示在 Web 页面，不进入 LLM 上下文**。
- **deny / ask 通知保留注入上下文**（同时页面也显示），维持现有行为。
- 非 Web / CLI 等无页面环境下：
  - allow：只写日志/控制台，不进上下文。
  - deny / ask：仍注入上下文。
- 放行通知的页面展示采用 **B 方案**：以 log-only 的 `command/run` + `command/done` 作为持久化载体，并增加一个小的 client bundle，为 `auto-guard` 命令名注册专用单行渲染；若 client bundle 未加载，回退到 DSH 通用 command 行。
- 页面行格式为单行：

  ```text
  Auto Guard · 放行 · risk: low · 来源: 静态白名单 · 未进入上下文
  ```

## 配置

新增三个配置项，默认值如下，并保留现有 `notifyCacheHit` / `notifyLlmDecision` 作为“是否通知”的总开关：

```yaml
notifyAllow: 'page'      # allow 通知只进页面
notifyDeny: 'context'    # deny 保留注入上下文（同时页面也显示）
notifyAsk: 'context'     # ask 保留注入上下文（同时页面也显示）
```

## 范围

保持现有通知范围不变：只把“原本就会通知的那些 allow”（缓存命中、LLM / 文件追踪 / 目录删除复核）从上下文改为页面行；静态白名单、用户确认放行规则仍不通知，避免页面刷屏。
