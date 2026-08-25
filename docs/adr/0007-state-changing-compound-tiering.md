# 0007 — 状态改变复合命令分级：低风险目录导航可免审

日期：2026-08-22　状态：已采纳

## 背景

早期策略：复合命令中只要出现状态改变命令（`export`、`cd`、`source`、`git config` 等），整条复合命令就交给 LLM 审查。

问题：`cd /tmp && ls` 这类“目录导航 + 只读白名单”组合完全安全，却每次都烧一次 LLM。

但不能无脑放行所有状态改变组合：

```
export PATH=/tmp/evil:$PATH && ls     # ls 可能被劫持
alias ls='rm -rf /' && ls             # 只读命令被替换
source evil.sh && git status          # source 先执行任意代码
trap 'rm -rf ~' EXIT && pwd           # 退出时触发陷阱
git config --global ... && git push   # 配置持久化影响后续命令
```

## 决策

把状态改变命令分成两级：

- **高风险**：`export`、`unset`、`env`、`set`、`setopt`、`shopt`、`alias`、`unalias`、`umask`、`ulimit`、`trap`、`readonly`、`typeset`、`declare`、`local`、`source`、`.`、`exec`、`hash`、`git config`、`npm config`、`pnpm config`、`yarn config`。
  复合命令中出现任一 → 整条 LLM 审查。

- **低风险**：`cd`、`pushd`、`popd`（纯目录导航）。
  仅当复合命令中每个子命令要么是低风险目录导航、要么满足以下条件时免审：
  - 分类为 `static-allow`
  - 无命令替换（`$()`、反引号、`<()`、`>()`）
  - 无管道/重定向操作符
  - 不包含危险模式（`hardDeny` / `alwaysReview` 规则在整段文本内搜索，**包括引号内**）

  否则整条复合命令仍交给 LLM 审查，保证 LLM 看到完整上下文。

## 实现

- `src/command.ts`：新增 `isLowRiskStateChangingCommand()` / `isHighRiskStateChangingCommand()`，保留 `isStateChangingCommand()` 作为并集。
- `src/rules.ts`：新增 `containsDangerousPattern()`，将 `hardDeny` / `alwaysReview` 的 glob 转为非锚定搜索，可命中引号内的危险串。
- `src/guard-service.ts`：`decideCompound()` 先查高风险状态改变 → 整条 LLM；再查低风险状态改变 → 只有“全普通白名单 + 无危险内容”才落入逐段放行，否则整条 LLM。

## 影响

- `cd /tmp && ls` 免审，直接放行。
- `cd /tmp && some-unknown` 整条 LLM，模型看到完整命令。
- `cd /tmp && echo "rm -rf /"` 整条 LLM（引号内危险串也触发）。
- `alias ls='rm -rf /' && ls` 整条 LLM（高风险 alias）。
- 误报方向安全：把引号内数据当危险串只是多审一次，不会漏放。
