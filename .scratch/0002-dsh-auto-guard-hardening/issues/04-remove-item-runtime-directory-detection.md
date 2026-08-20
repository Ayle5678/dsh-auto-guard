# 04 — Remove-Item 运行时目录判断

**What to build:** 对未显式带 `-Recurse` 的 `Remove-Item`，在执行前判断目标是文件还是目录：目录走目录删除复核流程，文件走普通逻辑，无法判断（变量/通配符/不存在）则按每次审查处理。

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] 未显式递归的 `Remove-Item` 会检查目标路径是否为目录
- [ ] 目标是目录时进入目录删除复核流程
- [ ] 目标是文件时保持普通逻辑
- [ ] 目标无法判断时按 `always-review` 处理
- [ ] 相关单元测试通过
