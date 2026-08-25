# 动态执行、依赖安装等高风险命令不进入持久缓存

`Invoke-Expression`、`Start-Process`、嵌套 shell、`Set-ExecutionPolicy` 以及 `npm install` / `pnpm install` 等命令有合法用途，但一次 LLM 批准不代表后续同形命令永远安全（文件内容、环境、依赖源都可能变化）。我们决定将这些命令从 `cacheable` 移入 `always-review`：

- 每次执行默认仍重新 LLM 审查；
- 若 LLM 判 `allow` 且风险非 `high`，只写**短时会话缓存**（默认 30 分钟），便于同一会话内的调试循环；
- `deny` / `ask` 不缓存，`high` 不缓存，**跨会话持久缓存永不写入**；
- 普通低风险可缓存类仍保留持久缓存。
