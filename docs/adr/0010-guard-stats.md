# 0010 — 守卫统计

日期：2026-08-23　状态：已采纳

## 决策

`/guard stats` 展示纯内存会话计数：

- LLM 调用次数（一次 review 逻辑调用计 1，fallback 重试不计）；
- 会话缓存命中次数、持久缓存命中次数；
- 规则命中次数：`static-allow` / `user-confirmed` / `hard-deny` / `directory-delete` / `file-tracker` / `sensitive-path`；
- 命中率 = 缓存命中 ÷（缓存命中 + LLM 调用）。

统计不落盘；守卫重建（`/guard-set reload`）即清零。DSH 的 `session/disposed` 只清会话缓存，不重置统计；`/guard stats` 反映当前插件进程内的累计情况。
