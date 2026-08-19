# 02 — bash/pwsh 静态白名单 + 绝对黑名单门禁

**What to build:** `bash` / `pwsh` 命令先经过静态白名单和绝对黑名单：白名单命令直接放行，黑名单命令被 monotonic guard 拒绝，其余命令继续进入后续裁决。

**Blocked by:** 01 — 插件骨架与 Web profile 加载

**Status:** ready-for-agent

- [ ] 静态白名单命令（如 `ls`、`pwd`、`git status`、`git diff`、`git add <具体文件>`、`git commit`）直接 allow
- [ ] 绝对黑名单命令（如 `rm -rf /`、`mkfs`、`dd of=/dev/...`、覆盖 `/etc/passwd`）被 guard 拒绝
- [ ] 不在名单中的命令不在此 ticket 内被放行/拒绝，继续交给后续层
- [ ] 分类器有单元测试覆盖白名单、黑名单、未知命令
