# 0008 — 白名单守卫：通配放行前扫描危险 flag

日期：2026-08-23　状态：已采纳

## 背景

静态白名单的 glob 匹配不感知参数语义：`git branch -D main` 命中 `git branch *`、`git tag -d v1` 命中 `git tag *`、`find / -delete` 与 `find . -exec rm {} \;` 命中 `find *`、`fd * -x sh` 命中 `fd *`，全部被当作只读命令直接放行。管道/重定向/替换已被更早规则降级，但“尾通配吞掉改变语义的 flag”仍可绕过。

## 决策

新增规则层字段 `staticAllowGuards`，由 defaults 供货、`mergeMissingRuleFields` 补全，条目形如：

```json
{ "when": "git branch *", "flags": ["-d", "-D", "--delete"], "reason": "..." }
```

守卫只在命令（或复合命令某个子段）命中 `staticAllow`/`userConfirmed` 规则、且未被替换/操作符降级、即将直接放行之前触发。匹配条件 = `when` 按现有 `matchPattern` 命中规则，且命令按空白 token 化（剥离包裹引号）后，任一 token 与 `flags` 中某项**精确相等**（大小写不敏感），并支持 `--flag=value` 形式（按 `=` 切分后与 `flags` 匹配）。命中 → 整条命令降级走 LLM 审查，不直接拒绝。

默认守卫表：`git branch *` / `git -C * branch *`（`-d` `-D` `--delete`）、`git tag *`（`-d` `--delete`）、`find *`（`-delete` `-exec` `-execdir`）、`fd *`（`-x` `-X` `--exec` `--exec-batch`）。
