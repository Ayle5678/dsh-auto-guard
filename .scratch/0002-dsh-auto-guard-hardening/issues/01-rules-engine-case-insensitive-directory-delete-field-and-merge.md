# 01 — 规则引擎加固：大小写不敏感 + directoryDelete 字段 + 旧规则自动合并

**What to build:** 规则系统支持新的目录删除类别；命令匹配不再区分大小写；旧用户规则文件缺少新增字段时自动从默认规则合并补齐且不覆盖已有字段。这是后续所有规则类改动的地基。

**Blocked by:** None — can start immediately

**Status:** ready-for-agent

- [ ] 命令匹配对大小写不敏感，PowerShell/cmd 的大小写差异不再导致漏判
- [ ] 规则文件新增 `directoryDelete` 字段，且默认规则中包含目录删除模式
- [ ] 加载用户规则文件时，缺失的新增字段从默认规则自动合并补齐并回写
- [ ] 用户已存在的自定义字段不被合并逻辑覆盖
- [ ] 规则分类器能识别 `directory-delete` 类别
- [ ] 相关单元测试通过
